// The prototype UI (index.html), ported to the data layer (src/data/contract.js).
// Reads come from S (the last BoardState); every write goes through act(() => dl.method(...)).
import {
  $, $$, esc, icon, HOUR, fmtDate, fmtShort, fmtDT, ago, dueInfo, workload, firstName, typeBadge, avatar,
  norm, SORTS, sortItems, COLORS, safeColor, folderKind, folderLabel, localDT, isoIn, toDate, daysUntil, initials,
  ASSET_KINDS, assetKind, assetType, assetKindLabel,
} from './lib/util.js';
import { KIND_LABELS, REVIEW_REASON_LABELS, OUTCOME_LABELS } from './data/contract.js';
import { enablePush, pushSupported } from './push.js';
import { createCalls } from './calls.js';
import { createChat } from './chat.js';
import { createMusic } from './music.js';
import { glidePill, stage, bindTips, watchBadges } from './motion.js';
import { openWidget, paintWidget, widgetAlert, widgetOpen, clearWidgetPin, widgetMode, onWidgetMode } from './widget.js';

let dl = null;
let calls = null;                   // calls + desktop widget (calls.js)
let chat = null;                    // team chat (chat.js)
let music = null;                   // team music spot (music.js)
let S = null;                       // BoardState
let bound = false;
let cur = null;                     // open project id
let curTab = 'files';
let filterTags = new Set();
let query = '';
let qSel = 0;
let drag = null;
let openLogs = new Set();
let openSubs = new Set();
let syncing = false;
let pendingRepaint = false;
let refreshTimer = null;
let assetsOpen = false;
let asQuery = '';
let asKind = '';
const VIEW_KEY = 'rendcon-assets-view-v1';
let asView = 'grid';
try { asView = localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid'; } catch (_) { asView = 'grid'; }
const VIEWS = ['board', 'kanban', 'gantt', 'wall'];
const VIEWS_KEY = 'rendcon-main-view-v1';
let view = 'board';
const MINE_KEY = 'rendcon-only-mine-v1';
// '1' = only my own column; a person id = only that column (for accounts without a column, e.g. the admin)
let onlyMine = '';
try { onlyMine = localStorage.getItem(MINE_KEY) || ''; if (onlyMine === '0') onlyMine = ''; } catch (_) { /* storage unavailable */ }
try { const v = localStorage.getItem(VIEWS_KEY); if (VIEWS.includes(v)) view = v; } catch (_) { view = 'board'; }
let ganttDone = false;
let enterNext = true;               // the next renderBoard plays the entrance (first load, view switch)
const SORT_KEY = 'rendcon-sort-v1';
const FOLD_KEY = 'rendcon-subfold-v1';
let openFolds = new Set();
try { openFolds = new Set(JSON.parse(localStorage.getItem(FOLD_KEY) || '[]')); } catch (_) { openFolds = new Set(); }
const saveFolds = () => { try { localStorage.setItem(FOLD_KEY, JSON.stringify([...openFolds])); } catch (_) { /* storage unavailable */ } };
let sortPrefs = {};
try { sortPrefs = JSON.parse(localStorage.getItem(SORT_KEY) || '{}') || {}; } catch (_) { sortPrefs = {}; }

const $board = () => $('#board');

/* ---------------- state helpers ---------------- */
function derive() {
  S.columns = S.users.filter((u) => u.hasColumn).map((u) => ({ id: u.id, userId: u.id }));
}
const me = () => S.me;
const isAdmin = () => !!S.me && S.me.role === 'admin';
const isLeader = () => !!S.me && !!S.me.leader;
/** the admin and the team leader can always change a locked column */
const canOverrideLock = () => isAdmin() || isLeader();
const colLocked = (id) => { const u = id ? S.users.find((x) => x.id === id) : null; return !!(u && u.locked); };
/** may the signed-in person change projects in this column? (null/'' = Unassigned, always open) */
const canEditCol = (id) => !colLocked(id || null) || canOverrideLock();
/** "Only my column": on, and the signed-in person has a column to show */
const myColId = () => (S.me && S.columns.some((c) => c.id === S.me.id) ? S.me.id : null);
/** the one column to show, or null for all */
const focusColId = () => {
  if (!onlyMine) return null;
  if (onlyMine === '1') return myColId();
  return S.columns.some((c) => c.id === onlyMine && colUser(c)) ? onlyMine : null;
};
const mineOnly = () => !!focusColId();
const userById = (id) => S.users.find((u) => u.id === id);
const colById = (id) => S.columns.find((c) => c.id === id);
const colUser = (c) => c && userById(c.userId);
const colName = (id) => { const u = colUser(colById(id)); return u ? u.name : 'Engineer'; };
const colOfUser = (uid) => S.columns.find((c) => c.userId === uid);
const proj = (id) => S.projects.find((p) => p.id === id);
const tagById = (id) => S.tags.find((t) => t.id === id);
const tenderById = (id) => (S.tenderTeam || []).find((t) => t.id === id);
const projType = (p) => { const t = tenderById(p.tender); return t ? t.type : (p.type || 'public'); };
const sortKey = (k) => sortPrefs[k] || 'due';
const tenderLabel = (p) => p.supervisor || firstName(((tenderById(p.tender) || {}).name || '').replace(/^Eng\.?\s*/i, ''));
const isSubmitted = (p) => p.tags.includes('sub');
const upcomingCount = () => S.projects.reduce((a, p) => a + p.notifications.length, 0) + S.reminders.length;

/* ---------------- write helper ---------------- */
/** Runs one data-layer write, then repaints. Errors become a toast. Returns {ok, value}. */
async function act(fn) {
  try {
    const value = await fn();
    await refresh(true);
    return { ok: true, value };
  } catch (err) {
    toast(esc(err && err.message ? err.message : 'Could not save the change. Check your connection and try again.'), 'x', 5000);
    await refresh(true).catch(() => {});
    return { ok: false, value: undefined };
  }
}

/* ---------------- toasts & notifications ---------------- */
function toast(html, ico = 'check', ms = 3200, undo = null) {
  const t = document.createElement('div');
  t.className = 'toast' + (undo ? ' has-undo' : '');
  if (undo) ms = Math.max(ms, 6000);
  t.innerHTML = `<span class="ti">${icon(ico)}</span><span>${html}</span>${undo ? `<button type="button" class="t-undo">Undo</button><i class="t-time" style="animation-duration:${ms}ms"></i>` : ''}`;
  $('#toasts').appendChild(t);
  const close = () => { if (t.classList.contains('out')) return; t.classList.add('out'); setTimeout(() => t.remove(), 300); };
  let timer = setTimeout(close, ms);
  if (undo) {
    // hovering holds the toast open, so there is time to reach Undo
    t.addEventListener('pointerenter', () => { clearTimeout(timer); t.classList.add('hold'); });
    t.addEventListener('pointerleave', () => { t.classList.remove('hold'); timer = setTimeout(close, 2500); });
    $('.t-undo', t).addEventListener('click', async () => {
      clearTimeout(timer);
      close();
      const r = await undo();
      if (!r || r.ok !== false) toast('Undone', 'left', 2200);
    }, { once: true });
  }
}
/** Remembers where a project is now, and returns an undo that puts it back (column, order, submitted, postponed). */
function snapshot(id) {
  const p = proj(id);
  if (!p) return null;
  const col = p.columnId || null, order = S.projects.filter((x) => (x.columnId || null) === col).sort((a, b2) => a.pos - b2.pos).map((x) => x.id);
  const sub = isSubmitted(p), pp = p.tags.includes('pp');
  return () => act(async () => {
    const now = proj(id);
    if (!now) return;
    if ((now.columnId || null) !== col) await dl.moveProject(id, col, order.filter((x) => x === id || proj(x)));
    if (isSubmitted(now) !== sub) await dl.toggleTag(id, 'sub', sub);
    if (now.tags.includes('pp') !== pp) await dl.toggleTag(id, 'pp', pp);
  });
}
function notify(title, body) {
  toast(`<b>${esc(title)}</b><br><span dir="auto">${esc(body)}</span>`, 'bell', 7000);
  try {
    if ('Notification' in window && Notification.permission === 'granted') {
      const n = new Notification(title, { body, tag: title + body });
      n.onclick = () => window.focus();
    }
  } catch (_) { /* notifications unavailable */ }
}

/* ---------------- repaint ---------------- */
const isEditing = (root) => {
  const a = document.activeElement;
  return !!(root && a && root.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
};
const openSheetEl = () => document.querySelector('.sheet.show');

function repaintOverlays() {
  if (cur && !proj(cur)) { closePage(); return; }
  if (cur) renderPage();
  if (assetsOpen) renderAssets();
  if ($('#mailSheet').classList.contains('show')) renderMailSheet();
  if ($('#remSheet').classList.contains('show')) renderRemSheet();
  if ($('#teamSheet').classList.contains('show')) renderTeamSheet();
}

/** Reloads S and repaints. Unforced (other people's changes) waits while a field is being typed in. */
/** Join requests are not pushed live, so admins re-check them now and then and get told when a new one arrives. */
let seenRequests = null;
function noteAccessRequests() {
  if (!isAdmin()) return;
  const ids = (S.accessRequests || []).map((r) => r.id);
  if (seenRequests) {
    const fresh = (S.accessRequests || []).filter((r) => !seenRequests.has(r.id));
    if (fresh.length) notify(fresh.length === 1 ? 'New request to join' : `${fresh.length} new requests to join`, `${fresh.map((r) => r.email).join(', ')} ${fresh.length === 1 ? 'is' : 'are'} waiting. Open the menu (four squares) > Team to let them in.`);
  }
  seenRequests = new Set(ids);
}
async function refresh(force = false) {
  S = await dl.loadBoard();
  derive();
  noteAccessRequests();
  renderBoard();
  if (calls) calls.sync();
  if (chat) chat.sync();
  if (!force && (isEditing($('#page')) || isEditing($('#assetsPage')) || isEditing(openSheetEl()))) { pendingRepaint = true; return; }
  pendingRepaint = false;
  repaintOverlays();
}
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  // Never redraw the board under a card that is being dragged; try again once the drag ends.
  refreshTimer = setTimeout(() => { if (drag) { scheduleRefresh(); return; } refresh(false).catch((e) => console.error(e)); }, 250);
}

/* ---------------- board ---------------- */
/* Submission-date ranges. "This week" = the next 7 days (same as the column's "due this week"), "Next week" = the 7 days after. */
const DUE_RANGES = [['overdue', 'Overdue'], ['today', 'Today'], ['week', 'This week'], ['next', 'Next week'], ['month', 'This month'], ['later', 'Later'], ['none', 'No date']];
function dueRange(k, now = new Date()) {
  const t0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()), add = (n) => { const d = new Date(t0); d.setDate(d.getDate() + n); return d; };
  if (k === 'week') return [t0, add(7)];
  if (k === 'next') return [add(8), add(14)];
  if (k === 'month') return [new Date(now.getFullYear(), now.getMonth(), 1), new Date(now.getFullYear(), now.getMonth() + 1, 0)];
  return null;
}
function dueMatch(p, k, now = new Date()) {
  if (k === 'none') return !p.due;
  if (!p.due) return false;
  const dd = daysUntil(p.due, now);
  if (k === 'overdue') return dd < 0 && !isSubmitted(p);
  if (k === 'today') return dd === 0;
  if (k === 'later') return toDate(p.due) > new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const r = dueRange(k, now), t = toDate(p.due);
  return t >= r[0] && t <= r[1];
}
const rangeHint = (k) => { const r = dueRange(k); return r ? `${fmtShort(r[0])} – ${fmtShort(r[1])}` : ''; };
const statusKey = (v) => String(v || '').trim().toLowerCase();
function statusOptions() {
  const seen = new Map();
  S.projects.forEach((p) => { const k = statusKey(p.status); if (k && !seen.has(k)) seen.set(k, { label: p.status.trim(), n: 0 }); if (k) seen.get(k).n++; });
  return [...seen.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 12);
}
/** Filters: AND across groups, OR inside a group (e.g. two engineers = either one). */
function matches(p) {
  if (mineOnly() && (p.columnId || null) !== focusColId()) return false;
  if (filterTags.size) {
    const groups = {};
    filterTags.forEach((t) => { const g = /^(type|tm|eng|due|st):/.test(t) ? t.split(':')[0] : 'tag:' + t; (groups[g] = groups[g] || []).push(t); });
    const hit = (t) => {
      if (t.startsWith('type:')) return projType(p) === t.slice(5);
      if (t.startsWith('tm:')) return p.tender === t.slice(3);
      if (t.startsWith('eng:')) return (p.columnId || 'un') === t.slice(4);
      if (t.startsWith('due:')) return dueMatch(p, t.slice(4));
      if (t.startsWith('st:')) return statusKey(p.status) === t.slice(3);
      return p.tags.includes(t);
    };
    if (!Object.values(groups).every((ts) => ts.some(hit))) return false;
  }
  if (query && !norm(p.title).includes(norm(query))) return false;
  return true;
}
const engFilters = () => [...filterTags].filter((t) => t.startsWith('eng:')).map((t) => t.slice(4));

function cardHTML(p) {
  const done = p.subtasks.filter((s) => s.done).length, tot = p.subtasks.length;
  const rem = p.notifications.length;
  const com = p.comments.filter((c) => !c.sys).length;
  const du = p.tags.includes('sub') && p.due ? { cls: 'done', rel: 'Submitted' } : dueInfo(p.due);
  const eng = colUser(colById(p.columnId));
  const tnd = tenderById(p.tender);
  const tl = tenderLabel(p);
  const ml = p.mailLog || [];
  const unread = ml.filter((e) => e.at > (p.mailSeen || 0)).length;
  const open = openLogs.has(p.id);
  const last = (p.dueHistory || [])[0];
  const fresh = p.updatedAt && Date.now() - p.updatedAt < 24 * HOUR;
  const footer = tot || p.links.length || com || p.folder || rem || eng;
  return `<article class="card ${du.cls === 'late' ? 'is-late' : ''}" data-id="${esc(p.id)}" tabindex="0" aria-label="${esc(p.title)}">
    <div class="c-top">${typeBadge(projType(p))}${tl ? `<span class="c-tender" dir="auto" title="Study supervisor (المشرف على الدراسة)${tnd ? ' · ' + esc(tnd.name) : ''}">${esc(tl)}</span>` : ''}
      ${ml.length ? `<button class="c-upd-btn ${unread ? 'new' : ''} ${open ? 'open' : ''}" data-nodrag data-log="${esc(p.id)}" aria-expanded="${open}" title="Updates from email · last change ${p.updatedAt ? fmtDT(p.updatedAt) : ''}">${unread ? `<i></i><b>${unread} new</b>` : icon('mail') + ml.length} · ${ago(p.updatedAt)}${icon('chev', 'chev')}</button>`
      : `<span class="c-upd ${fresh ? 'fresh' : ''}" title="Last updated ${p.updatedAt ? fmtDT(p.updatedAt) : ''}${p.updatedBy ? ' by ' + esc(p.updatedBy) : ''}"><i></i>Updated ${ago(p.updatedAt)}</span>`}</div>
    ${ml.length ? `<div class="c-log ${open ? 'open' : ''}" data-logbox="${esc(p.id)}"><div><div class="c-log-in"><div class="c-log-h">${icon('mail')}Updates from email</div>${ml.slice(0, 6).map((e) => {
      const [label, cls] = KIND_LABELS[e.kind] || ['Update', 'k-upd'];
      return `<div class="c-log-it"><div class="r"><span class="dir">${e.direction === 'sent' ? '↑' : '↓'}</span><span class="k ${cls}">${esc(label)}</span>${e.at > (p.mailSeen || 0) ? '<span class="nw">new</span>' : ''}<time title="${fmtDT(e.at)}">${ago(e.at)}</time></div><p>${esc(e.summary)}${e.links ? ` <span class="ln">${icon('link')}${e.links}</span>` : ''}</p><small dir="rtl" title="${esc(e.subject)}">${esc(e.subject)}</small>${e.webLink ? ` <a href="${esc(e.webLink)}" target="_blank" rel="noopener" data-nodrag>Open email</a>` : ''}</div>`;
    }).join('')}${ml.length > 6 ? `<div class="c-log-more">+ ${ml.length - 6} older in the project</div>` : ''}</div></div></div>` : ''}
    <h3 dir="auto">${esc(p.title)}</h3>
    ${p.client ? `<div class="c-client" dir="auto">${esc(p.client)}</div>` : ''}
    <div class="c-due ${du.cls}" title="Submission date">
      ${icon('cal')}<b>${p.due ? fmtDate(p.due) : 'No submission date'}</b>
      ${p.due ? `<span class="c-rel">${du.rel}</span>` : ''}
      ${last && Date.now() - last.at < 7 * 24 * HOUR ? `<span class="c-due-src ${last.by === 'email' ? 'em' : ''}" title="${last.by === 'email' ? 'Date updated from email' : 'Date changed by ' + esc(last.by)} · ${ago(last.at)}${last.from ? ' (was ' + fmtDate(last.from) + ')' : ''}">${icon(last.by === 'email' ? 'mail' : 'user')}</span>` : ''}
      <button class="c-due-edit c-sub-btn ${isSubmitted(p) ? 'on' : ''}" data-nodrag data-submit="${esc(p.id)}" aria-label="${isSubmitted(p) ? 'Move back to active' : 'Mark as submitted'}" title="${isSubmitted(p) ? 'Submitted · click to move back to active' : 'Mark as submitted'}">${icon('check')}</button>
      <button class="c-due-edit" data-nodrag data-due="${esc(p.id)}" aria-label="Change submission date" title="Change submission date">${icon('edit')}</button>
      <input type="date" class="due-in" data-duein="${esc(p.id)}" value="${p.due || ''}" tabindex="-1" aria-hidden="true">
    </div>
    ${p.status ? `<div class="c-status" dir="auto">${esc(p.status)}</div>` : ''}
    ${p.tags.length ? `<div class="card-tags">${p.tags.map((id) => { const t = tagById(id); return t ? `<span class="tag"><i class="tdot" style="background:${safeColor(t.color)}"></i>${esc(t.name)}</span>` : ''; }).join('')}</div>` : ''}
    ${footer ? `<div class="c-foot">
      ${tot ? `<span class="c-tasks" title="${done} of ${tot} sub-tasks done"><span class="c-bar"><i style="width:${done / tot * 100}%"></i></span>${done}/${tot}</span>` : ''}
      ${p.links.length ? `<span title="Links">${icon('link')}${p.links.length}</span>` : ''}
      ${com ? `<span title="Comments">${icon('msg')}${com}</span>` : ''}
      ${p.folder ? `<span title="Project folder">${icon('folder')}</span>` : ''}
      ${rem ? `<span class="bell" title="Reminders set">${icon('bell')}${rem}</span>` : ''}
      <span class="grow"></span>
      ${eng ? `<span class="c-eng" title="Planning engineer: ${esc(eng.name)}">${avatar(eng, 'sm')}<span>${esc(eng.name.replace(/^Eng\.\s*/, '').split(' ')[0])}</span></span>` : ''}
    </div>` : ''}
  </article>`;
}

