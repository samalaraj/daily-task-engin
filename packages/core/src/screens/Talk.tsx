import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useApp } from '../app/AppContext';
import type { Contact, Slot } from '../data/api';
import { time12, type ItemType } from '../logic/engine';
import { interpretTalk } from '../logic/interpret';
import { describePlan, localDateStr, problemWith, showDate, showWhen, type AddAction, type ContactAction, type DoneAction, type VoiceAction } from '../logic/voice';
import { contactFor } from '../logic/contacts';
import { isValidDate, isValidTime } from '../logic/dates';
import { colors } from '../theme';
import { PhoneField, VoiceField } from '../ui/forms';
import { Badge, Button, Card, Chip, Chips, Field, Gap, Notice, Row, SectionTitle, T } from '../ui/kit';

/** Listening through the platform's speech service (phone or browser). Keeps going until stop. */
function useListen() {
  const { services } = useApp();
  const speech = services.speech;
  const [available, setAvailable] = useState<boolean | null>(speech ? null : false);
  const [listening, setListening] = useState(false);
  const [partial, setPartial] = useState('');
  const [error, setError] = useState<string | null>(null);
  const stopRef = useRef<(() => void) | null>(null);
  const gen = useRef(0);

  useEffect(() => { speech?.available().then(setAvailable).catch(() => setAvailable(false)); }, [speech]);
  useEffect(() => () => { gen.current++; stopRef.current?.(); }, []);

  const start = useCallback(async (onFinal: (text: string) => void) => {
    if (!speech) return;
    const my = ++gen.current;
    const live = <A extends unknown[]>(f: (...a: A) => void) => (...a: A) => { if (my === gen.current) f(...a); };
    setError(null);
    setPartial('');
    speech.stopSaying();
    try {
      setListening(true);
      stopRef.current = await speech.start({
        onPartial: live(setPartial),
        onFinal: live((t: string) => { setPartial(''); setListening(false); onFinal(t); }),
        onError: live((m: string) => { setError(m); setListening(false); }),
        onEnd: live(() => setListening(false)),
      });
    } catch (e) {
      setListening(false);
      setError(e instanceof Error ? e.message : 'Voice is not available. You can type instead.');
    }
  }, [speech]);

  /** Stop and use what was heard. */
  const stop = useCallback(() => { stopRef.current?.(); stopRef.current = null; }, []);
  /** Stop and throw away what was heard. */
  const cancel = useCallback(() => { gen.current++; stopRef.current?.(); stopRef.current = null; setListening(false); setPartial(''); }, []);
  return { available, listening, partial, error, start, stop, cancel };
}

type Mode = 'start' | 'busy' | 'review' | 'result';

/**
 * Talk: say it (or type it), see what was heard, fix anything, save. The same flow as SamalaCare.
 * Understanding happens on this device: the Light AI when it's downloaded, else the built-in reader.
 */
