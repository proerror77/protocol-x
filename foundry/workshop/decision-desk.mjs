// Short-lived local adapter. The API chooses one operation, never arbitrary engine calls.
import assert from 'node:assert/strict';
import {readFile,writeFile,rename} from 'node:fs/promises';
import {resolve} from 'node:path';
import {world,runtime,dir,db,bindings,metadata,Access,access} from './runtime.mjs';
import {task,ref,hash,event} from './fixture.mjs';

const {Scenarios}=await runtime('scenarios');
const {DecisionLoopEngine}=await runtime('decision-loop');
const scenarios=new Scenarios(db,bindings.scenarioDecisions);
const loop=new DecisionLoopEngine(db,bindings.functions);
const check=(ok,message)=>{if(!ok)throw Object.assign(Error(message),{publicMessage:message});};
const iso=ms=>new Date(ms).toISOString();
const minutes=n=>n*60000;
const role='exercise-reviewer';
const reviewer=()=>Access.load(db,{owner:role,scopes:['ontology:read','ontology:write']});

async function route(w,revision,departures) {
  if(process.env.TOC_LAYER_PIPELINE==='1') {
    const assessment=await bindings.functions.invoke(w.model,'AssessShuttleExposure',{transfer:task,revision,departures},
      {principal:w.actor.principal,objects:w.graph,signal:AbortSignal.timeout(8000)});
    return {...assessment,digest:assessment.routeDigest};
  }
  const result=await bindings.functions.invoke(w.model,'PlanShuttleRoute',{transfer:task,revision},
    {principal:w.actor.principal,objects:w.graph,signal:AbortSignal.timeout(6000)});
  return result.routes[0];
}
function active(leg,revision) {
  const p=leg.properties;
  check(p.eventId===event.id && p.sourceSystem==='synthetic' && leg.revision===revision &&
    p.dispatchState==='acknowledged' && !p.pendingDriverId,'任务版本、接单或交接状态已变化，请重新分析');
}
async function contextFor(w,revision,road) {
  const prior=await w.graph.follow(task,'decisions');
  const history=prior.filter(d=>d.properties.state==='verified' && Number.isFinite(d.properties.outcome?.actualMetrics?.deltaMinutes));
  const margin=Math.max(0,...history.map(d=>d.properties.outcome.actualMetrics.deltaMinutes));
  const requirements=await w.graph.query({type:'InformationRequirement',where:{transferId:task.id},limit:50});
  const questions=requirements.items.filter(x=>x.properties.status!=='satisfied').map(x=>x.properties.question);
  check(!requirements.cursor,'信息需求超过单页容量，请人工复核');
  check(!prior.some(d=>d.properties.state==='pending_observation' &&
    d.properties.judgment?.expectedMetrics?.taskRevision===revision),'已有待回报决策，请先核实');
  const evidence=[...requirements.items,...prior].map(x=>[x.ref.type,x.ref.id,x.revision]);
  if(road.evidence) {
    for(const row of road.evidence) {
      evidence.push(['MapLayerFrame',row.id,row.revision,row.status,row.digest]);
      const name={weather:'天气实测',nowcast:'降雨预报',tak:'人员位置'}[row.id];
      if(row.status!=='fresh') questions.push(name+'缺少有效数据，需核实');
      else if(row.synthetic==='yes') questions.push(name+'为合成演练，不能证明现场情况');
    }
  }
  const fingerprint=hash(JSON.stringify(evidence.sort()));
  return {margin,history,questions,fingerprint};
}

