// Talking to the PlanAhead middle layer (.NET, server/api). Every call carries the
// device's session token. Once signed in, the app uses OfflineApi (data/offline.ts) instead,
// which answers the planning calls from the copy on the device, so they work with no internet.

import type { ItemType, SlotOrigin, SlotStatus } from '../logic/engine';

export interface Me {
  id: string;
  org_id: string;
  name: string;
  email: string | null;
  phone: string | null;
  timezone: string;
  work_start: string;
  work_end: string;
  lunch_start: string;
  lunch_dur_min: number;
  auto_generate_time: string;
  reminder_lead_min: number;
  quiet_start: string;
  quiet_end: string;
  notify_email: boolean;
  notify_push: boolean;
  notify_sound: string;
  card_company: string | null;
  card_title: string | null;
  card_email: string | null;
  card_linkedin: string | null;
}

export type LoginKind = 'mobile' | 'email';

export interface InboxItem {
  id: string;
  text: string;
  type: ItemType;
  duration_min: number;
  priority: number;
  source: string;
  planned_for: string | null;
  scheduled_for: string | null;
  preferred_time: string | null;
  comment: string | null;
  rollover_count: number;
  recurring: boolean;
  contact_id: string | null;
  created_at: string;
}

export interface Slot {
  id: string;
  plan_id: string;
  inbox_item_id: string | null;
  start_time: string;
  end_time: string;
  text: string;
  type: ItemType;
  status: SlotStatus;
  priority: number;
  origin: SlotOrigin;
  comment: string | null;
  rollover_count: number;
  recurring: boolean;
  plan_date?: string;
}

export interface Plan {
  id: string | null;
  plan_date: string;
  slots: Slot[];
}

export interface Contact {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  company: string | null;
  notes: string | null;
  photo_data_url: string | null;
  created_at: string;
}

export interface DayHistory {
  plan_date: string;
  planned_count: number;
  done_count: number;
  not_done_count: number;
}

export interface NewItem {
  text: string;
  type?: ItemType;
  duration_min?: number;
  priority?: number;
  source?: 'manual' | 'voice';
  scheduled_for?: string | null;
  preferred_time?: string | null;
  recurring?: boolean;
  contact_id?: string | null;
}

export interface OutcomeRequest {
  outcome: Exclude<SlotStatus, 'scheduled'>;
  comment?: string | null;
  follow_up_date?: string | null;
  follow_up_time?: string | null;
}

export class ApiError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

export class Api {
  constructor(public baseUrl: string, private token: () => string | null) {}

  url(path: string) {
    return this.baseUrl.replace(/\/+$/, '') + path;
  }

