'use strict';
const http = require('http');
const url = require('url');
const fs = require('fs');
const path = require('path');
const db = require('./db');
const { generatePlan, closeOutDay, findSameDayRetrySlot, timeToMin, minToTime, tzNow, addDaysStr } = require('./engine');

const PORT = process.env.PORT || 4100;
const WEB_DIR = path.join(__dirname, '..', 'web');
const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' };

function send(res, status, body) {
  const json = JSON.stringify(body, null, 2);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(json) });
  res.end(json);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => (data += c));
    req.on('end', () => {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function one(stmt, params = []) {
  const s = db.prepare(stmt);
  return s.get(...params);
}
function all(stmt, params = []) {
  const s = db.prepare(stmt);
  return s.all(...params);
}
function run(stmt, params = []) {
  const s = db.prepare(stmt);
  return s.run(...params);
}

const routes = [];
function route(method, pattern, handler) {
  // pattern like /orgs/:orgId/users -> regex with named groups
  const keys = [];
  const regexStr = pattern.replace(/:[a-zA-Z]+/g, (m) => {
    keys.push(m.slice(1));
    return '([^/]+)';
  });
  const regex = new RegExp('^' + regexStr + '$');
  routes.push({ method, regex, keys, handler });
}

route('POST', '/orgs', async (req, res, params, body) => {
  const { name, plan_tier = 'free', timezone = 'Asia/Kolkata' } = body;
  if (!name) return send(res, 400, { error: 'name required' });
  const info = run('INSERT INTO organizations (name, plan_tier, timezone) VALUES (?, ?, ?)', [name, plan_tier, timezone]);
  send(res, 201, one('SELECT * FROM organizations WHERE id = ?', [Number(info.lastInsertRowid)]));
});

route('GET', '/orgs', async (req, res) => {
  send(res, 200, all('SELECT * FROM organizations'));
});

route('POST', '/orgs/:orgId/users', async (req, res, p, body) => {
  const orgId = Number(p.orgId);
  const org = one('SELECT * FROM organizations WHERE id = ?', [orgId]);
  if (!org) return send(res, 404, { error: 'org not found' });
  const { name, phone = null, email = null, role = 'member',
    work_start = '09:00', work_end = '18:00', lunch_start = '13:00', lunch_dur_min = 45 } = body;
  if (!name) return send(res, 400, { error: 'name required' });
  const info = run(
    `INSERT INTO users (org_id, name, phone, email, role, work_start, work_end, lunch_start, lunch_dur_min)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [orgId, name, phone, email, role, work_start, work_end, lunch_start, lunch_dur_min]
  );
  send(res, 201, one('SELECT * FROM users WHERE id = ?', [Number(info.lastInsertRowid)]));
});

route('GET', '/orgs/:orgId/users', async (req, res, p) => {
  send(res, 200, all('SELECT * FROM users WHERE org_id = ?', [Number(p.orgId)]));
});

route('PATCH', '/users/:userId', async (req, res, p, body) => {
  const userId = Number(p.userId);
  const user = one('SELECT * FROM users WHERE id = ?', [userId]);
  if (!user) return send(res, 404, { error: 'user not found' });
  const fields = ['name', 'phone', 'email', 'work_start', 'work_end', 'lunch_start', 'lunch_dur_min', 'auto_generate_time'];
  const updates = [];
  const vals = [];
  for (const f of fields) {
    if (body[f] !== undefined) { updates.push(`${f} = ?`); vals.push(body[f]); }
  }
  if (updates.length) {
    vals.push(userId);
    run(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`, vals);
  }
  send(res, 200, one('SELECT * FROM users WHERE id = ?', [userId]));
});

route('POST', '/users/:userId/inbox', async (req, res, p, body) => {
  const userId = Number(p.userId);
  const user = one('SELECT * FROM users WHERE id = ?', [userId]);
  if (!user) return send(res, 404, { error: 'user not found' });
  const { text, type = 'task', duration_min = 30, priority = 2, source = 'manual', scheduled_for = null, preferred_time = null } = body;
  if (!text) return send(res, 400, { error: 'text required' });
  const info = run(
    `INSERT INTO inbox_items (org_id, user_id, text, type, duration_min, priority, source, scheduled_for, preferred_time)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [user.org_id, userId, text, type, duration_min, priority, source, scheduled_for || null, preferred_time || null]
  );
  send(res, 201, one('SELECT * FROM inbox_items WHERE id = ?', [Number(info.lastInsertRowid)]));
});

route('GET', '/users/:userId/inbox', async (req, res, p) => {
  // Only true backlog (not yet consumed into any plan) unless ?all=1
  const showAll = url.parse(req.url, true).query.all === '1';
  const sql = showAll
    ? 'SELECT * FROM inbox_items WHERE user_id = ? ORDER BY priority, created_at'
    : 'SELECT * FROM inbox_items WHERE user_id = ? AND planned_for IS NULL ORDER BY priority, created_at';
  send(res, 200, all(sql, [Number(p.userId)]));
});

route('PATCH', '/inbox/:id', async (req, res, p, body) => {
  const id = Number(p.id);
  const fields = ['text', 'type', 'duration_min', 'priority', 'scheduled_for', 'preferred_time'];
  const updates = []; const vals = [];
  for (const f of fields) {
    if (Object.prototype.hasOwnProperty.call(body, f)) { updates.push(`${f} = ?`); vals.push(body[f] === '' ? null : body[f]); }
  }
  if (updates.length) {
    vals.push(id);
    run(`UPDATE inbox_items SET ${updates.join(', ')} WHERE id = ?`, vals);
  }
  send(res, 200, one('SELECT * FROM inbox_items WHERE id = ?', [id]));
});

route('DELETE', '/inbox/:id', async (req, res, p) => {
  run('DELETE FROM inbox_items WHERE id = ?', [Number(p.id)]);
  send(res, 200, { ok: true });
});

route('POST', '/users/:userId/calendar-events', async (req, res, p, body) => {
  const userId = Number(p.userId);
  const user = one('SELECT * FROM users WHERE id = ?', [userId]);
  if (!user) return send(res, 404, { error: 'user not found' });
  const { external_id = null, event_date, start_time, end_time, text, source = 'google' } = body;
  if (!event_date || !start_time || !end_time || !text) return send(res, 400, { error: 'event_date, start_time, end_time, text required' });
  const info = run(
    `INSERT INTO calendar_events (org_id, user_id, external_id, event_date, start_time, end_time, text, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [user.org_id, userId, external_id, event_date, start_time, end_time, text, source]
  );
  send(res, 201, one('SELECT * FROM calendar_events WHERE id = ?', [Number(info.lastInsertRowid)]));
});

// Shared by the manual "Generate Tomorrow's Plan" button (POST /users/:userId/plans/generate)
// and the automatic 8pm scheduler below, so both go through one code path.
function generatePlanForUser(userId, plan_date) {
  const user = one('SELECT * FROM users WHERE id = ?', [userId]);
  if (!user) throw new Error('user not found');

  // Backlog items not yet consumed, plus items already consumed into THIS
  // same date (so re-generating the same evening's plan is safe and doesn't
  // drop items already placed into it). Items with a future scheduled_for
  // date stay invisible to generation until that date arrives.
  const inboxItems = all(
    `SELECT * FROM inbox_items
     WHERE user_id = ?
       AND (planned_for IS NULL OR planned_for = ?)
       AND (scheduled_for IS NULL OR scheduled_for <= ?)`,
    [userId, plan_date, plan_date]
  );
  const fixedEvents = all('SELECT * FROM calendar_events WHERE user_id = ? AND event_date = ?', [userId, plan_date]);

  const slots = generatePlan(user, inboxItems, fixedEvents);

  // Upsert plan
  let plan = one('SELECT * FROM plans WHERE user_id = ? AND plan_date = ?', [userId, plan_date]);
  if (plan) {
    run('DELETE FROM plan_slots WHERE plan_id = ?', [plan.id]);
    run('UPDATE plans SET generated_at = datetime(\'now\') WHERE id = ?', [plan.id]);
  } else {
    const info = run('INSERT INTO plans (org_id, user_id, plan_date) VALUES (?, ?, ?)', [user.org_id, userId, plan_date]);
    plan = { id: Number(info.lastInsertRowid) };
  }
  for (const s of slots) {
    run(
      `INSERT INTO plan_slots (plan_id, inbox_item_id, start_time, end_time, text, type, status, origin, priority, rollover_count)
       VALUES (?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?)`,
      [plan.id, s.inbox_item_id, s.start_time, s.end_time, s.text, s.type, s.origin, s.priority || 2, s.rollover_count || 0]
    );
  }
  // Mark every inbox item just placed into this plan as consumed, so the
  // backlog view (and a same-day regenerate) doesn't double it up.
  for (const it of inboxItems) {
    run('UPDATE inbox_items SET planned_for = ? WHERE id = ?', [plan_date, it.id]);
  }
  const fullPlan = one('SELECT * FROM plans WHERE id = ?', [plan.id]);
  const fullSlots = all('SELECT * FROM plan_slots WHERE plan_id = ? ORDER BY start_time', [plan.id]);
  return { ...fullPlan, slots: fullSlots, overflow: slots.some(s => s.overflow) };
}

route('POST', '/users/:userId/plans/generate', async (req, res, p, body) => {
  const userId = Number(p.userId);
  const { plan_date } = body;
  if (!plan_date) return send(res, 400, { error: 'plan_date (YYYY-MM-DD) required' });
  let result;
  try {
    result = generatePlanForUser(userId, plan_date);
  } catch (e) {
    return send(res, 404, { error: e.message });
  }
  send(res, 200, result);
});

route('GET', '/users/:userId/plans/:date', async (req, res, p) => {
  const plan = one('SELECT * FROM plans WHERE user_id = ? AND plan_date = ?', [Number(p.userId), p.date]);
  if (!plan) return send(res, 404, { error: 'no plan for that date' });
  const slots = all('SELECT * FROM plan_slots WHERE plan_id = ? ORDER BY start_time', [plan.id]);
  send(res, 200, { ...plan, slots });
});

route('PATCH', '/slots/:id', async (req, res, p, body) => {
  const slot = one('SELECT * FROM plan_slots WHERE id = ?', [Number(p.id)]);
  if (!slot) return send(res, 404, { error: 'slot not found' });
  const { status, start_time, end_time, text, type } = body;
  if (status !== undefined && !['scheduled', 'done', 'not_done', 'no_answer', 'needs_followup', 'meeting_set'].includes(status)) {
    return send(res, 400, { error: 'invalid status' });
  }
  const fields = { status, start_time, end_time, text, type };
  const updates = [];
  const vals = [];
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined) { updates.push(`${k} = ?`); vals.push(v); }
  }
  if (updates.length) {
    vals.push(Number(p.id));
    run(`UPDATE plan_slots SET ${updates.join(', ')} WHERE id = ?`, vals);
  }
  send(res, 200, one('SELECT * FROM plan_slots WHERE id = ?', [Number(p.id)]));
});

