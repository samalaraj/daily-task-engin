// The API the screens use. Once the device has its own copy of the person's data (PowerSync),
// planning calls are answered from that copy (data/local.ts) and work with no internet; changes
// go up to the server in the background. Sign-in, settings and reminders still need the server.
// Until the first sync has finished on a new device, everything goes to the server as before.

import { Api, type Contact, type NewItem, type OutcomeRequest, type Slot } from './api';
import type { LocalData } from './local';

export class OfflineApi extends Api {
  private local: LocalData | null = null;

  /** Start answering from the device's copy. */
  attach(local: LocalData) { this.local = local; }
  /** Back to the server only (signed out). */
  detach() { this.local = null; }
  get isLocal() { return this.local !== null; }

  // Backlog
  override inbox(all = false) { return this.local ? this.local.inbox(all) : super.inbox(all); }
  override addItem(item: NewItem) { return this.local ? this.local.addItem(item) : super.addItem(item); }
  override updateItem(id: string, p: Partial<NewItem>) { return this.local ? this.local.updateItem(id, p) : super.updateItem(id, p); }
  override deleteItem(id: string) { return this.local ? this.local.deleteItem(id) : super.deleteItem(id); }

  // Plans
  override plan(date: string) { return this.local ? this.local.plan(date) : super.plan(date); }
  override sweep(date: string) { return this.local ? this.local.sweep(date) : super.sweep(date); }
  override addSlot(date: string, p: { text: string; start_time?: string; end_time?: string; type?: Slot['type'] }) {
    return this.local ? this.local.addSlot(date, p) : super.addSlot(date, p);
  }
  override closeDay(date: string) { return this.local ? this.local.closeDay(date) : super.closeDay(date); }
  override updateSlot(id: string, p: Partial<Pick<Slot, 'text' | 'start_time' | 'end_time' | 'type' | 'status'>>) {
    return this.local ? this.local.updateSlot(id, p) : super.updateSlot(id, p);
  }
  override deleteSlot(id: string) { return this.local ? this.local.deleteSlot(id) : super.deleteSlot(id); }
  override outcome(id: string, r: OutcomeRequest) { return this.local ? this.local.outcome(id, r) : super.outcome(id, r); }
  override history() { return this.local ? this.local.history() : super.history(); }
  override search(q: string) { return this.local ? this.local.search(q) : super.search(q); }

  // Contacts
  override contacts(q = '') { return this.local ? this.local.contacts(q) : super.contacts(q); }
  override addContact(c: Partial<Contact> & { name: string }) { return this.local ? this.local.addContact(c) : super.addContact(c); }
  override updateContact(id: string, c: Partial<Contact>) { return this.local ? this.local.updateContact(id, c) : super.updateContact(id, c); }
  override deleteContact(id: string) { return this.local ? this.local.deleteContact(id) : super.deleteContact(id); }
  override contactFollowups(id: string) { return this.local ? this.local.contactFollowups(id) : super.contactFollowups(id); }
}
