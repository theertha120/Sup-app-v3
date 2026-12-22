/**
 * s'troll (walk mode) persistence — the walking counterpart of the s'it
 * functions in postureSyncService.ts, writing to stroll_sessions /
 * stroll_daily (supabase/migrations/202612120001_stroll_sessions.sql).
 *
 * Same lifecycle as s'it: startStroll inserts the row, snapshotStroll updates
 * it every 20s and on interruptions (is_completed_session = false), endStroll
 * writes final totals. Each successful save rebuilds that day's row from all
 * its sessions — including ones never completed (app killed), which still hold
 * real time up to their last snapshot.
 */
import { supabase } from "@/src/lib/supabase";
import { DeskPostureState } from "../../components/desk/mockDeskPostureData";
import { toLocalDateKey, localDayRange } from "@/src/lib/dateKey";
import { captureError, createThrottledErrorReporter } from "@/src/lib/sentry";
import type { StateTotals } from "./postureSyncService";

export interface StrollAggregates {
  /** Tracked time (walking + standing still), excluding disconnected time. */
  totalDurationMs: number;
  walkingMs: number;
  standingMs: number;
  /** Walking time per posture state. */
  stateTotals: StateTotals;
  /** Time-weighted instant score while walking (0–100), null if no walking yet. */
  avgInstantScore: number | null;
}

const STALE_SESSION_MS = 30 * 60 * 1000;
const reportSnapshotError = createThrottledErrorReporter();

const ALL_STATES: DeskPostureState[] = [
  "upright", "transition", "forward_lean", "slouched", "severe", "tilted_left", "tilted_right",
];

function fillStateTotals(totals: StateTotals): Record<DeskPostureState, number> {
  const filled = {} as Record<DeskPostureState, number>;
  for (const state of ALL_STATES) filled[state] = Math.round(totals[state] ?? 0);
  return filled;
}

function sessionColumns(agg: StrollAggregates) {
  return {
    total_duration_ms: Math.round(agg.totalDurationMs),
    walking_ms:        Math.round(agg.walkingMs),
    standing_ms:       Math.round(agg.standingMs),
    state_totals:      fillStateTotals(agg.stateTotals),
    avg_instant_score: agg.avgInstantScore === null ? null : Math.round(agg.avgInstantScore * 10) / 10,
  };
}

/** Closes s'trolls left open (app died mid-walk) and rebuilds their days. */
async function closeStaleStrolls(userId: string): Promise<void> {
  try {
    const cutoff = new Date(Date.now() - STALE_SESSION_MS).toISOString();
    const { data: stale, error } = await supabase
      .from("stroll_sessions")
      .select("id, started_at, ended_at")
      .eq("user_id", userId)
      .eq("is_completed_session", false)
      .lt("started_at", cutoff);
    if (error) captureError(error, "stroll-stale-sessions", { stage: "sessions-read" });
    if (error || !stale?.length) return;

    const updates = await Promise.all(stale.map((row) =>
      supabase
        .from("stroll_sessions")
        // ended_at is the last snapshot time, so the duration stays honest.
        .update({ ended_at: row.ended_at ?? row.started_at, is_completed_session: true })
        .eq("id", row.id)));
    const updateError = updates.find((r) => r.error)?.error;
    if (updateError) captureError(updateError, "stroll-stale-sessions", { stage: "sessions-save" });

    const days = new Set(stale.map((row) => toLocalDateKey(new Date(row.started_at))));
    await Promise.all([...days].map((dateKey) => rebuildStrollDaily(userId, dateKey)));
  } catch (e) {
    captureError(e, "stroll-stale-sessions");
  }
}

export async function startStroll(userId: string | null, startedAtMs: number = Date.now()): Promise<string | null> {
  if (!userId) return null;
  try {
    closeStaleStrolls(userId).catch(() => {});
    const { data, error } = await supabase
      .from("stroll_sessions")
      .insert({ user_id: userId, started_at: new Date(startedAtMs).toISOString() })
      .select("id")
      .single();
    if (error || !data) {
      captureError(error ?? new Error("Stroll insert returned no data"), "stroll-session-start");
      return null;
    }
    return data.id as string;
  } catch (e) {
    captureError(e, "stroll-session-start");
    return null;
  }
}

// Keep saves for one session in order so a late snapshot cannot replace End.
const strollWrites = new Map<string, Promise<boolean>>();
function enqueueStrollWrite(id: string, write: () => Promise<boolean>): Promise<boolean> {
  const previous = strollWrites.get(id) ?? Promise.resolve(true);
  const next = previous.catch(() => false).then(write);
  strollWrites.set(id, next);
  void next.finally(() => { if (strollWrites.get(id) === next) strollWrites.delete(id); }).catch(() => {});
  return next;
}

