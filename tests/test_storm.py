from unittest.mock import Mock

from fastapi.testclient import TestClient

from app import storm
from app.main import create_app


def test_disabled_by_default(tmp_path, monkeypatch):
    monkeypatch.delenv("TOC_STORM_ENGINE", raising=False)
    assert TestClient(create_app(tmp_path / "ops.db")).post("/api/drills/storm").status_code == 404


def test_storm_lifecycle(tmp_path, monkeypatch):
    monkeypatch.setenv("TOC_STORM_ENGINE", "fixture")
    monkeypatch.setenv("TOC_STORM_DB", "fixture")
    clock = [1800000000]
    monkeypatch.setattr(storm, "time", Mock(time=lambda: clock[0]))
    calls = []
    attempts = []

    def native(payload):
        calls.append(payload["op"])
        if payload["op"] == "impact":
            record = payload["record"]
            attempts.append(record)
            if len(attempts) == 2:
                from fastapi import HTTPException
                raise HTTPException(503, "模拟写入后回执中断")
            return dict(sequence=record["sequence"], digest=record["digest"], response="monitor", needsVerification=False,
                        excludePrimary='"value":"blocked"' in record["evidence"])
        return {"open": {"release": "test"}, "assess": {"states": [dict(item, revision=1) for item in payload.get("requirements", [])]},
                "discard": {}, "stage": {"snapshot": payload.get("digest")},
                "approve": {"revision": 2}, "dispatch": {"checked": True}}[payload["op"]]

    monkeypatch.setattr(storm, "engine", native)
    db = tmp_path / "ops.db"
    app = create_app(db)
    client = TestClient(app)
    base = "/api/drills/storm"
    assert client.post(base, headers={"X-Demo-Role": "staff"}).status_code == 403
    state = client.post(base).json()
    url = base + "/" + state["run"]

    def act(op, code=200, **extra):
        nonlocal state
        payload = {"revision": state["revision"], "seat": state["seat"], "op": op, **extra}
        response = client.post(url, json=payload)
        assert response.status_code == code, response.text
        if code == 200:
            state = response.json()

    assert set(state["checks"]) == {"road"} and not state["options"]
    request = state["checks"]["road"]
    act("stage", 409, choice="wait")
    act("conflict", 503)
    state = TestClient(create_app(db)).post(url).json()
    assert attempts[1] == attempts[2]
    assert len(state["history"]) == 2
    assert state["observations"]["road"]["value"] == "conflict"
    assert state["checks"]["road"] == request
    act("verify")
    act("stage", choice="wait")
    old = state["review"]["snapshot"]
    act("delay")
    assert state["phase"] == "invalidated" and calls.count("discard") == 1
    act("blocked")
    act("stage", 409, choice="wait")
    act("stage", choice="detour")
    act("approve", 409, snapshot=old)
    token = state["review"]["snapshot"]
    act("approve", snapshot=token)
    act("dispatch", snapshot=token)
    sent = state["command"]
    act("takeover", seat="B")
    assert state["phase"] == "stop_requested" and state["command"] != sent
    act("ack", 403, seat="A", command=sent)
    act("stopped", 409, command=sent)
    act("stopped", command=state["command"])
    act("stage", 409, choice="reserve")
    act("verify")
    act("stage", choice="reserve")
    token = state["review"]["snapshot"]
    clock[0] += 301
    app.state.storm_scan()
    act("approve", 409, snapshot=token)
    state = TestClient(create_app(db)).post(url).json()
    assert state["phase"] == "invalidated" and set(state["checks"]) == {"road", "vehicle"}
    act("refresh")
    act("stage", choice="reserve")
    token = state["review"]["snapshot"]
    act("approve", snapshot=token)
    act("dispatch", snapshot=token)
    act("ack", command=state["command"])
    act("storm")
    assert state["phase"] == "completed" and state["receipt"]["revision"] == 2
    act("finish")
    assert not state["checks"] and not state["options"]
    assert all(item["status"] == "cancelled" for item in state["requirements"])
    act("verify", 409)
    before = len(calls)
    app.state.storm_scan()
    assert len(calls) == before
    with app.state.store.connect() as conn:
        for table in ("receipts", "tak_deliveries", "messages"):
            assert conn.execute(f"SELECT count(*) FROM {table}").fetchone()[0] == 0


def test_detour_checks_full_segments_not_just_vertices():
    from app.route_impact import clearance
    path = [[114.0, 22.3], [114.1, 22.3]]
    assert clearance(path, [114.05, 22.3]) < 1
    assert clearance(path, [114.05, 22.303]) > 300
    assert clearance(path, [114.2, 22.3]) > 10000
