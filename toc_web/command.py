"""Single-user synthetic exercise. Role tabs simulate terminals, not production authentication."""
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from threading import Lock
from typing import Literal
from uuid import UUID

from fastapi import HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

TASK = 'hk-shuttle-01'
EVENT = 'hk-exercise'
DRIVERS = ('driver-01', 'driver-02', 'driver-03')
DESK = 'desk'
REVIEW = os.environ.get('TOC_ROUTE_REVIEW') == '1' and os.environ.get('TOC_HANDOFF_DRILL') == '1'
MACHINERY = REVIEW and os.getenv('TOC_MACHINERY')=='1'
ORIGIN = 'http://127.0.0.1:8458' if REVIEW else 'http://127.0.0.1:8457'
lock = Lock()


def digest(values):
    return sha256(json.dumps(values, separators=(',', ':')).encode()).hexdigest()


def ref(kind, key):
    return {'type': kind, 'id': key}


def endpoint(person):
    key = 'browser-' + person[-2:]
    return ref('OperatorEndpoint', digest([EVENT, 'protocol_x', key]))


class Intent(BaseModel):
    model_config = ConfigDict(extra='forbid')
    action: Literal['request', 'withdraw', 'release', 'receive', 'accept', 'message']
    revision: int = Field(strict=True, gt=0)
    peer: str = Field(default='', max_length=30)
    text: str = Field(default='', max_length=600)
    nonce: UUID


def require(condition, detail='任务已变化，请刷新核实'):
    if not condition:
        raise HTTPException(409, detail)


def source_label(receipt):
    if any(receipt.get('endpointId') == endpoint(driver)['id'] for driver in DRIVERS):
        return '浏览器演练'
    return 'Protocol X 绑定端'


def action_for(actor, intent, task, people, received):
    require(task['revision'] == intent.revision and task['eventId'] == EVENT and task['id'] == TASK)
    driver = task['driverId']
    pending = task.get('pendingDriverId')
    leg = ref('TransferLeg', TASK)
    body = dict(transfer=leg, expectedRevision=intent.revision)
    name = intent.action
    if actor != DESK:
        require(actor in people, '终端身份不可用')
    if name == 'message':
        other = intent.peer if actor == DESK else actor
        require(other in people and (actor == DESK or intent.peer == DESK) and intent.text.strip(), '收件人或消息无效')
        now = datetime.now(timezone.utc).isoformat()
        key = digest([actor, other, str(intent.nonce)])
        return 'PostTransferChannelMessage', dict(id=key, event=ref('Event', EVENT),
            subjectTransferLeg=leg, channel='desk-'+other, senderActor=actor, body=intent.text.strip(),
            severity='info', sentAt=now, sourceSystem='synthetic', sourceId=key,
            occurredAt=now, recordedAt=now)
    if name in ('request', 'withdraw', 'release'):
        require(task['dispatchState'] == 'acknowledged' and driver in people)
        require(actor == (driver if name == 'release' else DESK), '当前席位无权执行')
        candidate = intent.peer
        require(candidate in people and driver != candidate)
        require(not pending if name == 'request' else pending == candidate)
        body.update(driver=ref('Person', candidate), previousDriver=ref('Person', driver),
                    driverMembership=ref('EventMembership', people[candidate]['id']))
        return {'request':'RequestHandoff','withdraw':'WithdrawHandoff','release':'ReleaseToDriver'}[name], body
    require(actor == driver and task['dispatchState'] == 'assigned')
    client = endpoint(actor)
    if name == 'receive':
        return 'RecordFieldReceipt', dict(id=digest([client,leg,task['revision']]), endpoint=client,
            transfer=leg, taskRevision=task['revision'], receivedAt=datetime.now(timezone.utc).isoformat())
    require(received, '须先确认此版本已送达')
    return 'AcceptTransfer', body


def register(app, query, read, gateway):
    def state(actor):
        if actor not in (*DRIVERS, DESK):
            raise HTTPException(403)
        require(read(gateway+'/health')['ontologyRelease'] == os.environ['TOC_EXERCISE_RELEASE'])
        tasks = query('TransferLeg', where={'eventId': EVENT})
        require(len(tasks) == 1 and tasks[0]['id'] == TASK, '演练只支持一个接驳任务')
        task = tasks[0]
        people = {m['personId']:m for m in query('EventMembership', where={'eventId':EVENT})
                  if m['personId'] in DRIVERS and m['role']=='driver' and m['suspended'] is False}
        if actor != DESK:
            require(actor in people)
            ep, = query('OperatorEndpoint', where={'id':endpoint(actor)['id']})
            require(ep['membershipId'] == people[actor]['id'] and ep['suspended'] is False
                    and ep['client']=='protocol_x', '设备已停用')
        driver = task['driverId']
        require(driver in DRIVERS)
        receipts = query('FieldReceipt', where={'transferId': TASK})
        received = any(r['taskRevision']==task['revision'] and (actor == DESK or r['endpointId']==endpoint(driver)['id'])
                       and r['status']=='received' for r in receipts)
        return task, people, received

    from . import decisions
    if MACHINERY and decisions.ENABLED:
        decisions.register(app,read,state)

    @app.get('/api/drill/{actor}')
    def inbox(actor: str):
        try:
            task, people, received = state(actor)
            filters = {'subjectTransferLegId':TASK,'eventId':EVENT}
            if actor != DESK:
                filters['channel'] = 'desk-'+actor
            messages = query('ChannelMessage', where=filters)
            if MACHINERY:
                from .machinery import candidates, eligible, SUBJECT
                task['candidates']=eligible(candidates(read,gateway,SUBJECT))
            if MACHINERY and decisions.ENABLED and actor==task['driverId']:
                task['feedback']=decisions.decision_for(query,task)
            return dict(task=task, people=people, received=received,
                        messages=sorted(messages, key=lambda m:m['sentAt']))
        except (OSError, ValueError, KeyError, TypeError):
            raise HTTPException(503, '演练数据暂不可用') from None

    @app.post('/api/drill/{actor}')
    def execute(actor: str, intent: Intent, request: Request):
        if request.headers.get('origin') != ORIGIN or request.headers.get('x-toc-drill') != 'synthetic':
            raise HTTPException(403)
        with lock:
            try:
                action, body = action_for(actor, intent, *state(actor))
                if MACHINERY and intent.action not in ('message','receive'):
                    from .machinery import require_action, SUBJECT
                    require_action(read,gateway,SUBJECT,action,body)
                key = digest([actor, str(intent.nonce)])
                read(gateway+'/ontology/actions', os.environ['EIGOS_DEV_TOKEN'],
                     dict(ontology='TocOperations', action=action, input=body, requestId=key))
                return {'requestId':key}
            except (OSError, ValueError, KeyError, TypeError):
                raise HTTPException(409, '未确认提交，请刷新核实后再操作') from None
