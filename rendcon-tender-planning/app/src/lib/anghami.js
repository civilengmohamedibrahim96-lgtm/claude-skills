// Anghami links the team can paste into the Music spot.
// Only playlist, song and album links on anghami.com are accepted.
const LINK = /^https:\/\/(?:www\.|play\.)?anghami\.com\/(playlist|song|album)\/(\d+)(?:[/?#][^\s]*)?$/i;

/** Returns {kind, id, url, embed} for a valid Anghami link, otherwise null. */
export function parseAnghamiLink(input) {
  const url = String(input ?? '').trim();
  const m = LINK.exec(url);
  if (!m) return null;
  const kind = m[1].toLowerCase();
  const id = m[2];
  // Embeddable player address. Not yet verified in a real browser (see PR notes).
  return { kind, id, url: url.split(/[?#]/)[0], embed: `https://widget.anghami.com/${kind}/${id}` };
}
