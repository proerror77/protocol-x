import {fieldResources,credentialLabel} from './field-resources.js';
// Route provenance is scoped to the current event, task and both backend revisions.
// Only an explicit two-point map pick can produce a first-binding request.
const roles={driver:'司机',staff:'工作人员',dispatcher:'调度员',greeter:'接机员',steward:'服务员'};
const vehicles={available:'可用',unavailable:'不可用',maintenance:'维护中'};
const responses={assigned:'待接单',acknowledged:'已接单',declined:'无法响应',completed:'已完成',cancelled:'已取消'};
const hk=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Hong_Kong',hourCycle:'h23',
  month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const validPoint=p=>p && Number.isFinite(p.latitude) && Number.isFinite(p.longitude) &&
  p.latitude>=22.1 && p.latitude<=22.6 && p.longitude>=113.8 && p.longitude<=114.5;
const coords=p=>p.latitude.toFixed(6)+'，'+p.longitude.toFixed(6);
const distinct=(a,b)=>a.latitude!==b.latitude || a.longitude!==b.longitude;
// Ops stores one delivery per task and owner. It cannot certify a command revision.
function deliveryLabel(response) {
  if(!response)return '此任务未提供终端回执';
  if(response.received_at===null)return '暂无终端回执';
  const stamp=value=>typeof value==='string' && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(value)?Date.parse(value):NaN;
  const sent=stamp(response.dispatched_at),received=stamp(response.received_at);
  if(!(sent<=received && received<=Date.now()))return '回执时间未核实';
  return '负责人终端已收 · '+hk.format(received)+'（香港时间） · 未区分指令版本';
}
// Ops-only field tasks may have no Foundry projection. This label never enables actions.
export function taskDeliveryLabel(task,{bootstrap,role}) {
  if(bootstrap?.mode!=='pilot' || role!=='dispatcher' || !task.owner || !task.field_response)return null;
  return 'Ops 终端回执 · '+deliveryLabel(task.field_response);
}
function progressLabel(steps) {
  if(!Array.isArray(steps) || !steps.length || !steps.every(step=>typeof step?.label==='string' &&
    step.label.trim() && ['done','current','pending'].includes(step.status)))return '暂无可核实节点';
  const done=steps.filter(step=>step.status==='done');
  return '已确认 '+done.length+'/'+steps.length+(done.length?' · '+done.map(step=>step.label).join('、'):'');
}
function bound(site) {
  return validPoint(site) && typeof site.id==='string' && site.id &&
    (site.id.startsWith('toc-manual-') || !((site.latitude===22.308 && site.longitude===113.9185) ||
      (site.latitude===22.2855 && site.longitude===114.1577)));
}
export function validPosition(row) {
  const p=row?.position;
  if(!p || row.conflict!==false || !validPoint(p) || !(Date.parse(p.observedAt)<=Date.now() &&
    Date.now()<Date.parse(p.staleAt)))return null;
  if(p.subject==='vehicle' && row.vehicle || p.subject==='person' && row.driver?.suspended===false)return p;
  return null;
}