function colHTML(col, unassigned) {
  const sk = col ? col.id : 'un', skey = sortKey(sk);
  const all = sortItems(S.projects.filter((p) => (p.columnId || null) === (col ? col.id : null)), skey);
  const items = all.filter((p) => !isSubmitted(p));
  const shown = items.filter(matches);
  const subs = all.filter(isSubmitted).sort((a, b2) => (b2.due || '').localeCompare(a.due || ''));
  const subShown = subs.filter(matches);
  const filtering = !!(query || filterTags.size);
  const foldOpen = openFolds.has(sk) || (filtering && subShown.length > 0);
  const u = colUser(col);
  const canEdit = !unassigned && (isAdmin() || u.id === S.me.id);
  const locked = !unassigned && !!u.locked, mine = !unassigned && u.id === S.me.id, writable = canEditCol(col ? col.id : null);
  const lockTip = locked
    ? (mine ? 'Your column is locked. Click to unlock it.' : canOverrideLock() ? `${u.name}'s column is locked. You can still change it.` : `${u.name}'s column is locked. Only the admin or the team leader can change it.`)
    : 'Lock my column with a password';
  const ownerTip = `Only ${u ? u.name : ''} can lock this column, signed in as ${u ? u.email || 'their own account' : ''}. You can always edit it.`;
  const lockBtn = unassigned ? '' : !(locked || mine) ? (canOverrideLock() ? `<button class="btn ghost icon sm lock-btn hint" data-lockinfo="${esc(u.id)}" data-nodrag title="${esc(ownerTip)}" aria-label="${esc(ownerTip)}">${icon('unlock')}</button>` : '')
    : `<button class="btn ghost icon sm lock-btn ${locked ? 'on' : ''}" data-lock="${esc(u.id)}" data-nodrag title="${esc(lockTip)}" aria-label="${esc(lockTip)}">${icon(locked ? 'lock' : 'unlock')}</button>`;
  return `<section class="col ${unassigned ? 'unassigned' : ''} ${locked ? 'locked' : ''} ${writable ? '' : 'ro'}" data-col="${esc(col ? col.id : '')}">
    <div class="col-head">
      ${unassigned ? `<div class="col-who"><div class="avatar">${icon('mail')}</div><div class="col-title"><span>Unassigned projects</span><small>New jobs land here${workload(items)}</small></div></div>`
        : `<${canEdit ? 'button' : 'div'} class="col-who" ${canEdit ? `data-profile="${esc(u.id)}" title="Edit ${esc(u.name)}'s profile"` : ''}>${avatar(u)}<div class="col-title"><span dir="auto">${esc(u.name)}${u.leader ? `<i class="lead-crown" title="Team leader">${icon('crown')}</i>` : ''}</span><small>${items.length} project${items.length === 1 ? '' : 's'}${workload(items)}${canEdit ? `<span class="edit-hint">${icon('edit')}</span>` : ''}</small></div></${canEdit ? 'button' : 'div'}>`}
      ${lockBtn}
      <span class="col-count" data-count="${shown.length}">${shown.length}</span>
      ${unassigned || !isAdmin() ? '' : `<button class="btn ghost icon sm" data-colmenu="${esc(col.id)}" aria-label="Column options">${icon('dots')}</button>`}
    </div>
    <div class="col-sort"><button class="sort-btn" data-sort="${esc(sk)}" title="Sort this column">${icon('sort')}<span>${SORTS[skey][1]}</span>${icon('chev', 'chev')}</button></div>
    <div class="col-list" data-list="${esc(col ? col.id : '')}">${shown.map(cardHTML).join('') || `<div class="empty-col">${unassigned ? 'No unassigned projects' : writable ? 'Drag a project here to assign it' : 'Locked column'}</div>`}</div>
    ${subs.length ? `<div class="sub-fold ${foldOpen ? 'open' : ''}">
      <button class="sub-fold-h" data-fold="${esc(sk)}" aria-expanded="${foldOpen}">${icon('check', 'ok')}<span>Submitted</span><span class="col-count">${filtering ? `${subShown.length}/${subs.length}` : subs.length}</span><span class="grow"></span>${icon('chev', 'chev')}</button>
      <div class="collapse ${foldOpen ? '' : 'closed'}"><div><div class="sub-fold-list">${subShown.map(cardHTML).join('') || '<div class="empty-col">No submitted projects match</div>'}</div></div></div>
    </div>` : ''}
    <div class="col-foot">${writable ? `<button class="btn sm add-card" data-add="${esc(col ? col.id : '')}">${icon('plus')}Add project</button>` : `<span class="lock-note">${icon('lock')}Locked: view only</span>`}</div>
  </section>`;
}

function renderBoard() {
  const b = $board();
  b.className = 'board v-' + view;
  b.setAttribute('aria-label', { board: 'Tender board', kanban: 'Kanban', gantt: 'Gantt chart', wall: 'Whiteboard' }[view]);
  $$('#views [data-view]').forEach((t) => t.setAttribute('aria-pressed', String(t.dataset.view === view)));
  if (view !== 'board') {
    const st = b.scrollTop, sl = b.scrollLeft, g = $('.gantt', b), gl = g ? g.scrollLeft : null, gt = g ? g.scrollTop : 0;
    b.innerHTML = view === 'kanban' ? kanbanHTML() : view === 'gantt' ? ganttHTML() : wallHTML();
    b.scrollTop = st; b.scrollLeft = sl;
    const g2 = $('.gantt', b);
    if (g2) { if (gl === null) scrollGanttToToday(g2); else { g2.scrollLeft = gl; g2.scrollTop = gt; } }
    renderFilters();
    renderHeader();
    paintWidget(widgetModel());
    settle(b);
    return;
  }
  const sl = b.scrollLeft;
  const cols = S.columns.filter((c) => colUser(c)).sort((a, b2) => S.users.indexOf(colUser(a)) - S.users.indexOf(colUser(b2)));
  const ef = engFilters(), mo = mineOnly(), showCol = (id) => (mo ? id === focusColId() : !ef.length || ef.includes(id));
  b.innerHTML = (showCol('un') ? colHTML(null, true) : '') + cols.filter((c) => showCol(c.id)).map((c) => colHTML(c, false)).join('') + (isAdmin() && !ef.length && !mo ? `<button class="add-col" id="addCol">${icon('plus')}Add engineer</button>` : '');
  b.scrollLeft = sl;
  renderFilters();
  renderHeader();
  paintWidget(widgetModel());
  settle(b);
}
/** After a repaint: play the entrance once (first load, view switch), and keep the tab pill under the active view. */
function settle(b) {
  stage(b, enterNext);
  enterNext = false;
  glidePill($('#views'));
}

function filterLabel(id) {
  if (id.startsWith('type:')) return { txt: id === 'type:public' ? 'Public' : 'Private', dot: '' };
  if (id.startsWith('tm:')) { const t = tenderById(id.slice(3)); return { txt: t ? firstName(t.name.replace(/^Eng\.?\s*/i, '')) : 'Removed member', dot: '' }; }
  if (id.startsWith('eng:')) return { txt: id === 'eng:un' ? 'Unassigned' : firstName(colName(id.slice(4)).replace(/^Eng\.?\s*/i, '')), dot: '' };
  if (id.startsWith('due:')) return { txt: 'Due: ' + ((DUE_RANGES.find((r) => r[0] === id.slice(4)) || [])[1] || ''), dot: '' };
  if (id.startsWith('st:')) { const o = statusOptions().find((x) => x[0] === id.slice(3)); return { txt: o ? o[1].label : id.slice(3), dot: '' }; }
  const t = tagById(id);
  return { txt: t ? t.name : id, dot: t ? t.color : '' };
}
function renderFilters() {
  const act_ = [...filterTags].filter((id) => (!id.startsWith('tm:') || tenderById(id.slice(3))) && (!id.startsWith('eng:') || id === 'eng:un' || colById(id.slice(4))));
  $('#qChips').innerHTML = act_.map((id) => { const l = filterLabel(id); return `<span class="qchip">${l.dot ? `<i class="tdot" style="background:${safeColor(l.dot)}"></i>` : ''}${esc(l.txt)}<button type="button" data-unfilter="${esc(id)}" aria-label="Remove filter ${esc(l.txt)}">${icon('x')}</button></span>`; }).join('');
  $('#fCount').hidden = !act_.length;
  $('#fCount').textContent = act_.length;
  $('#q').placeholder = act_.length ? 'Search within filters…' : 'Search project names…';
  const opt = (id, html) => `<button type="button" class="fopt ${filterTags.has(id) ? 'on' : ''}" data-filter="${esc(id)}">${html}</button>`;
  const engCols = S.columns.filter((c) => colUser(c)).sort((a, b2) => S.users.indexOf(colUser(a)) - S.users.indexOf(colUser(b2)));
  $('#fPanel').innerHTML = `
    <div class="fgrp"><span>Submission date</span><div>${DUE_RANGES.map(([k, l]) => opt('due:' + k, `${esc(l)}${rangeHint(k) ? `<small class="fhint">${esc(rangeHint(k))}</small>` : ''}`)).join('')}</div></div>
    <div class="fgrp"><span>Engineer</span><div>${opt('eng:un', 'Unassigned')}${engCols.map((c) => { const u = colUser(c); return opt('eng:' + c.id, `${avatar(u, 'xs')}<bdi>${esc(firstName(u.name.replace(/^Eng\.?\s*/i, '')))}</bdi>`); }).join('')}</div></div>
    <div class="fgrp"><span>Status</span><div>${statusOptions().map(([k, o]) => opt('st:' + k, `<bdi>${esc(o.label)}</bdi><small class="fhint">${o.n}</small>`)).join('') || '<em class="fnone">No statuses written yet</em>'}</div></div>
    <div class="fgrp"><span>Tender type</span><div>${opt('type:public', 'Public')}${opt('type:private', 'Private')}</div></div>
    <div class="fgrp"><span>Tender team</span><div>${(S.tenderTeam || []).map((t) => opt('tm:' + t.id, `<em class="tt ${t.type}">${t.type === 'private' ? 'Pr' : 'Pu'}</em><bdi>${esc(firstName(t.name.replace(/^Eng\.?\s*/i, '')))}</bdi>`)).join('')}</div></div>
    <div class="fgrp"><span>Tags</span><div>${S.tags.map((t) => opt(t.id, `<i class="tdot" style="background:${safeColor(t.color)}"></i>${esc(t.name)}`)).join('')}</div></div>
    <div class="ffoot"><button type="button" class="btn sm ghost" id="fClear" ${act_.length ? '' : 'disabled'}>Clear all</button><button type="button" class="btn sm dark" id="fDone">Done</button></div>`;
}

function renderHeader() {
  if (!S) return;
  $('#driveBtn').classList.toggle('on', !!S.folders.root);
  $('#driveSub').textContent = S.folders.root ? 'Linked' : 'Not set';
  $('#mailBtn').classList.toggle('on', !!S.mail.address);
  const rv = (S.mail.reviews || []).length;
  $('#mailSub').textContent = rv ? `${rv} email${rv === 1 ? '' : 's'} need review` : (S.mail.address || 'Not set up');
  const ar = isAdmin() ? (S.accessRequests || []).length : 0;
  $('#moreDot').hidden = !rv && !ar;
  const ts = $('#teamBtn small');
  if (ts) ts.innerHTML = ar ? `<b class="ar-wait">${ar} waiting to join</b>` : 'People and access';
  const uc = upcomingCount();
  $('#remCount').textContent = uc;
  $('#remCount').toggleAttribute('data-zero', !uc);
  $('#remBtn').setAttribute('aria-label', `Reminders (${uc})`);
  $('#teamBtn').hidden = !isAdmin();
  const mb = $('#mineBtn');
  if (mb) {
    const fc = focusColId(), own = !!myColId();
    mb.hidden = !S.me || !S.columns.some((c) => colUser(c));
    mb.setAttribute('aria-pressed', String(!!fc));
    mb.classList.toggle('on', !!fc);
    $('span', mb).textContent = own ? 'Only mine' : fc ? `Only ${firstName(shortName(colName(fc)))}` : 'One column';
    mb.title = own ? 'Hide the other columns and show only yours (only on this browser)' : 'Show one engineer\'s column only (only on this browser)';
  }
  $('#meBtn').innerHTML = avatar(S.me);
  if (calls) $('#pinBar').innerHTML = calls.pinBarHTML();
  $('#resetBtn').hidden = S.mode !== 'mock';
  const vb = $('#viewBanner');
  if (S.mode === 'mock') {
    vb.hidden = false;
    vb.className = 'view-banner demo';
    vb.textContent = 'Demo mode: no server connected. Changes are saved only in this browser.';
  } else vb.hidden = true;
  updateSyncMeta();
}
function updateSyncMeta() {
  const el = $('#syncMeta');
  if (!S || !S.mail.hourly) { el.textContent = S && S.mail.address ? 'auto-sync off' : ''; return; }
  if (!S.mail.lastSync) { el.textContent = 'not synced yet'; return; }
  const next = Math.max(0, S.mail.lastSync + HOUR - Date.now());
  const agoMin = Math.max(0, Math.round((Date.now() - S.mail.lastSync) / 60000));
  el.textContent = `synced ${agoMin}m ago · next in ${Math.ceil(next / 60000)}m`;
}

/* ---------------- views: Board / Kanban / Gantt / Whiteboard ---------------- */
const engineerCols = () => S.columns.filter((c) => colUser(c)).sort((a, b2) => S.users.indexOf(colUser(a)) - S.users.indexOf(colUser(b2)));
const shortName = (n) => String(n || '').replace(/^Eng\.?\s*/i, '');
const byDue = (a, b2) => (a.due || '9999').localeCompare(b2.due || '9999');
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const dayDiff = (a, b2) => Math.round((b2 - a) / 864e5);
const filteringNow = () => !!(query || filterTags.size);

function setView(v) {
  if (!VIEWS.includes(v) || v === view) return;
  view = v;
  enterNext = true;
  try { localStorage.setItem(VIEWS_KEY, v); } catch (_) { /* storage unavailable */ }
  $board().scrollTop = 0;
  $board().scrollLeft = 0;
  renderBoard();
}

/* ---- Kanban: one column per stage ---- */
const KSTAGES = [
  ['todo', 'To assign', 'No engineer yet', '#111111'],
  ['study', 'In study', 'More than a week left', '#2F7D7A'],
  ['soon', 'Due in 7 days', 'Including overdue', '#EE6A1F'],
  ['pp', 'Postponed', 'Tagged Postponed', '#8A8A85'],
  ['sub', 'Submitted', 'Newest first', '#2E7D4F'],
];
function kStage(p) {
  if (isSubmitted(p)) return 'sub';
  if (p.tags.includes('pp')) return 'pp';
  if (!p.columnId) return 'todo';
  if (p.due && daysUntil(p.due) <= 7) return 'soon';
  return 'study';
}
function kcardHTML(p) {
  const du = isSubmitted(p) ? { cls: '', rel: 'Submitted' } : dueInfo(p.due);
  const eng = colUser(colById(p.columnId));
  return `<button type="button" class="kcard" draggable="${canEditCol(p.columnId) ? 'true' : 'false'}" data-open="${esc(p.id)}" data-kid="${esc(p.id)}">
    <b dir="auto">${esc(p.title)}</b>
    <span class="kmeta">${icon('cal')}<span class="${du.cls}">${p.due ? esc(fmtShort(p.due)) : 'No date'}</span>${p.due && !isSubmitted(p) ? `<span class="${du.cls}">· ${esc(du.rel)}</span>` : ''}<span class="grow"></span>${eng ? avatar(eng, 'xs') : ''}</span>
  </button>`;
}
function kanbanHTML() {
  const groups = Object.fromEntries(KSTAGES.map(([k]) => [k, []]));
  S.projects.filter(matches).forEach((p) => groups[kStage(p)].push(p));
  groups.sub.sort((a, b2) => (b2.due || '').localeCompare(a.due || ''));
  ['todo', 'study', 'soon', 'pp'].forEach((k) => groups[k].sort(byDue));
  return KSTAGES.map(([k, label, hint, color]) => {
    const all = groups[k], shown = k === 'sub' ? all.slice(0, 30) : all;
    return `<section class="kcol" data-stage="${k}">
      <div class="kcol-h"><i style="background:${color}"></i><div>${esc(label)}<small>${esc(hint)}</small></div><span class="col-count" data-count="${all.length}">${all.length}</span></div>
      <div class="klist">${shown.map(kcardHTML).join('') || '<div class="kempty">Nothing here</div>'}${all.length > shown.length ? `<div class="kempty">+ ${all.length - shown.length} older</div>` : ''}</div>
    </section>`;
  }).join('');
}
async function kanbanDrop(id, stage, x, y) {
  const lp = proj(id);
  if (lp && !canEditCol(lp.columnId)) { toast(`${esc(colName(lp.columnId))}'s column is locked. Only the admin or the team leader can change it.`, 'lock', 4500); return; }
  const p = proj(id);
  if (!p) return;
  const from = kStage(p);
  if (from === stage) return;
  const hasSub = isSubmitted(p), hasPp = p.tags.includes('pp');
  const clear = async () => { if (hasSub) await dl.toggleTag(id, 'sub', false); if (hasPp) await dl.toggleTag(id, 'pp', false); };
  const t = `<b dir="auto">${esc(p.title)}</b>`;
  const undo = snapshot(id);
  if (stage === 'sub') { const r = await act(async () => { if (hasPp) await dl.toggleTag(id, 'pp', false); await dl.toggleTag(id, 'sub', true); }); if (r.ok) toast(`${t} marked as submitted`, 'check', 0, undo); return; }
  if (stage === 'pp') { const r = await act(async () => { if (hasSub) await dl.toggleTag(id, 'sub', false); await dl.toggleTag(id, 'pp', true); }); if (r.ok) toast(`${t} postponed`, 'clock', 0, undo); return; }
  if (stage === 'todo') { const r = await act(async () => { await clear(); await dl.moveProject(id, null, [...columnIdsExcept(null, id), id]); }); if (r.ok) toast(`${t} moved to <b>To assign</b>`, 'user', 0, undo); return; }
  // In study / Due in 7 days: back to active. The stage after that follows the submission date.
  const finish = (r) => { if (!r.ok) return; const now = proj(id); if (now && kStage(now) !== stage) toast(`${t} is active again. Its column follows the submission date.`, 'cal', 6500, undo); else toast(`${t} is active again`, 'left', 0, undo); };
  if (p.columnId) { finish(await act(clear)); return; }
  const cols = engineerCols();
  if (!cols.length) { toast('Add an engineer first, then assign the project', 'user', 4500); return; }
  menu(x, y, cols.map((c) => [esc(colUser(c).name), 'user', async () => {
    const r = await act(async () => { await clear(); await dl.moveProject(id, c.id, [...columnIdsExcept(c.id, id), id]); });
    if (r.ok) toast(`${t} assigned to <b>${esc(colUser(c).name)}</b>`, 'user', 0, undo);
  }]));
  $('#menu').insertAdjacentHTML('afterbegin', '<div class="menu-h" style="padding:6px 10px 4px;font-size:12px;color:var(--muted)">Who is studying it?</div>');
}

