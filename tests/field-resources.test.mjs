import test from 'node:test';
import assert from 'node:assert/strict';
import {fieldResources,credentialLabel} from '../web/field-resources.js';
import {trafficEta} from '../web/traffic-eta.js';
import {routePlanner} from '../web/route-planner.js';

const now=Date.parse('2026-12-14T00:10:00Z');
const at=n=>new Date(now+n*1000).toISOString();
const person={id:'p1',active:true,revision:5,callsign:'HK01',role:'staff',qualifiedUntil:null,takUid:null};
const option={kind:'alternative',personId:'p1',personLabel:'HK01',vehicleId:'v',vehicleLabel:'V',seats:3,distanceMeters:123};
function setup(t) {
  t.mock.timers.enable({apis:['Date','setTimeout'],now});
  const oldOption=globalThis.Option,oldWindow=globalThis.window;
  globalThis.Option=class{constructor(text,value){Object.assign(this,{text,value});}};
  globalThis.window={confirm:()=>false};
  t.after(()=>{globalThis.Option=oldOption;globalThis.window=oldWindow;});
  const nodes=new Map(),calls=[];
  const get=key=>{
    if(!nodes.has(key))nodes.set(key,{hidden:false,textContent:'',value:'',options:[],replaceChildren(){this.options=[];},
      add(o){this.options.push(o);},classList:{remove(){},toggle(){}}});
    return nodes.get(key);
  };
  const row={eventId:'golf',transferId:'t',revision:5,opsVersion:3,origin:{latitude:22.3,longitude:114},
    destination:{latitude:22.4,longitude:114.1}};
  const state={live:{row,path:'/api/events/golf/transfers/t/context',canReview:true},refresh:0};
  const api=(path,params)=>new Promise(resolve=>calls.push({path,params,resolve}));
  const controls=fieldResources({root:{querySelector:get},scope:()=>state.live,api,refresh(){state.refresh++;}});
  controls.update();
  const node=name=>get('[data-field='+name+']');
  const click=name=>node(name).onclick();
  const roster=async()=>{
    const p=click('reload');calls.at(-1).resolve({members:[person],takEnabled:true});await p;
    node('member').value='p1';node('member').onchange();
  };
  return {node,click,controls,calls,state,roster,get,row,api};
}

test('qualified until is HK time and requires separate confirmation plus readback',async t=>{
  const {node,click,calls,state,roster}=setup(t);
  await roster();
  node('until').value='2026-12-15T08:10';node('until').oninput();
  await click('qualify');assert.equal(calls.length,1);
  window.confirm=()=>true;
  const done=click('qualify');
  assert.deepEqual(JSON.parse(calls[1].params.body),{personId:'p1',validUntil:at(86400),confirmed:true,expectedRevision:5});
  const updated={...person,qualifiedUntil:at(86400),revision:6};
  calls[1].resolve(updated);await Promise.resolve();
  calls[2].resolve({members:[updated],takEnabled:true});await done;
  assert.equal(state.refresh,1);
  assert.equal(node('member').value,'');
  assert.match(credentialLabel(at(0)),/失效/);
});

test('ATAK binding requires confirmation, ignores late response after task change',async t=>{
  const {node,click,calls,state,roster,controls}=setup(t);
  await roster();
  node('uid').value='verified-1';node('uid').oninput();
  await click('link');assert.equal(calls.length,1);
  window.confirm=()=>true;
  const done=click('link');
  assert.deepEqual(JSON.parse(calls[1].params.body),{personId:'p1',uid:'verified-1',confirmed:true,expectedRevision:5});
  state.live=null;controls.update();calls[1].resolve({});await done;
  assert.equal(calls.length,2);assert.equal(node('panel').hidden,true);assert.equal(node('uid').value,'');
});

