/**
 * Project TOC — MDN Foundry Implementation Bundle (`implementation.mjs`, v3.0.0)
 *
 * Loaded by `@mdn-foundry/engine` v0.3.0 via `ontology-installation-v1` manifest
 * (`packages/runtime/installation.ts`), verified by SHA-256 digest.
 *
 * Exports `register()` returning:
 * - `handlers`: Pure read-only guard & domain Function implementations
 * - `effects`: Outbox side-effect dispatchers to TOC Edge services (RNS / TAK / ChannelFeed)
 * - `scenarioDecisions`: HITL dispatcher decision validator for Scenario approvals
 * - `agentInstructions`: Hard safety guardrails for Foundry AgentDriver / MCP / A2A
 */

const LEGAL_DISPATCH_TRANSITIONS = new Map([
  ['assigned', new Set(['acknowledged', 'declined', 'cancelled'])],
  ['acknowledged', new Set(['completed', 'cancelled'])],
  ['declined', new Set(['assigned'])],
]);

const LEGAL_RECEPTION_TRANSITIONS = new Map([
  ['pending', 'met'],
  ['met', 'boarded'],
  ['boarded', 'hotelHandoff'],
  ['hotelHandoff', 'checkedIn'],
]);

function addMinutesIso(isoString, minutes) {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) throw new Error(`Invalid ISO timestamp: ${isoString}`);
  return new Date(date.getTime() + minutes * 60_000).toISOString();
}

function parseHkCutoff(referenceIso, hhMm) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhMm);
  if (!match) return null;
  const ref = new Date(referenceIso);
  const hkMs = ref.getTime() + 8 * 3600_000;
  const hkDate = new Date(hkMs);
  const y = hkDate.getUTCFullYear();
  const m = String(hkDate.getUTCMonth() + 1).padStart(2, '0');
  const d = String(hkDate.getUTCDate()).padStart(2, '0');
  return new Date(`${y}-${m}-${d}T${match[1]}:${match[2]}:00+08:00`);
}

async function resolveEventId(ref, context) {
  if (!ref) return null;
  if (ref.type === 'Event') return ref.id;
  if (!context?.objects) return null;
  const obj = await context.objects.read(ref);
  return obj?.properties?.eventId ?? null;
}

async function postEdgeBridge(path, payload, context, evidence) {
  const baseUrl = (process.env.TOC_EDGE_BRIDGE_URL || '').trim().replace(/\/+$/, '');
  const token = (process.env.TOC_EDGE_BRIDGE_TOKEN || '').trim();
  if (!baseUrl || !token) throw new Error('TOC Edge Bridge is not configured');
  const effectId = context?.idempotencyKey;
  if (evidence && !effectId) throw new Error('Missing committed effect ID');
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    signal: context?.signal,
    redirect: 'error',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(evidence ? { ...payload, effectId } : payload),
  });
  if (res.status !== 200) {
    throw Object.assign(new Error(`TOC Edge Bridge ${path} failed (${res.status})`), { status: res.status });
  }
  const receipt = await res.json();
  if (receipt?.delivered !== true || (evidence && (
    receipt.effectId !== effectId || receipt.evidence !== evidence || !receipt.received_at
    || !(evidence === 'tak_server_readback' ? receipt.cot_uid : receipt.envelope_id)
  ))) throw new Error('Missing or mismatched TOC delivery evidence');
}

import { createHash } from 'node:crypto';

// Each question has a stable stream. Only fresh, affirmative evidence clears an incident.
function conditionFor(key, fact, gap, hold) {
  if (gap) {
    if (key === 'vehicle' && gap === 'missing') return ['offline', '联系司机，核实车辆位置和可用性'];
    if (gap === 'conflict') return [gap, '比对冲突报告，请现场复核'];
    return [gap, gap === 'expired' ? '重新采集已过期的观测' : '补充现场核实记录'];
  }
  if (key === 'road' && fact === 'blocked') return hold
    ? ['hold', '暂停提交，人工核实可行道路'] : ['blocked', '排除原线，核实绕行候选'];
  if (key === 'weather' && fact === 'severe') return ['severe', '复核台风影响及出发窗口'];
  if (key === 'flight' && fact > 0) return ['delay', '按航班延误重新核对接机时间'];
  const normal = { road: 'open', weather: 'watch', vehicle: 'available', flight: 0 };
  if (fact !== normal[key]) throw new Error('Unsupported observation value');
  return ['normal', '持续监测'];
}

