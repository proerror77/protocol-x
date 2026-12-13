"""Transient duplex-pair radio for the three loopback simulator tabs only."""
from collections import deque
from time import monotonic
from threading import Lock

from fastapi import HTTPException, Request, Response
from .command import DRIVERS, DESK, ORIGIN


class Radio:
    def __init__(self):
        self.floor = None
        self.until = 0
        self.frames = deque(maxlen=12)
        self.sequence = 0
        self.lock = Lock()

    def send(self, actor, frame, now):
        with self.lock:
            if self.until > now and self.floor != actor:
                raise HTTPException(409, '对方正在讲话')
            if not frame:
                self.floor = None
                self.until = 0
                return
            self.floor = actor
            self.until = now + 1
            self.sequence += 1
            self.frames.append((self.sequence, actor, now, frame))

    def listen(self, actor, after, now):
        with self.lock:
            while self.frames and self.frames[0][2] < now - 1:
                self.frames.popleft()
            return self.sequence, b''.join(frame for seq, sender, _, frame in self.frames
                                          if sender != actor and seq > after)


def register_radio(app):
    rooms = {person: Radio() for person in DRIVERS}

    @app.api_route('/api/radio/{person}/{actor}', methods=['GET', 'POST'])
    async def audio(person: str, actor: str, request: Request, after: int = 0):
        if person not in rooms or actor not in (person, DESK) or request.headers.get('x-toc-drill') != 'synthetic':
            raise HTTPException(403)
        room = rooms[person]
        if request.method == 'POST':
            if request.headers.get('origin') != ORIGIN:
                raise HTTPException(403)
            frame = bytearray()
            async for chunk in request.stream():
                if len(frame)+len(chunk)>8192:
                    raise HTTPException(413)
                frame.extend(chunk)
            if len(frame)%2:
                raise HTTPException(422)
            room.send(actor, frame, monotonic())
            return Response(status_code=204)
        sequence, data = room.listen(actor, after, monotonic())
        return Response(data, media_type='application/octet-stream', headers={'X-Sequence':str(sequence)})
