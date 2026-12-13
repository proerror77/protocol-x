import {db, world, interests, automation} from './runtime.mjs';
import {event, ref, task, membership, person, device, tak} from './fixture.mjs';
import assert from 'node:assert/strict';

try {
  const {actor, model, apply, graph} = await world();
  const {rows:[{start}]} = await db.query(`SELECT installed_at AS start FROM ${db.schema}.solution_installations
    WHERE solution_id='project-toc' AND state='installed'`);
  const iso = minutes => new Date(start.getTime()+minutes*60000).toISOString();
  const source = id => ({sourceSystem:'synthetic',sourceId:id,sourceVersion:'1',occurredAt:iso(0),
    recordedAt:iso(0),confirmationState:'unconfirmed'});
  const originSite = ref('Site','hk-airport'), destinationSite = ref('Site','hk-hotel');
  for(const [site,name,kind,latitude,longitude] of [
    [originSite,'香港国际机场','airport',22.3155,113.9362],
    [destinationSite,'尖沙咀酒店','hotel',22.2953,114.1721],
    [ref('Site','hk-hill'),'大帽山','other',22.411,114.124],
  ]) await apply('RegisterSite',{id:site.id,name,kind,latitude,longitude,address:null},site.id);
  await apply('CreateEvent',{id:event.id,title:'香港接驳演练',domain:'golf',status:'active',
    startsAt:iso(0),endsAt:iso(1440),timezone:'Asia/Hong_Kong'},'event-01');
  await apply('RegisterPerson',{id:person.id,name:'演练司机 01',...source(person.id)},'person-01');
  await apply('AssignEventMember',{id:membership.id,event,person,role:'driver',callsign:'HK-01',suspended:false},'member-01');
  for(const [endpoint,client] of [[device(),'protocol_x'],[tak,'atak']]) {
    await apply('BindOperatorEndpoint',{id:endpoint.id,client,membership},'bind-'+client);
  }
  const vehicle = ref('Vehicle','van-01');
  await apply('RegisterVehicle',{id:vehicle.id,callsign:'演练 01',seats:6,readiness:'available',...source(vehicle.id)},'vehicle-01');
  await apply('AllocateVehicleToEvent',{event,vehicle},'allocate-01');
  await apply('CreateTransferLeg',{id:task.id,event,driverMembership:membership,driver:person,
    title:'香港机场 → 尖沙咀 · 三人接驳',passengers:3,pickupAt:iso(60),...source(task.id)},'transfer-01');
  await apply('SetTransferLegSites',{transfer:task,expectedRevision:1,originSite,destinationSite},'sites-01');
  await apply('AssignVehicle',{transfer:task,vehicle,expectedRevision:2,allocations:[
    {allocation:task.id,resource:vehicle,start:iso(60),end:iso(180)}]},'assign-01');
  const saved = await graph.read(task);
  assert.equal(saved.properties.vehicleId,vehicle.id);
  const plan = await interests.start(actor,model,{requestId:'watch-01',object:task,deadline:iso(720),phases:[
    {name:'确认接单',process:'TransferLegDispatchStateLog',complete:['acknowledged'],stop:['declined','cancelled'],
      wait:{maxSilenceSeconds:3600}},
  ]});
  const {rows} = await db.query(`SELECT id FROM ${db.schema}.object_rules WHERE name='接单后核实上车点'`);
  if (!rows.length) {
    const literal = value => ({literal:value});
    const flow = await automation.workflow(actor,model,{name:'接驳检查',steps:[{
      name:'核实上车点',action:'OpenInformationRequirement',input:{
        id:{property:'id'},transfer:{object:true},question:literal('司机是否已到上车点？'),owner:literal('接待席'),
        source:literal('现场签到'),fallback:literal('司机回报'),maxAgeSeconds:literal(300),deadline:literal(iso(240)),
      }}]});
    await automation.rule(actor,model,{name:'接单后核实上车点',workflow:flow.id,
      query:{type:'TransferLeg',where:{dispatchState:'acknowledged',eventId:event.id}},enabled:true});
  }
  console.log(JSON.stringify({task:saved.ref,revision:saved.revision,interest:plan.status}));
} finally { await db.close(); }
