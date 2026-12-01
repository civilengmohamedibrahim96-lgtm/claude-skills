// Floating projects widget: a small always-on-top window (Document Picture-in-Picture in Chrome/Edge,
// a plain popup window elsewhere) that shows the active tenders as boxes side by side.
// All code runs in the main tab and paints into the widget's document, so the widget lives exactly as
// long as the main tab does and repaints on every board refresh (live updates included).
//
// Model in:  paintWidget({ items, role, people, missed, chat })   items = [{ id, title, dueLabel, rel, cls, eng:{name,color}|null, mine, unread }], soonest first
//   missed = [{ id, callerId, name, time, canCall }] unacknowledged missed calls (red count on the phone button)
//   chat   = { unread, convos:[{ id, name, first, color, all, unread, last }], messages(id) → [{ mine, who, text, time }] }
//   role 'engineer': the person's own tenders by default, with an All switch.
//   role 'leader':   the most urgent tenders across everyone (top URGENT_N), with an All switch.
// Events out: onPick(id) when a box is clicked.
// Alerts:     widgetAlert({ title, body, icon?, kind?:'ring'|'missed', action?, onAction?, action2?, onAction2? }) shows a banner on top
//             of the boxes: reminders, and calls (kind 'ring' shakes the window, 'missed' is red until dismissed).
import { esc, icon, safeColor, initials } from './lib/util.js';

const SCOPE_KEY = 'rendcon-widget-scope-v1';
const PIN_KEY = 'rendcon-widget-pin-v1';
const MODE_KEY = 'rendcon-widget-mode-v1';  // 'top' (always on top, PiP) | 'behind' (normal popup window)
const PLACE_KEY = 'rendcon-widget-place-v1';   // last size (and popup position) of the window
export const URGENT_N = 4;
let win = null;          // the widget window, while open
let model = { items: [], role: 'engineer' };
let onPick = () => {};
let onState = () => {};
let alertData = null;
let alertTimer = null;
let onPin = null;        // (personId) → pin / unpin for one-tap calling
let onCall = null;       // (personId) → rings that person (calls.js)
let callOpen = false;    // the people list under the phone button
let onAck = null;        // (callId|null) → acknowledge missed call(s)
let chatApi = null;      // { send(thread, text) → Promise<boolean>, read(thread) } (chat.js)
let chatOpen = false;    // the chat panel
let chatThread = null;   // open conversation: 'all' | person id | null = the list
let opening = false;
let onPinChange = () => {};
let showAll = false;     // false = the role's default scope (mine / most urgent)
try { showAll = localStorage.getItem(SCOPE_KEY) === 'all'; } catch (_) { showAll = false; }

const store = (k, v) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (_) { /* storage unavailable */ } };
const read = (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } };

/** 'top' keeps the window above every app (Chrome/Edge only); 'behind' is a normal window that other apps can cover. */
export const widgetMode = () => (read(MODE_KEY) === 'behind' || !pipSupported() ? 'behind' : 'top');
let onModeChange = () => {};
export function onWidgetMode(fn) { onModeChange = fn; }

/** Pinned = the window comes back by itself at the first click after the Redcon tab opens. */
export const widgetPinned = () => read(PIN_KEY) === '1';
export function setWidgetPinned(on) { store(PIN_KEY, on ? '1' : null); render(); onPinChange(on); }
export function onWidgetPin(fn) { onPinChange = fn; }

function place() {
  let p = null;
  try { p = JSON.parse(read(PLACE_KEY) || 'null'); } catch (_) { p = null; }
  const clamp = (v, lo, hi, dflt) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : dflt);
  return {
    w: clamp(p && p.w, 260, 1400, 620),
    h: clamp(p && p.h, 150, 1000, 240),
    x: p && Number.isFinite(p.x) ? Math.round(p.x) : null,
    y: p && Number.isFinite(p.y) ? Math.round(p.y) : null,
  };
}
function rememberPlace(w) {
  try {
    if (!w || !w.innerWidth) return;
    store(PLACE_KEY, JSON.stringify({ w: w.innerWidth, h: w.innerHeight, x: w.screenX, y: w.screenY }));
  } catch (_) { /* window gone */ }
}

