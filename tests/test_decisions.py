import json
from io import BytesIO
from uuid import uuid4

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from pydantic import ValidationError

from toc_web import advisory, decisions
from toc_web.command import ORIGIN


def plan():
    return {'taskId':'private-task','revision':11,'driverId':'private-actor','questions':['location-sensitive'],
            'release':'r','expectedMinutes':31,'margin':7,'options':[
              {'code':'A','spare':4,'extra':0,'snapshot':'1'*64},
              {'code':'B','spare':-6,'extra':10,'snapshot':'2'*64}]}


def test_narrow_model_payload_and_no_tools(monkeypatch):
    monkeypatch.setenv('TOC_SYNTHETIC_ADVISORY','1')
    monkeypatch.setenv('TOC_MODEL_KEY','local')
    class Opener:
        def open(self,req,timeout):
            data=json.loads(req.data)
            assert set(data)=={'messages','max_tokens','response_format','model','stream'}
            metrics=json.loads(data['messages'][1]['content'])
            assert metrics==dict(travel=31,margin=7,unverified=1,choices={
                'A':dict(extra=0,spare=4),'B':dict(extra=10,spare=-6)})
            reply=json.dumps(dict(pick='B',reason='bad',risk='test'))
            return BytesIO(json.dumps({'choices':[{'message':{'content':reply}}]}).encode())
    monkeypatch.setattr(advisory,'build_opener',lambda *_:Opener())
    with pytest.raises(ValueError,match='Infeasible'):
        advisory.analyze(plan())
    with pytest.raises(ValueError):
        advisory.summary({**plan(),'margin':'private-actor'})
    with pytest.raises(ValidationError):
        advisory.Suggestion(pick='A',reason='x',risk='y',execute=True)


def test_original_session_readback_and_integrity(monkeypatch):
    session=str(uuid4())
    for key,value in dict(TOC_MACH_SESSION=session,TOC_REPLAY_READER='local',
                          TOC_EXERCISE_RELEASE='r',EIGOS_DEV_TOKEN='test').items():
        monkeypatch.setenv(key,value)
    record={'plan':plan(),'advice':None}
    event={'event_type':'agent.custom_tool_result','id':'answer','session_id':session,
           'payload':{'source_event_id':'question','content':{'tool':'toc.synthetic_comparison',
                      'record':record,'signature':decisions.sign(record)}}}
    read=lambda *_:[event]
    assert decisions.agent_record(read,event_id='question')['agentEvent']=='answer'
    with pytest.raises(HTTPException):
        decisions.agent_record(read,event_id='wrong')
    record['plan']['revision']=12
    with pytest.raises(HTTPException):
        decisions.agent_record(read,event_id='question')


def test_analysis_is_advisory_and_wrong_actor_cannot_report(monkeypatch):
    app=FastAPI()
    ops=[]
    def invoke(op,**kwargs):
        ops.append(op)
        return plan()
    monkeypatch.setattr(decisions,'adapter',invoke)
    monkeypatch.setattr(decisions.advisory,'analyze',lambda _:dict(pick='A'))
    monkeypatch.setattr(decisions,'agent_record',lambda read,**kwargs:dict(plan=plan(),advice={'pick':'A'}))
    decisions.register(app,None,lambda _:({'driverId':'driver-02','revision':11},))
    client=TestClient(app)
    headers={'Origin':ORIGIN,'X-Toc-Drill':'synthetic'}
    body={'revision':11,'readyIn':10,'deadlineIn':52,'buffer':10,'model':True}
    assert client.post('/api/decisions/compare',json=body).status_code==403
    assert client.post('/api/decisions/compare',headers=headers,json=body).status_code==200
    assert client.post('/api/decisions/compare',headers=headers,json={**body,'prompt':'x'}).status_code==422
    choice=dict(revision=11,selection='A',snapshot='0'*64,reason='test',evidenceId=str(uuid4()))
    assert client.post('/api/decisions/approve',headers=headers,json=choice).status_code==409
    report=dict(revision=11,decision='3'*64,decisionRevision=1,actual=38)
    assert client.post('/api/decisions/report/driver-01',headers=headers,json=report).status_code==409
    assert ops==['prepare']


def test_feedback_and_review_use_different_inputs(monkeypatch):
    app=FastAPI()
    calls=[]
    def adapter(op,**data):
        calls.append((op,data))
        return {'state':'ready_for_review' if op=='report' else 'verified'}
    monkeypatch.setattr(decisions,'adapter',adapter)
    decisions.register(app,None,lambda _:({'driverId':'driver-02','revision':11},))
    client=TestClient(app)
    headers={'Origin':ORIGIN,'X-Toc-Drill':'synthetic'}
    report=dict(revision=11,decision='3'*64,decisionRevision=1,actual=38)
    path='/api/decisions/report/driver-02'
    assert client.post(path,headers=headers,json={**report,'actor':'driver-01'}).status_code==422
    assert client.post(path,headers=headers,json={**report,'revision':9}).status_code==409
    assert client.post(path,headers=headers,json=report).json()['state']=='ready_for_review'
    assert calls[0][1]['actor']=='driver-02'
    assert client.post('/api/decisions/verify',headers=headers,json=report).status_code==422
    review={**report,'decisionRevision':2,'observationRevision':1,'lesson':'需要预留缓冲','assessment':'refuted'}
    assert client.post('/api/decisions/verify',headers=headers,json=review).json()['state']=='verified'
    assert [item[0] for item in calls]==['report','verify']
