// End-of-session summary stats, computed on-device before s'kipper is called:
// highlights from the session's posture timeline (times in the device's local
// clock) and a metric-by-metric comparison with the previous session.

export interface PostureSegment {
  state: string;
  startMs: number;
  endMs: number;
}

export interface SessionHighlight {
  label: string;
  text: string;
}

export interface SessionComparisonMetric {
  label: string;
  current: string;
  previous: string;
  change: string;          // e.g. "+8%", "-3%", "no change"
  improved: boolean | null; // null when unchanged
}

type StateTotals = Partial<Record<string, number>>;

// A run of posture isn't broken by a deviation shorter than this.
const BLIP_MS = 30_000;
const MIN_REPORTABLE_MS = 60_000;
// "Where it slipped": first 5-min block whose good-alignment share falls
// 20+ points below the session's average up to that point.
const SLIP_BUCKET_MS = 5 * 60_000;
const SLIP_DROP_PTS = 20;

const BAD_STATES = new Set(["forward_lean", "slouched", "severe", "tilted_left", "tilted_right"]);
const SLOUCH_STATES = new Set(["slouched", "severe"]);

interface Run { cat: string; startMs: number; endMs: number }

/** Collapses the timeline into category runs, absorbing blips shorter than BLIP_MS. */
function toRuns(segments: PostureSegment[], categorize: (state: string) => string): Run[] {
  const out: Run[] = [];
  for (const s of segments) {
    const cat = categorize(s.state);
    const last = out[out.length - 1];
    if (last && last.cat === cat) last.endMs = s.endMs;
    else out.push({ cat, startMs: s.startMs, endMs: s.endMs });
  }
  const smoothed: Run[] = [];
  for (const r of out) {
    const last = smoothed[smoothed.length - 1];
    if (last && (last.cat === r.cat || r.endMs - r.startMs < BLIP_MS)) last.endMs = r.endMs;
    else smoothed.push({ ...r });
  }
  return smoothed;
}

function longest(runs: Run[], cat: string): Run | null {
  return runs
    .filter((r) => r.cat === cat)
    .reduce<Run | null>((best, r) => (!best || r.endMs - r.startMs > best.endMs - best.startMs ? r : best), null);
}

function goodShare(segments: PostureSegment[], fromMs: number, toMs: number): number {
  let good = 0;
  let total = 0;
  for (const s of segments) {
    const overlap = Math.min(s.endMs, toMs) - Math.max(s.startMs, fromMs);
    if (overlap <= 0) continue;
    total += overlap;
    if (s.state === "upright") good += overlap;
  }
  return total > 0 ? (good / total) * 100 : 0;
}

