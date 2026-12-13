import type { ClinicalBaseline, NeutralOffset, ParsedIMU } from '../../lib/imuParser';
import { angleDelta } from './squatTracker';

export const SQUAT_STEPS = [
  'stand tall', 'comfortable squat', 'forward lean in squat', 'backward lean in squat',
  'right lean in squat', 'left lean in squat', 'squat down and stand up',
] as const;
export const SQUAT_CAPTURE_MS = [3000, 3000, 3000, 3000, 3000, 3000, 12000] as const;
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
  const invalidateFrom = index === 0 ? 1 : index === 1 ? 2 : index < 6 ? 6 : 7;
  for (let i = invalidateFrom; i < next.length; i++) next[i] = null;
  return next;
}
export function calibrationPrerequisite(records: SquatCaptures, index: number): string | null {
  if (index > 0 && !records[0]) return 'capture your standing reference first.';
  if (index > 1 && !records[1]) return 'capture your comfortable squat reference first.';
  if (index === 6 && records.slice(0, 6).some(value => !value)) return 'complete steps 1–6 before capturing your squat movement.';
  return null;
}
/** Can also construct a temporary baseline before the final movement capture. */
export function buildSquatBaseline(records: SquatCaptures): SquatBaseline | null {
  if (records.slice(0, 6).some(value => !value)) return null;
  const standing = records[0]!.angles, zero = records[1]!.angles;
  const values = records.map(record => record ? squatAngles(record.angles, standing, zero) : null);
  const forward = values[2]!.sagittal, right = values[4]!.lateral;
  const excursion = records[6]?.excursion ?? values[1]!.excursion;
  return {
    neutral: standing, formNeutral: zero,
    maxForwardDeg: Math.abs(forward), maxBackwardDeg: Math.abs(values[3]!.sagittal),
    maxRightDeg: Math.abs(right), maxLeftDeg: Math.abs(values[5]!.lateral),
    sagittalSign: forward < 0 ? -1 : 1, lateralSign: right < 0 ? -1 : 1,
    squatExcursion: Math.abs(excursion), movementSign: excursion < 0 ? -1 : 1,
    capturedAt: records[6]?.capturedAt ?? records[5]!.capturedAt,
    captures: records.filter((record): record is SquatCapture => record !== null),
  };
}
export function validSquatBaseline(value: unknown): value is SquatBaseline {
  if (!value || typeof value !== 'object') return false;
  const b = value as SquatBaseline;
  const validAngles = (angles: NeutralOffset) => angles && ['topRoll','bottomRoll','topPitch','bottomPitch'].every(key => Number.isFinite(angles[key as keyof NeutralOffset]));
  return !!(validAngles(b.neutral) && validAngles(b.formNeutral)
    && Number.isFinite(b.squatExcursion) && b.squatExcursion >= 6 && [1,-1].includes(b.movementSign)
    && [1,-1].includes(b.sagittalSign!) && [1,-1].includes(b.lateralSign!)
    && [b.maxForwardDeg,b.maxBackwardDeg,b.maxRightDeg,b.maxLeftDeg].every(Number.isFinite)
    && Array.isArray(b.captures) && b.captures.length === 7
    && b.captures.every(c => c && validAngles(c.angles) && Number.isFinite(Date.parse(c.capturedAt)))
    && Number.isFinite(b.captures[6].excursion) && (b.captures[6].cycles ?? 0) >= 1);
}