/* ---- Gantt: received → submission date, grouped by engineer ---- */
function ganttHTML() {
  const t0 = new Date(); t0.setHours(0, 0, 0, 0);
  const items = S.projects.filter(matches).filter((p) => ganttDone || !isSubmitted(p));
  const dated = items.filter((p) => p.due);
  let start = addDays(t0, -14), end = addDays(t0, 45);
  dated.forEach((p) => {
    const d = toDate(p.due), r = p.received ? toDate(p.received) : null;
    if (r && r < d && r < start) start = r;
    if (d < start) start = d;
    if (d > end) end = d;
  });
  if (start < addDays(t0, -120)) start = addDays(t0, -120);
  if (end > addDays(t0, 365)) end = addDays(t0, 365);
  start = addDays(start, -start.getDay());          // a Sunday, so Fri/Sat (the weekend) fall on fixed columns
  end = addDays(end, 7);
  const N = dayDiff(start, end), ti = dayDiff(start, t0);
  const months = [];
  for (let i = 0; i < N; i++) {
    const d = addDays(start, i);
    if (!months.length || d.getDate() === 1) months.push({ label: d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }), n: 0 });
    months[months.length - 1].n++;
  }
  const days = Array.from({ length: N }, (_, i) => { const d = addDays(start, i); return `<span class="${d.getDay() >= 5 ? 'we' : ''} ${i === ti ? 'td' : ''}">${d.getDate()}</span>`; }).join('');
  const W = (n) => `calc(var(--day) * ${n})`;
  const track = `width:${W(N)};background:repeating-linear-gradient(90deg,transparent 0 ${W(5)},var(--surface-2) ${W(5)} ${W(7)})`;
  const bar = (p, color) => {
    const d = toDate(p.due), r0 = p.received ? toDate(p.received) : null;
    const nostart = !r0 || r0 >= d;
    let s = nostart ? addDays(d, -10) : r0;
    if (s < start) s = start;
    const e = d > end ? end : d;
    const left = dayDiff(start, s), width = Math.max(1, dayDiff(s, e) + 1);
    const late = !isSubmitted(p) && daysUntil(p.due) < 0;
    const tip = `${p.title} · ${r0 && !nostart ? fmtDate(p.received) + ' → ' : ''}submission ${fmtDate(p.due)}`;
    const rel = isSubmitted(p) ? 'Submitted' : dueInfo(p.due).rel;
    const tipHTML = `<b dir="auto">${esc(p.title)}</b><span>${r0 && !nostart ? esc(fmtShort(p.received)) + ' → ' : 'Submission '}${esc(fmtShort(p.due))}${rel ? ' · ' + esc(rel) : ''}</span>`;
    return `<button type="button" class="g-bar ${late ? 'late' : ''} ${isSubmitted(p) ? 'done' : ''} ${nostart ? 'nostart' : ''}" data-open="${esc(p.id)}" aria-label="${esc(tip)}" data-tip="${esc(tipHTML)}" style="left:${W(left)};width:${W(width)};background:${safeColor(color)}"><span dir="auto">${esc(fmtShort(p.due))}</span></button>`;
  };
  const row = (p, color) => `<div class="g-row"><button type="button" class="g-lab" data-open="${esc(p.id)}"><span dir="auto" title="${esc(p.title)}">${esc(p.title)}</span><small>${p.due ? esc(fmtShort(p.due)) : '—'}</small></button><div class="g-track" style="${track}">${p.due ? bar(p, color) : ''}</div></div>`;
  const groups = [{ label: 'Unassigned', color: '#5B5B57', items: dated.filter((p) => !p.columnId) }]
    .concat(engineerCols().map((c) => { const u = colUser(c); return { label: u.name, user: u, color: u.color, items: dated.filter((p) => p.columnId === c.id) }; }));
  const undated = items.filter((p) => !p.due);
  if (undated.length) groups.push({ label: 'No submission date', color: '#5B5B57', items: undated });
  const body = groups.filter((g) => g.items.length).map((g) => `<div class="g-grp"><div class="g-grp-h">${g.user ? avatar(g.user, 'xs') : ''}<span dir="auto">${esc(g.label)}</span><small>${g.items.length}</small></div></div>${g.items.sort(byDue).map((p) => row(p, g.color)).join('')}`).join('');
  return `<div class="vnote"><span class="g-legend"><i style="background:var(--ink-2)"></i>Received → submission date</span><span class="g-legend"><i style="background:var(--danger)"></i>Overdue</span><span class="g-legend"><i style="background:var(--accent)"></i>Today</span><span class="grow"></span><label><input type="checkbox" id="gDone" ${ganttDone ? 'checked' : ''}>Show submitted</label></div>
  <div class="gantt">${body ? `<div class="g-grid">
    <div class="g-head"><div class="g-corner">Project</div><div class="g-scale"><div class="g-months">${months.map((m) => `<span style="width:${W(m.n)}">${esc(m.label)}</span>`).join('')}</div><div class="g-days">${days}</div></div></div>
    ${body}
    <div class="g-today" style="left:calc(var(--lab) + ${W(ti)} + var(--day) / 2 - 1px)"></div>
  </div>` : `<div class="vempty">${filteringNow() ? 'No projects match the filters' : 'No active projects'}</div>`}</div>`;
}
function scrollGanttToToday(g) {
  const td = $('.g-today', g);
  if (!td) return;
  const lab = $('.g-corner', g).offsetWidth, day = $('.g-days span', g).offsetWidth;
  g.scrollLeft = Math.max(0, td.offsetLeft - lab - day * 7);
}

/* ---- Whiteboard: one column per engineer, written by hand ---- */
let wallFonts = false;
function ensureWallFonts() {
  if (wallFonts) return;
  wallFonts = true;
  const l = document.createElement('link');
  l.rel = 'stylesheet';
  l.href = 'https://fonts.googleapis.com/css2?family=Caveat:wght@500;700&family=Permanent+Marker&family=Aref+Ruqaa:wght@400;700&display=swap';
  document.head.appendChild(l);
}
const MARKERS = ['#1F3B8C', '#B42318', '#1E6B45', '#1C2433', '#6B2FA0'];
const wallDate = (d) => { const x = toDate(d); return `${x.getDate()}/${x.getMonth() + 1}`; };
function wallItem(p) {
  if (isSubmitted(p)) return `<button type="button" class="witem done" data-open="${esc(p.id)}"><span class="wt" dir="auto">${esc(p.title)}</span><span class="wd">✓ ${p.due ? wallDate(p.due) : ''}</span></button>`;
  let cls = '', extra = '';
  if (p.due) {
    const dd = daysUntil(p.due);
    if (dd < 0) { cls = 'late'; extra = '<span class="wbox">late!</span>'; }
    else if (dd === 0) { cls = 'late'; extra = '<span class="wbox">today!</span>'; }
    else if (dd <= 7) cls = 'soon';
  }
  return `<button type="button" class="witem" data-open="${esc(p.id)}"><span class="wt" dir="auto">${esc(p.title)}</span><span class="wd ${cls}">${p.due ? '→ ' + wallDate(p.due) : '→ no date yet'}${extra}</span></button>`;
}
function wallHTML() {
  ensureWallFonts();
  const cols = engineerCols().filter((c) => !mineOnly() || c.id === focusColId()).map((c) => ({ name: shortName(colUser(c).name), id: c.id, locked: !!colUser(c).locked }));
  const un = S.projects.filter((p) => !p.columnId && !isSubmitted(p) && matches(p));
  if (un.length) cols.push({ name: 'Not assigned', id: null });
  const colsHTML = cols.map((c, i) => {
    const mine = S.projects.filter((p) => (p.columnId || null) === c.id && matches(p));
    const act_ = mine.filter((p) => !isSubmitted(p)).sort(byDue);
    const done = mine.filter(isSubmitted).sort((a, b2) => (b2.due || '').localeCompare(a.due || '')).slice(0, 3);
    return `<div class="wcol" style="--wc:${MARKERS[i % MARKERS.length]}"><h3 class="wname" dir="auto">${esc(c.name)}${c.locked ? `<span class="wlock" title="Locked column">${icon('lock')}</span>` : ''}</h3><div class="wname-u"></div>
      ${act_.map(wallItem).join('') || '<div class="wempty">nothing on ✌</div>'}${done.map(wallItem).join('')}</div>`;
  }).join('');
  const t = new Date();
  return `<div class="wall" aria-label="Whiteboard">
    <span class="wmag" style="top:12px;left:18px;background:#EE6A1F"></span><span class="wmag" style="top:12px;right:18px;background:#2F7D7A"></span>
    <div class="wall-title">Tenders <small>${esc(t.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }))}</small></div>
    ${cols.length ? `<div class="wall-cols">${colsHTML}</div>` : '<div class="wempty">Add engineers to fill the board</div>'}
    <div class="wpen"><i style="background:#1F3B8C"></i><i style="background:#B42318"></i><i style="background:#1C2433"></i></div>
  </div>`;
}

/* ---------------- floating widget ---------------- */
const widgetRel = (d) => {
  if (!d) return { rel: '', cls: '' };
  const n = daysUntil(d);
  if (n < 0) return { rel: `${-n}d late`, cls: 'late' };
  if (n === 0) return { rel: 'Today', cls: 'late' };
  if (n === 1) return { rel: 'Tomorrow', cls: 'soon' };
  return { rel: `in ${n}d`, cls: n <= 7 ? 'soon' : '' };
};
/** Active (not submitted) tenders, soonest submission first, as plain data for the widget window. */
function widgetModel() {
  const myCol = S.me && colOfUser(S.me.id);
  const items = S.projects.filter((p) => !isSubmitted(p)).sort(byDue).map((p) => {
    const eng = colUser(colById(p.columnId));
    return {
      id: p.id,
      title: p.title,
      dueLabel: p.due ? toDate(p.due).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) : 'No date yet',
      ...widgetRel(p.due),
      eng: eng ? { name: eng.name, color: eng.color } : null,
      mine: !!myCol && p.columnId === myCol.id,
      unread: (p.mailLog || []).some((e) => e.at > (p.mailSeen || 0)),
    };
  });
  return { items, role: widgetRole(myCol), people: calls ? calls.widgetPeople() : [], missed: calls ? calls.widgetMissed() : [], chat: chat ? chat.widgetModel() : null };
}
/** Leaders (and anyone with no column of their own) watch everyone's most urgent tenders; engineers watch their own. */
const widgetRole = (myCol) => (S.me && (S.me.leader || !myCol) ? 'leader' : 'engineer');
function pickFromWidget(id) {
  if (!proj(id)) return;
  if (location.hash === '#p/' + id) route(); else openProject(id);
  // Chrome/Edge bring this tab forward when the click came from the floating window.
  try { window.focus(); } catch (_) { /* browser refused */ }
}
async function toggleWidget(quiet = false) {
  const kind = await openWidget(widgetModel(), pickFromWidget, (on) => $('#widgetBtn').setAttribute('aria-pressed', String(on)));
  if (quiet || kind === 'busy') return;
  if (kind === 'blocked') toast('The browser blocked the floating window. Allow pop-ups for this site and try again.', 'x', 6000);
  else if (kind === 'popup') toast(widgetMode() === 'behind' && 'documentPictureInPicture' in window ? 'Floating window opened behind-apps style: other apps can cover it. It closes when this tab closes.' : 'Floating window opened. It closes when this tab closes.', 'pip', 5000);
  else toast('Floating window opened. It stays on top of other apps and closes when this tab closes.', 'pip', 5000);
}

function openMore(open) {
  const pop = $('#morePop');
  const show = open === undefined ? pop.hidden : open;
  pop.hidden = !show;
  $('#moreBtn').setAttribute('aria-expanded', String(show));
}
function bindViews() {
  $('#views').addEventListener('click', (e) => { const t = e.target.closest('[data-view]'); if (t) setView(t.dataset.view); });
  $('#mineBtn').addEventListener('click', () => {
    const setFocus = (v) => {
      onlyMine = v;
      try { localStorage.setItem(MINE_KEY, v); } catch (_) { /* storage unavailable */ }
      renderBoard();
    };
    if (myColId()) {
      setFocus(mineOnly() ? '' : '1');
      toast(onlyMine ? 'Showing only your column. Click <b>Only mine</b> again to see everyone.' : 'Showing every column', 'user');
      return;
    }
    // this account has no column of its own (the admin or the leader): pick one column to show
    const r = $('#mineBtn').getBoundingClientRect(), fc = focusColId();
    menu(r.left, r.bottom + 4, [
      [`<span class="menu-note">This account (${esc(S.me.email)}) has no column. Pick one to show:</span>`, 'user', () => {}, 'note'],
      ...engineerCols().map((c) => [esc(colUser(c).name), c.id === fc ? 'check' : 'user', () => { setFocus(c.id); toast(`Showing only <b dir="auto">${esc(colUser(c).name)}</b>'s column`, 'user'); }, c.id === fc ? 'cur' : '']),
      ['Show every column', 'grid', () => { setFocus(''); toast('Showing every column', 'user'); }, fc ? '' : 'cur'],
    ]);
    $('#menu').style.minWidth = '280px';
  });
  $('#moreBtn').addEventListener('click', (e) => { e.stopPropagation(); openMore(); });
  $('#morePop').addEventListener('click', (e) => { if (e.target.closest('.mi') && !e.target.closest('#syncBtn')) openMore(false); });
  document.addEventListener('click', (e) => { if (!e.target.closest('.more-wrap')) openMore(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#morePop').hidden) { openMore(false); $('#moreBtn').focus(); } });
  const b = $board();
  b.addEventListener('click', (e) => {
    if (view === 'board') return;
    const o = e.target.closest('[data-open]');
    if (o) openProject(o.dataset.open);
  });
  b.addEventListener('change', (e) => { if (e.target.id === 'gDone') { ganttDone = e.target.checked; renderBoard(); } });
  // Kanban drag (mouse). Touch users open the project and change it there.
  let kid = null;
  b.addEventListener('dragstart', (e) => {
    const c = e.target.closest('[data-kid]');
    if (!c) return;
    kid = c.dataset.kid;
    c.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', kid); } catch (_) { /* some browsers */ }
  });
  b.addEventListener('dragend', () => { kid = null; $$('.kcard.dragging,.kcol.over').forEach((x) => x.classList.remove('dragging', 'over')); });
  b.addEventListener('dragover', (e) => {
    const col = kid && e.target.closest('.kcol');
    if (!col) return;
    e.preventDefault();
    $$('.kcol.over').forEach((x) => { if (x !== col) x.classList.remove('over'); });
    col.classList.add('over');
  });
  b.addEventListener('drop', (e) => {
    const col = kid && e.target.closest('.kcol');
    if (!col) return;
    e.preventDefault();
    const id = kid;
    kid = null;
    col.classList.remove('over');
    kanbanDrop(id, col.dataset.stage, e.clientX, e.clientY);
  });
}

/* ---------------- drag & drop (mouse + touch, pointer events) ---------------- */
function bindBoardDrag() {
  $board().addEventListener('pointerdown', (e) => {
    if (e.target.closest('[data-nodrag]')) return;
    const card = e.target.closest('.card');
    if (!card || e.button > 0) return;
    const fromList = card.closest('.col-list');
    const fromId = fromList ? fromList.dataset.list || null : null;
    drag = { card, id: card.dataset.id, x: e.clientX, y: e.clientY, started: false, fixed: !fromList || !canEditCol(fromId), from: fromId };
  });
  document.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (!drag.started) { if (drag.fixed || Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return; startDrag(e); }
    const g = drag.ghost;
    g.style.left = (e.clientX - drag.ox) + 'px';
    g.style.top = (e.clientY - drag.oy) + 'px';
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const col = el && el.closest('.col');
    $$('.col-list.over').forEach((l) => l.classList.remove('over'));
    if (col && canEditCol(col.dataset.col || null)) {
      const list = $('.col-list', col);
      list.classList.add('over');
      const emp = $('.empty-col', list);
      if (emp) emp.style.display = 'none';
      const cards = $$('.card', list).filter((c) => c !== drag.card);
      const before = cards.find((c) => { const r = c.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; });
      if (before) list.insertBefore(drag.ph, before); else list.appendChild(drag.ph);
    }
    const b = $board(), br = b.getBoundingClientRect();
    if (e.clientX > br.right - 60) b.scrollLeft += 14; else if (e.clientX < br.left + 60) b.scrollLeft -= 14;
  });
  document.addEventListener('pointerup', () => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (!d.started) { openProject(d.id); return; }
    document.body.style.cursor = '';
    $board().style.scrollBehavior = '';
    const list = d.ph.parentElement;
    const target = list.dataset.list || null;
    const ids = [...list.children].map((n) => (n === d.ph ? d.id : n.dataset.id)).filter(Boolean);
    const p = proj(d.id);
    const prev = p.columnId || null;
    const undo = prev !== target ? snapshot(d.id) : null;
    p.columnId = target;
    ids.forEach((id, i) => { const x = proj(id); if (x) x.pos = i; });
    d.ghost.remove();
    renderBoard();
    const nc = $(`.card[data-id="${d.id}"]`);
    if (nc) { nc.style.animation = 'none'; nc.offsetHeight; nc.style.animation = ''; nc.classList.add('dropped'); }
    const moved = act(() => dl.moveProject(d.id, target, ids));
    // Undo waits for the move to be saved, so the two writes can never cross.
    const undoMove = undo ? async () => { await moved; return undo(); } : null;
    if (prev !== target) {
      if (target) toast(`<b dir="auto">${esc(p.title)}</b> assigned to <b>${esc(colName(target))}</b>`, 'user', 0, undoMove);
      else toast('Moved to <b>Unassigned</b>', 'user', 0, undoMove);
    } else if (sortKey(target || 'un') !== 'manual') {
      toast('This column is sorted automatically. Choose <b>Sort → Manual order</b> to arrange it by hand.', 'sort', 4500);
    }
  });
  document.addEventListener('pointercancel', () => {
    if (drag && drag.started) { drag.ghost.remove(); drag = null; renderBoard(); } else drag = null;
  });
}
function startDrag(e) {
  drag.started = true;
  const r = drag.card.getBoundingClientRect();
  drag.ox = e.clientX - r.left;
  drag.oy = e.clientY - r.top;
  const g = drag.card.cloneNode(true);
  g.classList.add('ghost');
  g.style.width = r.width + 'px';
  g.style.left = r.left + 'px';
  g.style.top = r.top + 'px';
  document.body.appendChild(g);
  drag.ghost = g;
  const ph = document.createElement('div');
  ph.className = 'placeholder';
  ph.style.height = r.height + 'px';
  drag.ph = ph;
  drag.card.replaceWith(ph);
  document.body.style.cursor = 'grabbing';
  $board().style.scrollBehavior = 'auto';
}

/* ---------------- board clicks, filters, search ---------------- */
function bindBoardClicks() {
  $board().addEventListener('click', (e) => {
    const a = e.target.closest('[data-add]'); if (a) { newProject(a.dataset.add || null); return; }
    if (e.target.closest('#addCol')) { addColumn(); return; }
    const m = e.target.closest('[data-colmenu]'); if (m) { colMenu(m, m.dataset.colmenu); return; }
    const lk = e.target.closest('[data-lock]'); if (lk) { lockMenu(lk, lk.dataset.lock); return; }
    const li = e.target.closest('[data-lockinfo]');
    if (li) {
      const lu = userById(li.dataset.lockinfo);
      if (lu) toast(`<b dir="auto">${esc(lu.name)}</b>'s column is not locked. Only they can lock it: sign in as <b>${esc(lu.email || 'their own account')}</b>, then click the padlock next to the name. You (${esc(S.me.email)}) can always edit it.`, 'lock', 9000);
      return;
    }
    const pr = e.target.closest('[data-profile]'); if (pr) { editProfile(pr.dataset.profile); return; }
    const so = e.target.closest('[data-sort]'); if (so) { sortMenu(so, so.dataset.sort); return; }
    const lg = e.target.closest('[data-log]'); if (lg) { toggleLog(lg.dataset.log); return; }
    const sb = e.target.closest('[data-submit]'); if (sb) { const sp = proj(sb.dataset.submit); if (sp && !canEditCol(sp.columnId)) return; setSubmitted(sb.dataset.submit); return; }
    const fd = e.target.closest('[data-fold]'); if (fd) { toggleFold(fd); return; }
    const dd = e.target.closest('[data-due]');
    if (dd) {
      const i = $(`[data-duein="${dd.dataset.due}"]`);
      try { i.showPicker(); } catch (_) { editDue(dd.dataset.due); }
      return;
    }
  });
  $board().addEventListener('keydown', (e) => {
    const c = e.target.closest('.card');
    if (c && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openProject(c.dataset.id); }
  });
  $board().addEventListener('change', async (e) => {
    const i = e.target.closest('[data-duein]');
    if (!i) return;
    const p = proj(i.dataset.duein);
    const r = await act(() => dl.setDueDate(p.id, i.value));
    if (r.ok && r.value) { flash(p.id); toast(`Submission date set to <b>${fmtDate(i.value)}</b>`, 'cal'); }
  });
}

/** Marks a project submitted (the system 'sub' tag) or moves it back to active. */
async function setSubmitted(id, on) {
  const p = proj(id);
  if (!p) return;
  const want = on === undefined ? !isSubmitted(p) : on;
  const undo = snapshot(p.id);
  const r = await act(() => dl.toggleTag(p.id, 'sub', want));
  if (!r.ok) return;
  toast(want ? `<b dir="auto">${esc(p.title)}</b> marked as submitted` : `<b dir="auto">${esc(p.title)}</b> moved back to active`, want ? 'check' : 'left', 0, undo);
  if (!want) flash(p.id);
}
function toggleFold(btn) {
  const k = btn.dataset.fold, fold = btn.closest('.sub-fold'), open = !fold.classList.contains('open');
  if (open) openFolds.add(k); else openFolds.delete(k);
  saveFolds();
  fold.classList.toggle('open', open);
  btn.setAttribute('aria-expanded', open);
  $('.collapse', fold).classList.toggle('closed', !open);
}

function toggleLog(id) {
  const p = proj(id), card = $(`.card[data-id="${id}"]`);
  if (!p || !card) return;
  const open = !openLogs.has(id);
  open ? openLogs.add(id) : openLogs.delete(id);
  const box = $('.c-log', card); if (box) box.classList.toggle('open', open);
  const btn = $('.c-upd-btn', card);
  if (!btn) return;
  btn.classList.toggle('open', open);
  btn.setAttribute('aria-expanded', open);
  if (open && btn.classList.contains('new')) {
    p.mailSeen = Date.now();
    btn.classList.remove('new');
    btn.innerHTML = `${icon('mail')}${p.mailLog.length} · ${ago(p.updatedAt)}${icon('chev', 'chev')}`;
    dl.markMailSeen(id).catch((err) => toast(esc(err.message), 'x'));
  }
}

function editDue(id) {
  const p = proj(id);
  modal(`<h3>Submission date</h3><div class="row"><label for="eD">Latest submission date</label><input class="in" type="date" id="eD" value="${p.due || ''}"></div><div class="acts"><button class="btn" data-close>Cancel</button><button class="btn primary" id="eOk">Save date</button></div>`, () => {
    $('#eOk').onclick = async () => {
      closeModal();
      const r = await act(() => dl.setDueDate(p.id, $('#eD').value));
      if (r.ok && r.value) toast(`Submission date set to <b>${fmtDate($('#eD').value)}</b>`, 'cal');
    };
  });
}

function setPanel(open) {
  $('#fPanel').classList.toggle('show', open);
  $('#fBtn').classList.toggle('on', open);
  $('#fBtn').setAttribute('aria-expanded', open);
  if (open) $('#qList').classList.remove('show');
}
function bindSearch() {
  $('#fBtn').addEventListener('click', (e) => { e.stopPropagation(); setPanel(!$('#fPanel').classList.contains('show')); });
  $('#fPanel').addEventListener('click', (e) => {
    e.stopPropagation();
    const b = e.target.closest('[data-filter]');
    if (b) { const id = b.dataset.filter; filterTags.has(id) ? filterTags.delete(id) : filterTags.add(id); renderBoard(); return; }
    if (e.target.closest('#fClear')) { filterTags.clear(); renderBoard(); return; }
    if (e.target.closest('#fDone')) setPanel(false);
  });
  $('#qChips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-unfilter]');
    if (!b) return;
    e.stopPropagation();
    filterTags.delete(b.dataset.unfilter);
    renderBoard();
  });
  document.addEventListener('click', (e) => { if (!e.target.closest('.searchwrap')) setPanel(false); });
  $('.sbar').addEventListener('click', (e) => { if (!e.target.closest('button')) $('#q').focus(); });
  $('#q').addEventListener('keydown', (e) => {
    if (e.key === 'Backspace' && !e.target.value && filterTags.size) { const last = [...filterTags].pop(); filterTags.delete(last); renderBoard(); }
  });
  $('#q').addEventListener('input', (e) => { query = e.target.value.trim().toLowerCase(); qSel = 0; renderBoard(); renderQList(); });
  $('#q').addEventListener('focus', renderQList);
  $('#q').addEventListener('blur', () => setTimeout(() => $('#qList').classList.remove('show'), 150));
  $('#q').addEventListener('keydown', (e) => {
    const ms = $$('#qList .qi');
    if (!ms.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); qSel = (qSel + (e.key === 'ArrowDown' ? 1 : -1) + ms.length) % ms.length; renderQList(); }
    if (e.key === 'Enter') { e.preventDefault(); $('#qList').classList.remove('show'); openProject(ms[qSel].dataset.qo); }
    if (e.key === 'Escape') $('#qList').classList.remove('show');
  });
  $('#qList').addEventListener('mousedown', (e) => {
    const sf = e.target.closest('[data-sfilter]');
    if (sf) { e.preventDefault(); const id = sf.dataset.sfilter; filterTags.has(id) ? filterTags.delete(id) : filterTags.add(id); renderBoard(); renderSuggest(); return; }
    if (e.target.closest('[data-sall]')) { e.preventDefault(); $('#qList').classList.remove('show'); setPanel(true); return; }
    const b = e.target.closest('[data-qo]');
    if (!b) return;
    e.preventDefault();
    $('#qList').classList.remove('show');
    openProject(b.dataset.qo);
  });
}
function renderQList() {
  const v = $('#q').value.trim(), L = $('#qList');
  if (!v) { renderSuggest(); return; }
  const n = norm(v);
  const ms = S.projects.filter((p) => norm(p.title).includes(n)).slice(0, 8);
  qSel = Math.min(qSel, Math.max(ms.length - 1, 0));
  L.innerHTML = ms.length ? ms.map((p, i) => `<button class="qi ${i === qSel ? 'on' : ''}" role="option" data-qo="${esc(p.id)}"><b dir="auto">${esc(p.title)}</b></button>`).join('') : '<div class="qe">No project with that name</div>';
  L.classList.add('show');
  $('#q').setAttribute('aria-expanded', 'true');
}

