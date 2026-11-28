// Sprints: a small task tracker. Data lives in Supabase (login + sync),
// or in this browser's localStorage when config.js has no Supabase details yet.

const cfg = window.TASK_TRACKER_CONFIG || {};
const useRemote = Boolean(cfg.supabaseUrl && cfg.supabaseKey && !/YOUR_/.test(cfg.supabaseUrl + cfg.supabaseKey));

const STATUS_LABEL = { not_started: 'Not started', in_progress: 'In progress', waiting: 'Waiting' };
const TASK_FIELDS = ['id', 'theme_id', 'title', 'notes', 'status', 'done', 'due_date', 'deadline',
  'estimate_minutes', 'actual_minutes', 'tags', 'projects', 'completed_at', 'created_at', 'sort_order', 'urgent', 'important',
  'lead_days', 'planned_for'];
const GROUP_FIELDS = ['id', 'name', 'position', 'created_at'];
const STARTER_THEMES = ['Urgent', 'Deadline', 'Admin', 'Creative'];

// Covey's 4 quadrants, named P1 to P4.
const QUADRANTS = {
  1: { urgent: true, important: true, name: 'Do first', hint: 'Urgent and important' },
  2: { urgent: false, important: true, name: 'Schedule', hint: 'Important, not urgent' },
  3: { urgent: true, important: false, name: 'Delegate', hint: 'Urgent, not important' },
  4: { urgent: false, important: false, name: 'Eliminate', hint: 'Neither urgent nor important' },
};
// 1-4 once both urgency and importance are set, otherwise null.
function quadrantOf(t) {
  if (t.urgent == null || t.important == null) return null;
  if (t.important) return t.urgent ? 1 : 2;
  return t.urgent ? 3 : 4;
}
// q = 1-4, or '' to clear both.
function setQuadrant(task, q) {
  const Q = QUADRANTS[q];
  return { ...task, urgent: Q ? Q.urgent : null, important: Q ? Q.important : null };
}

const state = {
  tasks: [], projects: [], themes: [], view: 'today',
  showDoneBacklog: false, showDoneThemes: false, filterTag: '', filterProject: '',
};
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
function dayLabel(s) {
  const n = daysBetween(todayStr(), s);
  if (n === 0) return 'Today';
  if (n === 1) return 'Tomorrow';
  if (n === -1) return 'Yesterday';
  if (n < 0) return `${-n} days ago`;
  if (n < 7) return parseDate(s).toLocaleDateString(undefined, { weekday: 'long' });
  return fmtDate(s);
}
function dateClass(s, t, soonDays = 0) {
  if (!s || t.done) return '';
  const n = daysBetween(todayStr(), s);
  return n < 0 ? 'overdue' : n === 0 ? 'today' : n <= soonDays ? 'soon' : '';
}
// The date a task next "matters": the earlier of its due date and deadline.
const keyDate = (t) => [t.due_date, t.deadline].filter(Boolean).sort()[0] || null;
// P1 first ... P4, then tasks with no quadrant yet.
const quadRank = (t) => quadrantOf(t) || 5;
const byDate = (a, b) => (keyDate(a) || '9999').localeCompare(keyDate(b) || '9999') || quadRank(a) - quadRank(b);
const byQuadrant = (a, b) => quadRank(a) - quadRank(b) || byDate(a, b);
// Cards you've arranged by dragging come first, in your order; the rest follow by `fallback`.
const byManual = (fallback) => (a, b) => ((a.sort_order ?? Infinity) - (b.sort_order ?? Infinity)) || fallback(a, b);
// In a column: open cards first (your order, then date), finished ones at the bottom.
const columnSort = (a, b) => Number(a.done) - Number(b.done) || byManual(byDate)(a, b);

// Durations are stored as minutes. Input: "1.5h", "1h 30m", "45m", "2" (= 2 hours).
function parseDuration(text) {
  const s = text.trim().toLowerCase();
  if (!s) return null;
  const re = /(\d+(?:\.\d+)?)\s*(h|hr|hrs|hours?|m|min|mins|minutes?)?/g;
  let total = 0;
  let matched = '';
  for (const m of s.matchAll(re)) {
    const n = parseFloat(m[1]);
    total += m[2] && m[2].startsWith('m') ? n : n * 60;
    matched += m[0];
  }
  if (!matched || matched.replace(/\s/g, '') !== s.replace(/\s/g, '')) throw new Error(`Couldn't read the time "${text}". Try 1.5h, 1h 30m or 45m.`);
  return Math.round(total);
}
function fmtMins(m) {
  if (m == null) return '';
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return h ? `${h}h${mm ? ` ${mm}m` : ''}` : `${mm}m`;
}
const sum = (list, k) => list.reduce((n, t) => n + (t[k] || 0), 0);

