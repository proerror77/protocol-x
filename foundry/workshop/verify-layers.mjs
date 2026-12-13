import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {runtime,db,dir,metadata,world,bindings,automation} from './runtime.mjs';
import {keys} from './layer-model.mjs';
import {task} from './fixture.mjs';

try {
  assert.equal(process.env.TOC_LAYER_PIPELINE,'1');
  const {Pipelines}=await runtime('pipelines');
  const {ProcessNotifications}=await runtime('process-notifications');
  const {actor,model,graph}=await world();
  const receipt=JSON.parse(await readFile(resolve(dir,'map-receipt.json'),'utf8'));
  assert.equal(model.release,process.env.TOC_EXERCISE_RELEASE);
  assert.equal(receipt.release,model.release);
  const pipeline=new Pipelines(db,{allowedInputRoots:[dir],snapshotStorageRoot:dir});
  const build=await pipeline.getBuild(actor,model,receipt.runId);
  assert.equal(build.pipelineId,receipt.pipeline);
  assert.equal(build.state,'succeeded');
  assert.deepEqual(build.inputSnapshotIds,[receipt.snapshot]);
  assert.equal(build.inputRows,4);
  assert.equal(build.expectationReport.length,7);
  assert.equal(build.emittedRows,4);
  assert.equal(build.quarantinedRows,0);
  assert(build.indexTxIds.length);
  const result=await bindings.functions.invoke(model,'ReadMapLayers',{},{
    principal:actor.principal,objects:graph,signal:AbortSignal.timeout(10000)});
  const statuses={};
  for(const id of keys) {
    const frame=result.frames.find(f=>f.id===id);
    const ref=receipt.frames.find(f=>f.id===id);
    assert.equal(frame.digest,ref.digest);
    assert.equal(frame.revision,ref.revision);
    if(!['fresh','degraded'].includes(frame.status))assert.equal(frame.data,null);
    statuses[id]=frame.status;
  }
  const type='MapLayerFrameStatusLog';
  const rules=await automation.processBindings(actor,model,{type});
  assert.equal(rules.items.filter(r=>r.enabled&&!r.error).length,4);
  const changes=await graph.query({type,limit:50});
  assert(changes.items.length>=4);
  const notices=await new ProcessNotifications(db,metadata).list(actor,{limit:50});
  const delivered=notices.items.filter(n=>n.object.type==='MapLayerFrame');
  const leg=await graph.read(task);
  console.log(JSON.stringify({release:model.release,runId:build.id,sourceRows:build.inputRows,
    checks:build.expectationReport.length,indexed:build.emittedRows,quarantined:build.quarantinedRows,
    statuses,processTransitions:changes.items.length,rules:rules.items.length,
    notifications:delivered.length,taskRevision:leg.revision}));
} finally {await db.close();}
