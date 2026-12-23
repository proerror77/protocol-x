/**
 * TOC Web · 富途女子冠军赛（清水湾自调度与政警联络官实战沙盘面板）
 */
export const CONTROL_MODE_LABELS = {
  open: '双向正常通行',
  tidal_single_lane: '单线双程潮汐管制',
  permit_and_player_only: '禁区证专车受控放行',
  emergency_all_hold: '急救清道全线静默封控',
};

export const CONTROL_MODE_COLORS = {
  open: '#59ffe3',
  tidal_single_lane: '#ffb347',
  permit_and_player_only: '#58b8ff',
  emergency_all_hold: '#ff5c6c',
};

export const TICKET_STATE_LABELS = {
  draft_requested: '待联络官通报',
  relayed_to_agency: '已通报政警 · 待回执',
  agency_acknowledged: '政警已收悉 · 待批复',
  cleared_window: '已核准绿波放行',
  denied_hold: '警方驳回 · 维持截流',
  cancelled: '已撤单',
};

export const HOLD_STATE_LABELS = {
  clear: '正常驶入',
  holding_outer: '白水碗外围蓄车截流',
  awaiting_liaison_clearance: '待联络官放行窗口',
  escorted_release: '警政核准潮汐绿波',
};

export const SERVICE_CLASS_LABELS = {
  player_dedicated: 'LPGA 球员专车 (P1/P2)',
  vip_courtesy: 'VVIP 礼宾专车 (P2)',
  staff_logistics: '赛事转播/工作车 (P3)',
  spectator_shuttle: '观众穿梭大巴 (P4)',
};

// Clearwater Bay Peninsula Chokepoint Spine (Hang Hau / TKO -> Pak Shui Wan -> Tai Au Mun Roundabout -> Tai Wan Tau -> CWBGCC Clubhouse)
export const CLEARWATER_CORRIDOR_COORDS = [
  [22.3156, 114.2644],
  [22.3312, 114.2638],
  [22.3125, 114.2732],
  [22.2974, 114.2835],
  [22.2869, 114.2891],
  [22.2755, 114.2962],
  [22.2662, 114.3014],
];

export function formatBadgeStatus(cw) {
  if (!cw?.pressure) return '清水湾沙盘';
  const mode = CONTROL_MODE_LABELS[cw.pressure.controlMode] || cw.pressure.controlMode;
  const alerts = cw.pressure.spillbackVehicles + cw.pressure.teeTimeBreachCount;
  return `Wave ${cw.currentWave} · ${mode}` + (alerts > 0 ? ` · 告警 ${alerts}` : ' · 零倒灌');
}

