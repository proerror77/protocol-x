from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient

from toc_web.command import ORIGIN, TASK
from toc_web.routes import encode, fingerprint, register_routes, plan_transfer


def test_task_route_passes_reference_not_browser_endpoints(monkeypatch):
    monkeypatch.setenv('EIGOS_DEV_TOKEN','synthetic')
    def read(url,token,body):
        assert url.endswith('/ontology/functions')
        assert body['function']=='PlanShuttleRoute'
        assert body['input']=={'transfer':{'type':'TransferLeg','id':TASK},'revision':4}
        return {'revision':4,'routes':[]}
    assert plan_transfer(read,'http://127.0.0.1:18493',4,None)['revision']==4


def test_evaluation_never_reuses_another_release(monkeypatch,tmp_path):
    from toc_web.evaluation import evidence
    (tmp_path/'data').mkdir()
    (tmp_path/'data/route-evaluation.json').write_text('{"release":"older"}')
    monkeypatch.setenv('TOC_EXERCISE_RELEASE','new')
    assert evidence(None,tmp_path)=={'state':'different_release'}


def test_proposal_requires_exact_task_and_trusted_server_geometry(monkeypatch):
    app=FastAPI()
    monkeypatch.setenv('TOC_EXERCISE_RELEASE','only-this-installation')
    monkeypatch.setenv('EIGOS_DEV_TOKEN','synthetic')
    def read(url,*args):
        if url.endswith('/ontology/functions'):
            assert args[1]['function']=='PlanShuttleRoute'
            return {'revision':4,'routes':[{'digest':'f'*64}]}
        assert url.endswith('/health'), 'invalid input must never write'
        return {'ontologyRelease':'only-this-installation'}
    def query(kind,**kwargs):
        if kind=='TransferLeg':
            return [dict(id=TASK, revision=4, dispatchState='acknowledged',
                         originSiteId='airport',destinationSiteId='hotel')]
        if kind=='Site':
            return [dict(latitude=22.3,longitude=114.1)]
        return []
    register_routes(app,query,read,'http://127.0.0.1:18493')
    client=TestClient(app)
    headers={'Origin':ORIGIN,'X-Toc-Drill':'synthetic'}
    payload={'revision':4,'digest':fingerprint(encode({'meters':1})),'nonce':str(uuid4())}
    path='/api/route-proposals'
    assert client.post(path,json=payload).status_code==403
    assert client.post(path,headers=headers,json={**payload,'revision':3}).status_code==409
    assert client.post(path,headers=headers,json=payload).status_code==409
    assert client.post(path,headers=headers,json={**payload,'geometry':[]}).status_code==422
