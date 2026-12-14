"""Isolated Protocol X and Marti readback through the Ops application."""
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
import os
from pathlib import Path
import ssl
import subprocess
from tempfile import TemporaryDirectory
from threading import Thread
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

EVENT = "golf-demo"
OPS = f"/api/events/{EVENT}"
FIELD = f"/api/field/events/{EVENT}"
SOURCES = OPS + "/field-sources"
DESK = {"Authorization": "Bearer " + "D" * 40}


def ok(response):
    assert response.is_success, response.text
    return response.json()


def now(seconds=0):
    return (datetime.now(timezone.utc) + timedelta(seconds=seconds)).isoformat()


@pytest.fixture
def tls_files(tmp_path):
    with TemporaryDirectory(dir=tmp_path) as folder:
        yield Path(folder)


@pytest.fixture
def marti(tls_files):
    # The test CA is trusted only by these two SSL contexts.
    def openssl(*args):
        subprocess.run(["openssl", *args], cwd=tls_files, check=True, capture_output=True, timeout=15)

    key = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"]
    openssl("req", "-x509", *key, "-subj", "/CN=Local CA", "-days", "1",
            "-keyout", "ca.key", "-out", "ca.pem", "-addext", "basicConstraints=critical,CA:true",
            "-addext", "keyUsage=critical,keyCertSign")
    for name in ("server", "client"):
        openssl("req", "-new", *key, "-subj", f"/CN={name}", "-keyout", name + ".key", "-out", name + ".csr")
        (tls_files / "extensions").write_text(
            f"extendedKeyUsage={name}Auth\n" + ("subjectAltName=IP:127.0.0.1\n" if name == "server" else ""))
        openssl("x509", "-req", "-in", name + ".csr", "-CA", "ca.pem", "-CAkey", "ca.key",
                "-CAcreateserial", "-days", "1", "-extfile", "extensions", "-out", name + ".pem")

    requests = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            requests.append((self.path, self.connection.getpeercert()["subject"]))
            body = (f'<event uid="unit-B" type="a-f-G-U-C" how="m-g" time="{now()}" stale="{now(90)}">'
                    '<point lat="22.312" lon="113.91" ce="8"/></event>').encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/xml")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(tls_files / "server.pem", tls_files / "server.key")
    tls.load_verify_locations(tls_files / "ca.pem")
    tls.verify_mode = ssl.CERT_REQUIRED
    with HTTPServer(("127.0.0.1", 0), Handler) as server:
        server.socket = tls.wrap_socket(server.socket, server_side=True)
        thread = Thread(target=server.serve_forever, args=(0.05,), daemon=True)
        thread.start()
        try:
            yield server.server_port, requests
        finally:
            server.shutdown()
            thread.join(timeout=3)


@pytest.fixture
def client(tmp_path, monkeypatch, marti, tls_files):
    for env in tuple(os.environ):
        if env.startswith("OPS_"):
            monkeypatch.delenv(env)
    monkeypatch.setenv("OPS_DB_PATH", str(tmp_path / "default.db"))
    from app.main import create_app

    for key, value in dict(
        PILOT_DISPATCHER_TOKEN="D" * 40, PILOT_STAFF_TOKEN="S" * 40,
        FOUNDRY_MODE="primary", FOUNDRY_GATEWAY_URL="http://127.0.0.1:1", FOUNDRY_TOKEN="local",
        FIELD_SOURCES_ENABLED="1", TRANSFER_CONTEXT_ENABLED="1",
        TAK_EVENT_ID=EVENT, TAK_COT_HOST="127.0.0.1", TAK_COT_PORT="1",
        TAK_MARTI_URL=f"https://127.0.0.1:{marti[0]}", TAK_SENDER_UID="desk", TAK_RECIPIENT_UID="local",
        TAK_CA_FILE=tls_files / "ca.pem", TAK_CERT_FILE=tls_files / "client.pem", TAK_KEY_FILE=tls_files / "client.key",
    ).items():
        monkeypatch.setenv("OPS_" + key, str(value))

    # No lifespan workers. All requests are in-process except the loopback TLS read.
    app = create_app(tmp_path / "ops.db")
    client = TestClient(app)
    try:
        yield client
    finally:
        client.close()


