#!/usr/bin/env python3
"""Plan the Hong Kong 3.1.4 demo configuration locally. Only --apply contacts Foundry."""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Callable

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from app.foundry_bridge import FoundryBridge, FoundryBridgeSettings  # noqa: E402

WORKFLOW_FLIGHT_DELAY = "TOC · Flight Delay Alert Workflow"
WORKFLOW_HOTEL_HOLD = "TOC · Unconfirmed Hotel Hold Workflow"

RULE_FLIGHT_DELAY = "TOC · HKIA Flight Delay Alert"
RULE_DRIVER_SLA = "TOC · Driver Acknowledge SLA Watch (15m)"
RULE_HOTEL_HOLD = "TOC · Unconfirmed Hotel Booking Watch"

SCENARIO_PLAN_A = "方案 A · 原车等待延误航班 (+45m 推迟接机)"
SCENARIO_PLAN_B = "方案 B · 紧急改派备用车 (B02 演练备用车)"

DEFAULT_EVENT_ID = "golf-hkg-arrivals-demo"
PLAN_A_TRANSFER_ID = "dispatch-time-001"
PLAN_B_TRANSFER_ID = "dispatch-time-001"
PLAN_B_SPARE_VEHICLE_ID = "demo-car-spare"
PLAN_B_ALT_VEHICLE_ID = "demo-car-time"
HttpCallable = Callable[[str, str, dict[str, Any] | None, dict[str, str], float], tuple[int, dict[str, Any]]]


def _default_http_call(
    method: str,
    url: str,
    payload: dict[str, Any] | None,
    headers: dict[str, str],
    timeout_s: float,
) -> tuple[int, dict[str, Any]]:
    data = (
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if payload is not None
        else None
    )
    req_headers = {"User-Agent": "toc-foundry-bridge/2.0", **headers}
    if data is not None and "Content-Type" not in req_headers:
        req_headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, json.loads(raw) if raw else {}
    except urllib.error.HTTPError as err:
        err.close()
        return err.code, {}


def build_workflow_definitions(ontology_id: str, event_id: str = DEFAULT_EVENT_ID) -> list[dict[str, Any]]:
    """Build valid Foundry v0.3.0 `save_workflow` payloads for TOC Automate rules."""
    return [
        {
            "_ontology": ontology_id,
            "revision": 0,
            "name": WORKFLOW_FLIGHT_DELAY,
            "description": "Emits an urgent operational channel alert when an HKIA FlightObservation reports delayed status.",
            "steps": [
                {
                    "name": "postDelayAlert",
                    "action": "PostChannelMessage",
                    "input": {
                        "id": {"property": "id"},
                        "event": {"literal": {"type": "Event", "id": event_id}},
                        "channel": {"literal": "automate-flight-alerts"},
                        "senderActor": {"literal": "foundry-automate"},
                        "body": {"literal": "Automate alert: HKIA flight delayed; review linked TransferLeg pickup schedule."},
                        "severity": {"literal": "urgent"},
                        "sentAt": {"property": "recordedAt"},
                        "sourceSystem": {"literal": "foundry_automate"},
                        "sourceId": {"property": "id"},
                        "occurredAt": {"property": "recordedAt"},
                        "recordedAt": {"property": "recordedAt"},
                    },
                }
            ],
        },
        {
            "_ontology": ontology_id,
            "revision": 0,
            "name": WORKFLOW_HOTEL_HOLD,
            "description": "Emits a warning channel reminder when a HotelStay remains unconfirmed.",
            "steps": [
                {
                    "name": "postHotelReminder",
                    "action": "PostChannelMessage",
                    "input": {
                        "id": {"property": "id"},
                        "event": {"literal": {"type": "Event", "id": event_id}},
                        "channel": {"literal": "automate-hotel-watch"},
                        "senderActor": {"literal": "foundry-automate"},
                        "body": {"literal": "Automate reminder: HotelStay room hold is still unconfirmed before player check-in."},
                        "severity": {"literal": "warning"},
                        "sentAt": {"property": "recordedAt"},
                        "sourceSystem": {"literal": "foundry_automate"},
                        "sourceId": {"property": "id"},
                        "occurredAt": {"property": "recordedAt"},
                        "recordedAt": {"property": "recordedAt"},
                    },
                }
            ],
        },
    ]


