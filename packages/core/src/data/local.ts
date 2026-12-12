// Planning on the device. Answers the same calls as the REST API (data/api.ts), from the copy of the
// person's data kept on this phone or browser by PowerSync, so PlanAhead keeps working with no
// internet. Every change is written locally first; PowerSync uploads it when there is a connection
// (server/api/Sync/UploadHandler.cs) and brings back changes made on other devices.
//
// The rules are the same as the server's (server/api/Planning/PlanService.cs and PlanEndpoints.cs),
// using the shared engine (logic/engine.ts). Change both together.

import {
  ApiError,
  type Contact,
  type DayHistory,
  type InboxItem,
  type Me,
  type NewItem,
  type OutcomeRequest,
  type Plan,
  type Slot,
} from './api';
import { addDays, closeOutDay, findSameDaySlot, minToTime, OUTCOMES, slotMinutes, timeToMin, type WorkDay } from '../logic/engine';
import { isValidDate, isValidTime } from '../logic/dates';

/** The few database calls used here. PowerSync's database and its transactions both have them. */
export interface SqlRunner {
  getAll<T>(sql: string, params?: unknown[]): Promise<T[]>;
  getOptional<T>(sql: string, params?: unknown[]): Promise<T | null>;
  execute(sql: string, params?: unknown[]): Promise<unknown>;
}
export interface SqlDb extends SqlRunner {
  writeTransaction<T>(fn: (tx: SqlRunner) => Promise<T>): Promise<T>;
}

const TYPES = ['task', 'meeting', 'followup'];

/** A random id (UUID v4), made on the device so new rows can be created offline. */
export function newId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string; getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  const b = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * A day's plan has the same id everywhere: "<user id>:<date>". Two devices that start the same day
 * offline, and the server's evening sweep, all make the same row instead of three.
 */
export function planId(userId: string, date: string) {
  return `${userId}:${date}`;
}

/** Same text form PowerSync uses for server timestamps, so sorting mixes them correctly. */
function now() {
  return new Date().toISOString().replace('T', ' ');
}

function blank(s: unknown): string | null {
  return typeof s === 'string' && s.trim() !== '' ? s.trim() : null;
}

type Row = Record<string, any>;
const bool = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';
const itemRow = (r: Row): InboxItem => ({ ...r, recurring: bool(r.recurring) } as InboxItem);
const slotRow = (r: Row): Slot => ({ ...r, recurring: bool(r.recurring) } as Slot);
const contactRow = (r: Row): Contact => r as Contact;

function bad(message: string): never { throw new ApiError(message, 400); }
function notFound(message = 'Not found.'): never { throw new ApiError(message, 404); }
function conflict(message: string): never { throw new ApiError(message, 409); }

function validateItem(p: { type?: unknown; duration_min?: unknown; priority?: unknown; scheduled_for?: unknown; preferred_time?: unknown }) {
  if (p.type != null && !TYPES.includes(p.type as string)) bad('Type must be task, meeting or followup.');
  const d = p.duration_min as number | undefined | null;
  if (d != null && (d < 5 || d > 720)) bad('Duration should be between 5 and 720 minutes.');
  const pr = p.priority as number | undefined | null;
  if (pr != null && (pr < 1 || pr > 3)) bad('Priority should be 1 (high), 2 or 3 (low).');
  const sf = blank(p.scheduled_for);
  if (sf && !isValidDate(sf)) bad('Date should look like 2026-12-11.');
  const pt = blank(p.preferred_time);
  if (pt && !isValidTime(pt)) bad('Time should look like 14:30.');
}

function like(q: string) {
  return `%${q.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_')}%`;
}

export class LocalData {
  constructor(private db: SqlDb, private me: () => Me) {}

  private get uid() { return this.me().id; }
  private day(): WorkDay {
    const m = this.me();
    return { work_start: m.work_start, work_end: m.work_end, lunch_start: m.lunch_start, lunch_dur_min: m.lunch_dur_min };
  }

