import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { build as buildEta } from '../foundry/traffic/build.mjs';
import { build, setup } from '../foundry/traffic/review-build.mjs';
import { registerReviewGuards } from '../foundry/traffic/review-model.mjs';

const source=fileURLToPath(new URL('../foundry/',import.meta.url));
const asJson=async path=>JSON.parse(await readFile(path,'utf8'));
const stamp=t=>new Date(t).toISOString();
const now=Date.parse('2026-11-22T12:00:00Z');
const event={type:'Event',id:'test'};
const review={type:'TrafficReview',id:'f'.repeat(64)};
const times={observedAt:stamp(now-5000),expiresAt:stamp(now+175000)};
const edit={event,review,expectedRevision:1};
function fixture(t) {
  t.mock.timers.enable({apis:['Date'],now});
  const handlers=new Map();
  registerReviewGuards(handlers);
  const item={eventId:event.id,state:'pending',...times};
  const member={eventId:event.id,suspended:false,role:'staff'};
  const model={};
  const objects={model,read:async ref=>{
    if (ref.type==='EventMembership' && ref.id==='member') return {properties:member};
    if (ref.id===review.id) return {ref,properties:item,revision:1};
    if (ref.type==='Event' && ref.id===event.id) return {ref};
    throw Error('Unavailable object');
  }};
  const check=(name,args)=>handlers.get('Can'+name)(args,{objects});
  return {check,model,item,member};
}

test('upgrade extends only the installed ETA solution, registers process and refuses overwrites or tampering',async t=>{
  const base=await mkdtemp(join(tmpdir(),'review-model-'));
  t.after(()=>rm(base,{recursive:true,force:true}));
  const eta=join(base,'eta'), out=join(base,'review');
  await buildEta(source,eta);
  const pkg=dir=>asJson(join(dir,'toc-ontology.package.json'));
  const original=await pkg(eta);
  const result=await build(eta,out);
  const next=await pkg(out);
  const manifest=await asJson(join(out,'manifest.json'));
  assert.equal(result.version,'3.4.2');
  assert.equal(result.definitionDigest,manifest.definitionDigest);
  assert.equal(result.definitionDigest,next.digest);
  const module=join(out,'implementation.mjs');
  assert.equal(manifest.implementation.sha256,createHash('sha256').update(await readFile(module)).digest('hex'));
  const {handlers}=await (await import(pathToFileURL(module))).register({});
  const {document:doc}=next;
  for(const list of ['objectTypes','linkTypes','actionTypes','functionTypes'])
    assert.deepEqual(doc[list].slice(0,original.document[list].length),original.document[list]);
  const actions=doc.actionTypes.slice(original.document.actionTypes.length);
  assert.equal(actions.length,4);
  for(const action of actions) {
    assert.equal(action.effects,undefined);
    assert.equal(action.rules.length,1);
    assert.equal(action.result.type,'TrafficReview');
    assert.equal(typeof handlers.get('Can'+action.apiName),'function');
  }
  const proposal=actions.find(a=>a.apiName==='ProposeTrafficOption');
  assert.deepEqual(proposal.submissionCriteria.map(c=>[c.executionContext,c.arguments.scenarioWrite.literal]),
    [['scenario',true],['live',false]]);
  assert.deepEqual(Object.keys(proposal.rules[0].properties),['strategy','membershipId']);
  const log=doc.objectTypes.find(t=>t.apiName==='TrafficReviewStateLog');
  assert.deepEqual(log.machinery.transitions.map(t=>[t.from,t.to]),[
    [null,'pending'],['pending','acknowledged'],['acknowledged','closed']]);
  assert.deepEqual((await pkg(eta)),original);
  await assert.rejects(build(eta,out),{code:'EEXIST'});
  await assert.rejects(build(out,join(base,'dup')),/already installed/);
  await writeFile(join(eta,'implementation.mjs'),'corrupt');
  await assert.rejects(build(eta,join(base,'bad')),/digest mismatch/);
});

test('only a live, fresh 180-second window can open a review',async t=>{
  const {check,model}=fixture(t);
  const open=extra=>check('OpenTrafficReview',{id:review.id,event,...times,...extra});
  assert.equal(await open({}),true);
  assert.equal(await open({expiresAt:stamp(now+176000)}),false);
  assert.equal(await open({observedAt:stamp(now+1),expiresAt:stamp(now+180001)}),false);
  assert.equal(await open({observedAt:stamp(now-180000),expiresAt:stamp(now)}),false);
  await assert.rejects(open({event:{...event,id:'missing'}}),/Unavailable/);
  model.scenario='draft';
  assert.equal(await open({}),false);
});

test('review state transitions require matching event and revision, retain historical closure after expiry',async t=>{
  const {check,item,model}=fixture(t);
  assert.equal(await check('CloseTrafficReview',edit),false);
  assert.equal(await check('AcknowledgeTrafficReview',edit),true);
  assert.equal(await check('AcknowledgeTrafficReview',{...edit,expectedRevision:2}),false);
  item.eventId='other';
  assert.equal(await check('AcknowledgeTrafficReview',edit),false);
  item.eventId=event.id;
  item.state='acknowledged';
  t.mock.timers.tick(180000);
  assert.equal(await check('AcknowledgeTrafficReview',edit),false);
  assert.equal(await check('CloseTrafficReview',edit),true);
  model.scenario='draft';
  assert.equal(await check('CloseTrafficReview',edit),false);
  delete model.scenario;
  item.state='closed';
  assert.equal(await check('CloseTrafficReview',edit),false);
});

test('proposal denied on direct live calls and live merge replays; draft is event scoped and expires',async t=>{
  const {check,model,item,member}=fixture(t);
  const route={...edit,strategy:'check_route',membershipId:'',scenarioWrite:true};
  const proposal=extra=>check('ProposeTrafficOption',{...route,...extra});
  assert.equal(await proposal({}),false);
  model.scenario='draft';
  assert.equal(await proposal({scenarioWrite:false}),false);
  assert.equal(await proposal({}),true);
  assert.equal(await proposal({membershipId:'member'}),false);
  assert.equal(await proposal({expectedRevision:2}),false);
  const staff=()=>proposal({strategy:'check_staff',membershipId:'member'});
  assert.equal(await staff(),true);
  member.role='dispatcher';
  assert.equal(await staff(),false);
  member.role='driver';
  member.suspended=true;
  assert.equal(await staff(),false);
  member.suspended=false;
  member.eventId='elsewhere';
  assert.equal(await staff(),false);
  member.eventId=event.id;
  item.state='closed';
  assert.equal(await staff(),false);
  item.state='acknowledged';
  assert.equal(await staff(),true);
  t.mock.timers.tick(175000);
  assert.equal(await staff(),false);
  assert.equal(await proposal({}),false);
});

test('automation registers one pending-only notification and never submits an action',async()=>{
  const items=[];
  const automation={
    processBindings:async()=>({items}),
    rule:async(_actor,_model,rule)=>{
      assert.deepEqual(rule.process,{type:'TrafficReviewStateLog',to:'pending'});
      assert.ok(rule.notify.message);
      assert.equal(rule.effect,undefined);
      assert.equal(rule.workflow,undefined);
      items.push({...rule,effect:{notify:true}});
    },
  };
  await setup(automation,{},{});
  await setup(automation,{},{});
  assert.equal(items.length,1);
  items[0].enabled=false;
  await assert.rejects(setup(automation,{},{}),/incompatible/);
});
