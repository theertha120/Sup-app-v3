# Tests

Run from `sup-app/`:

```powershell
npm test                                   # whole suite (~10s)
node --experimental-strip-types --no-warnings --test tests/imu-session.test.mjs   # one file
npm run hooks:install                      # once per clone: run npm test before every git push
```

Requires Node 22.6+ (uses Node's built-in `node:test` runner and TypeScript type
stripping). No extra npm dependencies, no device, no network, no real Supabase.
The test command discovers both `.test.mjs` and `.test.cjs` files recursively,
so the Posture Stories and Exercise Log suites run together. Run the tests on
the final combined code before pushing or merging. The hook blocks a failing
local push but does not replace manual device checks or enforce remote merges.

To run just Exercise Log:

```sh
node --experimental-strip-types --no-warnings --test tests/exercise-log.test.cjs tests/exercise-ui.test.mjs
```

## What's covered

| File | Protects |
|---|---|
| `imu-session.test.mjs` | Session lifecycle in `IMUContext`: start on first joint packet, backgrounding only snapshots, disconnect gap excluded from duration, reconnect prompt, deliberate end + 5s daily rebuild, post-end packet suppression, SHS/CPL ticking, grace periods, s'train intervention |
| `calibration.test.mjs` | s'it 4-step calibration (sit tall, lean forward, lean right, lean left): neutral capture, kit-orientation detection (worn either way), low-confidence redo, no-data steps, persistence + reload, reset, s'train pop-up answers |
| `auth.test.mjs` | `AuthContext` (startup, auth events, streak re-check, login/sign-up/OTP, logout, delete account), profile creation after email verification, startup routing in `app/index.tsx`, `profileService` reads/updates/validation |
| `daily-summaries.test.mjs` | `generate-daily-summaries` Edge Function: cron secret, midnight SGT gate (clock-based, early-fire tolerant), SGT dating, 7-day prompt ending yesterday with s'it / s'troll / s'quat daily rows (modes not used, costliest habit by mode, s'troll- or s'quat-only users, failed reads), idempotent re-runs, Claude retries, >1000-user paging, 200-user hand-off |
| `ble-service.test.mjs` | `BLEService`: service-UUID-only scan, one connect in flight, no auto-reconnect, de-duped drops, user-confirmed reconnect + backoff, manual disconnect never prompts |
| `session-live.test.mjs` | Live "s'ession in progress" status — Android foreground service notification and iOS Live Activity, same text (time, posture dot and label, XP so far, disconnect warning): sent on session start, fed by every packet so it updates immediately and in the background, bursts inside 250 ms merged into the newest text, no re-send when unchanged, nothing after the session ends, native failures reported; iOS also gets the session start for its timer; web sends nothing. The JS wrapper keeps v2's Android call and does nothing without the native module; the Android service starts with a placeholder (not "s'up is tracking your posture"), stops at session end, and re-posts its notification when swiped away (source check); Apple module / Info.plist / widget target wiring and a matching attributes type; the old separate "Live s'ession" channel is deleted |
| `xp.test.mjs` | XP, which replaced the s'up s'core (`docs/xp.md`): level curve and "Level 3 - 21/500", once-a-day check-in/exercise XP, 5 XP per 10 min with the 150 cap shared by s'it/s'quat/s'tep, goal XP, totals; saving to `posture_daily.xp`/`profiles.xp_total` (XP columns only on existing rows, zeroed rows for check-in/workout-only days, no empty rows, insert-conflict retry, Sentry on failure, one sync at a time); login backfill/repair; completed daily goals by difficulty on their goal_date (one-day sync, goal-only days, sign-in backfill); session end, check-in, workout, goal-completion and sign-in triggers. Leaderboard, Stats, Daily summary and posture-sync tests check the XP versions of their numbers |
| `scoring.test.mjs` | Retired s'up s'core: `sup_score` worked examples from `docs/score-methodology.md`, classification bands, calibration = orientation only, SHS/CPL constants, packet parsing |
| `posture-sync.test.mjs` | `posture_sessions` / `posture_daily` writes, daily rebuild aggregation, stale-session recovery, local-day streaks |
| `stats-pages.test.mjs` | Stats week/month/year bucketing (incl. wk 5 only when the month has a 29th) |
| `reminder-engine.test.mjs` | Active hours, cooldowns, daily caps, re-engagement, encouragement spacing, no-repeat content |
| `lib-helpers.test.mjs` | Date keys, formatting, QR/s'pot name parsing, session highlights/comparison, onboarding archetype, caches |
| `architecture-guards.test.mjs` | CLAUDE.md "never reintroduce" rules: no client-side Anthropic calls, no secret `EXPO_PUBLIC_*` vars, no BLE name-prefix filter, provider order, BLE background mode |
| `exercise-log.test.cjs` | Manual workout validation, repeat copies, account-scoped storage queries, pagination and failures |
| `exercise-ui.test.mjs` | Form and history callbacks, custom exercises, per-set values, retry/double-save protection, edit/delete/repeat, account switching, date selection, weekly swipes and fourth-tab navigation; loading at login (shared in-flight request, forced refresh, one account at a time, no stale cross-account rows, instant cached render, pull-only spinner, saves update the cache, sign-in/out) |
| `posture-checkin.test.mjs` | "Quick check" posture notification: saving to `posture_checkins` (signed-out/errors), immediate send while the app runs (nothing queued with the OS, one in the tray, permission, clearing old queued ones), the 10-minute in-app timer (sign-in/out, stops when closed, no burst after a pause), tap routing and de-duplication, not touching reminder stats, launch from the tray, check-in screen (disabled until answered, save, retry, Not now), stick figures, reading check-ins back (paging, errors) and the exercise-log day card. `exercise-ui.test.mjs` also covers check-ins on the Exercise page (grouping by local date, calendar dots/counts, day filter, load failure, account switch) |
| `daily-goals.test.mjs` | Goal bank (50 per difficulty per section, no duplicates, every rule evaluable, sections use the right data, one section each for s'it / s'troll / s'quat, no "desk mode" wording; s'it is half time goals and half s'it posture goals; hardware posture is half check-ins and half posture across every mode), all-mode posture rules (s'it posture time + s'troll walking time by state, transition left out; s'quat only counts as a mode used), s'troll rules (walking time not standing still, sessions, parts of the day, walking posture shares) and s'quat rules from `squat_sessions` (squats, sessions, parts of the day by session start, back-form shares), s'quat sessions read by local start day, running ones included (failed reads reported), s'troll-only and s'quat-only users count as hardware, stable daily offers filtered to what the user's reminder settings can deliver, auto-completion rules for check-ins / posture quality / desk mode / exercise, running sessions counted (except "finish a s'it session"), "under X%" and "X% or more upright" goals judged per session in every mode, account- and day-scoped queries, completions never overwritten, history paging |
| `profile-overview.test.mjs` | Profile tab tiles: XP this week (last 7 days incl. today, across a month boundary), active days (any XP) and s'ession days this month, tracked time this month, days so far; future rows and bad numbers ignored; the profile popup for other users: a stored streak counts only if they opened the app today or yesterday, the summary query reads only that user's profile and the dates the tiles need, the phone-saved avatar wins for yourself, and failed or missing reads throw instead of showing zeros |
| `daily-goals-achievable.test.mjs` | Every one of the 1,050 goals can be completed, for every reminder frequency / active-hours setup it can be offered to, using data the app can really produce (check-ins within cap, cooldown and presets; workouts that pass the Exercise form; non-overlapping sessions with the real s'core formula), and impossible goals are never offered |
| older files | check-email, leaderboard, posture stabiliser, press feedback, saved devices, Sentry logging, Desk session stats, tutorial skip |

Tests marked `# TODO` in the output are **known bugs** written as tests. They
run but don't fail the suite; remove the `todo` option once the bug is fixed.

## How the tests load app code

`helpers/harness.mjs` transpiles the real `.ts/.tsx` source and runs it with
every native or network import replaced by an explicit fake (`loadTs`). An
import that isn't mocked throws `Unmocked import "…"`, so if you add a new
dependency to a tested module, add a fake for it in that test. Other helpers:
`fakeClock` (controls `Date` and timers), `fakeSupabase` (records every query),
`fakeAsyncStorage`, `miniReact` (runs hook-based providers without React
Native), `imuPacket` (builds a real 20-byte s'pot packet), and
`extractDeclarations` (pulls pure helpers out of a screen file).

These are logic tests. They don't render UI or talk to real hardware, so BLE
behaviour on a phone still needs a device check: see
[`docs/device-test-checklist.md`](../docs/device-test-checklist.md).

See [the Exercise Log test record](../docs/exercise-log-test-results.md) and [the posture check-in test record](../docs/posture-checkin-test-results.md) for automated results and outstanding device/database checks.

To run just the posture check-in notification:

```sh
node --experimental-strip-types --no-warnings --test tests/posture-checkin.test.mjs
```
