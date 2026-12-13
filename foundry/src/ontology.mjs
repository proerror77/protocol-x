/**
 * Project TOC — MDN Man Do Nothing Foundry OntologyDocument (`TocOperations@3.0.0`)
 *
 * Strictly conforms to `@mdn-foundry/engine` v0.3.0 and Palantir Foundry Ontology
 * principles (R1–R8 binding spec):
 * - R1: Strict Link Backing (`<linkEndName>Id` on every `one` end; `removeLink` + `addLink`
 *       with `RefersTo` guard on every FK change; zero bare FKs or denormalized copies).
 * - R2: Global entities (`Person`, `Player`, `Vehicle`, `Room`, `Site`, `Flight`) vs
 *       Event-scoped entities + Join Objects (`EventMembership`, `ArrivalPassenger`) +
 *       many-to-many links (`EventVehicles`, `EventRooms`).
 * - R3: 17 domain/join ObjectTypes + 3 Machinery ProcessLogs + `OntologyScenario`.
 * - R4: `WorkItem`, `ReservableResource`, `Observation`, `ProcessLog`, `Scenario` Interfaces.
 * - R5: `sharedProperties` (`eventId` + 6-field Forge Provenance) & `valueTypes`
 *       (`FlightNumber`, `LocalDate`, `HkLocalTime`, `E164Phone`, `IataAirport`,
 *        `Latitude`, `Longitude`).
 * - R6: Complete lifecycle Actions with `objectParameters` + submissionCriteria guards.
 * - R7: Triple Machinery (`TransferLegDispatchStateLog` -> subprocess `ArrivalPlanReceptionStageLog`,
 *       plus `SessionSessionStateLog`).
 * - R8: Uniform PII `{ sensitivity: 'CONFIDENTIAL', compartments: ['PII'] }` classification &
 *       least-privilege `DispatchCopilot` AgentProfile (excludes `Person`, `Player`, `HotelStay`).
 */

const piiClassification = {
  sensitivity: 'CONFIDENTIAL',
  compartments: ['PII'],
};

const textProp = (description, required = true, extra = {}) => ({
  description,
  schema: { type: 'string' },
  required,
  ...extra,
});

const nullableTextProp = (description, required = false, extra = {}) => ({
  description,
  schema: { type: ['string', 'null'] },
  required,
  ...extra,
});

const dateTimeProp = (description, required = false, extra = {}) => ({
  description,
  schema: { type: 'string', format: 'date-time' },
  required,
  ...extra,
});

const intProp = (description, minimum = 0, required = true, extra = {}) => ({
  description,
  schema: { type: 'integer', minimum },
  required,
  ...extra,
});

const boolProp = (description, required = true, extra = {}) => ({
  description,
  schema: { type: 'boolean' },
  required,
  ...extra,
});

const sharedRef = (sharedProperty, required = true, extra = {}) => ({
  description: 'Shared property',
  schema: {},
  sharedProperty,
  required,
  ...extra,
});

const valueTypeProp = (description, name, required = true, extra = {}) => ({
  description,
  schema: {},
  valueType: { name, version: '1.0.0' },
  required,
  ...extra,
});

const provenanceProps = {
  sourceSystem: sharedRef('sourceSystem', true),
  sourceId: sharedRef('sourceId', true),
  sourceVersion: sharedRef('sourceVersion', false),
  occurredAt: sharedRef('occurredAt', true),
  recordedAt: sharedRef('recordedAt', true),
  confirmationState: sharedRef('confirmationState', true),
};

const observationInterfaceMapping = {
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
};

const objectRefJsonSchema = {
  type: 'object',
  properties: {
    type: { type: 'string', minLength: 1 },
    id: { type: 'string', minLength: 1 },
  },
  required: ['type', 'id'],
  additionalProperties: false,
};

const provenanceParamSchemas = {
  sourceSystem: { type: 'string', minLength: 1 },
  sourceId: { type: 'string', minLength: 1 },
  sourceVersion: { type: 'string', minLength: 1 },
  occurredAt: { type: 'string', format: 'date-time' },
  recordedAt: { type: 'string', format: 'date-time' },
  confirmationState: {
    type: 'string',
    enum: ['unconfirmed', 'provisional', 'confirmed', 'superseded', 'revoked'],
  },
};

const observationProvenanceParamSchemas = {
  sourceSystem: { type: 'string', minLength: 1 },
  sourceId: { type: 'string', minLength: 1 },
  sourceVersion: { type: 'string', minLength: 1 },
  occurredAt: { type: 'string', format: 'date-time' },
  recordedAt: { type: 'string', format: 'date-time' },
};

const provenanceRequired = ['sourceSystem', 'sourceId', 'occurredAt', 'recordedAt', 'confirmationState'];
const observationProvenanceRequired = ['sourceSystem', 'sourceId', 'occurredAt', 'recordedAt'];

const allocationItemsSchema = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      allocation: { type: 'string', minLength: 1, maxLength: 1000 },
      resource: objectRefJsonSchema,
      start: { type: 'string', format: 'date-time' },
      end: { type: 'string', format: 'date-time' },
    },
    required: ['allocation', 'resource', 'start', 'end'],
    additionalProperties: false,
  },
  minItems: 1,
};

const processLogProperties = Object.fromEntries(
  Object.entries({
    id: { type: 'string' },
    name: { type: 'string' },
    processId: { type: 'string' },
    property: { type: 'string' },
    oldState: { type: ['string', 'null'] },
    newState: { type: ['string', 'null'] },
    timestamp: { type: 'string', format: 'date-time' },
    recordedAt: { type: 'string', format: 'date-time' },
    sequence: { type: 'string' },
    action: { type: ['string', 'null'] },
    requestId: { type: ['string', 'null'] },
    taskId: { type: ['string', 'null'] },
    source: { type: ['string', 'null'] },
    actor: { type: 'string' },
    release: { type: 'string' },
  }).map(([name, schema]) => [name, { description: `Process log ${name}`, schema, required: true }]),
);

const scenarioProperties = {
  id: textProp('Scenario identifier'),
  name: textProp('Scenario name'),
  owner: textProp('Owning authenticated identity'),
  state: textProp('Proposal lifecycle state'),
  reviewStatus: {
    description: 'Review status of the current proposal revision',
    schema: { type: 'string', enum: ['draft', 'in-review', 'approved', 'rejected'] },
    required: false,
  },
  revision: {
    description: 'Revision to inspect before changing or merging the proposal',
    schema: { type: 'integer', minimum: 1 },
    required: true,
  },
  expiresAt: dateTimeProp('Expiration time', true),
  syncConflict: {
    description: 'Whether automatic synchronization observed a conflict',
    schema: { type: 'boolean' },
    required: false,
  },
};

const input = (parameter) => ({ parameter });
const inputPath = (parameter, ...path) => ({ parameter, path });
const lit = (literal) => ({ literal });

const provenanceRuleProps = () => ({
  sourceSystem: input('sourceSystem'),
  sourceId: input('sourceId'),
  sourceVersion: input('sourceVersion'),
  occurredAt: input('occurredAt'),
  recordedAt: input('recordedAt'),
  confirmationState: input('confirmationState'),
});

const observationProvenanceRuleProps = () => ({
  sourceSystem: input('sourceSystem'),
  sourceId: input('sourceId'),
  sourceVersion: input('sourceVersion'),
  occurredAt: input('occurredAt'),
  recordedAt: input('recordedAt'),
  confirmationState: lit('unconfirmed'),
});

const baseScenarioParams = {
  id: { type: 'string', format: 'uuid' },
  revision: { type: 'integer', minimum: 1 },
};
const snapshotSchema = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const approvalDecisionSchema = {
  type: 'object',
  description: 'Optional decision interpreted by the installed review adapter',
};

function makeScenarioReviewAction(apiName, description, fields, requiredFields, review) {
  return {
    apiName,
    description,
    parameters: {
      type: 'object',
      properties: { ...baseScenarioParams, ...fields },
      required: ['id', 'revision', ...requiredFields],
      additionalProperties: false,
    },
    objectParameters: {},
    submissionCriteria: [],
    rules: [
      {
        op: 'reviewScenario',
        scenario: input('id'),
        expectedRevision: input('revision'),
        review,
      },
    ],
    result: { type: 'OntologyScenario', id: input('id') },
  };
}

const impactParameters = {
  type: 'object', additionalProperties: false,
  properties: {
    impact: objectRefJsonSchema, expectedRevision: { type: 'integer', minimum: 1 },
    sequence: { type: 'integer', minimum: 1 },
    event: { type: 'string', minLength: 1, maxLength: 160 },
    phase: { type: 'string', enum: ['monitor','review','approved','invalidated','sent','stop_requested','stopped','completed','closed'] },
    observedAt: { type: 'string', format: 'date-time' },
    evidence: { type: 'string', minLength: 1, maxLength: 8192 },
    digest: snapshotSchema,
  },
  required: ['impact', 'expectedRevision', 'sequence', 'event', 'phase', 'observedAt', 'evidence', 'digest'],
};

