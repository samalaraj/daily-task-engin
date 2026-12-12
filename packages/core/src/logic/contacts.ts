// Contacts helpers shared by every screen: phone numbers with a country code, vCards
// (save to the phone's own Contacts, so Google/iCloud sync takes them to WhatsApp), reading a
// scanned business card, and the "waiting N days" tag on the backlog.
// Brought back from the original web app (web/index.html).

import type { Contact, Me } from '../data/api';

export const COUNTRY_CODES: Array<{ code: string; flag: string; name: string }> = [
  { code: '91', flag: '🇮🇳', name: 'India' },
  { code: '1', flag: '🇺🇸', name: 'USA/Canada' },
  { code: '44', flag: '🇬🇧', name: 'UK' },
  { code: '971', flag: '🇦🇪', name: 'UAE' },
  { code: '65', flag: '🇸🇬', name: 'Singapore' },
  { code: '61', flag: '🇦🇺', name: 'Australia' },
  { code: '966', flag: '🇸🇦', name: 'Saudi Arabia' },
  { code: '49', flag: '🇩🇪', name: 'Germany' },
  { code: '86', flag: '🇨🇳', name: 'China' },
];

const WORDS: Record<string, string> = {
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', oh: '0',
};

/** Spoken numbers come back as words ("nine eight seven…"); keep only the digits. */
export function cleanDictatedPhone(raw: string) {
  let s = raw.toLowerCase();
  for (const w of Object.keys(WORDS)) s = s.split(w).join(WORDS[w]);
  return s.replace(/[^\d]/g, '');
}

/** "9876543210" → "98765 43210". Other lengths (landlines, extensions) are left as typed. */
export function formatLocalNumber(v: string) {
  let t = v.trim();
  if (!t) return '';
  if (/[a-zA-Z]/.test(t)) t = cleanDictatedPhone(t);
  const digits = t.replace(/[^\d]/g, '');
  return digits.length === 10 ? `${digits.slice(0, 5)} ${digits.slice(5)}` : t;
}

/** "+91 98765 43210" → { cc: '91', num: '98765 43210' }. No "+" means India. */
export function splitPhone(stored: string | null | undefined): { cc: string; num: string } {
  const s = (stored ?? '').trim();
  if (!s) return { cc: '91', num: '' };
  const spaced = s.match(/^\+(\d{1,3})[\s-]+(.*)$/);
  if (spaced) return { cc: spaced[1], num: spaced[2].trim() };
  const packed = s.match(/^\+(\d{11,15})$/); // "+919876543210": the last 10 digits are the number
  if (packed) return { cc: packed[1].slice(0, -10), num: formatLocalNumber(packed[1].slice(-10)) };
  return { cc: '91', num: s };
}

/** Back to the one string that is stored and sent: "+91 98765 43210", or null when empty. */
export function joinPhone(cc: string, num: string): string | null {
  const n = num.trim();
  if (!n) return null;
  const c = cc.replace(/[^\d]/g, '');
  return c ? `+${c} ${formatLocalNumber(n)}` : formatLocalNumber(n);
}

/** Digits only, with the country code, for wa.me links. */
export function whatsappNumber(phone: string) {
  const { cc, num } = splitPhone(phone);
  return `${cc}${num.replace(/[^\d]/g, '')}`;
}

function esc(s: string | null | undefined) {
  return String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
}

/** A standard vCard 3.0 for one contact. Opening it shows the phone's own Add Contact screen. */
export function contactVCard(c: Pick<Contact, 'name' | 'company' | 'phone' | 'email' | 'notes'>) {
  const lines = ['BEGIN:VCARD', 'VERSION:3.0', `FN:${esc(c.name)}`, `N:${esc(c.name)};;;;`];
  if (c.company) lines.push(`ORG:${esc(c.company)}`);
  if (c.phone) lines.push(`TEL;TYPE=CELL:${c.phone}`);
  if (c.email) lines.push(`EMAIL:${esc(c.email)}`);
  if (c.notes) lines.push(`NOTE:${esc(c.notes)}`);
  lines.push('END:VCARD');
  return lines.join('\r\n');
}

