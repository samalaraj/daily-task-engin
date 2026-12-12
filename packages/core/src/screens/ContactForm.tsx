import React, { useState } from 'react';
import { ActivityIndicator, Image, View } from 'react-native';
import { useApp } from '../app/AppContext';
import type { Contact } from '../data/api';
import { parseCardText } from '../logic/contacts';
import { colors } from '../theme';
import { FollowUpPrompt, PhoneField, VoiceField } from '../ui/forms';
import { Button, Row, T } from '../ui/kit';

type Form = { name: string; phone: string | null; company: string; email: string; notes: string; photo_data_url: string | null };
const empty: Form = { name: '', phone: null, company: '', email: '', notes: '', photo_data_url: null };

/**
 * Add or edit a contact: name, phone (with country code), company, email, notes, and a photo of their
 * business card that fills the fields in by itself (best effort). After adding, offers a follow-up.
 */
export function ContactForm({ existing, onSaved, onCancel }: { existing?: Contact; onSaved?: (c: Contact) => void; onCancel?: () => void }) {
  const { api, changed, showToast, services } = useApp();
  const [f, setF] = useState<Form>(existing
    ? { name: existing.name, phone: existing.phone, company: existing.company ?? '', email: existing.email ?? '', notes: existing.notes ?? '', photo_data_url: existing.photo_data_url }
    : empty);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState<string | null>(null);
  const [saved, setSaved] = useState<Contact | null>(null);
  const set = (k: keyof Form) => (v: string | null) => setF((cur) => ({ ...cur, [k]: v }));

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
      changed();
      if (existing) { showToast('Contact updated'); onSaved?.(c); }
      else { showToast(`Contact saved: ${c.name}`); setF(empty); setSaved(c); onSaved?.(c); }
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
      <VoiceField label="Name" placeholder="Who did you meet?" value={f.name} onChangeText={set('name')} testID="contact-name" />
      <PhoneField label="Phone" value={f.phone} onChange={set('phone')} testID="contact-phone" />
      <VoiceField label="Company" placeholder="Where they work" value={f.company} onChangeText={set('company')} testID="contact-company" />
      <VoiceField label="Email (optional)" placeholder="name@company.com" value={f.email} onChangeText={set('email')} autoCapitalize="none" keyboardType="email-address" testID="contact-email" />
      <VoiceField label="Notes (optional)" placeholder="e.g. met at AgriTech Expo, interested in cold-press oil" value={f.notes} onChangeText={set('notes')} multiline testID="contact-notes" />
      {services.pickCardPhoto && !existing ? <T small mut>Scan their card to fill the fields in. It's a best-effort reading, so check it before saving.</T> : null}
      <Row>
        <View style={{ flex: 1 }}><Button label={existing ? 'Save changes' : 'Save contact'} onPress={save} busy={busy} testID="save-contact" /></View>
        {onCancel ? <Button variant="ghost" label="Cancel" onPress={onCancel} /> : null}
      </Row>
      {saved ? <FollowUpPrompt contact={saved} onDone={() => setSaved(null)} testID="followup-prompt" /> : null}
    </View>
  );
}
