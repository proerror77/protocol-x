const QUICK_PROMPTS = [
  '生成当前调度计划',
  '给故障任务换备用车',
  '接机延后 30 分钟',
  '全部确认接单',
];

export function createAgentConsole({ api, context, refreshWorkspace, showSuccess, showError }) {
  const strip = document.querySelector('#ontology-strip');
  const thread = document.querySelector('#agent-thread');
  const quickBox = document.querySelector('#agent-quick-prompts');
  const form = document.querySelector('#agent-form');
  const input = document.querySelector('#agent-input');
  const sendBtn = document.querySelector('#agent-send');

  if (!strip || !thread || !form) return { refresh: () => {} };

  const messages = [];
  let ontologyData = null;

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
      { cls: ontologyData.foundry?.connected ? 'live' : '', text: ontologyData.foundry?.connected ? `Foundry ${ontologyData.foundry.mode}` : '本地 Ontology 引擎' },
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

  async function executeStep(step, btnEl, cardEl) {
    const state = context();
    if (state.role !== 'dispatcher') {
      showError('请切换为指挥员身份后执行调度计划');
      return false;
    }
    btnEl.disabled = true;
    btnEl.textContent = '执行中…';
    try {
      // Refresh latest version of the target task right before executing if available
      const latest = state.data?.tasks?.find((t) => t.ref.id === step.target_ref.id);
      const expectedVersion = latest ? latest.version : step.expected_version;
      await api(`/api/events/${encodeURIComponent(state.eventId)}/actions`, {
        method: 'POST',
        body: JSON.stringify({
          action_type: step.action_type,
          target_ref: step.target_ref,
          expected_version: expectedVersion,
          idempotency_key: `agent-${step.id}-${Date.now()}`,
          parameters: step.parameters || {},
        }),
      });
      step._executed = true;
      cardEl.classList.add('done');
      btnEl.textContent = '已执行 ✓';
      showSuccess(`Ontology 计划已执行：${step.title}`);
      await refreshWorkspace();
      await refresh();
      return true;
    } catch (err) {
      btnEl.disabled = false;
      btnEl.textContent = '重试执行';
      showError(`执行失败：${err.message}`);
      return false;
    }
  }

  function renderThread() {
    thread.replaceChildren();
    if (!messages.length) {
      const welcome = document.createElement('div');
      welcome.className = 'agent-bubble assistant';
      welcome.innerHTML = `<div class="agent-bubble-head"><span>Ontology 调度 Agent</span><span>就绪</span></div>直接用自然语言下达调度意图（例如「给故障任务换备用车」「生成当前调度计划」），Agent 会读取实时 Ontology 对象与资源池，生成带版本号的可执行计划。`;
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
        const stepControls = [];
        for (const step of msg.plan) {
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
          execBtn.textContent = step._executed ? '已执行 ✓' : '执行此步';
          execBtn.disabled = Boolean(step._executed);
          execBtn.addEventListener('click', () => executeStep(step, execBtn, card));
          foot.append(code, execBtn);
          card.append(title, reason, foot);
          box.append(card);
          stepControls.push({ step, execBtn, card });
        }

        if (msg.plan.length > 1) {
          const runAll = document.createElement('button');
          runAll.type = 'button';
          runAll.className = 'button button-primary agent-plan-all';
          runAll.textContent = `一键执行全部 ${msg.plan.length} 步调度计划`;
          runAll.addEventListener('click', async () => {
            runAll.disabled = true;
            for (const item of stepControls) {
              if (item.step._executed) continue;
              const ok = await executeStep(item.step, item.execBtn, item.card);
              if (!ok) break;
            }
            runAll.textContent = '调度计划已执行';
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
    if (!prompt) return;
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
      messages.push({
        role: 'assistant',
        text: res.reply,
        plan: res.plan || [],
        time: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      });
      renderThread();
    } catch (err) {
      messages.push({
        role: 'assistant',
        text: `无法生成调度计划：${err.message}`,
        time: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      });
      renderThread();
    } finally {
      sendBtn.disabled = false;
    }
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submitPrompt(input.value);
  });

  async function refresh() {
    const eventId = context().eventId;
    if (!eventId) return;
    try {
      ontologyData = await api(`/api/events/${encodeURIComponent(eventId)}/ontology/overview`);
      renderOntologyStrip();
    } catch {
      // Keep previous strip state
    }
  }

  renderQuickPrompts();
  renderThread();
  return { refresh };
}
