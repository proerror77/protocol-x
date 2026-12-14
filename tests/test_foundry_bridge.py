"""Tests for Foundry Edge Bridge (Strangler Fig adapter to MDN Foundry Gateway)."""
import json
import uuid

import pytest

from fastapi.testclient import TestClient

from app.arrival_desk import StageInput
from app.foundry_bridge import FoundryBridge, FoundryBridgeSettings
from app.main import create_app
from app.models import ActionInput, ActionParameters, ObjectRef


def _make_client(
    tmp_path,
    monkeypatch,
    *,
    foundry_url=None,
    mode="shadow",
    secret=None,
    auth_url=None,
    service_secret=None,
    token=None,
):
    monkeypatch.delenv("OPS_FOUNDRY_GATEWAY_URL", raising=False)
    monkeypatch.delenv("OPS_FOUNDRY_MODE", raising=False)
    monkeypatch.delenv("OPS_FOUNDRY_BRIDGE_SECRET", raising=False)
    monkeypatch.delenv("OPS_FOUNDRY_AUTH_URL", raising=False)
    monkeypatch.delenv("OPS_FOUNDRY_SERVICE_SECRET", raising=False)
    monkeypatch.delenv("OPS_FOUNDRY_TOKEN", raising=False)
    if foundry_url:
        monkeypatch.setenv("OPS_FOUNDRY_GATEWAY_URL", foundry_url)
    if mode:
        monkeypatch.setenv("OPS_FOUNDRY_MODE", mode)
    if secret:
        monkeypatch.setenv("OPS_FOUNDRY_BRIDGE_SECRET", secret)
    if auth_url:
        monkeypatch.setenv("OPS_FOUNDRY_AUTH_URL", auth_url)
    if service_secret:
        monkeypatch.setenv("OPS_FOUNDRY_SERVICE_SECRET", service_secret)
    if token:
        monkeypatch.setenv("OPS_FOUNDRY_TOKEN", token)
    app = create_app(tmp_path / "ops.db")
    return app, TestClient(app)


def test_foundry_status_disabled_by_default(tmp_path, monkeypatch):
    _, client = _make_client(tmp_path, monkeypatch)
    res = client.get("/api/foundry/status")
    assert res.status_code == 200
    assert res.json() == {
        "enabled": False,
        "mode": None,
        "ontology_id": None,
        "gateway_configured": False,
    }


def test_task_action_mapping_golf_and_conference():
    golf_ack = ActionInput(
        action_type="acknowledge",
        target_ref=ObjectRef(ontology_id="golf.v1", object_type="TransferLeg", id="transfer-001"),
        expected_version=1,
        idempotency_key=str(uuid.uuid4()),
    )
    mapped = FoundryBridge.map_task_action("golf-demo", golf_ack)
    assert mapped == {
        "action": "AcceptTransfer",
        "parameters": {"transfer": {"type": "TransferLeg", "id": "transfer-001"}, "expectedRevision": 1},
    }

    golf_replace = ActionInput(
        action_type="replace_resource",
        target_ref=ObjectRef(ontology_id="golf.v1", object_type="TransferLeg", id="transfer-001"),
        expected_version=2,
        idempotency_key=str(uuid.uuid4()),
        parameters=ActionParameters(
            replacement_ref=ObjectRef(ontology_id="golf.v1", object_type="Vehicle", id="car-03")
        ),
    )
    mapped_assign = FoundryBridge.map_task_action("golf-demo", golf_replace)
    assert mapped_assign["action"] == "AssignVehicle"
    assert mapped_assign["parameters"]["transfer"] == {"type": "TransferLeg", "id": "transfer-001"}
    assert mapped_assign["parameters"]["vehicle"] == {"type": "Vehicle", "id": "car-03"}
    assert "previousVehicle" not in mapped_assign["parameters"]
    assert len(mapped_assign["parameters"]["allocations"]) == 1
    assert mapped_assign["parameters"]["allocations"][0]["allocation"] == "transfer-001"
    assert mapped_assign["parameters"]["allocations"][0]["resource"] == {"type": "Vehicle", "id": "car-03"}
    assert "start" in mapped_assign["parameters"]["allocations"][0]
    assert "end" in mapped_assign["parameters"]["allocations"][0]

    mapped_replace = FoundryBridge.map_task_action("golf-demo", golf_replace, current_resource_id="car-02")
    assert mapped_replace["action"] == "ReplaceVehicle"
    assert mapped_replace["parameters"]["previousVehicle"] == {"type": "Vehicle", "id": "car-02"}
    assert mapped_replace["parameters"]["vehicle"] == {"type": "Vehicle", "id": "car-03"}

    conf_ack = ActionInput(
        action_type="acknowledge",
        target_ref=ObjectRef(ontology_id="conference.v1", object_type="Session", id="session-001"),
        expected_version=1,
        idempotency_key=str(uuid.uuid4()),
    )
    assert FoundryBridge.map_task_action("conference-demo", conf_ack) == {
        "action": "AcceptSessionStewardship",
        "parameters": {"session": {"type": "Session", "id": "session-001"}, "expectedRevision": 1},
    }

    conf_replace = ActionInput(
        action_type="replace_resource",
        target_ref=ObjectRef(ontology_id="conference.v1", object_type="Session", id="session-001"),
        expected_version=2,
        idempotency_key=str(uuid.uuid4()),
        parameters=ActionParameters(
            replacement_ref=ObjectRef(ontology_id="conference.v1", object_type="Room", id="room-b")
        ),
    )
    assert FoundryBridge.map_task_action("conference-demo", conf_replace)["action"] == "BookSessionRoom"
    rebook = FoundryBridge.map_task_action("conference-demo", conf_replace, current_resource_id="room-a")
    assert rebook["action"] == "RebookSessionRoom"
    assert rebook["parameters"]["previousRoom"] == {"type": "Room", "id": "room-a"}
    assert rebook["parameters"]["room"] == {"type": "Room", "id": "room-b"}


