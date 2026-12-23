import {mountGovernance} from './governance.js';
import {frameAt,exposure,raster,forecastControl} from './nowcast.js';
import {createLayers} from './layers.js';
import {initialOpacity,restoreLayers,preset,freshPoints,activeRadar} from './overlay-state.js';
import {googleControls,linkedPerson,markerButton,markerCaption} from './map-tools.js';
import {scenarioPanel,restoreComparison,expireComparison} from './scenario.js';
import {openTerrain,streetMap,streetCredit,streetReference,streetReferenceCredit,radarTemplate} from '/maps/terrain.js';
import {processPanel} from './process.js';
import {locations,timeline,routeChange} from './state.js';
import {
  renderClearwaterPanel,
  formatBadgeStatus,
  CONTROL_MODE_COLORS,
  HOLD_STATE_LABELS,
  SERVICE_CLASS_LABELS,
  CLEARWATER_CORRIDOR_COORDS,
} from './clearwater.js';

const $ = id=>document.getElementById(id);
const time = (value, date=false) => new Date(value).toLocaleString('zh-CN',{
  timeZone:'Asia/Hong_Kong',hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit',
  ...(date?{month:'2-digit',day:'2-digit'}:{}),
});
const text = (type,label,cls='')=>{
  const el=document.createElement(type);
  el.className=cls;
  el.textContent=label;
  return el;
};
function button(label,fn,cls) {
  const el=text('button',label,cls);
  el.onclick=fn;
  return el;
}
function pair(label,value,style) {
  const el=text('div','','pair');
  el.append(text('span',label),text('b',value??'未知',style));
  return el;
}
function group(title,...content) {
  const el=document.createElement('article');
  el.append(text('b',title),...content);
  return el;
}
let saved;
try {saved=JSON.parse(localStorage.getItem('toc-overlay-v1'));} catch {}
const preferences=restoreLayers(saved);
const {layers,opacity}=preferences;
const enabled=k=>layers[k]&&opacity[k]>0;
const providers={
  sky:{url:'/api/opensky',active:()=>enabled('sky')},
  forecast:{url:'/api/nowcast',active:()=>enabled('forecast')},
  weather:{url:'/api/weather',active:()=>enabled('weather')||enabled('radar')},
};
const feed=name=>providers[name].value||{status:'idle'};
function resetSource(source) {
  source.request?.abort();
  source.request=null;
  source.next=0;
  source.value=null;
}
async function refreshSource(source) {
  if(!snapshot||snapshot.layers||past||!source.active()||source.request||Date.now()<source.next)return;
  const request=source.request=new AbortController();
  try {
    const r=await fetch(source.url,{signal:AbortSignal.any([request.signal,AbortSignal.timeout(12500)]),cache:'no-store'});
    if(!r.ok) throw Error();
    const data=await r.json();
    if(!request.signal.aborted)source.value=data;
  } catch {
    if(!request.signal.aborted)source.value={status:'unavailable'};
  } finally {
    if(source.request===request) {
      source.request=null;
      source.next=Date.now()+Math.max(3,source.value?.retry_in||90)*1000;
      drawPins();
    }
  }
}
const refreshSources=()=>Object.values(providers).forEach(refreshSource);
let radarTiles, referenceTiles, radarKey='', radarFailure=false;
function paintRaster(url,showRoads) {
  if(url!==radarKey) {
    if(radarTiles)map.removeLayer(radarTiles);
    radarTiles=null;radarKey=url;radarFailure=false;
    if(url) {
      const tiles=L.tileLayer(url,{maxNativeZoom:7,maxZoom:18,zIndex:4,opacity:opacity.radar,
        attribution:'<a href="https://www.rainviewer.com/" target="_blank" rel="noopener">Weather data by RainViewer</a>'});
      tiles.on('tileerror',()=>{if(radarTiles===tiles)radarFailure=true;});
      radarTiles=tiles.addTo(map);
    }
  }
  if(radarTiles)radarTiles.setOpacity(opacity.radar);
  if(showRoads&&!referenceTiles) {
    referenceTiles=L.tileLayer(streetReference,{zIndex:6,maxZoom:18,attribution:streetReferenceCredit}).addTo(map);
  }
  if(!showRoads&&referenceTiles){map.removeLayer(referenceTiles);referenceTiles=null;}
}
function storeLayers() {
  try {localStorage.setItem('toc-overlay-v1',JSON.stringify({layers,opacity,street}));} catch {}
}
function toggleDock(show) {
  const changed=$('layerDock').hidden===show;
  $('layerDock').hidden=!show;
  if(changed) window.dispatchEvent(new CustomEvent('toc-layers',{detail:{show}}));
  document.querySelector('[data-tab=layers]').setAttribute('aria-pressed',show);
  $('layerBadge').setAttribute('aria-expanded',show);
  if(show) {drawPins();refreshSources();refreshEvidence(true);}
}
function applyLayers(key,value,layer) {
  if(key==='base') {
    if((value==='street')!==street)$('street').click();
    return;
  }
  if(key==='opacity') opacity[layer]=Math.min(1,Math.max(0,value));
  else if(key==='preset') {
    Object.assign(layers,preset(value));
    for(const k of Object.keys(opacity))if(layers[k]&&!opacity[k])opacity[k]=initialOpacity[k];
  } else {
    layers[key]=value;
    if(value&&opacity[key]===0)opacity[key]=initialOpacity[key];
  }
  storeLayers();
  if(!snapshot?.layers)for(const src of Object.values(providers))if(!src.active())resetSource(src);
  if(['preset','labels','route'].includes(key)||layer==='route')drawLine();
  drawPins();refreshSources();
}
const updateLayers=createLayers($('layerDock'),{onChange:applyLayers,onClose:()=>toggleDock(false),
  onPreset:name=>applyLayers('preset',name)});
