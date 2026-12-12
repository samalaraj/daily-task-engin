// End-to-end checks of the .NET middle layer against a real PostgreSQL.
// Run: API_URL=http://localhost:5080 node --test server/tests/api.test.mjs
// The API must run with App__DemoLinks=true so the verification link comes back in the sign-up answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const API = process.env.API_URL ?? 'http://localhost:5080';
let token = null;

async function call(path, body, method = body === undefined ? 'GET' : 'POST') {
  const res = await fetch(API + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text.startsWith('<') ? '{}' : text) : {} };
}

const email = `t${Date.now()}@example.com`;
const day = '2030-01-07';

test('sign up, verify, log in', async () => {
  assert.equal((await call('/api/me')).status, 401);
  assert.equal((await call('/api/auth/signup', { email, password: 'short' })).status, 400);
  const s = await call('/api/auth/signup', { email, password: 'longenough1' });
  assert.equal(s.status, 201);
  assert.ok(s.data.demo_link);
  assert.equal((await call('/api/auth/signup', { email, password: 'longenough1' })).status, 409);
  assert.equal((await call('/api/auth/login', { email, password: 'longenough1' })).status, 403, 'unverified');
  const v = await fetch(s.data.demo_link.replace(/^https?:\/\/[^/]+/, API));
  assert.match(await v.text(), /Email verified/);
  assert.equal((await call('/api/auth/login', { email, password: 'wrong-password' })).status, 401);
  const l = await call('/api/auth/login', { email: email.toUpperCase(), password: 'longenough1', device_label: 'test' });
  assert.equal(l.status, 200);
  token = l.data.session_token;
  assert.equal(l.data.me.email, email);
  assert.equal(l.data.me.work_start, '09:00');
});

test('settings', async () => {
  assert.equal((await call('/api/me', { work_start: '9am' }, 'PATCH')).status, 400);
  const r = await call('/api/me', { work_start: '10:00', lunch_dur_min: 30, notify_email: true, name: 'Raj' }, 'PATCH');
  assert.equal(r.data.work_start, '10:00');
  assert.equal(r.data.lunch_dur_min, 30);
  assert.equal(r.data.notify_email, true);
});

let slotA, slotB;
test('items with a date go straight into that day', async () => {
  const a = await call('/api/inbox', { text: 'Call Suresh', type: 'followup', duration_min: 30, scheduled_for: day });
  assert.equal(a.status, 201);
  assert.equal(a.data.placed_slot.start_time, '10:00');
  slotA = a.data.placed_slot;
  const b = await call('/api/inbox', { text: 'Write quote', scheduled_for: day, preferred_time: '15:00', duration_min: 60 });
  assert.equal(b.data.placed_slot.start_time, '15:00');
  slotB = b.data.placed_slot;
  const backlog = await call('/api/inbox', { text: 'Someday' });
  assert.equal(backlog.data.placed_slot, null);
  const inbox = await call('/api/inbox');
  assert.deepEqual(inbox.data.map((i) => i.text), ['Someday']);
  const plan = await call(`/api/plans/${day}`);
  assert.equal(plan.data.slots.length, 2);
});

test('sweep places the backlog into a day', async () => {
  const r = await call(`/api/plans/${day}/sweep`, {});
  assert.equal(r.data.placed_count, 1);
  assert.equal(r.data.slots.find((s) => s.text === 'Someday').start_time, '10:30');
});

test('no answer retries later the same day; changing the outcome undoes it', async () => {
  const r = await call(`/api/slots/${slotA.id}/outcome`, { outcome: 'no_answer' });
  assert.equal(r.status, 200);
  assert.equal(r.data.rescheduled_same_day, true);
  assert.equal(r.data.at, '11:00');
  let plan = await call(`/api/plans/${day}`);
  assert.equal(plan.data.slots.length, 4);
  const f = await call(`/api/slots/${slotA.id}/outcome`, { outcome: 'needs_followup', follow_up_date: '2030-01-08', follow_up_time: '11:00', comment: 'busy' });
  assert.equal(f.data.slot.status, 'needs_followup');
  plan = await call(`/api/plans/${day}`);
  assert.equal(plan.data.slots.length, 3, 'retry removed');
  const next = await call('/api/plans/2030-01-08');
  assert.equal(next.data.slots[0].start_time, '11:00');
  assert.equal(next.data.slots[0].type, 'followup');
});

