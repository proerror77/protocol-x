// Only run against a throwaway restore of the exercise database.
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {dir, runtime, engine, db, metadata, bindings, Access, access} from './runtime.mjs';

assert.equal(new URL(process.env.DATABASE_URL).pathname, '/toc_upgrade_copy');
const {SolutionInstaller,packageSolution}=await runtime('solution-packages');
const {Ontology}=await engine('packages/ontology/model');
try {
  const operator=await access();
  const publisher=await Access.load(db,{owner:'exercise-publisher',scopes:[]});
  const {format,packageDigest,...draft}=JSON.parse(await readFile(resolve(dir,'solution.json'),'utf8'));
  const overlay=JSON.parse(await readFile(resolve(dir,'overlay.json'),'utf8'));
  const installer=new SolutionInstaller(db,{dataConnections:{allowedInputRoots:[dir],snapshotStorageRoot:dir}});
  const before=await metadata.active();
  const version='3.4.1';
  draft.version=version;
  draft.ontologyPackage.version=version;
  draft.ontologyPackage.document.version=version;
  draft.ontologyPackage.digest=new Ontology(draft.ontologyPackage.document).digest;
  draft.views.find(v=>v.id==='receipts').title='设备送达凭据';
  const pkg=packageSolution(draft);
  const candidate=await installer.prepareUpgrade(operator,metadata,bindings,publisher,pkg,overlay);
  assert.equal((await metadata.active()).release,before.release);
  const next=await installer.activateUpgrade(operator,metadata,bindings,publisher,candidate.installation.id);
  assert.equal((await metadata.active()).document.version,version);
  assert.notEqual(before.release,next.model.release);
  await assert.rejects(installer.prepareRollback(operator,metadata,bindings,publisher,{
    installationId:next.installation.id,expectedRelease:next.model.release,expectedBundleDigest:next.installation.bundleDigest,
    targetRelease:before.release,expectedRuntimeId:db.runtimeId,
  }),/requires a migration/);
  console.log(JSON.stringify({before:before.release,after:next.model.release,blockedUnsafeRollback:true}));
} finally { await db.close(); }
