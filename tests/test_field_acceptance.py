"""Isolated Protocol X and Marti readback through the Ops application."""
import base64
from datetime import datetime, timedelta, timezone
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import os
from pathlib import Path
import ssl
import subprocess
from tempfile import TemporaryDirectory
from threading import Thread
from uuid import uuid4

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec, ed25519
import pytest
from fastapi.testclient import TestClient

from app import field_reconcile
from app.rns_envelopes import EnvelopeV1, canonical_envelope_signing_bytes
from app.store import dump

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


def _bind_rns_member(client, name):
    channel = ok(client.post(FIELD + "/channels", headers=DESK, json={"name": name}))
    person = ok(client.post(FIELD + "/people", headers=DESK, json={
        "name": name, "callsign": name, "channel_ids": [channel["id"]],
    }))
    device = ok(client.post("/api/field/bind", json={"code": person["binding_code"]}))
    headers = {"Authorization": "Bearer " + device["session_token"]}
    p256_priv = ec.generate_private_key(ec.SECP256R1())
    p256_pub_b64 = base64.b64encode(
        p256_priv.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
    ).decode("ascii")
    ed_priv = ed25519.Ed25519PrivateKey.generate()
    ed_pub_b64 = base64.b64encode(
        ed_priv.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    ).decode("ascii")
    dest_hash = hashlib.sha256(b"dest|" + person["actor"].encode()).hexdigest()[:32]
    nearby = ok(client.post(FIELD + "/nearby", headers=headers, json={
        "public_key": p256_pub_b64,
        "rns_identity": {"dest_hash": dest_hash, "ed25519_pub": ed_pub_b64},
    }))["channels"][0]
    return person["actor"], headers, channel["id"], ed_priv, dest_hash, nearby["certificate"]


def _signed_rns_envelope(actor, channel_id, dest_hash, cert, ed_priv, kind, payload, *, idem=None, envelope_id=None):
    idem = idem or str(uuid4())
    env_dict = {
        "schema": "protocol-x.rns.envelope/v1",
        "envelope_id": envelope_id or str(uuid4()),
        "kind": kind,
        "event_id": EVENT,
        "channel_id": channel_id,
        "actor": actor,
        "device_id": dest_hash,
        "created_at": now(),
        "idempotency_key": idem,
        "fingerprint": hashlib.sha256(dump([EVENT, kind, actor, idem, payload]).encode()).hexdigest(),
        "payload": payload,
    }
    sig = ed_priv.sign(canonical_envelope_signing_bytes(EnvelopeV1.model_validate(env_dict)))
    env_dict["auth"] = {
        "key_id": dest_hash,
        "certificate": cert,
        "signature_alg": "ed25519_rns",
        "signature": base64.b64encode(sig).decode("ascii"),
    }
    return env_dict


