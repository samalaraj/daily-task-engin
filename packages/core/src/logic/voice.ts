// The built-in reader: turns what you say into actions, with no network and no AI.
//
// Same idea as SamalaCare's built-in reader: it always works, on Android, iPhone and in the
// browser, and gives the same answer every time. When the on-device AI is downloaded, its
// answer is checked against the reader's (logic/interpret.ts), and the reader is the fallback.
// Everything it understood is shown for a check before anything is saved.
//
//   "Call the bank tomorrow at 10 and meeting with Ravi on Friday from 3 to 4 pm"
//     -> two "add" actions (a task and a meeting) with dates and times
//   "I finished the gym" / "mark call the bank as done"
//     -> a "done" action matched against today's plan
//   "What's on tomorrow?" / "What's next?"
//     -> an "ask" action that Talk answers out loud

import type { ItemType } from './engine';

export interface AddAction {
  kind: 'add';
  type: ItemType;
  text: string;
  /** "YYYY-MM-DD", or null for the backlog. */
  date: string | null;
  /** "HH:MM" */
  from: string | null;
  to: string | null;
  duration_min: number;
  priority: 1 | 2 | 3;
  recurring: boolean;
  said: string;
}

export interface DoneAction {
  kind: 'done';
  slotId: string | null;
  slotText: string | null;
  text: string;
  said: string;
}

export interface AskAction {
  kind: 'ask';
  what: 'day' | 'next';
  date: string;
  said: string;
  answer?: string;
}

export type VoiceAction = AddAction | DoneAction | AskAction;

/** The parts of a plan slot the reader needs. */
export interface SlotLike {
  id: string;
  text: string;
  start_time: string;
  end_time: string;
  status: string;
  origin?: string;
}

export interface ReaderContext {
  now: Date;
  slots: SlotLike[];
}

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const DAY_RE = '(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day|nesday|sday|urday)?';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const NUM_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const NUM_WORD_RE = Object.keys(NUM_WORDS).filter((w) => w.length > 2).join('|');

// ---------- small helpers ----------

