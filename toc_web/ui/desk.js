import {openTerrain} from '/maps/terrain.js';
import {locations,timeline} from './state.js';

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
const layers={sites:true,route:true,tak:true,sky:false};
let sky={status:'idle',aircraft:[]}, skyRequest, nextSky=0;
const aircraft=()=>layers.sky && snapshot && !past
  ? sky.aircraft.filter(item=>item.expires*1000>Date.now()) : [];
async function refreshSky() {
  if(!layers.sky || !snapshot || past || skyRequest || Date.now()<nextSky) return;
  const request=new AbortController();
  skyRequest=request;
  try {
    const r=await fetch('/api/opensky',{signal:AbortSignal.any([request.signal,AbortSignal.timeout(8000)])});
    if(!r.ok) throw Error();
    const data=await r.json();
    if(!request.signal.aborted) sky=data;
  } catch {
    if(!request.signal.aborted) sky={status:'unavailable',aircraft:[]};
  } finally {
    if(skyRequest===request) {
      skyRequest=null;
      nextSky=Date.now()+(sky.retry_in||60)*1000;
      drawPins();
      if(tab==='layers') render();
    }
  }
}
function resetSky() {
  skyRequest?.abort();
  skyRequest=null;
  nextSky=0;
  sky={status:'idle',aircraft:[]};
}
const status={assigned:'待接单',acknowledged:'已接单',declined:'已拒绝',completed:'已完成',cancelled:'已取消'};
const names={task:'接驳任务',routes:'路线规划',layers:'地图图层',tak:'现场协作',review:'决策复盘'};
const sourceLabels={disabled:'未启用',unconfigured:'未配置',unavailable:'连接中断',configured:'已配置'};
let custom=false;
let snapshot=null, tak={state:'disabled',entities:[]}, selected, tab='task', past=null;
let route, routeRequest, origin, target, picking=false, planText='', routeKey, timer, loading=false;
let viewer, mode, markersKey, routeExpires=0, syncAt=0;
const map=L.map('flat',{zoomControl:false,preferCanvas:true}).setView([22.35,114.08],11);
L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  {maxZoom:18,attribution:'© Esri, Maxar, Earthstar Geographics'}).addTo(map);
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
  if (viewer) viewer.focus(...point,14);
  else map.setView(point,15);
}
function fit() {
  if (!route || past) {
    viewer?.focus(22.35,114.08,11);
    map.setView([22.35,114.08],11);
    return;
  }
  const line=route.line;
  if (viewer) viewer.fit(line);
  map.fitBounds(line,{paddingTopLeft:[85,65],paddingBottomRight:[30,80],animate:false});
}
function drawLine() {
  geometry.clearLayers();
  const line=layers.route && !past && route?.line;
  if (line) {
    L.polyline(line,{weight:9,color:'#0d3847',interactive:false}).addTo(geometry);
    L.polyline(line,{weight:5,color:'#69ffdb',interactive:false}).addTo(geometry);
  }
  const enabled=layers.route && !past;
  const ends={origin:enabled && origin,destination:enabled && target};
  if (enabled) for (const [point,name] of [[origin,'A'],[target,'B']]) {
    if (point) L.circleMarker(point,{radius:6,color:'#ffcd86',interactive:false}).bindTooltip(name,{permanent:true}).addTo(geometry);
  }
  viewer?.setRoute({...ends,line});
}
function selectPin(item) {
  if (picking) return pick(coords(item));
  if (item.observed) {
    flash('OpenSky · '+item.callsign+' · '+time(item.observed*1000)+' · '+
      (item.ground?'地面':item.geometric_altitude==null?'几何高度未知':'几何高度 '+Math.round(item.geometric_altitude)+' m'));
    return true;
  }
  if (item.site) { open('routes'); focus(coords(item)); return true; }
  open('tak');
  focus(coords(item));
  return true;
}
function drawPins() {
  const items=[];
  if (layers.sites && snapshot && !past) for(const item of snapshot.sites) {
    if (Number.isFinite(item.latitude) && Number.isFinite(item.longitude))
      items.push({...item,site:true,callsign:item.name,color:'#efffff'});
  }
  if (layers.tak) items.push(...visibleTak());
  items.push(...aircraft().map(a=>({...a,color:'#96dbff'})));
  const signature=JSON.stringify(items);
  if (signature===markersKey) return;
  markersKey=signature;
  pins.clearLayers();
  for (const item of items) {
    const node=text('span',item.callsign);
    L.circleMarker(coords(item),{radius:6,color:item.color,fillOpacity:.8,bubblingMouseEvents:false}).addTo(pins)
      .bindTooltip(node,{permanent:true,direction:'top'}).on('click',()=>selectPin(item));
  }
  viewer?.update({items});
}
async function switchMap(use3d) {
  const prior=viewer?.view();
  mode?.abort();
  viewer=null;
  const controller=new AbortController();
  mode=controller;
  $('globe').hidden=!use3d;
  $('dim').textContent=use3d?'2D':'3D';
  if (!use3d) {
    if (prior) map.setView(prior.center,prior.zoom,{animate:false});
    map.invalidateSize();
    return;
  }
  const failed=()=>{
    if (!controller.signal.aborted) {
      switchMap(false);
      flash('三维地图不可用，已返回二维');
    }
  };
  try {
    const center=map.getCenter();
    const next=await openTerrain($('globe'),{center:[center.lat,center.lng],zoom:map.getZoom(),
      signal:controller.signal,onError:()=>queueMicrotask(failed),onSelect:selectPin,onPick:pick});
    if (controller.signal.aborted) return;
    viewer=next;
    markersKey=null;
    drawPins();
    drawLine();
    if (route) fit();
  } catch {failed();}
}
$('dim').onclick=()=>switchMap($('globe').hidden);
$('fit').onclick=fit;
for(const [id,dir] of [['zoomIn',1],['zoomOut',-1]]) $(id).onclick=()=>viewer?viewer.zoomBy(dir):map.setZoom(map.getZoom()+dir);
function clearPlan() {
  routeRequest?.abort();
  routeRequest=route=origin=target=null;
  picking=custom=false;
  planText='';
  drawLine();
}
async function plan(from,to,autoFit=true,manual=false) {
  clearPlan();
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
      body:JSON.stringify({origin:point(from),destination:point(to)})});
    const data=await r.json();
    if (!r.ok) throw new Error(typeof data.detail==='string'?data.detail:'请选择香港路网内的道路');
    if (active.signal.aborted) return;
    const best=data.routes[0];
    route={...best,line:best.coordinates.map(([lon,lat])=>[lat,lon]),planned:data.planned_at,alternatives:data.routes};
    routeExpires=Date.now()+data.ttl_seconds*1000;
    planText='';
    drawLine();
    if (autoFit) fit();
  } catch(error) {
    if (active.signal.aborted) return;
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
  if (!picking || past) return false;
  if (!origin) {
    origin=point;
    planText='请在地图上选择终点 B';
    drawLine(); render();
  } else plan(origin,point,true,true);
  return true;
}
map.on('click',e=>pick([e.latlng.lat,e.latlng.lng]));
function selectTask(id) {
  selected=id;
  past=null;
  clearPlan();
  const [from,to]=endpoints();
  routeKey=JSON.stringify([id,task()?.revision,from,to]);
  if (from && to) plan(from,to);
  drawPins(); render();
}
function open(name) {
  tab=name;
  $('drawer').hidden=false;
  if (name!=='routes' && picking) clearPlan();
  render();
}
function close() {
  $('drawer').hidden=true;
  if (picking) clearPlan();
  render();
}
$('close').onclick=close;
document.querySelectorAll('[data-tab]').forEach(btn=>btn.onclick=()=>{
  if (!$('drawer').hidden && tab===btn.dataset.tab) close(); else open(btn.dataset.tab);
});
$('tasks').onchange=e=>selectTask(e.target.value);
function render() {
  const t=task();
  document.querySelectorAll('[data-tab]').forEach(btn=>btn.setAttribute('aria-pressed',!$('drawer').hidden && tab===btn.dataset.tab));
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
    body.append(text('small',time(past.at,true)+' · 只读'),text('h3',past.title),text('p',past.note),
      text('p','仅显示该节点的记录，已隐藏当前路线和现场定位。'),button('返回当前',()=>selectTask(selected),'primary'));
    return;
  }
  if (!snapshot) {body.append(text('p','等待 Foundry 授权数据…'));return;}
  if (tab==='layers') {
    for(const [key,title] of [['sites','任务地点'],['route','驾驶路线'],['tak','TAK 有效观测'],['sky','OpenSky 航空观测（外部）']]) {
      const label=text('label',title);
      const check=document.createElement('input');check.type='checkbox';check.checked=layers[key];
      check.onchange=()=>{layers[key]=check.checked;
        if(key==='sky') {
          if(layers.sky) refreshSky(); else resetSky();
          render();
        }
        drawPins();
        if(key==='route') drawLine();};
      label.prepend(check);body.append(label);
    }
    if(layers.sky) body.append(pair('OpenSky',sky.status==='ok'?aircraft().length+' 个有效位置':
      ({disabled:'未启用',idle:'读取中',limited:'请求受限',unavailable:'暂不可用'})[sky.status]));
    body.append(group('地图来源',text('p','Esri 卫星影像 · 香港地政总署 5 米高程网格 · Mapzen 全球高程补充'),
      button('香港全域',()=>{viewer?.focus(22.35,114.08,11);map.setView([22.35,114.08],11); })));
    return;
  }
  if (tab==='tak') {
    const active=visibleTak();
    body.append(pair('OpenTAKServer',sourceLabels[tak.state]),pair('有效位置',active.length),
      pair('Foundry 观测记录',snapshot.observations.length));
    if(!active.length) body.append(text('p','暂无有效位置，过期和冲突观测已隐藏。','warn'));
    for(const item of active) {
      const source=item.cotUid?'Foundry':'TAK · 待关联';
      body.append(group(source+' · '+time(item.observedAt||item.time),button(item.callsign,()=>focus(coords(item)))));
    }
    for(const member of snapshot.members) body.append(group(member.callsign,pair('角色',member.role==='driver'?'司机':member.role),
      pair('成员状态',member.suspended?'暂停':'已登记')));
    for(const row of t?.receipts||[]) body.append(group((row.client||'Protocol X')+' · 设备收到',text('p',time(row.receivedAt,true)+' · 任务 v'+row.taskRevision)));
    return;
  }
  if (!t) {body.append(text('p','当前范围没有可见任务'));return;}
  if(tab==='review') {
    for (const decision of t.decisions) {
      body.append(group(decision.name,text('p',time(decision.approvedAt,true)+' · 审批记录')));
      const m=decision.outcome?.actualMetrics;
      if(m) body.append(pair('预计用时',m.expectedMinutes+' 分钟'),pair('合成观测',m.actualMinutes+' 分钟'),
        text('div','差异 '+m.deltaMinutes+' 分钟','stat'),text('p',decision.outcome.lesson));
    }
    if(!t.decisions.length) body.append(text('p','暂无决策记录'));
    return;
  }
  const [from,to]=endpoints();
  if(tab==='routes') {
    body.append(text('h3',picking?'选择路线':'驾驶路线'));
    if (from && to) body.append(button('按任务重算',()=>plan(from,to)));
    body.append(button('地图选点',()=>{clearPlan();layers.route=true;picking=true;planText='请在地图上选择起点 A';render();}));
    if (route) {
      body.append(text('div',(route.meters/1000).toFixed(1)+' km · '+Math.ceil(route.seconds/60)+' 分钟','stat'),
        text('p','本地 OSRM · '+time(route.planned)),text('p','© OpenStreetMap contributors · 未计实时拥堵'));
      route.alternatives.forEach((r,i)=>body.append(button((i?'备选 '+i:'推荐')+' · '+Math.ceil(r.seconds/60)+' 分钟',()=>{
        Object.assign(route,r,{line:r.coordinates.map(([x,y])=>[y,x])}); drawLine();fit();render();
      })));
      body.append(button('查看全线',fit,'primary'));
    }
    if(planText) body.append(text('p',planText,'warn'));
    return;
  }
  const driver=snapshot.members.find(m=>m.personId===t.driverId);
  const vehicle=snapshot.vehicles.find(v=>v.id===t.vehicleId);
  body.append(text('small',t.id+'  /  v'+t.revision),text('h3',t.title),pair('任务状态',status[t.dispatchState]||t.dispatchState,'ok'),
    pair('计划接驳',t.pickupAt?time(t.pickupAt,true):'未定'),pair('司机呼号',driver?.callsign),pair('车辆',vehicle?.callsign),
    pair('现场位置',t.driverId && visibleTak().some(p=>p.personId===t.driverId)?'有观测':'待核实'));
  if(from && to) body.append(group('接驳路线',
    button(station(t.originSiteId).name,()=>focus(from)),button(station(t.destinationSiteId).name,()=>focus(to)),
    text('p',custom?'自选路线预览中，任务地点未改变':route?(route.meters/1000).toFixed(1)+' km · 约 '+Math.ceil(route.seconds/60)+' 分钟 · 未计拥堵':planText||'未规划')));
  for (const item of t.requirements) body.append(group(item.question,
    text('p',item.owner+' · '+(item.status==='missing'?'缺少证据':item.status),'warn')));
  body.append(button('路线规划',()=>open('routes'),'primary'));
}
$('now').onclick=()=>selectTask(selected);
async function sync() {
  if (loading) return;
  loading=true;syncAt=Date.now();
  const get = async path=>{
    const response=await fetch(path,{cache:'no-store',signal:AbortSignal.timeout(6500)});
    if(!response.ok) throw Error('读取失败');
    return response.json();
  };
  try {
    const [data,feed]=await Promise.all([get('/api/situation'),get('/api/tak').catch(()=>({state:'unavailable',entities:[]}))]);
    const changed=JSON.stringify([data.tasks,data.sites,data.members,data.vehicles,data.observations,feed]) !==
      JSON.stringify([snapshot?.tasks,snapshot?.sites,snapshot?.members,snapshot?.vehicles,snapshot?.observations,tak]);
    snapshot=data;tak=feed;syncAt=Date.now();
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
    else if(changed) render();
    $('tasks').value=selected||'';
    drawPins();
  } catch {
    resetSky();
    snapshot=selected=past=routeKey=null;
    tak={state:'unavailable',entities:[]};
    clearPlan();drawPins();render();
    $('health').classList.add('bad');
    $('health').textContent='Foundry · 已断开';
  } finally { loading=false; }
}
window.addEventListener('taskchange',sync);
$('sync').onclick=sync;
function tick() {
  $('clock').textContent=time(Date.now())+' HKT';
  if (document.hidden) return;
  if (snapshot && !past) {
    refreshSky();
    const prior=markersKey;
    drawPins();
    if (prior!==markersKey) render();
    if (route && Date.now()>=routeExpires) plan(origin,target,false,custom);
  }
  if (Date.now()-syncAt>=10000) sync();
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden){tick();sync();}});
if (innerWidth<=930) close();
tick(); setInterval(tick,1000);
switchMap(true);
