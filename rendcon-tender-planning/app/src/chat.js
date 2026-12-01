// Team chat: one-to-one conversations plus "Everyone" (a message to the whole team).
// Unread counts on the top-bar chat button and in the floating window; a new message shows a toast,
// plays a short chime and, while Redcon is in the background, a Windows notification.
// When the tab is closed, the server pushes the message to devices that turned on notifications.
import { $, esc, icon, avatar, firstName } from './lib/util.js';
import { widgetAlert, widgetAlertKind, widgetOpen, setWidgetChat, widgetOpenChat } from './widget.js';

const ALL = 'all';
const PREF_KEY = 'rendcon-chat-alerts-v1';
const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const dayLabel = (ms) => {
  const d = new Date(ms), t = new Date();
  const y = new Date(t); y.setDate(t.getDate() - 1);
  if (d.toDateString() === t.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
};
/** Escaped text with web links made clickable. */
const linkify = (text) => esc(text).replace(/\bhttps?:\/\/[^\s<>"']+/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`);

export function createChat({ dl, getS, toast, enablePushUI = null, pushSupported = () => false }) {
  const S = () => getS();
  const me = () => S() && S().me;
  const userById = (id) => (S().users || []).find((u) => u.id === id);
  const nameOf = (id) => (userById(id) || {}).name || 'Someone';
  const msgs = () => S().messages || [];

  let active = null;              // open conversation in the sheet
  let mobileThread = false;       // phones: the list or one conversation
  let known = null;               // message ids already seen by this tab (null until the first sync)
  const localRead = {};           // read marks made here, before the next reload
  const marking = new Set();
  let audio = null;
  let showSettings = false;

  /* ---------- alert preferences, per device ---------- */
  function prefs() {
    let p = null;
    try { p = JSON.parse(localStorage.getItem(PREF_KEY) || 'null'); } catch (_) { p = null; }
    return { sound: true, popup: true, toast: true, ...(p || {}) };
  }
  function setPref(k, v) {
    const p = { ...prefs(), [k]: v };
    try { localStorage.setItem(PREF_KEY, JSON.stringify(p)); } catch (_) { /* storage unavailable */ }
  }

  /* ---------- conversations ---------- */
  const threadOf = (m) => (m.to === null ? ALL : m.from === me().id ? m.to : m.from);
  const readAt = (t) => Math.max((S().chatReads || {})[t] || 0, localRead[t] || 0);
  const inThread = (t) => msgs().filter((m) => threadOf(m) === t);
  const unreadIn = (t) => inThread(t).filter((m) => m.from !== me().id && m.at > readAt(t)).length;

  /** Everyone first, then people with the newest conversation first, then the rest in team order. */
  function convos() {
    const m = me();
    if (!m) return [];
    const last = {};
    for (const x of msgs()) { const t = threadOf(x); if (!last[t] || x.at > last[t].at) last[t] = x; }
    const people = (S().users || []).filter((u) => u.id !== m.id)
      .sort((a, b) => ((last[b.id] || {}).at || 0) - ((last[a.id] || {}).at || 0) || (b.leader - a.leader) || a.order - b.order);
    const row = (id, name, extra) => {
      const l = last[id];
      return { id, name, unread: unreadIn(id), last: l ? `${l.from === m.id ? 'You: ' : id === ALL ? firstName(nameOf(l.from)) + ': ' : ''}${l.text.replace(/\s+/g, ' ')}` : '', lastAt: l ? l.at : 0, ...extra };
    };
    return [row(ALL, 'Everyone', { all: true, first: 'everyone', count: people.length }),
      ...people.map((u) => row(u.id, u.name, { all: false, first: firstName(u.name), color: u.color, leader: !!u.leader, user: u }))];
  }
  const unreadTotal = () => (me() ? convos().reduce((a, c) => a + c.unread, 0) : 0);

  const sheetOpen = () => { const sh = $('#chatSheet'); return !!(sh && sh.classList.contains('show')); };
  const visible = () => document.visibilityState === 'visible';
  // on phones the sheet shows either the list or one conversation
  const threadShown = () => window.innerWidth > 720 || mobileThread;

  /** Marks a conversation read here at once, and on the server in the background. */
  function markRead(t) {
    if (!me() || !unreadIn(t)) return;
    const newest = Math.max(0, ...inThread(t).map((m) => m.at));
    localRead[t] = Math.max(Date.now(), newest);
    paintButton();
    if (marking.has(t)) return;
    marking.add(t);
    dl.markChatRead(t).catch(() => {}).finally(() => marking.delete(t));
  }

  /* ---------- sending ---------- */
  async function send(t, text) {
    const body = String(text || '').trim();
    if (!body) return false;
    try {
      const id = await dl.sendMessage(t === ALL ? null : t, body);
      dl.notifyMessage(id);
      return true;
    } catch (err) {
      toast(esc(err.message || 'Could not send the message'), 'x', 5000);
      return false;
    }
  }

  /* ---------- alerts ---------- */
  function chime() {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === 'suspended') audio.resume();
      const t0 = audio.currentTime;
      [[0, 988], [0.12, 1319]].forEach(([d, f]) => {
        const o = audio.createOscillator(), g = audio.createGain();
        o.type = 'sine'; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t0 + d);
        g.gain.exponentialRampToValueAtTime(0.16, t0 + d + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.22);
        o.connect(g).connect(audio.destination);
        o.start(t0 + d); o.stop(t0 + d + 0.25);
      });
    } catch (_) { /* audio blocked until the page is clicked once */ }
  }
  function desktopNote(m, t) {
    try {
      if (!('Notification' in window) || Notification.permission !== 'granted') return;
      const title = t === ALL ? `${nameOf(m.from)} to everyone` : `Message from ${nameOf(m.from)}`;
      const n = new Notification(title, { body: m.text.slice(0, 180), tag: 'msg-' + (t === ALL ? ALL : m.from), renotify: true, icon: '/redcon-logo.svg' });
      n.onclick = () => { window.focus(); open(t); n.close(); };
    } catch (_) { /* notifications unavailable */ }
  }
  function toastMsg(m, t) {
    const el = document.createElement('div');
    el.className = 'toast msg-toast';
    el.innerHTML = `${avatar(userById(m.from), 'sm')}<span class="mt-b"><b dir="auto">${esc(nameOf(m.from))}${t === ALL ? ' <em>to everyone</em>' : ''}</b><span dir="auto">${esc(m.text.length > 140 ? m.text.slice(0, 139) + '…' : m.text)}</span></span>
      <button class="btn sm" type="button">Reply</button>`;
    const box = $('#toasts');
    if (!box) return;
    box.appendChild(el);
    const close = () => { el.classList.add('out'); setTimeout(() => el.remove(), 300); };
    el.querySelector('button').onclick = () => { close(); open(t); };
    setTimeout(close, 9000);
  }
  function alertFor(m) {
    const t = threadOf(m);
    const looking = visible() && document.hasFocus() && sheetOpen() && active === t && threadShown();
    if (looking) return;
    const p = prefs();
    if (p.sound) chime();
    if (p.toast) toastMsg(m, t);
    if (p.popup && (!visible() || !document.hasFocus())) desktopNote(m, t);
    if (widgetOpen() && !['ring', 'missed'].includes(widgetAlertKind())) {
      widgetAlert({ kind: 'msg', icon: 'msg', title: t === ALL ? `${nameOf(m.from)} to everyone` : nameOf(m.from), body: m.text.replace(/\s+/g, ' '),
        action: 'Reply', onAction: () => widgetOpenChat(t) }, 15000);
    }
  }

  /* ---------- painting ---------- */
  function paintButton() {
    const b = $('#chatBtn');
    if (!b) return;
    const n = unreadTotal();
    const c = $('#chatCount', b);
    c.textContent = n > 99 ? '99+' : String(n || '');
    c.toggleAttribute('data-zero', !n);
    b.setAttribute('aria-label', n ? `Team chat, ${n} unread` : 'Team chat');
    b.title = n ? `${n} unread message${n > 1 ? 's' : ''}` : 'Team chat: message one person or everyone';
  }

  function skeleton(sh) {
    sh.innerHTML = `<div class="sheet-head"><span style="color:var(--accent)">${icon('msg')}</span><h2>Team chat</h2>
        <button class="btn sm ghost" data-chset aria-expanded="false">${icon('bell')}Alerts</button>
        <button class="btn icon" data-x aria-label="Close">${icon('x')}</button></div>
      <div class="ch-set" id="chSet" hidden></div>
      <div class="chat" id="chat">
        <nav class="ch-list" id="chList" aria-label="Conversations"></nav>
        <section class="ch-thread" aria-label="Conversation">
          <header class="ch-th" id="chHead"></header>
          <div class="ch-msgs" id="chMsgs" role="log" aria-live="polite"></div>
          <form class="ch-comp" id="chForm">
            <label class="sr" for="chText">Message</label>
            <textarea id="chText" rows="1" dir="auto" maxlength="4000" placeholder="Write a message…"></textarea>
            <button class="btn primary" type="submit" aria-label="Send">${icon('send')}<span>Send</span></button>
          </form>
        </section>
      </div>`;
    sh.dataset.built = '1';
    sh.addEventListener('click', onClick);
    const ta = $('#chText', sh);
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#chForm', sh).requestSubmit(); }
    });
    ta.addEventListener('input', () => grow(ta));
    $('#chForm', sh).addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = ta.value.trim();
      if (!text || !active) return;
      ta.value = ''; grow(ta);
      if (!(await send(active, text))) { ta.value = text; grow(ta); }
    });
    sh.addEventListener('change', (e) => {
      const k = e.target.dataset && e.target.dataset.pref;
      if (k) setPref(k, e.target.checked);
    });
  }
  const grow = (ta) => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 160) + 'px'; };

  function settingsHTML() {
    const p = prefs();
    const perm = 'Notification' in window ? Notification.permission : 'unsupported';
    const tog = (k, label, sub) => `<label class="ch-tog"><input type="checkbox" data-pref="${k}" ${p[k] ? 'checked' : ''}><span><b>${label}</b><small>${sub}</small></span></label>`;
    return `<h3>Message alerts on this computer</h3>
      ${tog('toast', 'Pop-up in Redcon', 'A box at the bottom with Reply, while you use Redcon.')}
      ${tog('sound', 'Sound', 'A short chime for each new message.')}
      ${tog('popup', 'Windows notification', 'When Redcon is minimised or behind other windows.')}
      <div class="ch-perm">${perm === 'granted'
        ? `${icon('check')}<span>Windows notifications are allowed in this browser.</span>`
        : perm === 'denied'
          ? `${icon('x')}<span>This browser blocks notifications for Redcon. Click the lock icon next to the address, then allow Notifications.</span>`
          : `<span>Windows notifications need your permission once.</span><button class="btn sm dark" data-allow>Allow notifications</button>`}</div>
      <p class="ch-note"><b>Tab open</b> (even minimised): red count, chime, pop-up and Windows notification.<br>
      <b>Tab closed</b>: a Windows notification still arrives while Chrome or Edge is running${pushSupported() ? '' : ' (needs the server push keys, not switched on yet)'}, once you allow notifications here.<br>
      <b>Browser closed</b>: nothing pops up. Unread messages wait with a red count for when you open Redcon.</p>`;
  }

  /** Repaints the conversation list, the open conversation and the button. The text box is never touched. */
  function render() {
    paintButton();
    const sh = $('#chatSheet');
    if (!sh || !sh.classList.contains('show') || !me()) return;
    if (!sh.dataset.built) skeleton(sh);
    const list = convos();
    if (!active || !list.some((c) => c.id === active)) active = (list.find((c) => c.unread) || list[0]).id;
    $('#chat', sh).classList.toggle('in-thread', mobileThread);
    const set = $('#chSet', sh);
    set.hidden = !showSettings;
    $('[data-chset]', sh).setAttribute('aria-expanded', String(showSettings));
    if (showSettings) set.innerHTML = settingsHTML();

    $('#chList', sh).innerHTML = list.map((c) => `<button type="button" class="ch-row ${c.id === active ? 'on' : ''} ${c.unread ? 'unread' : ''}" data-thread="${esc(c.id)}" aria-current="${c.id === active}">
      ${c.all ? `<span class="avatar all">${icon('users')}</span>` : avatar(c.user)}
      <span class="ch-b"><b dir="auto">${esc(c.name)}${c.leader ? `<i class="lead-tag">${icon('crown')}Leader</i>` : ''}</b><span dir="auto">${esc(c.last || (c.all ? 'Send one message to the whole team' : 'No messages yet'))}</span></span>
      ${c.unread ? `<span class="ch-n">${c.unread}</span>` : ''}</button>`).join('');

    const c = list.find((x) => x.id === active);
    $('#chHead', sh).innerHTML = `<button class="btn icon ghost ch-back" data-back aria-label="All conversations">${icon('left')}</button>
      ${c.all ? `<span class="avatar all">${icon('users')}</span>` : avatar(c.user)}
      <span class="ch-hb"><b dir="auto">${esc(c.name)}</b><small>${c.all ? `Everyone on the team (${c.count} ${c.count === 1 ? 'person' : 'people'}) gets these messages` : 'Only the two of you see this'}</small></span>
      ${!c.all && c.user ? `<button class="btn sm" data-callp="${esc(c.id)}">${icon('phone')}Call</button>` : ''}`;
    const ta = $('#chText', sh);
    ta.placeholder = c.all ? 'Message everyone on the team…' : `Message ${c.first}…`;

    const box = $('#chMsgs', sh);
    const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
    const items = inThread(active).slice().sort((a, b) => a.at - b.at);
    const changedThread = box.dataset.t !== active;
    const sentNow = items.length > Number(box.dataset.n || 0) && items.length && items[items.length - 1].from === me().id;
    let day = '';
    box.innerHTML = items.length ? items.map((m, i) => {
      const mine = m.from === me().id;
      const d = dayLabel(m.at);
      const sep = d !== day ? `<div class="ch-day"><span>${esc((day = d))}</span></div>` : '';
      const prev = items[i - 1];
      const head = !mine && c.all && (!prev || prev.from !== m.from || sep) ? `<i dir="auto">${esc(nameOf(m.from))}</i>` : '';
      return `${sep}<div class="ch-m ${mine ? 'me' : ''}">${head}<span class="ch-t" dir="auto">${linkify(m.text)}</span><small>${esc(clock(m.at))}</small></div>`;
    }).join('') : `<div class="ch-empty">${icon('msg')}<b>${c.all ? 'Message everyone' : `Start a conversation with ${esc(c.first)}`}</b><span>${c.all ? 'One message reaches the whole team at once.' : 'Only the two of you see these messages.'}</span></div>`;
    if (changedThread || atEnd || sentNow) box.scrollTop = box.scrollHeight;
    box.dataset.t = active;
    box.dataset.n = String(items.length);
    if (visible() && threadShown()) markRead(active);
  }

  async function onClick(e) {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    if ('x' in d) { const sh = $('#chatSheet'); sh.classList.remove('show'); if (!document.querySelector('.sheet.show') && !$('#page.show') && !$('#assetsPage.show')) $('#scrim').classList.remove('show'); return; }
    if (d.thread) { active = d.thread; mobileThread = true; render(); if (window.innerWidth > 720) $('#chText').focus(); return; }
    if ('back' in d) { mobileThread = false; render(); return; }
    if ('chset' in d) { showSettings = !showSettings; render(); return; }
    if ('allow' in d) {
      if (enablePushUI && pushSupported()) await enablePushUI();
      else { try { await Notification.requestPermission(); } catch (_) { /* unsupported */ } }
      render();
      return;
    }
    if (d.callp && onCallPerson) onCallPerson(d.callp);
  }
  let onCallPerson = null;

  /** Opens the chat sheet on one conversation ('all' or a person id). */
  let openSheet = null;
  function open(t) {
    if (t && (t === ALL || userById(t))) { active = t; mobileThread = true; }
    if (openSheet) openSheet();
    render();
    if (window.innerWidth > 720) setTimeout(() => { const ta = $('#chText'); if (ta) ta.focus(); }, 350);
  }

  /** The chat model for the floating window. */
  function widgetModel() {
    if (!me()) return null;
    const list = convos();
    return {
      unread: list.reduce((a, c) => a + c.unread, 0),
      convos: list.map((c) => ({ id: c.id, name: c.name, first: c.first, color: c.color || '#161616', all: c.all, unread: c.unread, last: c.last })),
      messages: (t) => inThread(t).slice().sort((a, b) => a.at - b.at)
        .map((m) => ({ mine: m.from === me().id, who: firstName(nameOf(m.from)), text: m.text, time: clock(m.at) })),
    };
  }

  /** Called after every board reload: finds new messages, alerts, repaints. */
  function sync() {
    if (!S() || !me()) return;
    const ids = msgs().map((m) => m.id);
    if (known === null) known = new Set(ids);
    else {
      const fresh = msgs().filter((m) => !known.has(m.id) && m.from !== me().id && m.at > readAt(threadOf(m)));
      ids.forEach((id) => known.add(id));
      fresh.sort((a, b) => a.at - b.at).slice(-3).forEach(alertFor);
    }
    render();
  }

  setWidgetChat({ send, read: (t) => markRead(t) });
  // returning to the tab marks the open conversation read
  document.addEventListener('visibilitychange', () => { if (visible() && sheetOpen()) render(); });

  return {
    sync, render, open, widgetModel, unreadTotal,
    bind({ show, callPerson }) { openSheet = show; onCallPerson = callPerson; },
  };
}
