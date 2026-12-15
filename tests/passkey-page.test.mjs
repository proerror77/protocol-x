import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

// Decode the actual HTML literal with Python, without importing the server or running a database.
const html = execFileSync('python3', ['-c', `
import ast, sys
module = ast.parse(open(sys.argv[1], encoding='utf8').read())
print(next(ast.literal_eval(node.value) for node in module.body if isinstance(node, ast.Assign)
           and node.targets[0].id == "WEB_PASSKEY_HTML"))
`, fileURLToPath(new URL('../app/field_passkeys.py', import.meta.url))], { encoding: 'utf8' });
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const opened = 1800000000000;

function page({ started, mode = 'login', state = 'v2_' + 'x'.repeat(64), delayAt } = {}) {
  let now = opened;
  const calls = [];
  const callbacks = [];
  const events = {};
  const params = new URLSearchParams({ state, mode });
  if (started !== undefined) params.set('started_ms', started);
  function element() {
    return {
      classList: new Set(), hidden: true,
      addEventListener(type, handler) { this[type] = handler; },
      removeAttribute(name) { delete this[name]; },
    };
  }
  const nodes = { title: element(), action: element(), status: element(), remaining: element(), returnBtn: element() };
  nodes.returnBtn.classList.remove = name => nodes.returnBtn.classList.delete(name);
  nodes.returnBtn.classList.add('hidden');
  const listen = (type, handler) => { events[type] = handler; };
  function step(name) {
    calls.push(name);
    if (name === delayAt) now += 300000;
  }
  const credential = async () => {
    step('credential');
    return { rawId: new ArrayBuffer(1), response: {} };
  };
  const location = { search: '?' + params, hash: '#' + 'i'.repeat(43), replace: url => callbacks.push(url) };
  runInNewContext(script, {
    window: { location, PublicKeyCredential: {}, addEventListener: listen },
    navigator: { credentials: { get: credential, create: credential } },
    document: { getElementById: id => nodes[id], addEventListener: listen },
    history: { replaceState() {} },
    location,
    Date: { now: () => now }, URLSearchParams, AbortController, atob, btoa,
    setInterval(fn) { events.tick = fn; return 1; },
    clearInterval() { delete events.tick; },
    async fetch(url) {
      const stage = url.split('/').pop();
      step(stage);
      const body = stage === 'options'
        ? { ceremony: 'test', options: { challenge: 'YQ', user: { id: 'YQ' } } }
        : { state, handoff_code: 'h'.repeat(43) };
      return { ok: true, json: async () => body };
    },
  });
  return { ...nodes, calls, callbacks, events, advance(ms) { now += ms; } };
}

test('v2 counts from app launch, and expired pages cannot request a ceremony', async () => {
  const p = page({ started: opened - 290000 });
  assert.match(p.remaining.textContent, /10 秒/);
  p.advance(10000);
  p.events.pageshow();
  assert.match(p.status.textContent, /已过期.*返回 Protocol X.*重新/);
  assert.equal(p.action.disabled, true);
  await p.action.click();
  assert.deepEqual(p.calls, []);
  for (const started of [opened - 3600000, opened + 1000, 'invalid']) {
    const stale = page({ started });
    assert.equal(stale.action.disabled, true);
    assert.match(stale.status.textContent, /已过期/);
  }
});

test('older v2 uses page-open time and rechecks when suspended timers missed the deadline', async () => {
  const p = page();
  p.advance(3600000);
  await p.action.click();
  assert.deepEqual(p.calls, []);
  assert.match(p.status.textContent, /已过期/);
});

test('login and registration stop after any async step crosses the app deadline', async () => {
  const steps = ['options', 'credential', 'verify'];
  for (const mode of ['login', 'register']) {
    for (const [index, delayAt] of steps.entries()) {
      const p = page({ mode, delayAt });
      await p.action.click();
      assert.deepEqual(p.calls, steps.slice(0, index + 1));
      assert.deepEqual(p.callbacks, []);
      assert.match(p.status.textContent, /已过期/);
    }
  }
});

test('manual return expires at the earlier of grant and app deadlines', async () => {
  for (const lifetime of [120000, 5000]) {
    const p = page({ started: lifetime === 5000 ? opened - 295000 : opened });
    await p.action.click();
    assert.match(p.callbacks[0], /^protocolx:\/\/passkey-callback/);
    assert.equal(p.returnBtn.href, p.callbacks[0]);
    p.advance(lifetime - 1);
    p.events.tick();
    assert.match(p.status.textContent, /验证成功/);
    p.advance(1);
    let blocked = false;
    p.returnBtn.click({ preventDefault() { blocked = true; } });
    assert.equal(blocked, true);
    assert.equal(p.returnBtn.href, undefined);
    assert.equal(p.returnBtn.classList.has('hidden'), true);
    assert.match(p.status.textContent, /已过期/);
  }
});

test('legacy sign-in keeps its package-specific redirect and has no v2 launch limit', async () => {
  const p = page({ state: 'old_launcher_state123', started: opened - 3600000 });
  assert.equal(p.remaining.hidden, true);
  await p.action.click();
  assert.match(p.callbacks[0], /^intent:\/\/passkey-callback.*;package=com\.mandonothing\.ops;end$/);
  p.advance(120000);
  p.events.visibilitychange();
  assert.equal(p.returnBtn.href, undefined);
});
