// Offline use and sync, end to end: the .NET API + Postgres + the PowerSync service, with "devices" made from
// the PowerSync Node SDK running PlanAhead's own connector and on-device planning code (packages/core).
// Needs all three running (see the "Offline sync" job in .github/workflows/ci.yml for the exact commands), then:
//   API_URL=http://localhost:5080 npx tsx server/tests/sync.e2e.ts
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PowerSyncDatabase } from '@powersync/node';
import { AppSchema } from '../../packages/core/src/data/schema';
import { PlanAheadConnector } from '../../packages/core/src/data/connector';
import { LocalData } from '../../packages/core/src/data/local';
import { Api } from '../../packages/core/src/data/api';

const API = process.env.API_URL ?? 'http://localhost:5080';
const DB_DIR = mkdtempSync(path.join(tmpdir(), 'planahead-sync-'));
const day = '2030-03-04';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, f: () => Promise<boolean>, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await f()) return; await sleep(250); }
  throw new Error(`timed out waiting for: ${what}`);
}

async function account(tag: string) {
  const api0 = new Api(API, () => null);
  const email = `${tag}${Date.now()}@example.com`;
  const s = await api0.signUp(email, 'longenough1');
  await fetch(s.demo_link!.replace(/^https?:\/\/[^/]+/, API));
  const l = await api0.logIn(email, 'longenough1', 'e2e');
  return { token: l.session_token, me: l.me };
}

async function device(name: string, token: string, me: any) {
  const api = new Api(API, () => token);
  const db = new PowerSyncDatabase({ schema: AppSchema as any, database: { dbFilename: `${name}-${Date.now()}.db`, dbLocation: DB_DIR, implementation: { type: 'node:sqlite' } } as any });
  await db.init();
  const connector = new PlanAheadConnector(api, () => { throw new Error('signed out'); });
  await db.connect(connector as any);
  await db.waitForFirstSync();
  return { db, api, connector, local: new LocalData(db as any, () => me) };
}
const pending = async (db: PowerSyncDatabase) => (await db.getUploadQueueStats()).count;

(async () => {
  const { token, me } = await account('raj');
  const server = new Api(API, () => token);

  // ---- Device A, online: everything made on the device reaches the server.
  const A = await device('A', token, me);
  assert.ok(A.db.currentStatus.connected, 'A connected to PowerSync');
  const synced = await A.db.getOptional<any>('SELECT * FROM app_user WHERE id = ?', [me.id]);
  assert.equal(synced?.email, me.email, 'own settings row synced down');
  assert.equal(synced?.password_hash, undefined, 'no password hash on the device');

  const a = await A.local.addItem({ text: 'Call Suresh', scheduled_for: day, duration_min: 30 });
  const contact = await A.local.addContact({ name: 'Suresh', company: 'Acme' });
  await A.local.addItem({ text: 'Send deck', contact_id: contact.id });
  await A.local.outcome(a.placed_slot!.id, { outcome: 'no_answer' });
  await until('A uploads', async () => (await pending(A.db)) === 0);
  const sp = await server.plan(day);
  assert.equal(sp.id, `${me.id}:${day}`, 'plan id is the shared one');
  assert.deepEqual(sp.slots.map((s) => [s.start_time, s.status]), [['09:00', 'no_answer'], ['09:30', 'scheduled']]);
  assert.equal((await server.contacts()).length, 1);
  assert.equal((await server.inbox())[0].contact_id, contact.id);
  console.log('ok  device changes reach the server');

  // ---- Device B (same person): gets everything, and sees A's later changes live.
  const B = await device('B', token, me);
  assert.equal((await B.local.plan(day)).slots.length, 2);
  await A.local.outcome(a.placed_slot!.id, { outcome: 'done' }); // changing the outcome removes the retry
  await until('B sees the change from A', async () => {
    const p = await B.local.plan(day);
    return p.slots.length === 1 && p.slots[0].status === 'done';
  });
  console.log('ok  a second device gets the same data and live changes');

  // ---- Server-side changes (REST, or the evening sweep) reach the device.
  await server.addItem({ text: 'Made on the server', scheduled_for: '2030-03-05' });
  await until('A gets the server change', async () => (await A.local.plan('2030-03-05').catch(() => null))?.slots.length === 1);
  console.log('ok  server changes reach the device');

  // ---- Offline on A: work continues, changes wait, then go up on reconnect.
  await A.db.disconnect();
  assert.equal(A.db.currentStatus.connected, false);
  const off = await A.local.addItem({ text: 'Written offline', scheduled_for: day, preferred_time: '15:00' });
  assert.equal(off.placed_slot?.start_time, '15:00');
  const offDay = '2030-03-09';
  await A.local.addItem({ text: 'Offline new day', scheduled_for: offDay });
  await A.local.closeDay(day);
  assert.ok((await pending(A.db)) > 0, 'changes wait on the device');
  assert.equal((await server.plan(day)).slots.length, 1, 'server has not seen them yet');
  // Meanwhile B (online) starts the same new day too: both use the same plan id.
  await B.local.addItem({ text: 'B on the same new day', scheduled_for: offDay, preferred_time: '16:00' });
  await until('B uploads', async () => (await pending(B.db)) === 0);
  await A.db.connect(A.connector as any);
  await until('A uploads after reconnecting', async () => (await pending(A.db)) === 0);
  const after = await server.plan(day);
  assert.ok(after.slots.some((s) => s.text === 'Written offline' && s.start_time === '15:00'));
  assert.ok(after.slots.every((s) => s.status !== 'scheduled'), 'day closed: open slots marked not_done');
  assert.equal((await server.history())[0].plan_date, day);
  const nd = await server.plan(offDay);
  assert.deepEqual(nd.slots.map((s) => s.text).sort(), ['B on the same new day', 'Offline new day'], 'one plan for the day, not two');
  await until('B sees A\'s offline work', async () => (await B.local.history()).length === 1);
  await assert.rejects(B.local.closeDay(day), { status: 409 }, 'B knows the day is closed');
  console.log('ok  offline changes wait, then sync; two devices starting the same day share one plan');

  // ---- Another person can't touch Raj's rows through the upload endpoint, and never receives them.
  const other = await account('eve');
  const eve = new Api(API, () => other.token);
  const r = await eve.upload([
    { op: 'PATCH', type: 'inbox_item', id: off.item.id, data: { text: 'hacked' } },
    { op: 'DELETE', type: 'plan_slot', id: off.placed_slot!.id, data: {} },
    { op: 'PUT', type: 'plan_slot', id: 'x1', data: { plan_id: `${me.id}:${day}`, start_time: '10:00', end_time: '10:30', text: 'sneaky' } },
    { op: 'PUT', type: 'inbox_item', id: off.item.id, data: { text: 'take over' } },
    { op: 'PUT', type: 'app_user', id: me.id, data: { name: 'x' } },
    { op: 'PUT', type: 'inbox_item', id: 'bad-1', data: { text: 'bad', priority: 9 } },
  ]);
  assert.equal(r.skipped, 4, JSON.stringify(r));
  assert.ok((await server.inbox(true)).some((i) => i.text === 'Written offline'));
  assert.ok((await server.plan(day)).slots.some((s) => s.id === off.placed_slot!.id));
  const E = await device('E', other.token, other.me);
  assert.equal((await E.db.getAll('SELECT id FROM inbox_item')).length, 0, 'eve receives none of raj\'s rows');
  console.log('ok  uploads are limited to your own rows; nobody receives another person\'s data');

  await Promise.all([A.db.close(), B.db.close(), E.db.close()]);
  console.log('all end-to-end sync checks passed');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