/** Quick filter suggestions shown when the empty search box is focused. */
function renderSuggest() {
  const L = $('#qList');
  const chip = (id, html) => `<button type="button" class="fopt ${filterTags.has(id) ? 'on' : ''}" data-sfilter="${esc(id)}">${html}</button>`;
  const cnt = (fn) => S.projects.filter((p) => !isSubmitted(p) && fn(p)).length;
  const dueChips = ['overdue', 'today', 'week', 'next', 'month'].map((k) => [k, cnt((p) => dueMatch(p, k))]).filter(([k, n]) => n || filterTags.has('due:' + k));
  const engCols = S.columns.filter((c) => colUser(c));
  const sts = statusOptions().slice(0, 6);
  L.innerHTML = `<div class="sugg">
    <div class="sugg-h">Submission date</div><div class="sugg-r">${dueChips.map(([k, n]) => chip('due:' + k, `${esc(DUE_RANGES.find((r) => r[0] === k)[1])}<small class="fhint">${n}</small>`)).join('') || '<em class="fnone">Nothing due soon</em>'}</div>
    <div class="sugg-h">Engineer</div><div class="sugg-r">${engCols.map((c) => { const u = colUser(c); return chip('eng:' + c.id, `${avatar(u, 'xs')}<bdi>${esc(firstName(u.name.replace(/^Eng\.?\s*/i, '')))}</bdi>`); }).join('')}</div>
    ${sts.length ? `<div class="sugg-h">Status</div><div class="sugg-r">${sts.map(([k, o]) => chip('st:' + k, `<bdi>${esc(o.label)}</bdi>`)).join('')}</div>` : ''}
    <div class="sugg-f">Or type to search project names · <button type="button" data-sall>All filters</button></div>
  </div>`;
  L.classList.add('show');
  $('#q').setAttribute('aria-expanded', 'true');
}

/* ---------------- sorting & menus ---------------- */
function sortMenu(btn, k) {
  const r = btn.getBoundingClientRect(), cur_ = sortKey(k);
  menu(r.left, r.bottom + 4, Object.entries(SORTS).map(([id, [label]]) => [label, id === cur_ ? 'check' : 'sort', () => {
    sortPrefs[k] = id;
    try { localStorage.setItem(SORT_KEY, JSON.stringify(sortPrefs)); } catch (_) { /* storage unavailable */ }
    renderBoard();
    toast(`Sorted by <b>${label.toLowerCase()}</b>`, 'sort');
  }, id === cur_ ? 'cur' : '']));
  $('#menu').style.minWidth = '250px';
}
/* ---------------- column lock ---------------- */
function lockMenu(btn, id) {
  const u = userById(id);
  if (!u) return;
  const mine = !!S.me && id === S.me.id, over = canOverrideLock();
  const items = [];
  if (!u.locked) {
    if (!mine) return;
    if (!u.lockHasPw) { lockPasswordModal(false); return; }
    items.push(['Lock my column', 'lock', () => lockNow()]);
    items.push(['Change lock password', 'edit', () => lockPasswordModal(true)]);
  } else if (over) {
    items.push([mine ? 'Unlock my column' : `Unlock ${esc(firstName(shortName(u.name)))}'s column`, 'unlock', async () => {
      const r = await act(() => dl.unlockColumn(id, null));
      if (r.ok) toast(mine ? 'Your column is unlocked' : `<b dir="auto">${esc(u.name)}</b>'s column is unlocked`, 'unlock');
    }]);
  } else if (mine) {
    unlockModal(u); return;
  } else {
    toast(`<b dir="auto">${esc(u.name)}</b>'s column is locked. You can open and read its projects. Only the admin or the team leader can change them.`, 'lock', 5000);
    return;
  }
  if (over && u.lockHasPw) {
    items.push(['Reset lock password', 'trash', async () => {
      if (!confirm(`Reset ${u.name}'s lock password? Their column is unlocked and they choose a new password next time they lock it.`)) return;
      const r = await act(() => dl.resetColumnLock(id));
      if (r.ok) toast('Lock password reset. The column is unlocked.', 'unlock');
    }, 'danger']);
  }
  const r = btn.getBoundingClientRect();
  menu(r.right - 230, r.bottom + 4, items);
  $('#menu').style.minWidth = '230px';
}
async function lockNow() {
  const r = await act(() => dl.lockColumn(null));
  if (r.ok) toast('Your column is locked. Only you (with your password), the admin and the team leader can unlock it.', 'lock', 5000);
}
function lockPasswordModal(change) {
  modal(`<h3>${change ? 'Change lock password' : 'Lock my column'}</h3>
    <p class="modal-note">While your column is locked, nobody can change its projects except the admin and the team leader. Everyone can still open and read them, and comment. You unlock it with this password.</p>
    <form id="lkForm" class="lk-form">
      <div class="row"><label for="lkP1">${change ? 'New lock password' : 'Lock password'}</label><input class="in" id="lkP1" type="password" autocomplete="new-password" minlength="4" maxlength="72" required></div>
      <div class="row"><label for="lkP2">Repeat password</label><input class="in" id="lkP2" type="password" autocomplete="new-password" minlength="4" maxlength="72" required></div>
      <small class="modal-note">At least 4 characters. It is saved scrambled, so nobody can read it back. If you forget it, the admin or the team leader can reset it.</small>
      <div class="auth-err" role="alert" id="lkErr"></div>
      <div class="acts"><button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit">${icon('lock')}${change ? 'Save and lock' : 'Lock my column'}</button></div>
    </form>`, () => {
    $('#lkForm').onsubmit = async (e) => {
      e.preventDefault();
      const p1 = $('#lkP1').value, p2 = $('#lkP2').value;
      if (p1.length < 4) { $('#lkErr').textContent = 'Use at least 4 characters'; return; }
      if (p1 !== p2) { $('#lkErr').textContent = 'The two passwords do not match'; return; }
      try { await dl.lockColumn(p1); } catch (err) { $('#lkErr').textContent = err && err.message ? err.message : 'Could not lock the column'; return; }
      closeModal();
      await refresh(true).catch(() => {});
      toast('Your column is locked. Only you (with your password), the admin and the team leader can unlock it.', 'lock', 5000);
    };
  });
}
function unlockModal(u) {
  modal(`<h3>Unlock my column</h3>
    <p class="modal-note">Type your lock password. Your column stays unlocked until you lock it again.</p>
    <form id="ulForm" class="lk-form">
      <div class="row"><label for="ulP">Lock password</label><input class="in" id="ulP" type="password" autocomplete="current-password" required></div>
      <div class="auth-err" role="alert" id="ulErr"></div>
      <small class="modal-note">Forgot it? Ask the admin or the team leader to reset it.</small>
      <div class="acts"><button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit">${icon('unlock')}Unlock</button></div>
    </form>`, () => {
    $('#ulForm').onsubmit = async (e) => {
      e.preventDefault();
      let res;
      try { res = await dl.unlockColumn(u.id, $('#ulP').value); } catch (err) { $('#ulErr').textContent = err && err.message ? err.message : 'Could not unlock the column'; return; }
      if (res === 'wrong') { $('#ulErr').textContent = 'Wrong password. Try again.'; $('#ulP').select(); return; }
      if (res === 'wait') { $('#ulErr').textContent = 'Too many wrong tries. Wait 5 minutes, or ask the admin or the team leader.'; return; }
      closeModal();
      await refresh(true).catch(() => {});
      toast('Your column is unlocked', 'unlock');
    };
  });
}

function colMenu(btn, id) {
  const r = btn.getBoundingClientRect(), u = colUser(colById(id));
  menu(r.right - 200, r.bottom + 4, [
    ['Edit profile', 'edit', () => editProfile(u.id)],
    ['Add project here', 'plus', () => newProject(id)],
    ['Remove column', 'trash', async () => {
      if (!confirm(`Remove ${u.name}'s column? Their projects move to Unassigned. They stay on the team.`)) return;
      const r2 = await act(() => dl.setColumn(u.id, false));
      if (r2.ok) toast('Column removed. Its projects moved to Unassigned.');
    }, 'danger'],
  ]);
}
function menu(x, y, items) {
  closeMenu();
  const m = document.createElement('div');
  m.className = 'menu';
  m.id = 'menu';
  m.style.left = Math.max(8, x) + 'px';
  m.style.top = y + 'px';
  m.innerHTML = items.map((it, i) => `<button data-i="${esc(i)}" class="${it[3] || ''}">${icon(it[1])}${it[0]}</button>`).join('');
  document.body.appendChild(m);
  m.onclick = (e) => { const b = e.target.closest('[data-i]'); if (b) { closeMenu(); items[b.dataset.i][2](); } };
  setTimeout(() => document.addEventListener('click', closeMenu, { once: true }), 0);
}
function closeMenu() { const m = $('#menu'); if (m) m.remove(); }

/* ---------------- modal ---------------- */
function modal(html, after) {
  const m = $('#modal');
  $('.box', m).className = 'box';
  $('.box', m).innerHTML = html;
  m.classList.add('show');
  $('#scrim').classList.add('show');
  $$('[data-close]', m).forEach((b) => { b.onclick = closeModal; });
  if (after) after();
  const f = $('input,textarea,select', m);
  if (f) f.focus();
}
function closeModal() {
  $('#modal').classList.remove('show');
  if (!$('#page').classList.contains('show') && !assetsOpen && !$('.sheet.show')) $('#scrim').classList.remove('show');
}

