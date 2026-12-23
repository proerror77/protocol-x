import os
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from toc_web.clearwater import register_clearwater


class ClearwaterWebAdapterTests(unittest.TestCase):
    def setUp(self):
        env = patch.dict(
            os.environ,
            TOC_EXERCISE_RELEASE='pinned-370',
            EIGOS_DEV_TOKEN='private-cw-token',
        )
        env.start()
        self.addCleanup(env.stop)

    def test_clearwater_routes_enforce_release_and_drill_header(self):
        calls = []

        def fake_read(url, token=None, payload=None):
            calls.append((url, token, payload))
            if url.endswith('/health'):
                return {'ontologyRelease': 'pinned-370'}
            return {'currentWave': payload.get('wave', 1) if payload else 1, 'ok': True}

        app = FastAPI()
        register_clearwater(app, fake_read, 'http://127.0.0.1:18497')
        client = TestClient(app, base_url='http://127.0.0.1')

        res = client.get('/api/clearwater/summary')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()['currentWave'], 1)

        # Missing X-Toc-Drill header must fail closed with 403
        denied = client.post('/api/clearwater/wave', json={'wave': 3})
        self.assertEqual(denied.status_code, 403)

        ok = client.post('/api/clearwater/wave', json={'wave': 3}, headers={'X-Toc-Drill': 'synthetic'})
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(ok.json()['currentWave'], 3)
