import test from 'node:test';
import assert from 'node:assert/strict';
import {taskDeliveryLabel, taskSyncLabel, transferContext, validPosition} from '../web/transfer-context.js';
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

const fieldTask={owner:driver.id,status:'assigned',field_response:{dispatched_at:time(-60),received_at:time(-3)},
  progress:[{label:'出发',status:'done'},{label:'到场',status:'current'},{label:'交接',status:'pending'}]};

test('terminal receipt can arrive at the same task version without acknowledging or advancing it',async t=>{
  const {read,ui,field,state,requests}=setup(t);
  const task=state.data.tasks[1];
  Object.assign(task,fieldTask,{field_response:{...fieldTask.field_response,received_at:null}});
  await read();
  assert.equal(field('delivery').textContent,'暂无终端回执');
  state.data.tasks[1]={...task,...fieldTask};
  ui.tick();
  assert.match(field('delivery').textContent,/负责人终端已收.*07:59:57.*香港时间.*未区分指令版本/);
  assert.equal(field('response').textContent,'待接单');
  assert.equal(field('progress').textContent,'已确认 1/3 · 出发');
  for(const received_at of [time(60),time(-61),'invalid','2026-12-13T23:59:59']) {
    state.data.tasks[1].field_response={...fieldTask.field_response,received_at};
    ui.tick();
    assert.equal(field('delivery').textContent,'回执时间未核实');
  }
  assert.equal(requests.length,1);
});

test('a status change clears the old readout before rechecking, never inventing a receipt',async t=>{
  const {read,ui,field,state,requests,dialog}=setup(t);
  const task=Object.assign(state.data.tasks[1],fieldTask);
  await read();
  for(const [status,label] of [['acknowledged','已接单'],['declined','无法响应'],['completed','已完成'],['cancelled','已取消']]) {
    Object.assign(task,{version:task.version+1,status,field_response:undefined});
    const updating=ui.tick();
    assert.ok(dialog.open && field('body').hidden);
    assert.equal(field('delivery').textContent,'');
    assert.equal(field('response').textContent,'');
    requests.at(-1).resolve({...row,opsVersion:task.version,dispatchState:status});
    await updating;
    assert.equal(field('response').textContent,label);
    assert.equal(field('delivery').textContent,'此任务未提供终端回执');
  }
  assert.ok(requests.every(r=>!r.options.method));
});

test('conflict, stale readback and scope changes remove prior dispatch feedback',async t=>{
  const {read,ui,field,state,requests}=setup(t);
  const task=Object.assign(state.data.tasks[1],fieldTask);
  const check=value=>{
    for(const k of ['delivery','response','progress'])assert.equal(field(k).textContent,value);
  };
  await read();
  task.owner='another';
  ui.tick();check('待核实');
  task.owner=driver.id;
  await read({...row,conflict:true},field('refresh'));
  check('待核实');
  await read(row,field('refresh'));
  assert.match(field('delivery').textContent,/终端已收/);
  t.mock.timers.tick(30000);ui.tick();check('');
  await read(row,field('refresh'));
  field('tasks').value='a';
  const changing=field('tasks').onchange();
  check('');
  requests.at(-1).resolve({...row,transferId:'a'});await changing;
  check('待核实');
  state.eventId='other';
  ui.tick();check('');
});

test('late read for an old task version cannot replace more recent human feedback',async t=>{
  const {trigger,ui,field,state,requests}=setup(t);
  const task=Object.assign(state.data.tasks[1],fieldTask);
  const first=trigger.onclick();
  state.data.tasks[1]={...task,status:'acknowledged',version:4};
  const second=ui.tick();
  assert.ok(requests[0].options.signal.aborted);
  requests[1].resolve({...row,dispatchState:'acknowledged',opsVersion:4});
  await second;
  requests[0].resolve(row);await first;
  assert.equal(field('response').textContent,'已接单');
});

