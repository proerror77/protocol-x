// One isolated synthesis schema, no command outbox processing or external model calls.
import {rename,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {automation,bindings,db,engine,interests,metadata,owner,runtime,world} from './runtime.mjs';
import {task} from './fixture.mjs';

const statusFile=process.env.TOC_MACH_STATUS;
assert(statusFile);
const session=process.env.TOC_MACH_SESSION;
assert.equal(process.env.TOC_MACHINERY,'1');
assert.match(session||'',/^[a-f0-9-]{36}$/);
assert(process.env.MDN_AGENTS_DEV_ADMIN_TOKEN);
const {Tasks}=await runtime('tasks');
const {MachineryExecution}=await runtime('machinery-execution');
const {MachineryWatchPlanner}=await runtime('machinery-watch');
const {ChangeSubscriptions}=await runtime('change-subscriptions');
const {ProcessNotifications}=await runtime('process-notifications');
const {MdnAgentsSessionBridge}=await runtime('agents-session-bridge');
const {Worker}=await engine('apps/worker/worker');
const tasks=new Tasks(db,metadata);
const planner=new MachineryWatchPlanner(db,metadata,new MachineryExecution(db,bindings.actions));
const watches=new ChangeSubscriptions(db,tasks,planner,metadata);
const notifications=new ProcessNotifications(db,metadata);
const conversationId='toc-hk-shuttle-01';
const bridge=new MdnAgentsSessionBridge({baseUrl:'http://127.0.0.1:18798',
  authToken:process.env.MDN_AGENTS_DEV_ADMIN_TOKEN,db,sessionMap:{[owner]:{[conversationId]:session}}});
const worker=new Worker(tasks,bridge);
const {model,actor,graph}=await world();
assert.equal(model.release,process.env.TOC_EXERCISE_RELEASE);
assert.equal((await graph.read(task)).properties.sourceSystem,'synthetic');
const watch=(object,principal)=>watches.watchMachinery(principal,model,{
  requestId:'toc-watch-'+(process.env.TOC_LAYER_PIPELINE==='1'?model.release.slice(0,12)+'-':'')+object.id,conversationId,object});
const subscription=await watch(task,actor);
console.log('Subscribed',subscription.id);
for(const [type,to,seconds,name] of [
  ...(process.env.TOC_LAYER_PIPELINE==='1'?[
    ['MapLayerFrameStatusLog','expired',0,'图层已过期，请重新核实数据来源'],
    ['MapLayerFrameStatusLog','unavailable',0,'图层来源不可用，请检查连接'],
    ['MapLayerFrameStatusLog','degraded',0,'图层数据不完整，请检查覆盖范围'],
    ['MapLayerFrameStatusLog','fresh',0,'图层已收到有效观测'],
  ]:[]),
  ['TransferLegHandoffStateLog','requested',0,'交接请求已提交，等待原司机确认停止'],
  ['TransferLegHandoffStateLog','requested',300,'交接等待超过五分钟，请联系原司机'],
  ['TransferLegDispatchStateLog','assigned',900,'分配后十五分钟未接单，请核实'],
  ['RouteImpactReviewStateLog','pending',0,'路线已提交，请审阅'],
]) {
  const existing=await automation.processBindings(actor,model,{type});
  if(!existing.items.some(r=>r.name===name)) await automation.rule(actor,model,{
    name,process:{type,to,...(seconds?{dwellSeconds:seconds}:{})},enabled:true,notify:{message:name}});
}

// One worker owns this schema. A task may contain multiple inbox events.
// Never retire a subscription while any delivery still depends on its authority.
async function deliveryState() {
  const s=db.schema;
  const {rows}=await db.query(`SELECT t.state, count(*)::int AS total
    FROM ${s}.tasks t WHERE t.owner=$1 AND t.release=$2 AND t.conversation_id=$3
    GROUP BY t.state`,[owner,model.release,conversationId]);
  return Object.fromEntries(rows.map(r=>[r.state,r.total]));
}
async function drained(row) {
  const s=db.schema;
  const {rows}=await db.query(`SELECT NOT EXISTS (
    SELECT 1 FROM ${s}.change_commits WHERE owner=$1 AND commit_seq>$2
  ) AND NOT EXISTS (
    SELECT 1 FROM ${s}.task_inbox_events e JOIN ${s}.tasks t ON t.id=e.task_id AND t.owner=e.owner
    WHERE e.owner=$1 AND e.request_id LIKE $3 AND t.state <> 'completed'
  ) AS drained`,[owner,row.position,'subscription:'+row.id+':%']);
  return rows[0].drained;
}
async function reconcile() {
  const {actor,graph,model:active}=await world();
  assert.equal(active.release,model.release);
  const {items}=await graph.query({type:'RouteImpact',where:{transferId:task.id,reviewState:'pending'},
    select:['validUntil','taskRevision'],limit:50,orderBy:[{property:'plannedAt',direction:'desc'}]});
  const leg=await graph.read(task);
  const pending=new Map(items.filter(i=>Date.parse(i.properties.validUntil)>Date.now()
    && i.properties.taskRevision===leg.revision).map(i=>[i.ref.id,i.ref]));
  const current=await watches.list(actor);
  for(const row of current) {
    const obj=row.footprint.machinery?.object;
    if(row.conversationId!==conversationId || obj?.type!=='RouteImpact') continue;
    if(!pending.delete(obj.id) && await drained(row)) await watches.cancel(actor,row.id,true);
  }
  for(const object of pending.values()) await watch(object,actor);
  const status={release:model.release,subscription:subscription.id,session,
    checkedAt:new Date().toISOString(),deliveries:await deliveryState()};
  await writeFile(statusFile+'.tmp',JSON.stringify(status),{mode:0o600});
  await rename(statusFile+'.tmp',statusFile);
}
let stop=false;
process.on('SIGTERM',()=>{stop=true;});
process.on('SIGINT',()=>{stop=true;});
let next=0;
try {
  while(!stop) {
    try {
      for(let i=0;i<8 && await watches.scanOne();i++) {}
      if(Date.now()>=next) {await reconcile();next=Date.now()+3000;}
      await interests.scanCommittedChanges();
      await interests.scanOne();
      for(let i=0;i<6 && await automation.scanOne();i++) {}
      await automation.runOne();
      for(let i=0;i<6 && await notifications.deliverOne();i++) {}
      await worker.runOne();
    } catch(error) {
      console.error('Machinery scan failed',error.name,error.code||'');
      await delay(2500);
    }
    await delay(650);
  }
} finally {await db.close();}