export const pipSupported = () => 'documentPictureInPicture' in window;
export const widgetOpen = () => !!(win && !win.closed);

const CSS = `
:root{--bg:#E9E9E6;--surface:#fff;--surface-2:#F5F5F3;--line:#D8D8D3;--line-2:#C7C7C1;--ink:#111;--ink-2:#3A3A38;--muted:#74746F;
  --accent:#EE6A1F;--accent-soft:#FCE5D6;--danger:#C8321E;--danger-soft:#FBE3DF;--warn:#9C5A06;--warn-soft:#FDF0D8;--ok:#2E7D4F;
  --font:"IBM Plex Sans","IBM Plex Sans Arabic",system-ui,sans-serif}
*{box-sizing:border-box}
[hidden]{display:none!important}
html,body{margin:0;height:100%}
body{background:var(--bg);color:var(--ink);font:13px/1.35 var(--font);-webkit-font-smoothing:antialiased;display:flex;flex-direction:column;overflow:hidden}
button{font:inherit;color:inherit;cursor:pointer}
[dir=rtl]{font-family:"IBM Plex Sans Arabic","IBM Plex Sans",sans-serif}
svg.i{width:14px;height:14px;flex:none;stroke:currentColor;fill:none;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.wbar{flex:none;display:flex;align-items:center;gap:8px;padding:7px 10px;background:#161616;color:#F2F2EF}
.wbar b{font-weight:600;font-size:12.5px;letter-spacing:.01em}
.wbar .n{font-size:11px;color:#A9A9A4}
.wbar .grow{flex:1}
.wpin{border:0;background:transparent;color:#A9A9A4;width:26px;height:24px;border-radius:6px;display:grid;place-items:center}
.wpin:hover{background:#2A2A29;color:#F2F2EF}
.wpin[aria-pressed=true]{color:var(--accent)}
.wpin[aria-pressed=true] svg.i{fill:currentColor}
.wmode{border:1px solid #3A3A38;background:transparent;color:#C9C9C4;height:24px;border-radius:6px;padding:0 7px;font-size:11px;font-weight:500;display:inline-flex;align-items:center;gap:4px;white-space:nowrap}
.wmode:hover{background:#2A2A29;color:#F2F2EF}
.wmode svg.i{width:13px;height:13px}
.seg{display:flex;background:#2A2A29;border-radius:7px;padding:2px}
.seg button{border:0;background:transparent;color:#C9C9C4;font-size:11.5px;font-weight:500;padding:2px 9px;border-radius:5px}
.seg button[aria-pressed=true]{background:#F2F2EF;color:#111}
.walert{flex:none;margin:8px 8px 0;display:flex;align-items:center;gap:8px;padding:7px 10px;border-radius:9px;background:var(--accent-soft);border:1px solid #F6B38A;animation:pop .25s ease}
.walert .t{flex:1;min-width:0}
.walert .t b{display:block;font-size:12.5px}
.walert .t span{display:block;font-size:12px;color:var(--ink-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.walert button{border:1px solid var(--line-2);background:#fff;border-radius:6px;font-size:12px;padding:3px 9px}
.walert button.x{border:0;background:transparent;padding:2px;color:var(--muted)}
@keyframes pop{from{transform:translateY(-4px);opacity:0}}
.pins{display:flex;gap:4px}
.pin{position:relative;width:26px;height:26px;border-radius:50%;border:2px solid #2E7D4F;color:#fff;font-size:10px;font-weight:600;display:grid;place-items:center;padding:0}
.pin:hover{box-shadow:0 0 0 3px rgba(46,125,79,.45)}
.pin.ringing{animation:shake 1s ease infinite}
.pin .crown{position:absolute;top:-9px;right:-5px;font-style:normal;font-size:11px;color:#E8B007}
.phone{display:grid;place-items:center;width:30px;height:26px;border-radius:7px;border:0;background:#2E7D4F;color:#fff}
.phone svg.i{width:15px;height:15px}
.phone[aria-expanded=true]{background:#F2F2EF;color:#2E7D4F}
.bdg{position:absolute;top:-5px;right:-6px;min-width:16px;height:16px;padding:0 4px;border-radius:999px;background:var(--danger);color:#fff;font:600 10px/16px var(--font);text-align:center;box-shadow:0 0 0 2px #161616}
.phone,.chatb{position:relative}
.phone.missed{background:var(--danger)}
.chatb{display:grid;place-items:center;width:30px;height:26px;border-radius:7px;border:0;background:#2A2A29;color:#F2F2EF}
.chatb svg.i{width:15px;height:15px}
.chatb[aria-expanded=true]{background:#F2F2EF;color:#111}
.chatb .bdg{background:var(--accent)}
.cp-miss{display:flex;align-items:center;gap:8px;padding:6px 8px;background:var(--danger-soft);border-top:1px solid #F2C2BA;color:var(--danger)}
.cp-miss:first-child{border-top:0}
.cp-miss .cp-n{color:var(--ink)}
.cp-miss small{color:var(--danger);font-weight:600;white-space:nowrap}
.cp-miss button.ok{border:1px solid var(--danger);background:#fff;color:var(--danger);border-radius:7px;font-size:12px;font-weight:600;padding:3px 9px}
.wchat{flex:1;min-height:0;margin:8px;background:#fff;border:1px solid var(--line);border-radius:10px;display:flex;flex-direction:column;overflow:hidden;animation:pop .2s ease}
.wc-list{overflow:auto}
.wc-row{width:100%;display:flex;align-items:center;gap:8px;padding:6px 8px;border:0;border-top:1px solid var(--line);background:#fff;text-align:start}
.wc-row:first-child{border-top:0}
.wc-row:hover{background:var(--surface-2)}
.wc-row .av{width:24px;height:24px;font-size:9px}
.wc-row .av.all{background:#161616}
.wc-b{flex:1;min-width:0;display:flex;flex-direction:column}
.wc-b b{font-size:12.5px;font-weight:600}
.wc-b span{font-size:11.5px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wc-row.unread .wc-b span{color:var(--ink);font-weight:500}
.wc-n{min-width:18px;height:18px;padding:0 5px;border-radius:999px;background:var(--accent);color:#fff;font:600 10.5px/18px var(--font);text-align:center}
.wc-h{flex:none;display:flex;align-items:center;gap:6px;padding:5px 8px;border-bottom:1px solid var(--line)}
.wc-h button{border:0;background:transparent;padding:2px 4px;border-radius:5px;color:var(--ink-2)}
.wc-h button:hover{background:var(--surface-2)}
.wc-h b{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wc-h small{color:var(--muted);font-size:11px}
.wc-msgs{flex:1;min-height:0;overflow:auto;padding:6px 8px;display:flex;flex-direction:column;gap:4px;background:var(--surface-2)}
.wm{max-width:85%;align-self:flex-start;background:#fff;border:1px solid var(--line);border-radius:10px 10px 10px 3px;padding:4px 8px;font-size:12.5px;white-space:pre-wrap;overflow-wrap:anywhere}
.wm.me{align-self:flex-end;background:var(--accent-soft);border-color:#F6B38A;border-radius:10px 10px 3px 10px}
.wm i{display:block;font-style:normal;font-size:10.5px;font-weight:600;color:var(--muted)}
.wm small{display:block;font-size:10px;color:var(--muted);text-align:end}
.wc-f{flex:none;display:flex;gap:6px;padding:6px;border-top:1px solid var(--line)}
.wc-f input{flex:1;min-width:0;border:1px solid var(--line-2);border-radius:7px;padding:5px 8px;font:inherit}
.wc-f button{border:0;border-radius:7px;background:var(--accent);color:#fff;font-weight:600;font-size:12px;padding:0 10px;display:inline-flex;align-items:center;gap:4px}
.wcall{flex:none;margin:8px 8px 0;background:#fff;border:1px solid var(--line);border-radius:10px;max-height:46vh;overflow:auto;animation:pop .2s ease}
.cp-row{display:flex;align-items:center;gap:8px;padding:6px 8px;border-top:1px solid var(--line)}
.cp-row:first-child{border-top:0}
.cp-n{flex:1;min-width:0;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cp-n em{font-style:normal;font-size:10px;font-weight:600;color:#8A5A00;background:#FFF4D6;border-radius:999px;padding:1px 6px}
.cp-row .av{width:22px;height:22px;font-size:9px}
.star{border:0;background:none;font-size:17px;line-height:1;color:var(--muted);padding:2px 4px}
.star.on{color:#E8B007}
.cbtn{display:inline-flex;align-items:center;gap:5px;border:0;border-radius:7px;background:#2E7D4F;color:#fff;font-size:12px;font-weight:600;padding:4px 10px}
.cbtn:disabled{opacity:.6}
/* calls: a ringing call shakes the window; a missed call stays red until "Got it" */
@keyframes shake{0%,26%,100%{transform:none}3%,11%,19%{transform:translateX(-6px)}7%,15%,23%{transform:translateX(6px)}}
body.ringing .grid,body.ringing .walert{animation:shake 1.6s ease infinite}
.walert.ring{background:#fff;border:2px solid var(--accent);box-shadow:0 0 0 4px var(--accent-soft)}
.walert.ring .t b{font-size:14px}
.walert.ring button.a1{background:var(--ok);border-color:var(--ok);color:#fff;font-weight:600}
.walert.missed{background:var(--danger);border-color:var(--danger);color:#fff}
.walert.missed .t span{color:#fff;opacity:.9}
.walert.missed button.x{color:#fff}
.walert.missed button.a1{background:#fff;color:var(--danger);border-color:#fff;font-weight:600}
.walert.missed button:not(.a1):not(.x){background:transparent;color:#fff;border-color:rgba(255,255,255,.5)}
.grid{flex:1;overflow:auto;padding:8px;display:grid;grid-template-columns:repeat(auto-fill,minmax(148px,1fr));grid-auto-rows:min-content;gap:8px;align-content:start}
.box{position:relative;text-align:start;border:1px solid var(--line);background:var(--surface);border-radius:10px;padding:8px 10px 8px 13px;display:flex;flex-direction:column;gap:5px;min-height:78px;transition:border-color .15s,box-shadow .15s,transform .12s;overflow:hidden}
.box::before{content:"";position:absolute;inset:0 auto 0 0;width:4px;background:var(--line-2)}
.box.late::before{background:var(--danger)}
.box.soon::before{background:var(--accent)}
.box:hover{border-color:var(--line-2);box-shadow:0 4px 12px rgba(0,0,0,.08)}
.box:active{transform:scale(.98)}
.box.picked{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}
.box h3{margin:0;padding-inline-end:6px;font-size:12.5px;font-weight:600;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.box .d{margin-top:auto;display:flex;align-items:center;gap:5px;font-size:11.5px;color:var(--ink-2);white-space:nowrap}
.box .d .grow{flex:1}
.box .d>span:first-of-type{min-width:0;overflow:hidden;text-overflow:ellipsis}
.box .d .rel,.box .d .av{flex:none}
.box{container-type:inline-size}
@container (max-width:175px){.box .d>svg.i{display:none}}
.rel{font-size:10.5px;font-weight:600;padding:1px 6px;border-radius:999px;background:var(--surface-2);color:var(--muted)}
.late .rel{background:var(--danger-soft);color:var(--danger)}
.soon .rel{background:var(--warn-soft);color:var(--warn)}
.av{width:18px;height:18px;border-radius:50%;color:#fff;font-size:8.5px;font-weight:600;display:grid;place-items:center;flex:none}
.av.ghost{background:transparent!important;border:1.3px dashed var(--line-2);color:var(--muted)}
.nw{position:absolute;top:7px;right:7px;width:7px;height:7px;border-radius:50%;background:var(--accent)}
.empty{grid-column:1/-1;text-align:center;color:var(--muted);padding:18px 8px;font-size:12.5px}
.foot{flex:none;font-size:10.5px;color:var(--muted);padding:0 10px 6px;text-align:center}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
`;

