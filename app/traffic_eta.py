"""On-demand traffic queries. Only the route fingerprint and timing reach Foundry."""
from collections import deque
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from http.client import HTTPException as HTTPProtocolError
import json
import math
import os
import re
import secrets
from threading import Lock
from time import monotonic
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener

from fastapi import HTTPException
from pydantic import ConfigDict

from .models import StrictModel
from .travel_actions import GOOGLE_ROUTES, HongKongPoint, NoRedirect


class TrafficPoint(HongKongPoint):
    model_config = ConfigDict(strict=True)


class TrafficInput(StrictModel):
    origin: TrafficPoint
    destination: TrafficPoint
    via: TrafficPoint | None = None


class TrafficBudget:
    """Cap attempts, including provider failures. No locations or identities retained."""

    def __init__(self):
        self.lock = Lock()
        self.starts = deque()

    @contextmanager
    def slot(self):
        if not self.lock.acquire(blocking=False):
            raise HTTPException(429, "已有路况查询正在进行，请稍后再试")
        try:
            now = monotonic()
            while self.starts and self.starts[0] <= now - 86400:
                self.starts.popleft()
            if len(self.starts) >= 100 or (len(self.starts) >= 6 and self.starts[-6] > now - 60):
                raise HTTPException(429, "路况查询已达到用量限制")
            self.starts.append(now)
            yield
        finally:
            self.lock.release()


_budget = TrafficBudget()
_MASK = "routes.duration,routes.staticDuration,routes.distanceMeters,routes.polyline.encodedPolyline,fallbackInfo"


def enabled(settings, bridge):
    return bool(settings.tokens and bridge and bridge.settings.mode == "primary"
                and (bridge.uses_service_auth or bridge.settings.token)
                and os.getenv("OPS_TRAFFIC_ETA_ENABLED") == "1"
                and re.fullmatch(r"[a-zA-Z0-9_-]{16,128}", os.getenv("OPS_GOOGLE_ROUTES_SERVER_KEY", "")))


def _seconds(duration):
    match = re.fullmatch(r"(0|[1-9]\d{0,4})(?:\.(\d{1,9}))?s", duration)
    if not match:
        raise ValueError
    seconds = int(match[1]) + int(bool(int(match[2] or "0")))
    if not 1 <= seconds <= 86400:
        raise ValueError
    return seconds


def _distance_m(point, start, end=None):
    """Point-to-segment distance on a local tangent plane for HK road snapping."""
    scale = math.cos(math.radians(point["latitude"]))
    def offset(vertex):
        return ((vertex[1] - point["longitude"]) * scale * 111195,
                (vertex[0] - point["latitude"]) * 111195)
    x, y = offset(start)
    if end is None or start == end:
        return math.hypot(x, y)
    bx, by = offset(end)
    dx, dy = bx - x, by - y
    t = max(0, min(1, -(x*dx + y*dy) / (dx*dx + dy*dy)))
    return math.hypot(x + t*dx, y + t*dy)


def _check_polyline(encoded, stops):
    """Require complete, bounded E5 coordinate pairs on the regional road network."""
    if not isinstance(encoded, str) or not 4 <= len(encoded) <= 65536:
        raise ValueError
    point = [0, 0]
    line = []
    count = delta = shift = 0
    for char in encoded:
        chunk = ord(char) - 63
        if not 0 <= chunk <= 63 or shift > 25:
            raise ValueError
        delta |= (chunk & 31) << shift
        if chunk & 32:
            shift += 5
            continue
        axis = count % 2
        point[axis] += ~(delta >> 1) if delta & 1 else delta >> 1
        count += 1
        if axis and not (2100000 <= point[0] <= 2400000 and 11300000 <= point[1] <= 11500000):
            raise ValueError
        if axis:
            line.append((point[0] / 100000, point[1] / 100000))
        delta = shift = 0
    if shift or count % 2 or count < 4 or all(vertex == line[0] for vertex in line):
        raise ValueError
    # Match OSRM's 300 m endpoint and 800 m intermediate snapping limits.
    first, last = stops[0], stops[-1]
    start_gap, end_gap = _distance_m(first, line[0]), _distance_m(last, line[-1])
    if start_gap > 300 or end_gap > 300:
        raise ValueError
    if _distance_m(first, line[-1]) + _distance_m(last, line[0]) < start_gap + end_gap:
        raise ValueError
    if len(stops) == 3 and not any(_distance_m(stops[1], a, b) <= 800
                                    for a, b in zip(line, line[1:])):
        raise ValueError


