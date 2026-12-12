import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useIMUContext } from '../../contexts/IMUContext';
import PressFeedback from '../../components/ui/PressFeedback';
import WalkPostureFigure from '../../components/desk/WalkPostureFigure';
import { BACKWARD_LEAN, POSES } from '../../components/desk/DeskPostureFigure';
import { colours } from '../../../theme/colours';
import { SQUAT_STEPS } from './useSquatTracking';
const DEMOS = [POSES.upright, POSES.forward_lean, BACKWARD_LEAN, POSES.tilted_right, POSES.tilted_left];
export default function SquatCalibration() {
    const { squat, activeMode, bothConnected } = useIMUContext();
    const [editing, setEditing] = useState(false);
    const { restartCalibration } = squat;
    useEffect(() => () => restartCalibration(), [restartCalibration]);
    useEffect(() => { setEditing(false); }, [squat.baseline]);
    const setup = editing || !squat.baseline;
    const disabled = !bothConnected || !squat.available || !squat.loaded || squat.capturing || activeMode !== null;
    return <View style={styles.body}>
    <Text style={styles.title}>s’quat standing calibration</Text>
    <Text style={styles.text}>five standing positions personalise your back-form readings. squat depth is not calibrated yet.</Text>
    {setup ? <>
      <View style={{ height: 260, alignItems: 'center' }}><WalkPostureFigure color={colours.primary} walking={false} pose={DEMOS[squat.step]}/></View>
      <Text style={styles.title}>{squat.step + 1} / 5 · {SQUAT_STEPS[squat.step]}</Text>
      <Text style={styles.text}>keep your feet planted. move into a comfortable position, then hold still while we capture it.</Text>
      <PressFeedback style={[styles.button, disabled && { opacity: 0.4 }]} disabled={disabled} onPress={squat.captureStep}>
        <Text style={styles.buttonText}>{squat.capturing ? 'hold still · capturing…' : 'capture position'}</Text>
      </PressFeedback>
      {squat.step > 0 && <PressFeedback onPress={squat.restartCalibration}><Text style={styles.link}>restart calibration</Text></PressFeedback>}
      {editing && squat.baseline && squat.step === 0 && !squat.capturing && <PressFeedback onPress={() => setEditing(false)}><Text style={styles.link}>done</Text></PressFeedback>}
    </> : <>
      <Text style={styles.text}>✓ calibrated {new Date(squat.baseline!.capturedAt).toLocaleDateString()}</Text>
      <PressFeedback disabled={activeMode !== null} onPress={() => { squat.restartCalibration(); setEditing(true); }}><Text style={styles.link}>re-calibrate</Text></PressFeedback>
    </>}
    {activeMode !== null && <Text style={styles.text}>end your current session before calibrating.</Text>}
    {(!bothConnected || !squat.available) && <Text style={styles.text}>connect both s’pots and wait for live readings.</Text>}
    {squat.error && <Text accessibilityRole="alert" style={styles.error}>{squat.error}</Text>}
  </View>;
}
const styles = StyleSheet.create({ body: { gap: 12 }, title: { fontFamily: 'Agrandir-GrandHeavy', fontSize: 16, color: colours.textPrimary }, text: { fontFamily: 'Agrandir-Regular', fontSize: 14, lineHeight: 21, color: colours.textSecondary }, button: { backgroundColor: colours.primary, borderRadius: 22, padding: 15, alignItems: 'center' }, buttonText: { color: 'white', fontFamily: 'Agrandir-Regular' }, link: { color: colours.primary, textAlign: 'center', padding: 10, fontFamily: 'Agrandir-Regular' }, error: { color: '#A52B29', fontSize: 14 } });
