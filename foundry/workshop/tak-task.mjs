// Synthetic transport fixture, never an identity inference from an arbitrary callsign.
import assert from 'node:assert/strict';
import {db,world,engine,runtime,bindings,metadata,identity,installation} from './runtime.mjs';
import {event,task,person,membership,hash,tak,device} from './fixture.mjs';
const {Tasks} = await runtime('tasks');
const {createWorker} = await engine('apps/worker/start');
try {
  const {graph,model}=await world();
  const app = (await graph.read(device())).properties;
  const endpoint = (await graph.read(tak)).properties;
  const member = (await graph.read(membership)).properties;
  assert(!member.suspended && !app.suspended && !endpoint.suspended);
  assert.equal(endpoint.client,'atak');
  assert.equal(app.client,'protocol_x');
  assert.equal(endpoint.membershipId,membership.id);
  assert.equal(app.membershipId,membership.id);
  assert.equal(member.personId,person.id);
  assert.equal(member.eventId,event.id);
  const prior=await graph.read(task);
  assert.equal(prior.properties.driverId,member.personId);
  const {rows:[{at}]}=await db.query(`SELECT installed_at AS at FROM ${db.schema}.solution_installations WHERE state='installed'`);
  const when=at.toISOString();
  const id=hash(JSON.stringify([event.id,tak.id,when]));
  const input={id,event,person,cotUid:'synthetic-tak-01',cotType:'a-f-G-U-C',category:'position',
    latitude:22.3155,longitude:113.9362,callsign:'HK-01',observedAt:when,staleAt:new Date(+at+300000).toISOString(),
    sourceSystem:'synthetic',sourceId:id,sourceVersion:'1',occurredAt:when,recordedAt:when};
  const tasks=new Tasks(db,metadata);
  const submit=()=>tasks.submit(identity,{requestId:'synthetic-tak-'+id,message:'登记演练定位观测'},
    {ontologyId:model.document.id,expectedRelease:model.release,
      actionInvocation:{action:{action:'RecordPersonTakObservation',input}}});
  const submitted=await submit();
  assert.equal((await submit()).id,submitted.id);
  const worker=createWorker(db,metadata,bindings,installation.driver(),{});
  if (submitted.state==='submitted') await worker.runOne('interactive');
  const result=await tasks.get(identity,submitted.id);
  assert.equal(result.state,'completed',result.error || result.state);
  const point=await graph.read({type:'TakObservation',id});
  assert.equal(point.properties.personId,member.personId);
  assert.equal(point.properties.confirmationState,'unconfirmed');
  assert.equal((await graph.read(task)).revision,prior.revision);
  console.log(JSON.stringify({task:submitted.id,observation:id,state:result.state,person:member.personId,transfer:task.id}));
} finally {await db.close();}