function tenderOptions(sel) {
  const g = (t) => (S.tenderTeam || []).filter((x) => x.type === t).map((x) => `<option value="${x.id}" ${x.id === sel ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
  return `<option value="">Not set</option><optgroup label="Private">${g('private')}</optgroup><optgroup label="Public">${g('public')}</optgroup>`;
}

function newProject(colId) {
  modal(`<h3>New project</h3>
    <div class="row"><label for="nT">Project title</label><input class="in" id="nT" dir="auto" placeholder="Project name (Arabic or English)"></div>
    <div class="formgrid"><div class="row"><label for="nTm">Tender team</label><select class="in" id="nTm">${tenderOptions('')}</select></div>
    <div class="row"><label for="nD">Submission date</label><input class="in" type="date" id="nD" value="${isoIn(14)}"></div>
    <div class="row full"><label for="nC">Client</label><input class="in" id="nC" dir="auto"></div></div>
    <div class="acts"><button class="btn" data-close>Cancel</button><button class="btn primary" id="nOk">Create project</button></div>`, () => {
    $('#nOk').onclick = async () => {
      const t = $('#nT').value.trim();
      if (!t) return $('#nT').focus();
      const tm = tenderById($('#nTm').value);
      closeModal();
      const r = await act(() => dl.createProject({
        title: t, tender: tm ? tm.id : null, type: tm ? tm.type : 'public', due: $('#nD').value,
        client: $('#nC').value.trim(), columnId: colId || null,
      }));
      if (r.ok) { flash(r.value); toast('Project created'); }
    };
  });
}
function flash(id) {
  requestAnimationFrame(() => {
    const c = $(`.card[data-id="${id}"]`);
    if (c) { c.classList.add('fresh'); c.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }); }
  });
}

/* ---------------- project page ---------------- */
function openProject(id) { location.hash = '#p/' + id; }
function route() {
  const ch = location.hash.match(/^#chat(?:\/([\w-]+))?$/);
  if (ch) { history.replaceState('', document.title, location.pathname + location.search); chat.open(ch[1] || null); return; }
  if (location.hash === '#calls') { history.replaceState('', document.title, location.pathname + location.search); sheet('callSheet'); return; }
  const m = location.hash.match(/^#p\/([\w-]+)/);
  assetsOpen = location.hash === '#assets';
  $('#assetsPage').classList.toggle('show', assetsOpen);
  if (assetsOpen) renderAssets();
  if (m && proj(m[1])) {
    cur = m[1];
    renderPage();
    $('#page').classList.add('show');
    $('#scrim').classList.add('show');
  } else {
    cur = null;
    $('#page').classList.remove('show');
    if (assetsOpen) $('#scrim').classList.add('show');
    else if (!$('.sheet.show')) $('#scrim').classList.remove('show');
  }
}
function closePage() {
  if (location.hash) history.pushState('', document.title, location.pathname + location.search);
  route();
}
function folderIconHTML(url) {
  return folderKind(url) === 'onedrive'
    ? '<svg class="i gd" viewBox="0 0 32 20"><use href="#i-onedrive"/></svg>'
    : icon('link');
}
function columnIdsExcept(colId, exceptId) {
  return S.projects.filter((x) => (x.columnId || null) === (colId || null) && x.id !== exceptId)
    .sort((a, b) => a.pos - b.pos).map((x) => x.id);
}

function renderPage() {
  const p = proj(cur);
  if (!p) return;
  const done = p.subtasks.filter((s) => s.done).length;
  const dinfo = isSubmitted(p) && p.due ? { cls: 'done', rel: 'Submitted' } : dueInfo(p.due);
  const dueStyle = dinfo.cls === 'done' ? 'background:var(--ok);color:#fff;border-color:var(--ok)' : dinfo.cls === 'late' ? 'background:var(--danger);color:#fff;border-color:var(--danger)' : dinfo.cls === 'soon' ? 'background:var(--accent);color:#fff;border-color:var(--accent)' : '';
  const nonSys = p.comments.filter((c) => !c.sys).length;
  $('#page').innerHTML = `
  <div class="page-head">
    <button class="btn icon" id="back" aria-label="Back to board">${icon('left')}</button>
    <div class="t">
      <div class="crumb">${typeBadge(projType(p))}${tenderById(p.tender) ? ' ' + esc(tenderById(p.tender).name) + ' ·' : ''} received ${fmtDate(p.received)} · updated ${ago(p.updatedAt)}${p.updatedBy ? ' by ' + esc(p.updatedBy) : ''}${p.source === 'email' ? ' <span class="src">from email</span>' : ''}</div>
      <input class="title-in" id="pTitle" value="${esc(p.title)}" dir="auto" aria-label="Project title">
    </div>
    <button class="btn ${isSubmitted(p) ? 'sub-on' : ''}" id="pSubmit" title="${isSubmitted(p) ? 'Click to move it back to active' : 'Move this tender to the Submitted list'}">${icon('check')}${isSubmitted(p) ? 'Submitted' : 'Mark as submitted'}</button>
    <button class="btn icon" id="pMore" aria-label="More">${icon('dots')}</button>
    <button class="btn icon p-close" id="pClose" aria-label="Close project" title="Close (Esc)">${icon('x')}</button>
  </div>
  <div class="page-body">
    <div>
      <div class="panel">
        <h4>Details</h4>
        <div class="field"><label for="pCol">Assigned to</label><select class="in" id="pCol"><option value="">Unassigned</option>${S.columns.filter((c) => colUser(c)).map((c) => `<option value="${c.id}" ${c.id === p.columnId ? 'selected' : ''} ${c.id !== p.columnId && !canEditCol(c.id) ? 'disabled' : ''}>${esc(colName(c.id))}${colLocked(c.id) ? ' (locked)' : ''}</option>`).join('')}</select></div>
        <div class="field"><label for="pStatus">Status</label><input class="in" id="pStatus" value="${esc(p.status)}" dir="auto" placeholder="Write the current status…" list="statusList"></div>
        <datalist id="statusList"><option>Reviewing documents</option><option>Site visit scheduled</option><option>Queries sent to client</option><option>Working on P6 schedule</option><option>Working on Narrative &amp; Methodology</option><option>Pricing in progress</option><option>Waiting supplier quotes</option><option>Ready for submission</option><option>Submitted</option></datalist>
        <div class="field due-field"><label for="pDue">Submission date</label><div style="display:flex;gap:8px;align-items:center"><input class="in" type="date" id="pDue" value="${p.due || ''}"><span class="c-rel" style="${dueStyle}">${dinfo.rel}</span></div>
          ${(p.dueHistory || []).length ? `<div class="due-hist">${p.dueHistory.slice(0, 3).map((h) => `<div>${icon(h.by === 'email' ? 'mail' : 'user')}${h.from ? fmtDate(h.from) + ' → ' : ''}<b style="color:var(--ink-2)">${fmtDate(h.to)}</b> · ${h.by === 'email' ? 'from email' : esc(h.by)} · ${ago(h.at)}</div>`).join('')}</div>` : '<div class="due-hist">Updates automatically when an email gives a new date. You can change it here at any time.</div>'}</div>
        <div class="field"><label for="pTender">Tender team</label><div style="display:flex;gap:8px;align-items:center"><select class="in" id="pTender">${tenderOptions(p.tender)}</select>${typeBadge(projType(p))}</div></div>
        ${tenderById(p.tender) ? '' : `<div class="field"><label>Tender type</label><div class="seg" id="pType"><button type="button" data-v="public" class="${p.type !== 'private' ? 'on' : ''}">Public</button><button type="button" data-v="private" class="${p.type === 'private' ? 'on' : ''}">Private</button></div></div>`}
        <div class="field"><label for="pClient">Client</label><input class="in" id="pClient" value="${esc(p.client)}" dir="auto"></div>
        <div class="field"><label for="pRec">Received</label><input class="in" type="date" id="pRec" value="${p.received || ''}"></div>
      </div>
      <div class="panel">
        <h4>Tags</h4>
        <div class="tagpick" id="tagpick">${S.tags.map((t) => `<button data-tag="${esc(t.id)}" class="${p.tags.includes(t.id) ? 'on' : ''}"><i class="tdot" style="background:${safeColor(t.color)}"></i>${esc(t.name)}</button>`).join('')}<input class="newtag" id="newTag" placeholder="+ New tag" dir="auto" aria-label="New tag"></div>
      </div>
      <div class="panel">
        <h4>Project folder</h4>
        ${p.folder ? `<div class="folder">${folderIconHTML(p.folder)}<a href="${esc(p.folder)}" target="_blank" rel="noopener">${esc(folderLabel(p.folder))}</a><button class="btn sm ghost" id="unlink">Unlink</button></div>`
          : `<div class="addrow"><input class="in" id="folderIn" placeholder="Paste the SharePoint / OneDrive folder link"><button class="btn sm" id="folderLink">Link</button>${S.folders.root ? `<a class="btn sm dark" href="${esc(S.folders.root)}" target="_blank" rel="noopener">${icon('folder')}Open main tenders folder</a>` : ''}</div>`}
      </div>
      <div class="panel">
        <h4 class="sub-head ${p.subOpen ? '' : 'closed'}" id="subHead">${icon('chev', 'chev')}Sub-tasks <span class="pill">${done}/${p.subtasks.length}</span><span class="grow"></span></h4>
        <div class="collapse ${p.subOpen ? '' : 'closed'}" id="subWrap"><div>
          <div class="prog" style="margin:0 0 12px"><i style="width:${p.subtasks.length ? done / p.subtasks.length * 100 : 0}%"></i></div>
          <div id="subs">${p.subtasks.map(subHTML).join('')}</div>
          <form class="addrow" id="subAdd"><input class="in" id="subIn" placeholder="Add a sub-task…" dir="auto"><input class="in" type="date" id="subDue" style="width:150px" aria-label="Sub-task date"><button class="btn primary sm" style="height:34px">${icon('plus')}Add</button></form>
        </div></div>
      </div>
    </div>
    <div>
      <div class="panel" style="animation-delay:.06s">
        <div class="tabs" id="tabs">
          ${[['files', 'folder', 'Files', 0], ['links', 'link', 'Links', p.links.length], ['comments', 'msg', 'Comments', nonSys], ['notifications', 'bell', 'Notifications', p.notifications.length], ['uploads', 'up', 'Uploads', 0]]
            .map(([k, ic, l, n]) => `<button class="tab ${curTab === k ? 'on' : ''}" data-tab="${esc(k)}">${icon(ic)}${l}${n ? `<span class="n">${n}</span>` : ''}</button>`).join('')}
          <span class="tab-ink" id="tabInk"></span>
        </div>
        <div id="pane"></div>
      </div>
    </div>
  </div>`;
  bindPage(p);
  renderPane();
  moveInk();
  if (!canEditCol(p.columnId)) lockPage(p);
}
/** A project in someone else's locked column: read and comment only (the database refuses changes anyway). */
function lockPage(p) {
  const pg = $('#page');
  pg.classList.add('ro');
  const body = $('.page-body', pg);
  body.insertAdjacentHTML('beforebegin', `<div class="lock-banner">${icon('lock')}<span><b dir="auto">${esc(colName(p.columnId))}</b>'s column is locked. You can read this project and comment. Only the admin or the team leader can change it.</span></div>`);
  $$('#pTitle, #pSubmit, .page-body > div:first-child :is(input, select, textarea, button)', pg).forEach((el) => {
    if (el.id === 'subHead' || el.closest('#subHead')) return;
    el.disabled = true;
  });
  const del = $('#pMore', pg);
  if (del) del.disabled = true;
}

function subHTML(s) {
  const open = openSubs.has(s.id);
  return `<div class="sub ${s.done ? 'done' : ''} ${open ? 'open' : ''}" data-sub="${esc(s.id)}">
    <div class="sub-row">
      <button class="chk" data-act="toggle" aria-label="Done"><svg viewBox="0 0 24 24"><path d="m5 12 5 5 9-10" fill="none"/></svg></button>
      <input class="sub-text" value="${esc(s.text)}" dir="auto" data-act="text" aria-label="Sub-task">
      ${s.due ? `<span class="sub-due">${fmtShort(s.due)}</span>` : ''}
      ${s.note ? `<span title="Has notes" style="color:var(--muted)">${icon('msg')}</span>` : ''}
      <button class="btn ghost icon sm sub-tog" data-act="open" aria-label="Expand">${icon('chev')}</button>
      <button class="btn ghost icon sm sub-x" data-act="del" aria-label="Delete">${icon('x')}</button>
    </div>
    <div class="collapse ${open ? '' : 'closed'}"><div><div class="sub-more">
      <textarea class="in" data-act="note" placeholder="Notes, details…" dir="auto">${esc(s.note || '')}</textarea>
      <input class="in" type="date" data-act="due" value="${s.due || ''}" aria-label="Due date">
    </div></div></div>
  </div>`;
}

/** Asks whether the project's Drive folder should also go to the Drive trash. */
function askDeleteProject(p, done) {
  modal(`<h3>Delete “${esc(p.title)}”?</h3>
    <p style="margin:-4px 0 16px;color:var(--muted);font-size:13px">This project has a folder in Google Drive. Do you also want to move that folder and its files to the Drive trash?</p>
    <div class="acts"><button class="btn" data-close>Cancel</button><button class="btn" id="dKeep">Delete, keep the Drive folder</button><button class="btn primary" id="dTrash">Delete and trash the Drive folder</button></div>`, () => {
      $('#dKeep').onclick = () => { closeModal(); done(false); };
      $('#dTrash').onclick = () => { closeModal(); done(true); };
    });
}
/** Google revoked or expired the saved Drive connection: show it as disconnected so the app asks to reconnect. */
function driveConnectionLost(err) {
  if (err?.code !== 'drive_reconnect') return;
  S.drive = { ...S.drive, connected: false };
  renderPage();
}

/** Deletes a project; when asked, its Drive folder goes to the trash first (the folder id is on the project row). */
async function deleteProjectFlow(p, trashDrive) {
  if (trashDrive) {
    try {
      await dl.driveTrashFolder(p.id);
    } catch (err) {
      driveConnectionLost(err);
      return toast(esc(err.message || 'Could not trash the Drive folder. The project was not deleted.'), 'x', 6000);
    }
  }
  closePage();
  const r2 = await act(() => dl.deleteProject(p.id));
  if (r2.ok) toast(trashDrive ? 'Project deleted and its Drive folder trashed' : 'Project deleted');
}

function bindPage(p) {
  $('#back').onclick = closePage;
  $('#pClose').onclick = closePage;
  $('#pSubmit').onclick = () => setSubmitted(p.id);
  $('#pMore').onclick = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    menu(r.right - 190, r.bottom + 4, [['Delete project', 'trash', () => {
      if (p.driveFolder && S.drive?.connected) return askDeleteProject(p, (trash) => deleteProjectFlow(p, trash));
      if (!confirm('Delete this project?')) return;
      deleteProjectFlow(p, false);
    }, 'danger']]);
  };
  const field = (id, patch, msg) => {
    $(id).onchange = async (e) => {
      const r = await act(() => dl.updateProject(p.id, typeof patch === 'function' ? patch(e.target.value) : { [patch]: e.target.value }));
      if (r.ok && msg) toast(msg);
    };
  };
  $('#pTitle').onchange = async (e) => {
    const v = e.target.value.trim();
    if (!v) { e.target.value = p.title; return toast('Write a project title', 'x'); }
    await act(() => dl.updateProject(p.id, { title: v }));
  };
  field('#pStatus', 'status', 'Status updated');
  field('#pClient', 'client');
  field('#pRec', 'received');
  $('#pDue').onchange = async (e) => {
    const r = await act(() => dl.setDueDate(p.id, e.target.value));
    if (r.ok && r.value) toast(`Submission date set to <b>${fmtDate(e.target.value)}</b>`, 'cal');
  };
  const pt = $('#pType');
  if (pt) pt.onclick = (e) => {
    const b = e.target.closest('[data-v]');
    if (!b) return;
    $$('#pType button').forEach((x) => x.classList.toggle('on', x === b));
    act(() => dl.updateProject(p.id, { type: b.dataset.v }));
  };
  $('#pTender').onchange = (e) => act(() => dl.updateProject(p.id, { tender: e.target.value || null, supervisor: '' }));
  $('#pCol').onchange = async (e) => {
    const v = e.target.value || null;
    const r = await act(() => dl.moveProject(p.id, v, [p.id, ...columnIdsExcept(v, p.id)]));
    if (r.ok && v) toast(`Assigned to <b>${esc(colName(v))}</b>`, 'user');
  };
  $('#tagpick').onclick = (e) => {
    const b = e.target.closest('[data-tag]');
    if (!b) return;
    const id = b.dataset.tag;
    act(() => dl.toggleTag(p.id, id, !p.tags.includes(id)));
  };
  $('#newTag').onkeydown = (e) => {
    if (e.key !== 'Enter') return;
    const n = e.target.value.trim();
    if (!n) return;
    act(async () => {
      const tag = await dl.createTag(n);
      await dl.toggleTag(p.id, tag.id, true);
    }).then((r) => { if (r.ok) toast(`Tag <b>${esc(n)}</b> created`); });
  };
  if (p.folder) {
    $('#unlink').onclick = () => act(() => dl.updateProject(p.id, { folder: '' }));
  } else {
    $('#folderLink').onclick = async () => {
      const v = $('#folderIn').value.trim();
      if (!/^https?:\/\//.test(v)) return toast('Paste the full folder link (https://…)', 'x');
      const r = await act(() => dl.updateProject(p.id, { folder: v }));
      if (r.ok) toast('Folder linked', 'folder');
    };
  }
  $('#subHead').onclick = () => {
    const open = !p.subOpen;
    p.subOpen = open;
    $('#subHead').classList.toggle('closed', !open);
    $('#subWrap').classList.toggle('closed', !open);
    dl.updateProject(p.id, { subOpen: open }).catch((err) => toast(esc(err.message), 'x'));
  };
  $('#subAdd').onsubmit = async (e) => {
    e.preventDefault();
    const t = $('#subIn').value.trim();
    if (!t) return;
    const r = await act(() => dl.addSubtask(p.id, { text: t, due: $('#subDue').value }));
    if (r.ok) { const i = $('#subIn'); if (i) i.focus(); }
  };
  $('#subs').addEventListener('click', (e) => {
    const a = e.target.closest('[data-act]');
    if (!a) return;
    const el = a.closest('.sub');
    const s = p.subtasks.find((x) => x.id === el.dataset.sub);
    if (!s) return;
    if (a.dataset.act === 'toggle') {
      const done = !s.done;
      act(() => dl.updateSubtask(s.id, { done }));
      if (done) toast('Sub-task completed');
    }
    if (a.dataset.act === 'open') {
      const open = !openSubs.has(s.id);
      open ? openSubs.add(s.id) : openSubs.delete(s.id);
      el.classList.toggle('open', open);
      $('.collapse', el).classList.toggle('closed', !open);
    }
    if (a.dataset.act === 'del') {
      el.style.transition = 'opacity .2s,transform .2s';
      el.style.opacity = 0;
      el.style.transform = 'translateX(10px)';
      setTimeout(() => act(() => dl.deleteSubtask(s.id)), 200);
    }
  });
  $('#subs').addEventListener('change', (e) => {
    const a = e.target.closest('[data-act]');
    if (!a) return;
    const s = p.subtasks.find((x) => x.id === a.closest('.sub').dataset.sub);
    if (!s) return;
    const patch = a.dataset.act === 'text' ? { text: a.value } : a.dataset.act === 'note' ? { note: a.value } : a.dataset.act === 'due' ? { due: a.value } : null;
    if (patch) act(() => dl.updateSubtask(s.id, patch));
  });
  $('#tabs').onclick = (e) => {
    const t = e.target.closest('[data-tab]');
    if (!t) return;
    curTab = t.dataset.tab;
    $$('.tab').forEach((x) => x.classList.toggle('on', x === t));
    moveInk();
    renderPane();
  };
}
function moveInk() {
  const t = $('.tab.on'), ink = $('#tabInk');
  if (!t || !ink) return;
  ink.style.left = t.offsetLeft + 'px';
  ink.style.width = t.offsetWidth + 'px';
}

/* ---------------- Google Drive uploads ---------------- */
function driveConnectBanner() {
  return `<div class="folder" style="margin-bottom:12px"><span style="flex:1;font-size:13px">Google Drive is not connected yet. Connect it once, then uploads go straight to Drive.</span><button class="btn sm primary" data-drive-connect>Connect Google Drive</button></div>`;
}
function fmtSize(n) {
  const b = Number(n) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 ** 2) return `${(b / 1024).toFixed(0)} KB`;
  if (b < 1024 ** 3) return `${(b / 1024 ** 2).toFixed(1)} MB`;
  return `${(b / 1024 ** 3).toFixed(2)} GB`;
}
async function connectDrive() {
  try {
    location.href = await dl.driveAuthorizeUrl(location.origin + location.pathname);
  } catch (err) {
    toast(esc(err.message || 'Could not start the Google connection'), 'x', 5000);
  }
}
/** Finishes the Google sign-in: Google sends the browser back with ?code=…&state=drive. */
async function finishDriveConnect(code) {
  try {
    await dl.driveExchange(code, location.origin + location.pathname);
    toast('Google Drive connected', 'check');
  } catch (err) {
    toast(esc(err.message || 'Could not connect Google Drive'), 'x', 6000);
  }
  await refresh(true).catch(() => {});
}
/** The upload in progress, kept here so a re-render of the pane does not lose the counter. */
let uploading = null;
function uploadStatusText() {
  if (!uploading) return '';
  return `Uploading ${uploading.done + 1} of ${uploading.total}: ${uploading.name}`;
}
async function uploadToDrive(p, fileList) {
  const files = [...(fileList || [])];
  if (!files.length) return;
  const say = () => { const el = $('#upStatus'); if (el) el.textContent = uploadStatusText(); };
  let token;
  try {
    token = await dl.driveToken(p.id);
  } catch (err) {
    driveConnectionLost(err);
    toast(esc(err.message || 'Google Drive is not available'), 'x', 5000);
    return;
  }
  let saved = 0, failed = 0;
  for (const file of files) {
    uploading = { done: saved + failed, total: files.length, name: file.name };
    say();
    try {
      const type = file.type || 'application/octet-stream';
      let init;
      try {
        init = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,mimeType,size,webViewLink', {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token.accessToken}`,
            'content-type': 'application/json; charset=UTF-8',
            'x-upload-content-type': type,
            'x-upload-content-length': String(file.size),
          },
          body: JSON.stringify({ name: file.name, parents: [token.folderId] }),
        });
      } catch (e) {
        throw new Error(`Could not reach Google Drive to start the upload (${e.message})`);
      }
      if (!init.ok) {
        const detail = await init.json().then((j) => j?.error?.message).catch(() => '');
        throw new Error(`Google Drive refused the upload start (${init.status}${detail ? ': ' + detail : ''})`);
      }
      const location_ = init.headers.get('Location');
      if (!location_) throw new Error('Google Drive did not return an upload address (Location header not readable)');
      let up;
      try {
        up = await fetch(location_, { method: 'PUT', headers: { 'content-type': type }, body: file });
      } catch (e) {
        throw new Error(`Upload stopped while sending the file (${e.message})`);
      }
      const meta = await up.json().catch(() => null);
      if (!up.ok || !meta?.id) throw new Error(`The upload did not finish (${up.status})`);
      try {
        await dl.addProjectFile(p.id, { driveFileId: meta.id, name: meta.name, mime: meta.mimeType, size: Number(meta.size) || file.size, webLink: meta.webViewLink });
      } catch (e) {
        throw new Error(`The file is in Drive but could not be listed (${e.message})`);
      }
      saved++;
    } catch (err) {
      failed++;
      toast(`${esc(file.name)}: ${esc(err.message || 'upload failed')}`, 'x', 5000);
    }
  }
  uploading = null;
  await refresh(true).catch(() => {});
  if (saved) toast(`${saved} file${saved === 1 ? '' : 's'} uploaded to Google Drive${failed ? `, ${failed} failed` : ''}`, 'up');
  else if (failed) toast(`No files uploaded (${failed} failed)`, 'x', 5000);
}

