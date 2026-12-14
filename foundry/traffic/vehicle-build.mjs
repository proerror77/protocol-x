// Build against the selected installation. Never replace its ontology with the workshop definition.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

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

  assert.equal(pkg.version, '3.4.4', 'Unsupported baseline');
  const version = '3.4.5';
  const {objectTypes, linkTypes} = pkg.document;
  const vehicles = objectTypes.filter(t => t.apiName === 'Vehicle');
  assert.equal(vehicles.length, 1, 'Expected exactly one Vehicle type');
  const {properties} = vehicles[0];
  assert(!Object.hasOwn(properties, 'assignedTransferCount'), 'Vehicle count already defined');
  const links = linkTypes.filter(t => t.apiName === 'TransferLegVehicle');
  assert.equal(links.length, 1, 'Expected exactly one TransferLegVehicle link');
  assert.deepEqual(links[0].from, {type:'TransferLeg', name:'vehicle', cardinality:'one'});
  assert.deepEqual(links[0].to, {type:'Vehicle', name:'transferLegs', cardinality:'many'});
  properties.assignedTransferCount = {
    description:'Derived count of TransferLegs assigned to this Vehicle',
    schema:{type:'integer', minimum:0}, required:false,
    derived:{op:'linked', path:[{link:'transferLegs'}], aggregate:'count'},
    format:{kind:'number', maximumFractionDigits:0},
  };

  pkg.document.version = pkg.version = version;
  manifest.definitionDigest = pkg.digest = digest(pkg.document);
  // Require an entirely new directory. Write the manifest last so incomplete builds cannot be loaded.
  await mkdir(output, { mode: 0o700 });
  const put = (file, data) => writeFile(resolve(output, file), data, { flag: 'wx', mode: 0o600 });
  await put(manifest.definition, json(pkg));
  await put(manifest.implementation.file, bytes);
  await put('manifest.json', json(manifest));
  return { version, definitionDigest: pkg.digest, implementationSha256: manifest.implementation.sha256 };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  assert.equal(process.argv.length, 4, 'Usage: node foundry/traffic/vehicle-build.mjs <source> <new-output-dir>');
  console.log(JSON.stringify(await build(process.argv[2], process.argv[3])));
}
