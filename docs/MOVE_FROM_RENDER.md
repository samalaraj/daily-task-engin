# Moving PlanAhead from Render to the SamalaCare server

This moves PlanAhead off Render and onto the Azure server that already runs SamalaCare. PlanAhead gets
its own containers, database and web address there, and SamalaCare is not touched.

**How the server is set up** (checked on 12 Dec 2026):

| | |
|---|---|
| Server | Ubuntu, 2 CPUs, 7.7 GB memory (6.6 GB free), 109 GB free disk |
| Front door | nginx on the server holds ports 80 and 443 and does https (certbot) |
| SamalaCare | `/opt/samalacare`, Docker Compose project `samalacare`, its Caddy on `127.0.0.1:8088` / `8443` |
| PlanAhead | `/opt/planahead`, Docker Compose project `planahead`, its Caddy on `127.0.0.1:8090` / `8453` |
| Deploys | by hand: `git pull` then `docker compose up -d --build` (no automatic deploy, same as SamalaCare) |

PlanAhead adds four containers (Postgres, the .NET API, PowerSync, Caddy). Together they use about
1 to 1.5 GB of memory, which fits.

PlanAhead's new web address is **planahead.revalerp.com**.

---

## Step 1. Point the new address at the server (do this first: DNS takes time)

In the DNS settings for revalerp.com, add an **A record** named `planahead` pointing at the server's
public IP address, the same IP SamalaCare's address points at.
Check from any computer: `nslookup planahead.revalerp.com` should show that IP.

## Step 2. Put PlanAhead on the server

```bash
sudo git clone https://github.com/samalaraj/daily-task-engin /opt/planahead
sudo chown -R $USER /opt/planahead
cd /opt/planahead/deploy
cp .env.example .env
nano .env
```

In `.env`:

- `DOMAIN=planahead.revalerp.com` and `PUBLIC_URL=https://planahead.revalerp.com`
- `DB_PASSWORD` and `POWERSYNC_DB_PASSWORD`: two different long random passwords. Make them with
  `openssl rand -hex 24`.
- `DEMO_LINKS=false` (real people's accounts are coming over).
- Email, from your own mail account (no Resend): `SMTP_HOST`, `SMTP_PORT` (usually 587), `SMTP_USER`,
  `SMTP_PASSWORD` and `SMTP_FROM` (a bare address such as `planahead@revalerp.com`; the app adds the name). The same account
  SamalaCare uses works. Leave the `RESEND_*` lines empty.
- `CONTACT_EMAIL`: your email.
- At the bottom, remove the `#` in front of these three lines, so PlanAhead stays off nginx's ports and
  off SamalaCare's:

  ```
  SITE_ADDRESS=:80
  HTTP_PORT=127.0.0.1:8090
  HTTPS_PORT=127.0.0.1:8453
  ```

Start it:

```bash
docker compose up -d --build        # the first build takes several minutes
docker compose ps                   # postgres, api, powersync and caddy all "Up"
curl http://127.0.0.1:8090/api/health
```

The last line should show `"ok":true`. SamalaCare keeps running: `docker ps` shows both sets of containers.

## Step 3. Add PlanAhead to nginx, with https

```bash
sudo cp /opt/planahead/deploy/nginx/planahead.conf /etc/nginx/sites-available/planahead
sudo sed -i 's/plan.example.in/planahead.revalerp.com/' /etc/nginx/sites-available/planahead
sudo ln -s /etc/nginx/sites-available/planahead /etc/nginx/sites-enabled/planahead
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d planahead.revalerp.com
```

`nginx -t` must say the test is successful before the reload. The reload does not interrupt SamalaCare.
Now `https://planahead.revalerp.com` shows the PlanAhead sign-in screen. Starting fresh? Sign up and go
straight to step 6. Moving Render's data? **Don't sign up yet**: the import in step 5 needs an empty database.

## Step 4. Copy the data off Render (skip when starting fresh)

Render held only test data so far, so these two steps are optional. They are here for any later move.

Pick a quiet time; from here until step 6, changes made on Render are not carried over.

1. In the Render dashboard, open **daily-task-engine > Shell** and run this. It makes a clean copy of
   the database while the app keeps running, and prints the Web Push key file:

   ```bash
   node -e "new (require('node:sqlite').DatabaseSync)('/var/data/engine.db').exec(\"VACUUM INTO '/tmp/engine.db'\")"
   ls -l /tmp/engine.db /var/data/vapid.json
   ```

2. Get the two files onto the SamalaCare server. With Render's SSH (the address is on the service's
   **Connect > SSH** tab; your SSH key must be added under **Account settings > SSH public keys**), run on
   the SamalaCare server:

   ```bash
   mkdir -p ~/render-export && cd ~/render-export
   ssh srv-XXXX@ssh.REGION.render.com "cat /tmp/engine.db" > engine.db
   ssh srv-XXXX@ssh.REGION.render.com "cat /var/data/vapid.json" > vapid.json
   ls -l
   ```

   `engine.db` should be about the size `ls -l` showed on Render.

