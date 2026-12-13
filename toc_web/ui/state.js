export function locations(snapshot, tak, now) {
  const latest = new Map();
  function offer(uid, entity, time, stale) {
    const observed = Date.parse(time), expiry = Date.parse(stale);
    if (!uid || !Number.isFinite(observed) || observed > now) return;
    const old = latest.get(uid);
    if (old && old.observed > observed) return;
    const valid = expiry > now && Number.isFinite(entity.latitude) && Number.isFinite(entity.longitude)
      && Math.abs(entity.latitude) <= 90 && Math.abs(entity.longitude) <= 180;
    const conflict = old?.observed === observed &&
      (!old.value || old.value.latitude !== entity.latitude || old.value.longitude !== entity.longitude);
    latest.set(uid,{observed, value:valid && !conflict ? entity : null});
  }
  for (const item of snapshot.observations) {
    if (item.category !== 'position') continue;
    offer(item.cotUid,{...item, callsign:item.callsign || item.cotUid, color:'#ffcd85'},item.observedAt,item.staleAt);
  }
  for (const item of tak.entities) {
    offer(item.uid,{...item,callsign:item.callsign || item.uid,color:'#ffcd85'},item.time,item.stale);
  }
  return [...latest.values()].map(entry=>entry.value).filter(Boolean);
}

export function timeline(task) {
  if (!task) return [];
  const rows = [];
  for (const step of task.log) rows.push({id:'log-'+step.id, at:step.timestamp,
    title:({assigned:'任务分配',acknowledged:'人员接单',completed:'任务完成',declined:'拒绝接单',cancelled:'任务取消'})[step.newState] || step.newState,
    note:'任务状态变更 · ' + step.action});
  for (const item of task.receipts) rows.push({id:'receipt-'+item.id,at:item.receivedAt,title:'设备收到',
    note:(item.client||'设备')+' 确认接收 v' + item.taskRevision + '，人员接单需另行确认。'});
  for (const plan of task.proposals||[]) {
    const note='任务 v'+plan.taskRevision+' · '+(plan.meters/1000).toFixed(1)+' km · '+plan.id.slice(0,8);
    rows.push({id:'propose-'+plan.id,at:plan.plannedAt,title:'路线提交',note});
    if(plan.reviewedAt) rows.push({id:'review-'+plan.id,at:plan.reviewedAt,
      title:plan.reviewState==='approved'?'路线批准':'路线驳回',note:note+' · 无现场下发'});
  }
  for (const item of task.decisions) {
    rows.push({id:'decision-'+item.id,at:item.approvedAt,title:'方案批准',note:item.name});
    if (item.outcome) rows.push({id:'outcome-'+item.id,at:item.outcome.reviewedAt,title:'结果复盘',note:item.outcome.lesson});
  }
  return rows.filter(row=>Number.isFinite(Date.parse(row.at))).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
}

export function routeChange(before, after) {
  const changed = before && after && JSON.stringify(before.coordinates)!==JSON.stringify(after.coordinates);
  if (!changed) return null;
  const difference=(a,b)=>[...new Set(a.filter(name=>!b.includes(name)))];
  const old=before.streets||[], next=after.streets||[];
  return {
    meters:Math.round(after.meters-before.meters), seconds:after.seconds-before.seconds,
    added:difference(next,old),removed:difference(old,next)
  };
}