test('an initial read overtaken before the next map tick rechecks the new version',async t=>{
  const {trigger,field,state,requests}=setup(t);
  const task=Object.assign(state.data.tasks[1],fieldTask);
  const first=trigger.onclick();
  state.data.tasks[1]={...task,status:'declined',version:4};
  requests[0].resolve(row);
  await Promise.resolve();
  assert.equal(field('delivery').textContent,'');
  assert.equal(requests.length,2);
  requests[1].resolve({...row,dispatchState:'declined',opsVersion:4});
  await first;
  assert.equal(field('response').textContent,'无法响应');
});

test('Ops card reflects same-version terminal receipt without a Foundry projection only for pilot dispatchers',t=>{
  t.mock.timers.enable({apis:['Date'],now:start});
  const state={bootstrap:{mode:'pilot'},role:'dispatcher'};
  const task={...fieldTask,version:1};
  const pending={...task,field_response:{...task.field_response,received_at:null}};
  assert.equal(taskDeliveryLabel(pending,state),'Ops 终端回执 · 暂无终端回执');
  assert.match(taskDeliveryLabel(task,state),/^Ops 终端回执 · 负责人终端已收.*07:59:57.*未区分指令版本$/);
  assert.equal(task.status,'assigned');
  assert.equal(taskDeliveryLabel(task,{...state,role:'staff'}),null);
  assert.equal(taskDeliveryLabel(task,{...state,bootstrap:{mode:'demo'}}),null);
  assert.equal(taskDeliveryLabel({...task,field_response:undefined},state),null);
  assert.equal(taskDeliveryLabel({...task,owner:null},state),null);
  assert.match(taskSyncLabel({...task,field_sync:{state:'pending_projection'}},state),/待投影/);
  assert.match(taskSyncLabel({...task,field_sync:{state:'uncertain_outcome'}},state),/提交结果未知/);
  assert.equal(taskSyncLabel({...task,field_sync:{state:'pending_projection'}},{...state,role:'staff'}),null);
  assert.equal(taskSyncLabel({...task,field_sync:{state:'uncertain_outcome'}},{...state,bootstrap:{mode:'demo'}}),null);
  assert.equal(taskSyncLabel(task,state),null);
});

test('pending Foundry projection stays isolated, preserves Ops terminal receipt, and projects only after checkbox confirmation',async t=>{
  const {read,field,requests,state}=setup(t);
  const task=Object.assign(state.data.tasks[1],fieldTask,{version:3,field_sync:{state:'pending_projection'}});
  const pendingRow={
    ...row,revision:null,driver:null,vehicle:null,position:null,nonPassenger:true,passengers:0,
    canBind:false,conflict:false,syncState:'pending_projection',
    gaps:['Foundry 尚无对应任务投影（待同步），接单/拒单与路线核对均已隔离暂缓'],
    reconciliation:{
      state:'pending_projection',canProject:true,canCommitLocalReceipt:false,canAbortUncommitted:false,
      dispatchReceiptId:'receipt-1',opsTaskId:'b',opsOwner:driver.id,opsVersion:3,opsStatus:'assigned',
      foundryRevision:null,blockers:[],
    },
  };
  await read(pendingRow);
  assert.match(field('sync').textContent,/待同步至 Foundry/);
  assert.match(field('response').textContent,/暂缓确认/);
  assert.match(field('delivery').textContent,/负责人终端已收/);
  assert.equal(field('progress').textContent,'已确认 1/3 · 出发');
  assert.ok(field('focus').disabled && field('route').disabled && field('pick').hidden);
  assert.ok(!field('reconcile').hidden && !field('project').hidden && field('project').disabled);
  await field('project').onclick();
  assert.equal(requests.length,1);
  field('reconcile-confirm').checked=true;field('reconcile-confirm').onchange();
  assert.equal(field('project').disabled,false);
  const projecting=field('project').onclick();
  await field('project').onclick();
  assert.equal(requests.length,2);
  assert.equal(requests[1].url,'/api/events/golf/transfers/b/context/reconcile');
  assert.deepEqual(JSON.parse(requests[1].options.body),{
    mode:'project_field_task',opsVersion:3,confirmed:true,dispatchReceiptId:'receipt-1',
  });
  requests[1].resolve({...row,revision:1,nonPassenger:true,passengers:0,vehicle:null,syncState:'synced',reconciliation:null,gaps:[]});
  await projecting;
  assert.match(field('status').textContent,/已核实并投影至 Foundry/);
  assert.equal(field('sync').textContent,'Ops 与 Foundry 已核对一致');
  assert.equal(field('reconcile').hidden,true);
  assert.equal(task.field_sync,undefined);
});

