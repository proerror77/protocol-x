"""Foundry Edge Bridge — Strangler Fig adapter between Project TOC and MDN Foundry Gateway.

When `OPS_FOUNDRY_GATEWAY_URL` is configured:
1. Outbound: Maps TOC `ActionInput`, `ArrivalDesk` stage transitions, and external
   `FlightObservation` / `TakObservation` records into `@mdn-foundry/engine` Action calls
   (`shadow` mode for safe dual-run, `primary` mode for Foundry-authoritative writes).
2. Inbound: Exposes authenticated `/internal/foundry-effects/*` callbacks invoked by
   `toc-foundry-solution/implementation.mjs` Outbox effects (`NotifyChannelFeed`,
   `DispatchTakCot`, `DispatchRnsEnvelope`) so Web/Android/TAK/RNS stay in sync.
"""
from __future__ import annotations

import hmac
import json
import logging
import os
import threading
import time
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Literal

from fastapi import HTTPException, Request

from .channel_feed import bump_feed
from .models import StrictModel

LOG = logging.getLogger(__name__)

STAGE_TO_FOUNDRY = {
    "met": "met",
    "boarded": "boarded",
    "hotel_handoff": "hotelHandoff",
    "checked_in": "checkedIn",
}

FLIGHT_STATUS_TO_FOUNDRY = {
    "scheduled": "scheduled",
    "estimated": "estimated",
    "delayed": "delayed",
    "landed": "landed",
    "at_gate": "atGate",
    "cancelled": "cancelled",
    "other": "other",
}

TAK_CATEGORY_TO_FOUNDRY = {
    "position": "position",
    "geochat": "geochat",
    "marker": "marker",
    "ops_ptt": "opsPtt",
    "other": "other",
}


@dataclass(frozen=True)
class FoundryBridgeSettings:
    gateway_url: str
    ontology_id: str = "TocOperations"
    mode: Literal["shadow", "primary"] = "shadow"
    token: str | None = None
    auth_url: str | None = None
    service_secret: str | None = None
    service_client_id: str = "toc-edge-bridge"
    host_header: str | None = None
    bridge_secret: str | None = None
    timeout_s: float = 5.0

    @classmethod
    def from_env(cls) -> FoundryBridgeSettings | None:
        url = os.getenv("OPS_FOUNDRY_GATEWAY_URL", "").strip().rstrip("/")
        if not url:
            return None
        ontology_id = os.getenv("OPS_FOUNDRY_ONTOLOGY_ID", "TocOperations").strip() or "TocOperations"
        raw_mode = os.getenv("OPS_FOUNDRY_MODE", "shadow").strip().lower()
        mode: Literal["shadow", "primary"] = "primary" if raw_mode == "primary" else "shadow"
        token = os.getenv("OPS_FOUNDRY_TOKEN", "").strip() or None
        auth_url = os.getenv("OPS_FOUNDRY_AUTH_URL", "").strip() or None
        service_secret = os.getenv("OPS_FOUNDRY_SERVICE_SECRET", "").strip() or None
        service_client_id = os.getenv("OPS_FOUNDRY_SERVICE_CLIENT_ID", "toc-edge-bridge").strip() or "toc-edge-bridge"
        host_header = os.getenv("OPS_FOUNDRY_HOST_HEADER", "").strip() or None
        bridge_secret = os.getenv("OPS_FOUNDRY_BRIDGE_SECRET", "").strip() or None
        timeout_raw = os.getenv("OPS_FOUNDRY_TIMEOUT_S", "5.0").strip()
        try:
            timeout_s = max(0.5, min(30.0, float(timeout_raw)))
        except ValueError:
            timeout_s = 5.0
        return cls(
            gateway_url=url,
            ontology_id=ontology_id,
            mode=mode,
            token=token,
            auth_url=auth_url,
            service_secret=service_secret,
            service_client_id=service_client_id,
            host_header=host_header,
            bridge_secret=bridge_secret,
            timeout_s=timeout_s,
        )


