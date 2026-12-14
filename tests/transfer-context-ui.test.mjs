import test from 'node:test';
import assert from 'node:assert/strict';
import {transferContext, validPosition} from '../web/transfer-context.js';
import {routePlanner} from '../web/route-planner.js';

const start=Date.parse('2026-12-14T00:00:00Z');
const time=n=>new Date(start+n*1000).toISOString();
const vehicle={id:'v1',callsign:'车辆一',seats:5,readiness:'available'};
const driver={id:'p1',callsign:'服务组',role:'staff',suspended:false};
const origin={id:'a',name:'A',latitude:22.31,longitude:113.92};
const destination={id:'b',name:'B',latitude:22.34,longitude:114.17};
const position={subject:'vehicle',latitude:22.3,longitude:114.03,observedAt:time(-5),staleAt:time(10)};
const row={eventId:'golf',transferId:'b',opsVersion:3,revision:8,passengers:3,dispatchState:'assigned',
  conflict:false,canBind:true,origin:null,destination:null,vehicle,driver,position,
  meetingName:'一号大堂',hotelName:'指定酒店',gaps:['现场待确认']};
const bound={...row,origin,destination,canBind:false};

function setup(t,config={}) {
  t.mock.timers.enable({apis:['Date'],now:start});
  const prior=globalThis.Option;
  globalThis.Option=class {constructor(text,value){Object.assign(this,{text,value});}};
  t.after(()=>{globalThis.Option=prior;});
  const nodes=new Map(),requests=[],views=[];
  const node=k=>{
    if(!nodes.has(k))nodes.set(k,{textContent:'',value:'',options:[],hidden:true,
      showModal(){this.open=true;},close(){this.open=false;this.onclose?.();},
      add(opt){this.options.push(opt);},replaceChildren(){this.options=[];this.value='';},
      classList:{toggle(){}}});
    return nodes.get(k);
  };
  const tasks=['a','b'].map(id=>({ref:{id,object_type:'TransferLeg'},title:'同名任务',version:3}));
  const state={bootstrap:{mode:'pilot'},role:'dispatcher',eventId:'golf',data:{tasks},selectedRef:tasks[1].ref};
  const context=()=>state;
  const api=(url,options)=>new Promise((resolve,reject)=>requests.push({url,options,resolve,reject}));
  const panel=node('panel');
  panel.querySelector=node;
  const planner=routePlanner({panel,api,context,fit(){},change(){ui.routeChanged();}});
  const ui=transferContext({root:{querySelector:node},api,context,planner,
    selectTask(task){state.selectedRef=task.ref;},focus(p){views.push(p);},prepare(){}});
  ui.configure({transferContext:true,canBindSites:true,canPlan:true,...config});
  const field=name=>node('[data-transfer='+name+']');
  const trigger=node('#map-transfer'),dialog=node('#transfer-context');
  const read=async (data=row,action=trigger)=>{
    const done=action.onclick();
    requests.at(-1).resolve(data);
    await done;
  };
  const success=async()=>{
    requests.at(-1).resolve({planned_at:time(0),ttl_seconds:300,
      routes:[{coordinates:[[113.92,22.31],[114.17,22.34]],meters:25000,seconds:1500}]});
    await Promise.resolve();
  };
  async function preview() {
    await read();
    field('pick').onclick();
    planner.pick([22.31,113.92]);planner.pick([22.34,114.17]);
    await success();
  }
  return {ui,field,node,requests,trigger,dialog,state,read,success,planner,preview,views};
}

test('honors workspace id over duplicate titles and never infers coordinates or credentials',async t=>{
  const {read,field,requests,planner,ui,state,trigger}=setup(t);
  await read();
  assert.equal(requests[0].url,'/api/events/golf/transfers/b/context');
  assert.match(field('person').textContent,/工作人员.*待核实/);
  assert.match(field('vehicle').textContent,/5 座.*3 位乘客/);
  assert.match(field('reference').textContent,/一号大堂.*指定酒店.*仅名称/);
  field('route').onclick();field('current').onclick();
  assert.equal(planner.transfer,undefined);
  assert.equal(requests.length,1);
  state.role='staff';
  ui.configure({transferContext:true});
  assert.ok(trigger.hidden);
  await trigger.onclick();
  assert.equal(requests.length,1);
});

test('a version conflict blocks route, focus and first binding',async t=>{
  const {read,field,requests,views}=setup(t);
  await read({...bound,conflict:true,canBind:false});
  assert.match(field('status').textContent,/冲突/);
  assert.ok(field('pick').hidden && field('route').disabled && field('focus').disabled);
  for(const n of ['focus','route','current','pick'])field(n).onclick();
  assert.equal(views.length,0);
  assert.equal(requests.length,1);
});

