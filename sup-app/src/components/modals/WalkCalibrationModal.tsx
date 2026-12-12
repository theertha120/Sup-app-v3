import PressFeedback from "@/src/components/ui/PressFeedback";
/**
 * WalkCalibrationModal.tsx
 *
 * 6-step walk-mode s'pot calibration.
 *
 * Step 1 — stand tall & still (3s): standing zero + "still" motion level.
 * Step 2 — lean forward  (3s) ┐
 * Step 3 — lean backward (3s) │ standing lean ranges, measured from the
 * Step 4 — lean right    (3s) │ standing zero (same as desk steps 2–5)
 * Step 5 — lean left     (3s) ┘
 * Step 6 — walk naturally (10s): walking zero, averaged over strides, + "walking"
 *          motion level. With step 1 it sets the standing_still / walking line.
 *
 * Walking form states (same as desk mode) are classified from the walking zero,
 * with mounting orientation from the standing leans; like desk, the lean ranges
 * are shown but do not rescale the degree bands. Capture logic lives in IMUContext.tsx
 * (startWalkCalibrationStep).
 */

import React, { useEffect, useState } from "react";
import { Modal, View, Text, StyleSheet, ScrollView, ActivityIndicator } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useIMUContext, WalkCalibrationStep } from "../../contexts/IMUContext";
import { colours } from "../../../theme/colours";
import WalkPostureFigure from "../desk/WalkPostureFigure";
import {
  UPRIGHT, FORWARD_LEAN, BACKWARD_LEAN, TILTED_RIGHT, TILTED_LEFT, Joints,
} from "../desk/DeskPostureFigure";

const STEP_NUMBERS: WalkCalibrationStep[] = [1, 2, 3, 4, 5, 6];
const LAST_STEP = 6;

interface StepConfig {
  title:       string;
  instruction: string;
  subtext:     string;
  startLabel:  string;
  holdLabel:   string;
  color:       string;
  /** Figure: walking loop, or a lean demo looping upright ↔ `pose`. */
  walking:     boolean;
  pose:        Joints;
  /** Live lean readout for lean steps. */
  liveAxis:    "sagittal" | "lateral" | null;
  liveLabel:   string;
  /** Low-confidence warning copy (steps 2, 4, 6). */
  warnTitle?:  string;
  warnBody?:   string;
}

const LEAN_WARNING = {
  warnTitle: "that lean looked pretty small",
  warnBody:  "we couldn't clearly tell which way your s'pots are facing from that — redo this step and lean further so we can tell for sure.",
};

const STEPS: Record<WalkCalibrationStep, StepConfig> = {
  1: {
    title:       "step 1 of 6 — stand tall",
    instruction: "stand up straight in your best posture, arms relaxed by your sides, and hold still.",
    subtext:     "this sets your standing zero, and shows us what standing still looks like.",
    startLabel:  "start — hold for 3 seconds",
    holdLabel:   "hold still…",
    color:       colours.primary,
    walking:     false, pose: UPRIGHT,
    liveAxis:    null, liveLabel: "",
  },
  2: {
    title:       "step 2 of 6 — lean forward",
    instruction: "still standing, slowly hunch forward the way you would when slouching. go as far as you'd consider bad posture, then hold there.",
    subtext:     "keep your feet planted. don't push into discomfort.",
    startLabel:  "start — hold for 3 seconds",
    holdLabel:   "hold the lean…",
    color:       "#BA7517",
    walking:     false, pose: FORWARD_LEAN,
    liveAxis:    "sagittal", liveLabel: "forward lean",
    ...LEAN_WARNING,
  },
  3: {
    title:       "step 3 of 6 — lean backward",
    instruction: "gently extend your back and lean backward, as far as you'd consider over-arching. hold there.",
    subtext:     "keep your feet planted and knees soft. don't push into discomfort.",
    startLabel:  "start — hold for 3 seconds",
    holdLabel:   "hold the lean…",
    color:       "#7B5EA7",
    walking:     false, pose: BACKWARD_LEAN,
    liveAxis:    "sagittal", liveLabel: "backward lean",
  },
  4: {
    title:       "step 4 of 6 — lean right",
    instruction: "lean your upper body to the right, sliding your right hand down your leg. hold there.",
    subtext:     "keep your hips level and both feet on the floor.",
    startLabel:  "start — hold for 3 seconds",
    holdLabel:   "hold the lean…",
    color:       "#993C56",
    walking:     false, pose: TILTED_RIGHT,
    liveAxis:    "lateral", liveLabel: "right lean",
    ...LEAN_WARNING,
  },
  5: {
    title:       "step 5 of 6 — lean left",
    instruction: "lean your upper body to the left, sliding your left hand down your leg. hold there.",
    subtext:     "your left and right ranges are often different — we measure both separately.",
    startLabel:  "start — hold for 3 seconds",
    holdLabel:   "hold the lean…",
    color:       "#1D7A6E",
    walking:     false, pose: TILTED_LEFT,
    liveAxis:    "lateral", liveLabel: "left lean",
  },
  6: {
    title:       "step 6 of 6 — walk naturally",
    instruction: "walk around at your normal pace with good posture until the countdown ends.",
    subtext:     "a hallway or a few laps of the room works. this teaches s'up what your good walking posture looks like.",
    startLabel:  "start — walk for 10 seconds",
    holdLabel:   "keep walking…",
    color:       "#2E7D32",
    walking:     true, pose: UPRIGHT,
    liveAxis:    null, liveLabel: "",
    warnTitle:   "that didn't look like walking",
    warnBody:    "we barely felt any steps. redo this step and keep walking for the whole 10 seconds.",
  },
};

