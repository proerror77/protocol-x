import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

export const root = fileURLToPath(new URL('..', import.meta.url));
const database = new URL(process.env.DATABASE_URL);
assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.password, 'synthetic-only');
assert.match(process.env.EIGOS_PG_SCHEMA, /^eigos_toc_workshop[0-9]*$/);
assert(!process.env.TOC_EDGE_BRIDGE_URL && !process.env.TOC_EDGE_BRIDGE_TOKEN);
export const engine = path => import(pathToFileURL(resolve(path + '.ts')));
export const runtime = name => engine('packages/runtime/' + name);
const {loadInstallation} = await runtime('installation');
const {openInstallation} = await runtime('open-installation');
export const dir = resolve(root,'../data/workshop', process.env.EIGOS_PG_SCHEMA+
  (process.env.TOC_LAYER_PIPELINE==='1'?'-layers':''));
if (process.argv[1] === resolve(root, 'workshop/install.mjs') && !process.argv.includes('--prebuilt')) {
  const {compose} = await import('./compose.mjs');
  await compose(engine, root, dir);
}
export const installation = await loadInstallation(resolve(dir, 'manifest.json'));
export const {db, metadata} = openInstallation(installation);
export const bindings = installation.assemble(db);
export const {Access, businessGrants, setGrants} = await runtime('access');
const {Objects} = await runtime('objects');
const {Automation} = await runtime('automation');
const {ObservationInterests} = await runtime('observation-interests');
export const interests = new ObservationInterests(db,metadata);
export const automation = new Automation(db,metadata,bindings.actions);
export const owner = 'local-developer';
export const identity = {owner, scopes:['ontology:read','ontology:write','tasks:read','tasks:write']};
export const access = () => Access.load(db,identity);
export async function world() {
  const actor = await access();
  const model = await metadata.active();
  assert.equal(model.digest, installation.model.digest);
  const graph = new Objects(db,model,actor);
  const apply = (name, input, id) => bindings.actions.apply(actor,model,name,input,id);
  return {actor,model,graph,apply};
}