const leader = () => model.role === 'leader';
function shown() {
  if (showAll) return model.items;
  return leader() ? model.items.slice(0, URGENT_N) : model.items.filter((p) => p.mine);
}

function boxHTML(p) {
  const av = p.eng
    ? `<span class="av" style="background:${safeColor(p.eng.color)}" title="${esc(p.eng.name)}">${esc(initials(p.eng.name))}</span>`
    : `<span class="av ghost" title="Unassigned">${icon('user')}</span>`;
  return `<button type="button" class="box ${p.cls}" data-id="${esc(p.id)}" title="Open ${esc(p.title)} in the main tab">
    ${p.unread ? '<i class="nw" title="New email update"></i>' : ''}
    <h3 dir="auto">${esc(p.title)}</h3>
    <div class="d">${icon('cal')}<span>${esc(p.dueLabel)}</span>${p.rel ? `<span class="rel">${esc(p.rel)}</span>` : ''}<span class="grow"></span>${av}</div>
  </button>`;
}

function render() {
  if (!widgetOpen()) return;
  const d = win.document;
  const list = shown();
  const bar = d.getElementById('wbar');
  const scopeLabel = leader() ? 'Most urgent' : 'Mine';
  const count = showAll || !leader() ? `${list.length} active` : `${list.length} of ${model.items.length} active`;
  const people = model.people || [];
  const pins = people.filter((u) => u.pinned);
  const missed = model.missed || [];
  const callUI = onCall && people.length ? `<span class="pins">${pins.map((u) => `<button type="button" class="pin ${u.ringing ? 'ringing' : ''}" data-call="${esc(u.id)}" title="Call ${esc(u.name)}" aria-label="Call ${esc(u.name)}" style="background:${safeColor(u.color)}">${esc(initials(u.name))}${u.leader ? '<i class="crown">♛</i>' : ''}</button>`).join('')}</span>
    <button type="button" class="phone ${missed.length ? 'missed' : ''}" data-callmenu aria-expanded="${callOpen}" title="${missed.length ? `${missed.length} missed call${missed.length > 1 ? 's' : ''}` : 'Call someone to your desk'}" aria-label="${missed.length ? `Calls, ${missed.length} missed` : 'Call someone'}">${icon(missed.length ? 'phone-x' : 'phone')}${missed.length ? `<span class="bdg">${missed.length}</span>` : ''}</button>` : '';
  const chat = model.chat;
  const chatUI = chatApi && chat ? `<button type="button" class="chatb" data-chatmenu aria-expanded="${chatOpen}" title="${chat.unread ? `${chat.unread} unread message${chat.unread > 1 ? 's' : ''}` : 'Team chat'}" aria-label="Team chat${chat.unread ? `, ${chat.unread} unread` : ''}">${icon('msg')}${chat.unread ? `<span class="bdg">${chat.unread > 99 ? '99+' : chat.unread}</span>` : ''}</button>` : '';
  bar.innerHTML = `<b>Tenders</b><span class="n">${count}</span><span class="grow"></span>${callUI}${chatUI}
    <div class="seg" role="group" aria-label="Show"><button type="button" data-scope="def" aria-pressed="${!showAll}">${scopeLabel}</button><button type="button" data-scope="all" aria-pressed="${showAll}">All</button></div>
    ${pipSupported() ? `<button type="button" class="wmode" data-wmode title="${widgetMode() === 'top' ? 'Always on top of other apps. Click to let other apps cover it' : 'Other apps can cover this window. Click to keep it always on top'}" aria-label="${widgetMode() === 'top' ? 'Switch to behind other apps' : 'Switch to always on top'}">${icon('layers')}${widgetMode() === 'top' ? 'On top' : 'Behind'}</button>` : ''}
    <button type="button" class="wpin" data-wpin aria-pressed="${widgetPinned()}" title="${widgetPinned() ? 'Pinned: opens again at your first click in Redcon. Click to unpin' : 'Pin: open this window again automatically'}" aria-label="${widgetPinned() ? 'Unpin floating window' : 'Pin floating window'}">${icon('pin')}</button>`;
  const al = d.getElementById('walert');
  al.hidden = !alertData;
  al.className = 'walert' + (alertData && alertData.kind ? ' ' + alertData.kind : '');
  d.body.classList.toggle('ringing', !!(alertData && alertData.kind === 'ring'));
  if (alertData) {
    al.innerHTML = `${icon(alertData.icon || 'bell')}<div class="t"><b dir="auto">${esc(alertData.title)}</b>${alertData.body ? `<span dir="auto">${esc(alertData.body)}</span>` : ''}</div>
      ${alertData.action ? `<button type="button" class="a1" data-alert-act>${esc(alertData.action)}</button>` : ''}${alertData.action2 ? `<button type="button" data-alert-act2>${esc(alertData.action2)}</button>` : ''}<button type="button" class="x" data-alert-x aria-label="Dismiss">${icon('x')}</button>`;
  }
  const cp = d.getElementById('wcall');
  cp.hidden = !(callOpen && onCall);
  if (callOpen && onCall) {
    const miss = missed.map((c) => `<div class="cp-miss">${icon('phone-x')}<span class="cp-n" dir="auto">${esc(c.name)}</span><small>missed ${esc(c.time)}</small>
      ${c.canCall ? `<button type="button" class="cbtn" data-call="${esc(c.callerId)}">${icon('phone')}Call back</button>` : ''}<button type="button" class="ok" data-ackcall="${esc(c.id)}">Got it</button></div>`).join('');
    cp.innerHTML = miss + (people.length ? people.map((u) => `<div class="cp-row"><span class="av" style="background:${safeColor(u.color)}">${esc(initials(u.name))}</span>
      <span class="cp-n" dir="auto">${esc(u.name)}${u.leader ? ' <em>Leader</em>' : ''}</span>
      <button type="button" class="star ${u.pinned ? 'on' : ''}" data-pin="${esc(u.id)}" aria-pressed="${!!u.pinned}" title="${u.pinned ? 'Unpin' : 'Pin to the top bar'}" aria-label="${u.pinned ? 'Unpin' : 'Pin'} ${esc(u.name)}">${u.pinned ? '★' : '☆'}</button>
      <button type="button" class="cbtn" data-call="${esc(u.id)}" ${u.ringing ? 'disabled' : ''}>${icon('phone')}${u.ringing ? 'Ringing' : 'Call'}</button></div>`).join('')
      : '<div class="empty">Nobody else is on the team yet</div>');
  }
  renderChat(d);
  // Keep scroll position across live repaints.
  const g = d.getElementById('grid'), st = g.scrollTop;
  const chatShown = !!(chatOpen && chatApi && model.chat);
  g.hidden = chatShown;
  d.getElementById('wfoot').hidden = chatShown;
  g.innerHTML = list.map(boxHTML).join('') || `<div class="empty">${!showAll && !leader() ? 'No active tenders assigned to you' : 'No active tenders'}</div>`;
  g.scrollTop = st;
}

