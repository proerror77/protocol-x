import json
from concurrent.futures import ThreadPoolExecutor
from time import monotonic

import httpx
from fastapi.testclient import TestClient

from app.main import create_app
from app.workspace_changes import WorkspaceChanges
from test_arrival_desk import DISPATCH, EVENT, ok
from test_reception_runtime import live_server


def test_workspace_subscription_wakes_on_committed_activity_change(tmp_path, monkeypatch):
    monkeypatch.delenv("OPS_PILOT_DISPATCHER_TOKEN", raising=False)
    monkeypatch.delenv("OPS_PILOT_STAFF_TOKEN", raising=False)
    workspace = "/api/events/golf-demo/workspace"
    changes = workspace + "/changes"
    with TestClient(create_app(tmp_path / "workspace.db")) as client, ThreadPoolExecutor(1) as executor:
        observed = client.get(changes)
        assert observed.status_code == 200
        assert observed.headers["cache-control"] == "private, no-store"
        assert client.get(changes, headers={"X-Demo-Role": "unknown"}).status_code == 403
        revision = observed.json()["revision"]
        pending = executor.submit(client.get, changes, params={"after": revision})
        start = monotonic()
        report = client.post("/api/events/golf-demo/messages", json={"text": "接机安排已确认"})
        assert report.status_code == 201, report.text
        update = pending.result(timeout=3)
        assert update.status_code == 200
        assert update.json()["revision"] != revision
        assert monotonic() - start < 3
        assert report.json()["id"] in {item["id"] for item in client.get(workspace).json()["messages"]}


SSE = {"Accept": "text/event-stream"}


def read_revision(lines):
    while (line := next(lines)).startswith(":"):
        assert next(lines) == ""
    assert line.startswith("id: ")
    revision = line[4:]
    data = next(lines)
    assert data.startswith("data: ") and json.loads(data[6:]) == {"revision": revision}
    assert next(lines) == ""
    return revision


def test_workspace_stream_commit_heartbeat_and_resume(tmp_path, monkeypatch):
    monkeypatch.delenv("OPS_PILOT_DISPATCHER_TOKEN", raising=False)
    monkeypatch.delenv("OPS_PILOT_STAFF_TOKEN", raising=False)
    monkeypatch.setattr("app.workspace_changes.WAIT_SECONDS", 0.15)
    changes = "/api/events/golf-demo/workspace/changes"
    with live_server(create_app(tmp_path / "workspace.db")) as address, httpx.Client(
        base_url=address, trust_env=False, timeout=4,
    ) as client:
        assert client.get(changes, headers={**SSE, "X-Demo-Role": "unknown"}).status_code == 403
        assert client.get(changes, headers={**SSE, "Last-Event-ID": "x" * 101}).status_code == 400
        with client.stream("GET", changes, headers={**SSE, "X-Demo-Role": "staff"}) as response:
            assert response.status_code == 200
            assert response.headers["content-type"].startswith("text/event-stream")
            assert response.headers["x-accel-buffering"] == "no"
            assert "no-store" in response.headers["cache-control"]
            lines = response.iter_lines()
            first = read_revision(lines)
            assert next(lines) == ": heartbeat" and next(lines) == ""
            ok(client.post("/api/events/golf-demo/messages", json={"text": "只在工作区读取"}))
            second = read_revision(lines)
            assert first != second
        with client.stream("GET", changes, params={"after": first},
                           headers={**SSE, "Last-Event-ID": second}) as response:
            assert next(response.iter_lines()) == ": heartbeat"
        with client.stream("GET", changes, headers={**SSE, "Last-Event-ID": first}) as response:
            assert read_revision(response.iter_lines()) == second
        with client.stream("GET", changes, params={"after": second}, headers=SSE) as response:
            assert next(response.iter_lines()) == ": heartbeat"
        assert client.get(changes).json() == {"revision": second}


def test_workspace_stream_rechecks_bound_access(tmp_path, monkeypatch):
    monkeypatch.setenv("OPS_PILOT_DISPATCHER_TOKEN", "D" * 40)
    monkeypatch.setenv("OPS_PILOT_STAFF_TOKEN", "S" * 40)
    monkeypatch.setattr("app.workspace_changes.WAIT_SECONDS", 0.2)
    app = create_app(tmp_path / "field.db")
    people = f"/api/field/events/{EVENT}/people"
    changes = f"/api/events/{EVENT}/workspace/changes"
    setup = TestClient(app)
    channel = ok(setup.post(f"/api/field/events/{EVENT}/channels", headers=DISPATCH, json={"name": "接待"}))
    person = ok(setup.post(people, headers=DISPATCH, json={
        "name": "接机员", "callsign": "接机员", "role": "staff", "channel_ids": [channel["id"]],
    }))
    bound = ok(setup.post("/api/field/bind", json={"code": person["binding_code"]}))
    headers = {**SSE, "Authorization": "Bearer " + bound["session_token"]}
    with live_server(app) as address, httpx.Client(base_url=address, timeout=4, trust_env=False) as client:
        assert client.get("/api/events/golf-demo/workspace/changes", headers=headers).status_code == 403
        with client.stream("GET", changes, headers=headers) as response:
            lines = response.iter_lines()
            read_revision(lines)
            ok(client.post(f"{people}/{person['actor']}/revoke", headers=DISPATCH))
            assert all(line in ("", ": heartbeat") for line in lines)
        assert client.get(changes, headers=headers).status_code == 401


def test_workspace_stream_listener_loss_and_recovery(tmp_path, monkeypatch):
    monkeypatch.delenv("OPS_PILOT_DISPATCHER_TOKEN", raising=False)
    monkeypatch.delenv("OPS_PILOT_STAFF_TOKEN", raising=False)
    # Control the listener state on the server loop without waiting on an actual database outage.
    original = WorkspaceChanges.watch_local_demo
    async def watch(listener):
        app.state.listener = listener
        await original(listener)

    monkeypatch.setattr(WorkspaceChanges, "watch_local_demo", watch)
    app = create_app(tmp_path / "recovery.db")

    @app.post("/listener")
    async def set_listener(ready: bool):
        await app.state.listener.publish(ready=ready)

    changes = "/api/events/golf-demo/workspace/changes"
    with live_server(app) as address, httpx.Client(base_url=address, timeout=4, trust_env=False) as client:
        with client.stream("GET", changes, headers=SSE) as response:
            lines = response.iter_lines()
            revision = read_revision(lines)
            client.post("/listener?ready=false").raise_for_status()
            assert list(lines) == []
        assert client.get(changes, headers=SSE).status_code == 503
        client.post("/listener?ready=true").raise_for_status()
        with client.stream("GET", changes, headers={**SSE, "Last-Event-ID": revision}) as response:
            assert read_revision(response.iter_lines()) != revision
