// Team music spot: a shared list of Anghami and YouTube links and one player that stays
// on while people move around the app. Nothing plays until someone presses Play, or accepts
// an invitation to listen together. Each person listens on their own device.
import { esc, icon } from './lib/util.js';
import { parseMusicLink, isAnghamiShortLink } from './lib/music-link.js';

export function createMusic({ dl, toast, closeSheet, openSheet }) {
  const dock = document.getElementById('musicDock');
  const frame = document.getElementById('mdFrame');
  const nowEl = document.getElementById('mdNow');
  const sheetEl = document.getElementById('musicSheet');
  let list = [];
  let requests = [];
  let people = [];
  let playingId = null;
  let pickFor = null;     // link id whose "listen together" picker is open
  let inviteEl = null;    // floating card for an invitation waiting for this person

  const who = (id) => list.find((x) => x.id === id);
  const nameOf = (id) => people.find((p) => p.id === id)?.name || 'Someone';

  const SIGNED_IN_KEY = 'redcon-anghami-signed-in';
  const isAnghami = (item) => /anghami\.com/i.test(item.url || '');
  const alreadySignedIn = () => { try { return localStorage.getItem(SIGNED_IN_KEY) === '1'; } catch (_) { return false; } };

  // Anghami plays best signed in, so ask first. Resolves true when the person chooses to play.
  function askSignIn(item) {
    return new Promise((resolve) => {
      const card = document.createElement('div');
      card.className = 'mu-invite';
      card.setAttribute('role', 'dialog');
      card.innerHTML = `<div class="mu-invite-t"><b>Sign in to Anghami first</b><br>Sign in to Anghami in a new tab, then come back and press Play.</div>
        <div class="mu-invite-a">
          <a class="btn ghost sm" href="https://play.anghami.com/" target="_blank" rel="noopener">Open Anghami sign-in</a>
          <button type="button" class="btn primary sm" data-gok>I'm signed in, play</button>
          <button type="button" class="btn ghost sm" data-gno>Cancel</button>
        </div>`;
      const done = (ok) => { card.remove(); resolve(ok); };
      card.querySelector('[data-gok]').onclick = () => {
        try { localStorage.setItem(SIGNED_IN_KEY, '1'); } catch (_) { /* storage blocked: ask again next time */ }
        done(true);
      };
      card.querySelector('[data-gno]').onclick = () => done(false);
      document.body.appendChild(card);
    });
  }

  async function playWithSignIn(item) {
    if (isAnghami(item) && !alreadySignedIn()) {
      const ok = await askSignIn(item);
      if (!ok) return;
    }
    play(item);
  }

  function play(item) {
    playingId = item.id;
    frame.src = item.embed;
    nowEl.textContent = item.title;
    dock.hidden = false;
    render();
  }

  function stop() {
    playingId = null;
    frame.removeAttribute('src');
    dock.hidden = true;
    render();
  }

  async function load() {
    list = await dl.listMusic();
    requests = await dl.listListenRequests();
    people = await dl.listTeamPeople();
  }

  function invitesWaiting() {
    return requests.filter((r) => r.mine && r.status === 'pending' && who(r.linkId));
  }

  function renderInvites() {
    const pending = invitesWaiting();
    if (!pending.length) {
      inviteEl?.remove();
      inviteEl = null;
      return;
    }
    if (!inviteEl) {
      inviteEl = document.createElement('div');
      inviteEl.className = 'mu-invite';
      inviteEl.setAttribute('role', 'alert');
      document.body.appendChild(inviteEl);
    }
    const r = pending[0];
    const link = who(r.linkId);
    inviteEl.innerHTML = `<div class="mu-invite-t"><b>${esc(nameOf(r.hostId))}</b> invites you to listen to <b dir="auto">${esc(link.title)}</b></div>
      <div class="mu-invite-a">
        <button type="button" class="btn primary sm" data-macc>Accept</button>
        <button type="button" class="btn ghost sm" data-mdec>Decline</button>
      </div>`;
    inviteEl.querySelector('[data-macc]').onclick = () => respond(r, true);
    inviteEl.querySelector('[data-mdec]').onclick = () => respond(r, false);
  }

  async function respond(r, accept) {
    try {
      await dl.respondListen(r.id, accept);
      const link = who(r.linkId);
      if (accept && link) {
        await playWithSignIn(link);
        toast(`Listening to ${esc(link.title)}`);
      }
      await refresh();
    } catch (err) { toast(esc(err.message || 'Could not answer that invitation'), 'x'); }
  }

  // Host's status line under a link: how many invitees are listening, waiting or declined.
  function inviteStatus(m) {
    const sent = requests.filter((r) => !r.mine && r.linkId === m.id);
    if (!sent.length) return '';
    const count = (s) => sent.filter((r) => r.status === s).length;
    const parts = [];
    if (count('accepted')) parts.push(`${count('accepted')} listening`);
    if (count('pending')) parts.push(`${count('pending')} waiting`);
    if (count('declined')) parts.push(`${count('declined')} declined`);
    return `<small class="mu-status">Invited: ${esc(parts.join(' · '))}</small>`;
  }

  function picker(m) {
    return `<div class="mu-pick">
      <p class="mu-note">Choose who to invite. Each person has to accept before it starts on their device.</p>
      ${people.length ? `<label class="mu-check"><input type="checkbox" data-mall> Everyone</label>` : '<p class="mu-note">No other team members yet.</p>'}
      ${people.map((p) => `<label class="mu-check"><input type="checkbox" data-mperson="${esc(p.id)}"> ${esc(p.name)}</label>`).join('')}
      <div class="mu-pick-a">
        <button type="button" class="btn primary sm" data-msend="${esc(m.id)}">Send invite</button>
        <button type="button" class="btn ghost sm" data-mcancel>Cancel</button>
      </div>
    </div>`;
  }

  function row(m) {
    const on = m.id === playingId;
    return `<li class="mu-row ${on ? 'on' : ''}">
      <div class="mu-t"><b dir="auto">${esc(m.title)}</b><small>${esc(m.addedBy || '')}</small>${inviteStatus(m)}</div>
      <div class="mu-a">
        <button type="button" class="btn sm" data-mplay="${esc(m.id)}" ${on ? 'disabled' : ''}>${icon('sync')}${on ? 'Playing' : 'Play'}</button>
        <button type="button" class="btn ghost sm" data-mtogether="${esc(m.id)}" aria-expanded="${pickFor === m.id}">Listen together</button>
        <a class="btn ghost icon sm" href="${esc(m.url)}" target="_blank" rel="noopener" aria-label="Open ${esc(m.title)} in Anghami" title="Open in Anghami">${icon('ext')}</a>
        <button type="button" class="btn ghost icon sm" data-mdel="${esc(m.id)}" aria-label="Remove ${esc(m.title)}" title="Remove">${icon('trash')}</button>
      </div>
      ${pickFor === m.id ? picker(m) : ''}
    </li>`;
  }

  function render() {
    if (!sheetEl) return;
    sheetEl.innerHTML = `<div class="sheet-head">
        <h2>Team music</h2>
        <button type="button" class="btn ghost icon" data-mclose aria-label="Close">${icon('x')}</button>
      </div>
      <div class="sheet-body">
      <p class="mu-note">Paste an Anghami or YouTube link. Anyone on the team can play it here. Each person listens on their own device, and the music keeps playing while you move around the app.</p>
      <form class="mu-add" id="muAdd">
        <label class="sr" for="muUrl">Anghami link</label>
        <input id="muUrl" type="url" placeholder="Anghami or YouTube link" autocomplete="off" required>
        <label class="sr" for="muTitle">Name (optional)</label>
        <input id="muTitle" placeholder="Name (optional)" maxlength="120" autocomplete="off">
        <button class="btn primary" type="submit">${icon('plus')}Add</button>
      </form>
      ${list.length ? `<ul class="mu-list">${list.map(row).join('')}</ul>` : '<p class="mu-empty">No music yet. Add the first link above.</p>'}
      ${playingId ? '<button type="button" class="btn ghost" data-mstop>Stop music</button>' : ''}
      </div>`;

    sheetEl.querySelector('[data-mclose]').onclick = () => closeSheet();
    sheetEl.querySelector('[data-mstop]')?.addEventListener('click', stop);
    sheetEl.querySelector('#muAdd').onsubmit = async (e) => {
      e.preventDefault();
      const url = sheetEl.querySelector('#muUrl').value;
      const title = sheetEl.querySelector('#muTitle').value;
      // Share links from open.anghami.com are resolved by the server in addMusic.
      if (!parseMusicLink(url) && !isAnghamiShortLink(url)) { toast('Paste an Anghami or YouTube link', 'x'); return; }
      try {
        await dl.addMusic({ title, url });
        await refresh();
      } catch (err) { toast(esc(err.message || 'Could not add that link'), 'x'); }
    };
    sheetEl.querySelectorAll('[data-mplay]').forEach((b) => b.addEventListener('click', () => {
      const m = who(b.dataset.mplay);
      if (m) playWithSignIn(m);
    }));
    sheetEl.querySelectorAll('[data-mtogether]').forEach((b) => b.addEventListener('click', () => {
      pickFor = pickFor === b.dataset.mtogether ? null : b.dataset.mtogether;
      render();
    }));
    sheetEl.querySelector('[data-mcancel]')?.addEventListener('click', () => { pickFor = null; render(); });
    sheetEl.querySelector('[data-mall]')?.addEventListener('change', (e) => {
      sheetEl.querySelectorAll('[data-mperson]').forEach((c) => { c.checked = e.target.checked; });
    });
    sheetEl.querySelectorAll('[data-msend]').forEach((b) => b.addEventListener('click', async () => {
      const inviteeIds = [...sheetEl.querySelectorAll('[data-mperson]:checked')].map((c) => c.dataset.mperson);
      try {
        await dl.requestListen({ linkId: b.dataset.msend, inviteeIds });
        toast(`Invitation sent to ${inviteeIds.length} ${inviteeIds.length === 1 ? 'person' : 'people'}`);
        pickFor = null;
        await refresh();
      } catch (err) { toast(esc(err.message || 'Could not send the invitation'), 'x'); }
    }));
    sheetEl.querySelectorAll('[data-mdel]').forEach((b) => b.addEventListener('click', async () => {
      const m = who(b.dataset.mdel);
      if (!m) return;
      try {
        await dl.deleteMusic(m.id);
        if (m.id === playingId) stop();
        await refresh();
      } catch (err) { toast(esc(err.message || 'Could not remove that link'), 'x'); }
    }));
  }

  // Reloads the data and redraws. The sheet is left alone while someone is choosing invitees.
  async function refresh() {
    await load();
    renderInvites();
    if (pickFor === null) render();
  }

  document.getElementById('mdList').addEventListener('click', () => openSheet());
  document.getElementById('mdStop').addEventListener('click', stop);

  return {
    async open() { await load(); renderInvites(); render(); },
    render,
    refresh,
  };
}