function focusChat() {
  const i = widgetOpen() && win.document.getElementById('wcIn');
  if (i) i.focus();
}

/** The chat panel: the conversation list, or one conversation with a reply box. The reply box survives repaints. */
function renderChat(d) {
  const p = d.getElementById('wchat');
  const c = model.chat;
  p.hidden = !(chatOpen && chatApi && c);
  if (p.hidden) return;
  if (chatThread && !c.convos.some((x) => x.id === chatThread)) chatThread = null;
  if (!chatThread) {
    p.dataset.t = '';
    p.innerHTML = `<div class="wc-list">${c.convos.map((x) => `<button type="button" class="wc-row ${x.unread ? 'unread' : ''}" data-chatopen="${esc(x.id)}">
      ${x.all ? `<span class="av all">${icon('users')}</span>` : `<span class="av" style="background:${safeColor(x.color)}">${esc(initials(x.name))}</span>`}
      <span class="wc-b"><b dir="auto">${esc(x.name)}</b><span dir="auto">${esc(x.last || (x.all ? 'Send a message to everyone' : 'No messages yet'))}</span></span>
      ${x.unread ? `<span class="wc-n">${x.unread}</span>` : ''}</button>`).join('')}</div>`;
    return;
  }
  const conv = c.convos.find((x) => x.id === chatThread);
  if (p.dataset.t !== chatThread) {
    p.dataset.t = chatThread;
    p.innerHTML = `<div class="wc-h"><button type="button" data-chatback aria-label="All conversations">${icon('left')}</button><b dir="auto"></b><small></small></div>
      <div class="wc-msgs" id="wcMsgs" role="log" aria-live="polite"></div>
      <form class="wc-f" id="wcForm"><input id="wcIn" autocomplete="off" dir="auto" maxlength="4000"><button type="submit">${icon('send')}Send</button></form>`;
  }
  p.querySelector('.wc-h b').textContent = conv.name;
  p.querySelector('.wc-h small').textContent = conv.all ? 'Goes to everyone' : '';
  p.querySelector('#wcIn').placeholder = conv.all ? 'Message everyone…' : `Message ${conv.first}…`;
  const box = p.querySelector('#wcMsgs');
  const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 30 || !box.childElementCount;
  const list = c.messages(chatThread).slice(-40);
  box.innerHTML = list.length ? list.map((m) => `<div class="wm ${m.mine ? 'me' : ''}">${conv.all && !m.mine ? `<i dir="auto">${esc(m.who)}</i>` : ''}<span dir="auto">${esc(m.text)}</span><small>${esc(m.time)}</small></div>`).join('')
    : '<div class="empty">No messages yet. Say hello.</div>';
  if (atEnd) box.scrollTop = box.scrollHeight;
  if (conv.unread) chatApi.read(chatThread);
}

