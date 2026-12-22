// Turns an Anghami share link (open.anghami.com/<code>) into the playlist, song or album
// address the Music spot plays. The browser cannot fetch that page itself (no CORS), so a
// signed-in team member asks this function. Only open.anghami.com is fetched, and only
// anghami.com playlist/song/album addresses are returned.
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';
import { allowedOrigins, authorize, corsHeaders, findPersonByEmail, json } from '../_shared/http.ts';

const SHORT_HOST = 'open.anghami.com';
const TARGET = /^(?:https?:\/\/)?(?:www\.|play\.)?anghami\.com\/(playlist|song|album)\/(\d+)/i;

/** Finds the first playlist/song/album address in the share page (canonical link, og:url, redirect or links). */
export function findTarget(finalUrl: string, html: string): { kind: string; id: string } | null {
  const candidates = [finalUrl];
  for (const m of html.matchAll(/<meta[^>]+(?:property|name)=["'](?:og:url|og:video:url)["'][^>]*>/gi)) candidates.push(m[0]);
  for (const m of html.matchAll(/<link[^>]+rel=["']canonical["'][^>]*>/gi)) candidates.push(m[0]);
  for (const m of html.matchAll(/https?:\/\/(?:www\.|play\.)?anghami\.com\/(?:playlist|song|album)\/\d+/gi)) candidates.push(m[0]);
  for (const text of candidates) {
    const decoded = text.replace(/&#x3D;/g, '=').replace(/&amp;/g, '&');
    const m = TARGET.exec(decoded.replace(/^.*?(?=(?:https?:\/\/)?(?:www\.|play\.)?anghami\.com\/)/i, ''));
    if (m) return { kind: m[1].toLowerCase(), id: m[2] };
  }
  return null;
}

Deno.serve(async (req: Request): Promise<Response> => {
  const env = Deno.env.toObject();
  const origin = req.headers.get('origin');
  const cors = corsHeaders(origin, allowedOrigins(env));
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' }, cors);

  try {
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: 'bad_request' }, cors); }
    const raw = String(body?.url ?? '').trim();
    let u: URL;
    try { u = new URL(raw); } catch { return json(400, { error: 'bad_link' }, cors); }
    if (u.protocol !== 'https:' || u.hostname.toLowerCase() !== SHORT_HOST) return json(400, { error: 'bad_link' }, cors);

    const db = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const auth = await authorize(req, {
      cronSecret: '',
      getUserEmail: async (jwt) => (await db.auth.getUser(jwt)).data.user?.email ?? null,
      findPersonByEmail: (email) => findPersonByEmail(db, email),
    }, { cron: false, user: true });
    if (auth.kind !== 'user') return json(401, { error: 'unauthorized' }, cors);

    const res = await fetch(u.toString(), {
      redirect: 'follow',
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; RedconTeamMusic/1.0)', accept: 'text/html,*/*' },
      signal: AbortSignal.timeout(8000),
    });
    const finalUrl = res.url || u.toString();
    const html = (await res.text()).slice(0, 300_000);
    const found = findTarget(finalUrl, html);
    if (!found) return json(404, { error: 'not_found' }, cors);
    return json(200, { kind: found.kind, id: found.id, url: `https://www.anghami.com/${found.kind}/${found.id}` }, cors);
  } catch (_err) {
    return json(502, { error: 'resolve_failed' }, cors);
  }
});
