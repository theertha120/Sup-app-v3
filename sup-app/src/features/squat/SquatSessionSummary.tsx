import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import PressFeedback from '../../components/ui/PressFeedback';
import { POSTURE_LABELS, type PostureState } from '../../lib/imuParser';
import { colours } from '../../../theme/colours';
import type { SquatCycle } from './squatTracker';
import type { SquatCoachSummary } from './useSquatCoachSummary';
import { SKIPPER_DISCLAIMER } from '../../services/ai/aiProvider';

const FORM_COLORS: Record<PostureState, string> = {
  upright: '#2E7D32', transition: '#98600A', forward_lean: '#B87415',
  slouched: '#8256A5', severe: '#B3261E', tilted_left: '#247D78', tilted_right: '#A03D62',
};

export default function SquatSessionSummary({ cycles, coachSummary }: { cycles: SquatCycle[]; coachSummary?: SquatCoachSummary | null }) {
  const [expanded, setExpanded] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  if (!cycles.length && !coachSummary) return null;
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
    <PressFeedback accessibilityRole="button" accessibilityLabel="last session summary"
      accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)} style={s.summaryToggle}>
      <View style={s.detailText}>
        <Text style={s.title}>last session</Text>
        <Text style={s.label}>{cycles.length} squats{cycles.length ? ` · ${aligned}% good alignment` : ''}</Text>
      </View>
      <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={20} color={colours.primary}/>
    </PressFeedback>
    {coachSummary && <View style={[s.coach, { borderColor: coachSummary.status === 'ready' ? ({ green: '#55A96C', yellow: '#D6A43A', red: '#D96969' } as const)[coachSummary.color] : colours.border }]}>
      <View style={s.row}><Text style={s.formLabel}>s'kipper says</Text>
        <PressFeedback accessibilityRole="button" accessibilityLabel="about s'kipper summary" onPress={() => setShowInfo(!showInfo)}><Text style={s.formLabel}>ⓘ</Text></PressFeedback>
      </View>
      <Text style={s.formLabel}>{showInfo ? SKIPPER_DISCLAIMER.body : coachSummary.status === 'loading' ? "s'kipper is thinking..." : coachSummary.status === 'error' ? "couldn't reach s'kipper for your summary." : coachSummary.message}</Text>
    </View>}
    {expanded && <>
      <Text style={s.label}>back form · % of squats</Text>
      {forms.map(({ form, percent, exact }) => <View key={form} style={s.category}
        accessible accessibilityLabel={`${POSTURE_LABELS[form]}, ${percent}% of squats`}>
        <View style={s.row}>
          <Text style={s.formLabel}>{POSTURE_LABELS[form]}</Text>
          <Text style={[s.percentage, { color: FORM_COLORS[form] }]}>{percent}%</Text>
        </View>
        <View style={s.track}>
          <View style={[s.fill, { width: `${exact}%`, backgroundColor: FORM_COLORS[form] }]}/>
        </View>
      </View>)}
    </>}
  </View>;
}

const s = StyleSheet.create({
  card: { padding: 14, borderRadius: 20, backgroundColor: 'white', borderWidth: 1, borderColor: colours.border, gap: 12 },
  title: { fontFamily: 'Agrandir-GrandHeavy', fontSize: 16, color: colours.primary },
  summaryToggle: { flexDirection: 'row', alignItems: 'center', minHeight: 44, gap: 10 },
  label: { fontFamily: 'Agrandir-Regular', fontSize: 13, lineHeight: 19, color: colours.textSecondary },
  detailText: { flex: 1, gap: 4 },
  category: { gap: 6 },
  coach: { borderWidth: 1, borderRadius: 14, padding: 12, gap: 6 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  formLabel: { flex: 1, fontFamily: 'Agrandir-Regular', fontSize: 13, color: colours.textPrimary },
  percentage: { fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums'] },
  track: { height: 6, borderRadius: 3, backgroundColor: '#F0EDF6', overflow: 'hidden' },
  fill: { height: '100%', borderRadius: 3 },
});
