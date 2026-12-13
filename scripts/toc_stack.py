"""Assemble two reviewed Protocol X revisions, verify runtime bindings, run one stack role."""
import argparse
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
from urllib.request import build_opener, ProxyHandler, HTTPRedirectHandler

ROOT=Path(__file__).resolve().parents[1]
SOLUTION='f54697c382e415df0fd1b70876d84137b6f84c1c'
ENGINE='ddd9517c788d7c7694faba9832a2c3638440a3cc'
AGENTS='50d8216caec673ab4fcdfe4897311915dd825cb1'


def git(*args,cwd=ROOT):
    return subprocess.check_output(['git',*args],cwd=cwd,text=True).strip()


def assemble(dest,web,solution):
    web,solution=[git('rev-parse','--verify','--end-of-options',ref+'^{commit}') for ref in (web,solution)]
    tree=git('merge-tree','--write-tree',web,solution)
    if len(tree)!=40:
        raise SystemExit('Unresolved source combination')
    paths=['app','ontologies','foundry','web','toc_web','tests','scripts','docs','deploy/ptt/livekit-toc-loopback.yaml',
           'requirements.txt','requirements-dev.txt','requirements-pilot.txt']
    raw=subprocess.check_output(['git','archive',tree,'--',*paths],cwd=ROOT)
    dest.mkdir(mode=0o700,parents=True,exist_ok=False)
    with tarfile.open(fileobj=io.BytesIO(raw)) as archive:
        archive.extractall(dest,filter='data')
    pins=dict(web=web,solution=solution,tree=tree,engine=ENGINE,agents=AGENTS)
    (dest/'stack.json').write_text(json.dumps(pins,indent=2)+'\n')
    print(json.dumps(pins))


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,*_):
        return None


