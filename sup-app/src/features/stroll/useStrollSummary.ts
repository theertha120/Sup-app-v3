// End-of-s'troll summary for the desk screen's s'troll tab: the same card as
// s'it's (replay, XP, s'kipper's message, highlights, vs last s'troll), built
// whenever a s'troll ends (end button, switching mode, or the data stalling)
// via IMUContext.registerStrollEnded. Kept on the phone until the next s'troll
// starts, so it survives an app restart.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useIMUContext, type EndedStroll } from "@/src/contexts/IMUContext";
import { useAuth } from "@/src/contexts/AuthContext";
import { aiProvider } from "@/src/services/ai";
import { fetchPreviousStroll } from "@/src/services/posture/strollSyncService";
import { sessionXp } from "@/src/services/xp/xpRules";
import {
  compareStrolls, computeStrollHighlights,
  type PostureSegment, type SessionComparisonMetric, type SessionHighlight,
} from "@/src/lib/sessionHighlights";
import {
  clearLastSessionSummary, loadLastSessionSummary, saveLastSessionSummary, type StoredSessionSummary,
} from "@/src/services/session/lastSessionSummaryStore";

export const STROLL_SUMMARY_FALLBACK = "nice s'troll! every minute walking tall counts.";

type Color = "green" | "yellow" | "red";

export interface StrollSummaryState {
  replay: { startMs: number; endMs: number; score: number | null; timeline: PostureSegment[] } | null;
  message: string | null;
  color: Color;
  loading: boolean;
  highlights: SessionHighlight[];
  comparison: SessionComparisonMetric[] | null;
}

const EMPTY: StrollSummaryState = { replay: null, message: null, color: "yellow", loading: false, highlights: [], comparison: null };

export function useStrollSummary() {
  const { registerStrollEnded, activeMode } = useIMUContext();
  const { userId } = useAuth();
  const [summary, setSummary] = useState<StrollSummaryState>(EMPTY);

  // s'updates given during the running s'troll, passed to s'kipper at the end.
  const updatesRef = useRef<string[]>([]);
  // Bumped on each new / cleared summary, so a late reply can't land on a newer one.
  const summaryIdRef = useRef(0);
  const storedRef = useRef<StoredSessionSummary | null>(null);
  const userIdRef = useRef(userId);
  userIdRef.current = userId;
  const activeModeRef = useRef(activeMode);
  activeModeRef.current = activeMode;

  const persist = useCallback((patch: Partial<StoredSessionSummary>) => {
    if (!storedRef.current) return;
    storedRef.current = { ...storedRef.current, ...patch };
    if (userIdRef.current) saveLastSessionSummary(userIdRef.current, storedRef.current, "walk");
  }, []);

  const build = useCallback(async (ended: EndedStroll) => {
    const id = ++summaryIdRef.current;
    const uid = userIdRef.current;
    const previousUpdates = updatesRef.current;
    updatesRef.current = [];
    const highlights = computeStrollHighlights(ended.timeline);
    const replay = {
      startMs: ended.startedAt,
      endMs: ended.endedAt,
      // XP this s'troll earned: 5 per full 10 min tracked (docs/xp.md).
      score: sessionXp({ stroll: ended.trackedMs }),
      timeline: ended.timeline,
    };
    storedRef.current = { version: 1, ...replay, highlights, comparison: null, message: null, color: "yellow" };
    persist({});
    setSummary({ replay, highlights, comparison: null, message: null, color: "yellow", loading: true });

    // Comparison is worked out on the phone and shown even if s'kipper can't be reached.
    const previous = await fetchPreviousStroll(uid, ended.startedAt);
    const comparison = previous
      ? compareStrolls(
          { durationMs: ended.trackedMs, walkingMs: ended.walkingMs, stateTotals: ended.stateMs },
          { durationMs: previous.totalDurationMs, walkingMs: previous.walkingMs, stateTotals: previous.stateTotals },
        )
      : null;
    if (id !== summaryIdRef.current) return;
    setSummary((s) => ({ ...s, comparison }));
    persist({ comparison });

    let message = STROLL_SUMMARY_FALLBACK;
    let color: Color = "yellow";
    try {
      const result = await aiProvider.getStrollSummary({
        sessionDurationMs: ended.trackedMs,
        walkingMs: ended.walkingMs,
        standingMs: ended.standingMs,
        stateTotals: ended.stateMs,
        previousUpdates,
        comparison,
        highlights,
      });
      message = result.message || STROLL_SUMMARY_FALLBACK;
      color = result.color;
    } catch {
      // keep the fallback message
    }
    if (id !== summaryIdRef.current) return;
    setSummary((s) => ({ ...s, message, color, loading: false }));
    persist({ message, color });
  }, [persist]);

  useEffect(() => {
    registerStrollEnded((ended) => { void build(ended); });
    return () => registerStrollEnded(null);
  }, [registerStrollEnded, build]);

  const clear = useCallback(() => {
    summaryIdRef.current++;
    storedRef.current = null;
    if (userIdRef.current) clearLastSessionSummary(userIdRef.current, "walk");
    setSummary(EMPTY);
  }, []);

  // A new s'troll replaces the last one's summary and starts a fresh s'update list.
  useEffect(() => {
    if (activeMode === "walk") {
      updatesRef.current = [];
      clear();
    }
  }, [activeMode, clear]);

  // Restore the latest s'troll's summary after an app restart.
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    const idAtStart = summaryIdRef.current;
    (async () => {
      const stored = await loadLastSessionSummary(userId, "walk");
      if (!stored || cancelled) return;
      // Drop it if a newer s'troll was recorded since (e.g. on another phone). Offline → keep it.
      const latest = await fetchPreviousStroll(userId, Date.now());
      if (cancelled) return;
      if (latest && Date.parse(latest.startedAt) >= stored.endMs) {
        clearLastSessionSummary(userId, "walk");
        return;
      }
      // Don't show it over a running s'troll or a summary made while loading.
      if (activeModeRef.current === "walk" || summaryIdRef.current !== idAtStart) return;
      storedRef.current = stored;
      setSummary({
        replay: { startMs: stored.startMs, endMs: stored.endMs, score: stored.score, timeline: stored.timeline },
        highlights: stored.highlights,
        comparison: stored.comparison,
        message: stored.message ?? STROLL_SUMMARY_FALLBACK,
        color: stored.color,
        loading: false,
      });
    })();
    return () => { cancelled = true; };
  }, [userId]);

  /** Records a s'update shown during the running s'troll (for the end summary). */
  const addUpdate = useCallback((text: string) => { updatesRef.current = [...updatesRef.current, text]; }, []);
  /** The s'updates given so far this s'troll (for the next one, so it doesn't repeat them). */
  const updatesSoFar = useCallback(() => updatesRef.current, []);

  return useMemo(() => ({ summary, addUpdate, updatesSoFar }), [summary, addUpdate, updatesSoFar]);
}