def build_rule_definitions(
    ontology_id: str,
    workflow_ids: dict[str, str | None],
) -> list[dict[str, Any]]:
    """Build the 3 enabled Foundry v0.3.0 `save_rule` payloads."""
    return [
        {
            "_ontology": ontology_id,
            "revision": 0,
            "name": RULE_FLIGHT_DELAY,
            "enabled": True,
            "workflow": workflow_ids[WORKFLOW_FLIGHT_DELAY],
            "query": {
                "type": "FlightObservation",
                "where": {"eventId": DEFAULT_EVENT_ID, "flightStatus": "delayed"},
            },
        },
        {
            "_ontology": ontology_id,
            "revision": 0,
            "name": RULE_DRIVER_SLA,
            "enabled": True,
            "process": {
                "type": "TransferLegDispatchStateLog",
                "to": "assigned",
                "dwellSeconds": 900,
            },
            "notify": {
                "message": "TransferLeg assigned >15m without driver acknowledgement; follow up or reassign.",
            },
        },
        {
            "_ontology": ontology_id,
            "revision": 0,
            "name": RULE_HOTEL_HOLD,
            "enabled": True,
            "workflow": workflow_ids[WORKFLOW_HOTEL_HOLD],
            "query": {
                "type": "HotelStay",
                "where": {"eventId": DEFAULT_EVENT_ID, "confirmed": False},
            },
        },
    ]


class ProvisionError(Exception):
    """Contains a step name only, never a server response or a credential."""


def _rows(body, key):
    if isinstance(body, dict):
        if body.get("cursor") or body.get("hasMore"):
            raise ProvisionError("incomplete_" + key)
        body = body.get(key, body.get("items"))
    if not isinstance(body, list) or not all(isinstance(row, dict) for row in body):
        raise ProvisionError(key)
    return body


def _scenario_actions(leg):
    props = leg.get("properties", leg)
    ref = leg.get("ref", {"type": "TransferLeg", "id": leg.get("id")})
    if (ref != {"type": "TransferLeg", "id": PLAN_A_TRANSFER_ID} or not isinstance(props, dict)
            or props.get("id", PLAN_A_TRANSFER_ID) != PLAN_A_TRANSFER_ID
            or props.get("eventId") != DEFAULT_EVENT_ID
            or type(leg.get("revision")) is not int or leg["revision"] < 1):
        raise ProvisionError("demo_transfer")
    try:
        start = datetime.fromisoformat(str(props["pickupAt"]).replace("Z", "+00:00"))
    except (KeyError, ValueError):
        raise ProvisionError("pickup_time") from None
    if start.tzinfo is None:
        raise ProvisionError("pickup_time")

    def at(minutes):
        return (start + timedelta(minutes=minutes)).isoformat().replace("+00:00", "Z")

    common = {"transfer": {"type": "TransferLeg", "id": PLAN_A_TRANSFER_ID}, "expectedRevision": leg["revision"]}
    current = props.get("vehicleId")
    target = PLAN_B_ALT_VEHICLE_ID if current == PLAN_B_SPARE_VEHICLE_ID else PLAN_B_SPARE_VEHICLE_ID
    vehicle = {"type": "Vehicle", "id": target}
    swap = {
        **common, "vehicle": vehicle,
        "allocations": [{"allocation": PLAN_B_TRANSFER_ID, "resource": vehicle, "start": at(0), "end": at(120)}],
    }
    if current:
        swap["previousVehicle"] = {"type": "Vehicle", "id": current}
    return {
        SCENARIO_PLAN_A: ("a", "ReschedulePickup", {**common, "pickupAt": at(45)}),
        SCENARIO_PLAN_B: ("b", "ReplaceVehicle" if current else "AssignVehicle", swap),
    }


