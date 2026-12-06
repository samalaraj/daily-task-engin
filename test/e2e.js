'use strict';
// Headless-browser end-to-end check of the wired frontend against the live
// backend. Not a unit test — this drives the actual page via real clicks,
// same as a person would, to catch wiring bugs plain API curls can't see.
const { chromium } = require('/opt/npm-tools/node_modules/playwright');

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 420, height: 900 } });
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', msg => {
    if (msg.type() !== 'error') return;
    // Chrome logs any non-2xx fetch to the console even when the app's own
    // try/catch handles it cleanly (e.g. "no plan yet" 404s before a plan
    // exists) — that's expected here, not a bug. Only flag anything else.
    if (/Failed to load resource.*404/.test(msg.text())) return;
    errors.push('console: ' + msg.text());
  });

  await page.goto('http://localhost:4100/', { waitUntil: 'networkidle' }); // single combined server, same-origin API
  await page.waitForTimeout(500);

  const conn = await page.textContent('#connState');
  console.log('[conn]', conn);
  if (!conn.includes('connected')) throw new Error('FAILED: frontend did not connect to engine');

  // --- Add 3 inbox items ---
  async function addItem(text, type, dur) {
    await page.click(`#typeRow button[data-type="${type}"]`);
    await page.fill('#newText', text);
    await page.fill('#newDur', String(dur));
    await page.click('#tab-inbox button.full'); // the "Add" button (text= was ambiguous vs "+ Add empty slot")
    await page.waitForTimeout(200);
  }
  await addItem('Review Hub-4 doc', 'task', 45);
  await addItem('Call architect', 'followup', 20);
  await addItem('Vendor meeting - flour mill', 'meeting', 60);

  const inboxText = await page.textContent('#inboxList');
  console.log('[inbox after add]', inboxText.replace(/\s+/g, ' ').trim());
  if (!inboxText.includes('Review Hub-4 doc')) throw new Error('FAILED: inbox item not rendered after add');

  // --- Go to Plan tab, set work hours, generate ---
  await page.click('nav button[data-tab="plan"]');
  await page.waitForTimeout(200);
  await page.fill('#workStart', '09:00');
  await page.fill('#workEnd', '18:00');
  await page.click('button:has-text("Save hours")');
  await page.waitForTimeout(200);
  await page.click('button:has-text("Generate Tomorrow")');
  await page.waitForTimeout(400);

  // Slot text lives in <input> values, not textContent, so read those directly.
  const slotTexts = await page.$$eval('#planList input[type="text"]', els => els.map(e => e.value));
  console.log('[plan slot texts after generate]', slotTexts);
  if (!slotTexts.includes('Review Hub-4 doc')) throw new Error('FAILED: plan did not render scheduled items');

  // Inbox should now be empty (consumed into the plan)
  await page.click('nav button[data-tab="inbox"]');
  await page.waitForTimeout(200);
  const inboxAfterGen = await page.textContent('#inboxList');
  console.log('[inbox after generate]', inboxAfterGen.replace(/\s+/g, ' ').trim());
  if (!inboxAfterGen.includes('Inbox is empty')) throw new Error('FAILED: inbox not cleared after generate (items would duplicate)');

  // --- Add a manual slot on Plan tab ---
  await page.click('nav button[data-tab="plan"]');
  await page.waitForTimeout(200);
  await page.click('button:has-text("Add something not in your Inbox")');
  await page.waitForTimeout(300);
  const slotTexts2 = await page.$$eval('#planList input[type="text"]', els => els.map(e => e.value));
  if (!slotTexts2.includes('New item')) throw new Error('FAILED: manual slot not added');
  console.log('[plan with manual slot OK]', slotTexts2);

  // --- Simulate "today" by generating a plan for TODAY too, then run the
  // done/not-done/close/rollover loop through the actual UI. ---
  const todayISO = new Date().toISOString().slice(0, 10);
  await page.evaluate(async (date) => {
    // call the same api() helper the page itself uses, to stay UI-realistic
    await api('POST', `/users/${ids.userId}/inbox`, { text: 'Pay flour-mill vendor invoice', type: 'task', duration_min: 15, priority: 1 });
    await api('POST', `/users/${ids.userId}/plans/generate`, { plan_date: date });
  }, todayISO);

  await page.click('nav button[data-tab="today"]');
  await page.waitForTimeout(300);
  const todayText = await page.$$eval('#todayList .item .t', els => els.map(e => e.textContent));
  console.log('[today items]', todayText);
  if (!todayText.includes('Pay flour-mill vendor invoice')) throw new Error('FAILED: today view missing scheduled item');

  // Open the outcome panel (tapping Update) and mark it Done
  await page.click('#todayList .update-btn');
  await page.waitForTimeout(200);
  await page.click('#todayList .outcome-panel button:has-text("Done")');
  await page.waitForTimeout(300);
  const statusBadge = await page.textContent('#todayList .status-badge');
  if (!statusBadge.includes('Done')) throw new Error('FAILED: choosing Done in the outcome panel did not mark the slot done');
  console.log('[marked done OK]');

  // Close out the day
  page.once('dialog', d => d.accept());
  await page.click('button:has-text("Close out day")');
  await page.waitForTimeout(400);

  await page.click('nav button[data-tab="history"]');
  await page.waitForTimeout(300);
  const histText = await page.textContent('#historyList');
  console.log('[history after close]', histText.replace(/\s+/g, ' ').trim());
  if (!/1\/1 done/.test(histText)) throw new Error('FAILED: history does not show 1/1 done for today');

  await browser.close();

  if (errors.length) {
    console.log('--- console/page errors seen ---');
    errors.forEach(e => console.log(e));
    throw new Error('FAILED: JS errors occurred during the run');
  }
  console.log('\nALL CHECKS PASSED');
})().catch(e => { console.error(e); process.exit(1); });
