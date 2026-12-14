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

import hashlib
import hmac
import json
import logging
import os
import re
import threading
import time
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Literal

from fastapi import HTTPException, Request
from pydantic import Field

from .channel_feed import bump_feed
from .models import StrictModel
from .tak import record_delivery

LOG = logging.getLogger(__name__)
HK_TZ = timezone(timedelta(hours=8))
_FLIGHT_NO_RE = re.compile(r"^[A-Z0-9]{2}\d{1,4}[A-Z]?$")
_HK_TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
_E164_RE = re.compile(r"^\+[1-9]\d{6,14}$")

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
class TransferAssignment:
    driver: str
    vehicle: str | None
    non_passenger: bool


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
    delivery_event_id: str | None = None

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
            delivery_event_id=os.getenv("OPS_FOUNDRY_DELIVERY_EVENT_ID", "").strip() or None,
            timeout_s=timeout_s,
        )


class ChannelFeedEffectInput(StrictModel):
    eventId: str | None = None
    objectType: str
    objectId: str
    action: str


class DeliveryEffect(StrictModel):
    effectId: str = Field(pattern=r"^[a-f0-9]{64}$")
    expectedRevision: int = Field(strict=True, ge=1)


class TakCotEffectInput(DeliveryEffect):
    planId: str = Field(min_length=1, max_length=120)
    stage: Literal["met", "boarded", "hotelHandoff", "checkedIn"]


