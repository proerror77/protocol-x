"""Read-only road planning via an operator-configured loopback OSRM instance."""
from datetime import datetime, timezone
import json
import math
import os
from urllib.error import HTTPError
from urllib.request import ProxyHandler, build_opener

from fastapi import HTTPException

from .models import StrictModel
from .travel_actions import HongKongPoint, NoRedirect


class RouteInput(StrictModel):
    origin: HongKongPoint
    destination: HongKongPoint


def positive(value):
    return type(value) in (float, int) and 0 < value < 1e8


def plan_route(body, *, via: HongKongPoint | None = None, streets=False):
    port = os.getenv("OPS_HK_OSRM_PORT", "")
    if not port.isdecimal() or len(port) > 5 or not 1024 <= int(port) <= 65535:
        raise HTTPException(503, "香港路网尚未启用")
    stops = [body.origin, via, body.destination] if via else [body.origin, body.destination]
    points = ";".join(f"{p.longitude:.6f},{p.latitude:.6f}" for p in stops)
    radiuses = "300;800;300" if via else "300;300"
    url = (f"http://127.0.0.1:{int(port)}/route/v1/driving/{points}"
           f"?geometries=geojson&overview=full&alternatives=true&radiuses={radiuses}")
    if streets:
        url += "&steps=true"
    try:
        with build_opener(ProxyHandler({}), NoRedirect()).open(url, timeout=4) as response:
            data = json.loads(response.read(2_000_000))
        if data.get("code") != "Ok" or not data.get("routes"):
            raise ValueError
        options = []
        for route in data["routes"][:3]:
            line = route["geometry"]["coordinates"]
            if (route["geometry"]["type"] != "LineString" or not 2 <= len(line) <= 30000
                    or not all(113 <= lon <= 115 and 21 <= lat <= 24 for lon, lat in line)
                    or not positive(route["distance"]) or not positive(route["duration"])):
                raise ValueError
            options.append({"coordinates": line, "meters": route["distance"], "seconds": math.ceil(route["duration"])})
            if streets:
                names = []
                for leg in route["legs"]:
                    for step in leg["steps"]:
                        name = step["name"].strip()
                        if name and step["distance"] > 0 and (not names or names[-1] != name):
                            names.append(name)
                options[-1]["streets"] = names
                if via:
                    lon, lat = data["waypoints"][1]["location"]
                    if not (113 <= lon <= 115 and 21 <= lat <= 24):
                        raise ValueError
                    options[-1]["via"] = [lat, lon]
    except HTTPError as exc:
        exc.close()
        if exc.code == 400:
            raise HTTPException(422, "未找到可通行路线，请将两点放在香港可驾车道路附近") from None
        raise HTTPException(502, "路网服务返回异常") from None
    except (ValueError, TypeError, KeyError, IndexError, AttributeError, OSError):
        raise HTTPException(503, "道路规划暂不可用，请检查路网或重选起终点") from None
    return {"provider": "OSRM", "traffic": False, "planned_at": datetime.now(timezone.utc).isoformat(),
            "ttl_seconds": 300, "routes": options}
