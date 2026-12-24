import SquatModeView from "../../src/features/squat/SquatModeView";
import { useSquatUpdateHistory } from "../../src/features/squat/useSquatUpdateHistory";
import { useAuth } from "../../src/contexts/AuthContext";
import PressFeedback from "@/src/components/ui/PressFeedback";
import TutorialActions from "@/src/components/onboarding/TutorialActions";
import { REPLAY_STATE_COLORS as STATE_COLORS } from "../../src/components/desk/replayPresentation";
import React, { useState, useEffect, useRef, useCallback } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  View, Text, StyleSheet, ScrollView,
  Platform, Modal, Dimensions, Image,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { colours } from "../../theme/colours";
import { useFonts } from "expo-font";
import Svg, { Defs, RadialGradient, Stop, Ellipse } from "react-native-svg";
import HeaderBar from "@/src/components/ui/HeaderBar";
import { useSessionStats } from "../../src/contexts/SessionStatsContext";

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get("window");

import DeskPostureFigure from "../../src/components/desk/DeskPostureFigure";
import WalkPostureFigure from "../../src/components/desk/WalkPostureFigure";
import ModeTabs, { TrackingMode } from "../../src/components/ui/ModeTabs";
import { DeskPostureState } from "../../src/components/desk/mockDeskPostureData";
import { useIMUContext } from "../../src/contexts/IMUContext";
import { MOVEMENT_NUDGE } from "../../src/lib/imuParser";
import CalibrationModal from "../../src/components/modals/CalibrationModal";
import WalkCalibrationModal from "../../src/components/modals/WalkCalibrationModal";
import { SquatCalibrationFlow } from "../../src/features/squat/SquatCalibration";
import { formatDuration, StateTimeMap } from "../../src/hooks/useSessionStats";
import { aiProvider } from "../../src/services/ai";
import { supabase } from "../../src/lib/supabase";
import { useToast } from "../../src/contexts/ToastContext";
import { useTutorial } from "../../src/contexts/TutorialContext";
import { InfoButton, InfoModal, InfoModalEntry } from "../../src/components/ui/InfoModal";
import { SKIPPER_DISCLAIMER } from "../../src/services/ai/aiProvider";
// [s'up s'core — RETIRED] import { computeSupScore, fetchPreviousSession } from "../../src/services/posture/postureSyncService";
import { fetchPreviousSession } from "../../src/services/posture/postureSyncService";
import { sessionXp } from "../../src/services/xp/xpRules";
import {
  compareSessions, computeSessionHighlights, PostureSegment, SessionComparisonMetric, SessionHighlight,
} from "../../src/lib/sessionHighlights";
import { toLocalDateKey } from "../../src/lib/dateKey";
import SessionReplay from "../../src/components/desk/SessionReplay";
import { useStrollSummary } from "../../src/features/stroll/useStrollSummary";
import {
  clearLastSessionSummary, loadLastSessionSummary, saveLastSessionSummary, StoredSessionSummary,
} from "../../src/services/session/lastSessionSummaryStore";

const UPDATE_COOLDOWN_MS = 2 * 60 * 60 * 1000; // 2 hours between s'update clicks
const SUMMARY_FALLBACK_MESSAGE = "great session! keep up the good work, every minute of good posture counts.";

function formatClockTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

// ── Posture colour system ─────────────────────────────────────────────────────

const STATE_BG_COLORS: Record<DeskPostureState, string> = {
  upright:      "#E8F5E9",
  transition:   "#F1F8E9",
  forward_lean: "#F9FBE7",
  slouched:     "#FFF3E0",
  severe:       "#FFEBEE",
  tilted_left:  "#FFF3E0",
  tilted_right: "#FFF3E0",
};

const STATE_INFO: Record<DeskPostureState, { label: string; icon: string }> = {
  upright:      { label: "good alignment",       icon: "checkmark-circle" },
  transition:   { label: "slight forward shift",  icon: "arrow-forward-circle" },
  forward_lean: { label: "leaning forward",       icon: "trending-up" },
  slouched:     { label: "spine rounding",        icon: "warning" },
  severe:       { label: "high s'train",          icon: "alert-circle" },
  tilted_left:  { label: "shifting left",         icon: "arrow-back-circle" },
  tilted_right: { label: "shifting right",        icon: "arrow-forward-circle" },
};


const STATE_LABELS = Object.fromEntries(
  Object.entries(STATE_INFO).map(([k, v]) => [k, v.label]),
) as Record<DeskPostureState, string>;

const STATE_ORDER: DeskPostureState[] = [
  "upright", "transition", "forward_lean", "slouched", "severe", "tilted_left", "tilted_right",
];

const INSIGHT_BORDER: Record<"green" | "yellow" | "red", string> = {
  green:  "#4CAF50",
  yellow: "#F5C842",
  red:    "#EC555E",
};

const INSIGHT_MASCOT = {
  green:  require("../../assets/images/green_mascot.png"),
  yellow: require("../../assets/images/yellow_mascot.png"),
  red:    require("../../assets/images/red_mascot.png"),
};

// Shown on the s'update and end-of-session summary pop-ups, both of which
// are s'kipper's AI-generated text — same disclaimer as the home screen's
// "s'kipper says" bubble, sourced from aiProvider.ts so the copy lives once.
const SKIPPER_INFO: Record<string, InfoModalEntry> = {
  skipper: SKIPPER_DISCLAIMER,
};

// Explains each part of the end-of-session summary card. Keeps the key points
// of SKIPPER_DISCLAIMER for s'kipper's message, since the card shows AI text.
const SUMMARY_INFO: Record<string, InfoModalEntry> = {
  summary: {
    title: "s'it end summary",
    body:
      "a recap of the session you just ended. it stays here until you start a new s'ession.\n\n" +
      "• xp earned: 5 xp for every full 10 minutes of this session (sessions can earn " +
      "up to 150 xp a day).\n\n" +
      // [s'up s'core — RETIRED] was: "• s'core: this session's score out of 100. it starts at 50, so short sessions stay close to 50."
      "• replay: your posture second by second. tap play, change the speed, or drag the bar " +
      "to jump to any moment.\n\n" +
      "• s'kipper's message: written based on this session's data. a " +
      "friendly nudge, not medical advice, and not reviewed by a person.\n\n" +
      "• highlights: your longest upright stretch and longest slouch, when your posture " +
      "started to drop, and how often you got back to good alignment.\n\n" +
      "• vs last session: how this session compares with your previous one. green is " +
      "better, red is worse.",
  },
  stroll: {
    title: "s'troll end summary",
    body:
      "a recap of the s'troll you just ended. it stays here until you start a new s'troll.\n\n" +
      "• xp earned: 5 xp for every full 10 minutes of this s'troll, walking or standing still " +
      "(sessions can earn up to 150 xp a day).\n\n" +
      "• replay: your walk second by second, including when you stood still. tap play, change " +
      "the speed, or drag the bar to jump to any moment.\n\n" +
      "• s'kipper's message: written based on this s'troll's data. a friendly nudge, not " +
      "medical advice, and not reviewed by a person.\n\n" +
      "• highlights: how long you walked and stood still, your longest stretch walking tall, " +
      "your longest slouch, and how often you got back to good form.\n\n" +
      "• vs last s'troll: how this walk compares with your previous one. form shares are of " +
      "walking time. green is better, red is worse.",
  },
};

// ── s'troll replay ────────────────────────────────────────────────────────────
// The s'troll timeline adds "standing_still" to the walking form states.
const WALK_REPLAY_COLORS: Record<string, string> = { ...STATE_COLORS, standing_still: "#9E9E9E" };
const WALK_REPLAY_LABELS: Record<string, string> = { ...STATE_LABELS, standing_still: "standing still" };
const renderWalkReplayFigure = (state: string) => (
  <WalkPostureFigure
    state={state === "standing_still" ? "upright" : (state as DeskPostureState)}
    color={WALK_REPLAY_COLORS[state] ?? STATE_COLORS.upright}
    walking={state !== "standing_still"}
  />
);

