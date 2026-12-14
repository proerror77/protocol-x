"""Activity-bound, opt-in positions and individually attested driver eligibility."""
from datetime import datetime, timedelta, timezone
import http.client
import os
import re
from urllib.parse import quote
from uuid import uuid4
from xml.etree.ElementTree import ParseError, fromstring

from fastapi import Depends, HTTPException, Response
from pydantic import Field, StrictBool, UUID4

from .bindings import event_and_definition
from .field import digest
from .models import StrictModel
from .tak import ID_PATTERN

BASE = "/api/events/{event_id}/field-sources"
TTL = timedelta(seconds=120)
RESERVED = re.compile(r"demo|synthetic|exercise|fixture|simulat|test|replay|mock|^golf-hk-(?:car-0[235]|staff-[ab])$", re.I)


class Fix(StrictModel):
    requestId: UUID4
    latitude: float = Field(strict=True, ge=22.1, le=22.6, allow_inf_nan=False)
    longitude: float = Field(strict=True, ge=113.8, le=114.5, allow_inf_nan=False)
    accuracyMeters: float = Field(strict=True, gt=0, le=100, allow_inf_nan=False)
    observedAt: str = Field(max_length=40)
    confirmed: StrictBool


class Member(StrictModel):
    personId: str = Field(min_length=1, max_length=256)


class Edit(Member):
    expectedRevision: int = Field(ge=0, strict=True)


class Qualification(Edit):
    confirmed: StrictBool
    validUntil: str | None = Field(max_length=40)


class Binding(Edit):
    confirmed: StrictBool
    uid: str | None = Field(max_length=80)


def enabled(settings, bridge):
    return bool(settings.tokens and bridge and bridge.settings.mode == "primary"
                and (bridge.uses_service_auth or bridge.settings.token)
                and os.getenv("OPS_FIELD_SOURCES_ENABLED") == "1")


def _now():
    return datetime.now(timezone.utc)


def _time(raw):
    if not isinstance(raw, str) or not re.fullmatch(
            r"\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,9})?)?(?:Z|[+-]\d\d:\d\d)", raw):
        raise ValueError
    return datetime.fromisoformat(raw).astimezone(timezone.utc)


def _utc(dt):
    return dt.isoformat(timespec="microseconds")


def _require(condition, code=409, message="记录已变更，请重新核实"):
    if not condition:
        raise HTTPException(code, message)


def _active(conn, field, event, person, device=None):
    if conn.execute("SELECT 1 FROM field_suspensions WHERE person_id=?", (person,)).fetchone():
        return False
    if device:
        return field.event_access(conn, event, person) and bool(conn.execute("""
            SELECT 1 FROM field_devices WHERE person_id=? AND token_hash=? AND revoked_at IS NULL
                AND expires_at>? AND (NOT ? OR auth_method='passkey')
        """, (person, device, _now().isoformat(), field.email_enrollment)).fetchone())
    return True


def _roster(bridge, event, person=None):
    where = {"eventId": event}
    if person is not None:
        where["personId"] = person
    query = dict(type="EventMembership", where=where, limit=100,
                 select=["id","eventId","personId","callsign","role","suspended"])
    members = {}
    for _ in range(20):
        try:
            status, data = bridge._post_gateway("/ontology/query", dict(
                ontology=bridge.settings.ontology_id, query=dict(query)))
            if status != 200 or not isinstance(data["items"], list):
                raise ValueError
            for item in data["items"]:
                row = item["properties"]
                pid = row["personId"]
                if (not pid or pid in members or any(row[k] != v for k,v in where.items()) or
                        item["ref"] != {"type":"EventMembership","id":row["id"]}):
                    raise ValueError
                members[pid] = row
            if not data.get("cursor"):
                return {pid: dict(id=pid, callsign=r["callsign"], role=r["role"])
                        for pid, r in members.items() if r["suspended"] is False}
            query["cursor"] = data["cursor"]
        except Exception:
            raise HTTPException(503, "无法核实活动成员") from None
    raise HTTPException(503, "成员列表未完整读取")


def _ensure_member(bridge, event, person):
    _require(person in _roster(bridge, event, person), 403, "未核实当前活动成员")


def _uid_allowed(transport, uid):
    return bool(ID_PATTERN.fullmatch(uid) and not RESERVED.search(uid)
                and uid not in (transport.settings.sender_uid, ".", ".."))


