"""Loopback-only read model for the installed synthetic TOC solution."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
import os
from pathlib import Path
from urllib.request import ProxyHandler, Request, build_opener

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware

from app.opensky import OpenSky
from .command import REVIEW, MACHINERY
from .clearwater import CLEARWATER, EVENT as CLEARWATER_EVENT, register_clearwater
from . import routes, decisions
from app.route_planner import RouteInput, plan_route
from app.travel_actions import HongKongPoint, NoRedirect

ROOT = Path(__file__).resolve().parents[1]
EVENT = CLEARWATER_EVENT if CLEARWATER else 'hk-exercise'
DRILL = os.environ.get('TOC_HANDOFF_DRILL') == '1'
GOVERNED = os.getenv('TOC_LAYER_PIPELINE')=='1'
if GOVERNED and not MACHINERY:
    raise RuntimeError('Layer pipeline requires the Machinery release')
GATEWAY = (os.environ.get('TOC_CLEARWATER_GATEWAY', 'http://127.0.0.1:18497') if CLEARWATER
           else 'http://127.0.0.1:' + ('18495' if GOVERNED else '18494' if MACHINERY else '18493' if REVIEW else '18490' if DRILL else '18480'))
FIELDS = {
    'TransferLeg': 'title eventId driverId vehicleId passengers originSiteId destinationSiteId dispatchState pickupAt',
    'Site': 'name latitude longitude kind',
    'Vehicle': 'callsign readiness seats',
    'EventMembership': 'personId role callsign suspended',
    'TakObservation': 'cotUid category callsign observedAt staleAt latitude longitude sourceSystem personId',
    'TransferLegDispatchStateLog': 'timestamp newState action',
    'FieldReceipt': 'status receivedAt taskRevision',
    'InformationRequirement': 'question owner status deadline',
    'TransferDecision': 'name state approvedAt outcome',
}

if CLEARWATER:
    FIELDS['TransferLeg'] += ' serviceClass teeTimeAt corridorPriority closedRoadPermitNo corridorHoldState stagingBayId'


if DRILL:
    FIELDS['TransferLeg'] += ' pendingDriverId'
    FIELDS['FieldReceipt'] += ' endpointId'
    FIELDS['OperatorEndpoint'] = 'membershipId suspended client'
    FIELDS['ChannelMessage'] = 'senderActor channel body sentAt'


if REVIEW:
    FIELDS['TransferLeg'] += ' approvedRouteId'
    FIELDS['RouteImpact'] = routes.SUMMARY


if MACHINERY and decisions.ENABLED:
    FIELDS['TransferDecision'] += ' judgment scenarioId verifyBy'
    FIELDS['TransferOutcome'] = 'decisionId actualMinutes observedAt'


def read(url, token=None, payload=None):
    headers = {'Accept': 'application/json'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    if payload:
        headers['Content-Type'] = 'application/json'
    req = Request(url, headers=headers, data=json.dumps(payload).encode() if payload else None)
    # A local action can wait on a concurrent index transaction. Never retry writes here.
    timeout = 15 if GOVERNED and url == GATEWAY + '/ontology/actions' else 4
    with build_opener(ProxyHandler({}), NoRedirect()).open(req, timeout=timeout) as response:
        return json.loads(response.read(4_000_000))


if GOVERNED:
    from .layer_feed import LayerFeed
    feed=LayerFeed(read,GATEWAY)


def query(kind, **filters):
    fields = FIELDS[kind].split()
    row_limit = 120 if CLEARWATER and kind in ('TransferLeg', 'EventMembership') else 50
    args = dict(type=kind, limit=row_limit, select=fields, **filters)
    if kind == 'RouteImpact':
        args.update(orderBy=[dict(property='plannedAt',direction='desc')])
    if kind == 'TakObservation':
        args.update(limit=100, orderBy=[dict(property='observedAt',direction='desc')])
    if kind == 'ChannelMessage':
        args.update(limit=100, orderBy=[dict(property='sentAt', direction='desc')])
    data = read(GATEWAY + '/ontology/query', os.environ['EIGOS_DEV_TOKEN'],
                {'ontology': 'TocOperations', 'query': args})
    if data.get('cursor') and kind not in ('ChannelMessage','RouteImpact','TakObservation'):
        raise ValueError('Exercise capacity exceeded')
    return [dict(id=obj['ref']['id'], revision=obj['revision'],
                 **{key: obj['properties'][key] for key in fields if key in obj['properties']})
            for obj in data['items']]


def snapshot():
    release = read(GATEWAY + '/health')['ontologyRelease']
    if release != os.environ['TOC_EXERCISE_RELEASE']:
        raise ValueError('Unexpected installation')
    tasks = query('TransferLeg', where={'eventId': EVENT})
    sites, vehicles = {}, {}
    for task in tasks:
        for key in ('originSiteId', 'destinationSiteId'):
            site = task.get(key)
            if site and site not in sites:
                for item in query('Site', where={'id': site}):
                    sites[item['id']] = item
        vehicle = task.get('vehicleId')
        if vehicle and vehicle not in vehicles:
            for item in query('Vehicle', where={'id': vehicle}):
                vehicles[item['id']] = item
    with ThreadPoolExecutor(max_workers=4) as pool:
        members = pool.submit(query, 'EventMembership', where={'eventId': EVENT})
        positions = pool.submit(feed.published) if GOVERNED else pool.submit(query, 'TakObservation', where={'eventId': EVENT})
        for task in tasks:
            key = task['id']
            log = pool.submit(query, 'TransferLegDispatchStateLog', where={'processId': key})
            receipts = pool.submit(query, 'FieldReceipt', where={'transferId': key})
            requirements = pool.submit(query, 'InformationRequirement', where={'transferId': key})
            decision_rows = pool.submit(query, 'TransferDecision',
                                    **{'from': {'object': {'type':'TransferLeg','id':key},'link':'decisions'}})
            task.update(log=log.result(), receipts=receipts.result(), requirements=requirements.result(),
                        decisions=decision_rows.result())
    for task in tasks:
        if REVIEW:
            board = routes.evaluate(read,GATEWAY,'ReadShuttleRouteBoard')
            if board['revision'] != task['revision']:
                raise ValueError('Task changed during query')
            task['proposals'] = board['proposals']
            task['routeStatus'] = board['status']
            if MACHINERY:
                from .machinery import candidates, eligible, SUBJECT
                task['candidates']=eligible(candidates(read,GATEWAY,SUBJECT))
        if DRILL:
            from .command import source_label
            for row in task['receipts']:
                row['client'] = source_label(row)
                row.pop('endpointId', None)
        if MACHINERY and decisions.ENABLED:
            task['decisionDesk']=True
            for record in task['decisions']:
                if record['state']=='ready_for_review':
                    points=query('TransferOutcome',where={'decisionId':record['id']})
                    if len(points)==1:
                        record['observation']=points[0]
        for decision in task['decisions']:
            outcome = decision.get('outcome')
            if outcome:
                metrics = outcome.get('actualMetrics') or {}
                decision['outcome'] = {
                    'assessment': outcome.get('assessment'), 'lesson': outcome.get('lesson'), 'reviewedAt': outcome.get('reviewedAt'),
                    'actualMetrics': {key: metrics[key] for key in ('expectedMinutes', 'actualMinutes', 'deltaMinutes')
                                      if key in metrics} or None,
                }
    if read(GATEWAY + '/health')['ontologyRelease'] != release:
        raise ValueError('Release changed')
    layers=positions.result() if GOVERNED else None
    return dict(release=release, event=EVENT, layers=layers, tasks=tasks, sites=list(sites.values()), vehicles=list(vehicles.values()),
                members=members.result(), observations=layers['tak'].get('observations',[]) if GOVERNED else positions.result(), captured=datetime.now(timezone.utc).isoformat())


def tak_feed():
    # A separate connector may be absent. A reachable API does not prove a live OTS link.
    port = os.environ.get('TOC_EXERCISE_TAK_PORT', '')
    if not port.isdecimal() or not 1024 <= int(port) <= 65535:
        return {'state': 'disabled', 'entities': []}
    try:
        body = read(f'http://127.0.0.1:{port}/api/events/{EVENT}/tak/map-state')
        if body.get('configured') is not True:
            return {'state': 'unconfigured', 'entities': []}
        rows = [{k: item.get(k) for k in ('uid','callsign','latitude','longitude','time','stale','layer')}
                for item in body['entities'] if item.get('source') == 'inbound_cot' and item.get('layer') == 'friendly_pli']
        return {'state': 'configured', 'entities': rows}
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        return {'state': 'unavailable', 'entities': []}


def create_app():
    if DRILL:
        from .radio import radio_lifespan, register_radio
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=radio_lifespan if DRILL else None)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=['127.0.0.1', 'localhost'])

    @app.middleware('http')
    async def local_only(request, next_call):
        if request.client.host not in ('127.0.0.1', '::1', 'testclient') or request.headers.get('sec-fetch-site') == 'cross-site':
            from fastapi.responses import Response
            return Response(status_code=403)
        response = await next_call(request)
        response.headers['Referrer-Policy'] = 'no-referrer'
        response.headers['X-Frame-Options'] = 'DENY'
        if request.url.path.startswith('/api/'):
            response.headers['Cache-Control'] = 'private, no-store'
        return response

    @app.get('/api/situation')
    def situation():
        try:
            return snapshot()
        except (OSError, ValueError, TypeError, AttributeError, KeyError):
            raise HTTPException(503, 'Foundry 数据不可用，请检查隔离环境') from None

    if DRILL:
        from .command import register
        register_radio(app, ROOT)
        register(app, query, read, GATEWAY)

    if CLEARWATER:
        register_clearwater(app, read, GATEWAY)

    if MACHINERY:
        from .machinery import register
        register(app,query,read,GATEWAY)

    if REVIEW:
        routes.register_routes(app, query, read, GATEWAY)

        @app.get('/api/route-evaluation')
        def route_evaluation():
            from .evaluation import evidence
            try:
                if read(GATEWAY+'/health')['ontologyRelease'] != os.environ['TOC_EXERCISE_RELEASE']:
                    return {'state':'different_release'}
                return evidence(read,ROOT)
            except (OSError, ValueError, KeyError, TypeError, AttributeError):
                return {'state':'unavailable'}

    from . import weather
    from .nowcast import Nowcast
    if GOVERNED:
        app.get('/api/layer-evidence')(feed.evidence)
        app.get('/api/nowcast')(lambda:feed.view('nowcast'))
        app.get('/api/weather')(lambda:feed.view('weather'))
    else:
        app.get('/api/nowcast')(Nowcast().read)
        weather.register(app)
    sky = OpenSky()

    @app.get('/api/opensky')
    def aircraft():
        if GOVERNED:
            return feed.view("sky")
        if MACHINERY and os.environ.get('TOC_DEMO_AIR')=='1' and not sky.event:
            # Explicit fixtures, never a substitution when a real provider fails.
            now=int(datetime.now(timezone.utc).timestamp())
            points=[(22.389,113.956,4200,50),(22.257,114.061,2600,104),
                    (22.367,114.155,3200,265),(22.285,113.916,850,315)]
            return dict(status='synthetic',snapshot=now,retry_in=180,aircraft=[
                dict(uid=f'training-{i}',callsign=f'演练 {i:02d}',synthetic=True,latitude=lat,longitude=lon,
                     heading=direction,geometric_altitude=meters,ground=False,observed=now,expires=now+210)
                for i,(lat,lon,meters,direction) in enumerate(points,1)])
        return sky.read(EVENT)

    @app.get('/api/map-config')
    def map_config():
        # Browser-restricted Embed key only. Never expose the server-side Google Routes key.
        return dict(googleBrowserKey=os.getenv('TOC_GOOGLE_EMBED_KEY') or None, cotExercise=MACHINERY,
                    governed=GOVERNED, clearwater=CLEARWATER)

    if MACHINERY:
        from . import cot_drill
        cot_drill.register(app,query,read,GATEWAY)

    @app.get('/api/tak')
    def tak():
        if GOVERNED:
            frame=feed.view('tak')
            return dict(state='exercise',entities=[],layerStatus=frame['layerStatus'],runId=frame.get('runId'))
        live=tak_feed()
        return cot_drill.feed() if MACHINERY and live['state']=='disabled' else live

    app.post('/api/route')(plan)

    @app.get('/')
    def home():
        return FileResponse(ROOT / 'toc_web/index.html')

    @app.get('/terrain/config')
    def terrain():
        return {'hk': (data / 'hk-terrain/index.json').is_file(), 'localEngine': True}

    data = Path(os.environ.get('TOC_GEODATA', ROOT / 'data'))
    for url, path in [('/terrain/hk','hk-terrain'),('/terrain/cesium','cesium-1.130.0')]:
        if (data / path).is_dir():
            app.mount(url, StaticFiles(directory=data / path))
    app.mount('/lib', StaticFiles(directory=ROOT / 'data/package/dist'))
    @app.get('/maps/{asset}')
    def maps(asset: str):
        if asset not in ('terrain.js', 'terrain.css', 'elevation.js'):
            raise HTTPException(404)
        return FileResponse(ROOT / 'web' / asset)

    app.mount('/ui', StaticFiles(directory=ROOT / 'toc_web/ui'))
    return app


class DeskRoute(RouteInput):
    revision: int | None = None
    via: HongKongPoint | None = None


def plan(body: DeskRoute):
    if REVIEW and body.revision is not None:
        try:
            if read(GATEWAY+'/health')['ontologyRelease'] != os.environ['TOC_EXERCISE_RELEASE']:
                raise ValueError('Release changed')
            return routes.plan_transfer(read,GATEWAY,body.revision,body.via)
        except (OSError, KeyError, TypeError, ValueError):
            raise HTTPException(409,'任务版本或道路发生变化，请刷新后重新选点') from None
    # Free map exploration has no task revision and cannot be submitted for review.
    return plan_route(body,via=body.via,streets=True)


if __name__ == '__main__':
    import uvicorn
    if not os.environ.get('EIGOS_DEV_TOKEN') or not os.environ.get('TOC_EXERCISE_RELEASE'):
        raise SystemExit('Set isolated Foundry token and pinned release')
    uvicorn.run(create_app(), host='127.0.0.1', port=8459 if CLEARWATER else 8458 if REVIEW else 8457 if DRILL else 8456, access_log=False)