route('DELETE', '/slots/:id', async (req, res, p) => {
  run('DELETE FROM plan_slots WHERE id = ?', [Number(p.id)]);
  send(res, 200, { ok: true });
});

// Undoes the side-effect of a slot's previous outcome (if any), so the
// outcome can be safely changed to something else without leaving a
// duplicate retry slot or follow-up item behind. Returns null on success,
// or an error string if the previous artifact already has its OWN outcome
// (e.g. the retry call was itself marked done) — in that case we refuse,
// rather than silently delete real progress.
function cleanupPreviousOutcome(slot) {
  if (!slot.outcome_artifact_type) return null;
  if (slot.outcome_artifact_type === 'plan_slot') {
    const artifact = one('SELECT * FROM plan_slots WHERE id = ?', [slot.outcome_artifact_id]);
    if (!artifact) return null; // already gone, nothing to clean up
    if (artifact.status !== 'scheduled') {
      return `Can't change this outcome: the same-day retry it created ("${artifact.text}" at ${artifact.start_time}) already has its own outcome (${artifact.status}). Resolve or delete that one first.`;
    }
    run('DELETE FROM plan_slots WHERE id = ?', [artifact.id]);
    return null;
  }
  if (slot.outcome_artifact_type === 'inbox_item') {
    const item = one('SELECT * FROM inbox_items WHERE id = ?', [slot.outcome_artifact_id]);
    if (!item) return null; // already gone
    if (item.planned_for === null) {
      run('DELETE FROM inbox_items WHERE id = ?', [item.id]);
      return null;
    }
    const consumedSlot = one('SELECT * FROM plan_slots WHERE inbox_item_id = ?', [item.id]);
    if (consumedSlot && consumedSlot.status !== 'scheduled') {
      return `Can't change this outcome: the follow-up item it created ("${item.text}") was already scheduled and marked ${consumedSlot.status}. Resolve or delete that one first.`;
    }
    if (consumedSlot) run('DELETE FROM plan_slots WHERE id = ?', [consumedSlot.id]);
    run('DELETE FROM inbox_items WHERE id = ?', [item.id]);
    return null;
  }
  return null;
}

