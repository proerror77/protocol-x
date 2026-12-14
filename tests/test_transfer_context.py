from copy import deepcopy
from datetime import datetime, timedelta, timezone
import json
import sqlite3

from fastapi.testclient import TestClient
import pytest

from app.main import create_app

DISPATCH = {"Authorization": "Bearer " + "d"*40}
STAFF = {"Authorization": "Bearer " + "s"*40}
CONFIG = "/api/events/golf-demo/map-config"
CONTEXT = "/api/events/golf-demo/transfers/transfer-001/context"
BIND = CONTEXT + "/bind"
BODY = dict(revision=3, opsVersion=1, confirmed=True,
            origin=dict(latitude=22.3155, longitude=113.9362),
            destination=dict(latitude=22.2953, longitude=114.1721))


class Gateway:
    def __init__(self):
        now = datetime.now(timezone.utc)
        self.item = dict(
            eventId="golf-demo", transferId="transfer-001", revision=3,
            dispatchState="assigned", passengers=2,
            driver=dict(id="demo-staff", callsign="D", role="staff", suspended=False, phone="private"),
            vehicle=dict(id="car-02", callsign="02", seats=6, readiness="available"),
            origin=None, destination=None, meetingName="Meeting", hotelName="Hotel",
            position=dict(subject="vehicle", observedAt=(now-timedelta(seconds=10)).isoformat(),
                          staleAt=(now+timedelta(seconds=90)).isoformat(), **BODY["origin"]),
            gaps=["人员身份是工作人员"], raw="private")
        self.sites = {}
        self.calls = []
        self.occupied = False
        self.fault = None
        self.before_cas = None

    @property
    def actions(self):
        return [data for path, data in self.calls if path == "/ontology/actions"]

    def post(self, path, data):
        self.calls.append((path, deepcopy(data)))
        assert data["ontology"] == "TocOperations"
        if self.fault == "offline":
            raise OSError("private")
        if path == "/ontology/functions":
            assert data["function"] == "ReadTransferContext"
            assert data["input"] == dict(eventId="golf-demo", transferId="transfer-001")
            return 200, deepcopy(self.item)
        if path == "/ontology/query":
            q = data["query"]
            key = q["where"]["id"]
            if q["type"] == "Site":
                props = self.sites.get(key)
                if not props:
                    return 200, {"items":[]}
                if self.fault == "wrong_site":
                    props = dict(props, longitude=114.2)
            else:
                assert q["type"] == "TransferLeg" and key == "transfer-001"
                assert q["where"]["eventId"] == "golf-demo"
                props = dict(id=key, eventId="golf-demo")
                if self.occupied:
                    props["originSiteId"] = "unverified-site"
            row = dict(properties=props, revision=self.item["revision"], ref=dict(type=q["type"], id=key))
            return 200, {"items":[row]}
        assert path == "/ontology/actions"
        inp = data["input"]
        if data["action"] == "RegisterSite":
            assert inp["id"].startswith("toc-manual-") and inp["address"] is None and inp["kind"] == "other"
            assert inp["id"] not in self.sites
            self.sites[inp["id"]] = deepcopy(inp)
            if self.fault == "lost_site":
                self.fault = None
                raise OSError("private")
            if self.before_cas and len(self.sites) == 2:
                self.before_cas()
            return 200, {}
        assert data["action"] == "SetTransferLegSites"
        assert inp["transfer"] == dict(type="TransferLeg", id="transfer-001")
        assert inp["expectedRevision"] == 3
        if self.fault == "conflict":
            return 409, {}
        if self.fault == "no_commit":
            return 200, {}
        self.item.update(revision=4, origin=self.sites[inp["originSite"]["id"]],
                         destination=self.sites[inp["destinationSite"]["id"]])
        if self.fault == "lost_reply":
            raise OSError("private")
        return 200, {}


