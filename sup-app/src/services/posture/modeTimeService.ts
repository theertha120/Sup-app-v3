// s'troll and s'quat time per day, so screens that show "tracked time" (Daily
// tab, Stats, Profile) count every mode, not only s'it.
//
// posture_daily.total_desk_ms stays s'it-only: XP reads it as s'it time and
// adds s'troll time itself (xpService), so it must not include the other modes.
// These helpers add `strollMs` / `squatMs` next to it instead, plus each
// day's walking form (stroll_daily.state_totals, ms per state) and s'quat
// form (squat_daily.form_counts, reps per form) for the posture breakdowns.
import { supabase } from "@/src/lib/supabase";
import type { DailyPostureRow, DailyPosturePair, PosturePageRow } from "./postureSyncService";

export type FormTotals = Partial<Record<string, number>>;

export interface ModeTime {
  strollMs: number;
  squatMs: number;
  /** Walking time per form state (ms). */
  strollStates: FormTotals;
  /** s'quat reps per form. */
  squatForms: FormTotals;
}

export type ModeTimeByDate = Map<string, ModeTime>;

const SOURCES = [
  { table: "stroll_daily", column: "total_ms", key: "strollMs", forms: "state_totals", formKey: "strollStates" },
  { table: "squat_daily", column: "total_duration_ms", key: "squatMs", forms: "form_counts", formKey: "squatForms" },
] as const;

/** Only finite, positive numbers from a jsonb object column. */
function formTotals(value: unknown): FormTotals {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: FormTotals = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) out[k] = n;
  }
  return out;
}

const PAGE_SIZE = 1000;

/**
 * s'troll time (stroll_daily.total_ms) and s'quat time
 * (squat_daily.total_duration_ms) per phone-local day, optionally within
 * [from, to] (inclusive). Never throws: a failed table is logged and skipped,
 * so the screen still shows s'it time rather than an error.
 */
export async function fetchModeTimeByDate(
  userId: string | null,
  range: { from?: string; to?: string } = {},
): Promise<ModeTimeByDate> {
  const byDate: ModeTimeByDate = new Map();
  if (!userId) return byDate;

  await Promise.all(SOURCES.map(async ({ table, column, key, forms, formKey }) => {
    try {
      for (let offset = 0; ; offset += PAGE_SIZE) {
        let query = supabase.from(table).select(`date, ${column}, ${forms}`).eq("user_id", userId);
        if (range.from) query = query.gte("date", range.from);
        if (range.to) query = query.lte("date", range.to);
        const { data, error } = await query.order("date", { ascending: true }).range(offset, offset + PAGE_SIZE - 1);
        if (error) {
          console.warn(`[modeTime] ${table} query failed`, error);
          return;
        }
        for (const r of (data ?? []) as Record<string, unknown>[]) {
          const ms = Number(r[column]);
          if (!Number.isFinite(ms) || ms <= 0) continue;
          const date = String(r.date);
          const entry = byDate.get(date) ?? { strollMs: 0, squatMs: 0, strollStates: {}, squatForms: {} };
          entry[key] += ms;
          entry[formKey] = formTotals(r[forms]);
          byDate.set(date, entry);
        }
        if (!data || data.length < PAGE_SIZE) return;
      }
    } catch (e) {
      console.warn(`[modeTime] ${table} query threw`, e);
    }
  }));

  return byDate;
}

/** A day with no s'it: everything empty, so a s'troll- or s'quat-only day still shows. */
export function emptyDailyPostureRow(): DailyPostureRow {
  return {
    avgScore: null, goodPostureMinutes: null, badPostureMinutes: null, totalMinutes: null,
    totalDeskMs: null, sessionCount: null, interventionCount: null, avgShs: null, minShs: null,
    maxCpl: null, supScore: null, xp: 0, stateTotals: null,
  };
}

/** The row fields a day's s'troll / s'quat data fills in. */
function modeFields(m: ModeTime): Pick<DailyPostureRow, "strollMs" | "squatMs" | "strollStateTotals" | "squatFormCounts"> {
  return { strollMs: m.strollMs, squatMs: m.squatMs, strollStateTotals: m.strollStates, squatFormCounts: m.squatForms };
}

/** One day's row with its s'troll / s'quat data added (made from nothing if the day has no s'it). */
export function withModeTime(row: DailyPostureRow | null, modeTime: ModeTime | undefined): DailyPostureRow | null {
  if (!modeTime) return row;
  return { ...(row ?? emptyDailyPostureRow()), ...modeFields(modeTime) };
}

/** Today's and yesterday's rows with their s'troll / s'quat time added. */
export function pairWithModeTime(pair: DailyPosturePair, dateKey: string, prevDateKey: string, modeTime: ModeTimeByDate): DailyPosturePair {
  return {
    today: withModeTime(pair.today, modeTime.get(dateKey)),
    previous: withModeTime(pair.previous, modeTime.get(prevDateKey)),
  };
}

/** A history with each day's s'troll / s'quat time added, plus days that only had those modes; oldest first. */
export function historyWithModeTime(rows: PosturePageRow[], modeTime: ModeTimeByDate): PosturePageRow[] {
  if (!modeTime.size) return rows;
  const seen = new Set<string>();
  const merged = rows.map((row) => {
    seen.add(row.date);
    return withModeTime(row, modeTime.get(row.date)) as PosturePageRow;
  });
  for (const [date, time] of modeTime) {
    if (!seen.has(date)) merged.push({ date, ...emptyDailyPostureRow(), ...modeFields(time) });
  }
  return merged.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** A day's tracked time across s'it, s'troll and s'quat, in ms. */
export function trackedMsOf(row: Pick<DailyPostureRow, "totalDeskMs" | "totalMinutes" | "strollMs" | "squatMs"> | null | undefined): number {
  if (!row) return 0;
  const sitMs = row.totalDeskMs != null ? row.totalDeskMs : (row.totalMinutes ?? 0) * 60_000;
  return Math.max(0, sitMs) + Math.max(0, row.strollMs ?? 0) + Math.max(0, row.squatMs ?? 0);
}
