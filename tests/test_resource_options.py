from copy import deepcopy
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app import field_sources, traffic_eta
from app.main import create_app

AUTH = {"Authorization": "Bearer " + "d"*40}
STAFF = {"Authorization": "Bearer " + "s"*40}
BASE = "/api/events/golf-demo/"
PATH = BASE+"transfers/transfer-001/context"
OPTIONS = PATH+"/options"
INPUT = {"opsVersion":1, "revision":3}
A = dict(latitude=22.31,longitude=113.91)
B = dict(latitude=22.29,longitude=114.17)


def when(seconds):
    return (datetime.now(timezone.utc)+timedelta(seconds=seconds)).isoformat()


def row(kind, data):
    return dict(properties=data,ref=dict(type=kind,id=data["id"]),revision=3)


@pytest.fixture
def desk(tmp_path, monkeypatch):
    for k,v in dict(PILOT_DISPATCHER_TOKEN='d'*40,PILOT_STAFF_TOKEN='s'*40,
                    FOUNDRY_MODE='primary', FOUNDRY_GATEWAY_URL='http://127.0.0.1:8787',
                    FOUNDRY_TOKEN='mock',FIELD_SOURCES_ENABLED='1',TRANSFER_CONTEXT_ENABLED='1').items():
        monkeypatch.setenv('OPS_'+k,v)
    app = create_app(tmp_path/'ops.db')
    item=dict(eventId='golf-demo', transferId='transfer-001',dispatchState='assigned',passengers=2,revision=3,
              driver=dict(id='demo-staff',role='staff',callsign='D',suspended=False),
              vehicle=dict(id='car-02',callsign='Test 02',readiness='available',seats=6),
              origin=dict(A,id='origin',name='A'),destination=dict(B,id='destination',name='B'),
              hotelName=None,meetingName=None,gaps=['暂无可核实的现场定位'],position=None)
    data = SimpleNamespace(client=TestClient(app),item=item,
        cars=[dict(id='car-03',callsign='Test 03',readiness='available',seats=6,assignedTransferCount=0)],
        legs=[dict(id='transfer-001',driverId='demo-staff',eventId='golf-demo',vehicleId='car-02',dispatchState='assigned')],
        members=[dict(id='membership',eventId='golf-demo',personId='candidate',role='staff',callsign='HK01',suspended=False)],
        fix=dict(qualifiedUntil=when(600),position=dict(subject='person',source='atak',observedAt=when(-5),
                 staleAt=when(90),latitude=22.311,longitude=113.91)),posts=[])
    def post(path,payload):
        data.posts.append(path)
        if path=='/ontology/functions':
            assert payload['function']=='ReadTransferContext'
            return 200,deepcopy(item)
        assert path=='/ontology/query'
        q=payload['query']
        if q['type']=='Vehicle':
            assert q['from']=={'object':{'type':'Event','id':'golf-demo'},'link':'vehicles'}
        rows={'TransferLeg':data.legs,'Vehicle':data.cars,'EventMembership':data.members}[q['type']]
        return 200,dict(items=[row(q['type'],deepcopy(p)) for p in rows])
    monkeypatch.setattr(app.state.foundry_bridge,'_post_gateway',post)
    def fix(_store,_field,event,person):
        assert event=='golf-demo'
        if person=='candidate':
            return deepcopy(data.fix)
        return dict(qualifiedUntil=None,position=None)
    monkeypatch.setattr(field_sources,'snapshot',fix)
    return data


def options(desk,**body):
    return desk.client.post(OPTIONS,headers=AUTH,json={**INPUT,**body})


def test_review_only_qualified_person_with_accurate_fix_and_free_matching_car(desk):
    assert desk.client.get(BASE+'map-config',headers=AUTH).json()['fieldSources']
    state = desk.client.get(PATH,headers=AUTH).json()
    assert state['vehicleBusy'] is False and state['qualifiedUntil'] is None
    result=options(desk)
    assert result.status_code==200
    assert result.json()['state']=='review'
    assert result.json()['options']==[dict(personId='candidate',personLabel='HK01',vehicleId='car-03',
                                         vehicleLabel='Test 03',seats=6,distanceMeters=111,kind='alternative')]
    assert result.json()['traffic'] is None
    assert '/ontology/actions' not in desk.posts


