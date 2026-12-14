import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build as buildEta } from '../foundry/traffic/build.mjs';
import { build as buildReviews } from '../foundry/traffic/review-build.mjs';
import { build } from '../foundry/traffic/context-build.mjs';
import { readTransferContext } from '../foundry/traffic/context-model.mjs';

const request={eventId:'hk',transferId:'leg'};
const now=Date.parse('2026-12-12T02:01:00Z');
const stamp=offset=>new Date(now+offset).toISOString();

function graph() {
  const rows={},edges={},reads=[];
  function record(type,id,properties={}) {
    return rows[id]={ref:{type,id},properties:{id,...properties},revision:4};
  }
  function link(id,name,...targets) {
    edges[id+'.'+name]=targets;
  }
  record('Event','hk');
  record('TransferLeg','leg',{eventId:'hk',driverId:'person',vehicleId:'car',passengers:3,
    dispatchState:'assigned',originSiteId:'first',destinationSiteId:'last'});
  record('Person','person',{name:'sensitive'});
  record('EventMembership','member',{eventId:'hk',personId:'person',role:'staff',suspended:false,callsign:'HK-A'});
  record('Vehicle','car',{callsign:'HK-B',seats:4,readiness:'available'});
  record('Site','first',{name:'集合点',latitude:22.32,longitude:113.95});
  record('Site','last',{name:'酒店',latitude:22.30,longitude:114.15});
  record('Site','meeting',{kind:'meeting_point',name:'历史集合点',latitude:22.308,longitude:113.9185});
  record('Site','hotel',{kind:'hotel',name:'历史酒店',latitude:22.2855,longitude:114.1577});
  record('ArrivalPlan','plan',{eventId:'hk',transferLegId:'leg',meetingPointSiteId:'meeting'});
  record('HotelStay','stay',{eventId:'hk',arrivalPlanId:'plan',hotelSiteId:'hotel',guestName:'sensitive'});
  link('hk','transferLegs','leg');
  link('hk','memberships','member');
  link('hk','vehicles','car');
  link('member','person','person');
  link('leg','driver','person');
  link('leg','vehicle','car');
  link('leg','originSite','first');
  link('leg','destinationSite','last');
  link('leg','arrivalPlan','plan');
  link('plan','event','hk');
  link('plan','meetingPointSite','meeting');
  link('plan','hotelStays','stay');
  link('stay','event','hk');
  link('stay','hotelSite','hotel');
  function report(id,props={},subject='vehicle') {
    const target=subject==='vehicle'?'car':'person';
    record('TakObservation',id,{eventId:'hk',category:'position',confirmationState:'confirmed',
      [subject+'Id']:target,sourceSystem:'opentakserver',cotUid:'real-uid',latitude:22.34,longitude:114.21,
      observedAt:stamp(-10000),staleAt:stamp(30000),...props});
    link(id,subject,target);
    (edges['hk.takObservations']??=[]).push(id);
  }
  const objects={async query({type,from,where,select,limit,intervalOverlap}) {
    reads.push({type,select});
    const targets=edges[from.object.id+'.'+from.link]??[];
    const rowsHere=targets.map(k=>rows[k]).filter(r=>r.ref.type===type &&
      Object.entries(where).every(([key,v])=>r.properties[key]===v) &&
      (!intervalOverlap || (Date.parse(r.properties[intervalOverlap.start])<Date.parse(intervalOverlap.until) &&
        Date.parse(r.properties[intervalOverlap.end])>Date.parse(intervalOverlap.from))));
    return {items:rowsHere.slice(0,limit).map(r=>({...r,properties:Object.fromEntries(
      select.map(k=>[k,r.properties[k]]))})),cursor:rowsHere.length>limit?'more':undefined};
  }};
  return {rows,link,report,objects,reads,read:()=>readTransferContext(request,{objects})};
}

test('uses confirmed links and minimal projection, does not promote staff to driver',async()=>{
  const g=graph();
  const result=await g.read();
  assert.equal(result.revision,4);
  assert.equal(result.driver.id,'person');
  assert.equal(result.driver.role,'staff');
  assert.match(result.gaps.join(),/未登记为司机/);
  assert.equal(result.vehicle.id,'car');
  assert.equal(result.meetingName,'历史集合点');
  assert.equal(result.hotelName,'历史酒店');
  assert.equal(result.origin.id,'first');
  assert.equal(result.destination.id,'last');
  assert.equal(result.position,null);
  assert.ok(!JSON.stringify(result).includes('sensitive'));
  assert.ok(g.reads.every(r=>!r.select.some(k=>['guestName','contactPhone','address','roomNumber'].includes(k))));
});

test('rejects foreign tasks, broken links and revisions changing during the read',async()=>{
  const g=graph();
  await assert.rejects(readTransferContext({...request,eventId:'other'},{objects:g.objects}),/未核实/);
  g.rows.leg.properties.eventId='other';
  await assert.rejects(g.read(),/未核实/);
  const h=graph();
  const query=h.objects.query;
  h.objects.query=async args=>{
    const r=await query(args);
    if(args.type==='TransferLeg')h.rows.leg.revision++;
    return r;
  };
  await assert.rejects(h.read(),/期间已变化/);
  const broken=graph();
  broken.link('hk','vehicles');
  broken.link('member','person');
  broken.link('leg','originSite','last');
  broken.link('plan','event');
  const record=await broken.read();
  for (const k of ['vehicle','driver','origin','meetingName','hotelName'])assert.equal(record[k],null);
});

