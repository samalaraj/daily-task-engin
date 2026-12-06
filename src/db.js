'use strict';
const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

// On a host with a persistent disk (e.g. Render's "Starter" tier + a small
// attached disk mounted at /var/data), set DATA_DIR to that mount path so
// the database survives restarts/redeploys. Defaults to a local folder for
// everyday local testing, where persistence across restarts doesn't matter.
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = path.join(DATA_DIR, 'engine.db');

const db = new DatabaseSync(DB_PATH);
const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
db.exec(schema);

// Lightweight migrations: schema.sql only CREATEs tables that don't exist yet,
// so a column added after the table was first created needs an explicit
// ALTER TABLE on any database that already exists (e.g. the live Render disk).
function ensureColumn(table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some(c => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }
}
ensureColumn('inbox_items', 'scheduled_for', 'scheduled_for TEXT');
ensureColumn('inbox_items', 'comment', 'comment TEXT');
ensureColumn('inbox_items', 'rollover_count', 'rollover_count INTEGER NOT NULL DEFAULT 0');
ensureColumn('plan_slots', 'comment', 'comment TEXT');
ensureColumn('plan_slots', 'rollover_count', 'rollover_count INTEGER NOT NULL DEFAULT 0');
ensureColumn('plan_slots', 'priority', "priority INTEGER NOT NULL DEFAULT 2");
ensureColumn('users', 'auto_generate_time', "auto_generate_time TEXT NOT NULL DEFAULT '20:00'");
ensureColumn('users', 'last_auto_generated', 'last_auto_generated TEXT');
ensureColumn('inbox_items', 'preferred_time', 'preferred_time TEXT');
ensureColumn('plan_slots', 'outcome_artifact_type', 'outcome_artifact_type TEXT');
ensureColumn('plan_slots', 'outcome_artifact_id', 'outcome_artifact_id INTEGER');

// Auth + accounts
ensureColumn('users', 'password_hash', 'password_hash TEXT');
ensureColumn('users', 'verified', 'verified INTEGER NOT NULL DEFAULT 0');
ensureColumn('users', 'verify_token', 'verify_token TEXT');
ensureColumn('users', 'verify_token_expires', 'verify_token_expires TEXT');
ensureColumn('users', 'reminder_lead_min', 'reminder_lead_min INTEGER NOT NULL DEFAULT 15');
ensureColumn('users', 'quiet_start', "quiet_start TEXT NOT NULL DEFAULT '21:00'");
ensureColumn('users', 'quiet_end', "quiet_end TEXT NOT NULL DEFAULT '07:00'");
ensureColumn('users', 'notify_email', 'notify_email INTEGER NOT NULL DEFAULT 0');
ensureColumn('users', 'notify_push', 'notify_push INTEGER NOT NULL DEFAULT 0');
ensureColumn('users', 'notify_sound', "notify_sound TEXT NOT NULL DEFAULT 'chime'");
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email) WHERE email IS NOT NULL`);

ensureColumn('inbox_items', 'recurring', 'recurring INTEGER NOT NULL DEFAULT 0');
ensureColumn('plan_slots', 'recurring', 'recurring INTEGER NOT NULL DEFAULT 0');
ensureColumn('plan_slots', 'lead_reminder_sent', 'lead_reminder_sent INTEGER NOT NULL DEFAULT 0');
ensureColumn('plan_slots', 'callback_reminder_sent', 'callback_reminder_sent INTEGER NOT NULL DEFAULT 0');

// Digital business card (shown as a QR code in Settings) — name/phone already existed on users.
ensureColumn('users', 'card_company', 'card_company TEXT');
ensureColumn('users', 'card_title', 'card_title TEXT');
ensureColumn('users', 'card_email', 'card_email TEXT');
ensureColumn('users', 'card_linkedin', 'card_linkedin TEXT');

// Contacts (people met at conferences/events etc.), and the optional link from
// a follow-up task back to the contact it's about.
ensureColumn('inbox_items', 'contact_id', 'contact_id INTEGER');
db.exec(`CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  company TEXT,
  notes TEXT,
  photo_data_url TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);

db.exec(`CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
)`);
db.exec(`CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, endpoint)
)`);

module.exports = db;
