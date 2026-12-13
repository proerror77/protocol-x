const $ = id => document.getElementById(id);
const text = (tag, label) => {
  const el = document.createElement(tag);
  el.textContent = label;
  return el;
};
const time = seconds => new Date(seconds * 1000).toLocaleTimeString('zh-CN', {
  timeZone: 'Asia/Hong_Kong', hour12: false,
});
const phases = {
  monitor: '持续关注', review: '待审阅', approved: '演练时间已写入', invalidated: '原方案已失效',
  sent: '已模拟下发 · 待确认', stop_requested: '已请求停止 · 待现场确认',
  stopped: '现场已模拟停止', completed: '演练已完成', closed: '已结束关注',
};
const status = { missing: '缺失', expired: '已过期', satisfied: '有效', conflict: '冲突', cancelled: '已停止' };
const airport = [22.314, 113.936], crossing = [22.351, 114.066], hotel = [22.305, 114.17];
let line, point, renderRoute;
if (window.L) {
  const map = L.map('map', { scrollWheelZoom: false });
  L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    { attribution: '© Esri', maxZoom: 16 }).addTo(map);
  const alt = [airport, [22.331,114.013], [22.36,114.046], [22.379,114.11], [22.34,114.164], hotel];
  const alternate = L.polyline(alt, { color: '#8eb6ff', weight: 3, dashArray: '6 7' }).addTo(map);
  const original = [airport, [22.321,114.01], crossing, [22.347,114.127], hotel];
  line = L.polyline(original, { weight: 4 }).addTo(map);
  function mark(latlng, name, direction) {
    return L.circleMarker(latlng, { radius: 7, color: '#fff', fillOpacity: 1, weight: 2 })
      .addTo(map).bindTooltip(name, { permanent: true, direction, className: 'place' });
  }
  const start = mark(airport, '香港机场', 'bottom');
  const end = mark(hotel, '九龙酒店', 'bottom');
  point = mark(crossing, '关键路口', 'top');
  map.fitBounds(alt, { padding: [38,55] });
  let lastRun;
  renderRoute = (run, row) => {
    const imported = run.geometry.length > 0;
    if (imported && !row.detour) alternate.remove();
    else alternate.setLatLngs(imported ? row.detour.coordinates.map(([x,y]) => [y,x]) : alt).addTo(map);
    $('alt-icon').hidden = imported && !row.detour;
    $('alt-label').textContent = imported ? (row.detour ? '绕行候选' : '无已核实备用线') : '演练备用线';
    if (run.run === lastRun) return;
    lastRun = run.run;
    const coords = imported ? run.geometry.map(([x,y]) => [y,x]) : original;
    line.setLatLngs(coords);
    start.setLatLng(coords[0]).setTooltipContent(imported ? '起点 A' : '香港机场');
    end.setLatLng(coords.at(-1)).setTooltipContent(imported ? '终点 B' : '九龙酒店');
    point.setLatLng(imported ? coords[Math.floor(coords.length/2)] : crossing).setTooltipContent('模拟路口');
    map.fitBounds(line.getBounds(), { padding: [40,60], maxZoom: 15 });
  };
} else $('map').textContent = '地图引擎不可用，仍可查看证据与时间轴。';

