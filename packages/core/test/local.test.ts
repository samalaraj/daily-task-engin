// The on-device planning (data/local.ts) against a real SQLite, with the same tables PowerSync makes.
// Run: npm test (from the repository root).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { LocalData, planId, type SqlDb, type SqlRunner } from '../src/data/local';
import type { Me } from '../src/data/api';

const COLUMNS: Record<string, string[]> = {
  app_user: ['org_id', 'name', 'work_start', 'work_end', 'lunch_start', 'lunch_dur_min', 'notify_email', 'notify_push'],
  organization: ['name', 'timezone'],
  contact: ['org_id', 'user_id', 'name', 'phone', 'email', 'company', 'notes', 'photo_data_url', 'created_at'],
  inbox_item: ['org_id', 'user_id', 'text', 'type', 'duration_min', 'priority', 'source', 'planned_for', 'scheduled_for', 'preferred_time',
    'comment', 'rollover_count', 'recurring', 'contact_id', 'created_at'],
  plan: ['org_id', 'user_id', 'plan_date', 'generated_at'],
  plan_slot: ['plan_id', 'user_id', 'inbox_item_id', 'start_time', 'end_time', 'text', 'type', 'status', 'priority', 'origin', 'comment',
    'rollover_count', 'outcome_artifact_type', 'outcome_artifact_id', 'recurring', 'lead_reminder_sent', 'callback_reminder_sent'],
  day_history: ['org_id', 'user_id', 'plan_date', 'planned_count', 'done_count', 'not_done_count', 'closed_at'],
};

function makeDb(): SqlDb & { raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');
  for (const [t, cols] of Object.entries(COLUMNS)) raw.exec(`CREATE TABLE ${t} (id TEXT PRIMARY KEY, ${cols.join(', ')})`);
  const runner: SqlRunner = {
    async getAll<T>(sql: string, p: unknown[] = []) { return raw.prepare(sql).all(...(p as never[])) as T[]; },
    async getOptional<T>(sql: string, p: unknown[] = []) { return (raw.prepare(sql).get(...(p as never[])) as T) ?? null; },
    async execute(sql: string, p: unknown[] = []) { return raw.prepare(sql).run(...(p as never[])); },
  };
  return {
    raw, ...runner,
    async writeTransaction(fn) {
      raw.exec('BEGIN');
      try { const r = await fn(runner); raw.exec('COMMIT'); return r; } catch (e) { raw.exec('ROLLBACK'); throw e; }
    },
  };
}

const me = {
  id: 'u1', org_id: 'o1', name: 'Raj', email: null, phone: null, timezone: 'Asia/Kolkata',
  work_start: '10:00', work_end: '18:00', lunch_start: '13:00', lunch_dur_min: 45,
} as Me;
const day = '2030-01-07';

test('an item with a date goes straight into that day, on a plan with the shared id', async () => {
  const db = makeDb();
  const l = new LocalData(db, () => me);
  const a = await l.addItem({ text: 'Call Suresh', type: 'followup', duration_min: 30, scheduled_for: day });
  assert.equal(a.placed_slot?.start_time, '10:00');
  assert.equal(a.item.planned_for, day);
  assert.equal(a.placed_slot?.plan_id, planId('u1', day));
  const b = await l.addItem({ text: 'Write quote', scheduled_for: day, preferred_time: '15:00', duration_min: 60 });
  assert.equal(b.placed_slot?.start_time, '15:00');
  const c = await l.addItem({ text: 'Someday' });
  assert.equal(c.placed_slot, null);
  assert.deepEqual((await l.inbox()).map((i) => i.text), ['Someday']);
  const plan = await l.plan(day);
  assert.deepEqual(plan.slots.map((s) => s.start_time), ['10:00', '15:00']);
  await assert.rejects(l.plan('2030-01-08'), { status: 404 });
  await assert.rejects(l.addItem({ text: ' ' }), { status: 400 });
});

test('outcomes: retry the same day, follow-up on another day, and changing an outcome undoes the old next step', async () => {
  const db = makeDb();
  const l = new LocalData(db, () => me);
  const { placed_slot } = await l.addItem({ text: 'Call Suresh', scheduled_for: day, duration_min: 30 });
  const id = placed_slot!.id;

  const r1 = await l.outcome(id, { outcome: 'no_answer' });
  assert.equal(r1.rescheduled_same_day, true);
  assert.equal(r1.at, '10:30');
  assert.equal((await l.plan(day)).slots.length, 2);

  const r2 = await l.outcome(id, { outcome: 'needs_followup', follow_up_date: '2030-01-09', follow_up_time: '11:00', comment: 'busy' });
  assert.equal(r2.slot.status, 'needs_followup');
  assert.equal((await l.plan(day)).slots.length, 1, 'the retry was removed');
  const next = await l.plan('2030-01-09');
  assert.equal(next.slots[0].start_time, '11:00');
  assert.equal(next.slots[0].type, 'followup');

  await l.outcome(next.slots[0].id, { outcome: 'done' });
  await assert.rejects(l.outcome(id, { outcome: 'done' }), { status: 409 }, 'its follow-up already has an outcome');
  assert.equal((await l.plan(day)).slots[0].status, 'needs_followup', 'nothing changed');
  await assert.rejects(l.outcome(id, { outcome: 'meeting_set' }), { status: 409 });
});

