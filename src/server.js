'use strict';
const http = require('http');
const url = require('url');
const fs = require('fs');
const path = require('path');
const db = require('./db');
const { generatePlan, closeOutDay } = require('./engine');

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
  const fields = ['name', 'phone', 'email', 'work_start', 'work_end', 'lunch_start', 'lunch_dur_min'];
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
  const { text, type = 'task', duration_min = 30, priority = 2, source = 'manual', scheduled_for = null } = body;
  if (!text) return send(res, 400, { error: 'text required' });
  const info = run(
    `INSERT INTO inbox_items (org_id, user_id, text, type, duration_min, priority, source, scheduled_for)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [user.org_id, userId, text, type, duration_min, priority, source, scheduled_for || null]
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
  const fields = ['text', 'type', 'duration_min', 'priority', 'scheduled_for'];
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

route('POST', '/users/:userId/plans/generate', async (req, res, p, body) => {
  const userId = Number(p.userId);
  const user = one('SELECT * FROM users WHERE id = ?', [userId]);
  if (!user) return send(res, 404, { error: 'user not found' });
  const { plan_date } = body;
  if (!plan_date) return send(res, 400, { error: 'plan_date (YYYY-MM-DD) required' });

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
      `INSERT INTO plan_slots (plan_id, inbox_item_id, start_time, end_time, text, type, status, origin)
       VALUES (?, ?, ?, ?, ?, ?, 'scheduled', ?)`,
      [plan.id, s.inbox_item_id, s.start_time, s.end_time, s.text, s.type, s.origin]
    );
  }
  // Mark every inbox item just placed into this plan as consumed, so the
  // backlog view (and a same-day regenerate) doesn't double it up.
  for (const it of inboxItems) {
    run('UPDATE inbox_items SET planned_for = ? WHERE id = ?', [plan_date, it.id]);
  }
  const fullPlan = one('SELECT * FROM plans WHERE id = ?', [plan.id]);
  const fullSlots = all('SELECT * FROM plan_slots WHERE plan_id = ? ORDER BY start_time', [plan.id]);
  send(res, 200, { ...fullPlan, slots: fullSlots, overflow: slots.some(s => s.overflow) });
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
  if (status !== undefined && !['scheduled', 'done', 'not_done'].includes(status)) {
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
      `INSERT INTO inbox_items (org_id, user_id, text, type, duration_min, priority, source)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [user.org_id, userId, item.text, item.type, item.duration_min, item.priority, item.source]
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