## Step 5. Load it into the new PlanAhead (skip when starting fresh)

```bash
cd /opt/planahead/deploy
./migrate/import.sh ~/render-export/engine.db ~/render-export/vapid.json
```

It prints how many rows it moved and the counts now in Postgres. What happens on the way:

- **Accounts and passwords** come over. People log in with the same email and password. Each old
  password is switched to the new format the first time that person logs in.
- **Tasks, plans, done/not-done, calendar blocks, contacts and history** all come over.
- **Browser reminders** keep working: the old Web Push key moves with them.
- **Everyone logs in once** on the new address: old sign-in sessions are not moved.
- **Unverified sign-ups** ask for a new verification link from the sign-in screen.

If the import stops with "already has accounts in it", someone signed up in step 3. Start the database
again from empty and repeat step 5:

```bash
docker compose down && docker volume rm planahead_pgdata && docker compose up -d
```

(Only the PlanAhead database. `docker volume ls` shows SamalaCare's volumes as `samalacare_*`; leave
those alone.)

## Step 6. Check, then switch people over

1. Log in at `https://planahead.revalerp.com` with your usual account. Check Today, Plan, Contacts and the
   history look the same as on Render.
2. Tell everyone the new address. Android and iPhone builds take it from the `SERVER_URL` variable
   (**GitHub > Settings > Secrets and variables > Actions > Variables**): set it to the new address and
   rebuild.
3. **Old Render address.** If people used `*.onrender.com`, it can't be redirected once Render is off.
   Before step 7, change Render's start command to a small page that links to the new address, or just
   tell people. If PlanAhead had a custom domain on Render, point that name at the server instead (an A
   record like step 1), and add it to `server_name` in the nginx file and to certbot (`-d`).

## Step 7. Keep it safe

```bash
crontab -e
```

and add (nightly database backup at 2 am, keeps 14):

```
0 2 * * * cd /opt/planahead/deploy && ./backup.sh >> backups/backup.log 2>&1
```

Updating later: `cd /opt/planahead && git pull && cd deploy && docker compose up -d --build`.

## Step 8. Turn Render off (after a week of the new server working)

1. Keep `~/render-export/engine.db` (and a copy off the server) as the last Render backup.
2. Render dashboard > **daily-task-engine > Settings > Suspend**. Wait a few days.
3. Then **Delete Web Service**, and delete the `daily-engine-data` disk if Render lists it separately.
   Billing stops at deletion.
4. Delete `render.yaml` from the repository.

---

## Cutover checklist

- [ ] DNS A record for the new address points at the server
- [ ] `/opt/planahead` cloned, `.env` filled (passwords, email, the three port lines, `DEMO_LINKS=false`)
- [ ] `docker compose ps` all Up; `curl http://127.0.0.1:8090/api/health` ok
- [ ] nginx site added, `nginx -t` ok, certbot done, https address shows the sign-in screen
- [ ] Fresh start: signed up and logged in; a browser reminder arrives
- [ ] Or, moving data: nobody signed up first, `engine.db` and `vapid.json` copied, `import.sh` finished, old account logs in
- [ ] People told the new address; `SERVER_URL` updated and phone apps rebuilt
- [ ] Nightly backup in crontab
- [ ] A week later: Render suspended, then deleted; `render.yaml` removed
