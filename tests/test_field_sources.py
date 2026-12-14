"""Exercise operator opt-in and exact UID readback without contacting any provider."""
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import pytest
from fastapi import FastAPI, Header, HTTPException
from fastapi.testclient import TestClient

from app import field_sources as sources
from app.bindings import load_definitions
from app.field import Field, digest, stamp
from app.store import Store

EVENT = "golf-demo"
BASE = "/api/events/golf-demo/field-sources"
POSITION = "/api/field/events/golf-demo/position"
DESK = {"Authorization":"Bearer desk"}
DEVICE = {"Authorization":"Bearer pxd-bound"}
NOW = datetime.now(timezone.utc).replace(microsecond=0)


def iso(seconds=0):
    return (NOW+timedelta(seconds=seconds)).isoformat()


def point(**change):
    return dict(dict(latitude=22.3, longitude=114.1, accuracyMeters=9, confirmed=True,
                     observedAt=iso(-1), requestId=str(uuid4())), **change)


@pytest.fixture
def desk(tmp_path,monkeypatch):
    monkeypatch.setenv('OPS_FIELD_SOURCES_ENABLED','1')
    monkeypatch.setattr(sources,'_now',lambda:NOW)
    app=FastAPI()
    definitions=load_definitions('ontologies')
    store=Store(tmp_path/'app.db',definitions)
    field=Field(store,definitions,True)
    with store.connect(write=True) as db:
        db.execute("INSERT INTO field_people VALUES('a','one','A','staff')")
        db.execute("INSERT INTO field_channels VALUES('g',?,'team','group',?)",(EVENT,stamp()))
        db.execute("INSERT INTO field_members VALUES('g','a')")
        db.execute("INSERT INTO field_devices VALUES(?,?,?,NULL,'passkey')",(digest('pxd-bound'),'a',iso(9000)))
    def identity(authorization:str=Header(default='')):
        if authorization=='Bearer desk':
            return dict(role='dispatcher',actor='admin')
        if authorization=='Bearer shared':
            return dict(role='staff',actor='shared')
        if user:=field.authenticate(authorization):
            return user
        raise HTTPException(401)
    people=[dict(id='m-'+p,eventId=EVENT,personId=p,role='staff',callsign=p.upper(),suspended=False) for p in 'ab']
    def post(url,payload):
        assert url=='/ontology/query' and payload['ontology']=='TocOperations'
        q=payload['query']
        assert q['type']=='EventMembership'
        return 200,dict(items=[dict(properties=r,ref=dict(type='EventMembership',id=r['id'])) for r in people
                               if all(r[k]==v for k,v in q['where'].items())])
    bridge=SimpleNamespace(settings=SimpleNamespace(mode='primary',ontology_id='TocOperations',token='dev'),
                           _post_gateway=post,uses_service_auth=False)
    app.state.foundry_bridge=bridge
    transport=SimpleNamespace(settings=SimpleNamespace(event_id=EVENT,readback_host='readback',readback_port=8443,
                                                       sender_uid='self'),context=object())
    sources.register(app,SimpleNamespace(tokens=True),store,definitions,identity,field,transport)
    return SimpleNamespace(client=TestClient(app),store=store,field=field,people=people,transport=transport,
                           bridge=bridge,snapshot=lambda:sources.snapshot(store,field,EVENT,'a'))


def test_scoped_opt_in_and_expiry(desk,monkeypatch):
    req=point()
    for headers,code in [({},401),(DESK,403),({'Authorization':'Bearer shared'},403)]:
        assert desk.client.post(POSITION,json=req,headers=headers).status_code==code
    assert desk.client.post(POSITION.replace(EVENT,'conference-demo'),json=req,headers=DEVICE).status_code==403
    for changes in [dict(personId='b'),dict(confirmed=False),dict(confirmed=1),dict(observedAt=iso(1)),
                    dict(observedAt=iso(-31)),dict(observedAt='2026-01-01'),dict(latitude=0),
                    dict(longitude='114.1'),dict(accuracyMeters=101),dict(accuracyMeters=0)]:
        assert desk.client.post(POSITION,json=dict(req,**changes),headers=DEVICE).status_code==422
    desk.people[0]['suspended']=True
    assert desk.client.post(POSITION,json=req,headers=DEVICE).status_code==403
    desk.people[0]['suspended']=False
    response=desk.client.post(POSITION,json=req,headers=DEVICE)
    assert response.status_code==200,response.text
    assert response.json()['status']=='confirmed' and 'no-store' in response.headers['cache-control']
    assert datetime.fromisoformat(response.json()['staleAt'])==NOW+timedelta(seconds=119)
    assert desk.client.post(POSITION,json=req,headers=DEVICE).json()==response.json()
    assert desk.client.post(POSITION,json=dict(req,observedAt=iso()),headers=DEVICE).status_code==409
    assert desk.client.post(POSITION,json=dict(req,longitude=114.2),headers=DEVICE).status_code==409
    assert desk.client.post(POSITION,json=point(observedAt=iso(-2)),headers=DEVICE).status_code==409
    assert desk.snapshot()['position']['source']=='protocol_x'
    assert desk.client.post(POSITION,json=point(observedAt=iso(),latitude=22.35),headers=DEVICE).status_code==200
    assert desk.snapshot()['position']['latitude']==22.35
    with desk.store.connect() as db:
        assert db.execute("SELECT COUNT(*) AS n FROM field_source_fixes").fetchone()['n']==1
    monkeypatch.setattr(sources,'_now',lambda:NOW+timedelta(seconds=120))
    assert desk.snapshot()['position'] is None
    with desk.store.connect() as db:
        assert not db.execute("SELECT * FROM field_source_fixes").fetchone()


