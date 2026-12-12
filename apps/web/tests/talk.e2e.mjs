// Browser check of Talk in the built web app (npm run web:build first), with a stand-in API
// and faked speech-to-text, so it runs without the .NET server or a microphone.
//   node apps/web/tests/talk.e2e.mjs        (SHOTS=/some/dir to save screenshots)
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'out');
const SHOTS = process.env.SHOTS || '';
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = ymd(new Date());
const tomorrow = ymd(new Date(Date.now() + 864e5));

// ---- the built site ----
const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.txt': 'text/plain', '.wasm': 'application/wasm' };
const site = http.createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  try { const b = await readFile(path.join(OUT, p)); res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] ?? 'application/octet-stream' }); res.end(b); }
  catch { const b = await readFile(path.join(OUT, 'index.html')); res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(b); }
});
await new Promise((r) => site.listen(4310, r));
const BASE = 'http://localhost:4310';

// ---- a stand-in for the .NET API ----
const me = { id: 'u1', org_id: 'o1', name: 'Raj', email: 'raj@example.com', phone: null, timezone: 'Asia/Kolkata', work_start: '09:00', work_end: '18:00', lunch_start: '13:00', lunch_dur_min: 45, auto_generate_time: '20:00', reminder_lead_min: 15, quiet_start: '22:00', quiet_end: '07:00', notify_email: false, notify_push: false, card_company: null, card_title: null, card_email: null, card_linkedin: null };
const items = [];
const contacts = [];
const plans = { [today]: [{ id: 's1', plan_id: 'p1', inbox_item_id: null, start_time: '23:00', end_time: '23:30', text: 'Evening walk', type: 'task', status: 'scheduled', priority: 2, origin: 'manual', comment: null, rollover_count: 0, recurring: false }] };
let slotN = 2;
async function fakeApi(route) {
  const req = route.request();
  const url = new URL(req.url());
  const p = url.pathname;
  const body = req.postData() ? JSON.parse(req.postData()) : {};
  const json = (status, data) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
  if (p === '/api/me') return json(200, me);
  if (p === '/api/inbox' && req.method() === 'POST') {
    const item = { id: `i${items.length + 1}`, ...body };
    items.push(item);
    let placed = null;
    if (body.scheduled_for) {
      placed = { id: `s${slotN++}`, plan_id: 'p', inbox_item_id: item.id, start_time: body.preferred_time ?? '09:00', end_time: '23:59', text: body.text, type: body.type, status: 'scheduled', priority: body.priority, origin: 'auto', comment: null, rollover_count: 0, recurring: !!body.recurring };
      (plans[body.scheduled_for] ??= []).push(placed);
    }
    return json(201, { item, placed_slot: placed });
  }
  if (p === '/api/inbox') return json(200, items.filter((i) => !i.scheduled_for));
  let m = /^\/api\/plans\/(\d{4}-\d{2}-\d{2})$/.exec(p);
  if (m) return json(200, { id: 'p', plan_date: m[1], slots: (plans[m[1]] ?? []).sort((a, b) => a.start_time.localeCompare(b.start_time)) });
  m = /^\/api\/slots\/(\w+)\/outcome$/.exec(p);
  if (m) { const s = Object.values(plans).flat().find((x) => x.id === m[1]); s.status = body.outcome; return json(200, { slot: s }); }
  if (p === '/api/contacts' && req.method() === 'POST') {
    const c = { id: `c${contacts.length + 1}`, phone: null, company: null, email: null, notes: null, photo_data_url: null, created_at: new Date().toISOString(), ...body };
    contacts.push(c);
    return json(201, c);
  }
  if (p === '/api/contacts') return json(200, contacts);
  if (p === '/api/history') return json(200, []);
  return json(200, {});
}

const FAKE_SPEECH = `
  window.__heard = '';
  window.__say = (t) => { window.__heard = t; };
  class FakeRec {
    start() { window.__listening = true; }
    stop() {
      window.__listening = false;
      const t = window.__heard; window.__heard = '';
      setTimeout(() => {
        if (t) this.onresult && this.onresult({ results: [Object.assign([{ transcript: t }], { isFinal: true })] });
        this.onend && this.onend();
      }, 20);
    }
    abort() { this.stop(); }
  }
  window.SpeechRecognition = window.webkitSpeechRecognition = FakeRec;
  window.__spoken = [];
  speechSynthesis.speak = (u) => { window.__spoken.push(u.text); };
  localStorage.setItem('planahead.session', 'test-token');
`;