const governanceSlot=text('div','');
$('layerDock').querySelector('.lm-presets').after(governanceSlot);
governanceSlot.hidden=true;
const showEvidence=mountGovernance(governanceSlot);
let checking=false,checkAt=0,proof;
async function refreshEvidence(force=false) {
  governanceSlot.hidden=!snapshot?.layers;
  if(!snapshot?.layers||past||$('layerDock').hidden)return;
  if(proof?.runId!==snapshot.layers.runId)showEvidence(null);
  else showEvidence(proof);
  if(checking||(!force&&Date.now()<checkAt))return;
  checking=true;
  try {
    const res=await fetch('/api/layer-evidence',{cache:'no-store',signal:AbortSignal.timeout(12000)});
    const result=await res.json();
    proof=res.ok && result.release===snapshot?.release && result.runId===snapshot?.layers?.runId ? result:null;
  } catch {proof=null;}
  finally {
    checking=false;checkAt=Date.now()+(proof?15000:3000);
    showEvidence(proof);
  }
}
let interval=0,forecastImage,forecastLayer,previousGrid,previousLine,previousFrame,stats;
const showForecast=forecastControl($('forecastPanel'),i=>{interval=i;drawPins();},focus);
function updateForecast(visible,now) {
  const grid=feed('forecast');
  const frame=visible&&enabled('forecast')?frameAt(grid,interval,now):null;
  const line=enabled('route')?route?.line:null;
  if(previousFrame!==frame||previousLine!==line) {
    stats=exposure(grid,frame,line);
    previousLine=line;
  }
  if(previousFrame!==frame || previousGrid!==grid) {
    if(forecastLayer)map.removeLayer(forecastLayer);
    forecastLayer=null;
    forecastImage=frame?raster(grid,frame):null;
    if(forecastImage) {
      const {south,west,north,east,flat}=forecastImage;
      forecastLayer=L.imageOverlay(flat,[[south,west],[north,east]],{
        opacity:opacity.forecast,interactive:false,zIndex:3,className:'forecast-grid',
        attribution:'香港天文台 · 降雨临近预报'}).addTo(map);
    }
    previousFrame=frame;previousGrid=grid;
  }
  if(forecastLayer)forecastLayer.setOpacity(opacity.forecast);
  showForecast(grid,interval,stats,now,Boolean(visible&&enabled('forecast')));
  const indicator=$('routeRain');
  if(indicator) {
    indicator.hidden=!frame||!stats;
    if(!indicator.hidden)indicator.textContent='预报至 '+time(frame.end*1000).slice(0,5)+' · '+
      (stats.maximum===null?'沿线暂无覆盖':'沿线最高 '+stats.maximum+' mm · 覆盖 '+stats.coverage+'%');
  }
}
$('layerBadge').onclick=()=>toggleDock($('layerDock').hidden);
window.addEventListener('keydown',e=>{if(e.key==='Escape')toggleDock(false);});
window.addEventListener('toc-contact',()=>toggleDock(false));
$('team').addEventListener('click',()=>toggleDock(false));
let lastGoogle='';
function paintLayers(items,radar) {
  const weather=feed('weather'),air=feed('sky'),now=Date.now()/1000;
  const counts={tak:0,sites:0,sky:0,weather:0,route:route&&enabled('route')?1:0};
  for(const item of items)counts[item.layer]++;
  const note={idle:'读取中',disabled:'未配置',limited:'请求受限',stale:'数据已过期',unavailable:'暂不可用'};
  const skyNote=air.status==='synthetic'?'演练样例 · 非实时':counts.sky?'OpenSky · '+time(air.snapshot*1000):
    note[air.status]||(air.aircraft?.length?'观测已过期':'暂无观测');
  const stations=items.filter(i=>i.layer==='weather');
  const obs=stations.length?Math.max(...stations.map(i=>i.observed)):0;
  const weatherNote=obs?'香港天文台 · '+time(obs*1000)+(weather.layerStatus==='degraded'?' · 已降级':''):note[weather.status]||'暂无有效观测';
  const radarNote=weather.radar?.status==='disabled'?'未配置':radarFailure?'瓦片部分不可用':radar?'RainViewer · '+time(weather.radar.time*1000):
    note[weather.radar?.status]||'无有效帧';
  const visible=snapshot&&!past;
  $('layerBadge').hidden=!visible;
  if(!visible){toggleDock(false);proof=null;showEvidence(null);return;}
  const labels=[];
  if(enabled('tak'))labels.push('人员 '+counts.tak);
  if(enabled('sky'))labels.push((air.status==='synthetic'?'演练飞机 ':'飞机 ')+counts.sky);
  if(enabled('weather'))labels.push('气象 '+counts.weather);
  if(mapConfig.cotExercise && $('replayCot')) {
    $('replayCot').textContent=visibleTak().length?'更新演练点':'载入演练点';
  }
  if(radar)labels.push('雷达');
  $('layerBadge').textContent=labels.length?labels.join('  ·  '):'地图图层';
  if($('layerDock').hidden)return;
  const warnings=weather.time && now-weather.time<1800 ? weather.warnings||[]:[];
  updateLayers({layers,opacity,base:street?'street':'satellite',counts,notes:{
    tak:sourceLabels[tak.state]+(tak.layerStatus==='expired'?' · 已过期':tak.layerStatus==='unavailable'?' · 不可用':''),sky:skyNote,weather:weatherNote,radar:radarNote,
    forecast:forecastImage?time(feed('forecast').issued*1000)+' 发布'+(feed('forecast').status==='cached'?' · 缓存':''):
      ({loading:'载入中',unavailable:'暂不可用',idle:'等待读取'})[feed('forecast').status]||'预报已过期'},
    warnings,condition:weather.time&&now-weather.time<1800?weather.condition:null});
  const key=JSON.stringify([!!mapConfig.googleBrowserKey,origin,target,via]);
  if(key!==lastGoogle&&$('googleLayerSlot')) {
    lastGoogle=key;
    $('googleLayerSlot').replaceChildren(googleControls(origin&&target&&route?{origin,destination:target,via}:null,mapConfig.googleBrowserKey));
  }
}
const status={assigned:'待接单',acknowledged:'已接单',declined:'已拒绝',completed:'已完成',cancelled:'已取消'};
const names={clearwater:'清水湾政警沙盘',scenario:'决策研判',process:'流程监控',evaluation:'AIP 评测',task:'接驳任务',routes:'路线规划',layers:'地图图层',tak:'现场协作',review:'决策复盘'};
const sourceLabels={exercise:'CoT 隔离演练',disabled:'未启用',unconfigured:'未配置',unavailable:'连接中断',configured:'已配置'};
let mapConfig={}, chosenPerson=null, mapTouched=false, clearwaterState=null, clearwaterBusy=false;
async function refreshClearwater() {
  if(!mapConfig.clearwater) return;
  try {
    const r=await fetch('/api/clearwater/summary',{cache:'no-store',signal:AbortSignal.timeout(6500)});
    if(r.ok) clearwaterState=await r.json();
  } catch {}
}
async function mutateClearwater(path,payload) {
  if(clearwaterBusy) return;
  clearwaterBusy=true;render();
  try {
    const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json','X-Toc-Drill':'synthetic'},
      body:JSON.stringify(payload),signal:AbortSignal.timeout(10000)});
    const data=await r.json();
    if(!r.ok) throw Error(typeof data.detail==='string'?data.detail:'政警沙盘操作未确认');
    clearwaterState=data;
    flash('清水湾政警沙盘已更新 · Wave '+data.currentWave);
  } catch(e) {flash(e.message);}
  finally {clearwaterBusy=false;await sync();drawLine();render();}
}
fetch('/api/map-config').then(r=>r.json()).then(async config=>{
  mapConfig=config;
  if(config.clearwater) {
    if($('eventTitle')) $('eventTitle').textContent='富途女子冠军赛 · 清水湾';
    map.setView([22.298,114.282],13);
    await refreshClearwater();
    tab='clearwater';
  }
  if(['routes','tak','clearwater'].includes(tab)) render();
  if(snapshot){drawLine();drawPins();}
}).catch(()=>{});
let custom=false;
let snapshot=null, tak={state:'disabled',entities:[]}, selected, tab='task', past=null;
let route, routeRequest, origin, target, picking=false, planText='', routeKey, timer, loading=false;
let baseline, street=preferences.street, via, editing=false;
let viewer, mode, markersKey, routeExpires=0, syncAt=0;
const map=L.map('flat',{zoomControl:false,preferCanvas:true}).setView([22.35,114.08],11);
const satelliteTiles=L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  {maxZoom:18,attribution:'© Esri, Maxar, Earthstar Geographics'});
const streetTiles=L.tileLayer(streetMap,{maxZoom:18,attribution:streetCredit}).addTo(map);
streetTiles.on('tileerror',()=>{if(street) flash('部分街道底图未加载，可切换卫星图');});
$('street').onclick=()=>{
  street=!street;
  map.removeLayer(street?satelliteTiles:streetTiles);
  (street?streetTiles:satelliteTiles).addTo(map);
  viewer?.setStreet(street);
  $('street').textContent=street?'街道':'卫星';
  $('street').setAttribute('aria-pressed',street);
  storeLayers();drawLine();drawPins();
};
new ResizeObserver(()=>map.invalidateSize({animate:false})).observe($('flat'));
const geometry=L.layerGroup().addTo(map), pins=L.layerGroup().addTo(map);
const task=()=>snapshot?.tasks.find(t=>t.id===selected);
const station=id=>snapshot?.sites.find(s=>s.id===id);
const coords=item=>item && [item.latitude,item.longitude];
const visibleTak=()=>snapshot && !past ? locations(snapshot,tak,Date.now()) : [];
function flash(label) {
  clearTimeout(timer);
  $('notice').hidden=false;
  $('notice').textContent=label;
  timer=setTimeout(()=>$('notice').hidden=true,4800);
}
function focus(point) {
  if ($('globe').classList.contains('warming')) {
    mapTouched=true;
    map.setView(point,15,{animate:false});
  }
  if (viewer) viewer.focus(...point,14);
  else map.setView(point,15);
}
function fit() {
  if (!route || past) {
    viewer?.focus(22.35,114.08,11);
    map.setView([22.35,114.08],11);
    return;
  }
  const line=baseline?[...route.line,...baseline.line]:route.line;
  if (viewer) viewer.fit(line);
  map.fitBounds(line,{paddingTopLeft:[85,65],paddingBottomRight:[30,80],animate:false});
}
function drawLine() {
  geometry.clearLayers();
  if (mapConfig.clearwater && !past && layers.route && opacity.route>0) {
    const cwColor = CONTROL_MODE_COLORS[clearwaterState?.pressure?.controlMode] || '#59ffe3';
    L.polyline(CLEARWATER_CORRIDOR_COORDS,{weight:7,opacity:opacity.route*0.85,color:'#09202e',interactive:false}).addTo(geometry);
    L.polyline(CLEARWATER_CORRIDOR_COORDS,{weight:4,opacity:opacity.route,color:cwColor,dashArray:clearwaterState?.pressure?.controlMode==='open'?null:'8 6',interactive:false}).addTo(geometry);
  }
  const line=layers.route && opacity.route>0 && !past && route?.line;
  const original=line && routeChange(baseline,route) && baseline.line;
  if (original) L.polyline(original,{weight:8,opacity:opacity.route,color:'#ed6928',interactive:false}).addTo(geometry);
  if (line) {
    L.polyline(line,{weight:7,opacity:opacity.route,color:street?'#fff':'#0d3847',interactive:false}).addTo(geometry);
    L.polyline(line,{weight:5,opacity:opacity.route,color:street?'#1455da':'#69ffdb',interactive:false}).addTo(geometry);
  }
  const enabled=layers.route && opacity.route>0 && !past;
  const ends={origin:enabled && origin,destination:enabled && target};
  if (enabled) for (const [point,name] of [[origin,'A'],[target,'B']]) {
    if (point) L.circleMarker(point,{radius:6,color:'#ffcd86',opacity:opacity.route,interactive:false}).bindTooltip(name,{permanent:layers.labels,opacity:opacity.route}).addTo(geometry);
  }
  if(enabled && via) {
    const pin=L.marker(via,{draggable:true,opacity:opacity.route,icon:L.divIcon({className:'via-pin',html:'经',iconSize:[28,28]})});
    pin.on('dragend',()=>{
      const point=pin.getLatLng();
      plan(origin,target,false,true,[point.lat,point.lng]);
    }).addTo(geometry);
  }
  viewer?.setRoute({...ends,line,original,via:enabled && via,visible:enabled,opacity:opacity.route,labels:layers.labels});
}
function selectPin(item) {
  if(item.layer==='weather'||item.layer==='sky') {
    const {name,detail}=markerCaption(item);
    if(item.layer==='weather') {
      const parts=[name,'香港天文台'];
      if(Number.isFinite(item.temperature))parts.push(item.temperature+'°C（'+time(item.temperatureAt*1000)+'）');
      if(Number.isFinite(item.rain))parts.push('过去一小时 '+item.rain+' mm（'+time(item.rainAt*1000)+'）');
      flash(parts.join(' · '));
    } else flash(name+' · '+detail+' · '+time(item.observed*1000)+(item.synthetic?' · 合成演练':' · OpenSky'));
    return true;
  }
  // Personnel gestures never become a route or a Google waypoint.
  if(item.linked || item.personId) {
    const current=visibleTak().find(p=>p.cotUid===item.cotUid && p.personId===item.personId);
    const personId=current && linkedPerson(current,snapshot.members);
    if(!personId) {flash('该位置已失效或人员不可联系');return true;}
    chosenPerson=personId;
    drawPins();
    window.dispatchEvent(new CustomEvent('toc-contact',{detail:{personId}}));
    return true;
  }
  if (!item.site && !item.observed) {
    open('tak');flash('该观测未绑定人员，无法直接联系');return true;
  }
  if (picking || editing) return pick(coords(item));
  if (item.site) { open('routes'); focus(coords(item)); return true; }
  open('tak');
  focus(coords(item));
  return true;
}
window.addEventListener('toc-locate',({detail})=>{
  if(!snapshot || past || !detail?.personId) return;
  const current=visibleTak().find(item=>linkedPerson(item,snapshot.members)===detail.personId);
  if(!current) {flash('暂无此人的有效位置');return;}
  layers.tak=true;opacity.tak=opacity.tak||1;
  chosenPerson=detail.personId;
  drawPins();
  focus(coords(current));

});
let flatMarkers=[];
function declutter() {
  const reserved=[];
  for(const {item,node} of flatMarkers) {
    const p=map.latLngToContainerPoint(coords(item));
    const taken=reserved.some(q=>Math.abs(p.x-q.x)<105 && Math.abs(p.y-q.y)<51);
    const show=layers.labels && (!taken || item.linked);
    node.dataset.labels=String(Boolean(show));
    if(show)reserved.push(p);
  }
}
map.on('zoomend moveend resize',declutter);
function drawPins() {
  const items=[], now=Date.now()/1000;
  const visible=Boolean(snapshot&&!past);
  if(visible && enabled('tak')) for(const item of visibleTak()) {
    const linked=linkedPerson(item,snapshot.members);
    items.push({...item,layer:'tak',linked,chosen:Boolean(linked && linked===chosenPerson)});
  }
  if(visible && enabled('sites')) for(const item of snapshot.sites) {
    if (Number.isFinite(item.latitude) && Number.isFinite(item.longitude))
      items.push({...item,layer:'sites',site:true,callsign:item.name,color:'#efffff'});
  }
  if(visible && enabled('sky')) for(const item of freshPoints(feed('sky').aircraft,now))
    items.push({...item,layer:'sky',color:'#96dbff'});
  if(visible && enabled('weather')) for(const item of freshPoints(feed('weather').stations,now).sort((a,b)=>(b.rain||0)-(a.rain||0)))
    items.push({...item,layer:'weather',color:item.rain>0?'#92f9a5':'#99ddff'});
  const radar=visible&&enabled('radar')?radarTemplate(activeRadar(feed('weather').radar,now)):'';
  const roads=!street&&layers.streetLabels;
  updateForecast(visible,now);
  paintLayers(items,radar);
  const signature=JSON.stringify([items,radar,roads,opacity,layers.labels,forecastImage?.key]);
  if(signature===markersKey)return;
  markersKey=signature;
  paintRaster(radar,roads);
  pins.clearLayers();
  flatMarkers=[];
  for(const item of items) {
    const alpha=opacity[item.layer];
    if(item.linked || item.layer==='sky'||item.layer==='weather') {
      const node=markerButton(item,selectPin,layers.labels);
      flatMarkers.push({item,node});
      const marker=L.marker(coords(item),{keyboard:false,interactive:false,opacity:alpha,
        zIndexOffset:item.linked?3200:item.layer==='sky'?1700:0,
        icon:L.divIcon({className:'operator-marker',html:node,iconSize:[0,0],iconAnchor:[0,0]})});
      L.DomEvent.disableClickPropagation(node);
      marker.addTo(pins);
      continue;
    }
    const node=text('span',item.callsign);
    L.circleMarker(coords(item),{radius:6,color:item.color,opacity:alpha,fillOpacity:alpha*.8,bubblingMouseEvents:false}).addTo(pins)
      .bindTooltip(node,{permanent:layers.labels,direction:'top',opacity:alpha}).on('click',()=>selectPin(item));
  }
  declutter();
  viewer?.update({items,opacity,labels:layers.labels,streetLabels:roads,radarUrl:radar,forecastImage});
}
async function switchMap(use3d) {
  const prior=$('globe').classList.contains('warming')?null:viewer?.view();
  mapTouched=false;
  mode?.abort();
  viewer=null;
  const controller=new AbortController();
  mode=controller;
  $('globe').hidden=!use3d;
  $('globe').classList.toggle('warming',use3d);
  $('mapLoading').hidden=!use3d;
  $('dim').textContent=use3d?'2D':'3D';
  if (!use3d) {
    if (prior) map.setView(prior.center,prior.zoom,{animate:false});
    map.invalidateSize();
    return;
  }
  const ready=()=>{
    if(controller.signal.aborted) return;
    clearTimeout(deadline);
    if(mapTouched && viewer) {
      const center=map.getCenter();
      viewer.focus(center.lat,center.lng,map.getZoom());
      mapTouched=false;
    }
    $('globe').classList.remove('warming');
    $('mapLoading').hidden=true;
  };
  const deadline=setTimeout(()=>failed(),30000);
  controller.signal.addEventListener('abort',()=>clearTimeout(deadline),{once:true});
  const failed=()=>{
    if (!controller.signal.aborted) {
      switchMap(false);
      flash('三维地图不可用，已返回二维');
    }
  };
  try {
    const center=map.getCenter();
    const next=await openTerrain($('globe'),{center:[center.lat,center.lng],zoom:map.getZoom(),
      street,makePersonPin:markerButton,onReady:ready,signal:controller.signal,onError:()=>queueMicrotask(failed),onSelect:selectPin,onPick:pick});
    if (controller.signal.aborted) return;
    viewer=next;
    viewer.setStreet(street);
    markersKey=null;
    drawPins();
    drawLine();
    if (route && !mapTouched) fit();
  } catch {failed();}
}
function touchMap() {
  if ($('globe').classList.contains('warming')) mapTouched=true;
}
map.on('dragstart',touchMap);
$('flat').addEventListener('wheel',touchMap,{passive:true});
$('flat').addEventListener('touchmove',touchMap,{passive:true});
$('dim').onclick=()=>switchMap($('globe').hidden);
$('fit').onclick=fit;
for(const [id,dir] of [['zoomIn',1],['zoomOut',-1]]) $(id).onclick=()=>{
  if(viewer&&!$('globe').classList.contains('warming')) viewer.zoomBy(dir);
  else {touchMap();map.setZoom(map.getZoom()+dir);}
};
function clearPlan() {
  baseline=via=null;editing=false;
  routeRequest?.abort();
  routeRequest=route=origin=target=null;
  picking=custom=false;
  planText='';
  drawLine();
}
async function plan(from,to,autoFit=true,manual=false,through=null) {
  const previous=manual && route ? {route,origin,target,via,baseline,custom,routeExpires} : null;
  const saved=manual?baseline:null;
  clearPlan();
  baseline=saved;
  custom=manual;
  if (!from || !to || past) return;
  layers.route=true;
  origin=from;
  target=to;
  const active=new AbortController();
  routeRequest=active;
  planText='计算中…';
  render();
  const point=([latitude,longitude])=>({latitude,longitude});
  try {
    const r=await fetch('/api/route',{method:'POST',headers:{'Content-Type':'application/json'},
      signal:AbortSignal.any([active.signal,AbortSignal.timeout(6000)]),
      body:JSON.stringify({origin:point(from),destination:point(to),via:through?point(through):null,
        revision:task()?.proposals && JSON.stringify([from,to])===JSON.stringify(endpoints())?task().revision:null})});
    const data=await r.json();
    if (!r.ok) throw new Error(typeof data.detail==='string'?data.detail:'请选择香港路网内的道路');
    if (active.signal.aborted) return;
    const best=data.routes[0];
    route={...best,requestedVia:through,line:best.coordinates.map(([lon,lat])=>[lat,lon]),planned:data.planned_at,alternatives:data.routes};
    via=best.via||null;
    if(!manual) baseline=route;
    routeExpires=Date.now()+data.ttl_seconds*1000;
    route.expires=routeExpires;
    route.requestId=crypto.randomUUID();
    planText='';
    drawLine();
    if (autoFit) fit();
  } catch(error) {
    if (active.signal.aborted) return;
    if(previous && previous.routeExpires>Date.now()) {
      ({route,origin,target,via,baseline,custom,routeExpires}=previous);
      drawLine();
    }
    planText=error.message;
    flash(planText);
  } finally {
    if (routeRequest===active) {routeRequest=null;render();}
  }
}
function endpoints() {
  const t=task();
  return [coords(station(t?.originSiteId)),coords(station(t?.destinationSiteId))];
}
function pick(point) {
  if (editing && !past) {
    plan(origin,target,true,true,point);
    return true;
  }
  if (!picking || past) return false;
  if (!origin) {
    origin=point;
    planText='请在地图上选择终点 B';
    drawLine(); render();
  } else plan(origin,point,true,true);
  return true;
}
map.on('click',e=>pick([e.latlng.lat,e.latlng.lng]));
let submitting=false, nextRefresh=false;
const label={approved:'已批准 · 未下发',pending:'待审阅',expired:'已过期',superseded:'任务已变化',rejected:'已驳回'};
const currentPlan=()=>task()?.proposals?.find(p=>p.state==='approved');
const selectedPlan=()=>task()?.proposals?.find(p=>p.id===route?.proposal);
async function reviewAction(path,data) {
  if (submitting || past || !task()) return;
  submitting=true;render();
  try {
    const r=await fetch('/api/route-proposals'+path,{method:'POST',headers:{
      'Content-Type':'application/json','X-Toc-Drill':'synthetic'},body:JSON.stringify(data),
      signal:AbortSignal.timeout(8000)});
    const result=await r.json();
    if(!r.ok) throw Error(typeof result.detail==='string'?result.detail:'提交内容不完整');
    flash('Foundry · '+label[result.reviewState]);
  } catch(e) {flash(e.message);}
  finally {submitting=false;render();sync();}
}
async function loadProposal(item,autoFit=true) {
  if(!item || past || !['approved','pending'].includes(item.state)) return;
  const saved=baseline;
  clearPlan();
  baseline=saved;
  const active=routeRequest=new AbortController();
  planText='读取 Foundry 路线…';render();
  try {
    const r=await fetch('/api/route-proposals/'+item.id,{signal:AbortSignal.any([active.signal,AbortSignal.timeout(5000)])});
    const data=await r.json();
    if(active.signal.aborted) return;
    if(!r.ok || data.revision!==task()?.revision || data.digest!==item.routeDigest ||
        Date.parse(item.validUntil)<=Date.now()) throw Error('方案已变化，请重新同步');
    [origin,target]=endpoints();
    const best=data.route;
    via=best.via||null;
    layers.route=true;
    routeExpires=Date.parse(item.validUntil);
    route={...best,line:best.coordinates.map(([lon,lat])=>[lat,lon]),planned:item.plannedAt,
      candidates:data.candidates,digest:data.digest,expires:routeExpires,proposal:item.id,alternatives:[]};
    custom=item.state!=='approved';
    if(!custom) baseline=route;
    planText='';
    drawLine();
    if(autoFit) fit();
  } catch(e) {
    if(!active.signal.aborted) planText=e.message;
  } finally {
    if(routeRequest===active) {routeRequest=null;render();}
  }
}
function routePanel(t,body) {
  const plans=t.proposals;
  if(!plans) return;
  const selected=selectedPlan();
  const pending=plans.filter(p=>p.state==='pending');
  const active=currentPlan();
  const action=(name,fn,cls='')=>{
    const el=button(name,fn,cls);
    el.disabled=submitting||!!routeRequest||picking||editing;
    return el;
  };
  const panel=text('article','','route-review');
  panel.append(text('b','路线审阅　/　任务 v'+t.revision));
  if(t.pendingDriverId || t.dispatchState!=='acknowledged') {
    panel.append(text('p','交接中或尚未接单，暂不可提交。','warn'));
  } else if(selected?.state==='pending') {
    const decide=decision=>{
      if(confirm((decision==='approve'?'批准':'驳回')+'此路线？仅写入演练记录，不会通知现场。'))
        reviewAction('/'+selected.id,{revision:selected.revision,decision});
    };
    panel.append(text('p','正在审阅 '+selected.id.slice(0,8)+' · '+time(selected.validUntil)+' 失效','warn'),
      ...(!route.candidates||route.candidates.includes('ApproveShuttleRoute')?[action('批准路线',()=>decide('approve'),'approve')]:[]),
      ...(!route.candidates||route.candidates.includes('RejectShuttleRoute')?[action('驳回',()=>decide('reject'))]:[]));
    if(!route.candidates?.length && t.candidates) panel.append(text('p','流程暂不允许审阅','warn'));
  } else if(route?.digest && !selected && !pending.some(p=>p.routeDigest===route.digest)) {
    if(JSON.stringify([origin,target])===JSON.stringify(endpoints())) {
      const viaPoint=route.requestedVia;
      panel.append(action('提交路线审阅',()=>reviewAction('',{revision:t.revision,digest:route.digest,nonce:route.requestId,
        via:viaPoint?{latitude:viaPoint[0],longitude:viaPoint[1]}:null}),'approve'));
    } else panel.append(text('p','自选起终点仅供预览。请按任务重算后添加途经点。','warn'));
  }
  if(active) panel.append(pair('已批准 · 未下发',time(active.validUntil)+' 到期','ok'));
  for (const item of pending) {
    if(item.id!==selected?.id) panel.append(action('查看方案 · '+(item.meters/1000).toFixed(1)+' km · '+time(item.plannedAt),
      ()=>loadProposal(item),'inspect'));
  }
  if(active && active.id!==selected?.id) panel.append(action('返回已批准路线',()=>loadProposal(active)));
  if(!pending.length && !active) panel.append(text('p','当前无有效批准路线 · 地图仅供预览'));
  body.append(panel);
}