def member(client, name):
    channel = ok(client.post(FIELD + "/channels", headers=DESK, json={"name": name}))
    person = ok(client.post(FIELD + "/people", headers=DESK, json={
        "name": name, "callsign": name, "channel_ids": [channel["id"]],
    }))
    device = ok(client.post("/api/field/bind", json={"code": person["binding_code"]}))
    return person["actor"], {"Authorization": "Bearer " + device["session_token"]}


def row(kind, data):
    return dict(ref=dict(type=kind, id=data["id"]), properties=data, revision=3)


def test_resource_review_with_both_position_sources(client, marti, monkeypatch):
    px, device = member(client, "演练甲")
    tak, _ = member(client, "演练乙")
    members = [dict(id="m-" + pid, personId=pid, eventId=EVENT, callsign=label, role="staff", suspended=False)
               for pid, label in [(px, "演练甲"), (tak, "演练乙")]]
    leg = dict(id="transfer-001", eventId=EVENT, driverId="demo-staff", vehicleId="car-02", dispatchState="assigned")
    car = dict(id="car-03", callsign="备用车", seats=6, readiness="available", assignedTransferCount=0)
    paths = []

    def gateway(path, payload, **kwargs):
        paths.append(path)
        assert payload["ontology"] == "TocOperations"
        if path == "/ontology/functions":
            assert payload["function"] == "ReadTransferContext"
            assert payload["input"] == dict(eventId=EVENT, transferId=leg["id"])
            return 200, dict(eventId=EVENT, transferId=leg["id"], revision=3, dispatchState="assigned", passengers=2,
                             driver=dict(id=leg["driverId"], role="staff", callsign="负责人", suspended=False),
                             vehicle=dict(id=leg["vehicleId"], callsign="原车", seats=6, readiness="available"),
                             origin=dict(id="a", name="A", latitude=22.31, longitude=113.91),
                             destination=dict(id="b", name="B", latitude=22.29, longitude=114.17),
                             hotelName=None, meetingName=None, gaps=[], position=None)
        assert path == "/ontology/query"
        query = payload["query"]
        kind = query["type"]
        if kind == "EventMembership":
            assert query["where"]["eventId"] == EVENT
        if kind == "Vehicle":
            assert query["from"] == {"object": {"type": "Event", "id": EVENT}, "link": "vehicles"}
        data = {"TransferLeg": [leg], "EventMembership": members, "Vehicle": [car]}[kind]
        return 200, dict(items=[row(kind, p) for p in data if all(p[k] == v for k, v in query.get("where", {}).items())])

    monkeypatch.setattr(client.app.state.foundry_bridge, "_post_gateway", gateway)

    def review():
        result = ok(client.post(OPS + "/transfers/transfer-001/context/options", headers=DESK,
                                json=dict(opsVersion=1, revision=3)))
        assert result["state"] == ("review" if result["options"] else "hold")
        return [(o["personId"], o["vehicleId"], o["distanceMeters"]) for o in result["options"]]

    def attest(person, revision, **data):
        path = "/atak" if "uid" in data else "/qualification"
        response = ok(client.post(SOURCES + path, headers=DESK,
                                  json=dict(personId=person, confirmed=True, expectedRevision=revision, **data)))
        assert response["revision"] == revision + 1

    before = ok(client.get(OPS + "/workspace", headers=DESK))
    fix = dict(requestId=str(uuid4()), confirmed=True, observedAt=now(), accuracyMeters=8,
               latitude=22.311, longitude=113.91)
    shared = ok(client.post(FIELD + "/position", headers=device, json=fix))
    assert ok(client.post(FIELD + "/position", headers=device, json=fix)) == shared
    attest(tak, 0, uid="unit-B")
    ok(client.post(SOURCES + "/refresh", headers=DESK, json={"personId": tak}))
    assert marti[1] == [("/Marti/api/cot/xml/unit-B", ((("commonName", "client"),),))]
    assert review() == []
    attest(px, 0, validUntil=now(600))
    assert review() == [(px, "car-03", 111)]
    attest(tak, 1, validUntil=now(600))
    assert review() == [(px, "car-03", 111), (tak, "car-03", 222)]
    attest(tak, 2, uid=None)
    assert review() == [(px, "car-03", 111)]
    attest(px, 1, validUntil=None)
    assert review() == []
    after = ok(client.get(OPS + "/workspace", headers=DESK))
    assert before["tasks"] == after["tasks"] and before["receipts"] == after["receipts"]
    assert set(paths) == {"/ontology/functions", "/ontology/query"}