function bind(d) {
  d.addEventListener('submit', async (e) => {
    if (e.target.id !== 'wcForm') return;
    e.preventDefault();
    const i = d.getElementById('wcIn');
    const text = i.value.trim();
    if (!text || !chatThread || !chatApi) return;
    i.value = '';
    if (!(await chatApi.send(chatThread, text))) i.value = text;
  });
  d.addEventListener('click', (e) => {
    const box = e.target.closest('.box');
    if (box) {
      box.classList.add('picked');
      setTimeout(() => box.classList.remove('picked'), 900);
      onPick(box.dataset.id);
      return;
    }
    const cb = e.target.closest('[data-call]');
    if (cb && onCall) { onCall(cb.dataset.call); callOpen = false; render(); return; }
    if (e.target.closest('[data-callmenu]')) { callOpen = !callOpen; if (callOpen) chatOpen = false; render(); return; }
    const ak = e.target.closest('[data-ackcall]');
    if (ak && onAck) { onAck(ak.dataset.ackcall); return; }
    if (e.target.closest('[data-chatmenu]')) { chatOpen = !chatOpen; if (chatOpen) callOpen = false; render(); if (chatOpen) focusChat(); return; }
    const co = e.target.closest('[data-chatopen]');
    if (co) { chatThread = co.dataset.chatopen; render(); focusChat(); return; }
    if (e.target.closest('[data-chatback]')) { chatThread = null; render(); return; }
    const pn = e.target.closest('[data-pin]');
    if (pn && onPin) { onPin(pn.dataset.pin); return; }
    const m = e.target.closest('[data-scope]');
    if (m) {
      showAll = m.dataset.scope === 'all';
      try { localStorage.setItem(SCOPE_KEY, showAll ? 'all' : 'def'); } catch (_) { /* storage unavailable */ }
      render();
      return;
    }
    if (e.target.closest('[data-wmode]')) { switchMode(); return; }
    if (e.target.closest('[data-wpin]')) { setWidgetPinned(!widgetPinned()); return; }
    if (e.target.closest('[data-alert-act]')) { const a = alertData; clearAlert(); if (a && a.onAction) a.onAction(); return; }
    if (e.target.closest('[data-alert-act2]')) { const a = alertData; clearAlert(); if (a && a.onAction2) a.onAction2(); return; }
    if (e.target.closest('[data-alert-x]')) clearAlert();
  });
}

