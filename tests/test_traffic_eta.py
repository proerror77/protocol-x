from datetime import datetime, timedelta
from io import BytesIO
import json
from unittest.mock import Mock
from urllib.error import HTTPError

from fastapi.testclient import TestClient
import pytest

from app import traffic_eta
from app.main import create_app
from app.travel_actions import GOOGLE_ROUTES, NoRedirect

URL = "/api/events/golf-demo/traffic-eta"
CONFIG = "/api/events/golf-demo/map-config"
BODY = {"origin": {"latitude": 22.3155, "longitude": 113.9362},
        "destination": {"latitude": 22.2953, "longitude": 114.1721}}
VIA = {"latitude": 22.32, "longitude": 114.1}
DISPATCH = {"Authorization": "Bearer " + "d"*40}
STAFF = {"Authorization": "Bearer " + "s"*40}
KEY = "server-key-traffic-123456789"


def encode(points):
    result = ""
    last = [0, 0]
    for point in points:
        for axis, value in enumerate(point.values()):
            number = round(value*100000)
            delta = number - last[axis]
            last[axis] = number
            n = delta << 1 if delta >= 0 else ~(delta << 1)
            while n >= 32:
                result += chr((n & 31) + 95)
                n >>= 5
            result += chr(n + 63)
    return result


LINE = encode(BODY.values())
ROUTE = {"distanceMeters": 32100, "duration": "2099.9s", "staticDuration": "1800s",
         "polyline": {"encodedPolyline": LINE}}


def evaluated(payload):
    sample = payload["input"]
    start = datetime.fromisoformat(sample["observedAt"])

    def at(seconds):
        return (start+timedelta(seconds=seconds)).isoformat(timespec="milliseconds").replace("+00:00", "Z")

    delay = sample["trafficSeconds"] - sample["staticSeconds"]
    return dict(sample, etaAt=at(sample["trafficSeconds"]), state="current", expiresAt=at(180),
                needsReview=delay >= 300, delaySeconds=delay)


@pytest.fixture
def desk(tmp_path, monkeypatch):
    for k, v in {"PILOT_DISPATCHER_TOKEN": "d"*40, "PILOT_STAFF_TOKEN": "s"*40,
                 "GOOGLE_ROUTES_SERVER_KEY": KEY, "TRAFFIC_ETA_ENABLED": "1",
                 "FOUNDRY_GATEWAY_URL": "http://127.0.0.1:8787", "FOUNDRY_TOKEN": "test",
                 "FOUNDRY_MODE": "primary"}.items():
        monkeypatch.setenv("OPS_"+k, v)
    monkeypatch.delenv("OPS_FOUNDRY_AUTH_URL", raising=False)
    app = create_app(tmp_path / "ops.db")
    opener = Mock()
    opener.return_value.open.side_effect = lambda *_a, **_kw: BytesIO(json.dumps({"routes":[ROUTE]}).encode())
    gateway = Mock(side_effect=lambda path, data: (200, evaluated(data)))
    monkeypatch.setattr(traffic_eta, "_budget", traffic_eta.TrafficBudget())
    monkeypatch.setattr(traffic_eta, "build_opener", opener)
    monkeypatch.setattr(app.state.foundry_bridge, "_post_gateway", gateway)
    return TestClient(app), opener, gateway


def test_dispatcher_click_sends_only_coordinates_and_binds_evidence(desk):
    client, opener, gateway = desk
    config = client.get(CONFIG, headers=DISPATCH)
    assert config.json()["trafficRouting"] and KEY not in config.text
    assert not client.get(CONFIG, headers=STAFF).json()["trafficRouting"]
    opener.assert_not_called()
    via_line = encode([BODY["origin"],VIA,BODY["destination"]])
    for args, line in [(BODY, LINE), (dict(BODY,via=VIA), via_line)]:
        route = dict(ROUTE, polyline={"encodedPolyline":line})
        opener.return_value.open.side_effect = [BytesIO(json.dumps({"routes":[route]}).encode())]
        response = client.post(URL, headers=DISPATCH, json=args)
        assert response.status_code == 200 and "no-store" in response.headers["cache-control"]
        result = response.json()
        assert result["needsReview"] and result["delaySeconds"] == 300
        assert result["encodedPolyline"] == line and result["trafficSeconds"] == 2100
        assert KEY not in response.text
        request = opener.return_value.open.call_args.args[0]
        assert request.full_url == GOOGLE_ROUTES
        assert isinstance(opener.call_args.args[1], NoRedirect)
        headers = {k.lower():v for k,v in request.header_items()}
        assert headers["x-goog-api-key"] == KEY and "fallbackInfo" in headers["x-goog-fieldmask"]
        expected = {name:{"location":{"latLng":point}} for name,point in BODY.items()}
        if "via" in args:
            expected["intermediates"] = [{"location":{"latLng":VIA},"via":True}]
        assert json.loads(request.data) == dict(expected, travelMode="DRIVE", routingPreference="TRAFFIC_AWARE")
        path, data = gateway.call_args.args
        assert path == "/ontology/functions" and data["function"] == "EvaluateTrafficEta"
        assert data["ontology"] == "TocOperations"
        assert set(data["input"]) == {"routeKey", "observedAt", "provider", "staticSeconds", "trafficSeconds"}
        assert data["input"]["provider"] == "google_routes"
        assert len(data["input"]["routeKey"]) == 64
    assert gateway.call_count == 2 and opener.return_value.open.call_count == 2
    assert gateway.call_args_list[0].args[1]["input"]["routeKey"] != result["routeKey"]


