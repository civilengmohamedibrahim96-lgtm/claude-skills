// Google Drive connection for the project files. The browser never sees the client secret or the
// refresh token: it asks this function for a consent URL, exchanges the returned code here, and
// later asks for a short-lived access token plus the project's Drive folder. The browser then
// uploads the file straight to Google Drive and records it in project_files.
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';
import { allowedOrigins, authorize, corsHeaders, findPersonByEmail, json } from '../_shared/http.ts';

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const ROOT_NAME = 'Redcon Tender Planning';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

const originOf = (u: string): string => { try { return new URL(u).origin; } catch { return ''; } };

async function googleJson(res: Response): Promise<any> {
  const data: any = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error_description ?? data?.error?.message ?? `google_${res.status}`);
  return data;
}

async function accessTokenFrom(refreshToken: string, env: Record<string, string>): Promise<{ accessToken: string; expiresIn: number }> {
  const body = new URLSearchParams({
    client_id: env.GOOGLE_DRIVE_CLIENT_ID ?? '',
    client_secret: env.GOOGLE_DRIVE_CLIENT_SECRET ?? '',
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });
  const data = await googleJson(await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body }));
  return { accessToken: data.access_token, expiresIn: Number(data.expires_in) || 3600 };
}

/** Returns the id of a live (not trashed) folder, creating it under parent when missing. */
async function ensureFolder(token: string, existingId: string, name: string, parent: string | null): Promise<string> {
  if (existingId) {
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(existingId)}?fields=id,trashed`, {
      headers: { authorization: `Bearer ${token}` },
    });
    if (res.ok) {
      const f: any = await res.json();
      if (!f.trashed) return f.id;
    }
  }
  const data = await googleJson(await fetch('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name, mimeType: FOLDER_MIME, ...(parent ? { parents: [parent] } : {}) }),
  }));
  return data.id;
}

Deno.serve(async (req) => {
  const env = Deno.env.toObject();
  const cors = corsHeaders(req.headers.get('origin'), allowedOrigins(env));
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' }, cors);

  try {
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: 'bad_request' }, cors); }
    const action = body?.action;
    if (!['authorize_url', 'exchange', 'token'].includes(action)) return json(400, { error: 'bad_request' }, cors);

    const db = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const auth = await authorize(req, {
      cronSecret: '',
      getUserEmail: async (jwt) => (await db.auth.getUser(jwt)).data.user?.email ?? null,
      findPersonByEmail: (email) => findPersonByEmail(db, email),
    }, { cron: false, user: true });
    if (auth.kind !== 'user') return json(auth.kind === 'denied' ? auth.status : 401, { error: 'unauthorized' }, cors);

    if (!env.GOOGLE_DRIVE_CLIENT_ID || !env.GOOGLE_DRIVE_CLIENT_SECRET) return json(503, { error: 'drive_not_configured' }, cors);

    const redirectUri = typeof body.redirectUri === 'string' ? body.redirectUri : '';
    if (action !== 'token' && !allowedOrigins(env).includes(originOf(redirectUri))) return json(400, { error: 'bad_redirect' }, cors);

    if (action === 'authorize_url') {
      const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      url.search = new URLSearchParams({
        client_id: env.GOOGLE_DRIVE_CLIENT_ID,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: SCOPE,
        access_type: 'offline',
        // always show the account chooser, so any Google account can be connected
        prompt: 'select_account consent',
        state: 'drive',
      }).toString();
      return json(200, { url: url.toString() }, cors);
    }

    if (action === 'exchange') {
      const code = typeof body.code === 'string' ? body.code : '';
      if (!code) return json(400, { error: 'bad_request' }, cors);
      const data = await googleJson(await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        body: new URLSearchParams({
          code,
          client_id: env.GOOGLE_DRIVE_CLIENT_ID,
          client_secret: env.GOOGLE_DRIVE_CLIENT_SECRET,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }),
      }));
      if (!data.refresh_token) return json(400, { error: 'no_refresh_token' }, cors);
      const at = new Date().toISOString();
      const who = auth.person.name;
      const { error: e1 } = await db.from('drive_connection').upsert({ id: 1, refresh_token: data.refresh_token, connected_by: who, connected_at: at });
      if (e1) throw new Error(e1.message);
      const { data: s } = await db.from('settings').select('value').eq('key', 'drive').maybeSingle();
      const { error: e2 } = await db.from('settings').upsert({ key: 'drive', value: { ...(s?.value ?? {}), connected: true, connectedBy: who, connectedAt: at } });
      if (e2) throw new Error(e2.message);
      return json(200, { ok: true }, cors);
    }

    // action === 'token': the project's folder (created on first use) and a short-lived access token
    const projectId = typeof body.projectId === 'string' ? body.projectId : '';
    if (!projectId) return json(400, { error: 'bad_request' }, cors);
    const { data: conn } = await db.from('drive_connection').select('refresh_token').eq('id', 1).maybeSingle();
    if (!conn) return json(409, { error: 'drive_not_connected' }, cors);
    const { data: project, error: pe } = await db.from('projects').select('id, title, drive_folder_id').eq('id', projectId).maybeSingle();
    if (pe) throw new Error(pe.message);
    if (!project) return json(404, { error: 'project_not_found' }, cors);

    const { data: s } = await db.from('settings').select('value').eq('key', 'drive').maybeSingle();
    const { accessToken, expiresIn } = await accessTokenFrom(conn.refresh_token, env);
    const rootId = await ensureFolder(accessToken, s?.value?.rootFolderId ?? '', ROOT_NAME, null);
    const projectFolder = await ensureFolder(accessToken, project.drive_folder_id ?? '', `${String(project.title).slice(0, 80)} (${project.id.slice(0, 8)})`, rootId);

    if (projectFolder !== project.drive_folder_id) await db.from('projects').update({ drive_folder_id: projectFolder }).eq('id', projectId);
    if (rootId !== s?.value?.rootFolderId) await db.from('settings').upsert({ key: 'drive', value: { ...(s?.value ?? {}), rootFolderId: rootId } });

    return json(200, { accessToken, expiresIn, folderId: projectFolder, rootFolderId: rootId }, cors);
  } catch (err) {
    console.error('drive', (err as Error).message);
    return json(502, { error: 'drive_failed', detail: (err as Error).message }, corsHeaders(req.headers.get('origin'), allowedOrigins(Deno.env.toObject())));
  }
});
