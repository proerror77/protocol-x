from hashlib import sha256
from io import BytesIO
import json
from unittest.mock import patch
from urllib.error import HTTPError

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.opensky import positions
from app.store import dump

PATH = "/api/events/golf-demo/routes"
BODY = {"origin": {"latitude": 22.3155, "longitude": 113.9362},
        "destination": {"latitude": 22.2953, "longitude": 114.1721}}


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("OPS_HK_OSRM_PORT", "15051")
    with TestClient(create_app(tmp_path / "ops.db")) as http:
        yield http


def test_route_scope_and_endpoint(client, monkeypatch):
    with patch("app.route_planner.build_opener") as opener:
        assert client.post(PATH, headers={"X-Demo-Role": "staff"}, json=BODY).status_code == 403
        assert client.post(PATH.replace("golf-demo", "other"), json=BODY).status_code == 404
        assert client.post(PATH, json={**BODY, "destination": {"latitude": 0, "longitude": 0}}).status_code == 422
        monkeypatch.delenv("OPS_HK_OSRM_PORT")
        assert client.post(PATH, json=BODY).status_code == 503
        opener.assert_not_called()


@pytest.mark.parametrize("enabled", [False, True])
def test_route_geometry_and_no_traffic(client, monkeypatch, enabled):
    monkeypatch.setattr(client.app.state, "storm_enabled", enabled, raising=False)
    line = [[113.9362, 22.3155], [114.1721, 22.2953]]
    route = {"distance": 32335.2, "duration": 1813.4, "geometry": {"type": "LineString", "coordinates": line}}
    with patch("app.route_planner.build_opener") as opener:
        send = opener.return_value.open
        send.return_value = BytesIO(json.dumps({"code": "Ok", "routes": [route]}).encode())
        response = client.post(PATH, json=BODY)
        assert response.status_code == 200
        assert send.call_args.args[0].startswith("http://127.0.0.1:15051/route/v1/driving/113.936200,22.315500;")
        assert response.headers["cache-control"] == "private, no-store"
        assert response.json()["traffic"] is False
        expected = {"coordinates": line, "meters": 32335.2, "seconds": 1814}
        if enabled:
            expected["digest"] = sha256(dump(expected).encode()).hexdigest()
        assert response.json()["routes"] == [expected]
        send.return_value = BytesIO(b'{"code":"Ok","routes":[]}')
        assert client.post(PATH, json=BODY).status_code == 503
        send.side_effect = HTTPError("http://localhost", 400, "NoRoute", {}, None)
        assert client.post(PATH, json=BODY).status_code == 422


def test_altitude_sources_are_distinct():
    row = ["abc123", "TEST", "Test", 900, 999, 114, 22.3, 1200, False, 100, 45, None, None, 1340]
    plane, = positions({"time": 1000, "states": [row]}, 1000)
    assert plane["altitude"] == 1200 and plane["geometric_altitude"] == 1340
    plane, = positions({"time": 1000, "states": [row[:11]]}, 1000)
    assert plane["geometric_altitude"] is None