test('uncertain cross-DB outcome distinguishes unknown response from terminal delivery and supports explicit commit or abort',async t=>{
  const {read,field,requests,state}=setup(t);
  const task=Object.assign(state.data.tasks[1],fieldTask,{version:3,field_sync:{state:'uncertain_outcome'}});
  const uncertainCommit={
    ...row,revision:9,dispatchState:'acknowledged',canBind:false,conflict:true,position:null,
    syncState:'uncertain_outcome',
    gaps:['存在跨库提交结果未知的待对账请求，已隔离待核对原回执'],
    reconciliation:{
      state:'uncertain_outcome',canProject:false,canCommitLocalReceipt:true,canAbortUncommitted:false,
      opsTaskId:'b',opsOwner:driver.id,opsVersion:3,opsStatus:'assigned',foundryRevision:9,blockers:[],
      pendingAction:{idempotencyKey:'req-1',actionType:'acknowledge',actor:driver.id,channel:'rns',
        expectedOpsVersion:3,expectedFoundryRevision:8},
    },
  };
  await read(uncertainCommit);
  assert.match(field('sync').textContent,/跨库结果未知/);
  assert.match(field('response').textContent,/跨库结果未知/);
  assert.match(field('delivery').textContent,/负责人终端已收/);
  assert.equal(field('progress').textContent,'已确认 1/3 · 出发');
  assert.ok(field('focus').disabled && field('route').disabled && field('commit-receipt').disabled);
  field('reconcile-confirm').checked=true;field('reconcile-confirm').onchange();
  const committing=field('commit-receipt').onclick();
  assert.deepEqual(JSON.parse(requests.at(-1).options.body),{
    mode:'commit_local_receipt',opsVersion:3,confirmed:true,idempotencyKey:'req-1',foundryRevision:9,
  });
  requests.at(-1).resolve({...row,opsVersion:4,revision:9,dispatchState:'acknowledged',syncState:'synced',reconciliation:null});
  await committing;
  assert.equal(task.version,4);
  assert.equal(task.status,'acknowledged');
  assert.equal(field('response').textContent,'已接单');
  assert.equal(field('reconcile').hidden,true);

  const uncertainAbort={
    ...row,opsVersion:4,revision:10,dispatchState:'assigned',canBind:false,conflict:false,position:null,
    syncState:'uncertain_outcome',gaps:['存在跨库提交结果未知的待对账请求'],
    reconciliation:{
      state:'uncertain_outcome',canProject:false,canCommitLocalReceipt:false,canAbortUncommitted:true,
      opsTaskId:'b',opsOwner:driver.id,opsVersion:4,opsStatus:'assigned',foundryRevision:10,blockers:[],
      pendingAction:{idempotencyKey:'req-2',actionType:'decline_response',actor:driver.id,channel:'http',
        expectedOpsVersion:4,expectedFoundryRevision:9},
    },
  };
  task.status='assigned';
  await read(uncertainAbort,field('refresh'));
  assert.ok(!field('abort-uncertain').hidden && field('abort-uncertain').disabled);
  field('reconcile-confirm').checked=true;field('reconcile-confirm').onchange();
  const aborting=field('abort-uncertain').onclick();
  assert.deepEqual(JSON.parse(requests.at(-1).options.body),{
    mode:'abort_uncommitted',opsVersion:4,confirmed:true,idempotencyKey:'req-2',foundryRevision:10,
  });
  requests.at(-1).resolve({...row,opsVersion:4,revision:10,dispatchState:'assigned',syncState:'synced',reconciliation:null});
  await aborting;
  assert.equal(task.version,4);
  assert.equal(task.status,'assigned');
  assert.match(field('status').textContent,/解除隔离/);
});