def test_arrival_stage_and_observation_mapping():
    stage = StageInput(expected_version=3, stage="hotel_handoff")
    assert FoundryBridge.map_arrival_stage("plan-1", stage) == {
        "action": "AdvanceReceptionStage",
        "parameters": {
            "plan": {"type": "ArrivalPlan", "id": "plan-1"},
            "expectedRevision": 3,
            "targetStage": "hotelHandoff",
        },
    }

    checkin = StageInput(expected_version=4, stage="checked_in")
    assert FoundryBridge.map_arrival_stage("plan-1", checkin) == {
        "action": "ConfirmCheckIn",
        "parameters": {
            "plan": {"type": "ArrivalPlan", "id": "plan-1"},
            "expectedRevision": 4,
            "hotelStay": {"type": "HotelStay", "id": "hotelstay:plan-1"},
        },
    }

    flight_obs = FoundryBridge.map_flight_observation(
        "golf-hkg-arrivals-demo",
        {
            "id": "flightobs:CX881:2026-11-28:2026-11-28T09:00:00Z",
            "flight_number": "CX881",
            "service_date": "2026-11-28",
            "status": "at_gate",
            "source_time": "2026-11-28T09:00:00Z",
        },
    )
    assert flight_obs["action"] == "RecordFlightObservation"
    assert flight_obs["parameters"]["event"] == {"type": "Event", "id": "golf-hkg-arrivals-demo"}
    assert flight_obs["parameters"]["flight"] == {"type": "Flight", "id": "CX881:2026-11-28"}
    assert flight_obs["parameters"]["flightStatus"] == "atGate"
    assert flight_obs["parameters"]["sourceSystem"] == "hkia_feed"
    assert flight_obs["parameters"]["sourceId"] == "flightobs:CX881:2026-11-28:2026-11-28T09:00:00Z"
    assert flight_obs["parameters"]["occurredAt"] == "2026-11-28T09:00:00Z"
    assert "confirmationState" not in flight_obs["parameters"]

    tak_obs = FoundryBridge.map_tak_observation(
        "golf-demo",
        {
            "id": "takobs:ANDROID-01:2026-11-28T09:05:00Z",
            "cot_uid": "ANDROID-01",
            "cot_type": "a-f-G-U-C",
            "category": "ops_ptt",
            "lat": 22.308,
            "lon": 113.918,
            "observed_at": "2026-11-28T09:05:00Z",
        },
    )
    assert tak_obs["action"] == "RecordTakObservation"
    assert tak_obs["parameters"]["event"] == {"type": "Event", "id": "golf-demo"}
    assert tak_obs["parameters"]["category"] == "opsPtt"
    assert tak_obs["parameters"]["sourceSystem"] == "opentakserver"
    assert tak_obs["parameters"]["occurredAt"] == "2026-11-28T09:05:00Z"

    person_tak = FoundryBridge.map_tak_observation(
        "golf-demo",
        {
            "cot_uid": "ANDROID-01",
            "cot_type": "a-f-G-U-C",
            "category": "position",
            "person_id": "person-001",
            "observed_at": "2026-11-28T09:05:00Z",
        },
    )
    assert person_tak["action"] == "RecordPersonTakObservation"
    assert person_tak["parameters"]["person"] == {"type": "Person", "id": "person-001"}

    vehicle_tak = FoundryBridge.map_tak_observation(
        "golf-demo",
        {
            "cot_uid": "CAR-01",
            "cot_type": "a-f-G-E-V",
            "category": "position",
            "vehicle_id": "car-01",
            "observed_at": "2026-11-28T09:05:00Z",
        },
    )
    assert vehicle_tak["action"] == "RecordVehicleTakObservation"
    assert vehicle_tak["parameters"]["vehicle"] == {"type": "Vehicle", "id": "car-01"}


