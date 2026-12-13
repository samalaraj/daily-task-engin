import React, { useState } from 'react';
import { Image, Pressable, View } from 'react-native';
import { useApp, useLoad, useVoiceTarget } from '../app/AppContext';
import type { Contact } from '../data/api';
import { niceDate } from '../logic/dates';
import { allContactsVCard, contactVCard, vcfFileName, whatsappNumber } from '../logic/contacts';
import { time12 } from '../logic/engine';
import { colors } from '../theme';
import { FollowUpPrompt } from '../ui/forms';
import { Badge, Button, Card, Field, Row, SectionTitle, StatusBadge, T } from '../ui/kit';
import { ContactForm, type Spoken } from './ContactForm';

/** People met at events: search, call, WhatsApp, email, edit, save to the phone, and follow-ups. */
export function Contacts() {
  const { api, showToast, services } = useApp();
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const [spoken, setSpoken] = useState<Spoken | null>(null);
  // The 🎙️ button on this screen makes a contact: it opens the form and fills every box.
  useVoiceTarget('a new contact', 'Ravi Kumar from Infosys, 98765 43210, met at AgriTech Expo', (text) => { setAdding(true); setSpoken({ text, n: Date.now() }); });
  const list = useLoad((a) => a.contacts(q), [q]);

  async function exportAll() {
    const all = await api.contacts();
    if (!all.length) return showToast('No contacts to export yet.');
    await services.saveFile!('PlanAhead-Contacts.vcf', allContactsVCard(all), 'text/vcard');
    showToast(`Exported ${all.length} contact${all.length > 1 ? 's' : ''}. Import the file at contacts.google.com → Import, or open it on your phone.`);
  }

  return (
    <>
      <Card>
        <Row style={{ justifyContent: 'space-between' }}>
          <SectionTitle>People you've met ({list.data?.length ?? 0})</SectionTitle>
          <Button small variant={adding ? 'ghost' : 'secondary'} label={adding ? 'Close' : '+ Add contact'} onPress={() => setAdding(!adding)} testID="contacts-add" />
        </Row>
        {adding ? <ContactForm spoken={spoken} /> : null}
      </Card>
      <Card>
        <Field placeholder="Search by name, company, phone or email…" value={q} onChangeText={setQ} testID="contact-filter" />
        {list.error ? <T small style={{ color: colors.bad }}>{list.error}</T> : null}
        {list.data?.length === 0 ? <T small mut>{q ? 'No matches.' : 'No one yet. Add a contact here or with Contact on the Create tab.'}</T> : null}
        {list.data?.map((c) => <ContactRow key={c.id} c={c} />)}
        {services.saveFile && list.data?.length ? (
          <>
            <Button variant="secondary" label="⬇ Export all to Google / iCloud Contacts" onPress={exportAll} testID="export-all" />
            <T small mut>Downloads one file with everyone. Open it on your phone, or import it at contacts.google.com → Import, and it joins your phone's normal contacts, WhatsApp included.</T>
          </>
        ) : null}
      </Card>
    </>
  );
}

