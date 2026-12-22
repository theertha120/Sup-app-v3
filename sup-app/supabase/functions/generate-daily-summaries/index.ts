import { createClient } from "npm:@supabase/supabase-js@2";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
);

const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY")!;
const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";

// ─── Types ────────────────────────────────────────────────────────────────────

interface StateTotals {
  upright?: number;
  slouched?: number;
  severe?: number;
  forward_lean?: number;
  tilted_left?: number;
  tilted_right?: number;
}

interface PostureRow {
  date: string;
  state_totals: StateTotals;
  // [s'up s'core — RETIRED] sup_score: number;
  xp: number; // XP earned that day (docs/xp.md)
  total_desk_ms: number;
}

/** stroll_daily: one row per local day of s'troll (walk mode). state_totals is walking time per state. */
interface StrollRow {
  date: string;
  state_totals: StateTotals;
  walking_ms: number;
  standing_ms: number;
  session_count: number;
}

/** squat_daily: one row per local day of s'quat. form_counts is squats per back form, not time. */
interface SquatRow {
  date: string;
  session_count: number;
  squat_count: number;
  form_counts: StateTotals & { transition?: number };
}

interface UserProfile {
  id: string;
  daily_run: string | null;                 // "HH:00" in the user's LOCAL time, e.g. "08:00"
  timezone_offset_minutes: number | null;   // minutes east of UTC, saved by the app (SGT = 480)
}

/** One user to summarise, with the local calendar date the summary is for. */
interface Job {
  userId: string;
  today: string; // YYYY-MM-DD in the user's timezone
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

// Users with no saved offset yet (profiles created before it was recorded)
// fall back to Singapore time, which is what this job always used before.
const DEFAULT_OFFSET_MINUTES = 480;

/** The user's local hour (0–23) and date (YYYY-MM-DD) at `now`. */
function localNow(now: Date, offsetMinutes: number | null): { hour: number; date: string } {
  const local = new Date(now.getTime() + (offsetMinutes ?? DEFAULT_OFFSET_MINUTES) * 60_000);
  // UTC getters on the shifted instant read off the user's wall-clock time.
  return { hour: local.getUTCHours(), date: local.toISOString().slice(0, 10) };
}

/** Current date in SGT (UTC+8) as YYYY-MM-DD. Restored after merge 20328b4 dropped it. */
function todayInSGT(now: Date = new Date()): string {
  return localNow(now, DEFAULT_OFFSET_MINUTES).date;
}

/** Parse "HH:00" → hour number, returns null if malformed */
function parseHour(dailyRun: string | null | undefined): number | null {
  if (!dailyRun) return null;
  const match = dailyRun.match(/^(\d{1,2}):00$/);
  if (!match) return null;
  const h = parseInt(match[1], 10);
  return h >= 0 && h <= 23 ? h : null;
}

// ─── Prompt ───────────────────────────────────────────────────────────────────

const STATE_LABEL: Record<keyof StateTotals, string> = {
  upright:      "good alignment",
  forward_lean: "forward lean",
  slouched:     "slouched",
  severe:       "severe slouch",
  tilted_left:  "tilting left",
  tilted_right: "tilting right",
};

// Mirrors CPL_WEIGHTS in src/contexts/IMUContext.tsx — ranks which habit cost the most.
const STATE_COST: Partial<Record<keyof StateTotals, number>> = {
  forward_lean: 0.6, slouched: 1.0, severe: 1.5, tilted_left: 0.7, tilted_right: 0.7,
};

const mins = (ms?: number) => Math.round((ms ?? 0) / 60000);
const pct = (part: number, total: number) => (total > 0 ? Math.round((part / total) * 100) : 0);

// s'quat forms can also be "transition" (no single clear posture during the squat).
const FORM_LABEL: Record<keyof SquatRow["form_counts"], string> = {
  ...STATE_LABEL,
  transition: "between positions",
};

const STATE_KEYS = Object.keys(STATE_LABEL) as (keyof StateTotals)[];
const FORM_KEYS = Object.keys(FORM_LABEL) as (keyof SquatRow["form_counts"])[];

/** "good alignment 30 min (75%), slouched 10 min (25%)" — time per state as a share of `totalMs`. */
function timeBreakdown(t: StateTotals | null | undefined, totalMs: number): string {
  return STATE_KEYS
    .filter((k) => (t?.[k] ?? 0) > 0)
    .map((k) => `${STATE_LABEL[k]} ${mins(t?.[k])} min (${pct(t?.[k] ?? 0, totalMs)}%)`)
    .join(", ");
}

/** "good alignment 75%, slouched 25%" — biggest first, as a share of `total`. */
function shareList(t: Record<string, number | undefined>, keys: string[], labels: Record<string, string>, total: number): string {
  return keys
    .filter((k) => (t[k] ?? 0) > 0)
    .sort((a, b) => (t[b] ?? 0) - (t[a] ?? 0))
    .map((k) => `${labels[k]} ${pct(t[k] ?? 0, total)}%`)
    .join(", ");
}

function addTotals(into: Record<string, number>, t: Record<string, number | undefined> | null | undefined, keys: string[]) {
  for (const k of keys) into[k] = (into[k] ?? 0) + (t?.[k] ?? 0);
}

/** "good alignment went from 60% on 2026-11-08 to 75% on 2026-11-12", or null with under 2 days. */
function trend<R extends { date: string }>(rows: R[], share: (r: R) => number, what: string): string | null {
  if (rows.length < 2) return null;
  const first = rows[0], last = rows[rows.length - 1];
  return `${what} went from ${share(first)}% on ${first.date} to ${share(last)}% on ${last.date}`;
}

const weekdayOf = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });

