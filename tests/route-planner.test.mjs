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

test('a detour preserves the original route and undo recomputes a direct route',async()=>{
  const controls=new Map();
  const find=k=>{
    if(!controls.has(k))controls.set(k,{replaceChildren(){},add(){}});
    return controls.get(k);
  };
  const previous=globalThis.Option;
  globalThis.Option=class {};
  try {
    const calls=[];
    const planner=routePlanner({panel:{querySelector:find},context:()=>({eventId:'test'}),change(){},fit(){},
      api:async(_,options)=>{
        const body=JSON.parse(options.body);
        calls.push(body);
        return {routes:[{meters:body.via?1250:1000,seconds:300,coordinates:[[114,22.2],[114.1,22.3]]}],
          planned_at:new Date().toISOString(),ttl_seconds:300};
      }});
    find('[data-route=example]').onclick();await Promise.resolve();
    find('[data-route=via]').onclick();
    assert.ok(planner.pick([22.24,114.05]));await Promise.resolve();
    assert.deepEqual(calls[1].via,{latitude:22.24,longitude:114.05});
    assert.deepEqual(planner.geometry.previous,[[22.2,114],[22.3,114.1]]);
    assert.match(find('output').textContent,/比原路线/);
    find('[data-route=undo]').onclick();await Promise.resolve();
    assert.equal(calls[2].via,undefined);
    assert.equal(planner.geometry.previous,null);
  } finally {globalThis.Option=previous;}
});
