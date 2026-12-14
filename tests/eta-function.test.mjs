import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from '../foundry/traffic/build.mjs';
import { evaluateTrafficEta, definition } from '../foundry/traffic/eta.mjs';

const observation = Object.freeze({
  routeKey: '0123456789abcdef'.repeat(4), provider: 'google_routes',
  observedAt: '2026-12-14T08:00:00.000Z', trafficSeconds: 2100, staticSeconds: 1800,
});
const start = Date.parse(observation.observedAt);

test('ETA uses observation time, signed delays and a five-minute review threshold', t => {
  t.mock.method(Date, 'now', () => start + 179999);
  assert.deepEqual(evaluateTrafficEta(observation), {
    ...observation, state: 'current', etaAt: '2026-12-14T08:35:00.000Z',
    expiresAt: '2026-12-14T08:03:00.000Z', delaySeconds: 300, needsReview: true,
  });
  for (const delta of [-1, 0, 299, 301]) {
    const value = evaluateTrafficEta({ ...observation, provider: 'hk_td', trafficSeconds: 1800 + delta,
      observedAt: '2026-12-14T08:00:00.000000+00:00' });
    assert.equal(value.provider, 'hk_td');
    assert.equal(value.delaySeconds, delta);
    assert.equal(value.needsReview, delta >= 300);
  }
});

test('expired and future observations cannot leak ETA or trigger a delay review', t => {
  for (const [offset, state] of [[180000, 'expired'], [-1, 'invalid']]) {
    const clock = t.mock.method(Date, 'now', () => start + offset);
    const result = evaluateTrafficEta(observation);
    assert.equal(result.state, state);
    for (const field of ['trafficSeconds', 'staticSeconds', 'delaySeconds', 'etaAt']) {
      assert.equal(result[field], null);
    }
    assert.equal(result.needsReview, false);
    clock.mock.restore();
  }
});

test('malformed, out-of-bounds or identifying input is rejected', () => {
  for (const patch of [
    { routeKey: 'ABC' }, { trafficSeconds: 0 }, { trafficSeconds: true },
    { staticSeconds: 86401 }, { trafficSeconds: 2.1 }, { provider: 'osrm' },
    { observedAt: '2026-02-30T00:00:00Z' }, { observedAt: '2026-12-14T08:00:00' },
    { observedAt: '2026-12-14T08:00:00+08:00' }, { person: 'test' },
  ]) assert.throws(() => evaluateTrafficEta({ ...observation, ...patch }), /Invalid traffic/);
});

const source = fileURLToPath(new URL('../foundry/', import.meta.url));
const files = ['manifest.json', 'toc-ontology.package.json', 'implementation.mjs'];
const read = (root, name) => readFile(join(root, name), 'utf8');
const bundle = root => Promise.all(files.map(name => read(root, name)));
const sha = value => createHash('sha256').update(value).digest('hex');
async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), 'toc-eta-test-'));
  t.after(() => rm(dir, { recursive: true }));
  return dir;
}

test('build preserves the source, binds the new handler and only extends the verified solution', async t => {
  const dir = await workspace(t);
  const before = await bundle(source);
  const next = join(dir, 'installation');
  const result = await build(source, next);
  assert.deepEqual(await bundle(source), before);
  const [manifestText, pkgText, code] = await bundle(next);
  const manifest = JSON.parse(manifestText);
  const pkg = JSON.parse(pkgText);
  const original = JSON.parse(before[1]);
  assert.equal(result.version, '3.4.1');
  assert.equal(pkg.version, result.version);
  assert.equal(pkg.document.version, result.version);
  assert.notEqual(original.digest, pkg.digest);
  assert.equal(pkg.digest, manifest.definitionDigest);
  assert.equal(result.implementationSha256, sha(code));
  const expected = JSON.parse(before[0]);
  expected.definitionDigest = result.definitionDigest;
  expected.implementation.sha256 = sha(code);
  assert.deepEqual(manifest, expected);
  assert.deepEqual(pkg.document.functionTypes.pop(), definition);
  pkg.digest = original.digest;
  pkg.version = pkg.document.version = original.version;
  assert.deepEqual(pkg, original);
  const registry = async root => (await import(pathToFileURL(join(root, 'implementation.mjs')))).register({});
  const prior = await registry(source);
  const extended = await registry(next);
  assert.deepEqual([...extended.handlers.keys()], [...prior.handlers.keys(), definition.apiName]);
  assert.deepEqual([...extended.effects.keys()], [...prior.effects.keys()]);
  assert.deepEqual(extended.agentInstructions, prior.agentInstructions);
  t.mock.method(Date, 'now', () => start);
  assert.deepEqual(await extended.handlers.get(definition.apiName)(observation), evaluateTrafficEta(observation));
  await assert.rejects(build(source, next), { code: 'EEXIST' });
  await assert.rejects(build(next, join(dir, 'duplicate')), /already exists/);
});

test('unverified implementations and definitions never produce an output directory', async t => {
  const dir = await workspace(t);
  const input = join(dir, 'input');
  const output = join(dir, 'output');
  await mkdir(input);
  const originals = await bundle(source);
  for (const [index, changed] of [
    [0, JSON.stringify({ ...JSON.parse(originals[0]), definitionDigest: '0'.repeat(64) })],
    [1, originals[1].replace('"id": "TocOperations"', '"id": "Other"')],
    [2, originals[2] + '\n'],
  ]) {
    await Promise.all(files.map((file, i) => writeFile(join(input, file), i === index ? changed : originals[i])));
    await assert.rejects(build(input, output), { code: 'ERR_ASSERTION' });
    await assert.rejects(read(output, files[0]), { code: 'ENOENT' });
  }
});