function buildPrompt(rows: PostureRow[], today: string, strollRows: StrollRow[] = [], squatRows: SquatRow[] = []): string {
  const byDate = <R extends { date: string }>(list: R[]) => [...list].sort((a, b) => a.date.localeCompare(b.date));
  const days = byDate(rows);
  const strolls = byDate(strollRows);
  const squats = byDate(squatRows);
  const postureOn = new Map(days.map((r) => [r.date, r]));
  const strollOn = new Map(strolls.map((r) => [r.date, r]));
  const squatOn = new Map(squats.map((r) => [r.date, r]));
  const allDates = [...new Set([...postureOn.keys(), ...strollOn.keys(), ...squatOn.keys()])].sort();

  // Only tracked time / squats say anything about posture; days with just a
  // check-in or workout also have a posture_daily row (with XP) but 0 minutes.
  const sitDays = days.filter((r) => (r.total_desk_ms ?? 0) > 0);
  const walkDays = strolls.filter((r) => (r.walking_ms ?? 0) > 0);
  const squatDays = squats.filter((r) => (r.squat_count ?? 0) > 0);
  const trackedDates = new Set([...sitDays, ...walkDays, ...squatDays].map((r) => r.date));

  const dayLines = allDates
    .map((date) => {
      const parts: string[] = [];
      const p = postureOn.get(date);
      const w = strollOn.get(date);
      const q = squatOn.get(date);
      // The day's XP (all modes, check-ins, workouts and goals) lives on posture_daily;
      // a day without that row has no XP recorded, so it isn't shown as 0.
      if (p) parts.push(`${p.xp ?? 0} XP.`);
      const xpParts = parts.length;
      if ((p?.total_desk_ms ?? 0) > 0) {
        parts.push(`s'it: ${mins(p!.total_desk_ms)} min, ${timeBreakdown(p!.state_totals, p!.total_desk_ms) || "no posture breakdown"}.`);
      }
      if ((w?.walking_ms ?? 0) > 0) {
        const n = w!.session_count ?? 0;
        parts.push(`s'troll: ${n} ${n === 1 ? "walk" : "walks"}, ${mins(w!.walking_ms)} min walking, ${timeBreakdown(w!.state_totals, w!.walking_ms) || "no posture breakdown"}.`);
      }
      if ((q?.squat_count ?? 0) > 0) {
        const n = q!.session_count ?? 0;
        parts.push(`s'quat: ${q!.squat_count} squats in ${n} ${n === 1 ? "session" : "sessions"}, ${shareList(q!.form_counts ?? {}, FORM_KEYS, FORM_LABEL, q!.squat_count) || "no form breakdown"}.`);
      }
      if (parts.length === xpParts) parts.push("no tracking (check-ins, workouts or goals only).");
      return `- ${weekdayOf(date)} ${date}: ${parts.join(" ")}`;
    })
    .join("\n");

  // Week-level totals so the model doesn't have to sum across days itself
  const sitTotals: Record<string, number> = {};
  let sitMs = 0;
  for (const r of days) { sitMs += r.total_desk_ms ?? 0; addTotals(sitTotals, r.state_totals, STATE_KEYS); }
  const walkTotals: Record<string, number> = {};
  let walkMs = 0, walkCount = 0;
  for (const r of strolls) { walkMs += r.walking_ms ?? 0; walkCount += r.session_count ?? 0; addTotals(walkTotals, r.state_totals, STATE_KEYS); }
  const formTotals: Record<string, number> = {};
  let squatCount = 0, squatSessions = 0;
  for (const r of squats) { squatCount += r.squat_count ?? 0; squatSessions += r.session_count ?? 0; addTotals(formTotals, r.form_counts, FORM_KEYS); }

  // Which habit cost the most: sitting and walking time, weighted like CPL.
  // s'quat records squats, not time, so its most common fault is listed on its own.
  const drag = (Object.keys(STATE_COST) as (keyof StateTotals)[])
    .flatMap((k) => [
      { k, mode: "s'it", cost: (sitTotals[k] ?? 0) * (STATE_COST[k] ?? 0) },
      { k, mode: "s'troll", cost: (walkTotals[k] ?? 0) * (STATE_COST[k] ?? 0) },
    ])
    .filter((d) => d.cost > 0)
    .sort((a, b) => b.cost - a.cost)[0];
  const squatFault = FORM_KEYS
    .filter((k) => k !== "upright" && (formTotals[k] ?? 0) > 0)
    .sort((a, b) => (formTotals[b] ?? 0) - (formTotals[a] ?? 0))[0];

  // Trend: good-alignment share on the earliest vs most recent day of each mode
  // [s'up s'core — RETIRED] trend used to end with "; s'up s'core went from ${first.sup_score} to ${last.sup_score}"
  const sitTrend = trend(sitDays, (r) => pct(r.state_totals?.upright ?? 0, r.total_desk_ms ?? 0), "s'it good alignment");
  const walkTrend = trend(walkDays, (r) => pct(r.state_totals?.upright ?? 0, r.walking_ms ?? 0), "s'troll good alignment");
  const squatTrend = trend(squatDays, (r) => pct(r.form_counts?.upright ?? 0, r.squat_count ?? 0), "upright squats");
  const xpDays = days.filter((r) => trackedDates.has(r.date));
  const xpTrend = xpDays.length >= 2 ? `XP went from ${xpDays[0].xp ?? 0} to ${xpDays[xpDays.length - 1].xp ?? 0}` : null;
  const trends = [sitTrend, walkTrend, squatTrend, xpTrend].filter(Boolean);
  const trendLine = trackedDates.size >= 2 && trends.length ? trends.join("; ") : "only one tracked day, no trend yet";

  // [s'up s'core — RETIRED] best/weakest day used to be by sup_score.
  const byXp = [...days].sort((a, b) => (b.xp ?? 0) - (a.xp ?? 0));
  const bestWorst = days.length >= 2
    ? `most XP ${byXp[0].date} (${byXp[0].xp ?? 0} XP), least XP ${byXp[byXp.length - 1].date} (${byXp[byXp.length - 1].xp ?? 0} XP)`
    : "n/a";

  const modeLines = [
    sitMs > 0
      ? `- s'it (sitting): ${mins(sitMs)} min on ${sitDays.length} ${sitDays.length === 1 ? "day" : "days"}; share of sitting time: ${shareList(sitTotals, STATE_KEYS, STATE_LABEL, sitMs) || "no breakdown"}`
      : "- s'it (sitting): not used this week",
    walkMs > 0
      ? `- s'troll (walking): ${walkCount} ${walkCount === 1 ? "walk" : "walks"}, ${mins(walkMs)} min walking on ${walkDays.length} ${walkDays.length === 1 ? "day" : "days"}; share of walking time: ${shareList(walkTotals, STATE_KEYS, STATE_LABEL, walkMs) || "no breakdown"}`
      : "- s'troll (walking): not used this week",
    squatCount > 0
      ? `- s'quat (squats): ${squatCount} squats in ${squatSessions} ${squatSessions === 1 ? "session" : "sessions"} on ${squatDays.length} ${squatDays.length === 1 ? "day" : "days"}; share of squats by back form: ${shareList(formTotals, FORM_KEYS, FORM_LABEL, squatCount) || "no breakdown"}${squatFault ? `; most common squat fault: ${FORM_LABEL[squatFault]}` : ""}`
      : "- s'quat (squats): not used this week",
  ].join("\n");

  return `
You are s'kipper, the friendly posture coach in the s'up posture tracking app. It is the start of ${today}, just after midnight. You are writing the user's insight for today, shown on their home screen, based on their last 7 days of tracking (up to and including yesterday) in s'up's three modes: s'it (sitting at a desk), s'troll (walking) and s'quat (squats).

How s'up reads posture (two s'pots: between the shoulder blades and on the lower back):
- good alignment: spine neutral, the goal state.
- forward lean: back straight but hinged forward. sitting fix: move the screen or keyboard closer, or sit back against the chair. walking fix: look ahead rather than down at the phone or the ground.
- slouched: upper back rounding. sitting fix: sit tall, imagine a thread pulling the crown of the head up, set a check-in every 20 minutes. walking fix: relax the shoulders down and back and let the arms swing.
- severe slouch: deep rounding, the worst posture state. sitting fix: change position as soon as it happens, raise the screen to eye level. walking fix: slow down and reset to standing tall before carrying on.
- tilting left / right: weight on one side. sitting fix: sit evenly on both sit bones, bring the mouse closer, uncross legs. walking fix: carry bags on both sides or switch shoulders.
- s'troll posture is measured only while walking; time standing still is left out. its percentages are shares of walking time.
- s'quat gives each squat the back form it spent most of that squat in, so its percentages are shares of squats, not time. squat fixes: for forward lean, keep the chest up and sit the hips back as if onto a chair; for slouching, brace the core and only go as low as the back stays straight; for tilting, set the feet shoulder-width apart with weight even on both feet.
- XP rewards showing up, not posture quality: each day earns 5 XP per full 10 minutes of s'it and s'troll added together, plus 5 XP per full 15 s'quats (sessions share a cap of 150), 10 XP for logging a posture check-in, 10 XP for logging exercise, and XP for completed daily goals. posture quality is shown by the percentages below, not by XP.

Last 7 days (oldest first, days with no activity are missing):
${dayLines}

Week at a glance:
- days tracked in any mode: ${trackedDates.size} of 7
${modeLines}
- habit costing the most (sitting and walking time): ${drag ? `${STATE_LABEL[drag.k]}, mostly in ${drag.mode}` : "none"}
- trend: ${trendLine}
- ${bestWorst}

Respond in EXACTLY this format with no other text:
Answer 1: <the daily insight, 2-3 sentences, in this order: (1) one thing they did well this week in any mode, backed by a specific number or a day, (2) the one habit holding them back most, naming the mode it shows up in and backed by a number, (3) one concrete action for today in that mode, taken from that mode's fixes above and tailored to their pattern (for example if tilting dominates while sitting, suggest the mouse or armrest fix; if forward lean dominates while walking, suggest looking ahead; if slouching dominates while sitting, suggest a specific target like moving their good alignment share up by 10 points today). if a trend is improving, say so; if it is slipping, say so kindly.>
Answer 2: <a factual note for s'kipper to use during today's s'it (sitting) sessions, 2-3 plain sentences: the week's s'it good alignment percentage and trend direction, the main s'it problem habit with its percentage and typical daily s'it time (or that s'it wasn't used this week), one short clause on s'troll or s'quat if they were used, and finish with "today's focus:" followed by the single action from answer 1. no style rules apply to this answer, just be precise.>

Style rules for Answer 1:
- lowercase only, except proper nouns and the standalone word "I", which is always capitalized. write the mode names exactly as s'it, s'troll and s'quat.
- no em dashes, no bullet points, no headers, no emojis.
- talk to the user as "you". warm and encouraging, but honest about what the data shows.
- quote real numbers, rounded naturally. refer to days by weekday or "yesterday" rather than raw dates.
- only talk about modes the user used this week; don't push a mode they haven't tried.
- never make medical claims or mention pain, injury, discs, ligaments, knees or diagnosis.
- no generic filler like "posture is important" or "keep up the good work" without saying what work.
- if there is only one tracked day or very little data (under 15 minutes of sitting and walking and under 10 squats in total), keep it short and focus on encouraging a longer session today.
  `.trim();
}

