import React, { useState } from 'react';
import { View } from 'react-native';
import { useApp } from '../app/AppContext';
import type { Me } from '../data/api';
import { isValidTime } from '../logic/dates';
import { colors } from '../theme';
import { Button, Card, Chip, Chips, Field, Row, SectionTitle, T } from '../ui/kit';

type Form = Pick<Me, 'name' | 'phone' | 'work_start' | 'work_end' | 'lunch_start' | 'auto_generate_time' | 'quiet_start' | 'quiet_end' | 'card_company' | 'card_title' | 'card_email' | 'card_linkedin'>;
const TIME_FIELDS: Array<keyof Form> = ['work_start', 'work_end', 'lunch_start', 'auto_generate_time', 'quiet_start', 'quiet_end'];

export function Settings() {
  const { api, me, setMe, showToast, signOut, services } = useApp();
  const [f, setF] = useState<Form>({
    name: me!.name, phone: me!.phone, work_start: me!.work_start, work_end: me!.work_end, lunch_start: me!.lunch_start,
    auto_generate_time: me!.auto_generate_time, quiet_start: me!.quiet_start, quiet_end: me!.quiet_end,
    card_company: me!.card_company, card_title: me!.card_title, card_email: me!.card_email, card_linkedin: me!.card_linkedin,
  });
  const [lunchDur, setLunchDur] = useState(String(me!.lunch_dur_min));
  const [lead, setLead] = useState(String(me!.reminder_lead_min));
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pin, setPin] = useState('');
  async function changePin() {
    try { await api.setPin(pin); setPin(''); showToast('PIN changed'); } catch (e) { showToast((e as Error).message); }
  }
  const set = (k: keyof Form) => (v: string) => setF({ ...f, [k]: v });

  async function save(extra: Partial<Me> = {}) {
    setErr(null);
    const bad = TIME_FIELDS.find((k) => !isValidTime(String(f[k] ?? '')));
    if (bad) return setErr('Times should look like 09:00 or 18:30.');
    setBusy(true);
    try {
      setMe(await api.updateMe({ ...f, lunch_dur_min: Number(lunchDur) || 0, reminder_lead_min: Number(lead) || 15, ...extra }));
      showToast('Settings saved');
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  async function togglePush() {
    if (!me!.notify_push && services.notifications) {
      const reg = await services.notifications.register(null);
      if (!reg) return showToast('Notifications were not allowed');
      await api.registerDevice(reg);
    }
    await save({ notify_push: !me!.notify_push });
  }

  const tf = (k: keyof Form, label: string) => <View style={{ flex: 1 }}><Field label={label} value={String(f[k] ?? '')} onChangeText={set(k)} placeholder="HH:MM" /></View>;

  return (
    <>
      <Card>
        <SectionTitle>You</SectionTitle>
        <Field label="Name" value={f.name} onChangeText={set('name')} />
        <Field label="Phone" value={f.phone ?? ''} onChangeText={set('phone')} keyboardType="phone-pad" />
        <T small mut>Logged in with {me!.phone ?? me!.email}</T>
      </Card>
      <Card>
        <SectionTitle>Log-in PIN</SectionTitle>
        <T small mut>4 to 6 numbers. You type it with your mobile number to log in.</T>
        <Field testID="change-pin" label="New PIN" value={pin} onChangeText={(t) => setPin(t.replace(/\D/g, '').slice(0, 6))} keyboardType="number-pad" secureTextEntry maxLength={6} />
        <Button variant="secondary" small label="Change PIN" disabled={pin.length < 4} onPress={changePin} />
      </Card>
      <Card>
        <SectionTitle>Work hours</SectionTitle>
        <Row>{tf('work_start', 'Start')}{tf('work_end', 'End')}</Row>
        <Row>{tf('lunch_start', 'Lunch')}<View style={{ flex: 1 }}><Field label="Lunch minutes" value={lunchDur} onChangeText={setLunchDur} keyboardType="number-pad" /></View></Row>
        <Row>{tf('auto_generate_time', 'Plan tomorrow at')}<View style={{ flex: 1 }} /></Row>
      </Card>
      <Card>
        <SectionTitle>Reminders</SectionTitle>
        <Chips>
          <Chip label="Push" on={me!.notify_push} onPress={togglePush} />
          <Chip label="Email" on={me!.notify_email} onPress={() => save({ notify_email: !me!.notify_email })} />
        </Chips>
        <Row>
          <View style={{ flex: 1 }}><Field label="Minutes before" value={lead} onChangeText={setLead} keyboardType="number-pad" /></View>
          {tf('quiet_start', 'Quiet from')}{tf('quiet_end', 'Quiet until')}
        </Row>
      </Card>
      <Card>
        <SectionTitle>My card</SectionTitle>
        <Field label="Company" value={f.card_company ?? ''} onChangeText={set('card_company')} />
        <Field label="Title" value={f.card_title ?? ''} onChangeText={set('card_title')} />
        <Field label="Email on card" value={f.card_email ?? ''} onChangeText={set('card_email')} autoCapitalize="none" />
        <Field label="LinkedIn" value={f.card_linkedin ?? ''} onChangeText={set('card_linkedin')} autoCapitalize="none" />
      </Card>
      {err ? <T small bold style={{ color: colors.bad }}>{err}</T> : null}
      <Button label="Save settings" onPress={() => save()} busy={busy} testID="save-settings" />
      <Button variant="secondary" label="Sign out" onPress={signOut} />
      <T testID="app-version" small mut center>PlanAhead · version {services.version}</T>
    </>
  );
}