def test_pending_field_task_projection_and_reconciliation(client, monkeypatch):
    actor, device = member(client, "待投影员")
    created = ok(client.post(FIELD + "/dispatch", headers=DESK, json=dict(
        request_id=str(uuid4()), person_id=actor, title="现场外勤", location="西门")))
    ref = created["target_ref"]
    task_id = ref["id"]
    ctx_url = f"{OPS}/transfers/{task_id}/context"
    reconcile_url = ctx_url + "/reconcile"

    foundry_members = {}
    foundry_people = {}
    foundry_legs = {}
    action_calls = []

    def gateway(path, payload, **kwargs):
        assert payload["ontology"] == "TocOperations"
        if path == "/ontology/functions":
            assert payload["function"] == "ReadTransferContext"
            leg = foundry_legs.get(payload["input"]["transferId"])
            if not leg:
                return 404, {"detail": "接驳任务与活动关联未核实"}
            p = leg["properties"]
            mem = foundry_members.get(p["driverId"])
            return 200, dict(
                eventId=EVENT, transferId=p["id"], revision=leg["revision"],
                dispatchState=p["dispatchState"], passengers=p["passengers"],
                driver=dict(id=p["driverId"], callsign=mem["callsign"], role=mem["role"], suspended=mem["suspended"]) if mem else None,
                vehicle=None, origin=None, destination=None,
                meetingName=None, hotelName=None, position=None, gaps=[],
            )
        if path == "/ontology/query":
            q = payload["query"]
            kind = q["type"]
            where = q.get("where", {})
            if kind == "Event":
                items = [dict(ref=dict(type="Event", id=EVENT), revision=1, properties=dict(id=EVENT))] if where.get("id") == EVENT else []
                return 200, {"items": items}
            if kind == "EventMembership":
                pid = where.get("personId")
                mem = foundry_members.get(pid)
                items = [dict(ref=dict(type="EventMembership", id=mem["id"]), revision=1, properties=mem)] if mem and mem["eventId"] == where.get("eventId") else []
                return 200, {"items": items}
            if kind == "Person":
                pid = where.get("id")
                per = foundry_people.get(pid)
                items = [dict(ref=dict(type="Person", id=pid), revision=1, properties=per)] if per else []
                return 200, {"items": items}
            if kind == "TransferLeg":
                leg = foundry_legs.get(where.get("id"))
                if leg and all(leg["properties"].get(k) == v for k, v in where.items()):
                    return 200, {"items": [leg]}
                return 200, {"items": []}
            return 200, {"items": []}
        assert path == "/ontology/actions"
        action_calls.append(payload)
        if payload["action"] == "CreateTransferLeg":
            inp = payload["input"]
            assert inp["id"] == task_id and inp["event"] == {"type": "Event", "id": EVENT}
            assert inp["driver"] == {"type": "Person", "id": actor}
            assert inp["passengers"] == 1 and inp["sourceSystem"] == "golf_ops" and inp["sourceId"] == task_id
            foundry_legs[task_id] = dict(
                ref=dict(type="TransferLeg", id=task_id),
                revision=1,
                properties=dict(
                    id=task_id, eventId=EVENT, driverId=actor, dispatchState="assigned",
                    passengers=1, sourceSystem="golf_ops", sourceId=task_id,
                ),
            )
            return 200, {"ok": True}
        if payload["action"] == "AcceptTransfer":
            leg = foundry_legs[task_id]
            assert payload["input"]["expectedRevision"] == leg["revision"]
            leg["revision"] += 1
            leg["properties"]["dispatchState"] = "acknowledged"
            return 200, {"ok": True}
        raise AssertionError(f"Unexpected action {payload['action']}")

    monkeypatch.setattr(client.app.state.foundry_bridge, "_post_gateway", gateway)

    # 1. Pilot dispatcher sees pending_projection on workspace card; staff does not.
    desk_task = next(t for t in ok(client.get(OPS + "/workspace", headers=DESK))["tasks"] if t["ref"] == ref)
    assert desk_task["field_sync"]["state"] == "pending_projection"
    assert desk_task["field_sync"]["dispatch_receipt_id"] == created["id"]
    staff_task = next(t for t in ok(client.get(OPS + "/workspace", headers=device))["tasks"] if t["ref"] == ref)
    assert "field_sync" not in staff_task

    # Terminal receipt still works at v1 without acknowledging or clearing pending_projection.
    rec = ok(client.post(FIELD + "/received", headers=device, json={"task_id": task_id}))
    assert rec["received_at"]

    # Operator accept/decline is held (409) before Foundry projection exists; zero Foundry writes!
    ack_attempt = dict(action_type="acknowledge", target_ref=ref, expected_version=1, idempotency_key=str(uuid4()))
    held = client.post(OPS + "/actions", headers=device, json=ack_attempt)
    assert held.status_code == 409 and "待同步" in held.json()["detail"]
    assert not action_calls

    # 2. Missing Foundry EventMembership/Person blocks projection (no auto-binding).
    ctx_blocked = ok(client.get(ctx_url, headers=DESK))
    assert ctx_blocked["syncState"] == "pending_projection" and ctx_blocked["revision"] is None
    assert not ctx_blocked["canBind"] and not ctx_blocked["reconciliation"]["canProject"]
    assert any("禁止自动绑定" in b for b in ctx_blocked["reconciliation"]["blockers"])
    assert client.post(reconcile_url, headers=DESK, json=dict(
        mode="project_field_task", opsVersion=1, confirmed=True, dispatchReceiptId=created["id"],
    )).status_code == 409
    assert client.post(ctx_url + "/options", headers=DESK, json=dict(opsVersion=1, revision=1)).status_code == 409
    assert not action_calls

    # 3. Once Foundry has verified Person + active EventMembership, explicit confirmed projection succeeds.
    foundry_people[actor] = dict(id=actor)
    foundry_members[actor] = dict(id=f"{EVENT}:{actor}", eventId=EVENT, personId=actor, callsign="待投影员", role="staff", suspended=False)
    ctx_ready = ok(client.get(ctx_url, headers=DESK))
    assert ctx_ready["syncState"] == "pending_projection" and ctx_ready["reconciliation"]["canProject"] is True
    assert client.post(reconcile_url, headers=DESK, json=dict(
        mode="project_field_task", opsVersion=1, confirmed=False, dispatchReceiptId=created["id"],
    )).status_code == 409
    assert client.post(reconcile_url, headers=DESK, json=dict(
        mode="project_field_task", opsVersion=1, confirmed=True, dispatchReceiptId="receipt-wrong",
    )).status_code == 409
    projected = ok(client.post(reconcile_url, headers=DESK, json=dict(
        mode="project_field_task", opsVersion=1, confirmed=True, dispatchReceiptId=created["id"],
    )))
    assert projected["syncState"] == "synced" and projected["revision"] == 1
    assert projected["nonPassenger"] is True and projected["passengers"] == 0 and not projected["conflict"]
    assert [c["action"] for c in action_calls] == ["CreateTransferLeg"]

    # Workspace card no longer shows pending_projection; operator acknowledgement now succeeds.
    after_project = next(t for t in ok(client.get(OPS + "/workspace", headers=DESK))["tasks"] if t["ref"] == ref)
    assert "field_sync" not in after_project and after_project["version"] == 1
    receipt = ok(client.post(OPS + "/actions", headers=device, json=dict(
        action_type="acknowledge", target_ref=ref, expected_version=1, idempotency_key=str(uuid4()),
    )))
    assert receipt["result"]["object_version"] == 2
    assert foundry_legs[task_id]["properties"]["dispatchState"] == "acknowledged"


