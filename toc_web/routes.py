"""Submit only server-recomputed OSRM candidates to the synthetic Foundry installation."""
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
import os
from typing import Literal
from uuid import UUID
from math import floor

from fastapi import HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from app.travel_actions import HongKongPoint
from .command import MACHINERY, EVENT, TASK, ORIGIN, lock, ref, require

SUMMARY = 'transferId routeDigest taskRevision provider meters seconds plannedAt validUntil reviewState reviewedAt'


def encode(route):
    return json.dumps(route, separators=(',', ':'), sort_keys=False, ensure_ascii=False)


def fingerprint(geometry):
    return sha256(geometry.encode()).hexdigest()


def evaluate(read, gateway, name, **args):
    return read(gateway+'/ontology/functions', os.environ['EIGOS_DEV_TOKEN'],
                dict(ontology='TocOperations', function=name,
                     input=dict(transfer=ref('TransferLeg',TASK), **args)))


def plan_transfer(read, gateway, revision, via):
    extra = {'via':via.model_dump()} if via else {}
    result = evaluate(read, gateway, 'PlanShuttleRoute', revision=revision, **extra)
    require(result['revision'] == revision)
    return result


class Proposal(BaseModel):
    model_config = ConfigDict(extra='forbid')
    revision: int = Field(strict=True, gt=0)
    nonce: UUID
    digest: str = Field(pattern='^[a-f0-9]{64}$')
    via: HongKongPoint | None = None


class Review(BaseModel):
    model_config = ConfigDict(extra='forbid')
    revision: int = Field(strict=True, gt=0)
    decision: Literal['approve','reject']


def register_routes(app, query, read, gateway):
    def current(request):
        if request.method == 'POST' and (request.headers.get('origin') != ORIGIN
                                         or request.headers.get('x-toc-drill') != 'synthetic'):
            raise HTTPException(403)
        require(read(gateway+'/health')['ontologyRelease'] == os.environ['TOC_EXERCISE_RELEASE'])
        task, = query('TransferLeg', where={'eventId':EVENT,'id':TASK})
        return task

    def invoke(name, data, key):
        read(gateway+'/ontology/actions', os.environ['EIGOS_DEV_TOKEN'],
             dict(ontology='TocOperations', action=name, input=data, requestId=key))

    def lookup(key):
        return evaluate(read,gateway,'ReadShuttleRoute',impact=ref('RouteImpact',key))['summary']

    @app.post('/api/route-proposals')
    def propose(body: Proposal, request: Request):
        with lock:
            try:
                task = current(request)
                require(task['revision']==body.revision and not task.get('pendingDriverId')
                        and task['dispatchState']=='acknowledged')
                key = fingerprint(encode([TASK,body.revision,str(body.nonce)]))
                prior = query('RouteImpact',where={'transferId':TASK,'id':key})
                if prior:
                    require(prior[0]['routeDigest']==body.digest,'该请求已关联其他路线')
                    return prior[0]
                result = plan_transfer(read,gateway,body.revision,body.via)
                route = next((r for r in result['routes'] if r['digest']==body.digest),None)
                require(route is not None,'路线或任务地点已变化，请重新规划')
                planned = datetime.fromisoformat(result['planned_at'])
                data = dict(id=key, transfer=ref('TransferLeg',TASK), taskRevision=task['revision'],
                            geometry=encode({k:v for k,v in route.items() if k!='digest'}), routeDigest=body.digest, provider='OSRM',
                            meters=floor(route['meters']+0.5), seconds=route['seconds'],
                            plannedAt=planned.isoformat(),validUntil=(planned+timedelta(seconds=300)).isoformat())
                invoke('ProposeShuttleRoute',data,'propose-'+key)
                return lookup(key)
            except (ValueError, KeyError, OSError, TypeError):
                raise HTTPException(409,'提交结果未确认，请刷新审阅记录') from None

    @app.get('/api/route-proposals/{key}')
    def geometry(key: str, request: Request):
        try:
            task = current(request)
            result = evaluate(read,gateway,'ReadShuttleRoute',impact=ref('RouteImpact',key))
            require(result['revision']==task['revision'] and 'route' in result)
            data=dict(route=result['route'],digest=result['summary']['routeDigest'],revision=result['revision'])
            if MACHINERY:
                from .machinery import candidates, eligible
                data['candidates']=eligible(candidates(read,gateway,ref('RouteImpact',key)))
            return data
        except (ValueError, KeyError, OSError, TypeError):
            raise HTTPException(409,'无法核实路线') from None

    @app.post('/api/route-proposals/{key}')
    def review(key: str, body: Review, request: Request):
        with lock:
            try:
                task = current(request)
                row = lookup(key)
                now = datetime.now(timezone.utc)
                require(row['revision']==body.revision and row['state']=='pending','方案已变化或失效')
                name = 'ApproveShuttleRoute' if body.decision=='approve' else 'RejectShuttleRoute'
                data = dict(transfer=ref('TransferLeg',TASK),impact=ref('RouteImpact',key),
                            taskRevision=task['revision'],expectedRevision=body.revision,reviewedAt=now.isoformat())
                if MACHINERY:
                    from .machinery import require_action
                    require_action(read,gateway,data['impact'],name,data)
                invoke(name,data,name+'-'+key)
                return lookup(key)
            except (ValueError, KeyError, OSError, TypeError):
                raise HTTPException(409,'审阅结果未确认，请重新同步') from None
