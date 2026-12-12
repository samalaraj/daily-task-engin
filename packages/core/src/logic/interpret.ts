// Routing for Talk, the same way SamalaCare does it:
//   1. The Light AI on the device (Gemma 3 1B), when it is downloaded and switched on.
//   2. Otherwise, or if the AI is slow, unsure or drifts from what was clearly said: the
//      built-in reader (logic/voice.ts), which always works and gives the same answer every time.
// Either way, nothing leaves the device, and every action is shown for a check before saving.

import type { OnDeviceAi } from '../services';
import type { ItemType } from './engine';
import { localDateStr, minOf, parseTalk, type ReaderContext, type VoiceAction } from './voice';

export interface Interpretation { actions: VoiceAction[]; by: 'ai' | 'reader'; ms: number }

const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const pad = (n: number) => String(n).padStart(2, '0');

export function buildPrompt(text: string, ctx: ReaderContext) {
  const now = ctx.now;
  const slots = ctx.slots.filter((s) => s.origin !== 'calendar')
    .map((s) => `${s.id}|${s.start_time}|${s.text}|${s.status}`).join('\n') || '(nothing planned)';
  return `You turn what a person says to their day planner into actions, as JSON.
Today is ${WEEKDAY[now.getDay()]} ${localDateStr(now)}. The time now is ${pad(now.getHours())}:${pad(now.getMinutes())} (24h).
Today's plan (id|time|text|status):
${slots}

Actions:
- {"kind":"add","type":"task"|"meeting"|"followup","text":"2 to 8 words","date":"YYYY-MM-DD" or null,"from":"HH:MM" or null,"to":"HH:MM" or null,"priority":1|2|3,"recurring":true|false}
  priority 1 = urgent or important, 3 = low priority or no rush, else 2. recurring = every day.
  date null when no day or time was said. A time without a day is today if still ahead, else tomorrow.
  "at 3" with no am/pm means 15:00. type "meeting" for meetings, appointments, lunch with someone; "followup" for follow ups.
- {"kind":"done","slot_id":"<id from today's plan>"} when they say they finished something in today's plan.
- {"kind":"ask","what":"day"|"next","date":"YYYY-MM-DD"} for questions like "what's on tomorrow?" or "what's next?".
- {"kind":"contact","name":"...","phone":"digits or empty","company":"...","email":"...","notes":"..."} when they add a person they met (a contact). Spoken digits become digits; "at" and "dot" in an email become "@" and ".".

Rules: one action for each separate thing. Use the exact times and days they said. Never invent anything. The text is a short name, without the date, time or priority words.

Example. Today is Friday 2026-12-11, 11:30. They said: "call the bank tomorrow at 10 and lunch with Priya on Monday at 1, it's urgent"
JSON: [{"kind":"add","type":"task","text":"Call the bank","date":"2026-12-12","from":"10:00","to":null,"priority":2,"recurring":false},{"kind":"add","type":"meeting","text":"Lunch with Priya","date":"2026-12-14","from":"13:00","to":null,"priority":1,"recurring":false}]

They said: "${text.replace(/"/g, "'")}"
JSON:`;
}

const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(new Date(s + 'T00:00:00').getTime());
const toTime = (s: unknown): string | null => {
  if (typeof s !== 'string') return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return `${pad(Number(m[1]))}:${m[2]}`;
};