function parseResponse(raw: string): { insight: string; concisedSummary: string } {
  const answer1 = raw.match(/Answer 1:\s*(.+?)(?=Answer 2:|$)/s)?.[1]?.trim() ?? raw.trim();
  const answer2 = raw.match(/Answer 2:\s*(.+?)$/s)?.[1]?.trim() ?? "";
  return { insight: answer1, concisedSummary: answer2 };
}

// ─── Claude call ──────────────────────────────────────────────────────────────

// OLD: single attempt — a rate limit (429) or overload (529) failed the user for the day
// async function callClaude(prompt: string): Promise<string> {
//   const res = await fetch(ANTHROPIC_URL, {
//     method: "POST",
//     headers: {
//       "content-type": "application/json",
//       "x-api-key": ANTHROPIC_API_KEY,
//       "anthropic-version": "2023-06-01",
//     },
//     body: JSON.stringify({
//       model: "claude-haiku-4-5",
//       max_tokens: 300,
//       messages: [{ role: "user", content: prompt }],
//     }),
//   });
//
//   if (!res.ok) throw new Error(`Claude ${res.status}: ${await res.text()}`);
//   const json = await res.json();
//   return json.content?.[0]?.text ?? "";
// }

// NEW: retries rate-limit / overload / 5xx / network errors with backoff,
// honouring Anthropic's retry-after header when present.
const CLAUDE_MAX_RETRIES = 4;
const CLAUDE_BASE_DELAY_MS = 1000;
const CLAUDE_MAX_DELAY_MS = 20000;