def provision_for_principal(
    *,
    gateway_url: str,
    token: str,
    ontology_id: str = "TocOperations",
    host_header: str | None = None,
    timeout_s: float = 15.0,
    dry_run: bool = True,
    include_owner_wide_sla: bool = False,
    http_call: HttpCallable = _default_http_call,
) -> dict[str, Any]:
    """Create missing demo definitions. Never merge, approve or dispatch a Scenario."""
    base = gateway_url.rstrip("/")
    headers = {"Authorization": f"Bearer {token}"}
    if host_header:
        headers["Host"] = host_header

    def call(path, payload=None):
        status, body = http_call("GET" if payload is None else "POST", base + path, payload, headers, timeout_s)
        if not 200 <= status < 300:
            raise ProvisionError(f"{path} HTTP {status}")
        return body

    def inventory(key):
        body = (call("/ontology/scenarios?ontology=TocOperations") if key == "scenarios"
                else call("/ontology/services/" + key, {"_ontology": ontology_id}))
        result = {}
        for row in _rows(body, key):
            name = row.get("name")
            if not name or not row.get("id") or name in result:
                raise ProvisionError(key)
            result[name] = row
        return result

    summary = {key: {"created": [], "existing": []} for key in ("workflows", "rules", "scenarios")}
    summary["errors"] = []

    def check_definitions(key, definitions):
        # v0.3.0 lists workflow/rule fields at top level alongside runtime metadata.
        metadata = {"id", "revision", "publication", "lastScan", "error", "_ontology"}
        for definition in definitions:
            row = existing[key].get(definition["name"])
            if not row:
                continue
            actual = {k: v for k, v in row.items() if k not in metadata}
            expected = {k: v for k, v in definition.items() if k not in metadata}
            if actual != expected or row.get("error"):
                raise ProvisionError("incompatible_" + key)

    def check_scenario(name, scenario_id, inputs):
        detail = call(f"/ontology/scenarios/{scenario_id}?ontology=TocOperations")
        if (not isinstance(detail, dict) or detail.get("id") != scenario_id or detail.get("name") != name
                or detail.get("state") != "open" or detail.get("conflicts") is not False):
            raise ProvisionError("incompatible_scenarios")
        changes = detail.get("objects")
        if (not isinstance(changes, list) or len(changes) != 1 or not isinstance(changes[0], dict)
                or changes[0].get("ref") != inputs["transfer"]):
            raise ProvisionError("incompatible_scenarios")
        after = changes[0].get("after")
        field, expected = (("pickupAt", inputs["pickupAt"]) if "pickupAt" in inputs
                           else ("vehicleId", inputs["vehicle"]["id"]))
        if (not isinstance(after, dict) or after.get("eventId") != DEFAULT_EVENT_ID
                or after.get(field) != expected or changes[0].get("editedFields") != [field]):
            raise ProvisionError("incompatible_scenarios")

    def save(key, path, definitions):
        for definition in definitions:
            name = definition["name"]
            if name in existing[key]:
                summary[key]["existing"].append({"name": name, "id": existing[key][name]["id"]})
                continue
            result = call("/ontology/services/" + path, definition)
            if not isinstance(result, dict) or not result.get("id"):
                raise ProvisionError(path)
            existing[key][name] = result
            summary[key]["created"].append({"name": name, "id": result["id"]})

    if ontology_id != "TocOperations":
        raise ValueError("Only the TocOperations demo is supported")

    def planned_rules(workflows):
        # ProcessLog rules have no event filter in Foundry 0.3.0. Object rules do.
        workflow_ids = {name: workflows.get(name, {}).get("id")
                        for name in (WORKFLOW_FLIGHT_DELAY, WORKFLOW_HOTEL_HOLD)}
        return [rule for rule in build_rule_definitions(ontology_id, workflow_ids)
                if include_owner_wide_sla or rule["name"] != RULE_DRIVER_SLA]

    if dry_run:
        return {
            "dry_run": True,
            "owner_wide_sla": {"name": RULE_DRIVER_SLA, "included": include_owner_wide_sla},
            "workflows": build_workflow_definitions(ontology_id),
            "rules": planned_rules({
                WORKFLOW_FLIGHT_DELAY: {"id": "<flight-workflow>"}, WORKFLOW_HOTEL_HOLD: {"id": "<hotel-workflow>"},
            }),
            "scenarios": [SCENARIO_PLAN_A, SCENARIO_PLAN_B],
            "errors": [],
        }

    try:
        identity = call("/identity")
        if not isinstance(identity, dict) or not identity.get("owner"):
            raise ProvisionError("identity")
        owner = str(identity["owner"])[:16]
        existing = {k: inventory(k) for k in ("workflows", "rules", "scenarios")}
        # Read the demo event, revision and pickup time before creating anything.
        body = call("/ontology/query", {
            "ontology": ontology_id,
            "query": {"type": "TransferLeg", "where": {"id": PLAN_A_TRANSFER_ID}, "limit": 1},
        })
        rows = _rows(body, "objects")
        if len(rows) != 1:
            raise ProvisionError("demo_transfer")
        plans = _scenario_actions(rows[0])
        workflows = build_workflow_definitions(ontology_id)
        check_definitions("workflows", workflows)
        check_definitions("rules", planned_rules(existing["workflows"]))
        for name, (_, _, inputs) in plans.items():
            if name in existing["scenarios"]:
                check_scenario(name, existing["scenarios"][name]["id"], inputs)
        save("workflows", "save_workflow", workflows)
        save("rules", "save_rule", planned_rules(existing["workflows"]))
        for name, (tag, action, inputs) in plans.items():
            if name in existing["scenarios"]:
                summary["scenarios"]["existing"].append({"name": name, "id": existing["scenarios"][name]["id"]})
                continue
            draft = call("/ontology/scenarios", {
                "ontology": ontology_id, "requestId": f"toc-scen-{tag}-{owner}",
                "name": name, "kind": "persisted", "description": name,
            })
            if not isinstance(draft, dict) or not draft.get("id"):
                raise ProvisionError("create_scenario")
            call("/ontology/actions", {
                "ontology": ontology_id, "scenarioId": draft["id"], "action": action,
                "input": inputs, "requestId": f"toc-scen-{tag}-act-{owner}",
            })
            check_scenario(name, draft["id"], inputs)
            summary["scenarios"]["created"].append({"name": name, "id": draft["id"], "staged_action": action})
    except ProvisionError as exc:
        summary["errors"].append({"step": str(exc)})
    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--apply", action="store_true", help="Write missing definitions into the configured HK demo")
    mode.add_argument("--dry-run", action="store_true", help="Print offline plan (default)")
    parser.add_argument("--include-owner-wide-sla", action="store_true",
                        help="Include driver SLA notifications for ALL visible events of each owner")
    parser.add_argument("--tokens-env", help="Comma-separated environment variable names, one per principal")
    args = parser.parse_args(argv)
    if not args.apply:
        print(json.dumps(provision_for_principal(
            gateway_url="", token="", include_owner_wide_sla=args.include_owner_wide_sla,
        ), ensure_ascii=False, indent=2))
        return 0

    settings = FoundryBridgeSettings.from_env()
    if settings is None or settings.ontology_id != "TocOperations":
        parser.error("Set OPS_FOUNDRY_GATEWAY_URL for the TocOperations demo")
    if args.tokens_env:
        tokens = [os.getenv(key.strip(), "").strip() for key in args.tokens_env.split(",")]
    else:
        tokens = [FoundryBridge(settings).get_access_token()]
    if not all(tokens):
        parser.error("Missing principal credentials")
    for token in tokens:
        result = provision_for_principal(
            gateway_url=settings.gateway_url, token=token, host_header=settings.host_header, dry_run=False,
            include_owner_wide_sla=args.include_owner_wide_sla,
        )
        print(json.dumps(result, ensure_ascii=False, indent=2))
        if result["errors"]:
            return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
