/**
 * Demo competitors on the "everyone" leaderboard.
 *
 * The app adds 20 made-up users with low XP to the community board, so early
 * real users see a populated board (and usually rank near the top). They exist
 * only in the app: nothing is written to Supabase and they never appear on the
 * friends board. Tapping one opens a made-up profile card (demoProfileSummary)
 * whose numbers match the board.
 *
 * Their XP is fixed for a given day (so refreshing doesn't reshuffle them),
 * changes from day to day, and stays low: 0–25 XP a day, in steps of 5 like
 * real XP (docs/xp.md). A real user doing a 10-minute session and a check-in
 * already earns 15.
 *
 * To remove them: set DEMO_USERS_ENABLED to false.
 */
import type { User } from "@/constants/env";
import { addDaysToDateKey } from "../../lib/dateKey";
import { overviewStartDate, profileOverview } from "../../lib/profileOverview";
import { levelFor } from "../xp/xpRules";
import type { ProfileSummary } from "../user/profileSummaryService";
import { displayName } from "../../utils/displayName";
import {
  FACE_SHAPES, HAIR_COLOURS, HAIR_STYLES, SHIRT_COLOURS, SKIN_TONES, stringifySupsona,
} from "../../components/supsona/supsona";
import { LEADERBOARD_PAGE_SIZE, leaderboardKey, type LeaderboardPage } from "./leaderboardData";
import type { LeaderboardEntry } from "./leaderboardPeriodService";
import type { LeaderboardSource } from "./leaderboardStore";

export const DEMO_USERS_ENABLED = true;

const DEMO_ID_PREFIX = "demo-user-";

const DEMO_USERNAMES = [
  "mira.k", "jonah_w", "priya.s", "leo.m", "ana_r", "kai.t", "zoe.b", "ravi_p", "ellie.j", "sam_o",
  "noor.h", "theo.l", "maya_c", "felix.d", "isla.v", "arjun.n", "chloe_g", "dev.a", "lucy.f", "omar_z",
];

// Typical daily XP; zeros make some of them skip days like real people do.
const DAILY_XP_STEPS = [0, 0, 0, 5, 5, 10, 10, 15, 20, 25];

// Small stable hash (FNV-1a), so a user's XP for a day (and their look) is the same on every phone.
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

const pick = <T,>(options: readonly T[], seed: string): T => options[hash(seed) % options.length];

/** A supsona avatar for a demo user: always the same one for the same user. */
export function demoAvatar(id: string): string {
  return stringifySupsona({
    faceShape: pick(FACE_SHAPES, `${id}:face`),
    hairStyle: pick(HAIR_STYLES, `${id}:hair`),
    hairColour: pick(HAIR_COLOURS, `${id}:hair-colour`),
    skinTone: pick(SKIN_TONES, `${id}:skin`),
    shirtColour: pick(SHIRT_COLOURS, `${id}:shirt`),
  });
}

export const DEMO_USERS: User[] = DEMO_USERNAMES.map((username, i) => {
  const id = `${DEMO_ID_PREFIX}${i + 1}`;
  return { id, name: username, username, avatar: demoAvatar(id), currentStreak: 0, weeklyAvgPoints: 0, lastActivityDate: "" };
});

export const isDemoUser = (id: string | null | undefined) => !!id && id.startsWith(DEMO_ID_PREFIX);

/** A demo user's XP on one local day (YYYY-MM-DD). */
export function demoDailyXp(userId: string, dateKey: string): number {
  return DAILY_XP_STEPS[hash(`${userId}:${dateKey}`) % DAILY_XP_STEPS.length];
}

/** Demo entries (unranked) for a day, or the 7 days ending on it. */
export function demoEntries(period: "day" | "week", dateKey: string): Omit<LeaderboardEntry, "rank">[] {
  const days = period === "day" ? [dateKey] : Array.from({ length: 7 }, (_, i) => addDaysToDateKey(dateKey, -i));
  return DEMO_USERS.map((user) => {
    const daily = days.map((day) => demoDailyXp(user.id, day));
    return { user, xp: daily.reduce((sum, xp) => sum + xp, 0), sessionsCounted: daily.filter((xp) => xp > 0).length };
  });
}

