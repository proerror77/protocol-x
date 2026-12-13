import test from 'node:test';
import assert from 'node:assert/strict';
import {exposure,frameAt,raster} from '../toc_web/ui/nowcast.js';

function sample() {
  return {issued:1000,expires:2800,status:'ok',latitudes:[22.32,22.30],longitudes:[114.1,114.12],
    frames:[0,null,2.5,25].map((value,i)=>({end:1000+(i+1)*1800,values:Array(4).fill(value)}))};
}

test('all four half-hour forecasts expire with their publication',()=>{
  const grid=sample();
  for(let i=0;i<4;i++) {
    assert.equal(frameAt(grid,i,999),null);
    assert.equal(frameAt(grid,i,1000),grid.frames[i]);
    assert.equal(frameAt(grid,i,2799),grid.frames[i]);
    assert.equal(frameAt(grid,i,2800),null);
  }
  assert.equal(frameAt(grid,4,1000),null);
  assert.equal(frameAt(null,0,1000),null);
  assert.equal(frameAt({status:'loading'},0,1000),null);
  assert.equal(frameAt({...grid,status:'cached'},1,1000),grid.frames[1]);
  assert.equal(frameAt({...grid,status:'stale'},1,1000),null);
  assert.equal(frameAt({...grid,frames:null},1,1000),null);
});

test('zero rainfall is covered, null and off-grid data do not imply dry roads',()=>{
  const g=sample(),line=[[22.32,114.1],[22.32,114.12]];
  const dry=exposure(g,g.frames[0],line);
  assert.equal(dry.coverage,100);
  assert.equal(dry.maximum,0);
  assert.deepEqual(exposure(g,g.frames[1],line),{coverage:0,maximum:null,peak:null});
  assert.deepEqual(exposure(g,g.frames[3],[[23,114.1],[23,114.12]]),{coverage:0,maximum:null,peak:null});
  assert.equal(exposure(g,null,line),null);
  assert.equal(exposure(g,g.frames[1],[line[0],line[0]]),null);
});

test('route sampling respects descending latitude, ascending longitude and length weighting',()=>{
  const g=sample(), frame={values:[0,2.5,null,25]};
  const north=exposure(g,frame,[[22.32,114.1],[22.32,114.12]]);
  assert.equal(north.coverage,100);
  assert.equal(north.maximum,2.5);
  assert.ok(north.peak[1]>=114.11);
  const west=exposure(g,frame,[[22.32,114.1],[22.301,114.1],[22.30,114.1]]);
  assert.ok(west.coverage>=47&&west.coverage<=52);
  assert.equal(west.maximum,0);
  const south=exposure(g,frame,[[22.30,114.12],[22.30,114.1]]);
  assert.equal(south.maximum,25);
  assert.ok(south.peak[1]>=114.11);
});

test('raster values retain transparent gaps and corrected frames have distinct keys',t=>{
  const g=sample(),frame={end:2800,values:[null,0,1,20]};
  const stack=[];
  const ctx={clearRect(){stack.length=0;},fillRect(...rect){stack.push([this.fillStyle,...rect]);}};
  const canvas={getContext:()=>ctx,toDataURL:()=>JSON.stringify(stack)};
  const previous=globalThis.document;
  globalThis.document={createElement:()=>canvas};
  t.after(()=>{if(previous)globalThis.document=previous;else delete globalThis.document;});
  const image=raster(g,frame);
  assert.ok(image.west<114.1&&image.east>114.12&&image.south<22.30&&image.north>22.32);
  for (const output of [image.flat,image.globe]) {
    assert.deepEqual(JSON.parse(output),[['#00c6b2',0,16,16,16],['#ca48ab',16,16,16,16]]);
  }
  assert.notEqual(image.key,raster(g,{end:2800,values:[null,0,1,0]}).key);
});
