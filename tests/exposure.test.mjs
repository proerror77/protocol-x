import test from 'node:test';
import assert from 'node:assert/strict';
import {sampleShuttleRain} from '../foundry/workshop/exposure.mjs';
import {evidenceChanged,rainLabel} from '../toc_web/ui/scenario.js';

const road={coordinates:[[114,22],[114.018,22]],seconds:600};
const grid={latitudes:[22.02,22],longitudes:[114,114.02],
  frames:[0,12,null,1].map((v,i)=>({end:(i+1)*1800,values:[null,null,v,v]}))};

test('departure time selects only periods encountered en route',()=>{
  assert.deepEqual(sampleShuttleRain(road,grid,100),{coverage:100,maximum:0,periods:[1800]});
  assert.deepEqual(sampleShuttleRain(road,grid,1500),{coverage:100,maximum:12,periods:[1800,3600]});
  assert.deepEqual(sampleShuttleRain(road,grid,1800),{coverage:100,maximum:12,periods:[3600]});
});
test('missing, partial, out-of-region and beyond-horizon data are not zero rain',()=>{
  for(const result of [sampleShuttleRain(road,null,10),sampleShuttleRain(road,grid,3600),
    sampleShuttleRain(road,grid,7200),sampleShuttleRain({...road,coordinates:[[113,22],[113.02,22]]},grid,10)]) {
    assert.equal(result.maximum,null);
    assert.equal(result.coverage,0);
    assert.match(rainLabel(result),/未知/);
  }
  const partial=sampleShuttleRain(road,grid,3300);
  assert.ok(partial.coverage>40&&partial.coverage<60);
  assert.equal(partial.maximum,12);
  assert.match(rainLabel(sampleShuttleRain(road,grid,200)),/0 mm/);
});
test('stale, unavailable or revised evidence invalidates a comparison, aircraft alone does not',()=>{
  const plan={sources:[{id:'nowcast',digest:'a',status:'fresh',revision:3}]};
  const nowcast={layerDigest:'a',layerStatus:'fresh',layerRevision:3};
  assert.equal(evidenceChanged(plan,{nowcast,sky:{layerRevision:123}}),false);
  for(const change of [{layerDigest:'b'},{layerStatus:'expired'},{layerRevision:4}])
    assert.ok(evidenceChanged(plan,{nowcast:{...nowcast,...change}}));
  assert.ok(evidenceChanged(plan,null));
});
