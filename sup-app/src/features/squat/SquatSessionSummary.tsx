import React, { useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import PressFeedback from '../../components/ui/PressFeedback';
import { InfoButton, InfoModal } from '../../components/ui/InfoModal';
import { POSTURE_LABELS, type PostureState } from '../../lib/imuParser';
import { colours } from '../../../theme/colours';
import type { SquatCycle } from './squatTracker';
import type { SquatCoachSummary } from './useSquatCoachSummary';
import { SKIPPER_BORDERS, SKIPPER_MASCOTS } from './skipMascots';
import SquatReplay from './SquatReplay';
import type { SquatReplay as Replay } from './useSquatReplay';
import { REPLAY_STATE_COLORS } from '../../components/desk/replayPresentation';

const SUMMARY_INFO = {
  summary: {
    title: 'session end summary',
    body: "a recap of your latest s'quat session, saved on this phone.\n\n" +
      "• replay: estimated movement and back posture. tap play, change the speed, or drag the bar. grey marks periods without readings.\n\n" +
      "• back form: each completed squat is assigned the back posture seen for most of that rep. percentages are shares of squats, not time.\n\n" +
      "• s'kipper's message: a friendly, AI-generated nudge, not medical advice. the sensors do not measure leg position or squat depth.",
  },
};

export default function SquatSessionSummary({ cycles, coachSummary, replay, onScrubbingChange }: { cycles: SquatCycle[]; coachSummary?: SquatCoachSummary | null; replay?: Replay | null; onScrubbingChange?: (dragging: boolean) => void }) {
  const [expanded, setExpanded] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  if (!cycles.length && !coachSummary && !replay) return null;
  const counts = cycles.reduce<Partial<Record<PostureState, number>>>((result, cycle) => {
    result[cycle.form] = (result[cycle.form] ?? 0) + 1;
    return result;
  }, {});
  const forms = (Object.keys(POSTURE_LABELS) as PostureState[])
    .filter(form => counts[form])
    .map(form => ({ form, exact: counts[form]! * 100 / cycles.length, percent: Math.floor(counts[form]! * 100 / cycles.length) }));
  // Allocate rounding remainders so the displayed percentages total 100%.
  const remainderOrder = [...forms].sort((a, b) => (b.exact - b.percent) - (a.exact - a.percent));
  const remainder = cycles.length ? 100 - forms.reduce((sum, item) => sum + item.percent, 0) : 0;
  for (let i = 0; i < remainder; i++) remainderOrder[i].percent++;
  const aligned = forms.find(item => item.form === 'upright')?.percent ?? 0;
  return <View style={s.card}>
    <View style={s.summaryHeader}>
      <PressFeedback accessibilityRole="button" accessibilityLabel="session end summary"
        accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)} style={s.summaryToggle}>
        <Text style={s.title}>session end summary</Text>
      </PressFeedback>
      <InfoButton onPress={() => setShowInfo(true)} color={colours.primary} style={s.infoButton}/>
      <PressFeedback accessibilityRole="button" accessibilityLabel={expanded ? 'collapse session end summary' : 'expand session end summary'} onPress={() => setExpanded(!expanded)}>
        <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={20} color="#1D014A"/>
      </PressFeedback>
    </View>
    {expanded && <>
    <SquatReplay replay={replay} onScrubbingChange={onScrubbingChange}/>
    <Text style={s.label}>{cycles.length} squats{cycles.length ? ` · ${aligned}% good alignment` : ''}</Text>
    {coachSummary && <View style={s.coachRow}>
      <Image source={SKIPPER_MASCOTS[coachSummary.status === 'ready' ? coachSummary.color : 'yellow']} style={s.mascot} resizeMode="contain" />
      <View style={[s.coach, { borderColor: SKIPPER_BORDERS[coachSummary.status === 'ready' ? coachSummary.color : 'yellow'] }]}>
      <Text style={s.formLabel}>{coachSummary.status === 'loading' ? "s'kipper is thinking..." : coachSummary.status === 'error' ? "couldn't reach s'kipper for your summary." : coachSummary.message}</Text>
      </View>
    </View>}
      {!!cycles.length && <Text style={s.label}>back form · % of squats</Text>}
      {forms.map(({ form, percent, exact }) => <View key={form} style={s.category}
        accessible accessibilityLabel={`${POSTURE_LABELS[form]}, ${percent}% of squats`}>
        <View style={s.row}>
          <Text style={s.formLabel}>{POSTURE_LABELS[form]}</Text>
          <Text style={[s.percentage, { color: REPLAY_STATE_COLORS[form] }]}>{percent}%</Text>
        </View>
        <View style={s.track}>
          <View style={[s.fill, { width: `${exact}%`, backgroundColor: REPLAY_STATE_COLORS[form] }]}/>
        </View>
      </View>)}
    </>}
    <InfoModal metricKey={showInfo ? 'summary' : null} onClose={() => setShowInfo(false)} metricInfo={SUMMARY_INFO}/>
  </View>;
}

const s = StyleSheet.create({
  card: { padding: 16, borderRadius: 20, backgroundColor: 'white', gap: 12 },
  title: { fontFamily: 'Agrandir-GrandHeavy', fontSize: 18, color: '#1D014A', flexShrink: 1 },
  summaryHeader: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  summaryToggle: { flex: 1, justifyContent: 'center' },
  infoButton: { position: 'relative', top: 0, right: 0 },
  label: { fontFamily: 'Agrandir-Regular', fontSize: 13, lineHeight: 19, color: colours.textSecondary },
  category: { gap: 6 },
  coachRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  mascot: { width: 70, height: 70 },
  coach: { flex: 1, borderWidth: 2, borderRadius: 16, padding: 12, gap: 6 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  formLabel: { flex: 1, fontFamily: 'Agrandir-Regular', fontSize: 13, color: colours.textPrimary },
  percentage: { fontSize: 14, fontFamily: 'Agrandir-Regular', fontVariant: ['tabular-nums'] },
  track: { height: 6, borderRadius: 3, backgroundColor: '#F0EDF6', overflow: 'hidden' },
  fill: { height: '100%', borderRadius: 3 },
});
