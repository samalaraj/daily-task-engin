// PlanAhead demo data: 5 people, each with 5 contacts, 5 tasks, 5 meetings and 5 follow-ups
// (the follow-ups and meetings linked to contacts), spread over today and the next days, plus a few
// outcomes (done, no answer, follow up) and yesterday closed, so every screen has something on it.
//
// It only talks to the PlanAhead API, the same way the app does, so it tests the real thing.
// Running it again is safe: anyone who already has contacts is left alone.
//
// On the server (no Node needed there; Docker runs it):
//   cd /opt/planahead
//   docker run --rm --network host -v "$PWD/deploy/seed:/seed:ro" node:22-alpine node /seed/seed-demo.mjs http://127.0.0.1:8090
//
// Everyone gets the PIN 1234. Log in with mobile numbers 90011 00001 to 90011 00005.

const BASE = (process.argv[2] || process.env.API_URL || 'http://127.0.0.1:8090').replace(/\/+$/, '');
const PIN = process.env.SEED_PIN || '1234';
const TZ = process.env.SEED_TZ || 'Asia/Kolkata';

const PEOPLE = [
  { name: 'Asha Rao', mobile: '9001100001' },
  { name: 'Vikram Reddy', mobile: '9001100002' },
  { name: 'Meera Iyer', mobile: '9001100003' },
  { name: 'Karthik Naidu', mobile: '9001100004' },
  { name: 'Fatima Khan', mobile: '9001100005' },
];

const CONTACTS = [
  ['Suresh Kumar', 'Green Fields Agro', 'cold-press oil order'],
  ['Lakshmi Devi', 'Sri Sai Traders', 'wants a price list'],
  ['Arjun Mehta', 'Mehta Logistics', 'transport for Guntur'],
  ['Priya Sharma', 'BlueLeaf Foods', 'met at AgriTech Expo'],
  ['Rahul Verma', 'Verma & Sons', 'packaging samples'],
];
const TASKS = ['Send the price list', 'Update the stock sheet', 'Prepare GST invoice', 'Check bank payments', 'Plan next week'];

