"""Read the scoped Foundry task graph and explicitly bind its first pair of sites."""
from contextlib import contextmanager
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from typing import Literal

from fastapi import Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool

from .bindings import can_read_task, event_and_definition, resolve
from .models import StrictModel
from . import field_sources, resource_options
from .travel_actions import HongKongPoint

BASE = "/api/events/{event_id}/transfers/{transfer_id}/context"
PLACEHOLDERS = {(22.308, 113.9185), (22.2855, 114.1577)}
ACTIVE = ("assigned", "acknowledged")


def enabled(settings, bridge):
    return bool(settings.tokens and bridge and bridge.settings.mode == "primary"
                and (bridge.uses_service_auth or bridge.settings.token)
                and os.getenv("OPS_TRANSFER_CONTEXT_ENABLED") == "1")


def binding_enabled(settings, bridge):
    return enabled(settings, bridge) and os.getenv("OPS_TRANSFER_BINDING_ENABLED") == "1"


class Point(HongKongPoint):
    model_config = ConfigDict(strict=True)


class Bind(StrictModel):
    revision: int = Field(strict=True, ge=1)
    opsVersion: int = Field(strict=True, ge=1)
    origin: Point
    destination: Point
    confirmed: StrictBool


class Projection(BaseModel):
    # Whitelist only the public projection, never pass through native properties.
    model_config = ConfigDict(strict=True, extra="ignore")


class Driver(Projection):
    id: str = Field(min_length=1)
    callsign: str
    role: Literal["dispatcher", "driver", "greeter", "staff", "steward"]
    suspended: bool


class Vehicle(Projection):
    id: str = Field(min_length=1)
    callsign: str
    seats: int = Field(ge=1)
    readiness: Literal["available", "unavailable", "maintenance"]


class Site(Point):
    model_config = ConfigDict(extra="ignore")
    id: str = Field(min_length=1)
    name: str


class Position(Point):
    model_config = ConfigDict(extra="ignore")
    subject: Literal["vehicle", "person"]
    observedAt: str
    staleAt: str


class Context(Projection):
    eventId: str
    transferId: str
    revision: int = Field(ge=1)
    dispatchState: Literal["assigned", "acknowledged", "declined", "completed", "cancelled"]
    passengers: int = Field(ge=0)
    nonPassenger: bool = False
    driver: Driver | None
    vehicle: Vehicle | None
    origin: Site | None
    destination: Site | None
    meetingName: str | None
    hotelName: str | None
    position: Position | None
    gaps: list[str]


def _require(ok):
    if not ok:
        raise HTTPException(409, "任务或起终点已变化，请刷新核实后再操作")


