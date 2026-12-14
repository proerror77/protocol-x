import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { build as eta } from '../foundry/traffic/build.mjs';
import { build as reviews } from '../foundry/traffic/review-build.mjs';
import { build as context } from '../foundry/traffic/context-build.mjs';
import { build as reconcile } from '../foundry/traffic/reconcile-build.mjs';
import { build } from '../foundry/traffic/vehicle-build.mjs';

const read = async (dir, name) => JSON.parse(await readFile(join(dir, name), 'utf8'));
const vehicle = doc => doc.objectTypes.find(t => t.apiName === 'Vehicle').properties;
const digest = doc => createHash('sha256').update(JSON.stringify(doc, (_, v) =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b, 'en'))) : v
)).digest('hex');

test('3.4.5 derives vehicle assignments without changing the rest of the installation', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'vehicle-contract-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  let src = fileURLToPath(new URL('../foundry/', import.meta.url));
  for (const [i, upgrade] of [eta, reviews, context, reconcile].entries()) {
    const dest = join(dir, String(i));
    await upgrade(src, dest);
    src = dest;
  }
  const output = join(dir, 'next');
  const sourceManifest = await read(src, 'manifest.json');
  const source = await read(src, sourceManifest.definition);
  const result = await build(src, output);
  const manifest = await read(output, 'manifest.json');
  const next = await read(output, manifest.definition);
  assert.equal(result.version, '3.4.5');
  assert.equal(next.version, result.version);
  assert.equal(next.document.version, result.version);
  assert.equal(next.digest, digest(next.document));
  assert.equal(result.definitionDigest, next.digest);
  assert.deepEqual(manifest, {...sourceManifest, definitionDigest:next.digest});
  assert.deepEqual(await readFile(join(output, 'implementation.mjs')), await readFile(join(src, 'implementation.mjs')));
  assert.deepEqual(vehicle(next.document).assignedTransferCount, {
    description:'Derived count of TransferLegs assigned to this Vehicle',
    schema:{type:'integer', minimum:0}, required:false,
    derived:{op:'linked', path:[{link:'transferLegs'}], aggregate:'count'},
    format:{kind:'number', maximumFractionDigits:0},
  });
  delete vehicle(next.document).assignedTransferCount;
  next.document.version = source.document.version;
  assert.deepEqual(next.document, source.document);
  assert.deepEqual(await read(src, sourceManifest.definition), source);
  await assert.rejects(build(src, output), {code:'EEXIST'});
  const invalid = join(dir, 'invalid');
  await assert.rejects(build(output, invalid), /Unsupported baseline/);

  // Recompute digests so each incompatible shape reaches the relationship checks.
  for (const change of [
    doc => { vehicle(doc).assignedTransferCount = null; },
    doc => { doc.linkTypes = doc.linkTypes.filter(l => l.apiName !== 'TransferLegVehicle'); },
    doc => { doc.linkTypes.find(l => l.apiName === 'TransferLegVehicle').to.name = 'unrelated'; },
    doc => { doc.linkTypes.find(l => l.apiName === 'TransferLegVehicle').from.type = 'Session'; },
  ]) {
    const pkg = structuredClone(source);
    change(pkg.document);
    pkg.digest = digest(pkg.document);
    await writeFile(join(src, sourceManifest.definition), JSON.stringify(pkg));
    await writeFile(join(src, 'manifest.json'), JSON.stringify({...sourceManifest, definitionDigest:pkg.digest}));
    await assert.rejects(build(src, invalid), {code:'ERR_ASSERTION'}, 'Must reject the incompatible schema');
  }
  await writeFile(join(src, 'implementation.mjs'), 'modified');
  await assert.rejects(build(src, invalid), /implementation digest mismatch/);
});
