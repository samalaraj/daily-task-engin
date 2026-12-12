/**
 * The PlanAhead scheduling engine: plain functions with no I/O.
 *
 * The same code runs in the phone app, the browser app and the tests, so a plan
 * can be worked out on the device even with no internet. The .NET middle layer
 * has a line-for-line copy (server/api/Planning/Engine.cs) for the evening sweep
 * and outcome handling. Change both together.
 *
 * Times are "HH:MM" 24h strings in the person's own work day. Dates are "YYYY-MM-DD".
 */

export type ItemType = 'task' | 'meeting' | 'followup';
export type SlotStatus = 'scheduled' | 'done' | 'not_done' | 'no_answer' | 'needs_followup' | 'meeting_set';
export type SlotOrigin = 'inbox' | 'calendar' | 'manual';

export interface WorkDay {
  work_start: string;
  work_end: string;
  lunch_start: string;
  lunch_dur_min: number;
}

export interface InboxLike {
  id: string;
  text: string;
  type: ItemType;
  duration_min: number;
  priority: number;
  preferred_time?: string | null;
  rollover_count?: number;
}

export interface FixedEvent {
  start_time: string;
  end_time: string;
  text: string;
  type?: ItemType;
}

export interface SlotLike {
  start_time: string;
  end_time: string;
  text: string;
  type: ItemType;
  status: SlotStatus;
  origin: SlotOrigin;
  comment?: string | null;
  rollover_count?: number;
  inbox_item_id?: string | null;
}

export interface PlannedSlot extends SlotLike {
  inbox_item_id: string | null;
  priority: number;
  overflow: boolean;
}

export const OUTCOMES: SlotStatus[] = ['done', 'not_done', 'no_answer', 'needs_followup', 'meeting_set'];
const RESOLVED: SlotStatus[] = ['needs_followup', 'meeting_set', 'no_answer'];

