"""Isolated, synthetic Hong Kong shuttle rehearsal. No production send adapters."""
import asyncio
from contextlib import asynccontextmanager, suppress
from datetime import datetime, timezone
import hashlib
import json
import logging
import os
from pathlib import Path
import subprocess
import time
from typing import Literal
from uuid import uuid4

from fastapi import Depends, HTTPException
from pydantic import Field

from .database import connect, is_postgres
from .models import StrictModel
from .store import dump

ROOT = Path(__file__).resolve().parents[1]
SOURCES = {
    "weather": ("香港机场受台风影响吗？", "气象席", "气象预警", 900),
    "flight": ("旅客预计何时到达？", "到港席", "机场到港", 600),
    "road": ("机场至酒店道路通行吗？", "交通席", "路口摄像头", 300),
    "vehicle": ("接驳车可以出发吗？", "车队席", "车辆定位", 300),
}
CHANGES = {
    "outage": ("road", None, "路口断流"),
    "verify": ("road", "open", "现场核实道路通行"),
    "conflict": ("road", "conflict", "现场与摄像头报告冲突"),
    "blocked": ("road", "blocked", "现场核实道路封闭"),
    "storm": ("weather", "severe", "台风影响扩大"),
    "delay": ("flight", 45, "航班延误 45 分钟"),
    "offline": ("vehicle", None, "车辆失联"),
    "online": ("vehicle", "available", "车辆恢复定位"),
}
LABELS = {"watch": "台风预警", "severe": "强风影响", "open": "通行", "blocked": "封闭",
          "available": "可用", "conflict": "报告冲突", None: "无观测", 0: "准时", 45: "延误 45 分钟"}


def fingerprint(value):
    return hashlib.sha256(dump(value).encode()).hexdigest()


def iso(second):
    return datetime.fromtimestamp(second, timezone.utc).isoformat()


class Command(StrictModel):
    op: Literal["outage", "verify", "conflict", "blocked", "storm", "delay", "offline", "online", "refresh",
                "advance", "stage", "approve", "takeover", "dispatch", "ack", "stop", "stopped", "finish"]
    revision: int = Field(ge=1, strict=True)
    seat: Literal["A", "B"]
    choice: Literal["wait", "detour", "reserve"] | None = None
    command: str | None = None
    snapshot: str | None = None


def engine(payload):
    """Use a test-only source checkout with an isolated, loopback PostgreSQL schema."""
    root = Path(os.environ["TOC_STORM_ENGINE"]).resolve()
    env = {"PATH": os.environ["PATH"], "DATABASE_URL": os.environ["TOC_STORM_DB"],
           "EIGOS_PG_SCHEMA": "eigos_toc_storm", "EIGOS_SOLUTION_MANIFEST": str(ROOT / "foundry/manifest.json")}
    try:
        result = subprocess.run(["node", "--import", "tsx", str(ROOT / "foundry/scripts/storm-runtime.mjs")],
                                cwd=root, env=env, input=dump(payload), text=True, capture_output=True,
                                check=True, timeout=20)
        return json.loads(result.stdout)
    except (OSError, ValueError, subprocess.SubprocessError):
        raise HTTPException(503, "MDN 演练环境未确认结果，请核对原记录后重试") from None


def initial(now):
    run = uuid4().hex
    state = dict(run=run, revision=0, seat="A", epoch=1, start=now, offset=0, deadline=now+7200,
                 phase="monitor", review=None, command=None, observations={}, history=[], checks={})
    for key, value in zip(SOURCES, ["watch", 0, None, "available"]):
        state["observations"][key] = dict(value=value, at=now, source=SOURCES[key][2], version=1)
    state["binding"] = engine(dict(op="open", run=run, start=iso(now), pickup=iso(now+3600),
        requirements=[dict(id=k, question=q, owner=owner, source=source, fallback="现场核实",
                           maxAgeSeconds=age, deadline=iso(state["deadline"]))
                      for k, (q, owner, source, age) in SOURCES.items()]))
    return state


