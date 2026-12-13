import React, { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useApp, useLoad, useVoiceTarget } from '../app/AppContext';
import type { Contact, InboxItem } from '../data/api';
import { isValidDate, isValidTime, niceDate, today } from '../logic/dates';
import { ageTier } from '../logic/contacts';
import { addDays, time12, timeToMin, type ItemType } from '../logic/engine';
import { colors } from '../theme';
import { ContactPicker } from '../ui/forms';
import { contactFor } from '../logic/contacts';
import { itemFromSpeech } from '../logic/voice';
import { Badge, Button, Card, Chip, Chips, Field, Row, SectionTitle, StatusBadge, T } from '../ui/kit';
import { ContactForm, type Spoken } from './ContactForm';

type CreateType = ItemType | 'contact';
const TYPES: Array<[CreateType, string]> = [['task', 'Task'], ['meeting', 'Meeting'], ['followup', 'Follow-up'], ['contact', 'Contact']];
const DURATIONS = [15, 30, 45, 60, 90];
const VOICE: Record<CreateType, [string, string]> = {
  task: ['a task', 'Send the price list to Ravi tomorrow at 11'],
  meeting: ['a meeting', 'Meet Suresh about the quote on Friday from 3 to 4 pm'],
  followup: ['a follow-up', 'Follow up with Ravi on the order next Monday at 10'],
  contact: ['a new contact', 'Ravi Kumar from Infosys, 98765 43210, met at AgriTech Expo'],
};

function nowMin() { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); }

export function Create() {
  const [type, setType] = useState<CreateType>('task');
  const [q, setQ] = useState('');
  const [spoken, setSpoken] = useState<Spoken | null>(null);
  // The 🎙️ button fills whichever form is showing.
  const what = VOICE[type];
  useVoiceTarget(what[0], what[1], (text) => {
    if (type !== 'contact' && /^\s*(?:add|save|create|new)\s+(?:a\s+)?(?:new\s+)?contact\b/i.test(text)) setType('contact');
    setSpoken({ text, n: Date.now() });
  });
  const pick = (t: CreateType) => { setType(t); setSpoken(null); };
  return (
    <>
      <Card>
        <SectionTitle>{type === 'contact' ? 'New contact' : 'Create'}</SectionTitle>
        <Chips>{TYPES.map(([t, l]) => <Chip key={t} label={l} on={type === t} onPress={() => pick(t)} testID={`type-${t}`} />)}</Chips>
        {type === 'contact' ? <ContactForm spoken={spoken} /> : <TaskForm type={type} spoken={spoken} onType={setType} />}
      </Card>
      <Card>
        <SectionTitle>Find anything</SectionTitle>
        <Field placeholder="Search tasks, meetings, follow-ups and contacts, past or future…" value={q} onChangeText={setQ} testID="search" />
        {q.trim() ? <SearchResults q={q.trim()} /> : null}
      </Card>
      {q.trim() ? null : <Backlog />}
    </>
  );
}