function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 529 || status >= 500;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function backoffMs(attempt: number, retryAfterHeader: string | null): number {
  const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
  if (Number.isFinite(retryAfterSec) && retryAfterSec > 0) {
    return Math.min(retryAfterSec * 1000, CLAUDE_MAX_DELAY_MS);
  }
  // Exponential backoff with jitter so parallel retries don't line up
  const exp = CLAUDE_BASE_DELAY_MS * 2 ** attempt;
  return Math.min(exp + Math.random() * CLAUDE_BASE_DELAY_MS, CLAUDE_MAX_DELAY_MS);
}

async function callClaude(prompt: string): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(ANTHROPIC_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": ANTHROPIC_API_KEY,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: "claude-haiku-4-5",
          max_tokens: 500,
          messages: [{ role: "user", content: prompt }],
        }),
      });
    } catch (e) {
      if (attempt >= CLAUDE_MAX_RETRIES) throw e;
      await sleep(backoffMs(attempt, null));
      continue;
    }

    if (res.ok) {
      const json = await res.json();
      return json.content?.[0]?.text ?? "";
    }

    const errText = await res.text();
    if (!isRetryableStatus(res.status) || attempt >= CLAUDE_MAX_RETRIES) {
      throw new Error(`Claude ${res.status}: ${errText}`);
    }
    await sleep(backoffMs(attempt, res.headers.get("retry-after")));
  }
}

