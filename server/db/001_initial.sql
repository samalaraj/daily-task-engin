-- PlanAhead on PostgreSQL. Applied automatically when the API starts (see api/Db.cs).
-- Ids are text UUIDs, so phones and browsers can create rows while offline.
-- Every row a person owns carries user_id, so the sync layer can send each person only their own rows.

CREATE TABLE organization (
  id text PRIMARY KEY,
  name text NOT NULL,
  plan_tier text NOT NULL DEFAULT 'free',          -- free | team | pro
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app_user (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES organization(id),
  name text NOT NULL,
  phone text,
  email text,
  password_hash text,
  verified boolean NOT NULL DEFAULT false,
  verify_token_hash text,
  verify_token_expires timestamptz,
  role text NOT NULL DEFAULT 'member',              -- owner | member
  work_start text NOT NULL DEFAULT '09:00',
  work_end text NOT NULL DEFAULT '18:00',
  lunch_start text NOT NULL DEFAULT '13:00',
  lunch_dur_min int NOT NULL DEFAULT 45,
  auto_generate_time text NOT NULL DEFAULT '20:00', -- local time tomorrow's plan is swept together
  last_auto_generated text,                         -- local date the sweep last ran
  reminder_lead_min int NOT NULL DEFAULT 15,
  quiet_start text NOT NULL DEFAULT '21:00',
  quiet_end text NOT NULL DEFAULT '07:00',
  notify_email boolean NOT NULL DEFAULT false,
  notify_push boolean NOT NULL DEFAULT false,
  notify_sound text NOT NULL DEFAULT 'chime',
  card_company text,
  card_title text,
  card_email text,
  card_linkedin text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX app_user_email ON app_user (lower(email)) WHERE email IS NOT NULL;

-- One row per signed-in device. The device keeps the token; we keep only its hash.
CREATE TABLE app_session (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES app_user(id),
  token_hash text NOT NULL UNIQUE,
  device_label text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

-- Where reminders go: an Expo push token (Android/iPhone) or a browser Web Push subscription.
CREATE TABLE push_device (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES app_user(id),
  kind text NOT NULL,                                -- expo | webpush
  token text NOT NULL,                               -- Expo token, or the Web Push endpoint
  p256dh text,
  auth text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, token)
);

CREATE TABLE contact (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES organization(id),
  user_id text NOT NULL REFERENCES app_user(id),
  name text NOT NULL,
  phone text,
  email text,
  company text,
  notes text,
  photo_data_url text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX contact_user ON contact (user_id);

CREATE TABLE inbox_item (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES organization(id),
  user_id text NOT NULL REFERENCES app_user(id),
  text text NOT NULL,
  type text NOT NULL DEFAULT 'task',                -- task | meeting | followup
  duration_min int NOT NULL DEFAULT 30,
  priority int NOT NULL DEFAULT 2,                  -- 1 high, 2 normal, 3 low
  source text NOT NULL DEFAULT 'manual',            -- manual | voice | calendar_sync | rollover
  planned_for text,                                 -- NULL = in the backlog; else the date it was placed into
  scheduled_for text,                               -- NULL = next plan; a date = waits until that date
  preferred_time text,                              -- "HH:MM" to place at or after
  comment text,
  rollover_count int NOT NULL DEFAULT 0,
  recurring boolean NOT NULL DEFAULT false,
  contact_id text REFERENCES contact(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX inbox_item_user ON inbox_item (user_id, planned_for);

CREATE TABLE plan (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES organization(id),
  user_id text NOT NULL REFERENCES app_user(id),
  plan_date text NOT NULL,
  generated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, plan_date)
);

CREATE TABLE plan_slot (
  id text PRIMARY KEY,
  plan_id text NOT NULL REFERENCES plan(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES app_user(id),
  inbox_item_id text REFERENCES inbox_item(id) ON DELETE SET NULL,
  start_time text NOT NULL,
  end_time text NOT NULL,
  text text NOT NULL,
  type text NOT NULL DEFAULT 'task',
  status text NOT NULL DEFAULT 'scheduled',         -- scheduled | done | not_done | no_answer | needs_followup | meeting_set
  priority int NOT NULL DEFAULT 2,
  origin text NOT NULL DEFAULT 'inbox',             -- inbox | calendar | manual
  comment text,
  rollover_count int NOT NULL DEFAULT 0,
  outcome_artifact_type text,                       -- NULL | plan_slot | inbox_item: what the last outcome created
  outcome_artifact_id text,
  recurring boolean NOT NULL DEFAULT false,
  lead_reminder_sent boolean NOT NULL DEFAULT false,
  callback_reminder_sent boolean NOT NULL DEFAULT false
);
CREATE INDEX plan_slot_plan ON plan_slot (plan_id);
CREATE INDEX plan_slot_user ON plan_slot (user_id);

-- Fixed blocks from Google/Outlook/Apple calendars. Plans are built around them.
CREATE TABLE calendar_event (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES organization(id),
  user_id text NOT NULL REFERENCES app_user(id),
  external_id text,
  event_date text NOT NULL,
  start_time text NOT NULL,
  end_time text NOT NULL,
  text text NOT NULL,
  source text NOT NULL DEFAULT 'google'
);
CREATE INDEX calendar_event_user ON calendar_event (user_id, event_date);

CREATE TABLE day_history (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES organization(id),
  user_id text NOT NULL REFERENCES app_user(id),
  plan_date text NOT NULL,
  planned_count int NOT NULL,
  done_count int NOT NULL,
  not_done_count int NOT NULL,
  closed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX day_history_user ON day_history (user_id, plan_date);