// Records a richer outcome for a Today-tab slot than plain done/not-done.
// - done / not_done: just updates the slot (comment optional).
// - no_answer (attempted contact, nobody picked up): first tries to find a
//   free gap LATER THE SAME DAY (after this slot's own end time, around the
//   day's other slots and lunch) and drops a fresh retry slot there. Only
//   if nothing fits before work_end does it fall back to the normal
//   next-generated-plan backlog.
// - needs_followup / meeting_set (call happened, but needs a future touch):
//   requires a follow_up_date (an optional follow_up_time is honored by the
//   generator as a preferred placement time); creates a dated Inbox item for
//   that date right away, so it doesn't depend on Close Out day ever being
//   tapped.
// The outcome can be changed again later (e.g. "no answer" -> "done" once
// you actually reach them): cleanupPreviousOutcome() removes whatever the
// earlier choice created first, so nothing is left duplicated.
route('POST', '/slots/:id/outcome', async (req, res, p, body) => {
  const slotId = Number(p.id);
  const slot = one('SELECT * FROM plan_slots WHERE id = ?', [slotId]);
  if (!slot) return send(res, 404, { error: 'slot not found' });
  const { outcome, comment = null, follow_up_date = null, follow_up_time = null } = body;
  const validOutcomes = ['done', 'not_done', 'no_answer', 'needs_followup', 'meeting_set'];
  if (!validOutcomes.includes(outcome)) return send(res, 400, { error: 'invalid outcome' });

  if (slot.status !== 'scheduled') {
    const cleanupErr = cleanupPreviousOutcome(slot);
    if (cleanupErr) return send(res, 409, { error: cleanupErr });
  }

  const plan = one('SELECT * FROM plans WHERE id = ?', [slot.plan_id]);
  const user = one('SELECT * FROM users WHERE id = ?', [plan.user_id]);
  const durationMin = timeToMin(slot.end_time) - timeToMin(slot.start_time);

  if (outcome === 'done' || outcome === 'not_done') {
    run('UPDATE plan_slots SET status = ?, comment = ?, outcome_artifact_type = NULL, outcome_artifact_id = NULL WHERE id = ?',
      [outcome, comment, slotId]);
    return send(res, 200, { slot: one('SELECT * FROM plan_slots WHERE id = ?', [slotId]) });
  }

  if (outcome === 'no_answer') {
    const otherSlots = all('SELECT * FROM plan_slots WHERE plan_id = ? AND id != ?', [slot.plan_id, slotId]);
    const retry = findSameDayRetrySlot(user, otherSlots, timeToMin(slot.end_time), Math.max(5, durationMin));
    const nextRolloverCount = (slot.rollover_count || 0) + 1;
    if (retry) {
      const info = run(
        `INSERT INTO plan_slots (plan_id, inbox_item_id, start_time, end_time, text, type, status, origin, priority, rollover_count)
         VALUES (?, NULL, ?, ?, ?, ?, 'scheduled', 'inbox', ?, ?)`,
        [slot.plan_id, retry.start_time, retry.end_time, slot.text, slot.type, slot.priority, nextRolloverCount]
      );
      run('UPDATE plan_slots SET status = ?, comment = ?, outcome_artifact_type = ?, outcome_artifact_id = ? WHERE id = ?',
        ['no_answer', comment, 'plan_slot', Number(info.lastInsertRowid), slotId]);
      return send(res, 200, {
        rescheduledSameDay: true, at: retry.start_time,
        slot: one('SELECT * FROM plan_slots WHERE id = ?', [slotId]),
        plan: { ...plan, slots: all('SELECT * FROM plan_slots WHERE plan_id = ? ORDER BY start_time', [slot.plan_id]) }
      });
    }
    // No room left today — move straight to the backlog for the next
    // generated plan, same as closeOutDay's rollover would do.
    const info = run(
      `INSERT INTO inbox_items (org_id, user_id, text, type, duration_min, priority, source, comment, rollover_count)
       VALUES (?, ?, ?, ?, ?, 1, 'rollover', ?, ?)`,
      [user.org_id, plan.user_id, slot.text, slot.type, Math.max(5, durationMin), comment, nextRolloverCount]
    );
    run('UPDATE plan_slots SET status = ?, comment = ?, outcome_artifact_type = ?, outcome_artifact_id = ? WHERE id = ?',
      ['no_answer', comment, 'inbox_item', Number(info.lastInsertRowid), slotId]);
    return send(res, 200, { rescheduledSameDay: false, movedToBacklog: true, slot: one('SELECT * FROM plan_slots WHERE id = ?', [slotId]) });
  }

  // needs_followup / meeting_set
  if (!follow_up_date) return send(res, 400, { error: 'follow_up_date required for this outcome' });
  const infoFu = run(
    `INSERT INTO inbox_items (org_id, user_id, text, type, duration_min, priority, source, comment, scheduled_for, preferred_time, rollover_count)
     VALUES (?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?)`,
    [user.org_id, plan.user_id, slot.text, outcome === 'meeting_set' ? 'meeting' : 'followup',
      Math.max(5, durationMin), slot.priority || 2, comment, follow_up_date, follow_up_time || null, (slot.rollover_count || 0) + 1]
  );
  run('UPDATE plan_slots SET status = ?, comment = ?, outcome_artifact_type = ?, outcome_artifact_id = ? WHERE id = ?',
    [outcome, comment, 'inbox_item', Number(infoFu.lastInsertRowid), slotId]);
  send(res, 200, { slot: one('SELECT * FROM plan_slots WHERE id = ?', [slotId]) });
});