function ContactRow({ c }: { c: Contact }) {
  const { api, changed, showToast, services } = useApp();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [followUp, setFollowUp] = useState(false);

  async function remove() {
    if (services.confirm && !(await services.confirm(`Delete ${c.name}?`))) return;
    await api.deleteContact(c.id); changed();
  }
  async function saveToPhone() {
    await services.saveFile!(vcfFileName(c.name), contactVCard(c), 'text/vcard');
    showToast("Opening your phone's Add Contact screen. Once added, Google/iCloud sync takes it everywhere, WhatsApp included.");
  }

  if (editing) {
    return (
      <View style={{ borderBottomWidth: 1, borderColor: colors.border, paddingVertical: 10 }}>
        <ContactForm existing={c} onSaved={() => setEditing(false)} onCancel={() => setEditing(false)} />
      </View>
    );
  }

  return (
    <View testID={`contact-${c.id}`} style={{ borderBottomWidth: 1, borderColor: colors.border, paddingVertical: 10, gap: 8 }}>
      <Pressable onPress={() => setOpen(!open)}>
        <Row>
          {c.photo_data_url
            ? <Image source={{ uri: c.photo_data_url }} style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: colors.panel2 }} />
            : <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: colors.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
                <T bold style={{ color: colors.accent }}>{(c.name.trim()[0] ?? '?').toUpperCase()}</T>
              </View>}
          <View style={{ flex: 1 }}>
            <T bold>{c.name}</T>
            <T small mut>{[c.company, c.phone].filter(Boolean).join(' · ')}</T>
          </View>
        </Row>
      </Pressable>
      {open ? (
        <>
          {c.email ? <T small>✉ {c.email}</T> : null}
          {c.notes ? <T small mut>📝 {c.notes}</T> : null}
          {c.photo_data_url ? <Image source={{ uri: c.photo_data_url }} style={{ width: 240, height: 144, borderRadius: 8 }} resizeMode="contain" /> : null}
          <Row style={{ flexWrap: 'wrap', gap: 8 }}>
            {c.phone ? <Button small variant="secondary" label="📞 Call" onPress={() => services.phone.call(c.phone!.replace(/\s+/g, ''))} /> : null}
            {c.phone ? <Button small variant="secondary" label="WhatsApp" onPress={() => services.phone.openUrl(`https://wa.me/${whatsappNumber(c.phone!)}`)} /> : null}
            {c.email ? <Button small variant="secondary" label="✉ Email" onPress={() => services.phone.openUrl(`mailto:${c.email}`)} /> : null}
            <Button small variant="secondary" label="📅 Follow up" onPress={() => setFollowUp(!followUp)} testID={`followup-${c.id}`} />
            {services.saveFile ? <Button small variant="secondary" label="📱 Save to phone" onPress={saveToPhone} /> : null}
            <Button small variant="secondary" label="✎ Edit" onPress={() => setEditing(true)} testID={`edit-${c.id}`} />
            <Button small variant="danger" label="Delete" onPress={remove} />
          </Row>
          {followUp ? <FollowUpPrompt contact={c} onDone={() => setFollowUp(false)} /> : null}
          <LinkedWork c={c} />
        </>
      ) : null}
    </View>
  );
}

/** Tasks, meetings and follow-ups linked to this contact, newest first. */
function LinkedWork({ c }: { c: Contact }) {
  const { openPlan } = useApp();
  const r = useLoad((a) => a.contactFollowups(c.id), [c.id]);
  if (!r.data) return null;
  const waiting = r.data.inbox.filter((i) => !i.planned_for);
  if (!r.data.slots.length && !waiting.length) return <T small mut>Nothing linked yet.</T>;
  return (
    <View style={{ gap: 6 }} testID={`linked-${c.id}`}>
      <T small bold mut>Linked</T>
      {r.data.slots.map((s) => (
        <Pressable key={s.id} onPress={() => s.plan_date && openPlan(s.plan_date)}>
          <Row style={{ flexWrap: 'wrap' }}>
            <Badge kind={s.type} />
            <T small style={{ flexShrink: 1 }}>{s.text}</T>
            <T small mut>{s.plan_date ? niceDate(s.plan_date) : ''} {time12(s.start_time)}</T>
            {s.status !== 'scheduled' ? <StatusBadge status={s.status} /> : null}
          </Row>
        </Pressable>
      ))}
      {waiting.map((i) => (
        <Row key={i.id} style={{ flexWrap: 'wrap' }}>
          <Badge kind={i.type} />
          <T small style={{ flexShrink: 1 }}>{i.text}</T>
          <T small mut>{i.scheduled_for ? `waiting for ${niceDate(i.scheduled_for)}` : 'waiting, no day yet'}</T>
        </Row>
      ))}
    </View>
  );
}
