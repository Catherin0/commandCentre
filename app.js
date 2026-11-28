// Sprints: a small task tracker. Data lives in Supabase (login + sync),
// or in this browser's localStorage when config.js has no Supabase details yet.

const cfg = window.TASK_TRACKER_CONFIG || {};
const useRemote = Boolean(cfg.supabaseUrl && cfg.supabaseKey && !/YOUR_/.test(cfg.supabaseUrl + cfg.supabaseKey));

const STATUSES = ['todo', 'doing', 'done'];
const STATUS_LABEL = { todo: 'To do', doing: 'In progress', done: 'Done' };
const PRIO_RANK = { high: 0, medium: 1, low: 2 };
const TASK_FIELDS = ['id', 'sprint_id', 'title', 'notes', 'due_date', 'priority', 'status', 'completed_at', 'created_at'];
const SPRINT_FIELDS = ['id', 'name', 'start_date', 'end_date', 'goal', 'created_at'];

const state = { sprints: [], tasks: [], view: 'today', sprintId: null, boardTab: 'todo', showDoneBacklog: false };
let store;

/* ---------- Helpers ---------- */
const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => k in obj).map((k) => [k, obj[k]]));
const uuid = () => crypto.randomUUID();

function dateStr(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function todayStr(offset = 0) { const d = new Date(); d.setDate(d.getDate() + offset); return dateStr(d); }
function parseDate(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
function addDays(s, n) { const d = parseDate(s); d.setDate(d.getDate() + n); return dateStr(d); }
function daysBetween(a, b) { return Math.round((parseDate(b) - parseDate(a)) / 86400000); }
function fmtDate(s) { return parseDate(s).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }); }
function dueLabel(s) {
  const n = daysBetween(todayStr(), s);
  if (n === 0) return 'Today';
  if (n === 1) return 'Tomorrow';
  if (n === -1) return 'Yesterday';
  if (n < 0) return `${-n} days overdue`;
  if (n < 7) return parseDate(s).toLocaleDateString(undefined, { weekday: 'long' });
  return fmtDate(s);
}
function dueClass(t) {
  if (!t.due_date || t.status === 'done') return '';
  const today = todayStr();
  return t.due_date < today ? 'overdue' : t.due_date === today ? 'today' : '';
}
const byDue = (a, b) => (a.due_date || '9999').localeCompare(b.due_date || '9999') || PRIO_RANK[a.priority] - PRIO_RANK[b.priority];
const byPrio = (a, b) => PRIO_RANK[a.priority] - PRIO_RANK[b.priority] || byDue(a, b);

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { el.hidden = true; }, 3500);
}
async function safely(fn) {
  try { return await fn(); } catch (err) { console.error(err); toast(err.message || 'Something went wrong'); }
}

/* ---------- Stores ---------- */
async function makeRemoteStore() {
  const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');
  const sb = createClient(cfg.supabaseUrl, cfg.supabaseKey);
  const ok = ({ data, error }) => { if (error) throw error; return data; };
  return {
    remote: true,
    async currentUser() { const { data } = await sb.auth.getSession(); return data.session?.user ?? null; },
    async signIn(email, password) { ok(await sb.auth.signInWithPassword({ email, password })); },
    async signUp(email, password) { const d = ok(await sb.auth.signUp({ email, password })); return Boolean(d.session); },
    async signOut() { await sb.auth.signOut(); },
    async load() {
      const [s, t] = await Promise.all([
        sb.from('sprints').select('*').order('start_date'),
        sb.from('tasks').select('*').order('created_at'),
      ]);
      return { sprints: ok(s), tasks: ok(t) };
    },
    async saveTask(task) { return ok(await sb.from('tasks').upsert(pick(task, TASK_FIELDS)).select().single()); },
    async deleteTask(id) { ok(await sb.from('tasks').delete().eq('id', id)); },
    async saveSprint(sp) { return ok(await sb.from('sprints').upsert(pick(sp, SPRINT_FIELDS)).select().single()); },
    async deleteSprint(id) { ok(await sb.from('sprints').delete().eq('id', id)); },
  };
}

