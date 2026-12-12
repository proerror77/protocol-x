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

export async function register() {
  const handlers = new Map([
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
    async inspect(_context, scenario) {
      return {
        scenarioId: scenario?.id ?? null,
        revision: scenario?.revision ?? null,
        requiresHumanDispatcher: true,
      };
    },
    async capture(_context, scenario, decision) {
      return {
        capturedAt: new Date().toISOString(),
        scenarioId: scenario?.id ?? null,
        decision: decision ?? { strategy: 'approved', note: '' },
      };
    },
    async validateApproval(_context, scenario, decision) {
      if (!scenario) throw new Error('Missing Scenario for approval validation');
      if (decision && typeof decision.note === 'string' && decision.note.length > 300) {
        throw new Error('Approval note exceeds 300 characters');
      }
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
