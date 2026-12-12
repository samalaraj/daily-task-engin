import React, { useState } from 'react';
import { Pressable, View } from 'react-native';
import { useApp, useLoad } from '../app/AppContext';
import type { Contact } from '../data/api';
import { niceDate, today } from '../logic/dates';
import { addDays } from '../logic/engine';
import { colors } from '../theme';
import { Button, Card, Chip, Chips, Field, Row, SectionTitle, T } from '../ui/kit';

/** People met at events. A follow-up task can be linked to a contact. */
export function Contacts() {
  const { api, changed, showToast } = useApp();
  const [q, setQ] = useState('');
  const list = useLoad((a) => a.contacts(q), [q]);
  const [form, setForm] = useState({ name: '', phone: '', email: '', company: '', notes: '' });
  const set = (k: keyof typeof form) => (v: string) => setForm({ ...form, [k]: v });

  async function add() {
    if (!form.name.trim()) return showToast('A name is needed');
    await api.addContact({ ...form, name: form.name.trim() });
    setForm({ name: '', phone: '', email: '', company: '', notes: '' });
    showToast('Contact saved'); changed();
  }

  return (
    <>
      <Card>
        <SectionTitle>New contact</SectionTitle>
        <Field placeholder="Name" value={form.name} onChangeText={set('name')} />
        <Field placeholder="Phone (+91…)" value={form.phone} onChangeText={set('phone')} keyboardType="phone-pad" />
        <Field placeholder="Email" value={form.email} onChangeText={set('email')} autoCapitalize="none" keyboardType="email-address" />
        <Field placeholder="Company" value={form.company} onChangeText={set('company')} />
        <Field placeholder="Notes" value={form.notes} onChangeText={set('notes')} multiline />
        <Button label="Save contact" onPress={add} />
      </Card>
      <Card>
        <Field placeholder="Search contacts" value={q} onChangeText={setQ} />
        {list.data?.length === 0 ? <T small mut>No contacts yet.</T> : null}
        {list.data?.map((c) => <ContactRow key={c.id} c={c} />)}
      </Card>
    </>
  );
}

function ContactRow({ c }: { c: Contact }) {
  const { api, changed, showToast, services } = useApp();
  const [open, setOpen] = useState(false);
  async function followUp(days: number) {
    const date = addDays(today(), days);
    await api.addItem({ text: `Follow up with ${c.name}${c.company ? ` (${c.company})` : ''}`, type: 'followup', scheduled_for: date, contact_id: c.id });
    showToast(`Follow-up set for ${niceDate(date)}`); changed();
  }
  async function remove() { await api.deleteContact(c.id); changed(); }
  return (
    <View style={{ borderBottomWidth: 1, borderColor: colors.border, paddingVertical: 10, gap: 6 }}>
      <Pressable onPress={() => setOpen(!open)}>
        <T bold>{c.name}</T>
        <T small mut>{[c.company, c.phone, c.email].filter(Boolean).join(' · ')}</T>
      </Pressable>
      {open ? (
        <>
          {c.notes ? <T small>{c.notes}</T> : null}
          <T small bold mut>Follow up</T>
          <Chips>
            <Chip label="Tomorrow" onPress={() => followUp(1)} />
            <Chip label="In 3 days" onPress={() => followUp(3)} />
            <Chip label="Next week" onPress={() => followUp(7)} />
          </Chips>
          <Row>
            {c.phone ? <Button small variant="secondary" label="Call" onPress={() => services.phone.call(c.phone!)} /> : null}
            {c.phone ? <Button small variant="secondary" label="WhatsApp" onPress={() => services.phone.openUrl(`https://wa.me/${c.phone!.replace(/[^0-9]/g, '')}`)} /> : null}
            <Button small variant="danger" label="Delete" onPress={remove} />
          </Row>
        </>
      ) : null}
    </View>
  );
}
