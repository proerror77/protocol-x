import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from '../foundry/hk/build.mjs';

test('HK source independently reproduces the verified 3.1.4 installation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hk-build-test-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const dest = join(root, 'install');
  await build(dest);
  const pkg = JSON.parse(await readFile(join(dest, 'toc-ontology.package.json')));
  assert.equal(pkg.version, '3.1.4');
  assert.equal(pkg.digest, 'c59dd73967bf6c699860ec01bb7d05d32c3fedbb4a9fb1703f6ed6c5a1b9d642');
  await assert.rejects(build(dest), {code: 'EEXIST'});
});