const browser = await chromium.launch();
const expect = (c, m) => { if (!c) throw new Error('FAILED: ' + m); };
const step = (m) => console.log('•', m);
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: SHOTS ? 2 : 1, userAgent: 'Mozilla/5.0 (Linux; Android 14) Mobile Chrome' });
  await ctx.addInitScript(FAKE_SPEECH);
  await ctx.route(/\/api\//, fakeApi);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const testId = (id) => page.locator(`[data-testid="${id}"]`);

  await page.goto(BASE + '/');
  await testId('talk-fab').waitFor();
  step('signed in, Talk button visible');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/1-home.png` });

  // 1. Two things at once, edit one, save.
  await testId('talk-fab').click();
  await testId('talk-mic').click();
  await page.waitForFunction(() => window.__listening);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/2-listening.png` });
  await page.evaluate(() => window.__say('Call the bank tomorrow at 10 am and meeting with Ravi tomorrow from 3 to 4 pm, it is urgent'));
  await testId('talk-mic').click();
  await testId('heard-1').waitFor();
  const heard = await page.locator('body').innerText();
  expect(/Call the bank/.test(heard) && /Meeting with Ravi/.test(heard) && /high priority/.test(heard), 'heard both: ' + heard);
  expect(/built-in reader/.test(heard), 'says which reader');
  step('heard two items');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/3-review.png` });
  await testId('edit-0').click();
  await testId('edit-text').fill('Call the bank about the loan');
  await testId('edit-done').click();
  expect((await page.locator('body').innerText()).includes('Call the bank about the loan'), 'edit applied');
  step('edited an item');
  await testId('talk-save').click();
  await testId('talk-result').waitFor();
  const result = await testId('talk-result').innerText();
  expect(/Added 2 things/.test(result), 'result: ' + result);
  expect(items.length === 2 && items.every((i) => i.source === 'voice') && items[1].priority === 1 && items[0].scheduled_for === tomorrow && items[0].preferred_time === '10:00', 'saved: ' + JSON.stringify(items));
  expect((await page.evaluate(() => window.__spoken)).some((t) => /Added 2 things/.test(t)), 'read aloud');
  step('saved with source "voice" and read aloud: ' + result.replace(/\s+/g, ' ').slice(0, 120));
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/4-result.png` });

  // 2. A question.
  await testId('talk-again').click();
  await page.waitForFunction(() => window.__listening);
  await page.evaluate(() => window.__say("What's on tomorrow?"));
  await testId('talk-mic').click();
  await testId('heard-0').waitFor();
  const answer = await testId('heard-0').innerText();
  expect(/You have 2 things tomorrow/.test(answer) && /Call the bank about the loan at 10:00 AM/.test(answer), 'answer: ' + answer);
  step('answered: ' + answer.split('\n')[1]);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/5-answer.png` });

  // 3. Typing instead, and marking something done.
  await testId('talk-close').click();
  await testId('talk-fab').click();
  await testId('talk-type').click();
  await testId('talk-text').fill('I finished the evening walk');
  await testId('talk-continue').click();
  await testId('heard-0').waitFor();
  expect((await testId('heard-0').innerText()).includes('Mark done: Evening walk'), 'matched');
  await testId('talk-save').click();
  await testId('talk-result').waitFor();
  expect(plans[today][0].status === 'done', 'slot marked done');
  step('typed "I finished the evening walk" and it was marked done');

  // 4. A new contact and a call with them, in one sentence.
  await testId('talk-done').click();
  await testId('talk-fab').click();
  await testId('talk-mic').click();
  await page.waitForFunction(() => window.__listening);
  await page.evaluate(() => window.__say('Add contact Ravi Kumar from Infosys, phone nine eight seven six five four three two one zero, email ravi at infosys dot com, met at AgriTech Expo and call him tomorrow at 11'));
  await testId('talk-mic').click();
  await testId('heard-1').waitFor();
  const heardC = await page.locator('body').innerText();
  expect(/New contact: Ravi Kumar/.test(heardC) && /Infosys/.test(heardC) && /\+91 98765 43210/.test(heardC) && /ravi@infosys\.com/.test(heardC) && /Call Ravi/.test(heardC), 'contact heard: ' + heardC);
  step('heard a contact and a call');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/6-contact-review.png` });
  await testId('edit-0').click();
  await testId('edit-company').fill('Infosys Ltd');
  await testId('edit-done').click();
  await testId('talk-save').click();
  await testId('talk-result').waitFor();
  const resC = await testId('talk-result').innerText();
  expect(/Saved one contact and added one thing/.test(resC) && /Ravi Kumar: saved to your contacts/.test(resC), 'contact result: ' + resC);
  const ravi = contacts.find((c) => c.name === 'Ravi Kumar');
  expect(ravi && ravi.company === 'Infosys Ltd' && ravi.phone === '+91 98765 43210' && ravi.email === 'ravi@infosys.com' && /AgriTech Expo/.test(ravi.notes), 'contact saved: ' + JSON.stringify(contacts));
  const call = items.find((i) => i.text === 'Call Ravi');
  expect(call && call.contact_id === ravi.id && call.preferred_time === '11:00', 'call linked to contact: ' + JSON.stringify(items));
  step('saved the contact and linked the call to it: ' + resC.replace(/\s+/g, ' ').slice(0, 90));
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/7-contact-result.png` });

  // 5. The Contacts page: every box has a mic.
  await testId('talk-done').click();
  await testId('tab-contacts').click();
  await testId('contact-filter-mic').waitFor();
  await testId('contacts-add').click();
  const dictate = async (id, words) => {
    await testId(id).click();
    await page.waitForFunction(() => window.__listening);
    await page.evaluate((w) => window.__say(w), words);
    await testId(id).click();
    await page.waitForFunction(() => !window.__listening);
    await page.waitForTimeout(80);
  };
  await dictate('contact-name-mic', 'Priya Sharma');
  await dictate('contact-phone-mic', 'nine eight seven six five one two three four five');
  await dictate('contact-company-mic', 'Tata Steel');
  await dictate('contact-email-mic', 'priya dot sharma at tata dot com');
  await dictate('contact-notes-mic', 'interested in the cold press oil');
  const vals = await page.evaluate(() => ['contact-name', 'contact-phone', 'contact-company', 'contact-email', 'contact-notes'].map((id) => document.querySelector(`[data-testid="${id}"]`).value));
  expect(JSON.stringify(vals) === JSON.stringify(['Priya Sharma', '98765 12345', 'Tata Steel', 'priya.sharma@tata.com', 'interested in the cold press oil']), 'dictated fields: ' + JSON.stringify(vals));
  step('Contacts page: name, phone, company, email and notes all filled by voice');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/8-contact-form.png` });
  await testId('save-contact').click();
  await page.waitForFunction(() => document.body.innerText.includes('Priya Sharma'));
  expect(contacts.some((c) => c.name === 'Priya Sharma' && c.phone === '+91 98765 12345' && c.email === 'priya.sharma@tata.com'), 'Priya saved: ' + JSON.stringify(contacts));
  step('saved the contact typed by voice');

  // Mics on the other pages too.
  for (const [tab, ids] of [['create', ['search-mic']], ['settings', []]]) {
    await testId(`tab-${tab}`).click();
    for (const id of ids) await testId(id).waitFor({ timeout: 5000 });
  }
  step('Create page search has a mic');

  // 6. Settings shows the Light AI card (no WebGPU in this test browser, so it says why).
  await page.locator('[data-testid="tab-settings"]').click();
  await testId('voice-card').waitFor();
  const card = await testId('voice-card').innerText();
  expect(/Light AI in this browser/.test(card) && /WebGPU/.test(card), 'AI card: ' + card);
  step('Settings: ' + card.split('\n').slice(2, 3).join(' '));
  if (SHOTS) { await testId('voice-card').scrollIntoViewIfNeeded(); await page.screenshot({ path: `${SHOTS}/9-settings.png` }); }

  // 7. A browser with no speech recognition.
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx2.addInitScript(() => { localStorage.setItem('planahead.session', 't'); delete window.SpeechRecognition; delete window.webkitSpeechRecognition; });
  await ctx2.route(/\/api\//, fakeApi);
  const p2 = await ctx2.newPage();
  await p2.goto(BASE + '/');
  await p2.locator('[data-testid="talk-fab"]').click();
  await p2.locator('[data-testid="talk-text"]').waitFor();
  expect(/Voice isn't available in this browser/.test(await p2.locator('body').innerText()), 'no-voice notice');
  step('no-voice browser falls back to typing');

  expect(!errors.length, 'page errors: ' + errors.join('; '));
  console.log('\nTALK E2E PASSED');
} finally {
  await browser.close();
  site.close();
}
