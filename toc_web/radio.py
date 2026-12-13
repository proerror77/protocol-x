"""Loopback adapter for Protocol X channel join and press leases."""
from contextlib import asynccontextmanager
from hmac import compare_digest
import os

from fastapi import HTTPException, Request
from fastapi.responses import FileResponse

from app.pilot import MediaSettings, PilotSettings, PressInput, pilot_lifespan
from app.ptt import FloorBusy, LeaseExpired
from .command import DRIVERS, DESK, ORIGIN, EVENT, REVIEW


@asynccontextmanager
async def radio_lifespan(app):
    key, secret = os.getenv('TOC_LK_KEY'), os.getenv('TOC_LK_SECRET')
    if not key or not secret:
        yield
        return
    settings = MediaSettings('http://127.0.0.1:17880', 'ws://127.0.0.1:17880',
                             key, secret, EVENT, 'toc-drill')
    # The device registry and its worker belong to the full Protocol X server.
    app.state.field = type('ExerciseDirectory', (), {'enabled': False})()
    async with pilot_lifespan(PilotSettings({}, settings))(app):
        yield


def register_radio(app, root):
    path = '/api/field/events/hk-exercise/channels/{person}/ptt'
    bundle = root / 'data/livekit/dist/livekit-client.umd.js'

    @app.get('/lib-ptt.js')
    def client():
        if not bundle.is_file():
            raise HTTPException(503)
        return FileResponse(bundle)

    def channel(request, person):
        actor = request.headers.get('x-toc-actor')
        token = os.environ.get('TOC_LK_OPERATOR')
        # Isolated OpsClient credential is limited to one synthetic channel.
        if request.headers.get('authorization'):
            if (person != DRIVERS[0] or not token or request.headers.get('origin')
                    or not compare_digest(request.headers['authorization'].encode(), ('Bearer '+token).encode())):
                raise HTTPException(403)
            actor = person
        elif request.headers.get('origin') != ORIGIN or request.headers.get('x-toc-drill') != 'synthetic':
            raise HTTPException(403)
        if person not in DRIVERS or actor not in (person, DESK):
            raise HTTPException(403)
        if not getattr(app.state, 'open_field_media', None):
            raise HTTPException(503, '未配置本机 LiveKit')
        media, floor = app.state.open_field_media(('toc-review-' if REVIEW else 'toc-drill-')+person, EVENT, 'ptt')
        return actor, media, floor

    @app.post(path+'/join')
    async def join(request: Request, person: str):
        actor, media, _ = channel(request, person)
        return media.join(actor, '指挥席' if actor == DESK else 'HK-'+actor[-2:],
                          'dispatcher' if actor == DESK else 'staff')

    @app.post(path+'/floor/{operation}')
    async def press(request: Request, person: str, operation: str, body: PressInput):
        actor, media, floor = channel(request, person)
        if operation not in ('claim', 'renew', 'release'):
            raise HTTPException(404)
        try:
            remaining = await getattr(floor, operation)(f'{actor}-{body.session_id}', str(body.press_id))
            return {'lease_ms': remaining}
        except FloorBusy:
            raise HTTPException(409, '对方正在讲话') from None
        except LeaseExpired:
            raise HTTPException(409, '话权已失效') from None
        except media.errors:
            raise HTTPException(503, '对讲服务不可用') from None
