'use strict';
// Headless-browser end-to-end check of the wired frontend against the live
// backend, now covering real sign-up/login (since the app is no longer
// anonymous-per-browser) plus the rebuilt Create Task / Plan / Today flows.
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const { DatabaseSync } = require('node:sqlite');
const path = require('path');

const DB_PATH = path.join(__dirname, '..', 'data', 'engine.db');

function getVerifyToken(email) {
  const db = new DatabaseSync(DB_PATH);
  const row = db.prepare('SELECT verify_token FROM users WHERE email = ?').get(email);
  db.close();
  return row && row.verify_token;
}

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 420, height: 900 } });
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', msg => {
    if (msg.type() !== 'error') return;
    if (/Failed to load resource.*404/.test(msg.text())) return;
    errors.push('console: ' + msg.text());
  });

  const email = `e2e-${Date.now()}@example.com`;
  const password = 'testpass123';

  // --- Sign up, verify (via direct DB read, standing in for "click the email link"), log in ---
  await page.goto('http://localhost:4100/', { waitUntil: 'networkidle' });
  await page.waitForTimeout(300);
  await page.click('#authTabs button[data-mode="signup"]');
  await page.fill('#authEmail', email);
  await page.fill('#authPassword', password);
  await page.click('#authSubmitBtn');
  await page.waitForTimeout(300);
  const signupMsg = await page.textContent('#authMsg');
  console.log('[signup]', signupMsg.trim());
  if (!/check your email/i.test(signupMsg)) throw new Error('FAILED: signup did not report success');

  const token = getVerifyToken(email);
  if (!token) throw new Error('FAILED: no verify_token found in DB for new account');
  const verifyResp = await page.request.get(`http://localhost:4100/auth/verify?token=${token}`);
  if (!verifyResp.ok()) throw new Error('FAILED: verify link did not return 200');
  console.log('[verify OK]');

  await page.click('#authTabs button[data-mode="login"]');
  await page.fill('#authEmail', email);
  await page.fill('#authPassword', password);
  await page.click('#authSubmitBtn');
  await page.waitForTimeout(400);
  const conn = await page.textContent('#connState');
  console.log('[conn]', conn);
  if (!conn.includes('connected')) throw new Error('FAILED: did not enter the app after login');

  // --- Create Task: two items for today, placed immediately (no Generate button exists) ---
  async function addTask(text, type, { from, to } = {}) {
    await page.click(`#typeRow button[data-type="${type}"]`);
    await page.fill('#newText', text);
    if (from) await page.fill('#newFrom', from);
    if (to) await page.fill('#newTo', to);
    await page.click('#tab-create button.full');
    await page.waitForTimeout(250);
  }
  await addTask('Review Hub-4 doc', 'task');
  await addTask('Call architect', 'followup');

  await page.click('nav button[data-tab="plan"]');
  await page.waitForTimeout(300);
  const planText = await page.textContent('#planList');
  console.log('[plan after create, no Generate click]', planText.replace(/\s+/g, ' ').trim());
  if (!planText.includes('Review Hub-4 doc') || !planText.includes('Call architect')) {
    throw new Error('FAILED: tasks with today\'s date were not placed into the plan immediately');
  }
  if (await page.locator('button:has-text("Generate")').count()) {
    throw new Error('FAILED: a Generate button still exists — it should have been removed');
  }

  // --- Add a manual slot, then edit and delete it ---
  await page.click('button:has-text("Add new item")');
  await page.waitForTimeout(300);
  let planText2 = await page.textContent('#planList');
  if (!planText2.includes('New item')) throw new Error('FAILED: manual slot not added');

  // find the New item row's edit (✎) button and use it
  const newItemRow = page.locator('#planList .item', { hasText: 'New item' }).first();
  await newItemRow.locator('button.icon-btn').first().click();
  await page.waitForTimeout(200);
  await page.fill('#planList input[type=text]', 'Renamed item');
  await page.click('#planList button:has-text("Save")');
  await page.waitForTimeout(300);
  planText2 = await page.textContent('#planList');
  if (!planText2.includes('Renamed item')) throw new Error('FAILED: edit did not rename the slot');

  const renamedRow = page.locator('#planList .item', { hasText: 'Renamed item' }).first();
  page.once('dialog', d => d.accept());
  await renamedRow.locator('button.icon-btn.danger-ic').click();
  await page.waitForTimeout(300);
  planText2 = await page.textContent('#planList');
  if (planText2.includes('Renamed item')) throw new Error('FAILED: delete did not remove the slot');
  console.log('[edit + delete OK]');

  // --- Today tab: mark the first item Done ---
  await page.click('nav button[data-tab="today"]');
  await page.waitForTimeout(300);
  const todayText = await page.textContent('#todayList');
  console.log('[today items]', todayText.replace(/\s+/g, ' ').trim());
  if (!todayText.includes('Review Hub-4 doc')) throw new Error('FAILED: today view missing scheduled item');

  await page.click('#todayList .update-btn');
  await page.waitForTimeout(200);
  await page.click('#todayList .outcome-panel button:has-text("Done")');
  await page.waitForTimeout(300);
  const statusBadge = await page.textContent('#todayList .status-badge');
  if (!statusBadge.includes('Done')) throw new Error('FAILED: choosing Done did not mark the slot done');
  const stat = await page.textContent('#todayStat');
  console.log('[today stat]', stat);
  if (!/1 of 2 done/.test(stat)) throw new Error('FAILED: today progress stat is wrong, got: ' + stat);

  // --- Close out the day ---
  page.once('dialog', d => d.accept());
  await page.click('button:has-text("Close out day")');
  await page.waitForTimeout(400);
  await page.click('nav button[data-tab="plan"]');
  await page.waitForTimeout(200);
  await page.click('#planViewRow button[data-view="history"]');
  await page.waitForTimeout(300);
  const histText = await page.textContent('#historyList');
  console.log('[history after close]', histText.replace(/\s+/g, ' ').trim());
  if (!/1\/2 done/.test(histText)) throw new Error('FAILED: history does not show 1/2 done for today');
  await page.click('#planViewRow button[data-view="plan"]');

  // --- Settings tab loads this account's values ---
  await page.click('nav button[data-tab="settings"]');
  await page.waitForTimeout(300);
  const workStartVal = await page.inputValue('#workStart');
  if (workStartVal !== '09:00') throw new Error('FAILED: settings did not load work hours, got ' + workStartVal);
  await page.locator('#notifyEmail').click({ force: true }); // the switch's input sits under styled track/knob divs — real taps work via label semantics, but Playwright's actionability check wants the exact element, so force it here
  await page.waitForTimeout(300);
  console.log('[settings OK]');

  // --- My Digital Card: save details (no QR render here — that needs a CDN script) ---
  await page.fill('#cardName', 'Raj Samala');
  await page.fill('#cardTitle', 'Founder');
  await page.fill('#cardCompany', 'Samala Ventures');
  await page.fill('#cardPhone_num', '98765 43210');
  await page.click('button:has-text("Save card details")');
  await page.waitForTimeout(300);
  const toastText = await page.textContent('#toastWrap');
  if (!/saved/i.test(toastText)) throw new Error('FAILED: no save confirmation toast for My Card');
  console.log('[my card save OK]');

  // --- Search finds the renamed-then-deleted... use a still-open item ---
  await page.click('nav button[data-tab="create"]');
  await page.waitForTimeout(200);
  await page.fill('#searchBox', 'architect');
  await page.waitForTimeout(400);
  const searchText = await page.textContent('#searchResults');
  console.log('[search]', searchText.replace(/\s+/g, ' ').trim());
  if (!searchText.includes('Call architect')) throw new Error('FAILED: search did not find a known item');
  await page.fill('#searchBox', '');

  // --- Contacts: add one via the Create tab's 4th type, then schedule a follow-up ---
  await page.click('#typeRow button[data-type="contact"]');
  await page.waitForTimeout(150);
  await page.fill('#contactName', 'Priya Nair');
  await page.fill('#contactPhone_num', '98765 11111');
  await page.fill('#contactCompany', 'GreenLeaf Agritech');
  await page.fill('#contactEmail', 'priya@greenleaf.example');
  await page.fill('#contactNotes', 'Met at AgriTech Expo, interested in cold-press oil');
  await page.click('#createSubmitBtn');
  await page.waitForTimeout(300);
  const contactToast = await page.textContent('#toastWrap');
  if (!/Contact saved/.test(contactToast)) throw new Error('FAILED: no contact-saved toast, got: ' + contactToast);
  const fuPromptVisible = await page.isVisible('#followUpPrompt');
  if (!fuPromptVisible) throw new Error('FAILED: follow-up prompt did not appear after saving a contact');
  await page.click('#followUpPrompt button:has-text("Next week")');
  await page.waitForTimeout(300);
  console.log('[contact + follow-up OK]');

  // --- Contacts tab shows the new contact, searchable ---
  await page.click('nav button[data-tab="contacts"]');
  await page.waitForTimeout(300);
  const contactsText = await page.textContent('#contactsList');
  if (!contactsText.includes('Priya Nair') || !contactsText.includes('GreenLeaf Agritech')) {
    throw new Error('FAILED: Contacts tab does not show the saved contact, got: ' + contactsText.replace(/\s+/g, ' ').trim());
  }
  await page.fill('#contactSearchBox', 'greenleaf');
  await page.waitForTimeout(400);
  const filteredText = await page.textContent('#contactsList');
  if (!filteredText.includes('Priya Nair')) throw new Error('FAILED: contact search by company did not match');
  console.log('[contacts tab OK]');

  // --- The follow-up task the contact flow created shows up in the plan a week out ---
  await page.click('nav button[data-tab="plan"]');
  await page.waitForTimeout(300);
  for (let i = 0; i < 7; i++) await page.click('button:has-text("Next ▶")');
  await page.waitForTimeout(300);
  const nextWeekPlanText = await page.textContent('#planList');
  if (!/Follow up with Priya Nair/.test(nextWeekPlanText)) {
    throw new Error('FAILED: follow-up task not found a week out, got: ' + nextWeekPlanText.replace(/\s+/g, ' ').trim());
  }
  console.log('[follow-up task placed a week out OK]');

  await browser.close();

  if (errors.length) {
    console.log('--- console/page errors seen ---');
    errors.forEach(e => console.log(e));
    throw new Error('FAILED: JS errors occurred during the run');
  }
  console.log('\nALL CHECKS PASSED');
})().catch(e => { console.error(e); process.exit(1); });