  /** The signed-in person as kept on this device (settings changed on another device arrive here). */
  async meFromDevice(): Promise<Partial<Me> | null> {
    const r = await this.db.getOptional<Row>(
      'SELECT u.*, o.timezone AS timezone FROM app_user u LEFT JOIN organization o ON o.id = u.org_id WHERE u.id = ?', [this.uid]);
    if (!r) return null;
    const { timezone, notify_email, notify_push, ...rest } = r;
    return { ...rest, ...(timezone ? { timezone } : {}), notify_email: bool(notify_email), notify_push: bool(notify_push) } as Partial<Me>;
  }

  // ---------- Backlog ----------

  async inbox(all = false): Promise<InboxItem[]> {
    const rows = await this.db.getAll<Row>(
      all
        ? 'SELECT * FROM inbox_item WHERE user_id = ? ORDER BY priority, created_at'
        : 'SELECT * FROM inbox_item WHERE user_id = ? AND planned_for IS NULL ORDER BY priority, created_at',
      [this.uid]);
    return rows.map(itemRow);
  }

  async addItem(r: NewItem): Promise<{ item: InboxItem; placed_slot: Slot | null }> {
    const text = blank(r.text);
    if (!text) bad('Say what needs doing.');
    validateItem(r);
    return this.db.writeTransaction(async (tx) => {
      if (r.contact_id && !(await tx.getOptional('SELECT id FROM contact WHERE id = ? AND user_id = ?', [r.contact_id, this.uid])))
        bad("That contact wasn't found.");
      const id = await this.newItem(tx, {
        text, type: r.type ?? 'task', duration_min: r.duration_min ?? 30, priority: r.priority ?? 2,
        source: r.source === 'voice' ? 'voice' : 'manual', scheduled_for: blank(r.scheduled_for), preferred_time: blank(r.preferred_time),
        recurring: !!r.recurring, contact_id: r.contact_id ?? null,
      });
      let placed: Slot | null = null;
      const date = blank(r.scheduled_for);
      if (date) placed = await this.placeItemIntoDay(tx, date, await this.item(tx, id));
      return { item: await this.item(tx, id), placed_slot: placed };
    });
  }

  async updateItem(id: string, p: Partial<NewItem>): Promise<{ item: InboxItem; placed_slot: Slot | null }> {
    validateItem(p);
    if ('text' in p && !blank(p.text)) bad('Say what needs doing.');
    return this.db.writeTransaction(async (tx) => {
      if (!(await tx.getOptional('SELECT id FROM inbox_item WHERE id = ? AND user_id = ?', [id, this.uid]))) notFound();
      const sets: string[] = [];
      const args: unknown[] = [];
      for (const k of ['text', 'type', 'scheduled_for', 'preferred_time'] as const)
        if (k in p) { sets.push(`${k} = ?`); args.push(blank(p[k])); }
      for (const k of ['duration_min', 'priority'] as const)
        if (typeof p[k] === 'number') { sets.push(`${k} = ?`); args.push(p[k]); }
      if ('recurring' in p) { sets.push('recurring = ?'); args.push(p.recurring ? 1 : 0); }
      if ('contact_id' in p) {
        const cid = blank(p.contact_id);
        if (cid && !(await tx.getOptional('SELECT id FROM contact WHERE id = ? AND user_id = ?', [cid, this.uid]))) bad("That contact wasn't found.");
        sets.push('contact_id = ?'); args.push(cid);
      }
      if (sets.length) await tx.execute(`UPDATE inbox_item SET ${sets.join(', ')} WHERE id = ?`, [...args, id]);
      let item = await this.item(tx, id);
      let placed: Slot | null = null;
      if (item.planned_for == null && item.scheduled_for) {
        placed = await this.placeItemIntoDay(tx, item.scheduled_for, item);
        item = await this.item(tx, id);
      }
      return { item, placed_slot: placed };
    });
  }

  async deleteItem(id: string) {
    return this.db.writeTransaction(async (tx) => {
      if (!(await tx.getOptional('SELECT id FROM inbox_item WHERE id = ? AND user_id = ?', [id, this.uid]))) notFound();
      // The server clears links to it (ON DELETE SET NULL); do the same here so the device matches.
      await tx.execute('UPDATE plan_slot SET inbox_item_id = NULL WHERE inbox_item_id = ?', [id]);
      await tx.execute('DELETE FROM inbox_item WHERE id = ?', [id]);
      return { ok: true };
    });
  }

