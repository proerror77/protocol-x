import unittest
from uuid import uuid4
from pathlib import Path

from fastapi import HTTPException
from toc_web.command import DRIVERS, DESK, Intent, action_for, endpoint, source_label
from fastapi import FastAPI
from fastapi.testclient import TestClient
from app.ptt import PushToTalkFloor
from toc_web.radio import register_radio
from toc_web.command import ORIGIN
from unittest.mock import AsyncMock


class HandoffTests(unittest.TestCase):
    def setUp(self):
        self.a, self.b, self.c = DRIVERS
        self.task = dict(id='hk-shuttle-01',eventId='hk-exercise',revision=4,
                         driverId=self.a,dispatchState='acknowledged')
        self.people = {k:dict(id='hk-exercise:'+k) for k in DRIVERS}

    def act(self, actor, action, peer='', rev=4, receipt=False):
        intent = Intent(nonce=uuid4(),revision=rev,action=action,peer=peer,text='hello')
        return action_for(actor,intent,self.task,self.people,receipt)

    def test_release_requires_original_driver_and_exact_request(self):
        self.assertEqual(self.act(DESK,'request',self.b)[0],'RequestHandoff')
        self.task['pendingDriverId']=self.b
        for args in [(DESK,'request',self.c),(self.b,'release',self.b),(self.a,'release',self.c),
                     (self.a,'release',self.b,3),(DESK,'release',self.b),(self.a,'withdraw',self.b)]:
            with self.assertRaises(HTTPException):
                self.act(*args)
        self.assertEqual(self.act(self.a,'release',self.b)[0],'ReleaseToDriver')
        self.assertEqual(self.act(DESK,'withdraw',self.b)[0],'WithdrawHandoff')

    def test_receipt_does_not_accept_or_transfer_authority(self):
        self.task.update(driverId=self.b,dispatchState='assigned')
        self.assertEqual(self.act(self.b,'receive')[0],'RecordFieldReceipt')
        with self.assertRaises(HTTPException):
            self.act(self.b,'accept')
        with self.assertRaises(HTTPException):
            self.act(self.a,'accept',receipt=True)
        self.assertEqual(self.act(self.b,'accept',receipt=True)[0],'AcceptTransfer')
        self.assertEqual(source_label({'endpointId':endpoint(self.a)['id']}),'浏览器演练')

    def test_direct_threads_and_radio_floor(self):
        with self.assertRaises(HTTPException):
            self.act(self.b,'message',self.c)
        self.assertEqual(self.act(self.a,'message',DESK)[1]['channel'],'desk-'+self.a)

    def test_protocol_x_press_lease(self):
        app = FastAPI()
        register_radio(app, Path(__file__).parent)
        media = AsyncMock()
        floor = PushToTalkFloor(media)
        app.state.open_field_media = lambda *args:(media, floor)
        client = TestClient(app)
        def press(actor,operation,session,key):
            return client.post('/api/field/events/hk-exercise/channels/driver-01/ptt/floor/'+operation,
              headers={'origin':ORIGIN,'x-toc-actor':actor,'x-toc-drill':'synthetic'},
              json={'session_id':session,'press_id':key}).status_code
        session, key = str(uuid4()), str(uuid4())
        self.assertEqual(press(self.b,'claim',session,key),403)
        self.assertEqual(press(self.a,'claim',session,key),200)
        self.assertEqual(press(DESK,'claim',session,key),409)
        self.assertEqual(press(self.a,'release',session,str(uuid4())),200)
        self.assertEqual(press(DESK,'claim',session,key),409)
        self.assertEqual(press(self.a,'renew',session,key),200)
        self.assertEqual(press(self.a,'release',session,key),200)
        self.assertEqual(press(DESK,'claim',session,key),200)