function selectTask(id) {
  selected=id;
  past=null;
  clearPlan();
  const [from,to]=endpoints();
  routeKey=JSON.stringify([id,task()?.revision,from,to]);
  if (currentPlan()) loadProposal(currentPlan());
  else if (from && to) plan(from,to);
  drawPins(); render();
}
let evidence;
async function readEvaluation() {
  evidence=null;render();
  try {
    const res=await fetch('/api/route-evaluation',{cache:'no-store',signal:AbortSignal.timeout(6500)});
    if(!res.ok) throw Error();
    evidence=await res.json();
  } catch {evidence={state:'unavailable'};}
  if(tab==='evaluation') render();
}
function evaluationPanel(body,t) {
  const stages={preview:'路线预览',review:'待审阅',approved:'已批准',handoff:'人员交接',awaiting_acceptance:'待接单'};
  body.append(text('small','TocOperations · '+snapshot.release.slice(0,10)),
    group('Foundry Functions',pair('任务 v'+t.revision,stages[t.routeStatus]),
    text('p','PlanShuttleRoute · 路网计算'),text('p','ReadShuttleRouteBoard · 有效性'),
    text('p','ReadShuttleRoute · 路线核对')));
  if (!evidence) {body.append(text('p','正在读取 MDN Agents…'));return;}
  const e=evidence;
  if(e.state!=='verified') {
    body.append(text('p',({not_run:'此版本尚无回放',different_release:'评测与当前版本不一致',
      mismatch:'任务与评测绑定不一致'})[e.state]||'评测服务暂不可用','warn'));
  } else {
    body.append(group('MDN Agents · '+e.version,text('div',e.passed+' / '+e.count+' 通过','stat'),
      text('small',time(e.completed,true)+' · 历史回放'),
      ...e.rows.map(row=>pair('v'+row.revision+' · '+stages[row.status],row.passed?'通过':'失败',row.passed?'ok':'warn')),
      text('small','Run '+e.run)),
      group('Evolve · '+e.rounds+' 轮',text('p',e.result==='completed_no_better_candidate'?
        '未找到更优候选，保留基线。':e.result),text('small','Job '+e.job),
        text('p','演练采用确定性回放，未调用外部模型，未发布变更。')));
  }
  body.append(button('刷新评测',readEvaluation));
}
let processData,processRequest,lastProcess=0;
async function refreshProcess() {
  const t=task();
  if(processRequest || !t?.candidates || past || tab!=='process' || $('drawer').hidden) return;
  const active=processRequest=new AbortController();
  try {
    const response=await fetch('/api/machinery',{cache:'no-store',signal:AbortSignal.any([active.signal,AbortSignal.timeout(6000)])});
    if(!response.ok) throw Error();
    const data=await response.json();
    if(data.revision!==task()?.revision || data.release!==snapshot?.release) {
      processData=null;sync();return;
    }
    processData=data;
  } catch {processData={failed:true};}
  finally {
    processRequest=null;lastProcess=Date.now();
    if(tab==='process'&&!past) render();
  }
}
function open(name) {
  tab=name;
  $('drawer').hidden=false;
  if (name!=='routes') cancelPick();
  if(name==='evaluation') readEvaluation();
  if(name==='process') refreshProcess();
  if(name==='scenario') restoreComparison(render);
  render();
}
function cancelPick() {
  if (editing) {editing=false;planText='';}
  if (picking) restore();
}
function restore() {
  const saved=baseline;
  clearPlan();
  const [from,to]=endpoints();
  if(!saved || Date.now()>=saved.expires) return plan(from,to);
  origin=from;target=to;route=baseline=saved;routeExpires=saved.expires;
  drawLine();fit();render();
}
function close() {
  $('drawer').hidden=true;
  cancelPick();
  render();
}
$('close').onclick=close;
document.querySelectorAll('[data-tab]').forEach(btn=>btn.onclick=()=>{
  if(btn.dataset.tab==='layers'){toggleDock($('layerDock').hidden);return;}
  if(innerWidth<1150)toggleDock(false);
  if (!$('drawer').hidden && tab===btn.dataset.tab) close(); else open(btn.dataset.tab);
});
$('tasks').onchange=e=>selectTask(e.target.value);
function render() {
  const t=task();
  document.querySelectorAll('[data-tab]').forEach(btn=>btn.setAttribute('aria-pressed',btn.dataset.tab==='layers'?!$('layerDock').hidden:!$('drawer').hidden && tab===btn.dataset.tab));
  $('title').textContent=past?'历史事件':names[tab];
  $('tasks').hidden=tab!=='task'||!snapshot||snapshot.tasks.length<2||!!past;
  const body=$('content');
  body.replaceChildren();
  $('now').setAttribute('aria-pressed',!past);
  const blocked=Boolean(past || !snapshot);
  if (blocked!==document.body.classList.contains('reviewing')) {
    document.body.classList.toggle('reviewing',blocked);
    window.dispatchEvent(new Event('commandvisibility'));
  }
  $('clearwaterTab').hidden=!mapConfig.clearwater||!!past;
  const cwBadge=$('clearwaterBadge');
  if(cwBadge) {
    cwBadge.hidden=!mapConfig.clearwater||!!past;
    if(mapConfig.clearwater) {
      cwBadge.textContent=formatBadgeStatus(clearwaterState);
      const alertCount=(clearwaterState?.pressure?.spillbackVehicles||0)+(clearwaterState?.pressure?.teeTimeBreachCount||0);
      cwBadge.classList.toggle('alert',alertCount>0);
      cwBadge.onclick=()=>open('clearwater');
    }
  }
  $('scenarioTab').hidden=!t?.decisionDesk||!!past;
  $('processTab').hidden=!t?.candidates||!!past;
  $('evalTab').hidden=!t?.proposals||!!past;
  const pending=t?.proposals?.filter(p=>p.state==='pending').length||0;
  const badge=$('routeStatus');
  badge.hidden=!t?.proposals||!!past;
  badge.textContent=pending?'待审阅 '+pending:currentPlan()?'已批准 · 未下发':'路线预览';
  badge.classList.toggle('pending',pending>0);
  const events=timeline(t);
  $('events').replaceChildren(...events.map(event=>{
    const btn=button(event.title,()=>{
      past=event;clearPlan();drawPins();open('task');
    });
    btn.prepend(text('small',time(event.at)));
    btn.setAttribute('aria-pressed',past?.id===event.id);
    return btn;
  }));
  if (past) {
    toggleDock(false);
    body.append(text('small',time(past.at,true)+' · 只读'),text('h3',past.title),text('p',past.note),
      text('p','仅显示该节点的记录，已隐藏当前路线和现场定位。'),button('返回当前',()=>selectTask(selected),'primary'));
    return;
  }
  if (!snapshot) {body.append(text('p','等待 Foundry 授权数据…'));return;}
  if (tab==='clearwater' && mapConfig.clearwater) {
    renderClearwaterPanel(body,clearwaterState,{
      text,button,pair,group,time,busy:clearwaterBusy,
      onAction:mutateClearwater,
      onSelectTask:id=>{selectTask(id);open('task');},
    });
    return;
  }
  if (tab==='tak') {
    const active=visibleTak();
    if(mapConfig.cotExercise) {
      const load=button('载入演练人员位置',async()=>{
        load.disabled=true;
        try {
          const response=await fetch('/api/drill-cot',{method:'POST',headers:{'X-Toc-Drill':'synthetic'},signal:AbortSignal.timeout(20000)});
          if(!response.ok) throw Error();
          layers.tak=true;
          await sync();
          fit();
          flash(snapshot?.layers?'已提交 CoT · 等待 Pipeline 发布':'已提交合成 CoT · 以地图回读为准');
        } catch {flash('演练定位未确认，请刷新后核对');}
        finally {load.disabled=false;}
      });
      load.dataset.testid='load-cot';
      body.append(load,text('p','点击地图上的呼号可联系对应人员。演练点仅用于本机，未连接真机 ATAK。'));
    }
    body.append(pair(tak.state==='exercise'?'定位来源':'OpenTAKServer',sourceLabels[tak.state]),pair('有效位置',active.length),
      pair('Foundry 观测记录',snapshot.observations.length));
    if(!active.length) body.append(text('p','暂无有效位置，过期和冲突观测已隐藏。','warn'));
    for(const item of active) {
      const source=item.sourceSystem==='synthetic'?'CoT · 合成演练':item.cotUid?'Foundry':'TAK · 待关联';
      body.append(group(source+' · '+time(item.observedAt||item.time),button(item.callsign,()=>focus(coords(item)))));
    }
    for(const member of snapshot.members) body.append(group(member.callsign,pair('角色',member.role==='driver'?'司机':member.role),
      pair('成员状态',member.suspended?'暂停':'已登记')));
    for(const row of t?.receipts||[]) body.append(group((row.client||'Protocol X')+' · 设备收到',text('p',time(row.receivedAt,true)+' · 任务 v'+row.taskRevision)));
    return;
  }
  if (!t) {body.append(text('p','当前范围没有可见任务'));return;}
  if(tab==='scenario' && t.decisionDesk) {
    scenarioPanel(body,t,{render,sync,text,button,pair,group,time,layers:snapshot.layers});
    return;
  }
  if(tab==='process' && t.candidates) {
    const visible=processData?.failed||processData?.revision===t.revision?processData:null;
    processPanel(body,visible,{time,text,pair,button,group,open,refreshProcess});
    return;
  }
  if(tab==='evaluation' && t.proposals) {evaluationPanel(body,t);return;}
  if(tab==='review') {
    for (const decision of [...t.decisions].sort((a,b)=>Date.parse(b.approvedAt)-Date.parse(a.approvedAt))) {
      const meta=decision.judgment?.expectedMetrics;
      const heading=decision.name+(meta?.selection?' · 方案 '+meta.selection:'');
      const section=group(heading,text('small',time(decision.approvedAt,true)+' · 审批记录'));
      if(meta?.pickupAt) {
        section.append(pair('计划出发',time(meta.pickupAt,true)),text('p',decision.judgment.reason),
          text('small','Scenario '+decision.scenarioId.slice(0,8)+' · v'+meta.taskRevision));
      }
      if(meta?.evidenceId && /^[a-f0-9-]{36}$/.test(meta.evidenceId)) {
        const inspect=button('核对原始研判',async()=>{
          inspect.disabled=true;
          try {
            const response=await fetch('/api/decisions/comparison/'+meta.evidenceId,{cache:'no-store'});
            if(!response.ok) throw Error();
            const evidence=await response.json();
            if(!evidence.plan.options.some(o=>o.id===decision.scenarioId&&o.code===meta.selection)) throw Error();
            inspect.replaceWith(text('p','规则建议 '+(evidence.plan.preferred||'暂缓')+' · 模型建议 '+
              (evidence.advice?.pick||'无')+' · 人工选择 '+meta.selection),
              text('p',evidence.advice?.reason||'仅规则分析'),text('small','Agent 事件 '+evidence.agentEvent.slice(0,8)));
          } catch {inspect.textContent='原会话证据不可用';}
        });
        section.append(inspect);
      }
      const m=decision.outcome?.actualMetrics;
      if(m) section.append(pair('预计用时',m.expectedMinutes+' 分钟'),pair('合成观测',m.actualMinutes+' 分钟'),
        text('div','差异 '+m.deltaMinutes+' 分钟','stat'),text('p',decision.outcome.lesson));
      else if(t.decisionDesk) section.append(button(decision.state==='ready_for_review'?'去复核现场回报':'查看反馈状态',()=>open('scenario')));
      body.append(section);
    }
    for(const item of t.proposals||[]) {
      body.append(group('路线 '+item.id.slice(0,8), pair('当前状态',label[item.state]),
        pair('提交时任务','v'+item.taskRevision),pair('距离 / 用时',(item.meters/1000).toFixed(1)+' km / '+Math.ceil(item.seconds/60)+' 分钟'),
        text('small',time(item.plannedAt,true)+' · '+(item.reviewedAt?'已审阅 '+time(item.reviewedAt):'未审阅'))));
    }
    if(!t.decisions.length && !t.proposals?.length) body.append(text('p','暂无决策记录'));
    return;
  }
  const [from,to]=endpoints();
  if(tab==='routes') {
    routePanel(t,body);
    body.append(text('h3',picking?'选择路线':selectedPlan()?.state==='approved'?'已批准路线':selectedPlan()?'审阅路线':'驾驶路线'));
    if (from && to) body.append(button('按任务重算',()=>plan(from,to)));
    body.append(button('地图选点',()=>{const saved=baseline;clearPlan();baseline=saved;layers.route=true;picking=true;planText='请在地图上选择起点 A';render();}));
    if (route) {
      body.append(button(editing?'取消选点':via?'移动途经点':'添加途经点',()=>{
        editing=!editing;
        planText=editing?'点击地图选择途经道路，保留起点和终点':'';
        render();
      }));
      if (via) body.append(button('移除途经点',()=>plan(origin,target,true,true)));
      if (custom && baseline) body.append(button('恢复原路线',restore));
      const diff=routeChange(baseline,route);
      if (diff) {
        const delta=n=>(n>0?'+':'')+n;
        const roads=list=>list.map(name=>name.split(' ')[0]).join('、');
        body.append(group(selectedPlan()?'路线变更 · 待审阅':'路线变更 · 仅预览',
          pair('原路线', (baseline.meters/1000).toFixed(1)+' km · '+Math.ceil(baseline.seconds/60)+' 分钟','old-line'),
          pair('新路线',(route.meters/1000).toFixed(1)+' km · '+Math.ceil(route.seconds/60)+' 分钟','new-line'),
          text('p',delta((diff.meters/1000).toFixed(1))+' km · '+delta((diff.seconds/60).toFixed(1))+' 分钟'),
          text('p','新增道路　'+(roads(diff.added)||'无新增路名')),
          text('p','不再经过　'+(roads(diff.removed)||'无移除路名'))));
      } else if(custom) body.append(text('p',baseline?'与原路线重合':'自选路线 · 仅预览'));
      if (via) body.append(text('p','经停点已吸附到道路 · 二维图可拖动「经」重算'));
      body.append(text('div',(route.meters/1000).toFixed(1)+' km · '+Math.ceil(route.seconds/60)+' 分钟','stat'),
        text('p',(route.digest?'Foundry Function · OSRM · ':'本地 OSRM · ')+time(route.planned)),text('p','© OpenStreetMap contributors · 未计实时拥堵'));
      route.alternatives.forEach((r,i)=>body.append(button((i?'备选 '+i:'推荐')+' · '+Math.ceil(r.seconds/60)+' 分钟',()=>{
        route={...route,...r,requestId:crypto.randomUUID(),line:r.coordinates.map(([x,y])=>[y,x])};
        custom=true; editing=false;planText='';drawLine();fit();render();
      })));
      const rain=text('button','','rain-summary');
      rain.id='routeRain';rain.hidden=true;rain.onclick=()=>toggleDock(true);body.append(rain);
      updateForecast(!past&&!!snapshot,Date.now()/1000);
      body.append(button('查看全线',fit,'primary'),googleControls({origin,destination:target,via},mapConfig.googleBrowserKey));
      const names=(route.streets||[]).map(name=>name.split(' ')[0]);
      if(names.length) body.append(group('行经道路',text('p',names.join(' → '))));
    }
    if(!route && baseline && !routeRequest && !picking) body.append(button('恢复原路线',restore));
    if(picking) body.append(button('取消选点',restore));
    if(planText) body.append(text('p',planText,'warn'));
    return;
  }
  const driver=snapshot.members.find(m=>m.personId===t.driverId);
  const vehicle=snapshot.vehicles.find(v=>v.id===t.vehicleId);
  body.append(text('small',t.id+'  /  v'+t.revision),text('h3',t.title),pair('任务状态',status[t.dispatchState]||t.dispatchState,'ok'),
    pair('计划接驳',t.pickupAt?time(t.pickupAt,true):'未定'),pair('司机呼号',driver?.callsign),pair('车辆',vehicle?.callsign),
    pair('现场位置',t.driverId && visibleTak().some(p=>p.personId===t.driverId)?'有观测':'待核实'));
  if(t.serviceClass) {
    body.append(
      pair('车流编组',SERVICE_CLASS_LABELS[t.serviceClass]||t.serviceClass),
      pair('走廊管控态',HOLD_STATE_LABELS[t.corridorHoldState]||t.corridorHoldState||'正常驶入',
        t.corridorHoldState==='escorted_release'?'ok':t.corridorHoldState==='holding_outer'?'warn':''),
      ...(t.closedRoadPermitNo?[pair('禁区通行证',t.closedRoadPermitNo)]:[]),
      ...(t.teeTimeAt?[pair('官方 Tee-Time',time(t.teeTimeAt,true))]:[]),
    );
  }
  if(t.decisionDesk) body.append(button(t.decisions.some(d=>d.state==='ready_for_review')?'现场已反馈 · 去复核':'比较接驳方案',()=>open('scenario'),'process-link'));
  if(t.candidates) body.append(button(t.pendingDriverId?'交接待确认 · 查看流程':'查看流程与等待时间',()=>open('process'),'process-link'));
  if(t.proposals) body.append(pair('地图路线',selectedPlan()?label[selectedPlan().state]:'规划预览'));
  if(from && to) body.append(group('接驳路线',
    button(station(t.originSiteId).name,()=>focus(from)),button(station(t.destinationSiteId).name,()=>focus(to)),
    text('p',custom && !selectedPlan()?'自选路线预览中，任务地点未改变':route?(route.meters/1000).toFixed(1)+' km · 约 '+Math.ceil(route.seconds/60)+' 分钟 · 未计拥堵':planText||'未规划')));
  for (const item of t.requirements) body.append(group(item.question,
    text('p',item.owner+' · '+(item.status==='missing'?'缺少证据':item.status),'warn')));
  body.append(button('路线规划',()=>open('routes'),'primary'));
}
$('now').onclick=()=>selectTask(selected);
async function sync() {
  if (loading) {nextRefresh=true;return;}
  loading=true;syncAt=Date.now();
  const get = async path=>{
    const response=await fetch(path,{cache:'no-store',signal:AbortSignal.timeout(6500)});
    if(!response.ok) throw Error('读取失败');
    return response.json();
  };
  try {
    const data=await get('/api/situation');
    if(mapConfig.clearwater) await refreshClearwater();
    const feed=data.layers?{state:'exercise',layerStatus:data.layers.tak.layerStatus,entities:[]}:
      await get('/api/tak').catch(()=>({state:'unavailable',entities:[]}));
    const changed=JSON.stringify([data.tasks,data.sites,data.members,data.vehicles,data.observations,feed]) !==
      JSON.stringify([snapshot?.tasks,snapshot?.sites,snapshot?.members,snapshot?.vehicles,snapshot?.observations,tak]);
    snapshot=data;tak=feed;syncAt=Date.now();
    if(data.layers) {
      for(const [key,src] of Object.entries(providers)) {
        const next=data.layers[key==='forecast'?'nowcast':key];
        // Keep the raster stable across polls of the same verified snapshot.
        if(key==='forecast' && next.runId && src.value?.runId===next.runId &&
           src.value.layerStatus===next.layerStatus)continue;
        src.value=next;
      }
      tak={state:'exercise',layerStatus:data.layers.tak.layerStatus,entities:[]};
      refreshEvidence();
    }
    $('health').textContent='Foundry · '+time(data.captured);
    $('health').classList.remove('bad');
    if(changed) $('tasks').replaceChildren(...snapshot.tasks.map(t=>new Option(t.title,t.id)));
    const next=task()||data.tasks[0];
    if(past && next?.id===selected) {
      past=timeline(next).find(e=>e.id===past.id);
      if(!past) routeKey=null;
    }
    if(next && (next.id!==selected || !past) && routeKey!==JSON.stringify([next.id,next.revision,...endpoints()])) selectTask(next.id);
    else if(!next) {clearPlan();selected=past=routeKey=null;render();}
    else if(route?.proposal && !['approved','pending'].includes(selectedPlan()?.state)) {
      selectTask(next.id);
      flash('原方案已失效，已更新地图');
    } else if(changed) render();
    $('tasks').value=selected||'';
    drawPins();
  } catch {
    Object.values(providers).forEach(resetSource);
    processData=null;processRequest?.abort();
    snapshot=selected=past=routeKey=chosenPerson=null;
    tak={state:'unavailable',entities:[]};
    clearPlan();drawPins();render();
    $('health').classList.add('bad');
    $('health').textContent='Foundry · 已断开';
  } finally { loading=false;if(nextRefresh){nextRefresh=false;sync();} }
}
$('routeStatus').onclick=()=>open('routes');
window.addEventListener('taskchange',sync);
$('sync').onclick=sync;
function tick() {
  $('clock').textContent=time(Date.now())+' HKT';
  if (document.hidden) return;
  if (snapshot && !past) {
    if(tab==='scenario'&&expireComparison(snapshot?.layers)) render();
    if(Date.now()-lastProcess>=4000) refreshProcess();
    refreshSources();
    if(snapshot.layers&&!$('layerDock').hidden)refreshEvidence();
    let expired=false;
    for(const row of task()?.proposals||[]) {
      if(['pending','approved'].includes(row.state) && Date.parse(row.validUntil)<=Date.now()) {
        row.state='expired';expired=true;
      }
    }
    if(expired) {
      if(route?.proposal && selectedPlan()?.state==='expired') selectTask(selected);
      render();flash('路线有效期已到，请重新审阅');
    }
    const prior=markersKey;
    drawPins();
    if (prior!==markersKey && ['task','tak'].includes(tab)) render();
    if (baseline && Date.now()>=baseline.expires) {baseline=null;drawLine();render();}
    if (route && Date.now()>=routeExpires) plan(origin,target,false,custom,via);
  }
  if (Date.now()-syncAt>=(task()?.proposals?3500:10000)) sync();
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden){tick();sync();}});
if (innerWidth<=930) close();
tick(); setInterval(tick,1000);
switchMap(true);
