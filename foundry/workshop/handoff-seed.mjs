import {world,db} from './runtime.mjs';
import {event,task,receipt,ref,binding} from './fixture.mjs';
import assert from 'node:assert/strict';

try {
  const {graph,apply,model}=await world();
  assert(model.document.actionTypes.some(a=>a.apiName==='RequestHandoff'));
  const leg=await graph.read(task);
  const at=leg.properties.occurredAt;
  const endpoint=binding('protocol_x','browser-01');
  await apply('BindOperatorEndpoint',{id:endpoint.id,client:'protocol_x',
    membership:ref('EventMembership',event.id+':driver-01')},'bind-browser-01');
  for(const id of ['02','03']) {
    const person=ref('Person','driver-'+id);
    const membership=ref('EventMembership',event.id+':'+person.id);
    await apply('RegisterPerson',{id:person.id,name:'演练司机 '+id,sourceSystem:'synthetic',
      sourceId:person.id,sourceVersion:'1',occurredAt:at,recordedAt:at,confirmationState:'unconfirmed'},'person-'+id);
    await apply('AssignEventMember',{id:membership.id,event,person,role:'driver',callsign:'HK-'+id,
      suspended:false},'member-'+id);
    const endpoint=binding('protocol_x','browser-'+id);
    await apply('BindOperatorEndpoint',{id:endpoint.id,client:'protocol_x',membership},'bind-'+id);
  }
  assert(leg.revision>=3);
  const id=receipt(endpoint,task,3).id;
  if (leg.revision === 3) await apply('RecordFieldReceipt',{id,endpoint,transfer:task,taskRevision:3,receivedAt:at},'receive-'+id);
  if (leg.revision === 3) await apply('AcceptTransfer',{transfer:task,expectedRevision:3},'accept-first');
  console.log((await graph.read(task)).properties.dispatchState);
} finally {await db.close();}