const pad = (n: number) => String(n).padStart(2, '0');
export function localDateStr(d: Date) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function addDaysTo(d: Date, n: number) { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() + n); return x; }
function hm(min: number) { const m = ((min % 1440) + 1440) % 1440; return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`; }
export function minOf(t: string | null | undefined) { if (!t) return 0; const [h, m] = t.split(':').map(Number); return h * 60 + (m || 0); }
function num(w: string): number | undefined { return /^\d+$/.test(w) ? Number(w) : NUM_WORDS[w]; }

export function show12(t: string | null | undefined) {
  if (!t) return '';
  const [hh, m] = t.split(':').map(Number);
  const ap = hh >= 12 ? 'PM' : 'AM';
  return `${hh % 12 || 12}:${pad(m)} ${ap}`;
}

/** "Today", "Tomorrow", "Fri, Dec 12": for showing and saying back. */
export function showDate(dateStr: string | null, now = new Date()) {
  if (!dateStr) return '';
  if (dateStr === localDateStr(now)) return 'Today';
  if (dateStr === localDateStr(addDaysTo(now, 1))) return 'Tomorrow';
  return new Date(dateStr + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

export function showWhen(a: Pick<AddAction, 'date' | 'from' | 'to'>, now = new Date()) {
  const parts: string[] = [];
  if (a.date) parts.push(showDate(a.date, now));
  if (a.from) parts.push(a.to ? `${show12(a.from)} – ${show12(a.to)}` : show12(a.from));
  return parts.join(', ') || 'No day yet (goes to your backlog)';
}

interface State { text: string }

/** Removes the matched part from the working text, so what is left becomes the item's name. */
function take(state: State, re: RegExp, fn: (m: RegExpExecArray) => boolean | void): boolean {
  const m = re.exec(state.text);
  if (!m) return false;
  if (fn(m) === false) return false;
  state.text = (state.text.slice(0, m.index) + ' ' + state.text.slice(m.index + m[0].length)).replace(/\s+/g, ' ');
  return true;
}

// ---------- normalising what speech-to-text gives us ----------

function normalise(text: string) {
  return ' ' + String(text || '')
    .replace(/[’‘]/g, "'")
    .replace(/\b([ap])\.\s?m\b\.?/gi, '$1m')
    .replace(/(\d)\s*\.\s*(\d{2})\b/g, '$1:$2') // 10.30 -> 10:30
    .replace(/\b(\d{1,2})(\d{2})\s*(am|pm)\b/gi, '$1:$2 $3') // 1030am -> 10:30 am
    .replace(/(\d)(am|pm)\b/gi, '$1 $2')
    .replace(/\bo'?\s?clock\b/gi, '')
    .replace(/\b(?:at\s+)?(noon|midday)\b/gi, 'at 12:00 pm')
    .replace(/\bmidnight\b/gi, 'at 11:59 pm')
    .replace(/\s+/g, ' ')
    .trim() + ' ';
}

// ---------- splitting one sentence into separate things ----------

const ACTION_START = new RegExp("^(?:(?:also|then|and)\\s+)?(?:(?:i\\s+(?:need|have|want|must|should)\\s+to|i\\s+have\\s+got\\s+to|i'?ve\\s+got\\s+to|remind\\s+me\\s+to|don'?t\\s+forget\\s+to|please|add|schedule|create|put|set\\s+up)\\s+)?" +
  "(call|phone|ring|email|e-mail|mail|send|text|message|whatsapp|pay|buy|get|meet|meeting|book|finish|complete|review|submit|prepare|write|draft|visit|pick\\s+up|drop|follow[- ]?up|go|check|attend|fix|clean|cook|read|study|update|renew|collect|order|talk|discuss|ask|confirm|share|sign|file|transfer|deposit|walk|gym|workout|exercise|mark|remind|lunch|dinner|breakfast|coffee|appointment|interview|demo|catch\\s+up|sync|a\\s+meeting|the\\s+meeting|a\\s+call|i\\s+finished|i\\s+completed|i\\s+did|done\\s+with|what|what's|whats)\\b", 'i');

export function splitClauses(text: string) {
  const hard = normalise(text)
    .split(/[.;!?\n]+\s|\s+(?:and then|after that|and also)\s+|\s+then\s+(?=[a-z])/i)
    .map((s) => s.trim()).filter(Boolean);
  const out: string[] = [];
  for (const piece of hard) {
    // "X, Y" and "X and Y" are two things only when Y starts like a new thing to do.
    const bits = piece.split(/\s*,\s*|\s+and\s+/i);
    const seps = piece.match(/\s*,\s*|\s+and\s+/gi) ?? [];
    let cur = bits[0];
    for (let i = 1; i < bits.length; i++) {
      if (ACTION_START.test(bits[i]) && cur.trim()) { out.push(cur.trim()); cur = bits[i]; }
      else cur += seps[i - 1] + bits[i];
    }
    if (cur.trim()) out.push(cur.trim());
  }
  return out;
}

// ---------- dates ----------

type PartOfDay = 'morning' | 'afternoon' | 'evening' | 'night' | null;

function monthDay(today: Date, month: number, day: number) {
  if (month < 0 || day < 1 || day > 31) return null;
  let d = new Date(today.getFullYear(), month, day);
  if (d.getMonth() !== month) return null;
  if (d < today) d = new Date(today.getFullYear() + 1, month, day);
  return localDateStr(d);
}

function findDate(state: State, now: Date): { date: string | null; partOfDay: PartOfDay } {
  let date: string | null = null;
  let part: string | null = null;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const set = (d: Date) => { date = localDateStr(d); };

  take(state, /\b(?:on\s+)?(?:the\s+)?day after tomorrow\b/i, () => set(addDaysTo(today, 2))) ||
  take(state, /\btomorrow(?:\s+(morning|afternoon|evening|night))?\b/i, (m) => { set(addDaysTo(today, 1)); part = m[1] ?? null; }) ||
  take(state, /\btonight\b/i, () => { set(today); part = 'night'; }) ||
  take(state, /\bthis\s+(morning|afternoon|evening)\b/i, (m) => { set(today); part = m[1]; }) ||
  take(state, /\btoday\b/i, () => set(today)) ||
  take(state, new RegExp(`\\bin\\s+(\\d+|${NUM_WORD_RE}|a|an)\\s+(day|days|week|weeks)\\b`, 'i'), (m) => {
    const n = num(m[1].toLowerCase());
    if (!n) return false;
    set(addDaysTo(today, /week/i.test(m[2]) ? n * 7 : n));
  }) ||
  take(state, /\b(?:on\s+)?(?:the\s+)?(?:next|coming)\s+week(?:end)?\b|\b(?:this\s+)?weekend\b/i, (m) => {
    if (/weekend/i.test(m[0])) { const s = (6 - today.getDay() + 7) % 7; set(addDaysTo(today, s === 0 && /next/i.test(m[0]) ? 7 : s)); }
    else set(addDaysTo(today, 7));
  }) ||
  take(state, new RegExp(`\\b(?:on\\s+)?(?:(this|next|coming)\\s+)?${DAY_RE}\\b(?:\\s+(morning|afternoon|evening|night))?`, 'i'), (m) => {
    const target = DAYS.findIndex((d) => d.startsWith(m[2].toLowerCase().slice(0, 3)));
    if (target < 0) return false;
    let ahead = (target - today.getDay() + 7) % 7;
    if (ahead === 0 && (m[1] ?? '').toLowerCase() !== 'this') ahead = 7;
    set(addDaysTo(today, ahead));
    part = m[3] ?? null;
  }) ||
  take(state, new RegExp(`\\b(?:on\\s+)?(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+of)?\\s+${MONTH_RE}\\b`, 'i'), (m) => {
    date = monthDay(today, MONTHS.indexOf(m[2].toLowerCase().slice(0, 3)), Number(m[1]));
    if (!date) return false;
  }) ||
  take(state, new RegExp(`\\b(?:on\\s+)?${MONTH_RE}\\s+(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\b`, 'i'), (m) => {
    date = monthDay(today, MONTHS.indexOf(m[1].toLowerCase().slice(0, 3)), Number(m[2]));
    if (!date) return false;
  }) ||
  take(state, /\bon\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b/i, (m) => {
    const day = Number(m[1]);
    if (day < 1 || day > 31) return false;
    let d = new Date(today.getFullYear(), today.getMonth(), day);
    if (d < today) d = new Date(today.getFullYear(), today.getMonth() + 1, day);
    set(d);
  });

  if (!part) take(state, /\b(?:in the\s+)?(morning|afternoon|evening)\b/i, (m) => { part = m[1]; });
  if (!part) take(state, /\bat night\b/i, () => { part = 'night'; });
  return { date, partOfDay: (part ? (part as string).toLowerCase() : null) as PartOfDay };
}

// ---------- times ----------

const T = `(\\d{1,2}|${NUM_WORD_RE})(?::(\\d{2}))?\\s*(am|pm)?`;

function toMinutes(hRaw: string, mRaw: string | number | undefined, apRaw: string | undefined, partOfDay: PartOfDay): number | null {
  let h = num(String(hRaw).toLowerCase());
  const m = mRaw ? Number(mRaw) : 0;
  if (h === undefined || h > 23 || m > 59) return null;
  if (apRaw) {
    const ap = apRaw.toLowerCase();
    if (h > 12) return null;
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
  } else if (h <= 12) {
    const pm = partOfDay === 'afternoon' || partOfDay === 'evening' || partOfDay === 'night';
    if (pm && h < 12) h += 12;
    else if (!partOfDay && h >= 1 && h <= 6) h += 12; // "at 3" means 3 PM in a working day
  }
  return h * 60 + m;
}

function findTime(state: State, partOfDay: PartOfDay) {
  let from: number | null = null;
  let to: number | null = null;
  let dur: number | null = null;

  take(state, /\bfor\s+(?:(\d+(?:\.\d+)?|an?|one|two|three|four|half an?)\s*(hours?|hrs?|minutes?|mins?)(\s+and\s+a\s+half)?)\b/i, (m) => {
    let n = /half/i.test(m[1]) ? 0.5 : (Number(m[1]) || num(m[1].toLowerCase()) || 0);
    if (!n) return false;
    if (m[3]) n += 0.5;
    dur = Math.round(/^h/i.test(m[2]) ? n * 60 : n);
  });

  take(state, /\bhalf past\s+(\d{1,2}|\w+)\s*(am|pm)?/i, (m) => { from = toMinutes(m[1], 30, m[2], partOfDay); if (from === null) return false; }) ||
  take(state, /\bquarter\s+(past|to)\s+(\d{1,2}|\w+)\s*(am|pm)?/i, (m) => {
    const base = toMinutes(m[2], 0, m[3], partOfDay);
    if (base === null) return false;
    from = base + (m[1].toLowerCase() === 'past' ? 15 : -15);
  }) ||
  take(state, new RegExp(`\\b(from|between)?\\s*(?:at\\s+)?${T}\\s*(?:-|–|to|till|until|and)\\s*${T}(?=\\W|$)`, 'i'), (m) => {
    const lead = m[1];
    const [h1, m1, ap1, h2, m2, ap2] = m.slice(2);
    // "2 to 3 people" is not a time: it needs from/between, am/pm, or a clock time.
    if (!lead && !ap1 && !ap2 && !m1 && !m2) return false;
    if (/and/i.test(m[0]) && !/between/i.test(lead ?? '')) return false;
    let a = toMinutes(h1, m1, ap1 || ap2, partOfDay);
    const b = toMinutes(h2, m2, ap2 || ap1, partOfDay);
    if (a === null || b === null) return false;
    if (!ap1 && ap2 && a > b) a -= 12 * 60; // "11 to 1 pm"
    from = a;
    to = b > a ? b : null;
  }) ||
  take(state, new RegExp(`\\b(?:at|by|around|about|@)\\s+${T}(?=\\W|$)`, 'i'), (m) => { from = toMinutes(m[1], m[2], m[3], partOfDay); if (from === null) return false; }) ||
  take(state, /\b(\d{1,2})(?::(\d{2}))\s*(am|pm)?(?=\W|$)|\b(\d{1,2})\s*(am|pm)(?=\W|$)/i, (m) => {
    from = m[1] ? toMinutes(m[1], m[2], m[3], partOfDay) : toMinutes(m[4], 0, m[5], partOfDay);
    if (from === null) return false;
  });

  if (from === null && partOfDay) from = { morning: 9 * 60, afternoon: 14 * 60, evening: 18 * 60, night: 20 * 60 }[partOfDay];
  if (from !== null && to === null && dur) to = (from as number) + (dur as number);
  return {
    from: from === null ? null : hm(from),
    to: to === null ? null : hm(Math.min(to, 23 * 60 + 59)),
    dur: dur as number | null,
  };
}

// ---------- what kind of thing ----------

const MEETING = /\b(meeting|meet|meets|catch[- ]?up|sync|appointment|interview|demo|call with|conference|review with|(?:lunch|dinner|coffee|breakfast) with)\b/i;
const FOLLOWUP = /\b(follow[- ]?up|follow up with|check back|get back to|chase)\b/i;
const STOP = new Set('the a an my to with for of and i on at in is was it this that task meeting call up done finished completed mark as have just did please'.split(' '));

export function cleanText(t: string) {
  let s = ' ' + t + ' ';
  const lead = [
    /^\s*(?:(?:ok(?:ay)?|hey|hi|so|um+|uh+|please|now|also|and|then|can you|could you|i want you to)[,\s]+)+/i,
    /^\s*(?:i\s+(?:need|have|want|must|should)\s+to|i\s+have\s+got\s+to|i'?ve\s+got\s+to|i'?ll|i\s+will|i'?m\s+going\s+to|remind\s+me\s+to|remind\s+me\s+about|don'?t\s+forget\s+to|don'?t\s+let\s+me\s+forget\s+to)\s+/i,
    /^\s*(?:add|create|put|schedule|set\s+up|make|book|note|plan)\s+(?=a |an |new |task|meeting|reminder|follow|item|todo|to-do)/i,
    /^\s*(?:a\s+|an\s+)?(?:new\s+)?(?:task|reminder|todo|to-do|item|note)\s*(?:to|for|called|about|:)?\s+/i,
    /^\s*(?:a|an|the)\s+(?=meeting|follow|call|catch)/i,
  ];
  for (const re of lead) s = s.replace(re, ' ');
  s = s.replace(/\b(?:(?:it'?s|it is|this is)\s+)?(?:(?:very|really|quite)\s+)?(?:urgent(?:ly)?|important|high priority|top priority|asap|as soon as possible|low priority|no rush|whenever (?:i can|possible)|if (?:i have|there'?s) time|every ?day|daily|each day|every (?:morning|evening|night|weekday))\b/gi, ' ');
  s = s.replace(/\s+,/g, ',').replace(/,(\s*,)+/g, ',').replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 3; i++) {
    s = s.replace(/^(?:on|at|by|for|from|in|this|next|the|around|about|between|to|and|,)\s+/i, '')
      .replace(/[\s,]+(?:on|at|by|for|from|in|this|next|the|around|about|between|to|and|till|until|starting|is|please)$/i, '')
      .replace(/[\s,.:;-]+$/, '').replace(/^[\s,.:;-]+/, '');
  }
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

function tokens(s: string) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
    .filter((w) => w && !STOP.has(w)).map((w) => w.replace(/(ing|ed|es|s)$/, '') || w);
}

/** Best match for "I finished X" among today's plan (never a calendar block). */
export function matchSlot(what: string, slots: SlotLike[]) {
  const q = tokens(what);
  if (!q.length || !slots?.length) return null;
  let best: SlotLike | null = null;
  let bestScore = 0;
  for (const s of slots) {
    if (s.origin === 'calendar') continue;
    const st = tokens(s.text);
    const hit = q.filter((w) => st.some((x) => x === w || (w.length >= 4 && x.length >= 4 && (x.startsWith(w) || w.startsWith(x))))).length;
    let score = hit / q.length;
    if (s.status === 'scheduled') score += 0.01; // prefer the open one
    if (score > bestScore) { bestScore = score; best = s; }
  }
  return bestScore >= 0.5 ? best : null;
}

// ---------- one clause -> one action ----------

const ASK = /^(?:what(?:'s| is| are| do i have)?|whats|read(?: out| me)?|tell me|show(?: me)?|how(?:'s| is| does) my|anything|do i have|am i free|is there anything|any(?:thing)? (?:on|for))\b/i;
const DONE_PATTERNS = [
  /^(?:please\s+)?mark\s+(.+?)\s+(?:as\s+)?(?:done|complete|completed|finished)$/i,
  /^(?:i\s+(?:have\s+|'ve\s+|just\s+|already\s+)*|i'?ve\s+(?:just\s+)?)?(?:finished|completed|did|done with|done)\s+(?:with\s+)?(.+)$/i,
  /^(.+?)\s+(?:is|are|was|were)\s+(?:all\s+)?(?:done|finished|completed|over)$/i,
];

export function parseClause(clause: string, ctx: ReaderContext): VoiceAction | null {
  const now = ctx.now;
  const c = clause.trim().replace(/^(?:ok(?:ay)?|hey|so|and|also|please)[,\s]+/i, '');

  if (ASK.test(c) || /\?\s*$/.test(c)) {
    const { date } = findDate({ text: ' ' + c + ' ' }, now);
    return { kind: 'ask', what: /\bnext\b/i.test(c) ? 'next' : 'day', date: date ?? localDateStr(now), said: clause };
  }

  for (const re of DONE_PATTERNS) {
    const m = re.exec(c.replace(/[.!]+$/, ''));
    if (m && m[1] && m[1].trim().split(/\s+/).length <= 10) {
      const slot = matchSlot(m[1], ctx.slots);
      return { kind: 'done', slotId: slot?.id ?? null, slotText: slot?.text ?? null, text: cleanText(m[1]), said: clause };
    }
  }

  const state = { text: ' ' + c + ' ' };
  const { date: saidDate, partOfDay } = findDate(state, now);
  const { from, to, dur } = findTime(state, partOfDay);
  let date = saidDate;
  let priority: 1 | 2 | 3 = 2;
  if (/\b(urgent(ly)?|important|high priority|top priority|asap|as soon as possible)\b/i.test(c)) priority = 1;
  else if (/\b(low priority|no rush|whenever (i can|possible)|if (i have|there'?s) time)\b/i.test(c)) priority = 3;
  const recurring = /\b(every ?day|daily|each day|every (morning|evening|night|weekday))\b/i.test(c);

  const nowMin = now.getHours() * 60 + now.getMinutes();
  if (!date && from) date = minOf(from) > nowMin ? localDateStr(now) : localDateStr(addDaysTo(now, 1));
  if (!date && recurring) date = localDateStr(now);
  const type: ItemType = FOLLOWUP.test(c) ? 'followup' : MEETING.test(c) ? 'meeting' : 'task';
  const text = cleanText(state.text) || (type === 'meeting' ? 'Meeting' : type === 'followup' ? 'Follow-up' : '');
  if (!text) return null;
  const duration_min = from && to ? Math.max(5, minOf(to) - minOf(from)) : (dur || 30);
  return { kind: 'add', type, text, date, from, to, duration_min, priority, recurring, said: clause };
}

/** The built-in reader: what was said -> actions to show for review. */
export function parseTalk(text: string, ctx: Partial<ReaderContext> = {}): VoiceAction[] {
  const full: ReaderContext = { now: ctx.now ?? new Date(), slots: ctx.slots ?? [] };
  return splitClauses(text).map((c) => parseClause(c, full)).filter((a): a is VoiceAction => a !== null);
}

/** What would stop an "add" from saving as said. */
export function problemWith(a: VoiceAction, now = new Date()): string | null {
  if (a.kind !== 'add') return null;
  if (!a.text.trim()) return 'Say or type what it is.';
  const today = localDateStr(now);
  if (a.date && a.date < today) return 'That date has already passed.';
  if (a.date === today && a.from && minOf(a.from) <= now.getHours() * 60 + now.getMinutes()) return 'That time has already passed today. Pick a later time.';
  if (a.from && a.to && minOf(a.to) <= minOf(a.from)) return 'The end time is before the start time.';
  return null;
}

/** What to say back for "what's on today?" or "what's next?". */
export function describePlan(slots: SlotLike[], ask: Pick<AskAction, 'what' | 'date'>, now = new Date()) {
  const day = showDate(ask.date, now).toLowerCase();
  const open = (slots ?? []).filter((s) => s.status === 'scheduled' || s.origin === 'calendar');
  if (ask.what === 'next') {
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const next = open.find((s) => minOf(s.end_time || s.start_time) > nowMin);
    return next ? `Next is ${next.text} at ${show12(next.start_time)}.` : 'Nothing else is planned for today.';
  }
  if (!slots?.length) return `Nothing is planned for ${day} yet.`;
  const doneN = slots.filter((s) => s.status === 'done').length;
  const list = open.slice(0, 6).map((s) => `${s.text} at ${show12(s.start_time)}`);
  let out = `You have ${open.length} ${open.length === 1 ? 'thing' : 'things'} ${day === 'today' || day === 'tomorrow' ? day : 'on ' + showDate(ask.date, now)}`;
  out += list.length ? `: ${list.join(', ')}${open.length > 6 ? `, and ${open.length - 6} more` : ''}.` : '.';
  if (doneN) out += ` ${doneN} already done.`;
  return out;
}
