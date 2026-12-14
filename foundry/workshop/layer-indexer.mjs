// Only this local exercise publisher owns map-feed. No live dispatch, external LLM or TAK writes.
import {readFile,writeFile,rename} from 'node:fs/promises';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {world,runtime,db,dir,bindings,metadata} from './runtime.mjs';
import {hash} from './fixture.mjs';

assert.equal(process.env.TOC_LAYER_PIPELINE,'1');
const {InputSnapshots}=await runtime('data-connections');
const {Pipelines}=await runtime('pipelines');
const {Indexing}=await runtime('indexing');
const opts={allowedInputRoots:[dir],snapshotStorageRoot:dir};
const snapshots=new InputSnapshots(db,opts);
const pipelines=new Pipelines(db,opts);
const index=new Indexing(db,metadata);
const file=resolve(dir,'map.csv'), receipt=resolve(dir,'map-receipt.json');
const {rows:[{pipeline}]}=await db.query(`SELECT details#>>'{pipelines,mapLayers,pipelineId}' AS pipeline
  FROM ${db.schema}.solution_installations WHERE state='installed' AND solution_id='project-toc'`);
assert(pipeline);
let last;
try {
  const saved=JSON.parse(await readFile(receipt,'utf8'));
  if(saved.release===process.env.TOC_EXERCISE_RELEASE)last=saved.fileHash;
} catch(error) {if(error.code!=='ENOENT') throw error;}
async function publish() {
  const raw=await readFile(file,'utf8');
  const fileHash=hash(raw);
  if(last===fileHash||raw.trim().split('\n').length===1)return;
  const {actor,model,graph}=await world();
  assert.equal(model.release,process.env.TOC_EXERCISE_RELEASE);
  const observedAt=new Date().toISOString();
  const snapshot=await snapshots.capture(actor,model,{connectionName:'map-feed',observedAt});
  if(fileHash!==hash(await readFile(file,'utf8')))return;
  const build=await pipelines.run(actor,model,{pipelineId:pipeline,inputSnapshots:{raw:snapshot.id},observedAt});
  assert.equal(build.state,'succeeded');
  assert.equal(build.emittedRows,4);
  assert.equal(build.quarantinedRows,0);
  for(let i=0;i<20 && await index.runOne();i++) {}
  const result=await bindings.functions.invoke(model,'ReadMapLayers',{},{
    principal:actor.principal,objects:graph,signal:AbortSignal.timeout(10000)});
  const frames=result.frames.map(({id,revision,digest,status})=>({id,revision,digest,status}));
  assert.equal(frames.length,4);
  for(const frame of frames)assert(raw.includes(frame.digest),'Index publication not confirmed');
  const evidence={release:model.release,runId:build.id,pipeline,snapshot:snapshot.id,
    checkedAt:result.checkedAt,fileHash,frames};
  await writeFile(receipt+'.tmp',JSON.stringify(evidence),{mode:0o600});
  await rename(receipt+'.tmp',receipt);
  console.log('Published',build.id,frames.map(f=>f.id+'='+f.status).join(' '));
  last=fileHash;
}
let stopped=false;
process.on('SIGTERM',()=>{stopped=true;});
try {
  if(process.argv.includes('--once'))await publish();
  else while(!stopped) {
    try {await publish();}
    catch(error){console.error('Layer ingestion failed',error.name,error.code||'');await delay(10000);}
    await delay(2500);
  }
} finally {await db.close();}
