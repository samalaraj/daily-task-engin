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
| Deployment | `deploy` | Docker Compose with PostgreSQL, the API and Caddy (https), for Azure or your own server |
| Checks and builds | `.github/workflows` | Tests on every pull request, the Android APK (with an emulator launch check), the iPhone build check |

Offline sync (PowerSync) is being added in its own piece of work on top of this layout.

## Talk (Voice AI)

The 🎙️ button on every screen opens **Talk**, built the same way as SamalaCare's: tap and talk (or
type), see "What I heard", fix or remove anything, then save. Answers are read aloud.

- "Call the bank tomorrow at 10 and meeting with Ravi on Friday from 3 to 4 pm" adds two items
  (task and meeting) with their days and times. "It's urgent", "low priority" and "every day" are understood.
- "I finished the gym" or "mark call the bank as done" marks that item in today's plan done.
- "What's on tomorrow?" or "What's next?" reads the plan back.

What you say is understood on the device: by the small AI (Google's Gemma 3 1B, downloaded once in
**Settings > Talk**) where the phone or browser can run it, otherwise by the built-in reader. The AI's
answer is only used when it agrees with the reader on the days and times you clearly said. Speech to
text uses the phone's own speech service (`expo-speech-recognition`) or the browser's (Web Speech API).

| Piece | Where |
|---|---|
| Built-in reader, AI prompt and checks | `packages/core/src/logic/voice.ts`, `logic/interpret.ts` (tests in `packages/core/test/voice.test.ts`) |
| Talk screen, Settings card | `packages/core/src/screens/Talk.tsx`, `screens/Settings.tsx` |
| Phone speech and AI | `apps/mobile/src/phoneVoice.ts`, native module `apps/mobile/modules/planahead-ai` (LiteRT-LM, Android and iPhone) |
| Browser speech and AI | `apps/web/src/webSpeech.ts`, `apps/web/src/webAi.ts` (MediaPipe on WebGPU) |
| Model files | `deploy/models/`, served at `/models/` (see the deployment guide, Part 8b) |

`node apps/web/tests/talk.e2e.mjs` runs Talk in a headless browser against the built web app.

## Guides

- [Deployment guide](docs/DEPLOYMENT_GUIDE.md): the server, the Android app and the iPhone app.
- [Changes](CHANGELOG.md)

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

## API (JSON over HTTPS, `Authorization: Bearer <session token>`)

| Route | What it does |
|---|---|
| `POST /api/auth/signup`, `GET /api/auth/verify`, `POST /api/auth/resend` | email + password accounts with a verification link |
| `POST /api/auth/login`, `POST /api/auth/signout` | one session per device |
| `GET/PATCH /api/me` | work hours, lunch, "plan tomorrow at", reminders, quiet hours, business card |
| `POST /api/me/devices` | register a phone (Expo) or browser (Web Push) for reminders |
| `GET/POST /api/inbox`, `PATCH/DELETE /api/inbox/{id}` | the backlog; an item with a date goes straight into that day |
| `GET /api/plans/{date}`, `POST /api/plans/{date}/sweep` | a day's plan; place the backlog into it |
| `POST /api/plans/{date}/slots`, `POST /api/plans/{date}/close` | add a block; close the day (unfinished work rolls over) |
| `PATCH/DELETE /api/slots/{id}`, `POST /api/slots/{id}/outcome` | edit a block; done / not done / no answer / follow up / meeting set |
| `GET/POST /api/contacts`, `PATCH/DELETE /api/contacts/{id}`, `GET /api/contacts/{id}/followups` | people met at events, with linked follow-ups |
| `POST /api/calendar-events` | a fixed block from a calendar |
| `GET /api/history`, `GET /api/search?q=` | done-rate per day; search everything |

## The original version

The first version (a single Node server with SQLite in `src/`, and one HTML page in `web/`) is still in
the repository and still runs with `npm start`, so the current Render site keeps working until the new
server is deployed. Its icons and install manifest are reused by the browser app. Moving existing
accounts and data from the old SQLite file to PostgreSQL is a separate step, not done yet.
