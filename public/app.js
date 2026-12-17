// Board page: renders conversations from the server's snapshots and sends the
// mediator's actions. All agent text is inserted with textContent, never as HTML.

const $ = (sel) => document.querySelector(sel);

const ui = {
  agents: [],
  limits: { defaultTurnLimit: 10, maxTurnLimit: 30 },
  runsDir: '',
  conversations: new Map(),
  selected: null,
  renderedId: null,
  renderedCount: 0,
};

const SHORT = { claude: 'Claude', codex: 'Codex', echo: 'Echo' };
const HALTED = ['paused', 'finished', 'failed'];

// ---- helpers ----------------------------------------------------------------

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const fmtTime = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const fmtWhen = (iso) => {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay ? fmtTime(iso) : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};
const fmtNum = (n) => Number(n).toLocaleString();
const quoteArg = (a) => (a === '' ? '""' : /[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);

function agentName(c, slot) {
  const s = c.settings.slots[slot];
  return `${SHORT[s.kind] ?? s.kind}${s.model ? ` (${s.model})` : ''}`;
}

async function api(path, body) {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status}).`);
  return data;
}

function showError(target, message) {
  target.textContent = message;
  target.hidden = false;
  clearTimeout(target._timer);
  target._timer = setTimeout(() => (target.hidden = true), 8000);
}

// ---- new conversation form -----------------------------------------------------

function fillAgentSelect(select, preferred) {
  select.replaceChildren();
  for (const a of ui.agents) {
    const opt = el('option', '', a.available ? a.label : `${a.label} (not found)`);
    opt.value = a.kind;
    opt.disabled = !a.available;
    if (a.version) opt.title = `${a.version}\n${a.path}`;
    select.append(opt);
  }
  const pick = preferred.find((k) => ui.agents.some((a) => a.kind === k && a.available));
  if (pick) select.value = pick;
}

function setupForm() {
  const form = $('#new-form');
  fillAgentSelect(form.kindA, ['claude', 'codex', 'echo']);
  fillAgentSelect(form.kindB, ['codex', 'claude', 'echo']);
  form.turnLimit.value = ui.limits.defaultTurnLimit;
  form.turnLimit.max = ui.limits.maxTurnLimit;
  $('#limit-input').max = ui.limits.maxTurnLimit;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {
      slots: {
        A: { kind: form.kindA.value, model: form.modelA.value.trim(), brief: form.briefA.value },
        B: { kind: form.kindB.value, model: form.modelB.value.trim(), brief: form.briefB.value },
      },
      firstSpeaker: form.firstSpeaker.value,
      turnLimit: Number(form.turnLimit.value),
      announceLabels: form.announceLabels.checked,
      opening: form.opening.value,
    };
    const button = form.querySelector('button[type=submit]');
    button.disabled = true;
    try {
      const c = await api('/api/conversations', body);
      ui.selected = c.id;
      upsert(c);
      form.opening.value = '';
      $('#form-error').hidden = true;
    } catch (err) {
      showError($('#form-error'), err.message);
    } finally {
      button.disabled = false;
    }
  });
}

// ---- conversation list -----------------------------------------------------------

function upsert(c) {
  ui.conversations.set(c.id, c);
  renderList();
  if (ui.selected === c.id) renderConversation();
}

function renderList() {
  const list = $('#conv-list');
  const items = [...ui.conversations.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  $('#conv-empty').hidden = items.length > 0;
  list.replaceChildren(
    ...items.map((c) => {
      const li = el('li');
      const button = el('button', `conv-item${c.id === ui.selected ? ' selected' : ''}`);
      button.type = 'button';
      button.append(
        el('span', 'conv-title', `${fmtWhen(c.createdAt)} · A ${agentName(c, 'A')} vs B ${agentName(c, 'B')}`),
        el('span', `pill small status-${c.status}`, c.status),
        el('span', 'conv-turns', `${c.turnsUsed}/${c.settings.turnLimit} turns${c.restored ? ' · from log' : ''}`),
      );
      button.addEventListener('click', () => {
        ui.selected = c.id;
        renderList();
        renderConversation();
      });
      li.append(button);
      return li;
    }),
  );
}

// ---- conversation view -----------------------------------------------------------

function messageEl(m, c) {
  const slotClass = m.author === 'mediator' ? 'mediator' : m.author === 'A' ? 'a' : 'b';
  const li = el('li', `msg msg-${slotClass}`);
  const head = el('div', 'msg-head');
  if (m.author === 'mediator') {
    head.append(el('span', 'who', 'Mediator'));
  } else {
    head.append(el('span', 'who', `Agent ${m.author}`), el('span', 'kind', agentName(c, m.author)));
  }
  if (m.turn) head.append(el('span', 'turn', `turn ${m.turn}`));
  head.append(el('time', 'when', fmtTime(m.at)));
  li.append(head, el('div', 'msg-text', m.text));

  if (m.author !== 'mediator') {
    const facts = [];
    if (m.usage && (m.usage.inputTokens || m.usage.outputTokens)) {
      facts.push(`in ${fmtNum(m.usage.inputTokens)} tokens${m.usage.cachedInputTokens ? ` (${fmtNum(m.usage.cachedInputTokens)} cached)` : ''}`);
      facts.push(`out ${fmtNum(m.usage.outputTokens)}`);
      if (m.usage.costUsd) facts.push(`$${m.usage.costUsd.toFixed(4)} at API prices`);
    }
    if (m.durationMs !== undefined) facts.push(`${(m.durationMs / 1000).toFixed(1)} s`);
    if (m.model) facts.push(m.model);
    li.append(el('div', 'msg-facts', facts.join(' · ')));

    const details = el('details', 'exact');
    details.append(el('summary', '', 'Exact input sent'));
    details.append(el('pre', '', m.input ?? ''));
    if (m.argv && m.argv.length) {
      details.append(el('div', 'exact-label', 'Command arguments (the input above goes in on stdin)'));
      details.append(el('pre', 'argv', m.argv.map(quoteArg).join(' ')));
    }
    li.append(details);
  }
  return li;
}

function nearBottom() {
  const doc = document.scrollingElement;
  return doc.scrollHeight - doc.scrollTop - window.innerHeight < 160;
}

function renderConversation() {
  const c = ui.conversations.get(ui.selected);
  $('#empty-board').hidden = Boolean(c);
  $('#conv').hidden = !c;
  if (!c) return;

  const list = $('#messages');
  if (ui.renderedId !== c.id) {
    list.replaceChildren();
    ui.renderedId = c.id;
    ui.renderedCount = 0;
    $('#interject-text').value = '';
  }
  const stick = nearBottom();
  for (const m of c.messages.slice(ui.renderedCount)) list.append(messageEl(m, c));
  ui.renderedCount = c.messages.length;

  const pill = $('#status-pill');
  pill.textContent = c.status;
  pill.className = `pill status-${c.status}`;
  $('#turns').textContent = `Turns ${c.turnsUsed} / ${c.settings.turnLimit}`;
  $('#next').textContent = c.active
    ? `Agent ${c.active.slot} is replying`
    : c.status === 'stopped' ? '' : `Next: Agent ${c.nextSpeaker}`;
  $('#status-reason').textContent = c.statusReason;
  $('#conv-meta').textContent =
    `A: ${agentName(c, 'A')} · B: ${agentName(c, 'B')} · first speaker ${c.settings.firstSpeaker} · ` +
    `labels ${c.settings.announceLabels ? 'on' : 'off'} · log: ${ui.runsDir}\\${c.id}.jsonl` +
    (c.restored ? ' · rebuilt from its log after a server restart' : '');

  $('#btn-pause').disabled = c.status !== 'running';
  $('#btn-resume').disabled = !(HALTED.includes(c.status) || c.status === 'pausing');
  $('#btn-resume').textContent = c.status === 'pausing' ? 'Cancel pause' : 'Resume';
  $('#btn-stop').disabled = c.status === 'stopped';
  const limit = $('#limit-input');
  if (document.activeElement !== limit) limit.value = c.settings.turnLimit;
  limit.disabled = $('#btn-limit').disabled = c.status === 'stopped';

  const typing = $('#typing');
  typing.hidden = !c.active;
  if (c.active) {
    $('#typing-text').textContent = `Agent ${c.active.slot} (${agentName(c, c.active.slot)}) is writing turn ${c.active.turn}…`;
    $('#typing-input').textContent = c.active.input;
  }

  const canPost = HALTED.includes(c.status);
  $('#interject-text').disabled = $('#btn-interject').disabled = !canPost;
  $('#interject-hint').textContent =
    c.status === 'paused' ? `Goes to both agents. Agent ${c.nextSpeaker} replies first when you resume.`
    : c.status === 'finished' ? 'Turn limit reached. You can post, raise the limit, then resume.'
    : c.status === 'failed' ? `Resume retries Agent ${c.nextSpeaker} with the same input.`
    : c.status === 'stopped' ? 'This conversation has ended.'
    : 'Pause to post a message.';

  if (stick) window.scrollTo(0, document.scrollingElement.scrollHeight);
}

function setupControls() {
  const act = async (action, body = {}) => {
    if (!ui.selected) return;
    try {
      upsert(await api(`/api/conversations/${ui.selected}/${action}`, body));
      $('#action-error').hidden = true;
    } catch (err) {
      showError($('#action-error'), err.message);
    }
  };
  $('#btn-pause').addEventListener('click', () => act('pause'));
  $('#btn-resume').addEventListener('click', () => act('resume', { turnLimit: Number($('#limit-input').value) }));
  $('#btn-stop').addEventListener('click', () => {
    if (confirm('Stop this conversation? A reply in progress is cut off, and it cannot be resumed.')) act('stop');
  });
  $('#btn-limit').addEventListener('click', () => act('limit', { turnLimit: Number($('#limit-input').value) }));

  const form = $('#interject-form');
  const box = $('#interject-text');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!box.value.trim()) return;
    await act('interject', { text: box.value });
    if ($('#action-error').hidden) box.value = '';
  });
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) form.requestSubmit();
  });
}

// ---- live updates ------------------------------------------------------------------

async function loadState() {
  const state = await api('/api/state');
  ui.agents = state.agents;
  ui.limits = state.limits;
  ui.runsDir = state.runsDir;
  for (const c of state.conversations) ui.conversations.set(c.id, c);
  return state;
}

function connect() {
  const live = $('#live');
  const source = new EventSource('/api/events');
  let dropped = false;
  source.onopen = async () => {
    live.textContent = 'live';
    live.className = 'live on';
    if (dropped) {
      await loadState();
      renderList();
      renderConversation();
    }
  };
  source.onerror = () => {
    dropped = true;
    live.textContent = 'reconnecting…';
    live.className = 'live off';
  };
  source.onmessage = (e) => {
    const data = JSON.parse(e.data);
    if (data.type === 'conversation') upsert(data.conversation);
  };
}

await loadState();
setupForm();
setupControls();
renderList();
renderConversation();
connect();