// ─── Per-user processing ──────────────────────────────────────────────────────

async function processUser(
  userId: string,
  today: string
): Promise<"ok" | "skipped" | "error"> {
  const { data: existing } = await supabase
    .from("daily_ai_summary")
    .select("user_id")
    .eq("user_id", userId)
    .eq("date", today)
    .maybeSingle();

  if (existing) return "skipped";

  // The 7 full days before `today`: the run is at midnight, so today has no data yet.
  const dates: string[] = [];
  for (let i = 1; i <= 7; i++) {
    const d = new Date(`${today}T00:00:00.000Z`);
    d.setUTCDate(d.getUTCDate() - i);
    dates.push(d.toISOString().slice(0, 10));
  }

  // One daily row per mode: s'it (posture_daily, which also holds the day's XP),
  // s'troll (stroll_daily) and s'quat (squat_daily).
  const [posture, strolls, squats] = await Promise.all([
    supabase
      .from("posture_daily")
      .select("date, state_totals, xp, total_desk_ms") // [s'up s'core — RETIRED] was: sup_score
      .eq("user_id", userId)
      .in("date", dates)
      .order("date", { ascending: false }),
    supabase
      .from("stroll_daily")
      .select("date, state_totals, walking_ms, standing_ms, session_count")
      .eq("user_id", userId)
      .in("date", dates),
    supabase
      .from("squat_daily")
      .select("date, session_count, squat_count, form_counts")
      .eq("user_id", userId)
      .in("date", dates),
  ]);

  // A failed read fails this user rather than writing an insight that leaves a mode out.
  for (const [table, result] of [["posture_daily", posture], ["stroll_daily", strolls], ["squat_daily", squats]] as const) {
    if (result.error) {
      console.error(`[${userId}] ${table} fetch:`, result.error.message);
      return "error";
    }
  }
  const rows = (posture.data ?? []) as PostureRow[];
  const strollRows = (strolls.data ?? []) as StrollRow[];
  const squatRows = (squats.data ?? []) as SquatRow[];
  if (!rows.length && !strollRows.length && !squatRows.length) return "skipped";

  const raw = await callClaude(buildPrompt(rows, today, strollRows, squatRows));
  const { insight, concisedSummary } = parseResponse(raw);

  const { error: upsertError } = await supabase
    .from("daily_ai_summary")
    .upsert(
      {
        user_id: userId,
        date: today,                  // user's local date — matches the app's toLocalDateKey()
        insight,
        concised_summary: concisedSummary,
      },
      { onConflict: "user_id,date" }
    );

  if (upsertError) {
    console.error(`[${userId}] upsert:`, upsertError.message);
    return "error";
  }

  return "ok";
}