test('in-flight commit_local_receipt survives workspace version tick and expired dialog ignores stale reconcile click',async t=>{
  const {read,ui,field,requests,state,dialog}=setup(t);
  const task=Object.assign(state.data.tasks[1],fieldTask,{version:3,field_sync:{state:'uncertain_outcome'}});
  const uncertainCommit={
    ...row,revision:9,dispatchState:'acknowledged',canBind:false,conflict:true,position:null,
    syncState:'uncertain_outcome',gaps:['存在跨库提交结果未知的待对账请求'],
    reconciliation:{
      state:'uncertain_outcome',canProject:false,canCommitLocalReceipt:true,canAbortUncommitted:false,
      opsTaskId:'b',opsOwner:driver.id,opsVersion:3,opsStatus:'assigned',foundryRevision:9,blockers:[],
      pendingAction:{idempotencyKey:'req-tick',actionType:'acknowledge',actor:driver.id,channel:'http',
        expectedOpsVersion:3,expectedFoundryRevision:8},
    },
  };
  await read(uncertainCommit);
  field('reconcile-confirm').checked=true;field('reconcile-confirm').onchange();
  const committing=field('commit-receipt').onclick();
  // Simulate watchWorkspace refreshing task to v4 before POST /reconcile finishes Foundry readback.
  task.version=4;task.status='acknowledged';
  ui.tick();
  assert.ok(dialog.open && !requests.at(-1).options.signal.aborted);
  requests.at(-1).resolve({...row,opsVersion:4,revision:9,dispatchState:'acknowledged',syncState:'synced',reconciliation:null});
  await committing;
  assert.equal(field('response').textContent,'已接单');

  // Clicking reconcile past 30s expiry without a tick must be ignored (no stale POST).
  await read({...uncertainCommit,opsVersion:4},field('refresh'));
  field('reconcile-confirm').checked=true;field('reconcile-confirm').onchange();
  const beforeCount=requests.length;
  t.mock.timers.tick(31000);
  await field('commit-receipt').onclick();
  assert.equal(requests.length,beforeCount);
});

test('workspace isolation badge without version bump invalidates cached synced context and clears map route',async t=>{
  const {read,ui,field,requests,state,planner,dialog}=setup(t);
  const task=Object.assign(state.data.tasks[1],fieldTask,{version:3});
  delete task.field_sync;
  const syncedRow={...bound,opsVersion:3,syncState:'synced',reconciliation:null};
  await read(syncedRow);
  assert.equal(field('sync').textContent,'Ops 与 Foundry 已核对一致');
  assert.equal(field('route').disabled,false);

  // Workspace refresh flips task to uncertain_outcome WITHOUT bumping task.version.
  task.field_sync={state:'uncertain_outcome',idempotency_key:'req-iso'};
  // Route use must be blocked immediately even before tick().
  field('route').onclick();
  assert.ok(!planner.transfer);
  // tick() invalidates the cached synced row and re-reads /context.
  const beforeTick=requests.length;
  const reloading=ui.tick();
  assert.equal(requests.length,beforeTick+1);
  requests.at(-1).resolve({
    ...syncedRow,syncState:'uncertain_outcome',canBind:false,conflict:false,position:null,
    gaps:['存在跨库提交结果未知的待对账请求'],
    reconciliation:{
      state:'uncertain_outcome',canProject:false,canCommitLocalReceipt:false,canAbortUncommitted:false,
      opsTaskId:'b',opsOwner:driver.id,opsVersion:3,opsStatus:'assigned',foundryRevision:8,
      blockers:['原请求可能仍在远端执行'],
      pendingAction:{idempotencyKey:'req-iso',actionType:'acknowledge',actor:driver.id,channel:'http',
        expectedOpsVersion:3,expectedFoundryRevision:8},
    },
  });
  await reloading;
  assert.match(field('sync').textContent,/跨库结果未知/);
  assert.equal(field('route').disabled,true);

  // When synced route is already plotted on the map (dialog closed) and task becomes uncertain_outcome
  // without version bump, tick() resets planner.transfer immediately.
  delete task.field_sync;
  await read(syncedRow,field('refresh'));
  field('route').onclick();
  assert.equal(dialog.open,false);
  assert.ok(planner.transfer);
  task.field_sync={state:'uncertain_outcome',idempotency_key:'req-iso-2'};
  ui.tick();
  assert.ok(!planner.transfer);
});
