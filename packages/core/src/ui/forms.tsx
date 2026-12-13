import React, { useEffect, useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useApp } from '../app/AppContext';
import type { Contact } from '../data/api';
import { isValidDate, niceDate, today } from '../logic/dates';
import { COUNTRY_CODES, formatLocalNumber, joinPhone, splitPhone } from '../logic/contacts';
import { addDays, time12 } from '../logic/engine';
import { colors } from '../theme';
import { Button, Chip, Chips, Field, Row, T } from './kit';

/**
 * A phone number with its country code (India by default). Stored as one string, "+91 98765 43210",
 * so calling, WhatsApp, contact cards and search all just work.
 */
export function PhoneField({ label, value, onChange, testID }: { label?: string; value: string | null; onChange: (v: string | null) => void; testID?: string }) {
  const init = splitPhone(value);
  const [cc, setCc] = useState(init.cc);
  const [num, setNum] = useState(init.num);
  const [picking, setPicking] = useState(false);
  const last = useRef(value);
  // When the form is cleared or filled from outside (a scanned card), show the new number.
  useEffect(() => {
    if (value !== last.current) {
      const s = splitPhone(value);
      setCc(s.cc); setNum(s.num); last.current = value;
    }
  }, [value]);
  const emit = (c: string, n: string) => { const v = joinPhone(c, n); last.current = v; onChange(v); };
  const known = COUNTRY_CODES.find((x) => x.code === cc);
  return (
    <View>
      {label ? <T small bold mut style={{ marginBottom: 5 }}>{label}</T> : null}
      <Row style={{ alignItems: 'flex-end', gap: 8 }}>
        <Pressable onPress={() => setPicking(!picking)} testID={testID ? `${testID}-cc` : undefined} accessibilityRole="button" accessibilityLabel="Country code"
          style={{ minHeight: 44, paddingHorizontal: 10, borderRadius: 10, borderWidth: 1.5, borderColor: colors.inputBorder, backgroundColor: '#fff', justifyContent: 'center', marginBottom: 8 }}>
          <T bold>{known ? `${known.flag} +${cc}` : `+${cc}`} ▾</T>
        </Pressable>
        <View style={{ flex: 1 }}>
          <Field testID={testID} value={num} placeholder="98765 43210" keyboardType="phone-pad"
            onChangeText={(t) => { setNum(t); emit(cc, t); }}
            onBlur={() => { const f = formatLocalNumber(num); if (f !== num) { setNum(f); emit(cc, f); } }} />
        </View>
      </Row>
      {picking ? (
        <View style={{ gap: 6, marginBottom: 8 }}>
          <Chips>
            {COUNTRY_CODES.map((c) => (
              <Chip key={c.code} label={`${c.flag} +${c.code}`} on={c.code === cc} onPress={() => { setCc(c.code); setPicking(false); emit(c.code, num); }} />
            ))}
          </Chips>
          <Row>
            <View style={{ width: 120 }}>
              <Field placeholder="Other code" keyboardType="number-pad" value={known ? '' : cc}
                onChangeText={(t) => { const c = t.replace(/[^\d]/g, '').slice(0, 3); setCc(c); emit(c, num); }} />
            </View>
          </Row>
        </View>
      ) : null}
    </View>
  );
}

/** "Schedule a follow-up with …?" In 3 days, next week, or a date you pick (with an optional time). */
export function FollowUpPrompt({ contact, onDone, testID }: { contact: Contact; onDone: () => void; testID?: string }) {
  const { api, changed, showToast, openPlan } = useApp();
  const [date, setDate] = useState(addDays(today(), 7));
  const [time, setTime] = useState('');
  const [busy, setBusy] = useState(false);
  async function schedule(d: string) {
    if (!isValidDate(d)) return showToast('Date should look like 2026-12-20');
    setBusy(true);
    try {
      const r = await api.addItem({
        text: `Follow up with ${contact.name}${contact.company ? ` (${contact.company})` : ''}`,
        type: 'followup', duration_min: 30, priority: 2, scheduled_for: d, preferred_time: /^\d\d:\d\d$/.test(time) ? time : null, contact_id: contact.id,
      });
      changed();
      onDone();
      if (r.placed_slot) showToast(`Follow-up set for ${niceDate(d)} at ${time12(r.placed_slot.start_time)}`, { label: 'View in Plan', onPress: () => openPlan(d) });
      else showToast(`Follow-up saved for ${niceDate(d)}. It's waiting for a free slot.`);
    } catch (e) { showToast(`Could not create the follow-up: ${(e as Error).message}`); } finally { setBusy(false); }
  }
  return (
    <View testID={testID} style={{ gap: 8, backgroundColor: colors.accentSoft, borderRadius: 12, padding: 12 }}>
      <T small bold>Schedule a follow-up with {contact.name}?</T>
      <Chips>
        <Chip label="Tomorrow" onPress={() => schedule(addDays(today(), 1))} testID="fu-tomorrow" />
        <Chip label="In 3 days" onPress={() => schedule(addDays(today(), 3))} testID="fu-3days" />
        <Chip label="Next week" onPress={() => schedule(addDays(today(), 7))} testID="fu-week" />
      </Chips>
      <Row style={{ alignItems: 'flex-end' }}>
        <View style={{ flex: 1 }}><Field label="Or pick a date" value={date} onChangeText={setDate} placeholder="YYYY-MM-DD" testID="fu-date" /></View>
        <View style={{ flex: 1 }}><Field label="Time (optional)" value={time} onChangeText={setTime} placeholder="HH:MM" /></View>
      </Row>
      <Row>
        <Button small label="Set this date" onPress={() => schedule(date)} busy={busy} testID="fu-custom" />
        <Button small variant="ghost" label="Skip for now" onPress={onDone} />
      </Row>
    </View>
  );
}

/** Pick which contact a task, meeting or follow-up is about (optional). */
export function ContactPicker({ value, onChange, contacts }: { value: string | null; onChange: (id: string | null) => void; contacts: Contact[] }) {
  const [q, setQ] = useState('');
  const chosen = contacts.find((c) => c.id === value) ?? null;
  if (chosen) {
    return (
      <Row style={{ backgroundColor: colors.accentSoft, borderRadius: 10, padding: 10 }}>
        <T style={{ flex: 1 }} testID="picked-contact">👤 {chosen.name}{chosen.company ? ` · ${chosen.company}` : ''}</T>
        <Pressable onPress={() => onChange(null)}><T small bold style={{ color: colors.bad }}>Remove</T></Pressable>
      </Row>
    );
  }
  const t = q.trim().toLowerCase();
  const matches = t ? contacts.filter((c) => `${c.name} ${c.company ?? ''} ${c.phone ?? ''}`.toLowerCase().includes(t)).slice(0, 6) : [];
  return (
    <View>
      {contacts.length
        ? <Field placeholder="Who is it with? Type a name (optional)" value={q} onChangeText={setQ} testID="contact-search" />
        : <Field placeholder="No contacts yet. Add one with the Contact button above." value={q} onChangeText={setQ} editable={false} testID="contact-search" />}
      {matches.length ? <Chips>{matches.map((c) => <Chip key={c.id} label={c.name} onPress={() => { onChange(c.id); setQ(''); }} />)}</Chips> : null}
      {t && !matches.length ? <T small mut>No contact matches “{q}”.</T> : null}
    </View>
  );
}
