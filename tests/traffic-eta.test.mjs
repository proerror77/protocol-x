import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeTrafficLine, trafficEta} from '../web/traffic-eta.js';
import {routePlanner} from '../web/route-planner.js';

const now = Date.parse('2026-12-14T00:10:00.000Z');
const at = seconds => new Date(now + seconds * 1000).toISOString();
const sample = {
  routeKey: 'a'.repeat(64), provider:'google_routes', state:'current',
  observedAt:at(0), expiresAt:at(180), etaAt:at(1200),
  trafficSeconds:1200, staticSeconds:900, delaySeconds:300, needsReview:true,
  encodedPolyline:'_p~iF~ps|U_ulLnnqC_mqNvxq`@', distanceMeters:12000,
};
const points = {
  origin:{latitude:22.31, longitude:113.93}, via:{latitude:22.32, longitude:114.01},
  destination:{latitude:22.29, longitude:114.17},
};

function setup(t) {
  t.mock.timers.enable({apis:['Date','setTimeout'], now});
  const elements = new Map(), pending = [];
  function get(key) {
    if (!elements.has(key)) {
      const tags = new Set();
      elements.set(key,{replaceChildren(){},add(){},tags,classList:{
        remove: key=>tags.delete(key),
        toggle: (key,active)=>active ? tags.add(key) : tags.delete(key),
      }});
    }
    return elements.get(key);
  }
  const state = {role:'dispatcher',eventId:'hk-alpha',reason:'',line:null};
  const panel = {hidden:false,querySelector:get};
  const context = () => state;
  const eta = trafficEta({
    panel,context,
    draw:line=>{ state.line=line; },
    availability:()=>state.reason,
    api:(url,options)=>new Promise((resolve,reject)=>pending.push({url,options,resolve,reject})),
  });
  return {panel,context,state,pending,eta,get,
    row:get('[data-eta=row]'),detail:get('[data-eta=detail]'),label:get('[data-eta=label]'),
    button:get('[data-route=eta]')};
}

test('strict polyline decoder handles negative deltas and rejects partial geometry',()=>{
  assert.deepEqual(decodeTrafficLine(sample.encodedPolyline),[[38.5,-120.2],[40.7,-120.95],[43.252,-126.453]]);
  for(const malformed of [undefined,'','??','???','????~','~~~~~~??','????!']) {
    assert.throws(()=>decodeTrafficLine(malformed));
  }
});

test('Google query requires a dispatcher click and sends ordered coordinates only',async t=>{
  const {state,eta,button,pending,row,detail,label}=setup(t);
  eta.setRoute(points);
  eta.sync();
  assert.equal(pending.length,0);
  const done=button.onclick();
  await button.onclick();
  assert.equal(pending.length,1);
  assert.equal(pending[0].url,'/api/events/hk-alpha/traffic-eta');
  assert.deepEqual(JSON.parse(pending[0].options.body),points);
  assert.equal(pending[0].options.cache,'no-store');
  pending[0].resolve(sample);
  await done;
  assert.equal(state.line.length,3);
  assert.match(label.textContent,/08:30:00.*20 分钟/);
  assert.match(detail.textContent,/Google Maps.*基准 15 分钟.*延后 5 分钟.*Foundry 08:10:00.*08:13:00/);
  assert.ok(row.tags.has('review'));
  t.mock.timers.tick(179999);
  assert.ok(state.line);
  t.mock.timers.tick(1);
  assert.equal(state.line,null);
  assert.equal(label.textContent,'');
  assert.match(detail.textContent,/过期/);
  assert.equal(pending.length,1);
});

test('switching renderer, identity or route suppresses late responses and removes geometry', async t=>{
  const {state,eta,button,pending,panel,label,detail}=setup(t);
  eta.setRoute(points);
  const first=button.onclick();
  state.reason='请切换到 Google 街道';
  eta.sync();
  assert.ok(pending[0].options.signal.aborted);
  assert.ok(button.hidden);
  assert.match(detail.textContent,/Google/);
  await button.onclick();
  assert.equal(pending.length,1);
  state.reason='';
  eta.sync();
  const second=button.onclick();
  pending[1].resolve(sample);
  await second;
  pending[0].resolve({...sample,encodedPolyline:'????'});
  await first;
  assert.equal(state.line.length,3);
  state.reason='3D';
  eta.sync();
  assert.equal(state.line,null);
  assert.equal(label.textContent,'');
  state.reason='';
  eta.sync();
  const third=button.onclick();
  eta.setRoute(null);
  pending[2].resolve(sample);
  await third;
  assert.equal(state.line,null);
  eta.setRoute(points);
  state.role='staff';
  eta.sync();
  await button.onclick();
  state.role='dispatcher';
  panel.hidden=true;
  eta.sync();
  await button.onclick();
  assert.equal(pending.length,3);
});

