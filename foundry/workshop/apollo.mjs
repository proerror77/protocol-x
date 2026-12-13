// Local, synthetic-only Hub/Spoke exercise. The adapter runs as a separate CLI.
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,copyFileSync,rmSync} from 'node:fs';
import {createHash,generateKeyPairSync,randomBytes} from 'node:crypto';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';

const apollo = name => import(pathToFileURL(resolve(process.env.TOC_APOLLO, name+'.mjs')));
const {createApolloHubServer}=await apollo('hub');
const {signReleaseAttestation}=await apollo('signing');
const {reconcileOnce}=await apollo('spoke');
const dir=mkdtempSync(join(tmpdir(),'toc-spoke-'));
const artifactDir=join(dir,'artifacts');
const cache=join(dir,'cache');
mkdirSync(artifactDir);
mkdirSync(cache);
const keys=()=>{
  const kp=generateKeyPairSync('ed25519');
  return {pub:kp.publicKey.export({type:'spki',format:'pem'}),priv:kp.privateKey.export({type:'pkcs8',format:'pem'})};
};
const pub=keys(),client=keys(),token=randomBytes(32).toString('hex');
const hub=createApolloHubServer({dbPath:join(dir,'fleet.sqlite'),artifactDir,operatorToken:token,publisherPublicKeys:pub.pub});
const home=resolve(process.env.TOC_HOME);
const source=resolve(home,'data/workshop',process.env.EIGOS_PG_SCHEMA);
const target='toc-local';
try {
  const archive=join(dir,'toc.tar.gz');
  execFileSync('tar',['-czf',archive,'-C',source,'solution.json','overlay.json','manifest.json','implementation.mjs',
    'toc-ontology.package.json','-C',join(home,'foundry/workshop'),'entry.js','toc.css'],{env:{...process.env,COPYFILE_DISABLE:'1'}});
  const archiveDigest=createHash('sha256').update(readFileSync(archive)).digest('hex');
  copyFileSync(archive,join(artifactDir,archiveDigest+'.tar.gz'));
  const {port}=await hub.start(0,'127.0.0.1');
  const hubUrl='http://127.0.0.1:'+port;
  const post=async (path,body)=>{
    const res=await fetch(hubUrl+'/api/v1/'+path,{method:'POST',body:JSON.stringify(body),
      headers:{authorization:'Bearer '+token,'content-type':'application/json'}});
    if(!res.ok) throw Error('Hub '+res.status+' '+(await res.text()).slice(0,200));
  };
  const pkg=JSON.parse(readFileSync(join(source,'solution.json')));
  const meta={archiveDigest,solution:pkg.solutionId,solutionVersion:pkg.version,kind:'solution',channel:'release',
    migration:{mode:'online',reversible:false}};
  await post('releases',{...meta,signatureEnvelope:signReleaseAttestation({...meta,signedAt:new Date().toISOString()},pub.priv,'exercise')});
  await post('installations',{installationId:target,customer:'synthetic-hk',stage:'test',channel:'release',
    desiredSolution:meta.solution,desiredSolutionVersion:meta.solutionVersion,desiredArchiveDigest:archiveDigest,publicKeyPem:client.pub});
  const adapter=join(dir,'install');
  writeFileSync(adapter,'#!/bin/sh\nexec node --import tsx "$TOC_HOME/foundry/workshop/spoke-adapter.mjs" "$@"\n',{mode:0o700});
  const apply=()=>reconcileOnce({hubUrl,solution:meta.solution,installationId:target,customer:'synthetic-hk',stage:'test',target,adapter,
    archiveCacheDir:cache,receiptFile:join(dir,'receipt.json'),privateKeyPem:client.priv,
    publisherPublicKeys:pub.pub,requirePublisherSignature:true});
  const first=await apply();
  assert.equal(first.action,'applied',first.reason);
  const second=await apply();
  assert.equal(second.reason,'in_sync');
  const receipt=JSON.parse(readFileSync(join(dir,'receipt.json')));
  assert.equal(receipt.digest,archiveDigest);
  console.log(JSON.stringify({archiveDigest,release:receipt.release,first:first.action,next:second.reason}));
} finally {
  await hub.close();
  rmSync(dir,{recursive:true,force:true});
}