def test_uncertain_cross_db_reconciliation_http_and_rns(client, monkeypatch):
    actor, device, channel_id, ed_priv, dest_hash, cert = _bind_rns_member(client, "对账员")
    created = ok(client.post(FIELD + "/dispatch", headers=DESK, json=dict(
        request_id=str(uuid4()), person_id=actor, title="跨库对账演练", location="东门")))
    ref = created["target_ref"]
    task_id = ref["id"]
    ctx_url = f"{OPS}/transfers/{task_id}/context"
    reconcile_url = ctx_url + "/reconcile"

    leg = dict(
        ref=dict(type="TransferLeg", id=task_id),
        revision=3,
        properties=dict(id=task_id, eventId=EVENT, driverId=actor, dispatchState="assigned",
                        passengers=1, sourceSystem="golf_ops", sourceId=task_id),
    )
    state_logs = []
    mode = {"action": "timeout_uncommitted"}
    action_posts = []

    def gateway(path, payload, **kwargs):
        assert payload["ontology"] == "TocOperations"
        if path == "/ontology/functions":
            p = leg["properties"]
            return 200, dict(
                eventId=EVENT, transferId=task_id, revision=leg["revision"],
                dispatchState=p["dispatchState"], passengers=p["passengers"],
                driver=dict(id=actor, callsign="对账员", role="staff", suspended=False),
                vehicle=None, origin=None, destination=None,
                meetingName=None, hotelName=None, position=None, gaps=[],
            )
        if path == "/ontology/query":
            q = payload["query"]
            if q["type"] == "TransferLeg":
                return 200, {"items": [leg]}
            if q["type"] == "TransferLegDispatchStateLog":
                rid = q["where"].get("requestId")
                pid = q["where"].get("processId")
                matched = [item for item in state_logs
                           if item["properties"]["processId"] == pid and item["properties"]["requestId"] == rid]
                return 200, {"items": matched}
            return 200, {"items": []}
        assert path == "/ontology/actions"
        action_posts.append(payload)
        behavior = mode["action"]
        if behavior == "timeout_uncommitted":
            raise OSError("network timeout before commit")
        if behavior == "timeout_after_commit_logged":
            leg["revision"] += 1
            leg["properties"]["dispatchState"] = "acknowledged"
            state_logs.append(dict(
                ref=dict(type="TransferLegDispatchStateLog", id="log-1"),
                revision=1,
                properties=dict(
                    id="log-1", processId=task_id, property="dispatchState",
                    oldState="assigned", newState="acknowledged",
                    action="AcceptTransfer", requestId=payload["requestId"], actor=actor,
                ),
            ))
            return 503, {"detail": "upstream proxy dropped reply"}
        if behavior == "timeout_after_other_request_committed":
            leg["revision"] += 1
            leg["properties"]["dispatchState"] = "acknowledged"
            # No TransferLegDispatchStateLog for payload["requestId"] (advanced by another request).
            return 504, {"detail": "gateway timeout"}
        if behavior == "commit_ok_decline":
            leg["revision"] += 1
            leg["properties"]["dispatchState"] = "declined"
            return 200, {"ok": True}
        raise AssertionError(behavior)

    monkeypatch.setattr(client.app.state.foundry_bridge, "_post_gateway", gateway)

    # Branch A: HTTP timeout where Foundry is still at rev=3 (no terminal proof) -> MUST STAY ISOLATED;
    # only once Foundry revision strictly advances past expectedRevision=3 (fencing k1) with empty log
    # may explicit abort_uncommitted clear isolation without forging acceptance.
    k1 = str(uuid4())
    resp_timeout = client.post(OPS + "/actions", headers=device, json=dict(
        action_type="acknowledge", target_ref=ref, expected_version=1, idempotency_key=k1,
    ))
    assert resp_timeout.status_code == 502
    assert len(action_posts) == 1
    task_card = next(t for t in ok(client.get(OPS + "/workspace", headers=DESK))["tasks"] if t["ref"] == ref)
    assert task_card["status"] == "assigned" and task_card["version"] == 1
    assert task_card["field_sync"]["state"] == "uncertain_outcome" and task_card["field_sync"]["idempotency_key"] == k1
    # Duplicate action with a new key is blocked with 409 without hitting Foundry again!
    assert client.post(OPS + "/actions", headers=device, json=dict(
        action_type="acknowledge", target_ref=ref, expected_version=1, idempotency_key=str(uuid4()),
    )).status_code == 409
    assert len(action_posts) == 1

    # At live_rev == expected_rev (3), absence of committed log does NOT prove k1 cannot still commit!
    ctx_uncertain = ok(client.get(ctx_url, headers=DESK))
    assert ctx_uncertain["syncState"] == "uncertain_outcome"
    assert ctx_uncertain["reconciliation"]["canAbortUncommitted"] is False
    assert ctx_uncertain["reconciliation"]["canCommitLocalReceipt"] is False
    assert any("终态未执行证据" in b for b in ctx_uncertain["reconciliation"]["blockers"])
    # Both commit_local_receipt and premature abort_uncommitted must be rejected with 409!
    assert client.post(reconcile_url, headers=DESK, json=dict(
        mode="commit_local_receipt", opsVersion=1, confirmed=True, idempotencyKey=k1, foundryRevision=3,
    )).status_code == 409
    assert client.post(reconcile_url, headers=DESK, json=dict(
        mode="abort_uncommitted", opsVersion=1, confirmed=True, idempotencyKey=k1, foundryRevision=3,
    )).status_code == 409

    # Once Foundry advances revision past expected_rev=3 while staying assigned (fencing k1 forever),
    # explicit abort_uncommitted clears hold without forging acceptance!
    leg["revision"] = 4
    ctx_fenced = ok(client.get(ctx_url, headers=DESK))
    assert ctx_fenced["syncState"] == "uncertain_outcome"
    assert ctx_fenced["reconciliation"]["canAbortUncommitted"] is True
    assert ctx_fenced["reconciliation"]["canCommitLocalReceipt"] is False
    aborted = ok(client.post(reconcile_url, headers=DESK, json=dict(
        mode="abort_uncommitted", opsVersion=1, confirmed=True, idempotencyKey=k1, foundryRevision=4,
    )))
    assert aborted["syncState"] == "synced" and aborted["dispatchState"] == "assigned" and aborted["opsVersion"] == 1
    assert len(action_posts) == 1
    leg["revision"] = 3

    # Branch B: Signed RNS relay timeout where Foundry DID commit k2 (proven via TransferLegDispatchStateLog).
    mode["action"] = "timeout_after_commit_logged"
    k2 = str(uuid4())
    env_payload = {"op": "action", "action_type": "acknowledge", "target_ref": ref, "expected_version": 1, "parameters": {}}
    env = _signed_rns_envelope(actor, channel_id, dest_hash, cert, ed_priv, "task", env_payload, idem=k2)
    rns_fail = client.post("/api/rns/v1/envelopes", headers=DESK, json=env)
    assert rns_fail.status_code == 502
    assert len(action_posts) == 2

    # Second signed RNS attempt is blocked while unresolved.
    env_dup = _signed_rns_envelope(actor, channel_id, dest_hash, cert, ed_priv, "task", env_payload, idem=str(uuid4()))
    assert client.post("/api/rns/v1/envelopes", headers=DESK, json=env_dup).status_code == 409
    assert len(action_posts) == 2

    ctx_rns = ok(client.get(ctx_url, headers=DESK))
    assert ctx_rns["syncState"] == "uncertain_outcome"
    assert ctx_rns["reconciliation"]["canCommitLocalReceipt"] is True
    assert ctx_rns["reconciliation"]["canAbortUncommitted"] is False
    assert ctx_rns["reconciliation"]["pendingAction"]["channel"] == "rns"
    assert ctx_rns["reconciliation"]["pendingAction"]["envelopeId"] == env["envelope_id"]

    # Explicit commit_local_receipt commits local v2 + original receipt + RNS envelope with ZERO Foundry writes.
    reconciled = ok(client.post(reconcile_url, headers=DESK, json=dict(
        mode="commit_local_receipt", opsVersion=1, confirmed=True, idempotencyKey=k2, foundryRevision=4,
    )))
    assert reconciled["syncState"] == "synced" and reconciled["opsVersion"] == 2 and reconciled["dispatchState"] == "acknowledged"
    assert len(action_posts) == 2
    # Replaying original RNS envelope and HTTP action both reuse exact reconciled receipt!
    rns_replay = ok(client.post("/api/rns/v1/envelopes", headers=DESK, json=env))
    assert rns_replay["deduplicated"] is True
    http_replay = ok(client.post(OPS + "/actions", headers=device, json=dict(
        action_type="acknowledge", target_ref=ref, expected_version=1, idempotency_key=k2,
    )))
    assert http_replay["id"] == rns_replay["result"]["receipt"]["id"] and http_replay["actor"] == actor
    assert len(action_posts) == 2

    # Branch C: Remote state changed without matching requestId in TransferLegDispatchStateLog -> MUST FAIL CLOSED.
    created_c = ok(client.post(FIELD + "/dispatch", headers=DESK, json=dict(
        request_id=str(uuid4()), person_id=actor, title="伪造防护演练", location="北门")))
    ref_c = created_c["target_ref"]
    task_id = ref_c["id"]
    ctx_url = f"{OPS}/transfers/{task_id}/context"
    reconcile_url = ctx_url + "/reconcile"
    leg["ref"] = dict(type="TransferLeg", id=task_id)
    leg["revision"] = 5
    leg["properties"] = dict(id=task_id, eventId=EVENT, driverId=actor, dispatchState="assigned",
                             passengers=1, sourceSystem="golf_ops", sourceId=task_id)
    mode["action"] = "timeout_after_other_request_committed"
    k3 = str(uuid4())
    assert client.post(OPS + "/actions", headers=device, json=dict(
        action_type="acknowledge", target_ref=ref_c, expected_version=1, idempotency_key=k3,
    )).status_code == 502
    ctx_c = ok(client.get(ctx_url, headers=DESK))
    assert ctx_c["syncState"] == "uncertain_outcome"
    assert ctx_c["reconciliation"]["canCommitLocalReceipt"] is False
    assert ctx_c["reconciliation"]["canAbortUncommitted"] is False
    assert any("禁止凭状态伪造本地回执" in b for b in ctx_c["reconciliation"]["blockers"])
    assert client.post(reconcile_url, headers=DESK, json=dict(
        mode="commit_local_receipt", opsVersion=1, confirmed=True, idempotencyKey=k3, foundryRevision=6,
    )).status_code == 409
    assert client.post(reconcile_url, headers=DESK, json=dict(
        mode="abort_uncommitted", opsVersion=1, confirmed=True, idempotencyKey=k3, foundryRevision=6,
    )).status_code == 409

    # Branch D: Foundry returned 200 OK, then local DB commit failed -> remote_committed_local_failed -> recovers cleanly.
    created_d = ok(client.post(FIELD + "/dispatch", headers=DESK, json=dict(
        request_id=str(uuid4()), person_id=actor, title="本地提交失败演练", location="南门")))
    ref_d = created_d["target_ref"]
    task_id = ref_d["id"]
    ctx_url = f"{OPS}/transfers/{task_id}/context"
    reconcile_url = ctx_url + "/reconcile"
    leg["ref"] = dict(type="TransferLeg", id=task_id)
    leg["revision"] = 7
    leg["properties"] = dict(id=task_id, eventId=EVENT, driverId=actor, dispatchState="assigned",
                             passengers=1, sourceSystem="golf_ops", sourceId=task_id)
    mode["action"] = "commit_ok_decline"
    real_exec = field_reconcile.execute_task_action
    fail_once = {"armed": True}

    def flaky_exec(*args, **kwargs):
        if fail_once["armed"]:
            fail_once["armed"] = False
            raise RuntimeError("simulated local sqlite commit crash")
        return real_exec(*args, **kwargs)

    monkeypatch.setattr(field_reconcile, "execute_task_action", flaky_exec)
    k4 = str(uuid4())
    posts_before = len(action_posts)
    assert client.post(OPS + "/actions", headers=device, json=dict(
        action_type="decline_response", target_ref=ref_d, expected_version=1, idempotency_key=k4,
    )).status_code == 503
    assert len(action_posts) == posts_before + 1
    ctx_d = ok(client.get(ctx_url, headers=DESK))
    assert ctx_d["syncState"] == "uncertain_outcome"
    assert ctx_d["reconciliation"]["pendingAction"]["journalStatus"] == "remote_committed_local_failed"
    assert ctx_d["reconciliation"]["canCommitLocalReceipt"] is True
    assert ctx_d["reconciliation"]["canAbortUncommitted"] is False
    recovered = ok(client.post(reconcile_url, headers=DESK, json=dict(
        mode="commit_local_receipt", opsVersion=1, confirmed=True, idempotencyKey=k4, foundryRevision=8,
    )))
    assert recovered["syncState"] == "synced" and recovered["opsVersion"] == 2 and recovered["dispatchState"] == "declined"
    assert len(action_posts) == posts_before + 1