async function prepare(w,input,leg) {
  const {readyIn,deadlineIn,buffer,nonce}=input;
  active(leg,input.revision);
  const now=Date.now();
  const departures=[0,buffer].map(extra=>iso(now+minutes(readyIn+extra)));
  const road=await route(w,leg.revision,departures);
  const expectedMinutes=Math.ceil(road.seconds/60);
  const options=[];
  const reviews=[];
  const {margin,history,questions,fingerprint}=await contextFor(w,leg.revision,road);
  for(const [code,extra] of [['A',0],['B',buffer]]) {
    const pickupAt=departures[options.length];
    const rain=road.windows?.[options.length];
    if(rain && rain.coverage<100)questions.push(code+' 方案部分路段或时段缺少降雨预报');
    const key='desk-'+nonce+'-'+code;
    const draft=await scenarios.create(await access(),w.model,{name:'接驳出发窗口 '+code,requestId:key,ttlSeconds:900});
    const overlay=await scenarios.view(await access(),w.model,draft.id);
    await bindings.actions.apply(await access(),overlay,'ReschedulePickup',
      {transfer:task,expectedRevision:leg.revision,pickupAt},key+'-edit');
    const info=await scenarios.inspect(await access(),w.model,draft.id);
    await w.apply('SubmitScenarioReviewForMerge',{id:draft.id,revision:info.revision,reviewers:[role],
      merge:{action:'ApplyDispatchScenario',input:{scenario:draft.id,expectedRevision:info.revision+1}}},key+'-submit');
    const review=await scenarios.inspectReview(await reviewer(),w.model,draft.id);
    assert.equal(review.objects.length,1);
    assert.equal(review.objects[0].ref.id,task.id);
    assert.equal(Date.parse(review.objects[0].after.pickupAt),Date.parse(pickupAt));
    reviews.push(review);
    options.push({code,...(rain?{rain}:{}),id:review.id,revision:review.revision,snapshot:review.snapshot,pickupAt,
      arrival:iso(Date.parse(pickupAt)+minutes(expectedMinutes)),extra,
      spare:deadlineIn-readyIn-extra-expectedMinutes-margin});
  }
  active(await w.graph.read(task),leg.revision);
  const preferred=options[1].spare>=0?'B':options[0].spare>=0?'A':null;
  return {taskId:task.id,revision:leg.revision,driverId:leg.properties.driverId,release:w.model.release,
    ...(road.evidence?{sources:road.evidence}:{}),
    asOf:iso(now),expires:iso(Math.min(now+minutes(5),...(road.evidence||[])
      .filter(r=>['fresh','degraded'].includes(r.status)).map(r=>Date.parse(r.expiresAt)))),deadline:iso(now+minutes(deadlineIn)),routeDigest:road.digest,
    expectedMinutes,meters:road.meters,options,preferred,questions,margin,priorCount:history.length,fingerprint,
    inputs:{readyIn,deadlineIn,buffer},
    recall:reviews[0].decisionMemory?.prior?.length||0};
}
async function approve(w,input,leg) {
  const {plan,selection,reason,evidenceId}=input;
  active(leg,plan.revision);
  check(plan.taskId===task.id && plan.release===w.model.release && plan.driverId===leg.properties.driverId,
    '任务或发布版本不符');
  const chosen=plan.options.find(o=>o.code===selection);
  const other=plan.options.find(o=>o.code!==selection);
  check(chosen && other && chosen.spare>=0,'方案超出到达窗口，须调整约束');
  check(Date.now()<Date.parse(plan.expires),'方案已过期，请重新分析');
  const road=await route(w,leg.revision,plan.options.map(o=>o.pickupAt));
  check(road.digest===plan.routeDigest,'路网结果有变化，请重新分析');
  const current=await contextFor(w,leg.revision,road);
  check(current.fingerprint===plan.fingerprint,'现场证据或复盘已变化，请重新分析');
  const actor=await reviewer();
  const review=await scenarios.inspectReview(actor,w.model,chosen.id);
  check(review.snapshot===chosen.snapshot && review.revision===chosen.revision &&
    review.objects.length===1 && review.objects[0].ref.id===task.id &&
    Date.parse(review.objects[0].after.pickupAt)===Date.parse(chosen.pickupAt),
    '快照不一致，请重新审阅');
  const metrics={expectedMinutes:plan.expectedMinutes,driverId:plan.driverId,taskRevision:leg.revision+1,
    routeDigest:plan.routeDigest,selection,deadline:plan.deadline,pickupAt:chosen.pickupAt,evidenceId};
  check(Date.now()<Date.parse(plan.expires),'方案已过期，请重新分析');
  await bindings.actions.apply(actor,w.model,'ApproveAndMergeScenarioReview',{
    id:chosen.id,revision:chosen.revision,snapshot:chosen.snapshot,
    decision:{reason,alternative:other.code+' · '+other.pickupAt,rejectedBecause:reason,
      assumption:'香港合成接驳，静态路网，未计拥堵',expectedMetrics:metrics},
  },'approve-'+chosen.id);
  const saved=await w.graph.read(task);
  assert.equal(saved.revision,metrics.taskRevision);
  assert.equal(Date.parse(saved.properties.pickupAt),Date.parse(chosen.pickupAt));
  const decision=(await w.graph.follow(task,'decisions')).find(d=>d.properties.scenarioId===chosen.id);
  assert(decision);
  // The sibling cannot merge once the live revision advances. Also retire its review.
  let retired=false;
  try {
    await scenarios.discard(await access(),w.model,other.id,other.revision);
    retired=true;
  } catch { /* The approved business change remains authoritative. */ }
  return {id:decision.ref.id,revision:saved.revision,retired};
}