export function responseState(previous, current) {
  const { key, condition, measure, owner, sequence, observedAt, evidenceDigest, phase, acceptance } = current;
  const active = ['open','acknowledged'].includes(previous.status);
  const base = {
    owner, evidenceDigest, episode: previous.episode, openedAt: previous.openedAt || '',
    acknowledgedBy: previous.acknowledgedBy || '', acknowledgedAt: previous.acknowledgedAt || '',
    resolvedAt: previous.resolvedAt || '',
  };
  if (phase === 'closed' || phase === 'completed') {
    return { ...base, condition: 'closed', status: 'archived', measure: previous.measure,
      outcome: active ? 'unresolved' : previous.outcome };
  }
  if (condition === 'normal') {
    if (acceptance) throw new Error('No active response');
    if (active || previous.status === 'resolved') {
      return { ...base, condition, status: 'resolved', measure: '已核实恢复，保留原处置记录',
        resolvedAt: previous.resolvedAt || observedAt, outcome: 'recovered' };
    }
    return { ...base, condition, measure, status: 'monitoring', outcome: 'normal' };
  }
  const same = active && previous.condition === condition;
  if (acceptance) {
    if (!same || previous.status !== 'open' || acceptance.key !== key || acceptance.episode !== previous.episode
        || previous.evidenceDigest !== evidenceDigest || !['A','B'].includes(acceptance.seat)) {
      throw new Error('Stale response acknowledgement');
    }
    return { ...base, condition, measure, status: 'acknowledged', acknowledgedBy: acceptance.seat,
      acknowledgedAt: observedAt, outcome: 'pending' };
  }
  if (same) return { ...base, condition, measure, status: previous.status, outcome: 'pending' };
  return { ...base, condition, measure, status: 'open', episode: sequence, openedAt: observedAt,
    acknowledgedBy: '', acknowledgedAt: '', resolvedAt: '', outcome: 'pending' };
}

