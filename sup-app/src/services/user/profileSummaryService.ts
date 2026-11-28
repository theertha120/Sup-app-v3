// Another user's profile summary for the popup opened from the leaderboard and
// friends list: the same numbers as the profile tab, read for any user id.
// Reads the same tables the leaderboard already reads for other users
// (profiles, posture_daily).
import { supabase } from "@/src/lib/supabase";
import { toLocalDateKey } from "@/src/lib/dateKey";
import { levelFor, type LevelProgress } from "@/src/services/xp/xpRules";
import { getLocalSupsona } from "./profileService";
import {
  liveStreak,
  overviewStartDate,
  profileOverview,
  type ProfileOverview,
} from "@/src/lib/profileOverview";

export interface ProfileSummary {
  id: string;
  name: string;
  username?: string;
  avatar?: string;
  /** Today's streak (0 if their run has ended since they last opened the app). */
  streak: number;
  level: LevelProgress;
  overview: ProfileOverview;
}

/** Throws on a failed query, so the popup shows an error instead of zeros. */
export async function fetchProfileSummary(userId: string, today: string = toLocalDateKey()): Promise<ProfileSummary> {
  const [profile, daily] = await Promise.all([
    supabase.from("profiles")
      .select("id, name, username, avatar_url, current_streak, last_activity_date, xp_total")
      .eq("id", userId)
      .maybeSingle(),
    supabase.from("posture_daily")
      .select("date, xp, total_desk_ms, session_count")
      .eq("user_id", userId)
      .gte("date", overviewStartDate(today))
      .lte("date", today),
  ]);
  if (profile.error) throw profile.error;
  if (daily.error) throw daily.error;
  const row = profile.data as {
    id: string; name: string | null; username: string | null; avatar_url: string | null;
    current_streak: number | null; last_activity_date: string | null; xp_total: number | null;
  } | null;
  if (!row) throw new Error("Profile not found");

  // The signed-in user's own avatar may only be saved on this phone so far.
  const localAvatar = await getLocalSupsona(userId);
  const rows = ((daily.data ?? []) as { date: string; xp: number | null; total_desk_ms: number | null; session_count: number | null }[])
    .map((d) => ({
      date: d.date,
      xp: Number(d.xp) || 0,
      totalDeskMs: d.total_desk_ms != null ? Number(d.total_desk_ms) : null,
      sessionCount: d.session_count != null ? Number(d.session_count) : null,
    }));

  return {
    id: row.id,
    name: row.name || "",
    username: row.username ?? undefined,
    avatar: localAvatar ?? row.avatar_url ?? undefined,
    streak: liveStreak(row.current_streak, row.last_activity_date, today),
    level: levelFor(Number(row.xp_total) || 0),
    overview: profileOverview(rows, today),
  };
}
