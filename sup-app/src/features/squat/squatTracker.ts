import { classifySpinePosture, type ClinicalBaseline, type NeutralOffset, type ParsedIMU, type PostureState } from '../../lib/imuParser';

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
const MOVE_DEG = 6, RETURN_DEG = 5, REVERSE_DEG = 3;
const CONFIRM_MS = 150, MAX_GAP_MS = 1000;
export const angleDelta = (angle: number, zero: number) => ((angle - zero + 540) % 360) - 180;

/** Provisional torso-motion cycles, not a measure of knee angle or squat depth. */
export function createSquatTracker(
  baseline: ClinicalBaseline & { formNeutral?: NeutralOffset; squatExcursion?: number; movementSign?: 1 | -1 },
  options: { returnDeg?: number; confirmMs?: number } = {},
) {
  const returnDeg = options.returnDeg ?? RETURN_DEG;
  const confirmMs = options.confirmMs ?? CONFIRM_MS;
  let phase: SquatPhase = 'standing';
  let cycles: SquatCycle[] = [];
  let lastAt: number | null = null, filtered: number | null = null;
  let startAt = 0, anchor: number | null = null;
  let peak = 0, low = 0, candidateSince: number | null = null;
  let previousForm: PostureState = 'upright';
  let formMs: Partial<Record<PostureState, number>> = {};
  function interrupt() {
    phase = 'standing'; filtered = null; lastAt = null; anchor = null;
    candidateSince = null; formMs = {};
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
    const displayRange = Math.max(MOVE_DEG, baseline.squatExcursion ?? 45);
    // Count changes in the same signal that lowers the figure. Keep the signal
    // unclipped above its display range so a deep hold cannot look like a return.
    const movement = Math.max(0, baseline.movementSign ? filtered * baseline.movementSign : distance);
    const progress = Math.min(1, movement / displayRange);
    // Blend between measured standing and comfortable-squat back references.
    // This prevents the normal change in back orientation from becoming a form fault.
    const formZero = { ...baseline.neutral };
    if (baseline.formNeutral) {
      const formRange = Math.abs((angleDelta(baseline.formNeutral.topRoll, baseline.neutral.topRoll)
        + angleDelta(baseline.formNeutral.bottomRoll, baseline.neutral.bottomRoll)) / 2);
      const formProgress = Math.min(1, Math.max(0, baseline.movementSign ? filtered * baseline.movementSign : distance) / Math.max(MOVE_DEG, formRange));
      for (const key of Object.keys(formZero) as (keyof NeutralOffset)[]) {
        formZero[key] += formProgress * angleDelta(baseline.formNeutral[key], baseline.neutral[key]);
      }
    }
    const adjusted = (imu: ParsedIMU, roll: number, pitch: number): ParsedIMU => ({ ...imu, angle: { ...imu.angle, roll, pitch } });
    const form = classifySpinePosture(
      adjusted(top, angleDelta(top.angle.roll, formZero.topRoll), angleDelta(top.angle.pitch, formZero.topPitch)),
      adjusted(bottom, angleDelta(bottom.angle.roll, formZero.bottomRoll), angleDelta(bottom.angle.pitch, formZero.bottomPitch)),
      { ...baseline, neutral: { topRoll: 0, bottomRoll: 0, topPitch: 0, bottomPitch: 0 } }, previousForm,
    ).state;
    previousForm = form;
    // Learn the starting level from live movement, without an upright gate.
    // Moving up first only updates this level; it never counts as a full rep.
    anchor ??= movement;
    if (phase === 'standing') {
      anchor = Math.min(anchor, movement);
      if (movement - anchor >= MOVE_DEG) {
        candidateSince ??= now;
        if (now - candidateSince >= confirmMs) {
          phase = 'descending';
          startAt = candidateSince; peak = movement; formMs = {}; candidateSince = null;
        }
      } else candidateSince = null;
    } else {
      formMs[form] = (formMs[form] ?? 0) + elapsed;
      const along = movement;
      if (phase === 'descending') {
        peak = Math.max(peak, along);
        if (peak - along >= REVERSE_DEG) {
          candidateSince ??= now;
          if (now - candidateSince >= confirmMs) { phase = 'bottom'; candidateSince = null; low = along; }
        } else candidateSince = null;
      } else if (phase === 'bottom') {
        phase = 'ascending'; low = along;
      } else {
        low = Math.min(low, along);
        // A second lowering before standing invalidates this attempt.
        if (along - low >= MOVE_DEG) interrupt();
        else if (along <= anchor + Math.min(returnDeg, (peak - anchor) / 2)) {
          candidateSince ??= now;
          if (now - candidateSince >= confirmMs) {
            const dominant = (Object.entries(formMs) as [PostureState, number][]).sort((a,b) => b[1]-a[1])[0]?.[0] ?? form;
            cycles = [...cycles, { number: cycles.length + 1, durationMs: now - startAt, form: dominant }];
            phase = 'standing'; anchor = along; candidateSince = null; formMs = {};
          }
        } else candidateSince = null;
      }
    }
    return { phase, excursion: filtered ?? 0, progress, cycles, form, ready: true };
  }
  return { update, interrupt };
}
