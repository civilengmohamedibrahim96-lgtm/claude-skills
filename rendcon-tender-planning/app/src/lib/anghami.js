// Anghami links the team can paste into the Music spot.
// Accepts playlist, song and album links on anghami.com, including the
// anghami.app.link share links that Anghami's apps create (the real target is
// read from the link's canonical or deep-link parameters). Anything else is refused.
const LINK = /^https:\/\/(?:www\.|play\.)?anghami\.com\/(playlist|song|album)\/(\d+)(?:[/?#][^\s]*)?$/i;
const SHARE_HOST = /^anghami\.app\.link$/i;
const SHARE_KEYS = ['$canonical_url', '$desktop_url', '$ios_url', '$android_url'];

function direct(url) {
  const m = LINK.exec(url);
  if (!m) return null;
  const kind = m[1].toLowerCase();
  const id = m[2];
  // Embeddable player address. Not yet verified in a real browser (see PR notes).
  return { kind, id, url: url.split(/[?#]/)[0], embed: `https://widget.anghami.com/${kind}/${id}` };
}

/** Returns {kind, id, url, embed} for a valid Anghami link, otherwise null. */
export function parseAnghamiLink(input) {
  const raw = String(input ?? '').trim();
  const direct1 = direct(raw);
  if (direct1) return direct1;
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'https:' || !SHARE_HOST.test(u.hostname)) return null;
  for (const key of SHARE_KEYS) {
    const target = u.searchParams.get(key);
    const found = target ? direct(target) : null;
    if (found) return found;
  }
  // Fall back to the deep-link path, e.g. $deeplink_path=playlist/266596550?
  const path = u.searchParams.get('$deeplink_path') || '';
  return direct(`https://play.anghami.com/${path.replace(/^\/+/, '')}`);
}
