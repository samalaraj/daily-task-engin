import React, { useState } from 'react';
import { View } from 'react-native';
import { useApp, useLoad } from '../app/AppContext';
import { ApiError, type OutcomeRequest, type Slot } from '../data/api';
import { isValidDate, isValidTime, niceDate, today } from '../logic/dates';
import { addDays, time12, timeToMin } from '../logic/engine';
import { colors } from '../theme';
import { Button, Card, Chip, Chips, Field, Row, SectionTitle, T } from '../ui/kit';
import { SlotRow } from './Plan';

const OUTCOMES: Array<[OutcomeRequest['outcome'], string]> = [
  ['done', 'Done'], ['not_done', 'Not done'], ['no_answer', 'No answer'], ['needs_followup', 'Follow up'], ['meeting_set', 'Meeting set'],
];

export function Today() {
  const date = today();
  const plan = useLoad((a) => a.plan(date).catch((e) => { if (e instanceof ApiError && e.status === 404) return { id: null, plan_date: date, slots: [] }; throw e; }));
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const slots = plan.data?.slots ?? [];
  const open = slots.filter((s) => s.status === 'scheduled' && s.origin !== 'calendar');
  const doneCount = slots.filter((s) => s.status === 'done').length;
  const current = slots.find((s) => timeToMin(s.start_time) <= nowMin && nowMin < timeToMin(s.end_time));

  return (
    <>
      <Card>
        <T title>{niceDate(date)}</T>
        <T mut>{doneCount} done · {open.length} still open</T>
        {current ? <T small bold style={{ color: colors.accent }}>Now: {current.text} (until {time12(current.end_time)})</T> : null}
      </Card>
      <Card>
        <SectionTitle>Today's plan</SectionTitle>
        {plan.error ? <T small style={{ color: colors.bad }}>{plan.error}</T> : null}
        {slots.length === 0 && !plan.loading ? <T small mut>Nothing planned today. Add a task with a day, and it lands here.</T> : null}
        {slots.map((s) => <SlotRow key={s.id} slot={s}>{s.origin !== 'calendar' ? <OutcomePanel slot={s} /> : null}</SlotRow>)}
      </Card>
    </>
  );
}

function OutcomePanel({ slot }: { slot: Slot }) {
  const { api, changed, showToast } = useApp();
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<OutcomeRequest['outcome'] | null>(null);
  const [comment, setComment] = useState(slot.comment ?? '');
  const [fuDate, setFuDate] = useState(addDays(today(), 1));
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
      <Chips>{OUTCOMES.map(([o, l]) => <Chip key={o} label={l} on={pick === o} onPress={() => setPick(o)} testID={`outcome-${o}`} />)}</Chips>
      {needsDate ? (
        <Row>
          <View style={{ flex: 1 }}><Field label="When" value={fuDate} onChangeText={setFuDate} placeholder="YYYY-MM-DD" /></View>
          <View style={{ flex: 1 }}><Field label="Time (optional)" value={fuTime} onChangeText={setFuTime} placeholder="HH:MM" /></View>
        </Row>
      ) : null}
      <Field placeholder="Note (optional)" value={comment} onChangeText={setComment} />
      {err ? <T small bold style={{ color: colors.bad }}>{err}</T> : null}
      <Row>
        <Button small label="Save" onPress={save} disabled={!pick} testID="outcome-save" />
        <Button small variant="ghost" label="Cancel" onPress={() => setOpen(false)} />
      </Row>
    </View>
  );
}