export function Talk() {
  const { api, services, settings, setSetting, closeTalk, changed } = useApp();
  const listen = useListen();
  const [mode, setMode] = useState<Mode>('start');
  const [said, setSaid] = useState('');
  const [typing, setTyping] = useState(false);
  const [actions, setActions] = useState<VoiceAction[]>([]);
  const [by, setBy] = useState<'ai' | 'reader'>('reader');
  const [editing, setEditing] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState('');
  const [slots, setSlots] = useState<Slot[]>([]);
  const ai = settings.aiEnabled ? services.ai ?? null : null;
  const where = services.platform === 'web' ? 'computer' : 'phone';

  const say = useCallback((text: string) => { if (settings.readAloud && text) services.speech?.say(text); }, [services, settings.readAloud]);
  const loadSlots = useCallback(async (date: string) => {
    try { return (await api.plan(date)).slots; } catch { return [] as Slot[]; }
  }, [api]);

  useEffect(() => { ai?.warmUp?.(); }, [ai]);
  useEffect(() => { loadSlots(localDateStr(new Date())).then(setSlots); }, [loadSlots]);

  const understand = async (text: string) => {
    text = text.trim();
    if (!text) return;
    setSaid(text);
    setMode('busy');
    setError(null);
    const now = new Date();
    const today = localDateStr(now);
    const todaySlots = await loadSlots(today);
    setSlots(todaySlots);
    const r = await interpretTalk(text, { now, slots: todaySlots }, ai);
    // Questions are answered straight away.
    const answered: VoiceAction[] = [];
    const spoken: string[] = [];
    for (const a of r.actions) {
      if (a.kind === 'ask') {
        const daySlots = a.date === today ? todaySlots : await loadSlots(a.date);
        const answer = describePlan(daySlots, a, now);
        spoken.push(answer);
        answered.push({ ...a, answer });
      } else answered.push(a);
    }
    setActions(answered);
    setBy(r.by);
    setEditing(null);
    setMode('review');
    if (spoken.length) say(spoken.join(' '));
    else if (answered.length) say(`I heard ${answered.length === 1 ? 'one thing' : `${answered.length} things`}. Check and save.`);
  };

  const startListening = () => { setTyping(false); listen.start(understand); };
  const typeInstead = () => { if (listen.partial) setSaid(listen.partial); listen.cancel(); setTyping(true); setMode('start'); };

  const saveable = actions.filter((a): a is AddAction | DoneAction | ContactAction =>
    a.kind === 'add' || a.kind === 'contact' || (a.kind === 'done' && !!a.slotId));

  const save = async () => {
    const now = new Date();
    if (saveable.some((a) => problemWith(a, now))) return setError('Fix or remove the items marked in red first.');
    setMode('busy');
    setError(null);
    const lines: string[] = [];
    let added = 0, done = 0, people = 0;
    const left = [...actions];
    let known: Contact[] = [];
    try { known = await api.contacts(); } catch { /* linking to a contact is a nice extra, not a must */ }
    // Contacts first, so "save Anil's number and call him tomorrow" links the call to Anil.
    const ordered = [...saveable.filter((a) => a.kind === 'contact'), ...saveable.filter((a) => a.kind !== 'contact')];
    for (const a of ordered) {
      try {
        if (a.kind === 'contact') {
          const c = await api.addContact({ name: a.name, phone: a.phone ?? '', company: a.company, email: a.email, notes: a.notes, photo_data_url: '' });
          known = [c, ...known];
          people++;
          lines.push(`🪪 ${a.name}: saved to your contacts.`);
        } else if (a.kind === 'add') {
          const r = await api.addItem({
            text: a.text, type: a.type, duration_min: a.duration_min, priority: a.priority, source: 'voice',
            scheduled_for: a.date, preferred_time: a.from, recurring: a.recurring, contact_id: contactFor(a.text, known),
          });
          added++;
          if (r.placed_slot) lines.push(`📅 ${a.text}: ${showDate(a.date, now)} at ${time12(r.placed_slot.start_time)}.`);
          else if (a.date) lines.push(`📅 ${a.text}: ${showDate(a.date, now)} is full, so it's in your backlog and will be placed in the evening sweep.`);
          else lines.push(`📝 ${a.text}: added to your backlog.`);
        } else if (a.kind === 'done' && a.slotId) {
          await api.outcome(a.slotId, { outcome: 'done' });
          done++;
          lines.push(`✅ ${a.slotText}: marked done.`);
        }
        left.splice(left.indexOf(a), 1);
      } catch (e) {
        setActions(left);
        setError(`Couldn't save "${a.kind === 'done' ? a.slotText : a.kind === 'contact' ? a.name : a.text}": ${(e as Error).message}${lines.length ? ' The ones before it were saved.' : ''}`);
        setMode('review');
        if (added || done || people) changed();
        return;
      }
    }
    const head = [
      people ? `saved ${people === 1 ? 'one contact' : `${people} contacts`}` : '',
      added ? `added ${added === 1 ? 'one thing' : `${added} things`}` : '',
      done ? `marked ${done === 1 ? 'one thing' : `${done} things`} done` : '',
    ]
      .filter(Boolean).join(' and ');
    const text = (head ? head.charAt(0).toUpperCase() + head.slice(1) + '.\n\n' : '') + lines.join('\n');
    setResult(text);
    setActions([]);
    setMode('result');
    changed();
    say(text.replace(/\n+/g, ' ').replace(/[📅📝✅🪪]/gu, ''));
  };

  const again = () => { setSaid(''); setActions([]); setResult(''); setError(null); setTyping(false); setMode('start'); };
  const update = (i: number, a: VoiceAction) => { setActions((x) => x.map((y, j) => (j === i ? a : y))); setEditing(null); };
  const remove = (i: number) => { setActions((x) => x.filter((_, j) => j !== i)); setEditing(null); };

  const header = (
    <Row style={{ justifyContent: 'space-between' }}>
      <T bold large>🎙️ Talk to PlanAhead</T>
      <Pressable testID="talk-close" accessibilityRole="button" accessibilityLabel="Close" onPress={() => { listen.cancel(); closeTalk(); }} style={{ padding: 8 }}>
        <T large mut>✕</T>
      </Pressable>
    </Row>
  );
  const toggleReadAloud = () => { if (settings.readAloud) services.speech?.stopSaying(); setSetting('readAloud', !settings.readAloud); };
  const readAloud = (
    <Chips><Chip testID="talk-read-aloud" label={settings.readAloud ? '🔊 Reading answers aloud' : '🔇 Not reading aloud'} on={settings.readAloud} onPress={toggleReadAloud} /></Chips>
  );

  if (mode === 'result') {
    return (
      <>
        {header}
        <Card testID="talk-result" style={{ backgroundColor: colors.goodSoft, borderColor: colors.goodSoft }}>
          <T style={{ color: '#16463a' }}>{result}</T>
        </Card>
        {said ? <T small mut>{`You said: "${said}"`}</T> : null}
        <Button testID="talk-again" label="🎙️ Say something else" onPress={() => { again(); if (listen.available) startListening(); }} />
        <Button testID="talk-done" label="Done" variant="secondary" onPress={closeTalk} />
        {readAloud}
      </>
    );
  }

  if (mode === 'review') {
    return (
      <>
        {header}
        <Card><T small mut style={{ fontStyle: 'italic' }}>{`You said: "${said}"`}</T></Card>
        <SectionTitle>What I heard</SectionTitle>
        {actions.length === 0 ? <Card><T mut>I couldn't find anything to add. Try saying what it is and when, like "Call the bank tomorrow at 10", or "Add contact Ravi Kumar, phone 98765 43210".</T></Card> : null}
        {actions.map((a, i) => (editing === i && a.kind === 'add'
          ? <EditAdd key={i} action={a} onSave={(x) => update(i, x)} onCancel={() => setEditing(null)} />
          : editing === i && a.kind === 'contact'
          ? <EditContact key={i} action={a} onSave={(x) => update(i, x)} onCancel={() => setEditing(null)} />
          : <ActionCard key={i} i={i} action={a} slots={slots} onEdit={() => setEditing(i)} onRemove={() => remove(i)}
              onPick={(s) => a.kind === 'done' && update(i, { ...a, slotId: s.id, slotText: s.text })}
              onSay={say} />))}
        <T small mut center>{`${by === 'ai' ? 'Understood by the Light AI' : "Understood by PlanAhead's built-in reader"} on this ${where}. Check it, then save.`}</T>
        {error ? <Notice tone="bad">{error}</Notice> : null}
        {saveable.length
          ? <Button testID="talk-save" label={saveable.length === 1 ? 'Save it' : `Save ${saveable.length} things`} onPress={save} />
          : <Button testID="talk-done" label="Done" onPress={closeTalk} />}
        <Button variant="secondary" label="Change what I said" onPress={() => { setTyping(true); setMode('start'); }} />
        {listen.available ? <Button variant="secondary" label="🎙️ Say it again" onPress={() => { again(); startListening(); }} /> : null}
        {readAloud}
      </>
    );
  }

  const busy = mode === 'busy';
  return (
    <>
      {header}
      <Gap h={4} />
      <T title center>What would you like to plan?</T>
      <T small mut center>{'Try: "Call the bank tomorrow at 10 and meeting with Ravi on Friday from 3 to 4 pm"\n"Add contact Ravi Kumar from Infosys, phone 98765 43210"\n"I finished the gym" · "What\'s on tomorrow?" · "What\'s next?"'}</T>
      {listen.available === false ? (
        <Notice>{services.platform === 'web'
          ? "Voice isn't available in this browser. Type below, or use your keyboard's 🎤 to dictate."
          : "Voice isn't available on this phone right now. Type below, or use your keyboard's 🎤 to dictate."}</Notice>
      ) : (
        <View style={{ alignItems: 'center', gap: 8, marginVertical: 12 }}>
          <Pressable
            testID="talk-mic" accessibilityRole="button" accessibilityLabel={listen.listening ? 'Stop listening' : 'Tap and talk'} disabled={busy}
            onPress={() => (listen.listening ? listen.stop() : startListening())}
            style={{ width: 104, height: 104, borderRadius: 52, alignItems: 'center', justifyContent: 'center', backgroundColor: listen.listening ? colors.bad : colors.accent, opacity: busy ? 0.6 : 1 }}>
            <T style={{ fontSize: 42, lineHeight: 50, color: '#fff' }}>{listen.listening ? '■' : '🎙️'}</T>
          </Pressable>
          <T small mut center>{busy ? (ai ? 'Understanding with the Light AI…' : 'Understanding…') : listen.listening ? 'Listening. Take your time, and tap ■ when you finish.' : 'Tap and talk'}</T>
          {listen.partial ? <T center style={{ fontStyle: 'italic' }}>{listen.partial}…</T> : null}
        </View>
      )}
      {listen.error ? <Notice tone="warn">{listen.error}</Notice> : null}
      {typing || listen.available === false || listen.error ? (
        <>
          <VoiceField testID="talk-text" multiline value={said} onChangeText={setSaid} placeholder="Type what you want to plan" />
          <Button testID="talk-continue" label="Continue" disabled={!said.trim()} busy={busy} onPress={() => understand(said)} />
        </>
      ) : (
        <Button testID="talk-type" variant="secondary" label="⌨️  Type instead" disabled={busy} onPress={typeInstead} />
      )}
      {readAloud}
    </>
  );
}

const ICON: Record<string, string> = { task: '📝', meeting: '👥', followup: '🔁' };

function ActionCard({ i, action: a, slots, onEdit, onRemove, onPick, onSay }: {
  i: number; action: VoiceAction; slots: Slot[]; onEdit(): void; onRemove(): void; onPick(s: Slot): void; onSay(t: string): void;
}) {
  const now = new Date();
  let icon = '💬', title = '', detail = '', warn: string | null = null, badge: string | null = null;
  const open = slots.filter((s) => s.origin !== 'calendar' && s.status === 'scheduled');
  if (a.kind === 'ask') { title = a.answer ?? ''; }
  else if (a.kind === 'contact') {
    icon = '🪪';
    title = `New contact: ${a.name || '(no name)'}`;
    detail = [a.company, a.phone ?? '', a.email, a.notes].filter(Boolean).join(' · ');
    warn = problemWith(a, now);
  }
  else if (a.kind === 'done') {
    icon = '✅';
    title = `Mark done: ${a.slotText ?? a.text}`;
    if (a.slotId) detail = "From today's plan";
    else warn = open.length ? "I couldn't find this in today's plan. Pick it:" : "There's nothing open in today's plan to mark done.";
  } else {
    icon = ICON[a.type];
    badge = a.type;
    title = a.text;
    detail = [showWhen(a, now), a.duration_min !== 30 && !a.to ? `${a.duration_min} min` : '', a.priority === 1 ? 'high priority' : a.priority === 3 ? 'low priority' : '', a.recurring ? 'repeats daily' : '']
      .filter(Boolean).join(' · ');
    warn = problemWith(a, now);
  }
  return (
    <Card testID={`heard-${i}`}>
      <Row style={{ alignItems: 'flex-start' }}>
        <T style={{ fontSize: 22, lineHeight: 28 }}>{icon}</T>
        <View style={{ flex: 1, gap: 4 }}>
          <T bold={a.kind !== 'ask'}>{title}</T>
          {detail || badge ? <Row style={{ flexWrap: 'wrap', gap: 6 }}>{badge ? <Badge kind={badge} /> : null}{detail ? <T small mut>{detail}</T> : null}</Row> : null}
          {warn ? <T small bold style={{ color: colors.bad }}>{warn}</T> : null}
          {a.kind === 'done' && !a.slotId && open.length ? (
            <Chips>{open.map((s) => <Chip key={s.id} label={`${s.text} · ${time12(s.start_time)}`} onPress={() => onPick(s)} />)}</Chips>
          ) : null}
        </View>
        {a.kind === 'ask' ? <Pressable accessibilityLabel="Read aloud" onPress={() => onSay(title)} style={{ padding: 8 }}><T>🔊</T></Pressable> : null}
        {a.kind === 'add' || a.kind === 'contact' ? <Pressable testID={`edit-${i}`} accessibilityRole="button" accessibilityLabel={`Edit ${title}`} onPress={onEdit} style={{ padding: 8 }}><T bold style={{ color: colors.accent }}>Edit</T></Pressable> : null}
        <Pressable testID={`remove-${i}`} accessibilityRole="button" accessibilityLabel={`Remove ${title}`} onPress={onRemove} style={{ padding: 8 }}><T mut>✕</T></Pressable>
      </Row>
    </Card>
  );
}

const TYPES: ItemType[] = ['task', 'meeting', 'followup'];

function EditAdd({ action, onSave, onCancel }: { action: AddAction; onSave(a: AddAction): void; onCancel(): void }) {
  const [text, setText] = useState(action.text);
  const [type, setType] = useState<ItemType>(action.type);
  const [date, setDate] = useState(action.date ?? '');
  const [from, setFrom] = useState(action.from ?? '');
  const [to, setTo] = useState(action.to ?? '');
  const [priority, setPriority] = useState(action.priority);
  const [recurring, setRecurring] = useState(action.recurring);
  const [err, setErr] = useState<string | null>(null);
  const done = () => {
    if (!text.trim()) return setErr('Write what it is.');
    if (date && !isValidDate(date)) return setErr('Date should look like 2026-12-11.');
    if ((from && !isValidTime(from)) || (to && !isValidTime(to))) return setErr('Times should look like 14:30.');
    const [fh, fm] = from.split(':').map(Number), [th, tm] = to.split(':').map(Number);
    const dur = from && to ? th * 60 + tm - (fh * 60 + fm) : 0;
    onSave({
      ...action, text: text.trim(), type, date: date || (from ? localDateStr(new Date()) : null), from: from || null,
      to: from && to && dur > 0 ? to : null, duration_min: dur > 0 ? dur : action.duration_min, priority, recurring,
    });
  };
  return (
    <Card testID="edit-action">
      <VoiceField testID="edit-text" label="What is it?" value={text} onChangeText={setText} />
      <Chips>{TYPES.map((t) => <Chip key={t} label={t === 'followup' ? 'Follow-up' : t[0].toUpperCase() + t.slice(1)} on={type === t} onPress={() => setType(t)} />)}</Chips>
      <Row>
        <View style={{ flex: 1 }}><Field testID="edit-date" label="Date (empty = backlog)" placeholder="YYYY-MM-DD" value={date} onChangeText={setDate} /></View>
      </Row>
      <Row>
        <View style={{ flex: 1 }}><Field testID="edit-from" label="From" placeholder="HH:MM" value={from} onChangeText={setFrom} /></View>
        <View style={{ flex: 1 }}><Field testID="edit-to" label="To" placeholder="HH:MM" value={to} onChangeText={setTo} /></View>
      </Row>
      <Chips>
        {([[1, 'High'], [2, 'Normal'], [3, 'Low']] as const).map(([p, l]) => <Chip key={p} label={l} on={priority === p} onPress={() => setPriority(p)} />)}
        <Chip label="Repeats every day" on={recurring} onPress={() => setRecurring(!recurring)} />
      </Chips>
      {err ? <T small bold style={{ color: colors.bad }}>{err}</T> : null}
      <Row>
        <View style={{ flex: 1 }}><Button testID="edit-done" label="Done" onPress={done} /></View>
        <View style={{ flex: 1 }}><Button variant="secondary" label="Cancel" onPress={onCancel} /></View>
      </Row>
    </Card>
  );
}


function EditContact({ action, onSave, onCancel }: { action: ContactAction; onSave(a: ContactAction): void; onCancel(): void }) {
  const [name, setName] = useState(action.name);
  const [phone, setPhone] = useState<string | null>(action.phone);
  const [company, setCompany] = useState(action.company);
  const [email, setEmail] = useState(action.email);
  const [notes, setNotes] = useState(action.notes);
  const [err, setErr] = useState<string | null>(null);
  const done = () => {
    if (!name.trim()) return setErr('Write their name.');
    if (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setErr("That email doesn't look right.");
    const digits = (phone ?? '').replace(/\D/g, '');
    onSave({ ...action, name: name.trim(), phone: digits.length > 4 ? phone : null, company: company.trim(), email: email.trim(), notes: notes.trim() });
  };
  return (
    <Card testID="edit-contact">
      <VoiceField testID="edit-name" label="Name" value={name} onChangeText={setName} />
      <PhoneField testID="edit-phone" label="Phone" value={phone} onChange={setPhone} />
      <VoiceField testID="edit-company" label="Company" value={company} onChangeText={setCompany} />
      <VoiceField testID="edit-email" label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" />
      <VoiceField testID="edit-notes" label="Notes" value={notes} onChangeText={setNotes} multiline />
      {err ? <T small bold style={{ color: colors.bad }}>{err}</T> : null}
      <Row>
        <View style={{ flex: 1 }}><Button testID="edit-done" label="Done" onPress={done} /></View>
        <View style={{ flex: 1 }}><Button variant="secondary" label="Cancel" onPress={onCancel} /></View>
      </Row>
    </Card>
  );
}
