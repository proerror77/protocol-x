const headings={
  TransferLegDispatchStateLog:'接驳任务',TransferLegHandoffStateLog:'人员交接',
  RouteImpactReviewStateLog:'最近路线审阅',ArrivalPlanReceptionStageLog:'到达接待',SessionSessionStateLog:'活动场次'
};
const states={assigned:'待接单',acknowledged:'已接单',completed:'已完成',cancelled:'已取消',declined:'已拒绝',
  idle:'无需交接',requested:'等待原司机停止',released:'等待司机接单',closed:'已结束',
  pending:'待审阅',approved:'已批准',rejected:'已驳回'};
const actions={CreateTransferLeg:'分配任务',RequestHandoff:'申请换人',WithdrawHandoff:'撤回交接',
  ReleaseToDriver:'确认停止并交接',AcceptTransfer:'确认接单',CompleteTransfer:'完成任务',
  CancelTransferLeg:'取消任务',DeclineTransfer:'拒绝接单',ReassignDriver:'重新分配',
  ProposeShuttleRoute:'提交路线',ApproveShuttleRoute:'批准路线',RejectShuttleRoute:'驳回路线'};
const checks={blocked:'条件未满足',needs_input:'待补参数',needs_check:'待核实',ready:'可提交'};
const duration=n=>n==null?'未知':n>=3600?Math.floor(n/3600)+' 小时 '+Math.floor(n%3600/60)+' 分钟':
  n>=60?Math.floor(n/60)+' 分 '+n%60+' 秒':n+' 秒';

export function processPanel(body,data,{text,button,pair,group,time,open,refreshProcess}) {
  if(!data||data.failed) {
    body.append(text('p',data?'流程暂不可用，未显示旧结果。':'正在核对 Foundry 流程…'));
    if(data) body.append(button('重新读取',refreshProcess));
    return;
  }
  const {worker,agent}=data;
  const running=data.tracked&&worker.online;
  body.append(text('small','Machinery  /  v'+data.revision),
    pair('任务订阅',running?'扫描中 · '+data.cursor:data.tracked?'扫描未确认':'未订阅',running?'ok':'warn'));
  for(const item of data.processes) {
    const over=item.limit && item.elapsed>=item.limit;
    const stale=item.kind==='RouteImpactReviewStateLog' && ['expired','superseded'].includes(data.routeState);
    const caption=states[item.state]||item.state;
    const section=group(headings[item.kind],pair('状态',stale?caption+' · 已失效':caption,over||stale?'warn':'ok'));
    section.className='process-stage';
    section.append(pair(over?'已超时 · 停留':'停留',duration(item.elapsed)+(item.limit?' / '+duration(item.limit):''),over?'warn':''));
    if(item.limit) {
      const progress=document.createElement('progress');
      progress.max=item.limit;
      progress.value=item.elapsed||0;
      progress.className=over?'late':'';
      section.append(progress);
    }
    const trace=text('div','','process-trace');
    for(const step of item.history.slice(-3)) {
      const line=text('div','');
      line.append(text('small',time(step.recordedAt)),text('span',actions[step.action]||step.action||states[step.to]));
      trace.append(line);
    }
    section.append(trace);
    if(item.conformance!=='conforming') section.append(text('p',item.conformance==='deviation'?'路径偏离发布模型':'当前记录不足以核对路径','warn'));
    body.append(section);
  }
  const candidates=group('候选操作');
  for(const a of data.actions) {
    const row=pair(actions[a.action]||a.action,checks[a.status],a.status==='blocked'?'warn':'');
    row.title=a.missing.join(', ');
    candidates.append(row);
  }
  if(data.actions.some(a=>['RequestHandoff','WithdrawHandoff'].includes(a.action)&&['needs_input','ready'].includes(a.status))) {
    candidates.append(button('查看交接人员',()=>window.dispatchEvent(new Event('showoperators'))));
  }
  candidates.append(button('查看路线',()=>open('routes')),text('p','仅列出流程候选。提交仍须满足角色、版本和回执要求。'));
  body.append(candidates);
  const events=group('流程通知');
  for(const note of data.notifications) events.append(text('small',time(note.at,true)),text('p',note.message));
  if(!data.notifications.length) events.append(text('p','暂无通知'));
  body.append(events);
  const delivery=group('MDN Agents · 会话回执',
    pair('任务变更事件',agent?agent.received+' 条':'未核实'),
    pair('最近接收',agent?.last?time(agent.last,true):'暂无'));
  if(agent) delivery.append(text('small','Session '+agent.session.slice(0,8)));
  if(worker.deliveries.failed) delivery.append(pair('历史投递失败',worker.deliveries.failed+' 次','warn'));
  body.append(delivery);
  const rules=group('已绑定规则');
  for(const rule of data.rules) rules.append(pair(rule.name,rule.error?'异常':rule.enabled?'启用':'停用'));
  rules.append(text('p','已发布流程 · '+data.catalog.map(k=>headings[k]||k).join('、')));
  body.append(rules,button('刷新流程',refreshProcess));
}
