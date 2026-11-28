"""Ontology Dispatch Agent & LiveKit Operator Video discovery for Web Command Console."""
from __future__ import annotations

import json
import os
import re
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from fastapi import Depends, HTTPException
from pydantic import Field

from .bindings import candidates, event_and_definition, project_task, ref_of, task_rows
from .models import StrictModel


class AgentChatInput(StrictModel):
    prompt: str = Field(min_length=1, max_length=1200)
    selected_task_id: str | None = Field(default=None, max_length=120)


def _iso_plus_minutes(raw: str | None, minutes: int) -> str:
    hkt = timezone(timedelta(hours=8))
    base = None
    if raw:
        try:
            base = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        except ValueError:
            base = None
    if base is None:
        base = datetime.now(hkt)
    if base.tzinfo is None:
        base = base.replace(tzinfo=hkt)
    return (base + timedelta(minutes=minutes)).astimezone(hkt).strftime("%Y-%m-%dT%H:%M:%S+08:00")


def _build_ontology_snapshot(conn, event_id: str, definitions: dict, user: dict, foundry_bridge=None):
    event, definition = event_and_definition(conn, event_id, definitions)
    binding = definition["binding"]
    all_objects = conn.execute(
        "SELECT ontology_id, object_type, id, version, data FROM objects WHERE event_id=? ORDER BY object_type, id",
        (event_id,),
    ).fetchall()
    by_type: dict[str, list[dict]] = {}
    for row in all_objects:
        payload = json.loads(row["data"])
        by_type.setdefault(row["object_type"], []).append({
            "id": row["id"],
            "version": row["version"],
            "label": payload.get(binding["title"])
            or payload.get(binding["resource_label"])
            or payload.get("name")
            or row["id"],
            "status": payload.get(binding["status"])
            or payload.get(binding["resource_ready"])
            or "",
            "data": payload,
        })

    tasks = [project_task(conn, event_id, row, definition, user) for row in task_rows(conn, event_id, definition)]
    resource_type = binding["resource_type"]
    task_type = binding["task_type"]
    reserved_ids = {t["resource_ref"]["id"] for t in tasks if t.get("resource_ref")}
    resources = []
    for res in by_type.get(resource_type, []):
        ready = res["data"].get(binding["resource_ready"]) == binding["ready_value"]
        resources.append({
            "id": res["id"],
            "label": res["label"],
            "status": res["status"],
            "capacity": res["data"].get(binding["resource_capacity"]),
            "ready": ready,
            "reserved": res["id"] in reserved_ids,
            "available": ready and res["id"] not in reserved_ids,
        })

    return {
        "event_id": event_id,
        "event_title": event["title"],
        "ontology_id": definition["ontology_id"],
        "schema_version": definition.get("schema_version", "1.0"),
        "binding_version": definition.get("binding_version", "1.0"),
        "task_type": task_type,
        "resource_type": resource_type,
        "foundry": {
            "connected": foundry_bridge is not None,
            "gateway_url": foundry_bridge.settings.gateway_url if foundry_bridge else None,
            "ontology_id": foundry_bridge.settings.ontology_id if foundry_bridge else "TocOperations",
            "mode": foundry_bridge.settings.mode if foundry_bridge else "local_ontology",
        },
        "object_counts": {k: len(v) for k, v in by_type.items()},
        "resources": resources,
        "tasks": tasks,
    }


