// Compact readback only. The owner supplies the latest snapshot on its normal refresh tick.
const states=new Map([
  ['fresh','有效'],['expired','已过期'],['unavailable','不可用'],
  ['disabled','未启用'],['degraded','已降级'],
]);
const sources=new Map([['weather','天气'],['nowcast','短临预报'],['sky','航空'],['tak','现场定位']]);
const unknown='未核实';
const clock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Hong_Kong',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
const time=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?clock.format(Date.parse(value)):unknown;
const value=v=>typeof v==='string'&&v.trim()?v.trim():Number.isFinite(v)?String(v):unknown;
const list=v=>Array.isArray(v)?v.filter(item=>item&&typeof item==='object'):[];
const node=(tag,cls='',text='')=>{
  const el=document.createElement(tag);
  el.className=cls;
  el.textContent=text;
  return el;
};
function line(key,text,kind='') {
  const row=node('div','gov-line');
  row.append(node('span','',key),node('span',kind,text));
  return row;
}
function stateOf(frame,now) {
  if(!states.has(frame.status)) return 'unknown';
  if(frame.status!=='fresh') return frame.status;
  const observed=Date.parse(frame.observedAt),expires=Date.parse(frame.expiresAt);
  if(!Number.isFinite(observed)||!Number.isFinite(expires)||observed>now||observed>=expires) return 'unknown';
  return now>=expires?'expired':'fresh';
}
function group(title) {
  const box=node('details','gov-group');
  const head=node('summary'),body=node('div','gov-body');
  const count=node('span','gov-count');
  head.append(node('span','',title),count);
  box.append(head,body);
  return {box,body,count};
}
function fill(section,items,render) {
  const entries=list(items);
  section.count.textContent=Array.isArray(items)?String(entries.length):unknown;
  section.body.replaceChildren(...entries.map(render));
  if(!entries.length) section.body.append(node('p','gov-empty',Array.isArray(items)?'暂无记录':unknown));
}
export function mountGovernance(host) {
  const panel=group('来源与治理');
  panel.box.classList.add('gov');
  panel.box.dataset.governance='';
  const scope=node('div','gov-scope');
  const feeds=node('div','gov-feeds');
  const rules=group('规则'),changes=group('状态变化'),alerts=group('通知');
  panel.body.append(scope,feeds,rules.box,changes.box,alerts.box);
  host.append(panel.box);
  const rows=new Map();
  function update(data) {
    const frames=list(data?.frames);
    const now=Date.now();
    const present=new Set();
    let fresh=0;
    scope.replaceChildren(line('核查时间 · 香港',time(data?.checkedAt)),
      line('发布版本',value(data?.release),'gov-id'),line('运行 ID',value(data?.runId),'gov-id'));
    for(const f of frames) {
      if(!sources.has(f.id)||present.has(f.id))continue;
      present.add(f.id);
      if(!rows.has(f.id)) {
        const row=group(sources.get(f.id));
        row.box.dataset.frame=f.id;
        rows.set(f.id,row);
        feeds.append(row.box);
      }
      const row=rows.get(f.id);
      const state=stateOf(f,now);
      if(state==='fresh') fresh++;
      row.box.dataset.state=state;
      row.count.textContent=states.get(state)||unknown;
      row.body.replaceChildren(
        line('来源',value(f.source)),
        line('观测',time(f.observedAt)),
        line('到期',time(f.expiresAt)),
        line('合成数据',f.synthetic==='yes'?'是':f.synthetic==='no'?'否':unknown),
        line('修订',value(f.revision)),
        line('摘要',value(f.digest),'gov-id'));
    }
    for(const [id,row] of rows) {
      if(!present.has(id)) {row.box.remove();rows.delete(id);}
    }
    panel.count.textContent=present.size?fresh+' / '+present.size+' 有效':unknown;
    panel.box.dataset.partial=String(!present.size||fresh!==present.size);
    fill(rules,data?.rules,r=>line(value(r.name),r.enabled===true?'启用':r.enabled===false?'停用':unknown));
    fill(changes,data?.transitions,t=>{
      const row=node('div','gov-item');
      row.append(node('time','',time(t.at)),line(value(t.source),
        (states.get(t.from)||value(t.from))+' → '+(states.get(t.to)||value(t.to))));
      return row;
    });
    fill(alerts,data?.notifications,n=>{
      const row=node('div','gov-item');
      row.append(node('time','',time(n.at)),node('p','',value(n.message)));
      return row;
    });
  }
  update(null);
  return update;
}
