# PlanAhead deployment guide

PlanAhead runs on the same kind of server as SamalaCare: Docker Compose with PostgreSQL, the .NET
middle layer and Caddy (which gets the https certificate by itself). If you already run SamalaCare,
the steps are the same; PlanAhead can share the server (see Part 5b) with its own web address.

## Part 1. Get a server

A small Linux server is enough: 2 CPUs, 4 GB memory, 30 GB disk, Ubuntu 24.04.
On Azure: a B2s virtual machine, with ports 80 and 443 open.

## Part 2. Point a web address at the server

Add a DNS "A" record such as `plan.yourcompany.in` pointing at the server's public IP address.

## Part 3. Install the software

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER   # then log out and back in
sudo git clone https://github.com/samalaraj/daily-task-engin /opt/planahead
sudo chown -R $USER /opt/planahead
```

## Part 4. Fill in the settings

```bash
cd /opt/planahead/deploy
cp .env.example .env
nano .env
```

Set `DOMAIN`, `PUBLIC_URL`, `DB_PASSWORD` and `POWERSYNC_DB_PASSWORD` (a second, different long
random password, for the sync service's read-only database user).

People log in with their **mobile number**. The first time (or after forgetting their PIN), PlanAhead
shows a 6-digit code on screen, and then they make their own 4 to 6 digit PIN. After that it is just
mobile number and PIN. There is no SMS yet, so leave `SHOW_SIGNIN_CODES=true` (the default).

## Part 5. Start everything

```bash
docker compose up -d --build
docker compose ps          # all should be "running"
curl https://plan.yourcompany.in/api/health
```

Open `https://plan.yourcompany.in`, sign up, and log in. The line under your name should say
"Synced" after a few seconds: that is PowerSync keeping a copy on the device for offline use.
If it stays on "Offline", check `docker compose logs powersync`.

> Already running PlanAhead from before offline sync was added? The database user for PowerSync is
> only made when the database is first created. Make it once by hand (use your POWERSYNC_DB_PASSWORD):
>
> ```bash
> docker compose exec postgres psql -U planahead -d planahead -c "CREATE ROLE powersync_role WITH REPLICATION LOGIN PASSWORD 'your-powersync-password'; GRANT SELECT ON ALL TABLES IN SCHEMA public TO powersync_role; ALTER DEFAULT PRIVILEGES FOR ROLE planahead IN SCHEMA public GRANT SELECT ON TABLES TO powersync_role; CREATE DATABASE powersync_storage OWNER powersync_role;"
> docker compose up -d
> ```

### Part 5b. If the server already runs nginx (or SamalaCare's Caddy)

Uncomment `SITE_ADDRESS=:80`, `HTTP_PORT=127.0.0.1:8090` and `HTTPS_PORT=127.0.0.1:8453` in `.env`
(SamalaCare uses 8088 and 8443), then send your PlanAhead address to `http://127.0.0.1:8090` from
nginx with `deploy/nginx/planahead.conf`. The full steps for the SamalaCare server, including moving
the data from Render, are in [MOVE_FROM_RENDER.md](MOVE_FROM_RENDER.md).

## Part 6. Connect email (for email reminders)

Either your own mail account (`SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`; for Gmail use an
"app password"), or a Resend key (`RESEND_API_KEY`, `RESEND_FROM`) as the original PlanAhead used.
Then run `docker compose up -d`.

## Part 7. Build the Android app

1. In GitHub: **Settings > Secrets and variables > Actions > Variables**, add `SERVER_URL` with your
   address (for example `https://plan.yourcompany.in`).
2. **Actions > Android app > Run workflow.** After about 20 minutes the APK is under the run's
   **Artifacts**. Each run also opens the app on an Android emulator to check it starts.
3. To publish on Google Play, add your signing key as the four `ANDROID_KEY*` secrets listed at the
   top of `.github/workflows/android.yml`; each run then also makes a `-playstore.aab` file.

Phone reminders use Expo's push service. For release builds, create a free Expo project
(`npx eas init` in `apps/mobile`) so the app has a project id, and add your Firebase (Android) and
Apple push keys to it.

## Part 8. Build the iPhone app

**Actions > iPhone build check** builds the app for the iPhone simulator with no Apple account, so
iPhone build problems show up early. Uploading to TestFlight needs an Apple Developer account and the
same signing setup as SamalaCare's `ios.yml` workflow; that workflow can be copied across once the
Apple secrets are added to this repository.

## Part 9. Day-to-day care

- **Backups:** `deploy/backup.sh` saves the database to `deploy/backups/` and keeps the last 14. Run it
  every night with cron: `0 2 * * * cd /opt/planahead/deploy && ./backup.sh >> backups/backup.log 2>&1`
- **Update:** `cd /opt/planahead && git pull && cd deploy && docker compose up -d --build`
- **Logs:** `docker compose logs -f api`
- The Web Push key is kept in the `apikeys` volume. Keep it: if it changes, browsers must turn
  reminders on again.

## Part 10. Try it with demo data (optional)

To see every screen filled in, add 5 demo people. Each gets 5 contacts, 5 tasks, 5 meetings and
5 follow-ups (linked to contacts), a few outcomes, and yesterday closed. It goes through the API, the
same way the app does, and needs no Node on the server (Docker runs it). Running it again is safe.

```bash
cd /opt/planahead
docker run --rm --network host -v "$PWD/deploy/seed:/seed:ro" node:22-alpine node /seed/seed-demo.mjs http://127.0.0.1:8090
```

Log in with mobile number **90011 00001** (up to 90011 00005) and PIN **1234**. Use `http://127.0.0.1:80`
instead of `:8090` if PlanAhead is not behind nginx. It needs `SHOW_SIGNIN_CODES=true` (the default).
