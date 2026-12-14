"""Event-scoped review inbox and isolated decision drafts. No dispatch operations."""
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
import os
import re
from uuid import UUID

from fastapi import Depends, HTTPException, Response
from pydantic import Field

from .bindings import event_and_definition
from .models import StrictModel

BASE = "/api/events/{event_id}/traffic-reviews"
MEMBER_ROLES = ("driver", "staff", "greeter")
OPEN_STATES = ("pending", "acknowledged")
REVIEW_FIELDS = ["id", "eventId", "state", "observedAt", "expiresAt", "strategy", "membershipId"]
MEMBER_FIELDS = ["id", "eventId", "suspended", "role", "callsign"]


class Revision(StrictModel):
    revision: int = Field(strict=True, ge=1)


class Compare(Revision):
    membershipId: str = Field(strict=True, min_length=1, max_length=256)


def enabled(settings, bridge):
    return bool(settings.tokens and bridge and bridge.settings.mode == "primary"
                and (bridge.uses_service_auth or bridge.settings.token)
                and os.getenv("OPS_TRAFFIC_REVIEWS_ENABLED") == "1")


def _hash(*values):
    return sha256(json.dumps(values, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def _require(ok):
    if not ok:
        raise HTTPException(409, "复核事项、版本或人员状态已变化，请重新同步")


def _fresh(review):
    now = datetime.now(timezone.utc)
    if not datetime.fromisoformat(review["observedAt"]) <= now < datetime.fromisoformat(review["expiresAt"]):
        raise HTTPException(409, "路况证据已失效，请重新查询")


class Reviews:
    def __init__(self, bridge, event_id):
        self.bridge = bridge
        self.event = {"type": "Event", "id": event_id}

    def _post(self, endpoint, **fields):
        try:
            status, result = self.bridge._post_gateway(
                "/ontology/" + endpoint, {"ontology": self.bridge.settings.ontology_id, **fields})
        except Exception:
            raise HTTPException(503, "无法核实 Foundry 响应，请同步复核事项") from None
        if status in (404, 409, 422):
            raise HTTPException(409, "复核事项或候选状态已变化，请重新同步")
        if not (200 <= status < 300 and isinstance(result, dict)):
            raise HTTPException(503, "无法核实 Foundry 响应，请同步复核事项")
        return result

    def _rows(self, kind, *, key=None, scenario=None, predicate=None):
        fields = REVIEW_FIELDS if kind == "TrafficReview" else MEMBER_FIELDS
        where = {"eventId": self.event["id"]}
        if key is not None:
            where["id"] = key
        query = dict(type=kind, where=where, select=fields, limit=100)
        if predicate:
            query["filter"] = predicate
        rows = {}
        for _ in range(20):
            page = self._post("query", query=dict(query), **({"scenarioId": scenario} if scenario else {}))
            _require(isinstance(page.get("items"), list))
            for item in page["items"]:
                props, ref = item["properties"], item["ref"]
                revision, ident = item["revision"], ref["id"]
                _require(ref["type"] == kind and ident and ident not in rows and
                         type(revision) is int and revision > 0 and
                         all(props[k] == v for k, v in where.items()) and props["id"] == ident)
                rows[ident] = dict(props, revision=revision)
            if not page.get("cursor"):
                return list(rows.values())
            _require(key is None and isinstance(page["cursor"], str))
            query["cursor"] = page["cursor"]
        raise HTTPException(503, "复核列表超出读取范围，未返回不完整数据")

    @staticmethod
    def _review(row):
        _require(re.fullmatch("[0-9a-f]{64}", row["id"]) and row["state"] in (*OPEN_STATES, "closed"))
        observed, expires = (datetime.fromisoformat(row[k]) for k in ("observedAt", "expiresAt"))
        _require(observed.tzinfo and expires.tzinfo and expires - observed == timedelta(seconds=180))
        return {k: row[k] for k in ("id", "revision", "state", "observedAt", "expiresAt")}

    def _one(self, key, *, scenario=None, strategy="", member=""):
        _require(re.fullmatch("[0-9a-f]{64}", key))
        rows = self._rows("TrafficReview", key=key, scenario=scenario)
        _require(len(rows) == 1)
        row = rows[0]
        _require(row.get("strategy", "") == strategy and row.get("membershipId", "") == member)
        return self._review(row)

    def _members(self, key=None):
        rows = self._rows("EventMembership", key=key)
        return [{k: row[k] for k in ("id", "callsign", "role")}
                for row in rows if row["suspended"] is False and row["role"] in MEMBER_ROLES]

    def inbox(self):
        rows = self._rows("TrafficReview", predicate=dict(op="in", property="state", values=list(OPEN_STATES)))
        items = [self._review(row) for row in rows if row["state"] in OPEN_STATES]
        items.sort(key=lambda row: row["observedAt"], reverse=True)
        return {"items": items, "members": self._members()}

    def open(self, eta):
        _fresh(eta)
        key = _hash(self.event["id"], eta["routeKey"], eta["observedAt"])
        data = dict(id=key, event=self.event, observedAt=eta["observedAt"], expiresAt=eta["expiresAt"])
        self._post("actions", action="OpenTrafficReview", requestId="traffic-open-"+key, input=data)
        item = self._one(key)
        _require(item["state"] == "pending" and item["observedAt"] == data["observedAt"]
                 and item["expiresAt"] == data["expiresAt"])
        _fresh(item)
        return key

    def _change(self, review, action, *, scenario=None, **changes):
        key, rev = review["id"], review["revision"]
        data = dict(review={"type": "TrafficReview", "id": key}, event=self.event, expectedRevision=rev, **changes)
        self._post("actions", action=action, input=data, requestId=_hash(action, key, rev, scenario),
                   **({"scenarioId": scenario} if scenario else {}))

    def transition(self, key, revision, *, close):
        before = self._one(key)
        _require(before["revision"] == revision and before["state"] == ("acknowledged" if close else "pending"))
        self._change(before, "CloseTrafficReview" if close else "AcknowledgeTrafficReview")
        after = self._one(key)
        _require(after == dict(before, state="closed" if close else "acknowledged", revision=revision + 1))
        return after

    def compare(self, key, body):
        before = self._one(key)
        _require(before["revision"] == body.revision and before["state"] in OPEN_STATES)
        _fresh(before)
        members = self._members(body.membershipId)
        _require(len(members) == 1)
        drafts = []
        for strategy, member in (("check_route", ""), ("check_staff", body.membershipId)):
            _fresh(before)
            # Stable creation inputs keep retries of a partially completed comparison idempotent.
            draft = self._post("scenarios", name="接驳路况 · "+("路线核实" if not member else "人员核实"),
                               requestId=_hash("traffic-draft", key, body.revision, strategy, member), ttlSeconds=180)
            scenario = str(UUID(draft["id"]))
            _require(draft["state"] == "open" and all(opt["scenarioId"] != scenario for opt in drafts))
            self._change(before, "ProposeTrafficOption", scenario=scenario, strategy=strategy, membershipId=member)
            drafts.append(dict(scenarioId=scenario, strategy=strategy, membershipId=member))
        for draft in drafts:
            read = self._one(key, scenario=draft["scenarioId"], strategy=draft["strategy"], member=draft["membershipId"])
            _require(read == dict(before, revision=body.revision + 1))
        _require(self._members(body.membershipId) == members and self._one(key) == before)
        _fresh(before)
        return dict(options=drafts, expiresAt=before["expiresAt"])


def attach(eta, bridge, event_id):
    """A missing or unconfirmed write must not erase the verified provider result."""
    if eta.get("needsReview") is not True:
        return eta
    try:
        key = Reviews(bridge, event_id).open(eta)
    except Exception:
        return dict(eta, reviewStatus="unconfirmed")
    return dict(eta, reviewStatus="pending", reviewId=key)


def register(app, settings, store, definitions, identity):
    def scoped(event_id: str, response: Response, user=Depends(identity)):
        if not settings.tokens or user["role"] != "dispatcher":
            raise HTTPException(403, "仅已登录的调度员可以处理复核事项")
        bridge = app.state.foundry_bridge
        if not enabled(settings, bridge):
            raise HTTPException(503, "路况复核尚未启用")
        with store.connect() as conn:
            event_and_definition(conn, event_id, definitions)
        response.headers["Cache-Control"] = "private, no-store"
        return Reviews(bridge, event_id)

    def checked(operation, *args, **kwargs):
        try:
            return operation(*args, **kwargs)
        except (KeyError, TypeError, ValueError, AttributeError, OverflowError):
            raise HTTPException(503, "无法核实 Foundry 数据，请重新同步") from None

    @app.get(BASE)
    def traffic_inbox(reviews=Depends(scoped)):
        return checked(reviews.inbox)

    @app.post(BASE+"/{review_id}/ack")
    def acknowledge(review_id: str, body: Revision, reviews=Depends(scoped)):
        return checked(reviews.transition, review_id, body.revision, close=False)

    @app.post(BASE+"/{review_id}/close")
    def close_review(review_id: str, body: Revision, reviews=Depends(scoped)):
        return checked(reviews.transition, review_id, body.revision, close=True)

    @app.post(BASE+"/{review_id}/compare")
    def compare_review(review_id: str, body: Compare, reviews=Depends(scoped)):
        return checked(reviews.compare, review_id, body)
