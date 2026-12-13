import test from 'node:test';
import assert from 'node:assert/strict';
import {googleMapsUrl,linkedPerson} from '../toc_web/ui/map-tools.js';

test('Google Maps only receives the explicit route and its optional via',()=>{
  const fields={origin:[22.3,113.9],destination:[22.4,114.2],via:[22.35,114.1],
    personId:'driver-sensitive',callsign:'private',task:'secret'};
  const url=new URL(googleMapsUrl(fields));
  assert.equal(url.pathname,'/maps/dir/');
  assert.equal(url.hostname,'www.google.com');
  assert.deepEqual(Object.fromEntries(url.searchParams),{
    api:'1',origin:'22.3,113.9',destination:'22.4,114.2',travelmode:'driving',waypoints:'22.35,114.1'});
  assert.equal(new URL(googleMapsUrl(fields,'example')).pathname,'/maps/embed/v1/directions');
  assert.equal(new URL(googleMapsUrl(null,'example')).pathname,'/maps/embed/v1/view');
  assert.throws(()=>googleMapsUrl({...fields,via:[null,114]}));
});
test('call signs never grant operator identity and suspension removes contact',()=>{
  const item={callsign:'HK-01',category:'position',cotUid:'uid',personId:'driver-01'};
  const member={personId:item.personId,callsign:item.callsign,suspended:false};
  assert.equal(linkedPerson(item,[member]),item.personId);
  assert.equal(linkedPerson({...item,personId:undefined},[member]),null);
  assert.equal(linkedPerson(item,[{...member,suspended:true}]),null);
  assert.equal(linkedPerson({...item,category:'message'},[member]),null);
});

import {markerCaption} from '../toc_web/ui/map-tools.js';
import {radarTemplate,layerOpacity,streetReference,captionSpace} from '../web/terrain.js';

test('radar URL stays on the expected RainViewer endpoint and respects zero opacity',()=>{
  const url='https://tilecache.rainviewer.com/v2/radar/eefe13bf7f87/256/{z}/{x}/{y}/2/1_1.png';
  assert.equal(radarTemplate(url),url);
  assert.equal(radarTemplate(url.replace('eefe13bf7f87','1609401600')),url.replace('eefe13bf7f87','1609401600'));
  assert.equal(radarTemplate(url.replace('rainviewer.com','rainviewer.com.invalid')),'');
  assert.equal(radarTemplate(url+'?other=1'),'');
  assert.equal(radarTemplate(''),'');
  assert.equal(layerOpacity(-1),0);
  assert.equal(layerOpacity(0,0.45),0);
  assert.equal(layerOpacity(12),1);
  assert.equal(layerOpacity(undefined,0.45),0.45);
  assert.match(streetReference,/Reference\/World_Transportation/);
});

test('marker labels distinguish synthetic flights, pressure fallback, and zero readings',()=>{
  assert.deepEqual(markerCaption({layer:'sky',callsign:'01',synthetic:true,heading:0,geometric_altitude:4500,altitude:4400}),
    {name:'演练 01',detail:'4500 m · 0°'});
  assert.equal(markerCaption({layer:'sky',altitude:999}).detail,'气压 999 m');
  assert.equal(markerCaption({layer:'sky',ground:true,altitude:9}).detail,'地面');
  assert.equal(markerCaption({layer:'weather',temperature:0,rain:0}).detail,'0°C · 0 mm');
  assert.equal(markerCaption({layer:'weather',temperature:null,rain:null}).detail,'暂无读数');
});

test('operator caption wins over adjacent weather and flight labels',()=>{
  const boxes=[];
  assert.equal(captionSpace(boxes,'tak',150,110,640,480),true);
  assert.equal(captionSpace(boxes,'weather',150,106,640,480),false);
  assert.equal(captionSpace(boxes,'sky',160,97,640,480),false);
  assert.equal(captionSpace(boxes,'weather',388,250,640,480),true);
  assert.equal(captionSpace(boxes,'sky',620,150,640,480),false);
});

import {activeRadar, freshPoints, preset, restoreLayers} from '../toc_web/ui/overlay-state.js';

test('layer preferences never restore positions or invalid opacity',()=>{
  const {layers,opacity,street}=restoreLayers({layers:{weather:false,tak:'true',unknown:true},
    opacity:{weather:1.4,route:0,unknown:2},street:false,personId:'private'});
  assert.equal(layers.weather,false);
  assert.equal(layers.tak,true);
  assert.equal(street,false);
  assert.equal(opacity.route,0);
  assert.equal(opacity.weather,.9);
  assert.equal(layers.unknown,undefined);
  assert.equal(preset('weather').sky,false);
  assert.equal(preset('traffic').route,true);
  assert.equal(preset('all').radar,true);
  assert.ok(Object.values(preset('clear')).every(v=>!v));
});
test('stale weather, radar and future observations never remain current',()=>{
  const point={latitude:22.3,longitude:114.1,observed:100,expires:200};
  assert.deepEqual(freshPoints([point,{...point,observed:160},{...point,latitude:100}],150),[point]);
  assert.deepEqual(freshPoints([point],200),[]);
  const frame={time:100,status:'ok',url:'url'};
  assert.equal(activeRadar(frame,99),'');
  assert.equal(activeRadar(frame,100),'url');
  assert.equal(activeRadar(frame,1300),'');
  assert.equal(activeRadar({...frame,status:'unavailable'},200),'');
});
