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


def test_desk_route_via_and_streets(client):
    stops = [[113.9362,22.3155],[114.1,22.32],[114.1721,22.2953]]
    route = dict(geometry=dict(type='LineString',coordinates=stops),distance=35000,duration=2000,
                 legs=[dict(steps=[dict(name='青衣路',distance=123)]),dict(steps=[dict(name='彌敦道',distance=88)])])
    response = dict(code='Ok',routes=[route],waypoints=[dict(location=p) for p in stops])
    with patch('app.route_planner.build_opener') as opener:
        send = opener.return_value.open
        send.return_value = BytesIO(json.dumps(response).encode())
        body = dict(BODY,via=dict(latitude=22.32,longitude=114.1),directions=True)
        result = client.post(PATH,json=body)
        assert result.status_code == 200
        assert ';114.100000,22.320000;' in send.call_args.args[0]
        assert 'steps=true' in send.call_args.args[0]
        road, = result.json()['routes']
        assert road['streets'] == ['青衣路','彌敦道']
        assert road['via'] == [22.32,114.1]
        assert 'digest' not in road
        assert client.post(PATH,json=dict(body,via=dict(latitude=0,longitude=0))).status_code==422


def test_event_map_capabilities_and_weather(client,monkeypatch):
    root='/api/events/golf-demo/'
    monkeypatch.setenv('OPS_GOOGLE_ROUTES_API_KEY','private')
    monkeypatch.delenv('OPS_GOOGLE_MAPS_BROWSER_KEY',raising=False)
    config=client.get(root+'map-config')
    assert config.json()['googleBrowserKey'] is None and 'private' not in config.text
    assert config.json()['canPlan'] and not config.json()['trafficRouting']
    assert 'no-store' in config.headers['cache-control']
    assert not client.get(root+'map-config',headers={'X-Demo-Role':'staff'}).json()['canPlan']
    monkeypatch.setenv('OPS_GOOGLE_MAPS_BROWSER_KEY','restricted-browser')
    assert client.get(root+'map-config').json()['googleBrowserKey']=='restricted-browser'
    with patch('app.main.Weather.read',return_value={'stations':[]}) as read:
        for endpoint in ('map-config','weather'):
            assert client.get(root.replace('golf-demo','missing')+endpoint).status_code==404
        read.assert_not_called()
        response=client.get(root+'weather')
        assert response.json()=={'stations':[]} and 'no-store' in response.headers['cache-control']