export function transferContext({root,api,context,planner,selectTask,focus,prepare}) {
  const dialog=root.querySelector('#transfer-context');
  const trigger=root.querySelector('#map-transfer');
  const el=name=>root.querySelector('[data-transfer='+name+']');
  const list=el('tasks'),status=el('status');
  let event,config,selection,row,pending,confirming,checked=0;
  const allowed=()=>event && context().role==='dispatcher' && context().bootstrap?.mode==='pilot' &&
    context().eventId===event;
  const tasks=()=>context().data?.tasks?.filter(t=>t.ref.object_type==='TransferLeg') || [];
  const current=()=>tasks().find(t=>t.ref.id===selection);
  const selected=()=>context().selectedRef?.object_type==='TransferLeg'?context().selectedRef.id:null;
  const verified=()=>allowed() && selected()===selection && row && row.opsVersion===current()?.version &&
    row.transferId===selection && row.eventId===event && !row.conflict && Date.now()-checked<30000;
  const active=()=>verified() && ['assigned','acknowledged'].includes(row.dispatchState);
  const endpoints=()=>bound(row?.origin) && bound(row?.destination) && distinct(row.origin,row.destination);
  const canPick=()=>active() && config.canPlan && config.canBindSites===true && row.canBind===true &&
    !row.origin && !row.destination;
  const base=()=>'/api/events/'+encodeURIComponent(event)+'/transfers/'+encodeURIComponent(selection)+'/context';
  const resources=fieldResources({root,api,refresh:()=>load(false,true),scope:()=>{
    if(!dialog.open || !allowed() || !config?.fieldSources || confirming || !row ||
       current()?.version!==row.opsVersion || selected()!==selection || Date.now()-checked>=30000)return null;
    return {row,path:base(),evidence:planner.evidence?.(row),canReview:active() && !row.nonPassenger};
  }});
  function feedback() {
    // Delivery can change on workspace refresh without advancing the task version.
    const task=dialog.open && verified() && current();
    const matched=task && task.owner && task.owner===row.driver?.id && task.status===row.dispatchState &&
      Object.hasOwn(responses,task.status);
    const unknown=dialog.open && row?'待核实':'';
    el('response').textContent=matched?responses[task.status]:unknown;
    el('delivery').textContent=matched?deliveryLabel(task.field_response):unknown;
    el('progress').textContent=matched?progressLabel(task.progress):unknown;
  }
  function discard() {
    resources.reset();
    pending?.abort();
    pending=null;
    row=confirming=null;
    feedback();
    el('confirm').checked=false;
    el('confirmation').hidden=el('body').hidden=true;
    if(planner.transfer)planner.reset();
  }
  function hide() {
    if(dialog.open)dialog.close();
    discard();
    selection=null;
  }
  function configure(settings) {
    hide();
    config=settings;
    event=settings?.transferContext===true?context().eventId:null;
    trigger.hidden=!allowed();
  }
  function binding() {
    const link=planner.transfer;
    if(!canPick() || !link || link.event!==event || link.id!==selection ||
       link.opsVersion!==row.opsVersion || link.revision!==row.revision)return null;
    const pts=planner.bindingPoints(link);
    return pts && validPoint(pts.origin) && validPoint(pts.destination)?pts:null;
  }
  function routeChanged() {
    resources.update();
    const link=planner.transfer;
    el('banner').hidden=!link;
    el('caption').textContent=link?link.title+' · '+({pick:'核实地图起终点后再绑定',position:'从现场位置出发',
      task:'已绑定任务路线',edited:'编辑预览 · 未改动任务'}[link.kind]):'';
    el('preview').hidden=!binding();
    if(confirming && JSON.stringify(confirming)!==JSON.stringify(binding())) {
      confirming=null;
      el('confirmation').hidden=true;
      el('confirm').checked=false;
    }
  }
  function controls() {
    feedback();
    resources.update();
    const busy=Boolean(pending);
    list.disabled=el('refresh').disabled=busy;
    const p=validPosition(row);
    el('focus').disabled=busy||!verified()||!p;
    el('route').disabled=busy||!active()||!config.canPlan||!endpoints();
    el('current').disabled=el('route').disabled||!p;
    el('pick').hidden=!canPick()||Boolean(confirming);
    el('pick').disabled=busy;
    el('bind').disabled=busy||!confirming||!el('confirm').checked||!binding();
    if(row && config?.fieldSources)el('credential').textContent=credentialLabel(row.qualifiedUntil);
    const source={protocol_x:'Protocol X',atak:'ATAK',foundry:'Foundry'}[p?.source] || 'Foundry';
    if(row)el('position').textContent=p?(p.subject==='person'?'负责人':'车辆')+' · '+source+' · '+coords(p)+
      ' · '+hk.format(Date.parse(p.observedAt))+' 观测 · '+hk.format(Date.parse(p.staleAt))+' 到期':
      row.position?'定位已过期或无法核实':'暂无有效定位';
  }
  function render() {
    const {driver,vehicle}=row;
    el('credential-key').hidden=el('credential').hidden=!config.fieldSources;
    const use=vehicle && config.fieldSources ? (row.vehicleBusy===true?' · 另有占用':row.vehicleBusy===false?' · 未见其他占用':' · 占用未知') : '';
    el('body').hidden=false;
    el('person').textContent=driver?driver.callsign+' · '+(roles[driver.role]||'角色未知')+
      (driver.suspended?' · 已停用':!config.fieldSources && driver.role!=='driver'?' · 司机资格待核实':''):'未核实';
    el('vehicle').textContent=(vehicle?vehicle.callsign+' · '+(vehicles[vehicle.readiness]||'状态未知')+
      ' · '+vehicle.seats+' 座':'未分配车辆')+use+(row.nonPassenger?' · 现场任务（不载客）':' · '+row.passengers+' 位乘客');
    el('reference').textContent=(row.meetingName||'集合点未知')+' → '+(row.hotelName||'酒店未知')+'（仅名称）';
    el('sites').textContent=endpoints()?coords(row.origin)+' → '+coords(row.destination):'起终点尚未完整核实';
    el('gaps').textContent=row.gaps.join(' · ');
    status.textContent=(row.conflict?'Ops 与 Foundry 记录冲突，暂不能规划或绑定。':'')+
      'Foundry v'+row.revision+' · Ops v'+row.opsVersion;
    status.classList.toggle('conflict',row.conflict);
    routeChanged();
    controls();
  }
  function accept(data,task) {
    if(data?.eventId!==event || data.transferId!==task.ref.id || data.opsVersion!==task.version ||
       !Number.isSafeInteger(data.revision) || data.revision<1 || typeof data.conflict!=='boolean' ||
       !Array.isArray(data.gaps))throw Error();
    if(planner.transfer && (data.conflict || data.revision!==row?.revision ||
      planner.transfer.live && JSON.stringify(row.position)!==JSON.stringify(data.position))) planner.reset();
    row=data;
    checked=Date.now();
  }
  async function load(preview=false,quiet=false) {
    const task=current();
    if(!task || !allowed() || pending)return;
    if(!quiet)status.textContent='正在核对任务与现场记录…';
    const req=pending=new AbortController();
    req.readVersion=task.version;
    controls();
    try {
      const data=await api(base(),{cache:'no-store',signal:AbortSignal.any([req.signal,AbortSignal.timeout(12000)])});
      if(req!==pending)return;
      if(!allowed() || selected()!==selection || current()?.version!==req.readVersion)return tick();
      accept(data,task);
      if(dialog.open && preview && binding()) {
        confirming=binding();
        el('title').textContent=task.title+' · '+task.ref.id;
        el('points').textContent='A '+coords(confirming.origin)+' → B '+coords(confirming.destination);
        el('confirm').checked=false;
        el('confirmation').hidden=false;
      }
      render();
    } catch {
      if(req!==pending)return;
      discard();
      status.textContent='任务数据未核实，请重新读取。';
    } finally {
      if(req===pending)pending=null;
      controls();
    }
  }
  function open(preview=false) {
    if(!allowed() || pending)return;
    const candidates=tasks();
    list.replaceChildren();
    for(const task of candidates)list.add(new Option(task.title+' · '+task.ref.id,task.ref.id));
    const key=preview?selection:(selected() || candidates[0]?.ref.id);
    if(key!==selection)discard();
    selection=key;
    list.value=selection||'';
    if(!dialog.open)dialog.showModal();
    if(!current()) {
      status.textContent='当前活动没有可核实的接驳任务。';
      controls();
      return;
    }
    if(selection!==selected())selectTask(current());
    return load(preview);
  }
  function tick() {
    if(!selection)return;
    if(!allowed() || !current() || selected()!==selection) {
      hide();
      return;
    }
    const version=pending?.readVersion ?? row?.opsVersion;
    if(version!==undefined && version!==current().version) {
      if(!dialog.open || pending && !pending.readVersion)return hide();
      discard();
      return load();
    }
    if(!dialog.open && !planner.transfer)return;
    if(planner.transfer?.live && !validPosition(row))planner.reset();
    if(!pending && row && Date.now()-checked>=30000) {
      discard();
      status.textContent='核实记录已过期，请刷新。';
    }
    if(dialog.open)controls();
    if(row && !pending && !confirming && Date.now()-checked>=15000)return load(false,true);
  }
  function use(kind) {
    if(pending || !active() || !config.canPlan)return;
    const position=validPosition(row);
    const link={kind,event,id:selection,title:current().title,opsVersion:row.opsVersion,
      revision:row.revision,live:kind==='position'};
    if(kind==='pick'?!canPick():!endpoints() || (link.live && !position))return;
    dialog.close();
    prepare();
    if(kind==='pick')planner.pickForTransfer(link);
    else planner.useTransfer(link,link.live?position:row.origin,row.destination);
  }
  dialog.onclose=()=>{
    if(dialog.open)return;
    feedback();
    resources.reset();
    confirming=null;
    el('confirm').checked=false;
    el('confirmation').hidden=true;
  };
  el('confirm').onchange=controls;
  el('bind').onclick=async()=>{
    const task=current(),pts=binding();
    if(pending || !dialog.open || !task || !confirming || !el('confirm').checked || !pts ||
      JSON.stringify(pts)!==JSON.stringify(confirming))return;
    const req=pending=new AbortController();
    controls();
    try {
      const data=await api(base()+'/bind',{method:'POST',signal:AbortSignal.any([req.signal,AbortSignal.timeout(45000)]),
        body:JSON.stringify({opsVersion:row.opsVersion,revision:row.revision,...pts,confirmed:true})});
      if(req!==pending || !allowed() || selected()!==selection || current()?.version!==task.version)return;
      accept(data,task);
      if(!endpoints() || data.conflict || !['origin','destination'].every(k=>
        data[k].latitude===pts[k].latitude && data[k].longitude===pts[k].longitude))throw Error();
      render();
      status.textContent='已由 Foundry 核实绑定，请选择规划任务路线。';
    } catch {
      if(req!==pending)return;
      discard();
      status.textContent='绑定结果未确认，请重新读取任务，核对已记录的起终点。';
    } finally {
      if(req===pending)pending=null;
      controls();
    }
  };
  trigger.onclick=()=>open(false);
  el('refresh').onclick=()=>{if(!pending){confirming=null;el('confirmation').hidden=true;return load();}};
  el('preview').onclick=()=>open(true);
  el('dismiss').onclick=()=>dialog.close();
  list.onchange=()=>{
    discard();
    selection=list.value;
    if(!current())return;
    selectTask(current());
    return load();
  };
  el('focus').onclick=()=>{
    const p=validPosition(row);
    if(!p || !verified() || pending)return;
    dialog.close();prepare();focus(p);
  };
  el('route').onclick=()=>use('task');
  el('current').onclick=()=>use('position');
  el('pick').onclick=()=>use('pick');
  return {configure,hide,tick,routeChanged};
}