function build(w, sprite) {
  const d = w.document;
  d.title = 'Redcon tenders';
  d.documentElement.lang = 'en';
  const meta = d.createElement('meta');
  meta.setAttribute('charset', 'utf-8');
  d.head.appendChild(meta);
  const font = d.createElement('link');
  font.rel = 'stylesheet';
  font.href = 'https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Sans+Arabic:wght@400;500;600&display=swap';
  d.head.appendChild(font);
  const st = d.createElement('style');
  st.textContent = CSS;
  d.head.appendChild(st);
  d.body.innerHTML = `<div class="wbar" id="wbar"></div><div class="walert" id="walert" role="status" hidden></div><div class="wcall" id="wcall" hidden></div><section class="wchat" id="wchat" aria-label="Team chat" hidden></section><main class="grid" id="grid" aria-label="Active tenders"></main><div class="foot" id="wfoot">Click a box to open it in the Redcon tab</div>`;
  if (sprite) d.body.prepend(d.importNode(sprite, true));
  bind(d);
}

/**
 * Opens the widget (or focuses it when it is already open). Must run inside a click handler.
 * Returns 'pip' | 'popup' | 'blocked'.
 */
export async function openWidget(m, pick, stateChange = () => {}, strict = false) {
  model = m;
  onPick = pick;
  onState = stateChange;
  if (widgetOpen()) { try { win.focus(); } catch (_) { /* ignore */ } return win.__kind || 'popup'; }
  if (opening) return 'busy';
  opening = true;
  try { return await openNow(strict); } finally { opening = false; }
}

