'use strict';
const http = require('http');
const url = require('url');
const fs = require('fs');
const path = require('path');
const db = require('./db');
const { closeOutDay, findSameDayRetrySlot, timeToMin, minToTime, tzNow, addDaysStr } = require('./engine');
const { hashPassword, verifyPassword, randomToken, sendEmail } = require('./auth');
const push = require('./push');

const PORT = process.env.PORT || 4100;
const WEB_DIR = path.join(__dirname, '..', 'web');
const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const SESSION_DAYS = 90;

function send(res, status, body) {
  const json = JSON.stringify(body, null, 2);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(json) });
  res.end(json);
}
function sendHtml(res, status, html) {
  res.writeHead(status, { 'Content-Type': 'text/html', 'Content-Length': Buffer.byteLength(html) });
  res.end(html);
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

function one(stmt, params = []) { return db.prepare(stmt).get(...params); }
function all(stmt, params = []) { return db.prepare(stmt).all(...params); }
function run(stmt, params = []) { return db.prepare(stmt).run(...params); }

function publicUser(u) {
  if (!u) return u;
  const { password_hash, verify_token, ...rest } = u;
  return rest;
}

const routes = [];
function route(method, pattern, handler, opts = {}) {
  const keys = [];
  const regexStr = pattern.replace(/:[a-zA-Z]+/g, (m) => { keys.push(m.slice(1)); return '([^/]+)'; });
  const regex = new RegExp('^' + regexStr + '$');
  routes.push({ method, regex, keys, handler, public: !!opts.public });
}

/* =========================================================================
   AUTH
   - Email + password, with an email-verification link (sent via Resend's
     plain HTTPS API — see src/auth.js — falls back to logging the link to
     the console if RESEND_API_KEY isn't set yet).
   - Sessions are a random bearer token in a `sessions` table, sent by the
     client as `Authorization: Bearer <token>` and checked by the dispatcher
     below before any non-public route runs.
   - /auth/claim lets an existing anonymous browser (the pre-auth identity
     model: an orgId/userId pair saved in localStorage) attach a real email
     + password to that SAME account, rather than losing it to a fresh
     signup — this is how the original single-user data survives the
     upgrade to real accounts.
   ========================================================================= */

function verificationEmailHtml(link) {
  return `<p>Welcome to PlanAhead.</p><p>Verify your email to finish setting up your account:</p>
  <p><a href="${link}">${link}</a></p><p>If you didn't request this, you can ignore this email.</p>`;
}

async function createAccountAndSendVerification(req, org, user) {
  const token = randomToken();
  const expires = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
  run('UPDATE users SET verify_token = ?, verify_token_expires = ? WHERE id = ?', [token, expires, user.id]);
  const base = `https://${req.headers.host}`;
  const link = `${base}/auth/verify?token=${token}`;
  await sendEmail({ to: user.email, subject: 'Verify your PlanAhead email', html: verificationEmailHtml(link) });
}

route('POST', '/auth/signup', async (req, res, p, body) => {
  const { email, password } = body;
  if (!email || !password) return send(res, 400, { error: 'email and password required' });
  if (password.length < 4) return send(res, 400, { error: 'password must be at least 4 characters' });
  const existing = one('SELECT id FROM users WHERE email = ?', [email]);
  if (existing) return send(res, 409, { error: 'an account with that email already exists — try logging in' });
  const orgInfo = run('INSERT INTO organizations (name) VALUES (?)', [email]);
  const orgId = Number(orgInfo.lastInsertRowid);
  const userInfo = run(
    `INSERT INTO users (org_id, name, email, password_hash, role) VALUES (?, ?, ?, ?, 'owner')`,
    [orgId, email.split('@')[0], email, hashPassword(password)]
  );
  const user = one('SELECT * FROM users WHERE id = ?', [Number(userInfo.lastInsertRowid)]);
  await createAccountAndSendVerification(req, { id: orgId }, user);
  send(res, 201, { ok: true, message: 'Check your email for a verification link.' });
}, { public: true });

route('POST', '/auth/claim', async (req, res, p, body) => {
  // Attach real credentials to an existing anonymous (pre-auth) account,
  // identified by the orgId/userId the browser already has in localStorage,
  // so that account's existing data is preserved rather than orphaned.
  const { orgId, userId, email, password } = body;
  if (!orgId || !userId || !email || !password) return send(res, 400, { error: 'orgId, userId, email and password required' });
  if (password.length < 4) return send(res, 400, { error: 'password must be at least 4 characters' });
  const user = one('SELECT * FROM users WHERE id = ? AND org_id = ?', [Number(userId), Number(orgId)]);
  if (!user) return send(res, 404, { error: 'account not found' });
  if (user.password_hash) return send(res, 409, { error: 'this account already has sign-in set up — use Log in instead' });
  const existing = one('SELECT id FROM users WHERE email = ?', [email]);
  if (existing) return send(res, 409, { error: 'an account with that email already exists — try logging in' });
  run('UPDATE users SET email = ?, password_hash = ? WHERE id = ?', [email, hashPassword(password), user.id]);
  const updated = one('SELECT * FROM users WHERE id = ?', [user.id]);
  await createAccountAndSendVerification(req, { id: orgId }, updated);
  send(res, 200, { ok: true, message: 'Check your email for a verification link.' });
}, { public: true });

route('GET', '/auth/verify', async (req, res, p) => {
  const { query } = url.parse(req.url, true);
  const token = query.token;
  const user = token && one('SELECT * FROM users WHERE verify_token = ?', [token]);
  const page = (title, msg) => sendHtml(res, 200, `<!DOCTYPE html><html><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${title} — PlanAhead</title>
    <style>body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:#f4f5f8;display:flex;
      align-items:center;justify-content:center;min-height:100vh;margin:0;color:#1c2026;}
      .card{background:#fff;border-radius:16px;padding:32px 28px;max-width:360px;text-align:center;
      box-shadow:0 1px 10px rgba(16,20,30,.08);}
      h1{font-size:18px;margin:0 0 8px;} p{color:#6b7280;font-size:14px;line-height:1.5;}
      a{color:#4457e0;font-weight:600;text-decoration:none;}</style></head>
    <body><div class="card"><h1>${title}</h1><p>${msg}</p></div></body></html>`);
  if (!user) return page('Link expired or invalid', 'Request a fresh verification email from the sign-in screen and try again.');
  if (user.verify_token_expires && new Date(user.verify_token_expires) < new Date()) {
    return page('Link expired', 'Verification links are valid for 24 hours. Request a fresh one from the sign-in screen.');
  }
  run('UPDATE users SET verified = 1, verify_token = NULL, verify_token_expires = NULL WHERE id = ?', [user.id]);
  page('Email verified', 'You can close this tab and log in to PlanAhead now.');
}, { public: true });

route('POST', '/auth/resend-verification', async (req, res, p, body) => {
  const { email } = body;
  const user = email && one('SELECT * FROM users WHERE email = ?', [email]);
  // Same response whether or not the account exists, so this can't be used to probe emails.
  if (user && !user.verified) await createAccountAndSendVerification(req, { id: user.org_id }, user);
  send(res, 200, { ok: true, message: 'If that email has a pending account, a new verification link was sent.' });
}, { public: true });

route('POST', '/auth/login', async (req, res, p, body) => {
  const { email, password } = body;
  if (!email || !password) return send(res, 400, { error: 'email and password required' });
  const user = one('SELECT * FROM users WHERE email = ?', [email]);
  if (!user || !user.password_hash || !verifyPassword(password, user.password_hash)) {
    return send(res, 401, { error: 'incorrect email or password' });
  }
  if (!user.verified) return send(res, 403, { error: 'please verify your email first — check your inbox for the link' });
  const token = randomToken();
  const expires = new Date(Date.now() + SESSION_DAYS * 24 * 3600 * 1000).toISOString();
  run('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)', [token, user.id, expires]);
  send(res, 200, { token, user: publicUser(user) });
}, { public: true });

route('POST', '/auth/logout', async (req, res, p, body, user, token) => {
  if (token) run('DELETE FROM sessions WHERE token = ?', [token]);
  send(res, 200, { ok: true });
});

route('GET', '/auth/me', async (req, res, p, body, user) => {
  send(res, 200, publicUser(user));
});

/* =========================================================================
   USERS / SETTINGS
   ========================================================================= */

route('PATCH', '/users/:userId', async (req, res, p, body, authUser) => {
  const userId = Number(p.userId);
  const fields = ['name', 'phone', 'work_start', 'work_end', 'lunch_start', 'lunch_dur_min', 'auto_generate_time',
    'reminder_lead_min', 'quiet_start', 'quiet_end', 'notify_email', 'notify_push', 'notify_sound',
    'card_company', 'card_title', 'card_email', 'card_linkedin'];
  const updates = []; const vals = [];
  for (const f of fields) {
    if (body[f] !== undefined) { updates.push(`${f} = ?`); vals.push(body[f]); }
  }
  if (updates.length) {
    vals.push(userId);
    run(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`, vals);
  }
  send(res, 200, publicUser(one('SELECT * FROM users WHERE id = ?', [userId])));
});

route('POST', '/users/:userId/push-subscriptions', async (req, res, p, body, authUser) => {
  const { endpoint, keys } = body;
  if (!endpoint || !keys || !keys.p256dh || !keys.auth) return send(res, 400, { error: 'endpoint and keys.p256dh/keys.auth required' });
  run(
    `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth`,
    [authUser.id, endpoint, keys.p256dh, keys.auth]
  );
  send(res, 201, { ok: true });
});

route('DELETE', '/users/:userId/push-subscriptions', async (req, res, p, body, authUser) => {
  const { endpoint } = body;
  run('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?', [authUser.id, endpoint || '']);
  send(res, 200, { ok: true });
});

route('GET', '/users/:userId/vapid-public-key', async (req, res, p, body, authUser) => {
  send(res, 200, { key: push.getVapidPublicKey() });
});

route('POST', '/users/:userId/test-push', async (req, res, p, body, authUser) => {
  const subs = all('SELECT * FROM push_subscriptions WHERE user_id = ?', [authUser.id]);
  if (!subs.length) return send(res, 400, { error: 'no push subscription on file yet — turn on push notifications in Settings first' });
  const results = await Promise.all(subs.map(s => push.sendNotification(s, { title: 'PlanAhead', body: 'Test notification — push is working.' })));
  send(res, 200, { sent: results.filter(r => r.ok).length, total: results.length });
});

/* =========================================================================
   INBOX / CREATE TASK — creating an item with a date places it straight
   into that day's plan immediately (first free gap, honoring an optional
   preferred time), rather than waiting for a manual "generate" step. An
   item with no date stays a flexible backlog item until the nightly sweep
   (or a date is added later) places it.
   ========================================================================= */

function placeItemIntoDay(user, plan_date, item) {
  let plan = one('SELECT * FROM plans WHERE user_id = ? AND plan_date = ?', [user.id, plan_date]);
  if (!plan) {
    const info = run('INSERT INTO plans (org_id, user_id, plan_date) VALUES (?, ?, ?)', [user.org_id, user.id, plan_date]);
    plan = { id: Number(info.lastInsertRowid) };
  }
  const existingSlots = all('SELECT * FROM plan_slots WHERE plan_id = ?', [plan.id]);
  const fromMin = item.preferred_time ? timeToMin(item.preferred_time) : timeToMin(user.work_start);
  const placement = findSameDayRetrySlot(user, existingSlots, fromMin, Math.max(5, item.duration_min));
  if (!placement) return null; // doesn't fit today — stays visible in the backlog instead of forcing a collision
  const info = run(
    `INSERT INTO plan_slots (plan_id, inbox_item_id, start_time, end_time, text, type, status, origin, priority, rollover_count, recurring)
     VALUES (?, ?, ?, ?, ?, ?, 'scheduled', 'inbox', ?, ?, ?)`,
    [plan.id, item.id, placement.start_time, placement.end_time, item.text, item.type, item.priority || 2, item.rollover_count || 0, item.recurring || 0]
  );
  run('UPDATE inbox_items SET planned_for = ? WHERE id = ?', [plan_date, item.id]);
  return one('SELECT * FROM plan_slots WHERE id = ?', [Number(info.lastInsertRowid)]);
}

route('POST', '/users/:userId/inbox', async (req, res, p, body, user) => {
  const { text, type = 'task', duration_min = 30, priority = 2, source = 'manual',
    scheduled_for = null, preferred_time = null, recurring = 0, contact_id = null } = body;
  if (!text) return send(res, 400, { error: 'text required' });
  const info = run(
    `INSERT INTO inbox_items (org_id, user_id, text, type, duration_min, priority, source, scheduled_for, preferred_time, recurring, contact_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [user.org_id, user.id, text, type, duration_min, priority, source, scheduled_for || null, preferred_time || null, recurring ? 1 : 0, contact_id || null]
  );
  let item = one('SELECT * FROM inbox_items WHERE id = ?', [Number(info.lastInsertRowid)]);
  let placedSlot = null;
  if (scheduled_for) {
    placedSlot = placeItemIntoDay(user, scheduled_for, item);
    item = one('SELECT * FROM inbox_items WHERE id = ?', [item.id]);
  }
  send(res, 201, { item, placedSlot });
});

route('GET', '/users/:userId/inbox', async (req, res, p, body, user) => {
  const showAll = url.parse(req.url, true).query.all === '1';
  const sql = showAll
    ? 'SELECT * FROM inbox_items WHERE user_id = ? ORDER BY priority, created_at'
    : 'SELECT * FROM inbox_items WHERE user_id = ? AND planned_for IS NULL ORDER BY priority, created_at';
  send(res, 200, all(sql, [user.id]));
});

function ownInboxItem(id, userId) {
  const item = one('SELECT * FROM inbox_items WHERE id = ?', [id]);
  if (!item || item.user_id !== userId) return null;
  return item;
}

route('PATCH', '/inbox/:id', async (req, res, p, body, user) => {
  const id = Number(p.id);
  const existing = ownInboxItem(id, user.id);
  if (!existing) return send(res, 404, { error: 'not found' });
  const fields = ['text', 'type', 'duration_min', 'priority', 'scheduled_for', 'preferred_time', 'recurring'];
  const updates = []; const vals = [];
  for (const f of fields) {
    if (Object.prototype.hasOwnProperty.call(body, f)) { updates.push(`${f} = ?`); vals.push(body[f] === '' ? null : body[f]); }
  }
  if (updates.length) {
    vals.push(id);
    run(`UPDATE inbox_items SET ${updates.join(', ')} WHERE id = ?`, vals);
  }
  let item = one('SELECT * FROM inbox_items WHERE id = ?', [id]);
  let placedSlot = null;
  if (item.planned_for === null && item.scheduled_for) {
    placedSlot = placeItemIntoDay(user, item.scheduled_for, item);
    item = one('SELECT * FROM inbox_items WHERE id = ?', [id]);
  }
  send(res, 200, { item, placedSlot });
});

route('DELETE', '/inbox/:id', async (req, res, p, body, user) => {
  const existing = ownInboxItem(Number(p.id), user.id);
  if (!existing) return send(res, 404, { error: 'not found' });
  run('DELETE FROM inbox_items WHERE id = ?', [Number(p.id)]);
  send(res, 200, { ok: true });
});

/* =========================================================================
   CONTACTS — people met at conferences/events. Captured with a name/phone/
   company/email/notes plus an optional photo of their card (stored as a
   small compressed data URL — client resizes it before upload, see index.html).
   A contact can be linked to a follow-up task via inbox_items.contact_id.
   ========================================================================= */

route('POST', '/users/:userId/contacts', async (req, res, p, body, user) => {
  const { name, phone = null, email = null, company = null, notes = null, photo_data_url = null } = body;
  if (!name) return send(res, 400, { error: 'name required' });
  const info = run(
    `INSERT INTO contacts (org_id, user_id, name, phone, email, company, notes, photo_data_url)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [user.org_id, user.id, name, phone, email, company, notes, photo_data_url]
  );
  send(res, 201, one('SELECT * FROM contacts WHERE id = ?', [Number(info.lastInsertRowid)]));
});

route('GET', '/users/:userId/contacts', async (req, res, p, body, user) => {
  const q = (url.parse(req.url, true).query.q || '').toString().trim();
  const rows = q
    ? all('SELECT * FROM contacts WHERE user_id = ? AND (name LIKE ? OR company LIKE ? OR phone LIKE ? OR email LIKE ?) ORDER BY created_at DESC',
        [user.id, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`])
    : all('SELECT * FROM contacts WHERE user_id = ? ORDER BY created_at DESC', [user.id]);
  send(res, 200, rows);
});

function ownContact(id, userId) {
  const c = one('SELECT * FROM contacts WHERE id = ?', [id]);
  if (!c || c.user_id !== userId) return null;
  return c;
}

route('PATCH', '/contacts/:id', async (req, res, p, body, user) => {
  const id = Number(p.id);
  if (!ownContact(id, user.id)) return send(res, 404, { error: 'not found' });
  const fields = ['name', 'phone', 'email', 'company', 'notes', 'photo_data_url'];
  const updates = []; const vals = [];
  for (const f of fields) {
    if (Object.prototype.hasOwnProperty.call(body, f)) { updates.push(`${f} = ?`); vals.push(body[f] === '' ? null : body[f]); }
  }
  if (updates.length) {
    vals.push(id);
    run(`UPDATE contacts SET ${updates.join(', ')} WHERE id = ?`, vals);
  }
  send(res, 200, one('SELECT * FROM contacts WHERE id = ?', [id]));
});

route('DELETE', '/contacts/:id', async (req, res, p, body, user) => {
  const id = Number(p.id);
  if (!ownContact(id, user.id)) return send(res, 404, { error: 'not found' });
  run('DELETE FROM contacts WHERE id = ?', [id]);
  send(res, 200, { ok: true });
});

// Follow-up tasks already linked to a contact (shown on that contact's card).
route('GET', '/contacts/:id/followups', async (req, res, p, body, user) => {
  const id = Number(p.id);
  if (!ownContact(id, user.id)) return send(res, 404, { error: 'not found' });
  const inbox = all('SELECT * FROM inbox_items WHERE contact_id = ? AND user_id = ? ORDER BY created_at DESC', [id, user.id]);
  const slots = all(
    `SELECT ps.*, pl.plan_date FROM plan_slots ps JOIN plans pl ON pl.id = ps.plan_id JOIN inbox_items ii ON ii.id = ps.inbox_item_id
     WHERE ii.contact_id = ? AND pl.user_id = ? ORDER BY pl.plan_date DESC`,
    [id, user.id]
  );
  send(res, 200, { inbox, slots });
});

route('POST', '/users/:userId/calendar-events', async (req, res, p, body, user) => {
  const { external_id = null, event_date, start_time, end_time, text, source = 'google' } = body;
  if (!event_date || !start_time || !end_time || !text) return send(res, 400, { error: 'event_date, start_time, end_time, text required' });
  const info = run(
    `INSERT INTO calendar_events (org_id, user_id, external_id, event_date, start_time, end_time, text, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [user.org_id, user.id, external_id, event_date, start_time, end_time, text, source]
  );
  send(res, 201, one('SELECT * FROM calendar_events WHERE id = ?', [Number(info.lastInsertRowid)]));
});

/* =========================================================================
   PLANS — additive sweep (places whatever backlog items fit; never touches
   slots that already exist) used by the nightly auto-generate tick, and
   kept as an internal safety-net endpoint (no "Generate" button in the UI
   calls it anymore — the Plan page just reflects live state).
   ========================================================================= */

function sweepBacklogIntoDay(userId, plan_date) {
  const user = one('SELECT * FROM users WHERE id = ?', [userId]);
  if (!user) throw new Error('user not found');
  const items = all(
    `SELECT * FROM inbox_items
     WHERE user_id = ? AND planned_for IS NULL AND (scheduled_for IS NULL OR scheduled_for <= ?)
     ORDER BY priority, (preferred_time IS NULL), preferred_time, created_at`,
    [userId, plan_date]
  );
  let placedCount = 0;
  for (const it of items) {
    if (placeItemIntoDay(user, plan_date, it)) placedCount++;
  }
  return { placedCount, totalEligible: items.length };
}

route('POST', '/users/:userId/plans/generate', async (req, res, p, body, user) => {
  const { plan_date } = body;
  if (!plan_date) return send(res, 400, { error: 'plan_date (YYYY-MM-DD) required' });
  const result = sweepBacklogIntoDay(user.id, plan_date);
  const plan = one('SELECT * FROM plans WHERE user_id = ? AND plan_date = ?', [user.id, plan_date]);
  const slots = plan ? all('SELECT * FROM plan_slots WHERE plan_id = ? ORDER BY start_time', [plan.id]) : [];
  send(res, 200, { ...result, plan, slots });
});

route('GET', '/users/:userId/plans/:date', async (req, res, p, body, user) => {
  const plan = one('SELECT * FROM plans WHERE user_id = ? AND plan_date = ?', [user.id, p.date]);
  if (!plan) return send(res, 404, { error: 'no plan for that date' });
  const slots = all('SELECT * FROM plan_slots WHERE plan_id = ? ORDER BY start_time', [plan.id]);
  send(res, 200, { ...plan, slots });
});

function ownSlot(id, userId) {
  const slot = one(
    `SELECT ps.* FROM plan_slots ps JOIN plans pl ON pl.id = ps.plan_id WHERE ps.id = ? AND pl.user_id = ?`,
    [id, userId]
  );
  return slot || null;
}

route('PATCH', '/slots/:id', async (req, res, p, body, user) => {
  const slot = ownSlot(Number(p.id), user.id);
  if (!slot) return send(res, 404, { error: 'slot not found' });
  const { status, start_time, end_time, text, type } = body;
  if (status !== undefined && !['scheduled', 'done', 'not_done', 'no_answer', 'needs_followup', 'meeting_set'].includes(status)) {
    return send(res, 400, { error: 'invalid status' });
  }
  const fields = { status, start_time, end_time, text, type };
  const updates = []; const vals = [];
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined) { updates.push(`${k} = ?`); vals.push(v); }
  }
  if (updates.length) {
    vals.push(Number(p.id));
    run(`UPDATE plan_slots SET ${updates.join(', ')} WHERE id = ?`, vals);
  }
  send(res, 200, one('SELECT * FROM plan_slots WHERE id = ?', [Number(p.id)]));
});

route('DELETE', '/slots/:id', async (req, res, p, body, user) => {
  const slot = ownSlot(Number(p.id), user.id);
  if (!slot) return send(res, 404, { error: 'slot not found' });
  run('DELETE FROM plan_slots WHERE id = ?', [Number(p.id)]);
  send(res, 200, { ok: true });
});

function cleanupPreviousOutcome(slot) {
  if (!slot.outcome_artifact_type) return null;
  if (slot.outcome_artifact_type === 'plan_slot') {
    const artifact = one('SELECT * FROM plan_slots WHERE id = ?', [slot.outcome_artifact_id]);
    if (!artifact) return null;
    if (artifact.status !== 'scheduled') {
      return `Can't change this outcome: the same-day retry it created ("${artifact.text}" at ${artifact.start_time}) already has its own outcome (${artifact.status}). Resolve or delete that one first.`;
    }
    run('DELETE FROM plan_slots WHERE id = ?', [artifact.id]);
    return null;
  }
  if (slot.outcome_artifact_type === 'inbox_item') {
    const item = one('SELECT * FROM inbox_items WHERE id = ?', [slot.outcome_artifact_id]);
    if (!item) return null;
    if (item.planned_for === null) { run('DELETE FROM inbox_items WHERE id = ?', [item.id]); return null; }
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

route('POST', '/slots/:id/outcome', async (req, res, p, body, authUser) => {
  const slotId = Number(p.id);
  const slot = ownSlot(slotId, authUser.id);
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

  if (outcome === 'done') {
    run('UPDATE plan_slots SET status = ?, comment = ?, outcome_artifact_type = NULL, outcome_artifact_id = NULL WHERE id = ?',
      [outcome, comment, slotId]);
    if (slot.recurring) {
      const nextDate = addDaysStr(plan.plan_date, 1);
      const infoRec = run(
        `INSERT INTO inbox_items (org_id, user_id, text, type, duration_min, priority, source, scheduled_for, preferred_time, recurring)
         VALUES (?, ?, ?, ?, ?, ?, 'manual', ?, ?, 1)`,
        [user.org_id, user.id, slot.text, slot.type, durationMin, slot.priority || 2, nextDate, slot.start_time]
      );
      const recItem = one('SELECT * FROM inbox_items WHERE id = ?', [Number(infoRec.lastInsertRowid)]);
      placeItemIntoDay(user, nextDate, recItem);
    }
    return send(res, 200, { slot: one('SELECT * FROM plan_slots WHERE id = ?', [slotId]) });
  }

  if (outcome === 'not_done') {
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
        `INSERT INTO plan_slots (plan_id, inbox_item_id, start_time, end_time, text, type, status, origin, priority, rollover_count, recurring)
         VALUES (?, NULL, ?, ?, ?, ?, 'scheduled', 'inbox', ?, ?, ?)`,
        [slot.plan_id, retry.start_time, retry.end_time, slot.text, slot.type, slot.priority, nextRolloverCount, slot.recurring || 0]
      );
      run('UPDATE plan_slots SET status = ?, comment = ?, outcome_artifact_type = ?, outcome_artifact_id = ? WHERE id = ?',
        ['no_answer', comment, 'plan_slot', Number(info.lastInsertRowid), slotId]);
      return send(res, 200, {
        rescheduledSameDay: true, at: retry.start_time,
        slot: one('SELECT * FROM plan_slots WHERE id = ?', [slotId]),
        plan: { ...plan, slots: all('SELECT * FROM plan_slots WHERE plan_id = ? ORDER BY start_time', [slot.plan_id]) }
      });
    }
    const info = run(
      `INSERT INTO inbox_items (org_id, user_id, text, type, duration_min, priority, source, comment, rollover_count, recurring)
       VALUES (?, ?, ?, ?, ?, 1, 'rollover', ?, ?, ?)`,
      [user.org_id, plan.user_id, slot.text, slot.type, Math.max(5, durationMin), comment, nextRolloverCount, slot.recurring || 0]
    );
    run('UPDATE plan_slots SET status = ?, comment = ?, outcome_artifact_type = ?, outcome_artifact_id = ? WHERE id = ?',
      ['no_answer', comment, 'inbox_item', Number(info.lastInsertRowid), slotId]);
    return send(res, 200, { rescheduledSameDay: false, movedToBacklog: true, slot: one('SELECT * FROM plan_slots WHERE id = ?', [slotId]) });
  }

  // needs_followup / meeting_set
  if (!follow_up_date) return send(res, 400, { error: 'follow_up_date required for this outcome' });
  const infoFu = run(
    `INSERT INTO inbox_items (org_id, user_id, text, type, duration_min, priority, source, comment, scheduled_for, preferred_time, rollover_count, recurring)
     VALUES (?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?, ?)`,
    [user.org_id, plan.user_id, slot.text, outcome === 'meeting_set' ? 'meeting' : 'followup',
      Math.max(5, durationMin), slot.priority || 2, comment, follow_up_date, follow_up_time || null, (slot.rollover_count || 0) + 1, slot.recurring || 0]
  );
  const fuItem = one('SELECT * FROM inbox_items WHERE id = ?', [Number(infoFu.lastInsertRowid)]);
  placeItemIntoDay(user, follow_up_date, fuItem);
  run('UPDATE plan_slots SET status = ?, comment = ?, outcome_artifact_type = ?, outcome_artifact_id = ? WHERE id = ?',
    [outcome, comment, 'inbox_item', Number(infoFu.lastInsertRowid), slotId]);
  send(res, 200, { slot: one('SELECT * FROM plan_slots WHERE id = ?', [slotId]) });
});

route('POST', '/users/:userId/plans/:date/slots', async (req, res, p, body, user) => {
  let plan = one('SELECT * FROM plans WHERE user_id = ? AND plan_date = ?', [user.id, p.date]);
  if (!plan) {
    const info = run('INSERT INTO plans (org_id, user_id, plan_date) VALUES (?, ?, ?)', [user.org_id, user.id, p.date]);
    plan = { id: Number(info.lastInsertRowid) };
  }
  const { start_time = user.work_start, end_time = null, text = 'New item', type = 'task' } = body;
  const end = end_time || minToTime(timeToMin(start_time) + 30);
  const info = run(
    `INSERT INTO plan_slots (plan_id, inbox_item_id, start_time, end_time, text, type, status, origin)
     VALUES (?, NULL, ?, ?, ?, ?, 'scheduled', 'manual')`,
    [plan.id, start_time, end, text, type]
  );
  send(res, 201, one('SELECT * FROM plan_slots WHERE id = ?', [Number(info.lastInsertRowid)]));
});

route('POST', '/users/:userId/plans/:date/close', async (req, res, p, body, user) => {
  const plan = one('SELECT * FROM plans WHERE user_id = ? AND plan_date = ?', [user.id, p.date]);
  if (!plan) return send(res, 404, { error: 'no plan for that date' });
  const slots = all('SELECT * FROM plan_slots WHERE plan_id = ?', [plan.id]);

  const result = closeOutDay(slots);
  run(
    `INSERT INTO day_history (org_id, user_id, plan_date, planned_count, done_count, not_done_count)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [user.org_id, user.id, p.date, result.plannedCount, result.doneCount, result.notDoneCount]
  );
  for (const item of result.rolloverItems) {
    run(
      `INSERT INTO inbox_items (org_id, user_id, text, type, duration_min, priority, source, comment, rollover_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [user.org_id, user.id, item.text, item.type, item.duration_min, item.priority, item.source, item.comment, item.rollover_count]
    );
  }
  send(res, 200, result);
});

route('GET', '/users/:userId/history', async (req, res, p, body, user) => {
  send(res, 200, all('SELECT * FROM day_history WHERE user_id = ? ORDER BY plan_date DESC LIMIT 60', [user.id]));
});

route('GET', '/users/:userId/search', async (req, res, p, body, user) => {
  const q = (url.parse(req.url, true).query.q || '').toString().trim();
  if (!q) return send(res, 200, { inbox: [], slots: [], contacts: [] });
  const like = `%${q}%`;
  const inbox = all('SELECT * FROM inbox_items WHERE user_id = ? AND text LIKE ? ORDER BY created_at DESC LIMIT 50', [user.id, like]);
  const slots = all(
    `SELECT ps.*, pl.plan_date FROM plan_slots ps JOIN plans pl ON pl.id = ps.plan_id
     WHERE pl.user_id = ? AND ps.text LIKE ? ORDER BY pl.plan_date DESC LIMIT 50`,
    [user.id, like]
  );
  const contacts = all(
    `SELECT * FROM contacts WHERE user_id = ? AND (name LIKE ? OR company LIKE ?) ORDER BY created_at DESC LIMIT 50`,
    [user.id, like, like]
  );
  send(res, 200, { inbox, slots, contacts });
});

/* =========================================================================
   DISPATCH — auth check for every route except the public /auth/* ones and
   static files, then ownership check for :userId-scoped routes.
   ========================================================================= */

function getAuthUser(req) {
  const header = req.headers['authorization'] || '';
  const m = header.match(/^Bearer (.+)$/);
  if (!m) return { user: null, token: null };
  const token = m[1];
  const session = one('SELECT * FROM sessions WHERE token = ?', [token]);
  if (!session) return { user: null, token };
  if (new Date(session.expires_at) < new Date()) { run('DELETE FROM sessions WHERE token = ?', [token]); return { user: null, token }; }
  const user = one('SELECT * FROM users WHERE id = ?', [session.user_id]);
  return { user, token };
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  const parsed = url.parse(req.url, true);
  for (const r of routes) {
    if (r.method !== req.method) continue;
    const m = parsed.pathname.match(r.regex);
    if (!m) continue;
    const params = {};
    r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));

    let authUser = null, token = null;
    if (!r.public) {
      ({ user: authUser, token } = getAuthUser(req));
      if (!authUser) return send(res, 401, { error: 'sign in required' });
      if (params.userId !== undefined && Number(params.userId) !== authUser.id) {
        return send(res, 403, { error: 'not your account' });
      }
    }

    try {
      const body = (req.method === 'POST' || req.method === 'PATCH') ? await readBody(req) : {};
      await r.handler(req, res, params, body, authUser, token);
    } catch (e) {
      send(res, 500, { error: e.message });
    }
    return;
  }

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

/* ---------- automatic evening sweep: tomorrow's flexible backlog items ---------- */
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
      if (user.last_auto_generated === dateStr) continue;
      const planDate = addDaysStr(dateStr, 1);
      sweepBacklogIntoDay(user.id, planDate);
      run('UPDATE users SET last_auto_generated = ? WHERE id = ?', [dateStr, user.id]);
      console.log(`[auto-generate] swept backlog into ${planDate} for user ${user.id} at ${hm} ${tz}`);
    } catch (e) {
      console.error(`[auto-generate] failed for user ${user.id}:`, e.message);
    }
  }
}
setInterval(autoGenerateTick, 60 * 1000);

