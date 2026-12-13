#!/usr/bin/env node
/**
 * Unit tests for TOC Foundry Solution (`TocOperations@3.4.0`) implementation handlers,
 * Ontology v3.0.0 schema contracts, lint rules, Scenario decisions, and manifest/package digests.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { register, responseState } from '../implementation.mjs';
import { lintOntologyDocument } from './lint-ontology.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

async function main() {
  const manifest = JSON.parse(await readFile(resolve(ROOT, 'manifest.json'), 'utf8'));
  const pkg = JSON.parse(await readFile(resolve(ROOT, manifest.definition), 'utf8'));
  const implBytes = await readFile(resolve(ROOT, manifest.implementation.file));

  assert.equal(manifest.format, 'ontology-installation-v1');
  assert.equal(pkg.format, 'eigos-ontology-package-v1');
  assert.equal(pkg.ontology, 'TocOperations');
  assert.equal(pkg.version, '3.4.0');
  assert.equal(manifest.definitionDigest, pkg.digest);
  assert.equal(
    createHash('sha256').update(implBytes).digest('hex'),
    manifest.implementation.sha256,
  );

  // 0. Run ontology linter + verify v3.0.0 structure
  const doc = pkg.document;
  const lintRes = lintOntologyDocument(doc);
  assert.equal(lintRes.ok, true);

  const objectNames = new Set(doc.objectTypes.map((o) => o.apiName));
  for (const requiredObj of [
    'Event',
    'Person',
    'EventMembership',
    'Vehicle',
    'Site',
    'Room',
    'Flight',
    'InformationRequirement', 'RouteImpact', 'OperationalResponse',
    'FlightObservation',
    'TakObservation',
    'TransferLeg',
    'ArrivalPlan',
    'Player',
    'ArrivalPassenger',
    'HotelStay',
    'ChannelMessage',
    'Session',
    'TransferLegDispatchStateLog',
    'ArrivalPlanReceptionStageLog',
    'SessionSessionStateLog',
    'OntologyScenario',
  ]) {
    assert.ok(objectNames.has(requiredObj), `Missing ObjectType ${requiredObj}`);
  }

  // Verify sharedProperties & valueTypes
  const sharedNames = new Set((doc.sharedProperties ?? []).map((p) => p.apiName));
  for (const sp of ['eventId', 'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt', 'recordedAt', 'confirmationState']) {
    assert.ok(sharedNames.has(sp), `Missing sharedProperty ${sp}`);
  }
  const vtNames = new Set((doc.valueTypes ?? []).map((v) => v.apiName));
  for (const vt of ['FlightNumber', 'LocalDate', 'HkLocalTime', 'E164Phone', 'IataAirport', 'Latitude', 'Longitude']) {
    assert.ok(vtNames.has(vt), `Missing valueType ${vt}`);
  }

  // Verify removed anti-patterns
  const actionNames = new Set(doc.actionTypes.map((a) => a.apiName));
  assert.ok(!actionNames.has('ConfirmHotelReservation'), 'ConfirmHotelReservation must be removed in v3.0.0');
  assert.ok(actionNames.has('ConfirmCheckIn'), 'ConfirmCheckIn must exist in v3.0.0');
  assert.ok(actionNames.has('ReplaceVehicle'), 'ReplaceVehicle must exist in v3.0.1');
  assert.ok(actionNames.has('ReassignDriver'), 'ReassignDriver must exist in v3.0.1');

  // Verify reservation allocation schema matches @mdn-foundry/engine v0.3.0 resource-reservations.js (forAction)
  for (const resAction of ['AssignVehicle', 'ReplaceVehicle', 'BookSessionRoom', 'RebookSessionRoom']) {
    const act = doc.actionTypes.find((a) => a.apiName === resAction);
    assert.deepEqual(
      act?.parameters?.properties?.allocations?.items?.required,
      ['allocation', 'resource', 'start', 'end'],
      `${resAction}.allocations must match engine v0.3.0 { allocation, resource, start, end }`,
    );
    assert.equal(
      act?.parameters?.properties?.allocations?.items?.properties?.resource?.type,
      'object',
      `${resAction}.allocations[].resource must be objectRefSchema ({ type, id })`,
    );
  }

  const transferObj = doc.objectTypes.find((o) => o.apiName === 'TransferLeg');
  assert.ok(!transferObj.properties.route && !transferObj.properties.playerName, 'TransferLeg must not have route/playerName');
  const planObj = doc.objectTypes.find((o) => o.apiName === 'ArrivalPlan');
  for (const banned of ['hotelName', 'hotelConfirmed', 'latestCheckIn', 'flightNumber', 'flightDate', 'driverActor']) {
    assert.ok(!planObj.properties[banned], `ArrivalPlan must not have denormalized field ${banned}`);
  }

  // Verify triple Machinery + subprocess linkage
  const transferLog = doc.objectTypes.find((o) => o.apiName === 'TransferLegDispatchStateLog');
  assert.deepEqual(transferLog.machinery.subprocesses, [
    { link: 'arrivalPlan', process: 'ArrivalPlanReceptionStageLog' },
  ]);
  const sessionLog = doc.objectTypes.find((o) => o.apiName === 'SessionSessionStateLog');
  assert.ok(sessionLog?.machinery, 'SessionSessionStateLog must define machinery');

  // Verify DispatchCopilot least-privilege (no Person, Player, HotelStay)
  const copilot = doc.agentProfiles.find((p) => p.apiName === 'DispatchCopilot');
  for (const excluded of ['Person', 'Player', 'HotelStay']) {
    assert.ok(!copilot.objects.includes(excluded), `DispatchCopilot must NOT expose PII object ${excluded}`);
  }

  const reg = await register({});

  // 1. Reception window calculation
  const win = await reg.handlers.get('CalculateReceptionWindow')({
    flightStatus: 'estimated',
    anchorIso: '2026-11-28T10:00:00.000Z',
    sourceTimeIso: '2026-11-28T09:30:00.000Z',
  });
  assert.equal(win.windowFrom, '2026-11-28T10:45:00.000Z');
  assert.equal(win.windowTo, '2026-11-28T11:15:00.000Z');
  assert.equal(win.validUntil, '2026-11-28T09:40:00.000Z');

  // 2. Hotel late risk evaluation
  const risk = await reg.handlers.get('EvaluateHotelRisk')({
    windowToIso: '2026-11-28T11:15:00.000Z',
    transferMinutes: 45,
    latestCheckInHhMm: '19:30',
    hotelConfirmed: true,
  });
  assert.equal(risk.lateRisk, true);
  assert.equal(risk.requiresRoomHoldAlert, true);

  // Mock live Objects reader for guard tests
  const mockStore = {
    'Event:ev-1': { id: 'ev-1' },
    'EventMembership:ev-1:p-1': { eventId: 'ev-1', personId: 'p-1', role: 'driver', suspended: false },
    'EventMembership:ev-1:p-susp': { eventId: 'ev-1', personId: 'p-susp', role: 'driver', suspended: true },
    'TransferLeg:leg-1': { eventId: 'ev-1', driverId: 'p-1', vehicleId: null, passengers: 4, dispatchState: 'assigned' },
    'TransferLeg:leg-2': { eventId: 'ev-1', driverId: 'p-1', vehicleId: 'veh-1', passengers: 4, dispatchState: 'declined' },
    'Vehicle:veh-1': { seats: 6, readiness: 'available' },
    'Vehicle:veh-small': { seats: 2, readiness: 'available' },
    'ArrivalPlan:plan-1': { eventId: 'ev-1', receptionStage: 'hotelHandoff' },
    'HotelStay:stay-ok': { eventId: 'ev-1', arrivalPlanId: 'plan-1', confirmed: true },
    'HotelStay:stay-no': { eventId: 'ev-1', arrivalPlanId: 'plan-1', confirmed: false },
  };
  const mockObjects = {
    async read(ref) {
      const key = `${ref.type}:${ref.id}`;
      if (!mockStore[key]) throw new Error(`Not found: ${key}`);
      return { ref, properties: mockStore[key] };
    },
  };

  // 3. CanTransitionDispatchState
  assert.equal(
    await reg.handlers.get('CanTransitionDispatchState')(
      { subject: { type: 'TransferLeg', id: 'leg-1' }, property: 'dispatchState', target: 'acknowledged' },
      { objects: mockObjects },
    ),
    true,
  );
  assert.equal(
    await reg.handlers.get('CanTransitionDispatchState')(
      { subject: { type: 'TransferLeg', id: 'leg-2' }, property: 'dispatchState', target: 'acknowledged' },
      { objects: mockObjects },
    ),
    false,
  );
  assert.equal(
    await reg.handlers.get('CanTransitionDispatchState')(
      { subject: { type: 'TransferLeg', id: 'leg-2' }, property: 'dispatchState', target: 'assigned' },
      { objects: mockObjects },
    ),
    true,
  );

  // 4. CanTransitionReceptionStage (reads HotelStay.confirmed as single source of truth)
  assert.equal(
    await reg.handlers.get('CanTransitionReceptionStage')(
      { plan: { type: 'ArrivalPlan', id: 'plan-1' }, hotelStay: { type: 'HotelStay', id: 'stay-no' }, targetStage: 'checkedIn' },
      { objects: mockObjects },
    ),
    false,
  );
  assert.equal(
    await reg.handlers.get('CanTransitionReceptionStage')(
      { plan: { type: 'ArrivalPlan', id: 'plan-1' }, hotelStay: { type: 'HotelStay', id: 'stay-ok' }, targetStage: 'checkedIn' },
      { objects: mockObjects },
    ),
    true,
  );

  // 5. RefersTo & IsUnset
  assert.equal(
    await reg.handlers.get('IsUnset')(
      { subject: { type: 'TransferLeg', id: 'leg-1' }, property: 'vehicleId' },
      { objects: mockObjects },
    ),
    true,
  );
  assert.equal(
    await reg.handlers.get('IsUnset')(
      { subject: { type: 'TransferLeg', id: 'leg-2' }, property: 'vehicleId' },
      { objects: mockObjects },
    ),
    false,
  );
  assert.equal(
    await reg.handlers.get('RefersTo')(
      { subject: { type: 'TransferLeg', id: 'leg-2' }, property: 'vehicleId', actual: 'veh-1' },
      { objects: mockObjects },
    ),
    true,
  );
  assert.equal(
    await reg.handlers.get('RefersTo')(
      { subject: { type: 'TransferLeg', id: 'leg-2' }, property: 'vehicleId', actual: 'veh-other' },
      { objects: mockObjects },
    ),
    false,
  );

  // 6. IsAssignableMember & SameEventScope
  assert.equal(
    await reg.handlers.get('IsAssignableMember')(
      { membership: { type: 'EventMembership', id: 'ev-1:p-1' }, event: { type: 'Event', id: 'ev-1' }, allowedRoles: ['driver', 'staff'] },
      { objects: mockObjects },
    ),
    true,
  );
  assert.equal(
    await reg.handlers.get('IsAssignableMember')(
      { membership: { type: 'EventMembership', id: 'ev-1:p-susp' }, event: { type: 'Event', id: 'ev-1' }, allowedRoles: ['driver'] },
      { objects: mockObjects },
    ),
    false,
  );
  assert.equal(
    await reg.handlers.get('SameEventScope')(
      { left: { type: 'Event', id: 'ev-1' }, right: { type: 'TransferLeg', id: 'leg-1' } },
      { objects: mockObjects },
    ),
    true,
  );

  // 7. CheckResourceCapacity
  assert.equal(
    await reg.handlers.get('CheckResourceCapacity')(
      { workItem: { type: 'TransferLeg', id: 'leg-1' }, resource: { type: 'Vehicle', id: 'veh-1' } },
      { objects: mockObjects },
    ),
    true,
  );
  assert.equal(
    await reg.handlers.get('CheckResourceCapacity')(
      { workItem: { type: 'TransferLeg', id: 'leg-1' }, resource: { type: 'Vehicle', id: 'veh-small' } },
      { objects: mockObjects },
    ),
    false,
  );

  // Impact policy reads the saved requirement revisions inside the staged Action.
  const run = 'a'.repeat(32);
  const transferId = 'exercise-' + run;
  const impact = { type: 'RouteImpact', id: run + ':0' };
  const observations = Object.fromEntries(Object.entries({
    road: 'blocked', vehicle: 'available', flight: 0, weather: 'watch',
  }).map(([key,value]) => [key, { at: 1770000000, source: key, value, version: 1 }]));
  const versions = Object.fromEntries(Object.keys(observations).map(key => [key, 2]));
  const evaluate = async (extra = {}, phase = 'monitor') => {
    const graph = {
      async read(ref) {
        if (ref.type === 'RouteImpact') return { revision: 1, properties: {
          sequence: 0, provider: 'OSRM', transferId, phase: 'monitor', status: 'pending',
        } };
        if (ref.type === 'TransferLeg') return { properties: { sourceSystem: 'synthetic' } };
        if (ref.type === 'OperationalResponse') return { revision: 1, properties: {
          requirementId: ref.id, owner: 'desk', status: 'monitoring', episode: 0,
        } };
        const key = ref.id.slice(run.length);
        const evidenceDigest = createHash('sha256').update(JSON.stringify([key, observations[key], 'satisfied'])).digest('hex');
        return { revision: 2, properties: { transferId, evidenceDigest, owner: 'desk', source: key, status: 'satisfied',
          validUntil: '2026-03-01T00:00:00Z' } };
      },
      async edit(ref, rev, fields) { if (ref.type === 'RouteImpact') assert.equal(fields.status, 'archived'); },
      async create(ref, fields) { this.saved = fields; },
      async link(edge) { assert.equal(edge.to.id, transferId); },
    };
    await reg.handlers.get('EvaluateRouteImpact')({
      impact, expectedRevision: 1, sequence: 1, phase, event: 'closure', observedAt: '2026-02-02T12:00:00Z',
      evidence: JSON.stringify({ observations, versions, ...extra }), digest: 'b'.repeat(64),
    }, { edit: (_, write) => write(graph) });
    return graph.saved;
  };
  assert.equal((await evaluate()).response, 'hold');
  assert.equal((await evaluate({detour:{clearance:199,radius:200,digest:'c'.repeat(64)}})).response, 'hold');
  assert.equal((await evaluate({detour:{clearance:258,radius:200,digest:'c'.repeat(64)}})).response, 'reroute');
  assert.equal((await evaluate({}, 'stop_requested')).response, 'confirm_stop');
  await assert.rejects(evaluate({versions:{ ...versions, road: 1 }}), /Stale/);
  await assert.rejects(evaluate({observations:{ ...observations, road: { ...observations.road, value:'open' } }}), /Stale/);

  const alert = { key: 'weather', owner: 'weather-desk', phase: 'monitor', condition: 'severe',
    measure: 'reassess', evidenceDigest: 'x', sequence: 2, observedAt: '2026-02-02T12:01:00Z' };
  const opened = responseState({ status: 'monitoring', episode: 0 }, alert);
  const acceptance = { key: 'weather', episode: 2, seat: 'A' };
  assert.equal(opened.status, 'open');
  assert.throws(() => responseState(opened, { ...alert, acceptance, evidenceDigest: 'new' }), /Stale/);
  const accepted = responseState(opened, { ...alert, sequence: 3, acceptance });
  assert.equal(accepted.status, 'acknowledged');
  assert.equal(accepted.outcome, 'pending');
  assert.equal(responseState(accepted, { ...alert, sequence: 4 }).acknowledgedBy, 'A');
  assert.equal(responseState(accepted, { ...alert, phase: 'closed' }).outcome, 'unresolved');
  const recovered = responseState(accepted, { ...alert, sequence: 5, condition: 'normal' });
  assert.equal(recovered.outcome, 'recovered');
  const repeated = responseState(recovered, { ...alert, sequence: 6 });
  assert.equal(repeated.episode, 6);
  assert.equal(repeated.acknowledgedBy, '');
  assert.throws(() => responseState(repeated, { ...alert, acceptance }), /Stale/);
  const pending = responseState(accepted, { ...alert, sequence: 7, condition: 'expired' });
  assert.equal(pending.status, 'open');
  assert.equal(pending.resolvedAt, '');

  // 8. Scenario decision adapter
  const parsed = reg.scenarioDecisions.parseDecision({ strategy: 'move', note: 'Use spare van B02' });
  assert.equal(parsed.strategy, 'move');
  assert.throws(() => reg.scenarioDecisions.parseDecision({ strategy: 'auto_override' }));

  // A resolved effect marks the Outbox complete. Only matching evidence can resolve.
  const originalFetch = globalThis.fetch;
  const effectId = 'a'.repeat(64);
  const context = { idempotencyKey: effectId, signal: new AbortController().signal };
  const send = reg.effects.get('DispatchTakCot');
  process.env.TOC_EDGE_BRIDGE_URL = 'http://test.invalid';
  process.env.TOC_EDGE_BRIDGE_TOKEN = 'test-only';
  try {
    let reply;
    globalThis.fetch = async (_, init) => {
      assert.equal(JSON.parse(init.body).effectId, effectId);
      assert.equal(init.signal, context.signal);
      return reply;
    };
    reply = new Response('invalid');
    await assert.rejects(send({}, context), SyntaxError);
    reply = Response.json({ delivered: false }, { status: 503 });
    await assert.rejects(send({}, context), { status: 503 });
    const receipt = { delivered: true, evidence: 'tak_server_readback', cot_uid: 'uid',
      effectId, received_at: '2026-12-12T00:01:00Z' };
    reply = Response.json({ ...receipt, effectId: 'old' });
    await assert.rejects(send({}, context), /mismatched/);
    reply = Response.json(receipt);
    await assert.rejects(reg.effects.get('DispatchRnsEnvelope')({}, context), /mismatched/);
    reply = Response.json(receipt);
    await send({}, context);
    delete process.env.TOC_EDGE_BRIDGE_URL;
    await assert.rejects(send({}, context), /not configured/);
  } finally {
    globalThis.fetch = originalFetch;
  }

  console.log('ALL TESTS PASSED: toc-foundry-solution (TocOperations@3.4.0)');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