/** Flips on-top / behind and reopens the window in the new mode (the click in the widget counts as the user's click). */
async function switchMode() {
  const next = widgetMode() === 'top' ? 'behind' : 'top';
  store(MODE_KEY, next === 'behind' ? 'behind' : null);
  const old = win;
  rememberPlace(old);
  win = null;
  try { old.close(); } catch (_) { /* already gone */ }
  let kind = 'blocked';
  // Coming back on top needs a click in the main tab in some browsers; never fall back to the other mode here.
  try { kind = await openWidget(model, onPick, onState, true); } catch (_) { kind = 'blocked'; }
  onModeChange(next, kind);
}

async function openNow(strict = false) {
  const pl = place();
  const sprite = document.querySelector('body > svg');
  let kind = 'popup';
  let w = null;
  if (widgetMode() === 'top') {
    try {
      w = await window.documentPictureInPicture.requestWindow({ width: pl.w, height: pl.h });
      kind = 'pip';
    } catch (_) { w = null; }
  }
  if (!w && strict && widgetMode() === 'top') { onState(false); return 'blocked'; }
  if (!w) {
    const pos = pl.x !== null && pl.y !== null ? `,left=${pl.x},top=${pl.y}` : '';
    w = window.open('', 'redcon-widget', `popup=yes,width=${pl.w},height=${pl.h}${pos}`);
    if (!w) return 'blocked';
    // A reused popup keeps its old document; start clean.
    w.document.open();
    w.document.write('<!doctype html><html><head></head><body></body></html>');
    w.document.close();
  }
  win = w;
  win.__kind = kind;
  build(w, sprite);
  render();
  let t = null;
  w.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(() => rememberPlace(w), 400); });
  const gone = () => { rememberPlace(w); if (win === w) { win = null; onState(false); } };
  w.addEventListener('pagehide', gone);
  // The popup fallback dies with the tab too: close it when the main tab goes away.
  if (kind === 'popup') window.addEventListener('pagehide', () => { try { w.close(); } catch (_) { /* ignore */ } }, { once: true });
  onState(true);
  return kind;
}

export function closeWidget() { if (widgetOpen()) win.close(); win = null; onState(false); }

/** Calls (calls.js): a phone button + pinned people in the window's top bar. */
export function setWidgetCalls(call, pin, ack = null) { onCall = call; onPin = pin; onAck = ack; render(); }

/** Team chat (chat.js): a chat button with the unread count, and a small chat panel. */
export function setWidgetChat(api) { chatApi = api; render(); }
/** Opens the chat panel on one conversation (from a message alert). */
export function widgetOpenChat(thread) { chatOpen = true; callOpen = false; chatThread = thread || null; render(); focusChat(); }
/** The kind of banner showing now (calls keep priority over message alerts). */
export const widgetAlertKind = () => (alertData ? alertData.kind || 'info' : '');

/** Repaints the widget with a new model; a no-op while it is closed. */
export function paintWidget(m) { model = m; render(); }

/** Shows a banner on top of the boxes (a reminder now, an incoming call later). Auto-hides after `ms` unless ms = 0. */
export function widgetAlert(a, ms = 60000) {
  alertData = a;
  clearTimeout(alertTimer);
  if (ms) alertTimer = setTimeout(clearAlert, ms);
  render();
}
export function clearAlert() { alertData = null; clearTimeout(alertTimer); render(); }
