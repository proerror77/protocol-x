import {readFile, mkdir, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {dir, runtime, installation, db, metadata, bindings, Access, access, owner, businessGrants, setGrants} from './runtime.mjs';
import {views as workshopViews} from './views.mjs';
// Foundry main supports declarative lists. The command map lives in the independent client.
const views=process.env.TOC_ROUTE_REVIEW==='1'
  ? workshopViews.map(({widget,...view})=>widget?{...view,kind:'list'}:view) : workshopViews;

const {SolutionInstaller,packageSolution} = await runtime('solution-packages');
const {installedSolutionViews} = await runtime('solution-views');
const ontologyPackage = JSON.parse(await readFile(resolve(dir,'toc-ontology.package.json'),'utf8'));
const prebuilt = process.argv.includes('--prebuilt');
const pkg = prebuilt ? JSON.parse(await readFile(resolve(dir,'solution.json'),'utf8')) : packageSolution({ solutionId:'project-toc',version:ontologyPackage.version,
  description:'TOC 接驳调度 · 隔离演练', ontologyPackage,views,
  pipelineTemplates:[{alias:'outcomes',name:'transfer-outcomes',version:ontologyPackage.version,targetDatasource:'OutcomeFeed',
    definition:{primaryInput:'raw',inputs:[{alias:'raw',connectionName:'exercise-feed'}],
      steps:[{id:'duration',kind:'normalize',rules:[{field:'actualMinutes',parseNumber:true}]}],
      expectations:[{name:'unique-outcome',kind:'primary_key',field:'id',onFailure:'quarantine_row'}]}}] });
const overlay = prebuilt ? JSON.parse(await readFile(resolve(dir,'overlay.json'),'utf8')) : {format:'mdn-solution-overlay-v1',customerId:'synthetic-hk',
  dataConnections:[{name:'exercise-feed',kind:'file_csv',datasource:'OutcomeFeed',config:{path:'outcomes.csv'}}]};

await mkdir(dir,{recursive:true});
await writeFile(resolve(dir,"outcomes.csv"),"id,decisionId,observedAt,evidence,actualMinutes\n",{flag:"wx"}).catch(e=>{if(e.code!=="EEXIST") throw e;});
if (!prebuilt) await writeFile(resolve(dir,'solution.json'), JSON.stringify(pkg));
try {
  await db.initialize();
  const ontology = installation.model.document.id;
  await setGrants(db,owner,[...businessGrants(installation.model),
    {resource:ontology+'/datasource/OutcomeFeed',permission:'ingest_source'}, {resource:ontology,permission:'edit_definition'}]);
  await setGrants(db,'exercise-reviewer',businessGrants(installation.model));
  await setGrants(db,'exercise-publisher',[{resource:ontology,permission:'manage_definition'}]);
  const publisher = await Access.load(db,{owner:'exercise-publisher',scopes:[]});
  if (!prebuilt) await writeFile(resolve(dir,'overlay.json'),JSON.stringify(overlay));
  const installer = new SolutionInstaller(db,{dataConnections:{allowedInputRoots:[dir],snapshotStorageRoot:dir}});
  const install = () => installer.install(operator,metadata,bindings,publisher,pkg,overlay);
  const operator = await access();
  const first = await install();
  const second = await install();
  assert.equal(first.installation.id,second.installation.id);
  const model = await metadata.active();
  const result = await installedSolutionViews(db,await access(),model);
  const app = result.items.find(item => item.id === first.installation.id);
  assert.deepEqual(app.views.map(v=>v.id),views.map(v=>v.id));
  console.log(JSON.stringify({installation:app.id,views:app.views.length,release:model.release,projection:model.projection,runtime:db.runtimeId,package:pkg.packageDigest}));
} finally {await db.close();}
