-- Log in with a mobile number (like SamalaCare). Server only: none of these tables are synced to devices.
--
-- sign_in_method: the numbers (and later, emails) a person logs in with. kind = 'mobile' now; 'email'
--   can be added later as another way into the same account, without changing this table.
-- login_code: one-time 6-digit codes. Only a hash is kept. Shown on screen for now (no SMS yet).
-- user_pin: the person's own 4 to 6 digit PIN for everyday log-in. Slow salted hash;
--   five wrong tries lock it for 15 minutes.

CREATE TABLE IF NOT EXISTS sign_in_method (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES app_user(id),
  kind text NOT NULL,                                -- mobile | email
  value text NOT NULL,                               -- +919876543210, or a lower-case email
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS sign_in_method_value ON sign_in_method (kind, value) WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS sign_in_method_user ON sign_in_method (user_id);

CREATE TABLE IF NOT EXISTS login_code (
  id text PRIMARY KEY,
  kind text NOT NULL,
  value text NOT NULL,
  code_hash text NOT NULL,
  attempts int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
CREATE INDEX IF NOT EXISTS login_code_value ON login_code (kind, value, created_at DESC);

CREATE TABLE IF NOT EXISTS user_pin (
  user_id text PRIMARY KEY REFERENCES app_user(id),
  pin_hash text NOT NULL,
  failed int NOT NULL DEFAULT 0,
  locked_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