def test_shadow_mode_mirrors_action_without_breaking_local_commit(tmp_path, monkeypatch):
    app, client = _make_client(
        tmp_path,
        monkeypatch,
        foundry_url="http://127.0.0.1:18787",
        mode="shadow",
        secret="bridge-test-secret",
    )
    calls = []

    def fake_caller(url, payload, headers, timeout_s):
        calls.append((url, payload, headers))
        return 200, {"ok": True}

    app.state.foundry_bridge = FoundryBridge(app.state.foundry_bridge.settings, http_caller=fake_caller)

    idem_key = str(uuid.uuid4())
    res = client.post(
        "/api/events/golf-demo/actions",
        headers={"X-Demo-Role": "staff"},
        json={
            "action_type": "acknowledge",
            "target_ref": {"ontology_id": "golf.v1", "object_type": "TransferLeg", "id": "transfer-001"},
            "expected_version": 1,
            "idempotency_key": idem_key,
        },
    )
    assert res.status_code == 200
    action_calls = [c for c in calls if c[0].endswith("/ontology/actions")]
    assert len(action_calls) == 1
    assert action_calls[0][0] == "http://127.0.0.1:18787/ontology/actions"
    assert action_calls[0][1] == {
        "ontology": "TocOperations",
        "action": "AcceptTransfer",
        "input": {"transfer": {"type": "TransferLeg", "id": "transfer-001"}, "expectedRevision": 1},
        "requestId": idem_key,
    }


def test_primary_mode_propagates_foundry_409_before_local_commit(tmp_path, monkeypatch):
    app, client = _make_client(
        tmp_path,
        monkeypatch,
        foundry_url="http://127.0.0.1:18787",
        mode="primary",
        secret="bridge-test-secret",
    )

    def conflict_caller(url, payload, headers, timeout_s):
        return 409, {"detail": "Foundry revision conflict"}

    app.state.foundry_bridge = FoundryBridge(app.state.foundry_bridge.settings, http_caller=conflict_caller)

    res = client.post(
        "/api/events/golf-demo/actions",
        headers={"X-Demo-Role": "staff"},
        json={
            "action_type": "acknowledge",
            "target_ref": {"ontology_id": "golf.v1", "object_type": "TransferLeg", "id": "transfer-001"},
            "expected_version": 1,
            "idempotency_key": str(uuid.uuid4()),
        },
    )
    assert res.status_code == 409
    assert "Foundry revision conflict" in res.json()["detail"]


def test_foundry_outbox_effect_callbacks_require_secret(tmp_path, monkeypatch):
    _, client = _make_client(
        tmp_path,
        monkeypatch,
        foundry_url="http://127.0.0.1:18787",
        mode="shadow",
        secret="bridge-test-secret",
    )
    payload = {"eventId": "golf-demo", "objectType": "TransferLeg", "objectId": "transfer-001", "action": "AcceptTransfer"}

    # Missing token -> 401
    assert client.post("/internal/foundry-effects/channel-feed", json=payload).status_code == 401
    # Wrong token -> 403
    assert client.post(
        "/internal/foundry-effects/channel-feed",
        headers={"Authorization": "Bearer wrong-secret"},
        json=payload,
    ).status_code == 403
    # Valid token -> 200
    ok = client.post(
        "/internal/foundry-effects/channel-feed",
        headers={"Authorization": "Bearer bridge-test-secret"},
        json=payload,
    )
    assert ok.status_code == 200
    assert ok.json()["delivered"] is True

    for path, payload in [
        ("tak-cot", {"planId": "plan-1", "stage": "boarded"}),
        ("rns-envelope", {"kind": "task", "transferId": "transfer-001", "vehicleId": "car-03"}),
    ]:
        url = "/internal/foundry-effects/" + path
        body = {**payload, "expectedRevision": 2, "effectId": "a" * 64}
        assert client.post(url, json=body).status_code == 401
        headers = {"Authorization": "Bearer bridge-test-secret"}
        assert client.post(url, headers=headers, json=body).status_code == 403
        assert client.post(url, headers=headers, json=payload).status_code == 422


def test_tak_callback_requires_current_scope_and_server_readback(tmp_path):
    from fastapi import FastAPI
    from unittest.mock import Mock
    from app.foundry_bridge import register_foundry_bridge

    store = create_app(tmp_path / "ops.db").state.store
    app = FastAPI()
    plan = {"ref": {"type": "ArrivalPlan", "id": "plan-1"}, "revision": 3,
            "properties": {"receptionStage": "boarded", "eventId": "golf-demo"}}
    bridge = FoundryBridge(FoundryBridgeSettings(
        gateway_url="http://test.invalid", mode="primary", bridge_secret="test", delivery_event_id="golf-demo",
    ), http_caller=lambda *_: (200, {"items": [plan]}))
    transport = Mock()
    transport.settings.event_id = "golf-demo"
    transport.settings.sender_uid = "sender"
    transport.settings.recipient_uid = "receiver"
    transport.settings.destination.return_value = ["test", "receiver"]
    transport.deliver.return_value = "awaiting_readback"
    transport.read_back.side_effect = [False, True]
    register_foundry_bridge(app, store, None, bridge, tak_transport=transport)
    client = TestClient(app)

    def post(**changes):
        return client.post("/internal/foundry-effects/tak-cot", headers={"Authorization": "Bearer test"},
                           json={"effectId": "a" * 64, "expectedRevision": 2, "planId": "plan-1",
                                 "stage": "boarded", **changes})

    assert post(expectedRevision=1).status_code == 409
    assert post(stage="met").status_code == 409
    plan["properties"]["eventId"] = "other"
    assert post().status_code == 403
    plan["properties"]["eventId"] = "golf-demo"
    transport.deliver.assert_not_called()
    assert post().status_code == 503
    assert post().status_code == 503
    receipt = post().json()
    assert receipt["evidence"] == "tak_server_readback"
    assert receipt["received_at"] and receipt["cot_uid"] == transport.deliver.call_args.args[0].get("uid")
    assert post().json() == receipt
    transport.deliver.assert_called_once()
    assert transport.read_back.call_count == 2


