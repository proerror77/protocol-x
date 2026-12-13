let comparison, busy='', message='', selected=null, reason='', expired=false;
const settings={readyIn:10,deadlineIn:65,buffer:10};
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
export function expireComparison() {
  if(!expired && comparison && Date.parse(comparison.plan.expires)<=Date.now()) {
    expired=true;
    return true;
  }
  return false;
}
export async function restoreComparison(render) {
  const id=sessionStorage.getItem(stored);
  if(!id||comparison||busy) return;
  try {
    const prior=await request('comparison/'+id);
    if(!busy&&!comparison) {comparison=prior;Object.assign(settings,prior.plan.inputs);render();}
  } catch {sessionStorage.removeItem(stored);}
}
export function scenarioPanel(body,t,{render,sync,text,button,pair,group,time}) {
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
        selected=null;reason='';comparison=null;sessionStorage.removeItem(stored);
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
  const form=document.createElement('form');
  form.append(text('b','比较两种出发安排'),text('p','以下均为从现在起的分钟数。集合缓冲为方案 B 额外等待时间。'));
  const inputs=text('div','','decision-inputs');
  inputs.append(field('预计就绪','readyIn',5,120),field('最晚到达','deadlineIn',10,240),field('集合缓冲','buffer',1,30));
  form.append(inputs);
  for(const [withModel,title] of [[false,'规则比较'],[true,'模型研判']]) {
    const btn=button(title,()=>{},withModel?'approve':'');
    btn.type='submit';btn.value=String(withModel);
    form.append(btn);
  }
  form.onsubmit=e=>{
    e.preventDefault();
    const model=e.submitter?.value==='true';
    perform(model?'正在计算并请求脱敏研判…':'正在建立两个 Scenario…',async()=>{
      selected=null;reason='';expired=false;
      sessionStorage.removeItem(stored);comparison=null;
      comparison=await request('compare',{revision:t.revision,...settings,model});
      sessionStorage.setItem(stored,comparison.evidenceId);
    });
  };
  content.append(form,text('p','模型仅接收合成数值摘要，无法批准或执行。'));
  if(!comparison)return;
  const results=text('div','','comparison-results');
  content.append(results);
  const {plan,advice,requested,agentEvent,evidenceId}=comparison;
  if(plan.revision!==t.revision||plan.taskId!==t.id||Date.parse(plan.expires)<=Date.now()) {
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
    cards.append(choice);
  }
  results.append(cards,text('p','规则建议 · '+(plan.preferred==='B'?'B，预留集合时间后仍能按时到达':plan.preferred==='A'?'A，延后出发将超时':'均超时，请调整时限')));
  if(advice) results.append(group('模型建议 · '+(advice.pick==='HOLD'?'暂缓':advice.pick),
    text('p',advice.reason),text('p',advice.risk,'warn'),text('small',advice.model)));
  else if(requested) results.append(text('p','未获得有效模型结果，仅显示规则分析。','warn'));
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
