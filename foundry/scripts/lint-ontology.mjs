#!/usr/bin/env node
/**
 * Palantir Foundry & MDN Forge Ontology Linter for `TocOperations@3.0.0`.
 *
 * Fails with non-zero exit if ANY of the 6 binding governance invariants is violated:
 * 1. R1 FK/link consistency, including `removeLink` + `addLink` on FK change (with `RefersTo` guard).
 * 2. No domain object without at least one LinkType.
 * 3. Every domain object has a create action and an end-of-life action (except observations, ProcessLogs, and Scenario).
 * 4. Every Machinery-tracked state transition action has a submissionCriteria guard.
 * 5. Every PII/sensitive property listed in R8 is classified `{ sensitivity: 'CONFIDENTIAL', compartments: ['PII'] }`.
 * 6. Every observation type (`FlightObservation`, `TakObservation`, `ChannelMessage`) implements `Observation`
 *    and sets `confirmationState` via `{ literal: 'unconfirmed' }` in every create action.
 */
import { tocOntologyDocument } from '../src/ontology.mjs';

const OBSERVATION_TYPES = new Set(['FlightObservation', 'TakObservation', 'ChannelMessage']);

const REQUIRED_PII_FIELDS = [
  ['Person', 'name'],
  ['Person', 'contactPhone'],
  ['Player', 'fullName'],
  ['Player', 'nationality'],
  ['Player', 'contactPhone'],
  ['Player', 'notes'],
  ['HotelStay', 'guestName'],
  ['HotelStay', 'confirmationCode'],
  ['HotelStay', 'roomNumber'],
  ['ChannelMessage', 'body'],
  ['TakObservation', 'latitude'],
  ['TakObservation', 'longitude'],
  ['TakObservation', 'callsign'],
];

const END_OF_LIFE_FIELDS = new Set(['status', 'suspended', 'readiness', 'dispatchState', 'sessionState', 'receptionStage', 'confirmationState', 'confirmed']);
const END_OF_LIFE_VALUES = new Set(['archived', true, false, 'unavailable', 'maintenance', 'completed', 'cancelled', 'checkedIn', 'revoked']);