def test_rns_dispatch_records_pending_projection(client):
    actor, _ = member(client, "离线派单员")
    payload = {
        "op": "dispatch",
        "parameters": {"person_id": actor, "request_id": str(uuid4()), "title": "RNS 派单", "location": "球场二号口"},
    }
    idem = str(uuid4())
    res = ok(client.post("/api/rns/v1/envelopes", headers=DESK, json={
        "schema": "protocol-x.rns.envelope/v1",
        "envelope_id": str(uuid4()),
        "kind": "task",
        "event_id": EVENT,
        "actor": "demo-dispatcher",
        "device_id": "desk-1",
        "created_at": now(),
        "idempotency_key": idem,
        "fingerprint": hashlib.sha256(dump([EVENT, "task", "demo-dispatcher", idem, payload]).encode()).hexdigest(),
        "payload": payload,
    }))
    receipt = res["result"]["receipt"]
    task = next(t for t in ok(client.get(OPS + "/workspace", headers=DESK))["tasks"] if t["ref"] == receipt["target_ref"])
    assert task["field_sync"]["state"] == "pending_projection"
    assert task["field_sync"]["dispatch_receipt_id"] == receipt["id"]


def test_reconciliation_hardening_in_flight_non_response_and_aborted_key(client, monkeypatch):
    # 1. Passenger task under uncertain journal blocks non-response actions (replace_resource)
    #    and refuses hijacking an aborted idempotency_key with a different payload.
    leg_ref = dict(ontology_id="golf.v1", object_type="TransferLeg", id="transfer-001")
    leg = dict(
        ref=dict(type="TransferLeg", id="transfer-001"),
        revision=3,
        properties=dict(id="transfer-001", eventId=EVENT, driverId="demo-staff", vehicleId="car-02", dispatchState="assigned"),
    )
    gw_mode = {"action": "timeout"}

    def gateway(path, payload, **kwargs):
        if path == "/ontology/functions":
            return 200, dict(
                eventId=EVENT, transferId="transfer-001", revision=leg["revision"],
                dispatchState=leg["properties"]["dispatchState"], passengers=2,
                driver=dict(id="demo-staff", callsign="D", role="staff", suspended=False),
                vehicle=dict(id="car-02", callsign="02", seats=6, readiness="available"),
                origin=None, destination=None, meetingName=None, hotelName=None, position=None, gaps=[],
            )
        if path == "/ontology/query":
            q = payload["query"]
            if q["type"] == "TransferLeg":
                return 200, {"items": [leg]} if q.get("where", {}).get("id") == "transfer-001" else {"items": []}
            if q["type"] == "TransferLegDispatchStateLog":
                return 200, {"items": []}
            return 200, {"items": []}
        assert path == "/ontology/actions"
        if gw_mode["action"] == "timeout":
            raise OSError("network drop")
        return 200, {"ok": True}

    monkeypatch.setattr(client.app.state.foundry_bridge, "_post_gateway", gateway)
    staff_hdr = {"Authorization": "Bearer " + "S" * 40}
    k_uncertain = str(uuid4())
    assert client.post(OPS + "/actions", headers=staff_hdr, json=dict(
        action_type="acknowledge", target_ref=leg_ref, expected_version=1, idempotency_key=k_uncertain,
    )).status_code == 502

    # replace_resource must be blocked with 409 while transfer-001 has an unresolved journal!
    assert client.post(OPS + "/actions", headers=DESK, json=dict(
        action_type="replace_resource",
        target_ref=leg_ref,
        expected_version=1,
        idempotency_key=str(uuid4()),
        parameters=dict(replacement_ref=dict(ontology_id="golf.v1", object_type="Vehicle", id="car-03")),
    )).status_code == 409

    # Fresh in_flight journal cannot be aborted prematurely until stale past timeout window.
    with client.app.state.store.connect(write=True) as conn:
        conn.execute(
            "UPDATE field_action_journal SET status='in_flight', updated_at=? WHERE event_id=? AND idempotency_key=?",
            (now(), EVENT, k_uncertain),
        )
    ctx_inflight = ok(client.get(OPS + "/transfers/transfer-001/context", headers=DESK))
    assert ctx_inflight["reconciliation"]["canAbortUncommitted"] is False
    assert any("窗口内" in b for b in ctx_inflight["reconciliation"]["blockers"])
    assert client.post(OPS + "/transfers/transfer-001/context/reconcile", headers=DESK, json=dict(
        mode="abort_uncommitted", opsVersion=1, confirmed=True, idempotencyKey=k_uncertain, foundryRevision=3,
    )).status_code == 409

    # Once aged past timeout + grace margin AND still at expected_rev=3, abort_uncommitted MUST STILL
    # refuse because absence of a committed log at expected_rev=3 does not prove terminal non-execution!
    with client.app.state.store.connect(write=True) as conn:
        conn.execute(
            "UPDATE field_action_journal SET updated_at=? WHERE event_id=? AND idempotency_key=?",
            (now(-60), EVENT, k_uncertain),
        )
    assert client.post(OPS + "/transfers/transfer-001/context/reconcile", headers=DESK, json=dict(
        mode="abort_uncommitted", opsVersion=1, confirmed=True, idempotencyKey=k_uncertain, foundryRevision=3,
    )).status_code == 409

    # Only once Foundry revision strictly advances past expected_rev=3 (fencing k_uncertain) does abort succeed.
    leg["revision"] = 4
    ok(client.post(OPS + "/transfers/transfer-001/context/reconcile", headers=DESK, json=dict(
        mode="abort_uncommitted", opsVersion=1, confirmed=True, idempotencyKey=k_uncertain, foundryRevision=4,
    )))

    # Reusing the aborted idempotency_key for a different task/request must fail closed with 409!
    actor, device = member(client, "防复用员")
    other = ok(client.post(FIELD + "/dispatch", headers=DESK, json=dict(
        request_id=str(uuid4()), person_id=actor, title="其他外勤", location="C区")))
    assert client.post(OPS + "/actions", headers=device, json=dict(
        action_type="decline_response", target_ref=other["target_ref"], expected_version=1, idempotency_key=k_uncertain,
    )).status_code == 409

    # 2. ReadTransferContext returning HTTP 500 on missing field task falls back to pending_projection
    #    when TransferLeg query confirms 0 rows, and stays 503 when Foundry is truly down.
    other_id = other["target_ref"]["id"]

    def gw_500_missing(path, payload, **kwargs):
        if path == "/ontology/functions":
            return 500, {"error": "接驳任务与活动关联未核实"}
        if path == "/ontology/query":
            q = payload["query"]
            if q["type"] == "Event":
                return 200, {"items": [dict(ref=dict(type="Event", id=EVENT), revision=1, properties=dict(id=EVENT))]}
            return 200, {"items": []}
        return 500, {}

    monkeypatch.setattr(client.app.state.foundry_bridge, "_post_gateway", gw_500_missing)
    ctx_500 = ok(client.get(f"{OPS}/transfers/{other_id}/context", headers=DESK))
    assert ctx_500["syncState"] == "pending_projection" and ctx_500["revision"] is None

    monkeypatch.setattr(client.app.state.foundry_bridge, "_post_gateway", lambda *a, **k: (503, {"error": "down"}))
    assert client.get(f"{OPS}/transfers/{other_id}/context", headers=DESK).status_code == 503


