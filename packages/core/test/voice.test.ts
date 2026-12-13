import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as R from '../src/logic/voice.ts';
import { aiAgreesWithReader, interpretTalk, parseAiReply } from '../src/logic/interpret.ts';
import type { OnDeviceAi } from '../src/services.ts';


const now = new Date(2026, 11, 11, 11, 30); // Friday 11 Dec 2026, 11:30 AM
const slots = [
  { id: '1', text: 'Gym', start_time: '07:00', end_time: '08:00', status: 'scheduled' },
  { id: '2', text: 'Call the bank', start_time: '14:00', end_time: '14:30', status: 'scheduled' },
  { id: '3', text: 'Review budget deck', start_time: '16:00', end_time: '17:00', status: 'scheduled' },
  { id: '4', text: 'Board meeting', start_time: '17:00', end_time: '18:00', status: 'scheduled', origin: 'calendar' },
];
const parse = (t: string) => R.parseTalk(t, { now, slots }).map(({ said, ...a }) => a as any);
const one = (t: string): any => { const r = parse(t); assert.equal(r.length, 1, JSON.stringify(r)); return r[0]; };

test('two things in one sentence, with dates and a time range', () => {
  const [a, b] = parse('Call the bank tomorrow at 10 and meeting with Ravi on Friday from 3 to 4 pm');
  assert.deepEqual([a.type, a.text, a.date, a.from], ['task', 'Call the bank', '2026-12-12', '10:00']);
  assert.deepEqual([b.type, b.text, b.date, b.from, b.to, b.duration_min], ['meeting', 'Meeting with Ravi', '2026-12-18', '15:00', '16:00', 60]);
});

test('lead-in words are dropped from the name', () => {
  assert.equal(one('Remind me to pay rent on the 15th').text, 'Pay rent');
  assert.equal(one('Add a task to buy groceries this evening').text, 'Buy groceries');
  assert.equal(one('okay so I need to send the invoice').text, 'Send the invoice');
});

test('dates', () => {
  assert.equal(one('Pay rent on the 15th').date, '2026-12-15');
  assert.equal(one('Book tickets in 3 days').date, '2026-12-14');
  assert.equal(one('Dentist appointment on December 20 at 11:15 am').date, '2026-12-20');
  assert.equal(one('Renew licence on 5th January').date, '2027-01-05');
  assert.equal(one('Plan the offsite next week').date, '2026-12-18');
  assert.equal(one('Pay bills day after tomorrow').date, '2026-12-13');
  assert.equal(one('Send report this Friday').date, '2026-12-11');
});

test('times', () => {
  assert.equal(one('Call mom at half past 8 tonight').from, '20:30');
  assert.equal(one('Lunch with Priya at 1 tomorrow').from, '13:00');
  assert.equal(one('Submit the report by 5:30 pm today').from, '17:30');
  assert.equal(one('Standup at 9.45 tomorrow').from, '09:45');
  const r = one('Meeting 11 to 1 pm on Monday');
  assert.deepEqual([r.from, r.to], ['11:00', '13:00']);
  const d = one('Schedule a meeting with the design team at 3 for an hour');
  assert.deepEqual([d.text, d.from, d.to, d.duration_min], ['Meeting with the design team', '15:00', '16:00', 60]);
  assert.equal(one('Call Suresh tomorrow morning').from, '09:00');
});

test('a time already past today moves to tomorrow when no day was said', () => {
  assert.equal(one('Call Anil at 9 am').date, '2026-12-12');
  assert.equal(one('Call Anil at 4').date, '2026-12-11');
});

test('numbers that are not times are left alone', () => {
  const r = one('Prepare the slides for the 2 to 3 people coming');
  assert.equal(r.from, null);
  assert.match(r.text, /2 to 3 people/);
});

test('kind, priority and repeat', () => {
  const f = one('Follow up with Suresh next Monday morning, it is urgent');
  assert.deepEqual([f.type, f.text, f.priority], ['followup', 'Follow up with Suresh', 1]);
  assert.equal(one('Renew passport whenever I can, low priority').priority, 3);
  const g = one('Gym every day at 7 am');
  assert.deepEqual([g.text, g.recurring], ['Gym', true]);
});

test('"done" is matched to today\'s plan, never to a calendar block', () => {
  assert.deepEqual(one('I finished the gym'), { kind: 'done', slotId: '1', slotText: 'Gym', text: 'Gym' });
  assert.equal(one('mark call the bank as done').slotId, '2');
  assert.equal(one('the budget review is done').slotId, '3');
  assert.equal(one('done with board meeting').slotId, null);
  assert.equal(one('I finished the tax filing').slotId, null);
});

