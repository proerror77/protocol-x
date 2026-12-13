"""Read the published process contracts and constrain the isolated desk to their candidates."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from uuid import UUID
import os
import json
from pathlib import Path

from fastapi import HTTPException

from .command import TASK, EVENT, ref, require

SUBJECT = ref('TransferLeg', TASK)
DISPATCH = 'TransferLegDispatchStateLog'
HANDOFF = 'TransferLegHandoffStateLog'
REVIEW = 'RouteImpactReviewStateLog'
SUPPORTED = {'RequestHandoff','WithdrawHandoff','ReleaseToDriver','AcceptTransfer',
             'ApproveShuttleRoute','RejectShuttleRoute'}


def eligible(items):
    # A candidate is not an authorization. Missing values must be bound by the typed adapter.
    return [i['action'] for i in items if i['action'] in SUPPORTED and i['status'] in ('ready','needs_input')]


def operation(read, gateway, name, **inputs):
    data = read(gateway+'/ontology/services/'+name, os.environ['EIGOS_DEV_TOKEN'],
                dict(_ontology='TocOperations', **inputs))
    if isinstance(data,dict) and data.get('release',os.environ['TOC_EXERCISE_RELEASE'])!=os.environ['TOC_EXERCISE_RELEASE']:
        raise ValueError('Unexpected process release')
    return data


def candidates(read, gateway, subject):
    result = operation(read,gateway,'machinery_next_actions',object=subject)
    require(result['object']==subject,'流程对象已变化')
    return result['items']


def require_action(read, gateway, subject, action, body):
    items = candidates(read,gateway,subject)
    require(any(item['action']==action and action in eligible([item])
                and all(body.get(k) is not None for k in item['missing'])
                and all(body.get(k)==v for k,v in item['input'].items()) for item in items),
            '当前流程不允许此操作，请同步后重试')


def session_evidence(read,release,subscription):
    if not subscription:
        return None
    try:
        session=str(UUID(os.environ['TOC_MACH_SESSION']))
        events=read('http://127.0.0.1:18798/api/sessions/'+session+'/events',os.environ['TOC_REPLAY_READER'])
        matched=[]
        for event in events:
            payload=event.get('payload') or {}
            if (event['session_id']==session and event['event_type']=='foundry.machinery_replanned'
                    and payload.get('release')==release and payload.get('object')==SUBJECT
                    and payload.get('subscription')==subscription['id']):
                matched.append(event)
        latest=max(matched,key=lambda item:item['seq'],default=None)
        return dict(session=session,received=len(matched),last=latest['created_at'] if latest else None,
                    through=latest['payload']['commits']['through'] if latest else None)
    except (ValueError,KeyError,TypeError,AttributeError,OSError):
        return None


def heartbeat(release, watch):
    try:
        data=json.loads(Path(os.environ['TOC_MACH_STATUS']).read_text())
        age=(datetime.now(timezone.utc)-datetime.fromisoformat(data['checkedAt'])).total_seconds()
        if (watch and data['subscription']==watch['id'] and data['release']==release
                and data['session']==os.environ['TOC_MACH_SESSION']):
            return dict(online=0<=age<15,checkedAt=data['checkedAt'],deliveries=data['deliveries'])
    except (KeyError,OSError,ValueError,TypeError):
        pass
    return dict(online=False,deliveries={})


def register(app,query,read,gateway):
    def op(name,**args):
        return operation(read,gateway,name,**args)

    def task():
        row,=query('TransferLeg',where={'eventId':EVENT,'id':TASK})
        return row

    def inspect_process(kind,subject,model,window):
        status=op('process_status',type=kind,object=subject)
        analysis=op('machinery_analysis',type=kind,object=subject,**window)
        case=next((x for x in analysis['cases'] if x['object']==subject),None)
        if case and case['current']!=status['state']:
            raise ValueError('Inconsistent snapshot')
        states=model['reference']['states']
        selected=next((x for x in states if x['name']==status['state']),{})
        history=[{k:event[k] for k in ('from','to','recordedAt','action')} for event in
                 (case['timeline'] if case else []) if not event.get('prior')]
        return dict(kind=kind,state=status['state'],elapsed=status['recordedDurationSeconds'],
                    recorded=status['recordedAt'],limit=selected.get('dwellSeconds'),
                    conformance=case['conformance'] if case else 'unknown',history=history[-12:])

    @app.get('/api/machinery')
    def dashboard():
        try:
            release=os.environ['TOC_EXERCISE_RELEASE']
            require(read(gateway+'/health')['ontologyRelease']==release)
            row=task()
            models={m['type']:m for m in op('machinery_processes')['items']}
            now=datetime.now(timezone.utc)
            window={'from':(now-timedelta(days=7)).isoformat(),'to':now.isoformat()}
            board=read(gateway+'/ontology/functions', os.environ['EIGOS_DEV_TOKEN'],
                       dict(ontology='TocOperations',function='ReadShuttleRouteBoard',input=dict(transfer=SUBJECT)))
            require(board['revision']==row['revision'])
            routes=board['proposals']
            subjects=[(DISPATCH,SUBJECT),(HANDOFF,SUBJECT)]
            if routes:
                subjects.append((REVIEW,ref('RouteImpact',routes[0]['id'])))
            with ThreadPoolExecutor(max_workers=5) as pool:
                processes=[pool.submit(inspect_process,k,obj,models[k],window) for k,obj in subjects]
                bindings=[pool.submit(op,'machinery_rule_bindings',type=k) for k in (DISPATCH,HANDOFF,REVIEW)]
                watches=pool.submit(op,'list_change_subscriptions')
                notes=pool.submit(op,'process_notifications')
                interests=pool.submit(op,'observation_interests')
                replan=op('machinery_replan_changes',changedObjects=[SUBJECT])
                actions=next(x['items'] for x in replan['items'] if x['object']==SUBJECT)
                details=[p.result() for p in processes]
            links=[r for r in watches.result() if r.get('conversationId')=='toc-hk-shuttle-01'
                   and r['footprint'].get('machinery',{}).get('release')==release]
            watch=next((r for r in links if r['footprint']['machinery']['object']==SUBJECT),None)
            evidence=session_evidence(read,release,watch)
            require(task()['revision']==row['revision'],'任务更新中，请刷新')
            allowed=[SUBJECT]+[ref('RouteImpact',r['id']) for r in routes]
            return dict(revision=row['revision'],release=release,catalog=list(models),processes=details,
                        actions=[{k:a[k] for k in ('action','to','status','process','missing')} for a in actions],
                        tracked=bool(watch),worker=heartbeat(release,watch),cursor=watch['position'] if watch else None,agent=evidence,
                        routeState=routes[0]['state'] if routes else None,
                        rules=[dict(name=r['name'],enabled=r['enabled'],error=bool(r['error']),scan=r['lastScan'])
                               for f in bindings for r in f.result()['items']],
                        observations=[r['status'] for r in interests.result()['items'] if r['object']==SUBJECT],
                        notifications=[dict(message=n['message'],at=n['deliveredAt']) for n in notes.result()['items']
                                       if n['object'] in allowed][:6])
        except (ValueError,TypeError,KeyError,StopIteration,AttributeError,OSError):
            raise HTTPException(503,'无法核实流程数据') from None
