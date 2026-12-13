// Assemble a standalone installation using the pinned engine's native decision interfaces.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import {createHash} from 'node:crypto';

export async function compose(engine, root, dir) {
  const {decisionInterfaces} = await engine('packages/ontology/decision-definition');
  const {Ontology} = await engine('packages/ontology/model');
  const {tocOntologyDocument} = await import('../src/ontology.mjs');
  const doc = structuredClone(tocOntologyDocument);
  const outcome = 'TransferOutcome', decision = 'TransferDecision';
  const direct = fields => Object.fromEntries(Object.keys(fields).map(k => [k,k]));
  const contract = (type, iface, title, links = {}) => {
    const properties = structuredClone(iface.properties);
    doc.objectTypes.push({apiName:type, displayName:type, description:iface.description,
      primaryKey:'id',titleProperty:title,properties,interfaces:{
        [iface.apiName]:{properties:direct(properties),links,actions:{}},
      }});
    return properties;
  };
  doc.interfaceTypes.push(...decisionInterfaces);
  const observation = contract(outcome,decisionInterfaces[0],'id');
  observation.actualMinutes = {description:'Duration from the independent exercise feed',schema:{type:'number'},required:true};
  contract(decision,decisionInterfaces[1],'name',{observation:'observation',adoptedFrom:'adoptedFrom'});
  doc.linkTypes.push(
    {apiName:'DecisionTransfer',description:'Approved transfer',from:{type:decision,name:'transfer',cardinality:'one'},
      to:{type:'TransferLeg',name:'decisions',cardinality:'many'}},
    {apiName:'DecisionEvidence',description:'Outcome binding',from:{type:decision,name:'observation',cardinality:'one'},
      to:{type:outcome,name:'decision',cardinality:'one'}},
    {apiName:'DecisionAdoption',description:'Lesson adoption',from:{type:decision,name:'adoptedFrom',cardinality:'one'},
      to:{type:decision,name:'adoptions',cardinality:'many'}},
  );
  for(const name of ['ReadTransferOutcome','MatchTransferDecision','EvaluateTransferOutcome']) {
    doc.functionTypes.push({apiName:name,description:name,parameters:{type:'object'},returns:{type:'object'}});
  }
  doc.dataSources.push({apiName:'OutcomeFeed',objectType:outcome,function:'ReadTransferOutcome',
    properties:direct(observation)});
  doc.decisionPolicies=[{apiName:'ShuttleTiming',description:'Compare reviewed pickup plan with synthetic completion evidence',
    decisionType:decision,observationType:outcome,observationSource:'OutcomeFeed',observationLink:'observation',
    adoptedFromLink:'adoptedFrom',matchFunction:'MatchTransferDecision',evaluateOutcomeFunction:'EvaluateTransferOutcome',
    maxPriorLessons:3,verifyWindowSeconds:7200,sandboxOnly:false}];
  const drill = process.env.TOC_HANDOFF_DRILL === '1';
  const routes = drill && process.env.TOC_ROUTE_REVIEW === '1';
  if (drill) {
    (await import('./handoff.mjs')).handoff(doc);
    if (routes) (await import('./route-review.mjs')).routeReview(doc);
  }
  if (routes && process.env.TOC_MACHINERY==='1') {
    const {addProcessLogs}=await engine('packages/ontology/process-definition');
    (await import('./processes.mjs')).processes(doc,addProcessLogs);
  }
  const layers=process.env.TOC_LAYER_PIPELINE==='1';
  if(layers) {
    if(!routes||process.env.TOC_MACHINERY!=='1') throw Error('Layer profile requires the synthetic Machinery installation');
    doc.version='3.6.0';
    const assess=structuredClone(doc.functionTypes.find(f=>f.apiName==='PlanShuttleRoute'));
    assess.apiName='AssessShuttleExposure';
    assess.description='Compare two departure times against a single road route and published rainfall grid';
    delete assess.parameters.properties.via;
    assess.parameters.properties.departures={type:'array',minItems:2,maxItems:2,items:{type:'string',format:'date-time'}};
    assess.parameters.required.push('departures');
    doc.functionTypes.push(assess);
    (await import('./layer-model.mjs')).addLayers(doc,(await engine('packages/ontology/process-definition')).addProcessLogs);
  }
  const model = new Ontology(doc);
  const pkg = {format:'eigos-ontology-package-v1', ontology:doc.id, version:doc.version,digest:model.digest,document:doc};
  const manifest = JSON.parse(await readFile(resolve(root,'manifest.json'),'utf8'));
  const implementation = await readFile(resolve(root,'implementation.mjs'),'utf8');
  const extensions = await readFile(resolve(root,'workshop/decisions.mjs'),'utf8');
  const overlays = drill ? ['handoff-handler.js'] : [];
  if (routes) overlays.push('route-handler.js');
  if(layers) overlays.push('layer-handler.js','exposure-handler.js');
  const code = await Promise.all(overlays.map(file=>readFile(resolve(root,'workshop',file),'utf8')));
  if(layers) {
    const {sampleShuttleRain}=await import('./exposure.mjs');
    code.push('\n'+sampleShuttleRain.toString()+'\n');
  }
  const registration = drill ? extensions.replace('  return base;',()=>code.join('')+'\n  return base;') : extensions;
  const module = implementation.replace('export async function register()', 'async function registerBase()') + '\n' + registration;
  manifest.implementation.sha256 = createHash('sha256').update(module).digest('hex');
  manifest.definitionDigest = pkg.digest;
  await mkdir(dir,{recursive:true});
  for (const [name,bytes] of [[manifest.definition,JSON.stringify(pkg)],['implementation.mjs',module],
    ['manifest.json',JSON.stringify(manifest)]]) await writeFile(resolve(dir,name),bytes);
}
