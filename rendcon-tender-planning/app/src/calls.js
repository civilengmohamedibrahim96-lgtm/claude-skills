// Team leader + in-office calls ("come to my desk"), and the always-on-top desktop widget.
// The caller rings someone; the callee's screen shakes and shows who is calling, with
// "On my way" or "Not now". No reply in RING_MS = a missed call that stays until "Got it".
import { $, esc, icon, avatar, firstName, ago } from './lib/util.js';
import { RING_MS } from './data/contract.js';
import { widgetAlert, clearAlert, widgetOpen, pipSupported, setWidgetCalls } from './widget.js';

const RESULT_MS = 2 * 60000;        // the caller sees the answer for up to 2 minutes
const pad = (n) => String(n).padStart(2, '0');
const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function createCalls({ dl, getS, toast, refresh, openWidget, repaint = () => {} }) {
  const S = () => getS();
  const me = () => S() && S().me;
  const userById = (id) => (S().users || []).find((u) => u.id === id);
  const nameOf = (id) => (userById(id) || {}).name || 'Someone';
  const calls = () => S().calls || [];
  const leader = () => (S().users || []).find((u) => u.leader) || null;

  let widgetKey = '';                // which call the floating window's banner is showing
  let ringTimer = null;              // re-sync when the newest ring times out
  let tickTimer = null;              // caller's "0:12" counter
  let audio = null;
  let toneTimer = null;
  let titleTimer = null;
  let titleText = '';
  let ringingId = null;
  let focusedFor = null;
  const baseTitle = document.title;
  const notified = new Set();        // call ids already shown as a desktop notification
  const expired = new Set();         // call ids we asked the server to turn into missed
  const dismissed = new Set();       // caller results closed by the caller
  const pushedMissed = new Set();

  /* ---------- pinned people (one-tap calling), kept in this browser ---------- */
  const PIN_KEY = 'rendcon-call-pins-v1';
  function pinIds() {
    let ids = null;
    try { ids = JSON.parse(localStorage.getItem(PIN_KEY) || 'null'); } catch (_) { ids = null; }
    if (!Array.isArray(ids)) { const l = leader(); ids = l && me() && l.id !== me().id ? [l.id] : []; }   // the leader is pinned until you choose
    return ids.filter((id) => userById(id) && id !== (me() || {}).id);
  }
  function togglePin(id) {
    const ids = pinIds();
    const next = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id].slice(-5);
    try { localStorage.setItem(PIN_KEY, JSON.stringify(next)); } catch (_) { /* storage unavailable */ }
    repaint();
    renderSheet();
  }
  /** Everyone you can call, pinned first, for the floating window. */
  function widgetPeople() {
    if (!S() || !me()) return [];
    const pins = pinIds(), out = outgoing();
    return (S().users || []).filter((u) => u.id !== me().id)
      .sort((a, b) => (pins.includes(b.id) - pins.includes(a.id)) || (b.leader - a.leader) || a.order - b.order)
      .map((u) => ({ id: u.id, name: u.name, color: u.color, leader: !!u.leader, pinned: pins.includes(u.id), ringing: !!(out && out.calleeId === u.id && isLive(out)) }));
  }
  /** Pinned people as round buttons for the main top bar. */
  function pinBarHTML() {
    if (!S() || !me()) return '';
    return pinIds().map((id) => { const u = userById(id); return `<button class="pin-av" data-call="${esc(u.id)}" title="Call ${esc(u.name)}" aria-label="Call ${esc(u.name)}">${avatar(u, 'sm')}${u.leader ? `<i>${icon('crown')}</i>` : ''}</button>`; }).join('');
  }

  /* ---------- what is happening now ---------- */
  const isLive = (c) => c.status === 'ringing' && Date.now() - c.at < RING_MS;
  function incoming() {
    const m = me();
    return m ? calls().filter((c) => c.calleeId === m.id && isLive(c)).sort((a, b) => b.at - a.at)[0] || null : null;
  }
  /** Calls the callee did not answer and has not acknowledged. A hang-up counts unless the same person rang again. */
  function missed() {
    const m = me();
    if (!m) return [];
    const mine = calls().filter((c) => c.calleeId === m.id);
    return mine.filter((c) => !c.seen && (c.status === 'missed' || (c.status === 'ringing' && !isLive(c))
      || (c.status === 'cancelled' && !mine.some((n) => n.callerId === c.callerId && n.at > c.at))))
      .sort((a, b) => b.at - a.at);
  }
  function outgoing() {
    const m = me();
    if (!m) return null;
    const c = calls().filter((x) => x.callerId === m.id).sort((a, b) => b.at - a.at)[0];
    if (!c || dismissed.has(c.id)) return null;
    if (isLive(c)) return c;
    const end = c.answeredAt || c.at + RING_MS;
    return c.status !== 'cancelled' && Date.now() - end < RESULT_MS ? c : null;
  }

  /* ---------- effects: shake, vibrate, sound, title, desktop notification ---------- */
  function startRingEffects(c) {
    document.body.classList.add('ringing');
    if (ringingId === c.id) return;
    ringingId = c.id;
    clearInterval(toneTimer);
    tone();
    toneTimer = setInterval(tone, 2200);
    flashTitle(`📞 ${firstName(nameOf(c.callerId))} is calling`);
    if (!notified.has(c.id) && (document.hidden || !document.hasFocus())) {
      notified.add(c.id);
      desktopNote(`${nameOf(c.callerId)} is calling you`, 'Open Redcon to reply: on my way, or not now.', 'call-' + c.id);
    }
  }
  function stopRingEffects() {
    document.body.classList.remove('ringing');
    if (!ringingId) return;
    ringingId = null;
    clearInterval(toneTimer); toneTimer = null;
    try { if (navigator.vibrate) navigator.vibrate(0); } catch (_) { /* not supported */ }
  }
  /** A classic phone ring plus a buzz on phones and tablets that can vibrate. */
  function tone() {
    try { if (navigator.vibrate) navigator.vibrate([300, 150, 300]); } catch (_) { /* not supported */ }
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === 'suspended') audio.resume();
      const t0 = audio.currentTime;
      // old desk-phone bell: two bursts of a buzzing, bell-like tone. A fast 25 Hz tremolo on
      // a square wave with two partials (620 Hz + 1000 Hz) sounds like a mechanical bell.
      [0, 0.55].forEach((d) => {
        const lfo = audio.createOscillator(), depth = audio.createGain();
        lfo.frequency.value = 25; depth.gain.value = 0.2;
        lfo.connect(depth);
        [620, 1000].forEach((freq) => {
          const o = audio.createOscillator(), g = audio.createGain();
          o.type = 'square'; o.frequency.value = freq;
          g.gain.setValueAtTime(0.0001, t0 + d);
          g.gain.exponentialRampToValueAtTime(0.22, t0 + d + 0.02);
          g.gain.setValueAtTime(0.22, t0 + d + 0.38);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.42);
          depth.connect(g.gain);
          o.connect(g).connect(audio.destination);
          o.start(t0 + d); o.stop(t0 + d + 0.44);
        });
        lfo.start(t0 + d); lfo.stop(t0 + d + 0.44);
      });
    } catch (_) { /* audio blocked until the page is clicked once */ }
  }
  function flashTitle(text) {
    if (text === titleText) return;
    titleText = text;
    clearInterval(titleTimer);
    if (!text) { document.title = baseTitle; titleTimer = null; return; }
    let on = false;
    titleTimer = setInterval(() => { on = !on; document.title = on ? text : baseTitle; }, 1000);
  }
  function desktopNote(title, body, tag) {
    try {
      if (!('Notification' in window) || Notification.permission !== 'granted') return;
      const n = new Notification(title, { body, tag, requireInteraction: true, renotify: true, icon: '/redcon-logo.svg' });
      n.onclick = () => { window.focus(); n.close(); };
    } catch (_) { /* notifications unavailable */ }
  }

  /* ---------- the overlays ---------- */
  function incomingHTML(c) {
    const u = userById(c.callerId);
    const left = Math.max(0, Math.ceil((c.at + RING_MS - Date.now()) / 1000));
    return `<div class="call-in" role="alertdialog" aria-labelledby="ciT" aria-describedby="ciD">
      <div class="ci-ring">${avatar(u, 'xl')}</div>
      <h2 id="ciT" dir="auto">${esc(nameOf(c.callerId))}</h2>
      <p id="ciD">${u && u.leader ? '<span class="lead-tag">' + icon('crown') + 'Leader</span> ' : ''}is calling you to their desk</p>
      <div class="ci-acts">
        <button class="ci-btn yes" data-answer="accepted" data-cid="${esc(c.id)}">${icon('check')}On my way</button>
        <button class="ci-btn no" data-answer="rejected" data-cid="${esc(c.id)}">${icon('x')}Not now</button>
      </div>
      <small class="ci-left" data-cid="${esc(c.id)}">Counts as a missed call in ${left} s</small>
    </div>`;
  }
  function missedHTML(list) {
    const first = list[0];
    const more = list.length - 1;
    return `<div class="call-missed" role="alert">
      <span class="cm-ico">${icon('phone-x')}</span>
      <div class="cm-b"><b>Missed call${list.length > 1 ? 's' : ''}</b>
        <span dir="auto">${esc(nameOf(first.callerId))} called you at ${esc(clock(first.at))}${more ? ` · and ${more} more` : ''}</span>
        ${more ? `<small>${list.slice(1, 4).map((c) => `${esc(firstName(nameOf(c.callerId)))} ${esc(clock(c.at))}`).join(' · ')}</small>` : ''}</div>
      <div class="cm-acts">
        ${userById(first.callerId) ? `<button class="btn sm" data-callback="${esc(first.callerId)}">${icon('phone')}Call back</button>` : ''}
        <button class="btn sm dark" data-ack="all">Got it</button>
      </div>
    </div>`;
  }
  function outgoingHTML(c) {
    const who = esc(firstName(nameOf(c.calleeId)));
    if (isLive(c)) {
      const s = Math.floor((Date.now() - c.at) / 1000);
      return `<div class="call-out ringing" role="status">${avatar(userById(c.calleeId))}
        <div class="co-b"><b>Calling ${who}…</b><small><span data-tick="${esc(c.id)}">${Math.floor(s / 60)}:${pad(s % 60)}</span> · waiting for a reply</small></div>
        <button class="btn sm" data-hangup="${esc(c.id)}">${icon('x')}Hang up</button></div>`;
    }
    const ok = c.status === 'accepted';
    const sub = ok ? `Replied at ${clock(c.answeredAt || Date.now())}` : c.status === 'rejected' ? 'They pressed Not now' : 'No reply in 45 seconds';
    return `<div class="call-out ${ok ? 'ok' : 'away'}" role="status">${avatar(userById(c.calleeId))}
      <div class="co-b"><b>${ok ? `${who} is on the way` : `${who} is not at the desk`}</b><small>${esc(sub)}</small></div>
      ${ok ? '' : `<button class="btn sm" data-recall="${esc(c.calleeId)}">${icon('phone')}Try again</button>`}
      <button class="btn ghost icon sm" data-dismiss="${esc(c.id)}" aria-label="Close">${icon('x')}</button></div>`;
  }

  function layer(doc) {
    let el = doc.getElementById('callLayer');
    if (!el) {
      el = doc.createElement('div');
      el.id = 'callLayer';
      doc.body.appendChild(el);
      el.addEventListener('click', onClick);
    }
    return el;
  }

  /** Repaints every call overlay from the latest board state. Called after each refresh. */
  function sync() {
    if (!S() || !me()) return;
    // stale rings: ask the server to turn them into missed calls
    calls().filter((c) => c.status === 'ringing' && !isLive(c) && !expired.has(c.id)).forEach((c) => {
      expired.add(c.id);
      dl.expireCall(c.id).then(() => {
        if (c.callerId === me().id && !pushedMissed.has(c.id)) { pushedMissed.add(c.id); dl.notifyCall(c.id, 'missed'); }
      }).catch(() => {});
    });
    const inc = incoming(), mis = missed(), out = outgoing();
    const html = (inc ? `<div class="call-scrim"></div>${incomingHTML(inc)}` : '') + (mis.length && !inc ? missedHTML(mis) : '') + (out ? outgoingHTML(out) : '');
    layer(document).innerHTML = html;
    if (inc) startRingEffects(inc); else stopRingEffects();
    if (!inc) flashTitle(mis.length ? `(${mis.length}) Missed call` : '');
    mis.forEach((c) => {
      if (notified.has('m' + c.id)) return;
      notified.add('m' + c.id);
      desktopNote(`Missed call from ${nameOf(c.callerId)}`, `At ${clock(c.at)}. They wanted you at their desk.`, 'call-' + c.id);
    });
    if (inc && focusedFor !== inc.id) { focusedFor = inc.id; const b = $('.ci-btn.yes', layer(document)); if (b) b.focus({ preventScroll: true }); }
    // wake up when a ring times out, and keep the counters moving
    clearTimeout(ringTimer);
    const live = calls().filter(isLive);
    if (live.length) ringTimer = setTimeout(() => refresh(false), Math.max(500, Math.min(...live.map((c) => c.at + RING_MS - Date.now())) + 300));
    clearInterval(tickTimer);
    if (inc || (out && isLive(out))) tickTimer = setInterval(tick, 1000);
    paintCallButton(mis);
    syncWidget(inc, mis);
    if ($('#callSheet') && $('#callSheet').classList.contains('show')) renderSheet();
  }

  /** The phone button in the top bar turns red with a count while there are missed calls, until "Got it". */
  function paintCallButton(mis) {
    const b = $('#callBtn');
    if (!b) return;
    const n = mis.length;
    b.classList.toggle('has-missed', n > 0);
    b.innerHTML = `${icon(n ? 'phone-x' : 'phone')}<span class="count miss" ${n ? '' : 'data-zero'}>${n || ''}</span>`;
    b.title = n ? `${n} missed call${n > 1 ? 's' : ''}: click to see who called` : 'Call someone to your desk';
    b.setAttribute('aria-label', n ? `Calls, ${n} missed` : 'Call someone');
  }
  /** Missed calls for the floating window's phone menu. */
  function widgetMissed() {
    if (!S() || !me()) return [];
    return missed().map((c) => ({ id: c.id, callerId: c.callerId, name: nameOf(c.callerId), time: clock(c.at), canCall: !!userById(c.callerId) }));
  }
  async function ack(id) {
    await dl.ackCalls(id || null).catch(() => {});
    return refresh(true);
  }

  /** Mirrors the ring / missed call as a banner in the floating projects window (widget.js), when it is open. */
  function syncWidget(inc, mis) {
    if (!widgetOpen()) { widgetKey = ''; return; }
    if (inc) {
      if (widgetKey === 'r' + inc.id) return;
      widgetKey = 'r' + inc.id;
      widgetAlert({ kind: 'ring', icon: 'phone', title: `${nameOf(inc.callerId)} is calling you`, body: 'to their desk',
        action: 'On my way', onAction: () => answer(inc.id, 'accepted'), action2: 'Not now', onAction2: () => answer(inc.id, 'rejected') }, 0);
    } else if (mis.length) {
      const c = mis[0];
      if (widgetKey === 'm' + c.id + mis.length) return;
      widgetKey = 'm' + c.id + mis.length;
      widgetAlert({ kind: 'missed', icon: 'phone-x', title: `Missed call from ${nameOf(c.callerId)}`, body: `At ${clock(c.at)}${mis.length > 1 ? ` · and ${mis.length - 1} more` : ''}`,
        action: 'Got it', onAction: () => dl.ackCalls(null).catch(() => {}).then(() => refresh(true)), action2: userById(c.callerId) ? 'Call back' : '', onAction2: () => call(c.callerId) }, 0);
    } else if (widgetKey) {
      widgetKey = '';
      clearAlert();
    }
  }

  /** Moves the counters without redrawing (keeps keyboard focus on the buttons). */
  function tick() {
    for (const doc of [document]) {
      const t = doc.querySelector('#callLayer [data-tick]');
      if (t) { const c = calls().find((x) => x.id === t.dataset.tick); if (c) { const s = Math.floor((Date.now() - c.at) / 1000); t.textContent = `${Math.floor(s / 60)}:${pad(s % 60)}`; } }
      const l = doc.querySelector('#callLayer .ci-left');
      if (l) { const c = calls().find((x) => x.id === l.dataset.cid); if (c) l.textContent = `Counts as a missed call in ${Math.max(0, Math.ceil((c.at + RING_MS - Date.now()) / 1000))} s`; }
    }
  }

  /* ---------- actions ---------- */
  async function call(personId) {
    const u = userById(personId);
    if (!u || personId === me().id) return;
    try {
      const id = await dl.startCall(personId);
      dl.notifyCall(id, 'ring');
      await refresh(true);
      toast(`Calling <b dir="auto">${esc(u.name)}</b>…`, 'phone');
    } catch (err) {
      toast(esc(err.message || 'Could not call'), 'x', 5000);
    }
  }
  async function answer(id, a) {
    stopRingEffects();
    try { await dl.answerCall(id, a); } catch (err) { toast(esc(err.message || 'This call has already ended'), 'x'); }
    await refresh(true);
    if (a === 'accepted') toast('They know you are on the way', 'check');
  }
  async function onClick(e) {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    if (d.answer) return answer(d.cid, d.answer);
    if (d.ack) return ack(d.ack === 'all' ? null : d.ack);
    if (d.callback || d.recall || d.call) return call(d.callback || d.recall || d.call);
    if (d.hangup) { await dl.cancelCall(d.hangup).catch(() => {}); dismissed.add(d.hangup); return refresh(true); }
    if (d.dismiss) { dismissed.add(d.dismiss); return sync(); }
    if (d.pin) return togglePin(d.pin);
    if (d.widget) return openWidget && openWidget();
    if (d.demoring) { await dl.demoIncomingCall().catch((err) => toast(esc(err.message), 'x')); return refresh(true); }
  }

  /* ---------- "Call" sheet: the team with call buttons + recent calls ---------- */
  function peopleList(compact, skip = null) {
    const m = me();
    const others = (S().users || []).filter((u) => u.id !== m.id && u.id !== skip).sort((a, b) => (b.leader - a.leader) || a.order - b.order);
    if (!others.length) return '<p class="cl-empty">Nobody else is on the team yet.</p>';
    const out = outgoing();
    return `<div class="cl-list">${others.map((u) => {
      const ringing = out && out.calleeId === u.id && isLive(out);
      return `<div class="cl-row ${u.leader ? 'lead' : ''}">${avatar(u, compact ? 'sm' : '')}
        <div class="cl-b"><b dir="auto">${esc(compact ? firstName(u.name) : u.name)}</b>${u.leader ? `<span class="lead-tag">${icon('crown')}Leader</span>` : ''}</div>
        ${compact ? '' : `<button class="btn ghost icon sm pin-star ${pinIds().includes(u.id) ? 'on' : ''}" data-pin="${esc(u.id)}" aria-pressed="${pinIds().includes(u.id)}" title="${pinIds().includes(u.id) ? 'Unpin from the top bar' : 'Pin to the top bar for one-tap calling'}" aria-label="Pin ${esc(u.name)}">${pinIds().includes(u.id) ? '★' : '☆'}</button>`}
        <button class="btn sm ${ringing ? '' : 'primary'}" data-call="${esc(u.id)}" ${ringing ? 'disabled' : ''} aria-label="Call ${esc(u.name)}">${icon('phone')}${ringing ? 'Ringing' : 'Call'}</button></div>`;
    }).join('')}</div>`;
  }
  const STATUS = { accepted: ['On the way', 'ok'], rejected: ['Not now', 'away'], missed: ['No reply', 'away'], cancelled: ['Hung up', ''], ringing: ['Ringing', 'o'] };
  function recentHTML() {
    const m = me();
    const list = calls().slice(0, 12);
    if (!list.length) return '<p class="cl-empty">No calls yet.</p>';
    return `<div class="cl-recent">${list.map((c) => {
      const outC = c.callerId === m.id, other = outC ? c.calleeId : c.callerId;
      const [label, cls] = STATUS[isLive(c) || c.status !== 'ringing' ? c.status : 'missed'] || [c.status, ''];
      return `<div class="cr-row"><span class="cr-dir ${outC ? 'out' : 'in'}" title="${outC ? 'You called' : 'Called you'}">${icon(outC ? 'up1' : 'chev')}</span>
        <span class="cr-n" dir="auto">${esc(outC ? `You → ${firstName(nameOf(other))}` : `${firstName(nameOf(other))} → you`)}</span>
        <span class="pill ${cls}">${esc(label)}</span><small>${esc(ago(c.at))}</small></div>`;
    }).join('')}</div>`;
  }
  /** Missed calls at the top of the Call sheet, each with Call back and Got it. */
  function missedSheetHTML() {
    const list = missed();
    if (!list.length) return '';
    return `<div class="cl-missed"><div class="clm-h">${icon('phone-x')}<b>Missed calls (${list.length})</b>${list.length > 1 ? '<button class="btn sm ghost" data-ack="all">Clear all</button>' : ''}</div>
      ${list.map((c) => `<div class="clm-row">${avatar(userById(c.callerId), 'sm')}<span class="clm-n"><b dir="auto">${esc(nameOf(c.callerId))}</b><small>${esc(clock(c.at))} · ${esc(ago(c.at))}</small></span>
        ${userById(c.callerId) ? `<button class="btn sm" data-callback="${esc(c.callerId)}">${icon('phone')}Call back</button>` : ''}<button class="btn sm dark" data-ack="${esc(c.id)}">Got it</button></div>`).join('')}</div>`;
  }
  const pipSupported = () => typeof window !== 'undefined' && 'documentPictureInPicture' in window;
  function renderSheet() {
    const sh = $('#callSheet');
    if (!sh || !sh.classList.contains('show')) return;
    const ld = leader(), m = me();
    sh.innerHTML = `<div class="sheet-head"><span style="color:var(--accent)">${icon('phone')}</span><h2>Call someone</h2><button class="btn icon" data-x aria-label="Close">${icon('x')}</button></div>
    <div class="sheet-body">
      <p class="cl-hint">Their screen shakes and shows your name. They answer <b>On my way</b> or <b>Not now</b>. No answer in 45 seconds is a missed call they must dismiss.</p>
      <p class="cl-hint">Tap ☆ to pin someone. Pinned people sit next to the phone icon at the top, and in the floating window, for one-tap calling.</p>
      ${missedSheetHTML()}
      ${ld && ld.id !== m.id ? `<button class="cl-leader" data-call="${esc(ld.id)}">${avatar(ld)}<span><small>${icon('crown')}Team leader</small><b dir="auto">Call ${esc(ld.name)}</b></span>${icon('phone')}</button>` : ''}
      ${peopleList(false, ld && ld.id !== m.id ? ld.id : null)}
      <h3 class="cl-h">Recent calls</h3>
      ${recentHTML()}
      <div class="cl-widget">
        <div><b>Floating window</b><small>${pipSupported()
          ? 'Your projects in a small window that stays on top of Excel, Outlook and everything else. Calls ring there too. Nothing to install.'
          : 'Your projects in a small separate window. Calls ring there too.'}</small></div>
        <button class="btn sm dark" data-widget="1">${icon('pip')}Open</button>
      </div>
      ${S().mode === 'mock' ? '<button class="btn sm ghost" data-demoring="1" style="margin-top:10px">Demo: someone calls me</button>' : ''}
    </div>`;
    $('[data-x]', sh).onclick = () => { sh.classList.remove('show'); if (!$('.sheet.show') && !$('#page.show') && !$('#assetsPage.show')) $('#scrim').classList.remove('show'); };
    sh.onclick = (e) => { if (!e.target.closest('[data-x]')) onClick(e); };
  }

  setWidgetCalls(call, togglePin, ack);
  return { sync, call, renderSheet, widgetPeople, widgetMissed, missedCount: () => (S() && me() ? missed().length : 0), pinBarHTML, onClick };
}
