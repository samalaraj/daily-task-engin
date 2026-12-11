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

Set `DOMAIN`, `PUBLIC_URL` and `DB_PASSWORD`. Leave `DEMO_LINKS=true` for a first try: the
verification link then appears on the sign-up screen, so you can try the app before email is set up.

## Part 5. Start everything

```bash
docker compose up -d --build
docker compose ps          # all should be "running"
curl https://plan.yourcompany.in/api/health
```

Open `https://plan.yourcompany.in`, sign up, and log in.

### Part 5b. If the server already runs nginx (or SamalaCare's Caddy)

Uncomment `SITE_ADDRESS=:80`, `HTTP_PORT=127.0.0.1:8088` and `HTTPS_PORT=127.0.0.1:8443` in `.env`
(pick ports SamalaCare doesn't use), then send your PlanAhead address to `http://127.0.0.1:8088` from
nginx, as in SamalaCare's guide.

## Part 6. Connect email, then turn off demo mode

Either your own mail account (`SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`; for Gmail use an
"app password"), or a Resend key (`RESEND_API_KEY`, `RESEND_FROM`) as the original PlanAhead used.
Then set `DEMO_LINKS=false` and run `docker compose up -d`.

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

## Part 8b. The small AI model for Talk (optional)

Talk (the 🎙️ button) understands what you say with a built-in reader that always works. Like
SamalaCare, it can also use a small AI, Google's **Gemma 3 1B**, which runs on the device itself,
works offline and is free:

- **Android phones and iPhones** with about 6 GB of memory or more (Android 11 or later).
- **Browsers on a computer:** Chrome or Edge on a computer that supports WebGPU.

Each phone or browser downloads its model from your server once. The phone and browser files differ
(they are the same files SamalaCare uses, under new names):

| For | File to download from Hugging Face | Save it on the server as | Size |
|---|---|---|---|
| Android and iPhone | `gemma3-1b-it-int4.litertlm` | `deploy/models/planahead-model.litertlm` | about 530 MB |
| Browser | `gemma3-1b-it-int4-web.task` | `deploy/models/planahead-model-web.task` | about 700 MB |

1. Create a free account at https://huggingface.co and open https://huggingface.co/litert-community/Gemma3-1B-IT
2. Click to **accept Google's Gemma terms** (needed once).
3. Under **Files**, download the two files above and copy them into `/opt/planahead/deploy/models/`
   with the new names. If SamalaCare runs on the same server, you can copy its two files instead.
   From your computer: `scp gemma3-1b-it-int4-web.task azureuser@<IP>:/opt/planahead/deploy/models/planahead-model-web.task`

No restart is needed. In the app, open **Settings**, find **Talk**, and tap **Download**.
If you skip this step, Talk still works with the built-in reader.

## Part 9. Day-to-day care

- **Backups:** `deploy/backup.sh` saves the database to `deploy/backups/` and keeps the last 14. Run it
  every night with cron: `0 2 * * * cd /opt/planahead/deploy && ./backup.sh >> backups/backup.log 2>&1`
- **Update:** `cd /opt/planahead && git pull && cd deploy && docker compose up -d --build`
- **Logs:** `docker compose logs -f api`
- The Web Push key is kept in the `apikeys` volume. Keep it: if it changes, browsers must turn
  reminders on again.
