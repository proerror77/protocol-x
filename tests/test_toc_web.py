import os
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from toc_web import server


class WebExercise(unittest.TestCase):
    def setUp(self):
        env = patch.dict(os.environ, TOC_EXERCISE_TAK_PORT='8436', TOC_EXERCISE_RELEASE='pinned',
                         EIGOS_DEV_TOKEN='private-test-token', OPS_OPENSKY_EVENT_ID='')
        env.start()
        self.addCleanup(env.stop)

    def test_connector_filters_non_positions_and_secrets(self):
        row = dict(uid='car', source='inbound_cot', layer='friendly_pli', remarks='secret')
        with patch.object(server, 'read') as read:
            read.return_value = {'configured': False, 'entities': [row]}
            self.assertEqual(server.tak_feed()['entities'], [])
            read.return_value = {'configured': True, 'entities': [
                row, dict(row, source='outbound_cot'), dict(row, layer='geochat')]}
            feed = server.tak_feed()
            read.assert_called_with('http://127.0.0.1:8436/api/events/hk-exercise/tak/map-state')
            self.assertEqual([x['uid'] for x in feed['entities']], ['car'])
            self.assertNotIn('secret', str(feed))
            read.side_effect = OSError
            self.assertEqual(server.tak_feed(), {'state': 'unavailable', 'entities': []})

    def test_scope_and_release(self):
        def gateway(url, token, payload):
            self.assertEqual(url, server.GATEWAY + '/ontology/query')
            self.assertEqual(token, 'private-test-token')
            self.assertEqual(payload['ontology'], 'TocOperations')
            query = payload['query']
            self.assertEqual(query['where'], {'eventId': 'hk-exercise'})
            return {'items': [{'ref': {'id': 'one'}, 'revision': 2,
                               'properties': {'title': 'task', 'secret': 'excluded'}}]}

        with patch.object(server, 'read', gateway):
            rows = server.query('TransferLeg', where={'eventId': server.EVENT})
            self.assertEqual(rows, [{'id': 'one', 'revision': 2, 'title': 'task'}])
        with patch.object(server, 'read', return_value={'cursor': 'more', 'items': []}):
            with self.assertRaises(ValueError):
                server.query('TransferLeg')
        with patch.object(server, 'read', side_effect=[{'ontologyRelease': 'pinned'}, {'ontologyRelease': 'other'}]), \
                patch.object(server, 'query', return_value=[]):
            with self.assertRaises(ValueError):
                server.snapshot()

    def test_read_only_http_boundary(self):
        with patch.object(server, 'StaticFiles', return_value=None), \
                patch.object(server.FastAPI, 'mount'), patch.object(server, 'read', return_value={'ontologyRelease': 'other'}):
            client = TestClient(server.create_app(), base_url='http://127.0.0.1')
            r = client.get('/api/situation')
            self.assertEqual(r.status_code, 503)
            self.assertNotIn('private-test-token', r.text)
            self.assertIn('no-store', r.headers['cache-control'])
            self.assertEqual(client.get('/maps/index.html').status_code, 404)
            self.assertEqual(client.get('/api/opensky').json()['status'], 'disabled')
            self.assertEqual(client.post('/api/tak').status_code, 405)
            self.assertEqual(client.post('/api/route', json={'host': 'remote'}).status_code, 422)
            self.assertEqual(client.get('/', headers={'Sec-Fetch-Site': 'cross-site'}).status_code, 403)
            self.assertEqual(client.get('/', headers={'Host': 'other.example'}).status_code, 400)