function renderPane() {
  const p = proj(cur), pane = $('#pane');
  if (!p || !pane) return;
  pane.className = 'tabpane';
  void pane.offsetWidth;
  pane.onclick = null;
  if (curTab === 'files') {
    const files = p.files || [];
    const connected = !!S.drive?.connected;
    pane.innerHTML = `${connected ? '' : driveConnectBanner()}
      ${connected && p.driveFolder ? `<div class="folder" style="margin-bottom:12px"><span style="flex:1;font-size:13px">Uploads go to this project's Google Drive folder.</span><a class="btn sm" href="https://drive.google.com/drive/folders/${esc(p.driveFolder)}" target="_blank" rel="noopener">${icon('ext')}Open in Drive</a></div>` : ''}
      ${files.length ? files.map((f) => `<div class="list-item"><span class="ico">${assetIcon(assetType({ name: f.name, url: f.webLink, kind: 'auto' }))}</span><div class="body"><b><a href="${esc(f.webLink)}" target="_blank" rel="noopener" dir="auto">${esc(f.name)}</a></b><small>${fmtSize(f.size)}${f.uploadedBy ? ' · ' + esc(f.uploadedBy) : ''} · ${fmtDT(f.at)}</small></div><button class="btn ghost icon sm" data-delfile="${esc(f.id)}" aria-label="Remove from list" title="Remove from this list (the file stays in Drive)">${icon('x')}</button></div>`).join('')
        : '<div class="empty">No files yet. Use the Uploads tab to add files to Google Drive.</div>'}
      ${p.folder ? `<div class="folder" style="margin-top:14px">${folderIconHTML(p.folder)}<span style="flex:1;font-size:13px">Older files are in the SharePoint / OneDrive folder.</span><a class="btn sm" href="${esc(p.folder)}" target="_blank" rel="noopener">${icon('ext')}Open folder</a></div>` : ''}`;
    pane.onclick = (e) => {
      if (e.target.closest('[data-drive-connect]')) return connectDrive();
      const d = e.target.closest('[data-delfile]');
      if (d) act(() => dl.deleteProjectFile(d.dataset.delfile));
    };
  }
  if (curTab === 'links') {
    pane.innerHTML = `<form class="addrow" id="lf" style="margin-bottom:10px"><input class="in" id="lt" placeholder="Title" style="max-width:160px" dir="auto"><input class="in" id="lu" placeholder="https://…" type="url" required><button class="btn primary sm" style="height:34px">${icon('plus')}Add</button></form>
      ${p.links.length ? p.links.map((l) => `<div class="list-item"><span class="ico">${icon('link')}</span><div class="body"><b><a href="${esc(l.url)}" target="_blank" rel="noopener" dir="auto">${esc(l.title || l.url)}</a></b><small>${esc(l.url)}${l.src ? ' · from email' : ''}</small></div><button class="btn ghost icon sm" data-dell="${esc(l.id)}" aria-label="Remove">${icon('x')}</button></div>`).join('')
        : '<div class="empty">No links yet. Links found in emails are added here automatically.</div>'}`;
    $('#lf').onsubmit = (e) => {
      e.preventDefault();
      const title = $('#lt').value.trim(), url = $('#lu').value.trim();
      act(() => dl.addLink(p.id, { title, url })).then((r) => { if (r.ok) toast('Link added', 'link'); });
    };
    pane.onclick = (e) => {
      const b = e.target.closest('[data-dell]');
      if (b) act(() => dl.deleteLink(b.dataset.dell));
    };
  }
  if (curTab === 'comments') {
    const list = [...p.comments].sort((a, b) => b.at - a.at);
    pane.innerHTML = `<form id="cf"><textarea class="in" id="ct" placeholder="Write a comment…" dir="auto"></textarea><div style="display:flex;justify-content:space-between;align-items:center;margin:8px 0 6px"><small style="color:var(--muted)">Posting as ${esc(me().name)}</small><button class="btn primary sm">Post comment</button></div></form>
      ${list.map((c) => `<div class="comment ${c.sys ? 'sys' : ''}"><div class="avatar">${c.sys ? icon('clock') : esc(initials(c.who))}</div><div class="b"><div class="who">${esc(c.who)}<time>${fmtDT(c.at)}</time></div><p dir="auto">${esc(c.text)}</p></div></div>`).join('') || '<div class="empty">No comments yet.</div>'}`;
    $('#cf').onsubmit = (e) => {
      e.preventDefault();
      const t = $('#ct').value.trim();
      if (!t) return;
      act(() => dl.addComment(p.id, t));
    };
  }
  if (curTab === 'notifications') {
    const perm = ('Notification' in window) ? Notification.permission : 'unsupported';
    const list = [...p.notifications].sort((a, b) => a.at - b.at);
    const canPush = S.mode === 'supabase' && pushSupported();
    pane.innerHTML = `${perm !== 'granted' ? `<div class="folder" style="margin-bottom:12px"><span style="color:var(--accent)">${icon('bell')}</span><span style="flex:1;font-size:13px">${perm === 'denied' ? 'Desktop notifications are blocked in this browser. Reminders will still show inside the app.' : perm === 'unsupported' ? 'This browser has no desktop notifications; reminders show inside the app.' : 'Allow notifications to get reminders even when this tab is in the background.'}</span>${perm === 'default' || canPush ? `<button class="btn sm primary" id="perm">${canPush ? 'Enable on this device' : 'Allow'}</button>` : ''}</div>` : ''}
      <div class="presets">
        <button class="btn sm" data-pre="1m">In 1 min (test)</button>
        <button class="btn sm" data-pre="1h">In 1 hour</button>
        <button class="btn sm" data-pre="tom9">Tomorrow 09:00</button>
        ${p.due ? '<button class="btn sm" data-pre="due1">1 day before submission</button><button class="btn sm" data-pre="due3">3 days before</button>' : ''}
      </div>
      <form class="formgrid" id="nf">
        <input class="in full" id="nm" placeholder="Reminder message" dir="auto" value="${esc(p.title.slice(0, 60))}">
        <input class="in" type="datetime-local" id="nat" value="${localDT(Date.now() + HOUR)}" required aria-label="Date and time">
        <select class="in" id="nrep" aria-label="Repeat"><option value="none">Once</option><option value="hourly">Every hour</option><option value="daily">Every day</option><option value="weekly">Every week</option></select>
        <div class="full"><span class="lbl-sm">Send to</span>${recipPicker('nto', ['assignee'], true)}</div>
        <label class="chk-row full"><input type="checkbox" id="nemail" checked>Also send by email</label>
        <button class="btn primary full">${icon('bell')}Set reminder</button>
      </form>
      ${list.length ? list.map((n) => remRow(n, p, `data-deln="${esc(n.id)}"`, true)).join('') : '<div class="empty">No reminders for this project.</div>'}`;
    const pb = $('#perm');
    if (pb) pb.onclick = () => (canPush ? enablePushUI() : Notification.requestPermission().then(() => renderPane()));
    $('.presets', pane).onclick = (e) => {
      const b = e.target.closest('[data-pre]');
      if (!b) return;
      const k = b.dataset.pre;
      let t;
      if (k === '1m') t = Date.now() + 60000;
      if (k === '1h') t = Date.now() + HOUR;
      if (k === 'tom9') { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); t = +d; }
      if (k.startsWith('due')) {
        const d = toDate(p.due);
        d.setDate(d.getDate() - (k === 'due1' ? 1 : 3));
        d.setHours(9, 0, 0, 0);
        t = +d;
        $('#nm').value = `Submission ${k === 'due1' ? 'tomorrow' : 'in 3 days'}: ${p.title}`;
      }
      $('#nat').value = localDT(t);
    };
    const npick = bindPicker('nto');
    $('#nf').onsubmit = (e) => {
      e.preventDefault();
      const at = new Date($('#nat').value).getTime();
      const to = npick();
      if (!to.length) return toast('Choose who gets the reminder', 'x');
      act(() => dl.addReminder({ projectId: p.id, at, msg: $('#nm').value.trim() || p.title, repeat: $('#nrep').value, to, email: $('#nemail').checked }))
        .then((r) => { if (r.ok) toast(`Reminder set for <b>${fmtDT(at)}</b>`, 'bell'); });
    };
    pane.onclick = (e) => {
      const b = e.target.closest('[data-deln]');
      if (b) act(() => dl.deleteReminder(b.dataset.deln));
    };
  }
  if (curTab === 'uploads') {
    const connected = !!S.drive?.connected;
    pane.innerHTML = connected
      ? `<div class="drop" id="dropzone"><div style="margin-bottom:6px;color:var(--accent)">${icon('up')}</div><b>Upload to Google Drive</b><br>
        <small>Drop files here or choose them. They go straight to this project's Drive folder.</small>
        <div style="margin-top:12px"><label class="btn primary sm" style="cursor:pointer">${icon('up')}Choose files<input type="file" id="dfile" multiple hidden></label></div>
        <div id="upStatus" role="status" style="margin-top:10px;font-size:13px;color:var(--muted)">${uploadStatusText()}</div></div>`
      : `<div class="drop">${driveConnectBanner()}</div>`;
    pane.onclick = (e) => { if (e.target.closest('[data-drive-connect]')) connectDrive(); };
    const input = $('#dfile');
    if (input) {
      input.onchange = () => uploadToDrive(p, input.files);
      const dz = $('#dropzone');
      dz.ondragover = (e) => { e.preventDefault(); dz.classList.add('over'); };
      dz.ondragleave = () => dz.classList.remove('over');
      dz.ondrop = (e) => { e.preventDefault(); dz.classList.remove('over'); uploadToDrive(p, e.dataTransfer.files); };
    }
  }
}

/* ---------------- reminders: recipients ---------------- */
function recipPicker(id, selected, withAssignee) {
  const opt = (v, html, cls = '') => `<button type="button" class="${cls} ${selected.includes(v) ? 'on' : ''}" data-r="${esc(v)}">${html}</button>`;
  return `<div class="recips" id="${id}">${opt('all', 'Everyone', 'txt')}${withAssignee ? opt('assignee', 'Assigned engineer', 'txt') : ''}${S.users.map((u) => opt(u.id, avatar(u, 'sm') + esc(u.name.replace(/^Eng\.\s*/, '')))).join('')}</div>`;
}
function bindPicker(id) {
  const el = $('#' + id);
  el.onclick = (e) => {
    const b = e.target.closest('[data-r]');
    if (!b) return;
    if (b.dataset.r === 'all') { $$('[data-r]', el).forEach((x) => x.classList.toggle('on', x === b && !b.classList.contains('on'))); }
    else { b.classList.toggle('on'); $('[data-r="all"]', el).classList.remove('on'); }
  };
  return () => $$('[data-r].on', el).map((b) => b.dataset.r);
}
function resolveTo(n, p) {
  const ids = new Set();
  (n.to || []).forEach((t) => {
    if (t === 'all') S.users.forEach((u) => ids.add(u.id));
    else if (t === 'assignee') { const u = p && colUser(colById(p.columnId)); if (u) ids.add(u.id); }
    else if (userById(t)) ids.add(t);
  });
  return [...ids].map(userById);
}
function toLabel(n, p) {
  if (!n.to || !n.to.length) return 'Just me';
  if (n.to.includes('all')) return 'Everyone';
  return n.to.map((t) => (t === 'assignee' ? (p && colUser(colById(p.columnId)) ? colName(p.columnId) : 'Assigned engineer') : (userById(t) || {}).name)).filter(Boolean).join(', ');
}
function remRow(n, p, del, inProject = false) {
  const who = resolveTo(n, p);
  return `<div class="rem ${n.fired ? 'fired' : ''}"><span class="ico" style="background:var(--accent-soft);color:var(--accent-2)">${icon('bell')}</span>
    <div style="flex:1;min-width:0"><div dir="auto" style="font-weight:500">${esc(n.msg)}</div>
      ${p && !inProject ? `<small dir="auto" style="color:var(--muted);display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(p.title)}</small>` : ''}
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:4px"><span class="when">${fmtDT(n.at)}</span>${n.repeat !== 'none' ? `<span class="pill o">${n.repeat}</span>` : ''}${n.email ? '<span class="pill">+ email</span>' : ''}<span style="color:var(--muted);font-size:12px">→ ${esc(toLabel(n, p))}</span></div></div>
    <span style="display:flex">${who.slice(0, 3).map((u) => avatar(u, 'sm')).join('')}</span>
    ${p && !inProject ? `<button class="btn sm ghost" data-open="${esc(p.id)}">Open</button>` : ''}
    <button class="btn ghost icon sm" ${del} aria-label="Delete reminder">${icon('x')}</button></div>`;
}


/* ---------------- assets page (Google Drive links) ---------------- */
const ASSET_STYLE = {
  folder: ['#F2B33D', ''], excel: ['#1D6F42', 'X'], word: ['#2B579A', 'W'], ppt: ['#C43E1C', 'P'], pdf: ['#D93025', 'PDF'],
  cad: ['#9C4A12', 'DWG'], image: ['#2F7D7A', 'IMG'], video: ['#6B4FBB', 'VID'], zip: ['#5B5B57', 'ZIP'], file: ['#74746F', ''],
};
/** A coloured icon for an asset type: a folder, or a page with a badge (X for Excel, W for Word…). */
function assetIcon(kind, cls = '') {
  const [c, t] = ASSET_STYLE[kind] || ASSET_STYLE.file;
  if (kind === 'folder') {
    return `<svg class="as-ico ${cls}" viewBox="0 0 48 48" aria-hidden="true"><path d="M3 12a3 3 0 0 1 3-3h12.5l4 4H42a3 3 0 0 1 3 3v3H3z" fill="#D9962A"/><path d="M3 17h42v20a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3z" fill="${c}"/><path d="M3 17h42v2H3z" fill="#fff" opacity=".25"/></svg>`;
  }
  const badge = t ? `<rect x="3" y="25" width="${t.length > 1 ? 30 : 20}" height="14" rx="3" fill="${c}"/><text x="${t.length > 1 ? 18 : 13}" y="35.4" text-anchor="middle" font-family="IBM Plex Sans,system-ui,sans-serif" font-size="${t.length > 1 ? 8.5 : 10}" font-weight="700" fill="#fff">${t}</text>`
    : `<path d="M15 24h18M15 29h18M15 34h12" stroke="${c}" stroke-width="2" stroke-linecap="round"/>`;
  return `<svg class="as-ico ${cls}" viewBox="0 0 48 48" aria-hidden="true"><path d="M11 4h18l10 10v28a2 2 0 0 1-2 2H11a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" fill="#fff" stroke="${t ? c : '#C7C7C1'}" stroke-opacity="${t ? '.55' : '1'}" stroke-width="1.5"/><path d="M29 4v8a2 2 0 0 0 2 2h8" fill="none" stroke="${t ? c : '#C7C7C1'}" stroke-opacity="${t ? '.55' : '1'}" stroke-width="1.5"/>${badge}</svg>`;
}
const assetHost = (url) => {
  if (/drive\.google\.com|docs\.google\.com/i.test(url)) return 'Google Drive';
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch (_) { return url; }
};
const assetById = (id) => (S.assets || []).find((a) => a.id === id);
function openAssets() { if (location.hash !== '#assets') location.hash = '#assets'; else route(); }

function assetList() {
  const q = norm(asQuery.trim());
  return (S.assets || []).filter((a) => (!asKind || assetType(a) === asKind) && (!q || norm(a.name + ' ' + a.note).includes(q)))
    .sort((a, b) => (assetType(a) === 'folder' ? 0 : 1) - (assetType(b) === 'folder' ? 0 : 1) || a.name.localeCompare(b.name));
}
function assetActions(a) {
  return `<button class="btn ghost icon sm" data-acopy="${esc(a.id)}" aria-label="Copy link of ${esc(a.name)}" title="Copy link">${icon('copy')}</button>
    <button class="btn ghost icon sm" data-aedit="${esc(a.id)}" aria-label="Edit ${esc(a.name)}" title="Edit name or link">${icon('edit')}</button>
    <button class="btn ghost icon sm" data-adel="${esc(a.id)}" aria-label="Remove ${esc(a.name)}" title="Remove">${icon('trash')}</button>`;
}
function renderAssets() {
  const pg = $('#assetsPage');
  if (!assetsOpen || !S) return;
  const all = S.assets || [];
  const counts = {};
  all.forEach((a) => { const k = assetType(a); counts[k] = (counts[k] || 0) + 1; });
  if (asKind && !counts[asKind]) asKind = '';
  const items = assetList();
  const chips = [['', 'All', all.length], ...ASSET_KINDS.filter(([k]) => counts[k]).map(([k, l]) => [k, k === 'folder' ? 'Folders' : l, counts[k]])];
  const body = !all.length
    ? `<div class="as-empty">${assetIcon('folder', 'xl')}<h3>No assets yet</h3><p>Add the Google Drive folders and files the team uses, such as templates, forms and company documents. Paste the share link and give it a name.</p><button class="btn primary" data-aadd>${icon('plus')}Add asset</button></div>`
    : !items.length ? `<div class="as-empty"><p>Nothing matches${asQuery ? ` “${esc(asQuery)}”` : ''}.</p></div>`
      : asView === 'grid'
        ? `<div class="as-grid">${items.map((a) => { const k = assetType(a); return `<div class="as-tile" data-aid="${esc(a.id)}">
            <a class="as-open" href="${esc(a.url)}" target="_blank" rel="noopener" title="Open ${esc(a.name)} in a new tab">${assetIcon(k)}<b dir="auto">${esc(a.name)}</b></a>
            <small>${esc(assetKindLabel(k))} · ${esc(assetHost(a.url))}</small>
            ${a.note ? `<p dir="auto">${esc(a.note)}</p>` : ''}
            <div class="as-acts">${assetActions(a)}</div></div>`; }).join('')}</div>`
        : `<div class="as-list" role="table" aria-label="Assets">
            <div class="as-row as-hd" role="row"><span role="columnheader">Name</span><span role="columnheader">Type</span><span role="columnheader">Updated</span><span></span></div>
            ${items.map((a) => { const k = assetType(a); return `<div class="as-row" role="row" data-aid="${esc(a.id)}">
              <a class="as-open" role="cell" href="${esc(a.url)}" target="_blank" rel="noopener">${assetIcon(k, 'sm')}<span><b dir="auto">${esc(a.name)}</b>${a.note ? `<small dir="auto">${esc(a.note)}</small>` : `<small>${esc(assetHost(a.url))}</small>`}</span></a>
              <span role="cell" class="as-type">${esc(assetKindLabel(k))}</span>
              <span role="cell" class="as-upd">${a.updatedAt ? esc(ago(a.updatedAt)) : ''}${a.updatedBy ? `<small>${esc(firstName(a.updatedBy))}</small>` : ''}</span>
              <span role="cell" class="as-acts">${assetActions(a)}</span></div>`; }).join('')}</div>`;
  const hadFocus = document.activeElement && document.activeElement.id === 'asQ';
  pg.innerHTML = `<div class="page-head">
      <button class="btn icon" data-aclose aria-label="Back to the board" title="Back to the board">${icon('left')}</button>
      <div class="t"><div class="crumb">${icon('folder')}Google Drive</div><h2 class="as-title">Assets</h2></div>
      <button class="btn primary" data-aadd>${icon('plus')}<span class="lbl">Add asset</span></button>
    </div>
    <div class="as-bar">
      <div class="search as-search"><svg class="i"><use href="#i-search"/></svg><label class="sr" for="asQ">Search assets</label><input id="asQ" placeholder="Search assets…" dir="auto" autocomplete="off" value="${esc(asQuery)}"></div>
      <div class="as-chips" role="group" aria-label="Filter by type">${chips.map(([k, l, n]) => `<button class="fchip ${asKind === k ? 'on' : ''}" data-akind="${esc(k)}" aria-pressed="${asKind === k}">${k ? assetIcon(k, 'xs') : ''}${esc(l)} <span class="n">${n}</span></button>`).join('')}</div>
      <div class="seg" role="group" aria-label="View"><button data-aview="grid" class="${asView === 'grid' ? 'on' : ''}" aria-pressed="${asView === 'grid'}" title="Grid view">${icon('grid')}<span class="sr">Grid view</span></button><button data-aview="list" class="${asView === 'list' ? 'on' : ''}" aria-pressed="${asView === 'list'}" title="List view">${icon('list')}<span class="sr">List view</span></button></div>
    </div>
    <div class="as-body">${body}</div>`;
  const qi = $('#asQ', pg);
  if (hadFocus) { qi.focus(); qi.setSelectionRange(qi.value.length, qi.value.length); }
  qi.oninput = () => { asQuery = qi.value; renderAssets(); };
  pg.onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    if ('aclose' in d) closePage();
    else if ('aadd' in d) editAsset(null);
    else if ('akind' in d) { asKind = d.akind; renderAssets(); }
    else if (d.aview) { asView = d.aview; try { localStorage.setItem(VIEW_KEY, asView); } catch (_) { /* storage unavailable */ } renderAssets(); }
    else if (d.aedit) editAsset(d.aedit);
    else if (d.adel) removeAsset(d.adel);
    else if (d.acopy) copyAssetLink(d.acopy);
  };
}
async function copyAssetLink(id) {
  const a = assetById(id);
  if (!a) return;
  try { await navigator.clipboard.writeText(a.url); toast('Link copied', 'copy'); } catch (_) { toast('Could not copy. Open the asset and copy the link from the address bar.', 'x'); }
}
function editAsset(id) {
  const a = id ? assetById(id) : null;
  if (id && !a) return;
  const guess = (url, name) => assetKindLabel(assetKind(url, name));
  modal(`<h3>${a ? 'Edit asset' : 'Add asset'}</h3>
    <div class="row"><label for="asN">Name</label><input class="in" id="asN" dir="auto" value="${esc(a ? a.name : '')}" placeholder="e.g. Tender templates"></div>
    <div class="row"><label for="asU">Google Drive link</label><input class="in" id="asU" value="${esc(a ? a.url : '')}" placeholder="https://drive.google.com/drive/folders/…" inputmode="url" autocomplete="off"></div>
    <div class="row"><label for="asK">Type</label><div class="as-kind"><span id="asIco"></span><select class="in" id="asK">
      <option value="auto">Detect from the link (${esc(guess(a ? a.url : '', a ? a.name : ''))})</option>
      ${ASSET_KINDS.map(([k, l]) => `<option value="${k}" ${a && a.kind === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
      <small class="as-hint">Folder, Google Sheets, Docs and Slides links are detected. For an uploaded file (drive.google.com/file/…) end the name with .xlsx, .docx, .pdf… or pick the type.</small></div>
    <div class="row"><label for="asNote">Note (optional)</label><input class="in" id="asNote" dir="auto" value="${esc(a ? a.note : '')}" placeholder="What is inside, who uses it"></div>
    <div class="acts">${a ? `<a class="btn" href="${esc(a.url)}" target="_blank" rel="noopener" style="margin-right:auto">${icon('ext')}Open</a>` : ''}<button class="btn" data-close>Cancel</button><button class="btn primary" id="asOk">${a ? 'Save' : 'Add asset'}</button></div>`, () => {
    const upd = () => {
      const k = $('#asK').value, url = $('#asU').value.trim(), name = $('#asN').value.trim();
      $('#asK').options[0].textContent = `Detect from the link (${guess(url, name)})`;
      $('#asIco').innerHTML = assetIcon(k === 'auto' ? assetKind(url, name) : k, 'sm');
    };
    upd();
    $('#asU').oninput = upd; $('#asN').oninput = upd; $('#asK').onchange = upd;
    $('#asOk').onclick = async () => {
      const name = $('#asN').value.trim(), url = $('#asU').value.trim();
      if (!name) return $('#asN').focus();
      if (!/^https:\/\/\S+$/.test(url)) { toast('Paste the full link (https://…)', 'x'); return $('#asU').focus(); }
      const v = { name, url, kind: $('#asK').value, note: $('#asNote').value.trim() };
      closeModal();
      const r = await act(() => (a ? dl.updateAsset(a.id, v) : dl.addAsset(v)));
      if (r.ok) toast(a ? 'Asset saved' : `<b>${esc(name)}</b> added`, 'folder');
    };
  });
}
async function removeAsset(id) {
  const a = assetById(id);
  if (!a || !confirm(`Remove “${a.name}” from Assets? The file or folder stays in Google Drive.`)) return;
  const r = await act(() => dl.deleteAsset(id));
  if (r.ok) toast(`${esc(a.name)} removed`);
}

/* ---------------- sheets ---------------- */
function sheet(id) {
  $$('.sheet').forEach((s) => s.classList.toggle('show', s.id === id));
  if (id === 'mailSheet') renderMailSheet();
  if (id === 'remSheet') renderRemSheet();
  if (id === 'teamSheet') { renderTeamSheet(); if (S && S.mode === 'supabase') refresh(true).catch(() => {}); }
  if (id === 'callSheet') calls.renderSheet();
  if (id === 'chatSheet') chat.render();
  if (id === 'musicSheet') music?.open();
  $('#scrim').classList.toggle('show', !!id || !!cur || assetsOpen);
}

/* ---- email intake ---- */
const pillFor = (outcome) => (outcome === 'applied' || outcome === 'review' ? 'pill o' : 'pill');
function reviewHTML(r) {
  const cands = r.candidates.map((c) => `<button class="btn sm" data-assign="${esc(r.id)}" data-pid="${esc(c.pid)}">This is: ${esc(c.title)}</button>`).join('');
  return `<div class="review-item">
    <div class="subj ar" dir="rtl">${esc(r.subject)}</div>
    <div class="from">${esc(r.from)} · ${ago(r.at)}</div>
    <div>${esc(r.summary)}</div>
    <div>${r.reasons.map((x) => `<span class="pill">${esc(REVIEW_REASON_LABELS[x] || x)}</span>`).join(' ')}</div>
    ${r.excerpt ? `<div class="snip ar" dir="rtl">${esc(r.excerpt)}</div>` : ''}
    <div class="review-acts">${cands}<button class="btn sm" data-newp="${esc(r.id)}">New project</button><button class="btn sm ghost" data-dismiss="${esc(r.id)}">Not a tender</button>${r.webLink ? `<a class="btn sm ghost" href="${esc(r.webLink)}" target="_blank" rel="noopener">Open email</a>` : ''}</div>
  </div>`;
}
function renderMailSheet() {
  const sh = $('#mailSheet');
  const m = S.mail, admin = isAdmin();
  sh.innerHTML = `<div class="sheet-head"><span style="color:var(--accent)">${icon('mail')}</span><h2>Email intake</h2><button class="btn icon" data-x aria-label="Close">${icon('x')}</button></div>
  <div class="sheet-body">
    <div class="kv">
      <label for="mAddr">Mailbox</label><input class="in" id="mAddr" value="${esc(m.address)}" ${admin ? '' : 'readonly'}>
      <label for="mSubj">Subject contains</label><input class="in ar" id="mSubj" value="${esc(m.subject)}" dir="rtl" ${admin ? '' : 'readonly'}>
      <label>Hourly auto-sync</label><div><button class="switch ${m.hourly ? 'on' : ''}" id="mHourly" aria-label="Hourly auto-sync" aria-pressed="${m.hourly}" ${admin ? '' : 'disabled'}></button></div>
      <label>Last sync</label><span style="font:500 12.5px var(--mono)">${m.lastSync ? fmtDT(m.lastSync) : 'never'}</span>
    </div>
    <button class="btn primary" id="mSync" style="width:100%;justify-content:center">${icon('sync')}Read inbox now</button>
    <div class="scan ${syncing ? 'on' : ''}" id="scanBar"><i></i></div>
    <div class="section-label">Needs review · ${m.reviews.length}</div>
    ${m.reviews.length ? m.reviews.map(reviewHTML).join('') : '<div class="empty">Nothing waiting for review.</div>'}
    <div class="section-label">How emails are read</div>
    <div style="font-size:13px;color:var(--ink-2);display:grid;gap:6px;margin-bottom:8px">
      <div>Every hour the tenders mailbox (Inbox and Sent) is read.</div>
      <div>Newsletters and automatic replies are skipped.</div>
      <div>Claude reads each remaining email and fills in a form; the app checks it and updates the board.</div>
      <div>Anything uncertain waits here in Needs review.</div>
    </div>
    <div class="section-label">Recent emails</div>
    ${m.log.length ? m.log.map((l) => `<div class="mail ${l.outcome === 'review' ? 'pending' : ''}"><div class="subj ar" dir="rtl">${esc(l.subject)}</div><div class="from">${esc(l.from || '')}</div>
      <div class="res"><span class="${pillFor(l.outcome)}">${esc(OUTCOME_LABELS[l.outcome] || l.outcome)}</span><span>${esc(l.label || '')}</span>${l.pid ? `<button class="btn sm ghost" data-open="${esc(l.pid)}" style="margin-left:auto">Open ${icon('ext')}</button>` : ''}</div></div>`).join('') : '<div class="empty">No emails read yet.</div>'}
    <div class="section-label">Recent runs</div>
    ${m.runs.length ? m.runs.map((r) => `<div style="font-size:12.5px;color:var(--muted);margin-bottom:4px">${fmtDT(r.at)} · ${esc(r.trigger)} · ${r.fetched} read · ${r.created} new · ${r.updated} updated${r.review ? ` · ${r.review} for review` : ''}</div>`).join('') : '<div class="empty">No runs yet.</div>'}
  </div>`;
  $('[data-x]', sh).onclick = () => sheet(null);
  $('#mSync').onclick = () => syncMail();
  if (admin) {
    $('#mAddr').onchange = (e) => act(() => dl.updateSettings({ address: e.target.value.trim() }));
    $('#mSubj').onchange = (e) => act(() => dl.updateSettings({ subject: e.target.value.trim() }));
    $('#mHourly').onclick = () => act(() => dl.updateSettings({ hourly: !m.hourly }));
  }
  sh.onclick = async (e) => {
    const o = e.target.closest('[data-open]');
    if (o) { sheet(null); openProject(o.dataset.open); return; }
    const a = e.target.closest('[data-assign]');
    if (a) { const r = await act(() => dl.resolveReview(a.dataset.assign, { action: 'assign', projectId: a.dataset.pid })); if (r.ok) { toast('Email added to the project'); flash(a.dataset.pid); } return; }
    const n = e.target.closest('[data-newp]');
    if (n) { const r = await act(() => dl.resolveReview(n.dataset.newp, { action: 'new' })); if (r.ok) { toast('New project created from the email'); if (r.value && r.value.projectId) flash(r.value.projectId); } return; }
    const d = e.target.closest('[data-dismiss]');
    if (d) { const r = await act(() => dl.resolveReview(d.dataset.dismiss, { action: 'dismiss' })); if (r.ok) toast('Marked as not a tender', 'mail'); }
  };
}
async function syncMail() {
  if (syncing) return;
  syncing = true;
  $('#syncBtn').classList.add('spin');
  repaintScan();
  try {
    const r = await dl.syncMailNow();
    toast(r.read
      ? `Email sync: <b>${r.read}</b> read · ${r.created} new · ${r.updated} updated${r.review ? ` · ${r.review} need review` : ''}`
      : 'Inbox up to date, no new emails', 'mail', 4200);
    if (r.created && 'Notification' in window && Notification.permission === 'granted') {
      new Notification('Redcon: new tender' + (r.created > 1 ? 's' : ''), { body: `${r.created} new project${r.created > 1 ? 's' : ''} added to Unassigned` });
    }
  } catch (err) {
    toast(esc(err.message || 'Email sync failed'), 'x', 5000);
  } finally {
    syncing = false;
    $('#syncBtn').classList.remove('spin');
  }
  await refresh(true);
}
function repaintScan() { const sc = $('#scanBar'); if (sc) sc.classList.toggle('on', syncing); }

/* ---- reminders sheet ---- */
function renderRemSheet() {
  const sh = $('#remSheet');
  const perm = ('Notification' in window) ? Notification.permission : 'unsupported';
  const up = [...S.projects.flatMap((p) => p.notifications.map((n) => ({ n, p }))), ...S.reminders.map((n) => ({ n, p: null }))].sort((a, b) => a.n.at - b.n.at);
  sh.innerHTML = `<div class="sheet-head"><span style="color:var(--accent)">${icon('bell')}</span><h2>Reminders</h2><button class="btn icon" data-x aria-label="Close">${icon('x')}</button></div>
  <div class="sheet-body">
    <div class="folder" style="margin-bottom:16px"><span style="flex:1;font-size:13px">Notifications on this computer: <b>${perm === 'granted' ? 'allowed' : perm === 'denied' ? 'blocked in browser settings' : perm === 'default' ? 'not allowed yet' : 'not supported'}</b></span>${perm === 'default' || (S.mode === 'supabase' && pushSupported()) ? '<button class="btn sm primary" id="rPerm">Allow</button>' : ''}<button class="btn sm" id="rTest">Test</button></div>
    <div class="invite-box">
      <div style="font-weight:600;margin-bottom:12px">New reminder</div>
      <div class="formgrid">
        <div class="full"><label class="lbl-sm" for="rMsg">Message</label><input class="in" id="rMsg" placeholder="e.g. Submit pricing for 2026/104" dir="auto"></div>
        <div class="full"><label class="lbl-sm" for="rProj">Project</label><select class="in" id="rProj"><option value="">General (no project)</option>${S.projects.map((p) => `<option value="${p.id}">${esc(p.title)}</option>`).join('')}</select></div>
        <div><label class="lbl-sm" for="rAt">When</label><input class="in" type="datetime-local" id="rAt" value="${localDT(Date.now() + HOUR)}"></div>
        <div><label class="lbl-sm" for="rRep">Repeat</label><select class="in" id="rRep"><option value="none">Once</option><option value="hourly">Every hour</option><option value="daily">Every day</option><option value="weekly">Every week</option></select></div>
        <div class="full"><span class="lbl-sm">Send to</span>${recipPicker('rTo', ['all'], true)}</div>
        <label class="chk-row full"><input type="checkbox" id="rEmail" checked>Also send by email</label>
      </div>
      <div style="display:flex;gap:8px"><button class="btn" id="rNow" style="flex:1;justify-content:center">${icon('send')}Send now</button><button class="btn primary" id="rAdd" style="flex:1;justify-content:center">${icon('bell')}Schedule reminder</button></div>
    </div>
    <div class="section-label">Upcoming · ${up.length}</div>
    ${up.length ? up.map(({ n, p }) => remRow(n, p, p ? `data-delp="${esc(p.id)}" data-n="${esc(n.id)}"` : `data-delg="${esc(n.id)}"`)).join('') : '<div class="empty">Nothing scheduled.</div>'}
    <div class="section-label">Recently sent</div>
    ${S.sentLog.length ? S.sentLog.slice(0, 10).map((l) => `<div class="sent"><span style="color:var(--accent)">${icon('check')}</span><div class="b"><b style="font-weight:500" dir="auto">${esc(l.msg)}</b><small>to ${esc(l.names.join(', '))}${l.email ? ' · ' + l.email + ' email' + (l.email > 1 ? 's' : '') : ''} · ${fmtDT(l.at)}</small></div></div>`).join('') : '<div class="empty">No reminders sent yet.</div>'}
  </div>`;
  $('[data-x]', sh).onclick = () => sheet(null);
  const rp = $('#rPerm');
  if (rp) rp.onclick = () => (S.mode === 'supabase' && pushSupported() ? enablePushUI() : Notification.requestPermission().then(() => renderRemSheet()));
  $('#rTest').onclick = async () => {
    await dl.sendTestNotification().catch((err) => toast(esc(err.message), 'x'));
    if (S.mode === 'supabase') notify('Test reminder', 'Notifications are working for Redcon Tender Planning.');
  };
  const picks = bindPicker('rTo');
  $('#rProj').onchange = (e) => { const p = proj(e.target.value); if (p && !$('#rMsg').value) $('#rMsg').value = p.title.slice(0, 70); };
  const build = () => {
    const msg = $('#rMsg').value.trim();
    if (!msg) { toast('Write a reminder message', 'x'); $('#rMsg').focus(); return null; }
    const to = picks();
    if (!to.length) { toast('Choose who gets the reminder', 'x'); return null; }
    return { msg, to, email: $('#rEmail').checked, projectId: $('#rProj').value || null, at: new Date($('#rAt').value).getTime(), repeat: $('#rRep').value };
  };
  $('#rNow').onclick = async () => {
    const b = build(); if (!b) return;
    const r = await act(() => dl.sendReminderNow({ projectId: b.projectId, msg: b.msg, to: b.to, email: b.email }));
    if (r.ok) toast(`Reminder sent to <b>${esc(r.value.names.join(', ') || 'nobody')}</b>${r.value.emails ? ' · email' : ''}`, 'bell', 5000);
  };
  $('#rAdd').onclick = async () => {
    const b = build(); if (!b) return;
    const r = await act(() => dl.addReminder(b));
    if (r.ok) toast(`Reminder scheduled for <b>${fmtDT(b.at)}</b>`, 'bell');
  };
  sh.onclick = (e) => {
    const o = e.target.closest('[data-open]');
    if (o) { sheet(null); curTab = 'notifications'; openProject(o.dataset.open); return; }
    const d = e.target.closest('[data-delp],[data-delg]');
    if (!d) return;
    act(() => dl.deleteReminder(d.dataset.delg || d.dataset.n));
  };
}

/* ---- team sheet ---- */
function personFormHTML(pre) {
  return `<div class="formgrid">
    <div class="full"><label class="lbl-sm" for="${pre}Name">Name</label><input class="in" id="${pre}Name" placeholder="Eng. Name Surname" dir="auto" autocomplete="off"></div>
    <div class="full"><label class="lbl-sm" for="${pre}Email">Email <span style="font-weight:400">(needed to sign in)</span></label><input class="in" id="${pre}Email" type="email" placeholder="name@redcon.example" autocomplete="off"></div>
    <div><label class="lbl-sm" for="${pre}Role">Access</label><select class="in" id="${pre}Role"><option value="engineer">Planning engineer</option><option value="admin">Admin</option></select></div>
    <label class="chk-row" style="align-self:end"><input type="checkbox" id="${pre}Col" checked>Give them a board column</label>
  </div>`;
}
const PERSON_ERRORS = {
  missing_name: "Write the engineer's name",
  invalid_email: 'That email address does not look right',
  duplicate_email: 'That email is already on the team',
};
async function submitPerson(pre) {
  const name = $('#' + pre + 'Name').value.trim(), email = $('#' + pre + 'Email').value.trim();
  let res;
  try {
    res = await dl.addPerson({ name, email, role: $('#' + pre + 'Role').value, hasColumn: $('#' + pre + 'Col').checked });
  } catch (err) {
    toast(esc(err.message), 'x', 5000);
    return false;
  }
  if (!res.ok) {
    toast(PERSON_ERRORS[res.error] || 'Could not add the engineer', 'x');
    const field = res.error === 'missing_name' ? 'Name' : 'Email';
    $('#' + pre + field).focus();
    return false;
  }
  await refresh(true);
  const u = userById(res.id);
  const nm = u ? u.name : name;
  toast(email
    ? `<b>${esc(nm)}</b> added. They can sign in with ${esc(email.toLowerCase())} ("New here? Create an account")`
    : `<b>${esc(nm)}</b> added to the planning team`, 'user');
  return true;
}
function memberStats(u) {
  const c = colOfUser(u.id);
  const ps = c ? S.projects.filter((p) => p.columnId === c.id) : [];
  return {
    active: ps.length,
    week: ps.filter((p) => p.due && daysUntil(p.due) >= 0 && daysUntil(p.due) <= 7).length,
    late: ps.filter((p) => p.due && daysUntil(p.due) < 0 && !p.tags.includes('sub')).length,
  };
}
function renderTeamSheet() {
  const sh = $('#teamSheet');
  if (!sh.classList.contains('show')) return;
  const order = S.users;
  sh.innerHTML = `<div class="sheet-head"><span style="color:var(--accent)">${icon('users')}</span><h2>Team</h2><button class="btn icon" data-x aria-label="Close">${icon('x')}</button></div>
  <div class="sheet-body">
    ${(S.accessRequests || []).length ? `<div class="team-sec">
      <div class="sec-h"><div><h3>Waiting for access</h3><small>These people created an account. They see nothing until you let them in.</small></div></div>
      <div class="members">${S.accessRequests.map((r) => `<div class="member"><div class="b"><b>${esc(r.email)}</b><small>Signed up ${esc(new Date(r.at).toLocaleString())}</small></div>
        <div class="acts"><button class="btn sm primary" data-approve="${esc(r.id)}">Let in</button><button class="btn ghost sm" data-dismiss="${esc(r.id)}">Dismiss</button></div></div>`).join('')}</div>
    </div>` : ''}
    <div class="team-sec">
      <div class="sec-h"><div><h3>Planning team</h3><small>${S.users.length} engineer${S.users.length !== 1 ? 's' : ''} · drag or use the arrows to reorder. The board columns follow this order.</small></div></div>
      <div class="invite-box">
        <div style="font-weight:600;margin-bottom:12px">Add a planning engineer</div>
        ${personFormHTML('t')}
        <button class="btn primary" id="tSend" style="width:100%;justify-content:center">${icon('plus')}Add engineer</button>
      </div>
      <div class="members">
    ${order.map((u, ix) => { const st = memberStats(u); return `<div class="member" draggable="true" data-mid="${esc(u.id)}"><span class="grip" title="Drag to reorder" aria-hidden="true">${icon('grip')}</span><span class="mv"><button class="btn ghost icon sm" data-up="${esc(u.id)}" ${ix === 0 ? 'disabled' : ''} aria-label="Move ${esc(u.name)} up" title="Move up">${icon('up1')}</button><button class="btn ghost icon sm" data-down="${esc(u.id)}" ${ix === order.length - 1 ? 'disabled' : ''} aria-label="Move ${esc(u.name)} down" title="Move down">${icon('chev')}</button></span>${avatar(u)}
      <div class="b"><b dir="auto">${esc(u.name)} ${u.role === 'admin' ? '<span class="pill o">admin</span>' : ''}${u.leader ? `<span class="lead-tag">${icon('crown')}Leader</span>` : ''}${me().id === u.id ? '<span class="pill">you</span>' : ''}</b>
        <small>${u.email ? esc(u.email) : 'No email, not signed in'}</small>
        <small>${st.active} project${st.active !== 1 ? 's' : ''}${st.late ? ` · <span style="color:var(--danger)">${st.late} overdue</span>` : ''}${colOfUser(u.id) ? '' : ' · no board column'}</small></div>
      <div class="acts">
        <button class="btn ghost icon sm" data-edit="${esc(u.id)}" aria-label="Edit profile" title="Edit profile">${icon('edit')}</button>
        ${u.id !== me().id ? `<button class="btn ghost icon sm" data-rm="${esc(u.id)}" aria-label="Remove" title="Remove from team">${icon('trash')}</button>` : ''}
      </div></div>`; }).join('')}
      </div>
    </div>
    <div class="team-sec second">
      <div class="sec-h"><div><h3>Tender team</h3><small>Private and public tender engineers we work with</small></div></div>
    <div id="ttList">${(S.tenderTeam || []).map((t) => `<div class="tt-row">
      <input class="in" data-tt="${esc(t.id)}" data-f="name" value="${esc(t.name)}" aria-label="Name">
      <input class="in ar" dir="rtl" data-tt="${esc(t.id)}" data-f="ar" value="${esc(t.ar || '')}" placeholder="الاسم بالعربي" aria-label="Name in Arabic, used to read emails">
      <select class="in" data-tt="${esc(t.id)}" data-f="type" aria-label="Public or private"><option value="private" ${t.type === 'private' ? 'selected' : ''}>Private</option><option value="public" ${t.type === 'public' ? 'selected' : ''}>Public</option></select>
      <button class="btn ghost icon sm" data-ttrm="${esc(t.id)}" aria-label="Remove ${esc(t.name)}">${icon('trash')}</button></div>`).join('')}</div>
    <button class="btn sm" id="ttAdd" style="margin-top:8px">${icon('plus')}Add tender engineer</button>
    <p style="font-size:12px;color:var(--muted);margin:8px 0 0">The Arabic name is how emails are matched to a tender engineer.</p>
    </div>
  </div>`;
  $('[data-x]', sh).onclick = () => sheet(null);
  $('#tSend').onclick = () => submitPerson('t');
  $('#ttList').onchange = (e) => {
    const el = e.target.closest('[data-tt]');
    if (!el) return;
    const patch = { [el.dataset.f]: el.value.trim() };
    if (el.dataset.f === 'type') patch.type = el.value;
    act(() => dl.updateTenderMember(el.dataset.tt, patch));
  };
  $('#ttAdd').onclick = async () => {
    const r = await act(() => dl.addTenderMember({ name: 'Eng. ', ar: '', type: 'public' }));
    if (r.ok) { const ins = $$('#ttList [data-f="name"]'); if (ins.length) ins[ins.length - 1].focus(); }
  };
  // drag rows to reorder, arrows, edit and remove
  let dragId = null;
  const reorder = (ids) => act(() => dl.reorderPeople(ids));
  $$('.member[data-mid]', sh).forEach((row) => {
    row.addEventListener('dragstart', (e) => { dragId = row.dataset.mid; row.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; });
    row.addEventListener('dragend', () => { row.classList.remove('dragging'); $$('.member.drop-a,.member.drop-b', sh).forEach((x) => x.classList.remove('drop-a', 'drop-b')); });
    row.addEventListener('dragover', (e) => {
      e.preventDefault();
      const r = row.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2;
      $$('.member.drop-a,.member.drop-b', sh).forEach((x) => x.classList.remove('drop-a', 'drop-b'));
      row.classList.add(after ? 'drop-b' : 'drop-a');
    });
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      if (!dragId || dragId === row.dataset.mid) return;
      const r = row.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2;
      const ids = S.users.map((u) => u.id).filter((x) => x !== dragId);
      let i = ids.indexOf(row.dataset.mid);
      ids.splice(after ? i + 1 : i, 0, dragId);
      reorder(ids);
    });
  });
  sh.onclick = (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    const d = t.dataset;
    if (d.up || d.down) {
      const id = d.up || d.down, i = S.users.findIndex((x) => x.id === id), j = i + (d.up ? -1 : 1);
      if (j < 0 || j >= S.users.length) return;
      const ids = S.users.map((u) => u.id);
      [ids[i], ids[j]] = [ids[j], ids[i]];
      reorder(ids);
      return;
    }
    if (d.approve) approveAccess(d.approve);
    if (d.dismiss) dismissAccess(d.dismiss);
    if (d.edit) editProfile(d.edit);
    if (d.rm) removeMember(d.rm);
    if (d.ttrm) removeTender(d.ttrm);
  };
}
async function approveAccess(id) {
  const r = (S.accessRequests || []).find((x) => x.id === id);
  if (!r) return;
  const res = await act(() => dl.addPerson({ email: r.email, role: 'engineer', hasColumn: false }));
  if (!res.ok) return;
  if (res.value && res.value.ok === false) {
    if (res.value.error !== 'duplicate_email') return toast(`Could not add ${esc(r.email)}`, 'x');
    await act(() => dl.dismissAccessRequest(id));
    return toast(`${esc(r.email)} is already on the team`);
  }
  toast(`${esc(r.email)} can now use the board. To give them a column, use Add engineer on the board.`, 'check', 5000);
}
async function dismissAccess(id) {
  const r = (S.accessRequests || []).find((x) => x.id === id);
  if (!r || !confirm(`Dismiss ${r.email}? They keep their login but still see nothing.`)) return;
  const res = await act(() => dl.dismissAccessRequest(id));
  if (res.ok) toast(`${esc(r.email)} dismissed`);
}
async function removeMember(id) {
  const u = userById(id);
  if (!u || id === me().id) return;
  if (!confirm(`Remove ${u.name} from the team? Their projects move to Unassigned.`)) return;
  const r = await act(() => dl.removePerson(id));
  if (r.ok) toast(`${esc(u.name)} removed`);
}
async function removeTender(id) {
  const t = tenderById(id);
  if (!t || !confirm(`Remove ${t.name} from the tender team?`)) return;
  const r = await act(() => dl.removeTenderMember(id));
  if (r.ok) toast(`${esc(t.name)} removed from the tender team`);
}