function TaskForm({ type, spoken, onType }: { type: ItemType; spoken: Spoken | null; onType(t: ItemType): void }) {
  const { api, changed, showToast, openPlan } = useApp();
  const contacts = useLoad((a) => a.contacts());
  const [text, setText] = useState('');
  const [dur, setDur] = useState(30);
  const [priority, setPriority] = useState(2);
  const [date, setDate] = useState(today());
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [recurring, setRecurring] = useState(false);
  const [contactId, setContactId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [heard, setHeard] = useState<string | null>(null);

  // One sentence fills the whole form: what, day, time, priority, repeats, and who it's with.
  useEffect(() => {
    if (!spoken) return;
    const a = itemFromSpeech(spoken.text, new Date());
    setHeard(spoken.text);
    setErr(null);
    if (!a) return setErr("I couldn't make that out. Try again, or type it.");
    setText(a.text);
    setDate(a.date ?? (a.from ? today() : ''));
    setFrom(a.from ?? '');
    setTo(a.to ?? '');
    if (!a.to && DURATIONS.includes(a.duration_min)) setDur(a.duration_min);
    setPriority(a.priority);
    setRecurring(a.recurring);
    const who = contactFor(a.text, contacts.data ?? []);
    if (who) setContactId(who);
    // Saying "meeting…" on the Task form switches to Meeting (and the same for follow-ups).
    if (a.type !== 'task' && a.type !== type) onType(a.type);
  }, [spoken]); // eslint-disable-line react-hooks/exhaustive-deps

  // A follow-up or meeting about a contact gets a ready-made description.
  const contact = contacts.data?.find((c) => c.id === contactId) ?? null;
  useEffect(() => {
    if (contact && !text.trim()) setText(`${type === 'meeting' ? 'Meet' : type === 'followup' ? 'Follow up with' : 'Call'} ${contact.name}${contact.company ? ` (${contact.company})` : ''}`);
  }, [contactId]); // eslint-disable-line react-hooks/exhaustive-deps

  const pastToday = date === today() && isValidTime(from) && timeToMin(from) <= nowMin();
  const duration = isValidTime(from) && isValidTime(to) && timeToMin(to) > timeToMin(from) ? Math.max(5, timeToMin(to) - timeToMin(from)) : dur;

  async function add() {
    setErr(null);
    if (!text.trim()) return setErr('Say what it is.');
    if (date && !isValidDate(date)) return setErr('Date should look like 2026-12-11.');
    if (from && !isValidTime(from)) return setErr('Times should look like 14:30.');
    if (to && !isValidTime(to)) return setErr('Times should look like 14:30.');
    if (from && to && timeToMin(to) <= timeToMin(from)) return setErr('"To" should be after "From".');
    if (pastToday) return setErr('That time has already passed today. Pick a later time.');
    setBusy(true);
    try {
      const r = await api.addItem({
        text: text.trim(), type, duration_min: duration, priority, scheduled_for: date || null, preferred_time: from || null, recurring, contact_id: contactId,
      });
      if (r.placed_slot) showToast(`Added to ${niceDate(date)} at ${time12(r.placed_slot.start_time)}`, { label: 'View in Plan', onPress: () => openPlan(date) });
      else showToast(date ? `Saved. No free time on ${niceDate(date)} yet, so it's waiting below.` : 'Saved to your waiting list below');
      setText(''); setFrom(''); setTo(''); setRecurring(false); setContactId(null); setHeard(null);
      changed();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <>
      {heard ? (
        <View testID="task-heard" style={{ backgroundColor: colors.accentSoft, borderRadius: 10, padding: 10, gap: 2 }}>
          <T small bold style={{ color: colors.accent }}>🎙️ Filled in from what you said. Check, then Add.</T>
          <T small mut style={{ fontStyle: 'italic' }}>{`"${heard}"`}</T>
        </View>
      ) : null}
      <Field testID="task-text" placeholder={type === 'meeting' ? 'e.g. Meet Suresh about the quote' : type === 'followup' ? 'e.g. Follow up with Ravi on the order' : 'e.g. Send the price list'}
        value={text} onChangeText={setText} />
      <T small bold mut>Who is it with? (optional)</T>
      <ContactPicker value={contactId} onChange={setContactId} contacts={contacts.data ?? []} />
      <T small bold mut>Day</T>
      <Chips>
        <Chip label="Today" on={date === today()} onPress={() => setDate(today())} />
        <Chip label="Tomorrow" on={date === addDays(today(), 1)} onPress={() => setDate(addDays(today(), 1))} />
        <Chip label="No day yet" on={!date} onPress={() => setDate('')} />
      </Chips>
      <Field label="Date" placeholder="YYYY-MM-DD" value={date} onChangeText={setDate} testID="task-date" />
      <Row>
        <View style={{ flex: 1 }}><Field label="From (optional)" placeholder="HH:MM" value={from} onChangeText={setFrom} testID="task-from" error={pastToday ? 'Already passed today' : null} /></View>
        <View style={{ flex: 1 }}><Field label="To (optional)" placeholder="HH:MM" value={to} onChangeText={setTo} testID="task-to" /></View>
      </Row>
      {isValidTime(from) ? <T small mut>{time12(from)}{isValidTime(to) ? ` to ${time12(to)} (${duration} min)` : ''}</T> : null}
      {!(isValidTime(from) && isValidTime(to)) ? (
        <>
          <T small bold mut>How long</T>
          <Chips>{DURATIONS.map((d) => <Chip key={d} label={`${d} min`} on={dur === d} onPress={() => setDur(d)} />)}</Chips>
        </>
      ) : null}
      <T small bold mut>Priority</T>
      <Chips>
        {([[1, 'High'], [2, 'Normal'], [3, 'Low']] as const).map(([p, l]) => <Chip key={p} label={l} on={priority === p} onPress={() => setPriority(p)} />)}
      </Chips>
      <Chips><Chip label="Repeats every day" on={recurring} onPress={() => setRecurring(!recurring)} /></Chips>
      <T small mut>Leave the time blank and it goes into the first free gap that day, by priority. Give From and To for a fixed time; the length is worked out for you.</T>
      {err ? <T small bold style={{ color: colors.bad }}>{err}</T> : null}
      <Button testID="add-task" label="Add" onPress={add} busy={busy} />
    </>
  );
}

function SearchResults({ q }: { q: string }) {
  const { openPlan, setTab } = useApp();
  const r = useLoad((a) => a.search(q), [q]);
  if (r.error) return <T small style={{ color: colors.bad }}>{r.error}</T>;
  if (!r.data) return null;
  const { inbox, slots, contacts } = r.data;
  if (!inbox.length && !slots.length && !contacts.length) return <T small mut>No matches.</T>;
  return (
    <View testID="search-results">
      {contacts.map((c) => (
        <Pressable key={c.id} onPress={() => setTab('contacts')} style={rowStyle}>
          <T>👤 {c.name}</T>
          <T small mut>{[c.company, c.phone].filter(Boolean).join(' · ') || 'Contact'}</T>
        </Pressable>
      ))}
      {slots.map((s) => (
        <Pressable key={s.id} onPress={() => s.plan_date && openPlan(s.plan_date)} style={rowStyle}>
          <Row><Badge kind={s.origin === 'calendar' ? 'calendar' : s.type} /><T style={{ flex: 1 }}>{s.text}</T></Row>
          <Row>
            <T small mut>{s.plan_date ? niceDate(s.plan_date) : ''} · {time12(s.start_time)}</T>
            {s.status !== 'scheduled' ? <StatusBadge status={s.status} /> : null}
          </Row>
        </Pressable>
      ))}
      {inbox.filter((i) => !i.planned_for).map((i) => (
        <View key={i.id} style={rowStyle}>
          <Row><Badge kind={i.type} /><T style={{ flex: 1 }}>{i.text}</T></Row>
          <T small mut>{i.scheduled_for ? `Waiting for ${niceDate(i.scheduled_for)}` : 'Waiting, no day yet'}</T>
        </View>
      ))}
    </View>
  );
}

const rowStyle = { borderBottomWidth: 1, borderColor: colors.border, paddingVertical: 10, gap: 4 } as const;

function Backlog() {
  const backlog = useLoad((a) => a.inbox());
  const contacts = useLoad((a) => a.contacts());
  const byId = new Map((contacts.data ?? []).map((c) => [c.id, c]));
  const items = [...(backlog.data ?? [])].sort((a, b) => ageTier(b.created_at).tier - ageTier(a.created_at).tier || a.priority - b.priority);
  return (
    <Card testID="backlog">
      <SectionTitle>Waiting, not yet on a day ({items.length})</SectionTitle>
      <T small mut>These have no time yet. They're placed by themselves once there's room (every evening), or give one a day.</T>
      {backlog.error ? <T small style={{ color: colors.bad }}>{backlog.error}</T> : null}
      {backlog.data?.length === 0 ? <T small mut>Nothing waiting. Everything has a day.</T> : null}
      {items.map((it) => <BacklogRow key={it.id} item={it} contact={it.contact_id ? byId.get(it.contact_id) ?? null : null} />)}
    </Card>
  );
}

function BacklogRow({ item, contact }: { item: InboxItem; contact: Contact | null }) {
  const { api, changed, showToast, services, openPlan } = useApp();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(item.text);
  const [date, setDate] = useState(item.scheduled_for ?? '');
  const [time, setTime] = useState(item.preferred_time ?? '');
  const age = ageTier(item.created_at);

  const placeToday = async () => {
    try {
      const r = await api.updateItem(item.id, { scheduled_for: today() });
      if (r.placed_slot) showToast(`Placed today at ${time12(r.placed_slot.start_time)}`, { label: 'View in Plan', onPress: () => openPlan(today()) });
      else showToast('No free time left today');
      changed();
    } catch (e) { showToast((e as Error).message); }
  };
  const remove = async () => {
    if (services.confirm && !(await services.confirm(`Delete "${item.text}"?`))) return;
    await api.deleteItem(item.id); changed();
  };
  async function save() {
    if (!text.trim()) return showToast('Say what it is.');
    if (date && !isValidDate(date)) return showToast('Date should look like 2026-12-11.');
    if (time && !isValidTime(time)) return showToast('Time should look like 14:30.');
    try {
      const r = await api.updateItem(item.id, { text: text.trim(), scheduled_for: date || null, preferred_time: time || null });
      setEditing(false); changed();
      if (r.placed_slot && date) showToast(`Placed on ${niceDate(date)} at ${time12(r.placed_slot.start_time)}`, { label: 'View in Plan', onPress: () => openPlan(date) });
      else showToast('Saved');
    } catch (e) { showToast((e as Error).message); }
  }

  const ageColor = age.tier >= 2 ? colors.bad : colors.amber;
  return (
    <View testID={`backlog-${item.id}`} style={{ ...rowStyle, borderLeftWidth: item.priority === 1 ? 3 : 0, borderLeftColor: colors.bad, paddingLeft: item.priority === 1 ? 8 : 0 }}>
      {editing ? (
        <>
          <Field value={text} onChangeText={setText} testID="edit-item-text" />
          <Row>
            <View style={{ flex: 1 }}><Field label="Date" placeholder="YYYY-MM-DD" value={date} onChangeText={setDate} /></View>
            <View style={{ flex: 1 }}><Field label="Time" placeholder="HH:MM" value={time} onChangeText={setTime} /></View>
          </Row>
          <Row><Button small label="Save" onPress={save} /><Button small variant="ghost" label="Cancel" onPress={() => setEditing(false)} /></Row>
        </>
      ) : (
        <>
          <Row>
            <Badge kind={item.type} />
            <T style={{ flex: 1 }}>{item.text}</T>
          </Row>
          <T small mut>
            {item.duration_min} min{item.priority === 1 ? ' · high priority' : item.priority === 3 ? ' · low priority' : ''}
            {item.scheduled_for ? ` · waiting for ${niceDate(item.scheduled_for)}${item.preferred_time ? ` at ${time12(item.preferred_time)}` : ''}` : ''}
            {item.recurring ? ' · repeats daily' : ''}
          </T>
          <Row style={{ flexWrap: 'wrap', gap: 6 }}>
            {item.rollover_count ? <T small bold style={{ color: item.rollover_count >= 2 ? colors.bad : colors.amber }}>{item.rollover_count >= 2 ? `rolled over ${item.rollover_count}×` : 'rolled over once'}</T> : null}
            {age.label ? <T small bold style={{ color: ageColor }}>waiting {age.days}d ({age.label})</T> : null}
            {contact ? <T small>👤 {contact.name}</T> : null}
          </Row>
          {item.comment ? <T small mut>📝 {item.comment}</T> : null}
          <Row>
            <Pressable onPress={placeToday}><T small bold style={{ color: colors.accent }}>Do today</T></Pressable>
            <Pressable onPress={() => setEditing(true)}><T small bold style={{ color: colors.accent }}>Edit</T></Pressable>
            {contact?.phone ? <Pressable onPress={() => services.phone.call(contact.phone!)}><T small bold style={{ color: colors.accent }}>Call</T></Pressable> : null}
            <Pressable onPress={remove}><T small bold style={{ color: colors.bad }}>Delete</T></Pressable>
          </Row>
        </>
      )}
    </View>
  );
}
