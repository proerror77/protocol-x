"""Collect isolated hk-exercise layer snapshots without consulting the Web server."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import csv
from datetime import datetime, timezone
from hashlib import sha256
from http.client import HTTPException
import io
import json
import os
from pathlib import Path
import sys
from tempfile import NamedTemporaryFile
import time
from urllib.request import ProxyHandler, Request, build_opener

if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.opensky import MAX_AGE, OpenSky
from app.travel_actions import NoRedirect
from toc_web.command import EVENT
from toc_web.cot_drill import FIXTURES, TTL
from toc_web.nowcast import Nowcast
from toc_web.weather import Weather

COLUMNS = ('id','source','observedAt','expiresAt','status','synthetic','payload','digest')
PERIOD = 20
LIMIT = 43
AIR = [(22.389,113.956,4200,50),(22.257,114.061,2600,104),
       (22.367,114.155,3200,265),(22.285,113.916,850,315)]
FAILURES = (OSError,HTTPException,ValueError,TypeError,KeyError,OverflowError,AttributeError,csv.Error)


def utc(stamp):
    return datetime.fromtimestamp(stamp,timezone.utc).isoformat().replace('+00:00','Z')


def instant(value):
    dt=datetime.fromisoformat(value)
    if dt.tzinfo is None:
        raise ValueError('Unzoned observation')
    return dt.timestamp()


def record(key,source,observed,expires,status,payload,synthetic=False):
    text=json.dumps(payload,ensure_ascii=False,sort_keys=True,separators=(',',':'),allow_nan=False)
    return dict(id=key,source=source,observedAt=utc(observed),expiresAt=utc(expires),
                status=status,synthetic='yes' if synthetic else 'no',payload=text,
                digest=sha256(text.encode()).hexdigest())


def tak_data():
    port=os.getenv('TOC_LAYER_GATEWAY_PORT','18494')
    if port not in ('18494','18495'):
        raise ValueError('Only exercise gateways allowed')
    release=os.environ['TOC_EXERCISE_RELEASE']
    token=os.environ['EIGOS_DEV_TOKEN']
    base='http://127.0.0.1:'+port
    client=build_opener(ProxyHandler({}),NoRedirect())
    def health():
        with client.open(base+'/health',timeout=4) as r:
            if not release or json.loads(r.read(65536))['ontologyRelease']!=release:
                raise ValueError('Unexpected exercise release')
    health()
    fields='eventId cotUid category callsign observedAt staleAt latitude longitude sourceSystem personId'.split()
    query=dict(type='TakObservation',where={'eventId':EVENT,'category':'position'},limit=100,
               select=fields,orderBy=[dict(property='observedAt',direction='desc')])
    req=Request(base+'/ontology/query',data=json.dumps(dict(ontology='TocOperations',query=query)).encode(),
                headers={'Content-Type':'application/json','Authorization':'Bearer '+token})
    with client.open(req,timeout=5) as r:
        items=json.loads(r.read(1000000))['items']
    health()
    return [dict(id=i['ref']['id'],revision=i['revision'],
                 **{k:i['properties'].get(k) for k in fields}) for i in items[:100]]


def tak_record(items,now):
    latest={}
    rejected=False
    for item in items:
        try:
            uid=item['cotUid']
            if (item['eventId']!=EVENT or item['category']!='position' or item['sourceSystem']!='synthetic'
                    or uid not in FIXTURES or item['personId']!=FIXTURES[uid][0]):
                rejected=True
                continue
            seen=instant(item['observedAt'])
            until=instant(item['staleAt'])
            x,y=item['longitude'],item['latitude']
            if (not 0<until-seen<=TTL*60 or seen>now or type(x) not in (int,float)
                    or type(y) not in (int,float) or not (113.8<=x<=114.5 and 22.1<=y<=22.6)
                    or not isinstance(item['callsign'],str) or not 0<len(item['callsign'])<=60):
                rejected=True
                continue
            prior=latest.get(uid)
            if prior and prior[0]>seen:
                continue
            if prior and prior[0]==seen:
                if not prior[2] or (x,y,until)!=(prior[2]['longitude'],prior[2]['latitude'],prior[1]):
                    rejected=True
                    latest[uid]=(seen,until,None)
                continue
            latest[uid]=(seen,until,item)
        except FAILURES:
            rejected=True
    fresh=[(at,end,row) for at,end,row in latest.values() if row and end>now]
    valid=fresh or [(at,end,row) for at,end,row in latest.values() if row]
    observed=max((t[0] for t in valid),default=now)
    expires=max((t[1] for t in valid),default=now)
    if fresh:
        status='degraded' if rejected or len(fresh)<len(latest) else 'fresh'
    else:
        status='expired' if valid else 'unavailable'
    return record('tak','Foundry',observed,expires,status,{'observations':[t[2] for t in fresh]},True)


class Collector:
    def __init__(self):
        self.weather=Weather()
        self.grid=Nowcast()
        self.sky=OpenSky()
        self.demo=None
        self.previous=None

    def aircraft(self,now):
        if self.sky.event or os.environ.get('TOC_DEMO_AIR')!='1':
            result=self.sky.read(EVENT)
            if result['status']!='ok':
                state='disabled' if result['status']=='disabled' else 'unavailable'
                return record('sky','OpenSky',now,now,state,result)
            at=int(result['snapshot'])
            usable=at<=now<at+MAX_AGE
            aircraft=[p for p in result['aircraft'] if p['observed']<=now<p['expires']] if usable else []
            status='fresh' if usable and (aircraft or not result['aircraft']) else 'expired'
            return record('sky','OpenSky',min(at,now),at+MAX_AGE if at<=now else now,status,
                          {**result,'aircraft':aircraft,'status':'stale' if status=='expired' else 'ok'})
        if self.demo is None or now-self.demo>=180 or self.demo>now:
            self.demo=now
        at=self.demo
        entries=[dict(uid=f'training-{i}',callsign=f'演练 {i:02d}',synthetic=True,
                      latitude=lat,longitude=lon,heading=heading,geometric_altitude=meters,
                      ground=False,observed=at,expires=at+210)
                 for i,(lat,lon,meters,heading) in enumerate(AIR,1)]
        return record('sky','synthetic',at,at+210,'fresh',
                      dict(status='synthetic',snapshot=at,retry_in=180,aircraft=entries),True)

    def collect(self,once=False):
        # Nowcast.read starts a background refresh. A one-shot run must wait for it.
        grid=self.grid.read()
        with ThreadPoolExecutor(max_workers=3) as pool:
            weather=pool.submit(self.weather.read)
            points=pool.submit(tak_data)
            sky=pool.submit(self.aircraft,int(time.time()))
            deadline=time.monotonic()+LIMIT
            while once and grid['status']=='loading' and time.monotonic()<deadline:
                time.sleep(.2)
                grid=self.grid.read()
        now=int(time.time())
        rows=[]
        try:
            w=weather.result()
            sites=[s for s in w['stations'] if s['observed']<=now<s['expires']]
            w['stations']=sites
            state={'ok':'fresh','partial':'degraded','stale':'expired'}.get(w['status'],'unavailable')
            if not sites and state in ('fresh','degraded'):
                state='expired'
                w['status']='stale'
            rows.append(record('weather','HKO',max((s['observed'] for s in sites),default=now),
                               max((s['expires'] for s in sites),default=now),state,w))
        except FAILURES:
            rows.append(record('weather','HKO',now,now,'unavailable',
                               dict(status='unavailable',stations=[],warnings=[],condition=None,
                                    radar=dict(status='unavailable',url=None,time=None),time=now,retry_in=60)))
        issued=grid.get('issued',now)
        end=grid.get('expires',now)
        if grid['status'] in ('ok','cached') and issued<=now<end:
            state='fresh' if grid['status']=='ok' else 'degraded'
        else:
            state='expired' if grid['status']=='stale' or end<now else 'unavailable'
            grid=dict(status='stale' if state=='expired' else 'unavailable',frames=[],retry_in=grid['retry_in'])
        rows.append(record('nowcast','HKO',issued,end,state,grid))
        try:
            rows.append(sky.result())
        except FAILURES:
            rows.append(record('sky','OpenSky',now,now,'unavailable',dict(status='unavailable',aircraft=[])))
        try:
            rows.append(tak_record(points.result(),now))
        except FAILURES:
            rows.append(record('tak','Foundry',now,now,'unavailable',dict(observations=[]),True))
        return rows

    def publish(self,path,rows):
        # Ignore polling clocks when deciding if the underlying observations changed.
        def signature(row):
            payload=json.loads(row['payload'])
            payload.pop('retry_in',None)
            payload.pop('time',None)
            return row['status'],row['source'],row['synthetic'],payload
        current=[signature(r) for r in rows]
        if self.previous==current and path.is_file():
            return False
        buf=io.StringIO()
        writer=csv.DictWriter(buf,fieldnames=COLUMNS,lineterminator='\n')
        writer.writeheader()
        writer.writerows(rows)
        content=buf.getvalue().encode('utf-8')
        path.parent.mkdir(parents=True,exist_ok=True)
        temp=None
        try:
            with NamedTemporaryFile(dir=path.parent,delete=False) as f:
                temp=Path(f.name)
                f.write(content)
                f.flush()
                os.fsync(f.fileno())
            temp.replace(path)
        finally:
            if temp:
                temp.unlink(missing_ok=True)
        self.previous=current
        return True


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--once',action='store_true')
    options=parser.parse_args()
    if not os.environ.get('TOC_LAYER_INPUT'):
        parser.error('TOC_LAYER_INPUT is required')
    target=Path(os.environ['TOC_LAYER_INPUT'])
    collector=Collector()
    while True:
        started=time.monotonic()
        rows=collector.collect(options.once)
        written=collector.publish(target,rows)
        print('published' if written else 'unchanged',*(r['id']+'='+r['status'] for r in rows),flush=True)
        if options.once:
            return
        time.sleep(max(1,PERIOD-(time.monotonic()-started)))


if __name__=='__main__':
    main()
