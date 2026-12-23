/**
 * TocOperations@3.7.0 — 富途女子冠军赛 · 清水湾自调度与政警协同压力测试 Overlay
 *
 * Strictly additive overlay on verified `TocOperations@3.4.0` installations,
 * conforming to all Palantir Foundry & MDN Forge R1–R8 governance invariants:
 * - R1: Strict Link Backing (`StagingBay.siteId`, `TransferLeg.stagingBayId`,
 *       `CorridorControlDirective.{eventId,checkpointSiteId,liaisonMembershipId}`,
 *       `AgencyCoordinationTicket.{eventId,directiveId,liaisonMembershipId}`).
 * - R2/R3: Complete create + end-of-life lifecycle Actions on every new domain object.
 * - R4/R7: `StagingBay` implements `ReservableResource`; `CorridorControlDirective`
 *       implements `Observation`; `AgencyCoordinationTicketStatusLog` Machinery governs
 *       the Liaison Desk 4-stage protocol with guarded transitions.
 * - R8: Zero PII fields on coordination tickets; `GovPoliceLiaisonCopilot` AgentProfile
 *       strictly excludes `Person`, `Player`, `HotelStay`, and `ChannelMessage`.
 */

const objectRefSchema = {
  type: 'object',
  properties: {
    type: { type: 'string', minLength: 1 },
    id: { type: 'string', minLength: 1 },
  },
  required: ['type', 'id'],
  additionalProperties: false,
};

const allocationItemsSchema = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      allocation: { type: 'string', minLength: 1, maxLength: 1000 },
      resource: objectRefSchema,
      start: { type: 'string', format: 'date-time' },
      end: { type: 'string', format: 'date-time' },
    },
    required: ['allocation', 'resource', 'start', 'end'],
    additionalProperties: false,
  },
  minItems: 1,
};

const observationProvenanceParams = {
  sourceSystem: { type: 'string', minLength: 1 },
  sourceId: { type: 'string', minLength: 1 },
  sourceVersion: { type: 'string', minLength: 1 },
  occurredAt: { type: 'string', format: 'date-time' },
  recordedAt: { type: 'string', format: 'date-time' },
};

const prop = (description, schema, required = true, extra = {}) => ({
  description,
  schema,
  required,
  ...extra,
});

const sharedRef = (sharedProperty, required = true) => ({
  description: 'Shared property',
  schema: {},
  sharedProperty,
  required,
});

const param = (parameter) => ({ parameter });
const paramPath = (parameter, ...path) => ({ parameter, path });
const lit = (literal) => ({ literal });

export const SERVICE_CLASSES = [
  'player_dedicated',
  'vip_courtesy',
  'staff_logistics',
  'spectator_shuttle',
];

export const CORRIDOR_HOLD_STATES = [
  'clear',
  'holding_outer',
  'awaiting_liaison_clearance',
  'escorted_release',
];

export const AGENCIES = ['HKPF', 'TD_ETCC', 'FSD_EMS', 'JOINT_COMMAND'];

export const CONTROL_MODES = [
  'open',
  'tidal_single_lane',
  'permit_and_player_only',
  'emergency_all_hold',
];

export const TICKET_STATES = [
  'draft_requested',
  'relayed_to_agency',
  'agency_acknowledged',
  'cleared_window',
  'denied_hold',
  'cancelled',
];