test('close the day rolls unfinished work into the backlog', async () => {
  await call(`/api/slots/${slotB.id}/outcome`, { outcome: 'done' });
  const r = await call(`/api/plans/${day}/close`, {});
  assert.equal(r.status, 200);
  assert.equal(r.data.planned_count, 3);
  assert.equal(r.data.done_count, 1);
  assert.equal(r.data.not_done_count, 1);
  assert.equal((await call(`/api/plans/${day}/close`, {})).status, 409);
  const inbox = await call('/api/inbox');
  const rolled = inbox.data.find((i) => i.text === 'Someday');
  assert.equal(rolled.priority, 1);
  assert.equal(rolled.rollover_count, 1);
  const hist = await call('/api/history');
  assert.equal(hist.data[0].plan_date, day);
});

test('contacts, follow-ups and search', async () => {
  const c = await call('/api/contacts', { name: 'Anita Rao', company: 'Acme', phone: '+919800000000' });
  assert.equal(c.status, 201);
  const f = await call('/api/inbox', { text: 'Follow up with Anita', type: 'followup', scheduled_for: '2030-01-09', contact_id: c.data.id });
  assert.ok(f.data.placed_slot);
  const fu = await call(`/api/contacts/${c.data.id}/followups`);
  assert.equal(fu.data.slots.length, 1);
  const s = await call('/api/search?q=anita');
  assert.equal(s.data.contacts.length, 1);
  assert.equal(s.data.slots.length, 1);
  const p = await call(`/api/contacts/${c.data.id}`, { notes: 'Met at expo', phone: '' }, 'PATCH');
  assert.equal(p.data.notes, 'Met at expo');
  assert.equal(p.data.phone, null);
  assert.equal((await call('/api/contacts?q=acme')).data.length, 1);
});

test('a contact stays with its follow-up through no answer, a new date and closing the day', async () => {
  const d = '2030-02-04';
  const c = (await call('/api/contacts', { name: 'Ravi Teja', phone: '+91 98765 43210' })).data;
  const f = (await call('/api/inbox', { text: 'Follow up with Ravi', type: 'followup', scheduled_for: d, contact_id: c.id })).data;
  const na = await call(`/api/slots/${f.placed_slot.id}/outcome`, { outcome: 'no_answer' });
  assert.equal(na.data.rescheduled_same_day, true);
  const retry = (await call(`/api/plans/${d}`)).data.slots.find((s) => s.start_time === na.data.at);
  assert.equal(retry.inbox_item_id, f.item.id, 'the retry keeps the link to the contact');
  assert.equal((await call(`/api/contacts/${c.id}/followups`)).data.slots.length, 2);
  // Changed to a follow-up on another day: the retry goes, the new item keeps the contact.
  const fu = await call(`/api/slots/${f.placed_slot.id}/outcome`, { outcome: 'needs_followup', follow_up_date: '2030-02-06' });
  assert.equal(fu.status, 200);
  assert.equal((await call(`/api/plans/${d}`)).data.slots.length, 1);
  const linked = (await call(`/api/contacts/${c.id}/followups`)).data;
  assert.ok(linked.slots.some((s) => s.plan_date === '2030-02-06'));
  // Not done on the 6th, day closed: what rolls back is still about Ravi.
  assert.equal((await call('/api/plans/2030-02-06/close', {})).status, 200);
  const back = (await call('/api/inbox')).data.find((i) => i.source === 'rollover' && i.text === 'Follow up with Ravi');
  assert.equal(back.contact_id, c.id);
  // Link and unlink later.
  const later = (await call('/api/inbox', { text: 'Send Ravi the price list' })).data.item;
  assert.equal((await call(`/api/inbox/${later.id}`, { contact_id: c.id }, 'PATCH')).data.item.contact_id, c.id);
  assert.equal((await call(`/api/inbox/${later.id}`, { contact_id: null }, 'PATCH')).data.item.contact_id, null);
  assert.equal((await call(`/api/inbox/${later.id}`, { contact_id: 'nobody' }, 'PATCH')).status, 400);
});

test('people only see their own rows', async () => {
  const mine = token;
  const other = `o${Date.now()}@example.com`;
  const s = await call('/api/auth/signup', { email: other, password: 'longenough2' });
  await fetch(s.data.demo_link.replace(/^https?:\/\/[^/]+/, API));
  token = (await call('/api/auth/login', { email: other, password: 'longenough2' })).data.session_token;
  assert.equal((await call(`/api/slots/${slotA.id}`, { text: 'hijack' }, 'PATCH')).status, 404);
  assert.equal((await call(`/api/plans/${day}`)).status, 404);
  assert.equal((await call('/api/contacts')).data.length, 0);
  await call('/api/auth/signout', {});
  assert.equal((await call('/api/me')).status, 401);
  token = mine;
  assert.equal((await call('/api/me')).status, 200);
});

