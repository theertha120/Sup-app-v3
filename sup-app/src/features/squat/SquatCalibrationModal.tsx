import React, { useEffect, useState } from 'react';
import { Modal, View, Text, ScrollView, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useReducedMotion } from 'react-native-reanimated';
import PressFeedback from '../../components/ui/PressFeedback';
import { colours } from '../../../theme/colours';
import { UPRIGHT, type Joints } from '../../components/desk/DeskPostureFigure';
import SquatFigure from './SquatFigure';

export interface CalibrationStepView {
  title: string;
  instruction: string;
  hint: string;
  seconds: number;
  pose: Joints;
  squatAmount: number;
  squatDemo?: boolean;
  movementCapture?: boolean;
}
export interface CaptureRow { label: string; value: string }
export interface SavedStepView { capturedAt: string; rows: CaptureRow[] }
interface Props {
  visible: boolean;
  onClose: () => void;
  steps: readonly CalibrationStepView[];
  selected: number;
  onSelect: (index: number) => void;
  results: (SavedStepView | null)[];
  onCapture: () => void;
  onRestart: () => void;
  capturing: boolean;
  countdown: number;
  canCapture: boolean;
  warning: string | null;
  error: string | null;
  liveRows: CaptureRow[];
  liveHint: string;
  complete: boolean;
}

const STEP_COLORS = [colours.primary, '#2E7D32', '#BA7517', '#7B5EA7', '#993C56', '#1D7A6E', '#2E7D32'];

function Demo({ step, color }: { step: CalibrationStepView; color: string }) {
  const [moving, setMoving] = useState(false);
  const reducedMotion = useReducedMotion();
  useEffect(() => {
    setMoving(false);
    if (reducedMotion) return;
    const timer = setInterval(() => setMoving(value => !value), 1600);
    return () => clearInterval(timer);
  }, [step, reducedMotion]);
  const target = moving || reducedMotion;
  return <SquatFigure
    progress={step.squatDemo ? (target ? step.squatAmount : 0) : step.squatAmount}
    pose={target ? step.pose : UPRIGHT}
    duration={900}
    color={color}
  />;
}

