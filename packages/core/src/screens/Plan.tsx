import React, { useState } from 'react';
import { Pressable, View } from 'react-native';
import { useApp, useLoad } from '../app/AppContext';
import { ApiError, type Slot } from '../data/api';
import { isValidTime, niceDate, today } from '../logic/dates';
import { addDays, time12 } from '../logic/engine';
import { colors } from '../theme';
import { Badge, Button, Card, Field, Row, SectionTitle, StatusBadge, T } from '../ui/kit';

export function PlanScreen() {
  const { api, changed, showToast } = useApp();
  const [date, setDate] = useState(today());
  const plan = useLoad((a) => a.plan(date).catch((e) => { if (e instanceof ApiError && e.status === 404) return { id: null, plan_date: date, slots: [] }; throw e; }), [date]);
  const history = useLoad((a) => a.history());
  const [newText, setNewText] = useState('');
  const [newTime, setNewTime] = useState('');

  async function addSlot() {
    if (!newText.trim()) return;
    if (newTime && !isValidTime(newTime)) return showToast('Time should look like 14:30');
    await api.addSlot(date, { text: newText.trim(), start_time: newTime || undefined });
    setNewText(''); setNewTime(''); changed();
  }
  async function closeDay() {
    const r = await api.closeDay(date);
    showToast(`Closed: ${r.done_count} of ${r.planned_count} done, ${r.not_done_count} moved to the backlog`);
    changed();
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
        {plan.data?.slots.map((s) => <SlotRow key={s.id} slot={s} />)}
      </Card>

      <Card>
        <SectionTitle>Add a block to this day</SectionTitle>
        <Row>
          <View style={{ flex: 2 }}><Field placeholder="What" value={newText} onChangeText={setNewText} /></View>
          <View style={{ flex: 1 }}><Field placeholder="HH:MM" value={newTime} onChangeText={setNewTime} /></View>
        </Row>
        <Button variant="secondary" label="Add block" onPress={addSlot} />
        <Button variant="ghost" label="Close this day (move unfinished to backlog)" onPress={closeDay} />
      </Card>

      <Card>
        <SectionTitle>Last days</SectionTitle>
        {history.data?.length === 0 ? <T small mut>Days you close show here.</T> : null}
        {history.data?.slice(0, 14).map((h) => (
          <Row key={h.plan_date} style={{ justifyContent: 'space-between' }}>
            <T small>{niceDate(h.plan_date)}</T>
            <T small bold>{h.planned_count ? Math.round((h.done_count / h.planned_count) * 100) : 0}% · {h.done_count}/{h.planned_count}</T>
          </Row>
        ))}
      </Card>
    </>
  );
}

export function SlotRow({ slot, children }: { slot: Slot; children?: React.ReactNode }) {
  const { api, changed } = useApp();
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
  async function remove() { await api.deleteSlot(slot.id); changed(); }

  return (
    <View testID={`slot-${slot.id}`} style={{ borderBottomWidth: 1, borderColor: colors.border, paddingVertical: 10, gap: 4,
      borderLeftWidth: slot.priority === 1 ? 3 : 0, borderLeftColor: colors.bad, paddingLeft: slot.priority === 1 ? 8 : 0 }}>
      <Row>
        <T small bold mut style={{ width: 128 }}>{time12(slot.start_time)} – {time12(slot.end_time)}</T>
        <Badge kind={fixed ? 'calendar' : slot.type} />
      </Row>
      {editing ? (
        <>
          <Field value={text} onChangeText={setText} />
          <Row>
            <View style={{ flex: 1 }}><Field label="Start" value={start} onChangeText={setStart} /></View>
            <View style={{ flex: 1 }}><Field label="End" value={end} onChangeText={setEnd} /></View>
          </Row>
          <Row><Button small label="Save" onPress={save} /><Button small variant="ghost" label="Cancel" onPress={() => setEditing(false)} /></Row>
        </>
      ) : (
        <>
          <T>{slot.text}{slot.rollover_count ? <T small style={{ color: colors.amber }}>{`  ↻${slot.rollover_count}`}</T> : null}</T>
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
