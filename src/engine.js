'use strict';
/**
 * Core Daily Task Engine — pure logic, no HTTP, no I/O beyond the db handle
 * passed in. This is the "shared engine" piece: the same functions here are
 * meant to be called by (a) your personal app's API, (b) a future team
 * dashboard, (c) a future Rythu OS farmer front-end (voice-driven "Today" /
 * "Evening plan" screens per Bharatham-Rythu-4-BRD F-06/F-08).
 *
 * Time handling: all times are "HH:MM" 24h strings in the user's own
 * work-day; date-level timezone correctness is the caller's job (pass the
 * right plan_date string).
 */

function timeToMin(t) {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}
function minToTime(min) {
  min = ((min % 1440) + 1440) % 1440;
  const h = Math.floor(min / 60), m = min % 60;
  return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
}

/**
 * Generate a time-blocked plan for one user/date from their open inbox
 * items plus any fixed calendar events (which are never moved).
 *
 * @param {object} user - { work_start, work_end, lunch_start, lunch_dur_min }
 * @param {Array}  inboxItems - [{ id, text, type, duration_min, priority }]
 * @param {Array}  fixedEvents - [{ start_time, end_time, text, type }] already sorted or not
 * @returns {Array} slots - [{ inbox_item_id|null, start_time, end_time, text, type, status: 'scheduled' }]
 */
function generatePlan(user, inboxItems, fixedEvents = []) {
  const workStart = timeToMin(user.work_start);
  const workEnd = timeToMin(user.work_end);
  const lunchStart = timeToMin(user.lunch_start);
  const lunchEnd = lunchStart + (user.lunch_dur_min || 0);

  // Fixed events (calendar) are immovable; sort them and treat as "blocked" ranges.
  const fixed = [...fixedEvents]
    .map(e => ({ ...e, startMin: timeToMin(e.start_time), endMin: timeToMin(e.end_time) }))
    .sort((a, b) => a.startMin - b.startMin);

  // Build the list of free gaps in the work day, carving out lunch + fixed events.
  const blocks = [{ start: lunchStart, end: lunchEnd, label: 'lunch' },
    ...fixed.map(f => ({ start: f.startMin, end: f.endMin, label: 'fixed' }))]
    .sort((a, b) => a.start - b.start);

  function nextFreeSlot(fromMin, durationMin) {
    let cursor = Math.max(fromMin, workStart);
    for (const b of blocks) {
      if (cursor >= b.end) continue;              // already past this block
      if (cursor + durationMin <= b.start) break;  // fits before this block
      cursor = Math.max(cursor, b.end);            // jump past the block
    }
    if (cursor + durationMin > workEnd) return null; // doesn't fit in the day
    return cursor;
  }

  const items = [...inboxItems].sort((a, b) => (a.priority - b.priority) || (b.duration_min - a.duration_min));
  const slots = [];
  let cursor = workStart;

  for (const it of items) {
    const start = nextFreeSlot(cursor, it.duration_min);
    if (start === null) {
      // Doesn't fit today — flag it by placing at end of day, caller can
      // surface "didn't fit" state; still returned so nothing silently drops.
      slots.push({
        inbox_item_id: it.id, start_time: user.work_end, end_time: user.work_end,
        text: it.text, type: it.type, status: 'scheduled', overflow: true, origin: 'inbox'
      });
      continue;
    }
    const end = start + it.duration_min;
    slots.push({
      inbox_item_id: it.id, start_time: minToTime(start), end_time: minToTime(end),
      text: it.text, type: it.type, status: 'scheduled', overflow: false, origin: 'inbox'
    });
    cursor = end;
  }

  // Merge in fixed calendar events as their own (non-editable, non-rollover) slots.
  for (const f of fixed) {
    slots.push({
      inbox_item_id: null, start_time: f.start_time, end_time: f.end_time,
      text: f.text, type: f.type || 'meeting', status: 'scheduled', origin: 'calendar'
    });
  }

  slots.sort((a, b) => timeToMin(a.start_time) - timeToMin(b.start_time));
  return slots;
}

/**
 * Close out a day: split slots into done vs not-done, and return the
 * inbox items that should be recreated for tomorrow's rollover.
 *
 * A slot with origin === 'calendar' is a fixed external event (not
 * engine-owned work), so it is never rolled over and not counted toward
 * "planned" — it was never a task to begin with. Manually-added slots
 * (origin === 'manual') behave the same as inbox-sourced ones.
 */
function closeOutDay(slots) {
  const own = slots.filter(s => s.origin !== 'calendar');
  const done = own.filter(s => s.status === 'done');
  const notDone = own.filter(s => s.status !== 'done');
  const rolloverItems = notDone.map(s => ({
    text: s.text,
    type: s.type,
    duration_min: Math.max(5, timeToMin(s.end_time) - timeToMin(s.start_time)),
    priority: 1, // unfinished work bumps to high priority tomorrow
    source: 'rollover'
  }));
  return {
    plannedCount: own.length,
    doneCount: done.length,
    notDoneCount: notDone.length,
    rolloverItems
  };
}

module.exports = { timeToMin, minToTime, generatePlan, closeOutDay };
