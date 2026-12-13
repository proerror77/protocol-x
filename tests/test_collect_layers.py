import csv
from datetime import datetime, timezone
from hashlib import sha256
import json
from unittest.mock import Mock

import pytest

from scripts import collect_layers as layers

NOW = int(datetime(2026,12,13,17,30,tzinfo=timezone.utc).timestamp())


def point(**fields):
    row=dict(id='1',revision=1,eventId='hk-exercise',cotUid='synthetic-tak-01',personId='driver-01',
             callsign='HK-01',category='position',observedAt=layers.utc(NOW-10),
             staleAt=layers.utc(NOW+890),sourceSystem='synthetic',latitude=22.4,longitude=114.1)
    return {**row,**fields}


@pytest.fixture
def collector(monkeypatch):
    monkeypatch.delenv('OPS_OPENSKY_EVENT_ID',raising=False)
    monkeypatch.setenv('TOC_DEMO_AIR','1')
    monkeypatch.setattr(layers.time,'time',lambda:NOW)
    monkeypatch.setattr(layers,'tak_data',lambda:[point(),point()])
    client=layers.Collector()
    client.weather.read=Mock(return_value={'status':'ok','time':NOW,'stations':[
        dict(callsign='天文台',observed=NOW-200,expires=NOW+1000,temperature=24)],
        'condition':'晴\n湿度','retry_in':90})
    client.grid.read=Mock(return_value={'status':'ok','issued':NOW-240,'expires':NOW+1560,
                                       'frames':[{'end':NOW+1560,'values':[0.2,None]}]})
    return client


def test_four_atomic_rows_and_no_clock_only_publish(collector,tmp_path):
    target=tmp_path/'layers.csv'
    rows=collector.collect(once=True)
    assert collector.publish(target,rows)
    assert len(target.read_text().splitlines())==5
    assert list(tmp_path.iterdir())==[target]
    with target.open(encoding='utf8') as f:
        reader=csv.DictReader(f)
        assert tuple(reader.fieldnames)==layers.COLUMNS
        records=list(reader)
    assert [r['id'] for r in records]==['weather','nowcast','sky','tak']
    assert [r['synthetic'] for r in records]==['no','no','yes','yes']
    assert all(r['status']=='fresh' and r['digest']==sha256(r['payload'].encode()).hexdigest() for r in records)
    assert len(json.loads(records[2]['payload'])['aircraft'])==4
    assert len(json.loads(records[3]['payload'])['observations'])==1
    collector.weather.read.return_value.update(time=NOW+5,retry_in=80)
    assert not collector.publish(target,collector.collect())


def test_incomplete_feeds_do_not_fake_activity(collector,monkeypatch):
    monkeypatch.setattr(layers,'tak_data',Mock(side_effect=TimeoutError()))
    collector.weather.read.side_effect=TimeoutError()
    collector.grid.read.return_value={'status':'loading','frames':[],'retry_in':3}
    collector.sky.event='hk-exercise'
    collector.sky.read=Mock(return_value={'status':'limited','aircraft':[],'retry_in':3600})
    rows=collector.collect()
    assert [r['status'] for r in rows]==['unavailable']*4
    assert rows[2]['synthetic']=='no'
    assert json.loads(rows[2]['payload'])['aircraft']==[]
    assert all(r['expiresAt']==r['observedAt'] for r in rows)


def test_no_air_without_opt_in(collector,monkeypatch):
    monkeypatch.delenv('TOC_DEMO_AIR')
    row=collector.aircraft(NOW)
    assert row['status']=='disabled'
    assert json.loads(row['payload'])['aircraft']==[]


def test_tak_ttl_and_conflicts_never_leak_or_reanimate():
    record=layers.tak_record([point()],NOW+890)
    assert record['status']=='expired'
    assert record['expiresAt']==layers.utc(NOW+890)
    assert json.loads(record['payload'])['observations']==[]
    for change in [dict(eventId='other'),dict(personId='driver-02'),dict(cotUid='unbound'),
                   dict(sourceSystem='real'),dict(latitude=float('nan')),dict(staleAt=layers.utc(NOW+1000))]:
        assert not json.loads(layers.tak_record([point(**change)],NOW)['payload'])['observations']
    collision=layers.tak_record([point(),point(latitude=22.3),point(observedAt=layers.utc(NOW-20),
                                staleAt=layers.utc(NOW+880))],NOW)
    assert not json.loads(collision['payload'])['observations']


def test_gateway_rejects_unexpected_ports(monkeypatch):
    monkeypatch.setenv('TOC_LAYER_GATEWAY_PORT','18495@other')
    with pytest.raises(ValueError):
        layers.tak_data()


def test_nowcast_awaits_refresh_only_in_once_mode(collector,monkeypatch):
    monkeypatch.setattr(layers.time,'sleep',lambda _:None)
    collector.grid.read.side_effect=[dict(status='loading',retry_in=3,frames=[]),collector.grid.read.return_value]
    assert collector.collect(once=True)[1]['status']=='fresh'
    assert collector.grid.read.call_count==2
