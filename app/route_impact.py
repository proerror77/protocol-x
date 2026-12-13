"""Exercise-only OSRM detour search. Never claims real-world road clearance."""
from hashlib import sha256
from math import hypot

from fastapi import HTTPException

from .store import dump
from .travel_actions import HongKongPoint

RADIUS = 200


def clearance(geometry, point):
    """Distance to every segment, in a local metric approximation around Hong Kong."""
    x, y = point
    offsets = [((lon-x)*103000, (lat-y)*111000) for lon, lat in geometry]
    closest = float("inf")
    for (a, b), (c, d) in zip(offsets, offsets[1:]):
        dx, dy = c-a, d-b
        fraction = max(0, min(1, -(a*dx + b*dy) / (dx*dx + dy*dy or 1)))
        closest = min(closest, hypot(a + fraction*dx, b + fraction*dy))
    return closest


def find_detour(geometry):
    from .route_planner import RouteInput, plan_route

    def point(pair):
        return HongKongPoint(longitude=pair[0], latitude=pair[1])

    closure = geometry[len(geometry)//2]
    route = RouteInput(origin=point(geometry[0]), destination=point(geometry[-1]))
    # A limited set of trial waypoints, not a traffic feed or a global optimizer.
    candidates = []
    for dx, dy in [(0, .015), (0, -.015), (-.033, .063), (.033, -.063)]:
        x, y = closure[0]+dx, closure[1]+dy
        if not (113.8 <= x <= 114.5 and 22.1 <= y <= 22.6):
            continue
        try:
            plan = plan_route(route, via=point([x, y]))
        except HTTPException as exc:
            if exc.status_code == 422:
                continue
            return None
        for option in plan["routes"]:
            distance = clearance(option["coordinates"], closure)
            if distance >= RADIUS:
                candidates.append(dict(**option, clearance=int(distance), radius=RADIUS,
                                       digest=sha256(dump(option).encode()).hexdigest()))
    return min(candidates, key=lambda item: item["seconds"], default=None)
