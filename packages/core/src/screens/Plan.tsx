import React, { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useApp, useLoad } from '../app/AppContext';
import { ApiError, type Contact, type Slot } from '../data/api';
import { isValidTime, niceDate, today } from '../logic/dates';
import { addDays, time12 } from '../logic/engine';
import { colors } from '../theme';
import { Badge, Button, Card, Field, Row, SectionTitle, StatusBadge, T } from '../ui/kit';
import { VoiceField } from '../ui/forms';

/** Which contact (if any) each planned block is about, through the backlog item it came from. */
export function useSlotContacts() {
  const items = useLoad((a) => a.inbox(true));
  const contacts = useLoad((a) => a.contacts());
  const byId = new Map((contacts.data ?? []).map((c) => [c.id, c]));
  const byItem = new Map<string, Contact>();
  for (const i of items.data ?? []) if (i.contact_id && byId.has(i.contact_id)) byItem.set(i.id, byId.get(i.contact_id)!);
  return (s: Slot) => (s.inbox_item_id ? byItem.get(s.inbox_item_id) ?? null : null);
}

export function PlanScreen() {
  const { api, changed, showToast, planDate } = useApp();
  const [date, setDate] = useState(planDate ?? today());
  useEffect(() => { if (planDate) setDate(planDate); }, [planDate]);
  const contactOf = useSlotContacts();
  const plan = useLoad((a) => a.plan(date).catch((e) => { if (e instanceof ApiError && e.status === 404) return { id: null, plan_date: date, slots: [] }; throw e; }), [date]);
  const history = useLoad((a) => a.history());
  const [newText, setNewText] = useState('');
  const [newTime, setNewTime] = useState('');

  async function addSlot() {
    if (!newText.trim()) return;
    if (newTime && !isValidTime(newTime)) return showToast('Time should look like 14:30');
    const slot = await api.addSlot(date, { text: newText.trim(), start_time: newTime || undefined });
    setNewText(''); setNewTime(''); changed();
    showToast(`Added at ${time12(slot.start_time)}. Tap Edit on it to change the details.`);
  }
  async function closeDay() {
    try {
      const r = await api.closeDay(date);
      showToast(`Day closed: ${r.done_count} of ${r.planned_count} done, ${r.not_done_count} moved back to the waiting list`);
      changed();
    } catch (e) { showToast((e as Error).message); }
  }

  return (
    <>
      <Card>
        <Row style={{ justifyContent: 'space-between' }}>
          <Button small variant="secondary" label="‹ Prev" onPress={() => setDate(addDays(date, -1))} />
          <Pressable onPress={() => setDate(today())}><T bold>{date === today() ? 'Today' : niceDate(date)}</T></Pressable>
          <Button small variant="secondary" label="Next ›" onPress={() => setDate(addDays(date, 1))} />
        </Row>
        {plan.error ? <T small style={{ color: colors.bad }}>{plan.error}</T> : null}
        {plan.data && plan.data.slots.length === 0 ? <T small mut>Nothing planned for this day yet.</T> : null}
        {plan.data?.slots.map((s) => <SlotRow key={s.id} slot={s} contact={contactOf(s)} />)}
      </Card>

      <Card>
        <SectionTitle>Add something not in your list</SectionTitle>
        <T small mut>For a last-minute item on this day, without going through Create first.</T>
        <Row>
          <View style={{ flex: 2 }}><VoiceField placeholder="What" value={newText} onChangeText={setNewText} testID="new-slot-text" /></View>
          <View style={{ flex: 1 }}><Field placeholder="HH:MM" value={newTime} onChangeText={setNewTime} /></View>
        </Row>
        <Button variant="secondary" label="Add block" onPress={addSlot} />
        <Button variant="ghost" label="Close this day (move unfinished to backlog)" onPress={closeDay} />
      </Card>

      <Card>
        <SectionTitle>History (last 60 days)</SectionTitle>
        {history.data?.length === 0 ? <T small mut>No history yet. Close out a day to start tracking.</T> : null}
        {history.data?.map((h) => {
          const pct = h.planned_count ? Math.round((h.done_count / h.planned_count) * 100) : 0;
          return (
            <View key={h.plan_date} style={{ gap: 4, marginBottom: 6 }}>
              <Row style={{ justifyContent: 'space-between' }}>
                <T small>{niceDate(h.plan_date)}</T>
                <T small bold>{pct}% · {h.done_count}/{h.planned_count} done</T>
              </Row>
              <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.panel2 }}>
                <View style={{ height: 6, borderRadius: 3, width: `${pct}%`, backgroundColor: pct >= 70 ? colors.good : pct >= 40 ? colors.amber : colors.bad }} />
              </View>
            </View>
          );
        })}
      </Card>
    </>
  );
}

