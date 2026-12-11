import React, { useState } from 'react';
import { Pressable, View } from 'react-native';
import { useApp, useLoad } from '../app/AppContext';
import type { InboxItem } from '../data/api';
import { isValidDate, isValidTime, niceDate, today } from '../logic/dates';
import { addDays, time12, type ItemType } from '../logic/engine';
import { colors } from '../theme';
import { Badge, Button, Card, Chip, Chips, Field, Row, SectionTitle, T } from '../ui/kit';

const TYPES: ItemType[] = ['task', 'meeting', 'followup'];
const DURATIONS = [15, 30, 45, 60, 90];

export function Create() {
  const { api, changed, showToast } = useApp();
  const [text, setText] = useState('');
  const [type, setType] = useState<ItemType>('task');
  const [dur, setDur] = useState(30);
  const [priority, setPriority] = useState(2);
  const [date, setDate] = useState(today());
  const [time, setTime] = useState('');
  const [recurring, setRecurring] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const backlog = useLoad((a) => a.inbox());

  async function add() {
    setErr(null);
    if (!text.trim()) return setErr('Say what needs doing.');
    if (date && !isValidDate(date)) return setErr('Date should look like 2026-12-11.');
    if (time && !isValidTime(time)) return setErr('Time should look like 14:30.');
    setBusy(true);
    try {
      const r = await api.addItem({
        text: text.trim(), type, duration_min: dur, priority, scheduled_for: date || null, preferred_time: time || null, recurring,
      });
      showToast(r.placed_slot ? `Added to ${niceDate(date)} at ${time12(r.placed_slot.start_time)}` : date ? "Saved. That day is full, so it's in the backlog." : 'Saved to the backlog');
      setText(''); setTime('');
      changed();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <>
      <Card>
        <SectionTitle>New task</SectionTitle>
        <Field testID="task-text" placeholder="e.g. Call Suresh about the quote" value={text} onChangeText={setText} />
        <Chips>{TYPES.map((t) => <Chip key={t} label={t === 'followup' ? 'Follow-up' : t[0].toUpperCase() + t.slice(1)} on={type === t} onPress={() => setType(t)} />)}</Chips>
        <T small bold mut>How long</T>
        <Chips>{DURATIONS.map((d) => <Chip key={d} label={`${d} min`} on={dur === d} onPress={() => setDur(d)} />)}</Chips>
        <T small bold mut>Priority</T>
        <Chips>
          {[[1, 'High'], [2, 'Normal'], [3, 'Low']].map(([p, l]) => <Chip key={p} label={l as string} on={priority === p} onPress={() => setPriority(p as number)} />)}
        </Chips>
        <T small bold mut>Day</T>
        <Chips>
          <Chip label="Today" on={date === today()} onPress={() => setDate(today())} />
          <Chip label="Tomorrow" on={date === addDays(today(), 1)} onPress={() => setDate(addDays(today(), 1))} />
          <Chip label="Backlog" on={!date} onPress={() => setDate('')} />
        </Chips>
        <Row>
          <View style={{ flex: 1 }}><Field label="Date" placeholder="YYYY-MM-DD" value={date} onChangeText={setDate} /></View>
          <View style={{ flex: 1 }}><Field label="Time (optional)" placeholder="HH:MM" value={time} onChangeText={setTime} /></View>
        </Row>
        <Chips><Chip label="Repeats every day" on={recurring} onPress={() => setRecurring(!recurring)} /></Chips>
        {err ? <T small bold style={{ color: colors.bad }}>{err}</T> : null}
        <Button testID="add-task" label="Add" onPress={add} busy={busy} />
      </Card>

      <Card>
        <SectionTitle>Backlog ({backlog.data?.length ?? 0})</SectionTitle>
        {backlog.error ? <T small style={{ color: colors.bad }}>{backlog.error}</T> : null}
        {backlog.data?.length === 0 ? <T small mut>Nothing waiting. Items without a day, or that didn't fit, show here and are placed in the evening sweep.</T> : null}
        {backlog.data?.map((it) => <BacklogRow key={it.id} item={it} />)}
      </Card>
    </>
  );
}

function BacklogRow({ item }: { item: InboxItem }) {
  const { api, changed, showToast } = useApp();
  const placeToday = async () => {
    const r = await api.updateItem(item.id, { scheduled_for: today() });
    showToast(r.placed_slot ? `Placed at ${time12(r.placed_slot.start_time)}` : 'Today is full');
    changed();
  };
  const remove = async () => { await api.deleteItem(item.id); changed(); };
  return (
    <View style={{ borderBottomWidth: 1, borderColor: colors.border, paddingVertical: 10, gap: 4 }}>
      <Row>
        <Badge kind={item.type} />
        <T style={{ flex: 1 }}>{item.text}</T>
      </Row>
      <T small mut>
        {item.duration_min} min{item.priority === 1 ? ' · high priority' : item.priority === 3 ? ' · low' : ''}
        {item.scheduled_for ? ` · for ${niceDate(item.scheduled_for)}` : ''}{item.rollover_count ? ` · slipped ${item.rollover_count}×` : ''}
      </T>
      <Row>
        <Pressable onPress={placeToday}><T small bold style={{ color: colors.accent }}>Do today</T></Pressable>
        <Pressable onPress={remove}><T small bold style={{ color: colors.bad }}>Delete</T></Pressable>
      </Row>
    </View>
  );
}