class ChannelFeedEffectInput(StrictModel):
    eventId: str | None = None
    objectType: str
    objectId: str
    action: str


class TakCotEffectInput(StrictModel):
    eventId: str | None = None
    planId: str
    stage: str


class RnsEnvelopeEffectInput(StrictModel):
    eventId: str | None = None
    kind: str
    transferId: str
    vehicleId: str


def _default_allocation_window(pickup_at: str | None = None, window_minutes: int = 120) -> tuple[str, str]:
    start = None
    if pickup_at:
        try:
            start = datetime.fromisoformat(pickup_at.replace("Z", "+00:00"))
        except ValueError:
            start = None
    if start is None:
        start = datetime.now(timezone.utc)
    if start.tzinfo is None:
        start = start.replace(tzinfo=timezone.utc)
    end = start + timedelta(minutes=window_minutes)
    return start.isoformat().replace("+00:00", "Z"), end.isoformat().replace("+00:00", "Z")


class FoundryBridge:
    def __init__(
        self,
        settings: FoundryBridgeSettings,
        *,
        http_caller: Callable[[str, dict[str, Any], dict[str, str], float], tuple[int, dict[str, Any]]] | None = None,
        clock: Callable[[], float] | None = None,
    ):
        self.settings = settings
        self._http_caller = http_caller or self._urllib_post
        self._clock = clock or time.monotonic
        self._token_lock = threading.Lock()
        self._cached_token: str | None = None
        self._cached_token_expires_at: float = 0.0

    @property
    def uses_service_auth(self) -> bool:
        return bool(self.settings.auth_url and self.settings.service_secret)

    def get_access_token(self, *, force_refresh: bool = False) -> str | None:
        """Acquire and cache a service-to-service RS256 JWT, falling back to static OPS_FOUNDRY_TOKEN."""
        if not self.uses_service_auth:
            return self.settings.token
        now_ts = self._clock()
        with self._token_lock:
            if not force_refresh and self._cached_token and now_ts < self._cached_token_expires_at:
                return self._cached_token
            payload = {
                "client_id": self.settings.service_client_id,
                "client_secret": self.settings.service_secret,
            }
            headers = {"Content-Type": "application/json"}
            status, body = self._http_caller(
                self.settings.auth_url,  # type: ignore[arg-type]
                payload,
                headers,
                self.settings.timeout_s,
            )
            if not (200 <= status < 300) or not body.get("access_token"):
                detail = body.get("error_description") or body.get("error") or body.get("detail") or f"HTTP {status}"
                raise RuntimeError(f"Foundry service-token acquisition failed ({status}): {detail}")
            token = str(body["access_token"])
            try:
                expires_in = float(body.get("expires_in", 3600))
            except (TypeError, ValueError):
                expires_in = 3600.0
            ttl = max(30.0, expires_in - 60.0)
            self._cached_token = token
            self._cached_token_expires_at = self._clock() + ttl
            return token

    def _invalidate_cached_token(self) -> None:
        with self._token_lock:
            self._cached_token = None
            self._cached_token_expires_at = 0.0

    @staticmethod
    def _urllib_post(
        url: str,
        payload: dict[str, Any],
        headers: dict[str, str],
        timeout_s: float,
    ) -> tuple[int, dict[str, Any]]:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        req_headers = {"User-Agent": "toc-foundry-bridge/2.0", **headers}
        req = urllib.request.Request(url, data=body, headers=req_headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=timeout_s) as resp:
                raw = resp.read().decode("utf-8")
                return resp.status, json.loads(raw) if raw else {}
        except urllib.error.HTTPError as err:
            raw = err.read().decode("utf-8", errors="replace")
            try:
                parsed = json.loads(raw) if raw else {}
            except ValueError:
                parsed = {"detail": raw or str(err)}
            return err.code, parsed

    @staticmethod
    def map_task_action(
        event_id: str,
        body: Any,
        *,
        pickup_at: str | None = None,
        current_resource_id: str | None = None,
    ) -> dict[str, Any] | None:
        """Map TOC ActionInput into a TocOperations@3.0.0 Foundry Action call."""
        ref = body.target_ref
        object_type = ref.object_type
        object_id = ref.id
        action_type = body.action_type
        params = body.parameters

        if object_type == "TransferLeg":
            transfer_ref = {"type": "TransferLeg", "id": object_id}
            if action_type == "acknowledge":
                return {
                    "action": "AcceptTransfer",
                    "parameters": {"transfer": transfer_ref, "expectedRevision": body.expected_version},
                }
            if action_type == "decline_response":
                return {
                    "action": "DeclineTransfer",
                    "parameters": {"transfer": transfer_ref, "expectedRevision": body.expected_version},
                }
            if action_type == "replace_resource" and params.replacement_ref is not None:
                start_at, end_at = _default_allocation_window(pickup_at)
                allocations = [
                    {"resourceId": params.replacement_ref.id, "startAt": start_at, "endAt": end_at}
                ]
                if current_resource_id:
                    return {
                        "action": "ReplaceVehicle",
                        "parameters": {
                            "transfer": transfer_ref,
                            "expectedRevision": body.expected_version,
                            "previousVehicle": {"type": "Vehicle", "id": current_resource_id},
                            "vehicle": {"type": "Vehicle", "id": params.replacement_ref.id},
                            "allocations": allocations,
                        },
                    }
                return {
                    "action": "AssignVehicle",
                    "parameters": {
                        "transfer": transfer_ref,
                        "expectedRevision": body.expected_version,
                        "vehicle": {"type": "Vehicle", "id": params.replacement_ref.id},
                        "allocations": allocations,
                    },
                }
            if action_type == "reschedule_pickup" and params.pickup_at is not None:
                return {
                    "action": "ReschedulePickup",
                    "parameters": {
                        "transfer": transfer_ref,
                        "expectedRevision": body.expected_version,
                        "pickupAt": params.pickup_at,
                    },
                }
        elif object_type == "Session":
            session_ref = {"type": "Session", "id": object_id}
            if action_type == "acknowledge":
                return {
                    "action": "AcceptSessionStewardship",
                    "parameters": {"session": session_ref, "expectedRevision": body.expected_version},
                }
            if action_type == "decline_response":
                return {
                    "action": "DeclineSessionStewardship",
                    "parameters": {"session": session_ref, "expectedRevision": body.expected_version},
                }
            if action_type == "replace_resource" and params.replacement_ref is not None:
                start_at, end_at = _default_allocation_window(pickup_at)
                allocations = [
                    {"resourceId": params.replacement_ref.id, "startAt": start_at, "endAt": end_at}
                ]
                if current_resource_id:
                    return {
                        "action": "RebookSessionRoom",
                        "parameters": {
                            "session": session_ref,
                            "expectedRevision": body.expected_version,
                            "previousRoom": {"type": "Room", "id": current_resource_id},
                            "room": {"type": "Room", "id": params.replacement_ref.id},
                            "allocations": allocations,
                        },
                    }
                return {
                    "action": "BookSessionRoom",
                    "parameters": {
                        "session": session_ref,
                        "expectedRevision": body.expected_version,
                        "room": {"type": "Room", "id": params.replacement_ref.id},
                        "allocations": allocations,
                    },
                }
        return None

    @staticmethod
    def map_arrival_stage(
        plan_id: str,
        body: Any,
        *,
        hotel_stay_id: str | None = None,
    ) -> dict[str, Any]:
        target_stage = STAGE_TO_FOUNDRY.get(body.stage)
        if not target_stage:
            raise HTTPException(422, f"未知的 Foundry 接待节点: {body.stage}")
        if target_stage == "checkedIn":
            stay_id = hotel_stay_id or f"hotelstay:{plan_id}"
            return {
                "action": "ConfirmCheckIn",
                "parameters": {
                    "plan": {"type": "ArrivalPlan", "id": plan_id},
                    "expectedRevision": body.expected_version,
                    "hotelStay": {"type": "HotelStay", "id": stay_id},
                },
            }
        return {
            "action": "AdvanceReceptionStage",
            "parameters": {
                "plan": {"type": "ArrivalPlan", "id": plan_id},
                "expectedRevision": body.expected_version,
                "targetStage": target_stage,
            },
        }

    @staticmethod
    def map_flight_observation(event_id: str, obs: dict[str, Any]) -> dict[str, Any]:
        status = FLIGHT_STATUS_TO_FOUNDRY.get(str(obs.get("status", "other")), "other")
        flight_number = str(obs["flight_number"]).strip().upper()
        service_date = str(obs["service_date"]).strip()
        source_time = obs["source_time"]
        flight_id = str(obs.get("flight_id") or f"{flight_number}:{service_date}")
        obs_id = str(obs.get("id") or f"flightobs:{flight_number}:{service_date}:{source_time}")
        recorded_at = obs.get("recorded_at") or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        params: dict[str, Any] = {
            "id": obs_id,
            "event": {"type": "Event", "id": event_id},
            "flight": {"type": "Flight", "id": flight_id},
            "flightStatus": status,
            "sourceTime": source_time,
            "sourceSystem": obs.get("source_system") or "hkia_feed",
            "sourceId": str(obs.get("source_id") or obs_id),
            "occurredAt": obs.get("occurred_at") or source_time,
            "recordedAt": recorded_at,
        }
        if obs.get("source_version"):
            params["sourceVersion"] = str(obs["source_version"])
        if obs.get("scheduled_at"):
            params["scheduledAt"] = obs["scheduled_at"]
        if obs.get("estimated_at"):
            params["estimatedAt"] = obs["estimated_at"]
        if obs.get("actual_at"):
            params["actualAt"] = obs["actual_at"]
        return {
            "action": "RecordFlightObservation",
            "parameters": params,
        }

    @staticmethod
    def map_tak_observation(event_id: str, obs: dict[str, Any]) -> dict[str, Any]:
        category = TAK_CATEGORY_TO_FOUNDRY.get(str(obs.get("category", "other")), "other")
        observed_at = obs["observed_at"]
        obs_id = str(obs.get("id") or f"takobs:{obs['cot_uid']}:{observed_at}")
        recorded_at = obs.get("received_at") or obs.get("recorded_at") or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        params: dict[str, Any] = {
            "id": obs_id,
            "event": {"type": "Event", "id": event_id},
            "cotUid": obs["cot_uid"],
            "cotType": obs["cot_type"],
            "category": category,
            "callsign": obs.get("callsign"),
            "observedAt": observed_at,
            "sourceSystem": obs.get("source_system") or "opentakserver",
            "sourceId": str(obs.get("source_id") or obs_id),
            "occurredAt": obs.get("occurred_at") or observed_at,
            "recordedAt": recorded_at,
        }
        if obs.get("source_version"):
            params["sourceVersion"] = str(obs["source_version"])
        if obs.get("lat") is not None:
            params["latitude"] = obs["lat"]
        if obs.get("lon") is not None:
            params["longitude"] = obs["lon"]
        if obs.get("stale_at"):
            params["staleAt"] = obs["stale_at"]

        if obs.get("person_id"):
            action = "RecordPersonTakObservation"
            params["person"] = {"type": "Person", "id": str(obs["person_id"])}
        elif obs.get("vehicle_id"):
            action = "RecordVehicleTakObservation"
            params["vehicle"] = {"type": "Vehicle", "id": str(obs["vehicle_id"])}
        else:
            action = "RecordTakObservation"

        return {
            "action": action,
            "parameters": params,
        }

    @staticmethod
    def _normalize_request_id(idempotency_key: str | None) -> str:
        raw = str(idempotency_key).strip() if idempotency_key is not None else ""
        if raw:
            return raw[:128]
        return str(uuid.uuid4())

    def _post_gateway(
        self,
        path: str,
        payload: dict[str, Any],
        *,
        extra_headers: dict[str, str] | None = None,
    ) -> tuple[int, dict[str, Any]]:
        url = f"{self.settings.gateway_url}{path}"
        headers = {
            "Content-Type": "application/json",
            "User-Agent": "toc-foundry-bridge/2.0",
        }
        if self.settings.host_header:
            headers["Host"] = self.settings.host_header
        if extra_headers:
            headers.update(extra_headers)
        token = self.get_access_token()
        if token:
            headers["Authorization"] = f"Bearer {token}"
        status, body = self._http_caller(url, payload, headers, self.settings.timeout_s)
        if status == 401 and self.uses_service_auth:
            self._invalidate_cached_token()
            refreshed = self.get_access_token(force_refresh=True)
            retry_headers = dict(headers)
            if refreshed:
                retry_headers["Authorization"] = f"Bearer {refreshed}"
            status, body = self._http_caller(url, payload, retry_headers, self.settings.timeout_s)
        return status, body

    def apply_action(
        self,
        action_name: str,
        parameters: dict[str, Any],
        *,
        idempotency_key: str | None,
        user: dict[str, Any] | None = None,
        scenario_id: str | None = None,
    ) -> dict[str, Any]:
        actor_info = user or {}
        extra_headers = {
            "X-TOC-Actor": str(actor_info.get("actor", "unknown")),
            "X-TOC-Role": str(actor_info.get("role", "staff")),
        }
        payload: dict[str, Any] = {
            "ontology": self.settings.ontology_id,
            "action": action_name,
            "input": parameters,
            "requestId": self._normalize_request_id(idempotency_key),
        }
        if scenario_id is not None:
            payload["scenarioId"] = scenario_id

        try:
            status, body = self._post_gateway("/ontology/actions", payload, extra_headers=extra_headers)
        except Exception as exc:
            if self.settings.mode == "primary":
                raise HTTPException(502, f"Foundry Gateway 不可用: {exc}") from None
            LOG.warning("Foundry shadow mirror failed for %s: %s", action_name, exc)
            return {"mirrored": False, "mode": "shadow", "error": str(exc)}

        if 200 <= status < 300:
            return {"mirrored": True, "mode": self.settings.mode, "response": body}

        detail = body.get("detail") or body.get("message") or body.get("error") or f"Foundry HTTP {status}"
        if self.settings.mode == "primary":
            if status in (400, 401, 403, 404, 409, 422):
                raise HTTPException(status, detail)
            raise HTTPException(502, f"Foundry Gateway 错误 ({status}): {detail}")

        LOG.warning("Foundry shadow mirror returned %s for %s: %s", status, action_name, detail)
        return {"mirrored": False, "mode": "shadow", "status": status, "detail": detail}

    def query_objects(
        self,
        object_type: str,
        *,
        where: dict[str, Any] | None = None,
        filter_expr: dict[str, Any] | None = None,
        order_by: list[dict[str, Any]] | None = None,
        select: list[str] | None = None,
        limit: int = 50,
        cursor: str | None = None,
        from_link: dict[str, Any] | None = None,
        scenario_id: str | None = None,
        task_id: str | None = None,
    ) -> dict[str, Any]:
        """Query published Ontology objects via POST /ontology/query."""
        query: dict[str, Any] = {
            "type": object_type,
            "where": where or {},
            "limit": max(1, min(100, int(limit))),
        }
        if filter_expr is not None:
            query["filter"] = filter_expr
        if order_by is not None:
            query["orderBy"] = order_by
        if select is not None:
            query["select"] = select
        if cursor is not None:
            query["cursor"] = cursor
        if from_link is not None:
            query["from"] = from_link

        payload: dict[str, Any] = {
            "ontology": self.settings.ontology_id,
            "query": query,
        }
        if scenario_id is not None:
            payload["scenarioId"] = scenario_id
        if task_id is not None:
            payload["taskId"] = task_id

        try:
            status, body = self._post_gateway("/ontology/query", payload)
        except Exception as exc:
            raise HTTPException(502, f"Foundry Gateway 不可用: {exc}") from None

        if 200 <= status < 300:
            return body

        detail = body.get("detail") or body.get("message") or body.get("error") or f"Foundry HTTP {status}"
        if status in (400, 401, 403, 404, 409, 422):
            raise HTTPException(status, detail)
        raise HTTPException(502, f"Foundry Gateway 错误 ({status}): {detail}")

    def forward_task_action(
        self,
        event_id: str,
        body: Any,
        user: dict[str, Any],
        *,
        pickup_at: str | None = None,
        current_resource_id: str | None = None,
    ) -> dict[str, Any] | None:
        mapped = self.map_task_action(
            event_id,
            body,
            pickup_at=pickup_at,
            current_resource_id=current_resource_id,
        )
        if mapped is None:
            return None
        return self.apply_action(
            mapped["action"],
            mapped["parameters"],
            idempotency_key=body.idempotency_key,
            user=user,
        )

    def forward_arrival_stage(
        self,
        event_id: str,
        plan_id: str,
        body: Any,
        user: dict[str, Any],
        *,
        hotel_stay_id: str | None = None,
    ) -> dict[str, Any]:
        mapped = self.map_arrival_stage(plan_id, body, hotel_stay_id=hotel_stay_id)
        idem = f"arrival-stage:{body.idempotency_key}" if body.idempotency_key else None
        return self.apply_action(
            mapped["action"],
            mapped["parameters"],
            idempotency_key=idem,
            user=user,
        )


