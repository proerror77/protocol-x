import {request} from './scenario.js';
import {radio} from './radio.js';

const $=id=>document.getElementById(id);
const actor=new URLSearchParams(location.search).get('operator')||'desk';
const desk=actor==='desk';
const url='/api/drill/'+encodeURIComponent(actor);
let live, peer, stamp, busy=false, reading=false, lastVersion;
const drafts=new Map(), seen=new Map();
const put=(tag,str,cls='')=>{
  const el=document.createElement(tag);
  el.textContent=str;
  el.className=cls;
  return el;
};
const call=id=>id==='desk'?'指挥席':live.people[id]?.callsign||'未登记';
const conversation=id=>live.messages.filter(m=>m.channel==='desk-'+id);
const voice=radio(actor);
function select(id) {
  if(peer!==id) {
    drafts.set(peer,$('compose').value);
    peer=id;
    $('compose').value=drafts.get(id)||'';
    voice.change(id);
  }
  seen.set(id,conversation(id).filter(m=>m.senderActor===id).length);
  draw();
}
function draw() {
  const {task:t,people,received}=live;
  const old=t.driverId, next=t.pendingDriverId;
  $('fieldReport').hidden=desk||!t.feedback;
  if(!desk&&t.feedback) {
    $('reportTitle').textContent='方案 '+t.feedback.selection+' · 预计 '+t.feedback.expectedMinutes+' 分钟';
    if($('fieldReport').dataset.decision!==t.feedback.id) $('fieldReport').reset();
    $('fieldReport').dataset.decision=t.feedback.id;
  }
  const current=t.dispatchState==='acknowledged';
  const status=next?'等待 '+call(old)+' 确认停止':current?call(old)+' 已接单':
    t.dispatchState==='assigned'?call(old)+(received?' 已收到 · 待接单':' 待接收'):'已结束';
  $('handoffState').textContent=status;
  $('handoffState').classList.toggle('attention',!!next||!current);
  $('version').textContent='接驳任务  /  v'+t.revision;
  $('roster').replaceChildren();
  if(desk) for(const id of Object.keys(people).sort()) {
    const row=put('button','','person');
    row.setAttribute('aria-pressed',peer===id);
    const count=conversation(id).filter(m=>m.senderActor===id).length;
    if(peer===id) seen.set(id,count);
    const unread=count-(seen.get(id)??0);
    row.append(put('b',call(id)),put('span',id===old?'当前执行':id===next?'等待交接':'候选 · 待核实'));
    if(unread>0) row.append(put('i',unread));
    row.dataset.personId=id;
    row.onclick=()=>select(id);
    $('roster').append(row);
  }
  $('locatePeer').textContent='定位 '+call(peer);
  $('contact').textContent=desk?call(peer):call(actor)+'  /  指挥席';
  $('fieldLink').hidden=!desk;
  $('fieldLink').href='/?operator='+encodeURIComponent(peer);
  $('handoff').replaceChildren();
  const button=(label,action,target='',prompt='')=>{
    const btn=put('button',label,'action');
    btn.disabled=busy;
    btn.onclick=()=>{if(!prompt||confirm(prompt)) submit(action,target,'',t.revision);};
    $('handoff').append(btn);
  };
  const allowed=name=>!t.candidates || t.candidates.includes(name);
  if(desk && next && allowed('WithdrawHandoff')) button('撤回交接请求','withdraw',next);
  if(desk && current && !next && peer!==old && allowed('RequestHandoff'))
    button('请求 '+call(peer)+' 接替','request',peer,'确认已沟通接替安排？原司机确认停止前仍由其负责。');
  if(!desk && actor===old && next && allowed('ReleaseToDriver'))
    button('已停止执行，交给 '+call(next),'release',next,'确认现场已经停止原任务？');
  if(!desk && actor===old && t.dispatchState==='assigned' && allowed('AcceptTransfer'))
    button(received?'确认接单':'确认收到任务',received?'accept':'receive');
  $('handoffNote').textContent=next?call(old)+' → '+call(next)+' · 交接未完成':
    desk && peer!==old?'请先核实人员和车辆可用性。':t.title;
  const chat=$('thread');
  const rows=conversation(desk?peer:actor);
  chat.replaceChildren(...rows.map(m=>{
    const item=put('div','',m.senderActor===actor?'mine':'');
    item.append(put('small',call(m.senderActor)+' · '+new Date(m.sentAt).toLocaleTimeString('zh-CN',{timeZone:'Asia/Hong_Kong'})),put('p',m.body));
    return item;
  }));
  if(!rows.length) chat.append(put('small','此会话暂无消息'));
  chat.scrollTop=chat.scrollHeight;
}
async function refresh() {
  if(reading||busy||document.body.classList.contains('reviewing')) return;
  reading=true;
  try {
    const res=await fetch(url,{signal:AbortSignal.timeout(4500),cache:'no-store'});

    if(!res.ok) throw Error();
    const data=await res.json();
    if(busy) return;
    if(desk && $('team').hidden) {
      $('team').hidden=false;
      $('command').hidden=innerWidth<1150;
    }
    $('command').inert=false;
    $('connection').textContent='演练频道';
    const key=JSON.stringify(data);
    if(key===stamp) return;
    stamp=key;
    live=data;
    if(desk && lastVersion && lastVersion!==data.task.revision) window.dispatchEvent(new Event('taskchange'));
    lastVersion=data.task.revision;
    if(!peer || !data.people[peer]) select(desk?data.task.driverId:actor);
    else draw();
  } catch {
    $('command').hidden=false;
    $('connection').textContent='连接中断 · 等待同步';
    $('command').inert=true;
    $('thread').replaceChildren();
    $('handoff').replaceChildren();
    $('roster').replaceChildren();
    $('handoffNote').textContent=$('handoffState').textContent=$('contact').textContent='';
    voice.change(null);
    live=stamp=peer=null;
  } finally {reading=false;}
}
async function submit(action,target,text,revision) {
  if(!live||busy||document.body.classList.contains('reviewing')) return;
  busy=true;
  $('command').inert=true;
  $('feedback').textContent='提交中…';
  try {
    const res=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json','X-Toc-Drill':'synthetic'},
      body:JSON.stringify({action,revision,peer:target,text,nonce:crypto.randomUUID()}),signal:AbortSignal.timeout(6000)});
    if(!res.ok) throw Error((await res.json()).detail);
    if(action==='message') $('compose').value='';
    $('feedback').textContent='';
  } catch(e) {$('feedback').textContent=e.message||'请核实结果';}
  finally {busy=false;stamp=null;await refresh();}
}
$('fieldReport').onsubmit=async e=>{
  e.preventDefault();
  const t=live?.task;
  if(desk||busy||!t?.feedback)return;
  const actual=$('fieldReport').elements.minutes.valueAsNumber;
  if(!confirm('确认向指挥席回报本次演练耗时 '+actual+' 分钟？'))return;
  busy=true;$('command').inert=true;
  $('feedback').textContent='正在提交观测…';
  try {
    await request('report/'+actor,{revision:t.revision,decision:t.feedback.id,
      decisionRevision:t.feedback.decisionRevision,actual});
    $('feedback').textContent='已回报 · 待指挥席核实';
  } catch(err){$('feedback').textContent=err.message;}
  finally{busy=false;stamp=null;await refresh();}
};
$('chat').onsubmit=e=>{
  e.preventDefault();
  const msg=$('compose').value.trim();
  if(msg&&live) submit('message',desk?peer:'desk',msg,live.task.revision);
};
$('team').onclick=$('collapse').onclick=()=>{
  $('command').hidden=!$('command').hidden;
  voice.change(peer);
};
const compact=matchMedia('(max-width:1149px)');
compact.addEventListener('change',()=>{
  if(!desk)return;
  $('command').hidden=compact.matches;
  if(compact.matches)voice.change(peer);
});
window.addEventListener('toc-layers',({detail})=>{
  if(detail.show)voice.change(peer);
  $('command').setAttribute('aria-hidden',String(detail.show));
});
window.addEventListener('toc-contact',event=>{
  const id=event.detail?.personId;
  if(!live || !desk || busy || document.body.classList.contains('reviewing') ||
     !Object.hasOwn(live.people,id) || live.people[id].suspended) return;
  $('command').hidden=false;
  select(id);
  if(!compact.matches)$('compose').focus({preventScroll:true});
});
$('locatePeer').onclick=()=>{
  if(!desk||!live||!peer)return;
  if(innerWidth<1150)$('command').hidden=true;
  window.dispatchEvent(new CustomEvent('toc-locate',{detail:{personId:peer}}));
};
$('replayCot').onclick=async()=>{
  if(!desk||!live||busy||document.body.classList.contains('reviewing'))return;
  const status=$('cotState');
  status.hidden=false;
  status.textContent='正在核实 CoT 绑定…';
  $('replayCot').disabled=true;
  try {
    const r=await fetch('/api/drill-cot',{method:'POST',headers:{'X-Toc-Drill':'synthetic'},
      signal:AbortSignal.timeout(20000)});
    if(!r.ok) throw Error();
    const data=await r.json();
    status.textContent='CoT 合成演练 · '+data.count+' 条 · '+
      new Date(data.staleAt).toLocaleTimeString('zh-CN',{timeZone:'Asia/Hong_Kong'})+' 到期 · 以地图发布为准';
    window.dispatchEvent(new Event('taskchange'));
  } catch {status.textContent='观测写入未确认，请刷新现场页核实。';}
  finally {$('replayCot').disabled=false;}
};
window.addEventListener('showoperators',()=>{
  if(!live || !desk) return;
  $('command').hidden=false;
  const candidate=live.task.pendingDriverId||Object.keys(live.people).find(id=>id!==live.task.driverId);
  if(candidate) select(candidate);
});
window.addEventListener('commandvisibility',()=>{voice.change(peer);refresh();});
if(!desk) {
  document.body.classList.add('operator');
  $('command').hidden=false;
  $('connection').textContent='现场演练';
} else {
  await import('./desk.js');
  fetch('/api/map-config').then(r=>r.json()).then(config=>{
    $('positionTools').hidden=!config.cotExercise;
  }).catch(()=>{});
}
if(['8457','8458'].includes(location.port)) {
  setInterval(refresh,1800);
  refresh();
}
