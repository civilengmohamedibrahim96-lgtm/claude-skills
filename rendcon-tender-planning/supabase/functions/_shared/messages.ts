// Push a team chat message to the recipients' devices, for when their Redcon tab is closed.
// Open tabs already get the message through Supabase Realtime; this is the best-effort extra.
import type { Person, PushPayload, PushSender, PushSubscriptionRow } from './types.ts';

export type MessageRow = { id: string; sender_id: string; recipient_id: string | null; body: string };

export type MessagePushDeps = {
  getMessage(id: string): Promise<MessageRow | null>;
  listPeople(): Promise<Person[]>;                       // active people
  listPushSubscriptions(personIds: string[]): Promise<PushSubscriptionRow[]>;
  deletePushSubscription(endpoint: string): Promise<void>;
  push: PushSender | null;
  appUrl: string;
};

export type MessagePushResult =
  | { ok: true; pushes: number; push: boolean }
  | { ok: false; status: 400 | 403 | 404; error: string };

const BODY_MAX = 140;

export function messagePayload(senderName: string, senderId: string, body: string, toEveryone: boolean, appUrl: string): PushPayload {
  const text = body.replace(/\s+/g, ' ').trim();
  return {
    title: toEveryone ? `${senderName} to everyone` : `Message from ${senderName}`,
    body: text.length > BODY_MAX ? text.slice(0, BODY_MAX - 1) + '…' : text,
    url: (appUrl || '').replace(/\/$/, '') + '/#chat/' + (toEveryone ? 'all' : senderId),
    // one notification per conversation: a new message replaces the older one
    tag: toEveryone ? 'msg-all' : `msg-${senderId}`,
  };
}

export async function pushMessage(deps: MessagePushDeps, sender: Person, messageId: unknown): Promise<MessagePushResult> {
  if (typeof messageId !== 'string' || messageId === '') return { ok: false, status: 400, error: 'bad_request' };
  const msg = await deps.getMessage(messageId);
  if (!msg) return { ok: false, status: 404, error: 'not_found' };
  if (msg.sender_id !== sender.id) return { ok: false, status: 403, error: 'forbidden' };
  if (!deps.push) return { ok: true, pushes: 0, push: false };

  const people = await deps.listPeople();
  const to = people.filter((p) => p.active && p.id !== sender.id && p.prefs.push && (msg.recipient_id === null || p.id === msg.recipient_id));
  if (!to.length) return { ok: true, pushes: 0, push: true };
  const payload = messagePayload(sender.name, sender.id, msg.body, msg.recipient_id === null, deps.appUrl);
  let pushes = 0;
  for (const sub of await deps.listPushSubscriptions(to.map((p) => p.id))) {
    const outcome = await deps.push.send(sub, payload, { ttl: 12 * 3600 });
    if (outcome === 'ok') pushes++;
    else if (outcome === 'gone') await deps.deletePushSubscription(sub.endpoint);
  }
  return { ok: true, pushes, push: true };
}