export function SlotRow({ slot, contact, children }: { slot: Slot; contact?: Contact | null; children?: React.ReactNode }) {
  const { api, changed, services } = useApp();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(slot.text);
  const [start, setStart] = useState(slot.start_time);
  const [end, setEnd] = useState(slot.end_time);
  const fixed = slot.origin === 'calendar';

  async function save() {
    if (!isValidTime(start) || !isValidTime(end)) return;
    await api.updateSlot(slot.id, { text, start_time: start, end_time: end });
    setEditing(false); changed();
  }
  async function remove() {
    if (services.confirm && !(await services.confirm(`Delete "${slot.text}"?`))) return;
    await api.deleteSlot(slot.id); changed();
  }

  return (
    <View testID={`slot-${slot.id}`} style={{ borderBottomWidth: 1, borderColor: colors.border, paddingVertical: 10, gap: 4,
      borderLeftWidth: slot.priority === 1 ? 3 : 0, borderLeftColor: colors.bad, paddingLeft: slot.priority === 1 ? 8 : 0 }}>
      <Row>
        <T small bold mut style={{ width: 128 }}>{time12(slot.start_time)} – {time12(slot.end_time)}</T>
        <Badge kind={fixed ? 'calendar' : slot.type} />
        {!fixed && slot.priority === 1 ? <T small bold style={{ color: colors.bad }}>high</T> : null}
        {!fixed && slot.priority === 3 ? <T small bold mut>low</T> : null}
        {slot.recurring ? <T small bold style={{ color: colors.accent }}>daily</T> : null}
      </Row>
      {editing ? (
        <>
          <VoiceField value={text} onChangeText={setText} testID="edit-slot-text" />
          <Row>
            <View style={{ flex: 1 }}><Field label="Start" value={start} onChangeText={setStart} /></View>
            <View style={{ flex: 1 }}><Field label="End" value={end} onChangeText={setEnd} /></View>
          </Row>
          <Row><Button small label="Save" onPress={save} /><Button small variant="ghost" label="Cancel" onPress={() => setEditing(false)} /></Row>
        </>
      ) : (
        <>
          <T>{slot.text}</T>
          {!fixed && slot.rollover_count ? <T small bold style={{ color: slot.rollover_count >= 2 ? colors.bad : colors.amber }}>{slot.rollover_count >= 2 ? `rolled over ${slot.rollover_count}×` : 'rolled over once'}</T> : null}
          {contact ? (
            <Row style={{ flexWrap: 'wrap' }}>
              <T small>👤 {contact.name}{contact.company ? ` · ${contact.company}` : ''}</T>
              {contact.phone ? <Pressable onPress={() => services.phone.call(contact.phone!.replace(/\s+/g, ''))}><T small bold style={{ color: colors.accent }}>📞 {contact.phone}</T></Pressable> : null}
            </Row>
          ) : null}
          {slot.status !== 'scheduled' ? <StatusBadge status={slot.status} /> : null}
          {slot.comment ? <T small mut>“{slot.comment}”</T> : null}
          {!fixed ? (
            <Row>
              <Pressable onPress={() => setEditing(true)}><T small bold style={{ color: colors.accent }}>Edit</T></Pressable>
              <Pressable onPress={remove}><T small bold style={{ color: colors.bad }}>Delete</T></Pressable>
            </Row>
          ) : null}
        </>
      )}
      {children}
    </View>
  );
}
