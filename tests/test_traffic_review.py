from copy import deepcopy
from datetime import datetime, timedelta, timezone
from unittest.mock import Mock
from uuid import uuid4

from fastapi.testclient import TestClient
import pytest

from app import traffic_eta
from app.main import create_app

EVENT = "golf-demo"
BASE = f"/api/events/{EVENT}/traffic-reviews"
ETA = f"/api/events/{EVENT}/traffic-eta"
CONFIG = f"/api/events/{EVENT}/map-config"
ROUTE = {"origin": {"latitude": 22.3155, "longitude": 113.9362},
         "destination": {"latitude": 22.2953, "longitude": 114.1721}}
AUTH = {"Authorization": "Bearer "+"d"*40}
STAFF = {"Authorization": "Bearer "+"s"*40}
MEMBER = {"id": "m-1", "callsign": "Jade", "role": "staff"}


def stamp(at):
    return at.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def record(kind, props):
    return {"properties": props, "revision": 1, "ref": {"type": kind, "id": props["id"]}}


class Foundry:
    def __init__(self):
        now = datetime.now(timezone.utc)
        self.eta = dict(routeKey="a"*64, needsReview=True, observedAt=stamp(now),
                        expiresAt=stamp(now+timedelta(seconds=180)), trafficSeconds=1500,
                        encodedPolyline="google-line")
        self.members = [record("EventMembership", dict(MEMBER, eventId=EVENT, suspended=False, personId="secret"))]
        self.reviews = {}
        self.drafts = {}
        self.scenarios = {}
        self.calls = []
        self.fault = None

    def post(self, path, payload):
        self.calls.append((path, deepcopy(payload)))
        assert payload["ontology"] == "TocOperations"
        sid = payload.get("scenarioId")
        if path == "/ontology/query":
            query = payload["query"]
            store = self.drafts[sid] if sid else self.reviews
            rows = self.members if query["type"] == "EventMembership" else store.values()
            selected = [deepcopy(r) for r in rows
                        if all(r["properties"][k] == v for k, v in query["where"].items())]
            if self.fault == "event" and selected:
                selected[0]["properties"]["eventId"] = "another-event"
            if self.fault == "overlay" and sid:
                selected[0]["properties"]["membershipId"] = "different"
            if self.fault == "stale" and sid:
                self.reviews[query["where"]["id"]]["revision"] = 3
            return 200, {"items": selected}
        if path == "/ontology/scenarios":
            sid = self.scenarios.setdefault(payload["requestId"],str(uuid4()))
            self.drafts.setdefault(sid,deepcopy(self.reviews))
            return 200, dict(id=sid,state="open")
        assert path == "/ontology/actions"
        action, data = payload["action"], payload["input"]
        assert data["event"] == dict(type="Event", id=EVENT)
        if self.fault == "lost":
            raise OSError("sensitive information")
        if self.fault == "noop":
            return 200, {}
        if action == "OpenTrafficReview":
            assert not sid
            props = dict(id=data["id"], eventId=EVENT, state="pending", strategy="", membershipId="",
                         observedAt=data["observedAt"], expiresAt=data["expiresAt"])
            self.reviews.setdefault(data["id"], record("TrafficReview", props))
        else:
            key = data["review"]["id"]
            if action == "ProposeTrafficOption":
                assert sid in self.drafts
                item = self.drafts[sid][key]
                item["properties"].update(strategy=data["strategy"], membershipId=data["membershipId"])
                item["revision"] = data["expectedRevision"]+1
            else:
                assert not sid
                item = self.reviews[key]
                assert data["expectedRevision"] == item["revision"]
                item["revision"] += 1
                item["properties"]["state"] = {
                    "AcknowledgeTrafficReview":"acknowledged", "CloseTrafficReview":"closed"}[action]
        return 200, {}


@pytest.fixture
def setup(monkeypatch, tmp_path):
    for key, val in {"PILOT_DISPATCHER_TOKEN":"d"*40, "PILOT_STAFF_TOKEN":"s"*40,
                     "FOUNDRY_GATEWAY_URL":"http://127.0.0.1:8787","FOUNDRY_TOKEN":"test",
                     "FOUNDRY_MODE":"primary","TRAFFIC_REVIEWS_ENABLED":"1"}.items():
        monkeypatch.setenv("OPS_"+key,val)
    monkeypatch.delenv("OPS_FOUNDRY_AUTH_URL", raising=False)
    app = create_app(tmp_path/"reviews.db")
    fw = Foundry()
    monkeypatch.setattr(traffic_eta, "query", Mock(return_value=fw.eta))
    monkeypatch.setattr(app.state.foundry_bridge, "_post_gateway", fw.post)
    return TestClient(app), fw


def open_one(client):
    result = client.post(ETA,json=ROUTE,headers=AUTH)
    assert result.status_code == 200
    assert result.json()["reviewStatus"] == "pending"
    return result.json()["reviewId"]


def test_open_is_idempotent_and_no_provider_content_persisted(setup):
    client, fw = setup
    key = open_one(client)
    assert open_one(client) == key
    assert len(fw.reviews) == 1
    actions = [data for path,data in fw.calls if path.endswith("actions")]
    assert actions[0] == actions[1]
    assert set(actions[0]["input"]) == {"id","event","observedAt","expiresAt"}
    assert "google-line" not in str(fw.calls) and str(ROUTE["origin"]["latitude"]) not in str(fw.calls)
    fw.calls.clear()
    fw.eta["needsReview"] = False
    assert client.post(ETA,json=ROUTE,headers=AUTH).json() == fw.eta
    assert not fw.calls


