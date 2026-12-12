import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useApp } from '../app/AppContext';
import type { Me } from '../data/api';
import { isValidTime } from '../logic/dates';
import { myCardVCard } from '../logic/contacts';
import { time12 } from '../logic/engine';
import { PhoneField } from '../ui/forms';
import { QrCode } from '../ui/QrCode';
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
  const [showQr, setShowQr] = useState(false);
  const [sound, setSound] = useState(me!.notify_sound || 'chime');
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
      setMe(await api.updateMe({ ...f, lunch_dur_min: Number(lunchDur) || 0, reminder_lead_min: Number(lead) || 15, notify_sound: sound, ...extra }));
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

  async function testPush() {
    try {
      const r = await api.testPush();
      showToast(r.sent ? `Test sent to ${r.sent} device${r.sent > 1 ? 's' : ''}` : 'No device is set up for push yet. Turn on Push on this device first.');
    } catch (e) { showToast((e as Error).message); }
  }

  const tf = (k: keyof Form, label: string) => {
    const v = String(f[k] ?? '');
    return (
      <View style={{ flex: 1 }}>
        <Field label={label} value={v} onChangeText={set(k)} placeholder="HH:MM" />
        {isValidTime(v) ? <T small mut style={{ marginTop: -4 }}>{time12(v)}</T> : null}
      </View>
    );
  };

  return (
    <>
      <Card>
        <SectionTitle>You</SectionTitle>
        <Field label="Name" value={f.name} onChangeText={set('name')} />
        <PhoneField label="Phone (shown on your card)" value={f.phone ?? null} onChange={(v) => setF({ ...f, phone: v })} />
        <T small mut>Logged in with {me!.phone ?? me!.email}</T>
      </Card>
      <InstallCard />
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
        <T small bold mut>Remind me before a task starts</T>
        <Chips>{['5', '15', '30'].map((m) => <Chip key={m} label={`${m} min`} on={lead === m} onPress={() => setLead(m)} />)}</Chips>
        <Row>{tf('quiet_start', 'Quiet from')}{tf('quiet_end', 'Quiet until')}</Row>
        <T small bold mut>Sound</T>
        <Chips>{[['chime', 'Chime'], ['bell', 'Bell'], ['none', 'Silent']].map(([k, l]) => <Chip key={k} label={l} on={sound === k} onPress={() => setSound(k)} />)}</Chips>
        <Button small variant="secondary" label="Send a test notification" onPress={testPush} testID="test-push" />
        <T small mut>No reminders are sent in quiet hours. Push needs to be turned on on each phone or browser.</T>
      </Card>
      <Card>
        <SectionTitle>My digital card</SectionTitle>
        <T small mut>Share your details at a conference without a visiting card: they scan the QR code and you're saved straight into their Contacts. Uses your name and phone above.</T>
        <Field label="Company" value={f.card_company ?? ''} onChangeText={set('card_company')} />
        <Field label="Title" value={f.card_title ?? ''} onChangeText={set('card_title')} />
        <Field label="Email on card" value={f.card_email ?? ''} onChangeText={set('card_email')} autoCapitalize="none" />
        <Field label="LinkedIn (optional)" value={f.card_linkedin ?? ''} onChangeText={set('card_linkedin')} autoCapitalize="none" placeholder="linkedin.com/in/yourname" />
        <Button variant="secondary" label={showQr ? 'Hide my QR code' : 'Show my QR code'} onPress={() => setShowQr(!showQr)} testID="show-qr" />
        {showQr ? (
          <View style={{ alignItems: 'center', gap: 6 }}>
            <QrCode testID="my-qr" text={myCardVCard({ ...f, email: me!.email })} />
            <T bold center>{f.name}</T>
            <T small mut center>{[f.card_title, f.card_company].filter(Boolean).join(' · ')}</T>
            <T small mut center>{[f.phone, f.card_email || me!.email].filter(Boolean).join(' · ')}</T>
            {f.card_linkedin ? <T small mut center>{f.card_linkedin}</T> : null}
            <T small mut center>Save settings to keep these details.</T>
          </View>
        ) : null}
      </Card>
      {err ? <T small bold style={{ color: colors.bad }}>{err}</T> : null}
      <Button label="Save settings" onPress={() => save()} busy={busy} testID="save-settings" />
      <Button variant="secondary" label="Sign out" onPress={signOut} />
      <T testID="app-version" small mut center>PlanAhead · version {services.version}</T>
    </>
  );
}

/** Add the browser app to the home screen (browser only). */
function InstallCard() {
  const { services } = useApp();
  const inst = services.install;
  const [state, setState] = useState(inst?.state() ?? 'manual');
  useEffect(() => inst?.onChange(() => setState(inst.state())), [inst]);
  if (!inst) return null;
  const tip = {
    installed: 'Already installed on this device ✓',
    available: 'Add PlanAhead to your home screen for one-tap access and reminders.',
    ios: 'On iPhone: tap the Share icon in Safari, then "Add to Home Screen".',
    manual: 'Open the browser menu and choose "Install app" or "Add to Home Screen".',
  }[state];
  return (
    <Card>
      <SectionTitle>Install PlanAhead</SectionTitle>
      <T small mut>{tip}</T>
      {state === 'available' ? <Button label="Install app" onPress={() => inst.prompt()} /> : null}
    </Card>
  );
}