def test_uncertain_same_key_retry_and_phase4_never_drops_remote_commit(client, monkeypatch):
    actor, device = member(client, "重试核对员")
    created = ok(client.post(FIELD + "/dispatch", headers=DESK, json=dict(
        request_id=str(uuid4()), person_id=actor, title="终态重试任务", location="东门")))
    ref = created["target_ref"]
    task_id = ref["id"]
    leg = dict(
        ref=dict(type="TransferLeg", id=task_id),
        revision=3,
        properties=dict(id=task_id, eventId=EVENT, driverId=actor, dispatchState="assigned",
                        passengers=1, sourceSystem="golf_ops", sourceId=task_id),
    )
    state_logs = []
    action_calls = []
    gw = {"mode": "timeout", "log_down": False}

    def gateway(path, payload, **kwargs):
        if path == "/ontology/functions":
            return 200, dict(
                eventId=EVENT, transferId=task_id, revision=leg["revision"],
                dispatchState=leg["properties"]["dispatchState"], passengers=1,
                driver=dict(id=actor, callsign="重试核对员", role="staff", suspended=False),
                vehicle=None, origin=None, destination=None, meetingName=None, hotelName=None, position=None, gaps=[],
            )
        if path == "/ontology/query":
            q = payload["query"]
            if q["type"] == "TransferLeg":
                return 200, {"items": [leg]} if q.get("where", {}).get("id") == task_id else {"items": []}
            if q["type"] == "TransferLegDispatchStateLog":
                if gw["log_down"]:
                    return 503, {"detail": "state log temporarily unavailable"}
                w = q.get("where") or {}
                return 200, {"items": [r for r in state_logs if r["properties"]["processId"] == w.get("processId")
                                       and r["properties"]["requestId"] == w.get("requestId")]}
            return 200, {"items": []}
        assert path == "/ontology/actions"
        action_calls.append(payload)
        if gw["mode"] == "timeout":
            raise OSError("gateway timeout")
        if gw["mode"] == "reject_409":
            return 409, {"detail": "revision conflict"}
        if gw["mode"] == "commit_ok":
            leg["revision"] += 1
            leg["properties"]["dispatchState"] = "acknowledged"
            state_logs.append(dict(
                ref=dict(type="TransferLegDispatchStateLog", id="log-retry-1"),
                revision=1,
                properties=dict(
                    id="log-retry-1", processId=task_id, property="dispatchState",
                    oldState="assigned", newState="acknowledged",
                    action="AcceptTransfer", requestId=payload["requestId"], actor=actor,
                ),
            ))
            return 200, {"ok": True}
        if gw["mode"] == "commit_after_tampered_journal":
            # Simulate an unexpected status drift before Phase 4 while Foundry actually committed.
            with client.app.state.store.connect(write=True) as conn:
                conn.execute(
                    "UPDATE field_action_journal SET status='aborted' WHERE event_id=? AND idempotency_key=?",
                    (EVENT, payload["requestId"]),
                )
            leg["revision"] += 1
            leg["properties"]["dispatchState"] = "declined"
            state_logs.append(dict(
                ref=dict(type="TransferLegDispatchStateLog", id="log-retry-2"),
                revision=1,
                properties=dict(
                    id="log-retry-2", processId=task_id, property="dispatchState",
                    oldState="assigned", newState="declined",
                    action="DeclineTransfer", requestId=payload["requestId"], actor=actor,
                ),
            ))
            return 200, {"ok": True}
        raise AssertionError(gw["mode"])

    monkeypatch.setattr(client.app.state.foundry_bridge, "_post_gateway", gateway)

    # 1. Timeout leaves journal uncertain; retrying same key with different action is rejected (409).
    k1 = str(uuid4())
    assert client.post(OPS + "/actions", headers=device, json=dict(
        action_type="acknowledge", target_ref=ref, expected_version=1, idempotency_key=k1,
    )).status_code == 502
    assert client.post(OPS + "/actions", headers=device, json=dict(
        action_type="decline_response", target_ref=ref, expected_version=1, idempotency_key=k1,
    )).status_code == 409
    assert len(action_calls) == 1

    # 2a. If replay gets 409 while TransferLegDispatchStateLog lookup is unavailable (e.g. original
    #     actually committed remotely), journal MUST stay uncertain and NEVER be cleared to aborted!
    gw["mode"] = "reject_409"
    gw["log_down"] = True
    leg["revision"] = 4
    leg["properties"]["dispatchState"] = "acknowledged"
    assert client.post(OPS + "/actions", headers=device, json=dict(
        action_type="acknowledge", target_ref=ref, expected_version=1, idempotency_key=k1,
    )).status_code == 502
    with client.app.state.store.connect() as conn:
        assert conn.execute(
            "SELECT status FROM field_action_journal WHERE event_id=? AND idempotency_key=?",
            (EVENT, k1),
        ).fetchone()["status"] == "uncertain"

    # 2b. If replay gets 409 while live_rev is STILL expected_rev=3 (not fenced), journal stays uncertain!
    gw["log_down"] = False
    leg["revision"] = 3
    leg["properties"]["dispatchState"] = "assigned"
    assert client.post(OPS + "/actions", headers=device, json=dict(
        action_type="acknowledge", target_ref=ref, expected_version=1, idempotency_key=k1,
    )).status_code == 502
    with client.app.state.store.connect() as conn:
        assert conn.execute(
            "SELECT status FROM field_action_journal WHERE event_id=? AND idempotency_key=?",
            (EVENT, k1),
        ).fetchone()["status"] == "uncertain"

    # 2c. Only when Foundry authoritatively proves terminal non-execution (live_rev=4 > 3, still assigned,
    #     state log reachable & empty) does replay 409 clear journal to aborted!
    leg["revision"] = 4
    assert client.post(OPS + "/actions", headers=device, json=dict(
        action_type="acknowledge", target_ref=ref, expected_version=1, idempotency_key=k1,
    )).status_code == 409
    assert action_calls[-1]["input"]["expectedRevision"] == 3
    with client.app.state.store.connect() as conn:
        assert conn.execute(
            "SELECT status FROM field_action_journal WHERE event_id=? AND idempotency_key=?",
            (EVENT, k1),
        ).fetchone()["status"] == "aborted"
    leg["revision"] = 3

    # 3. After timeout, if slow Foundry request finishes committing k2 before same-key retry,
    #    the retry detects commit via read-only log check (ZERO duplicate /ontology/actions POSTs) and commits locally.
    gw["mode"] = "timeout"
    k2 = str(uuid4())
    posts_before_k2 = len(action_calls)
    assert client.post(OPS + "/actions", headers=device, json=dict(
        action_type="acknowledge", target_ref=ref, expected_version=1, idempotency_key=k2,
    )).status_code == 502
    assert len(action_calls) == posts_before_k2 + 1
    leg["revision"] = 4
    leg["properties"]["dispatchState"] = "acknowledged"
    state_logs.append(dict(
        ref=dict(type="TransferLegDispatchStateLog", id="log-late"),
        revision=1,
        properties=dict(
            id="log-late", processId=task_id, property="dispatchState",
            oldState="assigned", newState="acknowledged",
            action="AcceptTransfer", requestId=k2, actor=actor,
        ),
    ))
    done = ok(client.post(OPS + "/actions", headers=device, json=dict(
        action_type="acknowledge", target_ref=ref, expected_version=1, idempotency_key=k2,
    )))
    assert done["status"] == "committed" and done["result"]["object_version"] == 2
    assert len(action_calls) == posts_before_k2 + 1  # No duplicate Foundry action write!

    # 4. If Phase 3 commits remotely while journal drifted away from in_flight, Phase 4 MUST restore
    #    remote_committed_local_failed (never leaving a confirmed remote commit silently in aborted).
    created2 = ok(client.post(FIELD + "/dispatch", headers=DESK, json=dict(
        request_id=str(uuid4()), person_id=actor, title="Phase4 恢复任务", location="西门")))
    ref2 = created2["target_ref"]
    task_id = ref2["id"]
    leg["ref"] = dict(type="TransferLeg", id=task_id)
    leg["revision"] = 6
    leg["properties"] = dict(id=task_id, eventId=EVENT, driverId=actor, dispatchState="assigned",
                             passengers=1, sourceSystem="golf_ops", sourceId=task_id)
    gw["mode"] = "commit_after_tampered_journal"
    k3 = str(uuid4())
    assert client.post(OPS + "/actions", headers=device, json=dict(
        action_type="decline_response", target_ref=ref2, expected_version=1, idempotency_key=k3,
    )).status_code == 503
    with client.app.state.store.connect() as conn:
        j_row = conn.execute(
            "SELECT status FROM field_action_journal WHERE event_id=? AND idempotency_key=?",
            (EVENT, k3),
        ).fetchone()
        assert j_row["status"] == "remote_committed_local_failed"
    rec = ok(client.post(f"{OPS}/transfers/{task_id}/context/reconcile", headers=DESK, json=dict(
        mode="commit_local_receipt", opsVersion=1, confirmed=True, idempotencyKey=k3, foundryRevision=7,
    )))
    assert rec["syncState"] == "synced" and rec["opsVersion"] == 2 and rec["dispatchState"] == "declined"