// ── End-of-session summary card (s'it and s'troll) ────────────────────────────
function SessionSummaryCard({
  title, replay, message, color, loading, highlights, comparison, compareLabel, loadingText,
  expanded, onToggle, onInfo, stateColors, stateLabels, renderFigure, emptyText, onScrubbingChange,
}: {
  title: string;
  replay: { startMs: number; endMs: number; score: number | null; timeline: PostureSegment[] };
  message: string | null;
  color: "green" | "yellow" | "red";
  loading: boolean;
  highlights: SessionHighlight[];
  comparison: SessionComparisonMetric[] | null;
  compareLabel: string;
  loadingText: string;
  expanded: boolean;
  onToggle: () => void;
  onInfo: () => void;
  stateColors: Record<string, string>;
  stateLabels: Record<string, string>;
  renderFigure?: (state: string) => React.ReactNode;
  emptyText?: string;
  onScrubbingChange: (scrubbing: boolean) => void;
}) {
  return (
    <View style={sm.card}>
      <PressFeedback style={[sm.titleRow, !expanded && sm.titleRowCollapsed]} onPress={onToggle}>
        <Text style={sm.title}>{title}</Text>
        <InfoButton onPress={onInfo} color={colours.primary} style={ss.strainInfoBtn} />
        <Ionicons name={expanded ? "chevron-up" : "chevron-down"} size={20} color="#1D014A" style={sm.chevron} />
      </PressFeedback>

      {expanded && (
        <>
          <SessionReplay
            key={replay.startMs}
            startMs={replay.startMs}
            endMs={replay.endMs}
            score={replay.score}
            timeline={replay.timeline}
            stateColors={stateColors}
            stateLabels={stateLabels}
            renderFigure={renderFigure}
            emptyText={emptyText}
            onScrubbingChange={onScrubbingChange}
          />

          <View style={[su.historyItem, sm.skipperRow]}>
            <Image source={INSIGHT_MASCOT[color]} style={su.historyMascot} resizeMode="contain" />
            <View style={[su.historyBubble, { borderWidth: 2, borderColor: INSIGHT_BORDER[color] }]}>
              <Text style={su.historyText}>{loading ? loadingText : message ?? ""}</Text>
            </View>
          </View>

          {highlights.length > 0 && (
            <View style={su.summarySection}>
              {highlights.map((h) => (
                <Text key={h.label} style={su.highlightLine}>
                  <Text style={su.highlightLabel}>{h.label}:</Text> {h.text}
                </Text>
              ))}
            </View>
          )}

          {comparison && (
            <View style={su.summarySection}>
              <Text style={su.highlightLabel}>{compareLabel}</Text>
              {comparison.map((m) => (
                <View key={m.label} style={su.compareRow}>
                  <Text style={su.compareLabel}>{m.label}</Text>
                  <Text style={su.compareValue}>{m.current}</Text>
                  <Text
                    style={[
                      su.compareChange,
                      { color: m.improved === null ? "#888" : m.improved ? "#2E7D32" : "#C62828" },
                    ]}
                  >
                    {m.change}
                  </Text>
                </View>
              ))}
            </View>
          )}
        </>
      )}
    </View>
  );
}

// ── s'update history card (today's s'updates, all modes) ──────────────────────
function UpdateHistoryCard({ entries, expanded, onToggle }: {
  entries: { text: string; color: "green" | "yellow" | "red"; time: Date }[];
  expanded: boolean;
  onToggle: () => void;
}) {
  if (!entries.length) return null;
  return (
    <View style={sm.card}>
      <PressFeedback style={[sm.titleRow, !expanded && sm.titleRowCollapsed]} onPress={onToggle}>
        <Text style={sm.title}>s<Text style={su.historyHeadingApostrophe}>'</Text>update history</Text>
        <Ionicons name={expanded ? "chevron-up" : "chevron-down"} size={20} color="#1D014A" style={sm.chevron} />
      </PressFeedback>

      {expanded && entries.map((entry, i) => (
        <View key={i} style={su.historyItem}>
          <Image source={INSIGHT_MASCOT[entry.color]} style={su.historyMascot} resizeMode="contain" />
          <View style={[su.historyBubble, { borderWidth: 2, borderColor: INSIGHT_BORDER[entry.color] }]}>
            <Text style={su.historyText}>{entry.text}</Text>
            <Text style={su.historyTime}>
              today, {entry.time.getHours()}:{String(entry.time.getMinutes()).padStart(2, "0")}
            </Text>
          </View>
        </View>
      ))}
    </View>
  );
}

// ── Session stats row ─────────────────────────────────────────────────────────

function SessionStatsRow({
  sessionDurationMs,
  timeInCurrentStateMs,
  currentState,
  durationLabel = "session time",
  stateColor,
}: {
  sessionDurationMs: number;
  timeInCurrentStateMs: number;
  currentState: DeskPostureState;
  durationLabel?: string;
  /** Overrides the current state's colour (e.g. grey while standing still). */
  stateColor?: string;
}) {
  return (
    <View style={ss.container}>
      {/* Session duration + state time */}
      <View style={ss.timeRow}>
        <View style={ss.timeBlock}>
          <Text style={ss.timeValue}>{formatDuration(sessionDurationMs)}</Text>
          <Text style={ss.timeLabel}>{durationLabel}</Text>
        </View>
        <View style={ss.timeDivider} />
        <View style={ss.timeBlock}>
          <Text style={[ss.timeValue, { color: stateColor ?? STATE_COLORS[currentState] }]}>
            {formatDuration(timeInCurrentStateMs)}
          </Text>
          <Text style={ss.timeLabel}>in current state</Text>
        </View>
      </View>
    </View>
  );
}

// ── Session posture breakdown ─────────────────────────────────────────────────

function SessionBreakdown({
  sessionStats, sessionTotalMs, isTracking, title = "session breakdown", children,
}: {
  sessionStats: StateTimeMap;
  sessionTotalMs: number;
  isTracking: boolean;
  title?: string;
  /** Extra content under the state rows (s'troll's walking vs standing line). */
  children?: React.ReactNode;
}) {
  if (!isTracking || sessionTotalMs === 0) return null;

  const uprightMs = sessionStats.upright ?? 0;
  const goodPct   = sessionTotalMs > 0 ? Math.round((uprightMs / sessionTotalMs) * 100) : 0;

  return (
    <View style={sb.container}>
      <View style={sb.header}>
        <Text style={sb.title}>{title}</Text>
        <Text style={[sb.goodPct, { color: goodPct >= 70 ? "#4CAF50" : goodPct >= 50 ? "#FF9800" : "#F44336" }]}>
          {goodPct}% aligned
        </Text>
      </View>

      {/* Stacked horizontal bar */}
      <View style={sb.stackedBar}>
        {STATE_ORDER.map((stateKey) => {
          const ms  = sessionStats[stateKey] ?? 0;
          const pct = sessionTotalMs > 0 ? (ms / sessionTotalMs) * 100 : 0;
          if (pct < 1) return null;
          return (
            <View
              key={stateKey}
              style={{ width: `${pct}%` as any, backgroundColor: STATE_COLORS[stateKey], height: "100%" }}
            />
          );
        })}
      </View>

      {/* State rows — only non-zero */}
      <View style={sb.rows}>
        {STATE_ORDER.map((stateKey) => {
          const ms  = sessionStats[stateKey] ?? 0;
          if (ms === 0) return null;
          const pct   = sessionTotalMs > 0 ? Math.round((ms / sessionTotalMs) * 100) : 0;
          const color = STATE_COLORS[stateKey];
          const info  = STATE_INFO[stateKey];
          return (
            <View key={stateKey} style={sb.row}>
              <View style={[sb.dot, { backgroundColor: color }]} />
              <Text style={sb.stateLabel}>{info.label}</Text>
              <Text style={[sb.statePct, { color }]}>{pct}%</Text>
              <Text style={sb.stateTime}>{formatDuration(ms)}</Text>
            </View>
          );
        })}
      </View>
      {children}
    </View>
  );
}

// ── Raw s'pot readings (both tabs) ───────────────────────────────────────────

function SensorReadings() {
  const { bothConnected, topSensor, bottomSensor } = useIMUContext();
  if (!bothConnected) return null;
  return (
    <View style={s.sensorDetailRow}>
      {[
        { label: "top s'pot",    data: topSensor.latest },
        { label: "bottom s'pot", data: bottomSensor.latest },
      ].map(({ label, data }) => (
        <View key={label} style={s.sensorDetailCard}>
          <Text style={s.sensorDetailTitle}>{label}</Text>
          {data ? (
            <>
              <Text style={s.sensorDetailValue}>pitch {data.angle.pitch.toFixed(2)}°</Text>
              <Text style={s.sensorDetailValue}>roll  {data.angle.roll.toFixed(2)}°</Text>
              <Text style={s.sensorDetailValue}>yaw   {data.angle.yaw.toFixed(2)}°</Text>
            </>
          ) : (
            <Text style={s.sensorDetailValue}>waiting…</Text>
          )}
        </View>
      ))}
    </View>
  );
}

// ── s'troll stats: same cards as an s'it session, from IMUContext walkSession ──

function StrollStats() {
  const { walkSession, walkPosture, activeMode } = useIMUContext();
  // Re-render every second so the timers tick between context updates.
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  if (activeMode !== "walk" || !walkSession || !walkPosture) return null;

  const walking = walkPosture.activity === "walking";
  const state   = walkPosture.state ?? "upright";
  return (
    <>
      <SessionStatsRow
        sessionDurationMs={walkSession.trackedMs}
        timeInCurrentStateMs={Math.max(0, now - walkSession.currentSince)}
        currentState={state}
        durationLabel="s'troll time"
        stateColor={walking ? undefined : "#888"}
      />
      <SessionBreakdown
        sessionStats={walkSession.stateMs}
        sessionTotalMs={walkSession.walkingMs}
        isTracking
        title="walking breakdown"
      >
        <View style={sb.activityRow}>
          <Text style={sb.activityText}>walking {formatDuration(walkSession.walkingMs)}</Text>
          <Text style={sb.activityText}>standing still {formatDuration(walkSession.standingMs)}</Text>
        </View>
      </SessionBreakdown>
    </>
  );
}