test('malformed or stale observations and billed request failures do not leave an ETA',async t=>{
  const {eta,button,state,pending,label,detail}=setup(t);
  eta.setRoute(points);
  for(const bad of [{state:'expired'},{expiresAt:at(-1)},{delaySeconds:-1},{encodedPolyline:'bad'}]) {
    const active=button.onclick();
    pending.at(-1).resolve({...sample,...bad});
    await active;
    assert.equal(state.line,null);
    assert.equal(label.textContent,'');
    assert.equal(button.disabled,false);
  }
  const good=button.onclick();
  pending.at(-1).resolve(sample);
  await good;
  const refresh=button.onclick();
  assert.equal(state.line,null);
  pending.at(-1).reject({status:429});
  await refresh;
  assert.equal(label.textContent,'');
  assert.match(detail.textContent,/限额/);
});

test('OSRM alternatives, via edit and close invalidate ETA without automatic traffic refresh',async t=>{
  const {eta,get,panel,context,button,pending,state}=setup(t);
  const before=globalThis.Option;
  globalThis.Option=class {};
  try {
    const road={meters:12000,seconds:900,coordinates:[[113.93,22.31],[114.17,22.29]]};
    const planner=routePlanner({panel,context,eta,change(){},fit(){},api:async()=>({
      routes:[road,road],ttl_seconds:300,planned_at:at(0),
    })});
    get('[data-route=example]').onclick();
    await Promise.resolve();
    assert.equal(pending.length,0);
    const show=async()=>{
      const ready=button.onclick();
      pending.at(-1).resolve(sample);
      await ready;
      assert.equal(state.line.length,3);
    };
    await show();
    get('select').selectedIndex=1;
    get('select').onchange();
    assert.equal(state.line,null);
    await show();
    get('[data-route=via]').onclick();
    assert.equal(state.line,null);
    assert.ok(button.hidden);
    planner.pick([22.32,114.01]);
    await Promise.resolve();
    await show();
    assert.deepEqual(JSON.parse(pending.at(-1).options.body).via,points.via);
    get('[data-route=close]').onclick();
    assert.equal(state.line,null);
    assert.equal(pending.length,3);
    assert.equal(panel.hidden,true);
  } finally {globalThis.Option=before;}
});

test('delay does not round up to the five-minute review threshold',async t=>{
  const {eta,button,pending,row,detail}=setup(t);
  eta.setRoute(points);
  for(const delay of [299,300]) {
    const done=button.onclick();
    pending.at(-1).resolve({...sample,staticSeconds:1200-delay,delaySeconds:delay,needsReview:delay>=300});
    await done;
    assert.ok(detail.textContent.includes(delay===299?'延后 4 分钟 59 秒':'延后 5 分钟'));
    assert.equal(row.tags.has('review'),delay===300);
  }
});

test('paid ETA survives an 18-second review round trip and keeps its original expiry',async t=>{
  const {eta,button,pending,state,detail}=setup(t);
  t.mock.method(AbortSignal,'timeout',ms=>{
    const controller=new AbortController();
    setTimeout(()=>controller.abort(new DOMException('Timed out','TimeoutError')),ms);
    return controller.signal;
  });
  eta.setRoute(points);
  const done=button.onclick();
  t.mock.timers.tick(18000);
  assert.equal(pending[0].options.signal.aborted,false);
  pending[0].resolve({...sample,reviewStatus:'pending',reviewId:'a'.repeat(64)});
  await done;
  assert.ok(state.line);
  t.mock.timers.tick(162000);
  assert.equal(state.line,null);
  assert.match(detail.textContent,/过期/);
  assert.equal(pending.length,1);
});

test('timeout warns about possible charges and does not retry',async t=>{
  const {eta,button,pending,state,detail}=setup(t);
  eta.setRoute(points);
  const done=button.onclick();
  pending[0].reject(new DOMException('Timed out','TimeoutError'));
  await done;
  assert.equal(state.line,null);
  assert.match(detail.textContent,/可能已计费/);
  t.mock.timers.tick(60000);
  assert.equal(pending.length,1);
});

test('gateway 504 warns about possible billing even without JSON details',async t=>{
  const {eta,button,pending,detail}=setup(t);
  eta.setRoute(points);
  const done=button.onclick();
  pending[0].reject(Object.assign(new Error('服务返回异常（HTTP 504）'),{status:504}));
  await done;
  assert.match(detail.textContent,/可能已计费/);
  assert.equal(pending.length,1);
});
