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

function Demo({ step }: { step: CalibrationStepView }) {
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
    color={colours.primary}
  />;
}

export default function SquatCalibrationModal(props: Props) {
  const { visible, onClose, steps, selected, onSelect, results, capturing, countdown,
    canCapture, warning, error, liveRows, liveHint, complete, onCapture, onRestart } = props;
  const [summary, setSummary] = useState(false);
  useEffect(() => { if (visible) setSummary(complete); }, [visible, complete]);
  const step = steps[selected];
  const saved = results[selected];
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
          <View style={s.numbers} accessibilityRole="tablist">
            {steps.map((item, index) => <PressFeedback key={item.title} onPress={() => choose(index)}
              disabled={capturing} accessibilityRole="tab"
              accessibilityLabel={`step ${index + 1}: ${item.title}${results[index] ? ', captured' : ''}`}
              accessibilityState={{ selected: !summary && index === selected, disabled: capturing }}
              style={[s.number, results[index] && s.capturedNumber, !summary && index === selected && s.selectedNumber]}>
              <Text style={[s.numberText, !summary && index === selected && s.selectedText]}>{index + 1}</Text>
            </PressFeedback>)}
          </View>
          {summary ? <>
            <Ionicons style={s.check} name="checkmark-circle" size={52} color="#4CAF50" />
            <Text style={s.centerTitle}>calibration complete</Text>
            <Text style={s.hint}>tap a number to review or recapture a step. the angles describe your sensors, not squat depth.</Text>
            {results.map((result, index) => result && <View key={steps[index].title} style={s.result}>
              <Text style={s.title}>{index + 1}. {steps[index].title}</Text>
              {result.rows.map(row => <View key={row.label} style={s.row}><Text style={s.text}>{row.label}</Text><Text style={s.value}>{row.value}</Text></View>)}
              <Text style={s.hint}>{new Date(result.capturedAt).toLocaleString()}</Text>
            </View>)}
            <PressFeedback style={s.primary} onPress={onClose}><Text style={s.primaryText}>done</Text></PressFeedback>
            <PressFeedback style={s.secondary} onPress={() => { onRestart(); setSummary(false); }}><Text style={s.link}>redo all steps</Text></PressFeedback>
          </> : <>
            {complete && <PressFeedback onPress={() => setSummary(true)}><Text style={s.link}>back to summary</Text></PressFeedback>}
            <Text style={s.centerTitle}>step {selected + 1} of {steps.length} · {step.title}</Text>
            <Demo key={selected} step={step} />
            <Text style={s.instruction}>{step.instruction}</Text>
            <Text style={s.hint}>{step.hint}</Text>
            <View style={s.live}>
              <Text style={s.link}>{capturing ? 'capturing live angles' : 'live angles'}</Text>
              {liveRows.map(row => <View key={row.label} style={s.row}><Text style={s.text}>{row.label}</Text><Text style={[s.angle, liveRows.length > 1 && s.compactAngle]}>{row.value}</Text></View>)}
              <Text style={s.hint}>{liveHint}</Text>
            </View>
            {warning && <Text style={s.warning}>{warning}</Text>}
            {error && <Text accessibilityRole="alert" style={s.warning}>{error}</Text>}
            {capturing ? <View style={s.countdown}>
              <Text style={s.count}>{countdown}</Text><Text style={s.hint}>{step.movementCapture ? 'keep moving through the squat and return to standing' : 'hold this position still…'}</Text>
              <PressFeedback onPress={onClose}><Text style={s.link}>cancel and close</Text></PressFeedback>
            </View> : <>
              {saved && <View style={s.result}>
                <Text style={s.title}>✓ reading saved</Text>
                {saved.rows.map(row => <View key={row.label} style={s.row}><Text style={s.text}>{row.label}</Text><Text style={s.value}>{row.value}</Text></View>)}
                <Text style={s.hint}>{new Date(saved.capturedAt).toLocaleString()}</Text>
              </View>}
              <PressFeedback disabled={!canCapture} onPress={onCapture} style={[s.primary, !canCapture && s.disabled]}>
                <Text style={s.primaryText}>{saved ? 'redo this step' : `start · ${step.seconds} seconds`}</Text>
              </PressFeedback>
              <View style={s.actions}>
                {selected > 0 && <PressFeedback style={s.secondary} onPress={() => choose(selected - 1)}><Text style={s.link}>back</Text></PressFeedback>}
                {selected < steps.length - 1 && <PressFeedback disabled={!saved} style={[s.secondary, !saved && s.disabled]} onPress={() => choose(selected + 1)}><Text style={s.link}>next step</Text></PressFeedback>}
                {selected === steps.length - 1 && complete && <PressFeedback style={s.secondary} onPress={() => setSummary(true)}><Text style={s.link}>view summary</Text></PressFeedback>}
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
  sheet: { backgroundColor: 'white', borderTopLeftRadius: 28, borderTopRightRadius: 28, maxHeight: '92%' },
  content: { padding: 24, paddingBottom: 40, gap: 16 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  title: { fontSize: 15, fontWeight: '700', color: colours.textPrimary },
  centerTitle: { fontSize: 17, fontWeight: '700', color: colours.primary, textAlign: 'center' },
  text: { fontSize: 13, color: colours.textSecondary, flexShrink: 1 },
  instruction: { fontSize: 15, lineHeight: 23, color: colours.textPrimary, textAlign: 'center' },
  hint: { fontSize: 12, lineHeight: 18, color: colours.textSecondary, textAlign: 'center' },
  numbers: { flexDirection: 'row', justifyContent: 'center', flexWrap: 'wrap', gap: 6 },
  number: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: '#F0EDF6', borderWidth: 1, borderColor: '#E0D9EF' },
  capturedNumber: { borderColor: '#4CAF50', backgroundColor: '#E8F5E9' },
  selectedNumber: { backgroundColor: colours.primary, borderColor: colours.primary },
  numberText: { fontWeight: '700', color: colours.primary }, selectedText: { color: 'white' },
  live: { padding: 16, borderRadius: 16, borderWidth: 1.5, borderColor: colours.primary, gap: 8 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  compactAngle: { fontSize: 18 },
  angle: { flexShrink: 1, textAlign: 'right', fontSize: 26, fontWeight: '700', color: colours.primary },
  value: { fontSize: 14, fontWeight: '600', color: colours.primary },
  result: { backgroundColor: '#F4F1FA', borderRadius: 16, padding: 16, gap: 10 },
  primary: { backgroundColor: colours.primary, padding: 16, borderRadius: 24, alignItems: 'center' },
  primaryText: { color: 'white', fontSize: 15, fontWeight: '600' },
  secondary: { padding: 12, flexGrow: 1, alignItems: 'center' },
  link: { color: colours.primary, fontSize: 13, textAlign: 'center' },
  actions: { flexDirection: 'row', justifyContent: 'space-between' },
  disabled: { opacity: 0.4 }, warning: { color: '#A34316', backgroundColor: '#FFF3E0', padding: 12, borderRadius: 12 },
  countdown: { alignItems: 'center', gap: 10 }, count: { fontSize: 64, color: colours.primary, fontWeight: '800' },
  check: { alignSelf: 'center' },
});
