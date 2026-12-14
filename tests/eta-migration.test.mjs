import test from 'node:test';
import assert from 'node:assert/strict';
import { project } from '../foundry/traffic/project.mjs';

test('ChannelMessage omits an absent source version without changing the creation edit', () => {
  const edit = Object.freeze({ id: 'message', sourceVersion: undefined, extra: null });
  assert.deepEqual(project({ type: 'ChannelMessage' }, edit), { id: 'message', extra: null });
  assert.ok(Object.hasOwn(edit, 'sourceVersion'));
  const versioned = { id: 'message', sourceVersion: 'etag-1' };
  assert.deepEqual(project({ type: 'ChannelMessage' }, versioned), versioned);
});

test('legacy creation edits reconstruct the same nullable properties as the target', () => {
  for (const [type, missing] of [
    ['HotelStay', { confirmationCode: null, roomNumber: null }],
    ['Player', { nationality: null }],
  ]) {
    const edit = Object.freeze({ id: 'sample', unrelated: 'keep' });
    const target = Object.freeze({ ...edit, ...missing });
    assert.deepEqual(project({ type }, edit), target);
    assert.deepEqual(project({ type }, target), target);
    assert.deepEqual(Object.keys(edit), ['id', 'unrelated']);
  }
});

test('only the named fields are normalized and supplied values are preserved', () => {
  const stay = { confirmationCode: 'ABC', roomNumber: '502', sourceVersion: undefined };
  assert.deepEqual(project({ type: 'HotelStay' }, stay), stay);
  assert.deepEqual(project({ type: 'HotelStay' }, { roomNumber: '502' }),
    { roomNumber: '502', confirmationCode: null });
  const player = { nationality: 'HK', confirmationCode: undefined };
  assert.deepEqual(project({ type: 'Player' }, player), player);
  const other = Object.freeze({ sourceVersion: undefined, setting: false });
  assert.deepEqual(project({ type: 'TransferLeg' }, other), other);
});
