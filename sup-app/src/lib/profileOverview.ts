// Overview numbers for the profile tab, worked out from the user's
// posture_daily history (PostureHistoryContext), with s'troll / s'quat time
// added per day (modeTimeService). Pure: no data access.
import { addDaysToDateKey } from "./dateKey";

/** The posture_daily fields the overview reads (a subset of PosturePageRow). */
export interface OverviewRow {
  date: string; // YYYY-MM-DD, phone-local
  xp: number;
  totalDeskMs: number | null;
  sessionCount: number | null;
  /** s'troll and s'quat time that day, in ms (not in posture_daily; added from stroll_daily / squat_daily). */
  strollMs?: number;
  squatMs?: number;
}

export interface ProfileOverview {
  /** XP earned in the last 7 days including today (the leaderboard's "week"). */
  weekXp: number;
  /** Days this calendar month that earned any XP (session, check-in, workout or goal). */
  activeDaysThisMonth: number;
  /** Days this calendar month with at least one tracked s'it, s'troll or s'quat s'ession. */
  sessionDaysThisMonth: number;
  /** Tracked s'it + s'troll + s'quat time this calendar month, in ms. */
  trackedMsThisMonth: number;
  /** Days of this month so far, including today. */
  daysSoFarThisMonth: number;
}

/**
 * The streak as of today. profiles.current_streak only changes when that user
 * opens the app, so someone who hasn't opened it since before yesterday still
 * has their old number stored; their run is actually over (0).
 */
export function liveStreak(currentStreak: number | null | undefined, lastActivityDate: string | null | undefined, today: string): number {
  const streak = positive(currentStreak);
  if (!streak || !lastActivityDate) return 0;
  return lastActivityDate >= addDaysToDateKey(today, -1) ? Math.floor(streak) : 0;
}

/** The earliest date profileOverview reads: the start of the week or the month, whichever is first. */
export function overviewStartDate(today: string): string {
  const weekStart = addDaysToDateKey(today, -6);
  const monthStart = `${today.slice(0, 8)}01`;
  return weekStart < monthStart ? weekStart : monthStart;
}

const positive =(n: number | null | undefined) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0);

export function profileOverview(rows: OverviewRow[], today: string): ProfileOverview {
  const weekStart = addDaysToDateKey(today, -6);
  const monthStart = `${today.slice(0, 8)}01`;
  let weekXp = 0;
  let activeDaysThisMonth = 0;
  let sessionDaysThisMonth = 0;
  let trackedMsThisMonth = 0;
  for (const row of rows) {
    if (row.date > today) continue;
    const xp = positive(row.xp);
    if (row.date >= weekStart) weekXp += xp;
    if (row.date < monthStart) continue;
    if (xp > 0) activeDaysThisMonth++;
    const trackedMs = positive(row.totalDeskMs) + positive(row.strollMs) + positive(row.squatMs);
    if (trackedMs > 0 || positive(row.sessionCount) > 0) sessionDaysThisMonth++;
    trackedMsThisMonth += trackedMs;
  }
  return {
    weekXp,
    activeDaysThisMonth,
    sessionDaysThisMonth,
    trackedMsThisMonth,
    daysSoFarThisMonth: Number(today.slice(8, 10)),
  };
}
