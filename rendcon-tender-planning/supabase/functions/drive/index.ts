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

/** Raised when Google no longer accepts the saved refresh token (revoked, or expired in Testing mode). */
class DriveReconnectError extends Error {
  code = 'drive_reconnect';
}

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
  const res = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body });
  if (!res.ok) {
    const data: any = await res.json().catch(() => null);
    if (data?.error === 'invalid_grant') throw new DriveReconnectError('drive_reconnect');
  }
  const data = await googleJson(res);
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

/** Creates (once) the team root folder and the project's folder, and returns a short-lived access token. */
async function ensureProjectFolder(db: any, env: Record<string, string>, projectId: string): Promise<
  | { ok: true; accessToken: string; expiresIn: number; folderId: string; rootFolderId: string }
  | { ok: false; status: number; error: string }
> {
  const { data: conn } = await db.from('drive_connection').select('refresh_token').eq('id', 1).maybeSingle();
  if (!conn) return { ok: false, status: 409, error: 'drive_not_connected' };
  const { data: project, error: pe } = await db.from('projects').select('id, title, drive_folder_id').eq('id', projectId).maybeSingle();
  if (pe) throw new Error(pe.message);
  if (!project) return { ok: false, status: 404, error: 'project_not_found' };
  const { data: s } = await db.from('settings').select('value').eq('key', 'drive').maybeSingle();
  const { accessToken, expiresIn } = await accessTokenFrom(conn.refresh_token, env);
  const rootId = await ensureFolder(accessToken, s?.value?.rootFolderId ?? '', ROOT_NAME, null);
  const folderId = await ensureFolder(accessToken, project.drive_folder_id ?? '', `${String(project.title).slice(0, 80)} (${project.id.slice(0, 8)})`, rootId);
  let keptFolderId = folderId;
  if (folderId !== project.drive_folder_id) {
    // compare-and-set: only write when the stored id is still the one we read, so two first uploads cannot both keep a folder
    let claim = db.from('projects').update({ drive_folder_id: folderId }).eq('id', projectId);
    claim = project.drive_folder_id ? claim.eq('drive_folder_id', project.drive_folder_id) : claim.is('drive_folder_id', null);
    const { data: won } = await claim.select('id');
    if (!won || won.length === 0) {
      const { data: current } = await db.from('projects').select('drive_folder_id').eq('id', projectId).maybeSingle();
      if (current?.drive_folder_id) {
        keptFolderId = current.drive_folder_id;
        // the folder we just created is a duplicate: move it to the Drive trash
        await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}?fields=id`, {
          method: 'PATCH',
          headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
          body: JSON.stringify({ trashed: true }),
        }).catch(() => null);
      }
    }
  }
  if (rootId !== s?.value?.rootFolderId) await db.from('settings').upsert({ key: 'drive', value: { ...(s?.value ?? {}), rootFolderId: rootId } });
  return { ok: true, accessToken, expiresIn, folderId: keptFolderId, rootFolderId: rootId };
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
    if (!['authorize_url', 'exchange', 'token', 'ensure_folder', 'trash_folder'].includes(action)) return json(400, { error: 'bad_request' }, cors);

    const db = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    // ensure_folder is called by the database trigger (cron secret) when a project is created
    const auth = await authorize(req, {
      cronSecret: env.CRON_SECRET ?? '',
      getUserEmail: async (jwt) => (await db.auth.getUser(jwt)).data.user?.email ?? null,
      findPersonByEmail: (email) => findPersonByEmail(db, email),
    }, { cron: action === 'ensure_folder', user: action !== 'ensure_folder' });
    if (auth.kind === 'denied') return json(auth.status, { error: 'unauthorized' }, cors);
    if (action !== 'ensure_folder' && auth.kind !== 'user') return json(401, { error: 'unauthorized' }, cors);

    if (!env.GOOGLE_DRIVE_CLIENT_ID || !env.GOOGLE_DRIVE_CLIENT_SECRET) return json(503, { error: 'drive_not_configured' }, cors);

    const redirectUri = typeof body.redirectUri === 'string' ? body.redirectUri : '';
    if (['authorize_url', 'exchange'].includes(action) && !allowedOrigins(env).includes(originOf(redirectUri))) return json(400, { error: 'bad_redirect' }, cors);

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

    if (action === 'trash_folder') {
      // moves the project's Drive folder (and its files) to the Drive trash; the app created it, so drive.file allows it
      const projectId = typeof body.projectId === 'string' ? body.projectId : '';
      if (!projectId) return json(400, { error: 'bad_request' }, cors);
      const { data: conn } = await db.from('drive_connection').select('refresh_token').eq('id', 1).maybeSingle();
      const { data: project } = await db.from('projects').select('id, drive_folder_id').eq('id', projectId).maybeSingle();
      if (!project) return json(404, { error: 'project_not_found' }, cors);
      if (!conn || !project.drive_folder_id) return json(200, { ok: true, skipped: true }, cors);
      const { accessToken } = await accessTokenFrom(conn.refresh_token, env);
      const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(project.drive_folder_id)}?fields=id`, {
        method: 'PATCH',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ trashed: true }),
      });
      // 404: already gone from Drive, which is what the user asked for
      if (!res.ok && res.status !== 404) return json(502, { error: 'drive_failed' }, cors);
      return json(200, { ok: true }, cors);
    }

    // action === 'token' or 'ensure_folder': the project's folder (created on first use) and, for 'token', a short-lived access token
    const projectId = typeof body.projectId === 'string' ? body.projectId : '';
    if (!projectId) return json(400, { error: 'bad_request' }, cors);
    const r = await ensureProjectFolder(db, env, projectId);
    if (!r.ok) return json(r.status, { error: r.error }, cors);
    if (action === 'ensure_folder') return json(200, { folderId: r.folderId }, cors);
    return json(200, { accessToken: r.accessToken, expiresIn: r.expiresIn, folderId: r.folderId, rootFolderId: r.rootFolderId }, cors);
  } catch (err) {
    if ((err as any)?.code === 'drive_reconnect') {
      const db = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
      await db.from('drive_connection').delete().eq('id', 1);
      const { data: s } = await db.from('settings').select('value').eq('key', 'drive').maybeSingle();
      await db.from('settings').upsert({ key: 'drive', value: { ...(s?.value ?? {}), connected: false } });
      return json(409, { error: 'drive_reconnect' }, corsHeaders(req.headers.get('origin'), allowedOrigins(env)));
    }
    console.error('drive', (err as Error).message);
    return json(502, { error: 'drive_failed', detail: (err as Error).message }, corsHeaders(req.headers.get('origin'), allowedOrigins(Deno.env.toObject())));
  }
});
