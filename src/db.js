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

module.exports = db;