export const tocOntologyDocument = {
  id: 'TocOperations',
  version: '3.4.0',

  // ===========================================================================
  // R5 — Shared Properties & Value Types
  // ===========================================================================
  sharedProperties: [
    {
      apiName: 'eventId',
      description: 'Immutable owning operational event scope key',
      schema: { type: 'string', minLength: 1 },
      required: true,
    },
    {
      apiName: 'sourceSystem',
      description: 'Forge provenance: originating upstream system identifier',
      schema: { type: 'string', minLength: 1 },
      required: true,
    },
    {
      apiName: 'sourceId',
      description: 'Forge provenance: stable record identifier within sourceSystem',
      schema: { type: 'string', minLength: 1 },
      required: true,
    },
    {
      apiName: 'sourceVersion',
      description: 'Forge provenance: optional upstream revision or ETag',
      schema: { type: 'string', minLength: 1 },
      required: false,
    },
    {
      apiName: 'occurredAt',
      description: 'Forge provenance: domain event or external observation timestamp',
      schema: { type: 'string', format: 'date-time' },
      required: true,
    },
    {
      apiName: 'recordedAt',
      description: 'Forge provenance: server ingestion or recording timestamp',
      schema: { type: 'string', format: 'date-time' },
      required: true,
    },
    {
      apiName: 'confirmationState',
      description: 'Forge provenance: epistemic confirmation status',
      schema: {
        type: 'string',
        enum: ['unconfirmed', 'provisional', 'confirmed', 'superseded', 'revoked'],
      },
      required: true,
    },
  ],

  valueTypes: [
    {
      apiName: 'FlightNumber',
      version: '1.0.0',
      description: 'IATA/ICAO flight designator (e.g. CX881)',
      schema: { type: 'string', pattern: '^[A-Z0-9]{2}\\d{1,4}[A-Z]?$' },
    },
    {
      apiName: 'LocalDate',
      version: '1.0.0',
      description: 'ISO 8601 calendar date (YYYY-MM-DD)',
      schema: { type: 'string', format: 'date' },
    },
    {
      apiName: 'HkLocalTime',
      version: '1.0.0',
      description: 'Hong Kong local 24-hour clock time (HH:MM)',
      schema: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' },
    },
    {
      apiName: 'E164Phone',
      version: '1.0.0',
      description: 'International E.164 telephone number',
      schema: { type: 'string', pattern: '^\\+[1-9]\\d{6,14}$' },
    },
    {
      apiName: 'IataAirport',
      version: '1.0.0',
      description: 'Three-letter IATA airport code (e.g. HKG)',
      schema: { type: 'string', pattern: '^[A-Z]{3}$' },
    },
    {
      apiName: 'Latitude',
      version: '1.0.0',
      description: 'WGS84 latitude in decimal degrees [-90, 90]',
      schema: { type: 'number', minimum: -90, maximum: 90 },
    },
    {
      apiName: 'Longitude',
      version: '1.0.0',
      description: 'WGS84 longitude in decimal degrees [-180, 180]',
      schema: { type: 'number', minimum: -180, maximum: 180 },
    },
  ],

  typeGroups: [
    {
      apiName: 'GlobalAssets',
      displayName: 'Global Entities & Assets',
      description: 'Cross-event entities reusable across tournaments and conferences',
      objectTypes: ['Person', 'Player', 'Vehicle', 'Room', 'Site', 'Flight'],
    },
    {
      apiName: 'CoreDispatch',
      displayName: 'Event Operations & Dispatch',
      description: 'Event-scoped operations, join objects, reception plans, hotel stays, and sessions',
      objectTypes: [
        'Event',
        'EventMembership',
        'TransferLeg',
        'ArrivalPlan',
        'ArrivalPassenger',
        'HotelStay',
        'Session',
      ],
    },
    {
      apiName: 'ExternalObservations',
      displayName: 'Observations & Field Reports (Unconfirmed)',
      description: 'Read-isolated external observations and field channel messages implementing Observation',
      objectTypes: ['FlightObservation', 'TakObservation', 'ChannelMessage'],
    },
    {
      apiName: 'GovernanceAndProcess',
      displayName: 'Machinery & Scenarios',
      description: 'Machinery process state logs and HITL scenario proposals',
      objectTypes: [
        'TransferLegDispatchStateLog',
        'ArrivalPlanReceptionStageLog',
        'SessionSessionStateLog',
        'OntologyScenario',
      ],
    },
  ],

  // ===========================================================================
  // R4 — Interfaces
  // ===========================================================================
  interfaceTypes: [
    {
      apiName: 'WorkItem',
      description: 'Domain-agnostic operational work item projected to Web and Android dispatch clients',
      properties: {
        id: textProp('Unique work item identifier'),
        eventId: sharedRef('eventId', true),
        title: textProp('Display title'),
        dispatchStatus: {
          description: 'Assignment acknowledgement and lifecycle state',
          schema: {
            type: 'string',
            enum: ['assigned', 'acknowledged', 'declined', 'completed', 'cancelled'],
          },
          required: true,
        },
        requiredCapacity: intProp('Minimum required capacity (seats/attendees)', 1, true),
        pickupAt: dateTimeProp('Optional scheduled pickup or start timestamp', false),
      },
      optionalProperties: ['pickupAt'],
      links: {
        owner: { target: 'Person', cardinality: 'one', required: false },
        assignedResource: { target: 'ReservableResource', cardinality: 'one', required: false },
      },
      actions: {
        acknowledge: {
          parameters: {
            type: 'object',
            properties: {
              item: objectRefJsonSchema,
              expectedRevision: { type: 'integer', minimum: 1 },
            },
            required: ['item', 'expectedRevision'],
            additionalProperties: false,
          },
          objectParameters: { item: 'WorkItem' },
          required: true,
        },
        decline: {
          parameters: {
            type: 'object',
            properties: {
              item: objectRefJsonSchema,
              expectedRevision: { type: 'integer', minimum: 1 },
              reason: { type: 'string', maxLength: 300 },
            },
            required: ['item', 'expectedRevision'],
            additionalProperties: false,
          },
          objectParameters: { item: 'WorkItem' },
          required: true,
        },
        complete: {
          parameters: {
            type: 'object',
            properties: {
              item: objectRefJsonSchema,
              expectedRevision: { type: 'integer', minimum: 1 },
            },
            required: ['item', 'expectedRevision'],
            additionalProperties: false,
          },
          objectParameters: { item: 'WorkItem' },
          required: true,
        },
        cancel: {
          parameters: {
            type: 'object',
            properties: {
              item: objectRefJsonSchema,
              expectedRevision: { type: 'integer', minimum: 1 },
              reason: { type: 'string', maxLength: 300 },
            },
            required: ['item', 'expectedRevision'],
            additionalProperties: false,
          },
          objectParameters: { item: 'WorkItem' },
          required: true,
        },
      },
    },
    {
      apiName: 'ReservableResource',
      description: 'Global capacity-bearing operational resource (Vehicle, Room)',
      properties: {
        id: textProp('Unique resource identifier'),
        label: textProp('Human-readable callsign or room label'),
        capacity: intProp('Maximum capacity', 1, true),
        readiness: {
          description: 'Operational availability state',
          schema: { type: 'string', enum: ['available', 'unavailable', 'maintenance'] },
          required: true,
        },
      },
      optionalProperties: [],
      links: {},
      actions: {},
    },
    {
      apiName: 'Observation',
      description: 'Read-isolated external observation or field report carrying 6-field Forge provenance (always written unconfirmed)',
      properties: provenanceProps,
      optionalProperties: ['sourceVersion'],
      links: {},
      actions: {},
    },
    {
      apiName: 'ProcessLog',
      description: 'Observed changes to an Ontology process state',
      properties: processLogProperties,
      optionalProperties: [],
      links: {},
      actions: {},
    },
    {
      apiName: 'Scenario',
      description: 'An owned or explicitly shared Scenario proposal',
      properties: scenarioProperties,
      optionalProperties: [],
      links: {},
      actions: {},
    },
  ],

  // ===========================================================================
  // R2 & R3 — ObjectTypes (17 Domain/Join + 3 ProcessLog + Scenario = 21)
  // ===========================================================================
  objectTypes: [
    {
      apiName: 'OperatorEndpoint', displayName: 'Operator endpoint',
      description: 'Verified client registration for a single event membership, never a raw credential',
      primaryKey: 'id', titleProperty: 'client', interfaces: {},
      properties: { id: textProp('Opaque per-event binding key'), membershipId: textProp('Operator membership'),
        client: textProp('Client family'), suspended: boolProp('Disable this client independently of the person') },
    },
    {
      apiName: 'FieldReceipt', displayName: 'Field receipt', description: 'Device receipt distinct from operator acceptance',
      primaryKey: 'id', titleProperty: 'status', interfaces: {},
      properties: { id: textProp('Delivery correlation key'), endpointId: textProp('Receiving client'),
        transferId: textProp('Delivered transfer'), taskRevision: intProp('Delivered revision',1),
        status: textProp('Receipt lifecycle'), receivedAt: dateTimeProp('Device confirmation',true) },
    },
    {
      apiName: 'OperationalResponse', displayName: 'Operational response',
      description: 'Independent incident, responsibility and outcome for one monitored requirement',
      primaryKey: 'id', titleProperty: 'measure', interfaces: {},
      properties: {
        id: textProp('Response stream identifier'),
        requirementId: textProp('Bound information requirement'),
        owner: textProp('Responsible desk'),
        status: textProp('monitoring, open, acknowledged, resolved or archived'),
        episode: intProp('Sequence at first detection, or zero'),
        condition: textProp('Latest verified condition or evidence gap'),
        measure: textProp('Recommended measure'),
        outcome: textProp('Monitoring outcome'),
        evidenceDigest: textProp('Last assessed evidence', false),
        openedAt: textProp('First detection, empty before detection', false),
        acknowledgedBy: textProp('Simulated handling seat, empty until accepted', false),
        acknowledgedAt: textProp('Acceptance time, empty until accepted', false),
        resolvedAt: textProp('Recovery time, empty without recovery', false),
      },
    },
    {
      apiName: 'RouteImpact', displayName: 'Route impact and response',
      description: 'Versioned impact of a route observation on a shuttle transfer',
      primaryKey: 'id', titleProperty: 'event', interfaces: {},
      properties: {
        id: textProp('Assessment record'), transferId: textProp('Affected TransferLeg'),
        sequence: intProp('Event order'), event: textProp('Trigger'), phase: textProp('Operational phase'),
        status: textProp('pending, active or archived'), routeDigest: textProp('Planned geometry fingerprint'),
        provider: textProp('Route source'), meters: intProp('Rounded driving distance, zero if unknown'),
        seconds: intProp('Static driving time, zero if unknown'), plannedAt: dateTimeProp('Planning time', true),
        observedAt: dateTimeProp('Assessment time'), evidence: textProp('Frozen evidence and review references', false),
        responses: textProp('Frozen concurrent responses at this decision', false),
        digest: textProp('Dependency fingerprint', false), response: textProp('Required response', false),
        severity: textProp('Severity', false), owner: textProp('Responsible desk', false),
        reason: textProp('Evidence supporting the response', false), policy: textProp('Rule revision', false),
        excludePrimary: boolProp('Do not use original route', false),
        needsVerification: boolProp('Require evidence before planning', false),
      },
    },
    {
      apiName: 'InformationRequirement', displayName: 'Transfer information requirement',
      description: 'One time-bounded question about a transfer, with a source and a review owner',
      primaryKey: 'id', titleProperty: 'question', interfaces: {},
      properties: {
        id: textProp('Requirement identifier'),
        transferId: textProp('Transfer under observation'),
        question: textProp('Question to keep answered'),
        owner: textProp('Role responsible for missing evidence'),
        source: textProp('Allowed observation source'),
        fallback: textProp('Authorized secondary source'),
        maxAgeSeconds: intProp('Maximum acceptable observation age', 1),
        deadline: dateTimeProp('Stop monitoring at this instant', true),
        status: { description: 'Evidence coverage', required: true,
          schema: { type: 'string', enum: ['missing', 'satisfied', 'expired', 'conflict', 'cancelled'] } },
        evidenceDigest: textProp('Dependency fingerprint', false),
        validUntil: dateTimeProp('Latest instant this evidence may be used'),
        nextCheck: dateTimeProp('Next observation check'),
      },
    },
    // 1. Event
    {
      apiName: 'Event',
      displayName: 'Operational Event',
      description: 'An isolated tournament, conference, or field operation activity',
      primaryKey: 'id',
      titleProperty: 'title',
      groups: ['CoreDispatch'],
      properties: {
        id: textProp('Event identifier (e.g. golf-demo)'),
        title: textProp('Event display title'),
        domain: {
          description: 'Operational domain template',
          schema: { type: 'string', enum: ['golf', 'conference', 'custom'] },
          required: true,
        },
        status: {
          description: 'Event lifecycle status',
          schema: { type: 'string', enum: ['planned', 'active', 'archived'] },
          required: true,
        },
        startsAt: dateTimeProp('Scheduled event start timestamp', true),
        endsAt: dateTimeProp('Scheduled event end timestamp', true),
        timezone: textProp('IANA timezone name (default Asia/Hong_Kong)', true),
        venueSiteId: nullableTextProp('Optional primary venue Site FK (backs EventVenueSite)', false),
      },
      interfaces: {},
    },
    // 2. Person (Global)
    {
      apiName: 'Person',
      displayName: 'Operator Person',
      description: 'Global identity of a field operator reusable across events via EventMembership',
      primaryKey: 'id',
      titleProperty: 'name',
      groups: ['GlobalAssets'],
      properties: {
        id: textProp('Global Person identifier (person-<id>)'),
        name: textProp('Full name', true, { classification: piiClassification }),
        contactPhone: valueTypeProp('Operator E.164 mobile phone number', 'E164Phone', false, {
          classification: piiClassification,
        }),
        ...provenanceProps,
      },
      interfaces: {},
    },
    // 3. EventMembership (Event-scoped Join Object)
    {
      apiName: 'EventMembership',
      displayName: 'Event Membership',
      description: 'Event-scoped assignment of a global Person with role, callsign, and suspension state',
      primaryKey: 'id',
      titleProperty: 'callsign',
      groups: ['CoreDispatch'],
      properties: {
        id: textProp('Deterministic membership ID (${eventId}:${personId})'),
        eventId: sharedRef('eventId', true),
        personId: textProp('Global Person FK (backs PersonMemberships)'),
        role: {
          description: 'Operational role within this event',
          schema: { type: 'string', enum: ['dispatcher', 'staff', 'driver', 'greeter', 'steward'] },
          required: true,
        },
        callsign: textProp('Event-scoped radio / TAK callsign'),
        suspended: boolProp('Whether member is suspended from dispatch in this event'),
      },
      interfaces: {},
    },
    // 4. Vehicle (Global)
    {
      apiName: 'Vehicle',
      displayName: 'Shuttle Vehicle',
      description: 'Global ground transport vehicle reusable across events via EventVehicles',
      primaryKey: 'id',
      titleProperty: 'callsign',
      groups: ['GlobalAssets'],
      properties: {
        id: textProp('Global Vehicle identifier'),
        callsign: textProp('Vehicle display callsign'),
        seats: intProp('Passenger seat capacity', 1, true),
        readiness: {
          description: 'Vehicle operational readiness',
          schema: { type: 'string', enum: ['available', 'unavailable', 'maintenance'] },
          required: true,
        },
        ...provenanceProps,
      },
      interfaces: {
        ReservableResource: {
          properties: {
            id: 'id',
            label: 'callsign',
            capacity: 'seats',
            readiness: 'readiness',
          },
          links: {},
          actions: {},
        },
      },
    },
    // 5. Site (Global)
    {
      apiName: 'Site',
      displayName: 'Operational Site',
      description: 'Global geographic location (airport, meeting point, hotel, golf course, venue)',
      primaryKey: 'id',
      titleProperty: 'name',
      groups: ['GlobalAssets'],
      properties: {
        id: textProp('Global Site identifier (site-<slug>)'),
        name: textProp('Human-readable site name'),
        kind: {
          description: 'Operational site category',
          schema: {
            type: 'string',
            enum: ['airport', 'meeting_point', 'hotel', 'golf_course', 'venue', 'other'],
          },
          required: true,
        },
        address: nullableTextProp('Optional street address or terminal description', false),
        latitude: valueTypeProp('WGS84 site latitude', 'Latitude', true),
        longitude: valueTypeProp('WGS84 site longitude', 'Longitude', true),
      },
      interfaces: {},
    },
    // 6. Room (Global)
    {
      apiName: 'Room',
      displayName: 'Conference Room',
      description: 'Global reservable venue room located at a Site, reusable across events via EventRooms',
      primaryKey: 'id',
      titleProperty: 'roomLabel',
      groups: ['GlobalAssets'],
      properties: {
        id: textProp('Global Room identifier'),
        siteId: textProp('Host venue Site FK (backs RoomSite)'),
        roomLabel: textProp('Room display label'),
        capacity: intProp('Room seating capacity', 1, true),
        readiness: {
          description: 'Room readiness state',
          schema: { type: 'string', enum: ['available', 'unavailable', 'maintenance'] },
          required: true,
        },
      },
      interfaces: {
        ReservableResource: {
          properties: {
            id: 'id',
            label: 'roomLabel',
            capacity: 'capacity',
            readiness: 'readiness',
          },
          links: {},
          actions: {},
        },
      },
    },
    // 7. Flight (Global)
    {
      apiName: 'Flight',
      displayName: 'Scheduled Flight',
      description: 'Global flight service entity (${flightNumber}:${serviceDate}) anchoring time-series observations and ArrivalPlans',
      primaryKey: 'id',
      titleProperty: 'flightNumber',
      groups: ['GlobalAssets'],
      properties: {
        id: textProp('Deterministic Flight ID (${flightNumber}:${serviceDate})'),
        flightNumber: valueTypeProp('Primary flight number (e.g. CX881)', 'FlightNumber', true),
        serviceDate: valueTypeProp('Local service date (YYYY-MM-DD)', 'LocalDate', true),
        arrivalAirport: valueTypeProp('Arrival IATA airport code (default HKG)', 'IataAirport', true),
        scheduledAt: dateTimeProp('Published scheduled arrival timestamp', false),
      },
      interfaces: {},
    },
    // 8. FlightObservation (Event-scoped, Observation)
    {
      apiName: 'FlightObservation',
      displayName: 'HKIA Flight Observation',
      description: 'Time-series external airport arrival observation implementing Observation; strictly unconfirmed',
      primaryKey: 'id',
      titleProperty: 'id',
      groups: ['ExternalObservations'],
      properties: {
        id: textProp('Deterministic observation ID (flightobs:${flightNumber}:${serviceDate}:${sourceTime})'),
        eventId: sharedRef('eventId', true),
        flightId: textProp('Global Flight FK (backs FlightObservations)'),
        flightStatus: {
          description: 'External airport status',
          schema: {
            type: 'string',
            enum: ['scheduled', 'estimated', 'delayed', 'landed', 'atGate', 'cancelled', 'other'],
          },
          required: true,
        },
        scheduledAt: dateTimeProp('Observed scheduled arrival time', false),
        estimatedAt: dateTimeProp('Observed estimated arrival time', false),
        actualAt: dateTimeProp('Observed actual landing or gate time', false),
        sourceTime: dateTimeProp('Airport source publication timestamp', true),
        ...provenanceProps,
      },
      interfaces: observationInterfaceMapping,
    },
    // 9. TakObservation (Event-scoped, Observation)
    {
      apiName: 'TakObservation',
      displayName: 'TAK CoT Observation',
      description: 'External ATAK/OpenTAKServer CoT 2.0 observation linked to observed Person or Vehicle; strictly unconfirmed',
      primaryKey: 'id',
      titleProperty: 'cotUid',
      groups: ['ExternalObservations'],
      properties: {
        id: textProp('Deterministic observation ID (takobs:${cotUid}:${observedAt})'),
        eventId: sharedRef('eventId', true),
        cotUid: textProp('CoT event UID'),
        cotType: textProp('CoT event type string'),
        category: {
          description: 'Normalized CoT category',
          schema: { type: 'string', enum: ['position', 'geochat', 'marker', 'opsPtt', 'other'] },
          required: true,
        },
        personId: nullableTextProp('Optional observed Person FK (backs TakObservationPerson)', false),
        vehicleId: nullableTextProp('Optional observed Vehicle FK (backs TakObservationVehicle)', false),
        callsign: nullableTextProp('Sender callsign', false, { classification: piiClassification }),
        latitude: valueTypeProp('WGS84 observed latitude', 'Latitude', false, {
          classification: piiClassification,
        }),
        longitude: valueTypeProp('WGS84 observed longitude', 'Longitude', false, {
          classification: piiClassification,
        }),
        observedAt: dateTimeProp('CoT event timestamp', true),
        staleAt: dateTimeProp('CoT stale timestamp', false),
        ...provenanceProps,
      },
      interfaces: observationInterfaceMapping,
    },
    // 10. TransferLeg (Event-scoped, WorkItem)
    {
      apiName: 'TransferLeg',
      displayName: 'Transfer Leg',
      description: 'Confirmed airport or venue ground transfer work item (Golf domain)',
      primaryKey: 'id',
      titleProperty: 'title',
      groups: ['CoreDispatch'],
      properties: {
        id: textProp('Transfer leg identifier'),
        eventId: sharedRef('eventId', true),
        title: textProp('Transfer leg title'),
        driverId: textProp('Assigned driver Person FK (backs TransferLegDriver)'),
        vehicleId: nullableTextProp('Currently assigned Vehicle FK (backs TransferLegVehicle)', false),
        originSiteId: nullableTextProp('Origin Site FK (backs TransferLegOriginSite)', false),
        destinationSiteId: nullableTextProp('Destination Site FK (backs TransferLegDestinationSite)', false),
        passengers: intProp('Number of passengers', 1, true),
        pickupAt: dateTimeProp('Confirmed ground pickup timestamp', false),
        dispatchState: {
          description: 'Driver acknowledgement state governed by TransferLegDispatchStateLog Machinery',
          schema: {
            type: 'string',
            enum: ['assigned', 'acknowledged', 'declined', 'completed', 'cancelled'],
          },
          required: true,
        },
        declineReason: nullableTextProp('Optional reason if declined or cancelled', false),
        ...provenanceProps,
      },
      interfaces: {
        WorkItem: {
          properties: {
            id: 'id',
            eventId: 'eventId',
            title: 'title',
            dispatchStatus: 'dispatchState',
            requiredCapacity: 'passengers',
            pickupAt: 'pickupAt',
          },
          links: {
            owner: 'driver',
            assignedResource: 'vehicle',
          },
          actions: {
            acknowledge: {
              action: 'AcceptTransfer',
              parameters: { item: 'transfer', expectedRevision: 'expectedRevision' },
            },
            decline: {
              action: 'DeclineTransfer',
              parameters: { item: 'transfer', expectedRevision: 'expectedRevision', reason: 'reason' },
            },
            complete: {
              action: 'CompleteTransfer',
              parameters: { item: 'transfer', expectedRevision: 'expectedRevision' },
            },
            cancel: {
              action: 'CancelTransferLeg',
              parameters: { item: 'transfer', expectedRevision: 'expectedRevision', reason: 'reason' },
            },
          },
        },
      },
    },
    // 11. ArrivalPlan (Event-scoped)
    {
      apiName: 'ArrivalPlan',
      displayName: 'Player Arrival Plan',
      description: 'Normalized airport reception orchestration linking TransferLeg, Flight, meetingPointSite, greeter, ArrivalPassengers, and HotelStays',
      primaryKey: 'id',
      titleProperty: 'title',
      groups: ['CoreDispatch'],
      properties: {
        id: textProp('Arrival plan identifier'),
        eventId: sharedRef('eventId', true),
        title: textProp('Arrival plan display title'),
        transferLegId: textProp('Linked TransferLeg FK (backs ArrivalPlanTransferLeg)'),
        flightId: textProp('Global Flight FK (backs ArrivalPlanFlight)'),
        meetingPointSiteId: textProp('Airport meeting point Site FK (backs ArrivalPlanMeetingPointSite)'),
        greeterId: textProp('Assigned airport greeter Person FK (backs ArrivalPlanGreeter)'),
        transferMinutes: intProp('Estimated airport-to-hotel transfer duration in minutes', 5, true),
        receptionStage: {
          description: 'Declarative Machinery reception lifecycle stage',
          schema: {
            type: 'string',
            enum: ['pending', 'met', 'boarded', 'hotelHandoff', 'checkedIn'],
          },
          required: true,
        },
        ...provenanceProps,
      },
      interfaces: {},
    },
    // 12. Player (Global)
    {
      apiName: 'Player',
      displayName: 'Tournament Player',
      description: 'Global player / VIP guest entity linked to events via ArrivalPassenger',
      primaryKey: 'id',
      titleProperty: 'fullName',
      groups: ['GlobalAssets'],
      properties: {
        id: textProp('Global Player identifier (player-<id>)'),
        fullName: textProp('Player full legal or tournament name', true, {
          classification: piiClassification,
        }),
        nationality: nullableTextProp('Player nationality / ISO country code', false, {
          classification: piiClassification,
        }),
        vipTier: {
          description: 'Hospitality service tier',
          schema: { type: 'string', enum: ['standard', 'vip', 'vvip'] },
          required: true,
        },
        contactPhone: valueTypeProp('Direct player or manager E.164 phone', 'E164Phone', false, {
          classification: piiClassification,
        }),
        notes: nullableTextProp('Special handling or dietary/equipment notes', false, {
          classification: piiClassification,
        }),
        ...provenanceProps,
      },
      interfaces: {},
    },
    // 13. ArrivalPassenger (Event-scoped Join Object)
    {
      apiName: 'ArrivalPassenger',
      displayName: 'Arrival Passenger',
      description: 'Event-scoped join object linking a global Player to an ArrivalPlan with partySize and bagCount',
      primaryKey: 'id',
      titleProperty: 'id',
      groups: ['CoreDispatch'],
      properties: {
        id: textProp('Deterministic passenger ID (${arrivalPlanId}:${playerId})'),
        eventId: sharedRef('eventId', true),
        arrivalPlanId: textProp('ArrivalPlan FK (backs ArrivalPlanPassengers)'),
        playerId: textProp('Global Player FK (backs PlayerArrivalPassengers)'),
        partySize: intProp('Total traveling party size including caddies/family', 1, true),
        bagCount: intProp('Golf bag and luggage count', 0, true),
      },
      interfaces: {},
    },
    // 14. HotelStay (Event-scoped)
    {
      apiName: 'HotelStay',
      displayName: 'Hotel Stay',
      description: 'Single source of truth for hotel booking, room hold, and check-in confirmation gate',
      primaryKey: 'id',
      titleProperty: 'id',
      groups: ['CoreDispatch'],
      properties: {
        id: textProp('Hotel stay identifier (hotelstay:${arrivalPlanId} or unique key)'),
        eventId: sharedRef('eventId', true),
        arrivalPlanId: textProp('ArrivalPlan FK (backs ArrivalPlanHotelStays)'),
        hotelSiteId: textProp('Hotel property Site FK (backs HotelStaySite)'),
        guestName: textProp('Registered primary guest name', true, {
          classification: piiClassification,
        }),
        confirmationCode: nullableTextProp('Hotel booking confirmation reference', false, {
          classification: piiClassification,
        }),
        roomNumber: nullableTextProp('Assigned hotel room number', false, {
          classification: piiClassification,
        }),
        checkInDate: valueTypeProp('Scheduled check-in date (YYYY-MM-DD)', 'LocalDate', true),
        latestCheckIn: valueTypeProp('Latest check-in cutoff time in HK local HH:MM', 'HkLocalTime', false),
        confirmed: boolProp('Whether hotel room hold is confirmed by dispatcher'),
        ...provenanceProps,
      },
      interfaces: {},
    },
    // 15. ChannelMessage (Event-scoped, Observation)
    {
      apiName: 'ChannelMessage',
      displayName: 'Operational Channel Message',
      description: 'Field operational message implementing Observation (unconfirmed evidence, not confirmed fact)',
      primaryKey: 'id',
      titleProperty: 'channel',
      groups: ['ExternalObservations'],
      properties: {
        id: textProp('Channel message identifier (msg-<id>)'),
        eventId: sharedRef('eventId', true),
        subjectTransferLegId: nullableTextProp('Optional subject TransferLeg FK (backs MessageSubject)', false),
        channel: textProp('Operational channel name (e.g. dispatch, airport, hotel)'),
        senderActor: textProp('Sender actor identifier'),
        body: textProp('Message body text', true, { classification: piiClassification }),
        severity: {
          description: 'Operational urgency level',
          schema: { type: 'string', enum: ['info', 'warning', 'urgent'] },
          required: true,
        },
        sentAt: dateTimeProp('Message emission timestamp', true),
        ...provenanceProps,
      },
      interfaces: observationInterfaceMapping,
    },
    // 16. Session (Event-scoped, WorkItem)
    {
      apiName: 'Session',
      displayName: 'Conference Session',
      description: 'Conference session stewardship work item implementing WorkItem identically to TransferLeg',
      primaryKey: 'id',
      titleProperty: 'sessionName',
      groups: ['CoreDispatch'],
      properties: {
        id: textProp('Session identifier'),
        eventId: sharedRef('eventId', true),
        sessionName: textProp('Session title'),
        brief: textProp('Session operational brief'),
        speaker: textProp('Primary speaker name'),
        stewardId: textProp('Assigned steward Person FK (backs SessionSteward)'),
        roomId: nullableTextProp('Assigned Room FK (backs SessionRoom)', false),
        attendees: intProp('Expected attendee count', 1, true),
        pickupAt: dateTimeProp('Optional scheduled session start timestamp', false),
        sessionState: {
          description: 'Steward acknowledgement state governed by SessionSessionStateLog Machinery',
          schema: {
            type: 'string',
            enum: ['assigned', 'acknowledged', 'declined', 'completed', 'cancelled'],
          },
          required: true,
        },
        declineReason: nullableTextProp('Optional reason if declined or cancelled', false),
      },
      interfaces: {
        WorkItem: {
          properties: {
            id: 'id',
            eventId: 'eventId',
            title: 'sessionName',
            dispatchStatus: 'sessionState',
            requiredCapacity: 'attendees',
            pickupAt: 'pickupAt',
          },
          links: {
            owner: 'steward',
            assignedResource: 'room',
          },
          actions: {
            acknowledge: {
              action: 'AcceptSessionStewardship',
              parameters: { item: 'session', expectedRevision: 'expectedRevision' },
            },
            decline: {
              action: 'DeclineSessionStewardship',
              parameters: { item: 'session', expectedRevision: 'expectedRevision', reason: 'reason' },
            },
            complete: {
              action: 'CompleteSession',
              parameters: { item: 'session', expectedRevision: 'expectedRevision' },
            },
            cancel: {
              action: 'CancelSession',
              parameters: { item: 'session', expectedRevision: 'expectedRevision', reason: 'reason' },
            },
          },
        },
      },
    },
    // 17a. TransferLegDispatchStateLog (Machinery)
    {
      apiName: 'TransferLegDispatchStateLog',
      displayName: 'Transfer Leg process log',
      description: 'Committed changes to TransferLeg.dispatchState; proposed Scenario edits are excluded',
      primaryKey: 'id',
      titleProperty: 'name',
      groups: ['GovernanceAndProcess'],
      typeClasses: [
        { kind: 'machinery-log', name: 'TransferLeg' },
        { kind: 'machinery-property', name: 'dispatchState' },
      ],
      properties: processLogProperties,
      machinery: {
        states: [
          { name: 'assigned', dwellSeconds: 900 },
          { name: 'acknowledged', dwellSeconds: 3600 },
          { name: 'declined', dwellSeconds: 300 },
          { name: 'completed', terminal: true },
          { name: 'cancelled', terminal: true },
        ],
        transitions: [
          {
            from: 'assigned',
            to: 'acknowledged',
            action: 'AcceptTransfer',
            execution: { subject: 'transfer' },
          },
          {
            from: 'assigned',
            to: 'declined',
            action: 'DeclineTransfer',
            execution: { subject: 'transfer' },
          },
          {
            from: 'declined',
            to: 'assigned',
            action: 'ReassignDriver',
            execution: { subject: 'transfer' },
          },
          {
            from: 'acknowledged',
            to: 'completed',
            action: 'CompleteTransfer',
            execution: { subject: 'transfer' },
          },
          {
            from: 'assigned',
            to: 'cancelled',
            action: 'CancelTransferLeg',
            execution: { subject: 'transfer' },
          },
          {
            from: 'acknowledged',
            to: 'cancelled',
            action: 'CancelTransferLeg',
            execution: { subject: 'transfer' },
          },
        ],
        subprocesses: [
          { link: 'arrivalPlan', process: 'ArrivalPlanReceptionStageLog' },
        ],
        metrics: {
          node: {
            label: 'Active Transfers',
            aggregation: { op: 'count' },
          },
        },
      },
      interfaces: {
        ProcessLog: {
          properties: Object.fromEntries(Object.keys(processLogProperties).map((k) => [k, k])),
          links: {},
          actions: {},
        },
      },
    },
    // 17b. ArrivalPlanReceptionStageLog (Machinery)
    {
      apiName: 'ArrivalPlanReceptionStageLog',
      displayName: 'Arrival Plan process log',
      description: 'Committed changes to ArrivalPlan.receptionStage; proposed Scenario edits are excluded',
      primaryKey: 'id',
      titleProperty: 'name',
      groups: ['GovernanceAndProcess'],
      typeClasses: [
        { kind: 'machinery-log', name: 'ArrivalPlan' },
        { kind: 'machinery-property', name: 'receptionStage' },
      ],
      properties: processLogProperties,
      machinery: {
        states: [
          { name: 'pending', dwellSeconds: 3600 },
          { name: 'met', dwellSeconds: 1800 },
          { name: 'boarded', dwellSeconds: 5400 },
          { name: 'hotelHandoff', dwellSeconds: 1800 },
          { name: 'checkedIn', terminal: true },
        ],
        transitions: [
          {
            from: 'pending',
            to: 'met',
            action: 'AdvanceReceptionStage',
            execution: { subject: 'plan' },
          },
          {
            from: 'met',
            to: 'boarded',
            action: 'AdvanceReceptionStage',
            execution: { subject: 'plan' },
          },
          {
            from: 'boarded',
            to: 'hotelHandoff',
            action: 'AdvanceReceptionStage',
            execution: { subject: 'plan' },
          },
          {
            from: 'hotelHandoff',
            to: 'checkedIn',
            action: 'ConfirmCheckIn',
            execution: { subject: 'plan' },
          },
        ],
        metrics: {
          node: {
            label: 'Active Plans',
            aggregation: { op: 'count' },
          },
        },
      },
      interfaces: {
        ProcessLog: {
          properties: Object.fromEntries(Object.keys(processLogProperties).map((k) => [k, k])),
          links: {},
          actions: {},
        },
      },
    },
    // 17c. SessionSessionStateLog (Machinery)
    {
      apiName: 'SessionSessionStateLog',
      displayName: 'Conference Session process log',
      description: 'Committed changes to Session.sessionState; proposed Scenario edits are excluded',
      primaryKey: 'id',
      titleProperty: 'name',
      groups: ['GovernanceAndProcess'],
      typeClasses: [
        { kind: 'machinery-log', name: 'Session' },
        { kind: 'machinery-property', name: 'sessionState' },
      ],
      properties: processLogProperties,
      machinery: {
        states: [
          { name: 'assigned', dwellSeconds: 900 },
          { name: 'acknowledged', dwellSeconds: 3600 },
          { name: 'declined', dwellSeconds: 300 },
          { name: 'completed', terminal: true },
          { name: 'cancelled', terminal: true },
        ],
        transitions: [
          {
            from: 'assigned',
            to: 'acknowledged',
            action: 'AcceptSessionStewardship',
            execution: { subject: 'session' },
          },
          {
            from: 'assigned',
            to: 'declined',
            action: 'DeclineSessionStewardship',
            execution: { subject: 'session' },
          },
          {
            from: 'declined',
            to: 'assigned',
            action: 'ReassignSessionSteward',
            execution: { subject: 'session' },
          },
          {
            from: 'acknowledged',
            to: 'completed',
            action: 'CompleteSession',
            execution: { subject: 'session' },
          },
          {
            from: 'assigned',
            to: 'cancelled',
            action: 'CancelSession',
            execution: { subject: 'session' },
          },
          {
            from: 'acknowledged',
            to: 'cancelled',
            action: 'CancelSession',
            execution: { subject: 'session' },
          },
        ],
        metrics: {
          node: {
            label: 'Active Sessions',
            aggregation: { op: 'count' },
          },
        },
      },
      interfaces: {
        ProcessLog: {
          properties: Object.fromEntries(Object.keys(processLogProperties).map((k) => [k, k])),
          links: {},
          actions: {},
        },
      },
    },
    // 18. OntologyScenario
    {
      apiName: 'OntologyScenario',
      displayName: 'Scenario',
      description: 'A persisted proposal and its review lifecycle metadata.',
      primaryKey: 'id',
      titleProperty: 'name',
      groups: ['GovernanceAndProcess'],
      interfaces: {
        Scenario: {
          properties: Object.fromEntries(Object.keys(scenarioProperties).map((k) => [k, k])),
          links: {},
          actions: {},
        },
      },
      properties: {
        ...scenarioProperties,
        release: textProp('Pinned ontology publication'),
        kind: textProp('Scenario storage kind'),
        description: textProp('Author supplied description'),
      },
    },
  ],

  // ===========================================================================
  // R1 & R2 — LinkTypes (35 total: 32 domain/join/M2M + 3 ProcessLog)
  // ===========================================================================
  linkTypes: [
    { apiName: 'EndpointMembership', description: 'Clients of a single operator membership',
      from: { type: 'OperatorEndpoint', name: 'membership', cardinality: 'one' },
      to: { type: 'EventMembership', name: 'endpoints', cardinality: 'many' } },
    { apiName: 'ReceiptEndpoint', description: 'Delivery to an enrolled endpoint',
      from: { type: 'FieldReceipt', name: 'endpoint', cardinality: 'one' },
      to: { type: 'OperatorEndpoint', name: 'receipts', cardinality: 'many' } },
    { apiName: 'ReceiptTransfer', description: 'Delivery evidence for a transfer',
      from: { type: 'FieldReceipt', name: 'transfer', cardinality: 'one' },
      to: { type: 'TransferLeg', name: 'fieldReceipts', cardinality: 'many' } },
    { apiName: 'ResponseRequirement', description: 'Response ownership follows the monitored question',
      from: { type: 'OperationalResponse', name: 'requirement', cardinality: 'one' },
      to: { type: 'InformationRequirement', name: 'responses', cardinality: 'many' } },
    { apiName: 'ImpactTransfer', description: 'One transfer may have many route impact records',
      from: { type: 'RouteImpact', name: 'transfer', cardinality: 'one' },
      to: { type: 'TransferLeg', name: 'routeImpacts', cardinality: 'many' } },
    {
      apiName: 'RequirementTransfer', description: 'Evidence needed by a specific transfer',
      from: { type: 'InformationRequirement', name: 'transfer', cardinality: 'one' },
      to: { type: 'TransferLeg', name: 'requirements', cardinality: 'many' },
    },
    // Event & Global Asset links
    {
      apiName: 'EventVenueSite',
      description: 'Primary venue Site of an operational Event',
      from: { type: 'Event', name: 'venueSite', cardinality: 'one' },
      to: { type: 'Site', name: 'venueEvents', cardinality: 'many' },
    },
    {
      apiName: 'EventMemberships',
      description: 'Connects an Event to its EventMembership join records',
      from: { type: 'EventMembership', name: 'event', cardinality: 'one' },
      to: { type: 'Event', name: 'memberships', cardinality: 'many' },
    },
    {
      apiName: 'PersonMemberships',
      description: 'Connects a global Person to their EventMembership records across events',
      from: { type: 'EventMembership', name: 'person', cardinality: 'one' },
      to: { type: 'Person', name: 'memberships', cardinality: 'many' },
    },
    {
      apiName: 'EventVehicles',
      description: 'Many-to-many allocation of global Vehicles to operational Events',
      from: { type: 'Event', name: 'vehicles', cardinality: 'many' },
      to: { type: 'Vehicle', name: 'events', cardinality: 'many' },
    },
    {
      apiName: 'EventRooms',
      description: 'Many-to-many allocation of global Rooms to operational Events',
      from: { type: 'Event', name: 'rooms', cardinality: 'many' },
      to: { type: 'Room', name: 'events', cardinality: 'many' },
    },
    {
      apiName: 'RoomSite',
      description: 'Host venue Site containing a global Room',
      from: { type: 'Room', name: 'site', cardinality: 'one' },
      to: { type: 'Site', name: 'rooms', cardinality: 'many' },
    },
    // Observations links
    {
      apiName: 'EventFlightObservations',
      description: 'Scopes FlightObservations to an operational Event',
      from: { type: 'FlightObservation', name: 'event', cardinality: 'one' },
      to: { type: 'Event', name: 'flightObservations', cardinality: 'many' },
    },
    {
      apiName: 'FlightObservations',
      description: 'Time-series observations attached to a global Flight',
      from: { type: 'FlightObservation', name: 'flight', cardinality: 'one' },
      to: { type: 'Flight', name: 'observations', cardinality: 'many' },
    },
    {
      apiName: 'EventTakObservations',
      description: 'Scopes TakObservations to an operational Event',
      from: { type: 'TakObservation', name: 'event', cardinality: 'one' },
      to: { type: 'Event', name: 'takObservations', cardinality: 'many' },
    },
    {
      apiName: 'TakObservationPerson',
      description: 'Correlates a TakObservation to the observed global Person',
      from: { type: 'TakObservation', name: 'person', cardinality: 'one' },
      to: { type: 'Person', name: 'takObservations', cardinality: 'many' },
    },
    {
      apiName: 'TakObservationVehicle',
      description: 'Correlates a TakObservation to the observed global Vehicle',
      from: { type: 'TakObservation', name: 'vehicle', cardinality: 'one' },
      to: { type: 'Vehicle', name: 'takObservations', cardinality: 'many' },
    },
    // TransferLeg links
    {
      apiName: 'EventTransferLegs',
      description: 'Connects an operational Event to its TransferLegs',
      from: { type: 'TransferLeg', name: 'event', cardinality: 'one' },
      to: { type: 'Event', name: 'transferLegs', cardinality: 'many' },
    },
    {
      apiName: 'TransferLegDriver',
      description: 'Assigned driver Person for a TransferLeg',
      from: { type: 'TransferLeg', name: 'driver', cardinality: 'one' },
      to: { type: 'Person', name: 'drivenTransferLegs', cardinality: 'many' },
    },
    {
      apiName: 'TransferLegVehicle',
      description: 'Assigned Vehicle for a TransferLeg',
      from: { type: 'TransferLeg', name: 'vehicle', cardinality: 'one' },
      to: { type: 'Vehicle', name: 'transferLegs', cardinality: 'many' },
    },
    {
      apiName: 'TransferLegOriginSite',
      description: 'Origin Site of a TransferLeg',
      from: { type: 'TransferLeg', name: 'originSite', cardinality: 'one' },
      to: { type: 'Site', name: 'originTransferLegs', cardinality: 'many' },
    },
    {
      apiName: 'TransferLegDestinationSite',
      description: 'Destination Site of a TransferLeg',
      from: { type: 'TransferLeg', name: 'destinationSite', cardinality: 'one' },
      to: { type: 'Site', name: 'destinationTransferLegs', cardinality: 'many' },
    },
    // ArrivalPlan, ArrivalPassenger & HotelStay links
    {
      apiName: 'EventArrivalPlans',
      description: 'Connects an operational Event to its ArrivalPlans',
      from: { type: 'ArrivalPlan', name: 'event', cardinality: 'one' },
      to: { type: 'Event', name: 'arrivalPlans', cardinality: 'many' },
    },
    {
      apiName: 'ArrivalPlanTransferLeg',
      description: 'Binds an ArrivalPlan to its ground TransferLeg (1:1)',
      from: { type: 'ArrivalPlan', name: 'transferLeg', cardinality: 'one' },
      to: { type: 'TransferLeg', name: 'arrivalPlan', cardinality: 'one' },
    },
    {
      apiName: 'ArrivalPlanFlight',
      description: 'Binds an ArrivalPlan to its global Flight',
      from: { type: 'ArrivalPlan', name: 'flight', cardinality: 'one' },
      to: { type: 'Flight', name: 'arrivalPlans', cardinality: 'many' },
    },
    {
      apiName: 'ArrivalPlanMeetingPointSite',
      description: 'Airport meeting point Site for an ArrivalPlan',
      from: { type: 'ArrivalPlan', name: 'meetingPointSite', cardinality: 'one' },
      to: { type: 'Site', name: 'meetingPointArrivalPlans', cardinality: 'many' },
    },
    {
      apiName: 'ArrivalPlanGreeter',
      description: 'Assigned airport greeter Person for an ArrivalPlan',
      from: { type: 'ArrivalPlan', name: 'greeter', cardinality: 'one' },
      to: { type: 'Person', name: 'greetedArrivalPlans', cardinality: 'many' },
    },
    {
      apiName: 'EventArrivalPassengers',
      description: 'Scopes ArrivalPassenger join records to an Event',
      from: { type: 'ArrivalPassenger', name: 'event', cardinality: 'one' },
      to: { type: 'Event', name: 'arrivalPassengers', cardinality: 'many' },
    },
    {
      apiName: 'ArrivalPlanPassengers',
      description: 'Links ArrivalPassenger join records to their ArrivalPlan',
      from: { type: 'ArrivalPassenger', name: 'arrivalPlan', cardinality: 'one' },
      to: { type: 'ArrivalPlan', name: 'passengers', cardinality: 'many' },
    },
    {
      apiName: 'PlayerArrivalPassengers',
      description: 'Links global Players to their event-scoped ArrivalPassenger records',
      from: { type: 'ArrivalPassenger', name: 'player', cardinality: 'one' },
      to: { type: 'Player', name: 'arrivalPassengers', cardinality: 'many' },
    },
    {
      apiName: 'EventHotelStays',
      description: 'Scopes HotelStays to an operational Event',
      from: { type: 'HotelStay', name: 'event', cardinality: 'one' },
      to: { type: 'Event', name: 'hotelStays', cardinality: 'many' },
    },
    {
      apiName: 'ArrivalPlanHotelStays',
      description: 'Links HotelStay bookings to their ArrivalPlan',
      from: { type: 'HotelStay', name: 'arrivalPlan', cardinality: 'one' },
      to: { type: 'ArrivalPlan', name: 'hotelStays', cardinality: 'many' },
    },
    {
      apiName: 'HotelStaySite',
      description: 'Hotel property Site for a HotelStay',
      from: { type: 'HotelStay', name: 'hotelSite', cardinality: 'one' },
      to: { type: 'Site', name: 'hotelStays', cardinality: 'many' },
    },
    // ChannelMessage links
    {
      apiName: 'EventChannelMessages',
      description: 'Scopes ChannelMessages to an operational Event',
      from: { type: 'ChannelMessage', name: 'event', cardinality: 'one' },
      to: { type: 'Event', name: 'channelMessages', cardinality: 'many' },
    },
    {
      apiName: 'MessageSubject',
      description: 'Links a ChannelMessage to its subject TransferLeg',
      from: { type: 'ChannelMessage', name: 'subjectTransferLeg', cardinality: 'one' },
      to: { type: 'TransferLeg', name: 'messages', cardinality: 'many' },
    },
    // Conference Session links
    {
      apiName: 'EventSessions',
      description: 'Connects an operational Event to its Conference Sessions',
      from: { type: 'Session', name: 'event', cardinality: 'one' },
      to: { type: 'Event', name: 'sessions', cardinality: 'many' },
    },
    {
      apiName: 'SessionSteward',
      description: 'Assigned steward Person for a Conference Session',
      from: { type: 'Session', name: 'steward', cardinality: 'one' },
      to: { type: 'Person', name: 'stewardedSessions', cardinality: 'many' },
    },
    {
      apiName: 'SessionRoom',
      description: 'Assigned Room for a Conference Session',
      from: { type: 'Session', name: 'room', cardinality: 'one' },
      to: { type: 'Room', name: 'sessions', cardinality: 'many' },
    },
    // Machinery ProcessLog links
    {
      apiName: 'TransferLegDispatchStateLogProcess',
      description: 'State changes of TransferLeg.dispatchState',
      from: { type: 'TransferLegDispatchStateLog', name: 'process', cardinality: 'one' },
      to: { type: 'TransferLeg', name: 'dispatchStateLogs', cardinality: 'many' },
    },
    {
      apiName: 'ArrivalPlanReceptionStageLogProcess',
      description: 'State changes of ArrivalPlan.receptionStage',
      from: { type: 'ArrivalPlanReceptionStageLog', name: 'process', cardinality: 'one' },
      to: { type: 'ArrivalPlan', name: 'receptionStageLogs', cardinality: 'many' },
    },
    {
      apiName: 'SessionSessionStateLogProcess',
      description: 'State changes of Session.sessionState',
      from: { type: 'SessionSessionStateLog', name: 'process', cardinality: 'one' },
      to: { type: 'Session', name: 'sessionStateLogs', cardinality: 'many' },
    },
  ],

  // ===========================================================================
  // R6 — Guard & Domain Functions
  // ===========================================================================
  functionTypes: [
    { apiName: 'CanReceiveTransfer', description: 'Check assignment, event, membership, endpoint and exact revision',
      parameters: { type:'object', properties:{ endpoint: objectRefJsonSchema, transfer: objectRefJsonSchema,
        taskRevision: {type:'integer',minimum:1} }, required:['endpoint','transfer','taskRevision'], additionalProperties:false },
      returns: { type:'boolean' } },
    { apiName: 'EvaluateRouteImpact', description: 'Evaluate bound requirement revisions and supersede prior response',
      edits: true, parameters: impactParameters, returns: objectRefJsonSchema },
    {
      apiName: 'CanTransitionDispatchState',
      description: 'Guard validating legal TransferLeg/Session dispatchState Machinery transitions',
      parameters: {
        type: 'object',
        properties: {
          subject: objectRefJsonSchema,
          property: { type: 'string', minLength: 1 },
          current: { type: 'string' },
          target: { type: 'string' },
        },
        required: ['target'],
        additionalProperties: false,
      },
      returns: { type: 'boolean' },
    },
    {
      apiName: 'CanTransitionReceptionStage',
      description: 'Guard validating legal ArrivalPlan receptionStage transitions and HotelStay confirmation gate',
      parameters: {
        type: 'object',
        properties: {
          plan: objectRefJsonSchema,
          hotelStay: objectRefJsonSchema,
          currentStage: { type: 'string' },
          targetStage: { type: 'string' },
          hotelConfirmed: { type: 'boolean' },
        },
        required: ['targetStage'],
        additionalProperties: false,
      },
      returns: { type: 'boolean' },
    },
    {
      apiName: 'RefersTo',
      description: 'Guard asserting an object FK property equals the expected referenced object ID before removeLink/confirm',
      parameters: {
        type: 'object',
        properties: {
          subject: objectRefJsonSchema,
          property: { type: 'string', minLength: 1 },
          expected: { type: ['string', 'null'] },
          actual: { type: ['string', 'null'] },
        },
        additionalProperties: false,
      },
      returns: { type: 'boolean' },
    },
    {
      apiName: 'IsUnset',
      description: 'Guard asserting an optional FK property is currently unset (null/undefined) before initial assignment',
      parameters: {
        type: 'object',
        properties: {
          subject: objectRefJsonSchema,
          property: { type: 'string', minLength: 1 },
          value: { type: ['string', 'null'] },
        },
        additionalProperties: false,
      },
      returns: { type: 'boolean' },
    },
    {
      apiName: 'IsAssignableMember',
      description: 'Guard verifying an EventMembership is active (not suspended), matches the event scope, and has an allowed role',
      parameters: {
        type: 'object',
        properties: {
          membership: objectRefJsonSchema,
          event: objectRefJsonSchema,
          role: { type: 'string' },
          suspended: { type: 'boolean' },
          membershipEventId: { type: 'string' },
          eventId: { type: 'string' },
          allowedRoles: { type: 'array', items: { type: 'string' }, minItems: 1 },
        },
        required: ['allowedRoles'],
        additionalProperties: false,
      },
      returns: { type: 'boolean' },
    },
    {
      apiName: 'SameEventScope',
      description: 'Guard verifying two entities belong to the same operational eventId',
      parameters: {
        type: 'object',
        properties: {
          left: objectRefJsonSchema,
          right: objectRefJsonSchema,
          a: { type: 'string' },
          b: { type: 'string' },
        },
        additionalProperties: false,
      },
      returns: { type: 'boolean' },
    },
    {
      apiName: 'CheckResourceCapacity',
      description: 'Guard verifying ReservableResource readiness and capacity against a WorkItem',
      parameters: {
        type: 'object',
        properties: {
          workItem: objectRefJsonSchema,
          resource: objectRefJsonSchema,
          requiredCapacity: { type: 'integer', minimum: 1 },
          resourceCapacity: { type: 'integer', minimum: 1 },
          resourceReadiness: { type: 'string' },
        },
        additionalProperties: false,
      },
      returns: { type: 'boolean' },
    },
    {
      apiName: 'CalculateReceptionWindow',
      description: 'Pure calculation of earliest/latest airport meeting window from a FlightObservation',
      parameters: {
        type: 'object',
        properties: {
          flightStatus: { type: 'string' },
          anchorIso: { type: 'string', format: 'date-time' },
          sourceTimeIso: { type: 'string', format: 'date-time' },
          taxiMinutes: { type: 'integer', minimum: 0 },
          exitMinMinutes: { type: 'integer', minimum: 0 },
          exitMaxMinutes: { type: 'integer', minimum: 0 },
          freshMinutes: { type: 'integer', minimum: 1 },
        },
        required: ['flightStatus', 'anchorIso', 'sourceTimeIso'],
        additionalProperties: false,
      },
      returns: {
        type: 'object',
        properties: {
          windowFrom: { type: ['string', 'null'] },
          windowTo: { type: ['string', 'null'] },
          validUntil: { type: ['string', 'null'] },
          basis: { type: 'string' },
        },
        required: ['windowFrom', 'windowTo', 'validUntil', 'basis'],
      },
    },
    {
      apiName: 'EvaluateHotelRisk',
      description: 'Pure evaluation of whether projected hotel arrival crosses the latest check-in cutoff',
      parameters: {
        type: 'object',
        properties: {
          windowToIso: { type: 'string', format: 'date-time' },
          transferMinutes: { type: 'integer', minimum: 5 },
          latestCheckInHhMm: { type: ['string', 'null'] },
          hotelConfirmed: { type: 'boolean' },
        },
        required: ['windowToIso', 'transferMinutes', 'hotelConfirmed'],
        additionalProperties: false,
      },
      returns: {
        type: 'object',
        properties: {
          lateRisk: { type: 'boolean' },
          requiresRoomHoldAlert: { type: 'boolean' },
          estimatedHotelArrivalIso: { type: 'string' },
        },
        required: ['lateRisk', 'requiresRoomHoldAlert', 'estimatedHotelArrivalIso'],
      },
    },
  ],

  // ===========================================================================
  // R6 — Actions (Explicit business intent, ObjectRef params, full guards)
  // ===========================================================================
  actionTypes: [
    { apiName: 'BindOperatorEndpoint', description: 'Register an externally verified client binding',
      parameters: { type:'object', properties:{ id:snapshotSchema, membership:objectRefJsonSchema,
        client:{type:'string',enum:['protocol_x','atak']} }, required:['id','membership','client'],additionalProperties:false },
      objectParameters:{membership:'EventMembership'}, submissionCriteria:[],
      rules:[
        {op:'createObject',object:{type:'OperatorEndpoint',id:input('id')},properties:{
          id:input('id'),membershipId:inputPath('membership','id'),client:input('client'),suspended:lit(false)}},
        {op:'addLink',link:'EndpointMembership',from:{type:'OperatorEndpoint',id:input('id')},
          to:{type:'EventMembership',id:inputPath('membership','id')}}],
      result:{type:'OperatorEndpoint',id:input('id')} },
    { apiName:'SuspendOperatorEndpoint',description:'Revoke one endpoint',
      parameters:{type:'object',properties:{endpoint:objectRefJsonSchema,expectedRevision:{type:'integer',minimum:1}},
        required:['endpoint','expectedRevision'],additionalProperties:false},
      objectParameters:{endpoint:'OperatorEndpoint'},submissionCriteria:[],
      rules:[{op:'editObject',object:input('endpoint'),expectedRevision:input('expectedRevision'),properties:{suspended:lit(true)}}],
      result:{type:'OperatorEndpoint',id:inputPath('endpoint','id')} },
    { apiName:'RecordFieldReceipt',description:'Record delivery without moving dispatch state',
      parameters:{type:'object',properties:{id:snapshotSchema,endpoint:objectRefJsonSchema,transfer:objectRefJsonSchema,
        taskRevision:{type:'integer',minimum:1},receivedAt:{type:'string',format:'date-time'}},
        required:['id','endpoint','transfer','taskRevision','receivedAt'],additionalProperties:false},
      objectParameters:{endpoint:'OperatorEndpoint',transfer:'TransferLeg'},
      submissionCriteria:[{function:'CanReceiveTransfer',arguments:{endpoint:input('endpoint'),transfer:input('transfer'),
        taskRevision:input('taskRevision')},message:'Stale or unassigned endpoint'}],
      rules:[
        {op:'createObject',object:{type:'FieldReceipt',id:input('id')},properties:{id:input('id'),
          endpointId:inputPath('endpoint','id'),transferId:inputPath('transfer','id'),
          taskRevision:input('taskRevision'),status:lit('received'),receivedAt:input('receivedAt')}},
        {op:'addLink',link:'ReceiptEndpoint',from:{type:'FieldReceipt',id:input('id')},to:{type:'OperatorEndpoint',id:inputPath('endpoint','id')}},
        {op:'addLink',link:'ReceiptTransfer',from:{type:'FieldReceipt',id:input('id')},to:{type:'TransferLeg',id:inputPath('transfer','id')}}],
      result:{type:'FieldReceipt',id:input('id')} },
    { apiName:'ArchiveFieldReceipt',description:'Retain historical receipt',
      parameters:{type:'object',properties:{receipt:objectRefJsonSchema,expectedRevision:{type:'integer',minimum:1}},
        required:['receipt','expectedRevision'],additionalProperties:false},
      objectParameters:{receipt:'FieldReceipt'},submissionCriteria:[],
      rules:[{op:'editObject',object:input('receipt'),expectedRevision:input('expectedRevision'),properties:{status:lit('archived')}}],
      result:{type:'FieldReceipt',id:inputPath('receipt','id')} },
    {
      apiName: 'StartOperationalResponse', description: 'Bind one response stream to a requirement',
      parameters: { type: 'object', additionalProperties: false, required: ['requirement', 'owner'],
        properties: { requirement: objectRefJsonSchema, owner: { type: 'string', minLength: 1 } } },
      objectParameters: { requirement: 'InformationRequirement' }, submissionCriteria: [
        { function: 'RefersTo', arguments: { subject: input('requirement'), property: lit('owner'), actual: input('owner') },
          message: 'Owner must match the requirement' }],
      rules: [
        { op: 'createObject', object: { type: 'OperationalResponse', id: inputPath('requirement','id') },
          properties: { id: inputPath('requirement','id'), requirementId: inputPath('requirement','id'),
            owner: input('owner'), status: lit('monitoring'), episode: lit(0),
            condition: lit('pending'), measure: lit('等待首次评估'), outcome: lit('pending') } },
        { op: 'addLink', link: 'ResponseRequirement',
          from: { type: 'OperationalResponse', id: inputPath('requirement','id') },
          to: { type: 'InformationRequirement', id: inputPath('requirement','id') } },
      ],
      result: { type: 'OperationalResponse', id: inputPath('requirement','id') },
    },
    {
      apiName: 'ArchiveOperationalResponse', description: 'Archive a response after monitoring ends',
      parameters: { type: 'object', additionalProperties: false, required: ['response','expectedRevision'],
        properties: { response: objectRefJsonSchema, expectedRevision: { type: 'integer', minimum: 1 } } },
      objectParameters: { response: 'OperationalResponse' }, submissionCriteria: [
        { function: 'RefersTo', arguments: { subject: input('response'), property: lit('condition'), actual: lit('closed') },
          message: 'Close monitoring before archival' }],
      rules: [{ op: 'editObject', object: input('response'), expectedRevision: input('expectedRevision'),
        properties: { status: lit('archived') } }],
      result: { type: 'OperationalResponse', id: inputPath('response','id') },
    },
    {
      apiName: 'RegisterShuttleRoute', description: 'Register a versioned route for an affected transfer',
      parameters: { type: 'object', additionalProperties: false,
        properties: {
          id: { type: 'string', minLength: 1 }, transfer: objectRefJsonSchema, routeDigest: snapshotSchema,
          provider: { type: 'string', enum: ['OSRM','synthetic'] }, meters: { type: 'integer', minimum: 0 },
          seconds: { type: 'integer', minimum: 0 }, plannedAt: { type: 'string', format: 'date-time' },
        },
        required: ['id','transfer','routeDigest','provider','meters','seconds','plannedAt'],
      },
      objectParameters: { transfer: 'TransferLeg' }, submissionCriteria: [],
      rules: [
        { op: 'createObject', object: { type: 'RouteImpact', id: input('id') }, properties: {
          id: input('id'), transferId: inputPath('transfer','id'), routeDigest: input('routeDigest'),
          provider: input('provider'), meters: input('meters'), seconds: input('seconds'), plannedAt: input('plannedAt'),
          event: lit('Registered'), sequence: lit(0), phase: lit('monitor'), status: lit('pending'),
        } },
        { op: 'addLink', link: 'ImpactTransfer', from: { type: 'RouteImpact', id: input('id') },
          to: { type: 'TransferLeg', id: inputPath('transfer','id') } },
      ],
      result: { type: 'RouteImpact', id: input('id') },
    },
    { apiName: 'RecordRouteImpact', description: 'Persist the response derived from current observations',
      objectParameters: { impact: 'RouteImpact' }, submissionCriteria: [], parameters: impactParameters,
      function: 'EvaluateRouteImpact' },
    {
      apiName: 'ArchiveRouteImpact', description: 'Retire a registered route after monitoring ends',
      parameters: { type: 'object', additionalProperties: false, required: ['impact', 'expectedRevision'],
        properties: { impact: objectRefJsonSchema, expectedRevision: { type: 'integer', minimum: 1 } } },
      objectParameters: { impact: 'RouteImpact' }, submissionCriteria: [
        { function: 'RefersTo', arguments: { subject: input('impact'), property: lit('phase'), actual: lit('closed') },
          message: 'Monitoring must have ended' }],
      rules: [{ op: 'editObject', object: input('impact'), expectedRevision: input('expectedRevision'),
        properties: { status: lit('archived') } }],
      result: { type: 'RouteImpact', id: inputPath('impact','id') },
    },
    {
      apiName: 'OpenInformationRequirement', description: 'Start monitoring one question for a transfer',
      parameters: { type: 'object', additionalProperties: false,
        properties: {
          id: { type: 'string', minLength: 1 }, transfer: objectRefJsonSchema,
          question: { type: 'string', minLength: 1 }, owner: { type: 'string', minLength: 1 },
          source: { type: 'string', minLength: 1 }, fallback: { type: 'string', minLength: 1 },
          maxAgeSeconds: { type: 'integer', minimum: 1 }, deadline: { type: 'string', format: 'date-time' },
        },
        required: ['id', 'transfer', 'question', 'owner', 'source', 'fallback', 'maxAgeSeconds', 'deadline'],
      },
      objectParameters: { transfer: 'TransferLeg' }, submissionCriteria: [],
      rules: [
        { op: 'createObject', object: { type: 'InformationRequirement', id: input('id') },
          properties: { id: input('id'), transferId: inputPath('transfer', 'id'),
            question: input('question'), owner: input('owner'), source: input('source'),
            fallback: input('fallback'), maxAgeSeconds: input('maxAgeSeconds'),
            deadline: input('deadline'), status: lit('missing') } },
        { op: 'addLink', link: 'RequirementTransfer',
          from: { type: 'InformationRequirement', id: input('id') },
          to: { type: 'TransferLeg', id: inputPath('transfer', 'id') } },
      ],
      result: { type: 'InformationRequirement', id: input('id') },
    },
    {
      apiName: 'AssessInformationRequirement', description: 'Bind the current evidence and next check to a revision',
      parameters: { type: 'object', additionalProperties: false,
        properties: {
          requirement: objectRefJsonSchema, expectedRevision: { type: 'integer', minimum: 1 },
          status: { type: 'string', enum: ['missing', 'satisfied', 'expired', 'conflict', 'cancelled'] },
          evidenceDigest: snapshotSchema, validUntil: { type: 'string', format: 'date-time' },
          nextCheck: { type: 'string', format: 'date-time' },
        },
        required: ['requirement', 'expectedRevision', 'status', 'evidenceDigest', 'validUntil', 'nextCheck'],
      },
      objectParameters: { requirement: 'InformationRequirement' }, submissionCriteria: [],
      rules: [{ op: 'editObject', object: input('requirement'), expectedRevision: input('expectedRevision'),
        properties: { status: input('status'), evidenceDigest: input('evidenceDigest'),
          validUntil: input('validUntil'), nextCheck: input('nextCheck') } }],
      result: { type: 'InformationRequirement', id: inputPath('requirement', 'id') },
    },
    // ----- Event & Global Assets -----
    {
      apiName: 'CreateEvent',
      description: 'Create an operational Event (golf, conference, or custom)',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1 },
          title: { type: 'string', minLength: 1 },
          domain: { type: 'string', enum: ['golf', 'conference', 'custom'] },
          status: { type: 'string', enum: ['planned', 'active', 'archived'] },
          startsAt: { type: 'string', format: 'date-time' },
          endsAt: { type: 'string', format: 'date-time' },
          timezone: { type: 'string', minLength: 1 },
        },
        required: ['id', 'title', 'domain', 'status', 'startsAt', 'endsAt', 'timezone'],
        additionalProperties: false,
      },
      objectParameters: {},
      submissionCriteria: [],
      rules: [
        {
          op: 'createObject',
          object: { type: 'Event', id: input('id') },
          properties: {
            id: input('id'),
            title: input('title'),
            domain: input('domain'),
            status: input('status'),
            startsAt: input('startsAt'),
            endsAt: input('endsAt'),
            timezone: input('timezone'),
          },
        },
      ],
      result: { type: 'Event', id: input('id') },
    },
    {
      apiName: 'SetEventVenueSite',
      description: 'Assign initial primary venue Site on an Event (writes venueSiteId + EventVenueSite link)',
      parameters: {
        type: 'object',
        properties: {
          event: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          venueSite: objectRefJsonSchema,
        },
        required: ['event', 'expectedRevision', 'venueSite'],
        additionalProperties: false,
      },
      objectParameters: { event: 'Event', venueSite: 'Site' },
      submissionCriteria: [
        {
          function: 'IsUnset',
          arguments: { subject: input('event'), property: lit('venueSiteId') },
          message: 'Event venueSiteId is already set',
        },
      ],
      rules: [
        {
          op: 'editObject',
          object: input('event'),
          expectedRevision: input('expectedRevision'),
          properties: { venueSiteId: inputPath('venueSite', 'id') },
        },
        {
          op: 'addLink',
          link: 'EventVenueSite',
          from: { type: 'Event', id: inputPath('event', 'id') },
          to: { type: 'Site', id: inputPath('venueSite', 'id') },
        },
      ],
      result: { type: 'Event', id: inputPath('event', 'id') },
    },
    {
      apiName: 'ArchiveEvent',
      description: 'End-of-life action archiving a completed operational Event',
      parameters: {
        type: 'object',
        properties: {
          event: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
        },
        required: ['event', 'expectedRevision'],
        additionalProperties: false,
      },
      objectParameters: { event: 'Event' },
      submissionCriteria: [],
      rules: [
        {
          op: 'editObject',
          object: input('event'),
          expectedRevision: input('expectedRevision'),
          properties: { status: lit('archived') },
        },
      ],
      result: { type: 'Event', id: inputPath('event', 'id') },
    },
    {
      apiName: 'RegisterPerson',
      description: 'Register a global Person operator identity with Forge provenance',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1 },
          name: { type: 'string', minLength: 1 },
          contactPhone: { type: 'string', pattern: '^\\+[1-9]\\d{6,14}$' },
          ...provenanceParamSchemas,
        },
        required: ['id', 'name', ...provenanceRequired],
        additionalProperties: false,
      },
      objectParameters: {},
      submissionCriteria: [],
      rules: [
        {
          op: 'createObject',
          object: { type: 'Person', id: input('id') },
          properties: {
            id: input('id'),
            name: input('name'),
            contactPhone: input('contactPhone'),
            ...provenanceRuleProps(),
          },
        },
      ],
      result: { type: 'Person', id: input('id') },
    },
    {
      apiName: 'RevokePerson',
      description: 'End-of-life action revoking a global Person identity',
      parameters: {
        type: 'object',
        properties: {
          person: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
        },
        required: ['person', 'expectedRevision'],
        additionalProperties: false,
      },
      objectParameters: { person: 'Person' },
      submissionCriteria: [],
      rules: [
        {
          op: 'editObject',
          object: input('person'),
          expectedRevision: input('expectedRevision'),
          properties: { confirmationState: lit('revoked') },
        },
      ],
      result: { type: 'Person', id: inputPath('person', 'id') },
    },
    {
      apiName: 'AssignEventMember',
      description: 'Create an EventMembership linking a global Person to an Event with role and callsign',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1 },
          event: objectRefJsonSchema,
          person: objectRefJsonSchema,
          role: { type: 'string', enum: ['dispatcher', 'staff', 'driver', 'greeter', 'steward'] },
          callsign: { type: 'string', minLength: 1 },
          suspended: { type: 'boolean' },
        },
        required: ['id', 'event', 'person', 'role', 'callsign', 'suspended'],
        additionalProperties: false,
      },
      objectParameters: { event: 'Event', person: 'Person' },
      submissionCriteria: [],
      rules: [
        {
          op: 'createObject',
          object: { type: 'EventMembership', id: input('id') },
          properties: {
            id: input('id'),
            eventId: inputPath('event', 'id'),
            personId: inputPath('person', 'id'),
            role: input('role'),
            callsign: input('callsign'),
            suspended: input('suspended'),
          },
        },
        {
          op: 'addLink',
          link: 'EventMemberships',
          from: { type: 'EventMembership', id: input('id') },
          to: { type: 'Event', id: inputPath('event', 'id') },
        },
        {
          op: 'addLink',
          link: 'PersonMemberships',
          from: { type: 'EventMembership', id: input('id') },
          to: { type: 'Person', id: inputPath('person', 'id') },
        },
      ],
      result: { type: 'EventMembership', id: input('id') },
    },
    {
      apiName: 'SuspendEventMember',
      description: 'End-of-life / suspension action disabling an EventMembership from dispatch',
      parameters: {
        type: 'object',
        properties: {
          membership: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
        },
        required: ['membership', 'expectedRevision'],
        additionalProperties: false,
      },
      objectParameters: { membership: 'EventMembership' },
      submissionCriteria: [],
      rules: [
        {
          op: 'editObject',
          object: input('membership'),
          expectedRevision: input('expectedRevision'),
          properties: { suspended: lit(true) },
        },
      ],
      result: { type: 'EventMembership', id: inputPath('membership', 'id') },
    },
    {
      apiName: 'ReinstateEventMember',
      description: 'Reinstate a previously suspended EventMembership',
      parameters: {
        type: 'object',
        properties: {
          membership: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
        },
        required: ['membership', 'expectedRevision'],
        additionalProperties: false,
      },
      objectParameters: { membership: 'EventMembership' },
      submissionCriteria: [],
      rules: [
        {
          op: 'editObject',
          object: input('membership'),
          expectedRevision: input('expectedRevision'),
          properties: { suspended: lit(false) },
        },
      ],
      result: { type: 'EventMembership', id: inputPath('membership', 'id') },
    },
    {
      apiName: 'RegisterVehicle',
      description: 'Register a global shuttle Vehicle with Forge provenance',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1 },
          callsign: { type: 'string', minLength: 1 },
          seats: { type: 'integer', minimum: 1 },
          readiness: { type: 'string', enum: ['available', 'unavailable', 'maintenance'] },
          ...provenanceParamSchemas,
        },
        required: ['id', 'callsign', 'seats', 'readiness', ...provenanceRequired],
        additionalProperties: false,
      },
      objectParameters: {},
      submissionCriteria: [],
      rules: [
        {
          op: 'createObject',
          object: { type: 'Vehicle', id: input('id') },
          properties: {
            id: input('id'),
            callsign: input('callsign'),
            seats: input('seats'),
            readiness: input('readiness'),
            ...provenanceRuleProps(),
          },
        },
      ],
      result: { type: 'Vehicle', id: input('id') },
    },
    {
      apiName: 'AllocateVehicleToEvent',
      description: 'Allocate a global Vehicle to an operational Event via many-to-many EventVehicles link',
      parameters: {
        type: 'object',
        properties: {
          event: objectRefJsonSchema,
          vehicle: objectRefJsonSchema,
        },
        required: ['event', 'vehicle'],
        additionalProperties: false,
      },
      objectParameters: { event: 'Event', vehicle: 'Vehicle' },
      submissionCriteria: [],
      rules: [
        {
          op: 'addLink',
          link: 'EventVehicles',
          from: { type: 'Event', id: inputPath('event', 'id') },
          to: { type: 'Vehicle', id: inputPath('vehicle', 'id') },
        },
      ],
      result: { type: 'Vehicle', id: inputPath('vehicle', 'id') },
    },
    {
      apiName: 'SetVehicleReadiness',
      description: 'Update Vehicle operational readiness (including unavailable/maintenance end-of-service)',
      parameters: {
        type: 'object',
        properties: {
          vehicle: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          readiness: { type: 'string', enum: ['available', 'unavailable', 'maintenance'] },
        },
        required: ['vehicle', 'expectedRevision', 'readiness'],
        additionalProperties: false,
      },
      objectParameters: { vehicle: 'Vehicle' },
      submissionCriteria: [],
      rules: [
        {
          op: 'editObject',
          object: input('vehicle'),
          expectedRevision: input('expectedRevision'),
          properties: { readiness: input('readiness') },
        },
      ],
      result: { type: 'Vehicle', id: inputPath('vehicle', 'id') },
    },
    {
      apiName: 'RegisterSite',
      description: 'Register a global geographic Site (airport, meeting point, hotel, golf course, venue)',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1 },
          name: { type: 'string', minLength: 1 },
          kind: {
            type: 'string',
            enum: ['airport', 'meeting_point', 'hotel', 'golf_course', 'venue', 'other'],
          },
          address: { type: ['string', 'null'] },
          latitude: { type: 'number', minimum: -90, maximum: 90 },
          longitude: { type: 'number', minimum: -180, maximum: 180 },
        },
        required: ['id', 'name', 'kind', 'latitude', 'longitude'],
        additionalProperties: false,
      },
      objectParameters: {},
      submissionCriteria: [],
      rules: [
        {
          op: 'createObject',
          object: { type: 'Site', id: input('id') },
          properties: {
            id: input('id'),
            name: input('name'),
            kind: input('kind'),
            address: input('address'),
            latitude: input('latitude'),
            longitude: input('longitude'),
          },
        },
      ],
      result: { type: 'Site', id: input('id') },
    },
    {
      apiName: 'DeleteSite',
      description: 'End-of-life action deleting an unused Site',
      parameters: {
        type: 'object',
        properties: {
          site: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
        },
        required: ['site', 'expectedRevision'],
        additionalProperties: false,
      },
      objectParameters: { site: 'Site' },
      submissionCriteria: [],
      rules: [
        {
          op: 'deleteObject',
          object: input('site'),
          expectedRevision: input('expectedRevision'),
        },
      ],
      result: { type: 'Site', id: inputPath('site', 'id') },
    },
    {
      apiName: 'RegisterRoom',
      description: 'Register a global reservable conference Room linked to its host Site',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1 },
          site: objectRefJsonSchema,
          roomLabel: { type: 'string', minLength: 1 },
          capacity: { type: 'integer', minimum: 1 },
          readiness: { type: 'string', enum: ['available', 'unavailable', 'maintenance'] },
        },
        required: ['id', 'site', 'roomLabel', 'capacity', 'readiness'],
        additionalProperties: false,
      },
      objectParameters: { site: 'Site' },
      submissionCriteria: [],
      rules: [
        {
          op: 'createObject',
          object: { type: 'Room', id: input('id') },
          properties: {
            id: input('id'),
            siteId: inputPath('site', 'id'),
            roomLabel: input('roomLabel'),
            capacity: input('capacity'),
            readiness: input('readiness'),
          },
        },
        {
          op: 'addLink',
          link: 'RoomSite',
          from: { type: 'Room', id: input('id') },
          to: { type: 'Site', id: inputPath('site', 'id') },
        },
      ],
      result: { type: 'Room', id: input('id') },
    },
    {
      apiName: 'AllocateRoomToEvent',
      description: 'Allocate a global Room to an operational Event via many-to-many EventRooms link',
      parameters: {
        type: 'object',
        properties: {
          event: objectRefJsonSchema,
          room: objectRefJsonSchema,
        },
        required: ['event', 'room'],
        additionalProperties: false,
      },
      objectParameters: { event: 'Event', room: 'Room' },
      submissionCriteria: [],
      rules: [
        {
          op: 'addLink',
          link: 'EventRooms',
          from: { type: 'Event', id: inputPath('event', 'id') },
          to: { type: 'Room', id: inputPath('room', 'id') },
        },
      ],
      result: { type: 'Room', id: inputPath('room', 'id') },
    },
    {
      apiName: 'SetRoomReadiness',
      description: 'Update Room readiness (including unavailable/maintenance end-of-service)',
      parameters: {
        type: 'object',
        properties: {
          room: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          readiness: { type: 'string', enum: ['available', 'unavailable', 'maintenance'] },
        },
        required: ['room', 'expectedRevision', 'readiness'],
        additionalProperties: false,
      },
      objectParameters: { room: 'Room' },
      submissionCriteria: [],
      rules: [
        {
          op: 'editObject',
          object: input('room'),
          expectedRevision: input('expectedRevision'),
          properties: { readiness: input('readiness') },
        },
      ],
      result: { type: 'Room', id: inputPath('room', 'id') },
    },
    {
      apiName: 'RegisterFlight',
      description: 'Register a global Flight (${flightNumber}:${serviceDate})',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1 },
          flightNumber: { type: 'string', pattern: '^[A-Z0-9]{2}\\d{1,4}[A-Z]?$' },
          serviceDate: { type: 'string', format: 'date' },
          arrivalAirport: { type: 'string', pattern: '^[A-Z]{3}$' },
          scheduledAt: { type: 'string', format: 'date-time' },
        },
        required: ['id', 'flightNumber', 'serviceDate', 'arrivalAirport'],
        additionalProperties: false,
      },
      objectParameters: {},
      submissionCriteria: [],
      rules: [
        {
          op: 'createObject',
          object: { type: 'Flight', id: input('id') },
          properties: {
            id: input('id'),
            flightNumber: input('flightNumber'),
            serviceDate: input('serviceDate'),
            arrivalAirport: input('arrivalAirport'),
            scheduledAt: input('scheduledAt'),
          },
        },
      ],
      result: { type: 'Flight', id: input('id') },
    },
    {
      apiName: 'DeleteFlight',
      description: 'End-of-life action deleting an obsolete Flight record',
      parameters: {
        type: 'object',
        properties: {
          flight: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
        },
        required: ['flight', 'expectedRevision'],
        additionalProperties: false,
      },
      objectParameters: { flight: 'Flight' },
      submissionCriteria: [],
      rules: [
        {
          op: 'deleteObject',
          object: input('flight'),
          expectedRevision: input('expectedRevision'),
        },
      ],
      result: { type: 'Flight', id: inputPath('flight', 'id') },
    },

    // ----- TransferLeg Actions -----
    {
      apiName: 'CreateTransferLeg',
      description: 'Create a confirmed TransferLeg in assigned state with verified EventMembership and driver Person link',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1 },
          event: objectRefJsonSchema,
          driverMembership: objectRefJsonSchema,
          driver: objectRefJsonSchema,
          title: { type: 'string', minLength: 1 },
          passengers: { type: 'integer', minimum: 1 },
          pickupAt: { type: 'string', format: 'date-time' },
          ...provenanceParamSchemas,
        },
        required: ['id', 'event', 'driverMembership', 'driver', 'title', 'passengers', ...provenanceRequired],
        additionalProperties: false,
      },
      objectParameters: { event: 'Event', driverMembership: 'EventMembership', driver: 'Person' },
      submissionCriteria: [
        {
          function: 'IsAssignableMember',
          arguments: {
            membership: input('driverMembership'),
            event: input('event'),
            allowedRoles: lit(['driver', 'staff', 'dispatcher']),
          },
          message: 'Assigned driver must be an active (non-suspended) member of this event',
        },
        {
          function: 'RefersTo',
          arguments: {
            subject: input('driverMembership'),
            property: lit('personId'),
            actual: inputPath('driver', 'id'),
          },
          message: 'driver must match driverMembership.personId',
        },
      ],
      rules: [
        {
          op: 'createObject',
          object: { type: 'TransferLeg', id: input('id') },
          properties: {
            id: input('id'),
            eventId: inputPath('event', 'id'),
            title: input('title'),
            driverId: inputPath('driver', 'id'),
            passengers: input('passengers'),
            pickupAt: input('pickupAt'),
            dispatchState: lit('assigned'),
            ...provenanceRuleProps(),
          },
        },
        {
          op: 'addLink',
          link: 'EventTransferLegs',
          from: { type: 'TransferLeg', id: input('id') },
          to: { type: 'Event', id: inputPath('event', 'id') },
        },
        {
          op: 'addLink',
          link: 'TransferLegDriver',
          from: { type: 'TransferLeg', id: input('id') },
          to: { type: 'Person', id: inputPath('driver', 'id') },
        },
      ],
      result: { type: 'TransferLeg', id: input('id') },
    },
    {
      apiName: 'SetTransferLegSites',
      description: 'Assign initial originSite and destinationSite on a TransferLeg (writes FKs + links atomically)',
      parameters: {
        type: 'object',
        properties: {
          transfer: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          originSite: objectRefJsonSchema,
          destinationSite: objectRefJsonSchema,
        },
        required: ['transfer', 'expectedRevision', 'originSite', 'destinationSite'],
        additionalProperties: false,
      },
      objectParameters: { transfer: 'TransferLeg', originSite: 'Site', destinationSite: 'Site' },
      submissionCriteria: [
        {
          function: 'IsUnset',
          arguments: { subject: input('transfer'), property: lit('originSiteId') },
          message: 'TransferLeg originSiteId is already set',
        },
        {
          function: 'IsUnset',
          arguments: { subject: input('transfer'), property: lit('destinationSiteId') },
          message: 'TransferLeg destinationSiteId is already set',
        },
      ],
      rules: [
        {
          op: 'editObject',
          object: input('transfer'),
          expectedRevision: input('expectedRevision'),
          properties: {
            originSiteId: inputPath('originSite', 'id'),
            destinationSiteId: inputPath('destinationSite', 'id'),
          },
        },
        {
          op: 'addLink',
          link: 'TransferLegOriginSite',
          from: { type: 'TransferLeg', id: inputPath('transfer', 'id') },
          to: { type: 'Site', id: inputPath('originSite', 'id') },
        },
        {
          op: 'addLink',
          link: 'TransferLegDestinationSite',
          from: { type: 'TransferLeg', id: inputPath('transfer', 'id') },
          to: { type: 'Site', id: inputPath('destinationSite', 'id') },
        },
      ],
      result: { type: 'TransferLeg', id: inputPath('transfer', 'id') },
    },
    {
      apiName: 'AssignVehicle',
      description: 'Initial Vehicle assignment on a TransferLeg (requires vehicleId unset, checks capacity, commits reservation)',
      parameters: {
        type: 'object',
        properties: {
          transfer: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          vehicle: objectRefJsonSchema,
          allocations: allocationItemsSchema,
        },
        required: ['transfer', 'expectedRevision', 'vehicle', 'allocations'],
        additionalProperties: false,
      },
      objectParameters: { transfer: 'TransferLeg', vehicle: 'Vehicle' },
      submissionCriteria: [
        {
          function: 'IsUnset',
          arguments: { subject: input('transfer'), property: lit('vehicleId') },
          message: 'TransferLeg already has an assigned vehicle; use ReplaceVehicle instead',
        },
        {
          function: 'CheckResourceCapacity',
          arguments: { workItem: input('transfer'), resource: input('vehicle') },
          message: 'Selected vehicle is unavailable or has insufficient seat capacity',
        },
      ],
      reservation: {
        holderParameter: 'transfer',
        allocationsParameter: 'allocations',
        state: 'committed',
      },
      rules: [
        {
          op: 'editObject',
          object: input('transfer'),
          expectedRevision: input('expectedRevision'),
          properties: { vehicleId: inputPath('vehicle', 'id') },
        },
        {
          op: 'addLink',
          link: 'TransferLegVehicle',
          from: { type: 'TransferLeg', id: inputPath('transfer', 'id') },
          to: { type: 'Vehicle', id: inputPath('vehicle', 'id') },
        },
      ],
      result: { type: 'TransferLeg', id: inputPath('transfer', 'id') },
      effects: [
        {
          name: 'dispatchVehicleChangeRns',
          handler: 'DispatchRnsEnvelope',
          payload: {
            expectedRevision: input('expectedRevision'),
            kind: lit('task'),
            transferId: inputPath('transfer', 'id'),
            vehicleId: inputPath('vehicle', 'id'),
          },
        },
        {
          name: 'notifyVehicleAssigned',
          handler: 'NotifyChannelFeed',
          payload: {
            objectType: lit('TransferLeg'),
            objectId: inputPath('transfer', 'id'),
            action: lit('AssignVehicle'),
          },
        },
      ],
    },
    {
      apiName: 'ReplaceVehicle',
      description: 'Replace assigned Vehicle on a TransferLeg (atomically removes old link, adds new link, checks capacity & reservation)',
      parameters: {
        type: 'object',
        properties: {
          transfer: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          previousVehicle: objectRefJsonSchema,
          vehicle: objectRefJsonSchema,
          allocations: allocationItemsSchema,
        },
        required: ['transfer', 'expectedRevision', 'previousVehicle', 'vehicle', 'allocations'],
        additionalProperties: false,
      },
      objectParameters: { transfer: 'TransferLeg', previousVehicle: 'Vehicle', vehicle: 'Vehicle' },
      submissionCriteria: [
        {
          function: 'RefersTo',
          arguments: {
            subject: input('transfer'),
            property: lit('vehicleId'),
            actual: inputPath('previousVehicle', 'id'),
          },
          message: 'previousVehicle does not match current TransferLeg.vehicleId',
        },
        {
          function: 'CheckResourceCapacity',
          arguments: { workItem: input('transfer'), resource: input('vehicle') },
          message: 'Replacement vehicle is unavailable or has insufficient seat capacity',
        },
      ],
      reservation: {
        holderParameter: 'transfer',
        allocationsParameter: 'allocations',
        state: 'committed',
      },
      rules: [
        {
          op: 'editObject',
          object: input('transfer'),
          expectedRevision: input('expectedRevision'),
          properties: { vehicleId: inputPath('vehicle', 'id') },
        },
        {
          op: 'removeLink',
          link: 'TransferLegVehicle',
          from: { type: 'TransferLeg', id: inputPath('transfer', 'id') },
          to: { type: 'Vehicle', id: inputPath('previousVehicle', 'id') },
        },
        {
          op: 'addLink',
          link: 'TransferLegVehicle',
          from: { type: 'TransferLeg', id: inputPath('transfer', 'id') },
          to: { type: 'Vehicle', id: inputPath('vehicle', 'id') },
        },
      ],
      result: { type: 'TransferLeg', id: inputPath('transfer', 'id') },
      effects: [
        {
          name: 'dispatchVehicleReplacedRns',
          handler: 'DispatchRnsEnvelope',
          payload: {
            expectedRevision: input('expectedRevision'),
            kind: lit('task'),
            transferId: inputPath('transfer', 'id'),
            vehicleId: inputPath('vehicle', 'id'),
          },
        },
        {
          name: 'notifyVehicleReplaced',
          handler: 'NotifyChannelFeed',
          payload: {
            objectType: lit('TransferLeg'),
            objectId: inputPath('transfer', 'id'),
            action: lit('ReplaceVehicle'),
          },
        },
      ],
    },
    {
      apiName: 'ReassignDriver',
      description: 'Reassign a declined TransferLeg to a new active driver (declined -> assigned, removes old driver link, adds new driver link)',
      parameters: {
        type: 'object',
        properties: {
          transfer: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          previousDriver: objectRefJsonSchema,
          driverMembership: objectRefJsonSchema,
          driver: objectRefJsonSchema,
        },
        required: ['transfer', 'expectedRevision', 'previousDriver', 'driverMembership', 'driver'],
        additionalProperties: false,
      },
      objectParameters: {
        transfer: 'TransferLeg',
        previousDriver: 'Person',
        driverMembership: 'EventMembership',
        driver: 'Person',
      },
      submissionCriteria: [
        {
          function: 'CanTransitionDispatchState',
          arguments: {
            subject: input('transfer'),
            property: lit('dispatchState'),
            target: lit('assigned'),
          },
          message: 'ReassignDriver requires TransferLeg.dispatchState === declined',
        },
        {
          function: 'RefersTo',
          arguments: {
            subject: input('transfer'),
            property: lit('driverId'),
            actual: inputPath('previousDriver', 'id'),
          },
          message: 'previousDriver does not match current TransferLeg.driverId',
        },
        {
          function: 'IsAssignableMember',
          arguments: {
            membership: input('driverMembership'),
            event: input('transfer'),
            allowedRoles: lit(['driver', 'staff', 'dispatcher']),
          },
          message: 'New driver must be an active member of this event',
        },
        {
          function: 'RefersTo',
          arguments: {
            subject: input('driverMembership'),
            property: lit('personId'),
            actual: inputPath('driver', 'id'),
          },
          message: 'driver must match driverMembership.personId',
        },
      ],
      rules: [
        {
          op: 'editObject',
          object: input('transfer'),
          expectedRevision: input('expectedRevision'),
          properties: {
            driverId: inputPath('driver', 'id'),
            dispatchState: lit('assigned'),
            declineReason: lit(null),
          },
        },
        {
          op: 'removeLink',
          link: 'TransferLegDriver',
          from: { type: 'TransferLeg', id: inputPath('transfer', 'id') },
          to: { type: 'Person', id: inputPath('previousDriver', 'id') },
        },
        {
          op: 'addLink',
          link: 'TransferLegDriver',
          from: { type: 'TransferLeg', id: inputPath('transfer', 'id') },
          to: { type: 'Person', id: inputPath('driver', 'id') },
        },
      ],
      result: { type: 'TransferLeg', id: inputPath('transfer', 'id') },
    },
    {
      apiName: 'AcceptTransfer',
      description: 'Driver acknowledges assignment to a TransferLeg (assigned -> acknowledged)',
      parameters: {
        type: 'object',
        properties: {
          transfer: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
        },
        required: ['transfer', 'expectedRevision'],
        additionalProperties: false,
      },
      objectParameters: { transfer: 'TransferLeg' },
      submissionCriteria: [
        {
          function: 'CanTransitionDispatchState',
          arguments: {
            subject: input('transfer'),
            property: lit('dispatchState'),
            target: lit('acknowledged'),
          },
          message: 'AcceptTransfer requires TransferLeg.dispatchState === assigned',
        },
      ],
      rules: [
        {
          op: 'editObject',
          object: input('transfer'),
          expectedRevision: input('expectedRevision'),
          properties: { dispatchState: lit('acknowledged') },
        },
      ],
      result: { type: 'TransferLeg', id: inputPath('transfer', 'id') },
      effects: [
        {
          name: 'notifyTransferAccepted',
          handler: 'NotifyChannelFeed',
          payload: {
            objectType: lit('TransferLeg'),
            objectId: inputPath('transfer', 'id'),
            action: lit('AcceptTransfer'),
          },
        },
      ],
    },
    {
      apiName: 'DeclineTransfer',
      description: 'Operator declines a TransferLeg (assigned -> declined)',
      parameters: {
        type: 'object',
        properties: {
          transfer: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          reason: { type: 'string', maxLength: 300 },
        },
        required: ['transfer', 'expectedRevision'],
        additionalProperties: false,
      },
      objectParameters: { transfer: 'TransferLeg' },
      submissionCriteria: [
        {
          function: 'CanTransitionDispatchState',
          arguments: {
            subject: input('transfer'),
            property: lit('dispatchState'),
            target: lit('declined'),
          },
          message: 'DeclineTransfer requires TransferLeg.dispatchState === assigned',
        },
      ],
      rules: [
        {
          op: 'editObject',
          object: input('transfer'),
          expectedRevision: input('expectedRevision'),
          properties: {
            dispatchState: lit('declined'),
            declineReason: input('reason'),
          },
        },
      ],
      result: { type: 'TransferLeg', id: inputPath('transfer', 'id') },
      effects: [
        {
          name: 'notifyTransferDeclined',
          handler: 'NotifyChannelFeed',
          payload: {
            objectType: lit('TransferLeg'),
            objectId: inputPath('transfer', 'id'),
            action: lit('DeclineTransfer'),
          },
        },
      ],
    },
    {
      apiName: 'CompleteTransfer',
      description: 'Driver completes an acknowledged TransferLeg (acknowledged -> completed)',
      parameters: {
        type: 'object',
        properties: {
          transfer: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
        },
        required: ['transfer', 'expectedRevision'],
        additionalProperties: false,
      },
      objectParameters: { transfer: 'TransferLeg' },
      submissionCriteria: [
        {
          function: 'CanTransitionDispatchState',
          arguments: {
            subject: input('transfer'),
            property: lit('dispatchState'),
            target: lit('completed'),
          },
          message: 'CompleteTransfer requires TransferLeg.dispatchState === acknowledged',
        },
      ],
      rules: [
        {
          op: 'editObject',
          object: input('transfer'),
          expectedRevision: input('expectedRevision'),
          properties: { dispatchState: lit('completed') },
        },
      ],
      result: { type: 'TransferLeg', id: inputPath('transfer', 'id') },
      effects: [
        {
          name: 'notifyTransferCompleted',
          handler: 'NotifyChannelFeed',
          payload: {
            objectType: lit('TransferLeg'),
            objectId: inputPath('transfer', 'id'),
            action: lit('CompleteTransfer'),
          },
        },
      ],
    },
    {
      apiName: 'CancelTransferLeg',
      description: 'End-of-life action cancelling an assigned or acknowledged TransferLeg',
      parameters: {
        type: 'object',
        properties: {
          transfer: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          reason: { type: 'string', maxLength: 300 },
        },
        required: ['transfer', 'expectedRevision'],
        additionalProperties: false,
      },
      objectParameters: { transfer: 'TransferLeg' },
      submissionCriteria: [
        {
          function: 'CanTransitionDispatchState',
          arguments: {
            subject: input('transfer'),
            property: lit('dispatchState'),
            target: lit('cancelled'),
          },
          message: 'CancelTransferLeg requires TransferLeg.dispatchState in (assigned, acknowledged)',
        },
      ],
      rules: [
        {
          op: 'editObject',
          object: input('transfer'),
          expectedRevision: input('expectedRevision'),
          properties: {
            dispatchState: lit('cancelled'),
            declineReason: input('reason'),
          },
        },
      ],
      result: { type: 'TransferLeg', id: inputPath('transfer', 'id') },
    },
    {
      apiName: 'ReschedulePickup',
      description: 'Dispatcher updates confirmed ground pickup time (typically approved via Scenario)',
      parameters: {
        type: 'object',
        properties: {
          transfer: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          pickupAt: { type: 'string', format: 'date-time' },
        },
        required: ['transfer', 'expectedRevision', 'pickupAt'],
        additionalProperties: false,
      },
      objectParameters: { transfer: 'TransferLeg' },
      submissionCriteria: [],
      rules: [
        {
          op: 'editObject',
          object: input('transfer'),
          expectedRevision: input('expectedRevision'),
          properties: { pickupAt: input('pickupAt') },
        },
      ],
      result: { type: 'TransferLeg', id: inputPath('transfer', 'id') },
      effects: [
        {
          name: 'notifyPickupRescheduled',
          handler: 'NotifyChannelFeed',
          payload: {
            objectType: lit('TransferLeg'),
            objectId: inputPath('transfer', 'id'),
            action: lit('ReschedulePickup'),
          },
        },
      ],
    },

    // ----- ArrivalPlan, Player, ArrivalPassenger, HotelStay Actions -----
    {
      apiName: 'CreateArrivalPlan',
      description: 'Create a normalized ArrivalPlan in pending stage linked to Event, TransferLeg, Flight, meetingPointSite, and greeter',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1 },
          event: objectRefJsonSchema,
          transferLeg: objectRefJsonSchema,
          flight: objectRefJsonSchema,
          meetingPoint: objectRefJsonSchema,
          greeterMembership: objectRefJsonSchema,
          greeter: objectRefJsonSchema,
          title: { type: 'string', minLength: 1 },
          transferMinutes: { type: 'integer', minimum: 5 },
          ...provenanceParamSchemas,
        },
        required: [
          'id',
          'event',
          'transferLeg',
          'flight',
          'meetingPoint',
          'greeterMembership',
          'greeter',
          'title',
          'transferMinutes',
          ...provenanceRequired,
        ],
        additionalProperties: false,
      },
      objectParameters: {
        event: 'Event',
        transferLeg: 'TransferLeg',
        flight: 'Flight',
        meetingPoint: 'Site',
        greeterMembership: 'EventMembership',
        greeter: 'Person',
      },
      submissionCriteria: [
        {
          function: 'SameEventScope',
          arguments: { left: input('event'), right: input('transferLeg') },
          message: 'TransferLeg must belong to the same Event as the ArrivalPlan',
        },
        {
          function: 'IsAssignableMember',
          arguments: {
            membership: input('greeterMembership'),
            event: input('event'),
            allowedRoles: lit(['greeter', 'staff', 'dispatcher']),
          },
          message: 'Greeter must be an active member of this event',
        },
        {
          function: 'RefersTo',
          arguments: {
            subject: input('greeterMembership'),
            property: lit('personId'),
            actual: inputPath('greeter', 'id'),
          },
          message: 'greeter must match greeterMembership.personId',
        },
      ],
      rules: [
        {
          op: 'createObject',
          object: { type: 'ArrivalPlan', id: input('id') },
          properties: {
            id: input('id'),
            eventId: inputPath('event', 'id'),
            title: input('title'),
            transferLegId: inputPath('transferLeg', 'id'),
            flightId: inputPath('flight', 'id'),
            meetingPointSiteId: inputPath('meetingPoint', 'id'),
            greeterId: inputPath('greeter', 'id'),
            transferMinutes: input('transferMinutes'),
            receptionStage: lit('pending'),
            ...provenanceRuleProps(),
          },
        },
        {
          op: 'addLink',
          link: 'EventArrivalPlans',
          from: { type: 'ArrivalPlan', id: input('id') },
          to: { type: 'Event', id: inputPath('event', 'id') },
        },
        {
          op: 'addLink',
          link: 'ArrivalPlanTransferLeg',
          from: { type: 'ArrivalPlan', id: input('id') },
          to: { type: 'TransferLeg', id: inputPath('transferLeg', 'id') },
        },
        {
          op: 'addLink',
          link: 'ArrivalPlanFlight',
          from: { type: 'ArrivalPlan', id: input('id') },
          to: { type: 'Flight', id: inputPath('flight', 'id') },
        },
        {
          op: 'addLink',
          link: 'ArrivalPlanMeetingPointSite',
          from: { type: 'ArrivalPlan', id: input('id') },
          to: { type: 'Site', id: inputPath('meetingPoint', 'id') },
        },
        {
          op: 'addLink',
          link: 'ArrivalPlanGreeter',
          from: { type: 'ArrivalPlan', id: input('id') },
          to: { type: 'Person', id: inputPath('greeter', 'id') },
        },
      ],
      result: { type: 'ArrivalPlan', id: input('id') },
    },
    {
      apiName: 'AdvanceReceptionStage',
      description: 'Confirmed field operator transition of ArrivalPlan.receptionStage (pending -> met -> boarded -> hotelHandoff)',
      parameters: {
        type: 'object',
        properties: {
          plan: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          targetStage: { type: 'string', enum: ['met', 'boarded', 'hotelHandoff'] },
        },
        required: ['plan', 'expectedRevision', 'targetStage'],
        additionalProperties: false,
      },
      objectParameters: { plan: 'ArrivalPlan' },
      submissionCriteria: [
        {
          function: 'CanTransitionReceptionStage',
          arguments: {
            plan: input('plan'),
            targetStage: input('targetStage'),
          },
          message: 'Stage transition violates reception Machinery order',
        },
      ],
      rules: [
        {
          op: 'editObject',
          object: input('plan'),
          expectedRevision: input('expectedRevision'),
          properties: { receptionStage: input('targetStage') },
        },
      ],
      result: { type: 'ArrivalPlan', id: inputPath('plan', 'id') },
      effects: [
        {
          name: 'dispatchStageToTak',
          handler: 'DispatchTakCot',
          payload: {
            expectedRevision: input('expectedRevision'),
            planId: inputPath('plan', 'id'),
            stage: input('targetStage'),
          },
        },
        {
          name: 'notifyStageAdvanced',
          handler: 'NotifyChannelFeed',
          payload: {
            objectType: lit('ArrivalPlan'),
            objectId: inputPath('plan', 'id'),
            action: lit('AdvanceReceptionStage'),
          },
        },
      ],
    },
    {
      apiName: 'ConfirmCheckIn',
      description: 'Terminal ArrivalPlan check-in transition (hotelHandoff -> checkedIn) gated by single-source-of-truth HotelStay.confirmed',
      parameters: {
        type: 'object',
        properties: {
          plan: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          hotelStay: objectRefJsonSchema,
        },
        required: ['plan', 'expectedRevision', 'hotelStay'],
        additionalProperties: false,
      },
      objectParameters: { plan: 'ArrivalPlan', hotelStay: 'HotelStay' },
      submissionCriteria: [
        {
          function: 'RefersTo',
          arguments: {
            subject: input('hotelStay'),
            property: lit('arrivalPlanId'),
            actual: inputPath('plan', 'id'),
          },
          message: 'hotelStay does not belong to this ArrivalPlan',
        },
        {
          function: 'CanTransitionReceptionStage',
          arguments: {
            plan: input('plan'),
            hotelStay: input('hotelStay'),
            targetStage: lit('checkedIn'),
          },
          message: 'ConfirmCheckIn requires receptionStage === hotelHandoff and HotelStay.confirmed === true',
        },
      ],
      rules: [
        {
          op: 'editObject',
          object: input('plan'),
          expectedRevision: input('expectedRevision'),
          properties: { receptionStage: lit('checkedIn') },
        },
      ],
      result: { type: 'ArrivalPlan', id: inputPath('plan', 'id') },
      effects: [
        {
          name: 'dispatchCheckInToTak',
          handler: 'DispatchTakCot',
          payload: {
            expectedRevision: input('expectedRevision'),
            planId: inputPath('plan', 'id'),
            stage: lit('checkedIn'),
          },
        },
        {
          name: 'notifyCheckInConfirmed',
          handler: 'NotifyChannelFeed',
          payload: {
            objectType: lit('ArrivalPlan'),
            objectId: inputPath('plan', 'id'),
            action: lit('ConfirmCheckIn'),
          },
        },
      ],
    },
    {
      apiName: 'RegisterPlayer',
      description: 'Register a global Player / VIP guest entity with Forge provenance',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1 },
          fullName: { type: 'string', minLength: 1 },
          nationality: { type: ['string', 'null'] },
          vipTier: { type: 'string', enum: ['standard', 'vip', 'vvip'] },
          contactPhone: { type: 'string', pattern: '^\\+[1-9]\\d{6,14}$' },
          notes: { type: ['string', 'null'] },
          ...provenanceParamSchemas,
        },
        required: ['id', 'fullName', 'vipTier', ...provenanceRequired],
        additionalProperties: false,
      },
      objectParameters: {},
      submissionCriteria: [],
      rules: [
        {
          op: 'createObject',
          object: { type: 'Player', id: input('id') },
          properties: {
            id: input('id'),
            fullName: input('fullName'),
            nationality: input('nationality'),
            vipTier: input('vipTier'),
            contactPhone: input('contactPhone'),
            notes: input('notes'),
            ...provenanceRuleProps(),
          },
        },
      ],
      result: { type: 'Player', id: input('id') },
    },
    {
      apiName: 'RevokePlayer',
      description: 'End-of-life action revoking a global Player record',
      parameters: {
        type: 'object',
        properties: {
          player: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
        },
        required: ['player', 'expectedRevision'],
        additionalProperties: false,
      },
      objectParameters: { player: 'Player' },
      submissionCriteria: [],
      rules: [
        {
          op: 'editObject',
          object: input('player'),
          expectedRevision: input('expectedRevision'),
          properties: { confirmationState: lit('revoked') },
        },
      ],
      result: { type: 'Player', id: inputPath('player', 'id') },
    },
    {
      apiName: 'AddArrivalPassenger',
      description: 'Create an ArrivalPassenger join record linking a global Player to an ArrivalPlan',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1 },
          event: objectRefJsonSchema,
          arrivalPlan: objectRefJsonSchema,
          player: objectRefJsonSchema,
          partySize: { type: 'integer', minimum: 1 },
          bagCount: { type: 'integer', minimum: 0 },
        },
        required: ['id', 'event', 'arrivalPlan', 'player', 'partySize', 'bagCount'],
        additionalProperties: false,
      },
      objectParameters: { event: 'Event', arrivalPlan: 'ArrivalPlan', player: 'Player' },
      submissionCriteria: [
        {
          function: 'SameEventScope',
          arguments: { left: input('event'), right: input('arrivalPlan') },
          message: 'ArrivalPlan must belong to the same Event',
        },
      ],
      rules: [
        {
          op: 'createObject',
          object: { type: 'ArrivalPassenger', id: input('id') },
          properties: {
            id: input('id'),
            eventId: inputPath('event', 'id'),
            arrivalPlanId: inputPath('arrivalPlan', 'id'),
            playerId: inputPath('player', 'id'),
            partySize: input('partySize'),
            bagCount: input('bagCount'),
          },
        },
        {
          op: 'addLink',
          link: 'EventArrivalPassengers',
          from: { type: 'ArrivalPassenger', id: input('id') },
          to: { type: 'Event', id: inputPath('event', 'id') },
        },
        {
          op: 'addLink',
          link: 'ArrivalPlanPassengers',
          from: { type: 'ArrivalPassenger', id: input('id') },
          to: { type: 'ArrivalPlan', id: inputPath('arrivalPlan', 'id') },
        },
        {
          op: 'addLink',
          link: 'PlayerArrivalPassengers',
          from: { type: 'ArrivalPassenger', id: input('id') },
          to: { type: 'Player', id: inputPath('player', 'id') },
        },
      ],
      result: { type: 'ArrivalPassenger', id: input('id') },
    },
    {
      apiName: 'RemoveArrivalPassenger',
      description: 'End-of-life action removing an ArrivalPassenger join record',
      parameters: {
        type: 'object',
        properties: {
          passenger: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
        },
        required: ['passenger', 'expectedRevision'],
        additionalProperties: false,
      },
      objectParameters: { passenger: 'ArrivalPassenger' },
      submissionCriteria: [],
      rules: [
        {
          op: 'deleteObject',
          object: input('passenger'),
          expectedRevision: input('expectedRevision'),
        },
      ],
      result: { type: 'ArrivalPassenger', id: inputPath('passenger', 'id') },
    },
    {
      apiName: 'CreateHotelStay',
      description: 'Create a first-class HotelStay booking linked to Event, ArrivalPlan, and hotel Site',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1 },
          event: objectRefJsonSchema,
          arrivalPlan: objectRefJsonSchema,
          hotelSite: objectRefJsonSchema,
          guestName: { type: 'string', minLength: 1 },
          confirmationCode: { type: ['string', 'null'] },
          roomNumber: { type: ['string', 'null'] },
          checkInDate: { type: 'string', format: 'date' },
          latestCheckIn: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' },
          confirmed: { type: 'boolean' },
          ...provenanceParamSchemas,
        },
        required: [
          'id',
          'event',
          'arrivalPlan',
          'hotelSite',
          'guestName',
          'checkInDate',
          'confirmed',
          ...provenanceRequired,
        ],
        additionalProperties: false,
      },
      objectParameters: { event: 'Event', arrivalPlan: 'ArrivalPlan', hotelSite: 'Site' },
      submissionCriteria: [
        {
          function: 'SameEventScope',
          arguments: { left: input('event'), right: input('arrivalPlan') },
          message: 'ArrivalPlan must belong to the same Event as the HotelStay',
        },
      ],
      rules: [
        {
          op: 'createObject',
          object: { type: 'HotelStay', id: input('id') },
          properties: {
            id: input('id'),
            eventId: inputPath('event', 'id'),
            arrivalPlanId: inputPath('arrivalPlan', 'id'),
            hotelSiteId: inputPath('hotelSite', 'id'),
            guestName: input('guestName'),
            confirmationCode: input('confirmationCode'),
            roomNumber: input('roomNumber'),
            checkInDate: input('checkInDate'),
            latestCheckIn: input('latestCheckIn'),
            confirmed: input('confirmed'),
            ...provenanceRuleProps(),
          },
        },
        {
          op: 'addLink',
          link: 'EventHotelStays',
          from: { type: 'HotelStay', id: input('id') },
          to: { type: 'Event', id: inputPath('event', 'id') },
        },
        {
          op: 'addLink',
          link: 'ArrivalPlanHotelStays',
          from: { type: 'HotelStay', id: input('id') },
          to: { type: 'ArrivalPlan', id: inputPath('arrivalPlan', 'id') },
        },
        {
          op: 'addLink',
          link: 'HotelStaySite',
          from: { type: 'HotelStay', id: input('id') },
          to: { type: 'Site', id: inputPath('hotelSite', 'id') },
        },
      ],
      result: { type: 'HotelStay', id: input('id') },
    },
    {
      apiName: 'ConfirmHotelStay',
      description: 'Dispatcher confirms a HotelStay room hold (single source of truth for ConfirmCheckIn gate)',
      parameters: {
        type: 'object',
        properties: {
          hotelStay: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          confirmationCode: { type: ['string', 'null'] },
          roomNumber: { type: ['string', 'null'] },
        },
        required: ['hotelStay', 'expectedRevision'],
        additionalProperties: false,
      },
      objectParameters: { hotelStay: 'HotelStay' },
      submissionCriteria: [],
      rules: [
        {
          op: 'editObject',
          object: input('hotelStay'),
          expectedRevision: input('expectedRevision'),
          properties: {
            confirmed: lit(true),
            confirmationCode: input('confirmationCode'),
            roomNumber: input('roomNumber'),
            confirmationState: lit('confirmed'),
          },
        },
      ],
      result: { type: 'HotelStay', id: inputPath('hotelStay', 'id') },
    },
    {
      apiName: 'RevokeHotelConfirmation',
      description: 'End-of-life / revocation action cancelling hotel room hold confirmation on a HotelStay',
      parameters: {
        type: 'object',
        properties: {
          hotelStay: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
        },
        required: ['hotelStay', 'expectedRevision'],
        additionalProperties: false,
      },
      objectParameters: { hotelStay: 'HotelStay' },
      submissionCriteria: [],
      rules: [
        {
          op: 'editObject',
          object: input('hotelStay'),
          expectedRevision: input('expectedRevision'),
          properties: {
            confirmed: lit(false),
            confirmationState: lit('revoked'),
          },
        },
      ],
      result: { type: 'HotelStay', id: inputPath('hotelStay', 'id') },
    },

    // ----- Observations & Field Messages (always confirmationState: 'unconfirmed') -----
    {
      apiName: 'PostChannelMessage',
      description: 'Post an event-scoped ChannelMessage (unconfirmed field evidence)',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1 },
          event: objectRefJsonSchema,
          channel: { type: 'string', minLength: 1 },
          senderActor: { type: 'string', minLength: 1 },
          body: { type: 'string', minLength: 1, maxLength: 2000 },
          severity: { type: 'string', enum: ['info', 'warning', 'urgent'] },
          sentAt: { type: 'string', format: 'date-time' },
          ...observationProvenanceParamSchemas,
        },
        required: ['id', 'event', 'channel', 'senderActor', 'body', 'severity', 'sentAt', ...observationProvenanceRequired],
        additionalProperties: false,
      },
      objectParameters: { event: 'Event' },
      submissionCriteria: [],
      rules: [
        {
          op: 'createObject',
          object: { type: 'ChannelMessage', id: input('id') },
          properties: {
            id: input('id'),
            eventId: inputPath('event', 'id'),
            channel: input('channel'),
            senderActor: input('senderActor'),
            body: input('body'),
            severity: input('severity'),
            sentAt: input('sentAt'),
            ...observationProvenanceRuleProps(),
          },
        },
        {
          op: 'addLink',
          link: 'EventChannelMessages',
          from: { type: 'ChannelMessage', id: input('id') },
          to: { type: 'Event', id: inputPath('event', 'id') },
        },
      ],
      result: { type: 'ChannelMessage', id: input('id') },
      effects: [
        {
          name: 'notifyChannelMessagePosted',
          handler: 'NotifyChannelFeed',
          payload: {
            objectType: lit('ChannelMessage'),
            objectId: input('id'),
            action: lit('PostChannelMessage'),
          },
        },
      ],
    },
    {
      apiName: 'PostTransferChannelMessage',
      description: 'Post an event-scoped ChannelMessage linked to a subject TransferLeg (unconfirmed field evidence)',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1 },
          event: objectRefJsonSchema,
          subjectTransferLeg: objectRefJsonSchema,
          channel: { type: 'string', minLength: 1 },
          senderActor: { type: 'string', minLength: 1 },
          body: { type: 'string', minLength: 1, maxLength: 2000 },
          severity: { type: 'string', enum: ['info', 'warning', 'urgent'] },
          sentAt: { type: 'string', format: 'date-time' },
          ...observationProvenanceParamSchemas,
        },
        required: [
          'id',
          'event',
          'subjectTransferLeg',
          'channel',
          'senderActor',
          'body',
          'severity',
          'sentAt',
          ...observationProvenanceRequired,
        ],
        additionalProperties: false,
      },
      objectParameters: { event: 'Event', subjectTransferLeg: 'TransferLeg' },
      submissionCriteria: [
        {
          function: 'SameEventScope',
          arguments: { left: input('event'), right: input('subjectTransferLeg') },
          message: 'subjectTransferLeg must belong to the same Event',
        },
      ],
      rules: [
        {
          op: 'createObject',
          object: { type: 'ChannelMessage', id: input('id') },
          properties: {
            id: input('id'),
            eventId: inputPath('event', 'id'),
            subjectTransferLegId: inputPath('subjectTransferLeg', 'id'),
            channel: input('channel'),
            senderActor: input('senderActor'),
            body: input('body'),
            severity: input('severity'),
            sentAt: input('sentAt'),
            ...observationProvenanceRuleProps(),
          },
        },
        {
          op: 'addLink',
          link: 'EventChannelMessages',
          from: { type: 'ChannelMessage', id: input('id') },
          to: { type: 'Event', id: inputPath('event', 'id') },
        },
        {
          op: 'addLink',
          link: 'MessageSubject',
          from: { type: 'ChannelMessage', id: input('id') },
          to: { type: 'TransferLeg', id: inputPath('subjectTransferLeg', 'id') },
        },
      ],
      result: { type: 'ChannelMessage', id: input('id') },
      effects: [
        {
          name: 'notifyTransferChannelMessagePosted',
          handler: 'NotifyChannelFeed',
          payload: {
            objectType: lit('ChannelMessage'),
            objectId: input('id'),
            action: lit('PostTransferChannelMessage'),
          },
        },
      ],
    },
    {
      apiName: 'RecordFlightObservation',
      description: 'Ingest time-series HKIA FlightObservation linked to Event and Flight (strictly unconfirmed)',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1 },
          event: objectRefJsonSchema,
          flight: objectRefJsonSchema,
          flightStatus: {
            type: 'string',
            enum: ['scheduled', 'estimated', 'delayed', 'landed', 'atGate', 'cancelled', 'other'],
          },
          scheduledAt: { type: 'string', format: 'date-time' },
          estimatedAt: { type: 'string', format: 'date-time' },
          actualAt: { type: 'string', format: 'date-time' },
          sourceTime: { type: 'string', format: 'date-time' },
          ...observationProvenanceParamSchemas,
        },
        required: ['id', 'event', 'flight', 'flightStatus', 'sourceTime', ...observationProvenanceRequired],
        additionalProperties: false,
      },
      objectParameters: { event: 'Event', flight: 'Flight' },
      submissionCriteria: [],
      rules: [
        {
          op: 'createObject',
          object: { type: 'FlightObservation', id: input('id') },
          properties: {
            id: input('id'),
            eventId: inputPath('event', 'id'),
            flightId: inputPath('flight', 'id'),
            flightStatus: input('flightStatus'),
            scheduledAt: input('scheduledAt'),
            estimatedAt: input('estimatedAt'),
            actualAt: input('actualAt'),
            sourceTime: input('sourceTime'),
            ...observationProvenanceRuleProps(),
          },
        },
        {
          op: 'addLink',
          link: 'EventFlightObservations',
          from: { type: 'FlightObservation', id: input('id') },
          to: { type: 'Event', id: inputPath('event', 'id') },
        },
        {
          op: 'addLink',
          link: 'FlightObservations',
          from: { type: 'FlightObservation', id: input('id') },
          to: { type: 'Flight', id: inputPath('flight', 'id') },
        },
      ],
      result: { type: 'FlightObservation', id: input('id') },
    },
    {
      apiName: 'RecordTakObservation',
      description: 'Ingest external TAK CoT 2.0 observation scoped to Event (strictly unconfirmed)',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1 },
          event: objectRefJsonSchema,
          cotUid: { type: 'string', minLength: 1 },
          cotType: { type: 'string', minLength: 1 },
          category: { type: 'string', enum: ['position', 'geochat', 'marker', 'opsPtt', 'other'] },
          callsign: { type: ['string', 'null'] },
          latitude: { type: 'number', minimum: -90, maximum: 90 },
          longitude: { type: 'number', minimum: -180, maximum: 180 },
          observedAt: { type: 'string', format: 'date-time' },
          staleAt: { type: 'string', format: 'date-time' },
          ...observationProvenanceParamSchemas,
        },
        required: ['id', 'event', 'cotUid', 'cotType', 'category', 'observedAt', ...observationProvenanceRequired],
        additionalProperties: false,
      },
      objectParameters: { event: 'Event' },
      submissionCriteria: [],
      rules: [
        {
          op: 'createObject',
          object: { type: 'TakObservation', id: input('id') },
          properties: {
            id: input('id'),
            eventId: inputPath('event', 'id'),
            cotUid: input('cotUid'),
            cotType: input('cotType'),
            category: input('category'),
            callsign: input('callsign'),
            latitude: input('latitude'),
            longitude: input('longitude'),
            observedAt: input('observedAt'),
            staleAt: input('staleAt'),
            ...observationProvenanceRuleProps(),
          },
        },
        {
          op: 'addLink',
          link: 'EventTakObservations',
          from: { type: 'TakObservation', id: input('id') },
          to: { type: 'Event', id: inputPath('event', 'id') },
        },
      ],
      result: { type: 'TakObservation', id: input('id') },
    },
    {
      apiName: 'RecordPersonTakObservation',
      description: 'Ingest TAK CoT 2.0 observation correlated to an observed global Person (strictly unconfirmed)',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1 },
          event: objectRefJsonSchema,
          person: objectRefJsonSchema,
          cotUid: { type: 'string', minLength: 1 },
          cotType: { type: 'string', minLength: 1 },
          category: { type: 'string', enum: ['position', 'geochat', 'marker', 'opsPtt', 'other'] },
          callsign: { type: ['string', 'null'] },
          latitude: { type: 'number', minimum: -90, maximum: 90 },
          longitude: { type: 'number', minimum: -180, maximum: 180 },
          observedAt: { type: 'string', format: 'date-time' },
          staleAt: { type: 'string', format: 'date-time' },
          ...observationProvenanceParamSchemas,
        },
        required: ['id', 'event', 'person', 'cotUid', 'cotType', 'category', 'observedAt', ...observationProvenanceRequired],
        additionalProperties: false,
      },
      objectParameters: { event: 'Event', person: 'Person' },
      submissionCriteria: [],
      rules: [
        {
          op: 'createObject',
          object: { type: 'TakObservation', id: input('id') },
          properties: {
            id: input('id'),
            eventId: inputPath('event', 'id'),
            personId: inputPath('person', 'id'),
            cotUid: input('cotUid'),
            cotType: input('cotType'),
            category: input('category'),
            callsign: input('callsign'),
            latitude: input('latitude'),
            longitude: input('longitude'),
            observedAt: input('observedAt'),
            staleAt: input('staleAt'),
            ...observationProvenanceRuleProps(),
          },
        },
        {
          op: 'addLink',
          link: 'EventTakObservations',
          from: { type: 'TakObservation', id: input('id') },
          to: { type: 'Event', id: inputPath('event', 'id') },
        },
        {
          op: 'addLink',
          link: 'TakObservationPerson',
          from: { type: 'TakObservation', id: input('id') },
          to: { type: 'Person', id: inputPath('person', 'id') },
        },
      ],
      result: { type: 'TakObservation', id: input('id') },
    },
    {
      apiName: 'RecordVehicleTakObservation',
      description: 'Ingest TAK CoT 2.0 observation correlated to an observed global Vehicle (strictly unconfirmed)',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1 },
          event: objectRefJsonSchema,
          vehicle: objectRefJsonSchema,
          cotUid: { type: 'string', minLength: 1 },
          cotType: { type: 'string', minLength: 1 },
          category: { type: 'string', enum: ['position', 'geochat', 'marker', 'opsPtt', 'other'] },
          callsign: { type: ['string', 'null'] },
          latitude: { type: 'number', minimum: -90, maximum: 90 },
          longitude: { type: 'number', minimum: -180, maximum: 180 },
          observedAt: { type: 'string', format: 'date-time' },
          staleAt: { type: 'string', format: 'date-time' },
          ...observationProvenanceParamSchemas,
        },
        required: ['id', 'event', 'vehicle', 'cotUid', 'cotType', 'category', 'observedAt', ...observationProvenanceRequired],
        additionalProperties: false,
      },
      objectParameters: { event: 'Event', vehicle: 'Vehicle' },
      submissionCriteria: [],
      rules: [
        {
          op: 'createObject',
          object: { type: 'TakObservation', id: input('id') },
          properties: {
            id: input('id'),
            eventId: inputPath('event', 'id'),
            vehicleId: inputPath('vehicle', 'id'),
            cotUid: input('cotUid'),
            cotType: input('cotType'),
            category: input('category'),
            callsign: input('callsign'),
            latitude: input('latitude'),
            longitude: input('longitude'),
            observedAt: input('observedAt'),
            staleAt: input('staleAt'),
            ...observationProvenanceRuleProps(),
          },
        },
        {
          op: 'addLink',
          link: 'EventTakObservations',
          from: { type: 'TakObservation', id: input('id') },
          to: { type: 'Event', id: inputPath('event', 'id') },
        },
        {
          op: 'addLink',
          link: 'TakObservationVehicle',
          from: { type: 'TakObservation', id: input('id') },
          to: { type: 'Vehicle', id: inputPath('vehicle', 'id') },
        },
      ],
      result: { type: 'TakObservation', id: input('id') },
    },

    // ----- Conference Session Actions (WorkItem + SessionSessionStateLog parity) -----
    {
      apiName: 'CreateSession',
      description: 'Create a Conference Session work item in assigned state with verified steward EventMembership',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1 },
          event: objectRefJsonSchema,
          stewardMembership: objectRefJsonSchema,
          steward: objectRefJsonSchema,
          sessionName: { type: 'string', minLength: 1 },
          brief: { type: 'string', minLength: 1 },
          speaker: { type: 'string', minLength: 1 },
          attendees: { type: 'integer', minimum: 1 },
          pickupAt: { type: 'string', format: 'date-time' },
        },
        required: ['id', 'event', 'stewardMembership', 'steward', 'sessionName', 'brief', 'speaker', 'attendees'],
        additionalProperties: false,
      },
      objectParameters: { event: 'Event', stewardMembership: 'EventMembership', steward: 'Person' },
      submissionCriteria: [
        {
          function: 'IsAssignableMember',
          arguments: {
            membership: input('stewardMembership'),
            event: input('event'),
            allowedRoles: lit(['steward', 'staff', 'dispatcher']),
          },
          message: 'Assigned steward must be an active member of this event',
        },
        {
          function: 'RefersTo',
          arguments: {
            subject: input('stewardMembership'),
            property: lit('personId'),
            actual: inputPath('steward', 'id'),
          },
          message: 'steward must match stewardMembership.personId',
        },
      ],
      rules: [
        {
          op: 'createObject',
          object: { type: 'Session', id: input('id') },
          properties: {
            id: input('id'),
            eventId: inputPath('event', 'id'),
            sessionName: input('sessionName'),
            brief: input('brief'),
            speaker: input('speaker'),
            stewardId: inputPath('steward', 'id'),
            attendees: input('attendees'),
            pickupAt: input('pickupAt'),
            sessionState: lit('assigned'),
          },
        },
        {
          op: 'addLink',
          link: 'EventSessions',
          from: { type: 'Session', id: input('id') },
          to: { type: 'Event', id: inputPath('event', 'id') },
        },
        {
          op: 'addLink',
          link: 'SessionSteward',
          from: { type: 'Session', id: input('id') },
          to: { type: 'Person', id: inputPath('steward', 'id') },
        },
      ],
      result: { type: 'Session', id: input('id') },
    },
    {
      apiName: 'BookSessionRoom',
      description: 'Initial Room booking for a Conference Session (requires roomId unset, checks capacity & reservation)',
      parameters: {
        type: 'object',
        properties: {
          session: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          room: objectRefJsonSchema,
          allocations: allocationItemsSchema,
        },
        required: ['session', 'expectedRevision', 'room', 'allocations'],
        additionalProperties: false,
      },
      objectParameters: { session: 'Session', room: 'Room' },
      submissionCriteria: [
        {
          function: 'IsUnset',
          arguments: { subject: input('session'), property: lit('roomId') },
          message: 'Session already has a booked room; use RebookSessionRoom instead',
        },
        {
          function: 'CheckResourceCapacity',
          arguments: { workItem: input('session'), resource: input('room') },
          message: 'Selected room is unavailable or cannot fit expected attendees',
        },
      ],
      reservation: {
        holderParameter: 'session',
        allocationsParameter: 'allocations',
        state: 'committed',
      },
      rules: [
        {
          op: 'editObject',
          object: input('session'),
          expectedRevision: input('expectedRevision'),
          properties: { roomId: inputPath('room', 'id') },
        },
        {
          op: 'addLink',
          link: 'SessionRoom',
          from: { type: 'Session', id: inputPath('session', 'id') },
          to: { type: 'Room', id: inputPath('room', 'id') },
        },
      ],
      result: { type: 'Session', id: inputPath('session', 'id') },
    },
    {
      apiName: 'RebookSessionRoom',
      description: 'Rebook a Conference Session into a new Room (atomically removes old SessionRoom link, adds new link, checks capacity & reservation)',
      parameters: {
        type: 'object',
        properties: {
          session: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          previousRoom: objectRefJsonSchema,
          room: objectRefJsonSchema,
          allocations: allocationItemsSchema,
        },
        required: ['session', 'expectedRevision', 'previousRoom', 'room', 'allocations'],
        additionalProperties: false,
      },
      objectParameters: { session: 'Session', previousRoom: 'Room', room: 'Room' },
      submissionCriteria: [
        {
          function: 'RefersTo',
          arguments: {
            subject: input('session'),
            property: lit('roomId'),
            actual: inputPath('previousRoom', 'id'),
          },
          message: 'previousRoom does not match current Session.roomId',
        },
        {
          function: 'CheckResourceCapacity',
          arguments: { workItem: input('session'), resource: input('room') },
          message: 'Selected replacement room is unavailable or cannot fit expected attendees',
        },
      ],
      reservation: {
        holderParameter: 'session',
        allocationsParameter: 'allocations',
        state: 'committed',
      },
      rules: [
        {
          op: 'editObject',
          object: input('session'),
          expectedRevision: input('expectedRevision'),
          properties: { roomId: inputPath('room', 'id') },
        },
        {
          op: 'removeLink',
          link: 'SessionRoom',
          from: { type: 'Session', id: inputPath('session', 'id') },
          to: { type: 'Room', id: inputPath('previousRoom', 'id') },
        },
        {
          op: 'addLink',
          link: 'SessionRoom',
          from: { type: 'Session', id: inputPath('session', 'id') },
          to: { type: 'Room', id: inputPath('room', 'id') },
        },
      ],
      result: { type: 'Session', id: inputPath('session', 'id') },
    },
    {
      apiName: 'ReassignSessionSteward',
      description: 'Reassign a declined Conference Session to a new active steward (declined -> assigned, removes old link, adds new link)',
      parameters: {
        type: 'object',
        properties: {
          session: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          previousSteward: objectRefJsonSchema,
          stewardMembership: objectRefJsonSchema,
          steward: objectRefJsonSchema,
        },
        required: ['session', 'expectedRevision', 'previousSteward', 'stewardMembership', 'steward'],
        additionalProperties: false,
      },
      objectParameters: {
        session: 'Session',
        previousSteward: 'Person',
        stewardMembership: 'EventMembership',
        steward: 'Person',
      },
      submissionCriteria: [
        {
          function: 'CanTransitionDispatchState',
          arguments: {
            subject: input('session'),
            property: lit('sessionState'),
            target: lit('assigned'),
          },
          message: 'ReassignSessionSteward requires Session.sessionState === declined',
        },
        {
          function: 'RefersTo',
          arguments: {
            subject: input('session'),
            property: lit('stewardId'),
            actual: inputPath('previousSteward', 'id'),
          },
          message: 'previousSteward does not match current Session.stewardId',
        },
        {
          function: 'IsAssignableMember',
          arguments: {
            membership: input('stewardMembership'),
            event: input('session'),
            allowedRoles: lit(['steward', 'staff', 'dispatcher']),
          },
          message: 'New steward must be an active member of this event',
        },
        {
          function: 'RefersTo',
          arguments: {
            subject: input('stewardMembership'),
            property: lit('personId'),
            actual: inputPath('steward', 'id'),
          },
          message: 'steward must match stewardMembership.personId',
        },
      ],
      rules: [
        {
          op: 'editObject',
          object: input('session'),
          expectedRevision: input('expectedRevision'),
          properties: {
            stewardId: inputPath('steward', 'id'),
            sessionState: lit('assigned'),
            declineReason: lit(null),
          },
        },
        {
          op: 'removeLink',
          link: 'SessionSteward',
          from: { type: 'Session', id: inputPath('session', 'id') },
          to: { type: 'Person', id: inputPath('previousSteward', 'id') },
        },
        {
          op: 'addLink',
          link: 'SessionSteward',
          from: { type: 'Session', id: inputPath('session', 'id') },
          to: { type: 'Person', id: inputPath('steward', 'id') },
        },
      ],
      result: { type: 'Session', id: inputPath('session', 'id') },
    },
    {
      apiName: 'AcceptSessionStewardship',
      description: 'Steward acknowledges a Conference Session (assigned -> acknowledged)',
      parameters: {
        type: 'object',
        properties: {
          session: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
        },
        required: ['session', 'expectedRevision'],
        additionalProperties: false,
      },
      objectParameters: { session: 'Session' },
      submissionCriteria: [
        {
          function: 'CanTransitionDispatchState',
          arguments: {
            subject: input('session'),
            property: lit('sessionState'),
            target: lit('acknowledged'),
          },
          message: 'AcceptSessionStewardship requires Session.sessionState === assigned',
        },
      ],
      rules: [
        {
          op: 'editObject',
          object: input('session'),
          expectedRevision: input('expectedRevision'),
          properties: { sessionState: lit('acknowledged') },
        },
      ],
      result: { type: 'Session', id: inputPath('session', 'id') },
    },
    {
      apiName: 'DeclineSessionStewardship',
      description: 'Steward declines a Conference Session (assigned -> declined)',
      parameters: {
        type: 'object',
        properties: {
          session: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          reason: { type: 'string', maxLength: 300 },
        },
        required: ['session', 'expectedRevision'],
        additionalProperties: false,
      },
      objectParameters: { session: 'Session' },
      submissionCriteria: [
        {
          function: 'CanTransitionDispatchState',
          arguments: {
            subject: input('session'),
            property: lit('sessionState'),
            target: lit('declined'),
          },
          message: 'DeclineSessionStewardship requires Session.sessionState === assigned',
        },
      ],
      rules: [
        {
          op: 'editObject',
          object: input('session'),
          expectedRevision: input('expectedRevision'),
          properties: {
            sessionState: lit('declined'),
            declineReason: input('reason'),
          },
        },
      ],
      result: { type: 'Session', id: inputPath('session', 'id') },
    },
    {
      apiName: 'CompleteSession',
      description: 'Steward completes an acknowledged Conference Session (acknowledged -> completed)',
      parameters: {
        type: 'object',
        properties: {
          session: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
        },
        required: ['session', 'expectedRevision'],
        additionalProperties: false,
      },
      objectParameters: { session: 'Session' },
      submissionCriteria: [
        {
          function: 'CanTransitionDispatchState',
          arguments: {
            subject: input('session'),
            property: lit('sessionState'),
            target: lit('completed'),
          },
          message: 'CompleteSession requires Session.sessionState === acknowledged',
        },
      ],
      rules: [
        {
          op: 'editObject',
          object: input('session'),
          expectedRevision: input('expectedRevision'),
          properties: { sessionState: lit('completed') },
        },
      ],
      result: { type: 'Session', id: inputPath('session', 'id') },
    },
    {
      apiName: 'CancelSession',
      description: 'End-of-life action cancelling an assigned or acknowledged Conference Session',
      parameters: {
        type: 'object',
        properties: {
          session: objectRefJsonSchema,
          expectedRevision: { type: 'integer', minimum: 1 },
          reason: { type: 'string', maxLength: 300 },
        },
        required: ['session', 'expectedRevision'],
        additionalProperties: false,
      },
      objectParameters: { session: 'Session' },
      submissionCriteria: [
        {
          function: 'CanTransitionDispatchState',
          arguments: {
            subject: input('session'),
            property: lit('sessionState'),
            target: lit('cancelled'),
          },
          message: 'CancelSession requires Session.sessionState in (assigned, acknowledged)',
        },
      ],
      rules: [
        {
          op: 'editObject',
          object: input('session'),
          expectedRevision: input('expectedRevision'),
          properties: {
            sessionState: lit('cancelled'),
            declineReason: input('reason'),
          },
        },
      ],
      result: { type: 'Session', id: inputPath('session', 'id') },
    },

    // ----- Scenario Merge + 5 Immutable Foundry Scenario Review Actions -----
    {
      apiName: 'ApplyDispatchScenario',
      description: 'Atomically merge an approved dispatch Scenario into live TransferLeg, Vehicle, ArrivalPlan, and HotelStay objects',
      parameters: {
        type: 'object',
        properties: {
          scenario: { type: 'string', format: 'uuid' },
          expectedRevision: { type: 'integer', minimum: 1 },
        },
        required: ['scenario', 'expectedRevision'],
        additionalProperties: false,
      },
      objectParameters: {},
      submissionCriteria: [],
      rules: [
        {
          op: 'applyScenario',
          scenario: input('scenario'),
          expectedRevision: input('expectedRevision'),
          objectTypes: ['TransferLeg', 'Vehicle', 'ArrivalPlan', 'HotelStay'],
          linkTypes: ['TransferLegVehicle', 'TransferLegDriver', 'ArrivalPlanHotelStays'],
        },
      ],
      result: { type: 'OntologyScenario', id: input('scenario') },
    },
    makeScenarioReviewAction(
      'SubmitScenarioReview',
      'Submit an owned Scenario revision to selected reviewers',
      {
        reviewers: {
          type: 'array',
          items: { type: 'string', minLength: 1, maxLength: 200 },
          maxItems: 100,
        },
      },
      ['reviewers'],
      { kind: 'submit', reviewers: input('reviewers') },
    ),
    makeScenarioReviewAction(
      'ApproveScenarioReview',
      'Approve the exact Scenario revision and reviewed snapshot',
      { snapshot: snapshotSchema, decision: approvalDecisionSchema },
      ['snapshot'],
      { kind: 'approve', snapshot: input('snapshot'), decision: input('decision') },
    ),
    makeScenarioReviewAction(
      'RejectScenarioReview',
      'Reject the exact Scenario revision and reviewed snapshot',
      { snapshot: snapshotSchema },
      ['snapshot'],
      { kind: 'reject', snapshot: input('snapshot') },
    ),
    makeScenarioReviewAction(
      'SubmitScenarioReviewForMerge',
      'Submit a Scenario and authorize one exact live merge Action after review',
      {
        reviewers: {
          type: 'array',
          items: { type: 'string', minLength: 1, maxLength: 200 },
          minItems: 1,
          maxItems: 100,
        },
        merge: {
          type: 'object',
          properties: { action: { type: 'string' }, input: { type: 'object' } },
          required: ['action', 'input'],
          additionalProperties: false,
        },
      },
      ['reviewers', 'merge'],
      { kind: 'submit', reviewers: input('reviewers'), authorizeMerge: input('merge') },
    ),
    makeScenarioReviewAction(
      'ApproveAndMergeScenarioReview',
      'Approve an inspected snapshot and commit its owner-authorized merge atomically',
      { snapshot: snapshotSchema, decision: approvalDecisionSchema },
      ['snapshot'],
      {
        kind: 'approve',
        snapshot: input('snapshot'),
        decision: input('decision'),
        applyAuthorizedMerge: true,
      },
    ),
  ],

  dataSources: [],

  // ===========================================================================
  // R8 — Least-Privilege Agent Profile (excludes Person, Player, HotelStay)
  // ===========================================================================
  agentProfiles: [
    {
      apiName: 'DispatchCopilot',
      terms: ['dispatch', 'pickup', 'delay', 'vehicle', 'reception', 'flight', 'site', 'scenario'],
      objects: [
        'Event',
        'EventMembership',
        'Vehicle',
        'Site',
        'Flight',
        'FlightObservation',
        'TransferLeg',
        'ArrivalPlan',
        'ArrivalPassenger',
        'TakObservation',
        'OntologyScenario',
      ],
      interfaces: ['WorkItem', 'ReservableResource', 'Observation', 'Scenario'],
      links: [
        'EventVenueSite',
        'EventMemberships',
        'EventVehicles',
        'EventTransferLegs',
        'EventArrivalPlans',
        'EventFlightObservations',
        'FlightObservations',
        'EventTakObservations',
        'TransferLegVehicle',
        'TransferLegOriginSite',
        'TransferLegDestinationSite',
        'ArrivalPlanTransferLeg',
        'ArrivalPlanFlight',
        'ArrivalPlanMeetingPointSite',
        'ArrivalPlanPassengers',
        'TakObservationVehicle',
      ],
      functions: ['CalculateReceptionWindow', 'EvaluateHotelRisk', 'CheckResourceCapacity'],
      actions: ['SubmitScenarioReviewForMerge'],
      instructions: [
        {
          action: 'SubmitScenarioReviewForMerge',
          text: 'Never mutate live TransferLeg or ArrivalPlan directly. Stage proposed vehicle replacements or pickup reschedules in a Scenario and submit for human dispatcher approval.',
        },
        {
          function: 'CalculateReceptionWindow',
          text: 'Always verify sourceTime freshness before proposing a pickup time reschedule.',
        },
      ],
    },
  ],
};
