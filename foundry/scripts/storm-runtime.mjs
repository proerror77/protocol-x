// Only for isolated rehearsals. No Worker, external effects or operator credentials.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const url = new URL(process.env.DATABASE_URL);
assert.equal(url.hostname, '127.0.0.1');
assert.equal(url.password, 'synthetic-only');
assert.match(process.env.EIGOS_PG_SCHEMA, /^eigos_toc_(response|workshop[0-9]+)$/);
const workshop = process.env.EIGOS_PG_SCHEMA.startsWith('eigos_toc_workshop');
assert(!process.env.TOC_EDGE_BRIDGE_URL);
const runtime = name => import(pathToFileURL(resolve('packages/runtime', name + '.ts')));
const { loadInstallation } = await runtime('installation');
const { openInstallation, checkInstallation } = await runtime('open-installation');
const { Access } = await runtime('access');
const { Objects } = await runtime('objects');
const { Scenarios } = await runtime('scenarios');
const installation = await loadInstallation(process.env.EIGOS_SOLUTION_MANIFEST);
const { db, metadata } = openInstallation(installation);
const input = JSON.parse(readFileSync(0, 'utf8'));
const { run, op, requirements, review, digest, pickup } = input;
assert.match(run, /^[a-f0-9]{32}$/);
const transfer = { type: 'TransferLeg', id: 'exercise-' + run };
const actor = owner => Access.load(db, { owner, scopes: ['ontology:read','ontology:write','tasks:read','tasks:write'] });

