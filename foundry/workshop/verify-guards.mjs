// Negative checks in a disposable, freshly seeded schema, before exercise acceptance.
import assert from 'node:assert/strict';
import {world,db} from './runtime.mjs';
import {task,device,person,ref,membership,event,hash} from './fixture.mjs';

try {
  const {apply,graph}=await world();
  const leg=await graph.read(task);
  assert.equal(leg.properties.dispatchState,'assigned');
  const when=new Date().toISOString();
  const source={sourceSystem:'synthetic',sourceVersion:'1',sourceId:'person-02',occurredAt:when,recordedAt:when,confirmationState:'unconfirmed'};
  const second=ref('Person','driver-02');
  const other=ref('EventMembership',event.id+':driver-02');
  const endpoint=ref('OperatorEndpoint',hash('inactive-exercise-02'));
  await apply('RegisterPerson',{...source,id:second.id,name:'演练司机 02'},'person-negative');
  await apply('AssignEventMember',{id:other.id,event,person:second,role:'driver',callsign:'HK-02',suspended:false},'member-negative');
  await apply('BindOperatorEndpoint',{id:endpoint.id,client:'protocol_x',membership:other},'client-negative');
  const receive=(client, name, version=leg.revision)=>apply('RecordFieldReceipt',{id:hash(name),endpoint:client,transfer:task,
    taskRevision:version,receivedAt:when},name);
  await assert.rejects(receive(endpoint,'wrong-driver'),/unassigned|Stale/);
  await assert.rejects(receive(device(),'stale-revision',leg.revision+1),/unassigned|Stale/);
  const secondary=ref('OperatorEndpoint',hash('revoked-exercise-01'));
  await apply('BindOperatorEndpoint',{id:secondary.id,client:'protocol_x',membership},'bind-revoked');
  await apply('SuspendOperatorEndpoint',{endpoint:secondary,expectedRevision:1},'suspend-revoked');
  await assert.rejects(receive(secondary,'revoked-client'),/unassigned|Stale/);
  assert.equal((await graph.read(task)).revision,leg.revision);
  assert.equal((await graph.read(task)).properties.driverId,person.id);
  assert.equal((await graph.query({type:'FieldReceipt'})).items.length,0);
  console.log('Wrong driver, stale version and suspended endpoint rejected without receipts');
} finally {await db.close();}
