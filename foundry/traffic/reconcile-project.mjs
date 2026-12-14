// The migration caller validates the authorized, committed receipt chain and
// live revision before preparing the candidate. The native projection callback
// receives only {type,id} and properties, including partial source/edit layers.
import assert from 'node:assert/strict';

export function projectFor(verifiedRows) {
  assert(Array.isArray(verifiedRows), 'Expected verified receipt rows');
  const targets = new Map();
  const text = x => typeof x === 'string' && x.trim().length > 0;
  const positive = n => Number.isSafeInteger(n) && n > 0;
  for (const row of verifiedRows) {
    assert(row && text(row.eventId) && text(row.id) && text(row.driverId) &&
      (row.vehicleId === null || text(row.vehicleId)) &&
      positive(row.opsVersion) && positive(row.revision) &&
      typeof row.receiptHash === 'string' && /^[0-9a-f]{64}$/.test(row.receiptHash),
    'Incomplete receipt evidence');
    assert(row.fieldResponse === true
      ? row.passengers === 0 && row.vehicleId === null && row.state === 'declined'
      : row.fieldResponse === false && positive(row.passengers) && row.state === 'acknowledged',
    'Unexpected receipt outcome');
    assert(!targets.has(row.id), 'Duplicate receipt target');
    targets.set(row.id, {...row});
  }

  return function project(ref, properties) {
    const row = ref.type === 'TransferLeg' && targets.get(ref.id);
    // Missing vehicleId in an old source must never acquire the assignment
    // from a later override. The native publisher verifies reconstruction.
    if (!row || properties.id !== row.id || properties.eventId !== row.eventId ||
        properties.sourceId !== row.id || properties.sourceSystem !== 'golf_ops' ||
        properties.sourceVersion !== 'v'+row.opsVersion || properties.confirmationState !== 'confirmed' ||
        properties.driverId !== row.driverId || (properties.vehicleId ?? null) !== row.vehicleId ||
        properties.dispatchState !== 'assigned' || properties.passengers !== Math.max(1,row.passengers) ||
        properties.nonPassenger !== undefined || properties.reportedPassengers !== undefined ||
        (ref.revision !== undefined && ref.revision !== row.revision)) return properties;
    return {...properties, dispatchState:row.state,
      ...(row.fieldResponse ? {nonPassenger:true, reportedPassengers:0} : {})};
  };
}