def test_primary_checks_access_version_and_replay_before_remote_action(tmp_path, monkeypatch):
    app, client = _make_client(tmp_path, monkeypatch, foundry_url="http://test.invalid", mode="primary")
    calls = []

    def remote(url, payload, *_):
        calls.append(url)
        return 200, {"items": []}

    app.state.foundry_bridge = FoundryBridge(app.state.foundry_bridge.settings, http_caller=remote)
    body = {"action_type": "acknowledge", "idempotency_key": str(uuid.uuid4()), "expected_version": 1,
            "target_ref": {"ontology_id": "golf.v1", "object_type": "TransferLeg", "id": "transfer-001"}}
    url = "/api/events/golf-demo/actions"
    headers = {"X-Demo-Role": "staff"}
    assert client.post(url, headers=headers, json={**body, "action_type": "replace_resource"}).status_code == 403
    assert client.post(url, headers=headers, json={**body, "expected_version": 9}).status_code == 409
    assert not calls
    receipt = client.post(url, headers=headers, json=body)
    assert receipt.status_code == 200
    assert client.post(url, headers=headers, json=body).json() == receipt.json()
    assert sum(url.endswith("/ontology/actions") for url in calls) == 1


@pytest.mark.parametrize("action,domain_action,target", [
    ("acknowledge", "AcceptTransfer", "acknowledged"),
    ("decline_response", "DeclineTransfer", "declined"),
])
def test_primary_transfer_response_requires_the_same_live_assignment(
    tmp_path, monkeypatch, action, domain_action, target,
):
    monkeypatch.setenv("OPS_PILOT_DISPATCHER_TOKEN", "d" * 40)
    monkeypatch.setenv("OPS_PILOT_STAFF_TOKEN", "s" * 40)
    monkeypatch.setenv("OPS_TRANSFER_CONTEXT_ENABLED", "1")
    app, client = _make_client(tmp_path, monkeypatch, foundry_url="http://test.invalid", mode="primary", token="mock")
    store = app.state.store
    if action == "decline_response":
        with store.connect(write=True) as db:
            task = json.loads(db.execute("SELECT data FROM objects WHERE id='transfer-001'").fetchone()["data"])
            task.update(field_response={"location": "Gate"}, vehicle_id=None, passengers=0)
            db.execute("UPDATE objects SET data=? WHERE id='transfer-001'", (json.dumps(task),))

    headers = {"Authorization": "Bearer " + "s" * 40}
    url = "/api/events/golf-demo/actions"
    body = dict(action_type=action, expected_version=1, idempotency_key=str(uuid.uuid4()),
                target_ref=dict(ontology_id="golf.v1", object_type="TransferLeg", id="transfer-001"))
    ref = dict(type="TransferLeg", id="transfer-001")
    props = dict(id=ref["id"], eventId="golf-demo", driverId="demo-staff", dispatchState="assigned",
                 vehicleId=None if action == "decline_response" else "car-02")
    item = dict(ref=ref, properties=props, revision=17)
    calls = []

    def gateway(path, payload, **kwargs):
        calls.append((path, payload))
        if path == "/ontology/query":
            if page is None:
                raise OSError("unavailable")
            return 200, page
        return action_status, {}

    monkeypatch.setattr(app.state.foundry_bridge, "_post_gateway", gateway)
    action_status = 200
    for page in [
        None, {}, {"items": []}, {"items": [item, item]}, {"items": [item], "cursor": "more"},
        {"items": [dict(item, ref=dict(ref, id="other"))]},
        *({"items": [dict(item, revision=r)]} for r in (None, 0, True, "17")),
        *({"items": [dict(item, properties=dict(props, **change))]} for change in [
            dict(id="other"), dict(eventId="another"), dict(driverId="another"), dict(vehicleId="car-03"),
            dict(dispatchState=target), dict(dispatchState="cancelled"),
        ]),
    ]:
        before = len(calls)
        response = client.post(url, headers=headers, json=body)
        assert response.status_code == 409, page
        assert [path for path, _ in calls[before:]] == ["/ontology/query"]
    # Foundry omits optional vehicleId for an unassigned non-passenger field task.
    del props["vehicleId"]
    page = {"items": [item]}
    if action == "acknowledge":
        assert client.post(url, headers=headers, json=body).status_code == 409
        assert calls[-1][0] == "/ontology/query"
        props["vehicleId"] = "car-02"
    action_status = 409  # Assignment changed after the read, before Foundry CAS.
    assert client.post(url, headers=headers, json=body).status_code == 409
    assert calls[-1][0] == "/ontology/actions"
    with store.connect() as db:
        row = db.execute("SELECT version,data FROM objects WHERE id='transfer-001'").fetchone()
        assert row["version"] == 1 and json.loads(row["data"])["dispatch_state"] == "assigned"
        assert not db.execute("SELECT 1 FROM receipts WHERE idempotency_key=?", (body["idempotency_key"],)).fetchone()

    calls.clear()
    action_status = 200
    receipt = client.post(url, headers=headers, json=body)
    assert receipt.status_code == 200 and receipt.json()["result"]["object_version"] == 2
    assert client.post(url, headers=headers, json=body).json() == receipt.json()
    assert [path for path, _ in calls] == ["/ontology/query", "/ontology/actions"]
    assert calls[0][1]["query"]["where"] == dict(id=ref["id"], eventId="golf-demo")
    assert calls[1][1] == dict(ontology="TocOperations", action=domain_action,
                               input=dict(transfer=ref, expectedRevision=17), requestId=body["idempotency_key"])


