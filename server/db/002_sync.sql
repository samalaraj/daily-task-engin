-- Offline use and sync (PowerSync).
-- PowerSync reads every change to these tables from the database's change stream (logical replication)
-- and sends each person their own rows. Which rows go to whom is in server/powersync/sync-config.yaml.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'powersync') THEN
    CREATE PUBLICATION powersync FOR TABLE organization, app_user, contact, inbox_item, plan, plan_slot, calendar_event, day_history;
  END IF;
END $$;

-- A day is closed once. Phones closing the same day while offline send the same row id ("<user>:<date>"),
-- and this stops a second copy from a different id.
CREATE UNIQUE INDEX IF NOT EXISTS day_history_user_date ON day_history (user_id, plan_date);

-- Changes a phone or browser sent that the server could not save (not allowed, or no longer valid).
-- Kept so nothing typed offline is silently lost; support can look here and recover it.
CREATE TABLE IF NOT EXISTS upload_rejected (
  id bigserial PRIMARY KEY,
  user_id text NOT NULL,
  op text NOT NULL,
  table_name text NOT NULL,
  row_id text NOT NULL,
  data jsonb,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Let the PowerSync user read the tables, when that user exists (the Docker setup makes it
-- in deploy/postgres-init before this runs). Elsewhere, grant SELECT to your PowerSync user by hand.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'powersync_role') THEN
    GRANT SELECT ON ALL TABLES IN SCHEMA public TO powersync_role;
  END IF;
END $$;