function parseList(text) {
  const out = [];
  for (const raw of text.split(',')) {
    const v = raw.trim().replace(/^#/, '');
    if (v && !out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v);
  }
  return out;
}
const uniqueSorted = (key) => [...new Set(state.tasks.flatMap((t) => t[key] || []))].sort((a, b) => a.localeCompare(b));
// Projects in column order, plus any typed on tasks that aren't saved as projects yet.
function allProjectNames() {
  const names = state.projects.map((p) => p.name);
  for (const n of uniqueSorted('projects')) if (!names.includes(n)) names.push(n);
  return names;
}
const namesFor = (key) => (key === 'projects' ? allProjectNames() : uniqueSorted('tags'));
// Match typed project names to existing ones, ignoring upper/lower case.
const canonicalProjects = (list) => list.map((n) => allProjectNames().find((p) => p.toLowerCase() === n.toLowerCase()) || n);
const themeName = (id) => state.themes.find((t) => t.id === id)?.name ?? '';

// withUndo: also show an "Undo" button in the message.
function toast(msg, withUndo = false) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>${withUndo ? '<button type="button" class="toast-undo" data-undo>Undo</button>' : ''}`;
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { el.hidden = true; }, withUndo ? 6000 : 3500);
}
async function safely(fn) {
  try { return await fn(); } catch (err) { console.error(err); toast(err.message || 'Something went wrong'); }
}

/* ---------- Undo ----------
   Each action you take (edit, move, delete, reorder, batch...) records what the
   affected tasks, projects and themes looked like just before it. Undo puts them back.
   Kept for this visit only (the last 30 actions). */
const undoStack = [];
let recording = null; // the action being recorded right now

const snapshot = (x) => (x ? JSON.parse(JSON.stringify(x)) : null);
// Call these just BEFORE changing a task / project / theme.
function noteTask(id) {
  if (!recording || recording.tasks.has(id)) return;
  recording.tasks.set(id, snapshot(state.tasks.find((t) => t.id === id)));
}
function noteGroup(type, id) {
  const key = `${type}:${id}`;
  if (!recording || recording.groups.has(key)) return;
  recording.groups.set(key, { type, id, prev: snapshot(groups(type).find((g) => g.id === id)) });
}

// Run an action so it can be undone. `label` is shown when undoing ("Undid: Move task").
async function undoable(label, fn, { toastUndo = '' } = {}) {
  const entry = { label, tasks: new Map(), groups: new Map() };
  const outer = recording;
  recording = entry;
  try {
    return await fn();
  } finally {
    recording = outer;
    if (entry.tasks.size || entry.groups.size) {
      undoStack.push(entry);
      if (undoStack.length > 30) undoStack.shift();
      updateUndoButton();
      if (toastUndo) toast(toastUndo, true);
    }
  }
}
const act = (label, fn, opts) => safely(() => undoable(label, fn, opts));

let undoing = false;
async function undo() {
  if (undoing) return;
  const entry = undoStack.pop();
  updateUndoButton();
  if (!entry) return;
  undoing = true;
  try {
    // Projects/themes first, so a restored theme exists before tasks point at it again.
    for (const { type, id, prev } of entry.groups.values()) {
      if (prev) {
        const saved = await store.saveGroup(type, prev);
        const list = groups(type).filter((g) => g.id !== id);
        setGroups(type, sortGroups([...list, saved]));
      } else {
        await store.deleteGroup(type, id);
        setGroups(type, groups(type).filter((g) => g.id !== id));
      }
    }
    for (const [id, prev] of entry.tasks) {
      if (prev) {
        const saved = await store.saveTask(prev);
        const i = state.tasks.findIndex((t) => t.id === id);
        i >= 0 ? (state.tasks[i] = saved) : state.tasks.push(saved);
      } else {
        await store.deleteTask(id);
        state.tasks = state.tasks.filter((t) => t.id !== id);
      }
    }
    render();
    toast(`Undid: ${entry.label}`);
  } catch (err) {
    console.error(err);
    toast(err.message || 'Could not undo');
    await reload();
    render();
  } finally {
    undoing = false;
  }
}

function updateUndoButton() {
  const b = $('#undo');
  if (!b) return;
  const last = undoStack[undoStack.length - 1];
  b.disabled = !last;
  b.title = last ? `Undo: ${last.label} (Ctrl+Z)` : 'Nothing to undo';
}

/* ---------- Stores ---------- */
async function makeRemoteStore() {
  const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');
  const sb = createClient(cfg.supabaseUrl, cfg.supabaseKey);
  const ok = ({ data, error }) => { if (error) throw error; return data; };
  const table = (type) => (type === 'theme' ? 'themes' : 'projects');
  return {
    remote: true,
    async currentUser() { const { data } = await sb.auth.getSession(); return data.session?.user ?? null; },
    async signIn(email, password) { ok(await sb.auth.signInWithPassword({ email, password })); },
    async signUp(email, password) { const d = ok(await sb.auth.signUp({ email, password })); return Boolean(d.session); },
    async signOut() { await sb.auth.signOut(); },
    async load() {
      const [t, p, th] = await Promise.all([
        sb.from('tasks').select('*').order('created_at'),
        sb.from('projects').select('*').order('created_at'),
        sb.from('themes').select('*').order('created_at'),
      ]);
      return { tasks: ok(t), projects: ok(p), themes: ok(th) };
    },
    async saveGroup(type, g) { return ok(await sb.from(table(type)).upsert(pick(g, GROUP_FIELDS)).select().single()); },
    async deleteGroup(type, id) { ok(await sb.from(table(type)).delete().eq('id', id)); },
    async saveTask(task) { return ok(await sb.from('tasks').upsert(pick(task, TASK_FIELDS)).select().single()); },
    async deleteTask(id) { ok(await sb.from('tasks').delete().eq('id', id)); },
  };
}

function makeLocalStore() {
  const KEY = 'sprints-demo-data';
  const read = () => JSON.parse(localStorage.getItem(KEY) || '{"tasks":[]}');
  const write = (d) => localStorage.setItem(KEY, JSON.stringify(d));
  const upsert = (list, item) => { const i = list.findIndex((x) => x.id === item.id); i >= 0 ? (list[i] = item) : list.push(item); };
  const key = (type) => (type === 'theme' ? 'themes' : 'projects');
  return {
    remote: false,
    async load() {
      const d = read();
      d.tasks = d.tasks.map((t) => ({ tags: [], projects: [], done: false, ...t }));
      if (!d.projects) {
        // Older demo data: turn project names typed on tasks into projects.
        const names = [...new Set(d.tasks.flatMap((t) => t.projects))];
        d.projects = names.map((name) => ({ id: uuid(), name, created_at: new Date().toISOString() }));
      }
      d.themes = d.themes || [];
      write(d);
      return d;
    },
    async saveGroup(type, g) {
      const d = read();
      const list = d[key(type)] = d[key(type)] || [];
      const item = pick(g, GROUP_FIELDS);
      if (list.some((x) => x.id !== item.id && x.name === item.name)) throw new Error(`There's already a ${type} called "${item.name}".`);
      upsert(list, item);
      write(d);
      return item;
    },
    async deleteGroup(type, id) {
      const d = read();
      d[key(type)] = (d[key(type)] || []).filter((g) => g.id !== id);
      if (type === 'theme') d.tasks.forEach((t) => { if (t.theme_id === id) t.theme_id = null; });
      write(d);
    },
    async saveTask(task) { const d = read(); const t = pick(task, TASK_FIELDS); upsert(d.tasks, t); write(d); return t; },
    async deleteTask(id) { const d = read(); d.tasks = d.tasks.filter((t) => t.id !== id); write(d); },
  };
}

/* ---------- Data actions ---------- */
// Column order: by position, then (for any without one) by when they were created.
function sortGroups(list) {
  return [...list].sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity)
    || (a.created_at || '').localeCompare(b.created_at || ''));
}
const groups = (type) => (type === 'theme' ? state.themes : state.projects);
const setGroups = (type, list) => { if (type === 'theme') state.themes = list; else state.projects = list; };

async function reload() {
  const d = await store.load();
  state.tasks = d.tasks;
  state.projects = sortGroups(d.projects || []);
  state.themes = sortGroups(d.themes || []);
}

async function createGroup(type, name) {
  const position = Math.max(0, ...groups(type).map((g) => g.position ?? 0)) + 1;
  const id = uuid();
  noteGroup(type, id);
  const saved = await store.saveGroup(type, { id, name, position, created_at: new Date().toISOString() });
  setGroups(type, [...groups(type), saved]);
  return saved;
}

// Move project/theme `id` to index `toIndex` in the column order, and save new positions.
async function reorderGroup(type, id, toIndex) {
  const list = [...groups(type)];
  const from = list.findIndex((g) => g.id === id);
  if (from < 0) return;
  const [moved] = list.splice(from, 1);
  list.splice(Math.max(0, Math.min(toIndex, list.length)), 0, moved);
  list.forEach((g, i) => { if (g.position !== i + 1) noteGroup(type, g.id); });
  setGroups(type, list.map((g, i) => ({ ...g, position: i + 1 })));
  render();
  const changed = list.filter((g, i) => g.position !== i + 1);
  for (const g of changed) await store.saveGroup(type, { ...g, position: groups(type).find((x) => x.id === g.id).position });
}

