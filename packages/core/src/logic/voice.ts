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
//   "Add contact Ravi Kumar from Infosys, phone 98765 43210, email ravi at infosys dot com"
//     -> a "contact" action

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

export interface ContactAction {
  kind: 'contact';
  name: string;
  /** "+91 98765 43210", or null. */
  phone: string | null;
  company: string;
  email: string;
  notes: string;
  said: string;
}

export type VoiceAction = AddAction | DoneAction | AskAction | ContactAction;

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

const CONTACT_START = /^(?:(?:ok(?:ay)?|so|please|also|and)[,\s]+)*(?:(?:add|save|create|new|make)\s+(?:a\s+)?(?:new\s+)?contact\b|contact\s*:|i\s+(?:just\s+)?met\s+.*\b(?:phone|mobile|number|email|e-mail|works?\s+(?:at|for)|from)\b)/i;

export function splitClauses(text: string) {
  const hard = normalise(text)
    .split(/[.;!?\n]+\s|\s+(?:and then|after that|and also)\s+|\s+then\s+(?=[a-z])/i)
    .map((s) => s.trim()).filter(Boolean);
  const out: string[] = [];
  for (const piece of hard) {
    // A contact is one sentence ("Ravi from Infosys, phone ..., email ..."): never split it.
    if (CONTACT_START.test(piece)) {
      // ...but "and call him tomorrow at 10" after it is a task of its own.
      out.push(...piece.split(/\s+and\s+(?=(?:call|ring|meet|follow[- ]?up|remind\s+me|schedule|visit|send)\b)/i).map((x) => x.trim()).filter(Boolean));
      continue;
    }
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

// ---------- contacts ----------

const DIGIT_WORDS: Record<string, string> = { zero: '0', oh: '0', o: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9' };

/** "nine eight seven six five" -> "98765"; "double nine" -> "99". Leaves everything else alone. */
function spokenDigits(s: string) {
  return s
    .replace(/\b(double|triple)\s+(zero|oh|one|two|three|four|five|six|seven|eight|nine|\d)\b/gi, (_m, k: string, d: string) => {
      const digit = /\d/.test(d) ? d : DIGIT_WORDS[d.toLowerCase()];
      return digit.repeat(k.toLowerCase() === 'double' ? 2 : 3);
    })
    .replace(/\b(zero|oh|one|two|three|four|five|six|seven|eight|nine)\b(?=(?:[\s-]+(?:zero|oh|one|two|three|four|five|six|seven|eight|nine|\d))+)/gi, (w) => DIGIT_WORDS[w.toLowerCase()])
    .replace(/(\d)[\s-]+(?=(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)\b)/gi, '$1 ')
    .replace(/\b(zero|oh|one|two|three|four|five|six|seven|eight|nine)\b/gi, (w, _x, i: number, all: string) => (/\d\s*$/.test(all.slice(0, i)) ? DIGIT_WORDS[w.toLowerCase()] : w));
}

/** Pulls a contact out of what was said. Every field is shown for a check before saving. */
/** "Ravi dot k at gmail dot com" → "ravi.k@gmail.com". Text that already looks like an email is just tidied. */
export function spokenEmail(said: string) {
  return said.trim().toLowerCase()
    .replace(/\s*\b(?:at the rate|at)\b\s*/g, '@').replace(/\s*\bdot\b\s*/g, '.')
    .replace(/\s*\bunderscore\b\s*/g, '_').replace(/\s*\b(?:dash|hyphen)\b\s*/g, '-').replace(/\s+/g, '');
}

export function parseContact(clause: string): ContactAction | null {
  let s = ' ' + clause.replace(/^(?:(?:ok(?:ay)?|so|please|also|and)[,\s]+)*/i, '') + ' ';
  s = s.replace(/^\s*(?:(?:add|save|create|new|make)\s+(?:a\s+)?(?:new\s+)?contact|contact\s*:)\s*(?:for|called|named|:)?\s*/i, ' ');
  s = s.replace(/^\s*i\s+(?:just\s+)?met\s+/i, ' ');
  s = s.replace(/^\s*(?:(?:his|her|their|the)\s+)?(?:full\s+)?name\s*(?:is|:)?\s+/i, ' ');
  const take2 = (re: RegExp): RegExpExecArray | null => {
    const m = re.exec(s);
    if (m) s = s.slice(0, m.index) + ' , ' + s.slice(m.index + m[0].length);
    return m;
  };

  let email = '';
  const em = take2(/(?:,?\s*(?:and\s+)?(?:his|her|their)?\s*(?:e-?mail|mail)(?:\s+(?:id|address))?\s*(?:is|:)?\s*)?\b([a-z0-9._%+-]+(?:\s+(?:dot|underscore)\s+[a-z0-9]+)*)\s*(?:@|\bat\b)\s*([a-z0-9-]+(?:\s*(?:\.|\bdot\b)\s*[a-z0-9-]+)+)\b/i);
  if (em) email = `${em[1]}@${em[2]}`.replace(/\s*\bdot\b\s*/gi, '.').replace(/\s*\bunderscore\b\s*/gi, '_').replace(/\s+/g, '').toLowerCase();

  let phone: string | null = null;
  const digitsText = spokenDigits(s);
  const ph = /(?:,?\s*(?:and\s+)?(?:his|her|their)?\s*(?:phone|mobile|cell|number|contact|whatsapp)(?:\s+(?:number|no\.?))?\s*(?:is|:)?\s*)?(\+?\d[\d\s()-]{6,}\d)/i.exec(digitsText);
  if (ph) {
    const raw = ph[1];
    const d = raw.replace(/\D/g, '');
    if (d.length >= 8 && d.length <= 15) {
      if (raw.trim().startsWith('+')) phone = `+${d.slice(0, d.length - 10)} ${d.slice(-10, -5)} ${d.slice(-5)}`.replace(/^\+ /, '+');
      else if (d.length === 12 && d.startsWith('91')) phone = `+91 ${d.slice(2, 7)} ${d.slice(7)}`;
      else if (d.length === 10) phone = `+91 ${d.slice(0, 5)} ${d.slice(5)}`;
      else phone = `+91 ${d}`;
      s = digitsText.slice(0, ph.index) + ' , ' + digitsText.slice(ph.index + ph[0].length);
    }
  }

  let notes = '';
  const nt = take2(/(?:,?\s*(?:and\s+)?)\b((?:we\s+)?met\s+(?:at|in|during)\b.*|(?:he|she|they)\s+(?:is|are|was)\s+interested\s+in\b.*|interested\s+in\b.*|notes?\s*(?:is|are|:)?\s+.*)$/i);
  if (nt) notes = nt[1].replace(/^notes?\s*(?:is|are|:)?\s+/i, '').trim();

  let company = '';
  const co = take2(/(?:,?\s*)\b(?:from|works?\s+(?:at|for|in)|working\s+(?:at|for|in)|of\s+company|company\s*(?:is|:)?)\s+([^,]+?)(?=\s*,|\s+and\s+|\s*$)/i);
  if (co) company = co[1].trim();

  const tidy = (t: string) => t.replace(/\s+/g, ' ').replace(/^[\s,.;:-]+|[\s,.;:-]+$/g, '').trim();
  const parts = s.split(/\s*,\s*|\s+and\s+|\s+(?:who|he|she|they)\s+/i).map(tidy).filter(Boolean);
  let name = parts[0] ?? '';
  // "Ravi Kumar, Infosys, 98765 43210": the short part after the name is the company.
  if (!company && parts[1] && parts[1].split(' ').length <= 4 && !/\d/.test(parts[1])) company = parts[1];
  // Speech often comes with no commas at all: "Ravi Kumar Infosys". Two words are the name, the rest the company.
  else if (!company && parts.length === 1 && name.split(' ').length >= 3 && !/^(?:mr|mrs|ms|dr|shri|smt)\b/i.test(name)) {
    const w = name.split(' ');
    company = w.slice(2).join(' ');
    name = w.slice(0, 2).join(' ');
  }
  name = name.replace(/^(?:mr|mrs|ms|dr|shri|smt)\.?\s+/i, (t) => t.charAt(0).toUpperCase() + t.slice(1).toLowerCase())
    .split(' ').map((w) => (w.length > 1 && w === w.toLowerCase() ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join(' ');
  company = company.split(' ').map((w) => (w.length > 1 && w === w.toLowerCase() ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join(' ');
  if (notes) notes = notes.charAt(0).toUpperCase() + notes.slice(1);
  if (!name && !phone && !email) return null;
  return { kind: 'contact', name, phone, company: tidy(company), email, notes: tidy(notes), said: clause };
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

  if (CONTACT_START.test(c)) {
    const contact = parseContact(c);
    if (contact) return contact;
  }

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
  const out = splitClauses(text).map((c) => parseClause(c, full)).filter((a): a is VoiceAction => a !== null);
  // "Add contact Anil ... and call him tomorrow": "him" is Anil.
  let lastName = '';
  for (const a of out) {
    if (a.kind === 'contact') lastName = a.name.split(' ')[0];
    else if (a.kind === 'add' && lastName) a.text = a.text.replace(/\b(him|her|them)\b/i, lastName);
  }
  return out;
}

/** What would stop an "add" from saving as said. */
export function problemWith(a: VoiceAction, now = new Date()): string | null {
  if (a.kind === 'contact') {
    if (!a.name.trim()) return 'Say or type their name.';
    if (a.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.email)) return "That email doesn't look right.";
    return null;
  }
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

// ---------- one sentence fills a whole form ----------

/**
 * For the contact form: "Ravi Kumar from Infosys, 98765 43210, met at the Expo, and call him tomorrow
 * at 11" → the contact, plus the call to save with it (if one was said).
 */
export function contactFromSpeech(text: string, now = new Date()): { contact: ContactAction | null; task: AddAction | null } {
  const said = /^\s*(?:(?:add|save|create|new|make)\s+(?:a\s+)?(?:new\s+)?contact\b|contact\s*:|i\s+(?:just\s+)?met\b)/i.test(text) ? text : `Add contact ${text}`;
  const acts = parseTalk(said, { now });
  const contact = (acts.find((a) => a.kind === 'contact') as ContactAction | undefined) ?? null;
  const task = (acts.find((a) => a.kind === 'add') as AddAction | undefined) ?? null;
  return { contact: contact ? { ...contact, said: text } : null, task };
}

/** For the task / meeting / follow-up form: the first thing said, with its day, time and priority. */
export function itemFromSpeech(text: string, now = new Date()): AddAction | null {
  return (parseTalk(text, { now }).find((a) => a.kind === 'add') as AddAction | undefined) ?? null;
}