route('POST', '/users/:userId/plans/:date/slots', async (req, res, p, body) => {
  const userId = Number(p.userId);
  const user = one('SELECT * FROM users WHERE id = ?', [userId]);
  if (!user) return send(res, 404, { error: 'user not found' });
  let plan = one('SELECT * FROM plans WHERE user_id = ? AND plan_date = ?', [userId, p.date]);
  if (!plan) {
    const info = run('INSERT INTO plans (org_id, user_id, plan_date) VALUES (?, ?, ?)', [user.org_id, userId, p.date]);
    plan = { id: Number(info.lastInsertRowid) };
  }
  const { start_time = user.work_start, end_time = null, text = 'New item', type = 'task' } = body;
  const end = end_time || (function () {
    const { timeToMin, minToTime } = require('./engine');
    return minToTime(timeToMin(start_time) + 30);
  })();
  const info = run(
    `INSERT INTO plan_slots (plan_id, inbox_item_id, start_time, end_time, text, type, status, origin)
     VALUES (?, NULL, ?, ?, ?, ?, 'scheduled', 'manual')`,
    [plan.id, start_time, end, text, type]
  );
  send(res, 201, one('SELECT * FROM plan_slots WHERE id = ?', [Number(info.lastInsertRowid)]));
});

route('POST', '/users/:userId/plans/:date/close', async (req, res, p) => {
  const userId = Number(p.userId);
  const user = one('SELECT * FROM users WHERE id = ?', [userId]);
  const plan = one('SELECT * FROM plans WHERE user_id = ? AND plan_date = ?', [userId, p.date]);
  if (!plan) return send(res, 404, { error: 'no plan for that date' });
  const slots = all('SELECT * FROM plan_slots WHERE plan_id = ?', [plan.id]);

  const result = closeOutDay(slots);
  run(
    `INSERT INTO day_history (org_id, user_id, plan_date, planned_count, done_count, not_done_count)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [user.org_id, userId, p.date, result.plannedCount, result.doneCount, result.notDoneCount]
  );
  for (const item of result.rolloverItems) {
    run(
      `INSERT INTO inbox_items (org_id, user_id, text, type, duration_min, priority, source, comment, rollover_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [user.org_id, userId, item.text, item.type, item.duration_min, item.priority, item.source, item.comment, item.rollover_count]
    );
  }
  send(res, 200, result);
});

