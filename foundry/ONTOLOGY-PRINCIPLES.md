# TocOperations@3.0.0 — Ontology Principles & Conformance

This document records how `TocOperations@3.0.0` satisfies Palantir Foundry Ontology principles and MDN Forge governance rules (R1–R8), enforced automatically at build/test time by `scripts/lint-ontology.mjs` and `@mdn-foundry/engine` v0.3.0 `new Ontology()`.

## Conformance Matrix (R1–R8)

| Rule | Principle | Implementation in `TocOperations@3.0.0` | Enforcement |
| :--- | :--- | :--- | :--- |
| **R1** | **Link Backing & Cardinality Invariants** | Every `one`-end LinkType is backed by a single `<linkEndName>Id` FK property written in the same Action as `addLink`. Every FK mutation (`ReplaceVehicle`, `ReassignDriver`, `RebookSessionRoom`, `ReassignSessionSteward`) atomically executes `removeLink` + `addLink` guarded by `RefersTo`. Zero bare `*Id` FKs and zero denormalized copies (`route`, `playerName`, `ArrivalPlan.hotel*` removed). | `lint-ontology.mjs` (Rule 1) |
| **R2** | **Global vs Event-Scoped Entities & Join Objects** | Global entities (`Person`, `Player`, `Vehicle`, `Room`, `Site`, `Flight`) carry no `eventId`. Event-scoped operations (`TransferLeg`, `ArrivalPlan`, `HotelStay`, `ChannelMessage`, `Session`) and Join Objects (`EventMembership`, `ArrivalPassenger`) carry immutable `eventId`. Fleet/room allocation uses many-to-many `EventVehicles` and `EventRooms`. | `lint-ontology.mjs` (Rule 2) + `new Ontology()` |
| **R3** | **First-Class Domain Graph (20 ObjectTypes + Scenario)** | 16 core/join/observation ObjectTypes (`Event`, `Person`, `EventMembership`, `Vehicle`, `Site`, `Room`, `Flight`, `FlightObservation`, `TakObservation`, `TransferLeg`, `ArrivalPlan`, `Player`, `ArrivalPassenger`, `HotelStay`, `ChannelMessage`, `Session`) + 3 ProcessLogs + `OntologyScenario`. Every non-observation domain object has both a create and an end-of-life Action. | `lint-ontology.mjs` (Rules 2 & 3) |
| **R4** | **Polymorphic Interfaces** | `WorkItem` (`TransferLeg`, `Session` — `acknowledge`, `decline`, `complete`, `cancel`), `ReservableResource` (`Vehicle`, `Room`), `Observation` (`FlightObservation`, `TakObservation`, `ChannelMessage` — always written with `confirmationState: { literal: 'unconfirmed' }`), `ProcessLog`, `Scenario`. | `new Ontology()` + `lint-ontology.mjs` (Rule 6) |
| **R5** | **Shared Properties & Value Types** | 7 `sharedProperties` (`eventId` + 6-field Forge Provenance: `sourceSystem`, `sourceId`, `sourceVersion`, `occurredAt`, `recordedAt`, `confirmationState`) and 7 `valueTypes` (`FlightNumber`, `LocalDate`, `HkLocalTime`, `E164Phone`, `IataAirport`, `Latitude`, `Longitude`). | `new Ontology()` `compileTypes()` |
| **R6** | **Explicit Intent Actions & Guards** | All object references use typed `objectParameters` (`{ type, id }`) with 9 pure read-only guard/domain Functions (`CanTransitionDispatchState`, `CanTransitionReceptionStage`, `RefersTo`, `IsUnset`, `IsAssignableMember`, `SameEventScope`, `CheckResourceCapacity`, `CalculateReceptionWindow`, `EvaluateHotelRisk`). Single-source-of-truth check-in gate via `ConfirmCheckIn` reading `HotelStay.confirmed`. | `lint-ontology.mjs` (Rule 4) + `test-solution.mjs` |
| **R7** | **Triple Machinery + Subprocess** | `TransferLegDispatchStateLog` (`assigned -> acknowledged|declined|cancelled`, `declined -> assigned` via `ReassignDriver`, `acknowledged -> completed|cancelled`) linked via subprocess `{ link: 'arrivalPlan', process: 'ArrivalPlanReceptionStageLog' }` (`pending -> met -> boarded -> hotelHandoff -> checkedIn`), plus `SessionSessionStateLog` for Conference parity. | `new Ontology()` `validateMachineryModel()` + `compileMachineryExecution()` |
| **R8** | **Classification & Least-Privilege AI** | Uniform `{ sensitivity: 'CONFIDENTIAL', compartments: ['PII'] }` on all 13 PII/sensitive fields (`Person.name/contactPhone`, `Player.fullName/nationality/contactPhone/notes`, `HotelStay.guestName/confirmationCode/roomNumber`, `ChannelMessage.body`, `TakObservation.latitude/longitude/callsign`). `DispatchCopilot` excludes `Person`, `Player`, and `HotelStay` and only exposes `SubmitScenarioReviewForMerge`. | `lint-ontology.mjs` (Rule 5) + `test-solution.mjs` |

## R3 Deterministic ID Conventions

| ObjectType | Primary Key Format | Notes |
| :--- | :--- | :--- |
| `Event` | `<eventSlug>` (e.g. `golf-demo`) | Immutable event scope key |
| `Person` | `person-<id>` | Global operator identity |
| `EventMembership` | `${eventId}:${personId}` | Join object for per-event role, callsign, suspension |
| `Vehicle` | `<vehicleId>` | Global fleet asset |
| `Site` | `site-<slug>` | Global geographic location |
| `Room` | `<roomId>` | Global venue room |
| `Flight` | `${flightNumber}:${serviceDate}` | Global flight service (e.g. `CX881:2026-11-28`) |
| `FlightObservation` | `flightobs:${flightNumber}:${serviceDate}:${sourceTime}` | Append-only time-series observation |
| `TakObservation` | `takobs:${cotUid}:${observedAt}` | Append-only TAK CoT observation |
| `TransferLeg` | `<transferLegId>` | Event-scoped ground transfer |
| `ArrivalPlan` | `<arrivalPlanId>` | Event-scoped reception plan |
| `Player` | `player-<id>` | Global player / VIP guest |
| `ArrivalPassenger` | `${arrivalPlanId}:${playerId}` | Join object for per-arrival partySize & bagCount |
| `HotelStay` | `hotelstay:${arrivalPlanId}` (or unique stay key) | Single source of truth for hotel room hold & check-in gate |
| `ChannelMessage` | `msg-<id>` | Unconfirmed operational field message |
| `Session` | `<sessionId>` | Event-scoped conference session |
