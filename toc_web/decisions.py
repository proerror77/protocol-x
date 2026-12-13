"""Bounded synthetic Scenario and DecisionLoop entry points. No general Action or prompt input."""
from hashlib import sha256
import hmac
import json
import os
from pathlib import Path
import subprocess
from threading import Lock
from typing import Literal
from uuid import UUID, uuid4

from fastapi import HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from . import managed
from .command import DESK, ORIGIN, TASK, lock, require

analysis_lock=Lock()
ENABLED=os.environ.get('TOC_DECISION_DESK')=='1'


class Input(BaseModel):
    model_config=ConfigDict(extra='forbid',strict=True,str_strip_whitespace=True)
    revision: int=Field(gt=0)


class Compare(Input):
    readyIn: int=Field(ge=5,le=120)
    deadlineIn: int=Field(ge=10,le=240)
    buffer: int=Field(ge=1,le=30)
    model: bool=False


class Choice(Input):
    evidenceId: str=Field(pattern=r'^[a-f0-9-]{36}$')
    selection: Literal['A','B']
    snapshot: str=Field(pattern=r'^[a-f0-9]{64}$')
    reason: str=Field(min_length=2,max_length=300)


class Report(Input):
    decision: str=Field(pattern=r'^[a-f0-9]{64}$')
    decisionRevision: int=Field(gt=0)
    actual: int=Field(ge=1,le=720)


class Verification(Report):
    observationRevision: int=Field(gt=0)
    assessment: Literal['supported','refuted','insufficient']
    lesson: str=Field(min_length=2,max_length=300)


def adapter(operation,**fields):
    env={k:os.environ[k] for k in ('PATH','HOME','DATABASE_URL','EIGOS_PG_SCHEMA','EIGOS_SOLUTION_MANIFEST',
                                  'TOC_MACHINERY','TOC_EXERCISE_RELEASE','TOC_HANDOFF_DRILL','TOC_ROUTE_REVIEW')}
    if os.environ.get('TOC_LAYER_PIPELINE')=='1':
        env['TOC_LAYER_PIPELINE']='1'
    script=Path(os.environ['TOC_HOME'])/'foundry/workshop/decision-desk.mjs'
    try:
        result=subprocess.run(['node','--import','tsx',str(script)],cwd=os.environ['ENGINE'],env=env,
            input=json.dumps(dict(op=operation,**fields)),capture_output=True,text=True,timeout=50)
    except (OSError,subprocess.TimeoutExpired):
        raise HTTPException(503,'运行未确认，请重新读取原任务') from None
    for line in reversed(result.stdout.splitlines()):
        if line.startswith('TOC_ERROR '):
            raise HTTPException(409,line[10:])
        if result.returncode==0 and line.startswith('TOC_RESULT '):
            return json.loads(line[11:])
    raise HTTPException(503,'无法核实 Foundry 结果，请刷新任务')


def sign(content):
    # The browser can only identify a recorded comparison, never substitute plan values.
    encoded=json.dumps(content,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()
    return hmac.new(os.environ['EIGOS_DEV_TOKEN'].encode(),b'toc-scenario-v1\0'+encoded,sha256).hexdigest()


def agent_record(read, *, record=None, event_id=None):
    session=str(UUID(os.environ['TOC_MACH_SESSION']))
    url='http://127.0.0.1:18798/api/sessions/'+session+'/events'
    token=os.environ['TOC_REPLAY_READER']
    if record is not None:
        result=read(url,token,{'events':[{'type':'user.custom_tool_result','payload':{
            'tool':'toc.synthetic_comparison','record':record,'signature':sign(record)}}]})
        event_id=result[0]['id']
    for event in read(url,token):
        if event['session_id']!=session or event['event_type']!='agent.custom_tool_result':
            continue
        item=event['payload']
        if item.get('source_event_id')!=event_id:
            continue
        evidence=item['content']
        require(evidence.get('tool')=='toc.synthetic_comparison')
        data=evidence['record']
        require(hmac.compare_digest(sign(data),evidence['signature']),'方案证据校验失败')
        require(data['plan']['release']==os.environ['TOC_EXERCISE_RELEASE'])
        return dict(**data,evidenceId=event_id,agentEvent=event['id'])
    raise HTTPException(409,'原会话中未找到配对的方案证据')


def decision_for(query,task):
    rows=query('TransferDecision',**{'from':{'object':{'type':'TransferLeg','id':TASK},'link':'decisions'}})
    for row in rows:
        metrics=row.get('judgment',{}).get('expectedMetrics',{})
        if (row.get('state')=='pending_observation' and metrics.get('driverId')==task.get('driverId')
                and metrics.get('taskRevision')==task['revision'] and not task.get('pendingDriverId')):
            return dict(id=row['id'],decisionRevision=row['revision'],pickupAt=metrics['pickupAt'],
                        selection=metrics['selection'],expectedMinutes=metrics['expectedMinutes'])
    return None


def register(app,read,state):
    def authorize(request):
        if request.headers.get('origin')!=ORIGIN or request.headers.get('x-toc-drill')!='synthetic':
            raise HTTPException(403)

    def evidence(**kwargs):
        try:
            return agent_record(read,**kwargs)
        except (ValueError,KeyError,IndexError,TypeError,OSError):
            raise HTTPException(503,'无法从原 MDN Agents 会话核实证据，未开放批准') from None

    @app.post('/api/decisions/compare')
    def compare(body:Compare,request:Request):
        authorize(request)
        require(body.deadlineIn>body.readyIn,'到达时限须晚于集合时间')
        if not analysis_lock.acquire(blocking=False):
            raise HTTPException(409,'已有分析正在生成')
        try:
            plan=adapter('prepare',**body.model_dump(exclude={'model'}),nonce=str(uuid4()))
            advice=None
            if body.model:
                try:
                    advice=managed.analyze(plan)
                except (ValueError,KeyError,IndexError,TypeError,OSError,subprocess.SubprocessError):
                    pass
            require(state(DESK)[0]['revision']==body.revision,'任务已变化，丢弃旧分析')
            return evidence(record=dict(plan=plan,advice=advice,requested=body.model))
        finally:
            analysis_lock.release()

    @app.get('/api/decisions/comparison/{event_id}')
    def restore(event_id:UUID):
        return evidence(event_id=str(event_id))

    @app.post('/api/decisions/approve')
    def approve(body:Choice,request:Request):
        authorize(request)
        with lock:
            record=evidence(event_id=body.evidenceId)
            plan=record['plan']
            require(plan['revision']==body.revision and any(
                item['code']==body.selection and item['snapshot']==body.snapshot for item in plan['options']),
                '快照已变化，请重新分析')
            return adapter('approve',plan=plan,selection=body.selection,reason=body.reason,evidenceId=body.evidenceId)

    @app.post('/api/decisions/report/{actor}')
    def report(actor:str,body:Report,request:Request):
        authorize(request)
        with lock:
            task=state(actor)[0]
            require(actor==task['driverId'] and task['revision']==body.revision,'该版本未分配给当前人员')
            return adapter('report',actor=actor,**body.model_dump())

    @app.post('/api/decisions/verify')
    def verify(body:Verification,request:Request):
        authorize(request)
        with lock:
            require(state(DESK)[0]['revision']==body.revision)
            return adapter('verify',**body.model_dump())
