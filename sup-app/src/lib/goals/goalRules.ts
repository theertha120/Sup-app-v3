// Auto-completion for daily goals. A goal's rule ("kind:arg:arg", from
// goalBank.ts) is checked against one local day of the app's own data:
//   ci_*            check-ins (reminder_log), excluding re-engagement reminders
//   sc_*, up_*, *_max  posture quality: s'up s'core (posture_daily) and posture
//                   time from desk sessions (posture_sessions)
//   dk_*            desk sessions (posture_sessions)
//   ex_*            exercise logs dated that day (exercise_workouts)
//   wk_*            s'troll sessions (stroll_sessions): walking time, and
//                   posture while walking as a share of walking time
//   sq_*            s'quat sessions (squat_sessions, updated after every rep, so
//                   running sessions count): squat counts and squats per back
//                   form; parts of the day go by when each session started
//   all_*           posture across modes: s'it posture time and s'troll walking
//                   time by the same posture states (s'quat stores squats per
//                   form, not time, so it only counts toward all_modes)
// Running sessions count too (s'it and s'troll rows are saved every 20s, s'quat
// rows after every squat), so goals can complete mid-session. Posture-share
// goals ("under X%" and "X% or more") therefore judge one session at a time
// ("a session of Y or more, with ..."): a session that reaches Y while its
// share meets the limit has met the goal.
// Pure, React-free; the hook fetches GoalDayData and saves completions.
import { EXERCISES, type Workout } from "../../features/exercise/model";

export type DayPart = "morning" | "afternoon" | "evening" | "late_night";

/** Same windows as the reminder engine's active-time presets (reminderEngineService.ts). */
export const DAY_PARTS: Record<DayPart, { start: number; end: number }> = {
  morning: { start: 7 * 60, end: 12 * 60 },
  afternoon: { start: 12 * 60, end: 17 * 60 },
  evening: { start: 17 * 60, end: 21 * 60 },
  late_night: { start: 21 * 60, end: 25 * 60 }, // 9pm–1am
};

/** Reminder frequency caps — mirrors FREQUENCY_CONFIG in reminderEngineService.ts. */
export const CHECK_IN_LIMITS: Record<string, { maxPerDay: number; cooldownMinutes: number }> = {
  light: { maxPerDay: 3, cooldownMinutes: 45 },
  medium: { maxPerDay: 6, cooldownMinutes: 30 },
  active: { maxPerDay: 10, cooldownMinutes: 15 },
};

export interface CheckIn {
  sentAt: number;
  interactedAt: number | null;
  action: string | null;
}
/** A s'it session so far; `endedAt` is its last save while `running`. */
export interface DeskSession {
  startedAt: number;
  endedAt: number | null;
  durationMs: number;
  stateTotals: Record<string, number> | null;
  running?: boolean;
}
/** A s'troll so far (running ones included). `stateTotals` is walking time per posture state. */
export interface StrollSession {
  startedAt: number;
  endedAt: number | null;
  walkingMs: number;
  stateTotals: Record<string, number> | null;
}
/** A s'quat session so far (squat_sessions). `formCounts` is squats per back form, not time. */
export interface SquatSession {
  startedAt: number;
  squatCount: number;
  formCounts: Record<string, number>;
}
export interface GoalDayData {
  checkIns: CheckIn[];
  sessions: DeskSession[];
  workouts: Workout[];
  strolls: StrollSession[];
  squats: SquatSession[];
  supScore: number | null;
  yesterdaySupScore: number | null;
  yesterdayDeskMs: number | null;
}
/** What the user's reminder settings can deliver (null = no reminder profile). */
export interface CheckInSettings {
  frequency: string | null;
  presets: string[];
}
/** Everything that decides whether a goal can still be completed for this user. */
export interface OfferContext extends CheckInSettings {
  /** The engine logs check-ins even when the OS blocks them, so they could never be answered. */
  notificationsAllowed: boolean;
  yesterdaySupScore: number | null;
  yesterdayDeskMs: number | null;
}

/**
 * Highest s'core a "beat yesterday" goal may ask for. The s'core is
 * round((Σ credit × minutes + 50 × 10) / (minutes + 10)) — docs/score-methodology.md —
 * so it only nears 100: 95 takes ~1.5 hours of perfect upright posture, 99 over 5 hours.
 */
export const MAX_REACHABLE_SCORE = 95;