test('questions are answered from the plan', () => {
  assert.deepEqual(one("What's on tomorrow?"), { kind: 'ask', what: 'day', date: '2026-12-12' });
  const next = one("what's next");
  assert.equal(next.what, 'next');
  assert.equal(R.describePlan(slots, next, now), 'Next is Call the bank at 2:00 PM.');
  assert.match(R.describePlan(slots, { what: 'day', date: '2026-12-11' }, now), /^You have 4 things today: Gym at 7:00 AM/);
  assert.equal(R.describePlan([], { what: 'day', date: '2026-12-12' }, now), 'Nothing is planned for tomorrow yet.');
});

test('a list of names stays one task', () => {
  assert.equal(one('Call Ravi, Suresh and Mahesh about the launch').text, 'Call Ravi, Suresh and Mahesh about the launch');
});

const add = (o: Partial<R.AddAction>): R.AddAction => ({ kind: 'add', type: 'task', text: 'X', date: null, from: null, to: null, duration_min: 30, priority: 2, recurring: false, said: '', ...o });

test('problems are caught before saving', () => {
  assert.match(R.problemWith(add({ date: '2026-12-11', from: '10:00' }), now), /already passed/);
  assert.match(R.problemWith(add({ date: '2026-12-12', from: '10:00', to: '09:00' }), now), /end time/);
  assert.equal(R.problemWith(add({ date: '2026-12-12', from: '10:00' }), now), null);
});

// ---------- the Light AI, and falling back to the reader ----------

const ctx = { now, slots };
const fakeAi = (reply: string | (() => Promise<string>), status: 'ready' | 'missing' = 'ready'): OnDeviceAi => ({
  downloadLabel: 'test', async supported() { return { ok: true }; }, async status() { return status; },
  async download() {}, async remove() {},
  generate: typeof reply === 'string' ? async () => reply : reply,
});

test('the AI answer is used when it agrees with what was clearly said', async () => {
  const said = 'call the bank tomorrow at 10 and lunch with Priya on Monday at 1';
  const reply = 'Sure! [{"kind":"add","type":"task","text":"Call the bank","date":"2026-12-12","from":"10:00","to":null,"priority":2,"recurring":false},' +
    '{"kind":"add","type":"meeting","text":"Lunch with Priya","date":"2026-12-14","from":"13:00","to":null,"priority":2,"recurring":false}]';
  const r = await interpretTalk(said, ctx, fakeAi(reply));
  assert.equal(r.by, 'ai');
  assert.deepEqual(r.actions.map((a: any) => [a.text, a.date, a.from]), [['Call the bank', '2026-12-12', '10:00'], ['Lunch with Priya', '2026-12-14', '13:00']]);
});

test('the reader wins when the AI loses a time that was said', async () => {
  const reply = '[{"kind":"add","type":"task","text":"Call the bank","date":"2026-12-12","from":"11:00","to":null,"priority":2,"recurring":false}]';
  const r = await interpretTalk('call the bank tomorrow at 10', ctx, fakeAi(reply));
  assert.equal(r.by, 'reader');
  assert.equal((r.actions[0] as any).from, '10:00');
});

test('the reader wins when the AI is slow, broken, not downloaded, or makes up a slot', async () => {
  assert.equal((await interpretTalk('call the bank at 4', ctx, fakeAi(() => new Promise((res) => setTimeout(() => res('[]'), 200))), 50)).by, 'reader');
  assert.equal((await interpretTalk('call the bank at 4', ctx, fakeAi(async () => { throw new Error('boom'); }))).by, 'reader');
  assert.equal((await interpretTalk('call the bank at 4', ctx, fakeAi('not json'))).by, 'reader');
  assert.equal((await interpretTalk('call the bank at 4', ctx, fakeAi('[]', 'missing'))).by, 'reader');
  assert.equal(parseAiReply('[{"kind":"done","slot_id":"99"}]', 'x', ctx), null);
  assert.equal(parseAiReply('[{"kind":"done","slot_id":"4"}]', 'x', ctx), null); // a calendar block
});

test('AI replies are cleaned up', () => {
  const a = parseAiReply('[{"kind":"add","type":"party","text":"plan offsite","date":"soon","from":"9:5","to":"08:00","priority":7},{"kind":"done","slot_id":"1"},{"kind":"ask","what":"next"}]', 'x', ctx)!;
  assert.deepEqual(a[0], { kind: 'add', type: 'task', text: 'Plan offsite', date: null, from: null, to: null, duration_min: 30, priority: 2, recurring: false, said: 'x' });
  assert.deepEqual(a[1], { kind: 'done', slotId: '1', slotText: 'Gym', text: 'Gym', said: 'x' });
  assert.deepEqual(a[2], { kind: 'ask', what: 'next', date: '2026-12-11', said: 'x' });
  assert.equal(aiAgreesWithReader([{ ...a[0], date: '2026-12-01' } as R.AddAction], [], now), false); // a day in the past
});