/* ---------- reminders: lead-time + call-back-time pushes/emails ---------- */
function remindersTick() {
  let users;
  try {
    users = all(`SELECT * FROM users WHERE notify_push = 1 OR notify_email = 1`);
  } catch (e) { console.error('[reminders] could not read users', e); return; }
  for (const user of users) {
    try {
      const tz = 'Asia/Kolkata';
      const { dateStr, hm } = tzNow(tz);
      const nowMin = timeToMin(hm);
      const quietStart = timeToMin(user.quiet_start || '21:00');
      const quietEnd = timeToMin(user.quiet_end || '07:00');
      const inQuiet = quietStart < quietEnd ? (nowMin >= quietStart && nowMin < quietEnd) : (nowMin >= quietStart || nowMin < quietEnd);
      if (inQuiet) continue;

      const plan = one('SELECT * FROM plans WHERE user_id = ? AND plan_date = ?', [user.id, dateStr]);
      if (!plan) continue;
      const slots = all(`SELECT * FROM plan_slots WHERE plan_id = ? AND status = 'scheduled' AND lead_reminder_sent = 0`, [plan.id]);
      const lead = user.reminder_lead_min || 15;
      for (const s of slots) {
        const dueAt = timeToMin(s.start_time) - lead;
        if (nowMin >= dueAt && nowMin < timeToMin(s.start_time)) {
          notifyUser(user, { title: 'Coming up', body: `${s.text} at ${s.start_time}` });
          run('UPDATE plan_slots SET lead_reminder_sent = 1 WHERE id = ?', [s.id]);
        }
      }
      // call-back / meeting time reminders live on inbox_items with a preferred_time for today
      const callbacks = all(
        `SELECT * FROM inbox_items WHERE user_id = ? AND scheduled_for = ? AND preferred_time IS NOT NULL AND planned_for IS NULL`,
        [user.id, dateStr]
      );
      for (const c of callbacks) {
        const dueAt = timeToMin(c.preferred_time);
        if (nowMin >= dueAt && nowMin < dueAt + 2) {
          notifyUser(user, { title: 'Time to follow up', body: c.text });
        }
      }
    } catch (e) {
      console.error(`[reminders] failed for user ${user.id}:`, e.message);
    }
  }
}
function notifyUser(user, { title, body }) {
  if (user.notify_push) {
    const subs = all('SELECT * FROM push_subscriptions WHERE user_id = ?', [user.id]);
    for (const s of subs) push.sendNotification(s, { title, body }).catch(() => {});
  }
  if (user.notify_email && user.email) {
    sendEmail({ to: user.email, subject: title, html: `<p>${body}</p>` }).catch(() => {});
  }
}
setInterval(remindersTick, 60 * 1000);

module.exports = { server, sweepBacklogIntoDay, placeItemIntoDay };
