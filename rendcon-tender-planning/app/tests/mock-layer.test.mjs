import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMockDataLayer, MOCK_KEY } from '../src/data/mock.js';
import { assertDataLayer, DATA_LAYER_METHODS, SYSTEM_TEXT } from '../src/data/contract.js';

const memStorage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
};
const make = (storage = memStorage()) => createMockDataLayer({ storage, timers: false });
const byTitle = (b, part) => b.projects.find((p) => p.title.includes(part));
const comments = (p) => p.comments.map((c) => c.text);

test('the mock layer implements every data-layer method', () => {
  const layer = make();
  assert.equal(assertDataLayer(layer), true);
  for (const m of DATA_LAYER_METHODS) assert.equal(typeof layer[m], 'function', m);
});

test('loadBoard returns the demo board', async () => {
  const b = await make().loadBoard();
  assert.equal(b.mode, 'mock');
  assert.equal(b.me.name, 'Mohamed Ibrahim');
  assert.equal(b.users.length, 4);
  assert.equal(b.users[0].role, 'admin');
  assert.equal(b.projects.length, 7);
  assert.equal(b.tags.length, 7);
  assert.equal(b.tenderTeam.length, 4);
  assert.equal(b.folders.root.startsWith('https://'), true);
  assert.equal(b.mail.address, 'tenders@redcon.example');
});

test('createProject with and without a column', async () => {
  const dl = make();
  const id1 = await dl.createProject({ title: 'Test tower', tender: 'tm1', type: 'public', due: '2027-01-10', client: 'Client A', columnId: 'u1' });
  let b = await dl.loadBoard();
  let p = b.projects.find((x) => x.id === id1);
  assert.deepEqual(p.tags, ['new']);
  assert.equal(p.type, 'private', 'tender member type wins');
  assert.equal(p.pos, Math.min(...b.projects.filter((x) => x.columnId === 'u1').map((x) => x.pos)));
  assert.ok(comments(p).includes(SYSTEM_TEXT.created));

  const id2 = await dl.createProject({ title: 'Loose job', tender: null, type: 'public', due: '', client: '', columnId: null });
  b = await dl.loadBoard();
  p = b.projects.find((x) => x.id === id2);
  assert.deepEqual(p.tags, ['new', 'un']);
  assert.equal(p.columnId, null);
});

test('moveProject assigns, unassigns and renumbers', async () => {
  const dl = make();
  let b = await dl.loadBoard();
  const steel = byTitle(b, 'Steel shed');
  await dl.moveProject(steel.id, 'u2', [steel.id, ...b.projects.filter((p) => p.columnId === 'u2').map((p) => p.id)]);
  b = await dl.loadBoard();
  let p = b.projects.find((x) => x.id === steel.id);
  assert.equal(p.columnId, 'u2');
  assert.equal(p.tags.includes('un'), false);
  assert.ok(comments(p).includes('Assigned to Eng. Sara Mostafa'));
  assert.equal(b.projects.filter((x) => x.columnId === 'u2').sort((a, c) => a.pos - c.pos)[0].id, steel.id);

  await dl.moveProject(steel.id, null, [steel.id]);
  b = await dl.loadBoard();
  p = b.projects.find((x) => x.id === steel.id);
  assert.equal(p.columnId, null);
  assert.equal(p.tags.includes('un'), true);
  assert.ok(comments(p).includes(SYSTEM_TEXT.unassigned));
});

test('setDueDate records history, writes the comment and clears', async () => {
  const dl = make();
  let b = await dl.loadBoard();
  const p0 = byTitle(b, 'Boundary wall');
  assert.equal(await dl.setDueDate(p0.id, p0.due), false, 'same date changes nothing');
  assert.equal(await dl.setDueDate(p0.id, '2026-12-03'), true);
  b = await dl.loadBoard();
  const p = b.projects.find((x) => x.id === p0.id);
  assert.equal(p.due, '2026-12-03');
  assert.equal(p.dueHistory[0].by, 'Mohamed Ibrahim');
  assert.equal(p.dueHistory[0].to, '2026-12-03');
  assert.ok(comments(p).some((t) => t.includes('03 Dec 2026')), comments(p).join(' | '));
  await dl.setDueDate(p0.id, '');
  b = await dl.loadBoard();
  assert.equal(b.projects.find((x) => x.id === p0.id).due, '');
  assert.ok(comments(b.projects.find((x) => x.id === p0.id)).includes(SYSTEM_TEXT.dueCleared));
});

