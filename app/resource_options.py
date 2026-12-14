"""Advisory transfer candidates. Never reserve, dispatch, or call a routing provider."""
from datetime import datetime, timedelta, timezone
import json
import math

from fastapi import HTTPException
from pydantic import Field

from . import field_sources, traffic_eta
from .models import StrictModel

ACTIVE = {"assigned", "acknowledged"}


class Options(StrictModel):
    revision: int = Field(strict=True, ge=1)
    opsVersion: int = Field(strict=True, ge=1)
    etaEvidence: str | None = Field(default=None, strict=True, min_length=1, max_length=128)


def _require(ok):
    if not ok:
        raise HTTPException(409, "资源依据已变化或不完整，请重新核实")


def _rows(context, kind, fields, **filters):
    query = dict(type=kind, select=["id", *fields], limit=100, **filters)
    seen = set()
    for _ in range(20):
        page = context._post("query", query=dict(query))
        _require(isinstance(page["items"], list))
        for item in page["items"]:
            p = item["properties"]
            key = p["id"]
            _require(isinstance(key, str) and key and key not in seen and
                     item["ref"] == {"type":kind,"id":key})
            seen.add(key)
            _require(type(item["revision"]) is int and item["revision"] >= 1)
            yield dict(p, revision=item["revision"])
        if not page.get("cursor"):
            return
        _require(isinstance(page["cursor"], str))
        query["cursor"] = page["cursor"]
    raise HTTPException(503, "无法完整核实资源清单")


def _busy(context, store, row):
    # There is no trustworthy end time, so another active assignment blocks use
    # even across events. Do not return those assignments to the dispatcher.
    people, vehicles = set(), set()
    target = (context.event_id, context.transfer_id)

    def include(event, key, state, owner, vehicle):
        _require(isinstance(event, str) and event and state in ACTIVE | {"declined","completed","cancelled"})
        if state in ACTIVE and (event, key) != target:
            _require(isinstance(owner, str) and owner and (vehicle is None or isinstance(vehicle, str)))
            people.add(owner)
            if vehicle:
                vehicles.add(vehicle)

    found = False
    for leg in _rows(context, "TransferLeg", ["driverId","vehicleId","dispatchState","eventId"]):
        if (leg["eventId"], leg["id"]) == target:
            found = True
            _require(leg["revision"] == row["revision"] and leg["dispatchState"] == row["dispatchState"] and
                     leg["driverId"] == (row["driver"] or {}).get("id") and
                     leg.get("vehicleId") == (row["vehicle"] or {}).get("id"))
        include(leg["eventId"], leg["id"], leg["dispatchState"], leg["driverId"], leg.get("vehicleId"))
    _require(found)
    with store.connect() as conn:
        for task in conn.execute("SELECT event_id,id,data FROM objects WHERE object_type='TransferLeg'"):
            data = json.loads(task["data"])
            include(task["event_id"], task["id"], data["dispatch_state"], data["assigned_driver"], data.get("vehicle_id"))
    return people, vehicles


def _future(instant):
    return instant and datetime.fromisoformat(instant) > datetime.now(timezone.utc)


def _position(fix):
    return bool(fix and fix["subject"] == "person" and fix["source"] in ("atak","protocol_x")
                and datetime.fromisoformat(fix["observedAt"]) <= datetime.now(timezone.utc)
                < datetime.fromisoformat(fix["staleAt"]) and 22.1 <= fix["latitude"] <= 22.6
                and 113.8 <= fix["longitude"] <= 114.5)


def enrich(context, store, field, row):
    row.update(qualifiedUntil=None, vehicleBusy=None)
    if row["conflict"] or row["nonPassenger"] or row.get("syncState") in ("pending_projection", "uncertain_outcome"):
        return row
    if row["position"]:
        row["position"]["source"] = "foundry"
    driver = row["driver"]
    if driver and not driver["suspended"]:
        # ReadTransferContext already verified the member and Person links.
        data = field_sources.snapshot(store, field, context.event_id, driver["id"])
        if _future(data["qualifiedUntil"]):
            row["qualifiedUntil"] = data["qualifiedUntil"]
        else:
            row["gaps"].append("司机资格待核实")
        if _position(data["position"]) and not row["position"]:
            row["position"] = data["position"]
            row["gaps"] = [g for g in row["gaps"] if g != "暂无可核实的现场定位"]
    if row["vehicle"]:
        try:
            people, cars = _busy(context, store, row)
        except (HTTPException, KeyError, ValueError, TypeError):
            row["gaps"].append("无法核实资源占用")
        else:
            row["vehicleBusy"] = row["vehicle"]["id"] in cars
            if row["vehicleBusy"]:
                row["gaps"].append("车辆另有任务占用")
            if driver and driver["id"] in people:
                row["gaps"].append("负责人另有任务占用")
    return row