export interface GoalProgress {
  current: number;
  target: number;
  unit: string;
  done: boolean;
  /** Set when the goal can no longer be completed today (e.g. a check-in was dismissed). */
  blocked?: string;
}

const MIN = 60_000;
const NEGATIVE_ACTIONS = new Set(["DISMISS", "TOO_ANNOYING"]);
const POSTURE_STATES = ["upright", "forward_lean", "slouched", "severe", "tilted_left", "tilted_right"];
const NAMED: Record<string, { name: string; unit: string }> = {
  plank: { name: "plank", unit: "seconds" },
  glute: { name: "glute bridge", unit: "reps" },
  deadlift: { name: "deadlift", unit: "reps" },
  yoga: { name: "yoga", unit: "minutes" },
  pilates: { name: "pilates", unit: "minutes" },
  cycling: { name: "cycling", unit: "minutes" },
  swimming: { name: "swimming", unit: "minutes" },
  sport: { name: "sport", unit: "minutes" },
};
const BUILT_IN_NAMES = new Set(EXERCISES.map((e) => e.name.toLowerCase()));

export function parseRule(rule: string): { kind: string; args: string[] } {
  const [kind, ...args] = rule.split(":");
  return { kind, args };
}

/** Local minutes since midnight; times between midnight and 1am count as late night (24:00–25:00). */
function localMinutes(ms: number): number {
  const d = new Date(ms);
  const m = d.getHours() * 60 + d.getMinutes();
  return m < 60 ? m + 24 * 60 : m;
}
export function dayPartOf(ms: number): DayPart | null {
  const m = localMinutes(ms);
  for (const [part, w] of Object.entries(DAY_PARTS) as [DayPart, { start: number; end: number }][]) {
    if (m >= w.start && m < w.end) return part;
  }
  return null;
}

/**
 * Whether a goal can be completed today for this user. Check-in goals need
 * notifications allowed and reminder settings that can deliver enough
 * check-ins in the right part of the day; "beat yesterday" goals need a
 * target that's still reachable. Everything else is always feasible.
 */
export function ruleFeasible(rule: string, settings: OfferContext): boolean {
  const { kind, args } = parseRule(rule);
  if (kind === "sc_beat") return (settings.yesterdaySupScore ?? 50) + Number(args[0]) <= MAX_REACHABLE_SCORE;
  if (kind === "dk_beat") return (settings.yesterdayDeskMs ?? 0) / MIN + Number(args[0]) <= 24 * 60;
  if (!kind.startsWith("ci_")) return true;
  if (!settings.notificationsAllowed) return false;
  const limits = settings.frequency ? CHECK_IN_LIMITS[settings.frequency] : undefined;
  if (!limits) return false;
  const presets = settings.presets.filter((p): p is DayPart => p in DAY_PARTS);
  if (presets.length === 0) return false;
  const n = Number(args[0]);
  switch (kind) {
    case "ci_first":
      return true;
    case "ci_parts":
      return presets.length >= n && limits.maxPerDay >= n;
    case "ci_part": {
      const part = args[0] as DayPart;
      const count = Number(args[1]);
      if (!presets.includes(part)) return false;
      const w = DAY_PARTS[part];
      const fitInWindow = Math.floor((w.end - w.start) / limits.cooldownMinutes) + 1;
      return count <= Math.min(limits.maxPerDay, fitInWindow);
    }
    case "ci_rate":
      return Number(args[1]) <= limits.maxPerDay;
    default:
      return n <= limits.maxPerDay;
  }
}

// ── data helpers ───────────────────────────────────────────────────────────
const responded = (c: CheckIn) => c.interactedAt != null && !NEGATIVE_ACTIONS.has(c.action ?? "");
const respondedWithin = (c: CheckIn, minutes: number) =>
  responded(c) && (c.interactedAt as number) - c.sentAt <= minutes * MIN;
const tappedDone = (c: CheckIn) => c.action === "DONE";

function postureTotals(sessions: DeskSession[]): Record<string, number> & { all: number } {
  const totals: Record<string, number> = {};
  for (const s of sessions) {
    for (const k of POSTURE_STATES) totals[k] = (totals[k] ?? 0) + (s.stateTotals?.[k] ?? 0);
  }
  const all = POSTURE_STATES.reduce((sum, k) => sum + (totals[k] ?? 0), 0);
  return Object.assign(totals, { all });
}
const pctOf = (part: number, all: number) => (all > 0 ? (part / all) * 100 : 0);