// ── s'troll (walk mode) ────────────────────────────────────────────────────────
// Shows live standing/walking + walking form from IMUContext (needs s'troll
// calibration in s'pot setup). Runs while s'troll is the active mode.

function WalkModeView({ onStart, onEnd, onUpdate }: { onStart: () => void; onEnd: () => void; onUpdate: () => void }) {
  const { bothConnected, walkBaseline, walkPosture, activeMode } = useIMUContext();
  const running   = activeMode === "walk";
  const walking   = running && walkPosture?.activity === "walking";
  const formState = walkPosture?.state ?? "upright";
  const color     = walking ? STATE_COLORS[formState] : STATE_COLORS.upright;

  const description =
    !bothConnected ? "connect both s'pots to begin."
    : !walkBaseline ? "tap 'calibration needed' above to calibrate s'troll."
    : activeMode && activeMode !== "walk" ? "another mode is running. tap 'switch to s'troll' to end it and start walking."
    : !running ? "tap 'start s'troll' to start tracking your walking posture."
    : !walkPosture ? "getting a read on your movement…"
    : walking ? `walking with ${STATE_INFO[formState].label}.`
    : "standing still. start walking to check your form.";

  return (
    <>
    <View style={[s.figureCard, { borderColor: color + "33" }]}>
      {running && walkPosture && (
        <View style={[s.stateLabelStrip, { backgroundColor: walking ? STATE_BG_COLORS[formState] : "#F5F5F5" }]}>
          <Ionicons
            name={(walking ? STATE_INFO[formState].icon : "pause-circle") as any}
            size={14}
            color={walking ? color : "#888"}
          />
          <Text style={[s.stateLabelText, { color: walking ? color : "#888" }]}>
            {walking ? `walking · ${STATE_INFO[formState].label}` : "standing still"}
          </Text>
        </View>
      )}
      <View style={s.figureWrapper}>
        <WalkPostureFigure state={walking ? formState : "upright"} color={color} walking={walking} />
      </View>
      <View style={s.stateInfo}>
        <Text style={s.stateDescription}>{description}</Text>
      </View>
    </View>

    {bothConnected && walkBaseline && (
      <View style={s.actionRow}>
        {running ? (
          <>
            <PressFeedback style={s.updateBtn} onPress={onUpdate}>
              <Text style={s.updateBtnText}>s'update</Text>
            </PressFeedback>
            <PressFeedback style={s.disconnectBtn} onPress={onEnd}>
              <Text style={s.disconnectBtnText}>end s'troll</Text>
            </PressFeedback>
          </>
        ) : (
          <PressFeedback style={s.updateBtn} onPress={onStart}>
            <Text style={s.updateBtnText}>{activeMode ? "switch to s'troll" : "start s'troll"}</Text>
          </PressFeedback>
        )}
      </View>
    )}
    </>
  );
}

// Same banner on every mode tab: opens that mode's calibration pop-up in place.
function CalibrationBanner({ modeName, onPress }: { modeName: string; onPress: () => void }) {
  return (
    <PressFeedback style={s.calibrateBanner} onPress={onPress}>
      <Ionicons name="warning-outline" size={18} color="#E65100" />
      <View style={{ flex: 1 }}>
        <Text style={s.calibrateBannerTitle}>calibration needed</Text>
        <Text style={s.calibrateBannerSub}>calibrate {modeName} to start tracking</Text>
      </View>
      <Ionicons name="chevron-forward" size={16} color="#E65100" />
    </PressFeedback>
  );
}

// ── Intervention Modal ────────────────────────────────────────────────────────

function InterventionModal() {
  const { activeIntervention, dismissIntervention } = useIMUContext();
  if (!activeIntervention) return null;
  return (
    <Modal visible transparent animationType="slide">
      <View style={iv.overlay}>
        <View style={iv.sheet}>
          <View style={iv.iconRow}>
            <View style={iv.iconBg}>
              <Ionicons name="body-outline" size={28} color={colours.primary} />
            </View>
          </View>
          <Text style={iv.title}>{activeIntervention.title}</Text>
          <Text style={iv.body}>{activeIntervention.body}</Text>
          <View style={iv.cueCard}>
            <Ionicons name="arrow-forward-circle-outline" size={18} color={colours.primary} />
            <Text style={iv.cueText}>{activeIntervention.cue}</Text>
          </View>
          <Text style={iv.question}>did you adjust your position?</Text>
          <View style={iv.buttonRow}>
            <PressFeedback style={iv.notYetBtn} onPress={() => dismissIntervention(false)}>
              <Text style={iv.notYetText}>not yet</Text>
            </PressFeedback>
            <PressFeedback style={iv.movedBtn} onPress={() => dismissIntervention(true)}>
              <Text style={iv.movedText}>yes, i moved ✓</Text>
            </PressFeedback>
          </View>
        </View>
      </View>
    </Modal>
  );
}

// ── Movement Nudge Modal ──────────────────────────────────────────────────────

function MovementNudgeModal() {
  const { shouldNudge, confirmMovement, activeIntervention } = useIMUContext();
  // A posture-quality intervention takes priority — don't stack this on top
  // of it if CPL crosses a threshold around the same moment the static timer
  // elapses. InterventionModal takes over; this re-fires next time the static
  // timer elapses on its own.
  if (!shouldNudge || activeIntervention) return null;
  return (
    <Modal visible transparent animationType="fade">
      <View style={mv.overlay}>
        <View style={mv.card}>
          <Text style={mv.emoji}>🚶</Text>
          <Text style={mv.title}>{MOVEMENT_NUDGE.title}</Text>
          <Text style={mv.body}>{MOVEMENT_NUDGE.body}</Text>
          <Text style={mv.cue}>{MOVEMENT_NUDGE.cue}</Text>
          <PressFeedback style={mv.btn} onPress={confirmMovement}>
            <Text style={mv.btnText}>yes, i moved ✓</Text>
          </PressFeedback>
        </View>
      </View>
    </Modal>
  );
}

