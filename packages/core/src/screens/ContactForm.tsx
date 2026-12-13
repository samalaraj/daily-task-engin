import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Image, View } from 'react-native';
import { useApp } from '../app/AppContext';
import type { Contact } from '../data/api';
import { parseCardText } from '../logic/contacts';
import { time12 } from '../logic/engine';
import { contactFromSpeech, showDate, type AddAction } from '../logic/voice';
import { colors } from '../theme';
import { FollowUpPrompt, PhoneField } from '../ui/forms';
import { Button, Field, Row, T } from '../ui/kit';

type Form = { name: string; phone: string | null; company: string; email: string; notes: string; photo_data_url: string | null };
const empty: Form = { name: '', phone: null, company: '', email: '', notes: '', photo_data_url: null };

/**
 * Add or edit a contact: name, phone (with country code), company, email, notes, and a photo of their
 * business card that fills the fields in by itself (best effort). After adding, offers a follow-up.
 */
/** A sentence said with the 🎙️ button. `n` changes each time, so the same words said twice fill again. */
export type Spoken = { text: string; n: number };

export function ContactForm({ existing, onSaved, onCancel, spoken }: { existing?: Contact; onSaved?: (c: Contact) => void; onCancel?: () => void; spoken?: Spoken | null }) {
  const { api, changed, showToast, services } = useApp();
  const [f, setF] = useState<Form>(existing
    ? { name: existing.name, phone: existing.phone, company: existing.company ?? '', email: existing.email ?? '', notes: existing.notes ?? '', photo_data_url: existing.photo_data_url }
    : empty);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState<string | null>(null);
  const [saved, setSaved] = useState<Contact | null>(null);
  const [task, setTask] = useState<AddAction | null>(null);
  const [heard, setHeard] = useState<string | null>(null);
  const set = (k: keyof Form) => (v: string | null) => setF((cur) => ({ ...cur, [k]: v }));

  // One sentence fills every box. What wasn't said is left as it was.
  useEffect(() => {
    if (!spoken) return;
    const r = contactFromSpeech(spoken.text, new Date());
    setHeard(spoken.text);
    if (!r.contact) return showToast("I couldn't find a name or number in that. Try again, or type it.");
    const c = r.contact;
    setF((cur) => ({
      ...cur, name: c.name || cur.name, phone: c.phone ?? cur.phone, company: c.company || cur.company,
      email: c.email || cur.email, notes: c.notes || cur.notes,
    }));
    setTask(r.task);
  }, [spoken]); // eslint-disable-line react-hooks/exhaustive-deps

  async function scan() {
    if (!services.pickCardPhoto) return;
    try {
      setReading('Preparing photo…');
      const photo = await services.pickCardPhoto();
      if (!photo) { setReading(null); return; }
      setF((cur) => ({ ...cur, photo_data_url: photo.keep }));
      if (!services.readText) { setReading(null); return; }
      setReading('Reading card…');
      const p = parseCardText(await services.readText(photo.read));
      setF((cur) => ({
        ...cur,
        name: cur.name.trim() || p.name,
        company: cur.company.trim() || p.company,
        email: cur.email.trim() || p.email,
        phone: cur.phone || (p.phone ? (p.phone.startsWith('+') ? p.phone : `+91 ${p.phone}`) : null),
      }));
      showToast('Card read. Please check the fields before saving.');
    } catch {
      showToast("Couldn't read the card by itself. The photo is kept; just fill in the fields.");
    } finally { setReading(null); }
  }

  async function save() {
    if (!f.name.trim()) return showToast('Enter a name first.');
    setBusy(true);
    const body = { name: f.name.trim(), phone: f.phone ?? '', company: f.company.trim(), email: f.email.trim(), notes: f.notes.trim(), photo_data_url: f.photo_data_url ?? '' };
    try {
      const c = existing ? await api.updateContact(existing.id, body) : await api.addContact(body);
      let also = '';
      if (task) {
        try {
          await api.addItem({ text: task.text, type: task.type, duration_min: task.duration_min, priority: task.priority, source: 'voice',
            scheduled_for: task.date, preferred_time: task.from, recurring: task.recurring, contact_id: c.id });
          also = ` and "${task.text}" added`;
        } catch (e) { also = `. Couldn't add "${task.text}": ${(e as Error).message}`; }
      }
      changed();
      setTask(null); setHeard(null);
      if (existing) { showToast(`Contact updated${also}`); onSaved?.(c); }
      else { showToast(`Contact saved: ${c.name}${also}`); setF(empty); if (!also) setSaved(c); onSaved?.(c); }
    } catch (e) {
      // Keep what was typed, so nothing is lost.
      showToast(`Could not save this contact: ${(e as Error).message}`);
    } finally { setBusy(false); }
  }

  return (
    <View style={{ gap: 4 }}>
      {services.pickCardPhoto ? (
        <Button variant="secondary" label="📷 Scan business card" onPress={scan} disabled={!!reading} testID="scan-card" />
      ) : null}
      {reading ? <Row><ActivityIndicator color={colors.accent} /><T small mut>{reading}</T></Row> : null}
      {f.photo_data_url ? (
        <Row>
          <Image source={{ uri: f.photo_data_url }} style={{ width: 120, height: 72, borderRadius: 8, backgroundColor: colors.panel2 }} resizeMode="cover" />
          <Button small variant="ghost" label="Remove photo" onPress={() => set('photo_data_url')(null)} />
        </Row>
      ) : null}
      {heard ? (
        <View testID="contact-heard" style={{ backgroundColor: colors.accentSoft, borderRadius: 10, padding: 10, gap: 2, marginBottom: 4 }}>
          <T small bold style={{ color: colors.accent }}>🎙️ Filled in from what you said. Check, then Save.</T>
          <T small mut style={{ fontStyle: 'italic' }}>{`"${heard}"`}</T>
        </View>
      ) : services.speech && !existing ? (
        <T small mut testID="contact-voice-tip">Tip: tap 🎙️ (bottom right) and say it all at once, e.g. "Ravi Kumar from Infosys, 98765 43210, met at AgriTech Expo".</T>
      ) : null}
      <Field label="Name" placeholder="Who did you meet?" value={f.name} onChangeText={set('name')} testID="contact-name" />
      <PhoneField label="Phone" value={f.phone} onChange={set('phone')} testID="contact-phone" />
      <Field label="Company" placeholder="Where they work" value={f.company} onChangeText={set('company')} testID="contact-company" />
      <Field label="Email (optional)" placeholder="name@company.com" value={f.email} onChangeText={set('email')} autoCapitalize="none" keyboardType="email-address" testID="contact-email" />
      <Field label="Notes (optional)" placeholder="e.g. met at AgriTech Expo, interested in cold-press oil" value={f.notes} onChangeText={set('notes')} multiline testID="contact-notes" />
      {services.pickCardPhoto && !existing ? <T small mut>Scan their card to fill the fields in. It's a best-effort reading, so check it before saving.</T> : null}
      {task ? (
        <View testID="contact-task" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.panel2, borderRadius: 10, padding: 10 }}>
          <T small style={{ flex: 1 }}>{`📅 Also: ${task.text}${task.date ? `, ${showDate(task.date)}` : ''}${task.from ? ` at ${time12(task.from)}` : ''}. Saved with the contact.`}</T>
          <Button small variant="ghost" label="Remove" onPress={() => setTask(null)} />
        </View>
      ) : null}
      <Row>
        <View style={{ flex: 1 }}><Button label={existing ? 'Save changes' : 'Save contact'} onPress={save} busy={busy} testID="save-contact" /></View>
        {onCancel ? <Button variant="ghost" label="Cancel" onPress={onCancel} /> : null}
      </Row>
      {saved ? <FollowUpPrompt contact={saved} onDone={() => setSaved(null)} testID="followup-prompt" /> : null}
    </View>
  );
}
