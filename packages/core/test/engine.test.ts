import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays, closeOutDay, findFreeSlot, findSameDaySlot, generatePlan, inQuietHours, minToTime, time12, timeToMin, tzNow,
  type InboxLike,
} from '../src/logic/engine.ts';

const day = { work_start: '09:00', work_end: '18:00', lunch_start: '13:00', lunch_dur_min: 45 };
const item = (id: string, over: Partial<InboxLike> = {}): InboxLike =>
  ({ id, text: `Item ${id}`, type: 'task', duration_min: 30, priority: 2, ...over });

test('time helpers round-trip', () => {
  assert.equal(timeToMin('09:30'), 570);
  assert.equal(minToTime(570), '09:30');
  assert.equal(minToTime(-30), '23:30');
  assert.equal(time12('00:05'), '12:05 AM');
  assert.equal(time12('13:40'), '1:40 PM');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
});

test('findFreeSlot jumps past blocks and stops at the end of the day', () => {
  const blocks = [{ start: 600, end: 660 }];
  assert.equal(findFreeSlot(blocks, 1080, 540, 30), 540);
  assert.equal(findFreeSlot(blocks, 1080, 590, 30), 660);
  assert.equal(findFreeSlot(blocks, 700, 690, 30), null);
});

test('generatePlan orders by priority, skips lunch and fixed events', () => {
  const slots = generatePlan(day, [item('a', { priority: 3 }), item('b', { priority: 1, duration_min: 240 }), item('c', { duration_min: 60 })],
    [{ start_time: '15:00', end_time: '16:00', text: 'Board call' }]);
  const byId = Object.fromEntries(slots.filter((s) => s.inbox_item_id).map((s) => [s.inbox_item_id, s]));
  assert.equal(byId.b.start_time, '09:00');
  assert.equal(byId.b.end_time, '13:00');
  assert.equal(byId.c.start_time, '13:45');
  assert.equal(byId.a.start_time, '16:00');
  const cal = slots.find((s) => s.origin === 'calendar')!;
  assert.equal(cal.inbox_item_id, null);
  assert.equal(cal.start_time, '15:00');
});

test('preferred times get first claim; overflow is flagged, not dropped', () => {
  const slots = generatePlan({ ...day, work_end: '10:00' }, [
    item('x', { preferred_time: '09:30' }), item('y', { duration_min: 30 }), item('z', { duration_min: 60 }),
  ]);
  const byId = Object.fromEntries(slots.map((s) => [s.inbox_item_id, s]));
  assert.equal(byId.x.start_time, '09:30');
  assert.equal(byId.y.start_time, '09:00');
  assert.equal(byId.z.overflow, true);
});

test('findSameDaySlot finds the next gap after a time', () => {
  const r = findSameDaySlot(day, [{ start_time: '09:00', end_time: '10:00' }], timeToMin('09:00'), 30);
  assert.deepEqual(r, { start_time: '10:00', end_time: '10:30' });
  assert.equal(findSameDaySlot(day, [], timeToMin('17:50'), 30), null);
});

test('closeOutDay rolls over only open work, bumped to high priority', () => {
  const base = { type: 'task' as const, origin: 'inbox' as const, start_time: '09:00', end_time: '09:20' };
  const r = closeOutDay([
    { ...base, text: 'done', status: 'done' },
    { ...base, text: 'open', status: 'scheduled', rollover_count: 2, comment: 'try again' },
    { ...base, text: 'nope', status: 'not_done' },
    { ...base, text: 'retry', status: 'no_answer' },
    { ...base, text: 'cal', status: 'scheduled', origin: 'calendar' },
  ]);
  assert.equal(r.plannedCount, 4);
  assert.equal(r.doneCount, 1);
  assert.equal(r.resolvedCount, 1);
  assert.equal(r.notDoneCount, 2);
  assert.deepEqual(r.rolloverItems.map((i) => i.text), ['open', 'nope']);
  assert.equal(r.rolloverItems[0].priority, 1);
  assert.equal(r.rolloverItems[0].rollover_count, 3);
  assert.equal(r.rolloverItems[0].comment, 'try again');
});

test('quiet hours wrap past midnight', () => {
  assert.equal(inQuietHours(timeToMin('22:00'), '21:00', '07:00'), true);
  assert.equal(inQuietHours(timeToMin('06:59'), '21:00', '07:00'), true);
  assert.equal(inQuietHours(timeToMin('12:00'), '21:00', '07:00'), false);
  assert.equal(inQuietHours(timeToMin('13:30'), '13:00', '14:00'), true);
});

test('tzNow gives India date and time', () => {
  const r = tzNow('Asia/Kolkata', new Date('2026-12-11T18:45:00Z'));
  assert.deepEqual(r, { dateStr: '2026-12-12', hm: '00:15' });
});
