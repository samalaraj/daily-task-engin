# PlanAhead changes

Each Android build is named `PlanAhead-android-v<version>-build<number>.apk`. The version and build
number are also shown in the app: at the bottom of the log-in screen, and under **Settings**.
The browser version shows its version and the date and time it was built, in the same places.

## 0.3.0 (12 December 2026): log in with your mobile number, works offline

- **The version is shown on the log-in screen** too (it was only under Settings), so you can check
  which version a phone or browser is running before logging in.
- **Log in with your mobile number and a PIN**, the same way as SamalaCare. The first time, type your
  number and PlanAhead shows a 6-digit code on screen (there is no SMS yet); type it with your name and
  make a 4 to 6 digit PIN. After that, on any phone or computer: mobile number, then PIN.
- **Forgot your PIN?** Get a new code from the PIN screen, then make a new PIN. Five wrong PINs lock it
  for 15 minutes. You can also change your PIN under **Settings**.
- Email and password are gone from the log-in screen. Email will come back later as a second way in;
  the server already takes `kind: "mobile" | "email"` on every log-in step.
- Server: three new tables (`server/db/003_mobile_login.sql`, applied by itself on start) and one
  setting, `SHOW_SIGNIN_CODES` (default `true`; turn off only once SMS is connected).

### Works offline (PowerSync)

- **Works with no internet** on Android, iPhone and in the browser. Each device keeps a copy of your
  own tasks, plans, contacts and history. Adding tasks, placing them into days, marking outcomes and
  closing a day all work offline; changes go up when the connection is back, and changes from your
  other devices (or the evening sweep) come down by themselves.
- The header shows **Synced**, **Syncing** or **Offline · N changes waiting to sync**. Tap it to try now.
- The app opens offline after your first visit (browser) or install (phones). The phone copy is encrypted.
- Server: a PowerSync service in the Docker setup (one new setting, `POWERSYNC_DB_PASSWORD`), sync
  tokens and a checked upload endpoint in the API. Changes that can't be saved are kept, not lost.
- Tested: 6 new on-device planning tests, an end-to-end sync test (two devices, offline and back,
  another person's data) against PostgreSQL + PowerSync + the API, and a browser run that adds a
  task offline, reopens the app offline, and sees it reach the server on reconnect.

## 0.2.0 (11 December 2026): same architecture as SamalaCare

- **Android and iPhone apps.** An Expo (React Native) app, built by GitHub Actions: an APK on every
  change (checked by opening it on an Android emulator), a Play Store file once your signing key is
  added, and an iPhone simulator build check.
- **New browser app** (Next.js) with the same screens as the phone apps: Create, Plan, Today, Contacts
  and Settings. Still installable, with browser reminders.
- **New server.** A .NET middle layer and PostgreSQL in place of the single Node server and SQLite,
  deployed with Docker Compose and Caddy (https) like SamalaCare. The evening sweep, outcomes
  (no answer retries later the same day, follow-ups and meetings land on their date, daily items
  come back tomorrow) and closing a day work as before.
- **Reminders** go to phones (push), browsers (Web Push) and email, outside quiet hours.
- **Email** through your own mail account (SMTP), or Resend as before.
- **Safer accounts.** Passwords need 8 characters and are stored with PBKDF2; sign-in and
  verification tokens are stored only as hashes; a day can only be closed once.
- Tested: 8 scheduling engine tests, 9 API tests against PostgreSQL, and a browser run through
  sign-up, adding a task, marking it done and saving settings.
