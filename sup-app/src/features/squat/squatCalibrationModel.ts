import { DEFAULT_LATERAL_SIGN, type ClinicalBaseline, type NeutralOffset, type ParsedIMU } from '../../lib/imuParser';
import { angleDelta } from './squatTracker';

// Backward and side (right / left) leans were dropped. The forward lean stays:
// its sign gives the s'pots' front-to-back orientation. With no side lean, the
// side-to-side orientation uses DEFAULT_LATERAL_SIGN.
export const SQUAT_STEPS = [
  'stand tall', 'comfortable squat', 'forward lean in squat', 'squat down and stand up',
] as const;
/** Step indexes, so the capture code never relies on bare numbers. */
export const SQUAT_STEP = { standing: 0, squat: 1, forward: 2, movement: 3 } as const;
export const SQUAT_CAPTURE_MS = [3000, 3000, 3000, 12000] as const;
export interface SquatCapture {
  angles: NeutralOffset;
  capturedAt: string;
  excursion?: number;
  cycles?: number;
}
export type SquatCaptures = (SquatCapture | null)[];
export interface SquatBaseline extends ClinicalBaseline {
  formNeutral: NeutralOffset;
  squatExcursion: number;
  movementSign: 1 | -1;
  captures: SquatCapture[];
}
export interface SquatSample { top: ParsedIMU; bottom: ParsedIMU; at: number }
export const emptySquatCaptures = (): SquatCaptures => SQUAT_STEPS.map(() => null);
export function readAngles(top: ParsedIMU, bottom: ParsedIMU): NeutralOffset {
  return { topRoll: top.angle.roll, bottomRoll: bottom.angle.roll, topPitch: top.angle.pitch, bottomPitch: bottom.angle.pitch };
}
export function meanSquatAngles(samples: SquatSample[]): NeutralOffset {
  const values = samples.map(s => readAngles(s.top, s.bottom));
  const mean = (key: keyof NeutralOffset) => {
    const first = values[0][key];
    return first + values.reduce((sum, value) => sum + angleDelta(value[key], first), 0) / values.length;
  };
  return { topRoll: mean('topRoll'), bottomRoll: mean('bottomRoll'), topPitch: mean('topPitch'), bottomPitch: mean('bottomPitch') };
}
export function stableSquatHold(samples: SquatSample[], mean: NeutralOffset): boolean {
  return (Object.keys(mean) as (keyof NeutralOffset)[]).every(key =>
    Math.sqrt(samples.reduce((sum, s) => sum + angleDelta(readAngles(s.top, s.bottom)[key], mean[key]) ** 2, 0) / samples.length) < 3);
}
export function squatAngles(angles: NeutralOffset, standing: NeutralOffset, formZero = standing) {
  return {
    excursion: (angleDelta(angles.topRoll, standing.topRoll) + angleDelta(angles.bottomRoll, standing.bottomRoll)) / 2,
    sagittal: angleDelta(angles.topRoll, formZero.topRoll) - angleDelta(angles.bottomRoll, formZero.bottomRoll),
    lateral: angleDelta(angles.topPitch, formZero.topPitch) - angleDelta(angles.bottomPitch, formZero.bottomPitch),
  };
}
/** Re-zeroing changes dependent measurements; never mix old and new reference frames. */
export function replaceSquatCapture(records: SquatCaptures, index: number, record: SquatCapture): SquatCaptures {
  const next = [...records];
  next[index] = record;
  const { standing, squat, movement } = SQUAT_STEP;
  // Re-zeroing standing or the squat invalidates everything measured from it;
  // a new forward lean invalidates the movement capture built on it.
  const invalidateFrom = index === standing ? squat : index === squat ? squat + 1 : index < movement ? movement : movement + 1;
  for (let i = invalidateFrom; i < next.length; i++) next[i] = null;
  return next;
}
export function calibrationPrerequisite(records: SquatCaptures, index: number): string | null {
  if (index > SQUAT_STEP.standing && !records[SQUAT_STEP.standing]) return 'capture your standing reference first.';
  if (index > SQUAT_STEP.squat && !records[SQUAT_STEP.squat]) return 'capture your comfortable squat reference first.';
  if (index === SQUAT_STEP.movement && records.slice(0, SQUAT_STEP.movement).some(value => !value)) {
    return `complete steps 1–${SQUAT_STEP.movement} before capturing your squat movement.`;
  }
  return null;
}
/** Can also construct a temporary baseline before the final movement capture. */
export function buildSquatBaseline(records: SquatCaptures): SquatBaseline | null {
  const { standing: S, squat: Q, forward: F, movement: M } = SQUAT_STEP;
  if (records.slice(0, M).some(value => !value)) return null;
  const standing = records[S]!.angles, zero = records[Q]!.angles;
  const forward = squatAngles(records[F]!.angles, standing, zero).sagittal;
  const excursion = records[M]?.excursion ?? squatAngles(zero, standing, zero).excursion;
  return {
    neutral: standing, formNeutral: zero,
    maxForwardDeg: Math.abs(forward),
    sagittalSign: forward < 0 ? -1 : 1, lateralSign: DEFAULT_LATERAL_SIGN,
    squatExcursion: Math.abs(excursion), movementSign: excursion < 0 ? -1 : 1,
    capturedAt: records[M]?.capturedAt ?? records[F]!.capturedAt,
    captures: records.filter((record): record is SquatCapture => record !== null),
  };
}
/**
 * Baselines saved by older flows are converted to the 4-step shape, so nobody
 * has to recalibrate: the 7-step flow (back / right / left leans at indexes
 * 3–5) and the 5-step flow (right lean at index 3). Their detected side-to-side
 * orientation (lateralSign) is kept. Anything else is returned unchanged for
 * validSquatBaseline to judge.
 */
export function upgradeSquatBaseline(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  const b = value as SquatBaseline & { maxBackwardDeg?: number };
  if (!Array.isArray(b.captures)) return value;
  const keep = b.captures.length === 7 ? [0, 1, 2, 6] : b.captures.length === 5 ? [0, 1, 2, 4] : null;
  if (!keep) return value;
  const { maxBackwardDeg: _back, maxRightDeg: _right, maxLeftDeg: _left, ...rest } = b;
  return { ...rest, captures: keep.map(i => b.captures[i]) };
}
export function validSquatBaseline(value: unknown): value is SquatBaseline {
  if (!value || typeof value !== 'object') return false;
  const b = value as SquatBaseline;
  const M = SQUAT_STEP.movement;
  const validAngles = (angles: NeutralOffset) => angles && ['topRoll','bottomRoll','topPitch','bottomPitch'].every(key => Number.isFinite(angles[key as keyof NeutralOffset]));
  return !!(validAngles(b.neutral) && validAngles(b.formNeutral)
    && Number.isFinite(b.squatExcursion) && b.squatExcursion >= 6 && [1,-1].includes(b.movementSign)
    && [1,-1].includes(b.sagittalSign!) && [1,-1].includes(b.lateralSign!)
    && Number.isFinite(b.maxForwardDeg)
    && Array.isArray(b.captures) && b.captures.length === SQUAT_STEPS.length
    && b.captures.every(c => c && validAngles(c.angles) && Number.isFinite(Date.parse(c.capturedAt)))
    && Number.isFinite(b.captures[M].excursion) && (b.captures[M].cycles ?? 0) >= 1);
}