function entries(workouts: Workout[]) {
  return workouts.flatMap((w) => w.exercises);
}
const sumValues = (list: { values: number[] }[]) => list.reduce((s, e) => s + e.values.reduce((a, b) => a + b, 0), 0);
const distinctNames = (list: { name: string }[]) => new Set(list.map((e) => e.name.trim().toLowerCase()));

/** Workouts saved after the day's first finished desk session. */
function workoutsAfterDesk(data: GoalDayData): Workout[] {
  const ends = data.sessions.filter((s) => !s.running).map((s) => s.endedAt).filter((t): t is number => t != null);
  if (ends.length === 0) return [];
  const firstEnd = Math.min(...ends);
  return data.workouts.filter((w) => Date.parse(w.created_at) > firstEnd);
}

const count = (current: number, target: number, unit: string): GoalProgress =>
  ({ current: Math.floor(current), target, unit, done: current >= target });
const flag = (met: boolean, unit = "done"): GoalProgress => ({ current: met ? 1 : 0, target: 1, unit, done: met });
const minutes = (ms: number) => ms / MIN;

/**
 * "A session of `minimum` or more, with under `maxPct`% ...": progress is the
 * biggest session that's still under the limit. Never blocked, since a later
 * session can still meet it.
 */
function sessionUnder(sessions: { size: number; pct: number }[], maxPct: number, minimum: number, unit: string): GoalProgress {
  return count(Math.max(0, ...sessions.filter((s) => s.pct < maxPct).map((s) => s.size)), minimum, unit);
}
/** Same for "a session of `minimum` or more, with `minPct`% or more ...". */
function sessionAtLeast(sessions: { size: number; pct: number }[], minPct: number, minimum: number, unit: string): GoalProgress {
  return count(Math.max(0, ...sessions.filter((s) => s.pct >= minPct).map((s) => s.size)), minimum, unit);
}
const shareOf = (totals: Record<string, number>, states: string[], all: number) =>
  pctOf(states.reduce((s, k) => s + (totals[k] ?? 0), 0), all);
/** s'it sessions as (minutes, % in `states`), the share excluding transition. */
const sitShares = (data: GoalDayData, states: string[]) => data.sessions.map((s) => {
  const t = postureTotals([s]);
  return { size: minutes(s.durationMs), pct: shareOf(t, states, t.all) };
});
/** s'trolls as (walking minutes, % of walking time in `states`). */
const walkShares = (data: GoalDayData, states: string[]) => strollsOf(data).map((s) =>
  ({ size: minutes(s.walkingMs), pct: pctOf(walkStateMs([s], states), s.walkingMs) }));
/** s'quat sessions as (squats, % of squats in `forms`). */
const squatShares = (data: GoalDayData, forms: string[]) => squatsOf(data).map((s) =>
  ({ size: s.squatCount, pct: pctOf(squatFormTotal([s], forms), s.squatCount) }));

// ── s'troll / s'quat helpers ───────────────────────────────────────────────
const strollsOf = (data: GoalDayData) => data.strolls ?? [];
const squatsOf = (data: GoalDayData) => data.squats ?? [];
const walkedMs = (strolls: StrollSession[]) => strolls.reduce((s, x) => s + x.walkingMs, 0);
const walkStateMs = (strolls: StrollSession[], states: string[]) =>
  strolls.reduce((s, x) => s + states.reduce((t, k) => t + (x.stateTotals?.[k] ?? 0), 0), 0);
const squatTotal = (squats: SquatSession[]) => squats.reduce((s, x) => s + x.squatCount, 0);
const squatFormTotal = (squats: SquatSession[], forms: string[]) =>
  squats.reduce((s, x) => s + forms.reduce((t, k) => t + (x.formCounts?.[k] ?? 0), 0), 0);

/**
 * Posture time per state across modes: s'it sessions' state totals and
 * s'troll walking time per state. s'quat isn't included: it saves squats per
 * form, not time. `all` is the six posture states, without "transition"
 * (same as s'it goals).
 */
function overallTotals(data: GoalDayData): Record<string, number> & { all: number } {
  const totals: Record<string, number> = {};
  const add = (state: string, ms: number) => {
    if (POSTURE_STATES.includes(state)) totals[state] = (totals[state] ?? 0) + ms;
  };
  for (const s of data.sessions) for (const k of POSTURE_STATES) add(k, s.stateTotals?.[k] ?? 0);
  for (const s of strollsOf(data)) for (const k of POSTURE_STATES) add(k, s.stateTotals?.[k] ?? 0);
  const all = POSTURE_STATES.reduce((sum, k) => sum + (totals[k] ?? 0), 0);
  return Object.assign(totals, { all });
}

