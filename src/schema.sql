-- Daily Task Engine — multi-tenant schema
-- Every table (except organizations) carries org_id so the same engine
-- can later serve: (a) your personal use, (b) your team, (c) freemium
-- public users, (d) a Rythu OS farmer "org" per village/cluster.

CREATE TABLE IF NOT EXISTS organizations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  plan_tier TEXT NOT NULL DEFAULT 'free',   -- free | team | pro  (freemium hook)
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER NOT NULL REFERENCES organizations(id),
  name TEXT NOT NULL,
  phone TEXT,                -- primary identity for voice/India-first use (matches Rythu OS pattern)
  email TEXT,                -- unique (enforced via partial unique index below), sign-in identity
  password_hash TEXT,        -- "scrypt_hex:salt_hex:hash_hex" — see src/auth.js
  verified INTEGER NOT NULL DEFAULT 0,
  verify_token TEXT,
  verify_token_expires TEXT,
  role TEXT NOT NULL DEFAULT 'member',  -- owner | member
  work_start TEXT NOT NULL DEFAULT '09:00',
  work_end TEXT NOT NULL DEFAULT '18:00',
  lunch_start TEXT NOT NULL DEFAULT '13:00',
  lunch_dur_min INTEGER NOT NULL DEFAULT 45,
  auto_generate_time TEXT NOT NULL DEFAULT '20:00',  -- local (org timezone) time the next day's plan auto-generates
  last_auto_generated TEXT,  -- date (in org timezone) auto-generation last ran for this user, to avoid re-firing
  reminder_lead_min INTEGER NOT NULL DEFAULT 15,  -- minutes before a slot starts to send a reminder
  quiet_start TEXT NOT NULL DEFAULT '21:00',      -- no reminders sent between quiet_start and quiet_end
  quiet_end TEXT NOT NULL DEFAULT '07:00',
  notify_email INTEGER NOT NULL DEFAULT 0,
  notify_push INTEGER NOT NULL DEFAULT 0,
  notify_sound TEXT NOT NULL DEFAULT 'chime',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS inbox_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER NOT NULL REFERENCES organizations(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  text TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'task',   -- task | meeting | followup
  duration_min INTEGER NOT NULL DEFAULT 30,
  priority INTEGER NOT NULL DEFAULT 2, -- 1 high, 2 normal, 3 low
  source TEXT NOT NULL DEFAULT 'manual', -- manual | voice | calendar_sync | rollover
  planned_for TEXT,          -- NULL = still in backlog; else the plan_date it was consumed into
  scheduled_for TEXT,        -- NULL = general backlog, swept into the very next plan generated;
                             -- a date = stays invisible to plan generation until that date
  preferred_time TEXT,       -- optional "HH:MM" the generator tries to place this at/after on scheduled_for
  comment TEXT,              -- optional free-text note carried forward from a slot outcome
  rollover_count INTEGER NOT NULL DEFAULT 0,  -- how many times this task's lineage has slipped
  recurring INTEGER NOT NULL DEFAULT 0,       -- 1 = re-creates itself for the next day once resolved
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER NOT NULL REFERENCES organizations(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  plan_date TEXT NOT NULL,              -- YYYY-MM-DD this plan is FOR
  generated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, plan_date)
);

CREATE TABLE IF NOT EXISTS plan_slots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plan_id INTEGER NOT NULL REFERENCES plans(id),
  inbox_item_id INTEGER REFERENCES inbox_items(id), -- null if manually added slot
  start_time TEXT NOT NULL,   -- HH:MM
  end_time TEXT NOT NULL,     -- HH:MM
  text TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'task',
  status TEXT NOT NULL DEFAULT 'scheduled',  -- scheduled | done | not_done | no_answer | needs_followup | meeting_set
  priority INTEGER NOT NULL DEFAULT 2,       -- 1 high, 2 normal, 3 low (carried from the inbox item)
  origin TEXT NOT NULL DEFAULT 'inbox',      -- inbox | calendar | manual
                                              -- calendar slots are fixed/immovable and never roll over;
                                              -- inbox and manual slots behave the same for rollover purposes
  comment TEXT,                              -- optional free-text note on the outcome
  rollover_count INTEGER NOT NULL DEFAULT 0, -- how many times this task's lineage has slipped
  outcome_artifact_type TEXT,                -- NULL | 'plan_slot' | 'inbox_item' -- what the last
                                              -- outcome action created, so changing the outcome
                                              -- again can clean up the old side-effect first
  outcome_artifact_id INTEGER,
  recurring INTEGER NOT NULL DEFAULT 0,
  lead_reminder_sent INTEGER NOT NULL DEFAULT 0,
  callback_reminder_sent INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, endpoint)
);

CREATE TABLE IF NOT EXISTS calendar_events (
  -- external calendar events synced in (two-way sync lands here first,
  -- then plan generation treats these as fixed blocks it must schedule around)
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER NOT NULL REFERENCES organizations(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  external_id TEXT,            -- id in Google/Outlook/Apple calendar
  event_date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  text TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'google' -- google | outlook | apple
);

CREATE TABLE IF NOT EXISTS day_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER NOT NULL REFERENCES organizations(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  plan_date TEXT NOT NULL,
  planned_count INTEGER NOT NULL,
  done_count INTEGER NOT NULL,
  not_done_count INTEGER NOT NULL,
  closed_at TEXT NOT NULL DEFAULT (datetime('now'))
);