// ─── Batch processing with concurrency control ────────────────────────────────
// Runs `userIds` in parallel chunks of `chunkSize`.
// This keeps us well under both the Edge Function timeout (400 s wall-clock)
// and the Claude API concurrency limits.

const CHUNK_SIZE = 10;          // parallel Claude calls per chunk
const INTER_CHUNK_DELAY_MS = 500; // breathing room between chunks

async function processBatch(
  jobs: Job[]
): Promise<{ ok: number; skipped: number; error: number }> {
  const results = { ok: 0, skipped: 0, error: 0 };

  for (let i = 0; i < jobs.length; i += CHUNK_SIZE) {
    const chunk = jobs.slice(i, i + CHUNK_SIZE);

    const chunkResults = await Promise.allSettled(
      chunk.map((job) => processUser(job.userId, job.today))
    );

    for (const r of chunkResults) {
      if (r.status === "fulfilled") results[r.value]++;
      else results.error++;
    }

    // Don't delay after the last chunk
    if (i + CHUNK_SIZE < jobs.length) {
      await new Promise((resolve) => setTimeout(resolve, INTER_CHUNK_DELAY_MS));
    }
  }

  return results;
}

// ─── Handler ──────────────────────────────────────────────────────────────────
//
// The active handler (Deno.serve further down) generates every user's summary
// once a day at midnight Singapore time (DAILY_RUN_HOUR_SGT), dated by the new
// SGT day, so it changes over at the same time as the daily goals.
// It is not per-user local time: timezone_offset_minutes is not used for this.

// OLD: per-user scheduled run — matched the cron's SGT hour against each
// user_profile.daily_run. Disabled: the summary now runs at midnight SGT for all users.
// Deno.serve(async (req) => {
//   // Auth check
//   const cronSecret = Deno.env.get("CRON_SECRET");
//   if (cronSecret && req.headers.get("Authorization") !== `Bearer ${cronSecret}`) {
//     return new Response("Unauthorized", { status: 401 });
//   }
//
//   // Body: { hour: 8 }  ← SGT hour sent by the cron job
//   // Fallback: derive current SGT hour so manual POSTs still work
//   let sgtHour: number;
//   let today: string;
//   try {
//     const body = await req.json().catch(() => ({}));
//     const sgtNow = new Date(
//       new Date().toLocaleString("en-US", { timeZone: "Asia/Singapore" })
//     );
//     sgtHour = body?.hour ?? sgtNow.getHours();
//     today   = body?.date ?? sgtNow.toISOString().slice(0, 10); // fallback; todayInSGT() used below too
//     today   = todayInSGT(); // always use SGT date regardless of body
//   } catch {
//     const sgtNow = new Date(
//       new Date().toLocaleString("en-US", { timeZone: "Asia/Singapore" })
//     );
//     sgtHour = sgtNow.getHours();
//     today   = todayInSGT();
//   }
//
//   // "HH:00" string to match against user_profile.daily_run
//   const targetDailyRun = `${String(sgtHour).padStart(2, "0")}:00`;
//   console.log(`[daily-summaries] hour=${targetDailyRun} date=${today}`);
//
//   // Fetch all user profiles whose daily_run matches this hour
//   const { data: profiles, error: profilesError } = await supabase
//     .from("user_profile")
//     .select("id, daily_run")
//     .eq("daily_run", targetDailyRun);
//
//   if (profilesError) {
//     return new Response(JSON.stringify({ error: profilesError.message }), { status: 500 });
//   }
//
//   const userIds = (profiles as UserProfile[] ?? []).map((p) => p.id);
//   console.log(`[daily-summaries] ${userIds.length} users scheduled for ${targetDailyRun}`);
//
//   if (!userIds.length) {
//     return new Response(JSON.stringify({ date: today, hour: targetDailyRun, ok: 0, skipped: 0, error: 0 }), {
//       headers: { "content-type": "application/json" },
//     });
//   }
//
//   // For large cohorts (e.g. 1000 users at 08:00) the edge function's
//   // ~400 s wall-clock limit may not be enough to process everyone serially.
//   // Strategy: process in parallel chunks of CHUNK_SIZE, then if there are
//   // still users remaining beyond what we can finish, re-invoke ourselves
//   // for the overflow (fire-and-forget via fetch so we return 200 quickly).
//   //
//   // Max users we can safely process in one invocation:
//   //   400 s budget / ~1.5 s per user (Claude RTT + DB) = ~260
//   // We use 200 as a conservative safe batch limit.
//   const SAFE_BATCH_LIMIT = 200;
//
//   const thisBatch = userIds.slice(0, SAFE_BATCH_LIMIT);
//   const overflow  = userIds.slice(SAFE_BATCH_LIMIT);
//
//   // Kick off overflow invocation before we start processing (fire-and-forget)
//   if (overflow.length) {
//     console.log(`[daily-summaries] overflow: spawning continuation for ${overflow.length} users`);
//     const selfUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/generate-daily-summaries`;
//     // We pass explicit user IDs in the overflow body to skip the profile query
//     fetch(selfUrl, {
//       method: "POST",
//       headers: {
//         "content-type": "application/json",
//         "Authorization": `Bearer ${cronSecret}`,
//       },
//       body: JSON.stringify({ hour: sgtHour, date: today, userIds: overflow }),
//     }).catch((e) => console.error("[daily-summaries] overflow spawn failed", e));
//   }
//
//   // Also support receiving an explicit userIds array (from overflow invocations)
//   let finalUserIds = thisBatch;
//   try {
//     const body = await req.json().catch(() => ({}));
//     if (Array.isArray(body?.userIds)) {
//       // This is an overflow invocation — process exactly these users
//       finalUserIds = (body.userIds as string[]).slice(0, SAFE_BATCH_LIMIT);
//     }
//   } catch { /* ignore */ }
//
//   const results = await processBatch(finalUserIds, today);
//
//   console.log(`[daily-summaries] done:`, results);
//   return new Response(
//     JSON.stringify({ date: today, hour: targetDailyRun, ...results }),
//     { headers: { "content-type": "application/json" } }
//   );
// });

