# PlanAhead

Your day, planned the evening before. Capture tasks, meetings and follow-ups; PlanAhead time-blocks
them around your work hours, lunch and fixed calendar events, reminds you before each one, and rolls
whatever didn't get done into tomorrow at high priority. Works on **Android**, **iPhone** and in the
**browser**, with the same screens on all three.

PlanAhead is built the same way as SamalaCare, so both apps share one set of tools, one way to deploy
and one way to build the phone apps.

## How it's built

| Part | Folder | What it is |
|---|---|---|
| Shared screens and logic | `packages/core` | React Native screens used by both apps, the scheduling engine (`src/logic/engine.ts`) and its tests, and the API client |
| Phone app | `apps/mobile` | Expo (React Native) for Android and iPhone |
| Browser app | `apps/web` | Next.js, showing the same screens through react-native-web; installable, with browser reminders |
| Middle layer | `server/api` | .NET (ASP.NET Core): accounts, plans, the evening sweep, outcomes, reminders (phone push, Web Push, email) |
| Database | `server/db` | PostgreSQL tables (applied automatically on start) |
| Offline sync | `server/powersync`, `packages/core/src/data` | PowerSync keeps each person's own plans on their phone and in their browser, so the app works with no internet; changes go both ways when the connection is back |
| Deployment | `deploy` | Docker Compose with PostgreSQL, the API, PowerSync and Caddy (https), for Azure or your own server |
| Checks and builds | `.github/workflows` | Tests on every pull request, the Android APK (with an emulator launch check), the iPhone build check |

## Offline use and sync (PowerSync)

Every signed-in phone and browser keeps its own copy of that person's tasks, plans, contacts and
history (SQLite: encrypted op-sqlite on phones, wa-sqlite in the browser). Creating tasks, placing
them into days, marking outcomes (including same-day retries and follow-ups) and closing a day all
work with no internet, using the same scheduling engine as the server. The header shows
"Synced", "Syncing" or "Offline · N changes waiting to sync"; tap it to try again now.

How it fits together:

- **PostgreSQL** streams its changes (logical replication, publication `powersync`, made by
  `server/db/002_sync.sql`) to the **PowerSync service** (`server/powersync`), which sends each
  person only their own rows (`sync-config.yaml`).
- The **API** signs a short sync token for a signed-in device (`POST /api/auth/token`, key
  published at `/.well-known/jwks.json`) and saves changes made on devices
  (`POST /api/sync/upload`, `server/api/Sync/UploadHandler.cs`), checking each is the person's own.
  A change that can't be saved is kept in `upload_rejected` rather than lost.
- On the device, `OfflineApi` answers the screens from the local copy (`data/local.ts`) once the
  first sync has finished; sign-in, settings and reminders still need the server.
- A day's plan has the same id everywhere (`<user id>:<date>`), so two devices that start the same
  day offline end up with one plan, not two. Edits to the same row on two devices: the last one
  to reach the server wins.

## Talk and the Light AI (voice)

The 🎙️ button on every screen opens **Talk**: say (or type) tasks, meetings, follow-ups, contacts,
"I finished …" or "What's on tomorrow?". PlanAhead shows what it heard, you check and fix it, then it
saves through the same API as the screens (`source: "voice"`). On a screen with a form (Contacts, Create) the same button instead listens to one sentence and fills the whole form (`useVoiceTarget` in `AppContext`, `contactFromSpeech` / `itemFromSpeech` in `logic/voice.ts`).

- Speech to text: Web Speech API in the browser (`apps/web/src/webSpeech.ts`),
  expo-speech-recognition and expo-speech on phones (`apps/mobile/src/phoneVoice.ts`).
- Understanding happens on the device, as in SamalaCare. `packages/core/src/logic/interpret.ts` asks
  the **Light AI** (Gemma 3 1B: MediaPipe on WebGPU in the browser, `apps/web/src/webAi.ts`;
  LiteRT-LM on phones, `apps/mobile/modules/planahead-ai`) when it is downloaded, and checks its answer
  against the built-in reader (`logic/voice.ts`). If the AI is slow, unsure or disagrees on a time,
  date, phone number or email that was clearly said, the reader's answer is used.
