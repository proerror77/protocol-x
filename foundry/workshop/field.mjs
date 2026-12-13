// Loopback acceptance adapter. No browser tokens, external transport or production grants.
import {createServer} from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {db, runtime, interests, automation, bindings, world} from './runtime.mjs';
import {device, membership, task, event, receipt, hash} from './fixture.mjs';

const {Objects} = await runtime('objects');
const client = device();
const expected = Buffer.from('Bearer ' + process.env.TOC_EXERCISE_KEY);
const routes = '/api/field/events/' + event.id;
const fail = (status, message) => { throw Object.assign(new Error(message),{http:status}); };
async function authorized(graph) {
  const endpoint = await graph.read(client);
  const member = await graph.read(membership);
  const leg = await graph.read(task);
  if (endpoint.properties.client !== 'protocol_x' || endpoint.properties.suspended !== false ||
      endpoint.properties.membershipId !== membership.id || member.properties.suspended !== false ||
      member.properties.eventId !== event.id || leg.properties.eventId !== event.id ||
      leg.properties.driverId !== member.properties.personId) fail(403,'Binding unavailable');
  return leg;
}

async function handle(request) {
  const token = Buffer.from(request.headers.authorization || '');
  if (token.length !== expected.length || !timingSafeEqual(token,expected)) fail(401,'Invalid exercise session');
  const {actor,model,graph,apply} = await world();
  const leg = await authorized(graph);
  const target = {ontology_id:model.document.id,object_type:task.type,id:task.id};
  if (request.method === 'GET' && request.url === routes + '/inbox') {
    return {tasks:[{ref:target, title:leg.properties.title, version:leg.revision,status:leg.properties.dispatchState}]};
  }
  if (request.method !== 'POST') fail(404,'Not found');
  let buffer = '';
  for await (const chunk of request) {
    buffer += chunk;
    if (buffer.length > 4096) fail(413,'Large body');
  }
  const body = JSON.parse(buffer);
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
server.listen(18481,'127.0.0.1');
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
