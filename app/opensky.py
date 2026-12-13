"""Read-only OpenSky observations for the Hong Kong airport region."""
import json
import math
import os
import re
import time
from http.client import HTTPException
from threading import Lock
from urllib.error import HTTPError
from urllib.request import urlopen

URL = "https://opensky-network.org/api/states/all?lamin=22&lamax=22.7&lomin=113.7&lomax=114.5"
INTERVAL = 240
MAX_AGE = 90


def number(value):
    return type(value) in (int, float) and -1e12 < value < 1e12 and math.isfinite(value)


def positions(payload, now):
    if not isinstance(payload, dict) or "states" not in payload or not number(payload.get("time")):
        raise ValueError("Invalid OpenSky snapshot")
    rows = payload["states"]
    if rows is None:
        return []
    if not isinstance(rows, list):
        raise ValueError("Invalid state vectors")
    aircraft = {}
    for row in rows:
        if not isinstance(row, list) or len(row) < 11:
            continue
        uid, callsign, _, observed, _, lon, lat, altitude, ground, _, heading = row[:11]
        if not isinstance(uid, str) or not re.fullmatch("[0-9a-f]{6}", uid):
            continue
        if not all(map(number, (observed, lat, lon))) or not (
            22 <= lat <= 22.7 and 113.7 <= lon <= 114.5 and observed <= now
        ):
            continue
        if uid in aircraft and aircraft[uid]["observed"] >= observed:
            continue
        aircraft[uid] = {
            "uid": uid, "callsign": (callsign.strip()[:12] if isinstance(callsign, str) else "") or uid,
            "latitude": lat, "longitude": lon, "observed": observed, "expires": observed + MAX_AGE,
            "altitude": altitude if number(altitude) else None, "ground": ground is True,
            "geometric_altitude": row[13] if len(row) > 13 and number(row[13]) and -500 <= row[13] <= 30000 else None,
            "heading": heading if number(heading) and 0 <= heading < 360 else None,
        }
    return list(aircraft.values())


class OpenSky:
    def __init__(self):
        self.event = os.getenv("OPS_OPENSKY_EVENT_ID", "").strip()
        self.lock = Lock()
        self.next_read = 0
        self.snapshot = {}

    def read(self, event_id):
        if not self.event or self.event != event_id:
            return {"status": "disabled", "aircraft": []}
        with self.lock:
            if time.monotonic() >= self.next_read:
                delay = INTERVAL
                try:
                    with urlopen(URL, timeout=6) as response:
                        data = json.loads(response.read(2_000_000))
                    self.snapshot = {"status": "ok", "aircraft": positions(data, time.time()),
                                     "snapshot": data["time"]}
                except HTTPError as error:
                    limited = error.code == 429
                    if limited:
                        retry = error.headers.get("X-Rate-Limit-Retry-After-Seconds", "")
                        delay = max(INTERVAL, int(retry) if re.fullmatch(r"[0-9]{1,8}", retry) else 3600)
                    self.snapshot = {"status": "limited" if limited else "unavailable", "aircraft": []}
                except (OSError, HTTPException, ValueError):
                    self.snapshot = {"status": "unavailable", "aircraft": []}
                self.next_read = time.monotonic() + delay
            return {**self.snapshot, "retry_in": math.ceil(self.next_read - time.monotonic())}