function fmtClock(ms: number): string {
  const d = new Date(ms);
  return `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function fmtMin(ms: number): string {
  return `${Math.max(1, Math.round(ms / 60_000))} min`;
}

export function computeSessionHighlights(segments: PostureSegment[]): SessionHighlight[] {
  if (!segments.length) return [];
  const highlights: SessionHighlight[] = [];

  const postureRuns = toRuns(segments, (s) =>
    s === "upright" ? "good" : BAD_STATES.has(s) ? "bad" : "neutral"
  );

  const streak = longest(postureRuns, "good");
  if (streak && streak.endMs - streak.startMs >= MIN_REPORTABLE_MS) {
    highlights.push({
      label: "Best streak",
      text: `${fmtMin(streak.endMs - streak.startMs)} upright, ${fmtClock(streak.startMs)}-${fmtClock(streak.endMs)}`,
    });
  }

  const slouch = longest(toRuns(segments, (s) => (SLOUCH_STATES.has(s) ? "slouch" : "other")), "slouch");
  highlights.push({
    label: "Longest slouch",
    text: slouch && slouch.endMs - slouch.startMs >= MIN_REPORTABLE_MS
      ? `${fmtMin(slouch.endMs - slouch.startMs)}, starting ${fmtClock(slouch.startMs)}`
      : "None over a minute",
  });

  const sessionStart = segments[0].startMs;
  const bucketCount = Math.floor((segments[segments.length - 1].endMs - sessionStart) / SLIP_BUCKET_MS);
  if (bucketCount >= 2) {
    const shares = Array.from({ length: bucketCount }, (_, i) =>
      goodShare(segments, sessionStart + i * SLIP_BUCKET_MS, sessionStart + (i + 1) * SLIP_BUCKET_MS)
    );
    let slipMin: number | null = null;
    for (let i = 1; i < shares.length; i++) {
      const before = shares.slice(0, i).reduce((a, b) => a + b, 0) / i;
      const dropped = (j: number) => j >= shares.length || shares[j] <= before - SLIP_DROP_PTS;
      if (before >= 50 && dropped(i) && dropped(i + 1)) {
        slipMin = (i * SLIP_BUCKET_MS) / 60_000;
        break;
      }
    }
    highlights.push({
      label: "Where it slipped",
      text: slipMin !== null ? `Posture dropped after ${slipMin} min` : "It didn't, posture held steady",
    });
  }

  // A correction is a return to good alignment after a sustained bad stretch.
  let corrections = 0;
  let hadBad = false;
  let lastCat: string | null = null;
  for (const r of postureRuns) {
    if (r.cat === "neutral") continue;
    if (r.cat === "bad") hadBad = true;
    if (r.cat === "good" && lastCat === "bad") corrections++;
    lastCat = r.cat;
  }
  highlights.push({
    label: "Corrections",
    text: corrections > 0
      ? `You fixed your posture ${corrections} time${corrections === 1 ? "" : "s"}`
      : hadBad ? "None yet, try resetting as soon as you notice a slouch" : "None needed",
  });

  return highlights;
}

function sharePct(totals: StateTotals, states: string[]): number {
  const total = Object.values(totals).reduce<number>((s, v) => s + (v ?? 0), 0);
  const part = states.reduce((s, k) => s + (totals[k] ?? 0), 0);
  return total > 0 ? Math.round((part / total) * 100) : 0;
}

function signed(n: number): string {
  return n === 0 ? "no change" : `${n > 0 ? "+" : ""}${n}%`;
}

const SHARE_METRICS: { label: string; states: string[]; higherIsBetter: boolean }[] = [
  { label: "Good alignment", states: ["upright"],                     higherIsBetter: true },
  { label: "Forward lean",   states: ["forward_lean"],                higherIsBetter: false },
  { label: "Slouching",      states: ["slouched", "severe"],          higherIsBetter: false },
  { label: "Tilting",        states: ["tilted_left", "tilted_right"], higherIsBetter: false },
];

/**
 * Current vs previous session. Session length shows % change; posture shares
 * show the difference in share of session time (percentage points).
 */
export function compareSessions(
  current: { durationMs: number; stateTotals: StateTotals },
  previous: { durationMs: number; stateTotals: StateTotals },
): SessionComparisonMetric[] {
  const lengthChange = previous.durationMs > 0
    ? Math.round(((current.durationMs - previous.durationMs) / previous.durationMs) * 100)
    : 0;

  return [
    {
      label: "Session length",
      current: fmtMin(current.durationMs),
      previous: fmtMin(previous.durationMs),
      change: signed(lengthChange),
      improved: lengthChange === 0 ? null : lengthChange > 0,
    },
    ...SHARE_METRICS.map((m) => {
      const cur = sharePct(current.stateTotals, m.states);
      const prev = sharePct(previous.stateTotals, m.states);
      const diff = cur - prev;
      return {
        label: m.label,
        current: `${cur}%`,
        previous: `${prev}%`,
        change: signed(diff),
        improved: diff === 0 ? null : (diff > 0) === m.higherIsBetter,
      };
    }),
  ];
}

// ─── s'troll ────────────────────────────────────────────────────────────────
// A s'troll timeline holds walking form states plus "standing_still"; the
// state totals cover walking time only (form isn't read while standing).

const STANDING = "standing_still";

/** End-of-s'troll highlights: walking vs standing, best form streak, longest slouch, corrections. */
export function computeStrollHighlights(segments: PostureSegment[]): SessionHighlight[] {
  if (!segments.length) return [];
  const highlights: SessionHighlight[] = [];

  let walkingMs = 0;
  let standingMs = 0;
  for (const s of segments) {
    if (s.state === STANDING) standingMs += s.endMs - s.startMs;
    else walkingMs += s.endMs - s.startMs;
  }
  highlights.push({
    label: "Walking",
    text: standingMs >= MIN_REPORTABLE_MS
      ? `${fmtMin(walkingMs)} walking, ${fmtMin(standingMs)} standing still`
      : `${fmtMin(walkingMs)} walking`,
  });

  // Standing still is neutral: it neither breaks nor extends a walking-form run.
  const walking = segments.filter((s) => s.state !== STANDING);
  if (!walking.length) return highlights;
  const formRuns = toRuns(walking, (s) => (s === "upright" ? "good" : BAD_STATES.has(s) ? "bad" : "neutral"));

  // A stop (e.g. at a crossing) doesn't end a streak, but only walking time counts towards it.
  const walkedIn = (r: Run) => walking.reduce(
    (sum, s) => sum + Math.max(0, Math.min(s.endMs, r.endMs) - Math.max(s.startMs, r.startMs)), 0);
  const streak = formRuns
    .filter((r) => r.cat === "good")
    .reduce<{ run: Run; ms: number } | null>((best, r) => {
      const ms = walkedIn(r);
      return !best || ms > best.ms ? { run: r, ms } : best;
    }, null);
  if (streak && streak.ms >= MIN_REPORTABLE_MS) {
    highlights.push({
      label: "Best streak",
      text: `${fmtMin(streak.ms)} walking tall, ${fmtClock(streak.run.startMs)}-${fmtClock(streak.run.endMs)}`,
    });
  }

  const slouch = longest(toRuns(walking, (s) => (SLOUCH_STATES.has(s) ? "slouch" : "other")), "slouch");
  highlights.push({
    label: "Longest slouch",
    text: slouch && slouch.endMs - slouch.startMs >= MIN_REPORTABLE_MS
      ? `${fmtMin(slouch.endMs - slouch.startMs)}, starting ${fmtClock(slouch.startMs)}`
      : "None over a minute",
  });

  let corrections = 0;
  let hadBad = false;
  let lastCat: string | null = null;
  for (const r of formRuns) {
    if (r.cat === "neutral") continue;
    if (r.cat === "bad") hadBad = true;
    if (r.cat === "good" && lastCat === "bad") corrections++;
    lastCat = r.cat;
  }
  highlights.push({
    label: "Corrections",
    text: corrections > 0
      ? `You fixed your form ${corrections} time${corrections === 1 ? "" : "s"}`
      : hadBad ? "None yet, try lifting your gaze as soon as you notice a slump" : "None needed",
  });

  return highlights;
}

/**
 * This s'troll vs the previous one: length and walking time as % change, then
 * walking-form shares (of walking time) as the difference in points.
 */
export function compareStrolls(
  current: { durationMs: number; walkingMs: number; stateTotals: StateTotals },
  previous: { durationMs: number; walkingMs: number; stateTotals: StateTotals },
): SessionComparisonMetric[] {
  const pctChange = (cur: number, prev: number) => (prev > 0 ? Math.round(((cur - prev) / prev) * 100) : 0);
  const timeMetric = (label: string, cur: number, prev: number): SessionComparisonMetric => {
    const change = pctChange(cur, prev);
    return { label, current: fmtMin(cur), previous: fmtMin(prev), change: signed(change), improved: change === 0 ? null : change > 0 };
  };
  return [
    timeMetric("s'troll length", current.durationMs, previous.durationMs),
    timeMetric("Walking time", current.walkingMs, previous.walkingMs),
    ...SHARE_METRICS.map((m) => {
      const cur = sharePct(current.stateTotals, m.states);
      const prev = sharePct(previous.stateTotals, m.states);
      const diff = cur - prev;
      return {
        label: m.label,
        current: `${cur}%`,
        previous: `${prev}%`,
        change: signed(diff),
        improved: diff === 0 ? null : (diff > 0) === m.higherIsBetter,
      };
    }),
  ];
}