export default function DeskScreen() {
  const [fontsLoaded] = useFonts({
    "Agrandir-GrandHeavy": require("../../assets/fonts/Agrandir-GrandHeavy.otf"),
    "Agrandir-Regular":    require("../../assets/fonts/Agrandir-Regular.otf"),
  });

  const { showToast } = useToast();
  const { userId } = useAuth();
  const squatUpdateHistory = useSquatUpdateHistory(userId, showToast);
  const { tutorialStep, setTutorialStep } = useTutorial();
  const deskUpdates = useSquatUpdateHistory(userId, showToast, "desk");
  const updatePending = useRef(false);
  const updateOwner = useRef(userId); updateOwner.current = userId;
  const walkUpdates = useSquatUpdateHistory(userId, showToast, "walk");


  // ── Use the global context — NOT a local hook ──────────────────────────────
  const {
    topSensor, bottomSensor,
    posture,
    bothConnected, timeInCurrentStateMs,
    sessionDurationMs, cpl,
    isNeutralCalibrated,
    sessionStartTimeMs,
    endSessionKeepConnected, startNewSession,
    activeMode, startMode, endMode,
    walkBaseline, squat, recoveredDeskSession, walkSession, walkPosture,

  } = useIMUContext();
  const stroll = useStrollSummary();
  const sessionActive = sessionStartTimeMs !== null;

  // --- State declarations ---
  const [mode, setMode] = useState<TrackingMode>("desk");
  // The desk tutorial steps point at desk-only UI, so keep the desk tab showing during them.
  const inDeskTutorial =
    tutorialStep === "modes-tip" || tutorialStep === "figure-tip" || tutorialStep === "supdate-tip" || tutorialStep === "end-session-tip";
  useEffect(() => {
    if (squat.interrupted && !inDeskTutorial && !activeMode) setMode('squat');
  }, [squat.interrupted, inDeskTutorial, activeMode]);
  useEffect(() => {
    if (inDeskTutorial) setMode("desk");
  }, [inDeskTutorial]);
  // Show the tab of whichever mode is running (e.g. a resumed s'it session).
  useEffect(() => {
    if (activeMode) setMode(activeMode);
  }, [activeMode]);
  const [showCalibModal, setShowCalibModal] = useState(false);
  const [showWalkCalibModal, setShowWalkCalibModal] = useState(false);
  const [showSquatCalibModal, setShowSquatCalibModal] = useState(false);
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const [updateMessage, setUpdateMessage] = useState<string | null>(null);
  const [updateColor, setUpdateColor] = useState<"green" | "yellow" | "red">("yellow");
  const [isLoadingUpdate, setIsLoadingUpdate] = useState(false);
  const updateHistory = deskUpdates.history.map(item => ({ text: item.text, color: item.color, time: new Date(item.created_at ?? Date.now()) }));
  const walkUpdateHistory = walkUpdates.history.map(item => ({ text: item.text, color: item.color, time: new Date(item.created_at ?? Date.now()) }));
  const [summaryMessage, setSummaryMessage] = useState<string | null>(null);
  const [summaryColor, setSummaryColor] = useState<"green" | "yellow" | "red">("yellow");
  const [isLoadingSummary, setIsLoadingSummary] = useState(false);
  const [summaryComparison, setSummaryComparison] = useState<SessionComparisonMetric[] | null>(null);
  const [summaryHighlights, setSummaryHighlights] = useState<SessionHighlight[]>([]);
  const [showSkipperInfo, setShowSkipperInfo] = useState(false);
  // Which summary card's "?" is open: s'it ("summary") or s'troll ("stroll").
  const [summaryInfoKey, setSummaryInfoKey] = useState<"summary" | "stroll" | null>(null);
  const [strollSummaryExpanded, setStrollSummaryExpanded] = useState(false);
  // Snapshot taken on "end s'ession"; non-null = the summary is shown inline
  // on this screen until a new session starts.
  const [summaryReplay, setSummaryReplay] = useState<{
    startMs: number; endMs: number; score: number | null; timeline: PostureSegment[];
  } | null>(null);
  // Bumped on each end/clear so a late s'kipper reply can't land on a newer summary.
  const summaryIdRef = useRef(0);
  // Persisted copy of the shown summary (survives app restarts until a new session starts).
  const storedSummaryRef = useRef<StoredSessionSummary | null>(null);
  const currentUserIdRef = useRef<string | null>(null);
  const sessionActiveRef = useRef(sessionActive);
  const [scrollEnabled, setScrollEnabled] = useState(true);
  // Collapse state for the two "recent history" cards — collapsed until the user expands them.
  const [summaryExpanded, setSummaryExpanded] = useState(false);
  const [updatesExpanded, setUpdatesExpanded] = useState(false);
  const currentUserId = userId;
  useEffect(() => { currentUserIdRef.current = currentUserId; }, [currentUserId]);
  useEffect(() => { sessionActiveRef.current = sessionActive; }, [sessionActive]);

  // --- Desk UI figure ---
  // The figure follows `posture` directly. IMUContext already throttles it
  // (at most every 500ms, and not at all while the app is backgrounded), so
  // no extra timer is needed here.
  //
  // Do NOT reintroduce a polling setInterval here. One existed with its delay
  // argument missing (= 0ms) — in the foreground it ran every screen refresh,
  // and in the background iOS ran it back-to-back, pinning the JS thread at
  // ~100% CPU until iOS killed the app (cpu_resource_fatal) a few minutes
  // after the screen locked. That was the "s'pots stop after a few minutes
  // in the background" bug.
  const displayPosture = posture;

  // Closing the modal does not create a history entry or cancel a request.
  const handleCloseUpdateModal = () => setShowUpdateModal(false);


  // use the throttled posture for the figure/label to avoid flicker
  const currentState   = (displayPosture?.state ?? posture?.state ?? "upright") as DeskPostureState;
  const isTracking     = bothConnected && isNeutralCalibrated && sessionActive;
  const figureColor    = isTracking ? STATE_COLORS[currentState] : STATE_COLORS["upright"];
  const currentDesc    = (displayPosture?.description ?? posture?.description) ?? "connect your s'pots via s'pot setup.";
  // Text under the s'it figure.
  const figureDescription =
    isTracking ? currentDesc
    : bothConnected && !isNeutralCalibrated ? "tap 'calibration needed' above to calibrate s'it."
    : bothConnected && activeMode && activeMode !== "desk" ? "another mode is running. tap 'switch to s'it' to track your sitting instead."
    : bothConnected && isNeutralCalibrated
      ? (activeMode === "desk" ? "starting your s'ession…" : "tap 'start s'it' to start tracking your sitting posture.")
    : bothConnected ? "tap 'calibration needed' above to calibrate s'it."
    : "connect both s'pots to begin.";

  // Ensure the visible numeric 'score' shown on the avatar follows the
  // `displayPosture` (so it updates together with the avatar).
  const displayScore = (
    (displayPosture?.state ?? posture?.state) === "upright"      ? 95 :
    (displayPosture?.state ?? posture?.state) === "transition"   ? 75 :
    (displayPosture?.state ?? posture?.state) === "forward_lean" ? 62 :
    (displayPosture?.state ?? posture?.state) === "tilted_left"  ? 55 :
    (displayPosture?.state ?? posture?.state) === "tilted_right" ? 55 :
    (displayPosture?.state ?? posture?.state) === "slouched"     ? 42 : 20
  );

  const timeInStateMin = (timeInCurrentStateMs / 60000).toFixed(2);

  const { sessionStats, sessionTotalMs, getSessionTimeline } = useSessionStats();

  const blobColor = updateHistory.length > 0
    ? INSIGHT_BORDER[updateHistory[0].color]
    : "rgba(163, 218, 225, 1)";

  const handleOpenUpdateModal = useCallback(async () => {
    const updateMode: "walk" | "desk" = activeMode === "walk" ? "walk" : "desk";
    const selectedUpdates = updateMode === "walk" ? walkUpdates : deskUpdates;
    if (updatePending.current || !selectedUpdates.historyLoaded) return;
    if (!userId) { showToast("sign in to use s'update.", "error"); return; }
    {
      const nextAvailableAt = selectedUpdates.lastRequest.current + UPDATE_COOLDOWN_MS;

      if (Date.now() < nextAvailableAt) {
        showToast(`you can s'update again at ${formatClockTime(nextAvailableAt)}`, "error");
        return;
      }
    }
    updatePending.current = true;


    setUpdateMessage(null);
    setIsLoadingUpdate(true);
    setShowUpdateModal(true);
    try {
      // Fetch today's goal summary from Supabase, falling back to the most
      // recent one available if nothing's been generated for today yet.
      let dailySummary: string | null = null;
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        const today = toLocalDateKey();
        console.log("[s'update] querying daily goal for user:", user.id, "date:", today);
        const { data, error } = await supabase
          .from("daily_ai_summary")
          .select("concised_summary")
          .eq("user_id", user.id)
          .eq("date", today)
          .maybeSingle();
        console.log("[s'update] daily goal result:", data?.concised_summary ?? "none", "error:", error?.message ?? "none");

        if (data?.concised_summary) {
          dailySummary = data.concised_summary;
        } else {
          const { data: latest, error: latestError } = await supabase
            .from("daily_ai_summary")
            .select("concised_summary")
            .eq("user_id", user.id)
            .order("date", { ascending: false })
            .limit(1)
            .maybeSingle();
          console.log("[s'update] fallback to latest goal:", latest?.concised_summary ?? "none", "error:", latestError?.message ?? "none");
          dailySummary = latest?.concised_summary ?? null;
        }
      }

      const result = updateMode === "walk"
        ? await aiProvider.getStrollInsight({
            sessionDurationMs: walkSession?.trackedMs ?? 0,
            walkingMs: walkSession?.walkingMs ?? 0,
            standingMs: walkSession?.standingMs ?? 0,
            currentActivity: walkPosture?.activity ?? null,
            currentState: walkPosture?.activity === "walking" ? walkPosture.state ?? null : null,
            timeInCurrentStateMs: walkSession ? Math.max(0, Date.now() - walkSession.currentSince) : 0,
            stateTotals: walkSession?.stateMs ?? {},
            previousUpdates: stroll.updatesSoFar(),
            dailySummary,
          })
        : await aiProvider.getSessionInsight({
            sessionDurationMs,
            currentState,
            timeInCurrentStateMs,
            cpl,
            sessionStats,
            previousUpdates: updateHistory.map(h => h.text),
            dailySummary,
          });
      if (updateOwner.current !== userId) return;

      setUpdateMessage(result.message);
      setUpdateColor(result.color);
      if (result.message) {
        const now = Date.now();
        selectedUpdates.recordAttempt(userId, now);
        const entry = { user_id: userId, text: result.message, color: result.color, mode: updateMode, created_at: new Date(now).toISOString() } as const;
        selectedUpdates.addUpdate(entry);
        if (updateMode === "walk") stroll.addUpdate(result.message);
        void selectedUpdates.saveUpdate(entry).catch(() => showToast("s'update save pending — we'll retry automatically.", "error"));
      }
    } catch {
      setUpdateMessage("couldn't reach s'kipper right now, try again in a moment!");
      setUpdateColor("yellow");
    } finally {
      updatePending.current = false;
      setIsLoadingUpdate(false);
    }
  }, [sessionDurationMs, currentState, timeInCurrentStateMs, cpl, sessionStats, updateHistory,
      deskUpdates, walkUpdates, userId, showToast, activeMode, walkSession, walkPosture, stroll]);


  const handleEndSession = useCallback(async () => {
    if (!topSensor.state.connected && !bottomSensor.state.connected) return;

    // Snapshot everything first: ending the session resets the shared
    // session stats and timeline.
    const summaryId  = ++summaryIdRef.current;
    const timeline   = getSessionTimeline();
    const highlights = computeSessionHighlights(timeline);
    const endedAt    = Date.now();
    const startedAt  = sessionStartTimeMs;
    const replay = {
      startMs: startedAt ?? timeline[0]?.startMs ?? endedAt,
      endMs: endedAt,
      // XP this session earned (5 per full 10 min tracked, docs/xp.md).
      // [s'up s'core — RETIRED] score: computeSupScore(sessionStats),
      score: sessionXp({ sit: Object.values(sessionStats).reduce((sum, ms) => sum + (ms ?? 0), 0) }),
      timeline,
    };
    setSummaryReplay(replay);
    const persist = (patch: Partial<StoredSessionSummary>) => {
      if (!storedSummaryRef.current) return;
      storedSummaryRef.current = { ...storedSummaryRef.current, ...patch };
      if (currentUserId) saveLastSessionSummary(currentUserId, storedSummaryRef.current);
    };
    storedSummaryRef.current = {
      version: 1, ...replay, highlights, comparison: null, message: null, color: "yellow",
    };
    persist({});
    setSummaryHighlights(highlights);
    setSummaryComparison(null);
    setSummaryMessage(null);
    setSummaryColor("yellow");
    setIsLoadingSummary(true);

    // End the session but keep the s'pots connected so it can be restarted from here.
    endSessionKeepConnected();

    // Highlights + previous-session comparison are computed on-device, shown
    // even if s'kipper can't be reached, and passed to it as context.
    const previous = startedAt !== null
      ? await fetchPreviousSession(currentUserId, startedAt)
      : null;
    const comparison = previous
      ? compareSessions(
          { durationMs: sessionTotalMs, stateTotals: sessionStats },
          { durationMs: previous.totalDurationMs, stateTotals: previous.stateTotals },
        )
      : null;
    if (summaryId !== summaryIdRef.current) return;
    setSummaryComparison(comparison);
    persist({ comparison });

    let message = SUMMARY_FALLBACK_MESSAGE;
    let color: "green" | "yellow" | "red" = "yellow";
    try {
      const result = await aiProvider.getSessionSummary({
        sessionDurationMs,
        cpl,
        sessionStats,
        previousUpdates: updateHistory.map(h => h.text),
        comparison,
        highlights,
      });
      message = result.message;
      color = result.color;
    } catch {
      // fall back to the default message above
    }
    if (summaryId !== summaryIdRef.current) return;
    setSummaryMessage(message);
    setSummaryColor(color);
    setIsLoadingSummary(false);
    persist({ message, color });
  }, [topSensor.state.connected, bottomSensor.state.connected, sessionDurationMs, cpl, sessionStats, sessionTotalMs, updateHistory, getSessionTimeline, sessionStartTimeMs, currentUserId, endSessionKeepConnected]);

  const clearSummary = useCallback(() => {
    summaryIdRef.current++;
    storedSummaryRef.current = null;
    if (currentUserIdRef.current) clearLastSessionSummary(currentUserIdRef.current);
    setSummaryReplay(null);
    setSummaryMessage(null);
    setSummaryColor("yellow");
    setSummaryComparison(null);
    setSummaryHighlights([]);
    setIsLoadingSummary(false);
    setScrollEnabled(true);
  }, []);

  const handleStartNewSession = useCallback(() => {
    clearSummary();
    startNewSession();
  }, [clearSummary, startNewSession]);

  // s'troll: a running s'it session is ended through the normal path first, so
  // it's saved and its end-of-session summary shows on the s'it tab.
  const handleStartStroll = useCallback(() => {
    if (sessionActive) handleEndSession();
    startMode("walk");
  }, [sessionActive, handleEndSession, startMode]);

  // Also clear if a new session starts some other way (e.g. after reconnecting).
  useEffect(() => {
    if (sessionActive) clearSummary();
  }, [sessionActive, clearSummary]);

  // Collapse the summary card again whenever a new summary appears.
  const summaryStartMs = summaryReplay?.startMs;
  useEffect(() => {
    if (summaryStartMs != null) setSummaryExpanded(false);
  }, [summaryStartMs]);

  // Same for the s'troll card.
  const strollSummaryStartMs = stroll.summary.replay?.startMs;
  useEffect(() => {
    if (strollSummaryStartMs != null) setStrollSummaryExpanded(false);
  }, [strollSummaryStartMs]);

  // Restore the latest session's summary after an app restart.
  useEffect(() => {
    if (!currentUserId) return;
    let cancelled = false;
    const idAtStart = summaryIdRef.current;
    (async () => {
      const stored = await loadLastSessionSummary(currentUserId);
      if (!stored || cancelled) return;
      // Drop it if a newer session was recorded since (e.g. on another device).
      // Offline → null → keep showing it.
      const latest = await fetchPreviousSession(currentUserId, Date.now());
      if (cancelled) return;
      if (latest && Date.parse(latest.startedAt) >= stored.endMs) {
        clearLastSessionSummary(currentUserId);
        return;
      }
      // Don't replace a live session or a summary created while loading.
      if (sessionActiveRef.current || summaryIdRef.current !== idAtStart) return;
      storedSummaryRef.current = stored;
      setSummaryReplay({
        startMs: stored.startMs, endMs: stored.endMs, score: stored.score, timeline: stored.timeline,
      });
      setSummaryHighlights(stored.highlights);
      setSummaryComparison(stored.comparison);
      setSummaryMessage(stored.message ?? SUMMARY_FALLBACK_MESSAGE);
      setSummaryColor(stored.color);
      setIsLoadingSummary(false);
    })();
    return () => { cancelled = true; };
  }, [currentUserId]);

  // A terminated process cannot run the normal End button handler. Restore
  // its last saved timeline and generate the same summary after relaunch.
  useEffect(() => {
    const recovered = recoveredDeskSession;
    if (!recovered || !currentUserId || recovered.userId !== currentUserId) return;
    let cancelled = false;
    const summaryId = ++summaryIdRef.current;
    (async () => {
      let timeline: PostureSegment[] = [];
      try {
        const raw = await AsyncStorage.getItem('sup_posture_session_live_v1');
        const live = raw ? JSON.parse(raw) : null;
        if (live?.sessionStartMs === recovered.startedAt && Array.isArray(live.timeline)) {
          timeline = live.timeline.filter((segment: PostureSegment) =>
            typeof segment.startMs === 'number' && typeof segment.endMs === 'number'
            && typeof segment.state === 'string' && segment.startMs < recovered.savedAt)
            .map((segment: PostureSegment) => ({ ...segment, endMs: Math.min(segment.endMs, recovered.savedAt) }));
        }
      } catch { /* A missing timeline must not prevent recovering the session. */ }
      if (cancelled || summaryId !== summaryIdRef.current) return;
      const highlights = computeSessionHighlights(timeline);
      const total = Object.values(recovered.stateTotals).reduce((sum, ms) => sum + (ms ?? 0), 0);
      const replay = { startMs: recovered.startedAt, endMs: recovered.savedAt,
        score: sessionXp({ sit: total }), timeline };
      storedSummaryRef.current = { version: 1, ...replay, highlights, comparison: null, message: null, color: 'yellow' };
      saveLastSessionSummary(currentUserId, storedSummaryRef.current);
      setSummaryReplay(replay); setSummaryHighlights(highlights); setSummaryComparison(null);
      setSummaryMessage(null); setSummaryColor('yellow'); setIsLoadingSummary(true);
      let message = SUMMARY_FALLBACK_MESSAGE;
      let color: 'green' | 'yellow' | 'red' = 'yellow';
      try {
        const result = await aiProvider.getSessionSummary({ sessionDurationMs: total, cpl: recovered.cpl,
          sessionStats: recovered.stateTotals, previousUpdates: [], comparison: null, highlights });
        message = result.message; color = result.color;
      } catch { /* The local summary remains useful if the coach is offline. */ }
      if (cancelled || summaryId !== summaryIdRef.current || !storedSummaryRef.current) return;
      setSummaryMessage(message); setSummaryColor(color); setIsLoadingSummary(false);
      storedSummaryRef.current = { ...storedSummaryRef.current, message, color };
      saveLastSessionSummary(currentUserId, storedSummaryRef.current);
    })();
    return () => { cancelled = true; };
  }, [currentUserId, recoveredDeskSession]);

  if (!fontsLoaded) return null;

  return (
    <View style={s.safe}>
      <Svg width={SCREEN_W} height={SCREEN_H} style={StyleSheet.absoluteFill} pointerEvents="none">
        <Defs>
          <RadialGradient id="d1" cx="50%" cy="50%" r="50%">
            <Stop offset="0%"   stopColor="rgba(179, 163, 225, 1)" stopOpacity="1" />
            <Stop offset="100%" stopColor="rgba(179, 163, 225, 0)" stopOpacity="0" />
          </RadialGradient>
          <RadialGradient id="d2" cx="50%" cy="50%" r="50%">
            <Stop offset="0%"   stopColor={blobColor} stopOpacity="1" />
            <Stop offset="100%" stopColor={blobColor} stopOpacity="0" />
          </RadialGradient>
        </Defs>
        <Ellipse cx={SCREEN_W * 0.05} cy={SCREEN_H * 0.05} rx={320} ry={320} fill="url(#d1)" />
        <Ellipse cx={SCREEN_W * 0.95} cy={SCREEN_H * 0.95} rx={320} ry={320} fill="url(#d2)" />
      </Svg>
      <CalibrationModal visible={showCalibModal} onClose={() => setShowCalibModal(false)} />
      <WalkCalibrationModal visible={showWalkCalibModal} onClose={() => setShowWalkCalibModal(false)} />
      <SquatCalibrationFlow visible={showSquatCalibModal} onClose={() => setShowSquatCalibModal(false)} />

      {/* s'update modal */}
      <Modal visible={showUpdateModal} transparent animationType="fade" onRequestClose={handleCloseUpdateModal}>
        <View style={su.overlay}>
          <View style={[su.card, { borderColor: INSIGHT_BORDER[updateColor] }]}>
            <PressFeedback style={su.closeBtn} onPress={handleCloseUpdateModal}>
              <Text style={su.closeText}>×</Text>
            </PressFeedback>
            <InfoButton onPress={() => setShowSkipperInfo(true)} color={colours.primary} />
            <Text style={su.title}>s'update!</Text>
            <Image source={INSIGHT_MASCOT[updateColor]} style={su.mascot} resizeMode="contain" />
            <Text style={su.body}>
              {isLoadingUpdate
                ? "s'kipper is thinking..."
                : updateMessage ?? ""}
            </Text>
          </View>
        </View>
      </Modal>

      <InfoModal
        metricKey={showSkipperInfo ? "skipper" : null}
        onClose={() => setShowSkipperInfo(false)}
        metricInfo={SKIPPER_INFO}
      />
      <InfoModal
        metricKey={summaryInfoKey}
        onClose={() => setSummaryInfoKey(null)}
        metricInfo={SUMMARY_INFO}
      />

      <InterventionModal />
      <MovementNudgeModal />

      <ScrollView showsVerticalScrollIndicator={false} scrollEnabled={scrollEnabled}>
        <HeaderBar />

        <View style={s.container}>
        {tutorialStep === "modes-tip" && (
          <View style={s.tutorialTip}>
            <Image
              source={require("../../assets/images/mascot_tutorial.png")}
              style={s.tutorialTipMascot}
              resizeMode="contain"
            />
            <View style={s.tutorialTipTextWrap}>
              <Text style={s.tutorialTipText}>
                choose s’it for sitting, s’troll for walking, or s’quat for squat movements. only one runs at a time. connect your s’pots, calibrate your chosen mode, then tap start when you’re ready.
              </Text>
              <TutorialActions>
                <PressFeedback feedback="link" onPress={() => setTutorialStep("figure-tip")}>
                  <Text style={s.tutorialTipNext}>next {'>>'}</Text>
                </PressFeedback>
              </TutorialActions>
            </View>
          </View>
        )}

        <ModeTabs
          mode={mode}
          onChange={setMode}
          style={tutorialStep === "modes-tip" && s.tutorialHighlight}
        />

        {/* Connection pills — shared by both modes */}
        <View style={s.pillRow}>
          {(["top", "bottom"] as const).map((slot) => {
            const sensor    = slot === "top" ? topSensor : bottomSensor;
            const connected = sensor.state.connected;
            return (
              <View key={slot} style={[s.pill, { backgroundColor: connected ? "#E8F5E9" : "#F5F5F5" }]}>
                <View style={[s.pillDot, { backgroundColor: connected ? "#4CAF50" : "#ccc" }]} />
                <Text style={[s.pillText, { color: connected ? "#2E7D32" : "#999" }]}>
                  {slot} s'pot {connected ? "connected" : "disconnected"}
                </Text>
              </View>
            );
          })}
        </View>

        {/* s'troll: live standing/walking + walking form (IMUContext walkPosture) */}
        {mode === "walk" && (
          <>
            {bothConnected && !walkBaseline && (
              <CalibrationBanner modeName="s'troll" onPress={() => setShowWalkCalibModal(true)} />
            )}
            <WalkModeView onStart={handleStartStroll} onEnd={endMode} onUpdate={handleOpenUpdateModal} />
            <StrollStats />
            <SensorReadings />

            {/* Recent history: s'troll end summary + s'update history */}
            {(stroll.summary.replay || walkUpdateHistory.length > 0) && (
              <View style={su.historySection}>
                <Text style={su.historyHeading}>recent history</Text>
                {stroll.summary.replay && (
                  <SessionSummaryCard
                    title="s'troll end summary"
                    replay={stroll.summary.replay}
                    message={stroll.summary.message}
                    color={stroll.summary.color}
                    loading={stroll.summary.loading}
                    highlights={stroll.summary.highlights}
                    comparison={stroll.summary.comparison}
                    compareLabel="vs last s'troll"
                    loadingText="s'kipper is reviewing your s'troll..."
                    expanded={strollSummaryExpanded}
                    onToggle={() => setStrollSummaryExpanded((v) => !v)}
                    onInfo={() => setSummaryInfoKey("stroll")}
                    stateColors={WALK_REPLAY_COLORS}
                    stateLabels={WALK_REPLAY_LABELS}
                    renderFigure={renderWalkReplayFigure}
                    emptyText="this s'troll was too short to replay."
                    onScrubbingChange={(scrubbing) => setScrollEnabled(!scrubbing)}
                  />
                )}
                <UpdateHistoryCard
                  entries={walkUpdateHistory}
                  expanded={updatesExpanded}
                  onToggle={() => setUpdatesExpanded((v) => !v)}
                />
              </View>
            )}
          </>
        )}

        {mode === "squat" && (<>
          {bothConnected && !squat.baseline && (
            <CalibrationBanner modeName="s'quat" onPress={() => setShowSquatCalibModal(true)} />
          )}
          <SquatModeView onStart={() => { if (sessionActive) handleEndSession(); startMode("squat"); }} sensorReadings={<SensorReadings />} updateHistory={squatUpdateHistory} onScrubbingChange={(dragging) => setScrollEnabled(!dragging)} />
        </>)}

        {mode === "desk" && (<>
        {/* Calibration banner */}
        {bothConnected && !isNeutralCalibrated && (
          <CalibrationBanner modeName="s'it" onPress={() => setShowCalibModal(true)} />
        )}

        {tutorialStep === "figure-tip" && (
          <View style={s.tutorialTip}>
            <Image
              source={require("../../assets/images/mascot_tutorial.png")}
              style={s.tutorialTipMascot}
              resizeMode="contain"
            />
            <View style={s.tutorialTipTextWrap}>
              <Text style={s.tutorialTipText}>
                see real-time feedback on your posture here: once s'it is running, this figure updates live to show how you're sitting right now.
              </Text>
              <TutorialActions>
                <PressFeedback feedback="link" onPress={() => setTutorialStep("supdate-tip")}>
                  <Text style={s.tutorialTipNext}>next {'>>'}</Text>
                </PressFeedback>
              </TutorialActions>
            </View>
          </View>
        )}

        {/* Figure card */}
        <View
          style={[
            s.figureCard,
            { borderColor: figureColor + "33" },
            tutorialStep === "figure-tip" && s.tutorialHighlight,
          ]}
        >
          {isTracking && (
            <View style={[s.stateLabelStrip, { backgroundColor: STATE_BG_COLORS[currentState] }]}>
              <Ionicons name={STATE_INFO[currentState].icon as any} size={14} color={figureColor} />
              <Text style={[s.stateLabelText, { color: figureColor }]}>
                {STATE_INFO[currentState].label}
              </Text>
            </View>
          )}
          <View style={s.figureWrapper}>
            <DeskPostureFigure
              state={currentState}
              score={displayScore}
            />
          </View>
          <View style={s.stateInfo}>
            <Text style={s.stateDescription}>{figureDescription}</Text>
            {isTracking && posture && (
              <Text style={s.debugText}>
                Δpitch {posture.pitchDiff.toFixed(2)}°  Δroll {posture.rollDiff.toFixed(2)}°{"  "}{timeInStateMin}min
              </Text>
            )}
          </View>
        </View>

        {/* Action buttons */}
        {bothConnected && (
          <>
            {tutorialStep === "supdate-tip" && (
              <View style={s.tutorialTip}>
                <Image
                  source={require("../../assets/images/mascot_tutorial.png")}
                  style={s.tutorialTipMascot}
                  resizeMode="contain"
                />
                <View style={s.tutorialTipTextWrap}>
                  <Text style={s.tutorialTipText}>
                    click the 's'update' button to get a mid-session update on how you are doing overall and how close you are to your daily goal. you can use it once every 2 hours.
                  </Text>
                  <TutorialActions>
                    <PressFeedback feedback="link" onPress={() => setTutorialStep("end-session-tip")}>
                      <Text style={s.tutorialTipNext}>next {'>>'}</Text>
                    </PressFeedback>
                  </TutorialActions>
                </View>
              </View>
            )}

            {tutorialStep === "end-session-tip" && (
              <View style={s.tutorialTip}>
                <Image
                  source={require("../../assets/images/mascot_tutorial.png")}
                  style={s.tutorialTipMascot}
                  resizeMode="contain"
                />
                <View style={s.tutorialTipTextWrap}>
                  <Text style={s.tutorialTipText}>
                    click 'end session' button to end your session.
                  </Text>
                  <TutorialActions>
                    <PressFeedback feedback="link" onPress={() => setTutorialStep("go-stats-tip")}>
                      <Text style={s.tutorialTipNext}>next {'>>'}</Text>
                    </PressFeedback>
                  </TutorialActions>
                </View>
              </View>
            )}

            <View style={s.actionRow}>
              {activeMode && activeMode !== "desk" && isNeutralCalibrated ? (
                <PressFeedback style={s.updateBtn} onPress={handleStartNewSession}>
                  <Text style={s.updateBtnText}>switch to s'it</Text>
                </PressFeedback>
              ) : sessionActive ? (
                <>
                  <PressFeedback
                    style={[s.updateBtn, tutorialStep === "supdate-tip" && s.tutorialHighlight]}
                    onPress={handleOpenUpdateModal}
                  >
                    <Text style={s.updateBtnText}>s'update</Text>
                  </PressFeedback>
                  <PressFeedback
                    style={[s.disconnectBtn, tutorialStep === "end-session-tip" && s.tutorialHighlight]} 
                    onPress={handleEndSession}>
                    <Text style={s.disconnectBtnText}>end s'ession</Text>
                  </PressFeedback>
                </>
              ) : isNeutralCalibrated ? (
                <PressFeedback style={s.updateBtn} onPress={handleStartNewSession}>
                  <Text style={s.updateBtnText}>start s'it</Text>
                </PressFeedback>
              ) : null}
            </View>
          </>
        )}

        {/* Session stats — only when tracking */}
        {isTracking && (
          <SessionStatsRow
            sessionDurationMs={sessionDurationMs}
            timeInCurrentStateMs={timeInCurrentStateMs}
            currentState={currentState}
          />
        )}

        {/* Session posture breakdown */}
        <SessionBreakdown
          sessionStats={sessionStats}
          sessionTotalMs={sessionTotalMs}
          isTracking={isTracking}
        />

        {/* Raw sensor debug */}
        <SensorReadings />

        {/* Recent history: s'it end summary + s'update history, each a collapsible card */}
        {(summaryReplay || updateHistory.length > 0) && (
          <View style={su.historySection}>
            <Text style={su.historyHeading}>recent history</Text>

            {/* End-of-session summary — stays until a new session starts */}
            {summaryReplay && (
              <SessionSummaryCard
                title="s'it end summary"
                replay={summaryReplay}
                message={summaryMessage}
                color={summaryColor}
                loading={isLoadingSummary}
                highlights={summaryHighlights}
                comparison={summaryComparison}
                compareLabel="vs last session"
                loadingText="s'kipper is reviewing your session..."
                expanded={summaryExpanded}
                onToggle={() => setSummaryExpanded((v) => !v)}
                onInfo={() => setSummaryInfoKey("summary")}
                stateColors={STATE_COLORS}
                stateLabels={STATE_LABELS}
                onScrubbingChange={(scrubbing) => setScrollEnabled(!scrubbing)}
              />
            )}

            {/* s'update history */}
            <UpdateHistoryCard
              entries={updateHistory}
              expanded={updatesExpanded}
              onToggle={() => setUpdatesExpanded((v) => !v)}
            />
          </View>
        )}
        </>)}

        <View style={{ height: 120 }} />
        </View>
      </ScrollView>
    </View>
  );
}

