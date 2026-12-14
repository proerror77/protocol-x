"""Auditable pending-sync tracking and cross-DB receipt reconciliation for Ops <-> Foundry."""
from __future__ import annotations

from datetime import datetime, timezone
import json
from typing import Any, Literal

from fastapi import HTTPException

from .actions import execute_task_action, validate_task_action
from .bindings import event_and_definition, resolve
from .foundry_bridge import TransferAssignment
from .models import ActionInput
from .store import dump

UNRESOLVED_JOURNAL_STATES = ("in_flight", "uncertain", "remote_committed_local_failed")
ASSIGNABLE_ROLES = ("driver", "staff", "dispatcher")
TARGET_DISPATCH_STATE = {
    "acknowledge": "acknowledged",
    "decline_response": "declined",
}
FOUNDRY_RESPONSE_ACTION = {
    "acknowledge": "AcceptTransfer",
    "decline_response": "DeclineTransfer",
}


def install_field_reconcile_schema(conn) -> None:
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS field_task_sync (
            event_id TEXT NOT NULL,
            task_id TEXT NOT NULL,
            dispatch_receipt_id TEXT NOT NULL,
            dispatch_idempotency_key TEXT NOT NULL,
            owner_actor TEXT NOT NULL,
            title TEXT NOT NULL,
            ops_version INTEGER NOT NULL,
            sync_state TEXT NOT NULL CHECK(sync_state IN ('pending_projection','projected','blocked')),
            foundry_revision INTEGER,
            last_error TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY(event_id, task_id)
        );
        CREATE TABLE IF NOT EXISTS field_action_journal (
            event_id TEXT NOT NULL,
            idempotency_key TEXT NOT NULL,
            task_id TEXT NOT NULL,
            ontology_id TEXT NOT NULL,
            object_type TEXT NOT NULL,
            action_type TEXT NOT NULL,
            actor TEXT NOT NULL,
            actor_role TEXT NOT NULL,
            actor_name TEXT,
            actor_has_device INTEGER NOT NULL DEFAULT 0,
            channel TEXT NOT NULL CHECK(channel IN ('http','rns')),
            envelope_id TEXT,
            envelope_device_id TEXT,
            envelope_idempotency_key TEXT,
            envelope_fingerprint TEXT,
            envelope_trace_json TEXT,
            request_fingerprint TEXT NOT NULL,
            request_json TEXT NOT NULL,
            expected_ops_version INTEGER NOT NULL,
            expected_driver TEXT NOT NULL,
            expected_vehicle TEXT,
            non_passenger INTEGER NOT NULL DEFAULT 0,
            expected_foundry_revision INTEGER NOT NULL,
            status TEXT NOT NULL CHECK(status IN (
                'in_flight','uncertain','remote_committed_local_failed','reconciled','aborted'
            )),
            receipt_id TEXT,
            last_error TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY(event_id, idempotency_key)
        );
        CREATE INDEX IF NOT EXISTS field_action_journal_task
            ON field_action_journal(event_id, task_id, status);
        CREATE UNIQUE INDEX IF NOT EXISTS field_action_journal_active_task
            ON field_action_journal(event_id, task_id)
            WHERE status IN ('in_flight','uncertain','remote_committed_local_failed');
    """)


def _sanitize_error(detail: Any) -> str | None:
    if detail is None:
        return None
    text = str(detail).strip().replace("\r", " ").replace("\n", " ")
    return text[:200] if text else None


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def record_pending_field_task(
    conn,
    event_id: str,
    task_id: str,
    *,
    dispatch_receipt_id: str,
    dispatch_idempotency_key: str,
    owner_actor: str,
    title: str,
    ops_version: int,
    at: str,
) -> None:
    conn.execute("""
        INSERT OR IGNORE INTO field_task_sync(
            event_id, task_id, dispatch_receipt_id, dispatch_idempotency_key,
            owner_actor, title, ops_version, sync_state, foundry_revision,
            last_error, created_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,'pending_projection',NULL,NULL,?,?)
    """, (
        event_id, task_id, dispatch_receipt_id, dispatch_idempotency_key,
        owner_actor, title, ops_version, at, at,
    ))


def mark_field_task_projected(
    conn,
    event_id: str,
    task_id: str,
    *,
    ops_version: int,
    foundry_revision: int,
    at: str,
) -> None:
    conn.execute("""
        UPDATE field_task_sync
        SET sync_state='projected', ops_version=?, foundry_revision=?, last_error=NULL, updated_at=?
        WHERE event_id=? AND task_id=?
    """, (ops_version, foundry_revision, at, event_id, task_id))


def active_journal_for_task(conn, event_id: str, task_id: str) -> dict[str, Any] | None:
    row = conn.execute("""
        SELECT * FROM field_action_journal
        WHERE event_id=? AND task_id=? AND status IN ('in_flight','uncertain','remote_committed_local_failed')
        ORDER BY updated_at DESC, idempotency_key DESC
        LIMIT 1
    """, (event_id, task_id)).fetchone()
    return dict(row) if row else None


def require_no_active_journal(
    conn,
    event_id: str,
    task_id: str,
    *,
    allow_key: str | None = None,
) -> None:
    """Block any direct TransferLeg mutation while a cross-DB reconciliation journal is active."""
    row = active_journal_for_task(conn, event_id, task_id)
    if row is not None and row["idempotency_key"] != allow_key:
        raise HTTPException(
            409,
            "该任务存在跨库提交结果未知的待对账请求，请先在任务联动核对原回执后再操作",
        )


def sync_row_for_task(conn, event_id: str, task_id: str) -> dict[str, Any] | None:
    row = conn.execute(
        "SELECT * FROM field_task_sync WHERE event_id=? AND task_id=?",
        (event_id, task_id),
    ).fetchone()
    return dict(row) if row else None


def task_sync_summary(conn, event_id: str, task_id: str) -> dict[str, Any] | None:
    """Compact read-only sync/reconciliation badge projected onto pilot dispatcher task cards."""
    journal = active_journal_for_task(conn, event_id, task_id)
    if journal is not None:
        return {
            "state": "uncertain_outcome",
            "idempotency_key": journal["idempotency_key"],
            "action_type": journal["action_type"],
            "actor": journal["actor"],
            "channel": journal["channel"],
            "expected_ops_version": journal["expected_ops_version"],
            "expected_foundry_revision": journal["expected_foundry_revision"],
            "journal_status": journal["status"],
            "updated_at": journal["updated_at"],
        }
    sync_row = sync_row_for_task(conn, event_id, task_id)
    if sync_row is not None and sync_row["sync_state"] == "pending_projection":
        return {
            "state": "pending_projection",
            "dispatch_receipt_id": sync_row["dispatch_receipt_id"],
            "ops_version": sync_row["ops_version"],
            "updated_at": sync_row["updated_at"],
        }
    return None


def verify_dispatch_receipt(
    conn,
    event_id: str,
    task_id: str,
    owner_actor: str,
    *,
    dispatch_receipt_id: str | None = None,
) -> dict[str, Any] | None:
    """Verify that Ops holds a committed dispatch_task receipt matching event, task, and owner."""
    sync_row = sync_row_for_task(conn, event_id, task_id)
    if sync_row is not None:
        if sync_row["owner_actor"] != owner_actor:
            return None
        if dispatch_receipt_id is not None and sync_row["dispatch_receipt_id"] != dispatch_receipt_id:
            return None
        receipt_row = conn.execute(
            "SELECT id, idempotency_key, data FROM receipts WHERE event_id=? AND id=?",
            (event_id, sync_row["dispatch_receipt_id"]),
        ).fetchone()
        if receipt_row is None:
            return None
        receipt = json.loads(receipt_row["data"])
        if (
            receipt.get("action_type") == "dispatch_task"
            and receipt.get("status") == "committed"
            and (receipt.get("target_ref") or {}).get("id") == task_id
            and (receipt.get("target_ref") or {}).get("object_type") == "TransferLeg"
            and receipt.get("idempotency_key") == sync_row["dispatch_idempotency_key"]
        ):
            return receipt
        return None

    # Fallback for pre-existing Ops field tasks dispatched before field_task_sync was installed.
    rows = conn.execute(
        "SELECT id, idempotency_key, data FROM receipts WHERE event_id=?",
        (event_id,),
    ).fetchall()
    for receipt_row in rows:
        if dispatch_receipt_id is not None and receipt_row["id"] != dispatch_receipt_id:
            continue
        receipt = json.loads(receipt_row["data"])
        if (
            receipt.get("action_type") == "dispatch_task"
            and receipt.get("status") == "committed"
            and (receipt.get("target_ref") or {}).get("id") == task_id
            and (receipt.get("target_ref") or {}).get("object_type") == "TransferLeg"
        ):
            return receipt
    return None


def _assignment_from_data(data: dict[str, Any], binding: dict[str, Any]) -> TransferAssignment:
    return TransferAssignment(
        driver=data[binding["owner"]],
        vehicle=data[binding["resource"]] or None,
        non_passenger=bool(data.get("field_response")) and data[binding["required_capacity"]] == 0,
    )


def _record_rns_envelope(conn, envelope, originator: dict[str, Any], record: dict[str, Any], at: str) -> dict[str, Any]:
    existing = conn.execute(
        "SELECT fingerprint, response_json FROM rns_envelopes WHERE event_id=? AND envelope_id=?",
        (envelope.event_id, envelope.envelope_id),
    ).fetchone()
    if existing is not None:
        if existing["fingerprint"] != envelope.fingerprint:
            raise HTTPException(409, "信封编号已用于不同内容")
        return {**json.loads(existing["response_json"]), "deduplicated": True}
    conn.execute(
        "INSERT INTO rns_envelopes VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        (
            envelope.event_id,
            envelope.envelope_id,
            envelope.kind,
            originator["actor"],
            envelope.device_id,
            envelope.idempotency_key,
            envelope.fingerprint,
            "committed",
            dump(record),
            dump(envelope.trace.model_dump(mode="json")),
            at,
        ),
    )
    return record


def _update_journal_status(
    store,
    event_id: str,
    idempotency_key: str,
    *,
    status: str,
    last_error: str | None,
    at: str,
    receipt_id: str | None = None,
    expected_status: str | None = "in_flight",
    exclude_status: str | None = None,
) -> int:
    with store.connect(write=True) as conn:
        if expected_status is not None:
            cur = conn.execute("""
                UPDATE field_action_journal
                SET status=?, receipt_id=COALESCE(?, receipt_id), last_error=?, updated_at=?
                WHERE event_id=? AND idempotency_key=? AND status=?
            """, (status, receipt_id, _sanitize_error(last_error), at, event_id, idempotency_key, expected_status))
        elif exclude_status is not None:
            cur = conn.execute("""
                UPDATE field_action_journal
                SET status=?, receipt_id=COALESCE(?, receipt_id), last_error=?, updated_at=?
                WHERE event_id=? AND idempotency_key=? AND status<>?
            """, (status, receipt_id, _sanitize_error(last_error), at, event_id, idempotency_key, exclude_status))
        else:
            cur = conn.execute("""
                UPDATE field_action_journal
                SET status=?, receipt_id=COALESCE(?, receipt_id), last_error=?, updated_at=?
                WHERE event_id=? AND idempotency_key=?
            """, (status, receipt_id, _sanitize_error(last_error), at, event_id, idempotency_key))
        return cur.rowcount


def _in_flight_stale(journal: dict[str, Any], bridge) -> bool:
    if journal.get("status") != "in_flight":
        return True
    try:
        updated = datetime.fromisoformat(str(journal["updated_at"]).replace("Z", "+00:00"))
        if updated.tzinfo is None:
            updated = updated.replace(tzinfo=timezone.utc)
    except (KeyError, TypeError, ValueError):
        return False
    timeout_s = max(float(getattr(getattr(bridge, "settings", None), "timeout_s", 5.0)), 1.0)
    return (datetime.now(timezone.utc) - updated).total_seconds() >= timeout_s + 5.0


def _record_stored_rns_envelope(conn, event_id: str, journal: dict[str, Any], receipt: dict[str, Any], at: str) -> None:
    """Backfill the original RNS envelope dedup row when an uncertain RNS request resolves via retry."""
    env_id = journal.get("envelope_id")
    if not env_id:
        return
    env_idem_key = journal.get("envelope_idempotency_key") or journal["idempotency_key"]
    env_fp = journal.get("envelope_fingerprint") or journal["request_fingerprint"]
    existing_env = conn.execute(
        "SELECT fingerprint FROM rns_envelopes WHERE event_id=? AND envelope_id=?",
        (event_id, env_id),
    ).fetchone()
    if existing_env is not None:
        if existing_env["fingerprint"] != env_fp:
            raise HTTPException(409, "原 RNS 信封编号已用于不同内容，请人工核对")
        return
    rns_record = {
        "envelope_id": env_id,
        "event_id": event_id,
        "kind": "task",
        "status": "committed",
        "idempotency_key": env_idem_key,
        "deduplicated": False,
        "result": {"receipt": receipt, "deduplicated_by_key": False},
    }
    conn.execute(
        "INSERT INTO rns_envelopes VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        (
            event_id,
            env_id,
            "task",
            journal["actor"],
            journal.get("envelope_device_id") or "reconciled",
            env_idem_key,
            env_fp,
            "committed",
            dump(rns_record),
            journal.get("envelope_trace_json") or "{}",
            at,
        ),
    )


def _journal_retry_matches(
    journal: dict[str, Any],
    *,
    body: ActionInput,
    user: dict[str, Any],
    fingerprint: str,
    assignment: TransferAssignment,
) -> bool:
    return (
        journal["idempotency_key"] == body.idempotency_key
        and journal["request_fingerprint"] == fingerprint
        and journal["actor"] == user["actor"]
        and journal["action_type"] == body.action_type
        and journal["expected_ops_version"] == body.expected_version
        and journal["expected_driver"] == assignment.driver
        and journal["expected_vehicle"] == assignment.vehicle
        and bool(journal["non_passenger"]) == assignment.non_passenger
    )


def _audit_retry_remote_state(
    bridge,
    event_id: str,
    task_id: str,
    journal: dict[str, Any],
) -> Literal["committed", "terminally_uncommitted", "uncertain"]:
    """Authoritatively classify a retrying uncertain journal's remote Foundry state.

    Returns:
      - 'committed': Foundry transfer is at expected_rev+1 in target_state AND
        TransferLegDispatchStateLog uniquely proves this requestId committed.
      - 'terminally_uncommitted': Foundry transfer is strictly past expected_rev
        (fencing expectedRevision), remains 'assigned' with matching assignment,
        AND TransferLegDispatchStateLog authoritatively returns 0 rows for requestId.
      - 'uncertain': any other case (including unavailable/failed audit lookups or
        live_rev == expected_rev where an earlier timed-out attempt may still commit).
    """
    expected_rev = journal["expected_foundry_revision"]
    target_state = TARGET_DISPATCH_STATE.get(journal["action_type"])
    if not target_state:
        return "uncertain"
    leg_ok, leg_rows = bridge.query_scoped_rows(
        "TransferLeg",
        where={"id": task_id, "eventId": event_id},
        select=["id", "eventId", "driverId", "vehicleId", "dispatchState"],
        limit=2,
    )
    if not leg_ok or len(leg_rows) != 1:
        return "uncertain"
    cand = leg_rows[0]
    props = cand.get("properties") if isinstance(cand, dict) else None
    rev = cand.get("revision") if isinstance(cand, dict) else None
    if (
        not isinstance(cand, dict)
        or cand.get("ref") != {"type": "TransferLeg", "id": task_id}
        or type(rev) is not int
        or rev < 1
        or not isinstance(props, dict)
        or props.get("id") != task_id
        or props.get("eventId") != event_id
        or props.get("driverId") != journal["expected_driver"]
        or props.get("vehicleId") != journal["expected_vehicle"]
        or ("vehicleId" not in props and not journal["non_passenger"])
    ):
        return "uncertain"
    log_ok, log_rows = bridge.query_dispatch_state_log(task_id, journal["idempotency_key"])
    if not log_ok:
        return "uncertain"
    normalized_req_id = bridge._normalize_request_id(journal["idempotency_key"])
    if (
        rev == expected_rev + 1
        and props.get("dispatchState") == target_state
        and _matching_state_log(
            log_rows,
            task_id=task_id,
            request_id=normalized_req_id,
            action_type=journal["action_type"],
        )
    ):
        return "committed"
    if (
        rev > expected_rev
        and props.get("dispatchState") == "assigned"
        and len(log_rows) == 0
    ):
        return "terminally_uncommitted"
    return "uncertain"


def execute_guarded_transfer_action(
    store,
    definitions: dict,
    bridge,
    event_id: str,
    body: ActionInput,
    user: dict[str, Any],
    *,
    now_fn,
    new_id_fn,
    channel: Literal["http", "rns"] = "http",
    envelope=None,
    enrich_conflict: bool = False,
) -> tuple[dict[str, Any], bool]:
    """Execute a Foundry-primary TransferLeg accept/decline with durable cross-DB journaling."""
    task_id = body.target_ref.id

    # Phase 0: Read-only dedup, journal conflict check, and local action validation.
    dedup_receipt = None
    retrying_journal: dict[str, Any] | None = None
    with store.connect() as conn:
        if channel == "rns" and envelope is not None:
            existing_env = conn.execute(
                "SELECT fingerprint, response_json FROM rns_envelopes WHERE event_id=? AND envelope_id=?",
                (event_id, envelope.envelope_id),
            ).fetchone()
            if existing_env is not None:
                if existing_env["fingerprint"] != envelope.fingerprint:
                    raise HTTPException(409, "信封编号已用于不同内容")
                return {**json.loads(existing_env["response_json"]), "deduplicated": True}, True

        existing_receipt, dedup, ctx = validate_task_action(
            conn,
            event_id,
            definitions,
            body,
            user,
            enrich_conflict=enrich_conflict,
            allow_reconcile_key=body.idempotency_key,
        )
        if dedup:
            dedup_receipt = existing_receipt
        else:
            binding = ctx["definition"]["binding"]
            assignment = _assignment_from_data(ctx["data"], binding)
            is_field_response = bool(ctx["data"].get("field_response"))

            active_j = active_journal_for_task(conn, event_id, task_id)
            if active_j is not None:
                if active_j["idempotency_key"] != body.idempotency_key:
                    ctx["conflict_detail"]("该任务存在跨库提交结果未知的待对账请求，请先在任务联动核对原回执后再操作")
                if active_j["request_fingerprint"] != ctx["fingerprint"] or active_j["actor"] != user["actor"]:
                    raise HTTPException(409, "幂等键已用于不同身份或不同请求")
                if active_j["status"] == "remote_committed_local_failed":
                    ctx["conflict_detail"]("Foundry 远端已提交但本地回执未确认，请先在任务联动核对原回执")
                if active_j["status"] == "in_flight" and not _in_flight_stale(active_j, bridge):
                    ctx["conflict_detail"]("该请求的跨库提交仍在进行中，请勿重复提交")
                if not _journal_retry_matches(
                    active_j, body=body, user=user, fingerprint=ctx["fingerprint"], assignment=assignment
                ):
                    ctx["conflict_detail"]("任务指派或版本已变化，请先在任务联动核对原回执")
                retrying_journal = active_j
            else:
                existing_j = conn.execute(
                    "SELECT status, request_fingerprint, actor FROM field_action_journal WHERE event_id=? AND idempotency_key=?",
                    (event_id, body.idempotency_key),
                ).fetchone()
                if existing_j is not None:
                    if existing_j["request_fingerprint"] != ctx["fingerprint"] or existing_j["actor"] != user["actor"]:
                        raise HTTPException(409, "幂等键已用于不同身份或不同请求")
                    if existing_j["status"] != "aborted":
                        ctx["conflict_detail"]("该请求的跨库提交状态尚未完结，请刷新核对原回执")

    if dedup_receipt is not None:
        if channel == "rns" and envelope is not None:
            rns_record = {
                "envelope_id": envelope.envelope_id,
                "event_id": event_id,
                "kind": envelope.kind,
                "status": "committed",
                "idempotency_key": envelope.idempotency_key,
                "deduplicated": False,
                "result": {"receipt": dedup_receipt, "deduplicated_by_key": True},
            }
            with store.connect(write=True) as wconn:
                recorded = _record_rns_envelope(wconn, envelope, user, rns_record, now_fn())
            return recorded, bool(recorded.get("deduplicated"))
        return dedup_receipt, True

    # Phase 1: Single scoped Foundry preflight read (or read-only state-log check for exact uncertain retry).
    already_committed_remote = False
    if retrying_journal is not None:
        live_rev = retrying_journal["expected_foundry_revision"]
        already_committed_remote = (
            _audit_retry_remote_state(bridge, event_id, task_id, retrying_journal) == "committed"
        )
    else:
        outcome, live = bridge.inspect_assigned_transfer(event_id, task_id, assignment)
        if outcome == "missing_projection":
            if is_field_response:
                msg = "Foundry 尚无该现场任务投影（待同步），暂缓接单或拒单，请先在任务联动核实投影"
                raise HTTPException(409, msg)
            raise HTTPException(409, "无法核实当前接单任务、人员、车辆或状态，请刷新核对")
        if outcome != "matched" or live is None:
            raise HTTPException(409, "无法核实当前接单任务、人员、车辆或状态，请刷新核对")
        live_rev = live["revision"]

    # Phase 2: Short local write txn #1 — commit or claim durable in_flight intent before remote write.
    started_at = now_fn()
    with store.connect(write=True) as conn:
        if channel == "rns" and envelope is not None:
            existing_env = conn.execute(
                "SELECT fingerprint, response_json FROM rns_envelopes WHERE event_id=? AND envelope_id=?",
                (event_id, envelope.envelope_id),
            ).fetchone()
            if existing_env is not None:
                if existing_env["fingerprint"] != envelope.fingerprint:
                    raise HTTPException(409, "信封编号已用于不同内容")
                return {**json.loads(existing_env["response_json"]), "deduplicated": True}, True

        existing_receipt, dedup, ctx2 = validate_task_action(
            conn,
            event_id,
            definitions,
            body,
            user,
            enrich_conflict=enrich_conflict,
            allow_reconcile_key=body.idempotency_key,
        )
        if dedup:
            if channel == "rns" and envelope is not None:
                rns_record = {
                    "envelope_id": envelope.envelope_id,
                    "event_id": event_id,
                    "kind": envelope.kind,
                    "status": "committed",
                    "idempotency_key": envelope.idempotency_key,
                    "deduplicated": False,
                    "result": {"receipt": existing_receipt, "deduplicated_by_key": True},
                }
                recorded = _record_rns_envelope(conn, envelope, user, rns_record, started_at)
                return recorded, bool(recorded.get("deduplicated"))
            return existing_receipt, True

        assignment2 = _assignment_from_data(ctx2["data"], ctx2["definition"]["binding"])
        if assignment2 != assignment:
            ctx2["conflict_detail"]("任务指派已变化，请刷新任务后重新确认")

        env_id = envelope.envelope_id if (channel == "rns" and envelope is not None) else None
        env_dev = envelope.device_id if (channel == "rns" and envelope is not None) else None
        env_idem = envelope.idempotency_key if (channel == "rns" and envelope is not None) else None
        env_fp = envelope.fingerprint if (channel == "rns" and envelope is not None) else None
        env_trace = dump(envelope.trace.model_dump(mode="json")) if (channel == "rns" and envelope is not None) else None

        active_j2 = active_journal_for_task(conn, event_id, task_id)
        if retrying_journal is not None:
            if (
                active_j2 is None
                or not _journal_retry_matches(
                    active_j2, body=body, user=user, fingerprint=ctx2["fingerprint"], assignment=assignment2
                )
                or active_j2["expected_foundry_revision"] != live_rev
                or active_j2["status"] == "remote_committed_local_failed"
                or (active_j2["status"] == "in_flight" and not _in_flight_stale(active_j2, bridge))
            ):
                ctx2["conflict_detail"]("该请求的跨库提交状态已变化，请刷新核对原回执")
            claimed = conn.execute("""
                UPDATE field_action_journal
                SET status='in_flight',
                    last_error=NULL,
                    updated_at=?,
                    envelope_id=COALESCE(envelope_id, ?),
                    envelope_device_id=COALESCE(envelope_device_id, ?),
                    envelope_idempotency_key=COALESCE(envelope_idempotency_key, ?),
                    envelope_fingerprint=COALESCE(envelope_fingerprint, ?),
                    envelope_trace_json=COALESCE(envelope_trace_json, ?)
                WHERE event_id=? AND idempotency_key=? AND status=? AND updated_at=?
            """, (
                started_at,
                env_id,
                env_dev,
                env_idem,
                env_fp,
                env_trace,
                event_id,
                body.idempotency_key,
                active_j2["status"],
                active_j2["updated_at"],
            ))
            if claimed.rowcount != 1:
                ctx2["conflict_detail"]("该请求的跨库提交状态已变化，请刷新核对原回执")
        else:
            if active_j2 is not None:
                ctx2["conflict_detail"]("该任务存在跨库提交结果未知的待对账请求，请先在任务联动核对原回执后再操作")

            existing_j = conn.execute(
                "SELECT status, request_fingerprint, actor FROM field_action_journal WHERE event_id=? AND idempotency_key=?",
                (event_id, body.idempotency_key),
            ).fetchone()
            if existing_j is not None:
                if existing_j["request_fingerprint"] != ctx2["fingerprint"] or existing_j["actor"] != user["actor"]:
                    raise HTTPException(409, "幂等键已用于不同身份或不同请求")
                if existing_j["status"] != "aborted":
                    ctx2["conflict_detail"]("该请求的跨库提交状态尚未完结，请刷新核对原回执")

            conn.execute("""
                INSERT INTO field_action_journal(
                    event_id, idempotency_key, task_id, ontology_id, object_type, action_type,
                    actor, actor_role, actor_name, actor_has_device, channel, envelope_id,
                    envelope_device_id, envelope_idempotency_key, envelope_fingerprint,
                    envelope_trace_json, request_fingerprint, request_json,
                    expected_ops_version, expected_driver, expected_vehicle, non_passenger,
                    expected_foundry_revision, status, receipt_id, last_error, created_at, updated_at
                ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'in_flight',NULL,NULL,?,?)
                ON CONFLICT(event_id, idempotency_key) DO UPDATE SET
                    task_id=excluded.task_id,
                    ontology_id=excluded.ontology_id,
                    object_type=excluded.object_type,
                    action_type=excluded.action_type,
                    actor=excluded.actor,
                    actor_role=excluded.actor_role,
                    actor_name=excluded.actor_name,
                    actor_has_device=excluded.actor_has_device,
                    channel=excluded.channel,
                    envelope_id=excluded.envelope_id,
                    envelope_device_id=excluded.envelope_device_id,
                    envelope_idempotency_key=excluded.envelope_idempotency_key,
                    envelope_fingerprint=excluded.envelope_fingerprint,
                    envelope_trace_json=excluded.envelope_trace_json,
                    request_fingerprint=excluded.request_fingerprint,
                    request_json=excluded.request_json,
                    expected_ops_version=excluded.expected_ops_version,
                    expected_driver=excluded.expected_driver,
                    expected_vehicle=excluded.expected_vehicle,
                    non_passenger=excluded.non_passenger,
                    expected_foundry_revision=excluded.expected_foundry_revision,
                    status='in_flight',
                    receipt_id=NULL,
                    last_error=NULL,
                    updated_at=excluded.updated_at
                WHERE field_action_journal.status='aborted'
            """, (
                event_id,
                body.idempotency_key,
                task_id,
                body.target_ref.ontology_id,
                body.target_ref.object_type,
                body.action_type,
                user["actor"],
                user["role"],
                user.get("name"),
                int("device" in user),
                channel,
                env_id,
                env_dev,
                env_idem,
                env_fp,
                env_trace,
                ctx2["fingerprint"],
                dump(body.model_dump(mode="json")),
                body.expected_version,
                assignment.driver,
                assignment.vehicle,
                int(assignment.non_passenger),
                live_rev,
                started_at,
                started_at,
            ))
            confirmed_row = conn.execute(
                "SELECT status, expected_foundry_revision FROM field_action_journal WHERE event_id=? AND idempotency_key=?",
                (event_id, body.idempotency_key),
            ).fetchone()
            if confirmed_row is None or confirmed_row["status"] != "in_flight":
                ctx2["conflict_detail"]("该请求的跨库提交状态尚未完结，请刷新核对原回执")

    # Phase 3: Remote Foundry action submission (no local DB write lock held).
    if not already_committed_remote:
        remote_outcome, remote_status, _, remote_detail = bridge.apply_mapped_transfer_action(
            event_id, body, user, expected_revision=live_rev
        )
        if remote_outcome == "rejected" and retrying_journal is not None:
            # A rejected replay alone does not prove the earlier timed-out attempt did not commit
            # (or cannot still commit). Only clear isolation when Foundry authoritatively proves
            # terminal non-execution via revision fencing and an empty dispatch-state log.
            verdict = _audit_retry_remote_state(bridge, event_id, task_id, retrying_journal)
            if verdict == "committed":
                remote_outcome = "committed"
            elif verdict == "terminally_uncommitted":
                _update_journal_status(
                    store, event_id, body.idempotency_key,
                    status="aborted", last_error=remote_detail, at=now_fn(),
                )
                raise HTTPException(remote_status or 409, remote_detail or "Foundry 拒绝当前操作")
            else:
                _update_journal_status(
                    store, event_id, body.idempotency_key,
                    status="uncertain",
                    last_error=remote_detail or "重放被拒但远端终态尚未证实，继续隔离",
                    at=now_fn(),
                )
                raise HTTPException(
                    502,
                    "原请求远端终态尚未证实，任务继续保持隔离待对账，请勿重复提交",
                )

        if remote_outcome == "rejected":
            _update_journal_status(
                store, event_id, body.idempotency_key,
                status="aborted", last_error=remote_detail, at=now_fn(),
            )
            raise HTTPException(remote_status or 409, remote_detail or "Foundry 拒绝当前操作")

        if remote_outcome == "uncertain":
            _update_journal_status(
                store, event_id, body.idempotency_key,
                status="uncertain", last_error=remote_detail, at=now_fn(),
            )
            raise HTTPException(502, "Foundry 远端提交结果未知，任务已隔离待对账，请勿重复提交")

    # Phase 4: Short local write txn #2 — commit local state, receipt, RNS envelope, and journal.
    try:
        with store.connect(write=True) as conn:
            in_flight_row = conn.execute(
                "SELECT * FROM field_action_journal WHERE event_id=? AND idempotency_key=?",
                (event_id, body.idempotency_key),
            ).fetchone()
            if in_flight_row is not None and in_flight_row["status"] == "reconciled" and in_flight_row["receipt_id"]:
                reconciled_receipt_row = conn.execute(
                    "SELECT data FROM receipts WHERE event_id=? AND id=?",
                    (event_id, in_flight_row["receipt_id"]),
                ).fetchone()
                if reconciled_receipt_row is not None:
                    reconciled_receipt = json.loads(reconciled_receipt_row["data"])
                    if channel == "rns" and envelope is not None:
                        rns_record = {
                            "envelope_id": envelope.envelope_id,
                            "event_id": event_id,
                            "kind": envelope.kind,
                            "status": "committed",
                            "idempotency_key": envelope.idempotency_key,
                            "deduplicated": False,
                            "result": {"receipt": reconciled_receipt, "deduplicated_by_key": True},
                        }
                        recorded = _record_rns_envelope(conn, envelope, user, rns_record, now_fn())
                        return recorded, bool(recorded.get("deduplicated"))
                    return reconciled_receipt, True
            if in_flight_row is None or in_flight_row["status"] != "in_flight":
                raise RuntimeError("journal entry is no longer in_flight")
            receipt, _ = execute_task_action(
                conn,
                event_id,
                definitions,
                body,
                user,
                now_fn=now_fn,
                new_id_fn=new_id_fn,
                enrich_conflict=enrich_conflict,
                allow_reconcile_key=body.idempotency_key,
            )
            finished_at = now_fn()
            rns_record = None
            if channel == "rns" and envelope is not None:
                rns_record = {
                    "envelope_id": envelope.envelope_id,
                    "event_id": event_id,
                    "kind": envelope.kind,
                    "status": "committed",
                    "idempotency_key": envelope.idempotency_key,
                    "deduplicated": False,
                    "result": {"receipt": receipt, "deduplicated_by_key": False},
                }
                rns_record = _record_rns_envelope(conn, envelope, user, rns_record, finished_at)
            stored_j = dict(in_flight_row)
            if stored_j.get("envelope_id") and (
                channel != "rns" or envelope is None or stored_j["envelope_id"] != envelope.envelope_id
            ):
                _record_stored_rns_envelope(conn, event_id, stored_j, receipt, finished_at)
            updated_j = conn.execute("""
                UPDATE field_action_journal
                SET status='reconciled', receipt_id=?, last_error=NULL, updated_at=?
                WHERE event_id=? AND idempotency_key=? AND status='in_flight'
            """, (receipt["id"], finished_at, event_id, body.idempotency_key))
            if updated_j.rowcount != 1:
                raise RuntimeError("journal transition from in_flight failed")
            mark_field_task_projected(
                conn, event_id, task_id,
                ops_version=receipt["result"]["object_version"],
                foundry_revision=live_rev + 1,
                at=finished_at,
            )
            return (rns_record if channel == "rns" else receipt), False
    except Exception as exc:
        try:
            _update_journal_status(
                store, event_id, body.idempotency_key,
                status="remote_committed_local_failed", last_error=str(exc), at=now_fn(),
                expected_status=None, exclude_status="reconciled",
            )
        except Exception:
            pass
        raise HTTPException(503, "Foundry 远端已提交但本地回执写入未确认，任务已隔离待对账") from None


def _verify_foundry_projection_prereqs(bridge, event_id: str, transfer_id: str, owner_actor: str) -> dict[str, Any]:
    """Read-only check of Foundry Event, active EventMembership, Person, and TransferLeg absence."""
    ev_ok, ev_rows = bridge.query_scoped_rows("Event", where={"id": event_id}, select=["id"], limit=2)
    event_verified = (
        ev_ok
        and len(ev_rows) == 1
        and ev_rows[0].get("ref") == {"type": "Event", "id": event_id}
        and (ev_rows[0].get("properties") or {}).get("id") == event_id
    )

    mem_ok, mem_rows = bridge.query_scoped_rows(
        "EventMembership",
        where={"eventId": event_id, "personId": owner_actor},
        select=["id", "eventId", "personId", "role", "suspended"],
        limit=2,
    )
    membership_id = None
    member_verified = False
    if mem_ok and len(mem_rows) == 1:
        props = mem_rows[0].get("properties") or {}
        mid = props.get("id")
        if (
            isinstance(mid, str)
            and mid
            and mem_rows[0].get("ref") == {"type": "EventMembership", "id": mid}
            and props.get("eventId") == event_id
            and props.get("personId") == owner_actor
            and props.get("suspended") is False
            and props.get("role") in ASSIGNABLE_ROLES
        ):
            membership_id = mid
            member_verified = True

    person_ok, person_rows = bridge.query_scoped_rows("Person", where={"id": owner_actor}, select=["id"], limit=2)
    person_verified = (
        person_ok
        and len(person_rows) == 1
        and person_rows[0].get("ref") == {"type": "Person", "id": owner_actor}
        and (person_rows[0].get("properties") or {}).get("id") == owner_actor
    )

    leg_ok, leg_rows = bridge.query_scoped_rows(
        "TransferLeg",
        where={"id": transfer_id},
        select=["id", "eventId", "driverId", "vehicleId", "dispatchState", "sourceSystem", "sourceId"],
        limit=2,
    )
    return {
        "eventVerified": event_verified,
        "memberVerified": member_verified and person_verified,
        "personVerified": person_verified,
        "membershipId": membership_id,
        "legQueryOk": leg_ok,
        "existingLegs": leg_rows,
    }


def inspect_pending_projection(store, bridge, event_id: str, transfer_id: str, local: dict[str, Any]) -> dict[str, Any]:
    """Build an auditable read-only pending-projection reconciliation view for an Ops field task."""
    with store.connect() as conn:
        receipt = verify_dispatch_receipt(conn, event_id, transfer_id, local["owner"])
        journal = active_journal_for_task(conn, event_id, transfer_id)
    prereqs = _verify_foundry_projection_prereqs(bridge, event_id, transfer_id, local["owner"])

    blockers: list[str] = []
    if receipt is None:
        blockers.append("缺少已提交的原派单回执，暂缓投影")
    if local["state"] != "assigned":
        blockers.append("任务当前状态不是待接单，请先人工核对")
    if local["vehicle"] is not None or local["passengers"] != 0:
        blockers.append("现场任务车辆或载客字段与非载客派单不一致，请核对")
    if journal is not None:
        blockers.append("存在未结跨库对账记录，请先核对原请求")
    if not prereqs["eventVerified"]:
        blockers.append("Foundry 尚未核实当前活动记录")
    if not prereqs["memberVerified"]:
        blockers.append("Foundry 尚未核实负责人的有效活动成员资格（禁止自动绑定人员）")
    if not prereqs["legQueryOk"]:
        blockers.append("无法确认 Foundry 任务投影是否存在")
    elif prereqs["existingLegs"]:
        blockers.append("Foundry 已存在同编号任务记录，请刷新核对避免重复创建")

    can_project = not blockers
    return {
        "state": "pending_projection",
        "canProject": can_project,
        "canCommitLocalReceipt": False,
        "canAbortUncommitted": False,
        "dispatchReceiptId": receipt["id"] if receipt else None,
        "dispatchIdempotencyKey": receipt["idempotency_key"] if receipt else None,
        "opsTaskId": transfer_id,
        "opsOwner": local["owner"],
        "opsVehicle": local["vehicle"],
        "opsVersion": local["version"],
        "opsStatus": local["state"],
        "foundryRevision": None,
        "foundryState": None,
        "foundryDriver": None,
        "foundryVehicle": None,
        "pendingAction": None,
        "checks": {
            "dispatchReceiptVerified": receipt is not None,
            "foundryEventVerified": prereqs["eventVerified"],
            "foundryMemberVerified": prereqs["memberVerified"],
            "foundryProjectionExists": bool(prereqs["existingLegs"]),
        },
        "blockers": blockers,
    }


def _matching_state_log(logs: list[dict[str, Any]], *, task_id: str, request_id: str, action_type: str) -> bool:
    expected_action = FOUNDRY_RESPONSE_ACTION.get(action_type)
    expected_state = TARGET_DISPATCH_STATE.get(action_type)
    if not expected_action or not expected_state or len(logs) != 1:
        return False
    row = logs[0]
    props = row.get("properties") if isinstance(row, dict) else None
    if not isinstance(props, dict):
        return False
    log_id = props.get("id")
    if isinstance(log_id, str) and log_id and row.get("ref") != {"type": "TransferLegDispatchStateLog", "id": log_id}:
        return False
    return (
        props.get("processId") == task_id
        and props.get("property") == "dispatchState"
        and props.get("oldState") == "assigned"
        and props.get("newState") == expected_state
        and props.get("action") == expected_action
        and props.get("requestId") == request_id
    )


def inspect_uncertain_journal(
    store,
    bridge,
    event_id: str,
    transfer_id: str,
    local: dict[str, Any],
    journal: dict[str, Any],
) -> dict[str, Any]:
    """Read-only reconciliation audit for an unresolved cross-DB task action."""
    req_id = journal["idempotency_key"]
    expected_rev = journal["expected_foundry_revision"]
    expected_driver = journal["expected_driver"]
    expected_vehicle = journal["expected_vehicle"]
    expected_ops_version = journal["expected_ops_version"]
    action_type = journal["action_type"]
    target_state = TARGET_DISPATCH_STATE.get(action_type)

    with store.connect() as conn:
        existing_receipt = conn.execute(
            "SELECT id FROM receipts WHERE event_id=? AND idempotency_key=?",
            (event_id, req_id),
        ).fetchone()

    leg_ok, leg_rows = bridge.query_scoped_rows(
        "TransferLeg",
        where={"id": transfer_id, "eventId": event_id},
        select=["id", "eventId", "driverId", "vehicleId", "dispatchState"],
        limit=2,
    )
    log_ok, log_rows = bridge.query_dispatch_state_log(transfer_id, req_id)

    live_leg = None
    if leg_ok and len(leg_rows) == 1:
        cand = leg_rows[0]
        if (
            isinstance(cand, dict)
            and cand.get("ref") == {"type": "TransferLeg", "id": transfer_id}
            and type(cand.get("revision")) is int
            and cand["revision"] >= 1
            and isinstance(cand.get("properties"), dict)
            and cand["properties"].get("id") == transfer_id
            and cand["properties"].get("eventId") == event_id
        ):
            live_leg = cand

    live_props = live_leg["properties"] if live_leg else {}
    if live_leg and "vehicleId" not in live_props and not journal["non_passenger"]:
        live_leg = None
        live_props = {}
    live_rev = live_leg["revision"] if live_leg else None
    live_state = live_props.get("dispatchState") if live_leg else None
    live_driver = live_props.get("driverId") if live_leg else None
    live_vehicle = live_props.get("vehicleId") if live_leg else None

    local_matches = (
        existing_receipt is None
        and local["version"] == expected_ops_version
        and local["state"] == "assigned"
        and local["owner"] == expected_driver
        and local["vehicle"] == expected_vehicle
    )
    remote_assignment_matches = (
        live_leg is not None
        and live_driver == expected_driver
        and live_vehicle == expected_vehicle
    )

    normalized_req_id = bridge._normalize_request_id(req_id)
    remote_log_matched = bool(
        log_ok and _matching_state_log(log_rows, task_id=transfer_id, request_id=normalized_req_id, action_type=action_type)
    )
    remote_commit_proven = bool(
        remote_assignment_matches
        and live_rev == expected_rev + 1
        and live_state == target_state
        and (journal["status"] == "remote_committed_local_failed" or remote_log_matched)
    )
    in_flight_active = journal["status"] == "in_flight" and not _in_flight_stale(journal, bridge)
    # Absence of a committed state log at expected_rev only proves the request has not committed yet,
    # not that an in-flight/timed-out request cannot still commit. Only a strictly higher Foundry
    # revision (fencing expectedRevision) with dispatchState still 'assigned' and an empty state log
    # provides terminal proof that the original request neither committed nor can ever commit.
    remote_uncommitted_proven = bool(
        remote_assignment_matches
        and live_rev is not None
        and live_rev > expected_rev
        and live_state == "assigned"
        and journal["status"] != "remote_committed_local_failed"
        and not in_flight_active
        and log_ok
        and len(log_rows) == 0
    )

    can_commit_local = bool(local_matches and remote_commit_proven)
    can_abort_uncommitted = bool(local_matches and remote_uncommitted_proven)

    blockers: list[str] = []
    if not local_matches:
        blockers.append("本地 Ops 任务版本、指派或回执已变化，无法自动对账")
    if live_leg is None:
        blockers.append("无法从 Foundry 核实唯一的任务对象与版本")
    elif not remote_assignment_matches:
        blockers.append("Foundry 负责人或车辆已偏离原请求，禁止自动对账或改派")
    elif live_rev == expected_rev + 1 and live_state == target_state and not remote_commit_proven:
        blockers.append("Foundry 状态已变化，但未核实原请求编号对应的提交记录，禁止凭状态伪造本地回执")
    elif live_rev == expected_rev and live_state == "assigned":
        if journal["status"] == "remote_committed_local_failed":
            blockers.append("日志记录远端曾成功但当前远端版本未前进，请人工核对两端审计记录")
        elif in_flight_active:
            blockers.append("原请求仍在跨库提交窗口内，暂不允许解除隔离，请稍候重新核对")
        else:
            blockers.append("Foundry 仍停留在原版本且暂无提交日志，但缺少远端终态未执行证据（原请求可能仍在远端执行），继续保持隔离；可由原请求人重放同一请求编号或待远端版本推进后核对")
    elif live_rev is not None and live_rev > expected_rev and live_state == "assigned" and not remote_uncommitted_proven:
        if journal["status"] == "remote_committed_local_failed":
            blockers.append("日志记录远端曾成功但远端仍停留在待接单，请人工核对两端审计记录")
        elif in_flight_active:
            blockers.append("原请求仍在跨库提交窗口内，暂不允许解除隔离，请稍候重新核对")
        else:
            blockers.append("无法确认 Foundry 过程日志中不存在该请求，继续保持隔离")
    elif not remote_commit_proven and not remote_uncommitted_proven:
        blockers.append("Foundry 版本或状态与原请求预期不符，继续隔离待人工核对")

    return {
        "state": "uncertain_outcome",
        "canProject": False,
        "canCommitLocalReceipt": can_commit_local,
        "canAbortUncommitted": can_abort_uncommitted,
        "dispatchReceiptId": None,
        "dispatchIdempotencyKey": None,
        "opsTaskId": transfer_id,
        "opsOwner": local["owner"],
        "opsVehicle": local["vehicle"],
        "opsVersion": local["version"],
        "opsStatus": local["state"],
        "foundryRevision": live_rev,
        "foundryState": live_state,
        "foundryDriver": live_driver,
        "foundryVehicle": live_vehicle,
        "pendingAction": {
            "idempotencyKey": req_id,
            "actionType": action_type,
            "actor": journal["actor"],
            "channel": journal["channel"],
            "envelopeId": journal["envelope_id"],
            "journalStatus": journal["status"],
            "expectedOpsVersion": expected_ops_version,
            "expectedFoundryRevision": expected_rev,
            "expectedDriver": expected_driver,
            "expectedVehicle": expected_vehicle,
            "updatedAt": journal["updated_at"],
        },
        "checks": {
            "localMatchesOriginal": local_matches,
            "remoteAssignmentMatches": remote_assignment_matches,
            "remoteRequestProven": remote_commit_proven,
            "remoteUncommittedProven": remote_uncommitted_proven,
            "stateLogVerified": log_ok,
        },
        "blockers": blockers,
    }


def reconcile_project_field_task(
    store,
    definitions: dict,
    bridge,
    event_id: str,
    transfer_id: str,
    local: dict[str, Any],
    *,
    dispatch_receipt_id: str,
    user: dict[str, Any],
    now_fn,
    snapshot_fn,
) -> dict[str, Any]:
    """Explicit dispatcher-confirmed projection of a pending Ops field task into Foundry."""
    with store.connect() as conn:
        if active_journal_for_task(conn, event_id, transfer_id) is not None:
            raise HTTPException(409, "任务存在未结跨库对账记录，不能执行投影")
        receipt = verify_dispatch_receipt(
            conn, event_id, transfer_id, local["owner"], dispatch_receipt_id=dispatch_receipt_id
        )
    if (
        receipt is None
        or not local.get("field_response")
        or local["state"] != "assigned"
        or local["vehicle"] is not None
        or local["passengers"] != 0
    ):
        raise HTTPException(409, "原派单回执、任务状态或非载客属性未核实，无法投影")

    prereqs = _verify_foundry_projection_prereqs(bridge, event_id, transfer_id, local["owner"])
    if not prereqs["eventVerified"] or not prereqs["memberVerified"] or not prereqs["membershipId"]:
        raise HTTPException(409, "Foundry 尚未核实该活动或负责人的有效成员资格，禁止自动绑定或投影")
    if not prereqs["legQueryOk"]:
        raise HTTPException(503, "无法核实 Foundry 任务投影状态，请重试")

    existing = prereqs["existingLegs"]
    if len(existing) > 1:
        raise HTTPException(409, "Foundry 存在多条同编号任务记录，禁止投影")
    if len(existing) == 1:
        leg = existing[0]
        props = leg.get("properties") or {}
        rev = leg.get("revision")
        if (
            leg.get("ref") != {"type": "TransferLeg", "id": transfer_id}
            or type(rev) is not int
            or rev < 1
            or props.get("eventId") != event_id
            or props.get("driverId") != local["owner"]
            or props.get("vehicleId") is not None
            or props.get("dispatchState") != "assigned"
            or props.get("sourceSystem") != "golf_ops"
            or props.get("sourceId") != transfer_id
        ):
            raise HTTPException(409, "Foundry 已存在不一致的同编号任务，请人工核对")
        with store.connect(write=True) as conn:
            if snapshot_fn(conn) != local:
                raise HTTPException(409, "任务在核对期间已变化，请刷新")
            mark_field_task_projected(
                conn, event_id, transfer_id,
                ops_version=local["version"], foundry_revision=rev, at=now_fn(),
            )
        return {"projected": True, "foundryRevision": rev, "reused": True}

    occurred_at = local["dispatched_at"] or _utc_now()
    req_id = f"field-project:{event_id}:{transfer_id}:{dispatch_receipt_id}"[:128]
    # TocOperations CreateTransferLeg requires passengers >= 1; Ops marks this as non-passenger field task.
    leg_input = {
        "id": transfer_id,
        "event": {"type": "Event", "id": event_id},
        "driverMembership": {"type": "EventMembership", "id": prereqs["membershipId"]},
        "driver": {"type": "Person", "id": local["owner"]},
        "title": local["title"],
        "passengers": 1,
        "sourceSystem": "golf_ops",
        "sourceId": transfer_id,
        "sourceVersion": f"v{local['version']}",
        "occurredAt": occurred_at,
        "recordedAt": occurred_at,
        "confirmationState": "confirmed",
    }
    extra_headers = {
        "X-TOC-Actor": str(user.get("actor", "dispatcher")),
        "X-TOC-Role": str(user.get("role", "dispatcher")),
    }
    try:
        status, resp = bridge._post_gateway(
            "/ontology/actions",
            {
                "ontology": bridge.settings.ontology_id,
                "action": "CreateTransferLeg",
                "input": leg_input,
                "requestId": req_id,
            },
            extra_headers=extra_headers,
        )
    except Exception:
        raise HTTPException(503, "Foundry 投影结果未确认，请重新读取核对") from None
    if status in (400, 401, 403, 404, 409, 422):
        detail = (resp.get("detail") or resp.get("message") or resp.get("error")) if isinstance(resp, dict) else None
        raise HTTPException(409, detail or "Foundry 拒绝创建任务投影")
    if not (200 <= status < 300):
        raise HTTPException(503, "Foundry 投影结果未确认，请重新读取核对")

    # Independent readback from Foundry before marking local sync state projected.
    leg_ok, leg_rows = bridge.query_scoped_rows(
        "TransferLeg",
        where={"id": transfer_id, "eventId": event_id},
        select=["id", "eventId", "driverId", "vehicleId", "dispatchState", "sourceSystem", "sourceId"],
        limit=2,
    )
    if not leg_ok or len(leg_rows) != 1:
        raise HTTPException(503, "Foundry 投影回读未确认，请重新读取核对")
    leg = leg_rows[0]
    props = leg.get("properties") or {}
    rev = leg.get("revision")
    if (
        leg.get("ref") != {"type": "TransferLeg", "id": transfer_id}
        or type(rev) is not int
        or rev < 1
        or props.get("eventId") != event_id
        or props.get("driverId") != local["owner"]
        or props.get("vehicleId") is not None
        or props.get("dispatchState") != "assigned"
        or props.get("sourceSystem") != "golf_ops"
        or props.get("sourceId") != transfer_id
    ):
        raise HTTPException(409, "Foundry 投影回读字段不一致，请人工核对")

    with store.connect(write=True) as conn:
        if snapshot_fn(conn) != local:
            raise HTTPException(409, "任务在投影期间已变化，请刷新核对")
        mark_field_task_projected(
            conn, event_id, transfer_id,
            ops_version=local["version"], foundry_revision=rev, at=now_fn(),
        )
    return {"projected": True, "foundryRevision": rev, "reused": False}


def reconcile_commit_local_receipt(
    store,
    definitions: dict,
    bridge,
    event_id: str,
    transfer_id: str,
    local: dict[str, Any],
    *,
    idempotency_key: str,
    foundry_revision: int,
    now_fn,
    new_id_fn,
    snapshot_fn,
) -> dict[str, Any]:
    """Commit local Ops receipt only after verifying original requestId committed in Foundry."""
    with store.connect() as conn:
        journal = active_journal_for_task(conn, event_id, transfer_id)
    if journal is None or journal["idempotency_key"] != idempotency_key:
        raise HTTPException(409, "找不到匹配的待对账请求记录，请刷新核对")

    audit = inspect_uncertain_journal(store, bridge, event_id, transfer_id, local, journal)
    if not audit["canCommitLocalReceipt"] or audit["foundryRevision"] != foundry_revision:
        raise HTTPException(409, "未满足原请求回执对账条件，禁止补写本地记录")

    action_input = ActionInput.model_validate_json(journal["request_json"])
    originator: dict[str, Any] = {"actor": journal["actor"], "role": journal["actor_role"]}
    if journal.get("actor_name"):
        originator["name"] = journal["actor_name"]
    if journal.get("actor_has_device"):
        originator["device"] = "reconciled"

    with store.connect(write=True) as conn:
        if snapshot_fn(conn) != local:
            raise HTTPException(409, "本地任务状态已变化，请刷新核对")
        current_j = active_journal_for_task(conn, event_id, transfer_id)
        if current_j is None or current_j["idempotency_key"] != idempotency_key:
            raise HTTPException(409, "待对账记录已变化，请刷新核对")
        receipt, _ = execute_task_action(
            conn,
            event_id,
            definitions,
            action_input,
            originator,
            now_fn=now_fn,
            new_id_fn=new_id_fn,
            enrich_conflict=False,
            allow_reconcile_key=idempotency_key,
        )
        at = now_fn()
        if current_j["channel"] == "rns" and current_j.get("envelope_id"):
            env_idem_key = current_j.get("envelope_idempotency_key") or idempotency_key
            env_fp = current_j.get("envelope_fingerprint") or current_j["request_fingerprint"]
            existing_env = conn.execute(
                "SELECT fingerprint FROM rns_envelopes WHERE event_id=? AND envelope_id=?",
                (event_id, current_j["envelope_id"]),
            ).fetchone()
            if existing_env is not None:
                if existing_env["fingerprint"] != env_fp:
                    raise HTTPException(409, "原 RNS 信封编号已用于不同内容，请人工核对")
            else:
                rns_record = {
                    "envelope_id": current_j["envelope_id"],
                    "event_id": event_id,
                    "kind": "task",
                    "status": "committed",
                    "idempotency_key": env_idem_key,
                    "deduplicated": False,
                    "result": {"receipt": receipt, "deduplicated_by_key": False},
                }
                conn.execute(
                    "INSERT INTO rns_envelopes VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                    (
                        event_id,
                        current_j["envelope_id"],
                        "task",
                        current_j["actor"],
                        current_j.get("envelope_device_id") or "reconciled",
                        env_idem_key,
                        env_fp,
                        "committed",
                        dump(rns_record),
                        current_j.get("envelope_trace_json") or "{}",
                        at,
                    ),
                )
        updated_j = conn.execute("""
            UPDATE field_action_journal
            SET status='reconciled', receipt_id=?, last_error=NULL, updated_at=?
            WHERE event_id=? AND idempotency_key=? AND status IN ('in_flight','uncertain','remote_committed_local_failed')
        """, (receipt["id"], at, event_id, idempotency_key))
        if updated_j.rowcount != 1:
            raise HTTPException(409, "待对账记录已变化，请刷新核对")
        mark_field_task_projected(
            conn, event_id, transfer_id,
            ops_version=receipt["result"]["object_version"],
            foundry_revision=foundry_revision,
            at=at,
        )
    return {"reconciled": True, "receiptId": receipt["id"], "opsVersion": receipt["result"]["object_version"]}


def reconcile_abort_uncommitted(
    store,
    bridge,
    event_id: str,
    transfer_id: str,
    local: dict[str, Any],
    *,
    idempotency_key: str,
    foundry_revision: int,
    now_fn,
    snapshot_fn,
) -> dict[str, Any]:
    """Clear an uncertain hold only after positively proving Foundry never advanced past expected revision."""
    with store.connect() as conn:
        journal = active_journal_for_task(conn, event_id, transfer_id)
    if journal is None or journal["idempotency_key"] != idempotency_key:
        raise HTTPException(409, "找不到匹配的待对账请求记录，请刷新核对")

    audit = inspect_uncertain_journal(store, bridge, event_id, transfer_id, local, journal)
    if not audit["canAbortUncommitted"] or audit["foundryRevision"] != foundry_revision:
        raise HTTPException(409, "无法证实远端未提交，继续保持隔离待人工核对")

    with store.connect(write=True) as conn:
        if snapshot_fn(conn) != local:
            raise HTTPException(409, "本地任务状态已变化，请刷新核对")
        current_j = active_journal_for_task(conn, event_id, transfer_id)
        if (
            current_j is None
            or current_j["idempotency_key"] != idempotency_key
            or current_j["status"] == "remote_committed_local_failed"
            or (current_j["status"] == "in_flight" and not _in_flight_stale(current_j, bridge))
        ):
            raise HTTPException(409, "待对账记录已变化或仍在提交窗口内，请刷新核对")
        updated_j = conn.execute("""
            UPDATE field_action_journal
            SET status='aborted', last_error='已核实远端版本推进且原请求未提交，解除隔离', updated_at=?
            WHERE event_id=? AND idempotency_key=? AND status IN ('in_flight','uncertain')
        """, (now_fn(), event_id, idempotency_key))
        if updated_j.rowcount != 1:
            raise HTTPException(409, "待对账记录已变化，请刷新核对")
    return {"aborted": True, "opsVersion": local["version"]}
