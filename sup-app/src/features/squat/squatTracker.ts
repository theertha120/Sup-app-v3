import { classifySpinePosture, type ClinicalBaseline, type ParsedIMU, type PostureState } from '../../lib/imuParser';

export type SquatPhase = 'standing' | 'descending' | 'bottom' | 'ascending';
export const PHASE_LABELS: Record<SquatPhase, string> = {
  standing: 'standing', descending: 'lowering', bottom: 'turnaround', ascending: 'rising',
};
export interface SquatCycle { number: number; durationMs: number; form: PostureState }
export interface SquatReading {
  phase: SquatPhase; excursion: number; progress: number; cycles: SquatCycle[];
  form: PostureState; ready: boolean;
}
// Small motion/return bands suppress noise. These are NOT squat-depth criteria.
const MOVE_DEG = 6, RETURN_DEG = 3, REVERSE_DEG = 3;
const CONFIRM_MS = 250, MAX_GAP_MS = 1000;
export const angleDelta = (angle: number, zero: number) => ((angle - zero + 540) % 360) - 180;

/** Provisional torso-motion cycles, not a measure of knee angle or squat depth. */
export function createSquatTracker(baseline: ClinicalBaseline) {
  let phase: SquatPhase = 'standing';
  let cycles: SquatCycle[] = [];
  let lastAt: number | null = null, filtered: number | null = null;
  let armed = false, stillSince: number | null = null, startAt = 0;
  let direction = 1, peak = 0, low = 0, candidateSince: number | null = null;
  let previousForm: PostureState = 'upright';
  let formMs: Partial<Record<PostureState, number>> = {};
  function interrupt() {
    phase = 'standing'; filtered = null; lastAt = null; armed = false;
    stillSince = null; candidateSince = null; formMs = {};
  }
  function update(top: ParsedIMU, bottom: ParsedIMU, now: number): SquatReading {
    const dt = lastAt === null ? 0 : now - lastAt;
    if (dt < 0 || dt > MAX_GAP_MS) interrupt();
    const elapsed = lastAt === null ? 0 : Math.min(200, now - lastAt);
    lastAt = now;
    // Correct each sensor before combining; handle the +/-180 degree wrap.
    const tr = angleDelta(top.angle.roll, baseline.neutral.topRoll);
    const br = angleDelta(bottom.angle.roll, baseline.neutral.bottomRoll);
    const raw = (tr + br) / 2;
    filtered = filtered === null ? raw : filtered + (1 - Math.exp(-elapsed / 120)) * (raw - filtered);
    const distance = Math.abs(filtered);
    const adjusted = (imu: ParsedIMU, roll: number, pitch: number): ParsedIMU => ({ ...imu, angle: { ...imu.angle, roll, pitch } });
    const form = classifySpinePosture(
      adjusted(top, tr, angleDelta(top.angle.pitch, baseline.neutral.topPitch)),
      adjusted(bottom, br, angleDelta(bottom.angle.pitch, baseline.neutral.bottomPitch)),
      { ...baseline, neutral: { topRoll: 0, bottomRoll: 0, topPitch: 0, bottomPitch: 0 } }, previousForm,
    ).state;
    previousForm = form;
    if (!armed) {
      if (distance <= RETURN_DEG) {
        stillSince ??= now;
        if (now - stillSince >= CONFIRM_MS) armed = true;
      } else stillSince = null;
    } else if (phase === 'standing') {
      if (distance >= MOVE_DEG) {
        candidateSince ??= now;
        if (now - candidateSince >= CONFIRM_MS) {
          phase = 'descending'; direction = Math.sign(filtered) || 1;
          startAt = candidateSince; peak = distance; formMs = {}; candidateSince = null;
        }
      } else candidateSince = null;
    } else {
      formMs[form] = (formMs[form] ?? 0) + elapsed;
      const along = direction * filtered;
      if (phase === 'descending') {
        peak = Math.max(peak, along);
        if (peak - along >= REVERSE_DEG) {
          candidateSince ??= now;
          if (now - candidateSince >= CONFIRM_MS) { phase = 'bottom'; candidateSince = null; low = along; }
        } else candidateSince = null;
      } else if (phase === 'bottom') {
        phase = 'ascending'; low = along;
      } else {
        low = Math.min(low, along);
        // A second lowering before standing invalidates this attempt.
        if (along - low >= MOVE_DEG) interrupt();
        else if (distance <= RETURN_DEG) {
          candidateSince ??= now;
          if (now - candidateSince >= CONFIRM_MS) {
            const dominant = (Object.entries(formMs) as [PostureState, number][]).sort((a,b) => b[1]-a[1])[0]?.[0] ?? form;
            cycles = [...cycles, { number: cycles.length + 1, durationMs: now - startAt, form: dominant }];
            phase = 'standing'; candidateSince = null; formMs = {};
          }
        } else candidateSince = null;
      }
    }
    return { phase, excursion: filtered ?? 0, progress: Math.min(1, distance / 45), cycles, form, ready: armed };
  }
  return { update, interrupt };
}
