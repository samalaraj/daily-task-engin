'use strict';
// Browser check of the Talk (voice) flow against a running server (node src/server.js).
// Speech-to-text is faked so the test is repeatable: window.__say(text) is what the mic "hears".
// Run: DATA_DIR=... node src/server.js & node test/voice-e2e.js
const { chromium } = require('playwright');
const { DatabaseSync } = require('node:sqlite');
const path = require('path');

const BASE = process.env.BASE || 'http://localhost:4100';
const DB_PATH = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'engine.db');
const SHOTS = process.env.SHOTS || '';

const FAKE_SPEECH = `
  window.__heard = '';
  window.__say = (t) => { window.__heard = t; };
  class FakeRec {
    start() { FakeRec.live = this; window.__listening = true; }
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
  window.speechSynthesis && (window.speechSynthesis.speak = (u) => { window.__spoken = (window.__spoken || []).concat(u.text); });
`;

function verifyToken(email) {
  const db = new DatabaseSync(DB_PATH);
  const row = db.prepare('SELECT verify_token FROM users WHERE email = ?').get(email);
  db.close();
  return row && row.verify_token;
}

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, userAgent: 'Mozilla/5.0 (Linux; Android 14) Mobile', deviceScaleFactor: SHOTS ? 2 : 1 });
  await ctx.addInitScript(FAKE_SPEECH);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const step = (m) => console.log('•', m);
  const expect = (cond, msg) => { if (!cond) throw new Error('FAILED: ' + msg); };

  const email = `voice-${Date.now()}@example.com`;
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await page.click('#authTabs button[data-mode="signup"]');
  await page.fill('#authEmail', email);
  await page.fill('#authPassword', 'testpass123');
  await page.click('#authSubmitBtn');
  await page.waitForTimeout(300);
  await page.request.get(`${BASE}/auth/verify?token=${verifyToken(email)}`);
  await page.click('#authTabs button[data-mode="login"]');
  await page.fill('#authEmail', email);
  await page.fill('#authPassword', 'testpass123');
  await page.click('#authSubmitBtn');
  await page.waitForSelector('#talkFab', { state: 'visible' });
  step('signed in, Talk button visible');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/1-home.png` });

  // 1. Two things in one go, then save.
  await page.click('#talkFab');
  await page.waitForSelector('.talk-mic.listening');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/2-listening.png` });
  await page.evaluate(() => window.__say('Call the bank tomorrow at 10 am and meeting with Ravi tomorrow from 3 to 4 pm, it is urgent'));
  await page.click('#talkMicBtn');
  await page.waitForSelector('[data-testid="talk-item-1"]');
  const heard = await page.textContent('#talkBody');
  expect(/Call the bank/.test(heard) && /Meeting with Ravi/.test(heard) && /high priority/.test(heard), 'review shows both items: ' + heard);
  step('heard two items');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/3-review.png` });

  // Edit the first one's name.
  await page.click('[data-testid="talk-item-0"] button[aria-label="Edit"]');
  await page.fill('#talkEdText', 'Call the bank about the loan');
  await page.click('#talkBody button:has-text("Done")');
  expect((await page.textContent('#talkBody')).includes('Call the bank about the loan'), 'edit applied');
  step('edited an item');

  await page.click('#talkSaveBtn');
  await page.waitForSelector('[data-testid="talk-result"]');
  const result = await page.textContent('[data-testid="talk-result"]');
  expect(/Added 2 things/.test(result), 'result: ' + result);
  step('saved: ' + result.replace(/\s+/g, ' ').slice(0, 140));
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/4-result.png` });
  expect((await page.evaluate(() => window.__spoken || [])).some(t => /Added 2 things/.test(t)), 'result was read aloud');

  // 2. Ask a question.
  await page.click('#talkBody button:has-text("Say something else")');
  await page.waitForSelector('.talk-mic.listening');
  await page.evaluate(() => window.__say("What's on tomorrow?"));
  await page.click('#talkMicBtn');
  await page.waitForSelector('.talk-answer');
  const answer = await page.textContent('.talk-answer');
  expect(/You have 2 things tomorrow/.test(answer) && /Call the bank about the loan at 10:00 AM/.test(answer), 'answer: ' + answer);
  step('answered: ' + answer);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/5-answer.png` });

  // 3. Typing instead, and marking something done today.
  const uid = await page.evaluate(() => currentUser.id);
  const today = await page.evaluate(() => VoiceReader.localDateStr(new Date()));
  await page.evaluate(async ([uid, today]) => api('POST', `/users/${uid}/plans/${today}/slots`, { start_time: '23:00', end_time: '23:30', text: 'Evening walk' }), [uid, today]);
  await page.click('#talkBody button:has-text("Done")');
  await page.click('#talkFab');
  await page.click('#talkBody button:has-text("Type instead")');
  await page.fill('#talkText', 'I finished the evening walk');
  await page.click('#talkContinueBtn');
  await page.waitForSelector('[data-testid="talk-item-0"]');
  expect((await page.textContent('#talkBody')).includes('Mark done: Evening walk'), 'done matched');
  await page.click('#talkSaveBtn');
  await page.waitForSelector('[data-testid="talk-result"]');
  expect(/marked one thing done/i.test(await page.textContent('[data-testid="talk-result"]')), 'marked done');
  const plan = await page.evaluate(async ([uid, today]) => api('GET', `/users/${uid}/plans/${today}`), [uid, today]);
  expect(plan.slots.find(s => s.text === 'Evening walk').status === 'done', 'slot is done on the server');
  step('typed "I finished the evening walk" and it was marked done');

  // 4. Inbox items were saved with source "voice".
  const db = new DatabaseSync(DB_PATH);
  const rows = db.prepare(`SELECT i.text, i.source, i.priority FROM inbox_items i JOIN users u ON u.id = i.user_id WHERE u.email = ?`).all(email);
  db.close();
  expect(rows.length === 2 && rows.every(r => r.source === 'voice') && rows.find(r => /Ravi/.test(r.text)).priority === 1, 'db rows: ' + JSON.stringify(rows));
  step('saved with source "voice"');

  // 5. Browser with no speech recognition (e.g. Firefox): typing still works.
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx2.addInitScript(() => { delete window.webkitSpeechRecognition; delete window.SpeechRecognition; });
  const p2 = await ctx2.newPage();
  await p2.goto(BASE + '/', { waitUntil: 'networkidle' });
  await p2.fill('#authEmail', email);
  await p2.fill('#authPassword', 'testpass123');
  await p2.click('#authSubmitBtn');
  await p2.click('#talkFab');
  await p2.waitForSelector('#talkText');
  expect(/Voice isn't available/.test(await p2.textContent('#talkBody')), 'no-voice notice');
  if (SHOTS) await p2.screenshot({ path: `${SHOTS}/6-desktop-no-voice.png` });
  step('no-voice browser falls back to typing');

  expect(!errors.length, 'page errors: ' + errors.join('; '));
  console.log('\nVOICE E2E PASSED');
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