export function timeToMin(t: string): number {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

export function minToTime(min: number): string {
  min = ((min % 1440) + 1440) % 1440;
  const h = Math.floor(min / 60), m = min % 60;
  return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
}

interface Block { start: number; end: number }

/**
 * Walk forward from fromMin looking for a gap of durationMin that overlaps no block,
 * without running past workEnd. Returns the start minute, or null if nothing fits.
 */
export function findFreeSlot(blocks: Block[], workEnd: number, fromMin: number, durationMin: number): number | null {
  let cursor = fromMin;
  for (const b of [...blocks].sort((a, c) => a.start - c.start)) {
    if (cursor >= b.end) continue;
    if (cursor + durationMin <= b.start) break;
    cursor = Math.max(cursor, b.end);
  }
  if (cursor + durationMin > workEnd) return null;
  return cursor;
}

function lunchBlock(day: WorkDay): Block {
  const start = timeToMin(day.lunch_start);
  return { start, end: start + (day.lunch_dur_min || 0) };
}

/** A full plan for one day from backlog items, around fixed calendar events (never moved). */
export function generatePlan(day: WorkDay, items: InboxLike[], fixedEvents: FixedEvent[] = []): PlannedSlot[] {
  const workStart = timeToMin(day.work_start);
  const workEnd = timeToMin(day.work_end);
  const fixed = [...fixedEvents].sort((a, b) => timeToMin(a.start_time) - timeToMin(b.start_time));
  const blocks: Block[] = [lunchBlock(day), ...fixed.map((f) => ({ start: timeToMin(f.start_time), end: timeToMin(f.end_time) }))];
  const next = (from: number, dur: number) => findFreeSlot(blocks, workEnd, Math.max(from, workStart), dur);

  const slots: PlannedSlot[] = [];
  const place = (it: InboxLike, start: number | null) => {
    const base = {
      inbox_item_id: it.id, text: it.text, type: it.type, status: 'scheduled' as const, origin: 'inbox' as const,
      priority: it.priority || 2, rollover_count: it.rollover_count || 0,
    };
    if (start === null) {
      slots.push({ ...base, start_time: day.work_end, end_time: day.work_end, overflow: true });
      return null;
    }
    const end = start + it.duration_min;
    slots.push({ ...base, start_time: minToTime(start), end_time: minToTime(end), overflow: false });
    return end;
  };

  // Items asked for at a time ("call back at 3pm") get first claim on that time.
  const timed = items.filter((i) => i.preferred_time).sort((a, b) => timeToMin(a.preferred_time!) - timeToMin(b.preferred_time!));
  for (const it of timed) {
    const start = next(timeToMin(it.preferred_time!), it.duration_min);
    const end = place(it, start);
    if (start !== null && end !== null) blocks.push({ start, end });
  }

  const untimed = items.filter((i) => !i.preferred_time)
    .sort((a, b) => (a.priority - b.priority) || (b.duration_min - a.duration_min));
  let cursor = workStart;
  for (const it of untimed) {
    const end = place(it, next(cursor, it.duration_min));
    if (end !== null) cursor = end;
  }

  for (const f of fixed) {
    slots.push({
      inbox_item_id: null, start_time: f.start_time, end_time: f.end_time, text: f.text, type: f.type || 'meeting',
      status: 'scheduled', origin: 'calendar', priority: 2, rollover_count: 0, overflow: false,
    });
  }
  return slots.sort((a, b) => timeToMin(a.start_time) - timeToMin(b.start_time));
}

/**
 * The next open gap today, after afterMin, among the day's other slots and lunch.
 * Used to place a new item into an existing day, and for a same-day retry (no answer).
 */
export function findSameDaySlot(day: WorkDay, otherSlots: Array<{ start_time: string; end_time: string }>, afterMin: number, durationMin: number) {
  const blocks = [lunchBlock(day), ...otherSlots.map((s) => ({ start: timeToMin(s.start_time), end: timeToMin(s.end_time) }))];
  const start = findFreeSlot(blocks, timeToMin(day.work_end), afterMin, durationMin);
  if (start === null) return null;
  return { start_time: minToTime(start), end_time: minToTime(start + durationMin) };
}

export function slotMinutes(s: { start_time: string; end_time: string }) {
  return Math.max(5, timeToMin(s.end_time) - timeToMin(s.start_time));
}

/**
 * Close a day: count what was done, and list what should roll back into the backlog.
 * Calendar slots are never counted or rolled over. No-answer / follow-up / meeting-set
 * already created their next step when marked, so they are not rolled over again.
 */
export function closeOutDay(slots: SlotLike[]) {
  const own = slots.filter((s) => s.origin !== 'calendar');
  const done = own.filter((s) => s.status === 'done');
  const resolved = own.filter((s) => RESOLVED.includes(s.status));
  const notDone = own.filter((s) => s.status !== 'done' && !RESOLVED.includes(s.status));
  return {
    plannedCount: own.length,
    doneCount: done.length,
    resolvedCount: resolved.length,
    notDoneCount: notDone.length,
    rolloverItems: notDone.map((s) => ({
      text: s.text,
      type: s.type,
      duration_min: slotMinutes(s),
      priority: 1,
      source: 'rollover' as const,
      comment: s.comment ?? null,
      rollover_count: (s.rollover_count || 0) + 1,
      /** The backlog item it came from, so the contact it is about carries over. */
      inbox_item_id: s.inbox_item_id ?? null,
    })),
  };
}

/** "HH:MM" and "YYYY-MM-DD" for right now in an IANA time zone. */
export function tzNow(timeZone: string, now = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  });
  const p = Object.fromEntries(fmt.formatToParts(now).map((x) => [x.type, x.value]));
  const hour = p.hour === '24' ? '00' : p.hour;
  return { dateStr: `${p.year}-${p.month}-${p.day}`, hm: `${hour}:${p.minute}` };
}

export function addDays(dateStr: string, n: number) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Is this minute-of-day inside quiet hours (which may wrap past midnight)? */
export function inQuietHours(nowMin: number, quietStart: string, quietEnd: string) {
  const s = timeToMin(quietStart), e = timeToMin(quietEnd);
  return s < e ? nowMin >= s && nowMin < e : nowMin >= s || nowMin < e;
}

/** "14:05" -> "2:05 PM" */
export function time12(hhmm: string) {
  const [h, m] = hhmm.split(':').map(Number);
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}