@pytest.mark.parametrize("fault",["noop","lost","event"])
def test_unconfirmed_write_keeps_eta(setup, fault):
    client, fw = setup
    fw.fault = fault
    result = client.post(ETA,json=ROUTE,headers=AUTH)
    assert result.json() == dict(fw.eta,reviewStatus="unconfirmed")


def test_routes_scoped_and_fail_closed(setup,monkeypatch,tmp_path):
    client, fw = setup
    assert client.get(CONFIG,headers=AUTH).json()["trafficReviews"] is True
    assert client.get(CONFIG,headers=STAFF).json()["trafficReviews"] is False
    assert client.get(BASE).status_code == 401
    assert client.get(BASE,headers=STAFF).status_code == 403
    assert client.get(BASE.replace(EVENT,"missing"),headers=AUTH).status_code == 404
    for action in ("ack","close","compare"):
        data = {"revision":1, **({"membershipId":"m-1"} if action=="compare" else {})}
        url=BASE+"/"+"a"*64+"/"+action
        assert client.post(url,headers=STAFF,json=data).status_code==403
        assert client.post(url,headers=AUTH,json=dict(data,scenarioId="injected")).status_code==422
        assert client.post(url,headers=AUTH,json=dict(data,revision=True)).status_code==422
    monkeypatch.setenv("OPS_TRAFFIC_REVIEWS_ENABLED","0")
    assert client.post(ETA,json=ROUTE,headers=AUTH).json() == fw.eta
    assert client.get(BASE,headers=AUTH).status_code==503
    monkeypatch.setenv("OPS_TRAFFIC_REVIEWS_ENABLED","1")
    monkeypatch.setenv("OPS_FOUNDRY_MODE","shadow")
    shadow=TestClient(create_app(tmp_path/"shadow.db"))
    assert shadow.get(BASE,headers=AUTH).status_code==503
    monkeypatch.delenv("OPS_PILOT_DISPATCHER_TOKEN")
    monkeypatch.delenv("OPS_PILOT_STAFF_TOKEN")
    demo=TestClient(create_app(tmp_path/"demo.db"))
    assert demo.get(BASE).status_code==403
    assert not fw.calls


def test_inbox_and_exact_transition(setup):
    client, fw = setup
    key=open_one(client)
    for changes in (dict(role="dispatcher"), dict(suspended=True), dict(eventId="other")):
        fw.members.append(record("EventMembership", {**fw.members[0]["properties"],"id":str(uuid4()),**changes}))
    got=client.get(BASE,headers=AUTH)
    assert "no-store" in got.headers["cache-control"]
    assert got.json()["members"] == [MEMBER]
    row,=got.json()["items"]
    assert set(row)=={"id","state","revision","observedAt","expiresAt"}
    assert row["id"]==key and row["state"]=="pending" and row["revision"]==1
    url=BASE+"/"+key
    assert client.post(url+"/close",headers=AUTH,json=dict(revision=1)).status_code==409
    fw.fault="noop"
    assert client.post(url+"/ack",headers=AUTH,json=dict(revision=1)).status_code==409
    fw.fault=None
    ack=client.post(url+"/ack",headers=AUTH,json=dict(revision=1))
    assert ack.json()==dict(row,state="acknowledged",revision=2)
    assert client.post(url+"/close",headers=AUTH,json=dict(revision=1)).status_code==409
    closed=client.post(url+"/close",headers=AUTH,json=dict(revision=2))
    assert closed.json()==dict(row,state="closed",revision=3)
    assert client.get(BASE,headers=AUTH).json()["items"]==[]
    assert client.post(url+"/compare",headers=AUTH,json=dict(revision=3,membershipId="m-1")).status_code==409
    assert not fw.scenarios


@pytest.mark.parametrize("fault",[None,"overlay","stale"])
def test_compare_scenario_drafts_and_readback(setup,fault):
    client, fw=setup
    key=open_one(client)
    before=deepcopy(fw.reviews)
    fw.fault=fault
    url=BASE+"/"+key+"/compare"
    payload=dict(revision=1,membershipId="m-1")
    result=client.post(url,headers=AUTH,json=payload)
    if fault:
        assert result.status_code==409
        return
    assert result.status_code==200 and result.json()["expiresAt"]==fw.eta["expiresAt"]
    a,b=result.json()["options"]
    assert a["scenarioId"]!=b["scenarioId"]
    assert a["strategy"]=="check_route" and not a["membershipId"]
    assert b["strategy"]=="check_staff" and b["membershipId"]=="m-1"
    assert client.post(url,headers=AUTH,json=payload).json()==result.json()
    assert len(fw.scenarios)==2
    assert fw.reviews==before
    assert all(data.get("scenarioId") in fw.drafts for _,data in fw.calls
               if data.get("action")=="ProposeTrafficOption")


@pytest.mark.parametrize("fault",["cross_event","expired","suspended","wrong_revision","inactive_role"])
def test_no_drafts_for_stale_or_unavailable_input(setup,fault):
    client,fw=setup
    key=open_one(client)
    if fault=="cross_event":
        fw.reviews[key]["properties"]["eventId"]="other"
    elif fault=="expired":
        now=datetime.now(timezone.utc)
        fw.reviews[key]["properties"].update(observedAt=stamp(now-timedelta(seconds=181)),
                                             expiresAt=stamp(now-timedelta(seconds=1)))
    elif fault=="suspended":
        fw.members[0]["properties"]["suspended"]=True
    elif fault=="inactive_role":
        fw.members[0]["properties"]["role"]="dispatcher"
    result=client.post(BASE+"/"+key+"/compare",headers=AUTH,
                       json=dict(revision=2 if fault=="wrong_revision" else 1,membershipId="m-1"))
    assert result.status_code==409
    assert not fw.scenarios