async function saveTask(task) {
  task = { ...task, projects: canonicalProjects(task.projects || []) };
  // Any new project typed on a task becomes a real project (and a Backlog column).
  for (const name of task.projects) {
    if (!state.projects.some((p) => p.name === name)) await createGroup('project', name);
  }
  noteTask(task.id);
  const saved = await store.saveTask(task);
  const i = state.tasks.findIndex((t) => t.id === saved.id);
  i >= 0 ? (state.tasks[i] = saved) : state.tasks.push(saved);
  render();
}

function newTask(fields) {
  return {
    id: uuid(), title: '', notes: '', status: 'not_started', done: false, due_date: null, deadline: null,
    theme_id: null, lead_days: null, planned_for: null, estimate_minutes: null, actual_minutes: null, tags: [], projects: [],
    completed_at: null, created_at: new Date().toISOString(), urgent: null, important: null, ...fields,
  };
}

function withDone(task, done) {
  return { ...task, done, completed_at: done ? (task.completed_at || new Date().toISOString()) : null };
}

// Take a task out of project column `from` and put it in column `to` ("" = Open, no project).
function reassignProject(task, from, to) {
  const projects = (task.projects || []).filter((p) => p !== from);
  if (to && !projects.includes(to)) projects.push(to);
  return { ...task, projects };
}

const passesFilters = (t) => (!state.filterTag || (t.tags || []).includes(state.filterTag))
  && (!state.filterProject || (t.projects || []).includes(state.filterProject));
const visibleTasks = () => state.tasks.filter(passesFilters);
const inBacklog = (t) => !t.theme_id;
// "Planned for today": added to Today's plan today. It drops off by itself tomorrow.
const isPlanned = (t) => t.planned_for === todayStr();

// Save a batch of task changes: show them straight away, then save one by one.
async function saveMany(updated) {
  for (const u of updated) noteTask(u.id);
  for (const u of updated) state.tasks[state.tasks.findIndex((x) => x.id === u.id)] = u;
  render();
  try {
    for (const u of updated) await store.saveTask(u);
  } catch (err) {
    console.error(err);
    toast(err.message || 'Could not save those changes');
    await reload();
    render();
  }
}
function planForToday(tasks) {
  const todo = tasks.filter((t) => !t.done && !isPlanned(t));
  if (!todo.length) return;
  const msg = `Added ${todo.length} task${todo.length === 1 ? '' : 's'} to Today`;
  act('Add to Today', () => saveMany(todo.map((t) => ({ ...t, planned_for: todayStr() }))), { toastUndo: msg });
}

/* ---------- Rendering ---------- */
function timeChip(t) {
  const est = t.estimate_minutes;
  const act = t.actual_minutes;
  if (est == null && act == null) return '';
  let text;
  if (est != null && act != null) text = `${fmtMins(act)} of ${fmtMins(est)}`;
  else if (est != null) text = `Est ${fmtMins(est)}`;
  else text = `${fmtMins(act)} spent`;
  const over = est != null && act != null && act > est;
  return `<span class="chip time ${over ? 'over' : ''}" title="Actual / estimated time">&#9201; ${esc(text)}</span>`;
}

/* Options: showTheme (theme chip), projectCol / themeCol (the column the card sits in),
   openList (Backlog's Open list), poolCard (backlog list under Themes), quadrantCard. */
function taskCard(t, { showTheme = false, projectCol = null, themeCol = null, openList = false, poolCard = false, quadrantCard = false, plannedCard = false } = {}) {
  const q = quadrantOf(t);
  const meta = [
    !plannedCard && !t.done && isPlanned(t) ? '<span class="chip planned" title="In Today\'s plan">&#9728; Today</span>' : '',
    q ? `<span class="pbadge p${q}" title="P${q}: ${QUADRANTS[q].name} (${QUADRANTS[q].hint})">P${q}</span>` : '',
    !t.done && t.status !== 'not_started' && STATUS_LABEL[t.status] ? `<span class="chip st-${t.status}">${STATUS_LABEL[t.status]}</span>` : '',
    t.due_date ? `<span class="due ${dateClass(t.due_date, t)}" title="${t.lead_days != null && t.deadline ? `Due date: ${t.lead_days} day${t.lead_days === 1 ? '' : 's'} before the deadline` : 'Due date'}">${esc(dayLabel(t.due_date))}</span>` : '',
    t.deadline ? `<span class="deadline ${dateClass(t.deadline, t, 2)}" title="Deadline">&#9873; ${esc(dayLabel(t.deadline))}</span>` : '',
    timeChip(t),
    showTheme && t.theme_id ? `<span class="chip theme">${esc(themeName(t.theme_id))}</span>` : '',
    ...(t.projects || []).filter((p) => p !== projectCol).map((p) => `<button class="chip project" data-action="filter-project" data-value="${esc(p)}" title="Show only this project">${esc(p)}</button>`),
    ...(t.tags || []).map((g) => `<button class="chip tag" data-action="filter-tag" data-value="${esc(g)}" title="Show only this tag">#${esc(g)}</button>`),
    t.notes ? '<span class="chip" title="Has notes">Notes</span>' : '',
  ].join('');
  let dragAttrs = '';
  if (themeCol !== null) {
    dragAttrs = `data-drag-kind="theme" data-drag-from="${esc(themeCol)}"`;
  } else if (projectCol !== null) {
    dragAttrs = `data-drag-kind="project" data-drag-from="${esc(projectCol)}"`;
  } else if (openList) {
    // From the Open list a drop adds the project (any projects it already has are kept).
    dragAttrs = 'data-drag-kind="project" data-drag-from=""';
  } else if (poolCard) {
    dragAttrs = 'data-drag-kind="theme" data-drag-from=""';
  } else if (quadrantCard) {
    dragAttrs = `data-drag-kind="quadrant" data-drag-from="${q || ''}"`;
  }
  // A grip on the right shows the card can be dragged (the whole card is the handle).
  let move = dragAttrs ? '<span class="grip" aria-hidden="true" title="Drag to move">&#10303;</span>' : '';
  if (plannedCard) move = '<button class="icon-btn unplan" data-action="unplan" aria-label="Remove from today\'s plan" title="Remove from today\'s plan">&times;</button>';
  return `<article class="task q${q || 0} ${t.done ? 'is-done' : ''}" data-id="${esc(t.id)}" ${dragAttrs}>
    <button class="check" data-action="toggle" aria-label="${t.done ? 'Mark not done' : 'Mark done'}">${t.done ? '&#10003;' : ''}</button>
    <div class="task-body" data-action="edit">
      <div class="task-title">${esc(t.title)}</div>
      <div class="task-meta">${meta}</div>
    </div>${move}
  </article>`;
}

function section(title, tasks, { cls = '', empty = '', opts = {}, dropAttrs = '', headExtra = '' } = {}) {
  if (!tasks.length && !empty) return '';
  const body = tasks.length
    ? `<div class="list">${tasks.map((t) => taskCard(t, opts)).join('')}</div>`
    : `<div class="empty">${empty}</div>`;
  return `<section class="section ${cls}" ${dropAttrs}><h2>${title} <span class="count">${tasks.length}</span>${headExtra}</h2>${body}</section>`;
}

function quickAdd(placeholder, withDate) {
  return `<form class="quick-add" data-form="quick">
    <input type="text" name="title" placeholder="${esc(placeholder)}" autocomplete="off" required>
    ${withDate ? '<input type="date" name="due_date" aria-label="Due date">' : ''}
    <button class="btn primary">Add</button>
  </form>`;
}

