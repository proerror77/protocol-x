"""Map projections for one pinned, synthetic Foundry release. No external source fallback."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
import os
from pathlib import Path
from threading import Lock
from time import monotonic
from fastapi import HTTPException

from .machinery import operation

KEYS={'weather','nowcast','tak','sky'}
PROCESS='MapLayerFrameStatusLog'


class LayerFeed:
    def __init__(self,read,gateway):
        self.read=read
        self.gateway=gateway
        self.lock=Lock()
        self.until=0
        self.cached=None

    def board(self):
        with self.lock:
            if monotonic()<self.until and self.cached:
                return self.cached
            token=os.environ['EIGOS_DEV_TOKEN']
            release=os.environ['TOC_EXERCISE_RELEASE']
            if self.read(self.gateway+'/health')['ontologyRelease']!=release:
                raise ValueError('Layer release mismatch')
            data=self.read(self.gateway+'/ontology/functions',token,dict(
                ontology='TocOperations',function='ReadMapLayers',input={}))
            frames={row['id']:row for row in data['frames']}
            if set(frames)!=KEYS or len(data['frames'])!=len(KEYS):
                raise ValueError('Incomplete published frame set')
            receipt=json.loads(Path(os.environ['TOC_LAYER_INPUT']).with_name('map-receipt.json').read_text())
            def signature(rows):
                return sorted((row['id'],row['revision'],row['digest']) for row in rows)
            if receipt['release']!=release or signature(receipt['frames'])!=signature(data['frames']):
                raise ValueError('Waiting for verified pipeline publication')
            self.cached=dict(release=release,runId=receipt['runId'],snapshotId=receipt['snapshot'],
                             checkedAt=data['checkedAt'],frames=frames)
            self.until=monotonic()+3
            return self.cached

    def published(self):
        try:
            board=self.board()
            result={'runId':board['runId']}
            now=datetime.now(timezone.utc)
            for key,row in board['frames'].items():
                valid=datetime.fromisoformat(row['expiresAt'])>now
                data=row['data'] if valid else None
                status=row['status'] if valid or row['status'] in ('disabled','unavailable') else 'expired'
                result[key]=dict(data or {'status':status},retry_in=15,runId=board['runId'],
                                 layerStatus=status,layerDigest=row['digest'],layerRevision=row['revision'],expiresAt=row['expiresAt'])
            return result
        except (KeyError,TypeError,OSError,ValueError):
            empty=dict(status='unavailable',layerStatus='unavailable',retry_in=5)
            return {'runId':None,**{k:empty for k in KEYS}}

    def view(self,key):
        return self.published()[key]

    def evidence(self):
        try:
            board=self.board()
            def services(name,**params):
                return operation(self.read,self.gateway,name,**params)['items']
            with ThreadPoolExecutor(max_workers=3) as pool:
                rules=pool.submit(services,'machinery_rule_bindings',type=PROCESS)
                messages=pool.submit(services,'process_notifications',limit=50)
                changes=self.read(self.gateway+'/ontology/query',os.environ['EIGOS_DEV_TOKEN'],
                    dict(ontology='TocOperations',query=dict(type=PROCESS,limit=20,
                        select=['processId','oldState','newState','timestamp'],
                        orderBy=[dict(property='timestamp',direction='desc')])))['items']
            return dict(board,frames=[{k:v for k,v in r.items() if k!='data'} for r in board['frames'].values()],
                rules=[dict(name=r['name'],enabled=r['enabled'] and not r['error']) for r in rules.result()],
                transitions=[{'source':p['processId'],'from':p.get('oldState'),'to':p['newState'],'at':p['timestamp']}
                             for p in (o['properties'] for o in changes)],
                notifications=[dict(message=n['object']['id']+' · '+n['message'],at=n['deliveredAt'])
                               for n in messages.result() if n['object']['type']=='MapLayerFrame'][:10])
        except (KeyError,TypeError,OSError,ValueError):
            raise HTTPException(503,'未核实当前图层发布') from None