function makeLocalStore() {
  const KEY = 'sprints-demo-data';
  const read = () => JSON.parse(localStorage.getItem(KEY) || '{"sprints":[],"tasks":[]}');
  const write = (d) => localStorage.setItem(KEY, JSON.stringify(d));
  const upsert = (list, item) => { const i = list.findIndex((x) => x.id === item.id); i >= 0 ? (list[i] = item) : list.push(item); };
  return {
    remote: false,
    async load() { const d = read(); d.sprints.sort((a, b) => a.start_date.localeCompare(b.start_date)); return d; },
    async saveTask(task) { const d = read(); const t = pick(task, TASK_FIELDS); upsert(d.tasks, t); write(d); return t; },
    async deleteTask(id) { const d = read(); d.tasks = d.tasks.filter((t) => t.id !== id); write(d); },
    async saveSprint(sp) { const d = read(); const s = pick(sp, SPRINT_FIELDS); upsert(d.sprints, s); write(d); return s; },
    async deleteSprint(id) {
      const d = read();
      d.sprints = d.sprints.filter((s) => s.id !== id);
      d.tasks.forEach((t) => { if (t.sprint_id === id) t.sprint_id = null; });
      write(d);
    },
  };
}

/* ---------- Data actions ---------- */
async function reload() {
  const d = await store.load();
  state.sprints = d.sprints;
  state.tasks = d.tasks;
  if (!state.sprints.some((s) => s.id === state.sprintId)) state.sprintId = defaultSprint()?.id ?? null;
}

function defaultSprint() {
  const t = todayStr();
  const list = state.sprints;
  return list.find((s) => s.start_date <= t && s.end_date >= t)
    || list.find((s) => s.start_date > t)
    || list[list.length - 1];
}
const activeSprint = () => state.sprints.find((s) => s.start_date <= todayStr() && s.end_date >= todayStr());
const sprintName = (id) => state.sprints.find((s) => s.id === id)?.name ?? '';

async function saveTask(task) {
  const saved = await store.saveTask(task);
  const i = state.tasks.findIndex((t) => t.id === saved.id);
  i >= 0 ? (state.tasks[i] = saved) : state.tasks.push(saved);
  render();
}

function newTask(fields) {
  return {
    id: uuid(), title: '', notes: '', due_date: null, priority: 'medium',
    status: 'todo', sprint_id: null, completed_at: null, created_at: new Date().toISOString(), ...fields,
  };
}

function withStatus(task, status) {
  return { ...task, status, completed_at: status === 'done' ? (task.completed_at || new Date().toISOString()) : null };
}

/* ---------- Rendering ---------- */
function taskCard(t, { board = false, showSprint = false } = {}) {
  const done = t.status === 'done';
  const meta = [
    t.due_date ? `<span class="due ${dueClass(t)}">${esc(dueLabel(t.due_date))}</span>` : '',
    !board && t.status === 'doing' ? '<span class="chip doing">In progress</span>' : '',
    showSprint && t.sprint_id ? `<span class="chip">${esc(sprintName(t.sprint_id))}</span>` : '',
    t.notes ? '<span class="chip" title="Has notes">Notes</span>' : '',
  ].join('');
  const idx = STATUSES.indexOf(t.status);
  const move = board ? `<div class="move">
      <button data-action="left" aria-label="Move back" ${idx === 0 ? 'disabled' : ''}>&larr;</button>
      <button data-action="right" aria-label="Move forward" ${idx === 2 ? 'disabled' : ''}>&rarr;</button>
    </div>` : '';
  return `<article class="task prio-${esc(t.priority)} ${done ? 'is-done' : ''}" data-id="${esc(t.id)}">
    <button class="check" data-action="toggle" aria-label="${done ? 'Mark not done' : 'Mark done'}">${done ? '&#10003;' : ''}</button>
    <div class="task-body" data-action="edit">
      <div class="task-title">${esc(t.title)}</div>
      <div class="task-meta">${meta}</div>
    </div>${move}
  </article>`;
}

function section(title, tasks, { cls = '', empty = '', opts = {} } = {}) {
  if (!tasks.length && !empty) return '';
  const body = tasks.length
    ? `<div class="list">${tasks.map((t) => taskCard(t, opts)).join('')}</div>`
    : `<div class="empty">${empty}</div>`;
  return `<section class="section ${cls}"><h2>${title} <span class="count">${tasks.length}</span></h2>${body}</section>`;
}

function quickAdd(placeholder, withDate) {
  return `<form class="quick-add" data-form="quick">
    <input type="text" name="title" placeholder="${esc(placeholder)}" autocomplete="off" required>
    ${withDate ? '<input type="date" name="due_date" aria-label="Due date">' : ''}
    <button class="btn primary">Add</button>
  </form>`;
}

