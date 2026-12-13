import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {db,dir,runtime,world} from './runtime.mjs';
import {task,device,tak,membership,person,receipt} from './fixture.mjs';

try {
  const {actor,model,graph}=await world();
  const {installedSolutionViews}=await runtime('solution-views');
  const {items}=await installedSolutionViews(db,actor,model);
  const app=items.find(item=>item.solution==='project-toc');
  const pkg=JSON.parse(await readFile(resolve(dir,'solution.json'),'utf8'));
  const sql=async (statement,args=[]) => (await db.query(statement.replaceAll('$SCHEMA',db.schema),args)).rows;
  const [installed]=await sql("SELECT * FROM $SCHEMA.solution_installations WHERE id=$1 AND state='installed'",[app.id]);
  assert.equal(installed.package_digest,pkg.packageDigest);
  assert.equal(installed.ontology_release,model.release);
  assert.deepEqual(app.views.map(v=>v.id),pkg.views.map(v=>v.id));
  const leg=await graph.read(task);
  assert.equal(leg.properties.driverId,person.id);
  assert.equal(leg.properties.dispatchState,'acknowledged');
  const endpoints=await graph.follow(membership,'endpoints');
  assert.deepEqual(endpoints.map(e=>e.ref.id).sort(),[device().id,tak.id].sort());
  const delivered=await graph.read(receipt(device(),task,3));
  assert.equal(delivered.properties.taskRevision,3);
  assert.equal(delivered.properties.transferId,task.id);
  const [ack]=await sql("SELECT count(*)::int n FROM $SCHEMA.actions WHERE action='AcceptTransfer'");
  assert.equal(ack.n,1);
  const [interest]=await sql("SELECT state,last_state FROM $SCHEMA.observation_interests WHERE request_id='watch-01'");
  assert.deepEqual(interest,{state:'completed',last_state:'acknowledged'});
  const [workflow]=await sql('SELECT state FROM $SCHEMA.workflow_runs');
  assert.equal(workflow.state,'completed');
  const check=await graph.read({type:'InformationRequirement',id:task.id});
  assert.equal(check.properties.transferId,task.id);
  const [reservation]=await sql("SELECT state,occupied_at @> $1::timestamptz covered FROM $SCHEMA.resource_reservations WHERE allocation=$2",
    [leg.properties.pickupAt,task.id]);
  assert.equal(reservation.state,'committed');
  assert(reservation.covered);
  const [actionTask]=await sql("SELECT state FROM $SCHEMA.tasks WHERE request_id LIKE 'synthetic-tak-%'");
  assert.equal(actionTask.state,'completed');
  const [decision]=await graph.follow(task,'decisions');
  const [observation]=await graph.follow(decision.ref,'observation');
  assert.equal(observation.properties.decisionId,decision.ref.id);
  assert.equal(observation.properties.evidence,'synthetic');
  assert.equal(decision.properties.state,'verified');
  assert.equal(decision.properties.outcome.actualMetrics.deltaMinutes,7);
  const effects=await sql('SELECT handler,state,count(*)::int n FROM $SCHEMA.action_effects GROUP BY handler,state');
  assert(effects.length && effects.every(e=>e.state==='pending'));
  const health=await (await fetch('http://127.0.0.1:18480/health')).json();
  assert.equal(health.ontologyRelease,model.release);
  const inbox='http://127.0.0.1:18481/api/field/events/hk-exercise/inbox';
  assert.equal((await fetch(inbox)).status,401);
  const field=await (await fetch(inbox,{headers:{authorization:'Bearer '+process.env.TOC_EXERCISE_KEY}})).json();
  assert.equal(field.tasks[0].version,leg.revision);
  assert.equal(field.tasks[0].ref.id,task.id);
  console.log(JSON.stringify({installation:app.id,views:app.views.length,packageDigest:installed.package_digest,
    release:model.release,transfer:task.id,revision:leg.revision,accepts:ack.n,interest,workflow,reservation,
    deviceReceipt:delivered.properties.status,task:actionTask.state,decision:decision.properties.state,
    metrics:decision.properties.outcome.actualMetrics,effects},null,2));
} finally { await db.close(); }