route('GET', '/users/:userId/history', async (req, res, p) => {
  send(res, 200, all('SELECT * FROM day_history WHERE user_id = ? ORDER BY plan_date DESC LIMIT 30', [Number(p.userId)]));
});

const server = http.createServer(async (req, res) => {
  // Permissive CORS: this is a local/dev engine with no auth yet (see
  // README "What's deliberately NOT here yet") — fine for Phase 0/1
  // testing, must be tightened (allow-list origins, real auth) before
  // this ever runs on the open internet.
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  const parsed = url.parse(req.url, true);
  for (const r of routes) {
    if (r.method !== req.method) continue;
    const m = parsed.pathname.match(r.regex);
    if (!m) continue;
    const params = {};
    r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
    try {
      const body = (req.method === 'POST' || req.method === 'PATCH') ? await readBody(req) : {};
      await r.handler(req, res, params, body);
    } catch (e) {
      send(res, 500, { error: e.message });
    }
    return;
  }

  // No API route matched — serve the front-end as static files, so the
  // whole app (API + UI) is one deployment with no cross-origin calls.
  if (req.method === 'GET') {
    const reqPath = parsed.pathname === '/' ? '/index.html' : parsed.pathname;
    const filePath = path.join(WEB_DIR, path.normalize(reqPath).replace(/^(\.\.[/\\])+/, ''));
    if (filePath.startsWith(WEB_DIR) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      const ext = path.extname(filePath);
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      return fs.createReadStream(filePath).pipe(res);
    }
  }

  send(res, 404, { error: 'no route', path: parsed.pathname, method: req.method });
});