test('updateProject: status comment, tender sets the type', async () => {
  const dl = make();
  let b = await dl.loadBoard();
  const p0 = byTitle(b, 'Steel shed');
  await dl.updateProject(p0.id, { status: 'Pricing' });
  await dl.updateProject(p0.id, { tender: 'tm3' });
  b = await dl.loadBoard();
  const p = b.projects.find((x) => x.id === p0.id);
  assert.equal(p.status, 'Pricing');
  assert.equal(p.tender, 'tm3');
  assert.equal(p.type, 'public');
  assert.ok(comments(p).includes('Status: Pricing'));
  assert.ok(comments(p).includes('Tender team: Eng. Mohamed Mustafa (public)'));
  await dl.updateProject(p0.id, { folder: 'https://redcon.sharepoint.com/sites/x' });
  b = await dl.loadBoard();
  assert.equal(b.projects.find((x) => x.id === p0.id).folder, 'https://redcon.sharepoint.com/sites/x');
});

test('toggleTag adds and removes', async () => {
  const dl = make();
  const b = await dl.loadBoard();
  const p0 = byTitle(b, 'Boundary wall');
  await dl.toggleTag(p0.id, 'urgent', true);
  await dl.toggleTag(p0.id, 'sub', false);
  const after = (await dl.loadBoard()).projects.find((x) => x.id === p0.id);
  assert.ok(after.tags.includes('urgent'));
  assert.ok(!after.tags.includes('sub'));
});

test('addPerson validates, derives names and sets colour and order', async () => {
  const dl = make();
  assert.deepEqual(await dl.addPerson({ name: '', email: '', role: 'engineer', hasColumn: true }), { ok: false, error: 'missing_name' });
  assert.deepEqual(await dl.addPerson({ name: 'X', email: 'not-an-email', role: 'engineer', hasColumn: true }), { ok: false, error: 'invalid_email' });
  assert.deepEqual(await dl.addPerson({ name: 'Dup', email: 'SARA@redcon.example', role: 'engineer', hasColumn: true }), { ok: false, error: 'duplicate_email' });
  const ok = await dl.addPerson({ name: 'Eng. Test Person', email: 'Test@Redcon.example', role: 'engineer', hasColumn: true });
  assert.equal(ok.ok, true);
  const named = await dl.addPerson({ name: '', email: 'first.last@redcon.example', role: 'engineer', hasColumn: false });
  const b = await dl.loadBoard();
  const u = b.users.find((x) => x.id === ok.id);
  assert.equal(u.email, 'test@redcon.example');
  assert.equal(u.order, 4);
  assert.equal(u.prefs.email, true);
  assert.equal(b.users.find((x) => x.id === named.id).name, 'First Last');
  assert.equal(b.users.find((x) => x.id === named.id).hasColumn, false);
});

test('reorderPeople and setColumn(false) move projects to Unassigned', async () => {
  const dl = make();
  await dl.reorderPeople(['u3', 'u0', 'u1', 'u2']);
  let b = await dl.loadBoard();
  assert.deepEqual(b.users.map((u) => u.id), ['u3', 'u0', 'u1', 'u2']);
  await dl.setColumn('u2', false);
  b = await dl.loadBoard();
  assert.equal(b.users.find((u) => u.id === 'u2').hasColumn, false);
  const p4 = b.projects.find((p) => p.id === 'p4');
  assert.equal(p4.columnId, null);
  assert.ok(p4.tags.includes('un'));
});