// ── Lean demo: loop the figure upright ↔ target so the motion is the instruction ──

function LeanDemoFigure({ target, color }: { target: Joints; color: string }) {
  const [leaning, setLeaning] = useState(false);
  useEffect(() => {
    if (target === UPRIGHT) return;
    const id = setInterval(() => setLeaning((v) => !v), 1600);
    return () => clearInterval(id);
  }, [target]);
  return <WalkPostureFigure color={color} walking={false} pose={leaning ? target : UPRIGHT} />;
}

// ── Live lean readout, measured from the standing zero (step 1) ──

function LiveLeanReadout({ axis, label, color }: {
  axis: "sagittal" | "lateral"; label: string; color: string;
}) {
  const { topSensor, bottomSensor, walkCalibration } = useIMUContext();
  const top = topSensor.latest; const bottom = bottomSensor.latest;
  const zero = walkCalibration.standingNeutral;
  let value = "--";
  if (top && bottom) {
    const diff = axis === "sagittal"
      ? (top.angle.roll  - (zero?.topRoll  ?? 0)) - (bottom.angle.roll  - (zero?.bottomRoll  ?? 0))
      : (top.angle.pitch - (zero?.topPitch ?? 0)) - (bottom.angle.pitch - (zero?.bottomPitch ?? 0));
    value = Math.abs(diff).toFixed(1);
  }
  return (
    <View style={[live.container, { borderColor: color }]}>
      <Text style={[live.label, { color }]}>{label}</Text>
      <Text style={[live.value, { color }]}>{value}°</Text>
      <Text style={live.hint}>
        {zero ? "current angle from your standing zero" : "do step 1 first for an accurate angle"}
      </Text>
    </View>
  );
}

// ── Main modal ────────────────────────────────────────────────────────────────

interface Props {
  visible: boolean;
  onClose: () => void;
}

const noneCaptured = () => STEP_NUMBERS.map(() => false);