export function renderClearwaterPanel(body, cw, helpers) {
  const { text, button, pair, group, time, onAction, onSelectTask, busy } = helpers;
  if (!cw) {
    body.append(text('p', '正在同步 TocOperations@3.7.0 清水湾政警协同态势…'));
    return;
  }

  const p = cw.pressure;
  const hasCrisis = p.spillbackVehicles > 0 || p.teeTimeBreachCount > 0 || p.chokepointOverloadVehicles > 0;

  body.append(
    text('small', `TocOperations@${cw.version} · ${cw.release.slice(0, 12)}`),
    text('h3', '富途女子冠军赛 · 清水湾政警沙盘'),
  );

  // 1. 4-Wave Tabletop Wargame Stepper
  const waveBox = group('实战沙盘四波次推演');
  const grid = text('div', '', 'cw-wave-grid');
  const waves = [
    [1, 'Wave 1 · 早高峰洪峰', '36车并发涌入会所'],
    [2, 'Wave 2 · 警务处潮汐', '大坳门路擦碰限流'],
    [3, 'Wave 3 · 削峰保球手', '截大巴+联络官绿波'],
    [4, 'Wave 4 · 盲区+救护', 'RNS换备车+清道恢复'],
  ];
  for (const [num, title, sub] of waves) {
    const btn = button('', () => onAction('/api/clearwater/wave', { wave: num }));
    btn.disabled = busy;
    btn.setAttribute('aria-pressed', String(cw.currentWave === num));
    btn.append(text('b', title), text('small', sub));
    grid.append(btn);
  }
  waveBox.append(grid);
  const latestWave = cw.waveHistory?.[cw.waveHistory.length - 1];
  if (latestWave) waveBox.append(text('p', latestWave.summary, hasCrisis ? 'warn' : ''));
  body.append(waveBox);

  // 2. Real-time Chokepoint & Spillback KPIs
  const kpiWrap = text('div', '', 'cw-kpis');
  const addKpi = (label, val, bad) => {
    const card = text('div', '', 'cw-kpi' + (bad ? ' bad' : ''));
    card.append(text('small', label), text('b', val));
    kpiWrap.append(card);
  };
  addKpi('会所落客湾倒灌 (红线 0)', `${p.spillbackVehicles} 台`, p.spillbackVehicles > 0);
  addKpi('LPGA 开球迟到违约', `${p.teeTimeBreachCount} 组`, p.teeTimeBreachCount > 0);
  addKpi('大坳门路峰值 / 警政配额', `${p.peak15MinDemand} / ${p.maxVehiclesPer15Min} 台`, p.chokepointOverloadVehicles > 0);
  addKpi('白水碗外围蓄车区占用', `${p.outerHoldingOccupied} / ${p.outerHoldingCapacity} 台`, false);
  body.append(kpiWrap);

  // 3. Active Gov-Police Directive & Liaison Entry Form
  const activeDir = cw.directives?.find((d) => d.status === 'active') || cw.directives?.[0];
  const dirGroup = group('大坳门路咽喉 · 政警现行管制令');
  if (activeDir) {
    const badgeCls = activeDir.controlMode === 'open' ? 'cw-tag' : activeDir.controlMode === 'emergency_all_hold' ? 'cw-tag bad' : 'cw-tag warn';
    const tagRow = text('div', '');
    tagRow.append(
      text('span', activeDir.agency, 'cw-tag'),
      text('span', CONTROL_MODE_LABELS[activeDir.controlMode] || activeDir.controlMode, badgeCls),
      text('span', activeDir.confirmationState === 'confirmed' ? '联络官已核实' : '待核实', 'cw-tag'),
    );
    dirGroup.append(
      tagRow,
      text('p', activeDir.reason),
      pair('15分钟过卡配额', `${activeDir.maxVehiclesPer15Min} 台`),
      pair('走廊附加延误', `+${activeDir.addedDelayMinutes} 分钟`),
    );
  }

  const details = document.createElement('details');
  const sum = text('summary', '驻场联络官：录入新政警管制令');
  sum.style.cursor = 'pointer';
  sum.style.fontSize = '12px';
  sum.style.color = 'var(--sea)';
  const form = document.createElement('form');
  form.className = 'cw-form';
  form.innerHTML = `
    <label>发布部门
      <select name="agency">
        <option value="HKPF">HKPF 香港警务处 (东九龙交通部/西贡)</option>
        <option value="TD_ETCC">TD_ETCC 运输署紧急事故交通协调中心</option>
        <option value="FSD_EMS">FSD_EMS 消防处救护清道指令</option>
        <option value="JOINT_COMMAND">JOINT_COMMAND 政警联合现场指挥</option>
      </select>
    </label>
    <label>管制等级
      <select name="controlMode">
        <option value="tidal_single_lane">单线双程潮汐放行 (tidal_single_lane)</option>
        <option value="permit_and_player_only">仅持证专车受控放行 (permit_and_player_only)</option>
        <option value="emergency_all_hold">急救清道全线封控 (emergency_all_hold)</option>
        <option value="open">解除管制恢复双向 (open)</option>
      </select>
    </label>
    <label>每15分钟过卡配额 (台) <input name="maxVehiclesPer15Min" type="number" min="0" max="60" value="10" required></label>
    <label>附加通行延误 (分钟) <input name="addedDelayMinutes" type="number" min="0" max="120" value="15" required></label>
    <label>管制原因摘要 <input name="reason" maxlength="300" placeholder="如：清水湾道大雾能见度低，实施间歇放行" required></label>
  `;
  const submitDir = text('button', '以联络官席位录入并确认管制令', 'primary');
  submitDir.type = 'submit';
  submitDir.disabled = busy;
  form.append(submitDir);
  form.onsubmit = (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    onAction('/api/clearwater/directive', {
      agency: fd.get('agency'),
      controlMode: fd.get('controlMode'),
      maxVehiclesPer15Min: Number(fd.get('maxVehiclesPer15Min')),
      addedDelayMinutes: Number(fd.get('addedDelayMinutes')),
      reason: String(fd.get('reason')),
    });
  };
  details.append(sum, form);
  dirGroup.append(details);
  body.append(dirGroup);

  // 4. Dual-Fleet Breakdown & Liaison Coordination Tickets (Zero-PII R8 Governed)
  const ticketGroup = group('联络官政警协同单 (R8 零 PII 脱敏报文)');
  ticketGroup.append(
    pair(
      'R8 隐私隔离审计',
      cw.governanceAudit?.r8ZeroPiiVerified
        ? `通过 · 0 球手 PII 外泄 (保护 ${cw.governanceAudit.piiProtectedPlayers} 名球手档案)`
        : '异常',
      cw.governanceAudit?.r8ZeroPiiVerified ? 'ok' : 'warn',
    ),
  );
  const newTicketBtn = button('生成优先专车脱敏放行单', () =>
    onAction('/api/clearwater/ticket', { op: 'create_priority_wave' }),
  );
  newTicketBtn.disabled = busy;
  ticketGroup.append(newTicketBtn);

  for (const tk of cw.tickets || []) {
    const card = text('div', '', 'cw-ticket');
    const stCls = tk.ticketState === 'cleared_window' ? 'cw-tag' : tk.ticketState === 'denied_hold' ? 'cw-tag bad' : 'cw-tag warn';
    card.append(
      text('span', tk.targetAgency, 'cw-tag'),
      text('span', TICKET_STATE_LABELS[tk.ticketState] || tk.ticketState, stCls),
      text('b', tk.title),
      text('p', `脱敏车次 (${tk.vehicleCount}台 / ${tk.passengerTotal}人)：${tk.vehicleCallsignsSummary}`),
      text('small', `通行证核验：${tk.permitBatchSummary}`),
    );
    if (tk.agencyReferenceCode) {
      card.append(pair('警政回执编号', tk.agencyReferenceCode, 'ok'));
    }
    if (tk.approvedQuota > 0) {
      card.append(pair('核准放行配额', `${tk.approvedQuota} 台`, 'ok'));
    }
    const acts = text('div', '', 'cw-ticket-actions');
    if (tk.ticketState === 'draft_requested') {
      const b = button('① 联络官通报政警', () =>
        onAction('/api/clearwater/ticket', { op: 'advance', ticketId: tk.id, step: 'relay' }),
      );
      b.disabled = busy;
      acts.append(b);
    } else if (tk.ticketState === 'relayed_to_agency') {
      const b = button('② 录入警政收悉回执号', () =>
        onAction('/api/clearwater/ticket', {
          op: 'advance',
          ticketId: tk.id,
          step: 'ack',
          referenceCode: `${tk.targetAgency}-CWB-${String(Date.now()).slice(-4)}`,
        }),
      );
      b.disabled = busy;
      acts.append(b);
    } else if (tk.ticketState === 'agency_acknowledged') {
      const b1 = button('③ 批复绿波放行', () =>
        onAction('/api/clearwater/ticket', {
          op: 'advance',
          ticketId: tk.id,
          step: 'clear',
          approvedQuota: tk.vehicleCount,
        }),
      );
      const b2 = button('驳回维持截流', () =>
        onAction('/api/clearwater/ticket', {
          op: 'advance',
          ticketId: tk.id,
          step: 'deny',
        }),
      );
      b1.disabled = b2.disabled = busy;
      acts.append(b1, b2);
    }
    if (acts.childNodes.length) card.append(acts);
    ticketGroup.append(card);
  }
  body.append(ticketGroup);

  // 5. RNS Offline Mountain Blindspot Alerts (if any in Wave 4)
  if (cw.rnsFieldAlerts?.length) {
    const rnsBox = group('山海无公网段 · RNS 多跳离线信封告警');
    for (const msg of cw.rnsFieldAlerts) {
      rnsBox.append(text('p', msg.body, 'warn'), text('small', `${msg.sourceSystem} · ${time(msg.sentAt)}`));
    }
    body.append(rnsBox);
  }

  // 6. Dual-Fleet Summary & LPGA Tee-Time Margin Watchlist
  const fb = cw.fleetBreakdown || {};
  const fleetBox = group(
    '双车流分层态势 (36 活跃车次)',
    pair('LPGA 球员专车 (P1/P2)', `${fb.player_dedicated?.total || 0} 台 (绿波 ${fb.player_dedicated?.escorted || 0})`),
    pair('VVIP 礼宾专车 (P2)', `${fb.vip_courtesy?.total || 0} 台`),
    pair('观众穿梭大巴 (P4)', `${fb.spectator_shuttle?.total || 0} 台 (蓄车截流 ${fb.spectator_shuttle?.held || 0})`),
    pair('赛事转播后勤 (P3)', `${fb.staff_logistics?.total || 0} 台 (蓄车截流 ${fb.staff_logistics?.held || 0})`),
  );
  body.append(fleetBox);

  const riskBox = group('LPGA 早班开球 Tee-Time 余量监控');
  for (const r of (cw.teeTimeRisks || []).slice(0, 8)) {
    const row = text('div', '', 'cw-risk-row');
    const tagCls = r.riskLevel === 'teetime_breach' ? 'cw-tag bad' : r.riskLevel === 'warmup_compressed' ? 'cw-tag warn' : 'cw-tag';
    const jump = button(r.vehicleCallsign, () => onSelectTask(r.transferId));
    jump.style.margin = '0';
    jump.style.padding = '3px 7px';
    row.append(
      jump,
      text('span', `开球 ${time(r.teeTimeAt).slice(0, 5)}`),
      text('span', `余量 ${r.marginToTeeMinutes}m`, tagCls),
    );
    riskBox.append(row);
  }
  body.append(riskBox);

  // 7. Governance Runtime Audit Counter
  if (cw.governanceAudit) {
    body.append(
      group(
        'Foundry 本体门禁审计',
        pair('已提交受控 Action', String(cw.governanceAudit.actionsCommitted)),
        pair('越权/门禁拦截次数', String(cw.governanceAudit.guardRejections), 'ok'),
        pair('过期版本冲突拦截', String(cw.governanceAudit.revisionConflicts), 'ok'),
      ),
    );
  }
}