function renderToday() {
  const t = todayStr();
  const week = todayStr(7);
  const open = state.tasks.filter((x) => x.status !== 'done');
  const overdue = open.filter((x) => x.due_date && x.due_date < t).sort(byDue);
  const today = open.filter((x) => x.due_date === t).sort(byPrio);
  const doing = open.filter((x) => x.status === 'doing' && !(x.due_date && x.due_date <= t)).sort(byDue);
  const upcoming = open.filter((x) => x.due_date && x.due_date > t && x.due_date <= week && x.status !== 'doing').sort(byDue);
  const doneToday = state.tasks.filter((x) => x.status === 'done' && x.completed_at && dateStr(new Date(x.completed_at)) === t);
  const heading = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  const opts = { showSprint: true };
  return `<div class="view-head"><h1>${esc(heading)}</h1></div>
    ${quickAdd('Add a task for today…', false)}
    ${section('Overdue', overdue, { cls: 'overdue', opts })}
    ${section('Due today', today, { empty: overdue.length ? 'Nothing else due today.' : 'Nothing due today. Enjoy!', opts })}
    ${section('In progress', doing, { opts })}
    ${section('Next 7 days', upcoming, { opts })}
    ${section('Done today', doneToday, { opts })}`;
}

function renderSprint() {
  const sp = state.sprints.find((s) => s.id === state.sprintId);
  if (!sp) {
    return `<div class="view-head"><h1>Sprints</h1></div>
      <div class="empty">A sprint is a block of time (usually 1–2 weeks) with a set of tasks to finish.<br><br>
      <button class="btn primary" data-action="new-sprint">Create your first sprint</button></div>`;
  }
  const t = todayStr();
  const tasks = state.tasks.filter((x) => x.sprint_id === sp.id);
  const done = tasks.filter((x) => x.status === 'done').length;
  const pct = tasks.length ? Math.round((done / tasks.length) * 100) : 0;
  let badge;
  if (t < sp.start_date) badge = `<span class="badge">Starts in ${daysBetween(t, sp.start_date)}d</span>`;
  else if (t > sp.end_date) badge = '<span class="badge past">Finished</span>';
  else { const left = daysBetween(t, sp.end_date); badge = `<span class="badge">${left === 0 ? 'Last day' : `${left} day${left === 1 ? '' : 's'} left`}</span>`; }

  const options = state.sprints.map((s) => `<option value="${esc(s.id)}" ${s.id === sp.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
  const cols = STATUSES.map((st) => {
    const list = tasks.filter((x) => x.status === st).sort(st === 'done' ? (a, b) => (b.completed_at || '').localeCompare(a.completed_at || '') : byDue);
    return `<div class="col col-${st}"><h3>${STATUS_LABEL[st]} <span>${list.length}</span></h3>
      <div class="list">${list.map((x) => taskCard(x, { board: true })).join('') || '<div class="empty">No tasks</div>'}</div></div>`;
  }).join('');
  const boardTabs = STATUSES.map((st) => `<button data-board-tab="${st}" class="${state.boardTab === st ? 'active' : ''}">${st === 'doing' ? 'Doing' : STATUS_LABEL[st]} (${tasks.filter((x) => x.status === st).length})</button>`).join('');

  return `<div class="sprint-bar">
      <select id="sprint-select" aria-label="Choose sprint">${options}</select>
      <button class="btn" data-action="edit-sprint">Edit</button>
      <button class="btn" data-action="new-sprint">+ New sprint</button>
    </div>
    <div class="sprint-card">
      <div><strong style="font-size:18px">${esc(sp.name)}</strong>${badge}</div>
      <div class="dates">${esc(fmtDate(sp.start_date))} – ${esc(fmtDate(sp.end_date))}</div>
      ${sp.goal ? `<p class="goal">${esc(sp.goal)}</p>` : ''}
      <div class="stats"><span>${done} of ${tasks.length} done</span><span>${pct}%</span></div>
      <div class="progress"><span style="width:${pct}%"></span></div>
    </div>
    ${quickAdd(`Add a task to ${sp.name}…`, true)}
    <div class="board-tabs">${boardTabs}</div>
    <div class="board tab-${state.boardTab}">${cols}</div>`;
}

function renderBacklog() {
  const list = state.tasks.filter((x) => !x.sprint_id);
  const open = list.filter((x) => x.status !== 'done').sort(byDue);
  const done = list.filter((x) => x.status === 'done');
  return `<div class="view-head"><h1>Backlog</h1></div>
    <p class="muted" style="margin-top:-8px">Tasks not in a sprint yet. Tap a task to assign it to a sprint.</p>
    ${quickAdd('Add to backlog…', true)}
    ${section('Open', open, { empty: 'Backlog is empty.' })}
    ${done.length ? (state.showDoneBacklog
      ? section('Completed', done) + '<button class="link" data-action="toggle-done-backlog">Hide completed</button>'
      : `<button class="link" data-action="toggle-done-backlog">Show completed (${done.length})</button>`) : ''}`;
}

function render() {
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.view === state.view));
  const view = $('#view');
  view.innerHTML = state.view === 'sprint' ? renderSprint() : state.view === 'backlog' ? renderBacklog() : renderToday();
}

/* ---------- Task dialog ---------- */
const taskDialog = $('#task-dialog');
const taskForm = $('#task-form');
let editingTask = null;

function openTask(task) {
  editingTask = task;
  const isNew = !state.tasks.some((t) => t.id === task.id);
  $('#task-dialog-title').textContent = isNew ? 'New task' : 'Edit task';
  $('#task-delete').hidden = isNew;
  taskForm.sprint_id.innerHTML = '<option value="">Backlog (no sprint)</option>'
    + state.sprints.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
  for (const k of ['title', 'notes', 'due_date', 'priority', 'status', 'sprint_id']) taskForm[k].value = task[k] ?? '';
  taskDialog.showModal();
  if (isNew) taskForm.title.focus();
}

function newTaskForContext() {
  if (state.view === 'sprint') return newTask({ sprint_id: state.sprintId });
  if (state.view === 'today') return newTask({ due_date: todayStr(), sprint_id: activeSprint()?.id ?? null });
  return newTask();
}

taskForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const f = taskForm;
  const task = withStatus({
    ...editingTask,
    title: f.title.value.trim(),
    notes: f.notes.value.trim(),
    due_date: f.due_date.value || null,
    priority: f.priority.value,
    sprint_id: f.sprint_id.value || null,
  }, f.status.value);
  if (!task.title) return;
  taskDialog.close();
  safely(() => saveTask(task));
});

$('#task-delete').addEventListener('click', () => {
  if (!confirm(`Delete "${editingTask.title}"?`)) return;
  const id = editingTask.id;
  taskDialog.close();
  safely(async () => {
    await store.deleteTask(id);
    state.tasks = state.tasks.filter((t) => t.id !== id);
    render();
  });
});

/* ---------- Sprint dialog ---------- */
const sprintDialog = $('#sprint-dialog');
const sprintForm = $('#sprint-form');
let editingSprint = null;

function openSprint(sp) {
  const isNew = !sp;
  if (isNew) {
    const last = state.sprints[state.sprints.length - 1];
    const start = last && last.end_date >= todayStr() ? addDays(last.end_date, 1) : todayStr();
    sp = { id: uuid(), name: `Sprint ${state.sprints.length + 1}`, start_date: start, end_date: addDays(start, 13), goal: '', created_at: new Date().toISOString() };
  }
  editingSprint = sp;
  $('#sprint-dialog-title').textContent = isNew ? 'New sprint' : 'Edit sprint';
  $('#sprint-delete').hidden = isNew;
  for (const k of ['name', 'start_date', 'end_date', 'goal']) sprintForm[k].value = sp[k] ?? '';
  sprintDialog.showModal();
}

sprintForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const f = sprintForm;
  if (f.end_date.value < f.start_date.value) { toast('The end date must be on or after the start date.'); return; }
  const sp = { ...editingSprint, name: f.name.value.trim(), start_date: f.start_date.value, end_date: f.end_date.value, goal: f.goal.value.trim() };
  sprintDialog.close();
  safely(async () => {
    const saved = await store.saveSprint(sp);
    await reload();
    state.sprintId = saved.id;
    state.view = 'sprint';
    render();
  });
});

$('#sprint-delete').addEventListener('click', () => {
  if (!confirm(`Delete "${editingSprint.name}"? Its tasks will move to the backlog.`)) return;
  const id = editingSprint.id;
  sprintDialog.close();
  safely(async () => { await store.deleteSprint(id); state.sprintId = null; await reload(); render(); });
});

document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));

/* ---------- View events ---------- */
const view = $('#view');

view.addEventListener('click', (e) => {
  const tabBtn = e.target.closest('[data-board-tab]');
  if (tabBtn) { state.boardTab = tabBtn.dataset.boardTab; render(); return; }
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  if (action === 'new-sprint') return openSprint(null);
  if (action === 'edit-sprint') return openSprint(state.sprints.find((s) => s.id === state.sprintId));
  if (action === 'toggle-done-backlog') { state.showDoneBacklog = !state.showDoneBacklog; render(); return; }

  const card = el.closest('.task');
  const task = card && state.tasks.find((t) => t.id === card.dataset.id);
  if (!task) return;
  if (action === 'edit') return openTask(task);
  const idx = STATUSES.indexOf(task.status);
  let next;
  if (action === 'toggle') next = task.status === 'done' ? 'todo' : 'done';
  if (action === 'left') next = STATUSES[Math.max(0, idx - 1)];
  if (action === 'right') next = STATUSES[Math.min(2, idx + 1)];
  if (next) safely(() => saveTask(withStatus(task, next)));
});

view.addEventListener('change', (e) => {
  if (e.target.id === 'sprint-select') { state.sprintId = e.target.value; render(); }
});

view.addEventListener('submit', (e) => {
  const form = e.target.closest('[data-form="quick"]');
  if (!form) return;
  e.preventDefault();
  const title = form.title.value.trim();
  if (!title) return;
  const task = newTaskForContext();
  task.title = title;
  if (form.due_date?.value) task.due_date = form.due_date.value;
  safely(async () => {
    await saveTask(task);
    $('[data-form="quick"] input[name=title]')?.focus();
  });
});

$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-view]');
  if (b) { state.view = b.dataset.view; render(); }
});
$('#fab').addEventListener('click', () => openTask(newTaskForContext()));

// Pick up changes made on your other device when you come back to this tab.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !$('#main').hidden && !document.querySelector('dialog[open]')) {
    safely(async () => { await reload(); render(); });
  }
});

/* ---------- Login ---------- */
let signUpMode = false;
const loginForm = $('#login-form');
const loginMsg = $('#login-msg');

function setLoginMode(signUp) {
  signUpMode = signUp;
  $('#login-submit').textContent = signUp ? 'Create account' : 'Sign in';
  $('#login-subtitle').textContent = signUp ? 'Create your account. You only do this once.' : 'Sign in to see your tasks.';
  $('#login-toggle').textContent = signUp ? 'Already have an account? Sign in' : 'First time here? Create your account';
  loginForm.password.autocomplete = signUp ? 'new-password' : 'current-password';
  loginMsg.textContent = '';
}

$('#login-toggle').addEventListener('click', () => setLoginMode(!signUpMode));

loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = loginForm.email.value.trim();
  const password = loginForm.password.value;
  const btn = $('#login-submit');
  btn.disabled = true;
  loginMsg.className = 'login-msg';
  loginMsg.textContent = '';
  try {
    if (signUpMode) {
      const signedIn = await store.signUp(email, password);
      if (!signedIn) {
        setLoginMode(false); // clears the message, so set it afterwards
        loginMsg.className = 'login-msg ok';
        loginMsg.textContent = 'Account created. Check your email to confirm it, then sign in.';
        return;
      }
    } else {
      await store.signIn(email, password);
    }
    loginForm.password.value = '';
    await showMain();
  } catch (err) {
    loginMsg.textContent = err.message || 'Could not sign in.';
  } finally {
    btn.disabled = false;
  }
});

$('#signout').addEventListener('click', async () => {
  await store.signOut();
  state.tasks = [];
  state.sprints = [];
  showLogin();
});

/* ---------- Start ---------- */
function showLogin() {
  $('#loading').hidden = true;
  $('#main').hidden = true;
  $('#login-screen').hidden = false;
  $('#login-toggle').hidden = cfg.allowSignUp === false;
  setLoginMode(false);
}

async function showMain() {
  await reload();
  $('#loading').hidden = true;
  $('#login-screen').hidden = true;
  $('#main').hidden = false;
  $('#demo-banner').hidden = store.remote;
  $('#signout').hidden = !store.remote;
  render();
}

async function start() {
  try {
    store = useRemote ? await makeRemoteStore() : makeLocalStore();
    if (store.remote && !(await store.currentUser())) showLogin();
    else await showMain();
  } catch (err) {
    console.error(err);
    $('#loading').innerHTML = `<p>Could not start the app: ${esc(err.message)}</p>`;
  }
}

start();
