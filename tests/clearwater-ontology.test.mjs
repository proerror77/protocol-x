import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildClearwater } from '../foundry/clearwater/build.mjs';
import {
  createClearwaterSandbox,
  runFourWaveStressReport,
  startSandboxServer,
} from '../foundry/clearwater/sandbox-gateway.mjs';

const foundryRoot = fileURLToPath(new URL('../foundry/', import.meta.url));

test('buildClearwater produces verified TocOperations@3.7.0 package, preserves 3.4.0 prefix, and rejects tampering', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'cw-build-test-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));

  const out = join(tmp, 'cw-370');
  const basePkg = JSON.parse(await readFile(join(foundryRoot, 'toc-ontology.package.json'), 'utf8'));
  const res = await buildClearwater(foundryRoot, out);

  assert.equal(res.ontology, 'TocOperations');
  assert.equal(res.version, '3.7.0');

  const manifest = JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8'));
  const nextPkg = JSON.parse(await readFile(join(out, 'toc-ontology.package.json'), 'utf8'));
  const implBytes = await readFile(join(out, 'implementation.mjs'));

  assert.equal(res.definitionDigest, manifest.definitionDigest);
  assert.equal(res.definitionDigest, nextPkg.digest);
  assert.equal(manifest.implementation.sha256, createHash('sha256').update(implBytes).digest('hex'));

  // Additive preservation of baseline objectTypes & linkTypes
  assert.equal(
    nextPkg.document.objectTypes.slice(0, basePkg.document.objectTypes.length).map((o) => o.apiName).join(','),
    basePkg.document.objectTypes.map((o) => o.apiName).join(','),
  );
  assert.deepEqual(
    nextPkg.document.linkTypes.slice(0, basePkg.document.linkTypes.length),
    basePkg.document.linkTypes,
  );

  // Refuse overwriting existing directory or re-applying onto 3.7.0
  await assert.rejects(buildClearwater(foundryRoot, out), { code: 'EEXIST' });
  await assert.rejects(buildClearwater(out, join(tmp, 'dup')), /already installed/);

  // Refuse tampered implementation digest
  const corruptedSrc = join(tmp, 'corrupt-src');
  await buildClearwater(foundryRoot, corruptedSrc);
  await writeFile(join(corruptedSrc, 'implementation.mjs'), 'tampered');
  await assert.rejects(buildClearwater(corruptedSrc, join(tmp, 'from-corrupt')), /digest mismatch/);
});

test('EvaluateTeeTimeRisk classifies non-player, safe, tight, warmup_compressed, and teetime_breach accurately', async (t) => {
  const box = await createClearwaterSandbox();
  t.after(() => box.cleanup());

  const evalRisk = (args) => box.runtime.callFunction('EvaluateTeeTimeRisk', args);

  const nonPlayer = await evalRisk({
    pickupIso: '2027-03-06T00:00:00.000Z',
    baseDriveMinutes: 28,
    corridorDelayMinutes: 20,
    teeTimeIso: null,
  });
  assert.equal(nonPlayer.riskLevel, 'non_player');
  assert.equal(nonPlayer.teeTimeBreach, false);

  const safe = await evalRisk({
    pickupIso: '2027-03-06T00:00:00.000Z',
    baseDriveMinutes: 28,
    corridorDelayMinutes: 0,
    teeTimeIso: '2027-03-06T01:40:00.000Z', // 72m margin
  });
  assert.equal(safe.marginToTeeMinutes, 72);
  assert.equal(safe.riskLevel, 'safe');

  const compressed = await evalRisk({
    pickupIso: '2027-03-06T00:00:00.000Z',
    baseDriveMinutes: 28,
    corridorDelayMinutes: 22,
    teeTimeIso: '2027-03-06T01:25:00.000Z', // 35m margin (<50, >=20)
  });
  assert.equal(compressed.marginToTeeMinutes, 35);
  assert.equal(compressed.warmUpCompressed, true);
  assert.equal(compressed.teeTimeBreach, false);
  assert.equal(compressed.riskLevel, 'warmup_compressed');

  const breach = await evalRisk({
    pickupIso: '2027-03-06T00:00:00.000Z',
    baseDriveMinutes: 28,
    corridorDelayMinutes: 30,
    teeTimeIso: '2027-03-06T01:10:00.000Z', // 12m margin (<20)
  });
  assert.equal(breach.marginToTeeMinutes, 12);
  assert.equal(breach.teeTimeBreach, true);
  assert.equal(breach.riskLevel, 'teetime_breach');
});