/** Everyone in one file, for a one-time import at contacts.google.com → Import. */
export function allContactsVCard(list: Contact[]) {
  return list.map(contactVCard).join('\r\n');
}

/** My digital card, shown as a QR code: scanning it saves me straight into their Contacts. */
export function myCardVCard(me: Pick<Me, 'name' | 'phone' | 'email' | 'card_company' | 'card_title' | 'card_email' | 'card_linkedin'>) {
  const lines = ['BEGIN:VCARD', 'VERSION:3.0', `FN:${esc(me.name)}`, `N:${esc(me.name)};;;;`];
  if (me.card_company) lines.push(`ORG:${esc(me.card_company)}`);
  if (me.card_title) lines.push(`TITLE:${esc(me.card_title)}`);
  if (me.phone) lines.push(`TEL;TYPE=CELL:${me.phone}`);
  const email = me.card_email || me.email;
  if (email) lines.push(`EMAIL:${esc(email)}`);
  if (me.card_linkedin) lines.push(`URL:${/^https?:\/\//i.test(me.card_linkedin) ? me.card_linkedin : `https://${me.card_linkedin}`}`);
  lines.push('END:VCARD');
  return lines.join('\r\n');
}

/** A safe file name from a person's name. */
export function vcfFileName(name: string) {
  return `${name.replace(/[^\w\s-]/g, '').trim() || 'contact'}.vcf`;
}

/**
 * Best-effort reading of a business card's text: the phone and email are found by pattern; the first
 * other line is probably the name and the next the company. The person checks before saving.
 */
export function parseCardText(text: string) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const phoneMatch = text.match(/(\+?\d[\d\s-]{8,}\d)/);
  const emailMatch = text.match(/[\w.+-]+@[\w-]+\.[\w.-]+/);
  const phone = phoneMatch ? phoneMatch[0].replace(/\s+/g, ' ').trim() : '';
  const email = emailMatch ? emailMatch[0] : '';
  const skip = (l: string) => (phone && l.includes(phone)) || (email && l.includes(email)) || /www\.|https?:|\.com|\.in\b/i.test(l);
  const rest = lines.filter((l) => !skip(l) && l.length > 1);
  return { name: rest[0] ?? '', company: rest[1] ?? '', phone, email };
}

/** How long an item has been waiting in the backlog: 3+ days aging, 7+ overdue, 14+ stale. */
export function ageTier(createdAt: string, now = Date.now()): { tier: 0 | 1 | 2 | 3; label: 'aging' | 'overdue' | 'stale' | null; days: number } {
  const t = new Date(createdAt.includes('T') || createdAt.endsWith('Z') ? createdAt : `${createdAt.replace(' ', 'T')}Z`).getTime();
  const days = Number.isNaN(t) ? 0 : Math.max(0, Math.floor((now - t) / 86400000));
  if (days >= 14) return { tier: 3, label: 'stale', days };
  if (days >= 7) return { tier: 2, label: 'overdue', days };
  if (days >= 3) return { tier: 1, label: 'aging', days };
  return { tier: 0, label: null, days };
}

/** The contact a task is about: "Call Ravi Kumar" → Ravi Kumar. A first name counts only when one contact has it. */
export function contactFor(text: string, contacts: Contact[]): string | null {
  const words = ` ${text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ')} `;
  const has = (n: string) => n.length > 2 && words.includes(` ${n} `);
  const full = contacts.find((c) => has(c.name.toLowerCase().trim().replace(/\s+/g, ' ')));
  if (full) return full.id;
  const byFirst = contacts.filter((c) => has((c.name.trim().split(/\s+/)[0] ?? '').toLowerCase()));
  return byFirst.length === 1 ? byFirst[0].id : null;
}
