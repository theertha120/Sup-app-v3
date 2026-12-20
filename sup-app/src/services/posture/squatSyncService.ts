import { supabase } from '@/src/lib/supabase';
import { POSTURE_LABELS, type PostureState } from '../../lib/imuParser';

export type SquatFormCounts = Partial<Record<PostureState, number>>;
export interface SquatSessionSnapshot {
  id: string;
  userId: string;
  startedAt: number;
  savedAt: number;
  totalDurationMs: number;
  squatCount: number;
  formCounts: SquatFormCounts;
  completed: boolean;
  // Freeze the phone-local start day so an offline retry after travel uses
  // the same day and timestamp boundaries as the original session.
  date: string;
  dayStart: string;
  dayEnd: string;
}

export function filledSquatForms(counts: SquatFormCounts): Record<PostureState, number> {
  return Object.fromEntries(Object.keys(POSTURE_LABELS).map(state =>
    [state, counts[state as PostureState] ?? 0])) as Record<PostureState, number>;
}

/** Stable client IDs make retries safe even if a successful response is lost. */
export async function saveSquatSession(session: SquatSessionSnapshot): Promise<void> {
  const { data, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  if (data.user?.id !== session.userId) throw new Error('Squat session account is not signed in');
  const { error } = await supabase.from('squat_sessions').upsert({
    id: session.id, user_id: session.userId,
    started_at: new Date(session.startedAt).toISOString(),
    ended_at: new Date(session.savedAt).toISOString(),
    total_duration_ms: Math.round(session.totalDurationMs),
    squat_count: session.squatCount,
    form_counts: filledSquatForms(session.formCounts),
    is_completed_session: session.completed,
    updated_at: new Date(session.savedAt).toISOString(),
  }, { onConflict: 'id' });
  if (error) throw error;
}

/** Create one exercise entry per completed session, without overwriting user edits on retry. */
export async function logSquatWorkout(session: SquatSessionSnapshot): Promise<void> {
  if (!session.completed || session.squatCount === 0) return;
  const values: number[] = [];
  for (let remaining = session.squatCount; remaining > 0; remaining -= 10000) values.push(Math.min(remaining, 10000));
  if (values.length > 50) throw new Error('Squat count exceeds exercise log limit');
  const upright = Math.max(0, Math.min(session.squatCount, session.formCounts.upright ?? 0));
  const score = 1 + Math.round(4 * upright / session.squatCount);
  const { error } = await supabase.from('exercise_workouts').upsert({
    id: session.id, user_id: session.userId, performed_on: session.date,
    back_feeling: score, source: 'squat', created_at: new Date(session.savedAt).toISOString(),
    exercises: [{ name: 'Squat', category: 'strength', unit: 'reps', values }],
  }, { onConflict: 'id', ignoreDuplicates: true });
  if (error) throw error;
}

/** Recompute, never increment: retries and replacement snapshots cannot add reps twice. */
export async function rebuildSquatDaily(session: SquatSessionSnapshot): Promise<void> {
  const formCounts = filledSquatForms({});
  let sessionCount = 0, squatCount = 0, totalDurationMs = 0;
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase.from('squat_sessions')
      .select('id, total_duration_ms, squat_count, form_counts')
      .eq('user_id', session.userId)
      .gte('started_at', session.dayStart).lt('started_at', session.dayEnd)
      .order('id', { ascending: true }).range(offset, offset + pageSize - 1);
    if (error) throw error;
    for (const row of data ?? []) {
      sessionCount++;
      squatCount += Number(row.squat_count ?? 0);
      totalDurationMs += Number(row.total_duration_ms ?? 0);
      for (const state of Object.keys(formCounts) as PostureState[]) {
        formCounts[state] += Number(row.form_counts?.[state] ?? 0);
      }
    }
    if ((data?.length ?? 0) < pageSize) break;
  }
  const { error } = await supabase.from('squat_daily').upsert({
    user_id: session.userId, date: session.date,
    session_count: sessionCount, squat_count: squatCount,
    total_duration_ms: Math.round(totalDurationMs), form_counts: formCounts,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'user_id,date' });
  if (error) throw error;
}
