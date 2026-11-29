#!/usr/bin/env python3
"""Idempotent backfill from Project TOC `golf_ops` PostgreSQL into MDN Foundry (`TocOperations@3.0.0`).

Reads `events`, `field_people` (+ `field_event_roster`), `objects` (`Vehicle`, `Room`,
`TransferLeg`, `Session`), `arrival_plans` (decomposing `Site`, `Flight`, `Player`,
`ArrivalPassenger`, and `HotelStay`), `messages` (`ChannelMessage`), and optional
observations from `golf_ops`, then writes them into Foundry via `POST /ontology/actions`
in strict v3.0.0 dependency order with deterministic `requestId` values so re-runs are
100% idempotent.

Dependency order:
  1. Site
  2. Event
  3. Person (Global)
  4. EventMembership
  5. Vehicle (Global) + AllocateVehicleToEvent
  6. Room (Global) + AllocateRoomToEvent
  7. Flight (Global)
  8. TransferLeg & Session
  9. ArrivalPlan
  10. Player (Global) + ArrivalPassenger
  11. HotelStay
  12. ChannelMessage
  13. FlightObservation / TakObservation (if present)

Environment variables (all overridable via CLI flags):
  OPS_DATABASE_URL           PostgreSQL DSN for golf_ops
  OPS_FOUNDRY_GATEWAY_URL    Foundry Gateway base URL (e.g. http://127.0.0.1:8787)
  OPS_FOUNDRY_ONTOLOGY_ID    Ontology ID (default: TocOperations)
  OPS_FOUNDRY_AUTH_URL       Service token URL (e.g. http://127.0.0.1:8788/foundry-auth/oauth/service-token)
  OPS_FOUNDRY_SERVICE_SECRET Shared secret for service-to-service RS256 JWT
  OPS_FOUNDRY_HOST_HEADER    Optional Host header (e.g. protocolx.mandonothing.com)
  OPS_FOUNDRY_TOKEN          Optional static bearer token fallback
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

# Allow running directly as `python3 foundry/scripts/backfill_golf_ops.py`
REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from app.foundry_bridge import FoundryBridge, FoundryBridgeSettings  # noqa: E402

FLIGHT_NUMBER_RE = re.compile(r"^[A-Z0-9]{2}\d{1,4}[A-Z]?$")
LOCAL_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
HK_LOCAL_TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
E164_PHONE_RE = re.compile(r"^\+[1-9]\d{6,14}$")

DEFAULT_AIRPORT_SITE_ID = "site-hkg-airport"
DEFAULT_CONFERENCE_SITE_ID = "site-conference-venue"
DEFAULT_EVENT_START = "2026-11-23T00:00:00Z"
DEFAULT_EVENT_END = "2026-12-31T23:59:59Z"


class GlobalEntityConflictError(ValueError):
    """Raised when the same global Person/Vehicle/Room ID has conflicting attributes across events."""


def deterministic_request_id(action: str, key: str, prefix: str = "backfill-v3") -> str:
    """Build a deterministic Foundry requestId (1..128 chars) for idempotent retries."""
    raw = f"{prefix}:{action}:{key}"
    if len(raw) <= 128:
        return raw
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]
    return f"{prefix}:{action}:{digest}"[:128]


def _ref(object_type: str, object_id: str) -> dict[str, str]:
    return {"type": object_type, "id": object_id}


def _non_empty(value: Any, fallback: str) -> str:
    text = str(value).strip() if value is not None else ""
    return text if text else fallback


def _optional_text(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text if text else None


def _safe_int(value: Any, minimum: int, default: int) -> int:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return max(minimum, default)
    return max(minimum, parsed)


def _normalize_iso_datetime(value: Any, fallback: str | None = None) -> str | None:
    raw = _optional_text(value)
    if not raw:
        return fallback
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.isoformat().replace("+00:00", "Z")
    except ValueError:
        return fallback


def _normalize_local_date(value: Any, fallback: str = "2026-11-23") -> str:
    raw = _optional_text(value)
    if raw and LOCAL_DATE_RE.match(raw):
        return raw
    if raw and len(raw) >= 10 and LOCAL_DATE_RE.match(raw[:10]):
        return raw[:10]
    return fallback


def _normalize_hk_local_time(value: Any) -> str | None:
    raw = _optional_text(value)
    if not raw:
        return None
    if HK_LOCAL_TIME_RE.match(raw):
        return raw
    # Strip trailing :SS (e.g. "11:27:00" -> "11:27")
    if len(raw) >= 5 and HK_LOCAL_TIME_RE.match(raw[:5]):
        return raw[:5]
    return None


def _normalize_flight_number(value: Any, fallback: str = "CX000") -> str:
    raw = re.sub(r"\s+", "", str(value or "").upper())
    return raw if FLIGHT_NUMBER_RE.match(raw) else fallback


def _normalize_e164(value: Any) -> str | None:
    raw = _optional_text(value)
    if raw and E164_PHONE_RE.match(raw):
        return raw
    return None


def _site_id(kind_prefix: str, label: str) -> str:
    digest = hashlib.sha256(label.strip().lower().encode("utf-8")).hexdigest()[:10]
    return f"site-{kind_prefix}-{digest}"


def _map_domain(ontology_id: str) -> str:
    lowered = (ontology_id or "").lower()
    if "golf" in lowered:
        return "golf"
    if "conference" in lowered:
        return "conference"
    return "custom"


def _map_readiness(raw: Any) -> str:
    val = str(raw or "").strip().lower()
    if val in ("available", "ready", "active"):
        return "available"
    if val in ("maintenance", "repair"):
        return "maintenance"
    return "unavailable"


def _map_role(raw: Any) -> str:
    val = str(raw or "").strip().lower()
    if val in ("dispatcher", "staff", "driver", "greeter", "steward"):
        return val
    return "staff"


def _map_vip_tier(raw: Any) -> str:
    val = str(raw or "").strip().lower()
    if val in ("vvip", "vip", "standard"):
        return val
    return "standard"


def _map_severity(data: dict[str, Any]) -> str:
    raw = str(data.get("severity") or data.get("kind") or "").strip().lower()
    if raw in ("urgent", "critical", "high", "vehicle", "emergency"):
        return "urgent"
    if raw in ("warning", "warn", "assistance", "delay"):
        return "warning"
    return "info"


def _confirmed_provenance(source_id: str, *, version: Any = 1, occurred_at: str | None = None, recorded_at: str | None = None) -> dict[str, Any]:
    now_iso = recorded_at or DEFAULT_EVENT_START
    occ_iso = occurred_at or now_iso
    return {
        "sourceSystem": "golf_ops",
        "sourceId": source_id,
        "sourceVersion": f"v{version}",
        "occurredAt": occ_iso,
        "recordedAt": now_iso,
        "confirmationState": "confirmed",
    }


def _observation_provenance(source_id: str, *, source_system: str = "golf_ops", occurred_at: str, recorded_at: str, version: str | None = None) -> dict[str, Any]:
    prov: dict[str, Any] = {
        "sourceSystem": source_system,
        "sourceId": source_id,
        "occurredAt": occurred_at,
        "recordedAt": recorded_at,
    }
    if version:
        prov["sourceVersion"] = version
    return prov


def build_backfill_actions(
    snapshot: dict[str, list[dict[str, Any]]],
    *,
    recorded_at: str | None = None,
) -> list[tuple[str, str, dict[str, Any]]]:
    """Transform raw `golf_ops` table rows into ordered `(action_name, object_key, input)` tuples.

    Strict v3.0.0 dependency order:
      Site -> Event -> Person -> EventMembership -> Vehicle/Room (+ Allocate) ->
      Flight -> TransferLeg/Session -> ArrivalPlan -> Player/ArrivalPassenger ->
      HotelStay -> ChannelMessage -> Observations.
    """
    rec_ts = recorded_at or DEFAULT_EVENT_START
    actions: list[tuple[str, str, dict[str, Any]]] = []

    events = snapshot.get("events", [])
    field_people = snapshot.get("field_people", [])
    roster = snapshot.get("field_event_roster", [])
    objects = snapshot.get("objects", [])
    arrival_plans = snapshot.get("arrival_plans", [])
    messages = snapshot.get("messages", [])
    pickup_flight_links = snapshot.get("pickup_flight_links", [])
    rns_locations = snapshot.get("rns_locations", [])
    tak_inbound_events = snapshot.get("tak_inbound_events", [])
    flight_observations = snapshot.get("flight_observations", [])
    tak_observations = snapshot.get("tak_observations", [])

    known_events: list[str] = []
    default_golf_event: str | None = None
    event_rows: list[tuple[str, str, str]] = []
    for row in events:
        event_id = _non_empty(row.get("id"), "unknown-event")
        domain = _map_domain(str(row.get("ontology_id") or ""))
        known_events.append(event_id)
        if domain == "golf" and default_golf_event is None:
            default_golf_event = event_id
        event_rows.append((event_id, _non_empty(row.get("title"), event_id), domain))

    fallback_event = default_golf_event or (known_events[0] if known_events else "golf-demo")
    known_event_set = set(known_events)

    # Pre-parse objects and check for conflicting duplicate global IDs
    vehicles_by_id: dict[str, dict[str, Any]] = {}
    vehicle_allocations: list[tuple[str, str]] = []  # (event_id, vehicle_id)
    rooms_by_id: dict[str, dict[str, Any]] = {}
    room_allocations: list[tuple[str, str]] = []  # (event_id, room_id)
    transfers: list[tuple[str, str, int, dict[str, Any]]] = []
    sessions: list[tuple[str, str, int, dict[str, Any]]] = []
    event_actor_roles: dict[tuple[str, str], str] = {}  # (event_id, person_id) -> role

    for row in objects:
        eid = _non_empty(row.get("event_id"), fallback_event)
        otype = str(row.get("object_type") or "")
        oid = _non_empty(row.get("id"), "")
        version = _safe_int(row.get("version"), 1, 1)
        if not oid or eid not in known_event_set:
            continue
        raw_data = row.get("data")
        data = json.loads(raw_data) if isinstance(raw_data, str) else (raw_data or {})
        if otype == "Vehicle":
            canonical = {
                "callsign": _non_empty(data.get("callsign"), oid),
                "seats": _safe_int(data.get("seats"), 1, 4),
                "readiness": _map_readiness(data.get("readiness")),
            }
            if oid in vehicles_by_id and vehicles_by_id[oid]["canonical"] != canonical:
                raise GlobalEntityConflictError(
                    f"Conflicting global Vehicle '{oid}' across events: "
                    f"{vehicles_by_id[oid]['event_id']}={vehicles_by_id[oid]['canonical']} vs {eid}={canonical}"
                )
            vehicles_by_id.setdefault(oid, {"canonical": canonical, "version": version, "event_id": eid})
            if (eid, oid) not in vehicle_allocations:
                vehicle_allocations.append((eid, oid))
        elif otype == "Room":
            canonical = {
                "roomLabel": _non_empty(data.get("room_name") or data.get("label"), oid),
                "capacity": _safe_int(data.get("seat_capacity") or data.get("capacity"), 1, 10),
                "readiness": _map_readiness(data.get("operational_state") or data.get("readiness")),
            }
            if oid in rooms_by_id and rooms_by_id[oid]["canonical"] != canonical:
                raise GlobalEntityConflictError(
                    f"Conflicting global Room '{oid}' across events: "
                    f"{rooms_by_id[oid]['event_id']}={rooms_by_id[oid]['canonical']} vs {eid}={canonical}"
                )
            rooms_by_id.setdefault(oid, {"canonical": canonical, "version": version, "event_id": eid})
            if (eid, oid) not in room_allocations:
                room_allocations.append((eid, oid))
        elif otype == "TransferLeg":
            transfers.append((eid, oid, version, data))
            driver = _optional_text(data.get("assigned_driver"))
            if driver:
                event_actor_roles.setdefault((eid, driver), "driver")
        elif otype == "Session":
            sessions.append((eid, oid, version, data))
            steward = _optional_text(data.get("steward"))
            if steward:
                event_actor_roles.setdefault((eid, steward), "steward")

    parsed_plans: list[tuple[str, str, int, dict[str, Any]]] = []
    for row in arrival_plans:
        eid = _non_empty(row.get("event_id"), fallback_event)
        task_id = _non_empty(row.get("task_id"), "")
        version = _safe_int(row.get("version"), 1, 1)
        if not task_id or eid not in known_event_set:
            continue
        raw_data = row.get("data")
        data = json.loads(raw_data) if isinstance(raw_data, str) else (raw_data or {})
        parsed_plans.append((eid, task_id, version, data))
        greeter = _optional_text(data.get("greeter"))
        if greeter:
            event_actor_roles.setdefault((eid, greeter), "greeter")

    # 1. Sites (Airport, Conference Venue, Meeting Points, Hotels)
    registered_sites: dict[str, dict[str, Any]] = {}

    def register_site(site_id: str, name: str, kind: str, lat: float, lon: float, address: str | None = None) -> str:
        if site_id not in registered_sites:
            payload: dict[str, Any] = {
                "id": site_id,
                "name": name,
                "kind": kind,
                "latitude": lat,
                "longitude": lon,
            }
            if address is not None:
                payload["address"] = address
            registered_sites[site_id] = payload
            actions.append(("RegisterSite", site_id, payload))
        return site_id

    register_site(DEFAULT_AIRPORT_SITE_ID, "Hong Kong International Airport (HKG)", "airport", 22.3080, 113.9185, "1 Sky Plaza Rd, Chek Lap Kok, Hong Kong")
    if rooms_by_id or any(d == "conference" for _, _, d in event_rows):
        register_site(DEFAULT_CONFERENCE_SITE_ID, "AI Forum Conference Venue", "venue", 22.2830, 114.1730, "Hong Kong Convention Venue")

    plan_meeting_site: dict[str, str] = {}
    plan_hotel_site: dict[str, str] = {}
    for _, task_id, _, data in parsed_plans:
        mp_label = _non_empty(data.get("meeting_point"), "HKIA Arrivals")
        mp_id = _site_id("mp", mp_label)
        register_site(mp_id, mp_label, "meeting_point", 22.3080, 113.9185)
        plan_meeting_site[task_id] = mp_id

        hotel = data.get("hotel") if isinstance(data.get("hotel"), dict) else {}
        hotel_name = _optional_text(hotel.get("name"))
        if hotel_name:
            h_id = _site_id("hotel", hotel_name)
            register_site(h_id, hotel_name, "hotel", 22.2855, 114.1577, _optional_text(hotel.get("address")))
            plan_hotel_site[task_id] = h_id

    # 2. Events
    for event_id, title, domain in event_rows:
        actions.append((
            "CreateEvent",
            event_id,
            {
                "id": event_id,
                "title": title,
                "domain": domain,
                "status": "active",
                "startsAt": DEFAULT_EVENT_START,
                "endsAt": DEFAULT_EVENT_END,
                "timezone": "Asia/Hong_Kong",
            },
        ))

    # 3. Persons (Global) — detect conflicting duplicate person IDs
    people_by_id: dict[str, dict[str, Any]] = {}
    for row in field_people:
        pid = _optional_text(row.get("id"))
        if not pid:
            continue
        canonical = {
            "name": _non_empty(row.get("name"), pid),
            "callsign": _non_empty(row.get("callsign"), pid),
            "role": _map_role(row.get("role")),
        }
        if pid in people_by_id and people_by_id[pid] != canonical:
            raise GlobalEntityConflictError(
                f"Conflicting global Person '{pid}': {people_by_id[pid]} vs {canonical}"
            )
        people_by_id[pid] = canonical

    # Also register any referenced actor IDs not in field_people (e.g., demo-staff, demo-other)
    # Use 'staff' (or 'dispatcher') so multi-role actors satisfy driver, greeter, and steward guards.
    for (_, actor_id) in sorted(event_actor_roles.keys()):
        if actor_id not in people_by_id:
            role = "dispatcher" if "dispatcher" in actor_id.lower() else "staff"
            people_by_id[actor_id] = {
                "name": actor_id,
                "callsign": actor_id.upper(),
                "role": role,
            }

    for pid in sorted(people_by_id.keys()):
        info = people_by_id[pid]
        person_payload: dict[str, Any] = {
            "id": pid,
            "name": info["name"],
            **_confirmed_provenance(pid, version=1, occurred_at=DEFAULT_EVENT_START, recorded_at=rec_ts),
        }
        actions.append(("RegisterPerson", pid, person_payload))

    # 4. EventMemberships (roster + referenced actors)
    memberships: dict[tuple[str, str], str] = {}
    for r in roster:
        pid = _optional_text(r.get("person_id"))
        eid = _optional_text(r.get("event_id"))
        if pid and eid and eid in known_event_set and pid in people_by_id:
            memberships[(eid, pid)] = people_by_id[pid]["role"]

    for (eid, pid) in sorted(event_actor_roles.keys()):
        if eid in known_event_set and pid in people_by_id:
            if (eid, pid) not in memberships:
                memberships[(eid, pid)] = people_by_id[pid]["role"]

    # Ensure every field_people record has at least one EventMembership (no orphan Person)
    rostered_people = {pid for (_, pid) in memberships}
    for pid in sorted(people_by_id.keys()):
        if pid not in rostered_people:
            memberships[(fallback_event, pid)] = people_by_id[pid]["role"]

    for (eid, pid) in sorted(memberships.keys()):
        mem_id = f"{eid}:{pid}"
        actions.append((
            "AssignEventMember",
            mem_id,
            {
                "id": mem_id,
                "event": _ref("Event", eid),
                "person": _ref("Person", pid),
                "role": memberships[(eid, pid)],
                "callsign": people_by_id[pid]["callsign"],
                "suspended": False,
            },
        ))

    # 5. Vehicles (Global) + AllocateVehicleToEvent
    for vid in sorted(vehicles_by_id.keys()):
        info = vehicles_by_id[vid]
        c = info["canonical"]
        actions.append((
            "RegisterVehicle",
            vid,
            {
                "id": vid,
                "callsign": c["callsign"],
                "seats": c["seats"],
                "readiness": c["readiness"],
                **_confirmed_provenance(vid, version=info["version"], occurred_at=DEFAULT_EVENT_START, recorded_at=rec_ts),
            },
        ))

    for eid, vid in sorted(vehicle_allocations):
        actions.append((
            "AllocateVehicleToEvent",
            f"{eid}:{vid}",
            {
                "event": _ref("Event", eid),
                "vehicle": _ref("Vehicle", vid),
            },
        ))

    # 6. Rooms (Global) + AllocateRoomToEvent
    for rid in sorted(rooms_by_id.keys()):
        info = rooms_by_id[rid]
        c = info["canonical"]
        actions.append((
            "RegisterRoom",
            rid,
            {
                "id": rid,
                "site": _ref("Site", DEFAULT_CONFERENCE_SITE_ID),
                "roomLabel": c["roomLabel"],
                "capacity": c["capacity"],
                "readiness": c["readiness"],
            },
        ))

    for eid, rid in sorted(room_allocations):
        actions.append((
            "AllocateRoomToEvent",
            f"{eid}:{rid}",
            {
                "event": _ref("Event", eid),
                "room": _ref("Room", rid),
            },
        ))

    # 7. Flights (Global) from arrival_plans
    registered_flights: set[str] = set()
    plan_flight_id: dict[str, str] = {}
    for _, task_id, _, data in parsed_plans:
        flight_no = _normalize_flight_number(data.get("flight"))
        service_date = _normalize_local_date(data.get("flight_date"))
        fid = f"{flight_no}:{service_date}"
        plan_flight_id[task_id] = fid
        if fid not in registered_flights:
            registered_flights.add(fid)
            actions.append((
                "RegisterFlight",
                fid,
                {
                    "id": fid,
                    "flightNumber": flight_no,
                    "serviceDate": service_date,
                    "arrivalAirport": "HKG",
                },
            ))

    # 8. TransferLegs & Sessions (+ existing Vehicle assignments)
    registered_transfers: set[str] = set()
    transfer_title_map: dict[str, str] = {}
    transfer_event_map: dict[str, str] = {}
    base_alloc_dt = datetime.fromisoformat(DEFAULT_EVENT_START.replace("Z", "+00:00"))
    for idx, (eid, oid, version, data) in enumerate(transfers):
        if oid in registered_transfers:
            continue
        driver = _optional_text(data.get("assigned_driver")) or next(iter(people_by_id), "demo-staff")
        mem_id = f"{eid}:{driver}"
        registered_transfers.add(oid)
        title = _non_empty(data.get("title"), f"Transfer {oid}")
        transfer_title_map[oid] = title
        transfer_event_map[oid] = eid
        payload: dict[str, Any] = {
            "id": oid,
            "event": _ref("Event", eid),
            "driverMembership": _ref("EventMembership", mem_id),
            "driver": _ref("Person", driver),
            "title": title,
            "passengers": _safe_int(data.get("passengers"), 1, 1),
            **_confirmed_provenance(oid, version=version, occurred_at=DEFAULT_EVENT_START, recorded_at=rec_ts),
        }
        pickup_at = _normalize_iso_datetime(data.get("pickup_at"))
        if pickup_at:
            payload["pickupAt"] = pickup_at
        actions.append(("CreateTransferLeg", oid, payload))

        vid = _optional_text(data.get("vehicle_id"))
        if vid and vid in vehicles_by_id:
            if pickup_at:
                start_dt = datetime.fromisoformat(pickup_at.replace("Z", "+00:00"))
            else:
                start_dt = base_alloc_dt + timedelta(hours=idx * 3)
            end_dt = start_dt + timedelta(hours=2)
            actions.append((
                "AssignVehicle",
                f"{oid}:{vid}",
                {
                    "transfer": _ref("TransferLeg", oid),
                    "expectedRevision": 1,
                    "vehicle": _ref("Vehicle", vid),
                    "allocations": [{
                        "allocation": oid,
                        "resource": _ref("Vehicle", vid),
                        "start": start_dt.isoformat().replace("+00:00", "Z"),
                        "end": end_dt.isoformat().replace("+00:00", "Z"),
                    }],
                },
            ))

    registered_sessions: set[str] = set()
    for eid, oid, _, data in sessions:
        if oid in registered_sessions:
            continue
        steward = _optional_text(data.get("steward")) or next(iter(people_by_id), "demo-staff")
        mem_id = f"{eid}:{steward}"
        registered_sessions.add(oid)
        session_payload: dict[str, Any] = {
            "id": oid,
            "event": _ref("Event", eid),
            "stewardMembership": _ref("EventMembership", mem_id),
            "steward": _ref("Person", steward),
            "sessionName": _non_empty(data.get("session_name"), oid),
            "brief": _non_empty(data.get("brief"), "Session"),
            "speaker": _non_empty(data.get("speaker"), "TBD"),
            "attendees": _safe_int(data.get("expected_attendees") or data.get("attendees"), 1, 1),
        }
        pickup_at = _normalize_iso_datetime(data.get("pickup_at"))
        if pickup_at:
            session_payload["pickupAt"] = pickup_at
        actions.append(("CreateSession", oid, session_payload))

    # 9. ArrivalPlans + 10. Players & ArrivalPassengers + 11. HotelStays
    registered_players: set[str] = set()
    for eid, task_id, version, data in parsed_plans:
        if task_id not in registered_transfers or transfer_event_map.get(task_id) != eid:
            continue
        hotel = data.get("hotel") if isinstance(data.get("hotel"), dict) else {}
        greeter = _optional_text(data.get("greeter")) or next(iter(people_by_id), "demo-staff")
        greeter_mem_id = f"{eid}:{greeter}"
        plan_title = transfer_title_map.get(task_id) or f"{_normalize_flight_number(data.get('flight'))} Arrival"

        actions.append((
            "CreateArrivalPlan",
            task_id,
            {
                "id": task_id,
                "event": _ref("Event", eid),
                "transferLeg": _ref("TransferLeg", task_id),
                "flight": _ref("Flight", plan_flight_id[task_id]),
                "meetingPoint": _ref("Site", plan_meeting_site[task_id]),
                "greeterMembership": _ref("EventMembership", greeter_mem_id),
                "greeter": _ref("Person", greeter),
                "title": plan_title,
                "transferMinutes": _safe_int(hotel.get("transfer_minutes"), 5, 45),
                **_confirmed_provenance(task_id, version=version, occurred_at=DEFAULT_EVENT_START, recorded_at=rec_ts),
            },
        ))

        players = data.get("players") if isinstance(data.get("players"), list) else []
        player_names: list[str] = []
        for idx, player in enumerate(players):
            if not isinstance(player, dict):
                continue
            raw_pid = _optional_text(player.get("id")) or f"{task_id}-p{idx + 1}"
            pid = raw_pid if raw_pid.startswith("player-") else f"player-{raw_pid}"
            full_name = _non_empty(player.get("name") or player.get("full_name"), f"Player {idx + 1}")
            player_names.append(full_name)

            if pid not in registered_players:
                registered_players.add(pid)
                player_payload: dict[str, Any] = {
                    "id": pid,
                    "fullName": full_name,
                    "vipTier": _map_vip_tier(player.get("vip_tier")),
                    "nationality": _optional_text(player.get("nationality")),
                    "notes": _optional_text(player.get("notes") or data.get("notes")),
                    **_confirmed_provenance(pid, version=1, occurred_at=DEFAULT_EVENT_START, recorded_at=rec_ts),
                }
                phone = _normalize_e164(player.get("contact_phone") or player.get("phone"))
                if phone:
                    player_payload["contactPhone"] = phone
                actions.append(("RegisterPlayer", pid, player_payload))

            pax_id = f"{task_id}:{pid}"
            actions.append((
                "AddArrivalPassenger",
                pax_id,
                {
                    "id": pax_id,
                    "event": _ref("Event", eid),
                    "arrivalPlan": _ref("ArrivalPlan", task_id),
                    "player": _ref("Player", pid),
                    "partySize": _safe_int(player.get("party_size"), 1, 1),
                    "bagCount": _safe_int(player.get("bag_count"), 0, 1),
                },
            ))

        hotel_site_id = plan_hotel_site.get(task_id)
        if hotel_site_id:
            stay_id = f"hotelstay:{task_id}"
            guest_name = _non_empty(" / ".join(player_names), plan_title)
            stay_payload: dict[str, Any] = {
                "id": stay_id,
                "event": _ref("Event", eid),
                "arrivalPlan": _ref("ArrivalPlan", task_id),
                "hotelSite": _ref("Site", hotel_site_id),
                "guestName": guest_name,
                "confirmationCode": _optional_text(hotel.get("confirmation_code")),
                "roomNumber": _optional_text(hotel.get("room_number")),
                "checkInDate": _normalize_local_date(hotel.get("check_in"), _normalize_local_date(data.get("flight_date"))),
                "confirmed": bool(hotel.get("confirmed", False)),
                **_confirmed_provenance(stay_id, version=version, occurred_at=DEFAULT_EVENT_START, recorded_at=rec_ts),
            }
            latest_ci = _normalize_hk_local_time(hotel.get("latest_check_in"))
            if latest_ci:
                stay_payload["latestCheckIn"] = latest_ci
            actions.append(("CreateHotelStay", stay_id, stay_payload))

    # 12. ChannelMessages (Observation — confirmationState written as literal 'unconfirmed' by Action)
    for row in messages:
        raw_msg_id = _optional_text(row.get("id"))
        eid = _optional_text(row.get("event_id"))
        if not raw_msg_id or not eid or eid not in known_event_set:
            continue
        msg_id = raw_msg_id if raw_msg_id.startswith("msg-") else f"msg-{raw_msg_id}"
        raw_data = row.get("data")
        data = json.loads(raw_data) if isinstance(raw_data, str) else (raw_data or {})
        body_text = _optional_text(data.get("text") or data.get("body") or data.get("incident_label"))
        if not body_text:
            continue
        sent_at = _normalize_iso_datetime(data.get("created_at"), DEFAULT_EVENT_START) or DEFAULT_EVENT_START
        base_msg: dict[str, Any] = {
            "id": msg_id,
            "event": _ref("Event", eid),
            "channel": _non_empty(data.get("voice_channel_id") or data.get("source"), "dispatch"),
            "senderActor": _non_empty(data.get("author") or data.get("speaker"), "system"),
            "body": body_text[:2000],
            "severity": _map_severity(data),
            "sentAt": sent_at,
            **_observation_provenance(raw_msg_id, source_system="golf_ops", occurred_at=sent_at, recorded_at=rec_ts),
        }
        subject_ref = data.get("subject_ref") if isinstance(data.get("subject_ref"), dict) else {}
        transfer_id = _optional_text(subject_ref.get("id")) if subject_ref.get("object_type") == "TransferLeg" else None
        if transfer_id and transfer_id in registered_transfers and transfer_event_map.get(transfer_id) == eid:
            actions.append((
                "PostTransferChannelMessage",
                msg_id,
                {**base_msg, "subjectTransferLeg": _ref("TransferLeg", transfer_id)},
            ))
        else:
            actions.append(("PostChannelMessage", msg_id, base_msg))

    # 13. Live/Historical Observations (pickup_flight_links, rns_locations, tak_inbound_events, plus explicit lists)
    seen_flight_obs: set[str] = set()
    for row in pickup_flight_links:
        eid = _optional_text(row.get("event_id")) or fallback_event
        if eid not in known_event_set:
            continue
        raw_obs = row.get("observation")
        if not raw_obs:
            continue
        obs = json.loads(raw_obs) if isinstance(raw_obs, str) else raw_obs
        if not isinstance(obs, dict):
            continue
        flight_no = _normalize_flight_number(row.get("flight"))
        service_date = _normalize_local_date(row.get("day"))
        fid = f"{flight_no}:{service_date}"
        source_time = _normalize_iso_datetime(obs.get("source_time"), DEFAULT_EVENT_START) or DEFAULT_EVENT_START
        obs_id = f"flightobs:{flight_no}:{service_date}:{source_time}"
        if obs_id in seen_flight_obs:
            continue
        seen_flight_obs.add(obs_id)
        if fid not in registered_flights:
            registered_flights.add(fid)
            reg_flight: dict[str, Any] = {
                "id": fid,
                "flightNumber": flight_no,
                "serviceDate": service_date,
                "arrivalAirport": "HKG",
            }
            sched_iso = FoundryBridge._hk_clock_to_iso(service_date, obs.get("scheduled"))
            if sched_iso:
                reg_flight["scheduledAt"] = sched_iso
            actions.append(("RegisterFlight", fid, reg_flight))
        mapped = FoundryBridge.map_flight_observation(
            eid,
            {
                "id": obs_id,
                "flight_number": flight_no,
                "service_date": service_date,
                "flight_id": fid,
                "status": obs.get("status", "other"),
                "source_time": source_time,
                "source_system": "hkia_feed",
                "source_id": obs_id,
                "scheduled_at": FoundryBridge._hk_clock_to_iso(service_date, obs.get("scheduled")),
                "estimated_at": obs.get("estimated_at") or FoundryBridge._hk_clock_to_iso(service_date, obs.get("estimated")),
                "actual_at": FoundryBridge._hk_clock_to_iso(service_date, obs.get("actual")),
                "recorded_at": rec_ts,
            },
        )
        actions.append((mapped["action"], obs_id, mapped["parameters"]))

    for row in rns_locations:
        eid = _optional_text(row.get("event_id")) or fallback_event
        if eid not in known_event_set:
            continue
        env_id = _optional_text(row.get("envelope_id"))
        if not env_id:
            continue
        actor = _optional_text(row.get("actor")) or "unknown"
        loc_kind = str(row.get("location_kind") or "point_marker")
        obs_at = _normalize_iso_datetime(row.get("observed_at"), DEFAULT_EVENT_START) or DEFAULT_EVENT_START
        obs_dict: dict[str, Any] = {
            "id": f"takobs:{env_id}",
            "cot_uid": f"rns-{actor}",
            "cot_type": "a-f-G-U-C" if loc_kind == "peer_pli" else "b-m-p-s-m",
            "category": "position" if loc_kind == "peer_pli" else "marker",
            "callsign": _optional_text(row.get("title")) or actor,
            "lat": float(row["latitude"]),
            "lon": float(row["longitude"]),
            "observed_at": obs_at,
            "received_at": rec_ts,
            "source_system": "rns_mesh",
            "source_id": env_id,
        }
        if loc_kind == "peer_pli" and actor in people_by_id:
            obs_dict["person_id"] = actor
        mapped = FoundryBridge.map_tak_observation(eid, obs_dict)
        actions.append((mapped["action"], mapped["parameters"]["id"], mapped["parameters"]))

    for row in tak_inbound_events:
        eid = _optional_text(row.get("event_id")) or fallback_event
        if eid not in known_event_set:
            continue
        cot_uid = _optional_text(row.get("cot_uid") or row.get("uid"))
        if not cot_uid:
            continue
        obs_at = _normalize_iso_datetime(row.get("observed_at") or row.get("received_at"), DEFAULT_EVENT_START) or DEFAULT_EVENT_START
        obs_id = f"takobs:{cot_uid}:{obs_at}"
        mapped = FoundryBridge.map_tak_observation(
            eid,
            {
                "id": obs_id,
                "cot_uid": cot_uid,
                "cot_type": _non_empty(row.get("cot_type"), "a-f-G-U-C"),
                "category": str(row.get("category") or "position"),
                "callsign": _optional_text(row.get("callsign")),
                "lat": row.get("lat") if row.get("lat") is not None else row.get("latitude"),
                "lon": row.get("lon") if row.get("lon") is not None else row.get("longitude"),
                "observed_at": obs_at,
                "received_at": rec_ts,
                "source_system": "opentakserver",
                "source_id": obs_id,
            },
        )
        actions.append((mapped["action"], obs_id, mapped["parameters"]))

    for obs in flight_observations:
        eid = _optional_text(obs.get("event_id")) or fallback_event
        if eid not in known_event_set:
            continue
        mapped = FoundryBridge.map_flight_observation(eid, obs)
        fid = mapped["parameters"]["flight"]["id"]
        if fid not in registered_flights:
            registered_flights.add(fid)
            flight_no, _, sdate = fid.partition(":")
            actions.append((
                "RegisterFlight",
                fid,
                {
                    "id": fid,
                    "flightNumber": _normalize_flight_number(flight_no),
                    "serviceDate": _normalize_local_date(sdate),
                    "arrivalAirport": "HKG",
                },
            ))
        actions.append((mapped["action"], mapped["parameters"]["id"], mapped["parameters"]))

    for obs in tak_observations:
        eid = _optional_text(obs.get("event_id")) or fallback_event
        if eid not in known_event_set:
            continue
        mapped = FoundryBridge.map_tak_observation(eid, obs)
        actions.append((mapped["action"], mapped["parameters"]["id"], mapped["parameters"]))

    return actions


def fetch_golf_ops_snapshot(database_url: str) -> dict[str, list[dict[str, Any]]]:
    """Read source rows from `golf_ops` PostgreSQL database."""
    import psycopg
    from psycopg.rows import dict_row

    snapshot: dict[str, list[dict[str, Any]]] = {}
    with psycopg.connect(database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT id, title, ontology_id FROM events ORDER BY id")
            snapshot["events"] = list(cur.fetchall())

            cur.execute("SELECT id, name, callsign, role FROM field_people ORDER BY id")
            snapshot["field_people"] = list(cur.fetchall())

            cur.execute("SELECT event_id, person_id FROM field_event_roster ORDER BY event_id, person_id")
            snapshot["field_event_roster"] = list(cur.fetchall())

            cur.execute("SELECT event_id, ontology_id, object_type, id, version, data FROM objects ORDER BY event_id, object_type, id")
            snapshot["objects"] = list(cur.fetchall())

            cur.execute("SELECT event_id, task_id, version, data FROM arrival_plans ORDER BY event_id, task_id")
            snapshot["arrival_plans"] = list(cur.fetchall())

            cur.execute("SELECT id, event_id, data FROM messages ORDER BY record_seq ASC")
            snapshot["messages"] = list(cur.fetchall())

            for table_key, sql in (
                (
                    "pickup_flight_links",
                    "SELECT event_id, day, flight, last_source, observation FROM pickup_flight_links WHERE observation IS NOT NULL ORDER BY day, flight",
                ),
                (
                    "rns_locations",
                    "SELECT event_id, envelope_id, actor, location_kind, title, latitude, longitude, observed_at FROM rns_locations ORDER BY observed_at ASC",
                ),
                (
                    "tak_inbound_events",
                    "SELECT * FROM tak_inbound_events ORDER BY 1 ASC",
                ),
            ):
                try:
                    cur.execute(sql)
                    snapshot[table_key] = list(cur.fetchall())
                except Exception:
                    conn.rollback()
                    snapshot[table_key] = []

    return snapshot


def run_backfill(
    bridge: FoundryBridge,
    snapshot: dict[str, list[dict[str, Any]]],
    *,
    dry_run: bool = False,
    prefix: str = "backfill-v3",
    ignore_conflicts: bool = True,
) -> dict[str, Any]:
    """Execute backfill actions against Foundry Gateway and return summary counts."""
    actions = build_backfill_actions(snapshot)
    counts = Counter()
    succeeded_by_action = Counter()
    errors: list[dict[str, Any]] = []

    for action_name, object_key, payload_input in actions:
        req_id = deterministic_request_id(action_name, object_key, prefix=prefix)
        if dry_run:
            counts["planned"] += 1
            succeeded_by_action[action_name] += 1
            continue

        effective_input = dict(payload_input)
        if action_name == "AssignVehicle":
            transfer_id = effective_input["transfer"]["id"]
            live = bridge._resolve_live_object("TransferLeg", transfer_id)
            if live is not None:
                if bridge._extract_prop(live, "vehicleId"):
                    counts["already_assigned"] += 1
                    succeeded_by_action[action_name] += 1
                    continue
                live_rev = bridge._extract_revision(live)
                if live_rev is not None:
                    effective_input["expectedRevision"] = live_rev

        result = bridge.apply_action(
            action_name,
            effective_input,
            idempotency_key=req_id,
            user={"actor": "backfill-script", "role": "dispatcher"},
        )
        detail_text = str(result.get("detail") or result.get("error") or "")
        detail_lower = detail_text.lower()
        is_duplicate_conflict = result.get("status") == 409 and (
            "already exists" in detail_lower
            or "duplicate" in detail_lower
            or "request id already used" in detail_lower
        )
        if result.get("mirrored"):
            counts["succeeded"] += 1
            succeeded_by_action[action_name] += 1
        elif ignore_conflicts and is_duplicate_conflict:
            counts["already_exists"] += 1
            succeeded_by_action[action_name] += 1
        else:
            counts["failed"] += 1
            errors.append({
                "action": action_name,
                "key": object_key,
                "requestId": req_id,
                "status": result.get("status"),
                "detail": detail_text,
            })

    return {
        "total": len(actions),
        "dry_run": dry_run,
        "counts": dict(counts),
        "by_action": dict(succeeded_by_action),
        "errors": errors,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Idempotently backfill golf_ops PostgreSQL into MDN Foundry (TocOperations@3.0.0).")
    parser.add_argument("--database-url", default=os.getenv("OPS_DATABASE_URL", "").strip())
    parser.add_argument("--gateway-url", default=os.getenv("OPS_FOUNDRY_GATEWAY_URL", "http://127.0.0.1:8787").strip())
    parser.add_argument("--ontology-id", default=os.getenv("OPS_FOUNDRY_ONTOLOGY_ID", "TocOperations").strip())
    parser.add_argument("--auth-url", default=os.getenv("OPS_FOUNDRY_AUTH_URL", "").strip() or None)
    parser.add_argument("--service-secret", default=os.getenv("OPS_FOUNDRY_SERVICE_SECRET", "").strip() or None)
    parser.add_argument("--token", default=os.getenv("OPS_FOUNDRY_TOKEN", "").strip() or None)
    parser.add_argument("--host-header", default=os.getenv("OPS_FOUNDRY_HOST_HEADER", "").strip() or None)
    parser.add_argument("--prefix", default="backfill-v3", help="Deterministic requestId prefix")
    parser.add_argument("--dry-run", action="store_true", help="Plan actions without calling Foundry")
    parser.add_argument("--strict-conflicts", action="store_true", help="Fail on HTTP 409 instead of skipping")
    args = parser.parse_args(argv)

    if not args.database_url:
        print("ERROR: OPS_DATABASE_URL or --database-url is required.", file=sys.stderr)
        return 2

    settings = FoundryBridgeSettings(
        gateway_url=args.gateway_url.rstrip("/"),
        ontology_id=args.ontology_id or "TocOperations",
        mode="shadow",  # capture per-action errors instead of aborting mid-run
        token=args.token,
        auth_url=args.auth_url,
        service_secret=args.service_secret,
        host_header=args.host_header,
        timeout_s=15.0,
    )
    bridge = FoundryBridge(settings)
    snapshot = fetch_golf_ops_snapshot(args.database_url)
    summary = run_backfill(
        bridge,
        snapshot,
        dry_run=args.dry_run,
        prefix=args.prefix,
        ignore_conflicts=not args.strict_conflicts,
    )
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0 if not summary["errors"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