function day(offset) {
  const d = new Date(Date.now() + offset * 86400000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

async function call(path, { token, body, method } = {}) {
  const res = await fetch(BASE + path, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { /* not JSON */ }
  if (!res.ok) throw new Error(`${method ?? (body === undefined ? 'GET' : 'POST')} ${path}: ${res.status} ${data.error ?? text.slice(0, 200)}`);
  return data;
}

async function logIn(p) {
  const found = await call('/api/auth/lookup', { body: { kind: 'mobile', value: p.mobile } });
  if (found.exists && found.has_pin) {
    const r = await call('/api/auth/pin', { body: { kind: 'mobile', value: p.mobile, pin: PIN, device_label: 'seed script' } });
    return r.session_token;
  }
  const code = await call('/api/auth/code', { body: { kind: 'mobile', value: p.mobile } });
  if (!code.code) throw new Error('The server did not show a sign-in code. Set SHOW_SIGNIN_CODES=true in deploy/.env to run this.');
  const r = await call('/api/auth/code/verify', { body: { kind: 'mobile', value: p.mobile, code: code.code, name: p.name, device_label: 'seed script' } });
  await call('/api/me/pin', { token: r.session_token, body: { pin: PIN } });
  return r.session_token;
}

async function seedPerson(p, i) {
  const token = await logIn(p);
  const api = (path, body, method) => call(path, { token, body, method });
  if ((await api('/api/contacts')).length) {
    console.log(`- ${p.name} (${p.mobile}) already has data, left as it is.`);
    return null;
  }
  await api('/api/me', { work_start: '09:00', work_end: '18:00', lunch_start: '13:00', lunch_dur_min: 45, card_company: 'PlanAhead demo', card_title: 'Sales' }, 'PATCH');

  // Yesterday: two things, one done, then the day closed (so History has a row and one item rolls over).
  const y = day(-1);
  const y1 = await api('/api/inbox', { text: 'Visit the warehouse', type: 'task', scheduled_for: y, preferred_time: '10:00' });
  await api('/api/inbox', { text: 'Call the accountant', type: 'task', scheduled_for: y, preferred_time: '11:00' });
  await api(`/api/slots/${y1.placed_slot.id}/outcome`, { outcome: 'done' });
  await api(`/api/plans/${y}/close`, {});

  const contacts = [];
  for (const [j, [name, company, notes]] of CONTACTS.entries()) {
    contacts.push(await api('/api/contacts', {
      name: `${name}`, company, notes,
      phone: `+91 98${String(i + 1)}${String(j + 1)}0 ${String(10000 + i * 100 + j).slice(-5)}`,
      email: `${name.split(' ')[0].toLowerCase()}@${company.split(' ')[0].toLowerCase()}.in`,
    }));
  }

  const counts = { placed: 0, waiting: 0 };
  const add = async (item) => {
    const r = await api('/api/inbox', item);
    if (r.placed_slot) counts.placed++; else counts.waiting++;
    return r;
  };
  // 5 tasks: today, tomorrow, one repeating daily, one high priority, one with no day yet.
  const t = [];
  t.push(await add({ text: TASKS[0], type: 'task', scheduled_for: day(0), preferred_time: '09:30', duration_min: 30 }));
  t.push(await add({ text: TASKS[1], type: 'task', scheduled_for: day(0), duration_min: 45, priority: 1 }));
  t.push(await add({ text: TASKS[2], type: 'task', scheduled_for: day(1), duration_min: 30 }));
  t.push(await add({ text: TASKS[3], type: 'task', scheduled_for: day(0), preferred_time: '17:30', duration_min: 15, recurring: true }));
  t.push(await add({ text: TASKS[4], type: 'task', duration_min: 60, priority: 3 }));
  // 5 meetings with contacts, over the next days.
  for (const [j, c] of contacts.entries()) {
    await add({ text: `Meet ${c.name} (${c.company})`, type: 'meeting', scheduled_for: day(j % 3), preferred_time: ['11:00', '14:00', '15:30', '12:00', '16:00'][j], duration_min: 60, contact_id: c.id });
  }
  // 5 follow-ups with contacts: today, tomorrow, in 3 days, next week, and one not on a day yet.
  const f = [];
  for (const [j, c] of contacts.entries()) {
    const when = [day(0), day(1), day(3), day(7), null][j];
    f.push(await add({ text: `Follow up with ${c.name} (${c.company})`, type: 'followup', scheduled_for: when, duration_min: 30, contact_id: c.id }));
  }

  // Some outcomes on today's plan: a task done, a follow-up with no answer (retried later today),
  // and a task needing a follow-up in two days.
  await api(`/api/slots/${t[0].placed_slot.id}/outcome`, { outcome: 'done', comment: 'sent on WhatsApp' });
  const na = await api(`/api/slots/${f[0].placed_slot.id}/outcome`, { outcome: 'no_answer', comment: 'phone switched off' });
  await api(`/api/slots/${t[1].placed_slot.id}/outcome`, { outcome: 'needs_followup', follow_up_date: day(2), follow_up_time: '10:30', comment: 'waiting for numbers' });

  console.log(`- ${p.name} (${p.mobile}): 5 contacts, 5 tasks, 5 meetings, 5 follow-ups (${counts.placed} on a day, ${counts.waiting} waiting); `
    + `no answer → ${na.rescheduled_same_day ? `retry today at ${na.at}` : 'back to the waiting list'}.`);
  return { token };
}

async function main() {
  console.log(`Adding demo data to ${BASE} …`);
  const health = await call('/api/health');
  if (!health.ok) throw new Error('The server is not answering.');
  for (const [i, p] of PEOPLE.entries()) await seedPerson(p, i);
  console.log(`\nDone. Log in with any of these mobile numbers and the PIN ${PIN}:`);
  for (const p of PEOPLE) console.log(`  ${p.mobile.slice(0, 5)} ${p.mobile.slice(5)}  ${p.name}`);
}

main().catch((e) => { console.error(`\nStopped: ${e.message}`); process.exit(1); });