def assess(state, now):
    if now >= state["deadline"] and state["phase"] not in ("sent", "stop_requested", "closed"):
        if state["phase"] == "review":
            engine(dict(op="discard", run=state["run"], review=state["review"]))
        state.update(phase="closed", review=None)
    requirements = []
    facts = state["observations"]
    for key, (question, owner, _, age) in SOURCES.items():
        fact = facts[key]
        until = min(fact["at"] + age, state["deadline"])
        status = ("cancelled" if state["phase"] == "closed" else
                  "missing" if fact["value"] is None else "expired" if now >= until or now < fact["at"] else
                  "conflict" if fact["value"] == "conflict" else "satisfied")
        if status not in ("satisfied", "cancelled"):
            state["checks"].setdefault(key, {"id": uuid4().hex, "owner": owner, "created": now})
        else:
            state["checks"].pop(key, None)
        requirements.append(dict(id=key, question=question, owner=owner, status=status, until=until,
                                 source=fact["source"], at=fact["at"], label=LABELS[fact["value"]],
                                 version=fact["version"], digest=fingerprint([key, fact, status])))
    base = state["start"] + (60 + facts["flight"]["value"]) * 60
    severe = facts["weather"]["value"] == "severe"
    routes = [
        ("wait", "原线等候", 35, 40, 0), ("detour", "改走备用路线", 10, 58, 80),
        ("reserve", "预留备用车", 15, 48, 180),
    ]
    departures = [base + (delay + 20 * severe) * 60 for _, _, delay, _, _ in routes]
    digest = fingerprint(["hkg-v1", state["run"], state["epoch"], [r["digest"] for r in requirements],
                          [pickup > now for pickup in departures]])
    changed = state.get("digest") != digest
    if changed:
        if state.get("review") and state["phase"] == "review":
            engine(dict(op="discard", run=state["run"], review=state["review"]))
        if state["phase"] in ("review", "approved"):
            state.update(phase="invalidated", review=None)
        elif state["phase"] == "sent":
            state.update(phase="stop_requested", command=uuid4().hex)
        elif state["phase"] == "stop_requested" and state["history"][-1]["epoch"] != state["epoch"]:
            state["command"] = uuid4().hex
        state.update(digest=digest, requirements=requirements)
        evidence = [dict(id=r["id"], status=r["status"], evidenceDigest=r["digest"],
                         validUntil=iso(r["until"]), nextCheck=iso(min(now+60, r["until"]) if
                         r["status"] == "satisfied" else min(now+60, state["deadline"]))) for r in requirements]
        state["mdn"] = engine(dict(op="assess", run=state["run"], requirements=evidence))["states"]
    state["options"] = []
    if state["checks"] or state["phase"] == "closed":
        state["risk"] = "信息不足" if state["checks"] else "已结束"
        return changed
    blocked = facts["road"]["value"] == "blocked"
    state["risk"] = "高" if severe or blocked else "中"
    for (key, title, _, drive, cost), pickup in zip(routes, departures):
        state["options"].append(dict(id=key, title=title, pickup=pickup, eta=pickup+drive*60, cost=cost,
                                     feasible=pickup > now and not (key == "wait" and blocked)))
    return changed


def record(state, now, title):
    state["revision"] += 1
    state["history"].append(dict(at=now, title=title, **{key: state.get(key) for key in (
        "revision", "seat", "epoch", "phase", "risk", "requirements", "checks", "options",
        "choice", "command", "digest", "review", "receipt", "mdn")}))


def dependencies(state):
    return [{"id": r["id"], "digest": r["digest"], "until": r["until"] - state["offset"]}
            for r in state["requirements"]]