test('advisory options discard late or expired evidence, never assign',async t=>{
  const {state,calls,node,controls,click}=setup(t);
  state.live.evidence={token:'opaque',expires:now+2000};
  controls.update();
  assert.equal(calls.length,0);
  const done=click('suggest');
  assert.deepEqual(JSON.parse(calls[0].params.body),{revision:5,opsVersion:3,etaEvidence:'opaque'});
  calls[0].resolve({state:'review',expiresAt:at(30),options:[option],gaps:[],traffic:{etaAt:at(600),delaySeconds:500,expiresAt:at(2)}});
  await done;
  assert.match(node('result').textContent,/距上车点直线/);
  t.mock.timers.tick(2000);
  assert.equal(node('result').hidden,true);
  state.live.evidence=null;controls.update();
  const again=click('suggest');state.live.row.revision++;controls.update();
  calls[1].resolve({state:'review',expiresAt:at(30),options:[option],gaps:[],traffic:null});await again;
  assert.equal(node('result').hidden,true);
  assert.ok(calls.every(c=>c.path.endsWith('/options')));
});

test('only the exact unedited task route may supply the in-memory ETA token',async t=>{
  const {row,get,api,calls}=setup(t);
  const panel={querySelector:get};const context=()=>({eventId:'golf',role:'dispatcher'});
  const eta=trafficEta({panel,context,api,availability:()=>'',draw(){}});
  const planner=routePlanner({panel,context,api,eta,fit(){},change(){}});
  const link={kind:'task',event:'golf',id:'t',revision:5,opsVersion:3};
  const load=planner.useTransfer(link,row.origin,row.destination);
  calls[0].resolve({planned_at:at(0),ttl_seconds:300,routes:[{meters:1234,seconds:200,coordinates:[[114,22.3],[114.1,22.4]]}]});
  await load;
  assert.equal(planner.evidence(row),null);
  const paid=get('[data-route=eta]').onclick();
  calls[1].resolve({provider:'google_routes',routeKey:'a'.repeat(64),state:'current',observedAt:at(0),expiresAt:at(180),
    etaAt:at(300),trafficSeconds:300,staticSeconds:200,delaySeconds:100,needsReview:false,distanceMeters:1350,
    encodedPolyline:'????',etaEvidence:'opaque'});
  await paid;
  assert.equal(planner.evidence(row).token,'opaque');
  assert.equal(planner.evidence({...row,revision:6}),null);
  assert.equal(planner.evidence({...row,transferId:'wrong'}),null);
  get('[data-route=via]').onclick();assert.equal(planner.evidence(row),null);
  assert.equal(calls.length,2);
});


test('alternative fix expiry clears the suggestion even without a current driver fix',async t=>{
  const {node,click,calls}=setup(t);
  const done=click('suggest');
  calls[0].resolve({state:'review',expiresAt:at(2),options:[option],traffic:null,gaps:[]});
  await done;
  assert.equal(node('result').hidden,false);
  t.mock.timers.tick(2000);
  assert.equal(node('result').hidden,true);
  assert.equal(node('result').textContent,'');
});

test('inactive rows can only revoke and send the observed revision',async t=>{
  const {node,click,calls}=setup(t);
  const loading=click('reload');
  const old={...person,active:false,takUid:'old-uid'};
  calls[0].resolve({members:[old],takEnabled:true});await loading;
  node('member').value=person.id;node('member').onchange();
  assert.match(node('summary').textContent,/仅可撤销/);
  assert.ok(node('link').disabled&&node('refresh').disabled&&node('qualify').disabled);
  assert.equal(node('unlink').disabled,false);
  window.confirm=()=>true;
  const release=click('unlink');
  assert.deepEqual(JSON.parse(calls[1].params.body),{personId:person.id,expectedRevision:5,confirmed:true,uid:null});
  calls[1].resolve({...old,revision:6,takUid:null});await Promise.resolve();
  calls[2].resolve({members:[],takEnabled:true});await release;
  assert.match(node('feedback').textContent,/已重新核对/);
});

test('disabled field context never displays a late suggestion',async t=>{
  const {node,click,calls,state}=setup(t);
  const done=click('suggest');
  state.live=null;
  calls[0].resolve({state:'review',expiresAt:at(2),options:[option],traffic:null,gaps:[]});
  await done;
  assert.equal(node('panel').hidden,true);
  assert.equal(node('result').hidden,true);
});