def _plan_from_prompt(conn, event_id: str, definitions: dict, user: dict, body: AgentChatInput, foundry_bridge=None):
    snapshot = _build_ontology_snapshot(conn, event_id, definitions, user, foundry_bridge)
    _, definition = event_and_definition(conn, event_id, definitions)
    rows = task_rows(conn, event_id, definition)
    rows_by_id = {row["id"]: row for row in rows}
    tasks = snapshot["tasks"]
    prompt = body.prompt.strip()
    lower = prompt.lower()

    # Locate target task if user mentioned one or selected one in UI
    target = None
    if body.selected_task_id:
        target = next((t for t in tasks if t["ref"]["id"] == body.selected_task_id), None)
    if target is None:
        for task in tasks:
            if task["ref"]["id"].lower() in lower or task["title"].lower() in lower:
                target = task
                break
    if target is None and any(k in prompt for k in ("换车", "故障", "备用", "车辆", "资源")):
        target = next((t for t in tasks if "故障" in t["title"] or "换车" in t["title"] or "故障" in t["resource_label"]), None)
    if target is None and any(k in prompt for k in ("延后", "改时", "推迟", "时间", "航班")):
        target = next((t for t in tasks if "时间" in t["title"] or t.get("pickup_at")), None)
    if target is None and tasks:
        target = tasks[0]

    steps: list[dict] = []
    notes: list[str] = []

    want_replace = any(k in prompt for k in ("换车", "替换", "备用", "故障", "重新分配", "replace"))
    want_reschedule = any(k in prompt for k in ("改时", "延后", "推迟", "调整时间", "reschedule"))
    want_ack = any(k in prompt for k in ("接单", "确认接收", "全部确认", "签收", "ack"))
    want_progress = any(k in prompt for k in ("会合", "登车", "推进", "下一步", "节点"))
    want_plan = any(k in prompt for k in ("计划", "方案", "调度", "怎么", "建议", "优化"))

    if want_replace and target:
        row = rows_by_id.get(target["ref"]["id"])
        avail = candidates(conn, event_id, row, definition) if row is not None else []
        if avail:
            chosen = avail[0]
            steps.append({
                "id": f"step-{uuid4().hex[:8]}",
                "title": f"替换资源：{target['title']} → {chosen['label']}",
                "reason": f"基于 Ontology {snapshot['ontology_id']} 容量与可用性校验，自动匹配空闲可用资源 {chosen['label']}。",
                "action_type": "replace_resource",
                "target_ref": target["ref"],
                "expected_version": target["version"],
                "parameters": {"replacement_ref": chosen["ref"]},
            })
        else:
            notes.append(f"当前 Ontology 资源池中没有满足「{target['title']}」容量且空闲的备用资源。")

    if want_reschedule and target and target.get("pickup_at"):
        mins_match = re.search(r"(\d{1,3})\s*分钟", prompt)
        delta_min = int(mins_match.group(1)) if mins_match else 30
        new_pickup = _iso_plus_minutes(target["pickup_at"], delta_min)
        steps.append({
            "id": f"step-{uuid4().hex[:8]}",
            "title": f"调整接机时间：{target['title']}（+{delta_min} 分钟）",
            "reason": f"保留现有交接节点，将计划时间顺延至 {new_pickup}。",
            "action_type": "reschedule_pickup",
            "target_ref": target["ref"],
            "expected_version": target["version"],
            "parameters": {"pickup_at": new_pickup},
        })

    if want_ack:
        ack_targets = [t for t in tasks if any(a["id"] == "acknowledge" for a in t.get("allowed_actions", []))]
        for t in ack_targets:
            steps.append({
                "id": f"step-{uuid4().hex[:8]}",
                "title": f"确认接收任务：{t['title']}",
                "reason": f"将 Ontology 对象 {t['ref']['object_type']}/{t['ref']['id']} 从待接单推进为已接单。",
                "action_type": "acknowledge",
                "target_ref": t["ref"],
                "expected_version": t["version"],
                "parameters": {},
            })

    if want_progress and target:
        prog = next((a for a in target.get("allowed_actions", []) if a["id"] == "confirm_progress"), None)
        if prog:
            steps.append({
                "id": f"step-{uuid4().hex[:8]}",
                "title": f"{prog['label']}：{target['title']}",
                "reason": "推进当前任务现场交接节点并写入可追溯回执。",
                "action_type": "confirm_progress",
                "target_ref": target["ref"],
                "expected_version": target["version"],
                "parameters": {"progress_index": prog["progress_index"]},
            })

    # If user asked for an overall dispatch plan or summary without a specific single verb, propose actionable next steps
    if not steps and (want_plan or not (want_replace or want_reschedule or want_ack or want_progress)):
        for t in tasks:
            row = rows_by_id.get(t["ref"]["id"])
            if "故障" in (t.get("resource_label") or "") or "故障" in t["title"]:
                avail = candidates(conn, event_id, row, definition) if row is not None else []
                if avail:
                    steps.append({
                        "id": f"step-{uuid4().hex[:8]}",
                        "title": f"故障换车：{t['title']} → {avail[0]['label']}",
                        "reason": f"检测到当前资源「{t['resource_label']}」异常，Ontology 匹配到空闲备用资源「{avail[0]['label']}」。",
                        "action_type": "replace_resource",
                        "target_ref": t["ref"],
                        "expected_version": t["version"],
                        "parameters": {"replacement_ref": avail[0]["ref"]},
                    })
            if any(a["id"] == "acknowledge" for a in t.get("allowed_actions", [])):
                steps.append({
                    "id": f"step-{uuid4().hex[:8]}",
                    "title": f"确认接单：{t['title']}",
                    "reason": f"任务尚未确认接收（当前资源：{t['resource_label'] or '未分配'}）。",
                    "action_type": "acknowledge",
                    "target_ref": t["ref"],
                    "expected_version": t["version"],
                    "parameters": {},
                })

    avail_res = [r["label"] for r in snapshot["resources"] if r["available"]]
    summary_lines = [
        f"已检索 Ontology `{snapshot['ontology_id']}`（{snapshot['event_title']}）：当前 {len(tasks)} 个活跃任务，{len(avail_res)} 个空闲可用资源"
        + (f"（{'、'.join(avail_res[:4])}）" if avail_res else "") + "。",
    ]
    if steps:
        summary_lines.append(f"已生成 {len(steps)} 步可执行调度计划（每步均带乐观锁版本号，确认后直接写入 Ontology 并生成审计回执）。")
    else:
        summary_lines.append("当前任务均已处于稳定推进状态，暂无需自动生成的变更步骤。")
    if notes:
        summary_lines.extend(notes)

    return {
        "reply": "\n".join(summary_lines),
        "ontology": {
            "ontology_id": snapshot["ontology_id"],
            "foundry_mode": snapshot["foundry"]["mode"],
            "foundry_connected": snapshot["foundry"]["connected"],
            "object_counts": snapshot["object_counts"],
            "available_resources": avail_res,
        },
        "plan": steps,
    }


