// Checks the move from the old Node + SQLite server (Render) to PostgreSQL and the .NET API, end to end:
// fills an old server with data through its own API, runs deploy/migrate/sqlite-to-postgres.js, loads the
// result with psql, then logs in to the new API with the old password and reads the data back.
//
// Run: API_URL=http://localhost:5080 PG_URL=postgresql://planahead:pw@localhost:5432/planahead_import \
//        node --test server/tests/migrate.test.mjs
// The API must point at PG_URL's database (fresh: the import refuses a database that has accounts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(import.meta.dirname, '../..');
const API = process.env.API_URL ?? 'http://localhost:5080';
const PG_URL = process.env.PG_URL;
const OLD_PORT = 4199;
const OLD = `http://localhost:${OLD_PORT}`;
const dataDir = mkdtempSync(path.join(tmpdir(), 'planahead-old-'));
const outDir = mkdtempSync(path.join(tmpdir(), 'planahead-import-'));
const email = `Old.User${Date.now()}@example.com`;
const password = 'old-password-1';
const day = '2030-03-04';

async function call(base, p, body, { method, token } = {}) {
  const res = await fetch(base + p, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { /* html page */ }
  return { status: res.status, data };
}

test('old server data moves to the new API', async (t) => {
  // ---- 1. The old server, with some real use ----
  const old = spawn(process.execPath, ['src/server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(OLD_PORT), DATA_DIR: dataDir }, stdio: 'ignore' });
  t.after(() => old.kill());
  for (let i = 0; i < 50; i++) {
    try { await fetch(OLD + '/auth/me'); break; } catch { await new Promise(r => setTimeout(r, 200)); }
  }
  assert.equal((await call(OLD, '/auth/signup', { email, password })).status, 201);
  const sqlite = new DatabaseSync(path.join(dataDir, 'engine.db'));
  const verifyToken = sqlite.prepare('SELECT verify_token FROM users WHERE email=?').get(email).verify_token;
  await fetch(`${OLD}/auth/verify?token=${verifyToken}`);
  const login = await call(OLD, '/auth/login', { email, password });
  assert.equal(login.status, 200);
  const token = login.data.token;
  const uid = login.data.user.id;
  const u = (p) => `/users/${uid}${p}`;

  const contact = await call(OLD, u('/contacts'), { name: 'Priya Rao', phone: '+91 98480 00000', company: 'Acme' }, { token });
  assert.equal(contact.status, 201);
  assert.equal((await call(OLD, u('/inbox'), { text: 'Call Priya back', type: 'followup', contact_id: contact.data.id, priority: 1 }, { token })).status, 201);
  assert.equal((await call(OLD, u('/inbox'), { text: 'Write the report', duration_min: 60 }, { token })).status, 201);
  assert.equal((await call(OLD, u('/inbox'), { text: 'Later idea', scheduled_for: '2031-01-01' }, { token })).status, 201);
  assert.equal((await call(OLD, u('/calendar-events'), { event_date: day, start_time: '11:00', end_time: '12:00', text: 'Board meeting' }, { token })).status, 201);
  const plan = await call(OLD, u('/plans/generate'), { plan_date: day }, { token });
  assert.equal(plan.status, 200);
  const taskSlots = plan.data.slots.filter(s => s.inbox_item_id);
  assert.ok(taskSlots.length >= 2, 'two tasks placed');
  assert.equal((await call(OLD, `/slots/${taskSlots[0].id}`, { status: 'done' }, { method: 'PATCH', token })).status, 200);
  assert.equal((await call(OLD, u(`/plans/${day}/close`), {}, { token })).status, 200);
  const sub = { endpoint: 'https://push.example.com/abc', keys: { p256dh: 'BP256', auth: 'AUTH' } };
  assert.equal((await call(OLD, u('/push-subscriptions'), sub, { token })).status, 201);
  const oldVapidKey = (await call(OLD, u('/vapid-public-key'), undefined, { token })).data;
  old.kill();

  // ---- 2. Convert ----
  execFileSync(process.execPath, ['deploy/migrate/sqlite-to-postgres.js', path.join(dataDir, 'engine.db'), path.join(dataDir, 'vapid.json'), outDir], { cwd: ROOT, stdio: 'inherit' });
  const sql = readFileSync(path.join(outDir, 'import.sql'), 'utf8');
  assert.match(sql, /scrypt\$16384\$8\$1\$/);

  // The converted Web Push key is the same key pair: what it signs, the old public key checks.
  const vapid = JSON.parse(readFileSync(path.join(outDir, 'vapid.json'), 'utf8'));
  const oldPublic = JSON.stringify(oldVapidKey);
  assert.ok(oldPublic.includes(vapid.public), 'public key unchanged');
  const raw = Buffer.from(vapid.public, 'base64url');
  const jwk = { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url'), d: vapid.private };
  const sig = crypto.sign('sha256', Buffer.from('hello'), crypto.createPrivateKey({ key: jwk, format: 'jwk' }));
  assert.ok(crypto.verify('sha256', Buffer.from('hello'), crypto.createPublicKey({ key: { ...jwk, d: undefined }, format: 'jwk' }), sig));

  if (!PG_URL) { t.diagnostic('PG_URL not set: skipped loading into PostgreSQL'); return; }

  // ---- 3. Load, then use it through the new API ----
  execFileSync('psql', [PG_URL, '-v', 'ON_ERROR_STOP=1', '-q', '-f', path.join(outDir, 'import.sql')], { stdio: 'inherit' });
  // A second load is refused instead of making duplicates.
  assert.throws(() => execFileSync('psql', [PG_URL, '-v', 'ON_ERROR_STOP=1', '-q', '-f', path.join(outDir, 'import.sql')], { stdio: 'pipe' }));

  assert.equal((await call(API, '/api/auth/login', { email, password: 'wrong' })).status, 401);
  const l2 = await call(API, '/api/auth/login', { email: email.toLowerCase(), password, device_label: 'migrate-test' });
  assert.equal(l2.status, 200, JSON.stringify(l2.data));
  const t2 = l2.data.session_token;
  // The old hash was replaced by the current format on that login, and the password still works.
  const stored = execFileSync('psql', [PG_URL, '-tAc', `SELECT password_hash FROM app_user WHERE lower(email)=lower('${email}')`]).toString().trim();
  assert.match(stored, /^pbkdf2\$/);
  assert.equal((await call(API, '/api/auth/login', { email, password })).status, 200);

  const p2 = await call(API, `/api/plans/${day}`, undefined, { token: t2 });
  assert.equal(p2.status, 200);
  const events = execFileSync('psql', [PG_URL, '-tAc', "SELECT text FROM calendar_event"]).toString();
  assert.match(events, /Board meeting/, 'calendar block moved');
  assert.ok(p2.data.slots.some(s => s.status === 'done'), 'done slot moved');
  const contacts = await call(API, '/api/contacts', undefined, { token: t2 });
  assert.equal(contacts.data.length ?? contacts.data.contacts?.length, 1);
  const history = await call(API, '/api/history', undefined, { token: t2 });
  assert.equal(history.status, 200);
  assert.ok(JSON.stringify(history.data).includes(day), 'closed day moved');
  const inbox = await call(API, '/api/inbox?all=1', undefined, { token: t2 });
  assert.ok(JSON.stringify(inbox.data).includes('Later idea'), 'future item moved');
  assert.ok(existsSync(path.join(outDir, 'vapid.json')));
});
