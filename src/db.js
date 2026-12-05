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

module.exports = db;
