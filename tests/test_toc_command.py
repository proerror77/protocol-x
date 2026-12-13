import unittest
from uuid import uuid4

from fastapi import HTTPException
from toc_web.command import DRIVERS, DESK, Intent, action_for, endpoint, source_label
from toc_web.radio import Radio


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
        radio = Radio()
        radio.send(self.a,b'a',0)
        self.assertEqual(radio.listen(self.a,0,0),(1,b''))
        self.assertEqual(radio.listen(DESK,0,0),(1,b'a'))
        with self.assertRaises(HTTPException):
            radio.send(DESK,b'b',0.5)
        radio.send(DESK,b'c',2)
        self.assertEqual(radio.listen(self.a,0,2),(2,b'c'))