def mutate(state, cmd, now):
    op = cmd.op
    phase = state["phase"]
    if cmd.revision != state["revision"] or phase == "closed":
        raise HTTPException(409, "演练状态已变化，请重新核对")
    if now >= state["deadline"] and op not in ("stopped", "takeover"):
        raise HTTPException(409, "演练已到期，请确认停止")
    if op == "takeover" and cmd.seat != state["seat"]:
        state.update(seat=cmd.seat, epoch=state["epoch"] + 1)
        return "席位接管"
    if cmd.seat != state["seat"]:
        raise HTTPException(403, "当前席位没有执行权")
    if op in CHANGES or op == "refresh":
        if op == "refresh":
            for key, fact in state["observations"].items():
                if fact["value"] not in (None, "conflict"):
                    fact.update(at=now, version=fact["version"] + 1)
            return "演练源重报有效值"
        key, value, title = CHANGES[op]
        fact = state["observations"][key]
        source = "现场核实" if op in ("verify", "blocked") else SOURCES[key][2]
        fact.update(value=value, at=now, source=source, version=fact["version"] + 1)
        return title
    if op == "advance":
        state["offset"] += 360
        return "推进 6 分钟"
    if op == "stage" and phase in ("monitor", "invalidated", "stopped"):
        choice = next((o for o in state["options"] if o["id"] == cmd.choice and o["feasible"]), None)
        if choice:
            review = engine(dict(op="stage", run=state["run"], choice=choice["id"],
                                 digest=fingerprint([state["digest"], choice, cmd.revision]),
                                 dependencies=dependencies(state), pickup=iso(choice["pickup"])))
            state.update(phase="review", review=review, choice=choice, command=None, receipt=None)
            return "提交审阅 · " + choice["title"]
    if op == "approve" and phase == "review" and cmd.snapshot == state["review"]["snapshot"]:
        state["receipt"] = engine(dict(op="approve", run=state["run"], review=state["review"],
                                       dependencies=dependencies(state),
                                       pickup=iso(state["choice"]["pickup"])))
        state["phase"] = "approved"
        return "批准并写入演练接驳时间"
    if op == "dispatch" and phase == "approved" and cmd.snapshot == state["review"]["snapshot"]:
        state.update(command=uuid4().hex, phase="sent")
        return "演练指令待确认"
    if op == "stop" and phase == "sent" and cmd.command == state["command"]:
        state.update(phase="stop_requested", command=uuid4().hex)
        return "请求停止"
    if op in ("ack", "stopped") and cmd.command and cmd.command == state["command"]:
        if phase == "sent" and op == "ack":
            state["phase"] = "completed"
            return "模拟现场完成"
        if phase == "stop_requested" and op == "stopped":
            state["phase"] = "stopped"
            return "模拟现场确认停止"
    if op == "finish" and phase not in ("sent", "stop_requested"):
        if phase == "review":
            engine(dict(op="discard", run=state["run"], review=state["review"]))
        state.update(phase="closed", review=None)
        return "结束关注"
    raise HTTPException(409, "缺少有效证据、审阅快照或匹配的指令版本")


def register_storm(app, store, identity, pilot):
    if pilot or is_postgres(store.path) or not os.getenv("TOC_STORM_ENGINE") or not os.getenv("TOC_STORM_DB"):
        return
    path = store.path + ".storm"
    with connect(path, write=True) as conn:
        conn.execute("CREATE TABLE IF NOT EXISTS storm_runs(id TEXT PRIMARY KEY, data TEXT NOT NULL)")

    def authorize(user):
        if user["role"] != "dispatcher":
            raise HTTPException(403, "仅演练指挥席可操作")

    def save(conn, state):
        conn.execute("INSERT INTO storm_runs VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
                     (state["run"], dump(state)))

    def reconcile(run, cmd=None):
        rejected = False
        with connect(path, write=True) as conn:
            row = conn.execute("SELECT data FROM storm_runs WHERE id=?", (run,)).fetchone()
            if not row:
                raise HTTPException(404, "演练不存在")
            state = json.loads(row["data"])
            now = int(time.time()) + state["offset"]
            if state["phase"] != "closed" and assess(state, now):
                record(state, now, "证据失效 · 重新评估")
                save(conn, state)
                rejected = cmd is not None
            elif cmd:
                title = mutate(state, cmd, now)
                assess(state, int(time.time()) + state["offset"])
                record(state, int(time.time()) + state["offset"], title)
                save(conn, state)
        if rejected:
            raise HTTPException(409, "证据刚刚失效，请刷新后重新评估")
        return state

    def scan():
        with connect(path) as conn:
            runs = conn.execute("SELECT id FROM storm_runs WHERE json_extract(data,'$.phase') <> 'closed'").fetchall()
        for row in runs:
            try:
                reconcile(row["id"])
            except HTTPException as error:
                logging.getLogger(__name__).warning("Storm assessment deferred (%s)", error.status_code)

    app.state.storm_scan = scan
    app.state.storm_enabled = True

    @app.post("/api/drills/storm")
    def start(user=Depends(identity)):
        authorize(user)
        now = int(time.time())
        state = initial(now)
        assess(state, now)
        record(state, now, "演练开始 · 路口断流")
        with connect(path, write=True) as conn:
            save(conn, state)
        return state

    @app.post("/api/drills/storm/{run}")
    def step(run: str, cmd: Command | None = None, user=Depends(identity)):
        authorize(user)
        return reconcile(run, cmd)


@asynccontextmanager
async def storm_monitor(app):
    async def watch():
        while True:
            await asyncio.to_thread(app.state.storm_scan)
            await asyncio.sleep(5)

    task = asyncio.create_task(watch()) if hasattr(app.state, "storm_scan") else None
    try:
        yield
    finally:
        if task:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task