@pytest.mark.parametrize('revoke',["DELETE FROM field_members","UPDATE field_devices SET revoked_at='revoked'",
                                  "INSERT INTO field_suspensions VALUES('a','now','admin')"])
def test_revocation(desk,revoke):
    assert desk.client.post(POSITION,json=point(),headers=DEVICE).status_code==200
    with desk.store.connect(write=True) as db:
        db.execute(revoke)
    assert desk.snapshot()['position'] is None


def test_role_event_and_qualification(desk,monkeypatch):
    assert desk.client.get(BASE,headers=DEVICE).status_code==403
    member=desk.client.get(BASE,headers=DESK).json()['members'][0]
    assert member==dict(id='a',callsign='A',role='staff',qualifiedUntil=None,takUid=None,revision=0,active=True)
    url=BASE+'/qualification'
    req=dict(personId='a',confirmed=True,validUntil=iso(180),expectedRevision=0)
    for bad,status in [(dict(confirmed=False),422),(dict(validUntil=iso(-1)),422),
                       (dict(validUntil='2027-11-20'),422),(dict(validUntil=iso(367*86400)),422),
                       (dict(personId='absent'),403)]:
        assert desk.client.post(url,headers=DESK,json=dict(req,**bad)).status_code==status
    assert desk.client.post(url,headers=DEVICE,json=req).status_code==403
    r=desk.client.post(url,json=req,headers=DESK)
    assert r.status_code==200 and r.json()['role']=='staff'
    assert datetime.fromisoformat(desk.snapshot()['qualifiedUntil'])==NOW+timedelta(seconds=180)
    assert desk.client.post(url,json=dict(req,validUntil=None,expectedRevision=1),headers=DESK).status_code==200
    assert desk.snapshot()['qualifiedUntil'] is None
    with desk.store.connect() as db:
        rows=db.execute("SELECT * FROM field_source_audit").fetchall()
        assert len(rows)==2 and all(r['actor']=='admin' and r['event_id']==EVENT for r in rows)
    desk.bridge.settings.mode='shadow'
    assert desk.client.get(BASE,headers=DESK).status_code==503
    desk.bridge.settings.mode='primary'
    monkeypatch.delenv('OPS_FIELD_SOURCES_ENABLED')
    assert desk.client.get(BASE,headers=DESK).status_code==503
    assert desk.client.post(POSITION,json=point(),headers=DEVICE).status_code==503


def bind(desk,uid,person='a',version=None):
    if version is None:
        roster = desk.client.get(BASE,headers=DESK).json()['members']
        version = next(m['revision'] for m in roster if m['id']==person)
    return desk.client.post(BASE+'/atak',json=dict(confirmed=True,personId=person,uid=uid,expectedRevision=version),headers=DESK)


def pli(uid='phone-A',kind='a-f-G-U-C',how='m-g',when=0,until=90,ce=10,extra=''):
    return (f'<event uid="{uid}" type="{kind}" how="{how}" time="{iso(when)}" stale="{iso(until)}">'
            f'<point lat="22.21" lon="114.1" ce="{ce}"/>{extra}</event>').encode()


