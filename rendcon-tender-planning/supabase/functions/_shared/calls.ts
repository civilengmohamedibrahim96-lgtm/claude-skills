// Push a call ("come to my desk") to the callee's devices, for when their Redcon tab is closed.
// The ring itself reaches open tabs through Supabase Realtime; this is the best-effort extra.
import type { Person, PushPayload, PushSender, PushSubscriptionRow } from './types.ts';

export type CallRow = { id: string; caller_id: string; callee_id: string; status: string };
export type CallEvent = 'ring' | 'missed';

export type CallPushDeps = {
  getCall(id: string): Promise<CallRow | null>;
  listPushSubscriptions(personIds: string[]): Promise<PushSubscriptionRow[]>;
  deletePushSubscription(endpoint: string): Promise<void>;
  push: PushSender | null;
  appUrl: string;
};

export type CallPushResult =
  | { ok: true; pushes: number; push: boolean }
  | { ok: false; status: 400 | 403 | 404 | 409; error: string };

export function callPayload(callerName: string, callId: string, event: CallEvent, appUrl: string): PushPayload {
  const url = (appUrl || '').replace(/\/$/, '') + '/#calls';
  return event === 'ring'
    ? { title: `${callerName} is calling you`, body: 'Open Redcon to reply: on my way, or not now.', url, tag: `call-${callId}` }
    : { title: `Missed call from ${callerName}`, body: 'They wanted you at their desk. Open Redcon to see it.', url, tag: `call-${callId}` };
}

export async function pushCall(deps: CallPushDeps, caller: Person, callId: unknown, event: unknown): Promise<CallPushResult> {
  if (typeof callId !== 'string' || callId === '' || (event !== 'ring' && event !== 'missed')) {
    return { ok: false, status: 400, error: 'bad_request' };
  }
  const call = await deps.getCall(callId);
  if (!call) return { ok: false, status: 404, error: 'not_found' };
  if (call.caller_id !== caller.id) return { ok: false, status: 403, error: 'forbidden' };
  const wanted = event === 'ring' ? 'ringing' : 'missed';
  if (call.status !== wanted) return { ok: false, status: 409, error: 'call_state' };
  if (!deps.push) return { ok: true, pushes: 0, push: false };

  const payload = callPayload(caller.name, call.id, event, deps.appUrl);
  // A ring is useless after the 45 s window; a missed call may wait for the device to wake up.
  const ttl = event === 'ring' ? 45 : 12 * 3600;
  let pushes = 0;
  for (const sub of await deps.listPushSubscriptions([call.callee_id])) {
    const outcome = await deps.push.send(sub, payload, { ttl });
    if (outcome === 'ok') pushes++;
    else if (outcome === 'gone') await deps.deletePushSubscription(sub.endpoint);
  }
  return { ok: true, pushes, push: true };
}