def test_direct_transfer_writers_blocked_during_active_journal(client, monkeypatch):
    # Gate ArrivalDesk.save, ArrivalDesk.confirm, field_tasks.release_arrival, RNS dispatch_arrival,
    # pickup_scenario.approve, and transfer_context.bind while a TransferLeg has an active journal.
    from datetime import datetime, timedelta
    from app.flights import AIRPORT_TZ
    from app.ptt_agent import record_incident

    frozen = datetime(2026, 11, 23, 14, 0, tzinfo=AIRPORT_TZ)
    monkeypatch.setattr("app.pickup_scenario.now_at_airport", lambda: frozen)

    ev = "golf-hkg-arrivals-demo"
    ops_ev = f"/api/events/{ev}"
    field_ev = f"/api/field/events/{ev}"
    ch = ok(client.post(field_ev + "/channels", headers=DESK, json={"name": "隔离接机频道"}))["id"]

    def ev_member(name, role="staff"):
        person = ok(client.post(field_ev + "/people", headers=DESK, json={
            "name": name, "callsign": name, "role": role, "channel_ids": [ch],
        }))
        dev = ok(client.post("/api/field/bind", json={"code": person["binding_code"]}))
        return person["actor"], {"Authorization": "Bearer " + dev["session_token"]}

    _, disp_hdr = ev_member("接机调度", "dispatcher")
    driver_id, _ = ev_member("接机司机")
    greeter_id, greeter_hdr = ev_member("接机迎宾")
    player_id = str(uuid4())
    task_id = str(uuid4())
    plan_body = {
        "expected_version": 0, "players": [{"id": player_id, "name": "隔离球员"}],
        "flight": "CX 888", "flight_date": "2026-11-23", "driver": driver_id, "greeter": greeter_id,
        "vehicle_id": "arrival-van-1", "meeting_point": "接待点 A", "synthetic": True,
        "hotel": {"name": "演练酒店", "address": "演练地址", "check_in": "2026-11-23",
                  "check_out": "2026-11-24", "transfer_minutes": 25},
    }
    ok(client.put(f"{ops_ev}/arrival-plans/{task_id}", headers=disp_hdr, json=plan_body))

    # Prepare a valid pickup scenario preview before inserting the active journal.
    store = client.app.state.store
    snapshot = {"state": "current", "date": "2026-11-23", "source_updated_at": frozen.isoformat(),
                "arrivals": [{"flights": ["CX 888"], "status": "at_gate", "scheduled": "14:00", "actual": "14:00"}]}
    with store.connect(write=True) as conn:
        conn.execute("INSERT INTO objects VALUES (?,?,?,?,1,?)", (
            ev, "golf.v1", "Vehicle", "spare-lock-test",
            dump({"callsign": "隔离备用车", "seats": 8, "readiness": "available"}),
        ))
    client.app.state.reception.pickup.observe(snapshot)
    record_incident(store.path, client.app.state.definitions, ch,
                    {"track_sid": "TR_Lock", "actor": greeter_id, "text": "CX 888 车辆异常，请协助。"})
    incident = ok(client.get(f"{field_ev}/channels/{ch}/dispatch", headers=disp_hdr))["incidents"][0]
    scen_url = f"{field_ev}/channels/{ch}/incidents/{incident['id']}/scenario"
    preview = ok(client.post(scen_url, headers=disp_hdr, json={"alternate_point": "接待点 B"}))

    # Insert an active in_flight journal (simulating the unlocked Phase 3 remote-write window).
    with store.connect(write=True) as conn:
        conn.execute("""
            INSERT INTO field_action_journal(
                event_id, idempotency_key, task_id, ontology_id, object_type, action_type,
                actor, actor_role, actor_name, actor_has_device, channel, request_fingerprint,
                request_json, expected_ops_version, expected_driver, expected_vehicle,
                non_passenger, expected_foundry_revision, status, created_at, updated_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'in_flight',?,?)
        """, (
            ev, "lock-key-1", task_id, "golf.v1", "TransferLeg", "acknowledge",
            driver_id, "staff", "接机司机", 1, "http", "fp-lock", "{}",
            1, driver_id, "arrival-van-1", 0, 3, now(), now(),
        ))

    # 1. ArrivalDesk.save() must return 409 and NOT bump objects.version!
    assert client.put(f"{ops_ev}/arrival-plans/{task_id}", headers=disp_hdr, json={
        **plan_body, "expected_version": 1, "expected_task_version": 1,
    }).status_code == 409

    # 2. field_tasks.release_arrival() must return 409!
    assert client.post(field_ev + "/dispatch/arrival", headers=disp_hdr, json={
        "task_id": task_id, "expected_version": 1, "request_id": str(uuid4()),
    }).status_code == 409

    # 3. RNS op="dispatch_arrival" must return 409!
    rns_payload = {"op": "dispatch_arrival", "expected_version": 1, "parameters": {"task_id": task_id, "request_id": str(uuid4())}}
    rns_idem = str(uuid4())
    assert client.post("/api/rns/v1/envelopes", headers=DESK, json={
        "schema": "protocol-x.rns.envelope/v1",
        "envelope_id": str(uuid4()),
        "kind": "task",
        "event_id": ev,
        "actor": "demo-dispatcher",
        "device_id": "desk-1",
        "created_at": now(),
        "idempotency_key": rns_idem,
        "fingerprint": hashlib.sha256(dump([ev, "task", "demo-dispatcher", rns_idem, rns_payload]).encode()).hexdigest(),
        "payload": rns_payload,
    }).status_code == 409

    # 4. ArrivalDesk.confirm() (/stages) must return 409!
    assert client.post(f"{ops_ev}/arrival-plans/{task_id}/stages", headers=greeter_hdr, json={
        "stage": "met", "expected_version": 1, "player_ids": [player_id], "request_id": str(uuid4()),
    }).status_code == 409

    # 5. pickup_scenario.approve() must return 409!
    assert client.post(f"{scen_url}/{preview['id']}/approve", headers=disp_hdr, json={
        "option": "reserve", "request_id": str(uuid4()),
    }).status_code == 409

    # Confirm objects.version remained completely untouched at v1 across all 5 blocked write attempts!
    with store.connect() as conn:
        ver = conn.execute("SELECT version FROM objects WHERE event_id=? AND id=?", (ev, task_id)).fetchone()["version"]
        assert ver == 1