/** Modes with anything tracked today: a s'it session, s'troll walking, a squat. */
function modesUsed(data: GoalDayData): number {
  return Number(data.sessions.some((s) => s.durationMs > 0))
    + Number(strollsOf(data).some((s) => s.walkingMs > 0))
    + Number(squatTotal(squatsOf(data)) > 0);
}


export function evaluateRule(rule: string, data: GoalDayData): GoalProgress {
  const { kind, args } = parseRule(rule);
  const a = args.map(Number);
  const checkIns = [...data.checkIns].sort((x, y) => x.sentAt - y.sentAt);
  switch (kind) {
    // ── check-ins ────────────────────────────────────────────────────────
    case "ci_done": return count(checkIns.filter(tappedDone).length, a[0], "check-ins");
    case "ci_resp": return count(checkIns.filter(responded).length, a[0], "check-ins");
    case "ci_fast": return count(checkIns.filter((c) => respondedWithin(c, a[1])).length, a[0], "check-ins");
    case "ci_dfast":
      return count(checkIns.filter((c) => tappedDone(c) && respondedWithin(c, a[1])).length, a[0], "check-ins");
    case "ci_first": {
      const first = checkIns[0];
      if (!first) return flag(false);
      const met = respondedWithin(first, a[0]);
      const missed = !met && (first.interactedAt != null || Date.now() - first.sentAt > a[0] * MIN);
      return { ...flag(met), ...(missed && { blocked: "today's first check-in was missed" }) };
    }
    case "ci_part": {
      const part = args[0] as DayPart;
      return count(checkIns.filter((c) => responded(c) && dayPartOf(c.sentAt) === part).length, a[1], "check-ins");
    }
    case "ci_parts": {
      const parts = new Set(checkIns.filter(responded).map((c) => dayPartOf(c.sentAt)).filter(Boolean));
      return count(parts.size, a[0], "parts of the day");
    }
    case "ci_run": {
      let best = 0;
      let run = 0;
      for (const c of checkIns) {
        run = responded(c) ? run + 1 : 0;
        best = Math.max(best, run);
      }
      return count(best, a[0], "in a row");
    }
    case "ci_rate": {
      const sent = checkIns.length;
      const got = checkIns.filter(responded).length;
      const target = Math.max(a[1], Math.ceil((sent * a[0]) / 100));
      return { current: got, target, unit: "check-ins", done: sent >= a[1] && got * 100 >= sent * a[0] };
    }
    case "ci_clean": {
      const dismissed = checkIns.some((c) => NEGATIVE_ACTIONS.has(c.action ?? ""));
      return {
        ...count(checkIns.filter(tappedDone).length, a[0], "check-ins"),
        ...(dismissed && { done: false, blocked: "a check-in was dismissed today" }),
      };
    }

    // ── posture quality ──────────────────────────────────────────────────
    // sc_score / sc_beat: no longer offered (the s'core was replaced by XP, docs/xp.md);
    // kept so goals already picked with them still evaluate. The s'core starts at 50.
    case "sc_score": return count(data.supScore ?? 50, a[0], "pts");
    case "sc_beat": return count(data.supScore ?? 50, (data.yesterdaySupScore ?? 50) + a[0], "pts");
    case "up_min": return count(minutes(postureTotals(data.sessions).upright ?? 0), a[0], "min upright");
    // up_pct and up_sess are the same goal ("a s'it session of Y or more, X% or more upright").
    case "up_pct": case "up_sess": return sessionAtLeast(sitShares(data, ["upright"]), a[0], a[1], "min");
    case "sev_max": return sessionUnder(sitShares(data, ["severe"]), a[0], a[1], "min");
    case "slo_max": return sessionUnder(sitShares(data, ["slouched", "severe"]), a[0], a[1], "min");
    case "fwd_max": return sessionUnder(sitShares(data, ["forward_lean"]), a[0], a[1], "min");
    case "tilt_max": return sessionUnder(sitShares(data, ["tilted_left", "tilted_right"]), a[0], a[1], "min");

    // ── desk mode ────────────────────────────────────────────────────────
    case "dk_total": return count(minutes(data.sessions.reduce((s, x) => s + x.durationMs, 0)), a[0], "min");
    case "dk_count": return count(data.sessions.filter((s) => minutes(s.durationMs) >= a[1]).length, a[0], "sessions");
    case "dk_long": return count(minutes(Math.max(0, ...data.sessions.map((s) => s.durationMs))), a[0], "min");
    case "dk_part": {
      const part = args[0] as DayPart;
      const best = Math.max(0, ...data.sessions.filter((s) => dayPartOf(s.startedAt) === part).map((s) => s.durationMs));
      return count(minutes(best), a[1], "min");
    }
    case "dk_parts": {
      const parts = new Set(data.sessions.filter((s) => minutes(s.durationMs) >= a[1]).map((s) => dayPartOf(s.startedAt)).filter(Boolean));
      return count(parts.size, a[0], "parts of the day");
    }
    case "dk_beat": {
      const total = data.sessions.reduce((s, x) => s + x.durationMs, 0);
      return count(minutes(total), Math.round(minutes(data.yesterdayDeskMs ?? 0)) + a[0], "min");
    }
    case "dk_ptotal": {
      const part = args[0] as DayPart;
      const total = data.sessions.filter((s) => dayPartOf(s.startedAt) === part).reduce((s, x) => s + x.durationMs, 0);
      return count(minutes(total), a[1], "min");
    }

    // ── exercise ─────────────────────────────────────────────────────────
    case "ex_log": return count(data.workouts.length, a[0], "workouts");
    case "ex_kinds": return count(distinctNames(entries(data.workouts)).size, a[0], "exercises");
    case "ex_one":
      return count(Math.max(0, ...data.workouts.map((w) => distinctNames(w.exercises).size)), a[0], "exercises");
    case "ex_sets":
      return count(entries(data.workouts).filter((e) => e.category === "strength").reduce((s, e) => s + e.values.length, 0), a[0], "sets");
    case "ex_reps": return count(sumValues(entries(data.workouts).filter((e) => e.unit === "reps")), a[0], "reps");
    case "ex_hold": return count(sumValues(entries(data.workouts).filter((e) => e.unit === "seconds")), a[0], "sec");
    case "ex_named": {
      const spec = NAMED[args[0]];
      const list = entries(data.workouts).filter((e) => e.name.trim().toLowerCase() === spec?.name && e.unit === spec.unit);
      return count(sumValues(list), a[1], { seconds: "sec", reps: "reps", minutes: "min" }[spec?.unit ?? "reps"] ?? "");
    }
    case "ex_min": return count(sumValues(entries(data.workouts).filter((e) => e.unit === "minutes")), a[0], "min");
    case "ex_mix": {
      const list = entries(data.workouts);
      return count(Number(list.some((e) => e.category === "strength")) + Number(list.some((e) => e.category === "other")), 2, "of 2 types");
    }
    case "ex_feel": return flag(data.workouts.some((w) => w.back_feeling >= a[0]));
    case "ex_custom":
      return count([...distinctNames(entries(data.workouts))].filter((n) => !BUILT_IN_NAMES.has(n)).length, a[0], "exercises");
    case "ex_acts":
      return count(distinctNames(entries(data.workouts).filter((e) => e.category === "other")).size, a[0], "activities");
    case "ex_desk": return count(workoutsAfterDesk(data).length, a[0], "workouts");
    case "ex_dmin": return count(sumValues(entries(workoutsAfterDesk(data)).filter((e) => e.unit === "minutes")), a[0], "min");
    case "ex_dreps": return count(sumValues(entries(workoutsAfterDesk(data)).filter((e) => e.unit === "reps")), a[0], "reps");

    // ── s'troll ──────────────────────────────────────────────────────────
    case "wk_total": return count(minutes(walkedMs(strollsOf(data))), a[0], "min walked");
    case "wk_count": return count(strollsOf(data).filter((s) => minutes(s.walkingMs) >= a[1]).length, a[0], "s'trolls");
    case "wk_long": return count(minutes(Math.max(0, ...strollsOf(data).map((s) => s.walkingMs))), a[0], "min walked");
    case "wk_part": {
      const part = args[0] as DayPart;
      const best = Math.max(0, ...strollsOf(data).filter((s) => dayPartOf(s.startedAt) === part).map((s) => s.walkingMs));
      return count(minutes(best), a[1], "min walked");
    }
    case "wk_ptotal": {
      const part = args[0] as DayPart;
      return count(minutes(walkedMs(strollsOf(data).filter((s) => dayPartOf(s.startedAt) === part))), a[1], "min walked");
    }
    case "wk_parts": {
      const parts = new Set(strollsOf(data).filter((s) => minutes(s.walkingMs) >= a[1]).map((s) => dayPartOf(s.startedAt)).filter(Boolean));
      return count(parts.size, a[0], "parts of the day");
    }
    case "wk_up": return count(minutes(walkStateMs(strollsOf(data), ["upright"])), a[0], "min upright");
    case "wk_pct": return sessionAtLeast(walkShares(data, ["upright"]), a[0], a[1], "min walked");
    case "wk_slo": return sessionUnder(walkShares(data, ["slouched", "severe"]), a[0], a[1], "min walked");
    case "wk_sev": return sessionUnder(walkShares(data, ["severe"]), a[0], a[1], "min walked");
    case "wk_fwd": return sessionUnder(walkShares(data, ["forward_lean"]), a[0], a[1], "min walked");
    case "wk_tilt": return sessionUnder(walkShares(data, ["tilted_left", "tilted_right"]), a[0], a[1], "min walked");

    // ── s'quat ───────────────────────────────────────────────────────────
    case "sq_reps": return count(squatTotal(squatsOf(data)), a[0], "squats");
    case "sq_sess": return count(squatsOf(data).filter((s) => s.squatCount >= a[1]).length, a[0], "sessions");
    case "sq_set": return count(Math.max(0, ...squatsOf(data).map((s) => s.squatCount)), a[0], "squats");
    case "sq_good": return count(squatFormTotal(squatsOf(data), ["upright"]), a[0], "upright squats");
    // Parts of the day go by when each session started (like s'troll's).
    case "sq_part": {
      const part = args[0] as DayPart;
      return count(squatTotal(squatsOf(data).filter((s) => dayPartOf(s.startedAt) === part)), a[1], "squats");
    }
    case "sq_parts": {
      const perPart = new Map<DayPart, number>();
      for (const s of squatsOf(data)) {
        const part = dayPartOf(s.startedAt);
        if (part) perPart.set(part, (perPart.get(part) ?? 0) + s.squatCount);
      }
      return count([...perPart.values()].filter((n) => n >= a[1]).length, a[0], "parts of the day");
    }
    case "sq_pct": return sessionAtLeast(squatShares(data, ["upright"]), a[0], a[1], "squats");
    case "sq_slo": return sessionUnder(squatShares(data, ["slouched", "severe"]), a[0], a[1], "squats");
    case "sq_fwd": return sessionUnder(squatShares(data, ["forward_lean"]), a[0], a[1], "squats");
    case "sq_tilt": return sessionUnder(squatShares(data, ["tilted_left", "tilted_right"]), a[0], a[1], "squats");

    // ── posture across modes ─────────────────────────────────────────────
    case "all_min": return count(minutes(overallTotals(data).all), a[0], "min tracked");
    case "all_up": return count(minutes(overallTotals(data).upright ?? 0), a[0], "min upright");
    // One s'it session or one s'troll (walking time).
    case "all_pct": return sessionAtLeast([...sitShares(data, ["upright"]), ...walkShares(data, ["upright"])], a[0], a[1], "min");
    case "all_slo": case "all_sev": case "all_fwd": case "all_tilt": {
      const states = { all_slo: ["slouched", "severe"], all_sev: ["severe"], all_fwd: ["forward_lean"],
        all_tilt: ["tilted_left", "tilted_right"] }[kind];
      return sessionUnder([...sitShares(data, states), ...walkShares(data, states)], a[0], a[1], "min");
    }
    case "all_modes": return count(modesUsed(data), a[0], "modes");
  }
  return { current: 0, target: 1, unit: "", done: false, blocked: "unknown goal" };
}

/** Which data a rule needs, so the hook only fetches what today's goals use. */
export function ruleSources(rule: string): ("checkIns" | "sessions" | "daily" | "workouts" | "strolls" | "squats")[] {
  const { kind } = parseRule(rule);
  if (kind.startsWith("wk_")) return ["strolls"];
  if (kind.startsWith("sq_")) return ["squats"];
  if (kind === "all_modes") return ["sessions", "strolls", "squats"];
  if (kind.startsWith("all_")) return ["sessions", "strolls"];
  if (kind.startsWith("ci_")) return ["checkIns"];
  if (kind.startsWith("sc_")) return ["daily"];
  if (kind === "dk_beat") return ["sessions", "daily"];
  if (kind.startsWith("ex_d")) return ["workouts", "sessions"];
  if (kind.startsWith("ex_")) return ["workouts"];
  return ["sessions"];
}
