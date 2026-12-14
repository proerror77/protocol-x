// Build against the selected installation. Never replace its ontology with the workshop definition.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
// Serialized as part of the selected installation, without any import-time dependencies.
export function wrapReadContext(original) {
  return async (input, context) => {
    const summary = await original(input, context);
    const leg = await context.objects.read({type:'TransferLeg', id:input.transferId});
    if (leg.revision !== summary.revision || leg.properties.eventId !== summary.eventId ||
        leg.ref.id !== summary.transferId) throw Error('Transfer changed during reconciliation read');
    const nonPassenger = leg.properties.nonPassenger === true && leg.properties.reportedPassengers === 0;
    return {...summary, nonPassenger, passengers:nonPassenger ? 0 : summary.passengers};
  };
}

// Same canonical JSON ordering as foundry/scripts/build-package.mjs.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort((a, b) => a.localeCompare(b, 'en'))
    .map(key => [key, canonical(value[key])]));
}
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = document => sha(JSON.stringify(canonical(document)));
const json = object => JSON.stringify(object, null, 2) + '\n';

export async function build(source, output) {
  const manifest = JSON.parse(await readFile(resolve(source, 'manifest.json'), 'utf8'));
  assert.equal(manifest.format, 'ontology-installation-v1');
  assert.equal(manifest.definition, 'toc-ontology.package.json');
  assert.equal(manifest.implementation.file, 'implementation.mjs');
  const pkg = JSON.parse(await readFile(resolve(source, manifest.definition), 'utf8'));
  const bytes = await readFile(resolve(source, manifest.implementation.file));
  assert.equal(pkg.format, 'eigos-ontology-package-v1');
  assert.equal(pkg.ontology, 'TocOperations');
  assert.equal(pkg.document.id, pkg.ontology);
  assert.equal(pkg.version, pkg.document.version);
  assert.equal(pkg.digest, digest(pkg.document), 'Source ontology digest mismatch');
  assert.equal(manifest.definitionDigest, pkg.digest, 'Source manifest digest mismatch');
  assert.equal(manifest.implementation.sha256, sha(bytes), 'Source implementation digest mismatch');

  assert.match(pkg.version, /^3\.(1|4)\.3$/, 'Unsupported baseline');
  const version = pkg.version.replace(/\.3$/, '.4');
  const leg = pkg.document.objectTypes.find(t=>t.apiName==='TransferLeg');
  const context = pkg.document.functionTypes.find(fn=>fn.apiName==='ReadTransferContext');
  assert(leg && context && !leg.properties.nonPassenger && !leg.properties.reportedPassengers &&
    !context.returns.properties.nonPassenger, 'Missing or incompatible transfer context');
  assert.equal(leg.properties.passengers.schema.minimum, 1);
  assert.equal(context.returns.properties.passengers.minimum, 1);
  const actual = {type:'integer', minimum:0};
  leg.properties.nonPassenger = {description:'Non-passenger field response verified by a committed receipt',
    schema:{type:'boolean'}, required:false};
  leg.properties.reportedPassengers = {description:'Reported headcount independent of required resource capacity',
    schema:actual, required:false};
  context.returns.properties.passengers = actual;
  context.returns.properties.nonPassenger = {type:'boolean'};
  context.returns.required.push('nonPassenger');
  const original = bytes.toString('utf8');
  const hook = '  return {\n    handlers,';
  assert.equal(original.split(hook).length, 2, 'Unexpected handler registry');
  const implementation = original.replace(hook, () =>
    `  if (typeof handlers.get('ReadTransferContext') !== 'function') throw Error('Missing context handler');\n` +
    `  handlers.set('ReadTransferContext', (${wrapReadContext.toString()})(handlers.get('ReadTransferContext')));\n${hook}`);
  for (const list of ['objectTypes','linkTypes','actionTypes','functionTypes']) {
    const names = pkg.document[list].map(row=>row.apiName);
    assert.equal(names.length, new Set(names).size, 'Duplicate definition in '+list);
  }
  // Check the same self-contained import contract used by the MDN installation loader.
  const module = await import('data:text/javascript;base64,' + Buffer.from(implementation).toString('base64'));
  const { handlers } = await module.register({});
  for (const fn of pkg.document.functionTypes) assert.equal(typeof handlers.get(fn.apiName), 'function', fn.apiName);

  pkg.document.version = pkg.version = version;
  manifest.definitionDigest = pkg.digest = digest(pkg.document);
  manifest.implementation.sha256 = sha(implementation);
  // Require an entirely new directory. Write the manifest last so incomplete builds cannot be loaded.
  await mkdir(output, { mode: 0o700 });
  const put = (file, data) => writeFile(resolve(output, file), data, { flag: 'wx', mode: 0o600 });
  await put(manifest.definition, json(pkg));
  await put(manifest.implementation.file, implementation);
  await put('manifest.json', json(manifest));
  return { version, definitionDigest: pkg.digest, implementationSha256: manifest.implementation.sha256 };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  assert.equal(process.argv.length, 4, 'Usage: node foundry/traffic/reconcile-build.mjs <source> <new-output-dir>');
  console.log(JSON.stringify(await build(process.argv[2], process.argv[3])));
}