def _require_bridge_secret(request: Request, secret: str | None) -> None:
    if not secret:
        raise HTTPException(503, "Foundry Edge Bridge secret is not configured")
    auth = request.headers.get("Authorization", "")
    prefix = "Bearer "
    if not auth.startswith(prefix):
        raise HTTPException(401, "Missing Foundry Edge Bridge bearer token")
    provided = auth[len(prefix):].strip()
    if not hmac.compare_digest(provided, secret):
        raise HTTPException(403, "Invalid Foundry Edge Bridge bearer token")


def register_foundry_bridge(
    app,
    store,
    channel_wakeups,
    bridge: FoundryBridge | None,
    *,
    tak_transport=None,
    rns_gateway=None,
):
    @app.get("/api/foundry/status")
    def foundry_status():
        if bridge is None:
            return {
                "enabled": False,
                "mode": None,
                "ontology_id": None,
                "gateway_configured": False,
            }
        return {
            "enabled": True,
            "mode": bridge.settings.mode,
            "ontology_id": bridge.settings.ontology_id,
            "gateway_configured": bool(bridge.settings.gateway_url),
            "auth_mode": "service_jwt" if bridge.uses_service_auth else ("static_token" if bridge.settings.token else "none"),
        }

    @app.post("/internal/foundry-effects/channel-feed")
    def effect_channel_feed(body: ChannelFeedEffectInput, request: Request):
        _require_bridge_secret(request, bridge.settings.bridge_secret if bridge else None)
        event_id = body.eventId or "global"
        with store.connect(write=True) as conn:
            bump_feed(conn, event_id, "foundry")
        if channel_wakeups is not None:
            for waiter in list(channel_wakeups.waiters.get(event_id, ())):
                waiter.set()
        return {"delivered": True, "event_id": event_id, "action": body.action}

    @app.post("/internal/foundry-effects/tak-cot")
    def effect_tak_cot(body: TakCotEffectInput, request: Request):
        _require_bridge_secret(request, bridge.settings.bridge_secret if bridge else None)
        return {
            "delivered": True,
            "tak_configured": tak_transport is not None,
            "plan_id": body.planId,
            "stage": body.stage,
        }

    @app.post("/internal/foundry-effects/rns-envelope")
    def effect_rns_envelope(body: RnsEnvelopeEffectInput, request: Request):
        _require_bridge_secret(request, bridge.settings.bridge_secret if bridge else None)
        return {
            "delivered": True,
            "rns_configured": rns_gateway is not None,
            "kind": body.kind,
            "transfer_id": body.transferId,
            "vehicle_id": body.vehicleId,
        }