def test_service_jwt_acquisition_caching_and_401_retry():
    now = [1000.0]
    auth_calls = []
    gateway_calls = []
    token_seq = [0]

    def fake_caller(url, payload, headers, timeout_s):
        if url.endswith("/oauth/service-token"):
            auth_calls.append((url, payload))
            token_seq[0] += 1
            return 200, {
                "access_token": f"jwt-token-{token_seq[0]}",
                "token_type": "Bearer",
                "expires_in": 3600,
            }
        gateway_calls.append((url, payload, headers))
        # Simulate first token rejected with 401 on the 3rd gateway call
        if len(gateway_calls) == 3:
            return 401, {"error": "Authentication required"}
        return 200, {"objects": [{"id": "transfer-001"}]}

    settings = FoundryBridgeSettings(
        gateway_url="http://127.0.0.1:8787",
        ontology_id="TocOperations",
        mode="primary",
        auth_url="http://127.0.0.1:8788/foundry-auth/oauth/service-token",
        service_secret="super-secret-value",
        token="fallback-static-token",
    )
    bridge = FoundryBridge(settings, http_caller=fake_caller, clock=lambda: now[0])

    # Call 1 acquires token #1
    res1 = bridge.apply_action("AcceptTransfer", {"transfer": "t1"}, idempotency_key="req-1", user={"actor": "ops", "role": "dispatcher"})
    assert res1["mirrored"] is True
    assert len(auth_calls) == 1
    assert auth_calls[0][1] == {"client_id": "toc-edge-bridge", "client_secret": "super-secret-value"}
    assert gateway_calls[0][2]["Authorization"] == "Bearer jwt-token-1"

    # Call 2 reuses cached token #1 (no second auth call)
    now[0] += 600.0
    res2 = bridge.query_objects("TransferLeg", where={"eventId": "golf-demo"}, limit=25)
    assert res2 == {"objects": [{"id": "transfer-001"}]}
    assert len(auth_calls) == 1
    assert gateway_calls[1][0] == "http://127.0.0.1:8787/ontology/query"
    assert gateway_calls[1][1] == {
        "ontology": "TocOperations",
        "query": {"type": "TransferLeg", "where": {"eventId": "golf-demo"}, "limit": 25},
    }
    assert gateway_calls[1][2]["Authorization"] == "Bearer jwt-token-1"

    # Call 3 hits 401 -> invalidates cache -> fetches token #2 -> retries and succeeds
    res3 = bridge.query_objects("Event")
    assert res3 == {"objects": [{"id": "transfer-001"}]}
    assert len(auth_calls) == 2
    assert gateway_calls[2][2]["Authorization"] == "Bearer jwt-token-1"
    assert gateway_calls[3][2]["Authorization"] == "Bearer jwt-token-2"

    # Advance past TTL -> fetches token #3
    now[0] += 3600.0
    bridge.query_objects("Vehicle", select=["callsign"])
    assert len(auth_calls) == 3
    assert gateway_calls[4][1]["query"]["select"] == ["callsign"]
    assert gateway_calls[4][2]["Authorization"] == "Bearer jwt-token-3"


def test_static_token_fallback_when_service_auth_unset(tmp_path, monkeypatch):
    app, client = _make_client(
        tmp_path,
        monkeypatch,
        foundry_url="http://127.0.0.1:8787",
        token="static-dev-token",
    )
    status = client.get("/api/foundry/status")
    assert status.status_code == 200
    assert status.json()["auth_mode"] == "static_token"

    calls = []

    def fake_caller(url, payload, headers, timeout_s):
        calls.append((url, payload, headers))
        return 200, {"objects": []}

    bridge = FoundryBridge(app.state.foundry_bridge.settings, http_caller=fake_caller)
    assert bridge.query_objects("Event") == {"objects": []}
    assert calls[0][2]["Authorization"] == "Bearer static-dev-token"
    assert calls[0][2]["User-Agent"] == "toc-foundry-bridge/2.0"

    monkeypatch.setenv("OPS_FOUNDRY_HOST_HEADER", "protocolx.mandonothing.com")
    host_settings = FoundryBridgeSettings.from_env()
    assert host_settings is not None
    assert host_settings.host_header == "protocolx.mandonothing.com"
    host_bridge = FoundryBridge(host_settings, http_caller=fake_caller)
    host_bridge.query_objects("Event")
    assert calls[1][2]["Host"] == "protocolx.mandonothing.com"
    assert calls[1][2]["User-Agent"] == "toc-foundry-bridge/2.0"


