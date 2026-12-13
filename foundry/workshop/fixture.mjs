import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

export const event = {type:'Event',id:'hk-exercise'};
export const ref = (type,id) => ({type,id});
export const hash = text => createHash('sha256').update(text).digest('hex');
export const binding = (family,key) => ref('OperatorEndpoint',hash(JSON.stringify([event.id,family,key])));
export const task = ref('TransferLeg','hk-shuttle-01');
export const membership = ref('EventMembership','hk-exercise:driver-01');
export const person = ref('Person','driver-01');
export const device = () => {
  assert.match(process.env.TOC_EXERCISE_KEY || '', /^[0-9a-f]{64}$/);
  return binding('protocol_x', process.env.TOC_EXERCISE_KEY);
};
export const tak = binding('atak','synthetic-tak-01');
export const receipt = (endpoint,transfer,revision) =>
  ref('FieldReceipt',hash(JSON.stringify([endpoint,transfer,revision])));