  // ---------- Plans ----------

  async plan(date: string): Promise<Plan> {
    if (!isValidDate(date)) bad('Date should look like 2026-12-11.');
    const p = await this.db.getOptional<Row>('SELECT id FROM plan WHERE user_id = ? AND plan_date = ?', [this.uid, date]);
    if (!p) notFound('No plan for that date.');
    return { id: p.id, plan_date: date, slots: await this.slots(this.db, p.id) };
  }

  /** The evening sweep, on this device: places whatever backlog items fit. Never moves existing slots. */
  async sweep(date: string) {
    if (!isValidDate(date)) bad('Date should look like 2026-12-11.');
    return this.db.writeTransaction(async (tx) => {
      const items = (await tx.getAll<Row>(
        `SELECT * FROM inbox_item WHERE user_id = ? AND planned_for IS NULL AND (scheduled_for IS NULL OR scheduled_for <= ?)
         ORDER BY priority, (preferred_time IS NULL), preferred_time, created_at`, [this.uid, date])).map(itemRow);
      let placed = 0;
      for (const it of items) if (await this.placeItemIntoDay(tx, date, it)) placed++;
      const id = await this.ensurePlan(tx, date);
      return { id, plan_date: date, placed_count: placed, total_eligible: items.length, slots: await this.slots(tx, id) };
    });
  }

  async addSlot(date: string, p: { text: string; start_time?: string; end_time?: string; type?: Slot['type'] }): Promise<Slot> {
    const start = blank(p.start_time) ?? this.me().work_start;
    const end0 = blank(p.end_time);
    if (!isValidDate(date) || !isValidTime(start) || (end0 && !isValidTime(end0))) bad('Check the date and times.');
    if (p.type != null && !TYPES.includes(p.type)) bad('Type must be task, meeting or followup.');
    const end = end0 ?? minToTime(timeToMin(start) + 30);
    return this.db.writeTransaction(async (tx) => {
      const pid = await this.ensurePlan(tx, date);
      const id = newId();
      await tx.execute(
        `INSERT INTO plan_slot (id, plan_id, user_id, start_time, end_time, text, type, status, priority, origin, rollover_count, recurring)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'scheduled', 2, 'manual', 0, 0)`,
        [id, pid, this.uid, start, end, blank(p.text) ?? 'New item', p.type ?? 'task']);
      return this.slot(tx, id);
    });
  }

