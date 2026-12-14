// A dispatcher confirms each attestation separately. The rules Agent only suggests.
const hk=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Hong_Kong',hourCycle:'h23',
  year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const roles={driver:'司机',staff:'工作人员',dispatcher:'调度员',greeter:'接机员',steward:'服务员'};
const text=value=>typeof value==='string' && Boolean(value.trim());
export function credentialLabel(until) {
  const expiry=Date.parse(until);
  if(!Number.isFinite(expiry))return '未核实';
  return (expiry>Date.now()?'已核实，有效至 ':'已失效于 ')+hk.format(expiry)+'（香港时间）';
}

function deadline(value) {
  if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value))return null;
  const ms=Date.parse(value+':00+08:00');
  if(!(Date.now()<ms && ms<=Date.now()+366*86400000))return null;
  return new Date(ms).toISOString();
}

export function fieldResources({root,api,scope,refresh}) {
  const el=name=>root.querySelector('[data-field='+name+']');
  const members=el('member'),until=el('until'),uid=el('uid'),feedback=el('feedback');
  const result=el('result'),panel=el('panel');
  let key,people=[],ata=false,request,snapshot,expires=0,expiryTimer;
  const person=()=>people.find(p=>p.id===members.value);
  const identity=s=>s && JSON.stringify([s.path,s.row.revision,s.row.opsVersion]);
  const inputs=s=>s && JSON.stringify([identity(s),s.canReview,s.row.driver,s.row.vehicle,s.row.qualifiedUntil,
    s.row.vehicleBusy,s.row.position,s.row.gaps,s.evidence?.token]);

  function clearResult() {
    clearTimeout(expiryTimer);
    result.textContent='';
    result.hidden=true;
    expires=0;
  }
  function clearMembers() {
    people=[];
    ata=false;
    members.replaceChildren();
    members.value=uid.value=until.value='';
    el('record').hidden=true;
    el('summary').textContent=el('ata-status').textContent='';
  }
  function reset() {
    request?.abort();
    request=key=snapshot=null;
    clearMembers();
    clearResult();
    feedback.textContent='';
    el('editor').open=false;
    panel.hidden=true;
  }
  function update() {
    const s=scope();
    if(!s) {
      if(key || !panel.hidden)reset();
      return;
    }
    if(key!==identity(s)) {
      reset();
      key=identity(s);
    }
    panel.hidden=false;
    if(snapshot!==inputs(s)) {
      if(request?.options){request.abort();request=null;}
      snapshot=inputs(s);
      clearResult();
    }
    if(expires && expires<=Date.now())clearResult();
    el('suggest').disabled=Boolean(request)||!s.canReview;
    el('basis').textContent=!s.canReview?'当前任务不可评估':
      s.evidence?'使用当前任务有效路况证据':'无关联路况，仅核对资源';
    const member=person();
    const busy=Boolean(request);
    el('reload').disabled=busy;
    members.disabled=busy || !people.length;
    el('record').hidden=!member;
    if(!member)return;
    el('summary').textContent=(member.active?'':'已停用或离开活动，仅可撤销。')+'司机资格 · '+credentialLabel(member.qualifiedUntil);
    el('ata-status').textContent=ata?(member.takUid?'ATAK · '+member.takUid:'未绑定 ATAK'):'本活动未启用 ATAK';
    el('ata').hidden=!ata && !member.takUid;
    uid.disabled=busy||!member.active||!ata||Boolean(member.takUid);
    until.disabled=busy||!member.active;
    el('qualify').disabled=busy||!member.active||!deadline(until.value);
    el('revoke').disabled=busy||!member.qualifiedUntil;
    el('link').disabled=busy||!member.active||!ata||!uid.value.trim()||Boolean(member.takUid);
    el('unlink').disabled=busy||!member.takUid;
    el('refresh').disabled=busy||!member.active||!ata||!member.takUid;
  }
  function roster(data) {
    if(!Array.isArray(data?.members) || typeof data.takEnabled!=='boolean' ||
      !data.members.every(m=>text(m.id)&&text(m.callsign)&&text(m.role)&&typeof m.active==='boolean'&&Number.isSafeInteger(m.revision)&&m.revision>=0) ||
      new Set(data.members.map(m=>m.id)).size!==data.members.length)throw Error();
    clearMembers();
    people=data.members;
    ata=data.takEnabled;
    members.add(new Option(people.length?'请选择并核对成员身份':'暂无可选成员',''));
    for(const m of people)members.add(new Option(m.callsign+' · '+(m.active?roles[m.role]||m.role:'仅可撤销')+' · '+m.id,m.id));
    members.value='';
  }
  function renderOptions(data,s) {
    const now=Date.now();
    if(!['hold','review'].includes(data?.state) || !Array.isArray(data.gaps) ||
       !Array.isArray(data.options) || !data.gaps.every(text))throw Error();
    const held=data.state==='hold';
    const lines=[held?'暂缓安排':'候选仅供人工复核，未执行改派'];
    const limits=[now+30000];
    if(s.row.qualifiedUntil && Date.parse(s.row.qualifiedUntil)>now)limits.push(Date.parse(s.row.qualifiedUntil));
    if(s.row.position)limits.push(Date.parse(s.row.position.staleAt));
    if(data.traffic) {
      const t=data.traffic,at=Date.parse(t.etaAt),end=Date.parse(t.expiresAt);
      if(!s.evidence || !Number.isFinite(at) || !Number.isInteger(t.delaySeconds) ||
         !(end>now && end<=s.evidence.expires))throw Error();
      limits.push(end);
      lines.push('预计 '+hk.format(at)+' 到达（香港时间） · 较基准 '+(t.delaySeconds>0?'+':'')+t.delaySeconds+' 秒');
    } else lines.push('未采用实时路况');
    if(!held) {
      limits.push(Date.parse(data.expiresAt));
      if(!data.options.length)throw Error();
      for(const candidate of data.options) {
        const {kind,personLabel,vehicleLabel,seats,distanceMeters:d}=candidate;
        if(!['retain','alternative'].includes(kind) || !text(personLabel) || !text(vehicleLabel) ||
           !Number.isInteger(seats) || seats<1 || !(d===null || Number.isFinite(d)&&d>=0))throw Error();
        lines.push((kind==='retain'?'保留':'备选')+' · '+personLabel+' / '+vehicleLabel+' · '+seats+
          ' 座 · '+(d===null?'距离未知':'距上车点直线 '+(d/1000).toFixed(1)+' 公里'));
      }
    }
    lines.push(...data.gaps);
    const expiry=Math.min(...limits);
    if(!(expiry>now))throw Error();
    result.classList.toggle('hold',held);
    result.textContent=lines.join('\n');
    result.hidden=false;
    expires=expiry;
    expiryTimer=setTimeout(clearResult,expires-now);
  }
  async function run(action) {
    const s=scope();
    if(!s || key!==identity(s) || request)return;
    const suggest=action==='suggest',edit=action!=='reload' && !suggest;
    const base='/api/events/'+encodeURIComponent(s.row.eventId)+'/field-sources';
    let path=base,body;
    if(suggest) {
      if(!s.canReview || inputs(s)!==snapshot || s.evidence && !(s.evidence.expires>Date.now()))return;
      path=s.path+'/options';
      body={revision:s.row.revision,opsVersion:s.row.opsVersion};
      if(s.evidence)body.etaEvidence=s.evidence.token;
    } else if(edit) {
      const m=person();
      if(!m || el(action).disabled)return;
      body={personId:m.id};
      if(action==='refresh')path+='/refresh';
      else {
        const credential=action==='qualify'||action==='revoke';
        path+=credential?'/qualification':'/atak';
        body.confirmed=true;
        body.expectedRevision=m.revision;
        const value=credential?deadline(until.value):uid.value.trim();
        const remove=action==='revoke'||action==='unlink';
        if(!remove && !value)return;
        body[credential?'validUntil':'uid']=remove?null:value;
        const detail={qualify:'确认司机资格，有效至 '+until.value+'（香港时间）',
          revoke:'撤销司机资格',link:'绑定 ATAK 设备 '+value,unlink:'解除 ATAK 设备 '+m.takUid}[action];
        if(!window.confirm('活动 '+s.row.eventId+'\n'+m.callsign+' · '+m.id+'\n'+detail+'？'))return;
        if(identity(scope())!==key || person()!==m)return;
      }
    }
    const req=request=new AbortController();
    req.options=suggest;
    const current=()=>request===req && identity(scope())===key;
    const send=(url,payload)=>api(url,{signal:AbortSignal.any([req.signal,AbortSignal.timeout(22000)]),
      cache:'no-store',...(payload?{method:'POST',body:JSON.stringify(payload)}:{})});
    clearResult();
    if(suggest){result.textContent='正在核对当前资源…';result.hidden=false;}
    else feedback.textContent=edit?'正在核对操作结果…':'正在读取活动成员…';
    update();
    try {
      const data=await send(path,body);
      if(!current()){update();return;}
      if(suggest) {
        if(inputs(scope())===snapshot)renderOptions(data,s);
        else clearResult();
      } else {
        const latest=edit?await send(base):data;
        if(!current()){update();return;}
        roster(latest);
        if(edit && action!=='refresh') {
          const saved=people.find(p=>p.id===body.personId);
          const matches=m=>m?.id===body.personId && m.revision===body.expectedRevision+1 &&
            ('uid' in body ? m.takUid===body.uid : body.validUntil===null ? m.qualifiedUntil===null :
             Date.parse(m.qualifiedUntil)===Date.parse(body.validUntil));
          // The final revocation removes a departed member from the roster.
          if(!matches(data) || (saved ? !matches(saved) :
             data.active!==false || data.takUid!==null || data.qualifiedUntil!==null))throw Error();
        }
        feedback.textContent=edit?'已重新核对，请查看人员与任务记录。':'请先选择要核实的成员。';
      }
    } catch {
      if(!current()){update();return;}
      if(suggest) {
        result.textContent='未能核实备选资源，请重新读取任务。';
        result.hidden=false;
      } else {
        clearMembers();
        feedback.textContent=error?.status===409?'成员资料已更新，请重新读取后确认。':'结果未确认，请重新读取活动成员并核对。';
      }
    } finally {
      if(request===req) {
        request=null;
        if(edit && currentScope(s))await refresh();
        update();
      }
    }
  }
  function currentScope(s) {return identity(scope())===identity(s);}
  members.onchange=()=>{until.value=uid.value=feedback.textContent='';update();};
  until.oninput=uid.oninput=update;
  for(const action of ['suggest','reload','qualify','revoke','link','unlink','refresh'])
    el(action).onclick=()=>run(action);
  return {reset,update};
}