// ── Session stats styles ──────────────────────────────────────────────────────

const ss = StyleSheet.create({
  container: {
    backgroundColor: "#fff", borderRadius: 20, padding: 16,
    alignSelf: "stretch", marginBottom: 16,
    ...Platform.select({ ios: { shadowColor: "#000", shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.06, shadowRadius: 8 }, android: { elevation: 2 } }),
  },
  timeRow:     { flexDirection: "row", alignItems: "center" },
  timeBlock:   { flex: 1, alignItems: "center" },
  timeValue:   { fontSize: 22, color: colours.textPrimary, fontFamily: "Agrandir-Regular" },
  timeLabel:   { fontSize: 11, color: colours.textSecondary, marginTop: 2, fontFamily: "Agrandir-Regular" },
  timeDivider: { width: 1, height: 36, backgroundColor: "#E0E0E0" },
  // Overrides InfoButton's default absolute top-right positioning so it sits
  // inline next to a card title (the session end summary header).
  strainInfoBtn: { position: "relative", top: 0, right: 0 },
});

// ── Session breakdown styles ──────────────────────────────────────────────────

const sb = StyleSheet.create({
  container: {
    backgroundColor: "#fff", borderRadius: 20, padding: 16,
    alignSelf: "stretch", marginBottom: 16,
    ...Platform.select({ ios: { shadowColor: "#000", shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.06, shadowRadius: 8 }, android: { elevation: 2 } }),
  },
  header:    { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 12 },
  title:     { fontSize: 15, color: colours.textPrimary, fontFamily: "Agrandir-Regular" },
  goodPct:   { fontSize: 15, fontFamily: "Agrandir-Regular" },
  stackedBar:{ height: 10, borderRadius: 5, overflow: "hidden", flexDirection: "row", marginBottom: 14, backgroundColor: "#F0F0F0" },
  rows:      { gap: 10 },
  row:       { flexDirection: "row", alignItems: "center", gap: 8 },
  dot:       { width: 8, height: 8, borderRadius: 4, flexShrink: 0 },
  stateLabel:{ flex: 1, fontSize: 13, color: colours.textPrimary, fontFamily: "Agrandir-Regular" },
  statePct:  { fontSize: 13, minWidth: 36, textAlign: "right", fontFamily: "Agrandir-Regular" },
  stateTime: { fontSize: 12, color: colours.textSecondary, minWidth: 40, textAlign: "right", fontFamily: "Agrandir-Regular" },
  activityRow: { flexDirection: "row", justifyContent: "space-between", marginTop: 14, paddingTop: 12, borderTopWidth: 1, borderTopColor: "#F0F0F0" },
  activityText: { fontSize: 12, color: colours.textSecondary, fontFamily: "Agrandir-Regular" },
});

