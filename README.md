# Daily Task Engine — Phase 0

The shared backend behind: your personal daily planner, your team's version
later, a freemium public version if you go that way, and (down the line)
the "Today" / "Evening plan" screens in the Rythu OS farmer app.

Zero external dependencies — runs on plain Node 22 (`http` + built-in
`node:sqlite`). No `npm install` needed, which matters in sandboxes without
network access, and means there's nothing to break on upgrade before we
choose a production stack.

## Run it

```
node src/server.js
```

Starts on `http://localhost:4100`, SQLite file at `data/engine.db`.

## Talk (voice assistant)

The 🎙️ button on every screen opens **Talk**, which works the same way as
SamalaCare's: tap and talk (or type), see "What I heard", fix or remove
anything, then save. Replies are read aloud (you can switch that off).

- "Call the bank tomorrow at 10 and meeting with Ravi on Friday from 3 to 4 pm"
  adds two items (`POST /inbox`, `source: voice`) with their dates and times.
- "I finished the gym" or "mark call the bank as done" marks today's slot done
  (`POST /slots/:id/outcome`).
- "What's on tomorrow?" or "What's next?" reads the plan back.

It works in the installed app on Android and iPhone and in the browser.
Speech-to-text and read-aloud use the phone's or browser's own speech
services. The words are understood on the device by the built-in reader in
`web/voice-reader.js`, with no AI service and no extra network calls. Where a
browser has no speech recognition (Firefox, some iPhone home-screen apps),
Talk opens with a text box, and the keyboard's 🎤 dictation works there.

```
npm test                                    # voice reader tests
node src/server.js & node test/voice-e2e.js # Talk flow in a headless browser
```

## Model

- **organizations** — a tenant. You personally, your team, a future
  freemium customer, or one Rythu OS village cluster are all just rows here.
- **users** — belong to an org; carry their own work hours (so a flexible
  freelancer and a 9-to-6 team member each get correctly time-blocked days).
- **inbox_items** — the backlog: tasks/meetings/follow-ups not yet placed
  into a day. `planned_for` is NULL while unscheduled, and set to a date
  once consumed into that day's plan (so re-generating the same evening's
  plan is safe, and the backlog view never shows items twice).
- **calendar_events** — fixed, immovable blocks (synced from Google/Outlook/
  Apple later). The planner schedules *around* these; they're never
  editable or rolled over, since the calendar is their source of truth.
- **plans / plan_slots** — one plan per user per date; each slot is either
  tied to an inbox item (`inbox_item_id` set) or a fixed calendar event
  (`inbox_item_id` NULL).
- **day_history** — planned/done/not-done counts per day, for the trend
  view.

## API (v0, JSON over HTTP)

| Route | What it does |
|---|---|
| `POST /orgs` | create a tenant |
| `POST /orgs/:orgId/users` | add a person, with their work hours |
| `POST /users/:userId/inbox` | capture a task/meeting/follow-up |
| `GET /users/:userId/inbox` | current backlog (unscheduled) |
| `POST /users/:userId/calendar-events` | add a fixed block for a date |
| `POST /users/:userId/plans/generate` | **the 8pm run** — time-slots the backlog around fixed events |
| `GET /users/:userId/plans/:date` | fetch a day's plan |
| `PATCH /slots/:id` | mark a slot done / not_done |
| `POST /users/:userId/plans/:date/close` | close the day: tallies done/not-done, rolls the rest back into the backlog at bumped priority |
| `GET /users/:userId/history` | last 30 days' done-rate |

## Why this shape

The scheduling + rollover logic lives in `src/engine.js` as plain functions
with no I/O — so the *exact same* functions can sit under a voice-driven
front-end later (Rythu OS's evening-plan call, per
`Bharatham-Rythu-4-BRD-and-Product-Specification-v1.md` F-08) without
rewriting the core. The HTTP layer in `src/server.js` is deliberately thin
and replaceable.

## What's deliberately NOT here yet

- **Auth** — every call trusts the org/user IDs in the URL. Fine for local
  testing; a real multi-tenant or freemium rollout needs real
  authentication before this touches the internet.
- **Two-way calendar sync** — `calendar-events` is written-to only; the
  actual Google/Outlook/Apple sync connector is a separate, later piece.
- **Push notifications / the 8pm trigger itself** — this engine does the
  *scheduling*, not the clock. A scheduler (cron, or the Claude scheduled-
  task mechanism) needs to call `/plans/generate` at the right time.
- **Production database** — SQLite is for Phase 0 only; Postgres is the
  natural next step (and lines up with the Postgres choice already made in
  `Review/Software-Architecture-Single-Window-v1.md` for the rest of the
  Samala stack).
