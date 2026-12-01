import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { messagePayload, pushMessage } from '../../functions/_shared/messages.ts';
import type { MessageRow } from '../../functions/_shared/messages.ts';
import type { Person, PushPayload, PushSubscriptionRow } from '../../functions/_shared/types.ts';

const person = (id: string, name: string, push = true): Person => ({ id, name, email: null, role: 'engineer', active: true, prefs: { push, email: true } });
const sender = person('p1', 'Mohamed Abdo');
const people = [sender, person('p2', 'Ahmed'), person('p3', 'Sara'), person('p4', 'Omar', false)];
const sub = (id: string, personId: string): PushSubscriptionRow => ({ id, personId, endpoint: 'https://push/' + id, p256dh: 'k', auth: 'a' });
const subs = [sub('s1', 'p1'), sub('s2', 'p2'), sub('s3', 'p3'), sub('s4', 'p4')];

function deps(msg: MessageRow | null, outcomes: Record<string, 'ok' | 'gone' | 'error'> = {}, withPush = true) {
  const sent: Array<{ endpoint: string; payload: PushPayload; ttl?: number }> = [];
  const deleted: string[] = [];
  return {
    sent, deleted,
    d: {
      getMessage: async (id: string) => (msg && msg.id === id ? msg : null),
      listPeople: async () => people,
      listPushSubscriptions: async (ids: string[]) => subs.filter((s) => ids.includes(s.personId)),
      deletePushSubscription: async (endpoint: string) => { deleted.push(endpoint); },
      push: withPush ? { send: async (s: PushSubscriptionRow, payload: PushPayload, opts?: { ttl?: number }) => { sent.push({ endpoint: s.endpoint, payload, ttl: opts?.ttl }); return outcomes[s.id] ?? 'ok'; } } : null,
      appUrl: 'https://app.example/',
    },
  };
}

describe('pushMessage', () => {
  test('a one-to-one message goes only to the recipient', async () => {
    const t = deps({ id: 'm1', sender_id: 'p1', recipient_id: 'p2', body: 'Come to my desk\nplease' });
    assert.deepEqual(await pushMessage(t.d, sender, 'm1'), { ok: true, pushes: 1, push: true });
    assert.deepEqual(t.sent.map((s) => s.endpoint), ['https://push/s2']);
    assert.deepEqual(t.sent[0].payload, { title: 'Message from Mohamed Abdo', body: 'Come to my desk please', url: 'https://app.example/#chat/p1', tag: 'msg-p1' });
  });
  test('a message to everyone skips the sender and people who turned push off; gone subscriptions are dropped', async () => {
    const t = deps({ id: 'm1', sender_id: 'p1', recipient_id: null, body: 'x'.repeat(300) }, { s3: 'gone' });
    const r = await pushMessage(t.d, sender, 'm1');
    assert.deepEqual(r, { ok: true, pushes: 1, push: true });
    assert.deepEqual(t.sent.map((s) => s.endpoint), ['https://push/s2', 'https://push/s3']);
    assert.equal(t.sent[0].payload.title, 'Mohamed Abdo to everyone');
    assert.equal(t.sent[0].payload.body.length, 140);
    assert.equal(t.sent[0].payload.url, 'https://app.example/#chat/all');
    assert.deepEqual(t.deleted, ['https://push/s3']);
  });
  test('only the sender can push it; bad ids and no VAPID', async () => {
    const t = deps({ id: 'm1', sender_id: 'p9', recipient_id: 'p2', body: 'hi' });
    assert.deepEqual(await pushMessage(t.d, sender, 'm1'), { ok: false, status: 403, error: 'forbidden' });
    assert.deepEqual(await pushMessage(t.d, sender, 'nope'), { ok: false, status: 404, error: 'not_found' });
    assert.deepEqual(await pushMessage(t.d, sender, 42), { ok: false, status: 400, error: 'bad_request' });
    const t2 = deps({ id: 'm1', sender_id: 'p1', recipient_id: 'p2', body: 'hi' }, {}, false);
    assert.deepEqual(await pushMessage(t2.d, sender, 'm1'), { ok: true, pushes: 0, push: false });
  });
  test('payload tag groups by conversation', () => {
    assert.equal(messagePayload('A', 'p1', 'hi', false, '').tag, 'msg-p1');
    assert.equal(messagePayload('A', 'p1', 'hi', true, '').url, '/#chat/all');
  });
});