  async closeDay(date: string) {
    return this.db.writeTransaction(async (tx) => {
      if (await tx.getOptional('SELECT id FROM day_history WHERE user_id = ? AND plan_date = ?', [this.uid, date]))
        conflict('This day is already closed.');
      const p = await tx.getOptional<Row>('SELECT id FROM plan WHERE user_id = ? AND plan_date = ?', [this.uid, date]);
      if (!p) notFound('No plan for that date.');
      const r = closeOutDay(await this.slots(tx, p.id));
      await tx.execute(
        `INSERT INTO day_history (id, org_id, user_id, plan_date, planned_count, done_count, not_done_count, closed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [planId(this.uid, date), this.me().org_id, this.uid, date, r.plannedCount, r.doneCount, r.notDoneCount, now()]);
      for (const { inbox_item_id, ...it } of r.rolloverItems)
        await this.newItem(tx, { ...it, priority: 1, source: 'rollover', rollover_count: it.rollover_count, contact_id: await this.contactOfItem(tx, inbox_item_id) });
      // Rolled-over slots are back in the backlog now; mark them so closing again can't duplicate them.
      await tx.execute("UPDATE plan_slot SET status = 'not_done' WHERE plan_id = ? AND origin <> 'calendar' AND status = 'scheduled'", [p.id]);
      return {
        planned_count: r.plannedCount, done_count: r.doneCount, resolved_count: r.resolvedCount, not_done_count: r.notDoneCount,
        rollover_items: r.rolloverItems,
      };
    });
  }

  // ---------- Slots ----------

  async updateSlot(id: string, p: Partial<Pick<Slot, 'text' | 'start_time' | 'end_time' | 'type' | 'status'>>): Promise<Slot> {
    if (p.status != null && !['scheduled', ...OUTCOMES].includes(p.status)) bad('Unknown status.');
    if ((p.start_time != null && !isValidTime(p.start_time)) || (p.end_time != null && !isValidTime(p.end_time))) bad('Times should look like 14:30.');
    if (p.type != null && !TYPES.includes(p.type)) bad('Type must be task, meeting or followup.');
    return this.db.writeTransaction(async (tx) => {
      if (!(await tx.getOptional('SELECT id FROM plan_slot WHERE id = ? AND user_id = ?', [id, this.uid]))) notFound();
      const sets: string[] = [];
      const args: unknown[] = [];
      for (const k of ['text', 'start_time', 'end_time', 'type', 'status'] as const)
        if (p[k] != null) { sets.push(`${k} = ?`); args.push(p[k]); }
      if (sets.length) await tx.execute(`UPDATE plan_slot SET ${sets.join(', ')} WHERE id = ?`, [...args, id]);
      return this.slot(tx, id);
    });
  }

  async deleteSlot(id: string) {
    return this.db.writeTransaction(async (tx) => {
      if (!(await tx.getOptional('SELECT id FROM plan_slot WHERE id = ? AND user_id = ?', [id, this.uid]))) notFound();
      await tx.execute('DELETE FROM plan_slot WHERE id = ?', [id]);
      return { ok: true };
    });
  }

  /** Marks how a slot went, and makes its next step (same as PlanService.SetOutcomeAsync). */
  async outcome(id: string, r: OutcomeRequest): Promise<{ slot: Slot; rescheduled_same_day?: boolean; at?: string; moved_to_backlog?: boolean }> {
    if (!OUTCOMES.includes(r.outcome)) bad('Unknown outcome.');
    const comment = blank(r.comment);
    const followUpDate = blank(r.follow_up_date);
    const followUpTime = blank(r.follow_up_time);
    return this.db.writeTransaction(async (tx) => {
      const found = await tx.getOptional<Row>('SELECT * FROM plan_slot WHERE id = ? AND user_id = ?', [id, this.uid]);
      if (!found) notFound();
      const slot = slotRow(found);
      // Throwing inside the transaction undoes everything below, as on the server.
      if (slot.status !== 'scheduled') await this.undoPreviousOutcome(tx, found);
      const date = (await tx.getOptional<Row>('SELECT plan_date FROM plan WHERE id = ?', [slot.plan_id]))?.plan_date as string | undefined;
      if (!date) notFound('No plan for that date.');
      const minutes = slotMinutes(slot);
      const contactId = await this.contactOfItem(tx, slot.inbox_item_id);
      let artifactType: string | null = null;
      let artifactId: string | null = null;
      let extra: { rescheduled_same_day?: boolean; at?: string; moved_to_backlog?: boolean } = {};

      if (r.outcome === 'done') {
        if (slot.recurring) {
          // A daily item comes back tomorrow at the same time.
          const next = addDays(date, 1);
          const recId = await this.newItem(tx, {
            text: slot.text, type: slot.type, duration_min: minutes, priority: slot.priority, source: 'manual',
            scheduled_for: next, preferred_time: slot.start_time, recurring: true, contact_id: contactId,
          });
          await this.placeItemIntoDay(tx, next, await this.item(tx, recId));
        }
      } else if (r.outcome === 'no_answer') {
        // Try again later today; if the day is full, back to the backlog at high priority.
        const others = (await this.slots(tx, slot.plan_id)).filter((s) => s.id !== slot.id);
        const retry = findSameDaySlot(this.day(), others, timeToMin(slot.end_time), minutes);
        if (retry) {
          artifactType = 'plan_slot';
          artifactId = newId();
          await tx.execute(
            `INSERT INTO plan_slot (id, plan_id, user_id, inbox_item_id, start_time, end_time, text, type, status, origin, priority, rollover_count, recurring)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', 'inbox', ?, ?, ?)`,
            [artifactId, slot.plan_id, this.uid, slot.inbox_item_id ?? null, retry.start_time, retry.end_time, slot.text, slot.type, slot.priority,
              (slot.rollover_count || 0) + 1, slot.recurring ? 1 : 0]);
          extra = { rescheduled_same_day: true, at: retry.start_time };
        } else {
          artifactType = 'inbox_item';
          artifactId = await this.newItem(tx, {
            text: slot.text, type: slot.type, duration_min: minutes, priority: 1, source: 'rollover', comment,
            rollover_count: (slot.rollover_count || 0) + 1, recurring: slot.recurring, contact_id: contactId,
          });
          extra = { rescheduled_same_day: false, moved_to_backlog: true };
        }
      } else if (r.outcome !== 'not_done') {
        // needs_followup | meeting_set
        if (!followUpDate || !isValidDate(followUpDate)) conflict('Pick a follow-up date.');
        if (followUpTime && !isValidTime(followUpTime)) conflict('Time should look like 15:00.');
        artifactType = 'inbox_item';
        artifactId = await this.newItem(tx, {
          text: slot.text, type: r.outcome === 'meeting_set' ? 'meeting' : 'followup', duration_min: minutes, priority: slot.priority,
          source: 'manual', comment, scheduled_for: followUpDate, preferred_time: followUpTime,
          rollover_count: (slot.rollover_count || 0) + 1, recurring: slot.recurring, contact_id: contactId,
        });
        await this.placeItemIntoDay(tx, followUpDate, await this.item(tx, artifactId));
      }

      await tx.execute(
        'UPDATE plan_slot SET status = ?, comment = ?, outcome_artifact_type = ?, outcome_artifact_id = ? WHERE id = ?',
        [r.outcome, comment, artifactType, artifactId, id]);
      return { slot: await this.slot(tx, id), ...extra };
    });
  }

  // ---------- History and search ----------

  async history(): Promise<DayHistory[]> {
    return this.db.getAll<DayHistory>(
      'SELECT plan_date, planned_count, done_count, not_done_count FROM day_history WHERE user_id = ? ORDER BY plan_date DESC LIMIT 60', [this.uid]);
  }

  async search(q: string): Promise<{ inbox: InboxItem[]; slots: Slot[]; contacts: Contact[] }> {
    const t = q.trim();
    if (!t) return { inbox: [], slots: [], contacts: [] };
    const l = like(t);
    const [inbox, slots, contacts] = await Promise.all([
      this.db.getAll<Row>("SELECT * FROM inbox_item WHERE user_id = ? AND text LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT 50", [this.uid, l]),
      this.db.getAll<Row>(
        `SELECT s.*, p.plan_date AS plan_date FROM plan_slot s JOIN plan p ON p.id = s.plan_id
         WHERE s.user_id = ? AND s.text LIKE ? ESCAPE '\\' ORDER BY p.plan_date DESC LIMIT 50`, [this.uid, l]),
      this.db.getAll<Row>(
        "SELECT * FROM contact WHERE user_id = ? AND (name LIKE ? ESCAPE '\\' OR company LIKE ? ESCAPE '\\') ORDER BY created_at DESC LIMIT 50",
        [this.uid, l, l]),
    ]);
    return { inbox: inbox.map(itemRow), slots: slots.map(slotRow), contacts: contacts.map(contactRow) };
  }

  // ---------- Contacts ----------

  async contacts(q = ''): Promise<Contact[]> {
    const t = q.trim();
    if (!t) return (await this.db.getAll<Row>('SELECT * FROM contact WHERE user_id = ? ORDER BY created_at DESC', [this.uid])).map(contactRow);
    const l = like(t);
    return (await this.db.getAll<Row>(
      `SELECT * FROM contact WHERE user_id = ? AND (name LIKE ? ESCAPE '\\' OR company LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\')
       ORDER BY created_at DESC`, [this.uid, l, l, l, l])).map(contactRow);
  }

  async addContact(c: Partial<Contact> & { name: string }): Promise<Contact> {
    const name = blank(c.name);
    if (!name) bad('A name is needed.');
    return this.db.writeTransaction(async (tx) => {
      const id = newId();
      await tx.execute(
        `INSERT INTO contact (id, org_id, user_id, name, phone, email, company, notes, photo_data_url, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, this.me().org_id, this.uid, name, blank(c.phone), blank(c.email), blank(c.company), blank(c.notes), blank(c.photo_data_url), now()]);
      return contactRow((await tx.getOptional<Row>('SELECT * FROM contact WHERE id = ?', [id]))!);
    });
  }

  async updateContact(id: string, c: Partial<Contact>): Promise<Contact> {
    if (c.name != null && !blank(c.name)) bad('A name is needed.');
    return this.db.writeTransaction(async (tx) => {
      if (!(await tx.getOptional('SELECT id FROM contact WHERE id = ? AND user_id = ?', [id, this.uid]))) notFound();
      const sets: string[] = [];
      const args: unknown[] = [];
      if (c.name != null) { sets.push('name = ?'); args.push(blank(c.name)); }
      // Left out = keep; empty = clear (same as the server).
      for (const k of ['phone', 'email', 'company', 'notes', 'photo_data_url'] as const)
        if (c[k] != null) { sets.push(`${k} = ?`); args.push(blank(c[k])); }
      if (sets.length) await tx.execute(`UPDATE contact SET ${sets.join(', ')} WHERE id = ?`, [...args, id]);
      return contactRow((await tx.getOptional<Row>('SELECT * FROM contact WHERE id = ?', [id]))!);
    });
  }

  async deleteContact(id: string) {
    return this.db.writeTransaction(async (tx) => {
      if (!(await tx.getOptional('SELECT id FROM contact WHERE id = ? AND user_id = ?', [id, this.uid]))) notFound();
      await tx.execute('UPDATE inbox_item SET contact_id = NULL WHERE contact_id = ?', [id]);
      await tx.execute('DELETE FROM contact WHERE id = ?', [id]);
      return { ok: true };
    });
  }

  async contactFollowups(id: string): Promise<{ inbox: InboxItem[]; slots: Slot[] }> {
    if (!(await this.db.getOptional('SELECT id FROM contact WHERE id = ? AND user_id = ?', [id, this.uid]))) notFound();
    const inbox = await this.db.getAll<Row>('SELECT * FROM inbox_item WHERE contact_id = ? AND user_id = ? ORDER BY created_at DESC', [id, this.uid]);
    const slots = await this.db.getAll<Row>(
      `SELECT s.*, p.plan_date AS plan_date FROM plan_slot s JOIN plan p ON p.id = s.plan_id JOIN inbox_item i ON i.id = s.inbox_item_id
       WHERE i.contact_id = ? AND s.user_id = ? ORDER BY p.plan_date DESC`, [id, this.uid]);
    return { inbox: inbox.map(itemRow), slots: slots.map(slotRow) };
  }

  // ---------- Helpers ----------

  /** The contact a slot is about (through the backlog item it came from), so next steps keep it. */
  private async contactOfItem(tx: SqlRunner, itemId: string | null | undefined): Promise<string | null> {
    if (!itemId) return null;
    return ((await tx.getOptional<Row>('SELECT contact_id FROM inbox_item WHERE id = ?', [itemId]))?.contact_id as string | null) ?? null;
  }

  private async item(tx: SqlRunner, id: string) {
    return itemRow((await tx.getOptional<Row>('SELECT * FROM inbox_item WHERE id = ?', [id]))!);
  }
  private async slot(tx: SqlRunner, id: string) {
    return slotRow((await tx.getOptional<Row>('SELECT * FROM plan_slot WHERE id = ?', [id]))!);
  }
  private async slots(tx: SqlRunner, pid: string) {
    return (await tx.getAll<Row>('SELECT * FROM plan_slot WHERE plan_id = ? ORDER BY start_time', [pid])).map(slotRow);
  }

  private async ensurePlan(tx: SqlRunner, date: string): Promise<string> {
    const found = await tx.getOptional<Row>('SELECT id FROM plan WHERE user_id = ? AND plan_date = ?', [this.uid, date]);
    if (found) return found.id;
    const id = planId(this.uid, date);
    await tx.execute('INSERT INTO plan (id, org_id, user_id, plan_date, generated_at) VALUES (?, ?, ?, ?, ?)',
      [id, this.me().org_id, this.uid, date, now()]);
    return id;
  }

  private async newItem(tx: SqlRunner, f: {
    text: string; type: string; duration_min: number; priority: number; source: string; comment?: string | null;
    scheduled_for?: string | null; preferred_time?: string | null; rollover_count?: number; recurring?: boolean; contact_id?: string | null;
  }): Promise<string> {
    const id = newId();
    await tx.execute(
      `INSERT INTO inbox_item (id, org_id, user_id, text, type, duration_min, priority, source, comment, scheduled_for, preferred_time,
         rollover_count, recurring, contact_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, this.me().org_id, this.uid, f.text, f.type, f.duration_min, f.priority, f.source, f.comment ?? null, f.scheduled_for ?? null,
        f.preferred_time ?? null, f.rollover_count ?? 0, f.recurring ? 1 : 0, f.contact_id ?? null, now()]);
    return id;
  }

  /** Puts a backlog item into a day at the first free gap (at or after its preferred time). Null if the day is full. */
  private async placeItemIntoDay(tx: SqlRunner, date: string, item: InboxItem): Promise<Slot | null> {
    const pid = await this.ensurePlan(tx, date);
    const existing = await this.slots(tx, pid);
    const from = timeToMin(item.preferred_time || this.me().work_start);
    const place = findSameDaySlot(this.day(), existing, from, Math.max(5, item.duration_min));
    if (!place) return null;
    const id = newId();
    await tx.execute(
      `INSERT INTO plan_slot (id, plan_id, user_id, inbox_item_id, start_time, end_time, text, type, status, origin, priority, rollover_count, recurring)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', 'inbox', ?, ?, ?)`,
      [id, pid, this.uid, item.id, place.start_time, place.end_time, item.text, item.type, item.priority || 2, item.rollover_count || 0,
        item.recurring ? 1 : 0]);
    await tx.execute('UPDATE inbox_item SET planned_for = ? WHERE id = ?', [date, item.id]);
    return this.slot(tx, id);
  }

  /** Undo what a slot's previous outcome made, so changing an outcome doesn't leave duplicates. */
  private async undoPreviousOutcome(tx: SqlRunner, slot: Row) {
    if (slot.outcome_artifact_type === 'plan_slot') {
      const retry = await tx.getOptional<Row>('SELECT * FROM plan_slot WHERE id = ?', [slot.outcome_artifact_id]);
      if (!retry) return;
      if (retry.status !== 'scheduled')
        conflict(`Can't change this outcome: the retry it made ("${retry.text}" at ${retry.start_time}) already has its own outcome. Change or delete that one first.`);
      await tx.execute('DELETE FROM plan_slot WHERE id = ?', [retry.id]);
    } else if (slot.outcome_artifact_type === 'inbox_item') {
      const item = await tx.getOptional<Row>('SELECT * FROM inbox_item WHERE id = ?', [slot.outcome_artifact_id]);
      if (!item) return;
      // Its placed slot, plus any same-day retry of it (a retry keeps the link, so it keeps the contact).
      const placed = await tx.getAll<Row>('SELECT * FROM plan_slot WHERE inbox_item_id = ?', [item.id]);
      const moved = placed.find((p) => p.status !== 'scheduled');
      if (moved)
        conflict(`Can't change this outcome: the follow-up it made ("${item.text}") was already marked ${String(moved.status).replace('_', ' ')}. Change or delete that one first.`);
      await tx.execute('DELETE FROM plan_slot WHERE inbox_item_id = ?', [item.id]);
      await tx.execute('DELETE FROM inbox_item WHERE id = ?', [item.id]);
    }
  }
}
