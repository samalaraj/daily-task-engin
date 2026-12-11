# PlanAhead changes

Each Android build is named `PlanAhead-android-v<version>-build<number>.apk`. The version and build
number are shown in the app under **Settings**. The browser version shows the date and time it was built.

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
