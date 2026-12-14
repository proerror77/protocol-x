// Reconcile 3.1.0 creation edits with the materialized objects. The native
// publisher independently checks that reconstructed properties match the target.
export function project(ref, properties) {
  const result = { ...properties };
  if (ref.type === 'ChannelMessage' && result.sourceVersion === undefined)
    delete result.sourceVersion;
  if (ref.type === 'HotelStay') {
    if (result.confirmationCode === undefined) result.confirmationCode = null;
    if (result.roomNumber === undefined) result.roomNumber = null;
  }
  if (ref.type === 'Player' && result.nationality === undefined) result.nationality = null;
  return result;
}
