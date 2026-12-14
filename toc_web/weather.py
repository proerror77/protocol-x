"""Fixed-source, read-only Hong Kong observations. No task or viewport data leaves the API."""
from concurrent.futures import ThreadPoolExecutor
import csv
from datetime import datetime, timedelta, timezone
from http.client import HTTPException
import json
import os
import re
from threading import Lock
from time import time
from urllib.request import ProxyHandler, Request, build_opener

from app.travel_actions import NoRedirect

# Decimal degrees converted from https://www.hko.gov.hk/tc/cis/stn.htm .
# Skip unknown reporting sites rather than assign their measurements to a nearby station.
SITES = {
    '天文台': (22.30194,114.17417), '香港國際機場': (22.30944,113.92194),
    '長洲': (22.20111,114.02667), '清水灣': (22.26333,114.29972),
    '跑馬地': (22.27056,114.18361), '香港公園': (22.27833,114.16222),
    '啟德': (22.30972,114.21333), '啟德跑道公園': (22.305,114.21694),
    '滘西洲': (22.37028,114.3125), '京士柏': (22.31194,114.17278),
    '九龍城': (22.335,114.18472), '觀塘': (22.31861,114.22472),
    '流浮山': (22.46889,113.98361), '青衣': (22.34417,114.11),
    '昂坪': (22.25861,113.91278), '北潭涌': (22.40278,114.32306),
    '坪洲': (22.29111,114.04333), '西貢': (22.37556,114.27444),
    '沙田': (22.4025,114.21), '深水埗': (22.33583,114.13694),
    '筲箕灣': (22.28167,114.23611), '石崗': (22.43611,114.08472),
    '上水': (22.50194,114.11111), '赤柱': (22.21417,114.21861),
    '打鼓嶺': (22.52861,114.15667), '大隴': (22.48472,114.1175),
    '大美督': (22.47528,114.2375), '大帽山': (22.41056,114.12444),
    '大埔': (22.44833,114.17722), '大老山': (22.35778,114.21778),
    '山頂': (22.26417,114.155), '將軍澳': (22.31583,114.25556),
    '荃灣可觀': (22.38361,114.10778), '荃灣城門谷': (22.37556,114.12667),
    '屯門': (22.38583,113.96417), '橫瀾島': (22.18222,114.30333),
    '濕地公園': (22.46667,114.00889), '黃竹坑': (22.24778,114.17361),
    '黃大仙': (22.33944,114.20528), '元朗公園': (22.44083,114.01833),
}
HKO = 'https://data.weather.gov.hk/weatherAPI/'
URLS = {
    'temperature': HKO+'hko_data/regional-weather/latest_1min_temperature_uc.csv',
    'rain': HKO+'opendata/hourlyRainfall.php?lang=tc',
    'report': HKO+'opendata/weather.php?dataType=rhrread&lang=sc',
    'radar': 'https://api.rainviewer.com/public/weather-maps.json',
}
# Current-report codes from https://www.hko.gov.hk/en/textonly/explain/wxicon.htm
ICONS = {
    50:'天晴', 51:'部分时间有阳光', 52:'短暂时间有阳光', 53:'有阳光及几阵骤雨', 54:'短暂阳光及骤雨',
    60:'多云', 61:'阴天', 62:'微雨', 63:'有雨', 64:'大雨', 65:'雷暴',
    **{i:'夜间天晴' for i in range(70,76)}, 76:'夜间大致多云', 77:'夜间大致天晴',
    80:'有风', 81:'干燥', 82:'潮湿', 83:'有雾', 84:'薄雾', 85:'烟霞',
    90:'炎热', 91:'温暖', 92:'清凉', 93:'寒冷',
}
TILES = 'https://tilecache.rainviewer.com'
HK = timezone(timedelta(hours=8))
AGE = {'temperature':1800, 'rain':2400, 'report':5400, 'radar':1800}


def fetch(source):
    # Only the predefined feeds are requested, without credentials or redirects.
    req = Request(URLS[source], headers={'Accept':'text/csv' if source=='temperature' else 'application/json'})
    with build_opener(ProxyHandler({}), NoRedirect()).open(req, timeout=4) as response:
        raw=response.read(256001)
        if response.geturl()!=URLS[source] or len(raw)>256000:
            raise ValueError('Unexpected feed')
    return raw.decode('utf-8-sig')


def stamp(value):
    dt=datetime.fromisoformat(value)
    if dt.tzinfo is None:
        raise ValueError('A timezone is required')
    return int(dt.timestamp())