@pytest.fixture
def desk(tmp_path, monkeypatch):
    for name, value in dict(PILOT_DISPATCHER_TOKEN="d"*40, PILOT_STAFF_TOKEN="s"*40,
                            FOUNDRY_GATEWAY_URL="http://127.0.0.1:8787", FOUNDRY_MODE="primary",
                            FOUNDRY_TOKEN="mock", TRANSFER_CONTEXT_ENABLED="1",
                            TRANSFER_BINDING_ENABLED="1").items():
        monkeypatch.setenv("OPS_"+name, value)
    monkeypatch.delenv("OPS_FOUNDRY_AUTH_URL", raising=False)
    db = tmp_path / "transfer.db"
    app = create_app(db)
    gw = Gateway()
    monkeypatch.setattr(app.state.foundry_bridge, "_post_gateway", gw.post)
    return TestClient(app), gw, db


def test_boundaries_before_any_gateway_call(desk, monkeypatch):
    client, gw, _ = desk
    assert client.get(CONTEXT).status_code == 401
    assert client.get(CONTEXT, headers=STAFF).status_code == 403
    assert client.post(BIND, headers=STAFF, json=BODY).status_code == 403
    assert client.get(CONTEXT.replace("golf-demo","golf-hkg-arrivals-demo"),headers=DISPATCH).status_code == 404
    assert client.get(CONTEXT.replace("transfer-001","car-02"), headers=DISPATCH).status_code == 404
    assert not client.get(CONFIG, headers=STAFF).json()["transferContext"]
    monkeypatch.delenv("OPS_TRANSFER_BINDING_ENABLED")
    assert not client.get(CONFIG, headers=DISPATCH).json()["canBindSites"]
    assert client.post(BIND,headers=DISPATCH,json=BODY).status_code == 403
    monkeypatch.delenv("OPS_TRANSFER_CONTEXT_ENABLED")
    assert client.get(CONTEXT,headers=DISPATCH).status_code == 503
    assert not gw.calls


def test_personal_arrival_requires_bound_identity(desk):
    client, gw, db = desk
    with sqlite3.connect(db) as conn:
        data = json.loads(conn.execute("SELECT data FROM objects WHERE id='transfer-001'").fetchone()[0])
        data.update(arrival_managed=True,arrival_synthetic=False)
        conn.execute("UPDATE objects SET data=? WHERE id='transfer-001'", (json.dumps(data),))
    assert client.get(CONTEXT,headers=DISPATCH).status_code == 403
    assert client.post(BIND,headers=DISPATCH,json=BODY).status_code == 403
    assert not gw.calls


def test_unverified_identity_modes(desk, tmp_path, monkeypatch):
    monkeypatch.setenv("OPS_FOUNDRY_MODE","shadow")
    client = TestClient(create_app(tmp_path/"shadow.db"))
    assert client.get(CONTEXT,headers=DISPATCH).status_code == 503
    assert not client.get(CONFIG,headers=DISPATCH).json()["canBindSites"]
    monkeypatch.setenv("OPS_FOUNDRY_MODE","primary")
    monkeypatch.delenv("OPS_PILOT_DISPATCHER_TOKEN")
    monkeypatch.delenv("OPS_PILOT_STAFF_TOKEN")
    client = TestClient(create_app(tmp_path/"demo.db"))
    assert client.get(CONTEXT).status_code == 403
    assert client.post(BIND,json=BODY).status_code == 403


def test_scoped_read_and_expiry(desk):
    client, gw, _ = desk
    result = client.get(CONTEXT,headers=DISPATCH)
    assert result.status_code == 200 and "no-store" in result.headers["cache-control"]
    row = result.json()
    assert row["revision"] == 3 and row["opsVersion"] == 1 and row["canBind"] and not row["conflict"]
    assert row["position"]["subject"] == "vehicle" and row["driver"]["role"] == "staff"
    assert "private" not in result.text
    gw.item["position"]["staleAt"] = "2000-01-01T00:00:00Z"
    assert client.get(CONTEXT,headers=DISPATCH).json()["position"] is None
    gw.item["origin"] = dict(id="placeholder",name="Airport",latitude=22.308,longitude=113.9185)
    gw.occupied = True
    row = client.get(CONTEXT,headers=DISPATCH).json()
    assert row["origin"] is None and not row["canBind"]
    assert not gw.actions


