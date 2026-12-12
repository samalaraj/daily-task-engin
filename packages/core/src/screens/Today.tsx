import React, { useState } from 'react';
import { View } from 'react-native';
import { useApp, useLoad } from '../app/AppContext';
import { ApiError, type OutcomeRequest, type Slot } from '../data/api';
import { isValidDate, isValidTime, niceDate, today } from '../logic/dates';
import { addDays, time12, timeToMin } from '../logic/engine';
import { colors } from '../theme';
import { Button, Card, Chip, Chips, Field, Row, SectionTitle, T } from '../ui/kit';
import { VoiceField } from '../ui/forms';
import { SlotRow, useSlotContacts } from './Plan';

const OUTCOMES: Array<[OutcomeRequest['outcome'], string]> = [
  ['done', 'Done'], ['not_done', 'Not done'], ['no_answer', 'No answer'], ['needs_followup', 'Follow up'], ['meeting_set', 'Meeting set'],
];

export function Today() {
  const { api, changed, showToast, services } = useApp();
  const date = today();
  const contactOf = useSlotContacts();
  const plan = useLoad((a) => a.plan(date).catch((e) => { if (e instanceof ApiError && e.status === 404) return { id: null, plan_date: date, slots: [] }; throw e; }));
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const slots = plan.data?.slots ?? [];
  const own = slots.filter((s) => s.origin !== 'calendar');
  const open = own.filter((s) => s.status === 'scheduled');
  const doneCount = own.filter((s) => s.status === 'done').length;
  async function closeDay() {
    if (services.confirm && !(await services.confirm('Close out today? Anything not marked done moves back to your waiting list for tonight.'))) return;
    try {
      const r = await api.closeDay(date);
      showToast(`Day closed: ${r.done_count} done, ${r.not_done_count} moved back for tonight's sweep`);
      changed();
    } catch (e) { showToast((e as Error).message); }
  }
  const current = slots.find((s) => timeToMin(s.start_time) <= nowMin && nowMin < timeToMin(s.end_time));

  return (
    <>
      <Card>
        <T title>{niceDate(date)}</T>
        <T mut>{own.length ? `${doneCount} of ${own.length} done · ${open.length} still open` : 'Nothing planned yet'}</T>
        {current ? <T small bold style={{ color: colors.accent }}>Now: {current.text} (until {time12(current.end_time)})</T> : null}
      </Card>
      <Card>
        <SectionTitle>Today's plan</SectionTitle>
        {plan.error ? <T small style={{ color: colors.bad }}>{plan.error}</T> : null}
        {slots.length === 0 && !plan.loading ? <T small mut>Nothing planned today. Add a task with a day, and it lands here.</T> : null}
        {slots.map((s) => <SlotRow key={s.id} slot={s} contact={contactOf(s)}>{s.origin !== 'calendar' ? <OutcomePanel slot={s} /> : null}</SlotRow>)}
      </Card>
      {own.length ? (
        <Card>
          <Button label="Close out day & roll over unfinished" onPress={closeDay} testID="close-day" />
          <T small mut>Tap when you're done for the day. Anything not marked done moves back to your waiting list for tonight's sweep.</T>
        </Card>
      ) : null}
    </>
  );
}

function OutcomePanel({ slot }: { slot: Slot }) {
  const { api, changed, showToast } = useApp();
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<OutcomeRequest['outcome'] | null>(null);
  const [comment, setComment] = useState(slot.comment ?? '');
  const [fuDate, setFuDate] = useState(addDays(today(), 3));
  const [fuTime, setFuTime] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const needsDate = pick === 'needs_followup' || pick === 'meeting_set';

  async function save() {
    if (!pick) return;
    setErr(null);
    if (needsDate && !isValidDate(fuDate)) return setErr('Pick a follow-up date.');
    if (fuTime && !isValidTime(fuTime)) return setErr('Time should look like 15:00.');
    try {
      const r = await api.outcome(slot.id, { outcome: pick, comment: comment || null, follow_up_date: needsDate ? fuDate : null, follow_up_time: needsDate ? fuTime || null : null });
      if (r.rescheduled_same_day && r.at) showToast(`Try again at ${time12(r.at)}`);
      else if (r.moved_to_backlog) showToast('No time left today, moved to the backlog');
      else if (needsDate) showToast(`Set for ${niceDate(fuDate)}`);
      else showToast('Saved');
      setOpen(false); changed();
    } catch (e) { setErr((e as Error).message); }
  }

  if (!open) {
    return <Button small variant={slot.status === 'scheduled' ? 'primary' : 'secondary'} style={{ alignSelf: 'flex-start' }}
      label={slot.status === 'scheduled' ? 'Update' : 'Change outcome'} onPress={() => setOpen(true)} testID={`update-${slot.id}`} />;
  }
  return (
    <View style={{ gap: 8, backgroundColor: colors.panel2, borderRadius: 12, padding: 10 }}>
      {slot.status !== 'scheduled' ? (
        <T small mut>Picking a different outcome replaces the current one, and removes what it made (a retry later today, or a follow-up), unless that has already moved on.</T>
      ) : null}
      <VoiceField placeholder="Note first (optional), e.g. travelling, call after 3 pm" value={comment} onChangeText={setComment} testID="outcome-note" />
      <Chips>{OUTCOMES.map(([o, l]) => <Chip key={o} label={l} on={pick === o} onPress={() => setPick(o)} testID={`outcome-${o}`} />)}</Chips>
      {needsDate ? (
        <Row>
          <View style={{ flex: 1 }}><Field label="When" value={fuDate} onChangeText={setFuDate} placeholder="YYYY-MM-DD" /></View>
          <View style={{ flex: 1 }}><Field label="Time (optional)" value={fuTime} onChangeText={setFuTime} placeholder="HH:MM" /></View>
        </Row>
      ) : null}
      {err ? <T small bold style={{ color: colors.bad }}>{err}</T> : null}
      <Row>
        <Button small label="Save" onPress={save} disabled={!pick} testID="outcome-save" />
        <Button small variant="ghost" label="Cancel" onPress={() => setOpen(false)} />
      </Row>
    </View>
  );
}