test('requires a unique in-event membership and surfaces seating, readiness and suspension gaps',async()=>{
  const g=graph();
  g.rows.car.properties.seats=2;
  g.rows.car.properties.readiness='maintenance';
  g.rows.member.properties.suspended=true;
  const row=await g.read();
  assert.ok(row.driver.suspended);
  for(const s of ['座位不足','不可用','停用'])assert.ok(row.gaps.join().includes(s));
  g.link('hk','memberships','member','member');
  g.link('plan','hotelStays','stay','stay');
  const ambiguous=await g.read();
  assert.equal(ambiguous.driver,null);
  assert.equal(ambiguous.hotelName,null);
  g.rows.plan.properties.eventId='different';
  assert.equal((await g.read()).meetingName,null);
});

test('never derives coordinates from arrival labels, missing endpoints or placeholder sites',async()=>{
  const g=graph();
  delete g.rows.leg.properties.originSiteId;
  delete g.rows.leg.properties.destinationSiteId;
  const row=await g.read();
  assert.equal(row.origin,null);
  assert.equal(row.destination,null);
  assert.equal(row.meetingName,'历史集合点');
  assert.equal(row.hotelName,'历史酒店');
  Object.assign(g.rows.leg.properties,{originSiteId:'meeting',destinationSiteId:'hotel'});
  g.link('leg','originSite','meeting');
  g.link('leg','destinationSite','hotel');
  assert.equal((await g.read()).origin,null);
  assert.equal((await g.read()).destination,null);
  g.rows['toc-manual-1']={...g.rows.meeting,ref:{type:'Site',id:'toc-manual-1'},
    properties:{...g.rows.meeting.properties,id:'toc-manual-1'}};
  g.link('leg','originSite','toc-manual-1');
  g.rows.leg.properties.originSiteId='toc-manual-1';
  assert.equal((await g.read()).origin.id,'toc-manual-1');
  g.rows['toc-manual-1'].properties.latitude=0;
  assert.equal((await g.read()).origin,null);
});

test('uses only a confirmed, unique, fresh observation and prefers the vehicle',async t=>{
  t.mock.method(Date,'now',()=>now);
  const g=graph();
  g.report('p',{},'person');
  assert.equal((await g.read()).position.subject,'person');
  g.report('v');
  assert.equal((await g.read()).position.subject,'vehicle');
  g.report('v2',{latitude:22.4});
  assert.equal((await g.read()).position,null);
  for(const bad of [{eventId:'elsewhere'},{staleAt:stamp(0)},{observedAt:stamp(1)},
    {confirmationState:'unconfirmed'},{sourceSystem:'synthetic'},{cotUid:'demo-1'},
    {category:'geochat'},{vehicleId:'wrong'},{latitude:42},{personId:'person'}]) {
    const h=graph();
    h.report('v',bad);
    assert.equal((await h.read()).position,null,JSON.stringify(bad));
  }
  const h=graph();
  h.report('v');
  h.link('v','vehicle');
  assert.equal((await h.read()).position,null);
  const suspended=graph();
  suspended.rows.member.properties.suspended=true;
  suspended.report('p',{},'person');
  assert.equal((await suspended.read()).position,null);
});

test('filters expired history before the page limit and rejects incomplete live results',async t=>{
  t.mock.method(Date,'now',()=>now);
  const g=graph();
  for(let i=0;i<105;i++)g.report('stale-'+i,{staleAt:stamp(-1)});
  g.report('current');
  assert.equal((await g.read()).position.subject,'vehicle');
  for(let i=0;i<100;i++)g.report('more-'+i);
  const incomplete=await g.read();
  assert.equal(incomplete.position,null);
  assert.match(incomplete.gaps.join(),/定位观测不完整/);
});

test('reserved Hong Kong replay identities do not qualify as live positions',async t=>{
  t.mock.method(Date,'now',()=>now);
  for(const cotUid of ['golf-hk-car-02','golf-hk-car-03','golf-hk-car-05','golf-hk-staff-a','golf-hk-staff-b']) {
    const g=graph();
    g.report('v',{cotUid},cotUid.includes('car')?'vehicle':'person');
    assert.equal((await g.read()).position,null,cotUid);
  }
});

test('builder preserves all prior bindings and fails closed for changed baseline bytes',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'toc-transfer-context-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const source=fileURLToPath(new URL('../foundry/',import.meta.url));
  const eta=join(dir,'eta'),review=join(dir,'review'),out=join(dir,'out');
  await buildEta(source,eta);
  await buildReviews(eta,review);
  const pkg=async root=>JSON.parse(await readFile(join(root,'toc-ontology.package.json'),'utf8'));
  const original=await pkg(review);
  assert.equal((await build(review,out)).version,'3.4.3');
  const next=await pkg(out);
  const added=next.document.functionTypes.pop();
  assert.equal(added.apiName,'ReadTransferContext');
  next.document.version=original.document.version;
  assert.deepEqual(next.document,original.document);
  const module=await import(pathToFileURL(join(out,'implementation.mjs')).href);
  const {handlers}=await module.register({});
  const record=await handlers.get(added.apiName)(request,{objects:graph().objects});
  assert.equal(record.vehicle.id,'car');
  await assert.rejects(build(out,join(dir,'again')),/already installed/);
  await writeFile(join(review,'implementation.mjs'),'tampered');
  await assert.rejects(build(review,join(dir,'tampered')),/digest mismatch/);
});
