import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useIMUContext } from '../../contexts/IMUContext';
import PressFeedback from '../../components/ui/PressFeedback';
import { UPRIGHT, FORWARD_LEAN, BACKWARD_LEAN, TILTED_RIGHT, TILTED_LEFT } from '../../components/desk/DeskPostureFigure';
import { colours } from '../../../theme/colours';
import SquatFigure from './SquatFigure';
import SquatCalibrationModal, { type CalibrationStepView, type CaptureRow } from './SquatCalibrationModal';
import { SQUAT_STEPS, SQUAT_CAPTURE_MS, squatAngles, readAngles, calibrationPrerequisite, type SquatCaptures } from './squatCalibrationModel';

const REST_HINT = 'use a comfortable squat, not your deepest one. stand up and rest between captures. keep each lean gentle.';
export const SQUAT_CALIBRATION_VIEWS: readonly CalibrationStepView[] = [
  { title: SQUAT_STEPS[0], instruction: 'stand tall with your arms relaxed. hold still while we record your standing reference.', hint: 'this is the position you return to at the end of each movement.', seconds: 3, pose: UPRIGHT, squatAmount: 0 },
  { title: SQUAT_STEPS[1], instruction: 'lower into a comfortable squat with your usual good back posture. hold there, then tap start.', hint: REST_HINT, seconds: 3, pose: UPRIGHT, squatAmount: 0.75, squatDemo: true },
  { title: SQUAT_STEPS[2], instruction: 'return to the same comfortable squat. gently round your upper back forward, then hold for the capture.', hint: REST_HINT, seconds: 3, pose: FORWARD_LEAN, squatAmount: 0.75 },
  { title: SQUAT_STEPS[3], instruction: 'in your comfortable squat, gently extend your upper back backward. hold that small change for the capture.', hint: REST_HINT, seconds: 3, pose: BACKWARD_LEAN, squatAmount: 0.75 },
  { title: SQUAT_STEPS[4], instruction: 'in your comfortable squat, gently lean your upper body to the right. keep both feet planted and hold for the capture.', hint: REST_HINT, seconds: 3, pose: TILTED_RIGHT, squatAmount: 0.75 },
  { title: SQUAT_STEPS[5], instruction: 'in your comfortable squat, gently lean your upper body to the left. keep both feet planted and hold for the capture.', hint: REST_HINT, seconds: 3, pose: TILTED_LEFT, squatAmount: 0.75 },
  { title: SQUAT_STEPS[6], instruction: 'stand for a second, squat down comfortably once, then stand up and pause. you have 12 seconds to complete the movement.', hint: 'we capture your movement direction and angle range, without setting a required squat depth.', seconds: SQUAT_CAPTURE_MS[6] / 1000, pose: UPRIGHT, squatAmount: 0.85, squatDemo: true, movementCapture: true },
];
const degrees = (value: number) => `${value.toFixed(1)}°`;
export function capturedSquatRows(records: SquatCaptures, index: number): CaptureRow[] {
  const record = records[index];
  if (!record) return [];
  const angles = record.angles;
  if (index === 0) return [
    { label: 'top roll / pitch', value: `${degrees(angles.topRoll)} / ${degrees(angles.topPitch)}` },
    { label: 'bottom roll / pitch', value: `${degrees(angles.bottomRoll)} / ${degrees(angles.bottomPitch)}` },
  ];
  const values = squatAngles(angles, records[0]!.angles, records[1]?.angles);
  if (index === 6) return [
    { label: 'torso movement range', value: degrees(Math.abs(record.excursion!)) },
    { label: 'down-and-up cycles captured', value: String(record.cycles) },
  ];
  if (index === 1) return [
    { label: 'torso change from standing', value: degrees(Math.abs(values.excursion)) },
    { label: 'top / bottom roll', value: `${degrees(angles.topRoll)} / ${degrees(angles.bottomRoll)}` },
  ];
  return [{ label: index < 4 ? 'back angle from squat reference' : 'side angle from squat reference', value: degrees(Math.abs(index < 4 ? values.sagittal : values.lateral)) }];
}
/** The guided s'quat calibration pop-up — opened from s'pot setup and from the desk page's s'quat tab. */
export function SquatCalibrationFlow({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { squat, activeMode, bothConnected, topSensor, bottomSensor } = useIMUContext();
  const { cancelCapture } = squat;
  useEffect(() => () => cancelCapture(), [cancelCapture]);
  const close = () => { cancelCapture(); onClose(); };
  const canRead = bothConnected && squat.available;
  const prerequisite = calibrationPrerequisite(squat.captures, squat.step);
  const warning = activeMode !== null ? 'end your current session before calibrating.'
    : !canRead ? 'connect both s’pots and wait for live readings.' : prerequisite;
  const canCapture = !warning && squat.loaded && !squat.capturing;
  let liveRows: CaptureRow[] = [{ label: 'sensor angles', value: '—' }];
  let liveHint = 'waiting for both s’pots';
  if (canRead && topSensor.latest && bottomSensor.latest) {
    const angles = readAngles(topSensor.latest, bottomSensor.latest);
    const standing = squat.captures[0]?.angles;
    const zero = squat.captures[1]?.angles;
    if (squat.step === 0 || !standing) {
      liveRows = [
        { label: 'top roll / pitch', value: `${degrees(angles.topRoll)} / ${degrees(angles.topPitch)}` },
        { label: 'bottom roll / pitch', value: `${degrees(angles.bottomRoll)} / ${degrees(angles.bottomPitch)}` },
      ];
      liveHint = 'current sensor orientation';
    } else {
      const values = squatAngles(angles, standing, zero);
      const movement = squat.step === 1 || squat.step === 6;
      liveRows = [{ label: movement ? 'torso change' : squat.step < 4 ? 'back angle' : 'side angle',
        value: degrees(Math.abs(movement ? values.excursion : squat.step < 4 ? values.sagittal : values.lateral)) }];
      liveHint = movement ? 'from your standing reference · not a depth measurement' : zero ? 'from your comfortable squat reference' : 'capture step 2 for a squat reference';
    }
  }
  return <SquatCalibrationModal visible={visible} onClose={close} steps={SQUAT_CALIBRATION_VIEWS}
      selected={squat.step} onSelect={squat.selectStep}
      results={squat.captures.map((record,index) => record ? { capturedAt: record.capturedAt, rows: capturedSquatRows(squat.captures,index) } : null)}
      onCapture={() => squat.captureStep(squat.step)} onRestart={squat.restartCalibration}
      capturing={squat.capturing} countdown={squat.countdown} canCapture={!!canCapture}
      warning={warning} error={squat.error} liveRows={liveRows} liveHint={liveHint} complete={squat.complete} />;
}
export default function SquatCalibration() {
  const { squat } = useIMUContext();
  const [visible, setVisible] = useState(false);
  return <View style={s.body}>
    <Text style={s.description}>7-step calibration: your standing reference, back-form positions in a comfortable squat, and your squat movement, so s’up can follow you lowering and rising.</Text>
    <View style={s.overview}>
      <View style={s.figure}><SquatFigure progress={0.75} color={colours.primary} /></View>
      <View style={s.list}>
        {SQUAT_STEPS.map((title,index) => <View key={title} style={s.checkRow}>
          <Ionicons name={squat.captures[index] ? 'checkmark-circle' : 'ellipse-outline'} size={14} color={squat.captures[index] ? '#4CAF50' : '#ccc'} />
          <Text style={s.item}>{title}</Text>
        </View>)}
      </View>
    </View>
    <PressFeedback style={[s.button, squat.complete && { backgroundColor: colours.primary }]} onPress={() => setVisible(true)}>
      <Ionicons name="sync-outline" size={16} color={squat.complete ? '#fff' : colours.primary} />
      <Text style={[s.buttonText, squat.complete && { color: '#fff' }]}>{squat.complete ? 'review / re-calibrate' : 'calibrate now'}</Text></PressFeedback>
    {squat.baseline && <Text style={s.note}>✓ calibrated {new Date(squat.baseline.capturedAt).toLocaleString()}</Text>}
    <SquatCalibrationFlow visible={visible} onClose={() => setVisible(false)} />
  </View>;
}
const s = StyleSheet.create({
  body: { gap: 14 }, description: { fontSize: 13, lineHeight: 19, color: colours.textSecondary, fontFamily: 'Agrandir-Regular' },
  overview: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  figure: { width: 100, height: 145, alignItems: 'center', justifyContent: 'center', transform: [{ scale: 0.5 }] },
  list: { flex: 1, gap: 6 },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  item: { flex: 1, fontSize: 12, color: colours.textPrimary, fontFamily: 'Agrandir-Regular' },
  button: { flexDirection: 'row', gap: 6, borderWidth: 1.5, borderColor: colours.primary, borderRadius: 20, paddingVertical: 8, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center' },
  buttonText: { fontSize: 13, fontWeight: '600', color: colours.primary, fontFamily: 'Agrandir-Regular' },
  note: { color: '#4CAF50', fontSize: 11, fontWeight: '600', fontFamily: 'Agrandir-Regular', textAlign: 'center' },
});
