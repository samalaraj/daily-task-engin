#!/bin/bash
# Runs once, the first time the database starts (an empty "pgdata" volume).
# Makes a read-only replication user for PowerSync, and a separate database for PowerSync's own storage.
# The publication PowerSync reads from is made by the API (server/db/002_sync.sql).
set -e
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-SQL
  CREATE ROLE powersync_role WITH REPLICATION LOGIN PASSWORD '${POWERSYNC_DB_PASSWORD}';
  GRANT SELECT ON ALL TABLES IN SCHEMA public TO powersync_role;
  ALTER DEFAULT PRIVILEGES FOR ROLE "${POSTGRES_USER}" IN SCHEMA public GRANT SELECT ON TABLES TO powersync_role;
  CREATE DATABASE powersync_storage OWNER powersync_role;
SQL
