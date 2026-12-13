import assert from 'node:assert/strict';
import test from 'node:test';
import { routePlanner } from '../web/route-planner.js';
import { decode, xyz } from '../web/elevation.js';

test('HK grid indexing and Terrarium elevations preserve sign and fractional metres', () => {
  assert.deepEqual(xyz(22.411,114.124,15).map(Math.floor), [26771,14290]);
  const pixels = new Uint8ClampedArray(256*256*4);
  pixels.set([131,170,0,255,127,255,128,255]);
  assert.deepEqual([...decode(pixels).slice(0,2)], [938,-0.5]);
});

test('only the latest route can commit and loss of binding removes the route', async () => {
  const ui = new Map();
  const element = key => {
    if (!ui.has(key)) ui.set(key, {replaceChildren(){}, add(){}});
    return ui.get(key);
  };
  const panel = { querySelector: element };
  const pending = [];
  const planner = routePlanner({
    panel, change(){}, fit(){}, context: () => ({eventId:'golf-demo'}),
    api: (url, options) => new Promise(resolve => pending.push({resolve, options, url})),
  });
  const item = {uid:'car', latitude:22.3, longitude:114.1};
  planner.observe(item);
  element('[data-route=follow]').onclick();
  planner.pick([22.31,114.15]);
  planner.observe({...item, latitude:22.301});
  assert.equal(pending.length, 2);
  assert.equal(pending[0].options.signal.aborted, true);
  assert.equal(JSON.parse(pending[1].options.body).origin.latitude, 22.301);
  const option = lat => ({planned_at:new Date().toISOString(), ttl_seconds:300,
    routes:[{meters:3000,seconds:200,coordinates:[[114.1,lat],[114.15,22.31]]}]});
  const saved = globalThis.Option;
  globalThis.Option = class {};
  try {
    pending[1].resolve(option(22.301));
    await Promise.resolve();
    pending[0].resolve(option(22.3));
    await Promise.resolve();
    assert.equal(planner.geometry.line[0][0], 22.301);
    planner.observe(null);
    assert.equal(planner.geometry.line, undefined);
    planner.start();
    planner.pick([22.3,114.1]);
    planner.pick([22.31,114.15]);
    planner.reset();
    pending[2].resolve(option(22.3));
    await Promise.resolve();
    assert.equal(planner.geometry.line, undefined);
    assert.equal(panel.hidden, true);
  } finally {
    globalThis.Option = saved;
  }
});