test('tender team edits cascade and removal clears the tender', async () => {
  const dl = make();
  await dl.updateTenderMember('tm3', { type: 'private' });
  let b = await dl.loadBoard();
  assert.equal(b.projects.find((p) => p.id === 'p1').type, 'private');
  await dl.removeTenderMember('tm3');
  b = await dl.loadBoard();
  assert.equal(b.projects.find((p) => p.id === 'p1').tender, null);
  assert.equal(b.tenderTeam.some((t) => t.id === 'tm3'), false);
});

test('addReminder fires when due, logs the send and steps a daily one', async () => {
  const dl = make();
  const events = [];
  dl.subscribe((e) => events.push(e));
  const at = Date.now() + 60 * 60000;
  const id = await dl.addReminder({ projectId: null, at, msg: 'Due now', repeat: 'none', to: ['all'], email: false });
  const daily = await dl.addReminder({ projectId: 'p2', at, msg: 'Daily check', repeat: 'daily', to: ['all'], email: true });
  dl._tick(at + 2 * 3600000);
  const b = await dl.loadBoard();
  assert.equal(b.reminders.some((r) => r.id === id), false, 'one-off reminder is fired');
  assert.ok(b.sentLog.some((l) => l.msg === 'Due now' && l.names.length === 4));
  const d = b.projects.find((p) => p.id === 'p2').notifications.find((n) => n.id === daily);
  assert.ok(d && d.at > at + 2 * 3600000, 'daily reminder stepped forward');
  const fired = events.filter((e) => e.type === 'FIRED');
  assert.equal(fired.length, 2);
  assert.ok(fired.some((e) => e.record.title === 'Reminder'));
  assert.ok(fired.some((e) => e.record.title.startsWith('Reminder · ')));
});

test('syncMailNow reads the demo mailbox once', async () => {
  const dl = make();
  const first = await dl.syncMailNow();
  assert.deepEqual(first, { read: 7, created: 2, updated: 3, review: 1 });
  const second = await dl.syncMailNow();
  assert.equal(second.read, 0);
  const b = await dl.loadBoard();
  assert.equal(b.mail.reviews.length, 1);
  assert.equal(b.mail.log.length, 7);
  assert.equal(b.mail.runs.length, 2);
  assert.ok(b.mail.log.some((l) => l.outcome === 'applied' && l.label.startsWith('Added to the board → ')));
  assert.ok(b.mail.log.some((l) => l.outcome === 'prefiltered'));
});

test('resolveReview creates a project from a review item', async () => {
  const dl = make();
  await dl.syncMailNow();
  const b = await dl.loadBoard();
  const item = b.mail.reviews[0];
  const res = await dl.resolveReview(item.id, { action: 'new' });
  const after = await dl.loadBoard();
  const p = after.projects.find((x) => x.id === res.projectId);
  assert.ok(p.title.includes('تطوير ميدان المحطة'));
  assert.equal(after.mail.reviews.length, 0);
  assert.deepEqual(p.tags, ['new', 'un']);
});

test('subscribe is called after a mutation; a second layer on the same storage sees it', async () => {
  const storage = memStorage();
  const a = make(storage);
  const b2 = make(storage);
  let calls = 0;
  a.subscribe(() => { calls++; });
  await a.updateProject('p6', { status: 'Shared status' });
  assert.ok(calls >= 1);
  const seen = await b2.loadBoard();
  assert.equal(seen.projects.find((p) => p.id === 'p6').status, 'Shared status');
  assert.ok(storage.getItem(MOCK_KEY));
});

test('resetDemo restores the seven demo projects; reads survive unreadable storage', async () => {
  const dl = make();
  await dl.createProject({ title: 'Extra', tender: null, type: 'public', due: '', client: '', columnId: null });
  await dl.resetDemo();
  assert.equal((await dl.loadBoard()).projects.length, 7);
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  const mem = make(broken);
  assert.equal((await mem.loadBoard()).projects.length, 7);
  await mem.createProject({ title: 'Still works', tender: null, type: 'public', due: '', client: '', columnId: null });
  assert.equal((await mem.loadBoard()).projects.length, 8);
});

