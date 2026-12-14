import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { build as eta } from '../foundry/traffic/build.mjs';
import { build as reviews } from '../foundry/traffic/review-build.mjs';
import { build as context } from '../foundry/traffic/context-build.mjs';
import { build, wrapReadContext } from '../foundry/traffic/reconcile-build.mjs';
import { projectFor } from '../foundry/traffic/reconcile-project.mjs';

const ride = {eventId:'sample',id:'ride',driverId:'member',vehicleId:'car',
  opsVersion:3,revision:2,state:'acknowledged',fieldResponse:false,passengers:2,receiptHash:'a'.repeat(64)};
const work = {...ride,id:'work',vehicleId:null,opsVersion:2,revision:1,state:'declined',
  fieldResponse:true,passengers:0,receiptHash:'b'.repeat(64)};
const ref = row => ({type:'TransferLeg',id:row.id});
const properties = row => ({id:row.id,eventId:row.eventId,driverId:row.driverId,
  ...(row.vehicleId ? {vehicleId:row.vehicleId} : {}), sourceId:row.id,
  sourceSystem:'golf_ops',sourceVersion:'v'+row.opsVersion,confirmationState:'confirmed',
  dispatchState:'assigned',passengers:Math.max(1,row.passengers),title:'Untouched'});
const project = projectFor([ride,work]);

test('only the verified state and reported headcount change; replay is idempotent',()=>{
  for (const row of [ride,work]) {
    const before = Object.freeze(properties(row));
    const after = project(ref(row),before);
    assert.deepEqual(after,{...before,dispatchState:row.state,
      ...(row.fieldResponse ? {nonPassenger:true,reportedPassengers:0} : {})});
    assert.deepEqual(project(ref(row),after),after);
    assert.equal(before.dispatchState,'assigned');
  }
});

test('wrong task, source, version, actor, vehicle, state or incomplete layer cannot be projected',()=>{
  const source = properties(ride);
  const leg = ref(ride);
  for (const patch of [{id:'other'},{type:'Event'},{revision:3}])
    assert.deepEqual(project({...leg,...patch},source),source);
  for (const patch of [{sourceId:'other'}, {eventId:'another'}, {sourceSystem:'other'},
    {sourceVersion:'v2'}, {driverId:'alias'}, {vehicleId:'other'}, {confirmationState:'unconfirmed'},
    {dispatchState:'completed'}, {passengers:1}, {reportedPassengers:0}, {nonPassenger:true}]) {
    const input={...source,...patch};
    assert.deepEqual(project(leg,input),input);
  }
  for (const name of Object.keys(source).filter(k=>k!=='title')) {
    const partial={...source};
    delete partial[name];
    assert.deepEqual(project(leg,partial),partial);
  }
  const assigned={...properties(work),vehicleId:'car'};
  assert.deepEqual(project(ref(work),assigned),assigned);
});

test('manifest rejects incomplete, ambiguous or incompatible authorization',()=>{
  for (const patch of [{receiptHash:''},{receiptHash:'x'.repeat(64)}, {opsVersion:0},
    {revision:-1},{driverId:''},{state:'completed'}, {passengers:0},{fieldResponse:true}])
    assert.throws(()=>projectFor([{...ride,...patch}]));
  for (const patch of [{vehicleId:'car'},{passengers:1},{state:'acknowledged'}])
    assert.throws(()=>projectFor([{...work,...patch}]));
  assert.throws(()=>projectFor([ride,ride]),/Duplicate/);
  assert.deepEqual(projectFor([])(ref(work),properties(work)),properties(work));
});

test('context requires explicit paired flags, matching subject, event and revision',async()=>{
  const input={eventId:work.eventId,transferId:work.id};
  const original={...input,revision:1,passengers:1};
  const read=wrapReadContext(async()=>original);
  const leg={ref:ref(work),revision:1,properties:properties(work)};
  const call=()=>read(input,{objects:{read:async r=>{assert.deepEqual(r,ref(work));return leg;}}});
  for (const patch of [{},{reportedPassengers:0},{nonPassenger:true},{nonPassenger:true,reportedPassengers:1}]) {
    leg.properties={...properties(work),...patch};
    assert.deepEqual(await call(),{...original,nonPassenger:false});
  }
  leg.properties=project(ref(work),properties(work));
  assert.deepEqual(await call(),{...original,passengers:0,nonPassenger:true});
  leg.revision++;
  await assert.rejects(call,/changed/);
  leg.revision--;
  leg.properties.eventId='wrong';
  await assert.rejects(call,/changed/);
  leg.properties.eventId=work.eventId;
  leg.ref={type:'TransferLeg',id:'wrong'};
  await assert.rejects(call,/changed/);
});

test('additive build preserves every other contract and verifies the source',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'reconcile-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=fileURLToPath(new URL('../foundry/',import.meta.url));
  const a=join(dir,'eta'), b=join(dir,'reviews'), c=join(dir,'context'), d=join(dir,'next');
  await eta(root,a);
  await reviews(a,b);
  await context(b,c);
  const pkg=async path=>JSON.parse(await readFile(join(path,'toc-ontology.package.json'),'utf8'));
  const prev=await pkg(c);
  const result=await build(c,d);
  assert.equal(result.version,'3.4.4');
  const next=await pkg(d);
  assert.equal(next.digest,result.definitionDigest);
  const leg=next.document.objectTypes.find(t=>t.apiName==='TransferLeg');
  assert.equal(leg.properties.passengers.schema.minimum,1);
  for (const name of ['nonPassenger','reportedPassengers']) {
    assert.equal(leg.properties[name].required,false);
    delete leg.properties[name];
  }
  const fn=next.document.functionTypes.find(t=>t.apiName==='ReadTransferContext');
  assert.equal(fn.returns.properties.passengers.minimum,0);
  assert.equal(fn.returns.required.pop(),'nonPassenger');
  delete fn.returns.properties.nonPassenger;
  fn.returns.properties.passengers.minimum=1;
  next.document.version=prev.document.version;
  assert.deepEqual(next.document,prev.document);
  const {register}=await import(pathToFileURL(join(d,'implementation.mjs')).href);
  const {handlers}=await register({});
  const record={properties:project(ref(work),properties(work)),revision:1,ref:ref(work)};
  const objects={read:async()=>record,query:async q=>({items:q.type==='TransferLeg'?[record]:[]})};
  const read=await handlers.get('ReadTransferContext')({eventId:work.eventId,transferId:work.id},{objects});
  assert.equal(read.passengers,0);
  assert.equal(read.nonPassenger,true);
  await assert.rejects(build(d,join(dir,'repeat')),/Unsupported baseline/);
  await writeFile(join(c,'implementation.mjs'),'tampered');
  await assert.rejects(build(c,join(dir,'altered')),/digest mismatch/);
});