function filterBar() {
  const tags = uniqueSorted('tags');
  const projects = state.view === 'backlog' ? [] : allProjectNames();
  if (!tags.length && !projects.length && !state.filterTag && !state.filterProject) return '';
  const opts = (list, sel) => list.map((v) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(v)}</option>`).join('');
  const active = state.filterTag || state.filterProject;
  return `<div class="filters">
    ${projects.length ? `<select data-filter="project" aria-label="Filter by project"><option value="">All projects</option>${opts(projects, state.filterProject)}</select>` : ''}
    ${tags.length ? `<select data-filter="tag" aria-label="Filter by tag"><option value="">All tags</option>${opts(tags, state.filterTag)}</select>` : ''}
    ${active ? '<button class="link" data-action="clear-filters">Clear filters</button>' : ''}
  </div>`;
}

// A kanban column for a project or theme.
function groupColumn(type, g, tasks, cardOpts, extra = '') {
  const left = sum(tasks.filter((x) => !x.done), 'estimate_minutes');
  return `<div class="kcol" data-drop-kind="${type}" data-drop-value="${esc(type === 'theme' ? g.id : g.name)}" data-col-id="${esc(g.id)}" data-col-type="${type}">
    <div class="kcol-head" data-drag-kind="column" data-col-type="${type}" data-drag-from="${esc(g.id)}" title="Drag to reorder">
      <h3>${esc(g.name)} <span>${tasks.length}${left ? ` · ${fmtMins(left)}` : ''}</span></h3>
      <button class="icon-btn" data-action="edit-group" data-type="${type}" data-id="${esc(g.id)}" aria-label="Edit ${type} ${esc(g.name)}">&#9998;</button>
    </div>
    <div class="list">${tasks.map((x) => taskCard(x, cardOpts)).join('') || '<div class="empty">No tasks</div>'}</div>
    ${extra}
  </div>`;
}

function renderToday() {
  const t = todayStr();
  const week = todayStr(7);
  const tasks = visibleTasks();
  // Tasks you've planned for today get their own section and aren't repeated below.
  const themeRank = (x) => { const i = state.themes.findIndex((th) => th.id === x.theme_id); return i < 0 ? 999 : i; };
  const planned = tasks.filter((x) => !x.done && isPlanned(x)).sort((a, b) => themeRank(a) - themeRank(b) || byManual(byQuadrant)(a, b));
  const open = tasks.filter((x) => !x.done && !isPlanned(x));
  const overdue = open.filter((x) => keyDate(x) && keyDate(x) < t).sort(byDate);
  const today = open.filter((x) => keyDate(x) === t).sort(byQuadrant);
  const doing = open.filter((x) => x.status === 'in_progress' && !(keyDate(x) && keyDate(x) <= t)).sort(byDate);
  const upcoming = open.filter((x) => keyDate(x) > t && keyDate(x) <= week && x.status !== 'in_progress').sort(byDate);
  const doneToday = tasks.filter((x) => x.done && x.completed_at && dateStr(new Date(x.completed_at)) === t);
  const heading = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  const opts = { showTheme: true };
  return `<div class="view-head"><h1>${esc(heading)}</h1></div>
    ${filterBar()}
    ${quickAdd('Add a task for today…', false)}
    ${section('&#9728; Planned for today', planned, {
      cls: 'planned', opts: { showTheme: true, plannedCard: true },
      headExtra: `<span class="spacer"></span>${sum(planned, 'estimate_minutes') ? `<span class="plan-est">${fmtMins(sum(planned, 'estimate_minutes'))} estimated</span>` : ''}<button class="link" data-action="clear-plan">Clear plan</button>`,
    })}
    ${section('Overdue', overdue, { cls: 'overdue', opts })}
    ${section('Due today', today, { empty: overdue.length || planned.length ? 'Nothing else due today.' : 'Nothing due today. Enjoy!', opts })}
    ${section('In progress', doing, { opts })}
    ${section('Next 7 days', upcoming, { opts })}
    ${section('Done today', doneToday, { opts })}`;
}

function renderThemes() {
  const tasks = visibleTasks();
  const doneCount = tasks.filter((x) => x.theme_id && x.done).length;
  const shown = (x) => state.showDoneThemes || !x.done;

  // "Add to Today" counts only open cards that aren't already in today's plan.
  const toPlan = (list) => list.filter((x) => !x.done && !isPlanned(x));
  let cols = state.themes.map((th) => {
    const list = tasks.filter((x) => x.theme_id === th.id && shown(x)).sort(columnSort);
    const n = toPlan(list).length;
    const planBtn = n
      ? `<button class="btn small plan-btn" data-action="plan-theme" data-id="${esc(th.id)}">&#9728; Add ${n} to Today</button>`
      : (list.some((x) => !x.done) ? '<div class="plan-done">&#9728; All in Today</div>' : '');
    return groupColumn('theme', th, list, { themeCol: th.id }, planBtn);
  }).join('');
  const allToPlan = toPlan(tasks.filter((x) => x.theme_id)).length;
  if (!cols) {
    cols = `<div class="kcol kcol-empty"><div class="empty">Themes are columns for the kinds of work you do.<br><br>
      <button class="btn primary" data-action="starter-themes">Add ${STARTER_THEMES.join(', ')}</button><br><br>
      <button class="link" data-action="new-theme">or create your own</button></div></div>`;
  }

  // Tasks without a theme, to drag up into one, grouped by project.
  const pool = tasks.filter((x) => inBacklog(x) && !x.done);
  const poolGroups = allProjectNames()
    .map((name) => section(esc(name), pool.filter((x) => (x.projects || []).includes(name)).sort(byManual(byDate)), { opts: { poolCard: true } }))
    .join('');
  const noProject = section('No project', pool.filter((x) => !(x.projects || []).length).sort(byManual(byDate)), { opts: { poolCard: true } });

  return `<div class="view-head">
      <h1>Themes</h1>
      ${allToPlan ? `<button class="btn primary" data-action="plan-all">&#9728; Add all to Today (${allToPlan})</button>` : ''}
      <button class="btn" data-action="new-theme">+ New theme</button>
    </div>
    <p class="muted" style="margin-top:-8px">Drag tasks from the list below into a theme. Drag them back down to take them out of the theme.</p>
    <div class="filters-row">
      ${filterBar()}
      ${doneCount ? `<button class="link" data-action="toggle-done-themes">${state.showDoneThemes ? 'Hide' : 'Show'} completed (${doneCount})</button>` : ''}
    </div>
    <div class="kanban">${cols}</div>
    <div class="theme-pool" data-drop-kind="theme" data-drop-value="" data-no-order>
      <h2 class="pool-title">Not in a theme yet <span class="count">${pool.length}</span></h2>
      ${pool.length ? poolGroups + noProject : '<div class="empty">Every open task is in a theme. Add more on the Backlog tab.</div>'}
    </div>`;
}

function renderBacklog() {
  // Every task stays on the Backlog tab, themed or not (themed ones show a theme chip).
  const all = visibleTasks();
  const doneCount = all.filter((x) => x.done).length;
  const list = state.showDoneBacklog ? all : all.filter((x) => !x.done);
  // The Open list only holds tasks that aren't in any project column yet.
  const unassigned = all.filter((x) => !(x.projects || []).length);

  let cols = allProjectNames().map((name) => {
    const project = state.projects.find((p) => p.name === name) || { id: '', name };
    const tasks = list.filter((x) => (x.projects || []).includes(name)).sort(columnSort);
    const add = `<form class="col-add" data-form="quick" data-project="${esc(name)}">
        <input type="text" name="title" placeholder="+ Add task" autocomplete="off" required aria-label="Add task to ${esc(name)}">
      </form>`;
    return groupColumn('project', project, tasks, { projectCol: name, showTheme: true }, add);
  }).join('');
  if (!cols) {
    cols = `<div class="kcol kcol-empty"><div class="empty">Projects appear here as columns.<br><br>
      <button class="btn primary" data-action="new-project">Create your first project</button></div></div>`;
  }

  return `<div class="view-head">
      <h1>Backlog</h1>
      <button class="btn" data-action="new-project">+ New project</button>
    </div>
    <p class="muted" style="margin-top:-8px">All your tasks, grouped by project. Tasks in a theme show a purple theme chip. Drag a task from Open into a column to add it to that project.</p>
    <div class="filters-row">
      ${filterBar()}
      ${doneCount ? `<button class="link" data-action="toggle-done-backlog">${state.showDoneBacklog ? 'Hide' : 'Show'} completed (${doneCount})</button>` : ''}
    </div>
    <div class="kanban">${cols}</div>
    <div class="backlog-list">
      ${quickAdd('Add a task to the backlog…', true)}
      ${section('Open', unassigned.filter((x) => !x.done).sort(byManual(byDate)), {
        empty: all.length ? 'Every backlog task is in a project.' : 'Backlog is empty.',
        opts: { openList: true, showTheme: true }, dropAttrs: 'data-drop-kind="project" data-drop-value=""',
      })}
      ${state.showDoneBacklog ? section('Completed', unassigned.filter((x) => x.done), { opts: { openList: true, showTheme: true } }) : ''}
    </div>`;
}

function renderQuadrants() {
  const open = visibleTasks().filter((x) => !x.done);
  const inQ = (q) => open.filter((x) => quadrantOf(x) === q).sort(byDate);
  const box = (q) => {
    const Q = QUADRANTS[q];
    const tasks = inQ(q);
    return `<div class="quad quad-p${q}" data-drop-kind="quadrant" data-drop-value="${q}">
      <div class="quad-head">
        <span class="pbadge p${q}">P${q}</span>
        <div><h3>${Q.name} <span>${tasks.length}</span></h3><small>${Q.hint}</small></div>
      </div>
      <div class="list">${tasks.map((x) => taskCard(x, { quadrantCard: true, showTheme: true })).join('') || '<div class="empty">No tasks</div>'}</div>
      <form class="col-add" data-form="quick" data-quadrant="${q}">
        <input type="text" name="title" placeholder="+ Add P${q} task" autocomplete="off" required aria-label="Add P${q} task">
      </form>
    </div>`;
  };
  const uncategorised = open.filter((x) => !quadrantOf(x)).sort(byDate);
  return `<div class="view-head"><h1>Quadrants</h1></div>
    <p class="muted" style="margin-top:-8px">Set a task's urgency and importance and it lands in its quadrant. Drag cards between quadrants to change them.</p>
    ${filterBar()}
    <div class="matrix">
      <div class="axis axis-top"><span>Urgent</span><span>Not urgent</span></div>
      <div class="axis axis-side"><span>Important</span><span>Not important</span></div>
      <div class="quads">${box(1)}${box(2)}${box(3)}${box(4)}</div>
    </div>
    ${section('Not yet categorised', uncategorised, {
      empty: 'Every open task has a quadrant.',
      opts: { quadrantCard: true, showTheme: true }, dropAttrs: 'data-drop-kind="quadrant" data-drop-value=""',
    })}`;
}

function render() {
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.view === state.view));
  const views = { themes: renderThemes, backlog: renderBacklog, quadrants: renderQuadrants };
  $('#view').innerHTML = (views[state.view] || renderToday)();
  // Tasks aren't created on the Themes board; they come from the Backlog.
  $('#fab').hidden = state.view === 'themes';
}

/* ---------- Task dialog ---------- */
const taskDialog = $('#task-dialog');
const taskForm = $('#task-form');
let editingTask = null;

function renderSuggestions(key) {
  const box = $(`.suggest[data-for="${key}"]`);
  const current = parseList(taskForm[key].value).map((v) => v.toLowerCase());
  const options = namesFor(key).filter((v) => !current.includes(v.toLowerCase())).slice(0, 12);
  box.innerHTML = options.map((v) => `<button type="button" class="chip ${key === 'tags' ? 'tag' : 'project'}" data-value="${esc(v)}">+ ${key === 'tags' ? '#' : ''}${esc(v)}</button>`).join('');
}

document.querySelectorAll('.suggest').forEach((box) => box.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-value]');
  if (!b) return;
  const key = box.dataset.for;
  taskForm[key].value = [...parseList(taskForm[key].value), b.dataset.value].join(', ');
  renderSuggestions(key);
}));
['tags', 'projects'].forEach((k) => taskForm[k].addEventListener('input', () => renderSuggestions(k)));

function openTask(task) {
  editingTask = task;
  const isNew = !state.tasks.some((t) => t.id === task.id);
  $('#task-dialog-title').textContent = isNew ? 'New task' : 'Edit task';
  $('#task-delete').hidden = isNew;
  resetDelete($('#task-delete'));
  taskForm.theme_id.innerHTML = '<option value="">No theme</option>'
    + state.themes.map((th) => `<option value="${esc(th.id)}">${esc(th.name)}</option>`).join('');
  for (const k of ['title', 'notes', 'status', 'due_date', 'deadline', 'lead_days', 'theme_id']) taskForm[k].value = task[k] ?? '';
  syncDueDate();
  setRadio('urgent', task.urgent);
  setRadio('important', task.important);
  updateQuadPreview();
  taskForm.done.checked = Boolean(task.done);
  taskForm.estimate.value = fmtMins(task.estimate_minutes);
  taskForm.actual.value = fmtMins(task.actual_minutes);
  taskForm.tags.value = (task.tags || []).join(', ');
  taskForm.projects.value = (task.projects || []).join(', ');
  renderSuggestions('tags');
  renderSuggestions('projects');
  taskDialog.showModal();
  taskDialog.scrollTop = 0;
  if (isNew) taskForm.title.focus();
}

/* Urgency / importance pickers. Tap a selected option again to clear it. */
function setRadio(name, value) {
  taskForm.querySelectorAll(`input[name="${name}"]`).forEach((r) => {
    r.checked = value != null && r.value === String(value);
    r.dataset.wasChecked = r.checked ? '1' : '';
  });
}
function getRadio(name) {
  const r = taskForm.querySelector(`input[name="${name}"]:checked`);
  return r ? r.value === 'true' : null;
}
function updateQuadPreview() {
  const q = quadrantOf({ urgent: getRadio('urgent'), important: getRadio('important') });
  const el = $('#quad-preview');
  el.innerHTML = q
    ? `<span class="pbadge p${q}">P${q}</span> ${QUADRANTS[q].name}: ${QUADRANTS[q].hint.toLowerCase()}`
    : '<span class="muted">Pick both to place it in a quadrant (P1 to P4).</span>';
}
taskForm.querySelectorAll('.seg input').forEach((r) => r.addEventListener('click', () => {
  if (r.dataset.wasChecked) r.checked = false;
  taskForm.querySelectorAll(`input[name="${r.name}"]`).forEach((x) => { x.dataset.wasChecked = x.checked ? '1' : ''; });
  updateQuadPreview();
}));

/* Lead time: with a deadline and a lead time, the due date is worked out for you
   (deadline minus lead days) and can't be typed over. Clear the lead time to set it by hand. */
function leadDays() {
  const v = taskForm.lead_days.value.trim();
  if (v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : NaN;
}
function syncDueDate() {
  const f = taskForm;
  const lead = leadDays();
  const hint = $('#due-hint');
  const calculated = f.deadline.value && lead != null && !Number.isNaN(lead);
  f.due_date.readOnly = Boolean(calculated);
  f.due_date.classList.toggle('calculated', Boolean(calculated));
  if (calculated) {
    f.due_date.value = addDays(f.deadline.value, -lead);
    hint.textContent = lead === 0 ? 'Same day as the deadline (lead time 0)' : `Worked out: deadline minus ${lead} day${lead === 1 ? '' : 's'}. Clear the lead time to set it yourself.`;
  } else if (lead != null && !Number.isNaN(lead)) {
    hint.textContent = 'Add a deadline to work this out from the lead time.';
  } else {
    hint.textContent = 'When you plan to do it';
  }
}
['deadline', 'lead_days'].forEach((k) => taskForm[k].addEventListener('input', syncDueDate));

function newTaskForContext() {
  const filters = { tags: state.filterTag ? [state.filterTag] : [], projects: state.filterProject ? [state.filterProject] : [] };
  if (state.view === 'today') return newTask({ due_date: todayStr(), ...filters });
  return newTask(filters);
}

taskForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const f = taskForm;
  let estimate;
  let actual;
  try {
    estimate = parseDuration(f.estimate.value);
    actual = parseDuration(f.actual.value);
  } catch (err) { toast(err.message); return; }
  const lead = leadDays();
  if (Number.isNaN(lead)) { toast('Lead time must be a whole number of days (0 or more).'); return; }
  syncDueDate();
  const task = withDone({
    ...editingTask,
    title: f.title.value.trim(),
    notes: f.notes.value.trim(),
    status: f.status.value,
    due_date: f.due_date.value || null,
    deadline: f.deadline.value || null,
    lead_days: lead,
    theme_id: f.theme_id.value || null,
    estimate_minutes: estimate,
    actual_minutes: actual,
    urgent: getRadio('urgent'),
    important: getRadio('important'),
    tags: parseList(f.tags.value),
    projects: parseList(f.projects.value),
  }, f.done.checked);
  if (!task.title) return;
  const isNew = !state.tasks.some((t) => t.id === task.id);
  taskDialog.close();
  act(isNew ? 'Add task' : 'Edit task', () => saveTask(task));
});

// Delete asks for a second tap instead of a browser pop-up, because some
// browsers and home-screen apps block confirm() and silently answer "no".
function armDelete(btn, armedText) {
  if (btn.dataset.armed) { resetDelete(btn); return true; }
  btn.dataset.armed = '1';
  btn.textContent = armedText;
  btn.classList.add('armed');
  btn._timer = setTimeout(() => resetDelete(btn), 4000);
  return false;
}
function resetDelete(btn) {
  clearTimeout(btn._timer);
  delete btn.dataset.armed;
  btn.textContent = 'Delete';
  btn.classList.remove('armed');
}

$('#task-delete').addEventListener('click', (e) => {
  if (!armDelete(e.currentTarget, 'Tap again to delete')) return;
  const id = editingTask.id;
  taskDialog.close();
  act('Delete task', async () => {
    noteTask(id);
    await store.deleteTask(id);
    state.tasks = state.tasks.filter((t) => t.id !== id);
    render();
  }, { toastUndo: 'Task deleted' });
});

/* ---------- Project / theme dialog ---------- */
const groupDialog = $('#group-dialog');
const groupForm = $('#group-form');
let editing = { type: 'project', group: null };

function openGroup(type, g) {
  editing = { type, group: g };
  $('#group-dialog-title').textContent = `${g ? 'Edit' : 'New'} ${type}`;
  $('#group-delete').hidden = !g;
  resetDelete($('#group-delete'));
  let hint;
  if (type === 'theme') {
    const count = g ? state.tasks.filter((t) => t.theme_id === g.id).length : 0;
    hint = g ? `${count} task${count === 1 ? '' : 's'} in this theme. Deleting it just takes them out of the theme.`
      : 'Each theme gets its own column on the Themes board.';
  } else {
    const count = g ? state.tasks.filter((t) => (t.projects || []).includes(g.name)).length : 0;
    hint = g ? `${count} task${count === 1 ? '' : 's'} linked. Renaming updates them all; deleting unlinks them (the tasks are kept).`
      : 'Each project gets its own column in the Backlog.';
  }
  $('#group-hint').textContent = hint;
  groupForm.name.placeholder = type === 'theme' ? 'e.g. Admin, Creative' : 'e.g. Website, Home reno';
  groupForm.name.value = g?.name ?? '';
  updateMoveButtons();
  groupDialog.showModal();
  groupForm.name.focus();
}

function updateMoveButtons() {
  const { type, group } = editing;
  const list = groups(type);
  $('#group-move').hidden = !group || list.length < 2;
  if (!group) return;
  const i = list.findIndex((x) => x.id === group.id);
  $('#group-move [data-move="-1"]').disabled = i <= 0;
  $('#group-move [data-move="1"]').disabled = i >= list.length - 1;
}

$('#group-move').addEventListener('click', (e) => {
  const b = e.target.closest('[data-move]');
  const { type, group } = editing;
  if (!b || !group) return;
  const i = groups(type).findIndex((x) => x.id === group.id);
  act(`Move ${type}`, async () => {
    await reorderGroup(type, group.id, i + Number(b.dataset.move));
    updateMoveButtons();
  });
});

// Swap one project name for another (or remove it) on every task that has it.
async function relinkTasks(oldName, newName) {
  for (const t of state.tasks.filter((x) => (x.projects || []).includes(oldName))) {
    const projects = t.projects.filter((p) => p !== oldName);
    if (newName && !projects.includes(newName)) projects.push(newName);
    noteTask(t.id);
    const saved = await store.saveTask({ ...t, projects });
    state.tasks[state.tasks.findIndex((x) => x.id === saved.id)] = saved;
  }
}

groupForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const { type, group } = editing;
  const name = groupForm.name.value.trim();
  if (!name) return;
  const clash = groups(type).find((g) => g.name.toLowerCase() === name.toLowerCase() && g.id !== group?.id);
  if (clash) { toast(`There's already a ${type} called "${clash.name}".`); return; }
  groupDialog.close();
  act(group ? `Rename ${type}` : `New ${type}`, async () => {
    if (!group) {
      await createGroup(type, name);
    } else if (name !== group.name) {
      noteGroup(type, group.id);
      const saved = await store.saveGroup(type, { ...group, name });
      setGroups(type, groups(type).map((g) => (g.id === saved.id ? saved : g)));
      if (type === 'project') {
        await relinkTasks(group.name, name);
        if (state.filterProject === group.name) state.filterProject = name;
      }
    }
    render();
  });
});