def _read_pli(transport, uid):
    """Read only the selected device on the configured, client-authenticated Marti origin."""
    config = transport.settings
    _require(_uid_allowed(transport, uid), 422, "不支持此设备标识")
    conn = http.client.HTTPSConnection(config.readback_host, config.readback_port,
                                       context=transport.context, timeout=4)
    try:
        conn.request("GET", "/Marti/api/cot/xml/" + quote(uid, safe=""))
        reply = conn.getresponse()
        if reply.status != 200:
            raise ValueError
        data = reply.read(16385)
        if len(data) > 16384 or b"<!DOCTYPE" in data.upper() or b"\0" in data:
            raise ValueError
        event = fromstring(data.decode("utf-8"))
        if (event.tag != "event" or event.get("uid") != uid or event.get("how") != "m-g"
                or not re.fullmatch(r"a-f-G-U-C(?:-[A-Za-z0-9]+)*", event.get("type", ""))
                or len(list(event.iter("event"))) != 1 or len(list(event.iter("point"))) != 1
                or event.find("detail/__chat") is not None or RESERVED.search(data.decode("utf-8"))):
            raise ValueError
        point = event.find("point")
        if point is None:
            raise ValueError
        lat, lon, accuracy = (float(point.attrib[k]) for k in ("lat", "lon", "ce"))
        if not (22.1 <= lat <= 22.6 and 113.8 <= lon <= 114.5 and 0 < accuracy <= 100):
            raise ValueError
        observed = _time(event.get("time"))
        expires = min(observed + TTL, _time(event.get("stale")))
        if not observed <= _now() < expires:
            raise ValueError
        return observed, expires, lat, lon
    except (OSError, http.client.HTTPException, ParseError, ValueError, OverflowError, KeyError):
        raise HTTPException(502, "未从 TAK 核实有效的设备定位") from None
    finally:
        conn.close()


def _state(conn, event, person):
    return conn.execute("""SELECT * FROM field_source_state WHERE event_id=? AND person_id=?""",
                        (event, person)).fetchone()


def _purge(conn):
    conn.execute("DELETE FROM field_source_fixes WHERE stale_at<=?", (_utc(_now()),))


def _save(conn, event, person, source, identity, request, observed, expires, lat, lon):
    _purge(conn)
    _require(observed <= _now() < expires, 409, "定位已过期")
    old = conn.execute("SELECT * FROM field_source_fixes WHERE event_id=? AND person_id=?",
                       (event, person)).fetchone()
    if old and old["observed_at"] >= _utc(observed):
        _require(old["source"] == source and old["request_id"] == request and old["identity_key"] == identity
                 and old["observed_at"] == _utc(observed) and old["latitude"] == lat and old["longitude"] == lon)
        return dict(status="confirmed", staleAt=old["stale_at"])
    conn.execute("""
        INSERT INTO field_source_fixes(event_id,person_id,source,identity_key,request_id,observed_at,stale_at,latitude,longitude)
        VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(event_id,person_id) DO UPDATE SET
        source=excluded.source,identity_key=excluded.identity_key,request_id=excluded.request_id,
        observed_at=excluded.observed_at,stale_at=excluded.stale_at,latitude=excluded.latitude,longitude=excluded.longitude
    """, (event, person, source, identity, request, _utc(observed), _utc(expires), lat, lon))
    return dict(status="confirmed", staleAt=_utc(expires))


def _public(row):
    until = row["qualified_until"] if row else None
    return dict(qualifiedUntil=until if until and _time(until) > _now() else None,
                takUid=row["tak_uid"] if row else None)


def _entry(person, member, state):
    return dict(member or {"id": person, "role": "inactive", "callsign": "已停用或离开活动"},
                active=bool(member), revision=state["revision"] if state else 0, **_public(state))


def snapshot(store, field, event_id, person_id):
    """Caller has checked the active Foundry membership for this event and person."""
    empty = dict(qualifiedUntil=None, takUid=None, position=None)
    if not getattr(field, "_field_sources_enabled", lambda: False)():
        return empty
    with store.connect(write=True) as conn:
        _purge(conn)
        if not _active(conn, field, event_id, person_id):
            return empty
        state = _state(conn, event_id, person_id)
        result = dict(_public(state), position=None)
        row = conn.execute("SELECT * FROM field_source_fixes WHERE event_id=? AND person_id=?",
                           (event_id, person_id)).fetchone()
        if not row or not (_time(row["observed_at"]) <= _now() < _time(row["stale_at"])):
            return result
        if row["source"] == "protocol_x":
            if not _active(conn, field, event_id, person_id, row["identity_key"]):
                return result
        elif row["source"] != "atak" or not state or not state["tak_uid"] or state["binding_id"] != row["identity_key"]:
            return result
        result["position"] = dict(subject="person", latitude=row["latitude"], longitude=row["longitude"],
                                  observedAt=row["observed_at"], staleAt=row["stale_at"], source=row["source"])
        return result


