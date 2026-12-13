// Checks committed transition evidence in a dedicated local rehearsal.
import assert from 'node:assert/strict';
import {db,world,runtime,bindings} from './runtime.mjs';
import {task} from './fixture.mjs';

try {
  const {actor,graph,model}=await world();
  assert.equal(model.release,process.env.TOC_EXERCISE_RELEASE);
  const {MachineryExecution}=await runtime('machinery-execution');
  const planner=new MachineryExecution(db,bindings.actions);
  const {items}=await planner.replan(model,actor,{changedObjects:[task]});
  const leg=await graph.read(task);
  assert.equal(leg.properties.dispatchState,'acknowledged');
  assert.equal(leg.properties.handoffState,'idle');
  assert(items.some(x=>x.object.type==='RouteImpact'),'Missing dependent route in replan');
  const actions=items.find(x=>x.object.id===task.id).items;
  assert.equal(actions.find(a=>a.action==='ReleaseToDriver').status,'blocked');
  assert.equal(actions.find(a=>a.action==='RequestHandoff').status,'needs_input');
  const {rows}=await db.query(`SELECT e.request_id, t.state, e.message FROM ${db.schema}.task_inbox_events e
    JOIN ${db.schema}.tasks t ON t.id=e.task_id AND t.owner=e.owner
    WHERE t.release=$1 AND t.owner=$2 AND t.conversation_id=$3 AND e.request_id LIKE 'subscription:%'`,
    [model.release,actor.principal.owner,'toc-hk-shuttle-01']);
  assert(rows.length>0,'No committed change events');
  const session=process.env.TOC_MACH_SESSION;
  assert.match(session,/^[0-9a-f-]{36}$/);
  const response=await fetch('http://127.0.0.1:18798/api/sessions/'+session+'/events',{
    redirect:'error',signal:AbortSignal.timeout(5000),
    headers:{Authorization:'Bearer '+process.env.MDN_AGENTS_DEV_ADMIN_TOKEN}});
  assert(response.ok);
  const events=(await response.json()).filter(e=>e.session_id===session &&
    e.payload?.release===model.release && e.event_type==='foundry.machinery_replanned');
  const kinds=new Set();
  for(const row of rows) {
    const wake=JSON.parse(row.message);
    assert.equal(row.state,'completed');
    const matches=events.filter(e=>e.payload.request_id===row.request_id && e.payload.subscription===wake.subscription);
    assert.equal(matches.length,1,'Expected one event per committed wake');
    assert.deepEqual(matches[0].payload.object,wake.object);
    assert.deepEqual(matches[0].payload.commits,wake.commits);
    kinds.add(wake.object.type);
  }
  assert(kinds.has('TransferLeg') && kinds.has('RouteImpact'));
  console.log('Verified',rows.length,'wakes on original session,',items.length,'replanned subjects, revision',leg.revision);
} finally {await db.close();}
