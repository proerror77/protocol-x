// Loopback acceptance adapter. No browser tokens, external transport or production grants.
import {createServer} from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {db, runtime, interests, automation, bindings, world} from './runtime.mjs';
import {device, membership, task, event, receipt, hash} from './fixture.mjs';

const {Objects} = await runtime('objects');
const drill = process.env.TOC_HANDOFF_DRILL === '1';
const client = device();
const expected = Buffer.from('Bearer ' + process.env.TOC_EXERCISE_KEY);
const routes = '/api/field/events/' + event.id;
const fail = (status, message) => { throw Object.assign(new Error(message),{http:status}); };
async function authorized(graph, expectedDriver='driver-01') {
  const endpoint = await graph.read(client);
  const member = await graph.read(membership);
  const leg = await graph.read(task);
  if (endpoint.properties.client !== 'protocol_x' || endpoint.properties.suspended !== false ||
      endpoint.properties.membershipId !== membership.id || member.properties.suspended !== false ||
      member.properties.eventId !== event.id || leg.properties.eventId !== event.id ||
      member.properties.personId !== 'driver-01' || (expectedDriver && leg.properties.driverId !== expectedDriver)) fail(403,'Binding unavailable');
  return leg;
}

async function handle(request) {
  const token = Buffer.from(request.headers.authorization || '');
  if (token.length !== expected.length || !timingSafeEqual(token,expected)) fail(401,'Invalid exercise session');
  const {actor,model,graph,apply} = await world();
  const communication = drill && request.url === routes + '/messages';
  const leg = await authorized(graph,communication ? null : 'driver-01');
  const channel = 'desk-driver-01';
  if (communication && request.method === 'GET') {
    const result = await graph.query({type:'ChannelMessage',where:{eventId:event.id,subjectTransferLegId:task.id,channel},
      select:['body','senderActor','sentAt'],limit:100});
    if(result.cursor) fail(409,'Exercise capacity');
    return {items:result.items.map(item=>item.properties).sort((a,b)=>a.sentAt.localeCompare(b.sentAt))};
  }
  const target = {ontology_id:model.document.id,object_type:task.type,id:task.id};
  if (request.method === 'GET' && request.url === routes + '/inbox') {
    return {tasks:[{ref:target, title:leg.properties.title, version:leg.revision,status:leg.properties.dispatchState,
      ...(drill ? {candidate:leg.properties.pendingDriverId??null} : {})}]};
  }
  if (request.method !== 'POST') fail(404,'Not found');
  let buffer = '';
  for await (const chunk of request) {
    buffer += chunk;
    if (buffer.length > 4096) fail(413,'Large body');
  }
  const body = JSON.parse(buffer);
  if (communication) {
    if(typeof body.body!=='string' || !body.body.trim() || body.body.length>600 ||
      !/^[a-f0-9-]{36}$/.test(body.nonce)) fail(422,'Invalid message');
    const id=hash(JSON.stringify([client.id,body.nonce]));
    const now=new Date().toISOString();
    await apply('PostTransferChannelMessage',{id,event,subjectTransferLeg:task,channel,senderActor:'driver-01',
      body:body.body.trim(),severity:'info',sentAt:now,sourceSystem:'synthetic',sourceId:id,occurredAt:now,recordedAt:now},id);
    return {id};
  }
  if (drill && request.url === routes + '/release') {
    if(body.revision!==leg.revision || !['driver-02','driver-03'].includes(body.candidate) ||
       body.candidate!==leg.properties.pendingDriverId) fail(409,'Review handoff');
    const id=hash(JSON.stringify([client.id,'release',body.revision,body.candidate]));
    await bindings.actions.apply(actor,model,'ReleaseToDriver',{transfer:task,expectedRevision:body.revision,
      previousDriver:{type:'Person',id:'driver-01'},driver:{type:'Person',id:body.candidate},
      driverMembership:{type:'EventMembership',id:event.id+':'+body.candidate}},id,
      async tx=>{
        // The engine calls this hook both before and after applying the edit.
        const checked=await authorized(new Objects(db,model,actor,tx),null);
        const {driverId,dispatchState,pendingDriverId}=checked.properties;
        const before=checked.revision===body.revision && driverId==='driver-01'
          && dispatchState==='acknowledged' && pendingDriverId===body.candidate;
        const after=checked.revision===body.revision+1 && driverId===body.candidate
          && dispatchState==='assigned' && !pendingDriverId;
        if(!before && !after) fail(409,'Review handoff');
      });
    return {id};
  }
  if (request.url === routes + '/received') {
    if (body.task_id !== task.id || body.expected_version !== leg.revision || leg.properties.dispatchState !== 'assigned')
      fail(409,'Task changed');
    const ref = receipt(client,task,leg.revision);
    const prior = await graph.query({type:ref.type,where:{id:ref.id},limit:1});
    if (!prior.items.length) await apply('RecordFieldReceipt',{id:ref.id,endpoint:client,transfer:task,
      taskRevision:leg.revision,receivedAt:new Date().toISOString()},'receive-'+ref.id);
    const stored = await graph.read(ref);
    return {task_id:stored.properties.transferId,version:stored.properties.taskRevision,id:ref.id};
  }
  if (request.url !== '/api/events/' + event.id + '/actions') fail(404,'Not found');
  const version = body.expected_version;
  if (body.action_type !== 'acknowledge' || !Number.isSafeInteger(version) || version < 1 ||
      !Object.entries(target).every(([name,value])=>body.target_ref?.[name] === value) ||
      !/^[a-zA-Z0-9_-]{8,128}$/.test(body.idempotency_key || '')) fail(422,'Invalid exercise action');
  const ref = receipt(client,task,version);
  const delivery = await graph.read(ref);
  if (delivery.properties.status !== 'received' || delivery.properties.endpointId !== client.id ||
      delivery.properties.taskRevision !== version || delivery.properties.transferId !== task.id) fail(409,'Missing receipt');
  const id = hash(JSON.stringify([client.id,task,version,body.idempotency_key]));
  await bindings.actions.apply(actor,model,'AcceptTransfer',{transfer:task,expectedRevision:version},id,
    async tx => { await authorized(new Objects(db,model,actor,tx)); });
  const after = await graph.read(task);
  if (after.revision !== version+1 || after.properties.dispatchState !== 'acknowledged') fail(409,'Review original task');
  return {id,version:after.revision,status:after.properties.dispatchState};
}
const server = createServer(async (req,res)=>{
  res.setHeader('Content-Type','application/json');
  res.setHeader('Cache-Control','no-store');
  try { res.end(JSON.stringify(await handle(req))); }
  catch (error) {
    console.error('Exercise rejection',error.name, error.http || 409);
    res.writeHead(error.http || 409);
    res.end(JSON.stringify({detail:error.http ? error.message : 'Unconfirmed version or receipt'}));
  }
});
server.listen(drill ? 18491 : 18481,'127.0.0.1');
let running = false;
async function pump() {
  if (running) return;
  running = true;
  try {
    await interests.scanCommittedChanges();
    await interests.scanOne();
    await automation.scanOne();
    await automation.runOne();
  } catch(e) { console.error('Exercise worker:',e.message); }
  finally { running = false; }
}
const timer = setInterval(pump,2000);
process.on('SIGTERM',()=>{clearInterval(timer); server.close(()=>db.close());});
