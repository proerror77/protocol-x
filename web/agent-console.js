const QUICK_PROMPTS = [
  '生成当前调度计划',
  '给所选任务换备用车',
  '按航班建议调整时间',
  '全部确认接单',
];

export function createAgentConsole({ api, context, refreshWorkspace, showSuccess, showError }) {
  const strip = document.querySelector('#ontology-strip');
  const thread = document.querySelector('#agent-thread');
  const quickBox = document.querySelector('#agent-quick-prompts');
  const form = document.querySelector('#agent-form');
  const input = document.querySelector('#agent-input');
  const sendBtn = document.querySelector('#agent-send');

  if (!strip || !thread || !form) return { refresh: () => {}, reset: () => {} };

  const messages = [];
  let ontologyData = null;
  let generation = 0;
  let overviewRequest = 0;
  let executing = false;

  function reset() {
    generation++;
    overviewRequest++;
    messages.length = 0;
    ontologyData = null;
    executing = false;
    input.value = '';
    sendBtn.disabled = false;
    renderThread();
    renderOntologyStrip();
  }

  function sameRef(a, b) {
    return a && b && a.id === b.id && a.object_type === b.object_type && a.ontology_id === b.ontology_id;
  }

  function current(step) {
    const { data, eventId, role } = context();
    if (role !== 'dispatcher' || step.eventId !== eventId || step.generation !== generation) return false;
    const task = data?.tasks.find(t => sameRef(t.ref, step.target_ref));
    if (!task || task.version !== step.expected_version ||
        !task.allowed_actions.some(action => action.id === step.action_type)) return false;
    if (step.proposal_id && !data.proposals.some(p => p.id === step.proposal_id && p.status === 'proposed')) return false;
    const replacement = step.parameters?.replacement_ref;
    return !replacement || task.replacement_options.some(option => sameRef(option.ref, replacement));
  }

  function renderQuickPrompts() {
    quickBox.replaceChildren();
    for (const text of QUICK_PROMPTS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'agent-quick-btn';
      btn.textContent = text;
      btn.addEventListener('click', () => {
        input.value = text;
        submitPrompt(text);
      });
      quickBox.append(btn);
    }
  }

  function renderOntologyStrip() {
    strip.replaceChildren();
    if (!ontologyData) {
      const chip = document.createElement('span');
      chip.className = 'ontology-chip';
      chip.textContent = 'Ontology 中台加载中…';
      strip.append(chip);
      return;
    }
    const avail = (ontologyData.resources || []).filter((r) => r.available).length;
    const totalRes = (ontologyData.resources || []).length;
    const chips = [
      { cls: 'accent', text: `Ontology · ${ontologyData.ontology_id}` },
      { cls: '', text: ontologyData.foundry?.connected ? `Foundry 已配置 · ${ontologyData.foundry.mode}` : '本地 Ontology 引擎' },
      { cls: '', text: `空闲资源 ${avail}/${totalRes}` },
      { cls: '', text: `任务对象 ${ontologyData.tasks?.length || 0}` },
    ];
    for (const item of chips) {
      const el = document.createElement('span');
      el.className = `ontology-chip ${item.cls}`.trim();
      el.textContent = item.text;
      strip.append(el);
    }
  }

  async function executeStep(step) {
    if (executing || step._executed || step.stale || !current(step)) return false;
    executing = true;
    renderThread();
    try {
      await api(`/api/events/${encodeURIComponent(step.eventId)}/actions`, {
        method: 'POST',
        body: JSON.stringify({
          action_type: step.action_type, target_ref: step.target_ref,
          expected_version: step.expected_version, proposal_id: step.proposal_id,
          idempotency_key: `agent-${step.id}`, parameters: step.parameters || {},
        }),
      });
      if (generation !== step.generation) return false;
      step._executed = true;
      showSuccess(`系统已记录：${step.title}`);
      return await refreshWorkspace();
    } catch (err) {
      if (generation !== step.generation) return false;
      if (err.status === 409) step.stale = true;
      showError(`未确认执行结果：${err.message}`);
      await refreshWorkspace();
      return false;
    } finally {
      if (generation === step.generation) {
        executing = false;
        renderThread();
      }
    }
  }

  function renderThread() {
    thread.replaceChildren();
    if (!messages.length) {
      const welcome = document.createElement('div');
      welcome.className = 'agent-bubble assistant';
      welcome.innerHTML = `<div class="agent-bubble-head"><span>Ontology 调度 Agent</span><span>就绪</span></div>选择任务后，可按规则生成调度建议。执行前请核对任务和资源，版本变化后需重新生成。`;
      thread.append(welcome);
      return;
    }
    for (const msg of messages) {
      const bubble = document.createElement('div');
      bubble.className = `agent-bubble ${msg.role}`;
      const head = document.createElement('div');
      head.className = 'agent-bubble-head';
      const who = document.createElement('span');
      who.textContent = msg.role === 'user' ? '指挥员' : 'Ontology 调度 Agent';
      const ts = document.createElement('span');
      ts.textContent = msg.time;
      head.append(who, ts);
      const body = document.createElement('div');
      body.textContent = msg.text;
      bubble.append(head, body);

      if (msg.plan?.length) {
        const box = document.createElement('div');
        box.className = 'agent-plan-box';

        for (const step of msg.plan) {
          if (!step._executed && !current(step)) step.stale = true;
          const card = document.createElement('div');
          card.className = `agent-plan-step${step._executed ? ' done' : ''}`;
          const title = document.createElement('div');
          title.className = 'agent-plan-step-title';
          title.textContent = step.title;
          const reason = document.createElement('div');
          reason.className = 'agent-plan-step-reason';
          reason.textContent = step.reason;
          const foot = document.createElement('div');
          foot.className = 'agent-plan-step-foot';
          const code = document.createElement('code');
          code.textContent = `${step.action_type} · ${step.target_ref.id} · v${step.expected_version}`;
          const execBtn = document.createElement('button');
          execBtn.type = 'button';
          execBtn.className = 'tactical-mini-btn';
          execBtn.textContent = step._executed ? '已写入 ✓' : step.stale ? '已失效 · 请重新生成' : '执行此步';
          execBtn.disabled = Boolean(executing || step._executed || step.stale);
          execBtn.addEventListener('click', () => executeStep(step));
          foot.append(code, execBtn);
          card.append(title, reason, foot);
          box.append(card);
        }

        const pending = msg.plan.filter(step => !step._executed);
        const independent = pending.every((step, i) => !pending.slice(0, i).some(other =>
          sameRef(step.target_ref, other.target_ref)
          || sameRef(step.parameters?.replacement_ref, other.parameters?.replacement_ref)));
        if (pending.length > 1 && independent && !pending.some(step => step.stale)) {
          const runAll = document.createElement('button');
          runAll.type = 'button';
          runAll.className = 'button button-primary agent-plan-all';
          runAll.textContent = `依次执行 ${pending.length} 步，版本变化时停止`;
          runAll.disabled = executing;
          runAll.addEventListener('click', async () => {
            for (const step of pending) {
              if (!await executeStep(step)) break;
            }
          });
          box.append(runAll);
        }
        bubble.append(box);
      }
      thread.append(bubble);
    }
    thread.scrollTop = thread.scrollHeight;
  }

  async function submitPrompt(rawText) {
    const prompt = rawText.trim();
    if (!prompt || sendBtn.disabled) return;
    const epoch = generation;
    const state = context();
    if (state.role !== 'dispatcher') {
      showError('请切换为指挥员身份后与调度 Agent 对话');
      return;
    }
    const now = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    messages.push({ role: 'user', text: prompt, time: now });
    input.value = '';
    sendBtn.disabled = true;
    renderThread();

    try {
      const res = await api(`/api/events/${encodeURIComponent(state.eventId)}/agent/chat`, {
        method: 'POST',
        body: JSON.stringify({
          prompt,
          selected_task_id: state.selectedRef?.id || null,
        }),
      });
      if (epoch !== generation) return;
      messages.push({
        role: 'assistant',
        text: res.reply,
        plan: (res.plan || []).map(step => ({ ...step, eventId: state.eventId, generation: epoch })),
        time: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      });
      renderThread();
    } catch (err) {
      if (epoch !== generation) return;
      messages.push({
        role: 'assistant',
        text: `无法生成调度计划：${err.message}`,
        time: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      });
      renderThread();
    } finally {
      if (epoch === generation) sendBtn.disabled = false;
    }
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submitPrompt(input.value);
  });

  async function refresh() {
    const eventId = context().eventId;
    if (!eventId || context().role !== 'dispatcher') return;
    const request = ++overviewRequest;
    if (messages.length) renderThread();
    try {
      const data = await api(`/api/events/${encodeURIComponent(eventId)}/ontology/overview`);
      if (request !== overviewRequest) return;
      ontologyData = data;
      renderOntologyStrip();
    } catch {
      if (request === overviewRequest) strip.textContent = '资源总览同步失败';
    }
  }

  renderQuickPrompts();
  renderThread();
  return { refresh, reset };
}