def _google(points, key):
    stops = [{"location": {"latLng": point}} for point in points]
    args = {"origin": stops[0], "destination": stops[-1],
            "travelMode": "DRIVE", "routingPreference": "TRAFFIC_AWARE"}
    if len(stops) == 3:
        args["intermediates"] = [dict(stops[1], via=True)]
    request = Request(GOOGLE_ROUTES, method="POST", headers={
        "Content-Type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": _MASK,
    }, data=json.dumps(args).encode())
    try:
        with build_opener(ProxyHandler({}), NoRedirect()).open(request, timeout=7) as response:
            raw = response.read(131073)
        if len(raw) > 131072 or key.encode() in raw:
            raise ValueError
        data = json.loads(raw)
        if "fallbackInfo" in data or not isinstance(data["routes"], list) or len(data["routes"]) != 1:
            raise ValueError
        route = data["routes"][0]
        distance = route["distanceMeters"]
        if type(distance) is not int or not 1 <= distance <= 500000:
            raise ValueError
        polyline = route["polyline"]["encodedPolyline"]
        _check_polyline(polyline, points)
        return distance, polyline, _seconds(route["duration"]), _seconds(route["staticDuration"])
    except HTTPError as exc:
        exc.close()
        if exc.code == 429:
            raise HTTPException(429, "Google 路况查询已达到用量限制") from None
        raise HTTPException(502, "Google 路况查询失败") from None
    except (OSError, HTTPProtocolError, ValueError, KeyError, TypeError, RecursionError):
        raise HTTPException(502, "未取得有效的 Google 实时路况路线") from None


def _utc(value):
    return value.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def query(event_id, body, settings, bridge):
    if not enabled(settings, bridge):
        raise HTTPException(503, "动态 ETA 尚未配置")
    points = [p.model_dump() for p in (body.origin, body.via, body.destination) if p is not None]
    with _budget.slot():
        observed = datetime.now(timezone.utc)
        distance, polyline, traffic, static = _google(points, os.environ["OPS_GOOGLE_ROUTES_SERVER_KEY"])
        fingerprint = sha256(json.dumps([event_id, points, polyline], sort_keys=True,
                                        separators=(",", ":")).encode()).hexdigest()
        evidence = dict(routeKey=fingerprint, observedAt=_utc(observed), trafficSeconds=traffic,
                        staticSeconds=static, provider="google_routes")
        try:
            result = bridge.evaluate_traffic_eta(evidence)
            # Independently check the signed-in gateway returned this route's unexpired calculation.
            expires = _utc(observed + timedelta(seconds=180))
            expected = dict(evidence, state="current", expiresAt=expires,
                            etaAt=_utc(observed + timedelta(seconds=traffic)), delaySeconds=traffic-static,
                            needsReview=traffic-static >= 300)
            if any(type(result[k]) is not type(v) or result[k] != v for k, v in expected.items()):
                raise ValueError
            now = _utc(datetime.now(timezone.utc))
            if not evidence["observedAt"] <= now < expires:
                raise ValueError
        except Exception:
            # Do not relay auth failures, gateway internals or credentials to the browser.
            raise HTTPException(503, "Foundry 未确认当前路线与时效，请重新查询") from None
        return {**{k: result[k] for k in expected}, "distanceMeters": distance, "encodedPolyline": polyline}


# Process-local, short-lived references. Never persist the provider's route or coordinates.
_receipts = {}
_receipt_lock = Lock()


def _binding(event, user, origin, destination):
    fields = [event,user["actor"],user.get("device"), *(
        [float(p["latitude"]),float(p["longitude"])] for p in (origin,destination))]
    return sha256(json.dumps(fields,separators=(",",":")).encode()).digest()


def remember(eta, event, user, body):
    binding = _binding(event,user,body.origin.model_dump(),body.destination.model_dump())
    token = secrets.token_urlsafe(32)
    timing = {k:eta[k] for k in ("etaAt","delaySeconds","expiresAt")}
    with _receipt_lock:
        now = datetime.now(timezone.utc)
        expired = [k for k,(_,t) in _receipts.items() if datetime.fromisoformat(t["expiresAt"]) <= now]
        for k in expired:
            _receipts.pop(k)
        if len(_receipts) >= 128:
            _receipts.pop(next(iter(_receipts)))
        _receipts[token] = (binding, timing)
    return dict(eta,etaEvidence=token)


def recall(token, event, user, origin, destination):
    if not token:
        return None
    with _receipt_lock:
        entry = _receipts.get(token)
    if entry and entry[0] == _binding(event,user,origin,destination):
        if datetime.now(timezone.utc) < datetime.fromisoformat(entry[1]["expiresAt"]):
            return dict(entry[1])
    raise HTTPException(409,"路况证据过期或与当前路线不符")
