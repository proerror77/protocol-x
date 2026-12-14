// This inbox never queries a traffic provider. A draft is an isolated Foundry Scenario.
const hongKong = new Intl.DateTimeFormat('zh-CN', {
  timeZone:'Asia/Hong_Kong', month:'2-digit', day:'2-digit', hourCycle:'h23',
  hour:'2-digit', minute:'2-digit', second:'2-digit',
});
const time = value => hongKong.format(Date.parse(value));
const roles = {driver:'司机', greeter:'接机员', staff:'工作人员'};
const validId = id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
const fresh = row => {
  const start = Date.parse(row.observedAt), end = Date.parse(row.expiresAt);
  return start <= Date.now() && Date.now() < end && end-start === 180000;
};

export function trafficReviews({root, api, context, alternatives}) {
  const trigger = root.querySelector('#map-reviews');
  const link = root.querySelector('[data-eta=review]');
  const dialog = root.querySelector('#traffic-reviews');
  const el = name => dialog.querySelector('[data-review='+name+']');
  const items = el('items'), members = el('members'), status = el('status');
  let event, pending, timer, draftTimer, linked, rows = [], people = [];
  const allowed = () => event && context().eventId === event && context().role === 'dispatcher';
  const current = () => rows.find(row => row.id === items.value);
  const member = () => people.find(row => row.id === members.value);
  const base = () => '/api/events/'+encodeURIComponent(event)+'/traffic-reviews';

  function clearDraft() {
    clearTimeout(draftTimer);
    if (!el('options').hidden) status.textContent = '';
    el('options').hidden = true;
    for (const name of ['route','route-id','staff','staff-id']) el(name).textContent = '';
  }

  function controls() {
    const row = current();
    for (const node of [items,members,el('refresh'),el('ack'),el('close')]) node.disabled = Boolean(pending);
    el('body').hidden = !rows.length;
    el('details').hidden = !row;
    el('planning').hidden = !row || !fresh(row);
    el('compare').disabled = Boolean(pending) || !row || !fresh(row) || !member();
    if (!row) return;
    el('ack').hidden = row.state !== 'pending';
    el('close').hidden = row.state !== 'acknowledged';
    el('validity').textContent = fresh(row) ? '路况证据至 '+time(row.expiresAt)+' 有效' :
      '证据已失效。请从地图手动查询新路况，旧事项仍可确认与办结。';
  }

  function select() {
    clearTimeout(timer);
    clearDraft();
    members.value = '';
    controls();
    const row = current();
    if (row && fresh(row)) {
      timer = setTimeout(() => {
        clearDraft();
        controls();
      }, Date.parse(row.expiresAt)-Date.now());
    }
  }

  function fill(id) {
    items.replaceChildren();
    for (const row of rows) {
      const state = row.state === 'pending' ? '待确认' : '已收到';
      items.add(new Option(state+' · '+time(row.observedAt)+' · '+row.id.slice(0,8),row.id));
    }
    // A deep link must never silently select a different incident.
    if (id && !rows.some(row => row.id === id)) {
      if (rows.length) items.add(new Option('请选择其他事项',''),0);
      items.value = '';
      status.textContent = '该事项未在未结列表中找到，请刷新核对。';
    } else if (rows.length) items.value = id || rows[0].id;
    else items.value = '';
    select();
  }

  function reset() {
    pending?.abort();
    pending = null;
    clearTimeout(timer);
    rows = [];
    people = [];
    items.replaceChildren();
    members.replaceChildren();
    clearDraft();
    status.textContent = '';
    controls();
  }

  function dismiss() {
    if (dialog.open) dialog.close();
    reset();
  }
  function configure(enabled) {
    dismiss();
    event = enabled && context().role === 'dispatcher' ? context().eventId : null;
    trigger.hidden = !event;
    bind(null);
  }
  function bind(id) {
    if (linked && linked !== id && current()?.id === linked) clearDraft();
    linked = allowed() && validId(id) ? id : null;
    link.hidden = !linked;
  }

  async function run(url, body, success, timeout=20000) {
    if (pending || !dialog.open || !allowed()) return;
    const request = pending = new AbortController();
    clearDraft();
    controls();
    status.textContent = body ? '正在核对 Foundry 记录…' : '正在读取未结事项…';
    try {
      const data = await api(url, {
        cache:'no-store', signal:AbortSignal.any([request.signal,AbortSignal.timeout(timeout)]),
        ...(body ? {method:'POST',body:JSON.stringify(body)} : {}),
      });
      if (pending !== request || !allowed() || !dialog.open) return;
      status.textContent = '';
      success(data);
    } catch {
      if (pending !== request || !allowed() || !dialog.open) return;
      rows = [];
      people = [];
      clearDraft();
      status.textContent = body ? '操作结果未确认，请刷新核对状态后再处理。' : '未能核实复核列表，请刷新。';
    } finally {
      if (pending === request) {
        pending = null;
        if (!allowed()) dismiss();
        else controls();
      }
    }
  }

  function load(id) {
    if (pending || !allowed()) return;
    if (!dialog.open) dialog.showModal();
    reset();
    return run(base(),null,data=>{
      rows = data.items.filter(row=>validId(row.id) && ['pending','acknowledged'].includes(row.state)
        && Number.isSafeInteger(row.revision) && row.revision>0 && Number.isFinite(Date.parse(row.observedAt)))
        .sort((a,b)=>Date.parse(b.observedAt)-Date.parse(a.observedAt));
      people = data.members.filter(p=>p.id && Object.hasOwn(roles,p.role));
      members.add(new Option(people.length ? '选择联系人' : '当前没有可选联系人',''));
      for (const p of people) members.add(new Option(p.callsign+' · '+roles[p.role],p.id));
      status.textContent = rows.length ? rows.length+' 项未结，请核对观测时间。' : '本活动暂无未结事项。';
      fill(id);
    });
  }

  function transition(action) {
    const row = current();
    if (!row || row.state !== (action==='ack' ? 'pending' : 'acknowledged')) return;
    const close = action==='close';
    return run(base()+'/'+row.id+'/'+action,{revision:row.revision},next=>{
      if (next.id!==row.id || next.revision!==row.revision+1 ||
          next.state!==(close?'closed':'acknowledged')) throw Error('Stale review');
      rows = close ? rows.filter(item=>item!==row) : rows.map(item=>item===row?next:item);
      if (close && linked===row.id) bind(null);
      fill(close?null:row.id);
      status.textContent = (close?'已办结 ':'已确认收到 ')+row.id.slice(0,8)+' · 仍有 '+rows.length+' 项未结';
    });
  }

  function compare() {
    const row=current(), person=member();
    if (!row || !fresh(row) || !person) return;
    return run(base()+'/'+row.id+'/compare',{revision:row.revision,membershipId:person.id},result=>{
      const route=result.options.find(o=>o.strategy==='check_route' && o.membershipId==='');
      const staff=result.options.find(o=>o.strategy==='check_staff' && o.membershipId===person.id);
      const expires=Date.parse(result.expiresAt);
      if (result.options.length!==2 || !route?.scenarioId || !staff?.scenarioId ||
          route.scenarioId===staff.scenarioId || row!==current() || member()!==person ||
          !fresh(row) || !(expires>Date.now() && expires<=Date.parse(row.expiresAt))) throw Error('Stale draft');
      const roads = row.id===linked ? alternatives() : [];
      el('route').textContent = roads.length ? 'OSRM 静态备选 · '+roads.map(r=>
        (r.meters/1000).toFixed(1)+' 公里 / '+Math.ceil(r.seconds/60)+' 分钟').join('；')+'。未计拥堵。' :
        '请在地图核对途经点和道路，当前缺少可关联的备选路线。';
      el('staff').textContent = '拟向 '+person.callsign+' 核实支援意向，尚未联系，可用性待确认。';
      el('route-id').textContent = 'Scenario '+route.scenarioId.slice(0,8);
      el('staff-id').textContent = 'Scenario '+staff.scenarioId.slice(0,8);
      el('options').hidden = false;
      draftTimer = setTimeout(() => {
        clearDraft();
        status.textContent = '草稿已过期，请重新核对路况。';
      },expires-Date.now());
      status.textContent = '已核实两份 Foundry 草稿 · '+time(result.expiresAt)+' 到期';
    },55000);
  }

  trigger.onclick = () => load();
  link.onclick = () => linked && load(linked);
  el('refresh').onclick = () => load();
  el('dismiss').onclick = dismiss;
  dialog.onclose = () => { if(!dialog.open) reset(); };
  el('ack').onclick = () => transition('ack');
  el('close').onclick = () => transition('close');
  el('compare').onclick = compare;
  items.onchange = () => { status.textContent=''; select(); };
  members.onchange = () => { status.textContent=''; clearDraft(); controls(); };
  return {configure,dismiss,bind};
}