// ---------- contacts by voice ----------

test('a contact with company, phone, email and where you met', () => {
  const c = one('Add contact Ravi Kumar from Infosys, phone 98765 43210, email ravi at infosys dot com, met at AgriTech Expo');
  assert.deepEqual([c.kind, c.name, c.company, c.phone, c.email, c.notes],
    ['contact', 'Ravi Kumar', 'Infosys', '+91 98765 43210', 'ravi@infosys.com', 'Met at AgriTech Expo']);
});

test('spoken digits and "I met …"', () => {
  const c = one('I met Priya Sharma, her number is nine eight seven six five double four three two one');
  assert.equal(c.kind, 'contact');
  assert.equal(c.name, 'Priya Sharma');
  assert.equal(c.phone, '+91 98765 44321');
});

test('a contact and a call with them in one go', () => {
  const [c, t] = parse('save a contact called Anil, email anil.k@gmail.com and call him tomorrow at 10');
  assert.deepEqual([c.kind, c.name, c.email], ['contact', 'Anil', 'anil.k@gmail.com']);
  assert.deepEqual([t.kind, t.text, t.date, t.from], ['add', 'Call Anil', '2026-12-12', '10:00']);
});

test('a contact needs a name, and a good email', () => {
  assert.match(R.problemWith({ kind: 'contact', name: '', phone: null, company: '', email: '', notes: '', said: '' })!, /name/i);
  assert.match(R.problemWith({ kind: 'contact', name: 'Ravi', phone: null, company: '', email: 'ravi@', notes: '', said: '' })!, /email/i);
  assert.equal(R.problemWith({ kind: 'contact', name: 'Ravi', phone: '+91 98765 43210', company: '', email: 'r@x.com', notes: '', said: '' }), null);
});

test('spoken emails in an email box', () => {
  assert.equal(R.spokenEmail('Ravi dot K at Gmail dot com'), 'ravi.k@gmail.com');
  assert.equal(R.spokenEmail('anil_k@yahoo.in'), 'anil_k@yahoo.in');
});

test('the AI can add a contact, but must keep the number that was said', async () => {
  const said = 'add contact Ravi Kumar phone 98765 43210';
  const good = '[{"kind":"contact","name":"Ravi Kumar","phone":"9876543210","company":"","email":"","notes":""}]';
  const r = await interpretTalk(said, ctx, fakeAi(good));
  assert.equal(r.by, 'ai');
  assert.deepEqual([(r.actions[0] as any).name, (r.actions[0] as any).phone], ['Ravi Kumar', '+91 98765 43210']);
  const bad = '[{"kind":"contact","name":"Ravi Kumar","phone":"9876543211","company":"","email":"","notes":""}]';
  const r2 = await interpretTalk(said, ctx, fakeAi(bad));
  assert.equal(r2.by, 'reader');
  assert.equal((r2.actions[0] as any).phone, '+91 98765 43210');
});

// ---------- one sentence fills a whole form ----------

test('the contact form is filled from one sentence, with or without commas', () => {
  const a = R.contactFromSpeech('Ravi Kumar Infosys 9876543210 ravi at infosys dot com', now).contact!;
  assert.deepEqual([a.name, a.company, a.phone, a.email], ['Ravi Kumar', 'Infosys', '+91 98765 43210', 'ravi@infosys.com']);
  const b = R.contactFromSpeech('Ravi Kumar, Infosys, 98765 43210, met at AgriTech Expo', now).contact!;
  assert.deepEqual([b.name, b.company, b.notes], ['Ravi Kumar', 'Infosys', 'Met at AgriTech Expo']);
  const c = R.contactFromSpeech('name is Priya Sharma company Tata Steel mobile 98765 12345', now).contact!;
  assert.deepEqual([c.name, c.company, c.phone], ['Priya Sharma', 'Tata Steel', '+91 98765 12345']);
});

test('a follow-up said with the contact comes along', () => {
  const r = R.contactFromSpeech('Suresh Reddy, he works at Tata Steel, his number is 98765 43210 and follow up with him next Monday', now);
  assert.deepEqual([r.contact!.name, r.contact!.company], ['Suresh Reddy', 'Tata Steel']);
  assert.deepEqual([r.task!.type, r.task!.text, r.task!.date], ['followup', 'Follow up with Suresh', '2026-12-14']);
});

test('the task form is filled from one sentence', () => {
  const a = R.itemFromSpeech('Meet Suresh about the quote tomorrow from 3 to 4 pm, urgent', now)!;
  assert.deepEqual([a.text, a.date, a.from, a.to, a.priority], ['Meet Suresh about the quote', '2026-12-12', '15:00', '16:00', 1]);
});