export function addClearwaterOverlay(doc) {
  const findObject = (name) => doc.objectTypes.find((t) => t.apiName === name);
  const findAction = (name) => doc.actionTypes.find((a) => a.apiName === name);

  // 1. Extend EventMembership.role with 'agency_liaison' (驻场政警联络官)
  const membershipObj = findObject('EventMembership');
  if (!membershipObj.properties.role.schema.enum.includes('agency_liaison')) {
    membershipObj.properties.role.schema.enum.push('agency_liaison');
  }
  const assignMemberAct = findAction('AssignEventMember');
  if (!assignMemberAct.parameters.properties.role.enum.includes('agency_liaison')) {
    assignMemberAct.parameters.properties.role.enum.push('agency_liaison');
  }

  // 2. Extend Site.kind with 'checkpoint' and 'holding_area'
  const siteObj = findObject('Site');
  for (const extraKind of ['checkpoint', 'holding_area']) {
    if (!siteObj.properties.kind.schema.enum.includes(extraKind)) {
      siteObj.properties.kind.schema.enum.push(extraKind);
    }
  }
  const registerSiteAct = findAction('RegisterSite');
  for (const extraKind of ['checkpoint', 'holding_area']) {
    if (!registerSiteAct.parameters.properties.kind.enum.includes(extraKind)) {
      registerSiteAct.parameters.properties.kind.enum.push(extraKind);
    }
  }

  // 3. Extend TransferLeg for Dual-Fleet Triage, Tee-Time Anchor, Closed-Road Permit & StagingBay
  const transferObj = findObject('TransferLeg');
  Object.assign(transferObj.properties, {
    serviceClass: prop(
      'Dual-fleet classification (LPGA player dedicated, VIP courtesy, staff, spectator shuttle)',
      { type: 'string', enum: SERVICE_CLASSES },
      false,
    ),
    teeTimeAt: prop(
      'Official LPGA tee-time or hard operational arrival deadline anchor',
      { type: 'string', format: 'date-time' },
      false,
    ),
    corridorPriority: prop(
      'Chokepoint priority band (1=urgent tee-time player/medical, 2=player/VVIP, 3=staff, 4=spectator bus)',
      { type: 'integer', minimum: 1, maximum: 4 },
      false,
    ),
    closedRoadPermitNo: prop(
      'HKPF/TD closed-road or tournament access permit code (non-PII vehicle credential)',
      { type: ['string', 'null'] },
      false,
    ),
    corridorHoldState: prop(
      'Clearwater Bay corridor release/holding posture',
      { type: 'string', enum: CORRIDOR_HOLD_STATES },
      false,
    ),
    stagingBayId: prop(
      'Assigned StagingBay FK (backs TransferLegStagingBay)',
      { type: ['string', 'null'] },
      false,
    ),
  });

  // 4. Add TypeGroup for Clearwater Gov-Police Coordination
  doc.typeGroups = doc.typeGroups || [];
  doc.typeGroups.push({
    apiName: 'ClearwaterGovPoliceCoordination',
    displayName: 'Clearwater Chokepoint & Gov-Police Liaison',
    description: 'Staging bays, HKPF/TD corridor directives, and zero-PII liaison coordination tickets',
    objectTypes: [
      'StagingBay',
      'CorridorControlDirective',
      'AgencyCoordinationTicket',
      'AgencyCoordinationTicketStatusLog',
    ],
  });

  // 5. ObjectType: StagingBay (ReservableResource — 会所落客湾与外围蓄车区)
  doc.objectTypes.push({
    apiName: 'StagingBay',
    displayName: 'Staging & Drop-off Bay',
    description: 'Capacity-governed clubhouse drop-off bay or outer holding zone preventing Clearwater Bay Rd spillback',
    primaryKey: 'id',
    titleProperty: 'bayLabel',
    groups: ['ClearwaterGovPoliceCoordination'],
    properties: {
      id: prop('StagingBay identifier (bay-<slug>)', { type: 'string' }),
      siteId: prop('Host Site FK (backs StagingBaySite)', { type: 'string' }),
      bayLabel: prop('Human-readable bay or holding zone label', { type: 'string' }),
      bayRole: prop(
        'Operational role in corridor flow control',
        { type: 'string', enum: ['clubhouse_dropoff', 'outer_holding', 'tidal_pocket', 'checkpoint_buffer'] },
      ),
      vehicleSlots: prop('Simultaneous vehicle slot capacity per window', { type: 'integer', minimum: 1 }),
      windowMinutes: prop('Rolling slot window duration in minutes', { type: 'integer', minimum: 5 }),
      readiness: prop(
        'Operational readiness state',
        { type: 'string', enum: ['available', 'unavailable', 'maintenance'] },
      ),
    },
    interfaces: {
      ReservableResource: {
        properties: {
          id: 'id',
          label: 'bayLabel',
          capacity: 'vehicleSlots',
          readiness: 'readiness',
        },
        links: {},
        actions: {},
      },
    },
  });

  // 6. ObjectType: CorridorControlDirective (Observation — 政警道路管制指令)
  doc.objectTypes.push({
    apiName: 'CorridorControlDirective',
    displayName: 'Gov-Police Corridor Control Directive',
    description: 'HKPF / TD ETCC / FSD traffic control directive recorded by TOC Liaison Officer',
    primaryKey: 'id',
    titleProperty: 'reason',
    groups: ['ClearwaterGovPoliceCoordination'],
    properties: {
      id: prop('Directive identifier (directive-<id>)', { type: 'string' }),
      eventId: sharedRef('eventId', true),
      checkpointSiteId: prop('Controlled chokepoint Site FK (backs DirectiveCheckpointSite)', { type: 'string' }),
      liaisonMembershipId: prop('Recording Liaison EventMembership FK (backs DirectiveLiaisonMember)', { type: 'string' }),
      agency: prop('Issuing public agency', { type: 'string', enum: AGENCIES }),
      controlMode: prop('Corridor control posture', { type: 'string', enum: CONTROL_MODES }),
      maxVehiclesPer15Min: prop('Authorized vehicle quota per 15 minutes across checkpoint', {
        type: 'integer',
        minimum: 0,
        maximum: 120,
      }),
      addedDelayMinutes: prop('Estimated added corridor traversal delay in minutes', {
        type: 'integer',
        minimum: 0,
        maximum: 240,
      }),
      reason: prop('Control directive operational reason', { type: 'string' }),
      effectiveFrom: prop('Directive effective start timestamp', { type: 'string', format: 'date-time' }),
      effectiveUntil: prop('Directive effective end or review timestamp', { type: 'string', format: 'date-time' }),
      status: prop('Directive lifecycle status', { type: 'string', enum: ['active', 'superseded', 'archived'] }),
      sourceSystem: sharedRef('sourceSystem', true),
      sourceId: sharedRef('sourceId', true),
      sourceVersion: sharedRef('sourceVersion', false),
      occurredAt: sharedRef('occurredAt', true),
      recordedAt: sharedRef('recordedAt', true),
      confirmationState: sharedRef('confirmationState', true),
    },
    interfaces: {
      Observation: {
        properties: {
          sourceSystem: 'sourceSystem',
          sourceId: 'sourceId',
          sourceVersion: 'sourceVersion',
          occurredAt: 'occurredAt',
          recordedAt: 'recordedAt',
          confirmationState: 'confirmationState',
        },
        links: {},
        actions: {},
      },
    },
  });

  // 7. ObjectType: AgencyCoordinationTicket (Zero-PII 政警协同放行单)
  doc.objectTypes.push({
    apiName: 'AgencyCoordinationTicket',
    displayName: 'Gov-Police Agency Coordination Ticket',
    description: 'Anonymized (zero-PII) fleet wave clearance or emergency support ticket managed via Liaison Desk',
    primaryKey: 'id',
    titleProperty: 'title',
    groups: ['ClearwaterGovPoliceCoordination'],
    properties: {
      id: prop('Ticket identifier (ticket-<id>)', { type: 'string' }),
      eventId: sharedRef('eventId', true),
      directiveId: prop('Governing CorridorControlDirective FK (backs TicketControlDirective)', { type: 'string' }),
      liaisonMembershipId: prop('Assigned Liaison EventMembership FK (backs TicketLiaisonMember)', { type: 'string' }),
      title: prop('Anonymized coordination request summary', { type: 'string' }),
      targetAgency: prop('Target public agency', { type: 'string', enum: AGENCIES }),
      requestKind: prop(
        'Coordination protocol category',
        { type: 'string', enum: ['priority_player_wave', 'holding_release_quota', 'qrf_breakdown_assist', 'emergency_lane_ack'] },
      ),
      priorityBand: prop('Highest priority band in batch (1..4)', { type: 'integer', minimum: 1, maximum: 4 }),
      vehicleCallsignsSummary: prop('Comma-separated vehicle callsigns (no driver/player PII)', { type: 'string' }),
      permitBatchSummary: prop('Closed-road permit batch verification summary', { type: 'string' }),
      vehicleCount: prop('Total vehicles in coordination batch', { type: 'integer', minimum: 1 }),
      passengerTotal: prop('Aggregate passenger count (no guest identities)', { type: 'integer', minimum: 0 }),
      requestedWindowStart: prop('Requested checkpoint passage start time', { type: 'string', format: 'date-time' }),
      requestedWindowEnd: prop('Requested checkpoint passage end time', { type: 'string', format: 'date-time' }),
      approvedQuota: prop('Agency-approved vehicle release quota (0 until cleared)', { type: 'integer', minimum: 0 }),
      agencyReferenceCode: prop('HKPF/TD desk receipt reference number', { type: ['string', 'null'] }, false),
      liaisonNotes: prop('Operational liaison remarks (strictly non-PII)', { type: ['string', 'null'] }, false),
      ticketState: prop('Liaison Desk Machinery lifecycle state', { type: 'string', enum: TICKET_STATES }),
      status: prop('Record retention status', { type: 'string', enum: ['open', 'closed', 'archived'] }),
    },
    interfaces: {},
  });

  // 8. ObjectType: AgencyCoordinationTicketStatusLog (Machinery ProcessLog)
  const templateLog = findObject('TransferLegDispatchStateLog');
  doc.objectTypes.push({
    apiName: 'AgencyCoordinationTicketStatusLog',
    displayName: 'Agency Coordination Ticket process log',
    description: 'Committed state transitions of AgencyCoordinationTicket.ticketState across the Liaison Desk SLA',
    primaryKey: 'id',
    titleProperty: 'name',
    groups: ['ClearwaterGovPoliceCoordination', 'GovernanceAndProcess'],
    typeClasses: [
      { kind: 'machinery-log', name: 'AgencyCoordinationTicket' },
      { kind: 'machinery-property', name: 'ticketState' },
    ],
    properties: structuredClone(templateLog.properties),
    interfaces: structuredClone(templateLog.interfaces),
    machinery: {
      states: [
        { name: 'draft_requested', dwellSeconds: 120 },
        { name: 'relayed_to_agency', dwellSeconds: 180 },
        { name: 'agency_acknowledged', dwellSeconds: 300 },
        { name: 'cleared_window', terminal: true },
        { name: 'denied_hold', terminal: true },
        { name: 'cancelled', terminal: true },
      ],
      transitions: [
        { from: null, to: 'draft_requested', action: 'OpenAgencyCoordinationTicket' },
        {
          from: 'draft_requested',
          to: 'relayed_to_agency',
          action: 'RelayTicketToAgency',
          execution: { subject: 'ticket' },
        },
        {
          from: 'relayed_to_agency',
          to: 'agency_acknowledged',
          action: 'RecordAgencyAcknowledgement',
          execution: { subject: 'ticket' },
        },
        {
          from: 'agency_acknowledged',
          to: 'cleared_window',
          action: 'RecordAgencyClearance',
          execution: { subject: 'ticket' },
        },
        {
          from: 'agency_acknowledged',
          to: 'denied_hold',
          action: 'RecordAgencyDenial',
          execution: { subject: 'ticket' },
        },
        {
          from: 'draft_requested',
          to: 'cancelled',
          action: 'CancelAgencyCoordinationTicket',
          execution: { subject: 'ticket' },
        },
        {
          from: 'relayed_to_agency',
          to: 'cancelled',
          action: 'CancelAgencyCoordinationTicket',
          execution: { subject: 'ticket' },
        },
      ],
      metrics: {
        node: {
          label: 'Active Liaison Tickets',
          aggregation: { op: 'count' },
        },
      },
    },
  });

  // 9. LinkTypes (10 new links — 100% R1 FK-backed)
  doc.linkTypes.push(
    {
      apiName: 'StagingBaySite',
      description: 'Host geographic Site of a StagingBay',
      from: { type: 'StagingBay', name: 'site', cardinality: 'one' },
      to: { type: 'Site', name: 'stagingBays', cardinality: 'many' },
    },
    {
      apiName: 'EventStagingBays',
      description: 'Many-to-many allocation of StagingBays to operational Events',
      from: { type: 'Event', name: 'stagingBays', cardinality: 'many' },
      to: { type: 'StagingBay', name: 'events', cardinality: 'many' },
    },
    {
      apiName: 'TransferLegStagingBay',
      description: 'Assigned drop-off or holding StagingBay for a TransferLeg',
      from: { type: 'TransferLeg', name: 'stagingBay', cardinality: 'one' },
      to: { type: 'StagingBay', name: 'transferLegs', cardinality: 'many' },
    },
    {
      apiName: 'EventCorridorDirectives',
      description: 'Scopes CorridorControlDirectives to an operational Event',
      from: { type: 'CorridorControlDirective', name: 'event', cardinality: 'one' },
      to: { type: 'Event', name: 'corridorDirectives', cardinality: 'many' },
    },
    {
      apiName: 'DirectiveCheckpointSite',
      description: 'Controlled chokepoint Site referenced by a CorridorControlDirective',
      from: { type: 'CorridorControlDirective', name: 'checkpointSite', cardinality: 'one' },
      to: { type: 'Site', name: 'corridorDirectives', cardinality: 'many' },
    },
    {
      apiName: 'DirectiveLiaisonMember',
      description: 'Liaison EventMembership who recorded a CorridorControlDirective',
      from: { type: 'CorridorControlDirective', name: 'liaisonMembership', cardinality: 'one' },
      to: { type: 'EventMembership', name: 'recordedDirectives', cardinality: 'many' },
    },
    {
      apiName: 'EventCoordinationTickets',
      description: 'Scopes AgencyCoordinationTickets to an operational Event',
      from: { type: 'AgencyCoordinationTicket', name: 'event', cardinality: 'one' },
      to: { type: 'Event', name: 'coordinationTickets', cardinality: 'many' },
    },
    {
      apiName: 'TicketControlDirective',
      description: 'Links an AgencyCoordinationTicket to the governing CorridorControlDirective',
      from: { type: 'AgencyCoordinationTicket', name: 'directive', cardinality: 'one' },
      to: { type: 'CorridorControlDirective', name: 'coordinationTickets', cardinality: 'many' },
    },
    {
      apiName: 'TicketLiaisonMember',
      description: 'Assigned Liaison EventMembership handling an AgencyCoordinationTicket',
      from: { type: 'AgencyCoordinationTicket', name: 'liaisonMembership', cardinality: 'one' },
      to: { type: 'EventMembership', name: 'coordinationTickets', cardinality: 'many' },
    },
    {
      apiName: 'TicketAffectedTransfers',
      description: 'Many-to-many binding of anonymized TransferLegs covered by an AgencyCoordinationTicket',
      from: { type: 'AgencyCoordinationTicket', name: 'affectedTransfers', cardinality: 'many' },
      to: { type: 'TransferLeg', name: 'coordinationTickets', cardinality: 'many' },
    },
    {
      apiName: 'AgencyCoordinationTicketStatusLogProcess',
      description: 'Process state transitions of AgencyCoordinationTicket.ticketState',
      from: { type: 'AgencyCoordinationTicketStatusLog', name: 'process', cardinality: 'one' },
      to: { type: 'AgencyCoordinationTicket', name: 'ticketStateLogs', cardinality: 'many' },
    },
  );

  // 10. Guard & Domain Functions
  doc.functionTypes.push(
    {
      apiName: 'CanManageCorridorDirective',
      description: 'Guard verifying liaison/dispatcher role, active membership, event scope, and revision for corridor directives',
      parameters: {
        type: 'object',
        properties: {
          event: objectRefSchema,
          liaisonMembership: objectRefSchema,
          directive: objectRefSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          requireLiaisonRoleOnly: { type: 'boolean' },
        },
        required: ['event', 'liaisonMembership'],
        additionalProperties: false,
      },
      returns: { type: 'boolean' },
    },
    {
      apiName: 'CanTransitionCoordinationTicket',
      description: 'Guard validating Liaison Desk role, event scope, revision, and legal AgencyCoordinationTicket Machinery transition',
      parameters: {
        type: 'object',
        properties: {
          event: objectRefSchema,
          liaisonMembership: objectRefSchema,
          directive: objectRefSchema,
          ticket: objectRefSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          targetState: { type: 'string', enum: TICKET_STATES },
        },
        required: ['targetState'],
        additionalProperties: false,
      },
      returns: { type: 'boolean' },
    },
    {
      apiName: 'CanTriageTransferCorridor',
      description: 'Guard verifying TransferLeg event scope, active dispatch status, and StagingBay readiness/capacity',
      parameters: {
        type: 'object',
        properties: {
          transfer: objectRefSchema,
          stagingBay: objectRefSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
        },
        required: ['transfer'],
        additionalProperties: false,
      },
      returns: { type: 'boolean' },
    },
    {
      apiName: 'EvaluateTeeTimeRisk',
      description: 'Pure calculation of LPGA tee-time & warm-up window risk under Clearwater Bay corridor delay',
      parameters: {
        type: 'object',
        properties: {
          pickupIso: { type: 'string', format: 'date-time' },
          baseDriveMinutes: { type: 'integer', minimum: 1, maximum: 240 },
          corridorDelayMinutes: { type: 'integer', minimum: 0, maximum: 240 },
          teeTimeIso: { type: ['string', 'null'] },
          targetWarmupMinutes: { type: 'integer', minimum: 15, maximum: 120 },
          minCheckInBufferMinutes: { type: 'integer', minimum: 5, maximum: 60 },
        },
        required: ['pickupIso', 'baseDriveMinutes', 'corridorDelayMinutes'],
        additionalProperties: false,
      },
      returns: {
        type: 'object',
        properties: {
          projectedClubArrivalIso: { type: 'string', format: 'date-time' },
          marginToTeeMinutes: { type: ['integer', 'null'] },
          warmUpCompressed: { type: 'boolean' },
          teeTimeBreach: { type: 'boolean' },
          riskLevel: {
            type: 'string',
            enum: ['non_player', 'safe', 'tight', 'warmup_compressed', 'teetime_breach'],
          },
        },
        required: [
          'projectedClubArrivalIso',
          'marginToTeeMinutes',
          'warmUpCompressed',
          'teeTimeBreach',
          'riskLevel',
        ],
      },
    },
    {
      apiName: 'EvaluateClearwaterCorridorPressure',
      description: 'Assess Tai Au Mun chokepoint quota, Clubhouse drop-off spillback risk, and dual-fleet priority triage recommendations',
      parameters: {
        type: 'object',
        properties: {
          eventId: { type: 'string', minLength: 1 },
          horizonStartIso: { type: 'string', format: 'date-time' },
          horizonMinutes: { type: 'integer', minimum: 15, maximum: 240 },
          baseDriveMinutes: { type: 'integer', minimum: 5, maximum: 120 },
        },
        required: ['eventId', 'horizonStartIso'],
        additionalProperties: false,
      },
      returns: {
        type: 'object',
        properties: {
          eventId: { type: 'string' },
          controlMode: { type: 'string' },
          agency: { type: 'string' },
          maxVehiclesPer15Min: { type: 'integer' },
          addedDelayMinutes: { type: 'integer' },
          peak15MinDemand: { type: 'integer' },
          chokepointOverloadVehicles: { type: 'integer' },
          dropoffSlotCapacity: { type: 'integer' },
          peakDropoffDemand: { type: 'integer' },
          spillbackVehicles: { type: 'integer' },
          outerHoldingCapacity: { type: 'integer' },
          outerHoldingOccupied: { type: 'integer' },
          teeTimeBreachCount: { type: 'integer' },
          warmUpCompressedCount: { type: 'integer' },
          recommendedHoldShuttleIds: { type: 'array', items: { type: 'string' } },
          recommendedPriorityWaveIds: { type: 'array', items: { type: 'string' } },
        },
        required: [
          'eventId',
          'controlMode',
          'agency',
          'maxVehiclesPer15Min',
          'addedDelayMinutes',
          'peak15MinDemand',
          'chokepointOverloadVehicles',
          'dropoffSlotCapacity',
          'peakDropoffDemand',
          'spillbackVehicles',
          'outerHoldingCapacity',
          'outerHoldingOccupied',
          'teeTimeBreachCount',
          'warmUpCompressedCount',
          'recommendedHoldShuttleIds',
          'recommendedPriorityWaveIds',
        ],
      },
    },
    {
      apiName: 'ReadClearwaterAnonymizedBrief',
      description: 'Generate an R8-compliant zero-PII fleet clearance brief for HKPF / TD Liaison transmission',
      parameters: {
        type: 'object',
        properties: {
          eventId: { type: 'string', minLength: 1 },
          transferIds: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1, maxItems: 50 },
        },
        required: ['eventId', 'transferIds'],
        additionalProperties: false,
      },
      returns: {
        type: 'object',
        properties: {
          eventId: { type: 'string' },
          vehicleCount: { type: 'integer' },
          passengerTotal: { type: 'integer' },
          priorityBand: { type: 'integer' },
          vehicleCallsignsSummary: { type: 'string' },
          permitBatchSummary: { type: 'string' },
          piiExposed: { type: 'boolean' },
          items: { type: 'array', items: { type: 'object' } },
        },
        required: [
          'eventId',
          'vehicleCount',
          'passengerTotal',
          'priorityBand',
          'vehicleCallsignsSummary',
          'permitBatchSummary',
          'piiExposed',
          'items',
        ],
      },
    },
  );

  // 11. Actions (Complete lifecycle, R1 FK+Link parity, R4 Machinery guards)
  doc.actionTypes.push(
    // --- StagingBay Actions ---
    {
      apiName: 'RegisterStagingBay',
      description: 'Register a capacity-governed clubhouse drop-off or outer holding StagingBay at a Site',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1 },
          site: objectRefSchema,
          bayLabel: { type: 'string', minLength: 1 },
          bayRole: { type: 'string', enum: ['clubhouse_dropoff', 'outer_holding', 'tidal_pocket', 'checkpoint_buffer'] },
          vehicleSlots: { type: 'integer', minimum: 1 },
          windowMinutes: { type: 'integer', minimum: 5 },
          readiness: { type: 'string', enum: ['available', 'unavailable', 'maintenance'] },
        },
        required: ['id', 'site', 'bayLabel', 'bayRole', 'vehicleSlots', 'windowMinutes', 'readiness'],
        additionalProperties: false,
      },
      objectParameters: { site: 'Site' },
      submissionCriteria: [],
      rules: [
        {
          op: 'createObject',
          object: { type: 'StagingBay', id: param('id') },
          properties: {
            id: param('id'),
            siteId: paramPath('site', 'id'),
            bayLabel: param('bayLabel'),
            bayRole: param('bayRole'),
            vehicleSlots: param('vehicleSlots'),
            windowMinutes: param('windowMinutes'),
            readiness: param('readiness'),
          },
        },
        {
          op: 'addLink',
          link: 'StagingBaySite',
          from: { type: 'StagingBay', id: param('id') },
          to: { type: 'Site', id: paramPath('site', 'id') },
        },
      ],
      result: { type: 'StagingBay', id: param('id') },
    },
    {
      apiName: 'AllocateStagingBayToEvent',
      description: 'Allocate a StagingBay to an operational Event via EventStagingBays',
      parameters: {
        type: 'object',
        properties: {
          event: objectRefSchema,
          stagingBay: objectRefSchema,
        },
        required: ['event', 'stagingBay'],
        additionalProperties: false,
      },
      objectParameters: { event: 'Event', stagingBay: 'StagingBay' },
      submissionCriteria: [],
      rules: [
        {
          op: 'addLink',
          link: 'EventStagingBays',
          from: { type: 'Event', id: paramPath('event', 'id') },
          to: { type: 'StagingBay', id: paramPath('stagingBay', 'id') },
        },
      ],
      result: { type: 'StagingBay', id: paramPath('stagingBay', 'id') },
    },
    {
      apiName: 'SetStagingBayReadiness',
      description: 'Update StagingBay readiness (including unavailable/maintenance end-of-service)',
      parameters: {
        type: 'object',
        properties: {
          stagingBay: objectRefSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          readiness: { type: 'string', enum: ['available', 'unavailable', 'maintenance'] },
        },
        required: ['stagingBay', 'expectedRevision', 'readiness'],
        additionalProperties: false,
      },
      objectParameters: { stagingBay: 'StagingBay' },
      submissionCriteria: [],
      rules: [
        {
          op: 'editObject',
          object: param('stagingBay'),
          expectedRevision: param('expectedRevision'),
          properties: { readiness: param('readiness') },
        },
      ],
      result: { type: 'StagingBay', id: paramPath('stagingBay', 'id') },
    },

    // --- TransferLeg Clearwater Corridor Actions ---
    {
      apiName: 'ConfigureTransferCorridorProfile',
      description: 'Tag a TransferLeg with Clearwater dual-fleet service class, tee-time anchor, priority band, and closed-road permit',
      parameters: {
        type: 'object',
        properties: {
          transfer: objectRefSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          serviceClass: { type: 'string', enum: SERVICE_CLASSES },
          corridorPriority: { type: 'integer', minimum: 1, maximum: 4 },
          teeTimeAt: { type: ['string', 'null'] },
          closedRoadPermitNo: { type: ['string', 'null'] },
          corridorHoldState: { type: 'string', enum: CORRIDOR_HOLD_STATES },
        },
        required: ['transfer', 'expectedRevision', 'serviceClass', 'corridorPriority', 'corridorHoldState'],
        additionalProperties: false,
      },
      objectParameters: { transfer: 'TransferLeg' },
      submissionCriteria: [
        {
          function: 'CanTriageTransferCorridor',
          arguments: { transfer: param('transfer'), expectedRevision: param('expectedRevision') },
          message: 'TransferLeg is not active or revision mismatched',
        },
      ],
      rules: [
        {
          op: 'editObject',
          object: param('transfer'),
          expectedRevision: param('expectedRevision'),
          properties: {
            serviceClass: param('serviceClass'),
            corridorPriority: param('corridorPriority'),
            teeTimeAt: param('teeTimeAt'),
            closedRoadPermitNo: param('closedRoadPermitNo'),
            corridorHoldState: param('corridorHoldState'),
          },
        },
      ],
      result: { type: 'TransferLeg', id: paramPath('transfer', 'id') },
    },
    {
      apiName: 'AssignTransferStagingBay',
      description: 'Initial assignment of a StagingBay (drop-off slot or outer holding zone) to a TransferLeg',
      parameters: {
        type: 'object',
        properties: {
          transfer: objectRefSchema,
          stagingBay: objectRefSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          corridorHoldState: { type: 'string', enum: CORRIDOR_HOLD_STATES },
          allocations: allocationItemsSchema,
        },
        required: ['transfer', 'stagingBay', 'expectedRevision', 'corridorHoldState', 'allocations'],
        additionalProperties: false,
      },
      objectParameters: { transfer: 'TransferLeg', stagingBay: 'StagingBay' },
      submissionCriteria: [
        {
          function: 'IsUnset',
          arguments: { subject: param('transfer'), property: lit('stagingBayId') },
          message: 'TransferLeg already has a stagingBayId; use ReassignTransferStagingBay',
        },
        {
          function: 'CanTriageTransferCorridor',
          arguments: {
            transfer: param('transfer'),
            stagingBay: param('stagingBay'),
            expectedRevision: param('expectedRevision'),
          },
          message: 'StagingBay is unavailable or TransferLeg revision mismatched',
        },
      ],
      rules: [
        {
          op: 'editObject',
          object: param('transfer'),
          expectedRevision: param('expectedRevision'),
          properties: {
            stagingBayId: paramPath('stagingBay', 'id'),
            corridorHoldState: param('corridorHoldState'),
          },
        },
        {
          op: 'addLink',
          link: 'TransferLegStagingBay',
          from: { type: 'TransferLeg', id: paramPath('transfer', 'id') },
          to: { type: 'StagingBay', id: paramPath('stagingBay', 'id') },
        },
      ],
      result: { type: 'TransferLeg', id: paramPath('transfer', 'id') },
    },
    {
      apiName: 'ReassignTransferStagingBay',
      description: 'Atomically redirect a TransferLeg between outer holding bay and clubhouse drop-off bay',
      parameters: {
        type: 'object',
        properties: {
          transfer: objectRefSchema,
          previousBay: objectRefSchema,
          stagingBay: objectRefSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          corridorHoldState: { type: 'string', enum: CORRIDOR_HOLD_STATES },
          pickupAt: { type: 'string', format: 'date-time' },
          allocations: allocationItemsSchema,
        },
        required: ['transfer', 'previousBay', 'stagingBay', 'expectedRevision', 'corridorHoldState', 'allocations'],
        additionalProperties: false,
      },
      objectParameters: { transfer: 'TransferLeg', previousBay: 'StagingBay', stagingBay: 'StagingBay' },
      submissionCriteria: [
        {
          function: 'RefersTo',
          arguments: {
            subject: param('transfer'),
            property: lit('stagingBayId'),
            actual: paramPath('previousBay', 'id'),
          },
          message: 'previousBay does not match current TransferLeg.stagingBayId',
        },
        {
          function: 'CanTriageTransferCorridor',
          arguments: {
            transfer: param('transfer'),
            stagingBay: param('stagingBay'),
            expectedRevision: param('expectedRevision'),
          },
          message: 'Target StagingBay is unavailable or TransferLeg revision mismatched',
        },
      ],
      rules: [
        {
          op: 'editObject',
          object: param('transfer'),
          expectedRevision: param('expectedRevision'),
          properties: {
            stagingBayId: paramPath('stagingBay', 'id'),
            corridorHoldState: param('corridorHoldState'),
            pickupAt: param('pickupAt'),
          },
        },
        {
          op: 'removeLink',
          link: 'TransferLegStagingBay',
          from: { type: 'TransferLeg', id: paramPath('transfer', 'id') },
          to: { type: 'StagingBay', id: paramPath('previousBay', 'id') },
        },
        {
          op: 'addLink',
          link: 'TransferLegStagingBay',
          from: { type: 'TransferLeg', id: paramPath('transfer', 'id') },
          to: { type: 'StagingBay', id: paramPath('stagingBay', 'id') },
        },
      ],
      result: { type: 'TransferLeg', id: paramPath('transfer', 'id') },
    },
    {
      apiName: 'UpdateTransferCorridorPosture',
      description: 'Update TransferLeg corridorHoldState and optional staggered pickupAt after Liaison clearance or hold order',
      parameters: {
        type: 'object',
        properties: {
          transfer: objectRefSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          corridorHoldState: { type: 'string', enum: CORRIDOR_HOLD_STATES },
          pickupAt: { type: 'string', format: 'date-time' },
        },
        required: ['transfer', 'expectedRevision', 'corridorHoldState', 'pickupAt'],
        additionalProperties: false,
      },
      objectParameters: { transfer: 'TransferLeg' },
      submissionCriteria: [
        {
          function: 'CanTriageTransferCorridor',
          arguments: { transfer: param('transfer'), expectedRevision: param('expectedRevision') },
          message: 'TransferLeg cannot change corridor posture in its current state or revision',
        },
      ],
      rules: [
        {
          op: 'editObject',
          object: param('transfer'),
          expectedRevision: param('expectedRevision'),
          properties: {
            corridorHoldState: param('corridorHoldState'),
            pickupAt: param('pickupAt'),
          },
        },
      ],
      result: { type: 'TransferLeg', id: paramPath('transfer', 'id') },
    },

    // --- CorridorControlDirective Actions ---
    {
      apiName: 'RecordCorridorControlDirective',
      description: 'Record an inbound HKPF / TD ETCC / FSD traffic control directive on the Clearwater Bay corridor (initially unconfirmed)',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1 },
          event: objectRefSchema,
          checkpointSite: objectRefSchema,
          liaisonMembership: objectRefSchema,
          agency: { type: 'string', enum: AGENCIES },
          controlMode: { type: 'string', enum: CONTROL_MODES },
          maxVehiclesPer15Min: { type: 'integer', minimum: 0, maximum: 120 },
          addedDelayMinutes: { type: 'integer', minimum: 0, maximum: 240 },
          reason: { type: 'string', minLength: 1, maxLength: 500 },
          effectiveFrom: { type: 'string', format: 'date-time' },
          effectiveUntil: { type: 'string', format: 'date-time' },
          ...observationProvenanceParams,
        },
        required: [
          'id',
          'event',
          'checkpointSite',
          'liaisonMembership',
          'agency',
          'controlMode',
          'maxVehiclesPer15Min',
          'addedDelayMinutes',
          'reason',
          'effectiveFrom',
          'effectiveUntil',
          'sourceSystem',
          'sourceId',
          'occurredAt',
          'recordedAt',
        ],
        additionalProperties: false,
      },
      objectParameters: {
        event: 'Event',
        checkpointSite: 'Site',
        liaisonMembership: 'EventMembership',
      },
      submissionCriteria: [
        {
          function: 'CanManageCorridorDirective',
          arguments: {
            event: param('event'),
            liaisonMembership: param('liaisonMembership'),
            requireLiaisonRoleOnly: lit(false),
          },
          message: 'Only active event agency_liaison or dispatcher can record a corridor control directive',
        },
      ],
      rules: [
        {
          op: 'createObject',
          object: { type: 'CorridorControlDirective', id: param('id') },
          properties: {
            id: param('id'),
            eventId: paramPath('event', 'id'),
            checkpointSiteId: paramPath('checkpointSite', 'id'),
            liaisonMembershipId: paramPath('liaisonMembership', 'id'),
            agency: param('agency'),
            controlMode: param('controlMode'),
            maxVehiclesPer15Min: param('maxVehiclesPer15Min'),
            addedDelayMinutes: param('addedDelayMinutes'),
            reason: param('reason'),
            effectiveFrom: param('effectiveFrom'),
            effectiveUntil: param('effectiveUntil'),
            status: lit('active'),
            sourceSystem: param('sourceSystem'),
            sourceId: param('sourceId'),
            sourceVersion: param('sourceVersion'),
            occurredAt: param('occurredAt'),
            recordedAt: param('recordedAt'),
            confirmationState: lit('unconfirmed'),
          },
        },
        {
          op: 'addLink',
          link: 'EventCorridorDirectives',
          from: { type: 'CorridorControlDirective', id: param('id') },
          to: { type: 'Event', id: paramPath('event', 'id') },
        },
        {
          op: 'addLink',
          link: 'DirectiveCheckpointSite',
          from: { type: 'CorridorControlDirective', id: param('id') },
          to: { type: 'Site', id: paramPath('checkpointSite', 'id') },
        },
        {
          op: 'addLink',
          link: 'DirectiveLiaisonMember',
          from: { type: 'CorridorControlDirective', id: param('id') },
          to: { type: 'EventMembership', id: paramPath('liaisonMembership', 'id') },
        },
      ],
      result: { type: 'CorridorControlDirective', id: param('id') },
    },
    {
      apiName: 'ConfirmCorridorControlDirective',
      description: 'Liaison Officer confirms verbal/radio HKPF or TD directive verification',
      parameters: {
        type: 'object',
        properties: {
          event: objectRefSchema,
          directive: objectRefSchema,
          liaisonMembership: objectRefSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
        },
        required: ['event', 'directive', 'liaisonMembership', 'expectedRevision'],
        additionalProperties: false,
      },
      objectParameters: {
        event: 'Event',
        directive: 'CorridorControlDirective',
        liaisonMembership: 'EventMembership',
      },
      submissionCriteria: [
        {
          function: 'CanManageCorridorDirective',
          arguments: {
            event: param('event'),
            liaisonMembership: param('liaisonMembership'),
            directive: param('directive'),
            expectedRevision: param('expectedRevision'),
            requireLiaisonRoleOnly: lit(true),
          },
          message: 'Only an active agency_liaison member can confirm a corridor directive',
        },
      ],
      rules: [
        {
          op: 'editObject',
          object: param('directive'),
          expectedRevision: param('expectedRevision'),
          properties: { confirmationState: lit('confirmed') },
        },
      ],
      result: { type: 'CorridorControlDirective', id: paramPath('directive', 'id') },
    },
    {
      apiName: 'ArchiveCorridorControlDirective',
      description: 'End-of-life action superseding or archiving a past CorridorControlDirective',
      parameters: {
        type: 'object',
        properties: {
          event: objectRefSchema,
          directive: objectRefSchema,
          liaisonMembership: objectRefSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
        },
        required: ['event', 'directive', 'liaisonMembership', 'expectedRevision'],
        additionalProperties: false,
      },
      objectParameters: {
        event: 'Event',
        directive: 'CorridorControlDirective',
        liaisonMembership: 'EventMembership',
      },
      submissionCriteria: [
        {
          function: 'CanManageCorridorDirective',
          arguments: {
            event: param('event'),
            liaisonMembership: param('liaisonMembership'),
            directive: param('directive'),
            expectedRevision: param('expectedRevision'),
            requireLiaisonRoleOnly: lit(false),
          },
          message: 'Invalid directive scope or revision for archival',
        },
      ],
      rules: [
        {
          op: 'editObject',
          object: param('directive'),
          expectedRevision: param('expectedRevision'),
          properties: { status: lit('archived') },
        },
      ],
      result: { type: 'CorridorControlDirective', id: paramPath('directive', 'id') },
    },

    // --- AgencyCoordinationTicket Actions (Machinery + M2M + EOL) ---
    {
      apiName: 'OpenAgencyCoordinationTicket',
      description: 'Open an anonymized (zero-PII) Gov-Police coordination ticket for priority player wave or holding release',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1 },
          event: objectRefSchema,
          directive: objectRefSchema,
          liaisonMembership: objectRefSchema,
          title: { type: 'string', minLength: 1, maxLength: 300 },
          targetAgency: { type: 'string', enum: AGENCIES },
          requestKind: {
            type: 'string',
            enum: ['priority_player_wave', 'holding_release_quota', 'qrf_breakdown_assist', 'emergency_lane_ack'],
          },
          priorityBand: { type: 'integer', minimum: 1, maximum: 4 },
          vehicleCallsignsSummary: { type: 'string', minLength: 1, maxLength: 500 },
          permitBatchSummary: { type: 'string', minLength: 1, maxLength: 500 },
          vehicleCount: { type: 'integer', minimum: 1 },
          passengerTotal: { type: 'integer', minimum: 0 },
          requestedWindowStart: { type: 'string', format: 'date-time' },
          requestedWindowEnd: { type: 'string', format: 'date-time' },
          liaisonNotes: { type: ['string', 'null'] },
        },
        required: [
          'id',
          'event',
          'directive',
          'liaisonMembership',
          'title',
          'targetAgency',
          'requestKind',
          'priorityBand',
          'vehicleCallsignsSummary',
          'permitBatchSummary',
          'vehicleCount',
          'passengerTotal',
          'requestedWindowStart',
          'requestedWindowEnd',
        ],
        additionalProperties: false,
      },
      objectParameters: {
        event: 'Event',
        directive: 'CorridorControlDirective',
        liaisonMembership: 'EventMembership',
      },
      submissionCriteria: [
        {
          function: 'CanTransitionCoordinationTicket',
          arguments: {
            event: param('event'),
            directive: param('directive'),
            liaisonMembership: param('liaisonMembership'),
            targetState: lit('draft_requested'),
          },
          message: 'Requires active event directive and valid liaison/dispatcher membership',
        },
      ],
      rules: [
        {
          op: 'createObject',
          object: { type: 'AgencyCoordinationTicket', id: param('id') },
          properties: {
            id: param('id'),
            eventId: paramPath('event', 'id'),
            directiveId: paramPath('directive', 'id'),
            liaisonMembershipId: paramPath('liaisonMembership', 'id'),
            title: param('title'),
            targetAgency: param('targetAgency'),
            requestKind: param('requestKind'),
            priorityBand: param('priorityBand'),
            vehicleCallsignsSummary: param('vehicleCallsignsSummary'),
            permitBatchSummary: param('permitBatchSummary'),
            vehicleCount: param('vehicleCount'),
            passengerTotal: param('passengerTotal'),
            requestedWindowStart: param('requestedWindowStart'),
            requestedWindowEnd: param('requestedWindowEnd'),
            approvedQuota: lit(0),
            agencyReferenceCode: lit(null),
            liaisonNotes: param('liaisonNotes'),
            ticketState: lit('draft_requested'),
            status: lit('open'),
          },
        },
        {
          op: 'addLink',
          link: 'EventCoordinationTickets',
          from: { type: 'AgencyCoordinationTicket', id: param('id') },
          to: { type: 'Event', id: paramPath('event', 'id') },
        },
        {
          op: 'addLink',
          link: 'TicketControlDirective',
          from: { type: 'AgencyCoordinationTicket', id: param('id') },
          to: { type: 'CorridorControlDirective', id: paramPath('directive', 'id') },
        },
        {
          op: 'addLink',
          link: 'TicketLiaisonMember',
          from: { type: 'AgencyCoordinationTicket', id: param('id') },
          to: { type: 'EventMembership', id: paramPath('liaisonMembership', 'id') },
        },
      ],
      result: { type: 'AgencyCoordinationTicket', id: param('id') },
    },
    {
      apiName: 'BindTransferToCoordinationTicket',
      description: 'Attach an affected TransferLeg to an AgencyCoordinationTicket batch (many-to-many)',
      parameters: {
        type: 'object',
        properties: {
          ticket: objectRefSchema,
          transfer: objectRefSchema,
        },
        required: ['ticket', 'transfer'],
        additionalProperties: false,
      },
      objectParameters: { ticket: 'AgencyCoordinationTicket', transfer: 'TransferLeg' },
      submissionCriteria: [
        {
          function: 'SameEventScope',
          arguments: { left: param('ticket'), right: param('transfer') },
          message: 'Ticket and TransferLeg must belong to the same Event',
        },
      ],
      rules: [
        {
          op: 'addLink',
          link: 'TicketAffectedTransfers',
          from: { type: 'AgencyCoordinationTicket', id: paramPath('ticket', 'id') },
          to: { type: 'TransferLeg', id: paramPath('transfer', 'id') },
        },
      ],
      result: { type: 'AgencyCoordinationTicket', id: paramPath('ticket', 'id') },
    },
    {
      apiName: 'RelayTicketToAgency',
      description: 'Liaison Officer relays anonymized coordination batch to HKPF / TD desk (draft_requested -> relayed_to_agency)',
      parameters: {
        type: 'object',
        properties: {
          ticket: objectRefSchema,
          liaisonMembership: objectRefSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          liaisonNotes: { type: ['string', 'null'] },
        },
        required: ['ticket', 'liaisonMembership', 'expectedRevision'],
        additionalProperties: false,
      },
      objectParameters: { ticket: 'AgencyCoordinationTicket', liaisonMembership: 'EventMembership' },
      submissionCriteria: [
        {
          function: 'CanTransitionCoordinationTicket',
          arguments: {
            ticket: param('ticket'),
            liaisonMembership: param('liaisonMembership'),
            expectedRevision: param('expectedRevision'),
            targetState: lit('relayed_to_agency'),
          },
          message: 'Only active agency_liaison can relay a draft_requested ticket',
        },
      ],
      rules: [
        {
          op: 'editObject',
          object: param('ticket'),
          expectedRevision: param('expectedRevision'),
          properties: {
            ticketState: lit('relayed_to_agency'),
            liaisonNotes: param('liaisonNotes'),
          },
        },
      ],
      result: { type: 'AgencyCoordinationTicket', id: paramPath('ticket', 'id') },
    },
    {
      apiName: 'RecordAgencyAcknowledgement',
      description: 'Liaison Officer records HKPF / TD desk receipt reference number (relayed_to_agency -> agency_acknowledged)',
      parameters: {
        type: 'object',
        properties: {
          ticket: objectRefSchema,
          liaisonMembership: objectRefSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          agencyReferenceCode: { type: 'string', minLength: 3, maxLength: 80 },
        },
        required: ['ticket', 'liaisonMembership', 'expectedRevision', 'agencyReferenceCode'],
        additionalProperties: false,
      },
      objectParameters: { ticket: 'AgencyCoordinationTicket', liaisonMembership: 'EventMembership' },
      submissionCriteria: [
        {
          function: 'CanTransitionCoordinationTicket',
          arguments: {
            ticket: param('ticket'),
            liaisonMembership: param('liaisonMembership'),
            expectedRevision: param('expectedRevision'),
            targetState: lit('agency_acknowledged'),
          },
          message: 'Only active agency_liaison can record agency receipt on a relayed ticket',
        },
      ],
      rules: [
        {
          op: 'editObject',
          object: param('ticket'),
          expectedRevision: param('expectedRevision'),
          properties: {
            ticketState: lit('agency_acknowledged'),
            agencyReferenceCode: param('agencyReferenceCode'),
          },
        },
      ],
      result: { type: 'AgencyCoordinationTicket', id: paramPath('ticket', 'id') },
    },
    {
      apiName: 'RecordAgencyClearance',
      description: 'Liaison Officer records HKPF / TD clearance quota & window approval (agency_acknowledged -> cleared_window)',
      parameters: {
        type: 'object',
        properties: {
          ticket: objectRefSchema,
          liaisonMembership: objectRefSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          approvedQuota: { type: 'integer', minimum: 1, maximum: 120 },
          liaisonNotes: { type: ['string', 'null'] },
        },
        required: ['ticket', 'liaisonMembership', 'expectedRevision', 'approvedQuota'],
        additionalProperties: false,
      },
      objectParameters: { ticket: 'AgencyCoordinationTicket', liaisonMembership: 'EventMembership' },
      submissionCriteria: [
        {
          function: 'CanTransitionCoordinationTicket',
          arguments: {
            ticket: param('ticket'),
            liaisonMembership: param('liaisonMembership'),
            expectedRevision: param('expectedRevision'),
            targetState: lit('cleared_window'),
          },
          message: 'Ticket must be agency_acknowledged and handled by active agency_liaison',
        },
      ],
      rules: [
        {
          op: 'editObject',
          object: param('ticket'),
          expectedRevision: param('expectedRevision'),
          properties: {
            ticketState: lit('cleared_window'),
            approvedQuota: param('approvedQuota'),
            liaisonNotes: param('liaisonNotes'),
            status: lit('closed'),
          },
        },
      ],
      result: { type: 'AgencyCoordinationTicket', id: paramPath('ticket', 'id') },
    },
    {
      apiName: 'RecordAgencyDenial',
      description: 'Liaison Officer records HKPF / TD hold enforcement denial (agency_acknowledged -> denied_hold)',
      parameters: {
        type: 'object',
        properties: {
          ticket: objectRefSchema,
          liaisonMembership: objectRefSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          liaisonNotes: { type: 'string', minLength: 1, maxLength: 500 },
        },
        required: ['ticket', 'liaisonMembership', 'expectedRevision', 'liaisonNotes'],
        additionalProperties: false,
      },
      objectParameters: { ticket: 'AgencyCoordinationTicket', liaisonMembership: 'EventMembership' },
      submissionCriteria: [
        {
          function: 'CanTransitionCoordinationTicket',
          arguments: {
            ticket: param('ticket'),
            liaisonMembership: param('liaisonMembership'),
            expectedRevision: param('expectedRevision'),
            targetState: lit('denied_hold'),
          },
          message: 'Ticket must be agency_acknowledged and handled by active agency_liaison',
        },
      ],
      rules: [
        {
          op: 'editObject',
          object: param('ticket'),
          expectedRevision: param('expectedRevision'),
          properties: {
            ticketState: lit('denied_hold'),
            approvedQuota: lit(0),
            liaisonNotes: param('liaisonNotes'),
            status: lit('closed'),
          },
        },
      ],
      result: { type: 'AgencyCoordinationTicket', id: paramPath('ticket', 'id') },
    },
    {
      apiName: 'CancelAgencyCoordinationTicket',
      description: 'Withdraw a draft or relayed coordination ticket before agency acknowledgement',
      parameters: {
        type: 'object',
        properties: {
          ticket: objectRefSchema,
          liaisonMembership: objectRefSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          liaisonNotes: { type: ['string', 'null'] },
        },
        required: ['ticket', 'liaisonMembership', 'expectedRevision'],
        additionalProperties: false,
      },
      objectParameters: { ticket: 'AgencyCoordinationTicket', liaisonMembership: 'EventMembership' },
      submissionCriteria: [
        {
          function: 'CanTransitionCoordinationTicket',
          arguments: {
            ticket: param('ticket'),
            liaisonMembership: param('liaisonMembership'),
            expectedRevision: param('expectedRevision'),
            targetState: lit('cancelled'),
          },
          message: 'Only draft_requested or relayed_to_agency tickets can be cancelled',
        },
      ],
      rules: [
        {
          op: 'editObject',
          object: param('ticket'),
          expectedRevision: param('expectedRevision'),
          properties: {
            ticketState: lit('cancelled'),
            liaisonNotes: param('liaisonNotes'),
            status: lit('archived'),
          },
        },
      ],
      result: { type: 'AgencyCoordinationTicket', id: paramPath('ticket', 'id') },
    },
  );

  // 12. Update ApplyDispatchScenario so multi-wave Clearwater Scenarios can stage StagingBay links too
  const applyScenarioAct = findAction('ApplyDispatchScenario');
  if (applyScenarioAct?.rules?.[0]) {
    const r = applyScenarioAct.rules[0];
    for (const obj of ['StagingBay', 'AgencyCoordinationTicket']) {
      if (!r.objectTypes.includes(obj)) r.objectTypes.push(obj);
    }
    for (const lnk of ['TransferLegStagingBay', 'TicketAffectedTransfers']) {
      if (!r.linkTypes.includes(lnk)) r.linkTypes.push(lnk);
    }
  }

  // 13. Add R8 Least-Privilege GovPoliceLiaisonCopilot AgentProfile (excludes Person, Player, HotelStay, ChannelMessage)
  doc.agentProfiles = doc.agentProfiles || [];
  doc.agentProfiles.push({
    apiName: 'GovPoliceLiaisonCopilot',
    terms: [
      'clearwater',
      'hkpf',
      'police',
      'td',
      'corridor',
      'chokepoint',
      'staging',
      'spillback',
      'teetime',
      'liaison',
    ],
    objects: [
      'Event',
      'EventMembership',
      'Vehicle',
      'Site',
      'StagingBay',
      'TransferLeg',
      'CorridorControlDirective',
      'AgencyCoordinationTicket',
      'TakObservation',
      'OntologyScenario',
    ],
    interfaces: ['WorkItem', 'ReservableResource', 'Observation', 'Scenario'],
    links: [
      'EventVenueSite',
      'EventMemberships',
      'EventVehicles',
      'EventStagingBays',
      'StagingBaySite',
      'EventTransferLegs',
      'TransferLegVehicle',
      'TransferLegOriginSite',
      'TransferLegDestinationSite',
      'TransferLegStagingBay',
      'EventCorridorDirectives',
      'DirectiveCheckpointSite',
      'DirectiveLiaisonMember',
      'EventCoordinationTickets',
      'TicketControlDirective',
      'TicketLiaisonMember',
      'TicketAffectedTransfers',
      'EventTakObservations',
      'TakObservationVehicle',
    ],
    functions: [
      'EvaluateTeeTimeRisk',
      'EvaluateClearwaterCorridorPressure',
      'ReadClearwaterAnonymizedBrief',
      'CheckResourceCapacity',
    ],
    actions: ['SubmitScenarioReviewForMerge'],
    instructions: [
      {
        action: 'SubmitScenarioReviewForMerge',
        text: 'Never forge HKPF/TD approvals or directly mutate live TransferLegs. Stage dual-fleet holding triage in a Scenario for TOC dispatcher review, and route external clearance requests through the human agency_liaison officer.',
      },
      {
        function: 'ReadClearwaterAnonymizedBrief',
        text: 'Never include LPGA player names, nationalities, phone numbers, or hotel rooms in any HKPF/TD liaison packet. Transmit vehicle callsigns, closed-road permit numbers, passenger headcount, and checkpoint windows only.',
      },
    ],
  });
}