// ── End-of-session summary card styles ───────────────────────────────────────

const sm = StyleSheet.create({
  card: {
    backgroundColor: "#fff", borderRadius: 20, padding: 16,
    alignSelf: "stretch", marginBottom: 16,
    ...Platform.select({ ios: { shadowColor: "#000", shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.06, shadowRadius: 8 }, android: { elevation: 2 } }),
  },
  titleRow:   { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 12 },
  titleRowCollapsed: { marginBottom: 0 },
  title:      { fontSize: 18, color: "#1D014A", fontFamily: "Agrandir-GrandHeavy" },
  // Pushes the collapse chevron to the right edge of the card header.
  chevron:    { marginLeft: "auto" },
  skipperRow: { marginTop: 4 },
});

// ── Intervention modal styles ─────────────────────────────────────────────────

const iv = StyleSheet.create({
  overlay:   { flex: 1, backgroundColor: "rgba(0,0,0,0.5)", justifyContent: "flex-end" },
  sheet:     { backgroundColor: "#fff", borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 28, paddingBottom: 44 },
  iconRow:   { alignItems: "center", marginBottom: 16 },
  iconBg:    { width: 56, height: 56, borderRadius: 28, backgroundColor: "#F0EDFF", alignItems: "center", justifyContent: "center" },
  title:     { fontSize: 18, color: colours.textPrimary, marginBottom: 12, textAlign: "center", fontFamily: "Agrandir-Regular" },
  body:      { fontSize: 13, color: colours.textSecondary, lineHeight: 20, marginBottom: 16, textAlign: "center", fontFamily: "Agrandir-Regular" },
  cueCard:   { flexDirection: "row", alignItems: "flex-start", gap: 10, backgroundColor: "#F5F3FF", borderRadius: 12, padding: 14, marginBottom: 20 },
  cueText:   { fontSize: 13, color: colours.primary, flex: 1, lineHeight: 19, fontFamily: "Agrandir-Regular" },
  question:  { fontSize: 14, color: colours.textPrimary, textAlign: "center", marginBottom: 14, fontFamily: "Agrandir-Regular" },
  buttonRow: { flexDirection: "row", gap: 10 },
  notYetBtn: { flex: 1, paddingVertical: 14, borderRadius: 30, borderWidth: 1.5, borderColor: colours.border, alignItems: "center" },
  notYetText:{ fontSize: 14, color: colours.textSecondary, fontFamily: "Agrandir-Regular" },
  movedBtn:  { flex: 2, paddingVertical: 14, borderRadius: 30, backgroundColor: "#4CAF50", alignItems: "center" },
  movedText: { fontSize: 14, color: "#fff", fontFamily: "Agrandir-Regular" },
});

