// Links the team can paste into the Music spot: Anghami (playlist, song, album)
// and YouTube (video or playlist). Anything else is refused.
import { parseAnghamiLink } from './anghami.js';

const YT_VIDEO = /^[A-Za-z0-9_-]{11}$/;
const YT_LIST = /^[A-Za-z0-9_-]{10,64}$/;
const YT_HOSTS = new Set(['youtube.com', 'm.youtube.com', 'music.youtube.com']);

function parseYouTube(input) {
  let u;
  try { u = new URL(String(input ?? '').trim()); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  let vid = null;
  if (host === 'youtu.be') vid = u.pathname.slice(1).split('/')[0];
  else if (YT_HOSTS.has(host)) {
    if (u.pathname === '/watch') vid = u.searchParams.get('v');
    else {
      const m = /^\/(?:embed|shorts)\/([^/]+)/.exec(u.pathname);
      if (m) vid = m[1];
    }
  } else return null;
  let list = u.searchParams.get('list');
  if (vid && !YT_VIDEO.test(vid)) vid = null;
  if (list && !YT_LIST.test(list)) list = null;
  if (!vid && !list) return null;
  if (vid) {
    return {
      provider: 'youtube', kind: 'video', id: vid,
      url: `https://www.youtube.com/watch?v=${vid}`,
      embed: `https://www.youtube-nocookie.com/embed/${vid}`,
    };
  }
  return {
    provider: 'youtube', kind: 'playlist', id: list,
    url: `https://www.youtube.com/playlist?list=${list}`,
    embed: `https://www.youtube-nocookie.com/embed/videoseries?list=${list}`,
  };
}

/** Returns {provider, kind, id, url, embed} for a valid Anghami or YouTube link, otherwise null. */
export function parseMusicLink(input) {
  const a = parseAnghamiLink(input);
  if (a) return { provider: 'anghami', ...a };
  return parseYouTube(input);
}

/** True for an Anghami share link (open.anghami.com/...). The browser can't read these; the server resolves them. */
export function isAnghamiShortLink(input) {
  return /^https:\/\/open\.anghami\.com\/[^\s]+$/i.test(String(input ?? '').trim());
}