def register(app, settings, store, definitions, identity, field, transport):
    field._field_sources_enabled = lambda: enabled(settings, app.state.foundry_bridge)
    if settings.tokens:
        with store.connect(write=True) as conn:
            conn.executescript("""
                CREATE TABLE IF NOT EXISTS field_source_state (
                    event_id TEXT NOT NULL, person_id TEXT NOT NULL, qualified_until TEXT,
                    tak_uid TEXT UNIQUE, binding_id TEXT, bound_at TEXT,
                    PRIMARY KEY(event_id,person_id)
                );
                CREATE TABLE IF NOT EXISTS field_source_audit (
                    id TEXT PRIMARY KEY, event_id TEXT NOT NULL, person_id TEXT NOT NULL,
                    actor TEXT NOT NULL, recorded_at TEXT NOT NULL, action TEXT NOT NULL, value TEXT
                );
                CREATE TABLE IF NOT EXISTS field_source_requests (
                    request_id TEXT PRIMARY KEY, event_id TEXT NOT NULL, person_id TEXT NOT NULL,
                    observed_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS field_source_fixes (
                    event_id TEXT NOT NULL, person_id TEXT NOT NULL, source TEXT NOT NULL,
                    identity_key TEXT NOT NULL, request_id TEXT NOT NULL,
                    observed_at TEXT NOT NULL, stale_at TEXT NOT NULL,
                    latitude DOUBLE PRECISION NOT NULL, longitude DOUBLE PRECISION NOT NULL,
                    PRIMARY KEY(event_id,person_id)
                );
                CREATE INDEX IF NOT EXISTS field_fix_expiry ON field_source_fixes(stale_at);
            """)
            if conn.postgres:
                conn.execute("ALTER TABLE field_source_state ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 0")
            elif "revision" not in {row["name"] for row in conn.execute("PRAGMA table_info(field_source_state)")}:
                conn.execute("ALTER TABLE field_source_state ADD COLUMN revision INTEGER NOT NULL DEFAULT 0")
            _purge(conn)

    def scope(event_id: str, response: Response, user=Depends(identity)):
        _require(field._field_sources_enabled(), 503, "现场信息来源尚未启用")
        response.headers["Cache-Control"] = "private, no-store"
        field.require_event(event_id, user)
        with store.connect() as conn:
            event_and_definition(conn, event_id, definitions)
        return user

    def dispatcher(user=Depends(scope)):
        field.require_dispatcher(user)
        return user

    def tak_enabled(event):
        return bool(transport and transport.settings.event_id == event)

    def account(conn, event, person, user):
        if "device" in user:
            _require(_active(conn, field, event, user["actor"], user["device"]), 403, "当前设备已失效")
        _require(_active(conn, field, event, person), 403, "活动人员已停用")

    @app.post("/api/field/events/{event_id}/position")
    def position(event_id: str, body: Fix, user=Depends(scope)):
        person = field.require_person(user)
        _require(body.confirmed, 422, "请确认本次分享")
        try:
            observed = _time(body.observedAt)
        except (ValueError, OverflowError):
            raise HTTPException(422, "请提供有效的 UTC 时间") from None
        _require(body.observedAt.endswith(("Z", "+00:00")), 422, "请提供 UTC 定位时间")
        _ensure_member(app.state.foundry_bridge, event_id, person)
        with store.connect(write=True) as conn:
            account(conn, event_id, person, user)
            _require(timedelta(0) <= _now()-observed <= timedelta(seconds=30), 422, "请重新获取当前位置")
            request = str(body.requestId)
            prior = conn.execute("SELECT * FROM field_source_requests WHERE request_id=?", (request,)).fetchone()
            if prior:
                _require(prior["event_id"] == event_id and prior["person_id"] == person
                         and prior["observed_at"] == _utc(observed))
            else:
                conn.execute("INSERT INTO field_source_requests VALUES(?,?,?,?)",
                             (request, event_id, person, _utc(observed)))
            return _save(conn, event_id, person, "protocol_x", user["device"], request,
                         observed, observed + TTL, body.latitude, body.longitude)

    @app.get(BASE)
    def roster(event_id: str, user=Depends(dispatcher)):
        members = _roster(app.state.foundry_bridge, event_id)
        with store.connect(write=True) as conn:
            _purge(conn)
            saved = {row["person_id"]: row for row in conn.execute(
                "SELECT * FROM field_source_state WHERE event_id=?", (event_id,))}
            rows = []
            for pid in dict.fromkeys([*members, *saved]):
                member = members.get(pid) if _active(conn, field, event_id, pid) else None
                entry = _entry(pid, member, saved.get(pid))
                if member or entry["qualifiedUntil"] or entry["takUid"]:
                    rows.append(entry)
        return dict(members=rows, takEnabled=tak_enabled(event_id))

    def change(event, body, user, action, value):
        person = body.personId
        _require(body.confirmed, 422, "请逐项确认")
        member = _roster(app.state.foundry_bridge, event, person).get(person)
        with store.connect(write=True) as conn:
            # A departed person can still have an outstanding credential or UID
            # in this event. A dispatcher may revoke it but cannot issue another.
            if "device" in user:
                _require(_active(conn, field, event, user["actor"], user["device"]), 403, "当前设备已失效")
            if not _active(conn, field, event, person):
                member = None
            prior = _state(conn, event, person)
            _require(member or (value is None and prior), 403, "未核实当前活动成员")
            _require(body.expectedRevision == (prior["revision"] if prior else 0),
                     409, "成员资料已更新，请重新读取后确认")
            if value is None:
                _require(prior and prior["qualified_until" if action == "qualification" else "tak_uid"])
            if not prior:
                conn.execute("INSERT INTO field_source_state(event_id,person_id) VALUES(?,?)", (event,person))
            now = _utc(_now())
            expected = (event, person, body.expectedRevision)
            if action == "qualification":
                updated = conn.execute("""UPDATE field_source_state SET qualified_until=?,revision=revision+1
                                        WHERE event_id=? AND person_id=? AND revision=?""", (value, *expected))
            else:
                if value:
                    _require(not prior or not prior["tak_uid"], 409, "请先明确解除旧绑定")
                    _require(not conn.execute("SELECT 1 FROM field_source_state WHERE tak_uid=?", (value,)).fetchone(),
                             409, "设备已绑定，请先核实并解除旧绑定")
                updated = conn.execute("""UPDATE field_source_state SET tak_uid=?,binding_id=?,bound_at=?,revision=revision+1
                                        WHERE event_id=? AND person_id=? AND revision=?""",
                                       (value, str(uuid4()) if value else None, now if value else None, *expected))
                conn.execute("DELETE FROM field_source_fixes WHERE event_id=? AND person_id=? AND source='atak'",
                             (event,person))
            _require(updated.rowcount == 1)
            conn.execute("INSERT INTO field_source_audit VALUES(?,?,?,?,?,?,?)",
                         (str(uuid4()),event,person,user["actor"],now,action,value))
            return _entry(person, member, _state(conn,event,person))

    @app.post(BASE+"/qualification")
    def qualification(event_id: str, body: Qualification, user=Depends(dispatcher)):
        until = None
        if body.validUntil is not None:
            try:
                expires = _time(body.validUntil)
            except (ValueError, OverflowError):
                raise HTTPException(422, "资格截止时间无效") from None
            _require(timedelta(0) < expires-_now() <= timedelta(days=366), 422, "资格有效期必须在未来 366 天内")
            until = _utc(expires)
        return change(event_id, body, user, "qualification", until)

    @app.post(BASE+"/atak")
    def bind(event_id: str, body: Binding, user=Depends(dispatcher)):
        if body.uid is not None:
            _require(tak_enabled(event_id), 409, "本活动未配置 TAK")
            _require(_uid_allowed(transport, body.uid), 422, "不支持此设备标识")
        return change(event_id, body, user, "atak", body.uid)

    @app.post(BASE+"/refresh")
    def refresh(event_id: str, body: Member, user=Depends(dispatcher)):
        person = body.personId
        _require(tak_enabled(event_id), 409, "本活动未配置 TAK")
        _ensure_member(app.state.foundry_bridge, event_id, person)
        with store.connect() as conn:
            account(conn, event_id, person, user)
            before = _state(conn, event_id, person)
            _require(before and before["tak_uid"], 409, "未绑定设备")
        observed, expires, lat, lon = _read_pli(transport, before["tak_uid"])
        _require(observed >= _time(before["bound_at"]), 409, "请等待绑定后的新定位")
        _ensure_member(app.state.foundry_bridge, event_id, person)
        with store.connect(write=True) as conn:
            account(conn, event_id, person, user)
            row = _state(conn, event_id, person)
            _require(row and row["binding_id"] == before["binding_id"])
            return _save(conn, event_id, person, "atak", row["binding_id"], _utc(observed),
                         observed, expires, lat, lon)
