let comparison, busy='', message='', selected=null, reason='', expired=false;
const defaults={readyIn:10,deadlineIn:65,buffer:10};
const settings={...defaults};
const presets=[
  ['尽快到达',5,50,5],['常规接驳',10,65,10],['多留集合时间',15,85,20],
];
const fields=[
  ['readyIn','就绪',5,120,'就绪|就緒|准备好|準備好|可以出发|可以出發|出发|出發|到齐|到齊'],
  ['deadlineIn','到达时限',10,240,'到达时限|到達時限|最晚到达|最晚到達|最晚|截止|时限|到达|到達|抵达|抵達|到目的地|到酒店'],
  ['buffer','集合缓冲',1,30,'集合缓冲|集合緩衝|集合时间|集合時間|缓冲|緩衝|集合|预留|預留|多等'],
];
const thread=[];
let draft='', agentMode=false, advanced=false, chatTask='', generation=0;

function discardComparison() {
  generation++;
  selected=null;reason='';expired=false;comparison=null;
  sessionStorage.removeItem(stored);
}
function normalizeDigits(value) {
  const digits='零一二三四五六七八九';
  return value.normalize('NFKC').replace(/\s+/g,'').replace(/两|兩/g,'二')
    .replace(/[零一二三四五六七八九十百]+(?=分|小时|小時)/g,word=>{
      let sum=0, last=0;
      for(const ch of word) {
        if(ch==='十'||ch==='百') {sum+=(last||1)*(ch==='百'?100:10);last=0;}
        else last=digits.indexOf(ch);
      }
      return String(sum+last);
    }).replace(/(\d+)(?:小时|小時)(?:(\d+)分(?:钟|鐘)?)?/g,(_,h,m)=>String(Number(h)*60+Number(m||0))+'分钟');
}
export function parseRequest(raw,previous=defaults) {
  const input=normalizeDigits(raw).replace(/再?晚(\d+分[钟鐘]?)出[发發]/g,'出发推迟$1')
    .replace(/提前(\d+分[钟鐘]?)出[发發]/g,'出发提前$1');
  if(/批准|下发|下發|执行|執行|派车|派車|改派|发送|發送|通知司机/.test(input))
    return {error:'聊天只用于研判。需要变更任务时，请先查看方案并单独确认。'};
  if(/\d[:点時时]\d|\d点|[-+.]\d|\d[-~至到]\d/.test(input))
    return {error:'请用从现在起的整数分钟，例如「最晚 60 分钟内到达」。'};
  const next={readyIn:previous.readyIn,deadlineIn:previous.deadlineIn,buffer:previous.buffer};
  let found=false;
  for (const part of input.split(/[，,、。；;？?\n]|然后|然後/)) {
    // Match a whole time phrase before moving to the next, so the same number
    // cannot accidentally satisfy two adjacent fields.
    let rest=part;
    while (/\d/.test(rest)) {
      const candidates=[];
      for(const [key,label,min,max,words] of fields) {
        const prefix=new RegExp('(?:'+words+')(?:再|时间|時間|需要|要|是|改成|改为|改為|设为|設為|调到|調到|为|為|留|预留|預留|用|还有|還有|约|約|在|到|:|=)*(增加|减少|減少|提前|推迟|推遲)?(\\d+)(?:分[钟鐘]?)?');
        const suffix=new RegExp('(\\d+)分[钟鐘]?(?:以?后|後|内|內|前|之内|之內|可以|能|要|必须|必須)*(?:'+words+')');
        for(const re of [prefix,suffix]) {
          const m=rest.match(re);
          if(m) candidates.push({key,label,min,max,m});
        }
      }
      const match=candidates.sort((a,b)=>a.m.index-b.m.index)[0];
      if(!match||/\d/.test(rest.slice(0,match.m.index))) return {error:'请给时间加上用途，例如「10 分钟后就绪，65 分钟内到达，集合留 5 分钟」。'};
      const {key,label,min,max,m}=match;
      let n=Number(m.at(-1));
      if(m.length===3&&m[1]) n=next[key]+(/提前|减少|減少/.test(m[1])?-n:n);
      if(!Number.isSafeInteger(n)||n<min||n>max) return {error:label+'应在 '+min+'–'+max+' 分钟内。'};
      next[key]=n;found=true;
      rest=rest.slice(m.index+m[0].length);
    }
  }
  if(!found) {
    if(/为什么|為什麼|推荐|推薦|建议|建議|哪个|哪個|比较|比較|差别|差異|风险|風險|来得及|趕得上|余量|餘量|延误|延誤|多久|能否|哪种|哪種|缺什么|缺什麼|核实|核實|几点|幾點/.test(input)) return {question:true};
    return {error:'我能比较接驳时间。试试「缓冲改为 5 分钟」，或选择下方预设。'};
  }
  if(next.deadlineIn<=next.readyIn) return {error:'到达时限需晚于就绪时间，请调整后再比较。'};
  return {settings:next};
}
export function comparisonPayload(values,revision,model) {
  const {readyIn,deadlineIn,buffer}=values;
  return {revision,readyIn,deadlineIn,buffer,model};
}
function describe(values) {
  return values.readyIn+' 分钟后就绪 · '+values.deadlineIn+' 分钟内到达 · 缓冲 '+values.buffer+' 分钟';
}
export function reply(result,question='') {
  const {plan,advice}=result;
  if(/风险|風險|核实|核實|缺什么|缺什麼/.test(question)) {
    const gaps=plan.questions.length?'待核实 · '+plan.questions.join('、'):'当前没有列出的信息缺口。';
    return (advice?.risk||'路网估时未计入实时拥堵。')+' '+gaps;
  }
  if(/延误|延誤|预留|預留/.test(question))
    return '根据 '+plan.priorCount+' 条已核实复盘，预留 '+plan.margin+' 分钟历史延误。两项余量均已扣除这段时间。';
  if(/几点|幾點|多久/.test(question)) {
    const at=stamp=>new Date(stamp).toLocaleTimeString('zh-CN',{timeZone:'Asia/Hong_Kong',hour:'2-digit',minute:'2-digit',hour12:false});
    return '预计行驶 '+plan.expectedMinutes+' 分钟。'+plan.options.map(o=>o.code+' 预计 '+at(o.arrival)+' 到达').join('，')+'（香港时间）。';
  }
  const detail=plan.options.map(row=>row.code+(row.spare<0?' 超时 ':' 余量 ')+Math.abs(row.spare)+' 分钟').join('，');
  const recommendation=advice?'模型建议 '+(advice.pick==='HOLD'?'暂缓':advice.pick)+'。'+advice.reason:
    plan.preferred?'规则建议 '+plan.preferred+'。':'两个方案都超出到达时限，请延后时限或提前就绪。';
  return recommendation+' '+detail+'。';
}
const notes=new Map();
const stored='toc-comparison-event';
const resultLabels={supported:'符合预期',refuted:'偏离预期',insufficient:'证据不足'};
export async function request(path,data) {
  const r=await fetch('/api/decisions/'+path,{method:data?'POST':'GET',
    headers:{'Content-Type':'application/json','X-Toc-Drill':'synthetic'},
    body:data?JSON.stringify(data):undefined,cache:'no-store',signal:AbortSignal.timeout(105000)});
  const value=await r.json();
  if(!r.ok) throw Error(typeof value.detail==='string'?value.detail:'请核对输入范围');
  return value;
}
export function evidenceChanged(plan,layers) {
  return Boolean(plan.sources?.some(row=>{
    const current=layers?.[row.id];
    return !current || current.layerRevision!==row.revision ||
      current.layerDigest!==row.digest || current.layerStatus!==row.status;
  }));
}
export function expireComparison(layers) {
  if(!expired && comparison && (Date.parse(comparison.plan.expires)<=Date.now() || evidenceChanged(comparison.plan,layers))) {
    expired=true;
    return true;
  }
  return false;
}
export async function restoreComparison(render) {
  const id=sessionStorage.getItem(stored);
  if(!id||comparison||busy) return;
  const ticket=generation;
  try {
    const prior=await request('comparison/'+id);
    if(ticket===generation&&!busy&&!comparison) {comparison=prior;Object.assign(settings,prior.plan.inputs);render();}
  } catch {if(ticket===generation) sessionStorage.removeItem(stored);}
}
export function scenarioPanel(body,t,{render,sync,text,button,pair,group,time,layers}) {
  const key=t.id+'|'+t.revision;
  if(chatTask&&chatTask!==key) {
    thread.length=0;draft='';advanced=agentMode=false;message='';
    Object.assign(settings,defaults);discardComparison();
  }
  chatTask=key;
  const content=text('div','','scenario');
  body.append(content);
  const controlled=t.dispatchState==='acknowledged'&&!t.pendingDriverId;
  const active=t.decisions.find(d=>d.state==='pending_observation'&&d.judgment?.expectedMetrics?.taskRevision===t.revision);
  const pending=t.decisions.filter(d=>d.state==='ready_for_review');
  const perform=async(name,fn)=>{
    if(busy) return;
    busy=name;message='';render();
    try {await fn();}
    catch(error){message=error.message||'未确认结果，请同步';}
    finally{busy='';render();sync();}
  };
  const field=(title,key,min,max)=>{
    const label=text('label',title);
    const input=document.createElement('input');
    Object.assign(input,{type:'number',min,max,value:settings[key],required:true,name:key});
    input.oninput=()=>{
      settings[key]=input.valueAsNumber;
      if(comparison) {
        discardComparison();
        content.querySelector('.comparison-results')?.remove();
      }
    };
    label.append(input);return label;
  };
  content.append(text('small','接驳时间 · 任务 v'+t.revision+' · 香港时间'));
  if(busy) content.append(text('p',busy,'ok'));
  if(message) content.append(text('p',message,'warn'));
  if(active) {
    const m=active.judgment.expectedMetrics;
    content.append(group('方案 '+m.selection+' 已批准 · 等待现场反馈',
      pair('计划出发',time(m.pickupAt,true)),pair('预计行驶',m.expectedMinutes+' 分钟'),
      text('p',active.judgment.reason),text('small','演练决策 · 未发送真实通知')));
  }
  for(const d of pending) {
    const point=d.observation;
    if(!point) {content.append(text('p','未读到对应观测，暂不可核实。','warn'));continue;}
    const expected=d.judgment.expectedMetrics.expectedMinutes;
    const note=document.createElement('textarea');
    note.placeholder='填写本次复盘结论';
    note.value=notes.get(d.id)||'';
    note.maxLength=300;
    note.oninput=()=>notes.set(d.id,note.value);
    const section=group('现场已回报 · 请复核',pair('预计 / 回报',expected+' / '+point.actualMinutes+' 分钟'),
      pair('偏差',(point.actualMinutes>expected?'+':'')+(point.actualMinutes-expected)+' 分钟'),
      text('small','观测 v'+point.revision+' · '+time(point.observedAt,true)),note);
    for(const [assessment,title] of Object.entries(resultLabels)) {
      section.append(button(title,()=>{
        if(note.value.trim().length<2) {note.focus();note.placeholder='请先填写复盘结论';return;}
        if(!confirm('将本次合成观测记录为「'+title+'」？')) return;
        perform('核实观测中…',async()=>{
          await request('verify',{revision:t.revision,decision:d.id,decisionRevision:d.revision,
            observationRevision:point.revision,actual:point.actualMinutes,assessment,lesson:note.value.trim()});
          notes.delete(d.id);message='已核实 · 结果已写入复盘';
        });
      }));
    }
    content.append(section);
  }
  content.inert=Boolean(busy);
  if(active)return;
  if(!controlled) {content.append(text('p','请等待现场接单及交接完成。','warn'));return;}
  const form=text('form','','decision-chat');
  const transcript=text('div','','decision-log');
  transcript.setAttribute('role','log');
  transcript.setAttribute('aria-label','本机研判对话');
  const drawThread=()=>{
    transcript.replaceChildren();
    if(!thread.length) transcript.append(text('p','什么时候能出发？告诉我最晚到达时间，我会比较两种安排。','agent-line'));
    for(const entry of thread.slice(-4)) {
      transcript.append(text('p',entry.user,'operator-line'));
      if(entry.reply) transcript.append(text('p',entry.reply,'agent-line'));
    }
    transcript.scrollTop=transcript.scrollHeight;
  };
  drawThread();
  const mode=text('label','Agent 对话','agent-mode');
  const toggle=document.createElement('input');
  toggle.type='checkbox';toggle.checked=agentMode;
  mode.prepend(toggle);
  const policy=text('small','','decision-policy');
  const explain=()=>{
    policy.textContent=agentMode?'发送和快捷方案将请求模型，仅传合成数值。追问从当前证据回答。':
      '默认在本机比较。点击模型研判仅发送合成数值，不发送聊天原文。';
  };
  toggle.onchange=()=>{agentMode=toggle.checked;explain();};
  explain();
  const presetsRow=text('div','','decision-presets');
  const ask=text('textarea','');
  ask.id='decisionMessage';
  ask.placeholder='例：10 分钟后就绪，60 分钟内到达';
  ask.setAttribute('aria-label','询问接驳安排');
  ask.rows=2;ask.maxLength=240;ask.value=draft;
  ask.oninput=()=>{draft=ask.value;};
  const summary=text('small',describe(settings),'decision-summary');
  const options=document.createElement('details');
  options.open=advanced;
  options.ontoggle=()=>{if(options.isConnected) advanced=options.open;};
  options.append(text('summary','高级参数 · 分钟'));
  const inputs=text('div','','decision-inputs');
  inputs.append(field('预计就绪','readyIn',5,120),field('最晚到达','deadlineIn',10,240),field('集合缓冲','buffer',1,30));
  inputs.oninput=()=>{summary.textContent=describe(settings);};
  options.append(inputs);
  const submit=(model,preset)=>{
    if(busy)return;
    const raw=preset?describe(preset):draft.trim();
    const parsed=preset?{settings:preset}:raw?parseRequest(raw,settings):{settings};
    const entry={user:raw||describe(settings)};
    thread.push(entry);
    if(thread.length>6)thread.shift();
    draft='';ask.value='';
    if(parsed.error) {entry.reply=parsed.error;drawThread();ask.focus();return;}
    if(parsed.question&&comparison&&!expired&&!evidenceChanged(comparison.plan,layers)&&Date.parse(comparison.plan.expires)>Date.now()&&
      comparison.plan.revision===t.revision&&comparison.plan.taskId===t.id&&(!model||comparison.advice)) {
      entry.reply=reply(comparison,raw);drawThread();return;
    }
    if(parsed.settings) Object.assign(settings,parsed.settings);
    if(fields.some(([name,,min,max])=>!Number.isSafeInteger(settings[name])||settings[name]<min||settings[name]>max)||
      settings.deadlineIn<=settings.readyIn) {
      entry.reply='请检查高级参数，最晚到达应晚于就绪。';options.open=true;drawThread();return;
    }
    discardComparison();
    const ticket=generation;
    const payload=comparisonPayload(settings,t.revision,model);
    perform(model?'正在请求脱敏研判…':'正在比较两种接驳安排…',async()=>{
      const result=await request('compare',payload);
      if(ticket!==generation)return;
      comparison=result;
      entry.reply=reply(result,raw);
      sessionStorage.setItem(stored,comparison.evidenceId);
    });
  };
  for(const [title,readyIn,deadlineIn,buffer] of presets) {
    const values={readyIn,deadlineIn,buffer};
    const item=button(title,()=>submit(agentMode,values));
    item.type='button';item.title=describe(values);
    presetsRow.append(item);
  }
  const actions=text('div','','decision-actions');
  for(const [withModel,title] of [[false,'规则比较'],[true,'模型研判']]) {
    const btn=button(title,()=>{},withModel?'approve':'');
    btn.type='submit';btn.value=String(withModel);
    actions.append(btn);
  }
  const send=button('↑',()=>{},'decision-send');
  send.setAttribute('aria-label','发送研判问题');send.type='submit';send.value='false';
  const compose=text('div','','decision-compose');
  compose.append(ask,send);
  ask.onkeydown=e=>{
    if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing) {e.preventDefault();if(draft.trim())form.requestSubmit(send);}
  };
  form.onsubmit=e=>{
    e.preventDefault();
    if(e.submitter===send&&!draft.trim()) {ask.focus();return;}
    submit(e.submitter===send?agentMode:e.submitter?.value==='true');
  };
  form.noValidate=true;
  form.append(mode,transcript,presetsRow,compose,summary,actions,options);
  content.append(form,policy);
  requestAnimationFrame(()=>{transcript.scrollTop=transcript.scrollHeight;});
  if(!comparison)return;
  const results=text('div','','comparison-results');
  content.append(results);
  const {plan,advice,requested,agentEvent,evidenceId}=comparison;
  if(expired||evidenceChanged(plan,layers)||plan.revision!==t.revision||plan.taskId!==t.id||Date.parse(plan.expires)<=Date.now()) {
    results.append(text('p','旧方案已失效，请重新比较。','warn'));return;
  }
  results.append(pair('到达时限',time(plan.deadline)),pair('路网估时',plan.expectedMinutes+' 分钟 · 未计拥堵'),
    pair('历史延误预留',plan.margin+' 分钟 · '+plan.priorCount+' 条复盘'));
  const cards=text('div','','choices');
  for(const row of plan.options) {
    const choice=button('',()=>{selected=row;render();});
    choice.dataset.option=row.code;
    choice.setAttribute('aria-pressed',selected?.id===row.id);
    choice.disabled=row.spare<0;
    choice.append(text('b',row.code+(row.extra?' · 预留集合':' · 就绪出发')),text('small',time(row.pickupAt)+' → '+time(row.arrival)),
      text('strong',(row.spare<0?'超时 ':'余量 ')+Math.abs(row.spare)+' 分钟',row.spare<0?'warn':''));
    if(row.rain)choice.append(text('small',rainLabel(row.rain)));
    cards.append(choice);
  }
  results.append(cards,text('p','规则建议 · '+(plan.preferred==='B'?'B，预留集合时间后仍能按时到达':plan.preferred==='A'?'A，延后出发将超时':'均超时，请调整时限')));
  if(plan.sources)results.append(text('small','Foundry · 沿途按匀速估算，雨量为半小时预报。时间建议未计降雨、拥堵或封路。'));
  if(advice) results.append(group('模型建议 · '+(advice.pick==='HOLD'?'暂缓':advice.pick),
    text('p',advice.reason),text('p',advice.risk,'warn'),text('small',advice.model)));
  else if(requested) results.append(text('p','未获得有效模型结果，仅显示规则分析。','warn'));
  if(advice?.managed) {
    const {job,session,version}=advice.managed;
    const proof=document.createElement('details');
    proof.className='managed-proof';
    proof.append(text('summary','MDN Agents · 查看运行证据'),
      text('small','Job '+job.slice(0,8)+' · Session '+session.slice(0,8)+' · v'+version));
    results.append(proof);
  }
  for(const q of plan.questions)results.append(text('p','待核实 · '+q,'warn'));
  results.append(text('small','Agents 回读 '+agentEvent.slice(0,8)+' · '+time(plan.expires)+' 失效'));
  if(!selected)return;
  const note=document.createElement('textarea');
  note.value=reason;note.placeholder='选择此方案的理由及未采用另一项的原因';note.maxLength=300;
  note.oninput=()=>reason=note.value;
  const chosen=selected;
  results.append(note,button('审阅并批准方案 '+chosen.code,()=>{
    if(reason.trim().length<2){note.focus();return;}
    if(!confirm('确认将演练任务调整为 '+time(chosen.pickupAt,true)+' 出发？此操作会使旧路线审批失效。'))return;
    perform('核对快照与任务版本…',async()=>{
      await request('approve',{revision:t.revision,evidenceId,selection:chosen.code,snapshot:chosen.snapshot,reason});
      comparison=null;selected=null;sessionStorage.removeItem(stored);
      message='方案已批准，等待现场回报。';
    });
  },'primary'));
}

export function rainLabel(rain) {
  const label=rain.maximum===null?'降雨未知':'沿线最高 '+rain.maximum+' mm';
  return label+' · 覆盖 '+rain.coverage+'%';
}