async function execute() {
  const bindings = installation.assemble(db);
  await checkInstallation(installation, metadata, bindings);
  const model = await metadata.active();
  assert.equal(model.digest, installation.model.digest);
  const access = await actor(workshop ? 'local-developer' : 'exercise-planner');
  if (workshop) {
    const {installedSolutionViews} = await runtime('solution-views');
    const {items} = await installedSolutionViews(db,access,model);
    assert(items.some(item => item.solution === 'project-toc' && item.views.some(v => v.id === 'impacts')));
  }
  const reviewer = await actor('exercise-reviewer');
  const live = new Objects(db, model, access);
  const scenarios = new Scenarios(db);
  const apply = (name, params, suffix) => bindings.actions.apply(access, model, name, params, run + suffix);
  if (op === 'open') {
    const when = input.start;
    await live.create(transfer, {
      id: transfer.id, title: 'Synthetic HKG shuttle', driverId: 'synthetic-driver',
      eventId: 'exercise-' + run, passengers: 3, pickupAt: pickup, dispatchState: 'assigned',
      sourceSystem: 'synthetic', sourceId: run, occurredAt: when, recordedAt: when, confirmationState: 'unconfirmed',
    });
    for (const item of requirements) {
      await apply('OpenInformationRequirement', { ...item, id: run + item.id, transfer }, 'open-' + item.id);
      await apply('StartOperationalResponse', {
        requirement: { type: 'InformationRequirement', id: run + item.id }, owner: item.owner,
      }, 'response-' + item.id);
    }
    await apply('RegisterShuttleRoute', { id: run + ':0', transfer, ...input.route }, 'register-route');
    return { release: model.release, transfer: transfer.id };
  }
  if (op === 'assess') {
    const states = [];
    for (const item of requirements) {
      const { id, ...fields } = item;
      const requirement = { type: 'InformationRequirement', id: run + id };
      const old = await live.read(requirement);
      if (old.properties.evidenceDigest !== fields.evidenceDigest) {
        await apply('AssessInformationRequirement', { requirement, expectedRevision: old.revision, ...fields },
          id + fields.evidenceDigest);
      }
      const saved = await live.read(requirement);
      assert.equal(saved.properties.evidenceDigest, fields.evidenceDigest);
      states.push({ id, status: saved.properties.status, revision: saved.revision });
    }
    return { states };
  }
  const impactRef = n => ({ type: 'RouteImpact', id: run + ':' + n });
  if (op === 'impact') {
    const { sequence, ...params } = input.record;
    await apply('RecordRouteImpact', {
      impact: impactRef(sequence - 1), expectedRevision: 1, sequence, ...params,
    }, 'impact-' + sequence);
    const saved = await live.read(impactRef(sequence));
    assert.equal(saved.properties.digest, params.digest);
    assert.equal(saved.properties.transferId, transfer.id);
    const { evidence, responses, ...response } = saved.properties;
    const tracks = JSON.parse(responses);
    for (const track of tracks) {
      const current = await live.read({ type: 'OperationalResponse', id: run + track.key });
      const { key, ...fields } = track;
      for (const [name, value] of Object.entries(fields)) assert.equal(current.properties[name], value);
    }
    return { ...response, responses: tracks };
  }
  if (op === 'stage' || op === 'approve' || op === 'dispatch') {
    const current = (await live.read(impactRef(input.sequence))).properties;
    assert.equal(current.transferId, transfer.id);
    assert.equal(current.status, 'active');
    const frozen = JSON.parse(current.evidence);
    if (op === 'stage') {
      assert(['monitor', 'invalidated', 'stopped'].includes(current.phase));
      const option = frozen.options.find(o => o.id === input.choice && o.feasible);
      assert(option && option.pickup * 1000 === Date.parse(input.pickup));
    } else {
      assert.equal(frozen.choice.id, input.choice);
      if (op === 'approve') {
        assert.equal(current.phase, 'review');
        assert.deepEqual(frozen.review, input.review);
        assert.equal(frozen.choice.pickup * 1000, Date.parse(input.pickup));
      } else {
        assert.equal(current.phase, 'approved');
        const leg = await live.read(transfer);
        assert.equal(frozen.receipt.scenario, frozen.review.id);
        assert.equal(frozen.receipt.revision, leg.revision);
        assert.equal(Date.parse(leg.properties.pickupAt), frozen.choice.pickup * 1000);
      }
    }
    assert.equal(current.digest, input.impactDigest);
    assert.equal(current.needsVerification, false);
    assert.notEqual(current.response, 'hold');
    assert(!current.excludePrimary || input.choice === 'detour');

    assert.deepEqual(input.dependencies.map(item => item.id).sort(), ['flight','road','vehicle','weather']);
    for (const item of input.dependencies) {
      const saved = await live.read({ type: 'InformationRequirement', id: run + item.id });
      assert.equal(saved.properties.transferId, transfer.id);
      assert.equal(saved.properties.status, 'satisfied');
      assert.equal(saved.revision, frozen.versions[item.id]);
      assert.equal(saved.properties.evidenceDigest, item.digest);
      assert(Date.now() < item.until * 1000);
    }
  }
  if (op === 'dispatch') return { checked: true };
  if (op === 'stage') {
    const draft = await scenarios.create(access, model, {
      requestId: run + digest, name: 'Synthetic shuttle ' + input.choice, description: digest,
    });
    const proposed = await scenarios.view(access, model, draft.id);
    const original = await live.read(transfer);
    await bindings.actions.apply(access, proposed, 'ReschedulePickup',
      { transfer, expectedRevision: original.revision, pickupAt: pickup }, run + 'stage-' + digest);
    const { revision } = await scenarios.inspect(access, model, draft.id);
    const merge = { action: 'ApplyDispatchScenario', input: { scenario: draft.id, expectedRevision: revision + 1 } };
    await apply('SubmitScenarioReviewForMerge', {
      id: draft.id, revision, reviewers: [reviewer.principal.owner], merge,
    }, 'submit-' + digest);
    const inspected = await scenarios.inspectReview(reviewer, model, draft.id);
    assert.equal((await live.read(transfer)).revision, original.revision);
    return { id: draft.id, revision: inspected.revision, snapshot: inspected.snapshot };
  }
  if (op === 'discard') {
    await scenarios.discard(access, model, review.id, review.revision);
    return { discarded: true };
  }
  assert.equal(op, 'approve');
  await bindings.actions.apply(reviewer, model, 'ApproveAndMergeScenarioReview', review, run + 'approve-' + review.id);
  const stored = await live.read(transfer);
  assert.equal(Date.parse(stored.properties.pickupAt), Date.parse(pickup));
  return { revision: stored.revision, pickup: stored.properties.pickupAt, scenario: review.id };
}

try { console.log(JSON.stringify(await execute())); } finally { await db.close(); }