export async function snapshotStroll(strollId: string | null, agg: StrollAggregates): Promise<boolean> {
  if (!strollId) return false;
  const payload = { ...sessionColumns(agg), ended_at: new Date().toISOString(), is_completed_session: false };
  return enqueueStrollWrite(strollId, async () => {
    try {
      const { error } = await supabase.from("stroll_sessions").update(payload)
        .eq("id", strollId).eq("is_completed_session", false);
      if (error) reportSnapshotError(error, "stroll-session-snapshot", { strollId });
      return !error;
    } catch (e) {
      reportSnapshotError(e, "stroll-session-snapshot", { strollId });
      return false;
    }
  });
}

/** Ends at the last tracked save when recovering an interrupted session. */
export async function endStroll(strollId: string | null, agg: StrollAggregates, endedAtMs: number = Date.now()): Promise<boolean> {
  if (!strollId) return false;
  const payload = { ...sessionColumns(agg), ended_at: new Date(endedAtMs).toISOString(), is_completed_session: true };
  return enqueueStrollWrite(strollId, async () => {
    try {
      const { error } = await supabase.from("stroll_sessions").update(payload).eq("id", strollId);
      if (error) captureError(error, "stroll-session-end", { strollId });
      return !error;
    } catch (e) {
      captureError(e, "stroll-session-end", { strollId });
      return false;
    }
  });
}

export interface PreviousStrollSnapshot {
  startedAt: string;
  totalDurationMs: number;
  walkingMs: number;
  /** Walking time per form state. */
  stateTotals: StateTotals;
}

/**
 * The latest completed s'troll that started before `beforeMs` (the current
 * s'troll's start), for the end-of-s'troll comparison. Like s'it's
 * fetchPreviousSession, s'trolls under a minute are skipped. Never throws:
 * null means "nothing to compare with" (also when offline).
 */
export async function fetchPreviousStroll(userId: string | null, beforeMs: number): Promise<PreviousStrollSnapshot | null> {
  if (!userId) return null;
  try {
    const { data, error } = await supabase
      .from("stroll_sessions")
      .select("started_at, total_duration_ms, walking_ms, state_totals")
      .eq("user_id", userId)
      .eq("is_completed_session", true)
      .lt("started_at", new Date(beforeMs).toISOString())
      .gte("total_duration_ms", 60_000)
      .order("started_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) { console.warn("[strollSync] fetchPreviousStroll failed", error); return null; }
    if (!data) return null;
    const totals = data.state_totals;
    return {
      startedAt: data.started_at as string,
      totalDurationMs: Number(data.total_duration_ms ?? 0),
      walkingMs: Number(data.walking_ms ?? 0),
      stateTotals: totals && typeof totals === "object" && !Array.isArray(totals) ? (totals as StateTotals) : {},
    };
  } catch (e) {
    console.warn("[strollSync] fetchPreviousStroll threw", e);
    return null;
  }
}

/**
 * Rebuilds stroll_daily for one phone-local day from every stroll_sessions row
 * that started that day. Recomputed from scratch, so a session that completes
 * later just contributes its final numbers on the next rebuild, never twice.
 */
export async function rebuildStrollDaily(userId: string, dateKey: string): Promise<void> {
  try {
    const { start, end } = localDayRange(dateKey);
    const { data: sessions, error } = await supabase
      .from("stroll_sessions")
      .select("total_duration_ms, walking_ms, standing_ms, state_totals")
      .eq("user_id", userId)
      .gte("started_at", start.toISOString())
      .lt("started_at", end.toISOString());
    if (error) {
      captureError(error, "stroll-daily-rebuild", { dateKey, stage: "sessions-read" });
      return;
    }
    if (!sessions?.length) return;

    const stateTotals: StateTotals = {};
    let totalMs = 0; let walkingMs = 0; let standingMs = 0;
    for (const s of sessions) {
      totalMs    += Number(s.total_duration_ms ?? 0);
      walkingMs  += Number(s.walking_ms ?? 0);
      standingMs += Number(s.standing_ms ?? 0);
      for (const [k, v] of Object.entries((s.state_totals ?? {}) as StateTotals)) {
        const key = k as DeskPostureState;
        stateTotals[key] = (stateTotals[key] ?? 0) + (v ?? 0);
      }
    }
    const goodMs = stateTotals.upright ?? 0;
    const badMs  = Math.max(0, walkingMs - goodMs);

    const { error: upsertError } = await supabase.from("stroll_daily").upsert({
      user_id:              userId,
      date:                 dateKey,
      state_totals:         fillStateTotals(stateTotals),
      total_ms:             Math.round(totalMs),
      walking_ms:           Math.round(walkingMs),
      standing_ms:          Math.round(standingMs),
      avg_score:            walkingMs > 0 ? Math.round((goodMs / walkingMs) * 100) : null,
      good_posture_minutes: Math.round(goodMs / 60_000),
      bad_posture_minutes:  Math.round(badMs / 60_000),
      total_minutes:        Math.round(walkingMs / 60_000),
      session_count:        sessions.length,
      updated_at:           new Date().toISOString(),
    }, { onConflict: "user_id,date" });
    if (upsertError) captureError(upsertError, "stroll-daily-rebuild", { dateKey, stage: "daily-save" });
  } catch (e) {
    captureError(e, "stroll-daily-rebuild", { dateKey });
  }
}