@pytest.mark.parametrize("field,value", [("driver",None),("vehicle",None),("passengers",1),("dispatchState","declined")])
def test_conflicting_assignment_remains_readable(desk,field,value):
    client, gw, _ = desk
    gw.item[field] = value
    row = client.get(CONTEXT,headers=DISPATCH).json()
    assert row["conflict"] and not row["canBind"] and row["position"] is None
    assert any("Ops" in g for g in row["gaps"])
    assert client.post(BIND,headers=DISPATCH,json=BODY).status_code == 409
    assert not gw.actions


@pytest.mark.parametrize("changes", [dict(opsVersion=4),dict(confirmed=False),dict(revision=1),
                                      dict(destination=BODY["origin"]),dict(confirmed=1),
                                      dict(origin=dict(latitude=0,longitude=114.3))])
def test_invalid_or_stale_input_never_writes(desk, changes):
    client, gw, _ = desk
    assert client.post(BIND,json={**BODY, **changes},headers=DISPATCH).status_code in (409,422)
    assert not gw.actions


@pytest.mark.parametrize("fault", ["offline","no_commit","conflict","wrong_site"])
def test_never_assert_unverified_binding(desk,fault):
    client, gw, _ = desk
    gw.fault = fault
    result = client.post(BIND,json=BODY,headers=DISPATCH)
    assert result.status_code in (409,503) and "private" not in result.text
    if fault == "wrong_site":
        assert len(gw.actions) == 1


@pytest.mark.parametrize("field", ["eventId","transferId"])
def test_native_scope_mismatch_is_rejected(desk, field):
    client, gw, _ = desk
    gw.item[field] = "mismatch"
    assert client.get(CONTEXT,headers=DISPATCH).status_code == 409
    assert client.post(BIND,json=BODY,headers=DISPATCH).status_code == 409
    assert not gw.actions


def test_local_change_during_site_registration_stops_binding(desk):
    client,gw,db = desk
    def mutate():
        with sqlite3.connect(db) as conn:
            conn.execute("UPDATE objects SET version=version+1 WHERE id='transfer-001'")
    gw.before_cas = mutate
    assert client.post(BIND,json=BODY,headers=DISPATCH).status_code == 409
    assert all(c["action"]=="RegisterSite" for c in gw.actions)


@pytest.mark.parametrize("fault", ["lost_site","lost_reply",None])
def test_first_bind_and_replay_after_lost_response(desk,fault):
    client, gw, db = desk
    gw.fault = fault
    if fault:
        assert client.post(BIND,json=BODY,headers=DISPATCH).status_code == 503
    result = client.post(BIND,json=BODY,headers=DISPATCH)
    assert result.status_code == 200, result.text
    row = result.json()
    assert row["revision"] == 4 and row["opsVersion"] == 1 and not row["canBind"]
    assert row["origin"]["latitude"] == BODY["origin"]["latitude"]
    assert row["destination"]["longitude"] == BODY["destination"]["longitude"]
    assert "private" not in result.text and len(gw.sites) == 2
    assert client.post(BIND,json=BODY,headers=DISPATCH).json() == row
    assert [a["action"] for a in gw.actions] == ["RegisterSite","RegisterSite","SetTransferLegSites"]
    assert client.post(BIND,json=dict(BODY,destination=dict(latitude=22.4,longitude=114.14)),headers=DISPATCH).status_code == 409
    with sqlite3.connect(db) as conn:
        assert conn.execute("SELECT version FROM objects WHERE id='transfer-001'").fetchone()[0]==1
