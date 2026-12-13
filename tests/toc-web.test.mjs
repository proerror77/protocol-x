import assert from 'node:assert/strict';
import test from 'node:test';
import { locations, timeline } from '../toc_web/ui/state.js';

const now = Date.parse('2026-12-13T00:00:00Z');
const instant = offset => new Date(now+offset).toISOString();
const row = {uid:'hk',latitude:22,longitude:114,time:instant(-50),stale:instant(100)};
const snapshot = {observations:[{cotUid:row.uid,category:'position',latitude:22,longitude:114,
  observedAt:row.time,staleAt:row.stale}]};
test('a stale, ambiguous or invalid latest position cannot resurrect an older fix',()=>{
  assert.equal(locations(snapshot,{entities:[row]},now).length,1);
  assert.equal(locations(snapshot,{entities:[]},now+100).length,0);
  for(const patch of [{latitude:23},{time:instant(-20),stale:instant(0)},
    {time:instant(-10),latitude:null},{time:instant(-10),longitude:181}]) {
    assert.deepEqual(locations(snapshot,{entities:[{...row,...patch}]},now),[]);
  }
  assert.deepEqual(locations({observations:[]},{entities:[{...row,time:instant(10)}]},now),[]);
});
test('device receipt precedes human acknowledgement and never replaces it',()=>{
  const rows=timeline({log:[{id:'a',timestamp:instant(10),newState:'acknowledged'}],
    receipts:[{id:'a',receivedAt:instant(0),taskRevision:3}], decisions:[]});
  assert.deepEqual(rows.map(r=>r.title),['设备收到','人员接单']);
  assert.match(rows[0].note,/v3/);
});

import {routeChange} from '../toc_web/ui/state.js';
test('via comparison is relative to the initial task and preserves road names',()=>{
  const base={meters:1000,seconds:144,coordinates:[[114,22],[114.1,22]],streets:['甲','乙']};
  const revised={meters:1200,seconds:160,coordinates:[[114,22],[114.05,22.01],[114.1,22]],streets:['甲','丙','丙']};
  assert.deepEqual(routeChange(base,revised),{meters:200,seconds:16,added:['丙'],removed:['乙']});
  assert.equal(routeChange(base,{...base}),null);
  assert.equal(routeChange(null,revised),null);
});