export default function WalkCalibrationModal({ visible, onClose }: Props) {
  const {
    walkCalibration, walkBaseline,
    startWalkCalibrationStep, resetWalkCalibration, bothConnected, sensorsReady,
  } = useIMUContext();

  const canCalibrate = bothConnected && sensorsReady;

  const [viewingStep,   setViewingStep]   = useState<WalkCalibrationStep>(1);
  // Local so the result stays on screen after IMUContext clears the countdown.
  const [stepsCaptured, setStepsCaptured] = useState<boolean[]>(noneCaptured);
  // Redoing one step from the "all done" summary.
  const [reviewing,     setReviewing]     = useState(false);

  const step       = STEPS[viewingStep];
  const stepColor  = step.color;
  const isRunning  = walkCalibration.currentStep === viewingStep
                     && walkCalibration.countdown !== null && walkCalibration.countdown > 0;
  const isDone     = walkCalibration.currentStep === viewingStep && walkCalibration.countdown === 0;
  const isCaptured = stepsCaptured[viewingStep - 1];
  const stepDone   = walkCalibration.stepComplete[viewingStep - 1];
  const allDone    = walkCalibration.isComplete;
  const lowConfidence = walkCalibration.lowConfidenceStep === viewingStep;

  const setCaptured = (n: WalkCalibrationStep, v: boolean) =>
    setStepsCaptured((prev) => { const u = [...prev]; u[n - 1] = v; return u; });

  useEffect(() => {
    if (isDone) setCaptured(viewingStep, true);
  }, [isDone]);

  useEffect(() => {
    if (visible && !walkCalibration.isComplete) {
      setViewingStep(1);
      setStepsCaptured(noneCaptured());
    }
    if (visible) setReviewing(false);
  }, [visible]);

  const capture = () => {
    if (!canCalibrate) return;
    setCaptured(viewingStep, false);
    startWalkCalibrationStep(viewingStep);
  };

  const handleRedoAll = () => {
    resetWalkCalibration();
    setViewingStep(1);
    setStepsCaptured(noneCaptured());
    setReviewing(false);
  };

  const handleClose = () => {
    setViewingStep(1);
    setStepsCaptured(noneCaptured());
    setReviewing(false);
    onClose();
  };

  const goNext = () => {
    if (viewingStep < LAST_STEP) setViewingStep((v) => (v + 1) as WalkCalibrationStep);
  };
  const goBack = () => {
    if (viewingStep > 1) setViewingStep((v) => (v - 1) as WalkCalibrationStep);
  };

  const reviewStep = (n: WalkCalibrationStep) => {
    setReviewing(true);
    setViewingStep(n);
  };

  return (
    <Modal visible={visible} transparent animationType="slide">
      <View style={s.overlay}>
        <View style={s.sheet}>
          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={s.scroll}>

            <View style={s.headerRow}>
              <Text style={s.brand}>s'troll calibration</Text>
              <PressFeedback onPress={handleClose} style={s.closeBtn}>
                <Ionicons name="close" size={20} color="#999" />
              </PressFeedback>
            </View>

            {allDone && !reviewing ? (
              <View style={s.allDoneContainer}>
                <Ionicons name="checkmark-circle" size={56} color="#4CAF50" />
                <Text style={s.allDoneTitle}>s'troll calibration complete</Text>
                {walkBaseline && (
                  <View style={s.summaryCard}>
                    <Text style={s.summaryTitle}>your standing ranges</Text>
                    {[
                      { label: "forward range",  value: `${walkBaseline.maxForwardDeg.toFixed(1)}°`  },
                      { label: "backward range", value: `${walkBaseline.maxBackwardDeg.toFixed(1)}°` },
                      { label: "right range",    value: `${walkBaseline.maxRightDeg.toFixed(1)}°`    },
                      { label: "left range",     value: `${walkBaseline.maxLeftDeg.toFixed(1)}°`     },
                      { label: "calibrated",     value: new Date(walkBaseline.capturedAt).toLocaleDateString() },
                    ].map((row) => (
                      <View key={row.label} style={s.summaryRow}>
                        <Text style={s.summaryLabel}>{row.label}</Text>
                        <Text style={s.summaryValue}>{row.value}</Text>
                      </View>
                    ))}
                  </View>
                )}
                <Text style={s.allDoneSub}>
                  s'up can now tell when you're standing still or walking, and check your form while you walk.
                </Text>
                <View style={s.allDoneButtons}>
                  <PressFeedback style={s.redoBtn} onPress={handleRedoAll}>
                    <Text style={s.redoBtnText}>redo calibration</Text>
                  </PressFeedback>
                  <PressFeedback style={s.doneBtn} onPress={handleClose}>
                    <Text style={s.doneBtnText}>done</Text>
                  </PressFeedback>
                </View>

                <Text style={s.recalOneLabel}>or recalibrate just one step:</Text>
                <View style={s.recalOneRow}>
                  {STEP_NUMBERS.map((n) => (
                    <PressFeedback
                      key={n}
                      style={[s.recalOneChip, { borderColor: STEPS[n].color }]}
                      onPress={() => reviewStep(n)}
                    >
                      <Text style={[s.recalOneChipText, { color: STEPS[n].color }]}>{n}</Text>
                    </PressFeedback>
                  ))}
                </View>
              </View>

            ) : (
              <>
                {reviewing && (
                  <PressFeedback feedback="scale" onPress={() => setReviewing(false)} style={s.backToSummary} hitSlop={8}>
                    <Ionicons name="arrow-back" size={14} color={colours.primary} />
                    <Text style={s.backToSummaryText}>back to summary</Text>
                  </PressFeedback>
                )}

                {/* Step dots */}
                <View style={s.dotsRow}>
                  {STEP_NUMBERS.map((n) => {
                    const done = walkCalibration.stepComplete[n - 1];
                    const active = viewingStep === n;
                    return (
                      <PressFeedback key={n} onPress={() => !isRunning && setViewingStep(n)} hitSlop={8} style={{ paddingVertical: 6 }}>
                        <View style={{
                          width: done ? 24 : 8, height: 8, borderRadius: 4,
                          backgroundColor: done || active ? STEPS[n].color : "#E0E0E0",
                          opacity: active ? 1 : done ? 0.8 : 0.4,
                        }} />
                      </PressFeedback>
                    );
                  })}
                </View>

                <Text style={[s.stepTitle, { color: stepColor }]}>{step.title}</Text>

                <View style={{ opacity: canCalibrate ? 1 : 0.4 }} pointerEvents={canCalibrate ? "auto" : "none"}>
                  <View style={s.diagramWrap}>
                    {step.walking
                      ? <WalkPostureFigure color={stepColor} walking />
                      : <LeanDemoFigure key={viewingStep} target={step.pose} color={stepColor} />}
                  </View>
                  <Text style={s.instruction}>{step.instruction}</Text>
                  <Text style={s.subtext}>{step.subtext}</Text>

                  {step.liveAxis && !isCaptured && (
                    <LiveLeanReadout axis={step.liveAxis} label={step.liveLabel} color={stepColor} />
                  )}

                  {viewingStep === 1 && !isCaptured && (
                    <View style={s.checklist}>
                      {["feet hip-width apart", "shoulders relaxed, arms by your sides", "head directly above shoulders", "eyes looking straight ahead"].map((item) => (
                        <View key={item} style={s.checkRow}>
                          <Ionicons name="checkmark-circle" size={15} color="#4CAF50" />
                          <Text style={s.checkText}>{item}</Text>
                        </View>
                      ))}
                    </View>
                  )}
                </View>

                {!bothConnected ? (
                  <View style={s.warningBanner}>
                    <Ionicons name="warning-outline" size={16} color="#E65100" />
                    <Text style={s.warningText}>connect both s'pots before calibrating</Text>
                  </View>
                ) : !sensorsReady && (
                  <View style={s.waitingBanner}>
                    <ActivityIndicator size="small" color={colours.primary} />
                    <Text style={s.waitingText}>waiting for your s'pots to get ready…</Text>
                  </View>
                )}

                {isCaptured ? (
                  <View style={s.capturedContainer}>
                    {lowConfidence ? (
                      <View style={s.capturedRowWarning}>
                        <Ionicons name="warning-outline" size={28} color="#E65100" />
                        <View style={{ flex: 1 }}>
                          <Text style={s.capturedTextWarning}>{step.warnTitle}</Text>
                          <Text style={s.capturedSubWarning}>{step.warnBody}</Text>
                        </View>
                      </View>
                    ) : (
                      <View style={s.capturedRow}>
                        <Ionicons name="checkmark-circle" size={28} color="#4CAF50" />
                        <View>
                          <Text style={s.capturedText}>reading saved</Text>
                          <Text style={s.capturedSub}>you can move freely now</Text>
                        </View>
                      </View>
                    )}
                    <View style={s.actionRow}>
                      <PressFeedback style={s.backBtn} onPress={capture}>
                        <Text style={s.backBtnText}>redo this step</Text>
                      </PressFeedback>
                      {viewingStep < LAST_STEP ? (
                        <PressFeedback style={[s.startBtn, { backgroundColor: "#4CAF50" }]} onPress={goNext}>
                          <Text style={s.startBtnText}>next step →</Text>
                        </PressFeedback>
                      ) : (
                        <PressFeedback
                          style={[s.startBtn, { backgroundColor: colours.primary }]}
                          onPress={reviewing ? () => setReviewing(false) : handleClose}
                        >
                          <Text style={s.startBtnText}>{reviewing ? "back to summary" : "finish ✓"}</Text>
                        </PressFeedback>
                      )}
                    </View>
                  </View>

                ) : isRunning ? (
                  <View style={s.countdownWrap}>
                    <Text style={[s.countdownNumber, { color: stepColor }]}>{walkCalibration.countdown}</Text>
                    <Text style={s.countdownLabel}>{step.holdLabel}</Text>
                  </View>

                ) : (
                  <View style={s.actionRow}>
                    {viewingStep > 1 && (
                      <PressFeedback feedback="scale" style={s.backBtn} onPress={goBack}>
                        <Text style={s.backBtnText}>back</Text>
                      </PressFeedback>
                    )}
                    <PressFeedback
                      style={[
                        s.startBtn,
                        { backgroundColor: canCalibrate ? stepColor : "#ccc" },
                        { flex: viewingStep > 1 ? 2 : 1 },
                      ]}
                      onPress={capture}
                      disabled={!canCalibrate}
                    >
                      <Text style={s.startBtnText}>{stepDone ? "redo this step" : step.startLabel}</Text>
                    </PressFeedback>
                  </View>
                )}

                {walkBaseline && !allDone && (
                  <PressFeedback feedback="link" onPress={handleClose} style={s.skipRow}>
                    <Text style={s.skipText}>keep existing calibration</Text>
                  </PressFeedback>
                )}
              </>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const live = StyleSheet.create({
  container: {
    borderWidth: 1.5, borderRadius: 16,
    paddingVertical: 12, paddingHorizontal: 20,
    alignItems: "center", marginVertical: 12,
    backgroundColor: "white",
  },
  label: { fontSize: 11, fontWeight: "600", textTransform: "lowercase", letterSpacing: 0.3 },
  value: { fontSize: 48, fontWeight: "800", lineHeight: 56 },
  hint:  { fontSize: 11, color: "#999", marginTop: 2 },
});

// ── Styles (match CalibrationModal) ──────────────────────────────────────────

const s = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "flex-end" },
  sheet:   { backgroundColor: "#fff", borderTopLeftRadius: 28, borderTopRightRadius: 28, maxHeight: "92%" },
  scroll:  { padding: 24, paddingBottom: 40 },

  headerRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 20 },
  brand:     { fontSize: 16, fontWeight: "700", color: colours.textPrimary },
  closeBtn:  { padding: 4 },

  dotsRow:     { flexDirection: "row", gap: 6, justifyContent: "center", marginBottom: 20 },
  stepTitle:   { fontSize: 14, fontWeight: "600", textAlign: "center", marginBottom: 16, letterSpacing: 0.2 },
  diagramWrap: { alignItems: "center", marginBottom: 16 },
  instruction: { fontSize: 15, color: colours.textPrimary, textAlign: "center", lineHeight: 22, marginBottom: 8 },
  subtext:     { fontSize: 12, color: colours.textSecondary, textAlign: "center", lineHeight: 18, marginBottom: 4 },

  checklist: { gap: 8, marginVertical: 12 },
  checkRow:  { flexDirection: "row", alignItems: "center", gap: 8 },
  checkText: { fontSize: 13, color: colours.textPrimary },

  warningBanner: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: "#FFF3E0", borderRadius: 10, padding: 10, marginBottom: 12 },
  warningText:   { fontSize: 12, color: "#E65100", flex: 1 },
  waitingBanner: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: "#F5F3FF", borderRadius: 10, padding: 12, marginBottom: 12 },
  waitingText:   { fontSize: 12, color: colours.textSecondary, flex: 1 },

  countdownWrap:   { alignItems: "center", paddingVertical: 8 },
  countdownNumber: { fontSize: 80, fontWeight: "800", lineHeight: 88 },
  countdownLabel:  { fontSize: 14, color: colours.textSecondary, marginTop: 4 },

  capturedContainer: { gap: 12, marginTop: 8 },
  capturedRow: {
    flexDirection: "row", alignItems: "center", gap: 12,
    paddingVertical: 12, paddingHorizontal: 16, backgroundColor: "#F0FAF4", borderRadius: 14,
  },
  capturedText: { fontSize: 15, fontWeight: "700", color: "#2E7D32" },
  capturedSub:  { fontSize: 12, color: "#4CAF50", marginTop: 2 },
  capturedRowWarning: {
    flexDirection: "row", alignItems: "center", gap: 12,
    paddingVertical: 12, paddingHorizontal: 16, backgroundColor: "#FFF3E0", borderRadius: 14,
  },
  capturedTextWarning: { fontSize: 15, fontWeight: "700", color: "#E65100" },
  capturedSubWarning:  { fontSize: 12, color: "#B25400", marginTop: 2, lineHeight: 17 },

  actionRow:    { flexDirection: "row", gap: 10, marginTop: 12, alignItems: "stretch" },
  backBtn:      { flex: 1, minHeight: 50, paddingVertical: 14, paddingHorizontal: 8, borderRadius: 30, borderWidth: 1.5, borderColor: colours.border, alignItems: "center", justifyContent: "center" },
  backBtnText:  { fontSize: 14, fontWeight: "600", color: colours.textSecondary, textAlign: "center" },
  startBtn:     { flex: 1, minHeight: 50, paddingVertical: 14, paddingHorizontal: 8, borderRadius: 30, alignItems: "center", justifyContent: "center" },
  startBtnText: { fontSize: 14, fontWeight: "700", color: "#fff", textAlign: "center" },

  skipRow:  { alignItems: "center", marginTop: 16 },
  skipText: { fontSize: 13, color: colours.textSecondary },

  allDoneContainer: { alignItems: "center", paddingTop: 8 },
  allDoneTitle: { fontSize: 22, fontWeight: "700", color: colours.textPrimary, marginTop: 12, marginBottom: 6 },
  summaryCard:  { alignSelf: "stretch", backgroundColor: "#F5F3FF", borderRadius: 16, padding: 16, gap: 10, marginTop: 14 },
  summaryTitle: { fontSize: 12, fontWeight: "600", color: colours.textSecondary, marginBottom: 4 },
  summaryRow:   { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  summaryLabel: { fontSize: 14, color: colours.textPrimary },
  summaryValue: { fontSize: 14, fontWeight: "700", color: colours.primary },
  allDoneSub:   { fontSize: 13, color: colours.textSecondary, textAlign: "center", lineHeight: 19, marginVertical: 16 },

  allDoneButtons: { flexDirection: "row", gap: 10, alignSelf: "stretch", marginTop: 8, alignItems: "stretch" },
  redoBtn:     { flex: 1, minHeight: 50, paddingVertical: 14, paddingHorizontal: 8, borderRadius: 30, borderWidth: 1.5, borderColor: colours.border, alignItems: "center", justifyContent: "center" },
  redoBtnText: { fontSize: 14, fontWeight: "600", color: colours.textSecondary, textAlign: "center" },
  doneBtn:     { flex: 1, minHeight: 50, paddingVertical: 14, paddingHorizontal: 8, borderRadius: 30, backgroundColor: colours.primary, alignItems: "center", justifyContent: "center" },
  doneBtnText: { fontSize: 14, fontWeight: "700", color: "#fff", textAlign: "center" },

  recalOneLabel:    { fontSize: 12, color: colours.textSecondary, textAlign: "center", marginTop: 18 },
  recalOneRow:      { flexDirection: "row", gap: 8, justifyContent: "center", marginTop: 10 },
  recalOneChip:     { width: 34, height: 34, borderRadius: 17, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  recalOneChipText: { fontSize: 14, fontWeight: "700" },

  backToSummary:     { flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start", marginBottom: 8 },
  backToSummaryText: { fontSize: 13, fontWeight: "600", color: colours.primary },
});
