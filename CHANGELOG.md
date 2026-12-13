# PlanAhead changes

Each Android build is named `PlanAhead-android-v<version>-build<number>.apk`. The version and build
number are also shown in the app: at the bottom of the log-in screen, and under **Settings**.
The browser version shows its version and the date and time it was built, in the same places.

## 0.5.1 (13 December 2026): one sentence fills the whole form

- **The 🎙️ button does what the screen is for.** On **Contacts** it makes a new contact: say "Ravi Kumar
  from Infosys, 98765 43210, ravi at infosys dot com, met at AgriTech Expo" and the name, phone,
  company, email and notes are all filled in at once. Check, then Save. Commas aren't needed.
  On **Create** it fills the Task, Meeting, Follow-up or Contact form that is showing (the day, the
  time, the priority and who it's with). On other screens it opens Talk, as before.
- Add "and call her tomorrow at 11" when saying a contact, and the call is saved with the contact.
- **No more 🎤 next to every box.** One button, one sentence.
- **Talk is simpler.** No Edit step: it shows what it heard as a plain summary with **Save**,
  **Say it again** and **Fix by typing**.

## 0.5.0 (12 December 2026): Talk and the Light AI

You can now add everything by voice, on Android, iPhone and in the browser.

### Talk (the 🎙️ button, bottom right, on every screen)

- **Tap and talk, or type.** Say one thing or several at once, for example "Call the bank tomorrow at
  10 and meeting with Ravi on Friday from 3 to 4 pm". PlanAhead shows **What I heard**, you fix or
  remove anything, and then save. Nothing is saved before you check it.
- **Tasks, meetings and follow-ups**, with the day, the time (or a from–to time), "urgent" or "low
  priority", and "every day".
- **Contacts by voice**: "Add contact Ravi Kumar from Infosys, phone 98765 43210, email ravi at infosys
  dot com, met at AgriTech Expo". Numbers can be said digit by digit ("nine eight seven…", "double
  four"). Add "and call him tomorrow at 11" and the call is saved too, linked to Ravi.
- **Mark things done**: "I finished the gym".
- **Ask**: "What's on tomorrow?", "What's next?". The answer is read aloud (you can turn reading aloud
  off on the Talk screen or in Settings).
- A task that names one of your contacts ("Call Ravi Kumar") is linked to that contact.

### The Light AI (the same as SamalaCare)

- A small AI model (Gemma 3 1B) that runs **on your phone or computer**, so what you say never leaves
  the device. Download it once in **Settings → Talk**. It needs a phone with about 6 GB of memory, or
  Chrome or Edge on a computer.
- If the Light AI is not downloaded, is slow, or is unsure, Talk uses PlanAhead's built-in reader
  instead, so Talk always works.

### A 🎤 on every input box (replaced in 0.5.1 by one button that fills the whole form)

## 0.4.0 (12 December 2026): everything from the first version is back

When PlanAhead moved to the new setup (0.2.0 and 0.3.0), several things from the first version were left
out of the screens. They are all back, on Android, iPhone and in the browser.

### Contacts

- **Contact is back on the Create tab**, next to Task, Meeting and Follow-up: name, phone, company,
  email and notes, each with a 🎤 to speak instead of typing.
- **Scan a business card** (browser): take a photo and PlanAhead fills in the name, company, phone and
  email by itself. The photo is kept with the contact, even if the reading fails.
- **Phone numbers with a country code** (🇮🇳 +91 by default, or pick another), tidied to "98765 43210".
- **After saving a contact, schedule a follow-up**: tomorrow, in 3 days, next week, or a date and time
  you pick. You can skip it.
- **On the Contacts tab**: edit a contact, call, WhatsApp, email, follow up, **Save to phone** (opens
  the phone's own Add Contact screen, so Google/iCloud sync takes it to WhatsApp), **Export all** to
  Google or iCloud Contacts, the card photo, and everything linked to that person (past and planned).
- **Link a task, meeting or follow-up to a contact** when you create it ("Who is it with?"). The
  contact's name and a tap-to-call number then show on the Plan and Today screens, and the link stays
  through "no answer", a new follow-up date, and closing the day.

### Create, Plan and Today

- **Find anything**: search tasks, meetings, follow-ups and contacts, past or future, on the Create tab.
- **From and To times** when creating (the length is worked out for you); a time that has already
  passed today is refused. The "View in Plan" button on the confirmation takes you to that day.
- **The waiting list** (not yet on a day) can be edited (text, date, time) again, shows how long each
  item has waited (aging after 3 days, overdue after 7, stale after 14), notes, "repeats daily",
  "rolled over" and the contact; sorted oldest first.
- **Close out day** is back on the Today tab. The outcome note is now above the outcome buttons, so
  you type first and then pick.
- Plan and Today show "high", "low", "daily" and "rolled over once / 2×" again; History shows a bar
  for each of the last 60 days. Deleting anything asks first.

### Settings

- **My digital card QR code** is back: people scan it and you're saved into their Contacts. Your phone
  (with country code) is on the card.
- **Notification sound** (chime, bell, silent), **send a test notification**, reminder time as
  5 / 15 / 30 minutes, and 12-hour times (e.g. 6:30 PM) under each time box.
- **Install PlanAhead** (browser): an Install button on Android, and the steps for iPhone.

### Server

- A follow-up's contact is kept when it gets "no answer" (the retry later today keeps it), a new
  follow-up date, a meeting, or rolls over when the day is closed. The phone copy does the same offline.
- A waiting item can be linked to a contact, or unlinked, later (`contact_id` on `PATCH /api/inbox/{id}`).
- **Demo data**: `deploy/seed/seed-demo.mjs` adds 5 people (mobile 90011 00001 to 90011 00005, PIN
  1234), each with 5 contacts, 5 tasks, 5 meetings and 5 follow-ups, through the API. See the
  deployment guide.

### Not yet on the phone apps

Speaking instead of typing, scanning a card, Save to phone and Export all work in the browser (on
phones too, at planahead.revalerp.com). The Android and iPhone apps need extra phone parts for these,
which will come in a later version; everything else is the same on all three.

### Tested

- 20 shared tests (6 new: phone numbers, contact cards, card reading, waiting-list age, the QR code, and
  a contact kept through no answer, a new date and closing the day, offline).
- All 11 server tests (1 new: a contact kept through no answer, a new date and closing the day) and the sync tests (two devices, offline and back), against the full Docker setup.
- The demo data loaded for 5 people, then a browser run through every tab: a contact from Create with a
  follow-up on a picked date, a follow-up linked to a contact, search, the waiting list, editing and
  exporting contacts, History, the QR code (read back by a QR reader), an outcome, and closing the day.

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

## 0.2.0: Talk (Voice AI)

- **Talk**, the same as SamalaCare's: the 🎙️ button on every screen. Say (or type) what you want to plan,
  check "What I heard", fix anything, and save. It adds tasks, meetings and follow-ups with their days,
  times, priority and repeats, marks today's items done ("I finished the gym"), and answers "What's on
  tomorrow?" and "What's next?" out loud.
- **Small AI on the device** (Gemma 3 1B), downloaded once in **Settings > Talk**: on Android phones and
  iPhones with about 6 GB of memory, and in Chrome or Edge on a computer. Otherwise, or if the AI is slow
  or unsure, the built-in reader is used. Nothing you say is sent to an AI service.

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
