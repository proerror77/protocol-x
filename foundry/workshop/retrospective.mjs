// A bounded, synthetic Scenario + independent CSV pipeline retrospective.
import {resolve} from 'node:path';
import {writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {runtime,dir,db,metadata,bindings,world,Access,access} from './runtime.mjs';
import {task,ref} from './fixture.mjs';

const {Scenarios} = await runtime('scenarios');
const {DecisionLoopEngine} = await runtime('decision-loop');
const {Indexing} = await runtime('indexing');
const {InputSnapshots} = await runtime('data-connections');
const {Pipelines} = await runtime('pipelines');
const options = {allowedInputRoots:[dir],snapshotStorageRoot:dir};
try {
  const {graph,actor,model,apply} = await world();
  const scenarios = new Scenarios(db,bindings.scenarioDecisions);
  const original = await graph.read(task);
  assert.equal(original.properties.dispatchState,'acknowledged');
  const reviewer = await Access.load(db,{owner:'exercise-reviewer',scopes:['ontology:read','ontology:write']});
  async function propose(key) {
    const current = await graph.read(task);
    const draft = await scenarios.create(await access(),model,{name:'模拟到港时间变化',requestId:key});
    const overlay = await scenarios.view(await access(),model,draft.id);
    const pickupAt = new Date(Date.parse(current.properties.pickupAt)+600000).toISOString();
    await bindings.actions.apply(await access(),overlay,'ReschedulePickup',
      {transfer:task,expectedRevision:current.revision,pickupAt},key+'-edit');
    const info = await scenarios.inspect(await access(),model,draft.id);
    await apply('SubmitScenarioReviewForMerge',{id:draft.id,revision:info.revision,
      reviewers:[reviewer.principal.owner],merge:{action:'ApplyDispatchScenario',
        input:{scenario:draft.id,expectedRevision:info.revision+1}}},key+'-submit');
    const review = await scenarios.inspectReview(reviewer,model,draft.id);
    assert.equal((await graph.read(task)).revision,current.revision);
    return {review,pickupAt};
  }
  let [decision] = await graph.follow(task,'decisions');
  if (!decision) {
    const {review,pickupAt}=await propose('timing-first');
    await assert.rejects(bindings.actions.apply(reviewer,model,'ApproveAndMergeScenarioReview',
      {id:review.id,revision:review.revision,snapshot:'0'.repeat(64)},'reject-stale'));
    assert.equal((await graph.read(task)).revision,original.revision);
    await bindings.actions.apply(reviewer,model,'ApproveAndMergeScenarioReview',{
      id:review.id,revision:review.revision,snapshot:review.snapshot,
      decision:{reason:'合成航班延误，顺延接驳',alternative:'按原时间出发',rejectedBecause:'增加现场等待',
        expectedMetrics:{expectedMinutes:31}},
    },'approve-timing');
    assert.equal(Date.parse((await graph.read(task)).properties.pickupAt),Date.parse(pickupAt));
    [decision]=await graph.follow(task,'decisions');
  }
  assert(decision);
  const observation=ref('TransferOutcome','outcome-01');
  const loop = new DecisionLoopEngine(db,bindings.functions);
  if (decision.properties.state !== 'verified') {
    const {rows:[{pipeline}]}=await db.query(`SELECT details#>>'{pipelines,outcomes,pipelineId}' AS pipeline
      FROM ${db.schema}.solution_installations WHERE state='installed'`);
    const when = new Date().toISOString();
    await writeFile(resolve(dir,'outcomes.csv'),'id,decisionId,observedAt,evidence,actualMinutes\n'+
      [observation.id,decision.ref.id,when,'synthetic',38].join(',')+'\n');
    const snapshot=await new InputSnapshots(db,options).capture(actor,model,{connectionName:'exercise-feed',observedAt:when});
    await new Pipelines(db,options).run(actor,model,{pipelineId:pipeline,inputSnapshots:{raw:snapshot.id},observedAt:when});
    const indexer = new Indexing(db,metadata);
    for (let i=0; i<8 && await indexer.runOne(); ++i) {}
    const point=await graph.read(observation);
    assert.equal(point.properties.decisionId,decision.ref.id);
    const ready = await loop.markReadyForReview(actor,model,{decision:decision.ref,revision:decision.revision,observation});
    decision = await loop.confirmOutcome(actor,model,{decision:decision.ref,revision:ready.revision,observation,
      assessment:'refuted',lesson:'模拟耗时高出七分钟，复核缓冲时间',appliesWhen:'本次合成机场接驳场景'});
  }
  assert.equal(decision.properties.outcome.actualMetrics.deltaMinutes,7);
  const {review} = await propose('timing-recall-'+crypto.randomUUID());
  assert.equal(review.decisionMemory.prior[0].decision.id,decision.ref.id);
  await scenarios.discard(await access(),model,review.id,review.revision);
  console.log(JSON.stringify({decision:decision.ref.id,status:decision.properties.state,
    observed:decision.properties.outcome.actualMetrics,recall:review.decisionMemory.prior.length}));
} finally {await db.close();}
