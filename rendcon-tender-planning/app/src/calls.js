// Team leader + in-office calls ("come to my desk"), and the always-on-top desktop widget.
// The caller rings someone; the callee's screen shakes and shows who is calling, with
// "On my way" or "Not now". No reply in RING_MS = a missed call that stays until "Got it".
import { $, esc, icon, avatar, firstName, ago } from './lib/util.js';
import { RING_MS } from './data/contract.js';

const RESULT_MS = 2 * 60000;        // the caller sees the answer for up to 2 minutes
const pad = (n) => String(n).padStart(2, '0');
const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function createCalls({ dl, getS, toast, refresh }) {
  const S = () => getS();
  const me = () => S() && S().me;
  const userById = (id) => (S().users || []).find((u) => u.id === id);
  const nameOf = (id) => (userById(id) || {}).name || 'Someone';
  const calls = () => S().calls || [];
  const leader = () => (S().users || []).find((u) => u.leader) || null;

  let pip = null;                    // Document Picture-in-Picture window (desktop widget)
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
    if (pip) pip.document.body.classList.add('ringing');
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
    if (pip) pip.document.body.classList.remove('ringing');
    if (!ringingId) return;
    ringingId = null;
    clearInterval(toneTimer); toneTimer = null;
    try { if (navigator.vibrate) navigator.vibrate(0); } catch (_) { /* not supported */ }
  }
  /** Two-note ring plus a buzz on phones and tablets that can vibrate. */
  function tone() {
    try { if (navigator.vibrate) navigator.vibrate([300, 150, 300]); } catch (_) { /* not supported */ }
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === 'suspended') audio.resume();
      const t0 = audio.currentTime;
      [0, 0.22].forEach((d) => {
        const o = audio.createOscillator(), g = audio.createGain();
        o.type = 'sine'; o.frequency.value = d ? 660 : 880;
        g.gain.setValueAtTime(0.0001, t0 + d);
        g.gain.exponentialRampToValueAtTime(0.25, t0 + d + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.18);
        o.connect(g).connect(audio.destination);
        o.start(t0 + d); o.stop(t0 + d + 0.2);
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
        <button class="btn sm dark" data-ack="1">Got it</button>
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
    for (const doc of [document, pip && pip.document].filter(Boolean)) layer(doc).innerHTML = html;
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
    if (pip) renderWidget();
    if ($('#callSheet') && $('#callSheet').classList.contains('show')) renderSheet();
  }

  /** Moves the counters without redrawing (keeps keyboard focus on the buttons). */
  function tick() {
    for (const doc of [document, pip && pip.document].filter(Boolean)) {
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
    if (d.ack) { await dl.ackCalls(null).catch(() => {}); return refresh(true); }
    if (d.callback || d.recall || d.call) return call(d.callback || d.recall || d.call);
    if (d.hangup) { await dl.cancelCall(d.hangup).catch(() => {}); dismissed.add(d.hangup); return refresh(true); }
    if (d.dismiss) { dismissed.add(d.dismiss); return sync(); }
    if (d.widget) return openWidget();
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
  const pipSupported = () => typeof window !== 'undefined' && 'documentPictureInPicture' in window;
  function renderSheet() {
    const sh = $('#callSheet');
    if (!sh || !sh.classList.contains('show')) return;
    const ld = leader(), m = me();
    sh.innerHTML = `<div class="sheet-head"><span style="color:var(--accent)">${icon('phone')}</span><h2>Call someone</h2><button class="btn icon" data-x aria-label="Close">${icon('x')}</button></div>
    <div class="sheet-body">
      <p class="cl-hint">Their screen shakes and shows your name. They answer <b>On my way</b> or <b>Not now</b>. No answer in 45 seconds is a missed call they must dismiss.</p>
      ${ld && ld.id !== m.id ? `<button class="cl-leader" data-call="${esc(ld.id)}">${avatar(ld)}<span><small>${icon('crown')}Team leader</small><b dir="auto">Call ${esc(ld.name)}</b></span>${icon('phone')}</button>` : ''}
      ${peopleList(false, ld && ld.id !== m.id ? ld.id : null)}
      <h3 class="cl-h">Recent calls</h3>
      ${recentHTML()}
      <div class="cl-widget">
        <div><b>Desktop widget</b><small>${pipSupported()
          ? 'A small window that stays on top of Excel, Outlook and everything else: the 4 most urgent projects and the call buttons. Calls ring there too. Nothing to install.'
          : 'Needs Chrome or Edge on a computer. This browser cannot keep a window on top.'}</small></div>
        <button class="btn sm dark" data-widget="1" ${pipSupported() ? '' : 'disabled'}>${icon('pip')}Open widget</button>
      </div>
      ${S().mode === 'mock' ? '<button class="btn sm ghost" data-demoring="1" style="margin-top:10px">Demo: someone calls me</button>' : ''}
    </div>`;
    $('[data-x]', sh).onclick = () => { sh.classList.remove('show'); if (!$('.sheet.show') && !$('#page.show') && !$('#assetsPage.show')) $('#scrim').classList.remove('show'); };
    sh.onclick = (e) => { if (!e.target.closest('[data-x]')) onClick(e); };
  }

  /* ---------- desktop widget (Document Picture-in-Picture: always on top, Chrome/Edge 116+) ---------- */
  /** The 4 most urgent open projects: overdue first, then the nearest submission date. */
  function urgentHTML() {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const list = (S().projects || []).filter((p) => p.due && !p.tags.includes('sub') && !p.tags.includes('pp'))
      .map((p) => ({ p, d: Math.round((new Date(p.due + 'T00:00:00') - today) / 864e5) }))
      .sort((a, b) => a.d - b.d).slice(0, 4);
    if (!list.length) return '<p class="cl-empty">No open project has a submission date.</p>';
    return `<div class="w-due">${list.map(({ p, d }) => `<a class="wd-row" href="#p/${esc(p.id)}" data-open="${esc(p.id)}"><span class="wd-d ${d < 0 ? 'late' : d <= 3 ? 'soon' : ''}">${d < 0 ? `${-d}d late` : d === 0 ? 'Today' : d === 1 ? 'Tomorrow' : `${d} days`}</span><span class="wd-t"><b dir="auto">${esc(p.title)}</b><small>${p.columnId && userById(p.columnId) ? esc(firstName(userById(p.columnId).name)) : 'Not assigned yet'}</small></span></a>`).join('')}</div>`;
  }
  function renderWidget() {
    if (!pip) return;
    const body = $('#wBody', pip.document);
    if (!body) return;
    body.innerHTML = `<div class="w-head"><b>Redcon</b><small>${esc(firstName(me().name))}</small></div>
      <h3 class="w-h">${icon('cal')}Most urgent</h3>${urgentHTML()}
      <h3 class="w-h">${icon('phone')}Call</h3>${peopleList(true)}`;
  }
  async function openWidget() {
    if (!pipSupported()) return toast('The desktop widget needs Chrome or Edge on a computer', 'x', 5000);
    if (pip) { try { pip.focus(); } catch (_) { /* ignore */ } return; }
    try {
      pip = await window.documentPictureInPicture.requestWindow({ width: 320, height: 460 });
    } catch (err) {
      pip = null;
      return toast(esc(err.message || 'Could not open the widget'), 'x', 5000);
    }
    const d = pip.document;
    d.title = 'Redcon';
    document.head.querySelectorAll('link[rel="stylesheet"],style').forEach((n) => d.head.appendChild(n.cloneNode(true)));
    const sprite = document.querySelector('body > svg');
    if (sprite) d.body.appendChild(sprite.cloneNode(true));
    d.body.classList.add('widget');
    const main = d.createElement('div');
    main.id = 'wBody';
    d.body.appendChild(main);
    main.addEventListener('click', (e) => {
      const o = e.target.closest('[data-open]');
      if (o) { e.preventDefault(); location.hash = '#p/' + o.dataset.open; try { window.focus(); } catch (_) { /* ignore */ } return; }
      onClick(e);
    });
    pip.addEventListener('pagehide', () => { pip = null; });
    renderWidget();
    sync();
  }

  return { sync, call, renderSheet, openWidget, pipSupported };
}
