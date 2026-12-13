from datetime import datetime, timezone
import json
from unittest.mock import Mock

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from toc_web import weather

AT = int(datetime(2026,12,13,17,30,tzinfo=timezone.utc).timestamp())
STAMP = '2026-12-14T01:30:00+08:00'


def sample(source):
    if source == 'temperature':
        return ('日期時間,自動氣象站,氣溫（攝氏）\n'
                '202612140130,赤鱲角,21.5\n202612140130,未知,36\n202612140130,石崗,NaN\n')
    if source == 'rain':
        return json.dumps(dict(obsTime=STAMP,hourlyRainfall=[
            dict(automaticWeatherStation='香港國際機場',value='0',unit='mm'),
            dict(automaticWeatherStation='沙田',value='1.5',unit='mm'),
            dict(automaticWeatherStation='西貢',value='N/A',unit='mm')]))
    if source == 'report':
        return json.dumps(dict(updateTime=STAMP,warningMessage=['强风提示'],icon=[77]))
    return json.dumps(dict(host=weather.TILES,radar={'past':[dict(time=AT,path='/v2/radar/eefe13bf7f87')]}))


@pytest.fixture
def feeds(monkeypatch):
    clock=Mock(return_value=AT+5)
    fetch=Mock(side_effect=sample)
    monkeypatch.delenv('TOC_RAINVIEWER',raising=False)
    monkeypatch.setattr(weather,'fetch',fetch)
    monkeypatch.setattr(weather,'time',clock)
    return clock,fetch


def test_hko_only_cached_observations_and_actual_dry_station(feeds):
    _,fetch=feeds
    app=FastAPI()
    weather.register(app)
    client=TestClient(app)
    response=client.get('/api/weather').json()
    assert response['status']=='ok'
    assert response['radar']['status']=='disabled'
    assert response['condition']=='夜间大致天晴'
    assert response['warnings']==['强风提示']
    airport,shatin=response['stations']
    assert airport['temperature']==21.5 and airport['rain']==0 and airport['observed']==AT
    assert shatin['rain']==1.5 and 'temperature' not in shatin
    assert client.get('/api/weather').json()==response
    assert fetch.call_count==3 and {c.args[0] for c in fetch.call_args_list}=={'temperature','rain','report'}


def test_partial_backoff_and_expired_observations(feeds):
    clock,fetch=feeds
    cache=weather.Weather()
    cache.read()
    fetch.side_effect=TimeoutError()
    clock.return_value=AT+130
    assert cache.read()['status']=='partial'
    count=fetch.call_count
    clock.return_value=AT+140
    assert cache.read()['retry_in']==50
    assert fetch.call_count==count
    clock.return_value=AT+1900
    assert all('temperature' not in r for r in cache.read()['stations'])
    clock.return_value=AT+6000
    stale=cache.read()
    assert stale['status']=='stale' and not stale['stations'] and not stale['warnings']
    assert weather.Weather().read()['status']=='unavailable'


def test_radar_latest_frame_and_expiration(feeds,monkeypatch):
    clock,_=feeds
    monkeypatch.setenv('TOC_RAINVIEWER','1')
    cache=weather.Weather()
    radar=cache.read()['radar']
    assert radar['url']==weather.TILES+'/v2/radar/eefe13bf7f87/256/{z}/{x}/{y}/2/1_1.png'
    assert radar['expires']==AT+1800
    clock.return_value=AT+1801
    assert cache.read()['radar']==dict(status='stale',time=AT,url=None)
    clock.return_value=AT-1
    assert not cache.read()['stations']
    assert cache.read()['radar']['url'] is None


@pytest.mark.parametrize('host,path',[
    ('https://untrusted.example','/v2/radar/1234567890'),
    (weather.TILES,'/v2/radar/../../private'),
    (weather.TILES,'/v2/radar/1234567890?token=x')])
def test_radar_rejects_changed_origin_or_path(host,path):
    with pytest.raises(ValueError):
        weather.parse('radar',json.dumps(dict(host=host,radar={'past':[dict(time=AT,path=path)]})))