test('errors are plain Error messages', async () => {
  const dl = make();
  await assert.rejects(() => dl.addComment('p1', '   '), /Write a comment/);
  await assert.rejects(() => dl.addLink('p1', { url: 'https://tenders.example/electrical-admin' }), /already on this project/);
  await assert.rejects(() => dl.updateProject('nope', { status: 'x' }), /Project not found/);
});

test('assets: add, rename, relink, remove', async () => {
  const layer = createMockDataLayer({ timers: false });
  const b0 = await layer.loadBoard();
  assert.ok(b0.assets.length >= 1);
  const id = await layer.addAsset({ name: 'Forms', url: 'https://drive.google.com/drive/folders/abc' });
  let a = (await layer.loadBoard()).assets.find((x) => x.id === id);
  assert.equal(a.kind, 'auto');
  assert.equal(a.updatedBy, 'Mohamed Ibrahim');
  await layer.updateAsset(id, { name: 'Forms 2026', url: 'https://drive.google.com/drive/folders/xyz', kind: 'folder' });
  a = (await layer.loadBoard()).assets.find((x) => x.id === id);
  assert.deepEqual([a.name, a.url, a.kind], ['Forms 2026', 'https://drive.google.com/drive/folders/xyz', 'folder']);
  await assert.rejects(layer.addAsset({ name: 'x', url: 'http://insecure' }), /full link/);
  await layer.deleteAsset(id);
  assert.equal((await layer.loadBoard()).assets.some((x) => x.id === id), false);
});

test('leader: one at a time, admin only', async () => {
  const l = make();
  await l.setLeader('u2');
  await l.setLeader('u1');
  let b = await l.loadBoard();
  assert.deepEqual(b.users.filter((u) => u.leader).map((u) => u.id), ['u1']);
  assert.equal(b.users.find((u) => u.id === 'u1').hasColumn, false);          // the leader has no column
  assert.equal(b.projects.some((p) => p.columnId === 'u1'), false);           // and no projects of their own
  await l.setLeader(null);
  b = await l.loadBoard();
  assert.equal(b.users.some((u) => u.leader), false);
});

test('calls: ring, reply once, missed after the timeout and acknowledged', async () => {
  let t = Date.UTC(2026, 11, 1, 9);
  const l = createMockDataLayer({ storage: memStorage(), timers: false, now: () => t });
  const id = await l.startCall('u1');
  await assert.rejects(l.startCall('u0'), /yourself/);
  let b = await l.loadBoard();
  assert.deepEqual(b.calls.map((c) => [c.calleeId, c.status]), [['u1', 'ringing']]);
  await assert.rejects(l.answerCall(id, 'accepted'), /already ended/);   // only the callee answers
  await l.demoIncomingCall();
  b = await l.loadBoard();
  const inc = b.calls.find((c) => c.calleeId === 'u0');
  await l.expireCall(inc.id);                                            // too early
  assert.equal((await l.loadBoard()).calls.find((c) => c.id === inc.id).status, 'ringing');
  t += 46000;
  await l.expireCall(inc.id);
  b = await l.loadBoard();
  assert.deepEqual([b.calls.find((c) => c.id === inc.id).status, b.calls.find((c) => c.id === inc.id).seen], ['missed', false]);
  await l.ackCalls(null);
  assert.equal((await l.loadBoard()).calls.find((c) => c.id === inc.id).seen, true);
  await l.demoIncomingCall();
  const c2 = (await l.loadBoard()).calls.find((c) => c.calleeId === 'u0' && c.status === 'ringing');
  await l.answerCall(c2.id, 'accepted');
  assert.equal((await l.loadBoard()).calls.find((c) => c.id === c2.id).status, 'accepted');
});