server.listen(PORT, () => {
  console.log(`Daily Task Engine listening on http://localhost:${PORT}`);
});

/* ---------- automatic evening plan generation ---------- */
// Every minute, check whether it's "now" o'clock (in each user's own
// organization's timezone) at their configured auto_generate_time (default
// 20:00). If so, and we haven't already auto-generated today, generate
// tomorrow's plan for them automatically — so the plan exists even if
// nobody opened the app and tapped the button.
function autoGenerateTick() {
  let users;
  try {
    users = all(`SELECT u.*, o.timezone AS org_timezone FROM users u JOIN organizations o ON o.id = u.org_id`);
  } catch (e) { console.error('[auto-generate] could not read users', e); return; }
  for (const user of users) {
    try {
      const tz = user.org_timezone || 'Asia/Kolkata';
      const { dateStr, hm } = tzNow(tz);
      const target = (user.auto_generate_time || '20:00').slice(0, 5);
      if (hm !== target) continue;
      if (user.last_auto_generated === dateStr) continue; // already ran today
      const planDate = addDaysStr(dateStr, 1);
      generatePlanForUser(user.id, planDate);
      run('UPDATE users SET last_auto_generated = ? WHERE id = ?', [dateStr, user.id]);
      console.log(`[auto-generate] generated ${planDate} for user ${user.id} at ${hm} ${tz}`);
    } catch (e) {
      console.error(`[auto-generate] failed for user ${user.id}:`, e.message);
    }
  }
}
setInterval(autoGenerateTick, 60 * 1000);