/** Reads the model's reply. Null if it isn't the shape we asked for. */
export function parseAiReply(reply: string, said: string, ctx: ReaderContext): VoiceAction[] | null {
  const start = reply.indexOf('[');
  const end = reply.lastIndexOf(']');
  if (start < 0 || end <= start) return null;
  let raw: Array<Record<string, unknown>>;
  try { raw = JSON.parse(reply.slice(start, end + 1)); } catch { return null; }
  if (!Array.isArray(raw)) return null;
  const today = localDateStr(ctx.now);
  const out: VoiceAction[] = [];
  for (const x of raw) {
    if (!x || typeof x !== 'object') continue;
    if (x.kind === 'ask') {
      out.push({ kind: 'ask', what: x.what === 'next' ? 'next' : 'day', date: isDate(x.date) ? x.date : today, said });
    } else if (x.kind === 'done') {
      const slot = ctx.slots.find((s) => String(s.id) === String(x.slot_id) && s.origin !== 'calendar');
      if (!slot) return null; // an id that isn't in the plan: don't trust this answer
      out.push({ kind: 'done', slotId: slot.id, slotText: slot.text, text: slot.text, said });
    } else if (x.kind === 'contact') {
      const name = String(x.name ?? '').trim().slice(0, 80);
      if (!name) continue;
      const d = String(x.phone ?? '').replace(/\D/g, '');
      const phone = d.length === 10 ? `+91 ${d.slice(0, 5)} ${d.slice(5)}` : d.length === 12 && d.startsWith('91') ? `+91 ${d.slice(2, 7)} ${d.slice(7)}` : d.length >= 8 ? `+${d}` : null;
      const email = String(x.email ?? '').trim().toLowerCase().replace(/\s+/g, '');
      out.push({ kind: 'contact', name, phone, company: String(x.company ?? '').trim(), email: /^[^@]+@[^@]+\.[^@]+$/.test(email) ? email : '', notes: String(x.notes ?? '').trim(), said });
    } else if (x.kind === 'add') {
      const text = String(x.text ?? '').trim().slice(0, 80);
      if (!text) continue;
      const type: ItemType = x.type === 'meeting' || x.type === 'followup' ? x.type : 'task';
      const from = toTime(x.from);
      const to = from ? toTime(x.to) : null;
      const date = isDate(x.date) ? x.date : null;
      const p = Number(x.priority);
      out.push({
        kind: 'add', type, text: text.charAt(0).toUpperCase() + text.slice(1), date, from,
        to: to && minOf(to) > minOf(from) ? to : null,
        duration_min: from && to && minOf(to) > minOf(from) ? minOf(to) - minOf(from) : 30,
        priority: p === 1 || p === 3 ? p : 2,
        recurring: x.recurring === true,
        said,
      });
    }
  }
  return out.length ? out : null;
}

/**
 * the Light AI must agree with the reader on what was clearly said: every time and day the
 * reader found, every item it matched as done, and no day in the past. Otherwise the reader wins.
 */
export function aiAgreesWithReader(ai: VoiceAction[], reader: VoiceAction[], now: Date) {
  const today = localDateStr(now);
  if (ai.some((a) => (a.kind === 'add' && a.date !== null && a.date < today))) return false;
  for (const r of reader) {
    if (r.kind === 'add' && r.from) {
      const ok = ai.some((a) => a.kind === 'add' && a.from !== null && Math.abs(minOf(a.from) - minOf(r.from)) <= 5 && a.date === r.date);
      if (!ok) return false;
    } else if (r.kind === 'add' && r.date) {
      if (!ai.some((a) => a.kind === 'add' && a.date === r.date)) return false;
    } else if (r.kind === 'done' && r.slotId) {
      if (!ai.some((a) => a.kind === 'done' && a.slotId === r.slotId)) return false;
    } else if (r.kind === 'contact') {
      const digits = (p: string | null) => (p ?? '').replace(/\D/g, '').slice(-10);
      const ok = ai.some((a) => a.kind === 'contact' && (!r.phone || digits(a.phone) === digits(r.phone)) && (!r.email || a.email === r.email));
      if (!ok) return false;
    } else if (r.kind === 'ask') {
      if (!ai.some((a) => a.kind === 'ask' && a.date === r.date)) return false;
    }
  }
  return true;
}

/** How long the Light AI took for each answer since the app started (shown in Settings). */
export const aiTimings: number[] = [];

export async function interpretTalk(text: string, ctx: ReaderContext, ai?: OnDeviceAi | null, timeoutMs = 15000): Promise<Interpretation> {
  const t0 = Date.now();
  const reader = parseTalk(text, ctx);
  if (ai) {
    try {
      if ((await ai.status()) === 'ready') {
        const g0 = Date.now();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const reply = await Promise.race([
          ai.generate(buildPrompt(text, ctx)),
          new Promise<string>((_, rej) => { timer = setTimeout(() => rej(new Error('slow')), timeoutMs); }),
        ]).finally(() => clearTimeout(timer));
        aiTimings.push(Date.now() - g0);
        const actions = parseAiReply(reply, text, ctx);
        if (actions && aiAgreesWithReader(actions, reader, ctx.now)) return { actions, by: 'ai', ms: Date.now() - t0 };
      }
    } catch {
      /* fall through to the reader */
    }
  }
  return { actions: reader, by: 'reader', ms: Date.now() - t0 };
}