test('Liaison Desk role guards and R8 zero-PII brief isolation hold across all 4 stress waves', async () => {
  const report = await runFourWaveStressReport();

  assert.equal(report.ontology, 'TocOperations@3.7.0');
  assert.equal(report.wavesExecuted, 4);

  // Wave 1 & 2 prove unmitigated crisis detection
  assert.ok(report.scorecard.wave1_uncoordinatedSurge.clubhouseSpillbackVehicles >= 10);
  assert.ok(report.scorecard.wave2_hkpfTidalCrisisUnmitigated.chokepointOverloadVehicles >= 10);
  assert.ok(report.scorecard.wave2_hkpfTidalCrisisUnmitigated.lpgaTeeTimeBreaches >= 8);

  // Wave 3 & 4 prove dual-fleet holding triage + HKPF liaison green-wave eliminates spillback & tee-time breaches
  assert.equal(report.scorecard.wave3_afterDualFleetTriageAndLiaisonGreenWave.clubhouseSpillbackVehicles, 0);
  assert.equal(report.scorecard.wave3_afterDualFleetTriageAndLiaisonGreenWave.chokepointOverloadVehicles, 0);
  assert.equal(report.scorecard.wave3_afterDualFleetTriageAndLiaisonGreenWave.lpgaTeeTimeBreaches, 0);
  assert.equal(report.scorecard.wave4_afterBlindspotQrfAndFsdEmsHoldRecovery.clubhouseSpillbackVehicles, 0);
  assert.equal(report.scorecard.wave4_afterBlindspotQrfAndFsdEmsHoldRecovery.lpgaTeeTimeBreaches, 0);
  assert.equal(report.scorecard.wave4_afterBlindspotQrfAndFsdEmsHoldRecovery.coordinationTicketsClosed, 2);

  // Governance & R8 audit assertions
  assert.equal(report.governanceAudit.r8ZeroPiiVerified, true);
  assert.equal(report.governanceAudit.piiLeakCountInAgencyTickets, 0);
  assert.ok(report.governanceAudit.guardRejections >= 2);
  assert.ok(report.governanceAudit.revisionConflicts >= 1);
});

test('Loopback Sandbox HTTP Gateway serves Foundry contract and interactive wave/ticket mutations', async (t) => {
  const token = 'unit-test-clearwater-token';
  const started = await startSandboxServer({ port: 0, token });
  const addr = started.server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  t.after(async () => {
    await new Promise((r) => started.server.close(r));
    await started.box.cleanup();
  });

  const health = await (await fetch(`${baseUrl}/health`)).json();
  assert.equal(health.version, '3.7.0');
  assert.equal(health.ontologyRelease, started.release);

  // Unauthorized request rejected
  const unauth = await fetch(`${baseUrl}/clearwater/summary`);
  assert.equal(unauth.status, 401);

  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const w2 = await (
    await fetch(`${baseUrl}/clearwater/wave`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ wave: 2 }),
    })
  ).json();
  assert.equal(w2.currentWave, 2);
  assert.equal(w2.pressure.controlMode, 'tidal_single_lane');

  // Create and step a Liaison Coordination Ticket via HTTP
  const afterCreate = await (
    await fetch(`${baseUrl}/clearwater/ticket`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ op: 'create_priority_wave' }),
    })
  ).json();
  const ticket = afterCreate.tickets[0];
  assert.equal(ticket.ticketState, 'draft_requested');

  const afterRelay = await (
    await fetch(`${baseUrl}/clearwater/ticket`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ op: 'advance', ticketId: ticket.id, step: 'relay' }),
    })
  ).json();
  assert.equal(afterRelay.tickets.find((x) => x.id === ticket.id).ticketState, 'relayed_to_agency');
});
