#!/usr/bin/env node
/**
 * Deterministic installer builder for `TocOperations@3.7.0`
 * (富途女子冠军赛 · 清水湾自调度与政警协同压力测试 Overlay).
 *
 * Verifies the `TocOperations@3.4.0` baseline installation digests, applies
 * `addClearwaterOverlay`, validates all R1–R8 Ontology governance rules via
 * `lintOntologyDocument`, verifies self-contained `implementation.mjs` loading,
 * and writes an isolated `ontology-installation-v1` directory.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { lintOntologyDocument } from '../scripts/lint-ontology.mjs';
import { addClearwaterOverlay, registerClearwaterHandlers } from './model.mjs';

const DEFAULT_SOURCE = fileURLToPath(new URL('..', import.meta.url));

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b, 'en'))
        .map(([k, v]) => [k, canonical(v)]),
    );
  }
  return value;
}

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const digestDoc = (document) => sha(JSON.stringify(canonical(document)));
const json = (object) => `${JSON.stringify(object, null, 2)}\n`;

export async function buildClearwater(sourceDir = DEFAULT_SOURCE, outputDir) {
  assert(outputDir, 'Output directory is required');
  const manifest = JSON.parse(await readFile(resolve(sourceDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.format, 'ontology-installation-v1');
  assert.equal(manifest.definition, 'toc-ontology.package.json');
  assert.equal(manifest.implementation.file, 'implementation.mjs');

  const pkg = JSON.parse(await readFile(resolve(sourceDir, manifest.definition), 'utf8'));
  const implBytes = await readFile(resolve(sourceDir, manifest.implementation.file));

  assert.equal(pkg.format, 'eigos-ontology-package-v1');
  assert.equal(pkg.ontology, 'TocOperations');
  assert.equal(pkg.document.id, 'TocOperations');
  assert.equal(pkg.version, pkg.document.version);
  assert.equal(pkg.digest, digestDoc(pkg.document), 'Source ontology digest mismatch');
  assert.equal(manifest.definitionDigest, pkg.digest, 'Source manifest digest mismatch');
  assert.equal(manifest.implementation.sha256, sha(implBytes), 'Source implementation digest mismatch');
  assert(!pkg.document.objectTypes.some((t) => t.apiName === 'AgencyCoordinationTicket'), 'Clearwater overlay already installed');

  addClearwaterOverlay(pkg.document);
  pkg.document.version = pkg.version = '3.7.0';

  // Verify uniqueness across all definition lists
  for (const list of ['objectTypes', 'linkTypes', 'actionTypes', 'functionTypes', 'agentProfiles']) {
    const names = (pkg.document[list] || []).map((row) => row.apiName);
    assert.equal(names.length, new Set(names).size, `Duplicate apiName in ${list}`);
  }

  // Enforce all R1-R8 Palantir Foundry & MDN Forge Ontology lint rules
  const lintResult = lintOntologyDocument(pkg.document);
  assert.equal(lintResult.ok, true);

  // Enforce strict R8 PII exclusion on GovPoliceLiaisonCopilot
  const liaisonProfile = pkg.document.agentProfiles.find((p) => p.apiName === 'GovPoliceLiaisonCopilot');
  assert.ok(liaisonProfile, 'Missing GovPoliceLiaisonCopilot');
  for (const forbidden of ['Person', 'Player', 'HotelStay', 'ChannelMessage']) {
    assert.ok(!liaisonProfile.objects.includes(forbidden), `R8 violation: GovPoliceLiaisonCopilot must exclude ${forbidden}`);
  }

  // Enforce R6 unconfirmed observation literal on CorridorControlDirective creation
  const recordDirectiveAct = pkg.document.actionTypes.find((a) => a.apiName === 'RecordCorridorControlDirective');
  assert.deepEqual(
    recordDirectiveAct.rules[0].properties.confirmationState,
    { literal: 'unconfirmed' },
    'R6: RecordCorridorControlDirective must write confirmationState=unconfirmed',
  );

  // Inject self-contained Clearwater handler bundle into implementation.mjs
  const originalImpl = implBytes.toString('utf8');
  const hook = '  return {\n    handlers,';
  assert.equal(originalImpl.split(hook).length, 2, 'Unexpected handler registry structure in implementation.mjs');
  const implementation = originalImpl.replace(
    hook,
    () => `  (${registerClearwaterHandlers.toString()})(handlers);\n${hook}`,
  );

  // Self-contained data URL import check (identical to MDN installation loader)
  const loadedModule = await import(
    `data:text/javascript;base64,${Buffer.from(implementation).toString('base64')}`,
  );
  const reg = await loadedModule.register({});
  for (const fn of pkg.document.functionTypes) {
    assert.equal(typeof reg.handlers.get(fn.apiName), 'function', `Missing handler for ${fn.apiName}`);
  }

  manifest.publicSkills = [
    ...(manifest.publicSkills || []),
    {
      id: 'toc-clearwater-gov-police-liaison',
      name: 'Clearwater Chokepoint & Gov-Police Liaison Copilot',
      description: 'Zero-PII dual-fleet triage, clubhouse spillback prevention, and HKPF/TD liaison SLA tracking for Clearwater Bay tournament operations',
      tags: ['toc', 'clearwater', 'golf', 'hkpf', 'liaison', 'stress-test'],
    },
  ];
  manifest.definitionDigest = pkg.digest = digestDoc(pkg.document);
  manifest.implementation.sha256 = sha(implementation);

  await mkdir(outputDir, { mode: 0o700 });
  const put = (file, content) => writeFile(resolve(outputDir, file), content, { flag: 'wx', mode: 0o600 });
  await put(manifest.definition, json(pkg));
  await put(manifest.implementation.file, implementation);
  await put('manifest.json', json(manifest));

  return {
    ontology: pkg.ontology,
    version: pkg.version,
    definitionDigest: pkg.digest,
    implementationSha256: manifest.implementation.sha256,
    counts: {
      objectTypes: pkg.document.objectTypes.length,
      linkTypes: pkg.document.linkTypes.length,
      functionTypes: pkg.document.functionTypes.length,
      actionTypes: pkg.document.actionTypes.length,
      agentProfiles: pkg.document.agentProfiles.length,
    },
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2);
  assert(args.length === 1 || args.length === 2, 'Usage: node foundry/clearwater/build.mjs [source-dir] <new-output-dir>');
  const [src, out] = args.length === 2 ? args : [DEFAULT_SOURCE, args[0]];
  console.log(JSON.stringify(await buildClearwater(src, out), null, 2));
}