test('a daily item comes back tomorrow when done', async () => {
  const db = makeDb();
  const l = new LocalData(db, () => me);
  const { placed_slot } = await l.addItem({ text: 'Standup', scheduled_for: day, preferred_time: '11:00', duration_min: 15, recurring: true });
  await l.outcome(placed_slot!.id, { outcome: 'done' });
  const tomorrow = await l.plan('2030-01-08');
  assert.equal(tomorrow.slots[0].text, 'Standup');
  assert.equal(tomorrow.slots[0].start_time, '11:00');
  assert.equal(tomorrow.slots[0].recurring, true);
});

test('closing a day counts it once and rolls unfinished work back to the backlog', async () => {
  const db = makeDb();
  const l = new LocalData(db, () => me);
  const a = await l.addItem({ text: 'A', scheduled_for: day });
  await l.addItem({ text: 'B', scheduled_for: day });
  await l.addSlot(day, { text: 'Manual', start_time: '16:00' });
  await l.outcome(a.placed_slot!.id, { outcome: 'done' });
  const r = await l.closeDay(day);
  assert.deepEqual([r.planned_count, r.done_count, r.not_done_count], [3, 1, 2]);
  const backlog = await l.inbox();
  assert.deepEqual(backlog.map((i) => [i.text, i.priority, i.rollover_count, i.source]).sort(), [['B', 1, 1, 'rollover'], ['Manual', 1, 1, 'rollover']]);
  await assert.rejects(l.closeDay(day), { status: 409 });
  const h = await l.history();
  assert.equal(h[0].plan_date, day);
  assert.equal(db.raw.prepare('SELECT id FROM day_history').get()!.id, planId('u1', day));
});

test('a day the server already made under another id is used, not duplicated', async () => {
  const db = makeDb();
  db.raw.prepare("INSERT INTO plan (id, org_id, user_id, plan_date) VALUES ('server-uuid', 'o1', 'u1', ?)").run(day);
  const l = new LocalData(db, () => me);
  const a = await l.addItem({ text: 'X', scheduled_for: day });
  assert.equal(a.placed_slot?.plan_id, 'server-uuid');
  assert.equal((db.raw.prepare('SELECT count(*) AS n FROM plan').get() as { n: number }).n, 1);
});

test('contacts, follow-ups linked to them, and search', async () => {
  const db = makeDb();
  const l = new LocalData(db, () => me);
  const c = await l.addContact({ name: 'Suresh', company: 'Acme', phone: '+91 98' });
  await assert.rejects(l.addItem({ text: 'Call', contact_id: 'nope' }), { status: 400 });
  await l.addItem({ text: 'Call Suresh about the quote', contact_id: c.id, scheduled_for: day });
  const f = await l.contactFollowups(c.id);
  assert.equal(f.inbox.length, 1);
  assert.equal(f.slots[0].plan_date, day);
  assert.equal((await l.contacts('acme')).length, 1);
  const u = await l.updateContact(c.id, { phone: '' });
  assert.equal(u.phone, null);
  const s = await l.search('quote');
  assert.equal(s.inbox.length, 1);
  assert.equal(s.slots.length, 1);
  await l.deleteContact(c.id);
  assert.equal((await l.inbox(true))[0].contact_id, null);
});

test('the contact stays with a follow-up through no answer, a new follow-up date, and closing the day', async () => {
  const db = makeDb();
  const l = new LocalData(db, () => me);
  const ravi = await l.addContact({ name: 'Ravi', phone: '+91 98765 43210' });
  const { placed_slot } = await l.addItem({ text: 'Follow up with Ravi', type: 'followup', scheduled_for: day, contact_id: ravi.id });

  // No answer: the retry later today still points at the same item, so it still shows Ravi.
  const r = await l.outcome(placed_slot!.id, { outcome: 'no_answer' });
  const retry = (await l.plan(day)).slots.find((s) => s.start_time === r.at)!;
  assert.equal(retry.inbox_item_id, placed_slot!.inbox_item_id);

  // Changed to "follow up on the 9th": the new item is linked to Ravi too, and the retry is gone.
  await l.outcome(placed_slot!.id, { outcome: 'needs_followup', follow_up_date: '2030-01-09' });
  assert.equal((await l.plan(day)).slots.length, 1);
  const linked = await l.contactFollowups(ravi.id);
  assert.ok(linked.slots.some((s) => s.plan_date === '2030-01-09'));

  // Left undone on the 9th and the day closed: what rolls back is still about Ravi.
  await l.closeDay('2030-01-09');
  const back = (await l.inbox()).find((i) => i.source === 'rollover')!;
  assert.equal(back.contact_id, ravi.id);

  // A backlog item can be linked to a contact later, or unlinked.
  const later = await l.addItem({ text: 'Send price list' });
  assert.equal((await l.updateItem(later.item.id, { contact_id: ravi.id })).item.contact_id, ravi.id);
  assert.equal((await l.updateItem(later.item.id, { contact_id: null })).item.contact_id, null);
  await assert.rejects(l.updateItem(later.item.id, { contact_id: 'nobody' }), { status: 400 });
});