$('#group-delete').addEventListener('click', (e) => {
  const { type, group } = editing;
  if (!armDelete(e.currentTarget, type === 'theme' ? 'Tap again (tasks are kept)' : 'Tap again to delete')) return;
  groupDialog.close();
  act(`Delete ${type}`, async () => {
    noteGroup(type, group.id);
    // Theme: its tasks lose the theme (remember where they were).
    if (type === 'theme') state.tasks.filter((t) => t.theme_id === group.id).forEach((t) => noteTask(t.id));
    await store.deleteGroup(type, group.id);
    setGroups(type, groups(type).filter((x) => x.id !== group.id));
    if (type === 'project') {
      await relinkTasks(group.name, null);
      if (state.filterProject === group.name) state.filterProject = '';
    } else {
      state.tasks = state.tasks.map((t) => (t.theme_id === group.id ? { ...t, theme_id: null } : t));
    }
    render();
  }, { toastUndo: `${type === 'theme' ? 'Theme' : 'Project'} "${group.name}" deleted` });
});

document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));

/* ---------- View events ---------- */
const view = $('#view');

view.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  if (action === 'toggle-done-backlog') { state.showDoneBacklog = !state.showDoneBacklog; render(); return; }
  if (action === 'toggle-done-themes') { state.showDoneThemes = !state.showDoneThemes; render(); return; }
  if (action === 'filter-tag') { state.filterTag = el.dataset.value; render(); return; }
  if (action === 'filter-project') { state.filterProject = el.dataset.value; render(); return; }
  if (action === 'clear-filters') { state.filterTag = ''; state.filterProject = ''; render(); return; }
  if (action === 'new-project') return openGroup('project', null);
  if (action === 'new-theme') return openGroup('theme', null);
  if (action === 'edit-group') return openGroup(el.dataset.type, groups(el.dataset.type).find((g) => g.id === el.dataset.id));
  // Batches of theme cards into today's plan. Filters apply, so you can send e.g. one project's cards only.
  if (action === 'plan-theme') { planForToday(visibleTasks().filter((t) => t.theme_id === el.dataset.id)); return; }
  if (action === 'plan-all') { planForToday(visibleTasks().filter((t) => t.theme_id)); return; }
  if (action === 'clear-plan') {
    act('Clear plan', () => saveMany(state.tasks.filter(isPlanned).map((t) => ({ ...t, planned_for: null }))), { toastUndo: "Cleared today's plan" });
    return;
  }
  if (action === 'starter-themes') {
    act('Add starter themes', async () => {
      for (const name of STARTER_THEMES) if (!state.themes.some((t) => t.name === name)) await createGroup('theme', name);
      render();
    });
    return;
  }

  const card = el.closest('.task');
  const task = card && state.tasks.find((t) => t.id === card.dataset.id);
  if (!task) return;
  if (action === 'edit') return openTask(task);
  let next;
  let label = 'Move task';
  if (action === 'toggle') { next = withDone(task, !task.done); label = task.done ? 'Mark not done' : 'Mark done'; }
  if (action === 'unplan') { next = { ...task, planned_for: null }; label = 'Remove from Today'; }
  if (next) act(label, () => saveTask(next));
});