export default function SquatCalibrationModal(props: Props) {
  const { visible, onClose, steps, selected, onSelect, results, capturing, countdown,
    canCapture, warning, error, liveRows, liveHint, complete, onCapture, onRestart } = props;
  const [summary, setSummary] = useState(false);
  useEffect(() => { if (visible) setSummary(complete); }, [visible, complete]);
  const step = steps[selected];
  const saved = results[selected];
  const stepColor = STEP_COLORS[selected] ?? colours.primary;
  const choose = (index: number) => { if (!capturing) { setSummary(false); onSelect(index); } };
  return <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
    <View style={s.overlay}>
      <View style={s.sheet} accessibilityViewIsModal>
        <ScrollView contentContainerStyle={s.content} showsVerticalScrollIndicator={false}>
          <View style={s.header}>
            <Text style={s.title}>s’quat calibration</Text>
            <PressFeedback accessibilityLabel="close squat calibration" onPress={onClose} hitSlop={10}>
              <Ionicons name="close" size={24} color={colours.textSecondary} />
            </PressFeedback>
          </View>
          {summary ? <>
            <Ionicons style={s.check} name="checkmark-circle" size={56} color="#4CAF50" />
            <Text style={s.completeTitle}>calibration complete</Text>
            <Text style={s.hint}>your squat references and movement range are saved. these angles describe your sensors, not squat depth.</Text>
            {results.map((result, index) => result && <View key={steps[index].title} style={s.result}>
              <Text style={s.title}>{index + 1}. {steps[index].title}</Text>
              {result.rows.map(row => <View key={row.label} style={s.row}><Text style={s.text}>{row.label}</Text><Text style={s.value}>{row.value}</Text></View>)}
              <Text style={s.hint}>{new Date(result.capturedAt).toLocaleString()}</Text>
            </View>)}
            <View style={s.actions}>
              <PressFeedback style={s.secondary} onPress={() => { onRestart(); setSummary(false); }}><Text style={s.secondaryText}>redo calibration</Text></PressFeedback>
              <PressFeedback style={s.primary} onPress={onClose}><Text style={s.primaryText}>done</Text></PressFeedback>
            </View>
            <Text style={s.hint}>or recalibrate just one step:</Text>
            <View style={s.numbers} accessibilityRole="tablist">
              {steps.map((item,index) => <PressFeedback key={item.title} accessibilityRole="tab"
                accessibilityLabel={`step ${index + 1}: ${item.title}, captured`}
                accessibilityState={{ selected: false }} onPress={() => choose(index)}
                style={[s.number, { borderColor: STEP_COLORS[index] }]}>
                <Text style={[s.numberText, { color: STEP_COLORS[index] }]}>{index + 1}</Text>
              </PressFeedback>)}
            </View>
          </> : <>
            {complete && <PressFeedback onPress={() => setSummary(true)}><Text style={s.link}>back to summary</Text></PressFeedback>}
            <View style={s.dots} accessibilityRole="tablist">
              {steps.map((item,index) => <PressFeedback key={item.title} disabled={capturing} onPress={() => choose(index)}
                accessibilityRole="tab" accessibilityLabel={`step ${index + 1}: ${item.title}${results[index] ? ', captured' : ''}`}
                accessibilityState={{ selected: index === selected, disabled: capturing }} hitSlop={8} style={s.dotTouch}>
                <View style={{ width: results[index] ? 24 : 8, height: 8, borderRadius: 4,
                  backgroundColor: results[index] || index === selected ? STEP_COLORS[index] : '#E0E0E0',
                  opacity: index === selected ? 1 : results[index] ? 0.8 : 0.4 }} />
              </PressFeedback>)}
            </View>
            <Text style={[s.centerTitle, { color: stepColor }]}>step {selected + 1} of {steps.length} — {step.title}</Text>
            <Demo key={selected} step={step} color={stepColor} />
            <Text style={s.instruction}>{step.instruction}</Text>
            <Text style={s.hint}>{step.hint}</Text>
            {(!saved || capturing) && <View style={[s.live, { borderColor: stepColor }]}>
              {capturing && <Text style={[s.liveLabel, { color: stepColor }]}>capturing live angles</Text>}
              {liveRows.map(row => <View key={row.label} style={s.liveReading}>
                <Text style={[s.liveLabel, { color: stepColor }]}>{row.label}</Text>
                <Text style={[s.angle, { color: stepColor }, liveRows.length > 1 && s.compactAngle]}>{row.value}</Text>
              </View>)}
              <Text style={s.liveHint}>{liveHint}</Text>
            </View>}
            {warning && <Text style={s.warning}>{warning}</Text>}
            {error && <Text accessibilityRole="alert" style={s.warning}>{error}</Text>}
            {capturing ? <View style={s.countdown}>
              <Text style={[s.count, { color: stepColor }]}>{countdown}</Text><Text style={s.hint}>{step.movementCapture ? 'keep moving through the squat and return to standing' : 'hold still…'}</Text>
              <PressFeedback onPress={onClose}><Text style={s.link}>cancel and close</Text></PressFeedback>
            </View> : <>
              {saved && <>
                <View style={s.savedBanner}>
                  <Ionicons name="checkmark-circle" size={28} color="#4CAF50" />
                  <View style={{ flex: 1 }}>
                    <Text style={s.savedTitle}>reading saved</Text>
                    <Text style={s.savedHint}>you can move freely now</Text>
                  </View>
                </View>
                <View style={s.result}>
                  {saved.rows.map(row => <View key={row.label} style={s.row}><Text style={s.text}>{row.label}</Text><Text style={s.value}>{row.value}</Text></View>)}
                  <Text style={s.hint}>{new Date(saved.capturedAt).toLocaleString()}</Text>
                </View>
              </>}
              <View style={s.actions}>
                {saved ? <>
                  <PressFeedback disabled={!canCapture} style={[s.secondary, !canCapture && s.disabled]} onPress={onCapture}><Text style={s.secondaryText}>redo this step</Text></PressFeedback>
                  {selected < steps.length - 1 ? <PressFeedback style={[s.primary, s.next]} onPress={() => choose(selected + 1)}><Text style={s.primaryText}>next step →</Text></PressFeedback>
                    : complete && <PressFeedback style={[s.primary, s.next]} onPress={() => setSummary(true)}><Text style={s.primaryText}>view summary</Text></PressFeedback>}
                </> : <>
                  {selected > 0 && <PressFeedback style={s.secondary} onPress={() => choose(selected - 1)}><Text style={s.secondaryText}>back</Text></PressFeedback>}
                  <PressFeedback disabled={!canCapture} onPress={onCapture} style={[s.primary, { backgroundColor: stepColor, flex: 2 }, !canCapture && s.disabled]}>
                    <Text style={s.primaryText}>{step.movementCapture ? `start — squat for ${step.seconds} seconds` : `start — hold for ${step.seconds} seconds`}</Text>
                  </PressFeedback>
                </>}
              </View>
            </>}
          </>}
        </ScrollView>
      </View>
    </View>
  </Modal>;
}
const s = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: '#fff', borderTopLeftRadius: 28, borderTopRightRadius: 28, maxHeight: '92%' },
  content: { padding: 24, paddingBottom: 40, gap: 16 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 },
  title: { fontSize: 16, fontWeight: '700', color: colours.textPrimary },
  centerTitle: { fontSize: 14, fontWeight: '600', textAlign: 'center', letterSpacing: 0.2 },
  completeTitle: { fontSize: 22, fontWeight: '700', color: colours.textPrimary, textAlign: 'center' },
  text: { fontSize: 14, color: colours.textPrimary, flexShrink: 1 },
  instruction: { fontSize: 15, lineHeight: 22, color: colours.textPrimary, textAlign: 'center' },
  hint: { fontSize: 12, lineHeight: 18, color: colours.textSecondary, textAlign: 'center' },
  dots: { flexDirection: 'row', gap: 6, justifyContent: 'center', marginBottom: 4 },
  dotTouch: { paddingVertical: 6 },
  numbers: { flexDirection: 'row', justifyContent: 'center', flexWrap: 'wrap', gap: 8 },
  number: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5 },
  numberText: { fontSize: 14, fontWeight: '700' },
  live: { paddingVertical: 12, paddingHorizontal: 20, borderRadius: 16, borderWidth: 1.5, alignItems: 'center', gap: 8, backgroundColor: 'white' },
  liveReading: { alignItems: 'center', alignSelf: 'stretch' },
  liveLabel: { fontSize: 11, fontWeight: '600', letterSpacing: 0.3 },
  liveHint: { fontSize: 11, color: '#999', marginTop: 2, textAlign: 'center' },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  compactAngle: { fontSize: 22, lineHeight: 30 },
  angle: { fontSize: 48, fontWeight: '800', lineHeight: 56, textAlign: 'center' },
  value: { fontSize: 14, fontWeight: '700', color: colours.primary },
  result: { backgroundColor: '#F5F3FF', borderRadius: 16, padding: 16, gap: 10 },
  savedBanner: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 16, backgroundColor: '#F0FAF4', borderRadius: 14 },
  savedTitle: { fontSize: 15, fontWeight: '700', color: '#2E7D32' },
  savedHint: { fontSize: 12, color: '#4CAF50', marginTop: 2 },
  primary: { flex: 1, minHeight: 50, backgroundColor: colours.primary, paddingVertical: 14, paddingHorizontal: 8, borderRadius: 30, alignItems: 'center', justifyContent: 'center' },
  primaryText: { color: '#fff', fontSize: 14, fontWeight: '700', textAlign: 'center' },
  next: { backgroundColor: '#4CAF50' },
  secondary: { flex: 1, minHeight: 50, paddingVertical: 14, paddingHorizontal: 8, borderRadius: 30, borderWidth: 1.5, borderColor: colours.border, alignItems: 'center', justifyContent: 'center' },
  secondaryText: { fontSize: 14, fontWeight: '600', color: colours.textSecondary, textAlign: 'center' },
  link: { color: colours.primary, fontSize: 13, textAlign: 'center' },
  actions: { flexDirection: 'row', gap: 10, marginTop: 12, alignItems: 'stretch' },
  disabled: { opacity: 0.4 }, warning: { color: '#A34316', backgroundColor: '#FFF3E0', padding: 12, borderRadius: 12 },
  countdown: { alignItems: 'center', gap: 10, paddingVertical: 8 },
  count: { fontSize: 80, fontWeight: '800', lineHeight: 88 },
  check: { alignSelf: 'center', marginTop: 8 },
});