// ── Movement nudge styles ─────────────────────────────────────────────────────

const mv = StyleSheet.create({
  overlay:  { flex: 1, backgroundColor: "rgba(0,0,0,0.4)", justifyContent: "center", alignItems: "center", padding: 24 },
  card:     { backgroundColor: "#fff", borderRadius: 24, padding: 24, width: "100%", alignItems: "center" },
  emoji:    { fontSize: 40, marginBottom: 12 },
  title:    { fontSize: 20, color: colours.textPrimary, marginBottom: 10, fontFamily: "Agrandir-Regular" },
  body:     { fontSize: 13, color: colours.textSecondary, textAlign: "center", lineHeight: 19, marginBottom: 12, fontFamily: "Agrandir-Regular" },
  cue:      { fontSize: 13, color: colours.primary, textAlign: "center", marginBottom: 20, fontFamily: "Agrandir-Regular" },
  btn:      { backgroundColor: colours.primary, borderRadius: 30, paddingVertical: 14, paddingHorizontal: 32, marginBottom: 10 },
  btnText:  { fontSize: 14, color: "#fff", fontFamily: "Agrandir-Regular" },
});

// ── Screen styles ─────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  safe:      { flex: 1, backgroundColor: "#fff" },
  container: { paddingHorizontal: 20, paddingTop: 8, alignItems: "center" },

  pillRow: { alignSelf: "stretch", flexDirection: "row", gap: 8, marginBottom: 16 },
  pill:    { flex: 1, flexDirection: "row", alignItems: "center", gap: 6, borderRadius: 20, paddingVertical: 6, paddingHorizontal: 10 },
  pillDot: { width: 7, height: 7, borderRadius: 4 },
  pillText:{ fontSize: 12, fontFamily: "Agrandir-Regular" },

  calibrateBanner:      { alignSelf: "stretch", flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: "#FFF3E0", borderRadius: 14, padding: 14, marginBottom: 14 },
  calibrateBannerTitle: { fontSize: 13, color: "#E65100", fontFamily: "Agrandir-Regular" },
  calibrateBannerSub:   { fontSize: 12, color: "#BF360C", marginTop: 2, lineHeight: 17, fontFamily: "Agrandir-Regular" },

  tutorialTip: {
    alignSelf: "stretch",
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: "rgba(30, 24, 46, 0.94)",
    borderRadius: 18,
    paddingVertical: 12,
    paddingHorizontal: 16,
    marginBottom: 14,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 10,
    elevation: 6,
  },
  tutorialTipMascot: {
    width: 34,
    height: 34,
  },
  tutorialTipTextWrap: {
    flex: 1,
  },
  tutorialTipText: {
    fontFamily: "Agrandir-Regular",
    fontSize: 15,
    color: "#FFFFFF",
    lineHeight: 20,
    marginBottom: 4,
  },
  tutorialTipNext: {
    fontFamily: "Agrandir-Regular",
    fontSize: 15,
    fontWeight: "700",
    color: colours.primary,
    textDecorationLine: "underline",
  },

  figureCard: {
    backgroundColor: "#fff", borderRadius: 20, alignSelf: "stretch",
    marginBottom: 16, overflow: "hidden", borderWidth: 1.5,
    ...Platform.select({ ios: { shadowColor: "#000", shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.06, shadowRadius: 8 }, android: { elevation: 2 } }),
  },
  stateLabelStrip: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 16, paddingVertical: 10 },
  stateLabelText:  { fontSize: 14, flex: 1, fontFamily: "Agrandir-Regular" },
  figureWrapper:   { alignItems: "center", paddingVertical: 8 },
  stateInfo:       { paddingHorizontal: 16, paddingBottom: 16, alignItems: "center" },
  stateDescription:{ fontSize: 14, color: colours.textSecondary, textAlign: "center", lineHeight: 20, fontFamily: "Agrandir-Regular" },
  debugText:       { fontSize: 10, color: "#ccc", marginTop: 6, fontFamily: "monospace" },

  calibrateBtn: {
    alignSelf: "stretch", flexDirection: "row", alignItems: "center", gap: 8,
    borderWidth: 1.5, borderColor: colours.primary, borderRadius: 30,
    paddingVertical: 12, paddingHorizontal: 22, backgroundColor: "#fff",
    justifyContent: "center", marginBottom: 14,
  },
  calibrateBtnText:    { fontSize: 14, color: colours.primary, fontFamily: "Agrandir-Regular" },
  calibratedBadge:     { backgroundColor: "#4CAF50", borderRadius: 10, width: 20, height: 20, alignItems: "center", justifyContent: "center" },
  calibratedBadgeText: { color: "#fff", fontSize: 11, fontFamily: "Agrandir-Regular" },

  tipCard:   { backgroundColor: colours.primarySoft, borderRadius: 14, padding: 14, alignSelf: "stretch", marginBottom: 16 },
  tipHeader: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 6 },
  tipTitle:  { fontSize: 13, color: colours.primary, fontFamily: "Agrandir-Regular" },
  tipText:   { fontSize: 13, color: colours.textPrimary, lineHeight: 19, fontFamily: "Agrandir-Regular" },

  sensorDetailRow:   { alignSelf: "stretch", flexDirection: "row", gap: 10, marginBottom: 16 },
  sensorDetailCard:  { flex: 1, backgroundColor: "#fff", borderRadius: 12, padding: 12, borderWidth: 1, borderColor: colours.border },
  sensorDetailTitle: { fontSize: 12, color: colours.primary, marginBottom: 6, fontFamily: "Agrandir-GrandHeavy" },
  sensorDetailValue: { fontSize: 12, color: colours.textSecondary, lineHeight: 18, fontFamily: "Agrandir-Regular" },

  actionRow:         { alignSelf: "stretch", flexDirection: "row", gap: 12, marginBottom: 24 },

  tutorialHighlight: {
    borderWidth: 3,
    borderColor: "#5222AE",
    shadowColor: "#5222AE",
    shadowOpacity: 0.45,
    shadowRadius: 14,
    elevation: 10,
  },

  updateBtn:         { flex: 1, alignItems: "center", justifyContent: "center", paddingVertical: 14, borderRadius: 30, backgroundColor: "#AB99FA" },
  updateBtnText:     { fontSize: 15, color: "#fff", fontFamily: "Agrandir-Regular" },

  disconnectBtn:     { flex: 1, alignItems: "center", justifyContent: "center", paddingVertical: 14, borderRadius: 30, borderWidth: 1.5, borderColor: "#D32F2F", backgroundColor: "#fff" },
  disconnectBtnText: { fontSize: 15, color: "#D32F2F", fontFamily: "Agrandir-Regular" },
});