  async call<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
    let res: Response;
    try {
      const token = this.token();
      res = await fetch(this.url(path), {
        method,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError("Can't reach PlanAhead right now. Check the internet and try again.", 0);
    }
    const text = await res.text();
    let data: any = {};
    try { data = text ? JSON.parse(text) : {}; } catch { /* not JSON */ }
    if (!res.ok) throw new ApiError(data.error ?? (res.status === 401 ? 'Please sign in again.' : 'Something went wrong. Please try again.'), res.status);
    return data as T;
  }

  // Log in with a mobile number: a one-time code (shown on screen until SMS is connected), then a PIN.
  // `kind` is 'mobile' for now; 'email' can be added later as another way in.
  lookup(kind: LoginKind, value: string) {
    return this.call<{ exists: boolean; has_pin: boolean }>('/api/auth/lookup', { kind, value });
  }
  requestCode(kind: LoginKind, value: string) {
    return this.call<{ sent_to: string; code: string | null; expires_in_minutes: number }>('/api/auth/code', { kind, value });
  }
  verifyCode(kind: LoginKind, value: string, code: string, deviceLabel: string, name?: string) {
    return this.call<{ session_token: string; is_new: boolean; has_pin: boolean; me: Me }>('/api/auth/code/verify', { kind, value, code, name, device_label: deviceLabel });
  }
  pinLogIn(kind: LoginKind, value: string, pin: string, deviceLabel: string) {
    return this.call<{ session_token: string; me: Me }>('/api/auth/pin', { kind, value, pin, device_label: deviceLabel });
  }
  setPin(pin: string) { return this.call<{ ok: boolean }>('/api/me/pin', { pin }); }

  // Email and password (the earlier sign-in; the app no longer shows it, kept for the move from Render).
  signUp(email: string, password: string, name?: string) {
    return this.call<{ ok: boolean; message: string; demo_link?: string | null }>('/api/auth/signup', { email, password, name });
  }
  resendVerification(email: string) { return this.call<{ ok: boolean; message: string }>('/api/auth/resend', { email }); }
  logIn(email: string, password: string, deviceLabel: string) {
    return this.call<{ session_token: string; me: Me }>('/api/auth/login', { email, password, device_label: deviceLabel });
  }
  signOut() { return this.call('/api/auth/signout', {}); }

  // Me and settings
  me() { return this.call<Me>('/api/me'); }
  updateMe(p: Partial<Omit<Me, 'id' | 'org_id' | 'email'>>) { return this.call<Me>('/api/me', p, 'PATCH'); }

  // Backlog
  inbox(all = false) { return this.call<InboxItem[]>(`/api/inbox${all ? '?all=1' : ''}`); }
  addItem(item: NewItem) { return this.call<{ item: InboxItem; placed_slot: Slot | null }>('/api/inbox', item); }
  updateItem(id: string, p: Partial<NewItem>) { return this.call<{ item: InboxItem; placed_slot: Slot | null }>(`/api/inbox/${id}`, p, 'PATCH'); }
  deleteItem(id: string) { return this.call(`/api/inbox/${id}`, undefined, 'DELETE'); }

  // Plans
  plan(date: string) { return this.call<Plan>(`/api/plans/${date}`); }
  sweep(date: string) { return this.call<Plan & { placed_count: number; total_eligible: number }>(`/api/plans/${date}/sweep`, {}); }
  addSlot(date: string, p: { text: string; start_time?: string; end_time?: string; type?: ItemType }) {
    return this.call<Slot>(`/api/plans/${date}/slots`, p);
  }
  closeDay(date: string) {
    return this.call<{ planned_count: number; done_count: number; resolved_count: number; not_done_count: number }>(`/api/plans/${date}/close`, {});
  }
  updateSlot(id: string, p: Partial<Pick<Slot, 'text' | 'start_time' | 'end_time' | 'type' | 'status'>>) {
    return this.call<Slot>(`/api/slots/${id}`, p, 'PATCH');
  }
  deleteSlot(id: string) { return this.call(`/api/slots/${id}`, undefined, 'DELETE'); }
  outcome(id: string, r: OutcomeRequest) {
    return this.call<{ slot: Slot; rescheduled_same_day?: boolean; at?: string; moved_to_backlog?: boolean }>(`/api/slots/${id}/outcome`, r);
  }
  history() { return this.call<DayHistory[]>('/api/history'); }
  search(q: string) {
    return this.call<{ inbox: InboxItem[]; slots: Slot[]; contacts: Contact[] }>(`/api/search?q=${encodeURIComponent(q)}`);
  }

  // Contacts
  contacts(q = '') { return this.call<Contact[]>(`/api/contacts${q ? `?q=${encodeURIComponent(q)}` : ''}`); }
  addContact(c: Partial<Contact> & { name: string }) { return this.call<Contact>('/api/contacts', c); }
  updateContact(id: string, c: Partial<Contact>) { return this.call<Contact>(`/api/contacts/${id}`, c, 'PATCH'); }
  deleteContact(id: string) { return this.call(`/api/contacts/${id}`, undefined, 'DELETE'); }
  contactFollowups(id: string) { return this.call<{ inbox: InboxItem[]; slots: Slot[] }>(`/api/contacts/${id}/followups`); }

  // Offline sync (PowerSync): a short token for the sync service, and changes made on this device.
  syncToken() { return this.call<{ token: string; expires_at: string; powersync_url: string }>('/api/auth/token', {}); }
  upload(batch: Array<{ op: string; type: string; id: string; data: Record<string, unknown> }>) {
    return this.call<{ ok: boolean; applied: number; skipped: number }>('/api/sync/upload', { batch });
  }

  // Notifications: a phone push token (Expo) or a browser Web Push subscription.
  testPush() { return this.call<{ sent: number }>('/api/me/test-push', {}); }
  registerDevice(p: { kind: 'expo' | 'webpush'; token: string; keys?: { p256dh: string; auth: string } }) {
    return this.call('/api/me/devices', p);
  }
}