test('chat: one-to-one and to everyone, private, unread marks per person', async () => {
  let t = Date.UTC(2026, 11, 1, 9);
  const l = createMockDataLayer({ storage: memStorage(), timers: false, now: () => t });
  let b = await l.loadBoard();
  const before = b.messages.length;
  t += 1000;
  const id = await l.sendMessage('u1', '  Come see the BOQ ');
  t += 1000;
  await l.sendMessage(null, 'Leaving at 5');
  await assert.rejects(l.sendMessage('u0', 'hi'), /yourself/);
  await assert.rejects(l.sendMessage(null, '   '), /Write a message/);
  await assert.rejects(l.sendMessage('nobody', 'hi'), /not on the team/);
  b = await l.loadBoard();
  assert.equal(b.messages.length, before + 2);
  assert.deepEqual(b.messages.slice(0, 2).map((m) => [m.to, m.text]), [[null, 'Leaving at 5'], ['u1', 'Come see the BOQ']]);
  assert.equal(b.messages[1].id, id);
  assert.equal(b.chatReads.all, t);
  t += 1000;
  await l.markChatRead('u2');
  assert.equal((await l.loadBoard()).chatReads.u2, t);
});

test('column lock: owner locks with a password; others are refused; admin unlocks and resets', async () => {
  const storage = memStorage();
  const dl = make(storage);
  await dl.markChatRead('all');   // any write saves the demo board to storage
  const st = JSON.parse(storage.getItem(MOCK_KEY));
  const admin = st.meId;
  const eng = st.users.find((u) => u.hasColumn && u.role !== 'admin');
  const other = st.users.find((u) => u.hasColumn && u.role !== 'admin' && u.id !== eng.id);
  const proj = st.projects.find((p) => p.columnId === eng.id);
  st.meId = eng.id;
  storage.setItem(MOCK_KEY, JSON.stringify(st));
  const as = (id) => { const s2 = JSON.parse(storage.getItem(MOCK_KEY)); s2.meId = id; storage.setItem(MOCK_KEY, JSON.stringify(s2)); return make(storage); };

  let me = as(eng.id);
  await assert.rejects(me.lockColumn(null), /Choose a lock password first/);
  await assert.rejects(me.lockColumn('abc'), /at least 4/);
  await me.lockColumn('s3cret');
  assert.ok(!storage.getItem(MOCK_KEY).includes('s3cret'), 'password is not stored in plain text');
  let b = await me.loadBoard();
  assert.deepEqual([b.users.find((u) => u.id === eng.id).locked, b.users.find((u) => u.id === eng.id).lockHasPw], [true, true]);
  await assert.rejects(me.updateProject(proj.id, { status: 'x' }), /column is locked/);
  const o = as(other.id);
  await assert.rejects(o.moveProject(proj.id, other.id, [proj.id]), /column is locked/);
  await assert.rejects(o.unlockColumn(eng.id, 's3cret'), /Only the owner/);
  me = as(eng.id);
  assert.equal(await me.unlockColumn(eng.id, 'wrong'), 'wrong');
  assert.equal(await me.unlockColumn(eng.id, 's3cret'), 'ok');
  await me.updateProject(proj.id, { status: 'mine' });
  await me.lockColumn(null);
  const a = as(admin);
  await a.updateProject(proj.id, { status: 'admin edit' });
  await a.resetColumnLock(eng.id);
  b = await a.loadBoard();
  assert.deepEqual([b.users.find((u) => u.id === eng.id).locked, b.users.find((u) => u.id === eng.id).lockHasPw], [false, false]);
});

test('music: add an Anghami link, reject other sites, remove', async () => {
  const layer = createMockDataLayer({ timers: false });
  const { parseAnghamiLink } = await import('../src/lib/anghami.js');
  assert.equal(parseAnghamiLink('https://evil.example.com/playlist/1'), null);
  assert.equal(parseAnghamiLink('https://play.anghami.com/playlist/123')?.embed, 'https://widget.anghami.com/playlist/123');
  assert.equal(parseAnghamiLink('http://play.anghami.com/song/1'), null);
  const id = await layer.addMusic({ title: ' Focus ', url: 'https://play.anghami.com/playlist/777?x=1' });
  let list = await layer.listMusic();
  const m = list.find((x) => x.id === id);
  assert.equal(m.title, 'Focus');
  assert.equal(m.url, 'https://play.anghami.com/playlist/777');
  await assert.rejects(layer.addMusic({ url: 'https://example.com/song/1' }), /Anghami/);
  await layer.deleteMusic(id);
  list = await layer.listMusic();
  assert.equal(list.some((x) => x.id === id), false);
});