// Self-contained function registered into implementation.mjs (must not close over external imports).
export function registerClearwaterHandlers(handlers) {
  const TICKET_EDGES = new Map([
    ['draft_requested', new Set(['relayed_to_agency', 'cancelled'])],
    ['relayed_to_agency', new Set(['agency_acknowledged', 'cancelled'])],
    ['agency_acknowledged', new Set(['cleared_window', 'denied_hold'])],
  ]);

  const PII_FORBIDDEN_RE = /\b(fullName|guestName|contactPhone|roomNumber|confirmationCode)\b/i;

  handlers.set('CanManageCorridorDirective', async (args, { objects }) => {
    if (!objects || objects.model?.scenario) return false;
    const ev = await objects.read(args.event);
    const member = await objects.read(args.liaisonMembership);
    if (!ev || !member) return false;
    const mp = member.properties;
    if (mp.suspended !== false || mp.eventId !== ev.ref.id) return false;
    const allowed = args.requireLiaisonRoleOnly ? ['agency_liaison'] : ['agency_liaison', 'dispatcher'];
    if (!allowed.includes(mp.role)) return false;
    if (args.directive) {
      const dir = await objects.read(args.directive);
      if (!dir || dir.properties.eventId !== ev.ref.id) return false;
      if (args.expectedRevision !== undefined && dir.revision !== args.expectedRevision) return false;
      if (dir.properties.status === 'archived') return false;
    }
    return true;
  });

  handlers.set('CanTransitionCoordinationTicket', async (args, { objects }) => {
    if (!objects || objects.model?.scenario) return false;
    const member = await objects.read(args.liaisonMembership);
    if (!member || member.properties.suspended !== false) return false;

    if (args.targetState === 'draft_requested') {
      if (!args.event || !args.directive) return false;
      const ev = await objects.read(args.event);
      const dir = await objects.read(args.directive);
      return Boolean(
        ev &&
          dir &&
          member.properties.eventId === ev.ref.id &&
          dir.properties.eventId === ev.ref.id &&
          dir.properties.status === 'active' &&
          ['agency_liaison', 'dispatcher'].includes(member.properties.role),
      );
    }

    if (!args.ticket) return false;
    const ticket = await objects.read(args.ticket);
    if (!ticket) return false;
    if (args.expectedRevision !== undefined && ticket.revision !== args.expectedRevision) return false;
    if (member.properties.eventId !== ticket.properties.eventId) return false;
    const allowedRoles = args.targetState === 'cancelled' ? ['agency_liaison', 'dispatcher'] : ['agency_liaison'];
    if (!allowedRoles.includes(member.properties.role)) return false;
    const nextSet = TICKET_EDGES.get(ticket.properties.ticketState);
    return Boolean(nextSet && nextSet.has(args.targetState));
  });

  handlers.set('CanTriageTransferCorridor', async (args, { objects }) => {
    if (!objects) return false;
    const leg = await objects.read(args.transfer);
    if (!leg) return false;
    if (args.expectedRevision !== undefined && leg.revision !== args.expectedRevision) return false;
    if (['completed', 'cancelled'].includes(leg.properties.dispatchState)) return false;
    if (args.stagingBay) {
      const bay = await objects.read(args.stagingBay);
      if (!bay || bay.properties.readiness !== 'available' || bay.properties.vehicleSlots < 1) return false;
    }
    return true;
  });

  handlers.set('EvaluateTeeTimeRisk', async (args) => {
    const {
      pickupIso,
      baseDriveMinutes,
      corridorDelayMinutes,
      teeTimeIso = null,
      targetWarmupMinutes = 50,
      minCheckInBufferMinutes = 20,
    } = args;
    const pickupMs = Date.parse(pickupIso);
    if (!Number.isFinite(pickupMs)) throw new Error('Invalid pickupIso');
    const arrivalMs = pickupMs + (baseDriveMinutes + corridorDelayMinutes) * 60_000;
    const projectedClubArrivalIso = new Date(arrivalMs).toISOString();
    if (!teeTimeIso) {
      return {
        projectedClubArrivalIso,
        marginToTeeMinutes: null,
        warmUpCompressed: false,
        teeTimeBreach: false,
        riskLevel: 'non_player',
      };
    }
    const teeMs = Date.parse(teeTimeIso);
    if (!Number.isFinite(teeMs)) throw new Error('Invalid teeTimeIso');
    const marginToTeeMinutes = Math.floor((teeMs - arrivalMs) / 60_000);
    const teeTimeBreach = marginToTeeMinutes < minCheckInBufferMinutes;
    const warmUpCompressed = !teeTimeBreach && marginToTeeMinutes < targetWarmupMinutes;
    const riskLevel = teeTimeBreach
      ? 'teetime_breach'
      : warmUpCompressed
        ? 'warmup_compressed'
        : marginToTeeMinutes < targetWarmupMinutes + 15
          ? 'tight'
          : 'safe';
    return {
      projectedClubArrivalIso,
      marginToTeeMinutes,
      warmUpCompressed,
      teeTimeBreach,
      riskLevel,
    };
  });

  handlers.set('EvaluateClearwaterCorridorPressure', async (args, { objects }) => {
    const {
      eventId,
      horizonStartIso,
      horizonMinutes = 90,
      baseDriveMinutes = 28,
    } = args;
    const startMs = Date.parse(horizonStartIso);
    if (!Number.isFinite(startMs)) throw new Error('Invalid horizonStartIso');
    const endMs = startMs + horizonMinutes * 60_000;
    const eventRef = { type: 'Event', id: eventId };

    const directivesPage = await objects.query({
      type: 'CorridorControlDirective',
      from: { object: eventRef, link: 'corridorDirectives' },
      where: { eventId, status: 'active' },
      limit: 50,
    });
    const activeDirectives = (directivesPage.items || [])
      .map((row) => row.properties)
      .sort((a, b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt));
    const latestDir = activeDirectives[0] || {
      controlMode: 'open',
      agency: 'HKPF',
      maxVehiclesPer15Min: 24,
      addedDelayMinutes: 0,
    };

    const baysPage = await objects.query({
      type: 'StagingBay',
      from: { object: eventRef, link: 'stagingBays' },
      limit: 50,
    });
    const bays = (baysPage.items || []).map((row) => row.properties).filter((b) => b.readiness === 'available');
    const dropoffSlotCapacity = bays
      .filter((b) => b.bayRole === 'clubhouse_dropoff')
      .reduce((acc, b) => acc + b.vehicleSlots, 0) || 3;
    const outerHoldingCapacity = bays
      .filter((b) => b.bayRole === 'outer_holding')
      .reduce((acc, b) => acc + b.vehicleSlots, 0) || 18;
    const outerBayIds = new Set(bays.filter((b) => b.bayRole === 'outer_holding').map((b) => b.id));

    const legsPage = await objects.query({
      type: 'TransferLeg',
      from: { object: eventRef, link: 'transferLegs' },
      where: { eventId },
      limit: 200,
    });
    const activeLegs = (legsPage.items || [])
      .map((row) => row.properties)
      .filter((l) => !['completed', 'cancelled', 'declined'].includes(l.dispatchState) && l.pickupAt);

    const bucketCount = Math.max(1, Math.ceil(horizonMinutes / 15));
    const chokepointBuckets = new Array(bucketCount).fill(0);
    const dropoffBuckets = new Array(bucketCount).fill(0);

    let outerHoldingOccupied = 0;
    let teeTimeBreachCount = 0;
    let warmUpCompressedCount = 0;
    const shuttleCandidates = [];
    const priorityWaveCandidates = [];

    for (const leg of activeLegs) {
      const isHeldOuter = leg.corridorHoldState === 'holding_outer' || outerBayIds.has(leg.stagingBayId);
      if (isHeldOuter) outerHoldingOccupied += 1;

      const pickupMs = Date.parse(leg.pickupAt);
      if (!Number.isFinite(pickupMs)) continue;
      const effectiveDelay = leg.corridorHoldState === 'escorted_release'
        ? Math.max(0, Math.floor(latestDir.addedDelayMinutes * 0.35))
        : latestDir.addedDelayMinutes;
      const checkpointPassMs = pickupMs + Math.floor((baseDriveMinutes * 0.65 + effectiveDelay * 0.5) * 60_000);
      const clubArrivalMs = pickupMs + (baseDriveMinutes + effectiveDelay) * 60_000;

      if (!isHeldOuter && checkpointPassMs >= startMs && checkpointPassMs < endMs) {
        const idx = Math.min(bucketCount - 1, Math.floor((checkpointPassMs - startMs) / (15 * 60_000)));
        chokepointBuckets[idx] += 1;
      }
      if (!isHeldOuter && clubArrivalMs >= startMs && clubArrivalMs < endMs) {
        const idx = Math.min(bucketCount - 1, Math.floor((clubArrivalMs - startMs) / (15 * 60_000)));
        dropoffBuckets[idx] += 1;
      }

      if (leg.teeTimeAt) {
        const margin = Math.floor((Date.parse(leg.teeTimeAt) - clubArrivalMs) / 60_000);
        if (margin < 20) teeTimeBreachCount += 1;
        else if (margin < 50) warmUpCompressedCount += 1;
        if ((margin < 55 || latestDir.controlMode !== 'open') && leg.corridorHoldState !== 'escorted_release') {
          priorityWaveCandidates.push({ id: leg.id, margin, priority: leg.corridorPriority || 1 });
        }
      }

      const priority = leg.corridorPriority || (leg.serviceClass === 'spectator_shuttle' ? 4 : 2);
      if (!isHeldOuter && priority >= 3 && checkpointPassMs >= startMs && checkpointPassMs < endMs) {
        shuttleCandidates.push({ id: leg.id, priority, checkpointPassMs });
      }
    }

    const peak15MinDemand = Math.max(0, ...chokepointBuckets);
    const peakDropoffDemand = Math.max(0, ...dropoffBuckets);
    const chokepointOverloadVehicles = Math.max(0, peak15MinDemand - latestDir.maxVehiclesPer15Min);
    const spillbackVehicles = Math.max(0, peakDropoffDemand - dropoffSlotCapacity);

    shuttleCandidates.sort((a, b) => b.priority - a.priority || a.checkpointPassMs - b.checkpointPassMs);
    priorityWaveCandidates.sort((a, b) => a.priority - b.priority || a.margin - b.margin);

    const holdNeeded = Math.max(chokepointOverloadVehicles, spillbackVehicles);
    const availableHoldRoom = Math.max(0, outerHoldingCapacity - outerHoldingOccupied);
    const recommendedHoldShuttleIds = latestDir.controlMode === 'permit_and_player_only' || latestDir.controlMode === 'emergency_all_hold'
      ? shuttleCandidates.slice(0, availableHoldRoom).map((c) => c.id)
      : shuttleCandidates.slice(0, Math.min(availableHoldRoom, holdNeeded)).map((c) => c.id);

    return {
      eventId,
      controlMode: latestDir.controlMode,
      agency: latestDir.agency,
      maxVehiclesPer15Min: latestDir.maxVehiclesPer15Min,
      addedDelayMinutes: latestDir.addedDelayMinutes,
      peak15MinDemand,
      chokepointOverloadVehicles,
      dropoffSlotCapacity,
      peakDropoffDemand,
      spillbackVehicles,
      outerHoldingCapacity,
      outerHoldingOccupied,
      teeTimeBreachCount,
      warmUpCompressedCount,
      recommendedHoldShuttleIds,
      recommendedPriorityWaveIds: priorityWaveCandidates.slice(0, 8).map((c) => c.id),
    };
  });

  handlers.set('ReadClearwaterAnonymizedBrief', async (args, { objects }) => {
    const { eventId, transferIds } = args;
    const uniqueIds = [...new Set(transferIds)];
    const items = [];
    const callsigns = [];
    const permits = [];
    let passengerTotal = 0;
    let priorityBand = 4;

    for (const id of uniqueIds) {
      const leg = await objects.read({ type: 'TransferLeg', id });
      if (!leg || leg.properties.eventId !== eventId) {
        throw new Error(`TransferLeg ${id} out of event scope ${eventId}`);
      }
      const lp = leg.properties;
      let callsign = lp.vehicleId || id;
      let seats = lp.passengers;
      if (lp.vehicleId) {
        const veh = await objects.read({ type: 'Vehicle', id: lp.vehicleId });
        if (veh?.properties?.callsign) callsign = veh.properties.callsign;
        if (veh?.properties?.seats) seats = veh.properties.seats;
      }
      const permit = lp.closedRoadPermitNo || 'UNASSIGNED-PERMIT';
      if (PII_FORBIDDEN_RE.test(callsign) || PII_FORBIDDEN_RE.test(permit)) {
        throw new Error('R8 violation: PII marker detected in external brief field');
      }
      const prio = lp.corridorPriority || 2;
      if (prio < priorityBand) priorityBand = prio;
      passengerTotal += lp.passengers;
      callsigns.push(callsign);
      permits.push(permit);
      items.push({
        transferId: id,
        vehicleCallsign: callsign,
        vehicleSeats: seats,
        passengers: lp.passengers,
        serviceClass: lp.serviceClass || 'player_dedicated',
        corridorPriority: prio,
        closedRoadPermitNo: permit,
        pickupAt: lp.pickupAt || null,
      });
    }

    return {
      eventId,
      vehicleCount: items.length,
      passengerTotal,
      priorityBand,
      vehicleCallsignsSummary: callsigns.join(', '),
      permitBatchSummary: `${permits.filter((p) => p !== 'UNASSIGNED-PERMIT').length}/${items.length} 有效禁区证 (${permits.slice(0, 4).join(', ')}${permits.length > 4 ? '…' : ''})`,
      piiExposed: false,
      items,
    };
  });
}
