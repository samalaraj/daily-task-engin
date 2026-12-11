import React, { useEffect, useState } from 'react';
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
        <T small mut>Signed in as {me!.email}</T>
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
      <VoiceCard />
      {err ? <T small bold style={{ color: colors.bad }}>{err}</T> : null}
      <Button label="Save settings" onPress={() => save()} busy={busy} testID="save-settings" />
      <Button variant="secondary" label="Sign out" onPress={signOut} />
      <T small mut center>PlanAhead {services.version}</T>
    </>
  );
}

/** Talk's settings: reading answers aloud, and the small AI on this device (same card as SamalaCare). */
function VoiceCard() {
  const { services, settings, setSetting, serverUrl } = useApp();
  const ai = services.ai;
  const [state, setState] = useState<'checking' | 'missing' | 'downloading' | 'ready' | 'unsupported'>('checking');
  const [reason, setReason] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  useEffect(() => {
    if (!ai) return;
    ai.supported().then((s) => {
      if (!s.ok) { setState('unsupported'); setReason(s.reason ?? null); return; }
      return ai.status().then(setState);
    }).catch((e) => { setState('unsupported'); setReason((e as Error).message); });
  }, [ai]);
  const download = async () => {
    if (!ai) return;
    setReason(null);
    setState('downloading');
    try { await ai.download(serverUrl, setProgress); setState('ready'); setSetting('aiEnabled', true); }
    catch (e) { setState('missing'); setReason(e instanceof Error ? e.message : 'Download failed. Please try again.'); }
  };
  const remove = async () => { await ai?.remove(); setState('missing'); };
  const where = services.platform === 'web' ? 'in this browser' : 'on this phone';
  return (
    <Card testID="voice-card">
      <SectionTitle>Talk</SectionTitle>
      <Chips><Chip testID="read-aloud" label="Read answers aloud" on={settings.readAloud} onPress={() => setSetting('readAloud', !settings.readAloud)} /></Chips>
      <T small bold>{`Small AI ${where}`}</T>
      {!ai || state === 'unsupported' ? (
        <T small mut>{reason ?? `The small AI can't run ${where}. Talk still works: it is understood by the built-in reader.`}</T>
      ) : state === 'checking' ? <T small mut>Checking…</T>
      : state === 'missing' ? (
        <>
          <T small mut>{services.platform === 'web'
            ? `Talk understands you better with Google's Gemma AI running on this computer. Download it once (${ai.downloadLabel}); it stays in this browser and then works with no internet. Nothing you say leaves the computer.`
            : `Talk understands you better with Google's Gemma AI running on this phone. Download it once over Wi-Fi (${ai.downloadLabel}); then it works with no internet. Nothing you say leaves the phone.`}</T>
          <Button testID="ai-download" variant="secondary" label={services.platform === 'web' ? 'Download the small AI' : 'Download on Wi-Fi'} onPress={download} />
        </>
      ) : state === 'downloading' ? <T small>{`Downloading… ${Math.round(progress * 100)}%`}</T>
      : (
        <>
          <Chips><Chip testID="ai-enabled" label="Use the small AI for Talk" on={settings.aiEnabled} onPress={() => setSetting('aiEnabled', !settings.aiEnabled)} /></Chips>
          <Button small variant="danger" label="Remove the small AI" onPress={remove} />
        </>
      )}
      {reason && state === 'missing' ? <T small bold style={{ color: colors.bad }}>{reason}</T> : null}
      <T small mut>If the AI is slow or unsure, Talk uses the built-in reader instead, and you always check before anything is saved.</T>
    </Card>
  );
}