- The model files are served by Caddy from `deploy/models` at `/models/` (see Part 8b of the
  deployment guide). No API key is needed.
- Tests: `npm test` (reader and AI routing) and `node apps/web/tests/talk.e2e.mjs` after
  `npm run web:build` (Talk, contacts by voice and the field mics in a real browser, with faked speech).

## Guides

- [Deployment guide](docs/DEPLOYMENT_GUIDE.md): the server, the Android app and the iPhone app.
- [Changes](CHANGELOG.md)
- Demo data (5 people with tasks, meetings, follow-ups and contacts): `deploy/seed/seed-demo.mjs`, see Part 10 of the deployment guide.

## For developers

```bash
npm install
npm test                  # scheduling engine tests
npm run typecheck
npm run web:dev           # browser app on http://localhost:3000 (set NEXT_PUBLIC_SERVER_URL to the API)
cd apps/mobile && npx expo run:android
cd deploy && cp .env.example .env && docker compose up -d   # the whole server
```

API tests against a running API and PostgreSQL (the API needs `App__DemoLinks=true`):

```bash
dotnet run --project server/api     # with ConnectionStrings__Main set
API_URL=http://localhost:5080 node --test server/tests/api.test.mjs
```

Sync tests (devices online and offline, two devices, other people's rows) also need the PowerSync
service running; the "Offline sync" job in `.github/workflows/ci.yml` shows the exact commands:

```bash
API_URL=http://localhost:5080 npm run test:sync
```

## API (JSON over HTTPS, `Authorization: Bearer <session token>`)

| Route | What it does |
|---|---|
| `POST /api/auth/lookup` | is there an account for this mobile number, and does it have a PIN? |
| `POST /api/auth/code`, `POST /api/auth/code/verify` | a one-time 6-digit code (shown on screen while `App__ShowCodes` is on, until SMS is connected); verifying it signs in, and makes the account the first time |
| `POST /api/auth/pin`, `POST /api/me/pin` | log in with mobile number + PIN; make or change the PIN (5 wrong tries lock it for 15 minutes) |
| `POST /api/auth/signup`, `GET /api/auth/verify`, `POST /api/auth/resend` | the earlier email + password accounts (no longer shown in the app; kept for the move from Render) |
| `POST /api/auth/login`, `POST /api/auth/signout` | one session per device |
| `GET/PATCH /api/me` | work hours, lunch, "plan tomorrow at", reminders, quiet hours, business card |
| `POST /api/me/devices` | register a phone (Expo) or browser (Web Push) for reminders |
| `GET/POST /api/inbox`, `PATCH/DELETE /api/inbox/{id}` | the backlog; an item with a date goes straight into that day; `contact_id` links it to a contact |
| `GET /api/plans/{date}`, `POST /api/plans/{date}/sweep` | a day's plan; place the backlog into it |
| `POST /api/plans/{date}/slots`, `POST /api/plans/{date}/close` | add a block; close the day (unfinished work rolls over) |
| `PATCH/DELETE /api/slots/{id}`, `POST /api/slots/{id}/outcome` | edit a block; done / not done / no answer / follow up / meeting set |
| `GET/POST /api/contacts`, `PATCH/DELETE /api/contacts/{id}`, `GET /api/contacts/{id}/followups` | people met at events, with linked follow-ups |
| `POST /api/auth/token`, `GET /.well-known/jwks.json` | a short token for the sync service, and the key it is checked with |
| `POST /api/sync/upload` | changes made on a device (often while offline), saved after checking they are the person's own |
| `POST /api/calendar-events` | a fixed block from a calendar |
| `GET /api/history`, `GET /api/search?q=` | done-rate per day; search everything |

## The original version

The first version (a single Node server with SQLite in `src/`, and one HTML page in `web/`) is still in
the repository and still runs with `npm start`, so the current Render site keeps working until the new
server is deployed. Its icons and install manifest are reused by the browser app. Moving existing
accounts and data from the old SQLite file to PostgreSQL is a separate step, not done yet.
