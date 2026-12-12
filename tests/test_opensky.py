import json
import os
import unittest
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.error import HTTPError

from fastapi.testclient import TestClient

from app.main import create_app
from app.opensky import OpenSky, URL, positions

ROW = ["abc123", " TEST1 ", "Test", 900, 999, 114, 22.3, 1200, False, 100, 45]


class OpenSkyTests(unittest.TestCase):
    def test_position_time_not_last_contact_and_latest_per_aircraft(self):
        rows = [ROW, ROW[:3] + [850] + ROW[4:], [], None]
        for index, value in [(3, None), (3, 1050), (5, 500), (6, None), (5, True), (6, float("nan"))]:
            row = ROW.copy()
            row[0] = "123abc"
            row[index] = value
            rows.append(row)
        result = positions({"time": 1000, "states": rows}, 1000)
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["callsign"], "TEST1")
        self.assertEqual(result[0]["expires"], 990)
        self.assertEqual((result[0]["latitude"], result[0]["longitude"]), (22.3, 114))

    @patch("app.opensky.urlopen")
    def test_event_scope_and_cache(self, fetch):
        fetch.return_value = BytesIO(json.dumps({"time": 1000, "states": [ROW]}).encode())
        with TemporaryDirectory() as directory, patch.dict(os.environ, {"OPS_OPENSKY_EVENT_ID": "golf-demo"}):
            client = TestClient(create_app(Path(directory) / "ops.db"))
            path = "/api/events/golf-demo/opensky"
            self.assertEqual(client.get(path, headers={"X-Demo-Role": "unknown"}).status_code, 403)
            self.assertEqual(client.get("/api/events/conference-demo/opensky").json()["status"], "disabled")
            fetch.assert_not_called()
            for _ in range(2):
                response = client.get(path)
                self.assertEqual(response.json()["aircraft"][0]["uid"], "abc123")
                self.assertIn("no-store", response.headers["cache-control"])
            fetch.assert_called_once_with(URL, timeout=6)

    @patch("app.opensky.urlopen")
    def test_disabled_and_backoff(self, fetch):
        with patch.dict(os.environ, {"OPS_OPENSKY_EVENT_ID": ""}):
            source = OpenSky()
        self.assertEqual(source.read("golf-demo")["status"], "disabled")
        fetch.assert_not_called()
        source.event = "golf-demo"
        fetch.side_effect = HTTPError(URL, 429, "", {"X-Rate-Limit-Retry-After-Seconds": "900"}, None)
        self.assertEqual(source.read(source.event)["status"], "limited")
        self.assertGreater(source.read(source.event)["retry_in"], 890)
        fetch.assert_called_once()
        source.next_read = 0
        fetch.side_effect = TimeoutError()
        self.assertEqual(source.read(source.event), {"status": "unavailable", "aircraft": [], "retry_in": 240})
