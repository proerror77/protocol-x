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

    def native(payload):
        calls.append(payload["op"])
        return {"open": {"release": "test"}, "assess": {"states": payload.get("requirements")},
                "discard": {}, "stage": {"snapshot": payload.get("digest")},
                "approve": {"revision": 2}}[payload["op"]]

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
    act("conflict")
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