export function lintOntologyDocument(doc) {
  const errors = [];
  const objects = new Map(doc.objectTypes.map((o) => [o.apiName, o]));
  const links = new Map(doc.linkTypes.map((l) => [l.apiName, l]));
  const actions = new Map(doc.actionTypes.map((a) => [a.apiName, a]));

  const isProcessLog = (obj) => Boolean(obj.interfaces?.ProcessLog);
  const isScenario = (obj) => Boolean(obj.interfaces?.Scenario);
  const isDomainObject = (obj) => !isProcessLog(obj) && !isScenario(obj);

  // Build map of one-end links: `${type}.${fkProp}` -> link
  const fkToLink = new Map();
  const objectLinkCounts = new Map(doc.objectTypes.map((o) => [o.apiName, 0]));

  for (const link of doc.linkTypes) {
    objectLinkCounts.set(link.from.type, (objectLinkCounts.get(link.from.type) ?? 0) + 1);
    objectLinkCounts.set(link.to.type, (objectLinkCounts.get(link.to.type) ?? 0) + 1);

    const fromObj = objects.get(link.from.type);
    const toObj = objects.get(link.to.type);
    if (!fromObj || !toObj) continue;

    // Rule 1a: every `one` end on a domain object (except the reverse side of a 1:1 link backed on `from`) must have `<linkEndName>Id`
    if (link.from.cardinality === 'one' && isDomainObject(fromObj)) {
      const expectedFk = `${link.from.name}Id`;
      if (!fromObj.properties[expectedFk]) {
        errors.push(`R1: Link ${link.apiName} one-end ${link.from.type}.${link.from.name} lacks backing FK ${link.from.type}.${expectedFk}`);
      } else {
        fkToLink.set(`${link.from.type}.${expectedFk}`, link);
      }
    }
    if (link.to.cardinality === 'one' && link.from.cardinality !== 'one' && isDomainObject(toObj)) {
      const expectedFk = `${link.to.name}Id`;
      if (!toObj.properties[expectedFk]) {
        errors.push(`R1: Link ${link.apiName} one-end ${link.to.type}.${link.to.name} lacks backing FK ${link.to.type}.${expectedFk}`);
      } else {
        fkToLink.set(`${link.to.type}.${expectedFk}`, link);
      }
    }
  }

  // Rule 1b: no bare `*Id` properties on domain objects (except `sourceId` from Forge provenance)
  for (const obj of doc.objectTypes) {
    if (!isDomainObject(obj)) continue;
    for (const propName of Object.keys(obj.properties)) {
      if (propName.endsWith('Id') && propName !== 'sourceId') {
        if (!fkToLink.has(`${obj.apiName}.${propName}`)) {
          errors.push(`R1: Bare FK property ${obj.apiName}.${propName} is not backed by any LinkType`);
        }
      }
    }
  }

  // Rule 1c: any Action writing a link-backed FK must also addLink (and if editing an already-set FK without IsUnset, must removeLink + RefersTo)
  for (const act of doc.actionTypes) {
    const rules = act.rules ?? [];
    const addedLinks = new Set(rules.filter((r) => r.op === 'addLink').map((r) => r.link));
    const removedLinks = new Set(rules.filter((r) => r.op === 'removeLink').map((r) => r.link));
    const critFns = new Set(act.submissionCriteria.map((c) => c.function));

    for (const rule of rules) {
      if (rule.op === 'createObject') {
        const type = rule.object.type;
        for (const propName of Object.keys(rule.properties)) {
          const link = fkToLink.get(`${type}.${propName}`);
          if (link && !addedLinks.has(link.apiName)) {
            errors.push(`R1: Action ${act.apiName} creates ${type}.${propName} without addLink ${link.apiName}`);
          }
        }
      }
      if (rule.op === 'editObject') {
        const paramName = rule.object.parameter;
        const type = act.objectParameters[paramName];
        if (!type) continue;
        for (const propName of Object.keys(rule.properties)) {
          const link = fkToLink.get(`${type}.${propName}`);
          if (!link) continue;
          if (!addedLinks.has(link.apiName)) {
            errors.push(`R1: Action ${act.apiName} edits FK ${type}.${propName} without addLink ${link.apiName}`);
          }
          const isInitialAssign = act.submissionCriteria.some(
            (c) => c.function === 'IsUnset' && c.arguments?.property?.literal === propName,
          );
          if (!isInitialAssign) {
            if (!removedLinks.has(link.apiName)) {
              errors.push(`R1: Action ${act.apiName} changes FK ${type}.${propName} without removeLink ${link.apiName}`);
            }
            if (!critFns.has('RefersTo')) {
              errors.push(`R1: Action ${act.apiName} changes FK ${type}.${propName} without RefersTo guard`);
            }
          }
        }
      }
    }
  }

  // Rule 2: no domain object without at least one link
  for (const obj of doc.objectTypes) {
    if (!isDomainObject(obj)) continue;
    if ((objectLinkCounts.get(obj.apiName) ?? 0) < 1) {
      errors.push(`R2: Domain object ${obj.apiName} has zero LinkTypes (orphan node)`);
    }
  }

  // Rule 3: every domain object (except observations, ProcessLogs, Scenario) has a create action and an end-of-life action
  const createActionByType = new Map();
  const eolActionByType = new Map();
  for (const act of doc.actionTypes) {
    for (const rule of act.rules ?? []) {
      if (rule.op === 'createObject') {
        createActionByType.set(rule.object.type, act.apiName);
      }
      if (rule.op === 'deleteObject') {
        const type = act.objectParameters[rule.object.parameter];
        if (type) eolActionByType.set(type, act.apiName);
      }
      if (rule.op === 'editObject') {
        const type = act.objectParameters[rule.object.parameter];
        if (!type) continue;
        for (const [k, v] of Object.entries(rule.properties)) {
          if (END_OF_LIFE_FIELDS.has(k)) {
            if ('literal' in v && END_OF_LIFE_VALUES.has(v.literal)) {
              eolActionByType.set(type, act.apiName);
            } else if ('parameter' in v && (k === 'readiness' || k === 'status')) {
              eolActionByType.set(type, act.apiName);
            }
          }
        }
      }
    }
  }
  for (const obj of doc.objectTypes) {
    if (!isDomainObject(obj) || OBSERVATION_TYPES.has(obj.apiName)) continue;
    if (!createActionByType.has(obj.apiName)) {
      errors.push(`R3: Domain object ${obj.apiName} has no createObject Action`);
    }
    if (!eolActionByType.has(obj.apiName)) {
      errors.push(`R3: Domain object ${obj.apiName} has no end-of-life (archive/cancel/suspend/revoke/delete) Action`);
    }
  }

  // Rule 4: every Machinery-tracked state transition action has a submissionCriteria guard
  for (const obj of doc.objectTypes) {
    if (!obj.machinery) continue;
    for (const transition of obj.machinery.transitions) {
      if (!transition.action) continue;
      const act = actions.get(transition.action);
      if (!act) {
        errors.push(`R4: Machinery ${obj.apiName} references unknown action ${transition.action}`);
        continue;
      }
      if (!act.submissionCriteria || act.submissionCriteria.length === 0) {
        errors.push(`R4: Machinery transition action ${act.apiName} (${obj.apiName}: ${transition.from} -> ${transition.to}) lacks submissionCriteria guard`);
      }
    }
  }

  // Rule 5: every PII/sensitive property listed in R8 is classified { sensitivity: 'CONFIDENTIAL', compartments: ['PII'] }
  for (const [typeName, propName] of REQUIRED_PII_FIELDS) {
    const obj = objects.get(typeName);
    const prop = obj?.properties?.[propName];
    if (!prop) {
      errors.push(`R5/R8: Missing expected PII property ${typeName}.${propName}`);
      continue;
    }
    const cls = prop.classification;
    if (
      !cls ||
      cls.sensitivity !== 'CONFIDENTIAL' ||
      !Array.isArray(cls.compartments) ||
      !cls.compartments.includes('PII')
    ) {
      errors.push(`R5/R8: Property ${typeName}.${propName} must have classification { sensitivity: 'CONFIDENTIAL', compartments: ['PII'] }`);
    }
  }

  // Rule 6: every observation type implements Observation and sets confirmationState via literal 'unconfirmed'
  for (const obsType of OBSERVATION_TYPES) {
    const obj = objects.get(obsType);
    if (!obj) {
      errors.push(`R6: Missing Observation ObjectType ${obsType}`);
      continue;
    }
    if (!obj.interfaces?.Observation) {
      errors.push(`R6: Observation type ${obsType} must implement Observation interface`);
    }
    const creators = doc.actionTypes.filter((a) =>
      (a.rules ?? []).some((r) => r.op === 'createObject' && r.object.type === obsType),
    );
    if (creators.length === 0) {
      errors.push(`R6: Observation type ${obsType} has no create Action`);
    }
    for (const act of creators) {
      for (const rule of act.rules ?? []) {
        if (rule.op === 'createObject' && rule.object.type === obsType) {
          const cs = rule.properties?.confirmationState;
          if (!cs || !('literal' in cs) || cs.literal !== 'unconfirmed') {
            errors.push(`R6: Action ${act.apiName} creating ${obsType} must set confirmationState via { literal: 'unconfirmed' }`);
          }
        }
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`Ontology lint failed (${errors.length} error(s)):\n- ${errors.join('\n- ')}`);
  }
  return { ok: true, checkedRules: 6 };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = lintOntologyDocument(tocOntologyDocument);
  console.log(`OK: lint-ontology passed (${result.checkedRules}/6 binding rules verified)`);
}