/* ---- profile ---- */
function editProfile(id) {
  const u = userById(id);
  if (!u) return;
  const admin = isAdmin();
  if (!(admin || id === me().id)) return;
  const st = memberStats(u), self = id === me().id;
  let color = u.color;
  modal(`<div class="prof-head"><span id="pfAv">${avatar(u, 'lg')}</span><div><h3 dir="auto">${esc(u.name)}</h3><small>${esc(u.email)} · ${u.role === 'admin' ? 'Admin' : 'Engineer'}</small></div></div>
    <div class="stats"><div><b>${st.active}</b><small>Projects</small></div><div><b>${st.week}</b><small>Due this week</small></div><div><b style="${st.late ? 'color:var(--danger)' : ''}">${st.late}</b><small>Overdue</small></div></div>
    <div class="formgrid">
      <div class="full"><label class="lbl-sm" for="pfName">Full name</label><input class="in" id="pfName" value="${esc(u.name)}" dir="auto"></div>
      <div><label class="lbl-sm" for="pfEmail">Email</label><input class="in" id="pfEmail" type="email" value="${esc(u.email)}" ${admin ? '' : 'disabled'}></div>
      ${admin && !self ? `<div><label class="lbl-sm" for="pfRole">Access</label><select class="in" id="pfRole"><option value="engineer" ${u.role === 'engineer' ? 'selected' : ''}>Engineer</option><option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Admin</option></select></div>` : ''}
      ${admin ? `<label class="chk-row full lead-chk"><input type="checkbox" id="pfLead" ${u.leader ? 'checked' : ''}>${icon('crown')}Team leader <small>One person who oversees every project and date and assigns the work. They get no column and no projects of their own.</small></label>` : ''}
      <div class="full"><span class="lbl-sm">Avatar colour</span><div class="swatches" id="pfSw">${COLORS.map((c) => `<button type="button" data-c="${esc(c)}" class="${c === u.color ? 'on' : ''}" style="background:${safeColor(c)}" aria-label="Colour ${c}"></button>`).join('')}</div></div>
    </div>
    <span class="lbl-sm">Notifications</span>
    <label class="chk-row"><input type="checkbox" id="pfBr" ${u.prefs.browser ? 'checked' : ''}>Desktop / browser notifications</label>
    <label class="chk-row"><input type="checkbox" id="pfEm" ${u.prefs.email ? 'checked' : ''}>Reminders by email</label>
    <div class="acts" style="margin-top:14px"><button class="btn" data-close>Cancel</button><button class="btn primary" id="pfSave">Save profile</button></div>`, () => {
    $('#pfSw').onclick = (e) => {
      const b = e.target.closest('[data-c]');
      if (!b) return;
      color = b.dataset.c;
      $$('#pfSw button').forEach((x) => x.classList.toggle('on', x === b));
      $('#pfAv .avatar').style.background = color;
    };
    $('#pfSave').onclick = async () => {
      const n = $('#pfName').value.trim();
      if (!n) return $('#pfName').focus();
      const em = $('#pfEmail').value.trim();
      if (admin && em && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) return toast('Enter a valid email address', 'x');
      const patch = { name: n, color, prefs: { browser: $('#pfBr').checked, email: $('#pfEm').checked } };
      if (admin) { patch.email = em; if ($('#pfRole')) patch.role = $('#pfRole').value; }
      const lead = $('#pfLead') ? $('#pfLead').checked : !!u.leader;
      closeModal();
      const r = await act(async () => {
        await dl.updatePerson(id, patch);
        if (lead !== !!u.leader) await dl.setLeader(lead ? id : null);
      });
      if (r.ok) toast(lead !== !!u.leader ? (lead ? `<b dir="auto">${esc(n)}</b> is now the team leader` : 'No team leader now') : 'Profile saved', lead !== !!u.leader ? 'crown' : 'check');
    };
  });
}