async function feedback(w,input,leg) {
  const decision=(await w.graph.follow(task,'decisions')).find(d=>d.ref.id===input.decision);
  check(decision && decision.revision===input.decisionRevision,'该决策已更新，请刷新');
  const meta=decision.properties.judgment.expectedMetrics;
  const observation=ref('TransferOutcome',hash('desk-outcome:'+decision.ref.id));
  if(input.op==='report') {
    active(leg,input.revision);
    check(meta.driverId===input.actor && meta.taskRevision===leg.revision && leg.properties.driverId===input.actor,
      '仅当前执行人可提交此版本反馈');
    check(decision.properties.state==='pending_observation' && Date.now()<=Date.parse(decision.properties.verifyBy),
      '该决策已反馈或已超出核实时间');
    const {InputSnapshots}=await runtime('data-connections');
    const {Pipelines}=await runtime('pipelines');
    const {Indexing}=await runtime('indexing');
    const options={allowedInputRoots:[dir],snapshotStorageRoot:dir};
    const {rows:[{pipeline}]}=await db.query(`SELECT details#>>'{pipelines,outcomes,pipelineId}' AS pipeline
      FROM ${db.schema}.solution_installations WHERE solution_id='project-toc' AND state='installed'`);
    const when=iso(Date.now());
    const file=resolve(dir,'outcomes.csv');
    const csv=await readFile(file,'utf8');
    const existing=csv.split('\n').find(line=>line.startsWith(observation.id+','));
    if(existing) check(existing.split(',')[4]===String(input.actual),'已有不同的现场记录，请人工核实');
    else {
      const record=[observation.id,decision.ref.id,when,'synthetic',input.actual].join(',');
      await writeFile(file+'.tmp',csv.trimEnd()+'\n'+record+'\n');
      await rename(file+'.tmp',file);
    }
    const snapshot=await new InputSnapshots(db,options).capture(w.actor,w.model,{connectionName:'exercise-feed',observedAt:when});
    await new Pipelines(db,options).run(w.actor,w.model,{pipelineId:pipeline,inputSnapshots:{raw:snapshot.id},observedAt:when});
    const indexer=new Indexing(db,metadata);
    for(let i=0;i<12 && await indexer.runOne();i++) {}
    const point=await w.graph.read(observation);
    assert.equal(point.properties.decisionId,decision.ref.id);
    assert.equal(point.properties.actualMinutes,input.actual);
    const updated=await loop.markReadyForReview(w.actor,w.model,{decision:decision.ref,revision:decision.revision,observation});
    return {state:updated.properties.state,id:decision.ref.id,observation:observation.id};
  }
  check(decision.properties.state==='ready_for_review','等待现场反馈');
  const point=await w.graph.read(observation);
  check(point.revision===input.observationRevision && point.properties.actualMinutes===input.actual,'观测已改变，请重新核实');
  const updated=await loop.confirmOutcome(w.actor,w.model,{decision:decision.ref,revision:decision.revision,observation,
    assessment:input.assessment,lesson:input.lesson,appliesWhen:'香港机场接驳合成演练，仅供本活动复核'});
  return {state:updated.properties.state,id:decision.ref.id,metrics:updated.properties.outcome.actualMetrics};
}

try {
  assert.equal(process.env.TOC_MACHINERY,'1');
  const payload=JSON.parse(await new Promise((resolve,reject)=>{
    let buf='';process.stdin.setEncoding('utf8');
    process.stdin.on('data',x=>{buf+=x;}).on('end',()=>resolve(buf)).on('error',reject);
  }));
  const w=await world();
  assert.equal(w.model.release,process.env.TOC_EXERCISE_RELEASE);
  const leg=await w.graph.read(task);
  assert(['prepare','approve','report','verify'].includes(payload.op));
  const result=await (payload.op==='prepare'?prepare:payload.op==='approve'?approve:feedback)(w,payload,leg);
  console.log('TOC_RESULT '+JSON.stringify(result));
} catch(error) {
  console.error('Decision adapter:',error.name,error.message?.slice(0,180));
  console.log('TOC_ERROR '+(error.publicMessage||'操作未确认，请刷新任务并检查快照及权限'));
  process.exitCode=1;
} finally {await db.close();}