def register_agent_console(app, identity, store, definitions, settings, foundry_bridge=None):
    @app.get("/api/events/{event_id}/ontology/overview")
    def ontology_overview(event_id: str, user=Depends(identity)):
        with store.connect() as conn:
            return _build_ontology_snapshot(conn, event_id, definitions, user, foundry_bridge)

    @app.post("/api/events/{event_id}/agent/chat")
    def agent_chat(event_id: str, body: AgentChatInput, user=Depends(identity)):
        if user["role"] != "dispatcher":
            raise HTTPException(403, "只有指挥员可以与调度中台 Agent 对话并生成调度计划")
        with store.connect() as conn:
            return _plan_from_prompt(conn, event_id, definitions, user, body, foundry_bridge)

    @app.get("/api/events/{event_id}/livekit/video-channels")
    def livekit_video_channels(event_id: str, user=Depends(identity)):
        media = settings.media
        video_enabled = bool(settings.video_enabled and media is not None and media.event_id == event_id)
        channels = []
        if video_enabled:
            channels.append({
                "id": "pilot-video",
                "name": "现场主视频频道（Android Operator 回传）",
                "room": f"{media.room}-video",
                "join_path": f"/api/events/{event_id}/video/join",
                "livekit_url": media.client_url,
            })
        if getattr(app.state, "field", None) and app.state.field.enabled:
            with store.connect() as conn:
                rows = conn.execute(
                    "SELECT id, name FROM field_channels WHERE event_id=? AND kind='group' ORDER BY name",
                    (event_id,),
                ).fetchall()
            for row in rows:
                channels.append({
                    "id": row["id"],
                    "name": f"工作频道 · {row['name']}（现场相机回传）",
                    "room": f"px-{row['id']}-video",
                    "join_path": f"/api/field/events/{event_id}/channels/{row['id']}/video/join",
                    "livekit_url": media.client_url if media else "wss://47.238.64.250:9443/rtc",
                })
        return {
            "enabled": video_enabled,
            "default_rtc_url": (media.client_url if media else os.getenv("OPS_LIVEKIT_PUBLIC_URL", "wss://47.238.64.250:9443/rtc")),
            "channels": channels,
        }