test('music: anghami.app.link share links are read to their playlist', async () => {
  const { parseAnghamiLink } = await import('../src/lib/anghami.js');
  const share = 'https://anghami.app.link/?$deeplink_path=playlist%2F266596550%3F&$ios_url=https%3A%2F%2Fplay.anghami.com%2Fplaylist%2F266596550%3F&$android_url=https%3A%2F%2Fplay.anghami.com%2Fplaylist%2F266596550%3F&$canonical_url=https%3A%2F%2Fplay.anghami.com%2Fplaylist%2F266596550%3F&~campaign_id=web';
  const p = parseAnghamiLink(share);
  assert.equal(p?.url, 'https://play.anghami.com/playlist/266596550');
  assert.equal(p?.embed, 'https://widget.anghami.com/playlist/266596550');
  assert.equal(parseAnghamiLink('https://anghami.app.link/?$deeplink_path=playlist%2F1')?.id, '1');
  assert.equal(parseAnghamiLink('https://anghami.app.link/?$canonical_url=https%3A%2F%2Fevil.example%2Fplaylist%2F1'), null);
  assert.equal(parseAnghamiLink('https://anghami.app.link/?foo=1'), null);
});


test('music: YouTube video and playlist links are accepted; others refused', async () => {
  const { parseMusicLink } = await import('../src/lib/music-link.js');
  const v = parseMusicLink('https://youtu.be/dQw4w9WgXcQ?si=abc');
  assert.equal(v?.provider, 'youtube');
  assert.equal(v?.url, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(v?.embed, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
  const p = parseMusicLink('https://www.youtube.com/playlist?list=PLabcdefghij1234');
  assert.equal(p?.kind, 'playlist');
  assert.equal(p?.embed, 'https://www.youtube-nocookie.com/embed/videoseries?list=PLabcdefghij1234');
  assert.equal(parseMusicLink('https://www.youtube.com/watch?v=bad')?.provider, undefined);
  assert.equal(parseMusicLink('https://evil.example.com/watch?v=dQw4w9WgXcQ'), null);
  assert.equal(parseMusicLink('http://youtu.be/dQw4w9WgXcQ'), null);
  const layer = createMockDataLayer({ timers: false });
  const id = await layer.addMusic({ url: 'https://youtu.be/dQw4w9WgXcQ' });
  const row = (await layer.listMusic()).find((x) => x.id === id);
  assert.equal(row.url, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(row.title, 'YouTube video');
  await layer.deleteMusic(id);
});

test('music: listen together: invites go to chosen people, and only accepting starts it', async () => {
  const storage = memStorage();
  await make(storage).markChatRead('all');   // any write saves the demo board to storage
  const seeded = JSON.parse(storage.getItem(MOCK_KEY));
  const [host, a, b] = seeded.users.filter((u) => u.active !== false);
  const setMe = (id) => { const s2 = JSON.parse(storage.getItem(MOCK_KEY)); s2.meId = id; storage.setItem(MOCK_KEY, JSON.stringify(s2)); return make(storage); };
  const linkId = await setMe(host.id).addMusic({ title: 'Focus', url: 'https://play.anghami.com/playlist/777' });
  await setMe(host.id).requestListen({ linkId, inviteeIds: [a.id] });

  let sent = await setMe(host.id).listListenRequests();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].mine, false);
  assert.equal(sent[0].status, 'pending');

  const got = await setMe(a.id).listListenRequests();
  assert.equal(got.length, 1);
  assert.equal(got[0].mine, true);
  assert.equal((await setMe(b.id).listListenRequests()).length, 0, 'people who were not invited see nothing');

  await setMe(a.id).respondListen(got[0].id, false);
  sent = await setMe(host.id).listListenRequests();
  assert.equal(sent[0].status, 'declined');

  await assert.rejects(setMe(host.id).requestListen({ linkId, inviteeIds: [host.id] }), /Choose at least one/);
  assert.equal((await setMe(host.id).listTeamPeople()).some((p) => p.id === host.id), false);
});
