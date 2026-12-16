// Today's goal offers and picked goals for the signed-in user. Picked goals
// complete themselves: their rules are checked against today's check-ins,
// s'it, s'troll and s'quat sessions and exercise
// logs (see goalRules.ts) on every focus of the host screen, when the app
// returns to the foreground, every minute while focused, and right after a
// pick. A new day, or a first s'pot session (which adds the s'it, s'troll and
// s'quat sections), shows up on the next focus.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import * as Notifications from "expo-notifications";
import { useFocusEffect } from "expo-router";
import { useAuth } from "@/src/contexts/AuthContext";
import { toLocalDateKey } from "@/src/lib/dateKey";
import { captureError } from "@/src/lib/sentry";
import { syncDayXp } from "@/src/services/xp/xpService";
import {
  dailyOffers,
  goalSetFor,
  type DailyGoal,
  type GoalOffer,
} from "@/src/lib/goals/dailyGoals";
import {
  evaluateRule,
  ruleSources,
  type GoalDayData,
  type OfferContext,
  type GoalProgress,
} from "@/src/lib/goals/goalRules";
import {
  fetchCheckInSettings,
  fetchCheckInsForDay,
  fetchSessionsForDay,
  fetchStrollsForDay,
  fetchGoalsForDay,
  fetchSquatSessionsForDay,
  fetchWorkoutsForDay,
  hasLoggedPostureSession,
  markGoalsCompleted,
  pickGoal,
  unpickGoal,
} from "@/src/services/goals/dailyGoalsService";
import { fetchDailyPosturePair } from "@/src/services/posture/postureSyncService";

const RECHECK_MS = 60_000;

type Source = ReturnType<typeof ruleSources>[number];

/** Fetches only the sources `goals` need; a failed source is left out (its goals keep their last progress). */
async function fetchDayData(userId: string, dateKey: string, goals: DailyGoal[]) {
  const needed = new Set<Source>(goals.flatMap((g) => ruleSources(g.goal_id)));
  const data: GoalDayData = {
    checkIns: [], sessions: [], workouts: [], strolls: [], squats: [],
    supScore: null, yesterdaySupScore: null, yesterdayDeskMs: null,
  };
  const failed = new Set<Source>();
  const tasks: Promise<void>[] = [];
  const run = (source: Source, work: () => Promise<void>) => {
    if (!needed.has(source)) return;
    tasks.push(work().catch((err) => {
      failed.add(source);
      captureError(err, "daily-goals-data", { source, dateKey });
    }));
  };
  run("checkIns", async () => { data.checkIns = await fetchCheckInsForDay(userId, dateKey); });
  run("sessions", async () => { data.sessions = await fetchSessionsForDay(userId, dateKey); });
  run("workouts", async () => { data.workouts = await fetchWorkoutsForDay(userId, dateKey); });
  run("strolls", async () => { data.strolls = await fetchStrollsForDay(userId, dateKey); });
  run("squats", async () => { data.squats = await fetchSquatSessionsForDay(userId, dateKey); });
  run("daily", async () => {
    const pair = await fetchDailyPosturePair(userId, dateKey);
    data.supScore = pair.today?.supScore ?? null;
    data.yesterdaySupScore = pair.previous?.supScore ?? null;
    data.yesterdayDeskMs = pair.previous?.totalDeskMs ?? null;
  });
  await Promise.all(tasks);
  return { data, failed };
}