test('stale positions stop current-location routes and clock skew is rejected',async t=>{
  const {read,field,requests,views,ui,planner,success}=setup(t);
  await read(bound);
  field('focus').onclick();
  assert.deepEqual(views,[position]);
  await read(bound);
  field('current').onclick();
  assert.equal(JSON.parse(requests.at(-1).options.body).origin.longitude,114.03);
  await success();
  assert.ok(planner.geometry.line);
  const old=planner.transfer;
  assert.equal(old.live,true);
  t.mock.timers.tick(10000);ui.tick();
  assert.ok(!planner.geometry.line);
  assert.equal(validPosition(bound),null);
  assert.equal(validPosition({...bound,position:{...position,observedAt:time(11),staleAt:time(30)}}),null);
  assert.ok(requests.every(req=>!req.url.includes('traffic-eta')));
});

test('fresh first binding requires a checked confirmation of the same successful manual preview',async t=>{
  const {preview,read,field,requests,planner}=setup(t);
  await preview();
  assert.equal(field('preview').hidden,false);
  await read(row,field('preview'));
  assert.match(field('points').textContent,/22.310000.*114.170000/);
  assert.match(field('title').textContent,/同名任务 · b/);
  await field('bind').onclick();
  assert.equal(requests.length,3);
  field('confirm').checked=true;field('confirm').onchange();
  const done=field('bind').onclick();
  await field('bind').onclick();
  assert.equal(requests.length,4);
  assert.equal(requests.at(-1).url,'/api/events/golf/transfers/b/context/bind');
  assert.deepEqual(JSON.parse(requests.at(-1).options.body),{revision:8,opsVersion:3,
    origin:{latitude:22.31,longitude:113.92},destination:{latitude:22.34,longitude:114.17},confirmed:true});
  requests.at(-1).resolve({...bound,revision:9});
  await done;
  assert.match(field('status').textContent,/核实绑定/);
  assert.ok(!planner.transfer && field('confirmation').hidden);
});

test('airport example, edited route and task changes cannot bind',async t=>{
  const {preview,requests,node,success,field,ui,state,planner}=setup(t);
  await preview();
  node('[data-route=via]').onclick();planner.pick([22.34,114.1]);await success();
  assert.ok(field('preview').hidden);
  node('[data-route=example]').onclick();await success();
  assert.ok(field('preview').hidden);
  assert.equal(planner.transfer,null);
  field('pick').onclick();
  state.data.tasks[1].version++;ui.tick();
  assert.equal(planner.transfer,null);
  assert.ok(!requests.some(req=>req.url.endsWith('/bind')));
});

test('late responses are discarded on event changes and no binding without flag',async t=>{
  const {trigger,requests,state,ui,field,dialog,read}=setup(t,{canBindSites:false});
  await read();
  assert.ok(field('pick').hidden);
  const done=trigger.onclick();
  state.eventId='other';
  ui.tick();
  assert.ok(requests.at(-1).options.signal.aborted);
  requests.at(-1).resolve(bound);
  await done;
  assert.ok(!dialog.open && field('body').hidden);
});


test('reversed previews are unbindable and still expire with the task revision',async t=>{
  const {preview,node,success,field,ui,state,planner}=setup(t);
  await preview();
  node('[data-route=reverse]').onclick();
  await success();
  assert.ok(field('preview').hidden);
  assert.equal(planner.transfer.kind,'edited');
  state.selectedRef=state.data.tasks[0].ref;
  ui.tick();
  assert.ok(!planner.geometry.line && !planner.transfer);
});

test('reselecting two points keeps only an explicit manual binding attempt',async t=>{
  const {read,field,requests,node,success,planner}=setup(t);
  await read();
  field('pick').onclick();
  const context=planner.transfer;
  planner.pick([22.31,113.92]);planner.pick([22.34,114.17]);
  requests.at(-1).reject(new Error('No road'));await Promise.resolve();
  assert.ok(field('preview').hidden);
  node('[data-route=pick]').onclick();
  assert.equal(planner.transfer,context);
  planner.pick([22.315,113.936]);planner.pick([22.30,114.16]);await success();
  assert.equal(field('preview').hidden,false);
  assert.deepEqual(planner.bindingPoints(context).origin,{latitude:22.315,longitude:113.936});
  node('[data-route=reverse]').onclick();await success();
  node('[data-route=pick]').onclick();
  assert.equal(planner.transfer,null);
  planner.pick([22.31,113.92]);planner.pick([22.34,114.17]);await success();
  assert.ok(field('preview').hidden);
});