def test_binding_lock_and_trusted_readback(desk,monkeypatch):
    for uid in ['self','golf-hk-car-02','golf-hk-staff-a','replay','../x','..','mock-9']:
        assert bind(desk,uid).status_code==422
    assert bind(desk,'phone-A').status_code==200
    assert bind(desk,'phone-B').status_code==409
    assert bind(desk,'phone-A','b').status_code==409
    request=dict(personId='a')
    def refresh(**body):
        return desk.client.post(BASE+'/refresh',json=dict(request,**body),headers=DESK)
    assert refresh(latitude=22.3).status_code==422
    connection=Mock()
    https=Mock(return_value=connection)
    monkeypatch.setattr(sources.http.client,'HTTPSConnection',https)
    reply=connection.getresponse.return_value
    reply.status=200
    for bad in [pli(uid='phone-B'),pli(kind='b-m-p-s-m'),pli(how='h-e'),pli(when=5),pli(until=0),
                pli(ce=101),pli(extra='<point/>'),pli(extra='<detail><contact callsign="demo"/></detail>'),
                b'<!DOCTYPE event>'+pli(),b'plain',b'x'*16385]:
        reply.read.return_value=bad
        assert refresh().status_code==502
        assert desk.snapshot()['position'] is None
    reply.read.return_value=pli(when=-1)
    assert refresh().status_code==409
    reply.read.return_value=pli(until=300)
    result=refresh()
    assert result.status_code==200,result.text
    assert datetime.fromisoformat(result.json()['staleAt'])==NOW+timedelta(seconds=120)
    https.assert_called_with('readback',8443,context=desk.transport.context,timeout=4)
    connection.request.assert_called_with('GET','/Marti/api/cot/xml/phone-A')
    assert desk.snapshot()['position']['source']=='atak'
    assert 'latitude' not in desk.client.get(BASE,headers=DESK).text
    assert bind(desk,None).status_code==200
    assert desk.snapshot()['position'] is None
    assert refresh().status_code==409


def test_binding_changed_during_refresh(desk,monkeypatch):
    assert bind(desk,'phone-A').status_code==200
    def read(*args):
        assert bind(desk,None).status_code==200
        return NOW,NOW+timedelta(seconds=60),22.25,114.15
    monkeypatch.setattr(sources,'_read_pli',read)
    assert desk.client.post(BASE+'/refresh',headers=DESK,json=dict(personId='a')).status_code==409
    assert desk.snapshot()['position'] is None


def test_stale_form_and_aba_cannot_revoke_new_authorization(desk):
    def qualify(until, revision):
        return desk.client.post(BASE+'/qualification',headers=DESK,json=dict(
            personId='a',confirmed=True,validUntil=until,expectedRevision=revision))
    assert bind(desk,'phone-A',version=0).json()['revision']==1
    assert bind(desk,None,version=1).status_code==200
    assert bind(desk,'phone-A',version=2).status_code==200
    assert bind(desk,None,version=1).status_code==409
    assert desk.snapshot()['takUid']=='phone-A'
    assert qualify(iso(100),3).json()['revision']==4
    assert qualify(iso(500),4).json()['revision']==5
    assert qualify(None,4).status_code==409
    assert qualify(None,True).status_code==422
    assert desk.client.post(BASE+'/atak',headers=DESK,json=dict(personId='a',confirmed=True,uid=None)).status_code==422
    assert datetime.fromisoformat(desk.snapshot()['qualifiedUntil'])==NOW+timedelta(seconds=500)
    with desk.store.connect() as db:
        assert db.execute("SELECT COUNT(*) AS n FROM field_source_audit").fetchone()['n']==5


@pytest.mark.parametrize("reason",["left","suspended","local"])
def test_revocation_only_when_inactive(desk,reason):
    assert bind(desk,'phone-A').status_code==200
    def qualify(until,revision):
        return desk.client.post(BASE+'/qualification',headers=DESK,json=dict(
            personId='a',confirmed=True,validUntil=until,expectedRevision=revision))
    assert qualify(iso(90),1).status_code==200
    if reason=='left':
        desk.people.pop(0)
    elif reason=='suspended':
        desk.people[0]['suspended']=True
    else:
        with desk.store.connect(write=True) as db:
            db.execute("INSERT INTO field_suspensions VALUES('a','now','admin')")
    def members():
        return {m['id']:m for m in desk.client.get(BASE,headers=DESK).json()['members']}
    inactive=members()['a']
    assert inactive['active'] is False and inactive['revision']==2
    assert qualify(iso(100),2).status_code==403
    assert bind(desk,None,version=1).status_code==409
    assert bind(desk,None,version=2).json()['revision']==3
    assert bind(desk,'phone-A',version=3).status_code==403
    assert qualify(None,3).json()['active'] is False
    assert 'a' not in members()
    assert desk.snapshot()['takUid'] is None and desk.snapshot()['qualifiedUntil'] is None