view.addEventListener('change', (e) => {
  if (e.target.dataset.filter === 'tag') { state.filterTag = e.target.value; render(); }
  if (e.target.dataset.filter === 'project') { state.filterProject = e.target.value; render(); }
});

view.addEventListener('submit', (e) => {
  const form = e.target.closest('[data-form="quick"]');
  if (!form) return;
  e.preventDefault();
  const title = form.title.value.trim();
  if (!title) return;
  const inProject = form.dataset.project !== undefined;
  const inQuadrant = form.dataset.quadrant !== undefined;
  let task;
  if (inProject) task = newTask({ projects: form.dataset.project ? [form.dataset.project] : [], tags: state.filterTag ? [state.filterTag] : [] });
  else if (inQuadrant) task = setQuadrant(newTaskForContext(), form.dataset.quadrant);
  else task = newTaskForContext();
  task.title = title;
  if (form.due_date?.value) task.due_date = form.due_date.value;
  act('Add task', async () => {
    await saveTask(task);
    // Keep typing in the same box after adding.
    let sel = '[data-form="quick"]:not([data-project]):not([data-quadrant]) input[name=title]';
    if (inProject) sel = `[data-form="quick"][data-project="${CSS.escape(form.dataset.project)}"] input`;
    if (inQuadrant) sel = `[data-form="quick"][data-quadrant="${form.dataset.quadrant}"] input`;
    $(sel)?.focus();
  });
});

