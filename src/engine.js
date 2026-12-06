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
/**
 * Walk forward from fromMin looking for a gap of durationMin that doesn't
 * overlap any block (each {start,end} in minutes-of-day), without running
 * past workEnd. Returns the start minute, or null if nothing fits.
 */
function findFreeSlot(blocks, workEnd, fromMin, durationMin) {
  let cursor = fromMin;
  for (const b of blocks) {
    if (cursor >= b.end) continue;              // already past this block
    if (cursor + durationMin <= b.start) break;  // fits before this block
    cursor = Math.max(cursor, b.end);            // jump past the block
  }
  if (cursor + durationMin > workEnd) return null; // doesn't fit in the day
  return cursor;
}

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
  // This array is mutated (pushed into) as preferred-time items are placed below,
  // so later placements correctly avoid colliding with earlier ones.
  const blocks = [{ start: lunchStart, end: lunchEnd, label: 'lunch' },
    ...fixed.map(f => ({ start: f.startMin, end: f.endMin, label: 'fixed' }))]
    .sort((a, b) => a.start - b.start);

  function nextFreeSlot(fromMin, durationMin) {
    return findFreeSlot(blocks, workEnd, Math.max(fromMin, workStart), durationMin);
  }

  const slots = [];

  // Items with a preferred_time (e.g. "call back at 3pm") get first claim on
  // that time, earliest-requested-time first, so they land at/after what was
  // actually asked for rather than wherever priority order happens to reach.
  // Anything placed here becomes a block, so the normal pass below naturally
  // avoids colliding with it.
  const timedItems = inboxItems
    .filter(it => it.preferred_time)
    .sort((a, b) => timeToMin(a.preferred_time) - timeToMin(b.preferred_time));
  const untimedItems = inboxItems.filter(it => !it.preferred_time);

  for (const it of timedItems) {
    const wantMin = timeToMin(it.preferred_time);
    const start = nextFreeSlot(wantMin, it.duration_min);
    if (start === null) {
      slots.push({
        inbox_item_id: it.id, start_time: user.work_end, end_time: user.work_end,
        text: it.text, type: it.type, status: 'scheduled', overflow: true, origin: 'inbox',
        priority: it.priority || 2, rollover_count: it.rollover_count || 0
      });
      continue;
    }
    const end = start + it.duration_min;
    slots.push({
      inbox_item_id: it.id, start_time: minToTime(start), end_time: minToTime(end),
      text: it.text, type: it.type, status: 'scheduled', overflow: false, origin: 'inbox',
      priority: it.priority || 2, rollover_count: it.rollover_count || 0
    });
    blocks.push({ start, end, label: 'preferred-time' });
    blocks.sort((a, b) => a.start - b.start);
  }

  const items = [...untimedItems].sort((a, b) => (a.priority - b.priority) || (b.duration_min - a.duration_min));
  let cursor = workStart;

  for (const it of items) {
    const start = nextFreeSlot(cursor, it.duration_min);
    if (start === null) {
      // Doesn't fit today — flag it by placing at end of day, caller can
      // surface "didn't fit" state; still returned so nothing silently drops.
      slots.push({
        inbox_item_id: it.id, start_time: user.work_end, end_time: user.work_end,
        text: it.text, type: it.type, status: 'scheduled', overflow: true, origin: 'inbox',
        priority: it.priority || 2, rollover_count: it.rollover_count || 0
      });
      continue;
    }
    const end = start + it.duration_min;
    slots.push({
      inbox_item_id: it.id, start_time: minToTime(start), end_time: minToTime(end),
      text: it.text, type: it.type, status: 'scheduled', overflow: false, origin: 'inbox',
      priority: it.priority || 2, rollover_count: it.rollover_count || 0
    });
    cursor = end;
  }

  // Merge in fixed calendar events as their own (non-editable, non-rollover) slots.
  for (const f of fixed) {
    slots.push({
      inbox_item_id: null, start_time: f.start_time, end_time: f.end_time,
      text: f.text, type: f.type || 'meeting', status: 'scheduled', origin: 'calendar',
      priority: 2, rollover_count: 0
    });
  }

  slots.sort((a, b) => timeToMin(a.start_time) - timeToMin(b.start_time));
  return slots;
}

/**
 * Find the next open gap, today, for a slot that needs to be retried (e.g.
 * a call with no answer) — looking only at the time after it, among the
 * day's other already-scheduled slots. Returns {start_time, end_time} in
 * "HH:MM", or null if nothing fits before work_end (caller then falls back
 * to rolling it into the backlog for the next generated plan).
 */
function findSameDayRetrySlot(user, otherSlots, afterMin, durationMin) {
  const workEnd = timeToMin(user.work_end);
  const lunchStart = timeToMin(user.lunch_start);
  const lunchEnd = lunchStart + (user.lunch_dur_min || 0);
  const blocks = [{ start: lunchStart, end: lunchEnd },
    ...otherSlots.map(s => ({ start: timeToMin(s.start_time), end: timeToMin(s.end_time) }))]
    .sort((a, b) => a.start - b.start);
  const start = findFreeSlot(blocks, workEnd, afterMin, durationMin);
  if (start === null) return null;
  return { start_time: minToTime(start), end_time: minToTime(start + durationMin) };
}

/**
 * Close out a day: split slots into done / resolved / still-open, and
 * return the inbox items that should be recreated for tomorrow's rollover.
 *
 * A slot with origin === 'calendar' is a fixed external event (not
 * engine-owned work), so it is never rolled over and not counted toward
 * "planned" — it was never a task to begin with. Manually-added slots
 * (origin === 'manual') behave the same as inbox-sourced ones.
 *
 * 'needs_followup', 'meeting_set' and 'no_answer' are "resolved" outcomes:
 * marking a slot with one of those already created (or moved) its next
 * occurrence at the moment it was marked (see server.js POST /slots/:id/outcome),
 * so close-out must not roll them over a second time. Only 'not_done' and
 * a slot nobody ever touched ('scheduled') are still genuinely open.
 */
function closeOutDay(slots) {
  const own = slots.filter(s => s.origin !== 'calendar');
  const done = own.filter(s => s.status === 'done');
  const resolved = own.filter(s => ['needs_followup', 'meeting_set', 'no_answer'].includes(s.status));
  const notDone = own.filter(s => s.status !== 'done' && !['needs_followup', 'meeting_set', 'no_answer'].includes(s.status));
  const rolloverItems = notDone.map(s => ({
    text: s.text,
    type: s.type,
    duration_min: Math.max(5, timeToMin(s.end_time) - timeToMin(s.start_time)),
    priority: 1, // unfinished work bumps to high priority tomorrow
    source: 'rollover',
    comment: s.comment || null,
    rollover_count: (s.rollover_count || 0) + 1
  }));
  return {
    plannedCount: own.length,
    doneCount: done.length,
    resolvedCount: resolved.length,
    notDoneCount: notDone.length,
    rolloverItems
  };
}

/** "HH:MM" and "YYYY-MM-DD" for right now, in a given IANA timezone. */
function tzNow(timeZone) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
  });
  const parts = Object.fromEntries(fmt.formatToParts(new Date()).map(x => [x.type, x.value]));
  return { dateStr: `${parts.year}-${parts.month}-${parts.day}`, hm: `${parts.hour}:${parts.minute}` };
}
function addDaysStr(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

module.exports = { timeToMin, minToTime, generatePlan, closeOutDay, findSameDayRetrySlot, tzNow, addDaysStr };
