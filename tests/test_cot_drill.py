from datetime import datetime, timedelta, timezone

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from toc_web import cot_drill
from toc_web.command import digest, EVENT

GATEWAY = 'http://127.0.0.1:18494'
HEADERS = {'Origin': 'http://127.0.0.1:8458', 'X-Toc-Drill': 'synthetic'}


@pytest.fixture
def setup(monkeypatch):
    for key in ('TOC_MACHINERY', 'TOC_HANDOFF_DRILL', 'TOC_ROUTE_REVIEW'):
        monkeypatch.setenv(key, '1')
    monkeypatch.setenv('TOC_EXERCISE_RELEASE', 'test')
    monkeypatch.setenv('EIGOS_DEV_TOKEN', 'test')
    members = [dict(personId=person, id=EVENT+':'+person, role='driver', suspended=False,
                    callsign='HK-'+person[-2:]) for person, _, _ in cot_drill.FIXTURES.values()]
    first = digest([EVENT,'atak','synthetic-tak-01'])
    endpoints = {first:dict(id=first, membershipId=members[0]['id'], client='atak', suspended=False)}
    observations = {}
    writes = []

    def query(kind, where):
        if kind == 'EventMembership':
            assert where == {'eventId': EVENT}
            return members
        if kind == 'OperatorEndpoint':
            return [endpoints[where['id']]] if where['id'] in endpoints else []
        assert kind == 'TakObservation' and where['eventId'] == EVENT
        return [observations[where['id']]]

    def read(url, token=None, payload=None):
        if url == GATEWAY + '/health':
            return {'ontologyRelease':'test'}
        assert url == GATEWAY + '/ontology/actions'
        assert payload['ontology'] == 'TocOperations'
        data = payload['input']
        assert payload['requestId'] == 'cot-' + data['id']
        writes.append(payload['action'])
        if payload['action'] == 'BindOperatorEndpoint':
            endpoints[data['id']] = dict(id=data['id'], membershipId=data['membership']['id'],
                                         client=data['client'], suspended=False)
        else:
            assert payload['action'] == 'RecordPersonTakObservation'
            assert data['event']['id'] == EVENT
            observations[data['id']] = dict(data, personId=data['person']['id'])

    app = FastAPI()
    cot_drill.register(app, query, read, GATEWAY)
    return TestClient(app), members, endpoints, writes


def test_replay_round_trip_binds_exact_exercise_actors(setup):
    client, _, endpoints, writes = setup
    response = client.post('/api/drill-cot', headers=HEADERS)
    assert response.status_code == 200, response.text
    records = response.json()
    assert records['count'] == len(endpoints) == 3
    assert writes == ['BindOperatorEndpoint']*2 + ['RecordPersonTakObservation']*3
    for item in records['observations']:
        assert item['personId'] == cot_drill.FIXTURES[item['cotUid']][0]
        assert item['sourceSystem'] == 'synthetic'
        assert datetime.fromisoformat(item['staleAt']) - datetime.fromisoformat(item['observedAt']) == timedelta(minutes=15)
    assert client.post('/api/drill-cot', headers=HEADERS, json={}).status_code == 200
    assert writes.count('BindOperatorEndpoint') == 2
    assert cot_drill.feed() == {'state':'exercise','entities':[]}


def test_rejects_target_override_or_unpinned_release(setup,monkeypatch):
    client, _, _, writes = setup
    assert client.post('/api/drill-cot').status_code == 403
    assert client.post('/api/drill-cot',headers={**HEADERS,'Origin':'https://example.org'}).status_code == 403
    assert client.post('/api/drill-cot',headers=HEADERS,json={'cotUid':'user-supplied'}).status_code == 422
    monkeypatch.setenv('TOC_EXERCISE_RELEASE','other')
    assert client.post('/api/drill-cot',headers=HEADERS).status_code == 409
    assert not writes


@pytest.mark.parametrize('change', ['suspended','misbound','unseeded','wrong_person'])
def test_rejects_invalid_endpoint_even_if_callsign_matches(setup,change):
    client, members, endpoints, writes = setup
    ep = next(iter(endpoints.values()))
    if change == 'suspended':
        ep['suspended'] = True
    elif change == 'misbound':
        ep['membershipId'] = members[1]['id']
    elif change == 'unseeded':
        endpoints.clear()
    else:
        members[0]['personId'] = members[2]['personId']
    assert client.post('/api/drill-cot', headers=HEADERS).status_code == 409
    assert not writes


def test_drop_expired_cot(setup,monkeypatch):
    client, _, _, writes = setup
    original = cot_drill.ingest_inbound_cot
    def expired(*args):
        packet = original(*args)
        packet['data']['stale'] = (datetime.now(timezone.utc)-timedelta(seconds=1)).isoformat()
        return packet
    monkeypatch.setattr(cot_drill,'ingest_inbound_cot',expired)
    assert client.post('/api/drill-cot',headers=HEADERS).status_code == 409
    assert not writes