def test_terminal_receipt_then_human_action(client, monkeypatch):
    actor, device = member(client, "演练接单员")
    created = ok(client.post(FIELD + "/dispatch", headers=DESK, json=dict(
        request_id=str(uuid4()), person_id=actor, title="演练接待", location="A")))
    ref = created["target_ref"]
    attempts = []

    def gateway(path, payload, **kwargs):
        assert payload["ontology"] == "TocOperations"
        if path == "/ontology/query":
            assert payload["query"]["type"] == "TransferLeg" and payload["query"]["where"]["id"] == ref["id"]
            return 200, dict(items=[row("TransferLeg", dict(id=ref["id"], eventId=EVENT, driverId=actor,
                                                            vehicleId=None, dispatchState="assigned"))])
        assert path == "/ontology/actions" and payload["action"] == "AcceptTransfer"
        assert kwargs["extra_headers"]["X-TOC-Actor"] == actor
        assert payload["input"] == dict(transfer={"type": "TransferLeg", "id": ref["id"]}, expectedRevision=3)
        attempts.append(payload["requestId"])
        return (409, {"detail": "演练拒绝"}) if len(attempts) == 1 else (200, {})

    monkeypatch.setattr(client.app.state.foundry_bridge, "_post_gateway", gateway)

    def read():
        workspace = ok(client.get(OPS + "/workspace", headers=DESK))
        return next(t for t in workspace["tasks"] if t["ref"] == ref)

    task, = ok(client.get(FIELD + "/inbox", headers=device))["tasks"]
    assert task["ref"] == ref and task["field_response"]["received_at"] is None
    delivery = {"task_id": ref["id"]}
    received = ok(client.post(FIELD + "/received", headers=device, json=delivery))
    assert ok(client.post(FIELD + "/received", headers=device, json=delivery)) == received
    delivered = read()
    assert delivered["status"] == "assigned" and delivered["version"] == task["version"]
    assert delivered["field_response"]["received_at"] == received["received_at"] and received["received_at"]
    action = dict(action_type="acknowledge", target_ref=ref, expected_version=task["version"],
                  idempotency_key=str(uuid4()))
    url = OPS + "/actions"
    assert client.post(url, headers=device, json=action).status_code == 409
    assert attempts == [action["idempotency_key"]]
    assert read() == delivered
    action["idempotency_key"] = str(uuid4())
    receipt = ok(client.post(url, headers=device, json=action))
    assert ok(client.post(url, headers=device, json=action)) == receipt
    stale = dict(action, idempotency_key=str(uuid4()))
    assert client.post(url, headers=device, json=stale).status_code == 409
    assert len(attempts) == 2 and attempts[-1] == action["idempotency_key"]
    accepted = read()
    assert accepted["status"] == "acknowledged" and accepted["version"] == task["version"] + 1
    assert accepted["progress"] == task["progress"] and accepted["field_response"] == delivered["field_response"]
    assert not ok(client.get(FIELD + "/inbox", headers=device))["tasks"]