// Called under the Action's write lock. The caller cannot specify a response.
function evaluateRouteImpact(input, context) {
  const { impact, expectedRevision, sequence, event, phase, observedAt, evidence, digest } = input;
  const next = { type: 'RouteImpact', id: impact.id.split(':')[0] + ':' + sequence };
  return context.edit(next, async graph => {
    const old = await graph.read(impact);
    const p = old.properties;
    const transfer = { type: 'TransferLeg', id: p.transferId };
    const leg = await graph.read(transfer);
    const run = transfer.id.slice('exercise-'.length);
    if (leg.properties.sourceSystem !== 'synthetic' || transfer.id !== 'exercise-' + run ||
        !/^[a-f0-9]{32}$/.test(run) || impact.id !== run + ':' + p.sequence ||
        old.revision !== expectedRevision || p.status === 'archived' || p.phase === 'closed' ||
        sequence !== p.sequence + 1 || Date.parse(observedAt) < Date.parse(p.observedAt)) {
      throw new Error('Stale or unrelated route assessment');
    }
    const snapshot = JSON.parse(evidence);
    const missing = [];
    const tracks = [];
    const request = snapshot.acceptance;
    if (request && (request.seat !== snapshot.seat || !['road','vehicle','weather','flight'].includes(request.key)
        || ['closed','completed'].includes(phase))) throw new Error('Invalid response acknowledgement');
    const hold = p.provider === 'OSRM' && !(snapshot.detour?.clearance >= 200 &&
      snapshot.detour?.radius === 200 && /^[a-f0-9]{64}$/.test(snapshot.detour.digest));
    const facts = snapshot.observations;
    for (const key of ['road', 'vehicle', 'weather', 'flight']) {
      const saved = await graph.read({ type: 'InformationRequirement', id: run + key });
      const { at, source, value, version } = facts[key];
      const requirement = saved.properties;
      const hash = createHash('sha256').update(JSON.stringify([key, { at, source, value, version }, requirement.status])).digest('hex');
      if (requirement.transferId !== transfer.id || hash !== requirement.evidenceDigest ||
          snapshot.versions[key] !== saved.revision || ![requirement.source,requirement.fallback].includes(source)) {
        throw new Error('Stale or unrelated requirement: ' + key);
      }
      const gap = requirement.status !== 'satisfied' ? requirement.status
        : Date.parse(requirement.validUntil) > Date.parse(observedAt) ? null : 'expired';
      if (gap) missing.push(requirement.owner);
      const ref = { type: 'OperationalResponse', id: run + key };
      const record = await graph.read(ref);
      if (record.properties.requirementId !== ref.id || record.properties.owner !== requirement.owner) {
        throw new Error('Unrelated response stream');
      }
      const [condition, measure] = conditionFor(key, value, gap, hold);
      const fields = responseState(record.properties, {
        key, condition, measure, sequence, observedAt, phase, owner: requirement.owner,
        evidenceDigest: hash, acceptance: request?.key === key ? request : null,
      });
      if (Object.entries(fields).some(([name, field]) => record.properties[name] !== field)) {
        await graph.edit(ref, record.revision, fields);
      }
      tracks.push({ key, ...fields });
    }
    const blocked = facts.road.value === 'blocked';
    const excludePrimary = blocked || facts.road.value !== 'open' || missing.length > 0;
    let response = 'monitor', severity = 'normal', owner = '调度席', reason = '持续关注接驳条件';
    if (phase === 'closed' || phase === 'completed') {
      response = 'close'; reason = '保留历史，不再建议下发';
    } else if (phase === 'stop_requested') {
      response = 'confirm_stop'; severity = 'critical'; owner = '车队席'; reason = '等待与停止指令匹配的现场回执';
    } else if (missing.length) {
      response = 'verify'; severity = 'unknown'; owner = missing.join('、'); reason = '信息缺失、冲突或过期，暂停方案提交';
    } else if (blocked && hold) {
      response = 'hold'; severity = 'critical'; owner = '交通席'; reason = '未找到避开模拟封闭区的候选，暂停提交并人工核实';
    } else if (blocked) {
      response = 'reroute'; severity = 'critical'; owner = '交通席'; reason = '原线封闭，排除原线并核实绕行条件';
    } else if (facts.weather.value === 'severe') {
      response = 'weather_review'; severity = 'high'; reason = '台风影响扩大，复核出发时间与车辆可用性';
    } else if (facts.flight.value > 0) {
      response = 'reschedule'; severity = 'high'; owner = '到港席'; reason = '航班延误，复核接机窗口';
    } else if (p.excludePrimary) {
      response = 'reassess'; reason = '通行已核实，重新比较方案，保留旧版审批记录';
    }
    await graph.edit(impact, expectedRevision, { status: 'archived' });
    await graph.create(next, {
      id: next.id, transferId: transfer.id, sequence, event, phase, observedAt, evidence, digest,
      provider: p.provider, routeDigest: p.routeDigest, meters: p.meters, seconds: p.seconds, plannedAt: p.plannedAt,
      responses: JSON.stringify(tracks), policy: 'hk-shuttle-v2', response, severity, owner, reason, excludePrimary,
      needsVerification: missing.length > 0, status: phase === 'closed' ? 'archived' : 'active',
    });
    await graph.link({ type: 'ImpactTransfer', from: next, to: transfer });
  });
}