// ─── NEW: Handler — fixed midnight SGT run for all users ─────────────────────
// Cron may still fire hourly; every hour other than midnight is a no-op. All users are
// processed regardless of user_profile.daily_run. processUser() skips users who
// already have today's row, so retries/manual re-runs are idempotent.

const DAILY_RUN_HOUR_SGT = 0;
// A cron that fires a little before the hour (e.g. 23:59:58) still counts as
// the run hour, and is dated by the new day rather than the one ending.
const EARLY_FIRE_TOLERANCE_MS = 10 * 60_000;

// ~200 users per invocation; the remainder is handed to a continuation of this
// function. Each invocation acks immediately and processes in the background
// (EdgeRuntime.waitUntil), so a non-2xx from a hand-off reliably means it was
// not accepted and is safe to retry.
const SAFE_BATCH_LIMIT = 200;
const PROFILE_PAGE_SIZE = 1000; // PostgREST default max rows per request
const HANDOFF_MAX_RETRIES = 3;

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void } | undefined;

/** Pages through user_profile so no users are dropped past the 1000-row API cap. */
async function fetchAllUserIds(): Promise<string[]> {
  const ids: string[] = [];
  for (let from = 0; ; from += PROFILE_PAGE_SIZE) {
    const { data, error } = await supabase
      .from("user_profile")
      .select("id")
      .order("id", { ascending: true }) // stable ordering across pages
      .range(from, from + PROFILE_PAGE_SIZE - 1);

    if (error) throw new Error(error.message);
    const page = (data ?? []) as { id: string }[];
    ids.push(...page.map((p) => p.id));
    if (page.length < PROFILE_PAGE_SIZE) return ids;
  }
}