def test_demo_anonymous_staff_invalid_event_or_points_cannot_spend(desk, tmp_path, monkeypatch):
    client, opener, gateway = desk
    assert client.post(URL, json=BODY).status_code == 401
    assert client.post(URL, headers=STAFF, json=BODY).status_code == 403
    assert client.post(URL.replace("golf-demo","missing"), headers=DISPATCH, json=BODY).status_code == 404
    for body in [dict(BODY, event="outside"), dict(BODY, via=dict(VIA,latitude=0)),
                 dict(BODY, via=dict(VIA,uid="driver")), dict(BODY, via=dict(VIA,latitude="22.32"))]:
        assert client.post(URL, headers=DISPATCH, json=body).status_code == 422
    monkeypatch.delenv("OPS_PILOT_DISPATCHER_TOKEN")
    monkeypatch.delenv("OPS_PILOT_STAFF_TOKEN")
    demo = TestClient(create_app(tmp_path / "demo.db"))
    assert not demo.get(CONFIG).json()["trafficRouting"]
    assert demo.post(URL,json=BODY).status_code == 403
    opener.assert_not_called()
    gateway.assert_not_called()


def test_missing_key_feature_or_primary_never_falls_back_to_other_keys(desk,monkeypatch):
    client, opener, _ = desk
    monkeypatch.setenv("OPS_GOOGLE_MAPS_BROWSER_KEY", "browser-key-1234567890")
    monkeypatch.setenv("OPS_TRAFFIC_ETA_ENABLED", "0")
    assert client.post(URL,headers=DISPATCH,json=BODY).status_code == 503
    monkeypatch.setenv("OPS_TRAFFIC_ETA_ENABLED", "1")
    monkeypatch.delenv("OPS_GOOGLE_ROUTES_SERVER_KEY")
    assert not client.get(CONFIG,headers=DISPATCH).json()["trafficRouting"]
    assert client.post(URL,headers=DISPATCH,json=BODY).status_code == 503
    monkeypatch.setenv("OPS_GOOGLE_ROUTES_SERVER_KEY",KEY)
    client.app.state.foundry_bridge = None
    assert client.post(URL,headers=DISPATCH,json=BODY).status_code == 503
    opener.assert_not_called()


@pytest.mark.parametrize("bad", [
    {"routes":[ROUTE],"fallbackInfo":{}}, {"routes":[]}, {"routes":[dict(ROUTE,duration="0s")]},
    {"routes":[dict(ROUTE,distanceMeters=True)]}, {"routes":[dict(ROUTE,staticDuration="99999s")]},
    {"routes":[dict(ROUTE,polyline={"encodedPolyline": LINE + "~"})]},
    {"routes":[ROUTE],"unexpected":KEY}, {"routes":[ROUTE],"oversize":"x"*131073},
])
def test_bad_google_data_is_never_forwarded_or_used_as_dynamic_eta(desk,bad):
    client, opener, gateway = desk
    opener.return_value.open.side_effect = [BytesIO(json.dumps(bad).encode())]
    response = client.post(URL,headers=DISPATCH,json=BODY)
    assert response.status_code == 502 and KEY not in response.text and "etaAt" not in response.text
    assert opener.return_value.open.call_count == 1
    gateway.assert_not_called()


@pytest.mark.parametrize("corrupt", [
    {"state":"expired"}, {"etaAt":None}, {"delaySeconds":0}, {"routeKey":"0"*64}, {"needsReview":1},
    {"staticSeconds":2100}, {"provider":"other"}, {"expiresAt":"2099-10-20T12:10:00Z"},
])
def test_foundry_mismatch_discards_google_response(desk,corrupt):
    client, opener, gateway = desk
    gateway.side_effect = lambda path,data:(200,dict(evaluated(data), **corrupt))
    response = client.post(URL,headers=DISPATCH,json=BODY)
    assert response.status_code == 503 and "encodedPolyline" not in response.text
    assert gateway.call_count == opener.return_value.open.call_count == 1


def test_quota_counts_errors_busy_guard_and_no_retry(desk):
    client, opener, gateway = desk
    with traffic_eta._budget.slot():
        assert client.post(URL,headers=DISPATCH,json=BODY).status_code == 429
    opener.assert_not_called()
    opener.return_value.open.side_effect = HTTPError(GOOGLE_ROUTES,429,KEY,{},None)
    for _ in range(5):
        response = client.post(URL,headers=DISPATCH,json=BODY)
        assert response.status_code == 429 and KEY not in response.text
    assert client.post(URL,headers=DISPATCH,json=BODY).status_code == 429
    assert opener.return_value.open.call_count == 5
    gateway.assert_not_called()

@pytest.mark.parametrize(("body","line"), [
    (BODY, [BODY["destination"], BODY["origin"]]),
    (BODY, [VIA, BODY["destination"]]),
    (BODY, [BODY["origin"], VIA]),
    (dict(BODY,via=VIA), list(BODY.values())),
    (dict(BODY,destination=BODY["origin"]), [BODY["origin"], BODY["origin"]]),
    (dict(BODY,destination=dict(BODY["origin"],longitude=113.937)),
     [dict(BODY["origin"],longitude=113.937), BODY["origin"]]),
])
def test_disconnected_or_reversed_google_route_is_not_evidence(desk,body,line):
    client, opener, gateway = desk
    route = dict(ROUTE,polyline={"encodedPolyline":encode(line)})
    opener.return_value.open.side_effect = [BytesIO(json.dumps({"routes":[route]}).encode())]
    assert client.post(URL,headers=DISPATCH,json=body).status_code == 502
    gateway.assert_not_called()


def test_via_projection_matches_interior_of_sparse_polyline_segment(desk):
    client, _, gateway = desk
    midpoint = {k:(BODY["origin"][k]+BODY["destination"][k])/2 for k in VIA}
    response = client.post(URL,headers=DISPATCH,json=dict(BODY,via=midpoint))
    assert response.status_code == 200
    gateway.assert_called_once()