class RnsEnvelopeEffectInput(DeliveryEffect):
    kind: Literal["task"]
    transferId: str = Field(min_length=1, max_length=120)
    vehicleId: str = Field(min_length=1, max_length=120)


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
        self._health_cache: tuple[float, dict[str, Any]] | None = None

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
    def _urllib_get(
        url: str,
        headers: dict[str, str],
        timeout_s: float,
    ) -> tuple[int, dict[str, Any]]:
        req_headers = {"User-Agent": "toc-foundry-bridge/2.0", **headers}
        req = urllib.request.Request(url, headers=req_headers, method="GET")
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

    def probe_health(self, *, timeout_s: float = 2.0, cache_ttl_s: float = 5.0) -> dict[str, Any]:
        """Probe Foundry Gateway /health with short caching."""
        now_ts = self._clock()
        if self._health_cache is not None and (now_ts - self._health_cache[0]) < cache_ttl_s:
            return dict(self._health_cache[1])
        url = f"{self.settings.gateway_url}/health"
        headers: dict[str, str] = {"User-Agent": "toc-foundry-bridge/2.0"}
        if self.settings.host_header:
            headers["Host"] = self.settings.host_header
        try:
            status, body = self._urllib_get(url, headers, min(timeout_s, self.settings.timeout_s))
            ok = 200 <= status < 300 and body.get("status") == "ok"
            result = {
                "gateway_ok": ok,
                "ontology_release": body.get("ontologyRelease"),
                "definition_digest": body.get("definitionDigest"),
            }
        except Exception as exc:
            result = {
                "gateway_ok": False,
                "ontology_release": None,
                "definition_digest": None,
                "probe_error": str(exc),
            }
        self._health_cache = (now_ts, result)
        return dict(result)

    @staticmethod
    def _extract_revision(obj: dict[str, Any] | None) -> int | None:
        if not isinstance(obj, dict):
            return None
        rev = obj.get("revision")
        if isinstance(rev, int) and rev >= 1:
            return rev
        return None

    @staticmethod
    def _extract_prop(obj: dict[str, Any] | None, key: str) -> Any:
        if not isinstance(obj, dict):
            return None
        props = obj.get("properties")
        if isinstance(props, dict) and key in props:
            return props.get(key)
        return obj.get(key)

    def _resolve_live_object(self, object_type: str, object_id: str) -> dict[str, Any] | None:
        """Best-effort live object lookup via POST /ontology/query to align revision & current state."""
        payload = {
            "ontology": self.settings.ontology_id,
            "query": {
                "type": object_type,
                "where": {"id": object_id},
                "limit": 1,
            },
        }
        try:
            status, body = self._post_gateway("/ontology/query", payload)
        except Exception as exc:
            LOG.debug("Foundry preflight query failed for %s/%s: %s", object_type, object_id, exc)
            return None
        if not (200 <= status < 300) or not isinstance(body, dict):
            return None
        items = body.get("objects") or body.get("items")
        if isinstance(items, list) and items and isinstance(items[0], dict):
            return items[0]
        return None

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
                    {
                        "allocation": object_id,
                        "resource": {"type": "Vehicle", "id": params.replacement_ref.id},
                        "start": start_at,
                        "end": end_at,
                    }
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
                    {
                        "allocation": object_id,
                        "resource": {"type": "Room", "id": params.replacement_ref.id},
                        "start": start_at,
                        "end": end_at,
                    }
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

    def evaluate_traffic_eta(self, evidence: dict[str, Any]) -> dict[str, Any]:
        status, result = self._post_gateway("/ontology/functions", {
            "ontology": self.settings.ontology_id, "function": "EvaluateTrafficEta", "input": evidence,
        })
        if status != 200 or not isinstance(result, dict):
            raise ValueError("Foundry traffic evaluation unavailable")
        return result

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

    def inspect_assigned_transfer(
        self,
        event_id: str,
        task_id: str,
        assignment: TransferAssignment,
    ) -> tuple[Literal["matched", "missing_projection", "conflict"], dict[str, Any] | None]:
        """Classify a TransferLeg assignment in one scoped query without mutating Foundry."""
        where = {"id": task_id, "eventId": event_id}
        query = {
            "type": "TransferLeg",
            "where": where,
            "limit": 2,
            "select": ["id", "eventId", "driverId", "vehicleId", "dispatchState"],
        }
        try:
            status, page = self._post_gateway("/ontology/query", {"ontology": self.settings.ontology_id, "query": query})
        except Exception:
            return "conflict", None
        rows = page.get("items") if isinstance(page, dict) else None
        if status != 200 or not isinstance(rows, list) or page.get("cursor"):
            return "conflict", None
        if len(rows) == 0:
            return "missing_projection", None
        if len(rows) != 1:
            return "conflict", None
        row = rows[0]
        if (
            not isinstance(row, dict)
            or row.get("ref") != {"type": "TransferLeg", "id": task_id}
            or type(row.get("revision")) is not int
            or row["revision"] < 1
        ):
            return "conflict", None
        props = row.get("properties")
        # Exact local retries were handled before forwarding. A matching remote
        # outcome alone cannot prove this new request was previously committed.
        if (
            not isinstance(props, dict)
            or any(props.get(k) != v for k, v in where.items())
            or props.get("dispatchState") != "assigned"
            or not isinstance(assignment.driver, str)
            or not assignment.driver.strip()
            or props.get("driverId") != assignment.driver
            or props.get("vehicleId") != assignment.vehicle
            # The native projection omits an unset optional vehicle on field tasks.
            or ("vehicleId" not in props and not assignment.non_passenger)
        ):
            return "conflict", None
        return "matched", row

    def _assigned_transfer(self, event_id: str, task_id: str, assignment: TransferAssignment) -> dict[str, Any]:
        """Resolve exactly one assignment before using its independent Foundry revision."""
        outcome, row = self.inspect_assigned_transfer(event_id, task_id, assignment)
        if outcome != "matched" or row is None:
            raise HTTPException(409, "无法核实当前接单任务、人员、车辆或状态，请刷新核对")
        return row

    def apply_mapped_transfer_action(
        self,
        event_id: str,
        body: Any,
        user: dict[str, Any],
        *,
        expected_revision: int,
    ) -> tuple[Literal["committed", "rejected", "uncertain"], int | None, dict[str, Any] | None, str | None]:
        """Submit a preflight-verified TransferLeg response action and classify its cross-DB outcome."""
        mapped = self.map_task_action(event_id, body)
        if mapped is None:
            return "rejected", 422, None, "不支持的任务操作"
        params = dict(mapped["parameters"])
        params["expectedRevision"] = expected_revision
        actor_info = user or {}
        extra_headers = {
            "X-TOC-Actor": str(actor_info.get("actor", "unknown")),
            "X-TOC-Role": str(actor_info.get("role", "staff")),
        }
        payload: dict[str, Any] = {
            "ontology": self.settings.ontology_id,
            "action": mapped["action"],
            "input": params,
            "requestId": self._normalize_request_id(body.idempotency_key),
        }
        try:
            status, resp = self._post_gateway("/ontology/actions", payload, extra_headers=extra_headers)
        except Exception as exc:
            return "uncertain", None, None, f"Foundry Gateway 不可用: {exc}"
        if 200 <= status < 300:
            return "committed", status, resp if isinstance(resp, dict) else {}, None
        detail = (
            (resp.get("detail") or resp.get("message") or resp.get("error"))
            if isinstance(resp, dict)
            else None
        ) or f"Foundry HTTP {status}"
        if status in (400, 401, 403, 404, 409, 422):
            return "rejected", status, resp if isinstance(resp, dict) else None, str(detail)
        return "uncertain", status, resp if isinstance(resp, dict) else None, f"Foundry Gateway 错误 ({status}): {detail}"

    def query_scoped_rows(
        self,
        object_type: str,
        *,
        where: dict[str, Any],
        select: list[str],
        limit: int = 2,
    ) -> tuple[bool, list[dict[str, Any]]]:
        """Read-only bounded query returning `(verified_ok, items)` without raising into reconciliation checks."""
        query = {"type": object_type, "where": where, "select": select, "limit": limit}
        try:
            status, page = self._post_gateway("/ontology/query", {"ontology": self.settings.ontology_id, "query": query})
        except Exception:
            return False, []
        rows = page.get("items") if isinstance(page, dict) else None
        if status != 200 or not isinstance(rows, list) or page.get("cursor"):
            return False, []
        return True, rows

    def query_dispatch_state_log(self, task_id: str, request_id: str) -> tuple[bool, list[dict[str, Any]]]:
        """Read-only lookup of TransferLegDispatchStateLog by processId and requestId."""
        return self.query_scoped_rows(
            "TransferLegDispatchStateLog",
            where={"processId": task_id, "requestId": self._normalize_request_id(request_id)},
            select=["id", "processId", "property", "oldState", "newState", "action", "requestId", "actor", "timestamp"],
            limit=2,
        )

    def forward_task_action(
        self,
        event_id: str,
        body: Any,
        user: dict[str, Any],
        *,
        pickup_at: str | None = None,
        current_resource_id: str | None = None,
        assignment: TransferAssignment | None = None,
    ) -> dict[str, Any] | None:
        ref = body.target_ref
        object_type = ref.object_type
        object_id = ref.id
        action_type = body.action_type

        # Resolve live Foundry object to align revision and current assigned resource/state
        if assignment is not None:
            live = self._assigned_transfer(event_id, object_id, assignment)
        elif object_type in ("TransferLeg", "Session"):
            live = self._resolve_live_object(object_type, object_id)
        else:
            live = None
        if self.settings.delivery_event_id and self.settings.mode == "primary" and (
            not live or self._extract_prop(live, "eventId") != event_id or self._extract_revision(live) is None
        ):
            raise HTTPException(409, "无法核实 Foundry 任务所属活动与版本")
        resolved_resource_id = current_resource_id
        if live is not None:
            live_event = self._extract_prop(live, "eventId")
            if live_event and live_event != event_id:
                if self.settings.mode == "shadow":
                    return {"mirrored": False, "mode": "shadow", "error": "Event mismatch"}
                raise HTTPException(409, "Foundry 对象不属于当前活动")
            pickup_at = self._extract_prop(live, "pickupAt") or pickup_at
            if action_type == "acknowledge":
                state_key = "dispatchState" if object_type == "TransferLeg" else "sessionState"
                if self._extract_prop(live, state_key) == "acknowledged":
                    return {"mirrored": True, "mode": self.settings.mode, "already_in_target_state": True, "response": {"noop": True}}
            elif action_type == "decline_response":
                state_key = "dispatchState" if object_type == "TransferLeg" else "sessionState"
                if self._extract_prop(live, state_key) == "declined":
                    return {"mirrored": True, "mode": self.settings.mode, "already_in_target_state": True, "response": {"noop": True}}
            elif action_type == "replace_resource" and body.parameters.replacement_ref is not None:
                res_key = "vehicleId" if object_type == "TransferLeg" else "roomId"
                live_res = self._extract_prop(live, res_key)
                if resolved_resource_id is None and live_res:
                    resolved_resource_id = str(live_res)
                if resolved_resource_id and resolved_resource_id == body.parameters.replacement_ref.id:
                    return {"mirrored": True, "mode": self.settings.mode, "already_in_target_state": True, "response": {"noop": True}}

        if action_type == "replace_resource":
            try:
                start = datetime.fromisoformat(pickup_at) if isinstance(pickup_at, str) else None
            except ValueError:
                start = None
            if start is None or start.tzinfo is None:
                if self.settings.mode == "shadow":
                    return {"mirrored": False, "mode": "shadow", "error": "Schedule unavailable"}
                raise HTTPException(409, "缺少带时区的任务时间，无法预约资源")
        mapped = self.map_task_action(
            event_id,
            body,
            pickup_at=pickup_at,
            current_resource_id=resolved_resource_id,
        )
        if mapped is None:
            return None
        live_rev = self._extract_revision(live)
        if live_rev is not None and "expectedRevision" in mapped["parameters"]:
            mapped["parameters"]["expectedRevision"] = live_rev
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
        target_stage = STAGE_TO_FOUNDRY.get(body.stage)
        live = self._resolve_live_object("ArrivalPlan", plan_id)
        if self.settings.delivery_event_id and self.settings.mode == "primary" and (
            not live or self._extract_prop(live, "eventId") != event_id or self._extract_revision(live) is None
        ):
            raise HTTPException(409, "无法核实 Foundry 接待计划所属活动与版本")
        if live is not None:
            live_event = self._extract_prop(live, "eventId")
            if live_event and live_event != event_id:
                if self.settings.mode == "shadow":
                    return {"mirrored": False, "mode": "shadow", "error": "Event mismatch"}
                raise HTTPException(409, "Foundry 接待计划不属于当前活动")
            if target_stage and self._extract_prop(live, "receptionStage") == target_stage:
                return {"mirrored": True, "mode": self.settings.mode, "already_in_target_state": True, "response": {"noop": True}}
            live_rev = self._extract_revision(live)
            if live_rev is not None:
                mapped["parameters"]["expectedRevision"] = live_rev
        request_id = body.request_id or body.idempotency_key
        idem = f"arrival-stage:{request_id}" if request_id else None
        return self.apply_action(
            mapped["action"],
            mapped["parameters"],
            idempotency_key=idem,
            user=user,
        )

    @staticmethod
    def _hk_clock_to_iso(day: str, value: str | None) -> str | None:
        if not value or not day:
            return None
        raw = str(value).strip()
        try:
            if "T" in raw:
                dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=HK_TZ)
                return dt.isoformat()
            if "(" in raw:
                dt = datetime.strptime(raw, "%H:%M (%d/%m/%Y)").replace(tzinfo=HK_TZ)
                return dt.isoformat()
            if _HK_TIME_RE.match(raw[:5]):
                dt = datetime.strptime(f"{day} {raw[:5]}", "%Y-%m-%d %H:%M").replace(tzinfo=HK_TZ)
                return dt.isoformat()
        except ValueError:
            return None
        return None

    def _apply_best_effort(
        self,
        action_name: str,
        parameters: dict[str, Any],
        *,
        request_id: str,
        actor: str = "toc-edge-bridge",
    ) -> dict[str, Any]:
        """Submit an observation/sync action without ever raising into caller workflows."""
        payload = {
            "ontology": self.settings.ontology_id,
            "action": action_name,
            "input": parameters,
            "requestId": self._normalize_request_id(request_id),
        }
        headers = {"X-TOC-Actor": actor, "X-TOC-Role": "dispatcher"}
        try:
            status, body = self._post_gateway("/ontology/actions", payload, extra_headers=headers)
        except Exception as exc:
            LOG.warning("Foundry best-effort %s failed: %s", action_name, exc)
            return {"mirrored": False, "error": str(exc)}
        if 200 <= status < 300:
            return {"mirrored": True, "response": body}
        detail = body.get("detail") or body.get("message") or body.get("error") or f"HTTP {status}"
        if status == 409 and ("already exists" in str(detail).lower() or "duplicate" in str(detail).lower()):
            return {"mirrored": True, "already_exists": True, "detail": detail}
        LOG.warning("Foundry best-effort %s returned %s: %s", action_name, status, detail)
        return {"mirrored": False, "status": status, "detail": detail}

    def mirror_flight_observation(
        self,
        event_id: str,
        day: str,
        flight: str,
        observation: dict[str, Any],
    ) -> dict[str, Any]:
        """Non-blocking ingestion of a live HKIA FlightObservation (auto-registering Flight if needed)."""
        flight_no = re.sub(r"\s+", "", str(flight or "").upper())
        if not _FLIGHT_NO_RE.match(flight_no) or not day:
            return {"mirrored": False, "skipped": "invalid_flight"}
        flight_id = f"{flight_no}:{day}"
        source_time = observation.get("source_time") or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        obs_id = f"flightobs:{flight_no}:{day}:{source_time}"

        self._apply_best_effort(
            "RegisterFlight",
            {
                "id": flight_id,
                "flightNumber": flight_no,
                "serviceDate": day,
                "arrivalAirport": "HKG",
                **(
                    {"scheduledAt": sched}
                    if (sched := self._hk_clock_to_iso(day, observation.get("scheduled")))
                    else {}
                ),
            },
            request_id=f"reg-flight:{flight_id}",
            actor="hkia-watch",
        )
        obs_payload = {
            "id": obs_id,
            "flight_number": flight_no,
            "service_date": day,
            "flight_id": flight_id,
            "status": observation.get("status", "other"),
            "source_time": source_time,
            "source_system": "hkia_feed",
            "source_id": obs_id,
            "scheduled_at": self._hk_clock_to_iso(day, observation.get("scheduled")),
            "estimated_at": observation.get("estimated_at") or self._hk_clock_to_iso(day, observation.get("estimated")),
            "actual_at": self._hk_clock_to_iso(day, observation.get("actual")),
        }
        mapped = self.map_flight_observation(event_id, obs_payload)
        return self._apply_best_effort(
            mapped["action"],
            mapped["parameters"],
            request_id=f"flight-obs:{hashlib.sha256(obs_id.encode()).hexdigest()[:32]}",
            actor="hkia-watch",
        )

    def mirror_arrival_plan_save(
        self,
        event_id: str,
        task_id: str,
        body: Any,
        *,
        is_new: bool,
        previously_confirmed: bool,
        user: dict[str, Any],
    ) -> dict[str, Any]:
        """Mirror ArrivalPlan creation and HotelStay confirmation changes to Foundry."""
        actor = str(user.get("actor", "dispatcher"))
        now_iso = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        stay_id = f"hotelstay:{task_id}"
        prov = {
            "sourceSystem": "golf_ops",
            "sourceId": task_id,
            "sourceVersion": f"v{getattr(body, 'expected_version', 0) + 1}",
            "occurredAt": now_iso,
            "recordedAt": now_iso,
            "confirmationState": "confirmed",
        }
        results: list[dict[str, Any]] = []

        if is_new:
            flight_no = re.sub(r"\s+", "", str(body.flight).upper())
            day = body.flight_date.isoformat() if hasattr(body.flight_date, "isoformat") else str(body.flight_date)
            flight_id = f"{flight_no}:{day}"
            mp_label = str(body.meeting_point).strip() or "HKIA Arrivals"
            mp_id = f"site-mp-{hashlib.sha256(mp_label.lower().encode()).hexdigest()[:10]}"
            hotel_name = str(body.hotel.name).strip()
            hotel_site_id = f"site-hotel-{hashlib.sha256(hotel_name.lower().encode()).hexdigest()[:10]}"

            results.append(self._apply_best_effort(
                "RegisterSite",
                {"id": mp_id, "name": mp_label, "kind": "meeting_point", "latitude": 22.3080, "longitude": 113.9185},
                request_id=f"site:{mp_id}",
                actor=actor,
            ))
            results.append(self._apply_best_effort(
                "RegisterSite",
                {
                    "id": hotel_site_id,
                    "name": hotel_name,
                    "kind": "hotel",
                    "latitude": 22.2855,
                    "longitude": 114.1577,
                    **({"address": body.hotel.address} if getattr(body.hotel, "address", None) else {}),
                },
                request_id=f"site:{hotel_site_id}",
                actor=actor,
            ))
            results.append(self._apply_best_effort(
                "RegisterFlight",
                {"id": flight_id, "flightNumber": flight_no, "serviceDate": day, "arrivalAirport": "HKG"},
                request_id=f"reg-flight:{flight_id}",
                actor=actor,
            ))
            for person_id in {body.driver, body.greeter}:
                results.append(self._apply_best_effort(
                    "RegisterPerson",
                    {"id": person_id, "name": person_id, **prov, "sourceId": person_id},
                    request_id=f"reg-person:{person_id}",
                    actor=actor,
                ))
                mem_id = f"{event_id}:{person_id}"
                results.append(self._apply_best_effort(
                    "AssignEventMember",
                    {
                        "id": mem_id,
                        "event": {"type": "Event", "id": event_id},
                        "person": {"type": "Person", "id": person_id},
                        "role": "staff",
                        "callsign": person_id.upper(),
                        "suspended": False,
                    },
                    request_id=f"mem:{mem_id}",
                    actor=actor,
                ))
            names = " / ".join(p.name for p in body.players)
            title = f"接机 · {names}" if body.synthetic else "接机 · 球员接待"
            leg_input: dict[str, Any] = {
                "id": task_id,
                "event": {"type": "Event", "id": event_id},
                "driverMembership": {"type": "EventMembership", "id": f"{event_id}:{body.driver}"},
                "driver": {"type": "Person", "id": body.driver},
                "title": title,
                "passengers": max(1, len(body.players)),
                **prov,
            }
            if getattr(body, "pickup_at", None):
                leg_input["pickupAt"] = body.pickup_at.isoformat()
            results.append(self._apply_best_effort("CreateTransferLeg", leg_input, request_id=f"leg:{task_id}", actor=actor))
            results.append(self._apply_best_effort(
                "CreateArrivalPlan",
                {
                    "id": task_id,
                    "event": {"type": "Event", "id": event_id},
                    "transferLeg": {"type": "TransferLeg", "id": task_id},
                    "flight": {"type": "Flight", "id": flight_id},
                    "meetingPoint": {"type": "Site", "id": mp_id},
                    "greeterMembership": {"type": "EventMembership", "id": f"{event_id}:{body.greeter}"},
                    "greeter": {"type": "Person", "id": body.greeter},
                    "title": title,
                    "transferMinutes": max(5, int(body.hotel.transfer_minutes)),
                    **prov,
                },
                request_id=f"plan:{task_id}",
                actor=actor,
            ))
            for idx, player in enumerate(body.players):
                raw_pid = str(player.id)
                pid = raw_pid if raw_pid.startswith("player-") else f"player-{raw_pid}"
                results.append(self._apply_best_effort(
                    "RegisterPlayer",
                    {"id": pid, "fullName": player.name, "vipTier": "standard", **prov, "sourceId": pid},
                    request_id=f"player:{pid}",
                    actor=actor,
                ))
                pax_id = f"{task_id}:{pid}"
                results.append(self._apply_best_effort(
                    "AddArrivalPassenger",
                    {
                        "id": pax_id,
                        "event": {"type": "Event", "id": event_id},
                        "arrivalPlan": {"type": "ArrivalPlan", "id": task_id},
                        "player": {"type": "Player", "id": pid},
                        "partySize": 1,
                        "bagCount": 1,
                    },
                    request_id=f"pax:{pax_id}",
                    actor=actor,
                ))
            check_in = body.hotel.check_in.isoformat() if hasattr(body.hotel.check_in, "isoformat") else str(body.hotel.check_in)
            stay_input: dict[str, Any] = {
                "id": stay_id,
                "event": {"type": "Event", "id": event_id},
                "arrivalPlan": {"type": "ArrivalPlan", "id": task_id},
                "hotelSite": {"type": "Site", "id": hotel_site_id},
                "guestName": names or title,
                "checkInDate": check_in,
                "confirmed": bool(body.hotel.confirmed),
                **prov,
                "sourceId": stay_id,
            }
            latest_ci = getattr(body.hotel, "latest_check_in", None)
            if latest_ci is not None:
                ci_str = latest_ci.strftime("%H:%M") if hasattr(latest_ci, "strftime") else str(latest_ci)[:5]
                if _HK_TIME_RE.match(ci_str):
                    stay_input["latestCheckIn"] = ci_str
            results.append(self._apply_best_effort("CreateHotelStay", stay_input, request_id=f"stay:{stay_id}", actor=actor))
            return {"mirrored": all(r.get("mirrored") for r in results), "actions": len(results)}

        if bool(body.hotel.confirmed) != bool(previously_confirmed):
            live_stay = self._resolve_live_object("HotelStay", stay_id)
            rev = self._extract_revision(live_stay) or 1
            if live_stay is not None and bool(self._extract_prop(live_stay, "confirmed")) == bool(body.hotel.confirmed):
                return {"mirrored": True, "already_in_target_state": True}
            action_name = "ConfirmHotelStay" if body.hotel.confirmed else "RevokeHotelConfirmation"
            idem = f"hotel-confirm:{task_id}:v{getattr(body, 'expected_version', 0) + 1}:{int(bool(body.hotel.confirmed))}"
            return self.apply_action(
                action_name,
                {"hotelStay": {"type": "HotelStay", "id": stay_id}, "expectedRevision": rev},
                idempotency_key=idem,
                user=user,
            )
        return {"mirrored": True, "noop": True}

    def mirror_rns_location(self, envelope: Any, originator: dict[str, Any]) -> dict[str, Any]:
        """Non-blocking ingestion of RNS location envelope as a Foundry TakObservation."""
        p = envelope.payload
        loc_kind = str(p.get("location_kind", "point_marker"))
        observed_at = str(p.get("observed_at") or envelope.created_at)
        actor = str(originator.get("actor", envelope.actor))
        title = (p.get("title") or originator.get("callsign") or originator.get("name") or actor).strip()[:80]
        obs_dict: dict[str, Any] = {
            "id": f"takobs:{envelope.envelope_id}",
            "cot_uid": str(p.get("cot_uid") or f"rns-{actor}"),
            "cot_type": str(p.get("cot_type") or ("a-f-G-U-C" if loc_kind == "peer_pli" else "b-m-p-s-m")),
            "category": "position" if loc_kind == "peer_pli" else "marker",
            "callsign": title,
            "lat": float(p["latitude"]),
            "lon": float(p["longitude"]),
            "observed_at": observed_at,
            "source_system": "rns_mesh",
            "source_id": str(envelope.envelope_id),
        }
        if p.get("vehicle_id"):
            obs_dict["vehicle_id"] = str(p["vehicle_id"])
        elif loc_kind == "peer_pli" and actor:
            obs_dict["person_id"] = actor
        mapped = self.map_tak_observation(envelope.event_id, obs_dict)
        res = self._apply_best_effort(
            mapped["action"],
            mapped["parameters"],
            request_id=f"rns-loc:{envelope.envelope_id}",
            actor=actor,
        )
        # Fallback to unlinked RecordTakObservation if person/vehicle not yet in Foundry
        if not res.get("mirrored") and mapped["action"] != "RecordTakObservation" and res.get("status") == 404:
            obs_dict.pop("person_id", None)
            obs_dict.pop("vehicle_id", None)
            fallback = self.map_tak_observation(envelope.event_id, obs_dict)
            res = self._apply_best_effort(
                fallback["action"],
                fallback["parameters"],
                request_id=f"rns-loc-fb:{envelope.envelope_id}",
                actor=actor,
            )
        return res

    def mirror_channel_message(
        self,
        event_id: str,
        msg_id: str,
        *,
        channel: str,
        sender_actor: str,
        body_text: str,
        sent_at: str | None = None,
        severity: str = "info",
        subject_transfer_leg_id: str | None = None,
        source_system: str = "rns_mesh",
    ) -> dict[str, Any]:
        """Non-blocking ingestion of a ChannelMessage observation into Foundry."""
        clean_body = str(body_text or "").strip()[:2000]
        if not clean_body:
            return {"mirrored": False, "skipped": "empty_body"}
        ts = sent_at or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        fid = msg_id if msg_id.startswith("msg-") else f"msg-{msg_id}"
        sev = severity if severity in ("info", "warning", "urgent") else "info"
        params: dict[str, Any] = {
            "id": fid,
            "event": {"type": "Event", "id": event_id},
            "channel": str(channel or "dispatch").strip() or "dispatch",
            "senderActor": str(sender_actor or "system").strip() or "system",
            "body": clean_body,
            "severity": sev,
            "sentAt": ts,
            "sourceSystem": source_system,
            "sourceId": str(msg_id),
            "occurredAt": ts,
            "recordedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        }
        if subject_transfer_leg_id:
            action = "PostTransferChannelMessage"
            params["subjectTransferLeg"] = {"type": "TransferLeg", "id": str(subject_transfer_leg_id)}
        else:
            action = "PostChannelMessage"
        return self._apply_best_effort(
            action,
            params,
            request_id=f"ch-msg:{fid}",
            actor=sender_actor,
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
    def foundry_status(probe: bool = False):
        if bridge is None:
            return {
                "enabled": False,
                "mode": None,
                "ontology_id": None,
                "gateway_configured": False,
            }
        result: dict[str, Any] = {
            "enabled": True,
            "mode": bridge.settings.mode,
            "ontology_id": bridge.settings.ontology_id,
            "gateway_configured": bool(bridge.settings.gateway_url),
            "auth_mode": "service_jwt" if bridge.uses_service_auth else ("static_token" if bridge.settings.token else "none"),
        }
        if probe:
            result.update(bridge.probe_health())
        return result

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

    def verify_delivery(request, body, object_type, object_id, prop, value):
        _require_bridge_secret(request, bridge.settings.bridge_secret if bridge else None)
        settings = bridge.settings
        if settings.mode != "primary" or not settings.delivery_event_id:
            raise HTTPException(403, "Foundry field delivery is disabled")
        live = bridge._resolve_live_object(object_type, object_id)
        if not live:
            raise HTTPException(503, "Cannot verify current Foundry object")
        ref = live.get("ref") or {}
        if (ref.get("id", live.get("id")) != object_id or ref.get("type", object_type) != object_type
                or bridge._extract_prop(live, "eventId") != settings.delivery_event_id):
            raise HTTPException(403, "Foundry delivery scope mismatch")
        # The triggering action has exactly one revision-checked edit.
        if (bridge._extract_revision(live) != body.expectedRevision + 1
                or bridge._extract_prop(live, prop) != value):
            raise HTTPException(409, "Foundry effect is no longer current")
        return settings.delivery_event_id, live

    @app.post("/internal/foundry-effects/tak-cot")
    def effect_tak_cot(body: TakCotEffectInput, request: Request):
        event_id, _ = verify_delivery(request, body, "ArrivalPlan", body.planId, "receptionStage", body.stage)
        if not tak_transport or tak_transport.settings.event_id != event_id:
            raise HTTPException(503, "TAK not configured for this event")
        report = {"text": f"ArrivalPlan {body.planId} / {body.stage} / v{body.expectedRevision + 1}"}
        result = record_delivery(store, tak_transport, event_id, "report", "foundry-" + body.effectId,
                                 report, "foundry")
        if result["status"] != "received":
            raise HTTPException(503, result["status"])
        return {"effectId": body.effectId, "delivered": True, "evidence": "tak_server_readback",
                "cot_uid": result["cot_uid"], "received_at": result["received_at"]}

    @app.post("/internal/foundry-effects/rns-envelope")
    def effect_rns_envelope(body: RnsEnvelopeEffectInput, request: Request):
        event_id, leg = verify_delivery(request, body, "TransferLeg", body.transferId, "vehicleId", body.vehicleId)
        driver = bridge._extract_prop(leg, "driverId")
        if not isinstance(driver, str) or not driver or bridge._extract_prop(leg, "dispatchState") not in (
            "assigned", "acknowledged"
        ):
            raise HTTPException(409, "Transfer is not dispatchable")
        if not rns_gateway:
            raise HTTPException(503, "RNS gateway unavailable")
        result = rns_gateway.dispatch_vehicle_change(
            event_id, driver, body.effectId,
            {"transferId": body.transferId, "vehicleId": body.vehicleId, "revision": body.expectedRevision + 1},
        )
        if result["status"] != "delivered" or not result["ack_received_at"]:
            raise HTTPException(503, result["status"])
        return {"effectId": body.effectId, "delivered": True, "evidence": "lxmf_delivery",
                "envelope_id": result["envelope_id"], "received_at": result["ack_received_at"]}