/** Hands remaining users to a continuation invocation, retrying if it isn't accepted. */
async function spawnContinuation(
  userIds: string[],
  today: string,
  cronSecret: string | undefined
): Promise<void> {
  const selfUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/generate-daily-summaries`;

  for (let attempt = 0; attempt <= HANDOFF_MAX_RETRIES; attempt++) {
    try {
      const res = await fetch(selfUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Authorization": `Bearer ${cronSecret}`,
        },
        body: JSON.stringify({ hour: DAILY_RUN_HOUR_SGT, date: today, userIds }),
      });
      await res.body?.cancel();
      if (res.ok) return;
      console.error(`[daily-summaries] hand-off attempt ${attempt + 1} got ${res.status}`);
    } catch (e) {
      console.error(`[daily-summaries] hand-off attempt ${attempt + 1} failed`, e);
    }
    if (attempt < HANDOFF_MAX_RETRIES) await sleep(backoffMs(attempt, null));
  }
  console.error(
    `[daily-summaries] hand-off gave up; ${userIds.length} users skipped for today`
  );
}

async function runInvocation(
  userIds: string[],
  today: string,
  cronSecret: string | undefined
): Promise<{ ok: number; skipped: number; error: number }> {
  const thisBatch = userIds.slice(0, SAFE_BATCH_LIMIT);
  const overflow  = userIds.slice(SAFE_BATCH_LIMIT);

  // Hand off overflow first so continuations run in parallel with this batch
  const handoff = overflow.length
    ? (console.log(`[daily-summaries] overflow: spawning continuation for ${overflow.length} users`),
       spawnContinuation(overflow, today, cronSecret))
    : Promise.resolve();

  // processBatch takes per-user jobs; with the fixed SGT run every job shares today's SGT date.
  const results = await processBatch(thisBatch.map((userId) => ({ userId, today })));
  await handoff;

  console.log(`[daily-summaries] done:`, results);
  return results;
}

Deno.serve(async (req) => {
  // Auth check
  const cronSecret = Deno.env.get("CRON_SECRET");
  if (cronSecret && req.headers.get("Authorization") !== `Bearer ${cronSecret}`) {
    return new Response("Unauthorized", { status: 401 });
  }

  // Read the body once (the old handler read it twice; the second read always
  // failed, so overflow invocations ignored their userIds).
  const body = await req.json().catch(() => ({}));
  // Fixed UTC+8 offset rather than toLocaleString(), which is only right when
  // the runtime itself is on UTC. The hour comes from the clock, not the
  // request body, so a cron job still sending the old { hour: 8 } can't block
  // or misdate the run. A continuation keeps its parent's date.
  const now = new Date();
  const { hour: sgtHour, date: clockDate } = localNow(new Date(now.getTime() + EARLY_FIRE_TOLERANCE_MS), DEFAULT_OFFSET_MINUTES);
  const continuationDate = Array.isArray(body?.userIds) && /^\d{4}-\d{2}-\d{2}$/.test(body?.date) ? body.date as string : null;
  const today = continuationDate ?? clockDate;
  const targetDailyRun = `${String(DAILY_RUN_HOUR_SGT).padStart(2, "0")}:00`;

  if (sgtHour !== DAILY_RUN_HOUR_SGT && !continuationDate) {
    console.log(`[daily-summaries] hour=${sgtHour} is not ${targetDailyRun} SGT, skipping`);
    return new Response(
      JSON.stringify({ date: today, hour: targetDailyRun, ok: 0, skipped: 0, error: 0 }),
      { headers: { "content-type": "application/json" } }
    );
  }

  console.log(`[daily-summaries] hour=${targetDailyRun} date=${today}`);

  let userIds: string[];
  if (Array.isArray(body?.userIds)) {
    // Overflow invocation — process exactly these users
    userIds = body.userIds as string[];
  } else {
    // Fetch all user profiles (no daily_run filter), paginated
    try {
      userIds = await fetchAllUserIds();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return new Response(JSON.stringify({ error: message }), { status: 500 });
    }
  }

  console.log(`[daily-summaries] ${userIds.length} users scheduled for ${targetDailyRun}`);

  if (!userIds.length) {
    return new Response(JSON.stringify({ date: today, hour: targetDailyRun, ok: 0, skipped: 0, error: 0 }), {
      headers: { "content-type": "application/json" },
    });
  }

  const work = runInvocation(userIds, today, cronSecret);

  // Ack immediately and keep processing in the background, so callers (cron or
  // a parent invocation) never hit the request timeout while Claude calls run.
  if (typeof EdgeRuntime !== "undefined") {
    EdgeRuntime.waitUntil(
      work.catch((e) => console.error("[daily-summaries] background run failed", e))
    );
    return new Response(
      JSON.stringify({ date: today, hour: targetDailyRun, accepted: userIds.length }),
      { status: 202, headers: { "content-type": "application/json" } }
    );
  }

  // Fallback (e.g. local runtime without EdgeRuntime): process inline
  const results = await work;
  return new Response(
    JSON.stringify({ users: Math.min(userIds.length, SAFE_BATCH_LIMIT), ...results }),
    { headers: { "content-type": "application/json" } }
  );
});
