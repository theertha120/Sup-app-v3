import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useIMUContext } from '../../contexts/IMUContext';
import PressFeedback from '../../components/ui/PressFeedback';
import { POSTURE_LABELS } from '../../lib/imuParser';
import { colours } from '../../../theme/colours';
import SquatFigure from './SquatFigure';
import SquatSessionSummary from './SquatSessionSummary';
import SquatUpdate from './SquatUpdate';
import { PHASE_LABELS } from './squatTracker';
import type { useSquatUpdateHistory } from './useSquatUpdateHistory';
export default function SquatModeView({ onStart, sensorReadings, updateHistory, onScrubbingChange }: {
    onStart: () => void;
    sensorReadings?: React.ReactNode;
    updateHistory: ReturnType<typeof useSquatUpdateHistory>;
    onScrubbingChange?: (dragging: boolean) => void;
}) {
    const { squat, activeMode, endMode, bothConnected } = useIMUContext();
    const running = activeMode === 'squat', live = running && squat.available && bothConnected;
    const r = squat.reading, state = live && r ? r.form : 'upright';
    const color = state === 'upright' ? '#4CAF50' : state === 'severe' ? '#F44336' : '#FF9800';
    const canStart = bothConnected && squat.available && !!squat.baseline && squat.loaded;
    return <View style={styles.section}>
    <View style={styles.card}>
      {running && <Text style={styles.title}>{!live ? 'waiting for live readings' : r ? PHASE_LABELS[r.phase] : 'ready'}</Text>}
      <SquatFigure height={240} progress={live && r ? r.progress : 0} state={state} color={live ? color : colours.primary}/>
      {running && <View style={styles.counter}>
        <Text style={styles.count}>{r?.cycles.length ?? 0}</Text>
        <Text style={styles.text}>squats</Text>
      </View>}
      {live && r && <Text style={styles.text}>back form · {POSTURE_LABELS[r.form]}</Text>}
      {!running && <Text style={styles.text}>{!bothConnected ? 'connect both s’pots to begin.' : !squat.baseline ? 'tap ‘calibration needed’ above to calibrate s’quat.' : activeMode ? 'another mode is running. tap ‘switch to s’quat’ to start tracking your squatting posture.' : 'tap ‘start s’quat’ to start tracking your squatting posture.'}</Text>}
    </View>
    {!running && bothConnected && squat.baseline ? <>
      <PressFeedback style={[styles.button, !canStart && { opacity: 0.4 }]} disabled={!canStart} onPress={onStart}><Text style={styles.buttonText}>{activeMode ? 'switch to s’quat' : 'start s’quat'}</Text></PressFeedback>
    </> : null}
    <SquatUpdate active={running} cycles={r?.ready ? r.cycles : []} onUpdate={squat.recordUpdate} onEnd={endMode} updateHistory={updateHistory}
      sensorReadings={sensorReadings}
      summary={!running && (!!r?.cycles.length || squat.coachSummary || squat.replay) ? <SquatSessionSummary cycles={r?.cycles ?? []} coachSummary={squat.coachSummary} replay={squat.replay} onScrubbingChange={onScrubbingChange} /> : null} />
    {!!squat.syncError && <Text style={styles.note}>{squat.syncError}</Text>}
    {!!squat.sessionError && <Text style={styles.note}>{squat.sessionError}</Text>}
  </View>;
}
const styles = StyleSheet.create({ section: { alignSelf: 'stretch', gap: 14, marginBottom: 18 }, card: { padding: 18, borderRadius: 26, backgroundColor: 'white', borderWidth: 1, borderColor: '#E8E1F5', gap: 10 }, title: { fontFamily: 'Agrandir-GrandHeavy', fontSize: 18, color: colours.primary, textAlign: 'center' }, counter: { alignItems: 'center', gap: 0 }, count: { fontSize: 36, lineHeight: 38, fontWeight: '600', fontVariant: ['tabular-nums'], color: colours.primary, textAlign: 'center' }, text: { fontSize: 14, fontFamily: 'Agrandir-Regular', color: colours.textPrimary, lineHeight: 22, textAlign: 'center' }, note: { fontSize: 12, fontFamily: 'Agrandir-Regular', color: colours.textSecondary, lineHeight: 18, textAlign: 'center' }, button: { padding: 16, borderRadius: 24, backgroundColor: colours.primary, alignItems: 'center' }, buttonText: { color: 'white', fontFamily: 'Agrandir-Regular', fontSize: 16 } });