def check(role):
    pins=json.loads((ROOT/'stack.json').read_text())
    required=['TOC_EXERCISE_RELEASE','EIGOS_DEV_TOKEN','EIGOS_PG_SCHEMA','DATABASE_URL',
              'TOC_MACH_STATUS','TOC_MACH_SESSION','TOC_REPLAY_READER']
    if role=='worker':
        required.append('MDN_AGENTS_DEV_ADMIN_TOKEN')
    required.extend(['ENGINE','TOC_AGENTS_HOME'])
    missing=[name for name in required if not os.environ.get(name)]
    if missing:
        raise SystemExit('Missing: '+', '.join(missing))
    layers=os.getenv('TOC_LAYER_PIPELINE')=='1'
    port='18495' if layers else '18494'
    schema_dir=os.environ['EIGOS_PG_SCHEMA']+('-layers' if layers else '')
    if layers:
        os.environ.update(TOC_LAYER_GATEWAY_PORT=port,TOC_LAYER_INPUT=str(ROOT/'data/workshop'/schema_dir/'map.csv'))
    engine=Path(os.environ['ENGINE']).resolve()
    agents=Path(os.environ['TOC_AGENTS_HOME']).resolve()
    site=json.loads((agents/'site-manifest.json').read_text())
    if git('rev-parse','HEAD',cwd=engine)!=pins['engine'] or site['sourceGitSha']!=pins['agents']:
        raise SystemExit('Runtime source does not match stack.json')
    if git('status','--porcelain','--untracked-files=no',cwd=engine):
        raise SystemExit('Modified engine source')
    if os.getenv('TOC_EDGE_BRIDGE_URL') or os.getenv('TOC_EDGE_BRIDGE_TOKEN'):
        raise SystemExit('Exercise cannot dispatch externally')
    from urllib.parse import urlsplit
    db=urlsplit(os.environ['DATABASE_URL'])
    if db.hostname!='127.0.0.1' or db.password!='synthetic-only':
        raise SystemExit('Local synthetic DB required')
    for name in ('TOC_HANDOFF_DRILL','TOC_ROUTE_REVIEW','TOC_MACHINERY','TOC_DECISION_DESK'):
        if os.environ.get(name)!='1':
            raise SystemExit('Missing exercise switch '+name)
    for path in [ROOT/'foundry/workshop/decision-desk.mjs',ROOT/'toc_web/index.html',
                 ROOT/'ontologies/golf.json',ROOT/'ontologies/conference.json',
                 ROOT/'data/package/dist/leaflet.js', ROOT/'data/workshop'/schema_dir/'manifest.json',
                 agents/'bin/mdn-agents-api',engine/'node_modules/tsx/package.json']:
        if not path.is_file():
            raise SystemExit('Missing '+str(path))
    os.environ.update(TOC_HOME=str(ROOT),EIGOS_SOLUTION_MANIFEST=str(ROOT/'foundry/manifest.json'))
    if role!='gateway':
        client=build_opener(ProxyHandler({}),NoRedirect())
        def get(url):
            with client.open(url,timeout=8) as response:
                return json.loads(response.read(1_000_000))
        if get(f'http://127.0.0.1:{port}/health')['ontologyRelease']!=os.environ['TOC_EXERCISE_RELEASE']:
            raise SystemExit('Wrong Foundry release')
        if get('http://127.0.0.1:18798/healthz')['status']!='ok':
            raise SystemExit('Agents unavailable')
        if role=='doctor':
            for path in ['situation','machinery','route-evaluation','map-config','tak']:
                data=get('http://127.0.0.1:8458/api/'+path)
                if path=='situation':
                    revision=data['tasks'][0]['revision']
                    if data['release']!=os.environ['TOC_EXERCISE_RELEASE']:
                        raise SystemExit('Web release mismatch')
                    print('Foundry',data['release'][:12],'revision',revision)
                elif path=='machinery':
                    if not data['tracked'] or not data['worker']['online'] or not data['agent'] or data['revision']!=revision:
                        raise SystemExit('Missing Machinery subscription, heartbeat or Agents readback')
                    print('Machinery',data['cursor'],'session events',data['agent']['received'])
                elif path=='map-config':
                    print('CoT rehearsal',data['cotExercise'],'Google embed configured',bool(data['googleBrowserKey']))
                else:
                    print(path,data['state'])
            if layers:
                data=get('http://127.0.0.1:8458/api/layer-evidence')
                if data['release']!=os.environ['TOC_EXERCISE_RELEASE'] or len(data['frames'])!=4 or not data['runId']:
                    raise SystemExit('Missing layer build evidence')
                print('MapFeed',data['runId'],[row['status'] for row in data['frames']])
    return engine


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('role',choices=['assemble','doctor','web','gateway','worker','collect','index'])
    parser.add_argument('--output',type=Path)
    parser.add_argument('--web',default='HEAD')
    parser.add_argument('--solution',default=SOLUTION)
    args=parser.parse_args()
    if args.role=='assemble':
        if not args.output:
            parser.error('assemble needs a new --output directory')
        return assemble(args.output,args.web,args.solution)
    engine=check(args.role)
    if args.role=='doctor':
        return
    if args.role in ('collect','index') and os.environ.get('TOC_LAYER_PIPELINE')!='1':
        raise SystemExit('Missing layer profile')
    if args.role=='collect':
        os.chdir(ROOT)
        os.execv(sys.executable,[sys.executable,'scripts/collect_layers.py'])
    if args.role=='web':
        os.chdir(ROOT)
        os.environ.pop('MDN_AGENTS_DEV_ADMIN_TOKEN',None)
        os.execv(sys.executable,[sys.executable,'-m','toc_web.server'])
    for name in ('TOC_MODEL_KEY','TOC_LK_SECRET','TOC_REPLAY_READER','TOC_GOOGLE_EMBED_KEY'):
        os.environ.pop(name,None)
    if args.role=='gateway':
        os.environ.pop('MDN_AGENTS_DEV_ADMIN_TOKEN',None)
    node=shutil.which('node')
    if not node:
        raise SystemExit('Missing node')
    os.chdir(engine)
    command=[node,'--import','tsx']
    if args.role=='gateway':
        port='18495' if os.getenv('TOC_LAYER_PIPELINE')=='1' else '18494'
        os.environ.update(PORT=port,HOST='127.0.0.1',PUBLIC_URL='http://127.0.0.1:'+port,EIGOS_AUTH_MODE='development')
        command.extend([str(ROOT/'foundry/workshop/gateway.mjs'),'--prebuilt'])
    elif args.role=='index':
        command.append(str(ROOT/'foundry/workshop/layer-indexer.mjs'))
    else:
        command.append(str(ROOT/'foundry/workshop/machinery-worker.mjs'))
    os.execv(node,command)


if __name__=='__main__':
    main()