/** Highest XP first, ties by name, ties share a rank (1, 2, 2, 4) like the real board. */
export function rankWithDemoUsers(real: LeaderboardEntry[], demo: Omit<LeaderboardEntry, "rank">[]): LeaderboardEntry[] {
  const sorted = [...real, ...demo].sort((a, b) => b.xp - a.xp || displayName(a.user).localeCompare(displayName(b.user)));
  let rank = 0;
  return sorted.map((entry, i) => {
    if (i === 0 || entry.xp !== sorted[i - 1].xp) rank = i + 1;
    return { ...entry, rank };
  });
}

/**
 * Wraps the real leaderboard source: the "everyone" board gets the demo users
 * merged in and re-ranked. It reads the whole real board (it's small) so ranks
 * stay right across pages; "load more" serves from that same merged list.
 */
export function withDemoUsers(source: LeaderboardSource, userId: string): LeaderboardSource {
  if (!DEMO_USERS_ENABLED) return source;
  const merged = new Map<string, Promise<LeaderboardPage>>();
  return async (query, offset, limit, force, signal) => {
    if (query.scope !== "everyone") return source(query, offset, limit, force, signal);
    const key = leaderboardKey(query);
    let board = offset === 0 ? undefined : merged.get(key);
    if (!board) {
      board = (async () => {
        const first = await source(query, 0, LEADERBOARD_PAGE_SIZE, force, signal);
        const real = [...first.entries];
        while (real.length < first.total) {
          const page = await source(query, real.length, LEADERBOARD_PAGE_SIZE, false, signal);
          if (!page.entries.length) break;
          real.push(...page.entries);
        }
        const entries = rankWithDemoUsers(real, demoEntries(query.period, query.dateKey));
        return { ...first, entries, total: entries.length, ownEntry: entries.find((entry) => entry.user.id === userId) ?? null };
      })();
      merged.set(key, board);
      if (merged.size > 8) merged.delete(merged.keys().next().value!);
      board.catch(() => { if (merged.get(key) === board) merged.delete(key); });
    }
    const page = await board;
    return { ...page, entries: page.entries.slice(offset, offset + limit) };
  };
}

// How a demo day's XP splits up, like real XP (docs/xp.md): 10 for a check-in
// on days of 10 XP or more, the rest from sessions at 5 XP per 10 minutes.
function demoSessionMinutes(xp: number): number {
  const sessionXp = xp >= 10 ? xp - 10 : xp;
  return (sessionXp / 5) * 10;
}

// How far back a demo user's lifetime XP (their level) counts from.
const DEMO_HISTORY_DAYS = 120;

/**
 * The profile card of a demo user: streak, level and overview tiles, all from
 * the same daily XP the leaderboard shows. Nothing is read from Supabase.
 */
export function demoProfileSummary(user: { id: string; name: string; username?: string; avatar?: string }, today: string): ProfileSummary {
  const day = (back: number) => addDaysToDateKey(today, -back);

  // Streak: days in a row with XP, up to today (or yesterday, if nothing yet today).
  let streak = 0;
  for (let back = demoDailyXp(user.id, today) > 0 ? 0 : 1; demoDailyXp(user.id, day(back)) > 0 && back < 365; back++) streak++;

  let lifetimeXp = 0;
  for (let back = 0; back < DEMO_HISTORY_DAYS; back++) lifetimeXp += demoDailyXp(user.id, day(back));

  const rows = [];
  for (let date = overviewStartDate(today); date <= today; date = addDaysToDateKey(date, 1)) {
    const xp = demoDailyXp(user.id, date);
    const minutes = demoSessionMinutes(xp);
    rows.push({ date, xp, totalDeskMs: minutes * 60_000, sessionCount: minutes > 0 ? 1 : 0 });
  }

  return {
    id: user.id,
    name: user.name,
    username: user.username,
    avatar: user.avatar ?? demoAvatar(user.id),
    streak,
    level: levelFor(lifetimeXp),
    overview: profileOverview(rows, today),
  };
}