export async function register() {
  const handlers = new Map([
    ['CanReceiveTransfer', async ({endpoint, transfer, taskRevision}, {objects}) => {
      const client = await objects.read(endpoint);
      const member = await objects.read({type:'EventMembership',id:client.properties.membershipId});
      const task = await objects.read(transfer);
      return client.properties.suspended === false && member.properties.suspended === false
        && member.properties.eventId === task.properties.eventId && member.properties.personId === task.properties.driverId
        && task.revision === taskRevision && task.properties.dispatchState === 'assigned';
    }],
    ['EvaluateRouteImpact', evaluateRouteImpact],
    [
      'CanTransitionDispatchState',
      async (args, context) => {
        let current = args.current;
        if (args.subject && context?.objects) {
          const obj = await context.objects.read(args.subject);
          current = obj.properties[args.property || 'dispatchState'];
        }
        const allowed = LEGAL_DISPATCH_TRANSITIONS.get(current);
        return Boolean(allowed && allowed.has(args.target));
      },
    ],
    [
      'CanTransitionReceptionStage',
      async (args, context) => {
        let { currentStage, targetStage, hotelConfirmed } = args;
        if (args.plan && context?.objects) {
          const plan = await context.objects.read(args.plan);
          currentStage = plan.properties.receptionStage;
        }
        if (args.hotelStay && context?.objects) {
          const stay = await context.objects.read(args.hotelStay);
          hotelConfirmed = Boolean(stay.properties.confirmed);
        }
        if (LEGAL_RECEPTION_TRANSITIONS.get(currentStage) !== targetStage) return false;
        if (targetStage === 'checkedIn' && !hotelConfirmed) return false;
        return true;
      },
    ],
    [
      'RefersTo',
      async (args, context) => {
        let expected = args.expected;
        const actual = args.actual;
        if (args.subject && args.property && context?.objects) {
          const obj = await context.objects.read(args.subject);
          expected = obj.properties[args.property];
        }
        return expected != null && actual != null && expected === actual;
      },
    ],
    [
      'IsUnset',
      async (args, context) => {
        let value = args.value;
        if (args.subject && args.property && context?.objects) {
          const obj = await context.objects.read(args.subject);
          value = obj.properties[args.property];
        }
        return value === undefined || value === null || value === '';
      },
    ],
    [
      'IsAssignableMember',
      async (args, context) => {
        let { role, suspended, membershipEventId, eventId } = args;
        if (args.membership && context?.objects) {
          const m = await context.objects.read(args.membership);
          role = m.properties.role;
          suspended = Boolean(m.properties.suspended);
          membershipEventId = m.properties.eventId;
        }
        if (args.event && context?.objects) {
          eventId = await resolveEventId(args.event, context);
        }
        if (suspended) return false;
        if (!membershipEventId || !eventId || membershipEventId !== eventId) return false;
        return Array.isArray(args.allowedRoles) && args.allowedRoles.includes(role);
      },
    ],
    [
      'SameEventScope',
      async (args, context) => {
        let { a, b } = args;
        if (args.left && context?.objects) {
          a = await resolveEventId(args.left, context);
        }
        if (args.right && context?.objects) {
          b = await resolveEventId(args.right, context);
        }
        return Boolean(a && b && a === b);
      },
    ],
    [
      'CheckResourceCapacity',
      async (args, context) => {
        let { requiredCapacity, resourceCapacity, resourceReadiness } = args;
        if (args.workItem && args.resource && context?.objects) {
          const item = await context.objects.read(args.workItem);
          const resource = await context.objects.read(args.resource);
          requiredCapacity = item.properties.passengers ?? item.properties.attendees;
          resourceCapacity = resource.properties.seats ?? resource.properties.capacity;
          resourceReadiness = resource.properties.readiness;
        }
        return resourceReadiness === 'available' && Number(resourceCapacity) >= Number(requiredCapacity);
      },
    ],
    [
      'CalculateReceptionWindow',
      async (args) => {
        const {
          flightStatus,
          anchorIso,
          sourceTimeIso,
          taxiMinutes = 10,
          exitMinMinutes = 35,
          exitMaxMinutes = 65,
          freshMinutes = 10,
        } = args;
        if (['cancelled', 'delayed', 'other'].includes(flightStatus)) {
          return { windowFrom: null, windowTo: null, validUntil: null, basis: flightStatus };
        }
        const effectiveTaxi = flightStatus === 'atGate' ? 0 : taxiMinutes;
        return {
          windowFrom: addMinutesIso(anchorIso, effectiveTaxi + exitMinMinutes),
          windowTo: addMinutesIso(anchorIso, effectiveTaxi + exitMaxMinutes),
          validUntil: ['scheduled', 'estimated'].includes(flightStatus)
            ? addMinutesIso(sourceTimeIso, freshMinutes)
            : null,
          basis: flightStatus,
        };
      },
    ],
    [
      'EvaluateHotelRisk',
      async (args) => {
        const { windowToIso, transferMinutes, latestCheckInHhMm = null, hotelConfirmed } = args;
        const estimatedHotelArrivalIso = addMinutesIso(windowToIso, transferMinutes);
        if (!latestCheckInHhMm) {
          return { lateRisk: false, requiresRoomHoldAlert: false, estimatedHotelArrivalIso };
        }
        const cutoff = parseHkCutoff(estimatedHotelArrivalIso, latestCheckInHhMm);
        const lateRisk = cutoff !== null && new Date(estimatedHotelArrivalIso).getTime() > cutoff.getTime();
        return {
          lateRisk,
          requiresRoomHoldAlert: lateRisk && Boolean(hotelConfirmed),
          estimatedHotelArrivalIso,
        };
      },
    ],
  ]);

  const effects = new Map([
    [
      'DispatchTakCot',
      (payload, context) => postEdgeBridge('/internal/foundry-effects/tak-cot', payload, context, 'tak_server_readback'),
    ],
    [
      'DispatchRnsEnvelope',
      (payload, context) => postEdgeBridge('/internal/foundry-effects/rns-envelope', payload, context, 'lxmf_delivery'),
    ],
    [
      'NotifyChannelFeed',
      (payload, context) => postEdgeBridge('/internal/foundry-effects/channel-feed', payload, context),
    ],
  ]);

  const scenarioDecisions = {
    parseDecision(raw) {
      if (raw == null) return { strategy: 'approved', note: '' };
      if (typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('Scenario approval decision must be an object');
      }
      const strategy = typeof raw.strategy === 'string' ? raw.strategy : 'approved';
      if (!['approved', 'wait', 'reserve', 'move'].includes(strategy)) {
        throw new Error(`Unsupported TOC scenario decision strategy: ${strategy}`);
      }
      const note = typeof raw.note === 'string' ? raw.note.slice(0, 300) : '';
      return { strategy, note };
    },
    async inspect({ review }) {
      return { scenarioId: review.id, revision: review.revision, requiresHumanDispatcher: true };
    },
    async capture({ owner, reviewer }, decision) {
      if (owner === reviewer.principal.owner || decision.strategy === 'wait') {
        throw new Error('An independent affirmative review is required');
      }
    },
    async validateApproval({ owner, reviewer, review }) {
      return Boolean(owner && reviewer?.principal?.owner && reviewer.principal.owner !== owner
        && review?.id && Number.isSafeInteger(review.revision) && review.revision > 0
        && /^[a-f0-9]{64}$/.test(review.snapshot));
    },
  };

  return {
    handlers,
    effects,
    scenarioDecisions,
    agentInstructions: [
      'Observation vs Confirmed Facts: FlightObservation, TakObservation, and ChannelMessage implement Observation (confirmationState=unconfirmed) and MUST NEVER automatically confirm physical reception stages (met, boarded, hotelHandoff, checkedIn).',
      'HITL Boundary: Any resource reassignment or pickup reschedule proposed by AI must be staged inside an OntologyScenario and submitted via SubmitScenarioReviewForMerge for human dispatcher approval.',
      'Least Privilege & Event Isolation: Never query or expose PII objects (Person, Player, HotelStay) from DispatchCopilot; always scope queries and actions to the active eventId.',
    ],
  };
}
