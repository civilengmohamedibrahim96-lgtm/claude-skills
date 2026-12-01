import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { callPayload, pushCall } from '../../functions/_shared/calls.ts';
import type { CallRow } from '../../functions/_shared/calls.ts';
import type { Person, PushPayload, PushSubscriptionRow } from '../../functions/_shared/types.ts';

const caller: Person = { id: 'p1', name: 'Mohamed Abdo', email: 'm@x.com', role: 'admin', active: true, prefs: { push: true, email: true } };
const sub = (id: string, personId: string): PushSubscriptionRow => ({ id, personId, endpoint: 'https://push/' + id, p256dh: 'k', auth: 'a' });

function deps(call: CallRow | null, outcomes: Record<string, 'ok' | 'gone' | 'error'> = {}, withPush = true) {
  const sent: Array<{ endpoint: string; payload: PushPayload; ttl?: number }> = [];
  const deleted: string[] = [];
  return {
    sent, deleted,
    d: {
      getCall: async (id: string) => (call && call.id === id ? call : null),
      listPushSubscriptions: async (ids: string[]) => [sub('s1', 'p2'), sub('s2', 'p2'), sub('s3', 'p3')].filter((s) => ids.includes(s.personId)),
      deletePushSubscription: async (endpoint: string) => { deleted.push(endpoint); },
      push: withPush ? { send: async (s: PushSubscriptionRow, payload: PushPayload, opts?: { ttl?: number }) => { sent.push({ endpoint: s.endpoint, payload, ttl: opts?.ttl }); return outcomes[s.id] ?? 'ok'; } } : null,
      appUrl: 'https://app.example/',
    },
  };
}

describe('pushCall', () => {
  test('rings only the callee, with a short TTL, and drops gone subscriptions', async () => {
    const t = deps({ id: 'c1', caller_id: 'p1', callee_id: 'p2', status: 'ringing' }, { s2: 'gone' });
    const r = await pushCall(t.d, caller, 'c1', 'ring');
    assert.deepEqual(r, { ok: true, pushes: 1, push: true });
    assert.deepEqual(t.sent.map((s) => s.endpoint), ['https://push/s1', 'https://push/s2']);
    assert.equal(t.sent[0].ttl, 45);
    assert.equal(t.sent[0].payload.title, 'Mohamed Abdo is calling you');
    assert.equal(t.sent[0].payload.url, 'https://app.example/#calls');
    assert.deepEqual(t.deleted, ['https://push/s2']);
  });
  test('only the caller can push, and only in the matching state', async () => {
    const t = deps({ id: 'c1', caller_id: 'p9', callee_id: 'p2', status: 'ringing' });
    assert.deepEqual(await pushCall(t.d, caller, 'c1', 'ring'), { ok: false, status: 403, error: 'forbidden' });
    const t2 = deps({ id: 'c1', caller_id: 'p1', callee_id: 'p2', status: 'accepted' });
    assert.deepEqual(await pushCall(t2.d, caller, 'c1', 'ring'), { ok: false, status: 409, error: 'call_state' });
    assert.deepEqual(await pushCall(t2.d, caller, 'nope', 'ring'), { ok: false, status: 404, error: 'not_found' });
    assert.deepEqual(await pushCall(t2.d, caller, 'c1', 'shout'), { ok: false, status: 400, error: 'bad_request' });
  });
  test('missed call push and no-VAPID case', async () => {
    const t = deps({ id: 'c1', caller_id: 'p1', callee_id: 'p2', status: 'missed' });
    const r = await pushCall(t.d, caller, 'c1', 'missed');
    assert.equal(r.ok && r.pushes, 2);
    assert.equal(t.sent[0].payload.title, 'Missed call from Mohamed Abdo');
    assert.equal(t.sent[0].ttl, 12 * 3600);
    const t2 = deps({ id: 'c1', caller_id: 'p1', callee_id: 'p2', status: 'missed' }, {}, false);
    assert.deepEqual(await pushCall(t2.d, caller, 'c1', 'missed'), { ok: true, pushes: 0, push: false });
  });
  test('payload tag groups one call', () => {
    assert.equal(callPayload('A', 'x', 'ring', '').tag, 'call-x');
  });
});