def test_backfill_golf_ops_ordering_and_deterministic_idempotency():
    import pytest
    from foundry.scripts.backfill_golf_ops import (
        GlobalEntityConflictError,
        build_backfill_actions,
        deterministic_request_id,
        run_backfill,
    )

    snapshot = {
        "events": [
            {"id": "golf-hkg-arrivals-demo", "title": "香港球员接待", "ontology_id": "golf.v1"},
            {"id": "conference-demo", "title": "AI Forum", "ontology_id": "conference.v1"},
        ],
        "field_people": [
            {"id": "person-driver-1", "name": "张司机", "callsign": "DRV-1", "role": "staff"},
        ],
        "field_event_roster": [
            {"event_id": "golf-hkg-arrivals-demo", "person_id": "person-driver-1"},
        ],
        "objects": [
            {
                "event_id": "golf-hkg-arrivals-demo",
                "ontology_id": "golf.v1",
                "object_type": "Vehicle",
                "id": "car-01",
                "version": 1,
                "data": '{"callsign":"01号车","seats":6,"readiness":"available"}',
            },
            {
                "event_id": "golf-hkg-arrivals-demo",
                "ontology_id": "golf.v1",
                "object_type": "TransferLeg",
                "id": "leg-01",
                "version": 1,
                "data": '{"title":"CX881 接机","route":"HKIA -> Hotel","player_name":"许晴","assigned_driver":"person-driver-1","passengers":2,"vehicle_id":"car-01"}',
            },
            {
                "event_id": "conference-demo",
                "ontology_id": "conference.v1",
                "object_type": "Room",
                "id": "room-a",
                "version": 1,
                "data": '{"room_name":"会议室 A","seat_capacity":60,"operational_state":"ready"}',
            },
            {
                "event_id": "conference-demo",
                "ontology_id": "conference.v1",
                "object_type": "Session",
                "id": "session-101",
                "version": 1,
                "data": '{"session_name":"AI 协作","brief":"演练","speaker":"王敏","steward":"demo-staff","expected_attendees":40,"room_id":"room-a"}',
            },
        ],
        "arrival_plans": [
            {
                "event_id": "golf-hkg-arrivals-demo",
                "task_id": "leg-01",
                "version": 1,
                "data": '{"flight":"CX881","flight_date":"2026-11-23","greeter":"demo-staff","meeting_point":"T1 A","hotel":{"name":"维港酒店","check_in":"2026-11-23","latest_check_in":"11:27:00","confirmed":true,"transfer_minutes":45},"players":[{"id":"p1","name":"许晴"}]}',
            },
        ],
        "messages": [
            {
                "id": "ptt-01",
                "event_id": "golf-hkg-arrivals-demo",
                "data": '{"author":"person-driver-1","created_at":"2026-11-23T04:07:38+00:00","kind":"vehicle","subject_ref":{"object_type":"TransferLeg","id":"leg-01"},"text":"车辆已就位"}',
            },
        ],
    }

    sent = []

    def fake_caller(url, payload, headers, timeout_s):
        if url.endswith("/ontology/query"):
            return 200, {"objects": [{"id": "leg-01", "revision": 1, "properties": {"vehicleId": None}}]}
        sent.append(payload)
        return 200, {"ok": True}

    snapshot["pickup_flight_links"] = [
        {
            "event_id": "golf-hkg-arrivals-demo",
            "day": "2026-11-22",
            "flight": "CX841",
            "last_source": 1795340731,
            "observation": '{"actual":"17:44","delay_minutes":0,"estimated":null,"scheduled":"14:05","source_time":"2026-11-22T17:45:31+08:00","status":"at_gate"}',
        },
    ]

    bridge = FoundryBridge(
        FoundryBridgeSettings(gateway_url="http://127.0.0.1:8787", mode="shadow", token="t"),
        http_caller=fake_caller,
    )
    summary = run_backfill(bridge, snapshot)
    assert summary["errors"] == []
    assert summary["counts"]["succeeded"] == summary["total"]

    action_order = [p["action"] for p in sent]
    assert "AssignVehicle" in action_order
    assert "RecordFlightObservation" in action_order
    assert action_order.index("CreateTransferLeg") < action_order.index("AssignVehicle")
    assert action_order.index("RegisterSite") < action_order.index("CreateEvent")
    assert action_order.index("CreateEvent") < action_order.index("RegisterPerson")
    assert action_order.index("RegisterPerson") < action_order.index("AssignEventMember")
    assert action_order.index("AssignEventMember") < action_order.index("RegisterVehicle")
    assert action_order.index("RegisterVehicle") < action_order.index("AllocateVehicleToEvent")
    assert action_order.index("AllocateVehicleToEvent") < action_order.index("RegisterFlight")
    assert action_order.index("RegisterFlight") < action_order.index("CreateTransferLeg")
    assert action_order.index("CreateTransferLeg") < action_order.index("CreateArrivalPlan")
    assert action_order.index("CreateArrivalPlan") < action_order.index("RegisterPlayer")
    assert action_order.index("RegisterPlayer") < action_order.index("AddArrivalPassenger")
    assert action_order.index("AddArrivalPassenger") < action_order.index("CreateHotelStay")
    assert action_order.index("CreateHotelStay") < action_order.index("PostTransferChannelMessage")

    # Verify HotelStay ID convention and HkLocalTime normalization ("11:27:00" -> "11:27")
    stay_call = next(p for p in sent if p["action"] == "CreateHotelStay")
    assert stay_call["input"]["id"] == "hotelstay:leg-01"
    assert stay_call["input"]["latestCheckIn"] == "11:27"
    assert stay_call["input"]["confirmationState"] == "confirmed"
    assert stay_call["input"]["sourceSystem"] == "golf_ops"

    # Verify ChannelMessage observation omits confirmationState (literal 'unconfirmed' in Action)
    msg_call = next(p for p in sent if p["action"] == "PostTransferChannelMessage")
    assert msg_call["input"]["id"] == "msg-ptt-01"
    assert "confirmationState" not in msg_call["input"]

    # Deterministic requestIds are identical on re-run
    ev_call = next(p for p in sent if p["action"] == "CreateEvent" and p["input"]["id"] == "golf-hkg-arrivals-demo")
    assert ev_call["requestId"] == deterministic_request_id("CreateEvent", "golf-hkg-arrivals-demo")
    assert all(1 <= len(p["requestId"]) <= 128 for p in sent)

    # Synthetic actor used as both driver/greeter/steward gets role='staff' (satisfies all guards)
    demo_mem = next(
        p for p in sent
        if p["action"] == "AssignEventMember" and p["input"]["id"] == "golf-hkg-arrivals-demo:demo-staff"
    )
    assert demo_mem["input"]["role"] == "staff"

    # Guard rejection 409 is NOT masked as already_exists
    def guard_reject_caller(url, payload, headers, timeout_s):
        if payload["action"] == "CreateArrivalPlan":
            return 409, {"error": "Greeter must be an active member of this event"}
        return 200, {"ok": True}

    guard_bridge = FoundryBridge(
        FoundryBridgeSettings(gateway_url="http://127.0.0.1:8787", mode="shadow", token="t"),
        http_caller=guard_reject_caller,
    )
    guard_summary = run_backfill(guard_bridge, snapshot)
    assert len(guard_summary["errors"]) == 1
    assert guard_summary["errors"][0]["action"] == "CreateArrivalPlan"

    # Conflicting global Vehicle across two events raises GlobalEntityConflictError
    conflict_snapshot = {
        "events": snapshot["events"],
        "objects": [
            {"event_id": "golf-hkg-arrivals-demo", "object_type": "Vehicle", "id": "car-dup", "version": 1, "data": '{"callsign":"A","seats":4,"readiness":"available"}'},
            {"event_id": "conference-demo", "object_type": "Vehicle", "id": "car-dup", "version": 1, "data": '{"callsign":"B","seats":6,"readiness":"available"}'},
        ],
    }
    with pytest.raises(GlobalEntityConflictError):
        build_backfill_actions(conflict_snapshot)


