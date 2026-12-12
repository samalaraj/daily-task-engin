#!/usr/bin/env bash
# Loads the data from the old Render server into this PlanAhead (run on the server, from deploy/).
#
#   ./migrate/import.sh ~/render-export/engine.db ~/render-export/vapid.json
#
# The PlanAhead containers must be running (docker compose up -d) and the database must be new:
# the import stops, changing nothing, if any account already exists.
# Needs only Docker: the converter runs in a throwaway Node container.
set -euo pipefail

DB_FILE=$(realpath "${1:?Give the path to engine.db from Render}")
VAPID_FILE=${2:-}
DEPLOY_DIR=$(cd "$(dirname "$0")/.." && pwd)
REPO_DIR=$(cd "$DEPLOY_DIR/.." && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

cp "$DB_FILE" "$WORK/engine.db"
ARGS=(/work/engine.db)
if [ -n "$VAPID_FILE" ]; then cp "$(realpath "$VAPID_FILE")" "$WORK/vapid.json"; ARGS+=(/work/vapid.json); else ARGS+=(""); fi
ARGS+=(/work/out)

echo "== Converting $DB_FILE"
docker run --rm -v "$REPO_DIR:/repo:ro" -v "$WORK:/work" node:22-alpine \
  node /repo/deploy/migrate/sqlite-to-postgres.js "${ARGS[@]}"

cd "$DEPLOY_DIR"
echo "== Loading into PostgreSQL"
docker compose exec -T postgres psql -U planahead -d planahead -v ON_ERROR_STOP=1 -q < "$WORK/out/import.sql"

if [ -f "$WORK/out/vapid.json" ]; then
  echo "== Installing the old Web Push key (browsers keep their reminders)"
  docker compose exec -T api mkdir -p /data/keys
  docker compose cp "$WORK/out/vapid.json" api:/data/keys/vapid.json
  docker compose restart api
fi

echo "== Done. Counts now in PostgreSQL:"
docker compose exec -T postgres psql -U planahead -d planahead -c \
  "SELECT (SELECT count(*) FROM app_user) AS people, (SELECT count(*) FROM inbox_item) AS tasks, (SELECT count(*) FROM plan_slot) AS plan_slots, (SELECT count(*) FROM contact) AS contacts, (SELECT count(*) FROM day_history) AS closed_days;"
