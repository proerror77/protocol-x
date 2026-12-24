import test from 'node:test';
import assert from 'node:assert/strict';
import { watchWorkspace } from '../web/workspace-stream.js';

const url = '/api/events/abc/workspace/changes';
const headers = { Authorization: 'Bearer demo-session' };
const frame = revision => `id: ${revision}\ndata: ${JSON.stringify({ revision })}\n\n`;
function stream(...chunks) {
  return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  }), { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
}

async function run(responses, results = []) {
  const calls = [];
  let refreshed = 0;
  let denied = 0;
  const stop = new AbortController();
  await watchWorkspace({
    url, headers, signal: stop.signal, retryMs: 1, idleMs: 100,
    request: async (path, options) => {
      calls.push([path, options.headers]);
      if (!responses.length) stop.abort();
      return responses.shift() ?? new Response(null, { status: 401 });
    },
    refresh: async () => { refreshed++; return results.shift() ?? true; },
    onUnauthorized: () => denied++,
  });
  return { calls, refreshed, denied };
}

test('authenticated chunks, heartbeat, CRLF and duplicates advance once per complete revision', async () => {
  const first = frame('v1').replaceAll('\n', '\r\n');
  const { calls, refreshed, denied } = await run([
    stream(': heartbeat\n\n' + first.slice(0, 12), first.slice(12, -1),
      '\n' + frame('v1') + frame('v2') + frame('v3').slice(0, -1)),
  ]);
  assert.deepEqual(calls, [url, url + '?after=v2'].map(path => [path, { ...headers, Accept: 'text/event-stream' }]));
  assert.equal(refreshed, 2);
  assert.equal(denied, 0);
});

test('snapshot failure keeps the last applied cursor through JSON catch-up and SSE recovery', async () => {
  const { calls, refreshed } = await run([
    stream(frame('v1') + frame('v2') + frame('v3')),
    Response.json({ revision: 'v2' }),
  ], [true, false]);
  assert.deepEqual(calls.map(([path]) => path), [url, url + '?after=v1', url + '?after=v2']);
  assert.equal(calls[1][1].Accept, 'application/json');
  assert.equal(calls[2][1].Accept, 'text/event-stream');
  assert.equal(refreshed, 4);
});

test('old servers returning JSON use the long-poll cursor without repeated snapshots', async () => {
  const { calls, refreshed } = await run(['one', 'one', 'two'].map(revision => Response.json({ revision })));
  assert.equal(refreshed, 2);
  assert.deepEqual(calls.map(([path]) => path), [url, url + '?after=one', url + '?after=one', url + '?after=two']);
});

test('401 and 403 stop subscription and do not read snapshots', async () => {
  for (const status of [401, 403]) {
    const { calls, refreshed, denied } = await run([new Response(null, { status })]);
    assert.equal(calls.length, 1);
    assert.equal(denied, 1);
    assert.equal(refreshed, 0);
  }
});

test('switching workspaces cancels the old stream before the next buffered frame', async () => {
  const stop = new AbortController();
  let refreshed = 0;
  let connection;
  await watchWorkspace({
    url, headers, signal: stop.signal,
    request: async (_, options) => { connection = options.signal; return stream(frame('a') + frame('b')); },
    refresh: async () => { refreshed++; stop.abort(); return true; },
  });
  assert.equal(refreshed, 1);
  assert.equal(connection.aborted, true);
});

test('idle stream times out and retries over JSON', { timeout: 1500 }, async () => {
  const stop = new AbortController();
  const accepts = [];
  await watchWorkspace({
    url, headers, signal: stop.signal, retryMs: 1, idleMs: 20,
    request: async (_, { signal, headers }) => {
      accepts.push(headers.Accept);
      if (accepts.length > 1) {
        stop.abort();
        return Response.json({ revision: 'r' });
      }
      return new Response(new ReadableStream({
        start(controller) { signal.addEventListener('abort', () => controller.error(signal.reason)); },
      }), { headers: { 'Content-Type': 'text/event-stream' } });
    },
    refresh: async () => true,
  });
  assert.deepEqual(accepts, ['text/event-stream', 'application/json']);
});

test('empty or truncated first frame triggers snapshot and JSON catch-up from the last applied revision', async () => {
  for (const interrupted of [stream(), stream(frame('partial').slice(0, -1))]) {
    const { calls, refreshed } = await run([
      stream(frame('v1')), interrupted, Response.json({ revision: 'v2' }),
    ]);
    assert.deepEqual(calls.map(([path, options]) => [path, options.Accept]), [
      [url, 'text/event-stream'],
      [url + '?after=v1', 'text/event-stream'],
      [url + '?after=v1', 'application/json'],
      [url + '?after=v2', 'text/event-stream'],
    ]);
    assert.equal(refreshed, 3);
  }
});