test('web push key and device registration', async () => {
  token = null;
  const k = await call('/api/push/vapid-public-key');
  assert.ok(k.data.key.length > 40);
});

test('log in with a mobile number: code shown on screen, then a PIN', async () => {
  token = null;
  // A random 10-digit Indian mobile number, typed the way people type it.
  const n = String(7000000000 + Math.floor(Math.random() * 999999999));
  const typed = `${n.slice(0, 5)} ${n.slice(5)}`;
  const full = `+91${n}`;

  assert.equal((await call('/api/auth/lookup', { kind: 'mobile', value: '123' })).status, 400);
  assert.equal((await call('/api/auth/lookup', { kind: 'email', value: 'a@b.com' })).status, 400, 'email comes later');
  assert.deepEqual((await call('/api/auth/lookup', { kind: 'mobile', value: typed })).data, { exists: false, has_pin: false });

  // First time: a code, shown on screen, makes the account.
  const c1 = await call('/api/auth/code', { kind: 'mobile', value: typed });
  assert.equal(c1.status, 200);
  assert.match(c1.data.code, /^\d{6}$/);
  assert.equal(c1.data.sent_to, `${full.slice(0, 5)}•••••${full.slice(-3)}`);
  const wrongCode = c1.data.code === '000000' ? '111111' : '000000';
  assert.equal((await call('/api/auth/code/verify', { kind: 'mobile', value: typed, code: wrongCode })).status, 400);
  const v1 = await call('/api/auth/code/verify', { kind: 'mobile', value: `+91 ${n}`, code: c1.data.code, name: 'Asha', device_label: 'test' });
  assert.equal(v1.status, 200);
  assert.equal(v1.data.is_new, true);
  assert.equal(v1.data.has_pin, false);
  assert.equal(v1.data.me.name, 'Asha');
  assert.equal(v1.data.me.phone, full);
  // A code works once.
  assert.equal((await call('/api/auth/code/verify', { kind: 'mobile', value: typed, code: c1.data.code })).status, 400);

  // Make a PIN.
  token = v1.data.session_token;
  assert.equal((await call('/api/me/pin', { pin: '12' })).status, 400);
  assert.equal((await call('/api/me/pin', { pin: '2468' })).status, 200);
  token = null;
  assert.equal((await call('/api/me/pin', { pin: '2468' })).status, 401);
  assert.deepEqual((await call('/api/auth/lookup', { kind: 'mobile', value: full })).data, { exists: true, has_pin: true });

  // Every time after: number and PIN.
  const bad = await call('/api/auth/pin', { kind: 'mobile', value: typed, pin: '1111' });
  assert.equal(bad.status, 401);
  assert.match(bad.data.error, /4 tries left/);
  const p = await call('/api/auth/pin', { kind: 'mobile', value: typed, pin: '2468', device_label: 'test' });
  assert.equal(p.status, 200);
  assert.equal(p.data.me.id, v1.data.me.id);
  token = p.data.session_token;
  assert.equal((await call('/api/me')).data.phone, full);
  token = null;

  // Forgot PIN: a new code signs in to the same account, not a new one.
  const c2 = await call('/api/auth/code', { kind: 'mobile', value: typed });
  const v2 = await call('/api/auth/code/verify', { kind: 'mobile', value: typed, code: c2.data.code });
  assert.equal(v2.data.is_new, false);
  assert.equal(v2.data.has_pin, true);
  assert.equal(v2.data.me.id, v1.data.me.id);

  // Five wrong PINs lock it, even the right one, for 15 minutes.
  for (let i = 0; i < 5; i++) await call('/api/auth/pin', { kind: 'mobile', value: typed, pin: '9999' });
  const locked = await call('/api/auth/pin', { kind: 'mobile', value: typed, pin: '2468' });
  assert.equal(locked.status, 401);
  assert.match(locked.data.error, /Too many wrong tries/);
  // Setting a new PIN (after a code) unlocks it.
  token = v2.data.session_token;
  await call('/api/me/pin', { pin: '13579' });
  token = null;
  assert.equal((await call('/api/auth/pin', { kind: 'mobile', value: typed, pin: '13579' })).status, 200);

  // No account yet for a number: PIN log-in says so.
  assert.equal((await call('/api/auth/pin', { kind: 'mobile', value: '+919000000001', pin: '1234' })).status, 400);
});