/* ---- tenders folder (main link) ---- */
function folderSettings() {
  const admin = isAdmin();
  const root = S.folders.root || '';
  modal(`<h3>Tenders folder</h3>
    <p style="margin:-6px 0 14px;color:var(--muted);font-size:13px">Each project's folder link is kept under this main SharePoint or OneDrive folder.</p>
    <div class="row"><label for="dRoot">Main tenders folder link (SharePoint or OneDrive)</label><input class="in" id="dRoot" value="${esc(root)}" placeholder="https://company.sharepoint.com/…" ${admin ? '' : 'readonly'}></div>
    <div class="acts">${root ? `<a class="btn" href="${esc(root)}" target="_blank" rel="noopener" style="margin-right:auto">${icon('ext')}Open folder</a>` : ''}<button class="btn" data-close>Cancel</button>${admin ? '<button class="btn primary" id="dOk">Save</button>' : ''}</div>`, () => {
    const ok = $('#dOk');
    if (ok) ok.onclick = async () => {
      const v = $('#dRoot').value.trim();
      if (v && !/^https:\/\//.test(v)) return toast('Paste the full folder link (https://…)', 'x');
      closeModal();
      const r = await act(() => dl.updateSettings({ folderRoot: v }));
      if (r.ok) toast('Tenders folder saved', 'folder');
    };
  });
}

/* ---- notifications on this device ---- */
async function enablePushUI() {
  try {
    const r = await enablePush(dl);
    if (r === 'enabled') toast('Notifications are on for this device', 'bell');
    else if (r === 'denied') toast('Notifications are blocked in this browser', 'x');
    else toast('This browser cannot send notifications', 'x');
  } catch (err) {
    toast(esc(err.message || 'Could not turn on notifications'), 'x', 5000);
  }
  renderHeader();
}

/* ---- add engineer / add person ---- */
function addColumn() {
  const free = S.users.filter((u) => u.role === 'engineer' && !u.leader && !colOfUser(u.id));
  modal(`<h3>Add engineer</h3>
    ${free.length ? `<span class="lbl-sm">Team members without a column</span><div class="recips" style="margin-bottom:16px">${free.map((u) => `<button data-existing="${esc(u.id)}">${avatar(u, 'sm')}${esc(u.name)}</button>`).join('')}</div><span class="lbl-sm">Or add someone new</span>` : ''}
    ${personFormHTML('m')}
    <div class="acts"><button class="btn" data-close>Cancel</button><button class="btn primary" id="mOk">${icon('plus')}Add engineer</button></div>`, () => {
    $$('[data-existing]').forEach((b) => {
      b.onclick = async () => {
        closeModal();
        const r = await act(() => dl.setColumn(b.dataset.existing, true));
        if (r.ok) { $board().scrollLeft = $board().scrollWidth; toast(`Column added for <b>${esc(userById(b.dataset.existing).name)}</b>`); }
      };
    });
    $('#mOk').onclick = async () => {
      if (await submitPerson('m')) { closeModal(); $board().scrollLeft = $board().scrollWidth; }
    };
  });
}

/* ---- "Me" menu ---- */
function bindMeMenu() {
  $('#meBtn').onclick = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const items = [['My profile', 'user', () => editProfile(me().id)], ['Assets', 'folder', openAssets]];
    if (isAdmin()) items.push(['Team', 'users', () => sheet('teamSheet')]);
    if (S.mode === 'supabase' && pushSupported()) items.push(['Turn on notifications on this device', 'bell', () => enablePushUI()]);
    if (S.mode === 'supabase') items.push(['Sign out', 'left', async () => { await dl.signOut(); location.reload(); }]);
    menu(r.right - 240, r.bottom + 8, items);
    $('#menu').style.minWidth = '240px';
  };
}

/* ---------------- static bindings & boot ---------------- */
function bindStatic() {
  bindBoardDrag();
  bindBoardClicks();
  bindSearch();
  bindMeMenu();
  bindViews();
  $('#mailBtn').onclick = () => sheet('mailSheet');
  $('#remBtn').onclick = () => sheet('remSheet');
  $('#callBtn').onclick = () => sheet('callSheet');
  $('#chatBtn').onclick = () => sheet('chatSheet');
  $('#pinBar').onclick = (e) => calls.onClick(e);
    $('#widgetBtn').onclick = () => toggleWidget();
  onWidgetMode((mode, kind) => {
    if (kind === 'blocked') toast(`Switched to ${mode === 'top' ? 'always on top' : 'behind other apps'}. Click the floating window button at the top of Redcon to open it again.`, 'pip', 7000);
    else toast(mode === 'top' ? 'Floating window now stays on top of other apps.' : 'Floating window now acts like a normal window: other apps can cover it. Click its taskbar icon to bring it back.', 'pip', 6000);
  });
  $('#assetsBtn').onclick = openAssets;
  $('#musicBtn').onclick = () => sheet('musicSheet');
  $('#teamBtn').onclick = () => sheet('teamSheet');
  $('#driveBtn').onclick = folderSettings;
  $('#syncBtn').onclick = () => syncMail();
  $('#newBtn').onclick = () => newProject(null);
  $('#resetBtn').onclick = async () => {
    if (!confirm('Reset the board to the demo data?')) return;
    const r = await act(() => dl.resetDemo());
    if (r.ok) toast('Demo data restored');
  };
  $('#scrim').onclick = () => {
    if ($('#modal').classList.contains('show')) return closeModal();
    if ($('.sheet.show')) return sheet(null);
    closePage();
  };
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if ($('#modal').classList.contains('show')) return closeModal();
    if ($('.sheet.show')) return sheet(null);
    if (cur || assetsOpen) closePage();
  });
  document.addEventListener('focusout', () => {
    setTimeout(() => { if (pendingRepaint && !isEditing($('#page')) && !isEditing($('#assetsPage')) && !isEditing(openSheetEl())) { pendingRepaint = false; repaintOverlays(); } }, 0);
  }, true);
  window.addEventListener('hashchange', route);
  window.addEventListener('resize', moveInk);
  window.addEventListener('resize', () => glidePill($('#views'), true));
  // tab widths change once the web font arrives: re-seat the pill without sliding
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => glidePill($('#views'), true)).catch(() => {});
  bindTips($board());
  watchBadges();
}

/** Loads the board and starts the UI. Resolves false when the signed-in email is not on the team. */
export async function startApp(layer) {
  dl = layer;
  // Google sends the browser back here after the Drive consent screen
  const driveParams = new URLSearchParams(location.search);
  const driveCode = driveParams.get('state') === 'drive' ? driveParams.get('code') : null;
  if (driveCode) history.replaceState(null, '', location.pathname);
  calls = calls || createCalls({ dl: layer, getS: () => S, toast, refresh, openWidget: () => toggleWidget(), repaint: () => renderBoard() });
  if (!chat) {
    chat = createChat({ dl: layer, getS: () => S, toast, enablePushUI, pushSupported });
    chat.bind({ show: () => sheet('chatSheet'), callPerson: (id) => calls.call(id) });
  }
  S = await dl.loadBoard();
  derive();
  if (!S.me) return false;
  if (driveCode) await finishDriveConnect(driveCode);
  noteAccessRequests();
  if (!music) music = createMusic({ dl: layer, toast, closeSheet: () => sheet(''), openSheet: () => sheet('musicSheet') });
  music.refresh().catch(() => {});   // shows any listen-together invitation waiting for this person
  if (!bound) {
    bound = true;
    bindStatic();
    dl.subscribe((evt) => {
      if (evt.type === 'FIRED' && evt.record) {
        notify(evt.record.title, evt.record.body);
        const pid = evt.record.projectId;
        if (widgetOpen()) widgetAlert({ title: evt.record.title, body: evt.record.body, action: pid ? 'Open' : '', onAction: () => pickFromWidget(pid) });
      }
      if (['music_listen_requests', 'music_links', 'board'].includes(evt.table)) music?.refresh().catch(() => {});
      scheduleRefresh();
    });
    setInterval(() => { if (S) updateSyncMeta(); }, 30000);
    // New join requests are not sent live; admins re-check every 2 minutes and when they come back to the tab.
    setInterval(() => { if (S && isAdmin() && S.mode === 'supabase' && !document.hidden) scheduleRefresh(); }, 120000);
    document.addEventListener('visibilitychange', () => { if (S && isAdmin() && S.mode === 'supabase' && !document.hidden) scheduleRefresh(); });
    setInterval(() => {
      // Demo mode has no cron: read the demo mailbox hourly while the page is open.
      if (S && S.mode === 'mock' && S.mail.hourly && S.mail.address && (!S.mail.lastSync || Date.now() - S.mail.lastSync >= HOUR)) syncMail();
    }, 60000);
  }
  renderBoard();
  calls.sync();
  chat.sync();
  route();
  clearWidgetPin(); // the window only ever opens from the button; drop the old auto-open setting
  return true;
}