def test_primary_mode_revision_alignment_and_vehicle_auto_selection():
    import pytest
    from fastapi import HTTPException

    action_calls = []
    live_objects = {
        ("TransferLeg", "leg-unassigned"): {"id": "leg-unassigned", "revision": 2, "properties": {"dispatchState": "assigned", "vehicleId": None}},
        ("TransferLeg", "leg-assigned"): {"id": "leg-assigned", "revision": 7, "properties": {"pickupAt": "2026-12-12T03:00:00Z", "dispatchState": "acknowledged", "vehicleId": "car-02"}},
        ("ArrivalPlan", "plan-1"): {"id": "plan-1", "revision": 4, "properties": {"receptionStage": "hotelHandoff"}},
    }

    def fake_caller(url, payload, headers, timeout_s):
        if url.endswith("/ontology/query"):
            q = payload["query"]
            obj = live_objects.get((q["type"], q["where"]["id"]))
            return 200, {"objects": [obj] if obj else []}
        action_calls.append(payload)
        if payload["action"] == "ConfirmCheckIn":
            return 409, {"error": "HotelStay must be confirmed before check-in"}
        return 200, {"ok": True}

    bridge = FoundryBridge(
        FoundryBridgeSettings(gateway_url="http://127.0.0.1:8787", mode="primary", token="t"),
        http_caller=fake_caller,
    )

    # 1. Historical golf_ops version=5 is aligned to live Foundry revision=2; unset vehicleId -> AssignVehicle
    replace_unassigned = ActionInput(
        action_type="replace_resource",
        target_ref=ObjectRef(ontology_id="golf.v1", object_type="TransferLeg", id="leg-unassigned"),
        expected_version=5,
        idempotency_key=str(uuid.uuid4()),
        parameters=ActionParameters(replacement_ref=ObjectRef(ontology_id="golf.v1", object_type="Vehicle", id="car-03")),
    )
    with pytest.raises(HTTPException) as missing:
        bridge.forward_task_action("golf-demo", replace_unassigned, {"actor": "ops", "role": "dispatcher"})
    assert missing.value.status_code == 409 and not action_calls
    bridge.forward_task_action("golf-demo", replace_unassigned, {"actor": "ops", "role": "dispatcher"},
                               pickup_at="2026-12-12T11:00:00+08:00")
    assert action_calls[-1]["action"] == "AssignVehicle"
    assert action_calls[-1]["input"]["expectedRevision"] == 2
    assert "previousVehicle" not in action_calls[-1]["input"]

    # 2. Existing vehicleId="car-02" -> ReplaceVehicle with previousVehicle and live revision=7
    replace_assigned = ActionInput(
        action_type="replace_resource",
        target_ref=ObjectRef(ontology_id="golf.v1", object_type="TransferLeg", id="leg-assigned"),
        expected_version=1,
        idempotency_key=str(uuid.uuid4()),
        parameters=ActionParameters(replacement_ref=ObjectRef(ontology_id="golf.v1", object_type="Vehicle", id="car-05")),
    )
    bridge.forward_task_action("golf-demo", replace_assigned, {"actor": "ops", "role": "dispatcher"})
    assert action_calls[-1]["action"] == "ReplaceVehicle"
    assert action_calls[-1]["input"]["expectedRevision"] == 7
    window = action_calls[-1]["input"]["allocations"][0]
    assert window["start"] == "2026-12-12T03:00:00Z"
    assert window["end"] == "2026-12-12T05:00:00Z"
    assert action_calls[-1]["input"]["previousVehicle"] == {"type": "Vehicle", "id": "car-02"}

    # 3. Already acknowledged on idempotent retry -> clean no-op without calling /ontology/actions
    prev_len = len(action_calls)
    ack_already = ActionInput(
        action_type="acknowledge",
        target_ref=ObjectRef(ontology_id="golf.v1", object_type="TransferLeg", id="leg-assigned"),
        expected_version=1,
        idempotency_key=str(uuid.uuid4()),
    )
    res_noop = bridge.forward_task_action("golf-demo", ack_already, {"actor": "drv", "role": "staff"})
    assert res_noop["already_in_target_state"] is True
    assert len(action_calls) == prev_len

    # 4. Genuine ConfirmCheckIn hotel-gate 409 still propagates in primary mode (with live revision=4)
    checkin = StageInput(expected_version=99, stage="checked_in")
    with pytest.raises(HTTPException) as exc_info:
        bridge.forward_arrival_stage("golf-hkg-arrivals-demo", "plan-1", checkin, {"actor": "ops", "role": "dispatcher"})
    assert exc_info.value.status_code == 409
    assert action_calls[-1]["action"] == "ConfirmCheckIn"
    assert action_calls[-1]["input"]["expectedRevision"] == 4