let state, busy = false, index = null;
function action(label, op, choice) {
  const button = text('button', label);
  button.className = 'primary';
  button.disabled = busy || index !== null;
  button.onclick = () => request(op, choice);
  return button;
}
function renderResponses(row, frozen) {
  const list = $('responses');
  const tracks = (row.impact?.responses || []).filter(t => t.episode > 0);
  const labels = { open: '待跟进', acknowledged: '已接手', resolved: '已恢复', archived: '已归档' };
  const count = status => tracks.filter(t => t.status === status).length;
  const unresolved = tracks.filter(t => t.outcome === 'unresolved').length;
  $('response-count').textContent = row.phase === 'closed' || row.phase === 'completed'
    ? `已恢复 ${tracks.filter(t => t.outcome === 'recovered').length} · 未解决 ${unresolved}`
    : `待跟进 ${count('open')} · 已接手 ${count('acknowledged')} · 已恢复 ${count('resolved')}`;
  list.replaceChildren();
  if (!tracks.length) list.append(text('small', '当前无异常记录'));
  for (const t of tracks) {
    const card = document.createElement('article');
    card.dataset.source = t.key;
    card.dataset.status = t.status;
    const stateLabel = t.outcome === 'unresolved' ? '未解决 · 已归档'
      : t.outcome === 'recovered' ? '已恢复' : labels[t.status];
    const title = text('strong', t.owner + ' · ' + stateLabel);
    const badge = text('small', '#' + t.episode + ' · ' + time(Date.parse(t.openedAt) / 1000));
    card.append(title, text('div', t.measure), badge);
    if (t.acknowledgedBy) card.append(text('small', t.acknowledgedBy + ' 席接手 ' + time(Date.parse(t.acknowledgedAt) / 1000)));
    if (t.resolvedAt) card.append(text('small', '恢复观测 ' + time(Date.parse(t.resolvedAt) / 1000)));
    if (!frozen && t.status === 'open') {
      const accept = text('button', '确认跟进');
      accept.onclick = () => request('accept', undefined, t);
      card.append(accept);
    }
    list.append(card);
  }
}
function show() {
  if (!state) return;
  const history = state.history;
  const row = index === null ? state : history[index];
  const frozen = busy || index !== null || row.phase === 'closed';
  $('runtime').textContent = 'MDN · ' + state.binding.release.slice(0, 8) + '　席位 ' + row.seat + ' / ' + row.epoch;
  $('coverage').textContent = row.requirements.filter(x => x.status === 'satisfied').length + ' / 4 有效';
  $('sources').replaceChildren();
  for (const item of row.requirements) {
    const card = document.createElement('article');
    const badge = text('em', status[item.status]);
    if (item.status === 'satisfied') badge.className = 'ok';
    card.append(text('strong', item.question), badge, text('span', '　' + item.label + ' · ' + item.source),
      text('small', time(item.at) + ' 观测　' + time(item.until) + ' 到期 · v' + item.version));
    if (row.checks[item.id]) {
      card.append(text('small', item.owner + ' · 核实任务 ' + row.checks[item.id].id.slice(0, 7)));
      if (!frozen && item.id === 'vehicle') card.append(action('模拟恢复定位', 'online'));
      if (!frozen && item.id === 'road') card.append(action('模拟现场核实通行', 'verify'));
    }
    $('sources').append(card);
  }
  const road = row.requirements.find(item => item.id === 'road');
  const color = road.status !== 'satisfied' ? '#ffcc88' : road.label === '封闭' ? '#ff7575' : '#72e1ce';
  line?.setStyle({ color, dashArray: road.status === 'satisfied' ? '' : '4 8' });
  point?.setStyle({ fillColor: color });
  $('risk').textContent = '风险 · ' + row.risk;
  $('road').textContent = '路口 · ' + road.label + ' / ' + status[road.status];
  $('inject').hidden = $('takeover').hidden = frozen;
  $('takeover').textContent = (row.seat === 'A' ? 'B' : 'A') + ' 席接管';
  $('finish').hidden = frozen || ['sent','stop_requested'].includes(row.phase);
  renderRoute?.(state, row);
  renderResponses(row, frozen);
  const impact = row.impact;
  const box = $('impact');
  box.hidden = !impact;
  if (impact) {
    const labels = { hold: '暂停提交', verify: '补充核实', reroute: '建议绕行', weather_review: '复核台风影响',
      reschedule: '建议改时', confirm_stop: '核对停止回执', monitor: '持续监测', reassess: '重新评估', close: '已归档' };
    box.replaceChildren(text('small', 'MDN Foundry · 影响记录 #' + impact.sequence),
      text('strong', labels[impact.response] + ' · ' + impact.owner), text('em', impact.reason),
      text('small', impact.provider === 'OSRM' ?
        '原线 ' + (impact.meters / 1000).toFixed(1) + ' km · ' + Math.ceil(impact.seconds / 60) + ' 分钟 · 静态路网' :
        '合成路线 · 不含实时路况'),
      text('small', '路线 ' + impact.routeDigest.slice(0,10) + ' · ' + impact.policy));
  }
  const decision = $('decision');
  decision.replaceChildren(text('strong', phases[row.phase]));
  if (row.choice) decision.append(text('small', '上次选择 · ' + row.choice.title + '　' + time(row.choice.pickup)));
  if (!frozen) {
    const next = {
      review: ['批准演练时间', 'approve'], approved: ['模拟下发', 'dispatch'],
      sent: ['模拟收到完成回执', 'ack'], stop_requested: ['模拟确认已停止', 'stopped'],
    }[row.phase];
    if (next) decision.append(action(...next));
    if (row.phase === 'sent') decision.append(action('请求停止', 'stop'));
  }
  const options = $('options');
  options.replaceChildren();
  if (!row.options.length && row.phase !== 'closed') options.append(text('p', '核实缺失或冲突的信息后再比较方案。'));
  for (const option of row.options) {
    const card = document.createElement('article');
    card.append(text('strong', option.title + '　+' + option.cost + ' HKD'),
      text('small', '出发 ' + time(option.pickup) + '　预计抵达 ' + time(option.eta)));
    if (option.id === 'detour' && row.detour) {
      card.append(text('small', `路网候选 ${(row.detour.meters/1000).toFixed(1)} km · 距模拟封闭点 ≥ ${row.detour.clearance} m · 待人工复核`));
    } else if (option.id !== 'wait') card.append(text('small', '演练假设 · 非已验证道路'));
    if (!option.feasible) card.append(text('em', '当前不可用'));
    else if (!frozen && ['monitor','invalidated','stopped'].includes(row.phase)) {
      card.append(action('提交审阅', 'stage', option.id));
    }
    options.append(card);
  }
  const evidence = $('evidence');
  evidence.replaceChildren(text('small', '证据 ' + row.digest.slice(0,12) + ' · 规则 hkg-v2'));
  if (row.review) evidence.append(text('small', '审阅快照 ' + row.review.snapshot.slice(0,12)));
  if (row.receipt) evidence.append(text('small', 'MDN 读回 v' + row.receipt.revision + ' · ' + row.receipt.pickup));
  if (row.command) evidence.append(text('small', '指令 ' + row.command.slice(0,12)));
  $('mode').textContent = index === null ? '演练时间轴' : '只读回放 · ' + time(row.at);
  $('start').disabled = busy || index !== null;
  $('cursor').max = history.length - 1;
  $('cursor').value = index ?? history.length - 1;
  $('cursor').disabled = busy || history.length < 2;
  $('latest').disabled = index === null || busy;
  $('events').replaceChildren();
  history.forEach((entry, i) => {
    const button = text('button', entry.title);
    button.prepend(text('small', time(entry.at) + ' · v' + entry.revision));
    if (entry.revision === row.revision) button.className = 'active';
    button.disabled = busy;
    button.onclick = () => replay(i);
    $('events').append(button);
  });
  const selected = $('events').querySelector('.active');
  $('events').scrollLeft = selected.offsetLeft - $('events').firstChild.offsetLeft;
}
function replay(i) {
  index = i;
  $('notice').textContent = i === null ? '已返回当前演练。' : '只读历史 · 回放不会发送指令或重新执行操作。';
  show();
}
async function request(op, choice, track) {
  if (busy || index !== null) return;
  busy = true;
  let redraw = false;
  $('start').disabled = true;
  if (op) $('notice').textContent = '正在核对演练状态和 MDN 记录…';
  const run = state?.run || new URLSearchParams(location.search).get('run');
  try {
    const create = op === 'new';
    const payload = !op || create ? null : {
      op, choice, source: track?.key, episode: track?.episode, revision: state.revision, command: state.command, snapshot: state.review?.snapshot,
      seat: op === 'takeover' ? (state.seat === 'A' ? 'B' : 'A') : state.seat,
    };
    const res = await fetch('/api/drills/storm' + (create ? '' : '/' + encodeURIComponent(run)), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || '无法读取演练');
    if (!op && (index !== null || data.revision === state?.revision)) return;
    redraw = true;
    state = data;
    index = null;
    history.replaceState(null, '', '?run=' + state.run);
    $('notice').textContent = state.history.at(-1).title + '　·　' + phases[state.phase];
  } catch (error) {
    $('notice').textContent = '操作未确认 · ' + error.message;
    if (state) {
      $('decision').replaceChildren(text('em', '状态待重新核实，请刷新页面。'));
      $('options').replaceChildren();
      renderResponses(state, true);
      $('inject').hidden = $('takeover').hidden = $('finish').hidden = true;
    }
  } finally {
    busy = false;
    $('start').disabled = false;
    if (redraw) show();
  }
}
$('start').onclick = () => request('new');
$('cursor').oninput = e => replay(Number(e.target.value));
$('latest').onclick = () => { replay(null); request(); };
document.querySelectorAll('[data-op]').forEach(b => b.onclick = () => request(b.dataset.op));
if (/^[a-f0-9]{32}$/.test(new URLSearchParams(location.search).get('run'))) request();
setInterval(() => { if (state && !document.hidden && state.phase !== 'closed' && index === null) request(); }, 5000);
