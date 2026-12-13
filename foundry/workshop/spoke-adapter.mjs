import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
const [verb,target,digest,archive] = process.argv.slice(2);
assert.equal(verb,'apply');
assert.equal(target,'toc-local');
assert.equal(createHash('sha256').update(readFileSync(archive)).digest('hex'), digest);
assert.match(process.env.TOC_DEST_SCHEMA,/^eigos_toc_workshop[0-9]+$/);
assert.notEqual(process.env.TOC_DEST_SCHEMA,process.env.EIGOS_PG_SCHEMA);
const source = resolve(process.env.TOC_HOME,'data/workshop',process.env.EIGOS_PG_SCHEMA);
const dest = resolve(process.env.TOC_HOME,'data/workshop',process.env.TOC_DEST_SCHEMA);
mkdirSync(dest,{recursive:true});
for(const name of ['solution.json','overlay.json','manifest.json','implementation.mjs','toc-ontology.package.json','entry.js','toc.css']) {
  const bytes=execFileSync('tar',['-xzOf',archive,name],{maxBuffer:8*1024*1024});
  const ui=name==='toc.css'||name==='entry.js';
  assert(bytes.equals(readFileSync(resolve(ui?resolve(process.env.TOC_HOME,'foundry/workshop'):source,name))));
  writeFileSync(resolve(dest,name),bytes);
}
const result=JSON.parse(execFileSync(process.execPath,['--import','tsx',resolve(process.env.TOC_HOME,'foundry/workshop/install.mjs'),'--prebuilt'],
  {encoding:'utf8',env:{...process.env,EIGOS_PG_SCHEMA:process.env.TOC_DEST_SCHEMA}}));
assert.equal(result.package,JSON.parse(readFileSync(resolve(dest,'solution.json'))).packageDigest);
console.log(JSON.stringify({target,digest,installation:{instance:target,release:result.release,projection:result.projection,
  runtime:result.runtime,storage:'postgres',solutionInstallation:result.installation}}));
