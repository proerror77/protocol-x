// Build against the selected installation. Never replace its ontology with the workshop definition.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { definition, readTransferContext } from './context-model.mjs';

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

  assert(pkg.document.objectTypes.some(t=>t.apiName==='TrafficReview'), 'Missing review baseline');
  assert(!pkg.document.functionTypes.some(fn=>fn.apiName===definition.apiName), 'Context already installed');
  assert.match(pkg.version, /^3\.(1|4)\.2$/, 'Unsupported baseline');
  const version = pkg.version.replace(/\.2$/, '.3');
  const original = bytes.toString('utf8');
  const hook = '  return {\n    handlers,';
  assert.equal(original.split(hook).length, 2, 'Unexpected handler registry');
  const implementation = original.replace(hook, () =>
    `  handlers.set('${definition.apiName}', ${readTransferContext.toString()});\n${hook}`);
  pkg.document.functionTypes.push(definition);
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
  assert.equal(process.argv.length, 4, 'Usage: node foundry/traffic/context-build.mjs <source> <new-output-dir>');
  console.log(JSON.stringify(await build(process.argv[2], process.argv[3])));
}