def _hash(*fields):
    return sha256(json.dumps(fields, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


class TransferContext:
    def __init__(self, bridge, event_id, transfer_id):
        self.bridge = bridge
        self.event_id = event_id
        self.transfer_id = transfer_id

    def _post(self, endpoint, **fields):
        try:
            status, result = self.bridge._post_gateway(
                "/ontology/" + endpoint, {"ontology": self.bridge.settings.ontology_id, **fields})
        except Exception:
            raise HTTPException(503, "Foundry 结果未确认，请重新读取任务") from None
        if status in (404, 409, 422):
            _require(False)
        if status != 200 or not isinstance(result, dict):
            raise HTTPException(503, "无法核实 Foundry 任务数据")
        return result

    def _lookup(self, kind, key, fields):
        where = {"id": key}
        if kind == "TransferLeg":
            where["eventId"] = self.event_id
        result = self._post("query", query=dict(type=kind, where=where, select=fields, limit=2))
        rows = result["items"]
        _require(isinstance(rows, list) and len(rows) <= 1 and not result.get("cursor"))
        if not rows:
            return None
        row = rows[0]
        _require(row["ref"] == {"type": kind, "id": key} and
                 all(row["properties"][k] == v for k, v in where.items()))
        return row

    def read(self, local, allow_bind):
        data = self._post("functions", function="ReadTransferContext",
                          input={"eventId": self.event_id, "transferId": self.transfer_id})
        item = Context.model_validate(data)
        _require(item.eventId == self.event_id and item.transferId == self.transfer_id)
        _require((item.passengers == 0) == item.nonPassenger)
        _require(not item.nonPassenger or item.dispatchState == "declined" and not item.vehicle)
        conflicts = []
        for label, value, expected in (
            ("负责人", item.driver.id if item.driver else None, local["owner"]),
            ("车辆", item.vehicle.id if item.vehicle else None, local["vehicle"]),
            ("接单状态", item.dispatchState, local["state"]),
            ("乘客人数", item.passengers, local["passengers"]),
        ):
            if value != expected:
                conflicts.append(f"{label}与 Ops 记录不一致，请核实")
        if conflicts:
            item.gaps.extend(conflicts)
            item.position = None
        if item.position:
            pos = item.position
            subject = item.vehicle if pos.subject == "vehicle" else item.driver and not item.driver.suspended
            if not subject or not (datetime.fromisoformat(pos.observedAt) <= datetime.now(timezone.utc)
                                   < datetime.fromisoformat(pos.staleAt)):
                item.gaps.append("定位未核实或已失效")
                item.position = None
        for site in (item.origin, item.destination):
            if site and (site.latitude, site.longitude) in PLACEHOLDERS and not site.id.startswith("toc-manual-"):
                item.origin = item.destination = None
                item.gaps.append("原始站点为占位坐标，不可用于路线")
                break
        may_bind = bool(allow_bind and not conflicts and item.dispatchState in ACTIVE
                        and not item.origin and not item.destination)
        if may_bind:
            # A rejected or missing Site projection does not imply that the two FKs are empty.
            leg = self._lookup("TransferLeg", self.transfer_id,
                               ["id", "eventId", "originSiteId", "destinationSiteId"])
            _require(leg and leg["revision"] == item.revision)
            if any(leg["properties"].get(k) is not None for k in ("originSiteId", "destinationSiteId")):
                item.gaps.append("已有站点关联，不能重复绑定")
                may_bind = False
        return dict(item.model_dump(), opsVersion=local["version"], canBind=may_bind, conflict=bool(conflicts))

    def site(self, role, point):
        key = "toc-manual-" + _hash(self.event_id, self.transfer_id, role, point.latitude, point.longitude)
        return dict(id=key, kind="other", name="已确认起点" if role == "origin" else "已确认终点",
                    address=None, **point.model_dump())

    def register_site(self, site):
        existing = self._lookup("Site", site["id"], list(site))
        if not existing:
            self._post("actions", action="RegisterSite", input=site, requestId=site["id"])
            existing = self._lookup("Site", site["id"], list(site))
        _require(existing and all(existing["properties"].get(k) == v for k, v in site.items()))

    def bind(self, local, body, finalize):
        _require(body.confirmed and body.origin != body.destination and local["version"] == body.opsVersion)
        before = self.read(local, True)
        sites = {role:self.site(role, getattr(body, role)) for role in ("origin", "destination")}

        def matches(row):
            return (row["revision"] == body.revision + 1 and
                    all(row[k] and all(row[k][field] == site[field] for field in
                                        ("id", "name", "latitude", "longitude")) for k, site in sites.items()))

        # A prior request may have committed but lost its final HTTP response.
        if matches(before):
            return before
        _require(before["canBind"] and before["revision"] == body.revision)
        for site in sites.values():
            self.register_site(site)
        data = dict(transfer={"type": "TransferLeg", "id": self.transfer_id}, expectedRevision=body.revision,
                    **{role+"Site": {"type": "Site", "id": site["id"]} for role, site in sites.items()})
        with finalize():
            self._post("actions", action="SetTransferLegSites", input=data,
                       requestId=_hash("bind", self.event_id, data))
        after = self.read(local, False)
        _require(matches(after))
        return after


def register(app, settings, store, definitions, identity):
    def scope(event_id: str, transfer_id: str, response: Response, user=Depends(identity)):
        if not settings.tokens or user["role"] != "dispatcher":
            raise HTTPException(403, "仅已登录的调度员可核实接驳任务")
        bridge = app.state.foundry_bridge
        if not enabled(settings, bridge):
            raise HTTPException(503, "接驳任务关联尚未启用")
        response.headers["Cache-Control"] = "private, no-store"
        return TransferContext(bridge, event_id, transfer_id), user

    def snapshot(conn, context, user):
        event, definition = event_and_definition(conn, context.event_id, definitions)
        fields = definition["binding"]
        if fields["task_type"] != "TransferLeg":
            raise HTTPException(404, "该活动没有接驳任务")
        row = resolve(conn, context.event_id, dict(ontology_id=event["ontology_id"], object_type="TransferLeg",
                                                   id=context.transfer_id))
        if not can_read_task(row, definition, user):
            raise HTTPException(403, "当前身份不可查看此任务")
        props = json.loads(row["data"])
        return dict(version=row["version"], owner=props[fields["owner"]], vehicle=props[fields["resource"]] or None,
                    state=props[fields["status"]], passengers=props[fields["required_capacity"]])

    def run(scoped, body=None, options=None):
        context, user = scoped
        allow = binding_enabled(settings, context.bridge)
        sources = field_sources.enabled(settings, context.bridge)
        if options and not sources:
            raise HTTPException(503, "现场资源核实尚未启用")
        if body is not None and not allow:
            raise HTTPException(403, "站点绑定尚未启用")
        try:
            with store.connect() as conn:
                local = snapshot(conn, context, user)

            @contextmanager
            def finalize():
                # Serialize only the final CAS with the existing Ops one-writer protocol.
                with store.connect(write=True) as conn:
                    _require(snapshot(conn, context, user) == local)
                    yield

            result = context.read(local, allow) if body is None else context.bind(local, body, finalize)
            if options:
                result = resource_options.recommend(context, store, app.state.field, result, options, user)
            elif sources:
                result = resource_options.enrich(context, store, app.state.field, result)
            with store.connect() as conn:
                _require(snapshot(conn, context, user) == local)
            return result
        except (KeyError, TypeError, ValueError, AttributeError, OverflowError):
            raise HTTPException(503, "接驳任务关联结果未确认，请重新读取") from None

    @app.get(BASE)
    def read(scoped=Depends(scope)):
        return run(scoped)

    @app.post(BASE+"/bind")
    def bind(body: Bind, scoped=Depends(scope)):
        return run(scoped, body)


    @app.post(BASE+"/options")
    def options(body: resource_options.Options, scoped=Depends(scope)):
        return run(scoped, options=body)