def parse(source,raw):
    if source=='temperature':
        rows=list(csv.reader(raw.splitlines()))
        if not rows or len(rows[0])!=3 or '攝氏' not in rows[0][2]:
            raise ValueError('Temperature header')
        return [(place,value,int(datetime.strptime(when,'%Y%m%d%H%M').replace(tzinfo=HK).timestamp()))
                for when,place,value in rows[1:] if place in SITES or place=='赤鱲角']
    data=json.loads(raw)
    if source=='rain':
        observed=stamp(data['obsTime'])
        return [(row['automaticWeatherStation'],row['value'],observed)
                for row in data['hourlyRainfall'] if row.get('unit')=='mm' and isinstance(row.get('automaticWeatherStation'),str)]
    if source=='report':
        observed=stamp(data['updateTime'])
        warnings=data.get('warningMessage') or []
        values=(data.get('humidity') or {}).get('data',[])
        humidity=next((r['value'] for r in values if r.get('place')=='香港天文台' and r.get('unit')=='percent'
                       and type(r.get('value')) in (int,float) and 0<=r['value']<=100),None)
        codes=data.get('icon') or []
        phrases=[ICONS[c] for c in codes if type(c) is int and c in ICONS]
        if humidity is not None:
            phrases.append(f'相对湿度 {humidity}%')
        notes=[w[:240] for w in warnings if isinstance(w,str) and w.strip()][:5] if isinstance(warnings,list) else []
        return observed,' · '.join(phrases) or None,notes
    if data['host']!=TILES:
        raise ValueError('Unexpected tile host')
    frame=max(data['radar']['past'],key=lambda f:f['time'])
    if type(frame['time']) is not int or not re.fullmatch('/v2/radar/[a-f0-9]{8,32}',frame['path']):
        raise ValueError('Unexpected frame')
    return frame['time'], TILES+frame['path']+'/256/{z}/{x}/{y}/2/1_1.png'


class Weather:
    def __init__(self):
        self.lock=Lock()
        self.feeds={}
        self.next={}
        self.failures={}

    def read(self):
        with self.lock:
            sources=[s for s in URLS if s!='radar' or os.getenv('TOC_RAINVIEWER')=='1']
            now=int(time())
            due=[s for s in sources if self.next.get(s,0)<=now]
            if due:
                with ThreadPoolExecutor(max_workers=4) as pool:
                    jobs={s:pool.submit(fetch,s) for s in due}
                    for s,job in jobs.items():
                        try:
                            parsed=parse(s,job.result())
                            if not parsed:
                                raise ValueError('Empty feed')
                            self.feeds[s]=parsed
                            self.failures[s]=0
                            self.next[s]=now+(300 if s in ('radar','report') else 120)
                        except (OSError,HTTPException,ValueError,KeyError,TypeError,AttributeError,OverflowError,csv.Error):
                            self.failures[s]=min(self.failures.get(s,0)+1,5)
                            self.next[s]=now+min(60*2**(self.failures[s]-1),900)
            return self.project(sources,int(time()))

    def project(self,sources,now):
        def fresh(s,when):
            return when<=now<when+AGE[s]
        sites={}
        valid=set()
        for source in ('temperature','rain'):
            for name,raw,when in self.feeds.get(source,[]):
                name={'赤鱲角':'香港國際機場','香港天文台':'天文台'}.get(name,name)
                if name not in SITES or not fresh(source,when) or type(raw) not in (str,int,float):
                    continue
                try:
                    value=float(raw)
                except (ValueError,OverflowError):
                    continue
                if not ((0<=value<=1000) if source=='rain' else (-50<=value<=60)):
                    continue
                valid.add(source)
                lat,lon=SITES[name]
                row=sites.setdefault(name,dict(callsign=name,latitude=lat,longitude=lon,observed=when,expires=when+AGE[source]))
                row[source]=value
                row[source+'At']=when
                row['observed']=min(when,row['observed'])
                row['expires']=min(row['expires'],when+AGE[source])
        condition=None
        warnings=[]
        if 'report' in self.feeds:
            t,summary,w=self.feeds['report']
            if fresh('report',t):
                valid.add('report')
                condition=summary
                warnings=w
        radar=dict(status='disabled' if 'radar' not in sources else 'unavailable',time=None,url=None)
        if 'radar' in sources and 'radar' in self.feeds:
            t,url=self.feeds['radar']
            if fresh('radar',t):
                valid.add('radar')
                radar.update(status='ok',time=t,url=url,expires=t+AGE['radar'])
            else:
                radar.update(status='stale',time=t)
        status='ok' if len(valid)==len(sources) and not any(self.failures.get(s) for s in sources) else 'partial'
        if not sites:
            status='stale' if any(s in self.feeds for s in ('temperature','rain')) else 'unavailable'
        return dict(status=status,time=now,stations=list(sites.values()),condition=condition,warnings=warnings,radar=radar,
                    retry_in=max(1,min(self.next[s]-now for s in sources)))


def register(app):
    app.get('/api/weather')(Weather().read)