/* ---------- Drag and drop ----------
   Mouse: press and drag. Touch: press and hold a card for a moment, then drag
   (a quick swipe still scrolls). Kinds of drag:
   - theme:    cards between theme columns, and between the Themes board and its Backlog list
   - project:  cards between project columns and the Open list on the Backlog tab
   - quadrant: cards between P1-P4
   - column:   a project or theme column header, to reorder columns */
const drag = { pending: null, active: null, raf: 0, suppressClick: false };

function dropSelector(a) {
  if (a.kind === 'column') return `.kcol[data-col-id][data-col-type="${a.colType}"]`;
  return `[data-drop-kind="${a.kind}"]`;
}
const dropValue = (kind, el) => (kind === 'column' ? el.dataset.colId : el.dataset.dropValue);

function cancelPending() {
  if (drag.pending) clearTimeout(drag.pending.timer);
  drag.pending = null;
}

view.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || drag.active) return;
  const card = e.target.closest('.task[data-drag-kind], .kcol-head[data-drag-kind]');
  if (!card || e.target.closest('button, input, select, a')) return;
  const touch = e.pointerType !== 'mouse';
  drag.pending = {
    card, id: card.dataset.id, kind: card.dataset.dragKind, from: card.dataset.dragFrom,
    colType: card.dataset.colType, x: e.clientX, y: e.clientY, touch,
  };
  if (touch) drag.pending.timer = setTimeout(() => startDrag(drag.pending.x, drag.pending.y), 350);
});