export function useDailyGoals() {
  const { userId } = useAuth();
  const [dateKey, setDateKey] = useState(() => toLocalDateKey());
  const [hasHardware, setHasHardware] = useState<boolean | null>(null);
  // What decides which goals can be offered (see ruleFeasible).
  const [settings, setSettings] = useState<OfferContext | null>(null);
  const [goals, setGoals] = useState<DailyGoal[]>([]);
  // Progress for picked, not-yet-completed goals, by daily_goals row id.
  const [progress, setProgress] = useState<Record<string, GoalProgress>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Goal ids / offer ids with a write in flight, so double taps don't double-write.
  const [pending, setPending] = useState<Set<string>>(new Set());
  // Bumped on each load and account switch; stale responses are dropped.
  const loadIdRef = useRef(0);
  const goalsRef = useRef<DailyGoal[]>([]);
  goalsRef.current = goals;
  // The local day `goals` were loaded for; a different day means midnight passed.
  const goalsDayRef = useRef<string | null>(null);
  const checkingRef = useRef(false);
  // A check requested while one is running; run once the current one ends.
  const queuedCheckRef = useRef<{ list: DailyGoal[]; day: string } | null>(null);

  useEffect(() => {
    loadIdRef.current++;
    setGoals([]);
    goalsDayRef.current = null;
    setProgress({});
    setHasHardware(null);
    setSettings(null);
    setPending(new Set());
    setLoading(true);
    setError(null);
  }, [userId]);

  /** Evaluates today's open goals and saves any that are now complete. */
  const checkGoals = useCallback(async (list: DailyGoal[], day: string) => {
    if (!userId) return;
    if (checkingRef.current) { queuedCheckRef.current = { list, day }; return; }
    const open = list.filter((g) => !g.completed_at);
    if (open.length === 0) { setProgress({}); return; }
    checkingRef.current = true;
    const loadId = loadIdRef.current;
    try {
      const { data, failed } = await fetchDayData(userId, day, open);
      if (loadId !== loadIdRef.current) return;
      const next: Record<string, GoalProgress> = {};
      const doneIds: string[] = [];
      for (const goal of open) {
        if (ruleSources(goal.goal_id).some((s) => failed.has(s))) continue;
        const result = evaluateRule(goal.goal_id, data);
        next[goal.id] = result;
        if (result.done) doneIds.push(goal.id);
      }
      setProgress((prev) => ({ ...prev, ...next }));
      if (doneIds.length > 0) {
        const updated = await markGoalsCompleted(userId, doneIds);
        // Completed goals earn XP (10 / 20 / 40 by difficulty) on the goal's day.
        if (updated.length > 0) void syncDayXp(userId, day);
        if (loadId !== loadIdRef.current) return;
        const byId = new Map(updated.map((g) => [g.id, g]));
        setGoals((prev) => prev.map((g) => byId.get(g.id) ?? g));
      }
    } catch (err) {
      captureError(err, "daily-goals-check", { dateKey: day });
    } finally {
      checkingRef.current = false;
      const queued = queuedCheckRef.current;
      queuedCheckRef.current = null;
      if (queued && loadId === loadIdRef.current) void checkGoalsRef.current(queued.list, queued.day);
    }
  }, [userId]);
  const checkGoalsRef = useRef(checkGoals);
  checkGoalsRef.current = checkGoals;

  const load = useCallback(async () => {
    if (!userId) return;
    const loadId = ++loadIdRef.current;
    const today = toLocalDateKey();
    setDateKey(today);
    const [hardware, reminderSettings, dayGoals, permission, daily] = await Promise.allSettled([
      hasLoggedPostureSession(userId),
      fetchCheckInSettings(userId),
      fetchGoalsForDay(userId, today),
      Notifications.getPermissionsAsync(),
      fetchDailyPosturePair(userId, today),
    ]);
    if (loadId !== loadIdRef.current) return;
    if (hardware.status === "fulfilled") setHasHardware(hardware.value);
    else {
      captureError(hardware.reason, "daily-goals-hardware");
      // Keep what we knew; only fall back to the no-hardware set on first load.
      setHasHardware((prev) => prev ?? false);
    }
    // A failed read keeps the last known value, so today's offers don't flip.
    if (reminderSettings.status === "rejected") captureError(reminderSettings.reason, "daily-goals-settings");
    if (daily.status === "rejected") captureError(daily.reason, "daily-goals-yesterday");
    setSettings((prev) => ({
      ...(reminderSettings.status === "fulfilled"
        ? reminderSettings.value
        : { frequency: prev?.frequency ?? null, presets: prev?.presets ?? [] }),
      notificationsAllowed: permission.status === "fulfilled"
        ? permission.value.granted
        : prev?.notificationsAllowed ?? false,
      yesterdaySupScore: daily.status === "fulfilled"
        ? daily.value.previous?.supScore ?? null
        : prev?.yesterdaySupScore ?? null,
      yesterdayDeskMs: daily.status === "fulfilled"
        ? daily.value.previous?.totalDeskMs ?? null
        : prev?.yesterdayDeskMs ?? null,
    }));
    if (dayGoals.status === "fulfilled") {
      setGoals(dayGoals.value);
      goalsDayRef.current = today;
      setError(null);
      void checkGoals(dayGoals.value, today);
    } else {
      captureError(dayGoals.reason, "daily-goals-load", { dateKey: today });
      // Don't show an earlier day's goals as today's.
      if (goalsDayRef.current !== today) { setGoals([]); setProgress({}); goalsDayRef.current = null; }
      setError("couldn't load your goals.");
    }
    setLoading(false);
  }, [userId, checkGoals]);

  // Load on focus; while focused, re-check on foreground and every minute.
  // After midnight (or a failed load) the minute tick reloads instead, so
  // the new day's offers appear and old goals aren't checked against new data.
  useFocusEffect(useCallback(() => {
    void load();
    const recheck = () => {
      const day = goalsDayRef.current;
      if (day !== toLocalDateKey()) void load();
      else void checkGoals(goalsRef.current, day);
    };
    const timer = setInterval(recheck, RECHECK_MS);
    const sub = AppState.addEventListener("change", (state) => { if (state === "active") void load(); });
    return () => { clearInterval(timer); sub.remove(); };
  }, [load, checkGoals]));

  const set = hasHardware == null ? null : goalSetFor(hasHardware);
  const sections = useMemo(
    () => (userId && set && settings ? dailyOffers(userId, dateKey, set, settings) : []),
    [userId, dateKey, set, settings],
  );

  const withPending = useCallback(async (key: string, work: () => Promise<void>) => {
    setPending((prev) => new Set(prev).add(key));
    try {
      await work();
    } finally {
      setPending((prev) => { const next = new Set(prev); next.delete(key); return next; });
    }
  }, []);

  const pick = useCallback(async (offer: GoalOffer) => {
    if (!userId || pending.has(offer.goalId)) return;
    if (goals.some((g) => g.goal_id === offer.goalId)) return;
    // Offers on screen are from an earlier day; show today's instead.
    if (dateKey !== toLocalDateKey()) { void load(); return; }
    const loadId = loadIdRef.current;
    await withPending(offer.goalId, async () => {
      try {
        const goal = await pickGoal(userId, dateKey, offer);
        if (loadId !== loadIdRef.current) return;
        const next = [...goalsRef.current, goal];
        setGoals(next);
        void checkGoals(next, dateKey); // may already be done
      } catch (err) {
        captureError(err, "daily-goals-pick", { goalId: offer.goalId });
        setError("couldn't add that goal. try again.");
        void load(); // e.g. already picked on another device
      }
    });
  }, [userId, dateKey, goals, pending, withPending, load, checkGoals]);

  const unpick = useCallback(async (goal: DailyGoal) => {
    if (!userId || goal.completed_at || pending.has(goal.id)) return;
    const loadId = loadIdRef.current;
    await withPending(goal.id, async () => {
      try {
        await unpickGoal(userId, goal.id);
        if (loadId === loadIdRef.current) setGoals((prev) => prev.filter((g) => g.id !== goal.id));
      } catch (err) {
        captureError(err, "daily-goals-unpick");
        setError("couldn't remove that goal. try again.");
      }
    });
  }, [userId, pending, withPending]);

  const openGoals = useMemo(() => goals.filter((g) => !g.completed_at), [goals]);
  const completedToday = useMemo(() => goals.filter((g) => g.completed_at), [goals]);
  const hasCheckIns = settings != null && settings.frequency != null && settings.presets.length > 0
    && settings.notificationsAllowed;

  return {
    dateKey, sections, goals, openGoals, completedToday, progress, hasCheckIns,
    loading, error, pending, pick, unpick, reload: load,
  };
}

export type DailyGoalsState = ReturnType<typeof useDailyGoals>;