def _available(context, store, row, occupied):
    with store.connect() as conn:
        local = {r["id"]:json.loads(r["data"]) for r in conn.execute(
            "SELECT id,data FROM objects WHERE event_id=? AND object_type='Vehicle'",(context.event_id,))}
    current_id = (row["vehicle"] or {}).get("id")
    scope = {"from":{"object":{"type":"Event","id":context.event_id},"link":"vehicles"}}
    for v in _rows(context,"Vehicle",["callsign","seats","readiness","assignedTransferCount"],**scope):
        key = v["id"]
        own = local.get(key)
        if key in occupied or not own or own.get("readiness") != "available" or v["readiness"] != "available":
            continue
        if type(v.get("assignedTransferCount")) is not int or not 0 <= v["assignedTransferCount"] <= int(key == current_id):
            continue
        if type(v["seats"]) is int and v["seats"] >= row["passengers"] and own.get("seats") == v["seats"]:
            _require(isinstance(v["callsign"],str) and v["callsign"].strip())
            yield v


def _distance(p, origin):
    return round(111195 * math.hypot(p["latitude"] - origin["latitude"],
                  (p["longitude"] - origin["longitude"]) * math.cos(math.radians(origin["latitude"]))))


def recommend(context, store, field, row, request, user):
    _require(request.revision == row["revision"] and request.opsVersion == row["opsVersion"])
    traffic, guidance = None, []
    def hold(reason):
        return dict(state="hold", gaps=[reason, *guidance], options=[], traffic=traffic)
    if (
        row["conflict"]
        or row["nonPassenger"]
        or row["dispatchState"] not in ACTIVE
        or row.get("syncState") in ("pending_projection", "uncertain_outcome")
    ):
        return hold("任务存在冲突、待对账、非载客或不在执行窗口")
    a,b = row["origin"], row["destination"]
    if not a or not b or (a["latitude"],a["longitude"]) == (b["latitude"],b["longitude"]):
        return hold("请先核实任务起终点")
    traffic = traffic_eta.recall(request.etaEvidence, context.event_id, user, a, b)
    if traffic:
        arrival = datetime.fromisoformat(traffic["etaAt"])
        if arrival <= datetime.now(timezone.utc):
            return hold("预计到达时刻已过，请重新核实路况")
        if traffic["delaySeconds"] >= 300:
            guidance.append("延误达到五分钟，请核对会合时间与备选路线")
        guidance.append("路况时间仅覆盖任务路线，人员距离不代表接驾车程，需人工核实准时性")
    else:
        guidance.append("缺少当前路线的有效路况依据，仅供资源复核")
    busy_people, busy_cars = _busy(context, store, row)
    cars = list(_available(context, store, row, busy_cars))
    if not cars:
        return hold("没有同时满足归属、空闲、可用及座位要求的车辆")
    roster = field_sources._roster(context.bridge, context.event_id)
    drivers = []
    for person, member in roster.items():
        if person in busy_people or member["role"] not in ("staff","driver"):
            continue
        data = field_sources.snapshot(store,field,context.event_id,person)
        if (_future(data["qualifiedUntil"]) and _position(data["position"])
                and (not traffic or datetime.fromisoformat(data["qualifiedUntil"]) > arrival)):
            drivers.append((_distance(data["position"],a), person, member["callsign"], data))
    if not drivers:
        return hold("没有同时满足资格覆盖预计到达时刻、空闲和新鲜定位的人员" if traffic else
                    "没有同时具备有效资格、空闲状态和新鲜定位的人员")
    candidates = []
    for distance, person, label, data in sorted(drivers):
        for car in sorted(cars,key=lambda x:x["id"]):
            retained = person == (row["driver"] or {}).get("id") and car["id"] == (row["vehicle"] or {}).get("id")
            candidates.append(dict(personId=person,personLabel=label,vehicleId=car["id"],vehicleLabel=car["callsign"],
                                   seats=car["seats"],distanceMeters=distance,kind="retain" if retained else "alternative"))
    candidates.sort(key=lambda c:c["kind"]!="retain")
    options = candidates[:5]
    # Recheck the selected people and live occupancy before returning a review.
    _require((busy_people,busy_cars) == _busy(context,store,row))
    _require(cars == list(_available(context,store,row,busy_cars)))
    _require(roster == field_sources._roster(context.bridge,context.event_id))
    limits = [datetime.now(timezone.utc) + timedelta(seconds=30)]
    for _, person, _, data in drivers:
        if any(o["personId"] == person for o in options):
            _require(data == field_sources.snapshot(store,field,context.event_id,person)
                     and _future(data["qualifiedUntil"]) and _position(data["position"]))
            limits.extend([datetime.fromisoformat(data["qualifiedUntil"]),
                           datetime.fromisoformat(data["position"]["staleAt"])])
    if traffic:
        limits.extend([datetime.fromisoformat(traffic["expiresAt"]), arrival])
    expires = min(limits)
    _require(datetime.now(timezone.utc) < expires)
    return dict(state="review",expiresAt=expires.isoformat(),gaps=guidance,
                options=options,traffic=traffic)