@pytest.mark.parametrize('fault',['expired','stale','unqualified','suspended','busyPerson','busyVehicle','reserved',
                                 'unavailable','too_small','no_route','conflict','local_busy'])
def test_no_eligible_options(desk,fault):
    if fault=='expired':desk.fix['qualifiedUntil']=when(-30)
    if fault=='unqualified':desk.fix['qualifiedUntil']=None
    if fault=='stale':desk.fix['position']['staleAt']=when(-1)
    if fault=='suspended':desk.members[0]['suspended']=True
    if fault in ('busyPerson','busyVehicle'):
        desk.legs.append(dict(id='secret',eventId='private-event',dispatchState='acknowledged',
                             driverId='candidate' if fault=='busyPerson' else 'elsewhere',
                             vehicleId='car-03' if fault=='busyVehicle' else None))
    if fault=='unavailable':desk.cars[0]['readiness']='unavailable'
    if fault=='too_small':desk.cars[0]['seats']=1
    if fault=='reserved':desk.cars[0]['assignedTransferCount']=1
    if fault=='no_route':desk.item['origin']=None
    if fault=='conflict':desk.item['dispatchState']='acknowledged'
    if fault=='local_busy':desk.cars[0]['id']='car-05'
    response=options(desk)
    assert response.json()['state']=='hold' and response.json()['options']==[]
    assert 'secret' not in response.text and 'private-event' not in response.text


def test_scope_revision_and_field_response(desk):
    assert desk.client.post(OPTIONS,json=INPUT,headers=STAFF).status_code==403
    assert desk.client.post(OPTIONS,json=INPUT).status_code==401
    assert not desk.posts
    assert options(desk,revision=4).status_code==409
    assert options(desk,opsVersion=2).status_code==409
    desk.item['passengers']=0
    assert options(desk).status_code==409
    desk.item.update(nonPassenger=True,dispatchState='declined',vehicle=None)
    assert options(desk).json()['state']=='hold'


def test_evidence_bound_to_event_actor_and_ordered_endpoints(desk):
    body=traffic_eta.TrafficInput(origin=A,destination=B)
    actor={'actor':'demo-dispatcher'}
    timing=dict(etaAt=when(720),delaySeconds=300,expiresAt=when(120))
    token=traffic_eta.remember(timing,'golf-demo',actor,body)['etaEvidence']
    hold=options(desk,etaEvidence=token).json()
    assert hold['state']=='hold' and hold['traffic']==timing and not hold['options']
    assert '资格覆盖预计到达时刻' in hold['gaps'][0]
    assert any('核对会合时间与备选路线' in g for g in hold['gaps'])
    desk.fix['qualifiedUntil']=when(1800)
    valid=options(desk,etaEvidence=token).json()
    assert valid['state']=='review' and valid['traffic']==timing
    assert any('人员距离不代表接驾车程' in g for g in valid['gaps'])
    for scope,who,start,end in [('other',actor,A,B),('golf-demo',actor,B,A),('golf-demo',{'actor':'else'},A,B)]:
        with pytest.raises(HTTPException):
            traffic_eta.recall(token,scope,who,start,end)
    stale=traffic_eta.remember(dict(timing,expiresAt=when(-10)),'golf-demo',actor,body)['etaEvidence']
    assert options(desk,etaEvidence=stale).status_code==409


def test_agent_console_does_not_assign_ungoverned_replacements(desk):
    result=desk.client.post(BASE+'agent/chat',headers=AUTH,json={'prompt':'建议换车'})
    assert not result.json()['plan'] and not result.json()['ontology']['available_resources']
    assert '任务联动' in result.json()['reply']


@pytest.mark.parametrize('field',['qualifiedUntil','staleAt'])
def test_alternative_expiry_caps_review_lifetime(desk,field):
    due=when(15)
    if field=='qualifiedUntil':
        desk.fix[field]=due
    else:
        desk.fix['position'][field]=due
    assert options(desk).json()['expiresAt']==due