def test_live_observation_mirroring_and_health_probe(tmp_path, monkeypatch):
    from types import SimpleNamespace

    calls = []

    def fake_caller(url, payload, headers, timeout_s):
        calls.append(payload)
        if payload["action"] == "RecordPersonTakObservation":
            return 404, {"error": "Person not found"}
        return 200, {"ok": True}

    bridge = FoundryBridge(
        FoundryBridgeSettings(gateway_url="http://127.0.0.1:8787", mode="primary", token="t"),
        http_caller=fake_caller,
    )

    # FlightObservation registers Flight + records observation with HK clock -> ISO conversion
    f_res = bridge.mirror_flight_observation(
        "golf-hkg-arrivals-demo",
        "2026-11-28",
        "CX881",
        {"status": "delayed", "scheduled": "14:05", "estimated": "15:10", "source_time": "2026-11-28T10:00:00+08:00"},
    )
    assert f_res["mirrored"] is True
    assert [c["action"] for c in calls[:2]] == ["RegisterFlight", "RecordFlightObservation"]
    assert calls[1]["input"]["scheduledAt"] == "2026-11-28T14:05:00+08:00"
    assert calls[1]["input"]["sourceSystem"] == "hkia_feed"

    # RNS location falls back from RecordPersonTakObservation (404) -> RecordTakObservation
    env = SimpleNamespace(
        envelope_id="env-loc-1",
        event_id="golf-demo",
        actor="person-unregistered",
        created_at="2026-11-28T10:05:00Z",
        payload={"location_kind": "peer_pli", "latitude": 22.308, "longitude": 113.918, "title": "DRV-1"},
    )
    loc_res = bridge.mirror_rns_location(env, {"actor": "person-unregistered", "callsign": "DRV-1"})
    assert loc_res["mirrored"] is True
    assert [c["action"] for c in calls[2:4]] == ["RecordPersonTakObservation", "RecordTakObservation"]

    # Health probe via /api/foundry/status?probe=true
    app, client = _make_client(tmp_path, monkeypatch, foundry_url="http://127.0.0.1:8787", mode="primary", token="t")
    monkeypatch.setattr(
        FoundryBridge,
        "_urllib_get",
        staticmethod(lambda url, headers, timeout_s: (200, {"status": "ok", "ontologyRelease": "rel-v3", "definitionDigest": "dig-v3"})),
    )
    probe_res = client.get("/api/foundry/status?probe=true")
    assert probe_res.status_code == 200
    body = probe_res.json()
    assert body["gateway_ok"] is True
    assert body["ontology_release"] == "rel-v3"
    assert body["definition_digest"] == "dig-v3"