const su = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.35)",
    justifyContent: "center",
    alignItems: "center",
    padding: 28,
  },
  card: {
    backgroundColor: "#fff",
    borderRadius: 24,
    borderWidth: 2.5,
    borderColor: "#F5C842",
    padding: 24,
    width: "100%",
    alignItems: "center",
  },
  closeBtn: {
    position: "absolute",
    top: 12,
    left: 14,
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  closeText:  { fontSize: 24, color: "#888", lineHeight: 28, fontFamily: "Agrandir-Regular" },
  title:      { fontSize: 22, color: "#AB99FA", marginBottom: 12, fontFamily: "Agrandir-GrandHeavy", textAlign: "center" },
  mascot:     { width: 160, height: 160, marginBottom: 8 },
  body:       { fontSize: 17, color: "#333", textAlign: "center", lineHeight: 25, marginBottom: 12, fontFamily: "Agrandir-Regular" },

  // end-of-session summary: highlights + previous-session comparison
  summarySection: { alignSelf: "stretch", borderTopWidth: 1, borderTopColor: "#EEE", paddingTop: 12, marginBottom: 12, gap: 6 },
  highlightLine:  { fontSize: 14, color: "#333", lineHeight: 20, fontFamily: "Agrandir-Regular" },
  highlightLabel: { fontSize: 14, color: "#1D014A", fontFamily: "Agrandir-GrandHeavy" },
  compareRow:     { flexDirection: "row", alignItems: "center", gap: 8 },
  compareLabel:   { flex: 1, fontSize: 14, color: "#333", fontFamily: "Agrandir-Regular" },
  compareValue:   { fontSize: 14, color: "#333", minWidth: 52, textAlign: "right", fontFamily: "Agrandir-Regular" },
  compareChange:  { fontSize: 14, minWidth: 76, textAlign: "right", fontFamily: "Agrandir-Regular" },

  historySection: { alignSelf: "stretch", marginTop: 24, marginBottom: 8 },
  historyHeading: { fontSize: 28, fontFamily: "Agrandir-GrandHeavy", color: "#1D014A", marginBottom: 14 },
  historyHeadingApostrophe: { fontFamily: "Arial" },
  historyItem:    { flexDirection: "row", alignItems: "flex-start", gap: 10, marginBottom: 12 },
  historyMascot:  { width: 70, height: 70 },
  historyBubble:  { flex: 1, backgroundColor: "#fff", borderRadius: 16, padding: 12, shadowColor: "#000", shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.06, shadowRadius: 4, elevation: 2 },
  historyText:    { fontSize: 13, color: "#333", lineHeight: 19, marginBottom: 6, fontFamily: "Agrandir-Regular" },
  historyTime:    { fontSize: 11, color: "#AB99FA", fontFamily: "Agrandir-Regular" },
});