function startDrag(x, y) {
  const p = drag.pending;
  if (!p) return;
  cancelPending();
  // Dragging a column header moves (and fades) the whole column.
  const source = p.kind === 'column' ? p.card.closest('.kcol') : p.card;
  const rect = source.getBoundingClientRect();
  const ghost = (p.kind === 'column' ? p.card : source).cloneNode(true);
  ghost.classList.add('drag-ghost');
  if (p.kind === 'column') ghost.classList.add('col-ghost');
  // Keep the floating copy column-sized, even for wide cards from a list.
  const width = Math.min(rect.width, 300);
  ghost.style.width = `${width}px`;
  document.body.appendChild(ghost);
  const dx = Math.min(x - rect.left, width - 20);
  drag.active = { ...p, source, ghost, dx, dy: y - rect.top, x, y, target: null };
  source.classList.add('dragging');
  document.body.classList.add('is-dragging');
  if (p.touch && navigator.vibrate) navigator.vibrate(15);
  moveDrag(x, y);
  drag.raf = requestAnimationFrame(autoScroll);
}

function moveDrag(x, y) {
  const a = drag.active;
  a.x = x;
  a.y = y;
  a.ghost.style.transform = `translate(${x - a.dx}px, ${y - a.dy}px) rotate(2deg)`;
  const under = document.elementFromPoint(x, y);
  const target = under?.closest(dropSelector(a)) || null;
  if (target !== a.target) {
    a.target?.classList.remove('drop-over');
    if (target && dropValue(a.kind, target) !== a.from) target.classList.add('drop-over');
    a.target = target;
  }
  // Columns, quadrants and the Themes backlog list have no "where it lands" line.
  if (a.kind === 'column' || a.kind === 'quadrant' || target?.hasAttribute('data-no-order')) {
    dropLine.remove();
    a.order = null;
  } else {
    placeDropLine(a, target, y);
  }
}

// A line showing where a card will land inside the column under the pointer.
const dropLine = Object.assign(document.createElement('div'), { className: 'drop-line' });
function placeDropLine(a, target, y) {
  const list = target?.querySelector('.list');
  if (!list) { dropLine.remove(); a.order = target ? { ids: [], index: 0, hasList: !!target.querySelector('.empty') } : null; return; }
  const cards = [...list.querySelectorAll(':scope > .task:not(.dragging)')];
  let index = cards.findIndex((c) => { const r = c.getBoundingClientRect(); return y < r.top + r.height / 2; });
  if (index < 0) index = cards.length;
  const ref = cards[index] || null;
  if (dropLine.parentNode !== list || dropLine.nextElementSibling !== ref) list.insertBefore(dropLine, ref);
  a.order = { ids: cards.map((c) => c.dataset.id), index, hasList: true };
}

// Save a column's new card order. Only cards whose position changed are saved.
async function applyOrder(ids, moved) {
  const updates = [];
  ids.forEach((id, i) => {
    const t = id === moved.id ? moved : state.tasks.find((x) => x.id === id);
    if (t && (t === moved || t.sort_order !== i)) updates.push({ ...t, sort_order: i });
  });
  for (const u of updates) noteTask(u.id);
  for (const u of updates) state.tasks[state.tasks.findIndex((x) => x.id === u.id)] = u;
  render();
  try {
    for (const u of updates) await store.saveTask(u);
  } catch (err) {
    console.error(err);
    toast(err.message || 'Could not save the new order');
    await reload();
    render();
  }
}

// Scroll the board sideways / the page up and down when dragging near an edge.
function autoScroll() {
  const a = drag.active;
  if (!a) return;
  const edge = 48;
  const speed = 14;
  const kanban = document.querySelector('.kanban');
  if (kanban) {
    const r = kanban.getBoundingClientRect();
    if (a.y > r.top && a.y < r.bottom) {
      if (a.x < r.left + edge) kanban.scrollLeft -= speed;
      else if (a.x > r.right - edge) kanban.scrollLeft += speed;
    }
  }
  if (a.y < edge + 60) window.scrollBy(0, -speed);
  else if (a.y > window.innerHeight - edge) window.scrollBy(0, speed);
  moveDrag(a.x, a.y);
  drag.raf = requestAnimationFrame(autoScroll);
}

function endDrag(drop) {
  const a = drag.active;
  if (!a) return;
  drag.active = null;
  cancelAnimationFrame(drag.raf);
  a.ghost.remove();
  a.source.classList.remove('dragging');
  a.target?.classList.remove('drop-over');
  dropLine.remove();
  document.body.classList.remove('is-dragging');
  // The browser fires a click after the drop; don't let it open the task.
  drag.suppressClick = true;
  setTimeout(() => { drag.suppressClick = false; }, 300);

  const to = a.target ? dropValue(a.kind, a.target) : undefined;
  if (!drop || to === undefined) return;
  if (a.kind === 'column') {
    if (to !== a.from) act(`Move ${a.colType}`, () => reorderGroup(a.colType, a.from, groups(a.colType).findIndex((g) => g.id === to)));
    return;
  }
  const task = state.tasks.find((t) => t.id === a.id);
  if (!task) return;
  if (a.kind === 'quadrant') {
    if (to !== a.from) act('Change quadrant', () => saveTask(setQuadrant(task, to)));
    return;
  }
  let next = task;
  if (to !== a.from) next = a.kind === 'theme' ? { ...task, theme_id: to || null } : reassignProject(task, a.from, to);
  if (a.order?.hasList) {
    // Dropped inside a column: put it exactly where the line showed.
    const ids = a.order.ids.filter((id) => id !== task.id);
    ids.splice(Math.min(a.order.index, ids.length), 0, task.id);
    act(to === a.from ? 'Reorder' : 'Move task', () => applyOrder(ids, next));
  } else if (to !== a.from) {
    act('Move task', () => saveTask(next));
  }
}

window.addEventListener('pointermove', (e) => {
  const p = drag.pending;
  if (p) {
    const dist = Math.hypot(e.clientX - p.x, e.clientY - p.y);
    if (p.touch) { if (dist > 10) cancelPending(); } // finger moved first: it's a scroll
    else if (dist > 6) startDrag(e.clientX, e.clientY);
    return;
  }
  if (drag.active) moveDrag(e.clientX, e.clientY);
});
window.addEventListener('pointerup', () => { cancelPending(); endDrag(true); });
window.addEventListener('pointercancel', () => { cancelPending(); endDrag(false); });
// While dragging on a phone, stop the page from scrolling under your finger.
document.addEventListener('touchmove', (e) => { if (drag.active) e.preventDefault(); }, { passive: false });
view.addEventListener('contextmenu', (e) => { if (drag.pending || drag.active) e.preventDefault(); });
view.addEventListener('click', (e) => {
  if (drag.suppressClick) { e.stopPropagation(); e.preventDefault(); drag.suppressClick = false; }
}, true);

$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-view]');
  if (b) { state.view = b.dataset.view; render(); }
});
$('#fab').addEventListener('click', () => openTask(newTaskForContext()));

// Undo: the top-bar button, the "Undo" in messages, and Ctrl+Z / Cmd+Z.
$('#undo').addEventListener('click', undo);
$('#toast').addEventListener('click', (e) => {
  if (e.target.closest('[data-undo]')) { $('#toast').hidden = true; undo(); }
});
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
    // Leave Ctrl+Z alone while typing in a box, or with a dialog open.
    if (e.target.closest('input, textarea, select, [contenteditable]') || document.querySelector('dialog[open]')) return;
    if ($('#main').hidden) return;
    e.preventDefault();
    undo();
  }
});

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
  state.projects = [];
  state.themes = [];
  undoStack.length = 0;
  updateUndoButton();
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
