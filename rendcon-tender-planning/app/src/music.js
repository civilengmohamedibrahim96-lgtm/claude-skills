// Team music spot: a shared list of Anghami links and one player that stays
// on while people move around the app. Nothing plays until someone presses Play.
import { esc, icon } from './lib/util.js';
import { parseMusicLink, isAnghamiShortLink } from './lib/music-link.js';

export function createMusic({ dl, toast, closeSheet, openSheet }) {
  const dock = document.getElementById('musicDock');
  const frame = document.getElementById('mdFrame');
  const nowEl = document.getElementById('mdNow');
  const sheetEl = document.getElementById('musicSheet');
  let list = [];
  let playingId = null;

  const who = (id) => list.find((x) => x.id === id);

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
  }

  function row(m) {
    const on = m.id === playingId;
    return `<li class="mu-row ${on ? 'on' : ''}">
      <div class="mu-t"><b dir="auto">${esc(m.title)}</b><small>${esc(m.addedBy || '')}</small></div>
      <div class="mu-a">
        <button type="button" class="btn sm" data-mplay="${esc(m.id)}" ${on ? 'disabled' : ''}>${icon('sync')}${on ? 'Playing' : 'Play'}</button>
        <a class="btn ghost icon sm" href="${esc(m.url)}" target="_blank" rel="noopener" aria-label="Open ${esc(m.title)} in Anghami" title="Open in Anghami">${icon('ext')}</a>
        <button type="button" class="btn ghost icon sm" data-mdel="${esc(m.id)}" aria-label="Remove ${esc(m.title)}" title="Remove">${icon('trash')}</button>
      </div></li>`;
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
      if (!parseMusicLink(url) && !isAnghamiShortLink(url)) { toast('Paste an Anghami or YouTube link', 'x'); return; }
      try {
        await dl.addMusic({ title, url });
        await load();
        render();
      } catch (err) { toast(esc(err.message || 'Could not add that link'), 'x'); }
    };
    sheetEl.querySelectorAll('[data-mplay]').forEach((b) => b.addEventListener('click', () => {
      const m = who(b.dataset.mplay);
      if (m) play(m);
    }));
    sheetEl.querySelectorAll('[data-mdel]').forEach((b) => b.addEventListener('click', async () => {
      const m = who(b.dataset.mdel);
      if (!m) return;
      try {
        await dl.deleteMusic(m.id);
        if (m.id === playingId) stop();
        await load();
        render();
      } catch (err) { toast(esc(err.message || 'Could not remove that link'), 'x'); }
    }));
  }

  document.getElementById('mdList').addEventListener('click', () => openSheet());
  document.getElementById('mdStop').addEventListener('click', stop);

  return {
    async open() { await load(); render(); },
    render,
    async refresh() { await load(); render(); },
  };
}
