// Additional checks belonging to the Hong Kong 3.1 source only.
export function checkHongKong(doc) {
  const objects = new Map(doc.objectTypes.map(obj => [obj.apiName, obj]));
  const errors = [];
  // Rule 7: Palantir Building Principles (v3.1.0) — OntologyScenario typeClasses, hub derived props,
  // Machinery colors/edge + cross-process requires, and status: 'active' across all resource types.
  const scenarioObj = objects.get('OntologyScenario');
  if (!scenarioObj?.typeClasses?.some((tc) => tc.kind === 'ontology' && tc.name === 'scenario')) {
    errors.push(`R7: OntologyScenario must declare typeClasses [{ kind: 'ontology', name: 'scenario' }]`);
  }

  const requiredDerived = [
    ['Event', 'transferCount'],
    ['Event', 'arrivalPlanCount'],
    ['Event', 'vehicleCount'],
    ['ArrivalPlan', 'passengerGroupCount'],
    ['ArrivalPlan', 'totalPartySize'],
    ['ArrivalPlan', 'totalBagCount'],
    ['Flight', 'observationCount'],
    ['Flight', 'arrivalPlanCount'],
    ['Vehicle', 'assignedTransferCount'],
  ];
  for (const [typeName, propName] of requiredDerived) {
    const prop = objects.get(typeName)?.properties?.[propName];
    if (!prop?.derived) {
      errors.push(`R7: Hub object ${typeName}.${propName} must be declared as a derived aggregation property`);
    }
  }

  for (const obj of doc.objectTypes) {
    if (!obj.machinery) continue;
    if (!Array.isArray(obj.machinery.metrics?.node?.colors) || obj.machinery.metrics.node.colors.length === 0) {
      errors.push(`R7: Machinery ${obj.apiName} must declare metrics.node.colors thresholds`);
    }
    if (!obj.machinery.metrics?.edge) {
      errors.push(`R7: Machinery ${obj.apiName} must declare metrics.edge`);
    }
  }
  const arrivalLog = objects.get('ArrivalPlanReceptionStageLog');
  const metToBoarded = arrivalLog?.machinery?.transitions?.find((t) => t.from === 'met' && t.to === 'boarded');
  const hasCrossProcessGuard = metToBoarded?.execution?.requires?.some(
    (req) =>
      req.process === 'TransferLegDispatchStateLog' &&
      req.link === 'transferLeg' &&
      Array.isArray(req.states) &&
      req.states.includes('acknowledged'),
  );
  if (!hasCrossProcessGuard) {
    errors.push(`R7: ArrivalPlanReceptionStageLog met -> boarded must declare execution.requires on TransferLegDispatchStateLog (acknowledged)`);
  }

  for (const [kind, list] of [
    ['objectType', doc.objectTypes],
    ['interfaceType', doc.interfaceTypes],
    ['linkType', doc.linkTypes],
    ['functionType', doc.functionTypes],
    ['actionType', doc.actionTypes],
  ]) {
    for (const item of list) {
      if (item.status !== 'active') {
        errors.push(`R7: ${kind} ${item.apiName} must declare status: 'active'`);
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`Ontology lint failed (${errors.length} error(s)):\n- ${errors.join('\n- ')}`);
  }
}
