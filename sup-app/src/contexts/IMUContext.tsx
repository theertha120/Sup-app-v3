import { useSquatTracking } from '../features/squat/useSquatTracking';
/**
 * IMUContext.tsx
 *
 * Global singleton context for s'pot BLE state.
 *
 * Cumulative Postural Load (CPL) model — replaces per-state timers:
 *
 *   Based on Solomonow et al. (Spine 2003) and Kang & Mirka (2024):
 *   Short neutral breaks do NOT reset spinal creep. Creep developed
 *   during loading accumulates across multiple bouts with insufficient
 *   recovery between them. Recovery requires ~3x the loading duration.
 *
 *   CPL formula (runs every second):
 *     Non-neutral: CPL += STATE_WEIGHT[state]  (0.2–1.0 based on severity)
 *     Neutral:     CPL -= 0.15                 (slow recovery, 3:1 ratio)
 *     CPL clamped to [0, ∞)
 *
 *   This means a 1-minute neutral break after 5 minutes of slouching
 *   only reduces CPL by ~9 seconds of equivalent load — the next
 *   bad posture bout picks up from nearly the same level. This correctly
 *   models the cumulative tissue damage mechanism.
 *
 *   Intervention fires when CPL crosses a threshold:
 *     slouched/severe:  CPL ≥ 1200 (≈ 20 min equivalent at full weight)
 *     forward_lean:     CPL ≥ 900  (≈ 15 min equivalent)
 *     lateral:          CPL ≥ 900
 *
 * Other features:
 *   - EMA smoothing (α=0.15) on raw angles before classification
 *   - UI throttle (500ms) to prevent figure jitter
 *   - Neutral offset applied immediately after calibration step 1
 *   - Session start time tracked for desk time display
 */

import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from "react";
import { AppState, AppStateStatus, Platform } from "react-native";
import { BrandAlert, BrandAlertButton } from "../components/ui/BrandAlert";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Device } from "react-native-ble-plx";
import { bleService, SensorSlot, SensorState } from "../services/BLEService";
import { useAuth } from "./AuthContext";
import * as postureSync from "../services/posture/postureSyncService";
import * as strollSync from "../services/posture/strollSyncService";
import { syncDayXp } from "../services/xp/xpService";
import { captureError, sentryBreadcrumb } from "../lib/sentry";
import { addAppClosedListener, startTrackingService, stopTrackingService } from "../../modules/sup-foreground-service";
import {
  sendBackgroundAlert,
  dismissBackgroundAlerts,
  disarmSessionWatchdog,
  notifySessionSaved,
} from "../services/reminder/pushNotificationService";
import {
  parseIMUPacket,
  createPostureStabilizer,
  ParsedIMU,
  ClinicalBaseline,
  NeutralOffset,
  PostureState,
  PostureSeverity,
  POSTURE_LABELS,
  POSTURE_CUES,
  INTERVENTION_MESSAGES,
  MOVEMENT_NUDGE,
  SHS_RATES,
  SHS_GRACE_PERIODS_MS,
  DEFAULT_SAGITTAL_SIGN,
  DEFAULT_LATERAL_SIGN,
  WalkBaseline,
  accelMagnitude,
  stdDev,
  WalkActivity,
  walkMotionThreshold,
  walkClassifierBaseline,
  classifySpinePosture,
} from "../lib/imuParser";
import { DeskPostureState } from "../components/desk/mockDeskPostureData";
import type { PostureSegment } from "../lib/sessionHighlights";
import { toLocalDateKey } from "../lib/dateKey";

// ── Storage keys ──────────────────────────────────────────────────────────────

const BASELINE_STORAGE_KEY       = "sup_clinical_baseline_v2";
const NEUTRAL_OFFSET_STORAGE_KEY = "sup_neutral_offset_v1";
// v2 = adds standing leans. Still v2 after dropping the backward lean: older
// saved baselines just carry an unused field, so nobody has to recalibrate.
const WALK_BASELINE_STORAGE_KEY = "sup_walk_baseline_v2";
// The session currently being recorded. Removed when it's ended normally, so
// one still here on launch belongs to an app process that died mid-session.
const ACTIVE_SESSION_STORAGE_KEY = "sup_active_session_v1";
// The running s'troll, saved on the phone so a relaunched app (iOS killed it,
// a crash) carries on the same stroll_sessions row — same rule as s'it's
// ActiveSessionRecord: only while its "session ended" notification is still
// pending (watchdogFiresAt). Removed when the s'troll ends normally.
const ACTIVE_STROLL_STORAGE_KEY = "sup_active_stroll_v1";

// ── Constants ─────────────────────────────────────────────────────────────────

const STATIC_NUDGE_THRESHOLD_MS = 15 * 60 * 1000; // 15 min — fires regardless of posture quality, just staying static too long
const SHS_TICK_MS               = 1_000;
const DISPLAY_TICK_MS           = 10_000;
const TICK_CHECK_MS             = 250; // how often the foreground interval checks for due ticks
const SNAPSHOT_TICK_MS          = 20_000;
const EMA_ALPHA                 = 0.15;
const UI_THROTTLE_MS            = 500;

// Packets required from EACH s'pot (at ~10Hz) before classification is
// trusted enough to let calibration start — roughly half a second of real
// data. Prevents starting a calibration step's 3s sampling window before any
// packet has arrived, which would silently capture zero samples.
const READY_PACKET_THRESHOLD = 5;

// Kinds of pop-ups mirrored as notifications while backgrounded.
const NOTIF_INTERVENTION = "posture-intervention";
const NOTIF_MOVEMENT     = "movement-nudge";
const NOTIF_DISCONNECT   = "spot-disconnected"; // suffixed with the slot

// A session a dead app process left running can be carried on by an iOS
// background relaunch only within WATCHDOG_S of its last data (watchdogFiresAt,
// moved forward every WATCHDOG_REARM_MS while data flows). No notification is
// scheduled for it: the user is told when they reopen the app
// (notifyRecoveredSession). If the app is alive but the data goes quiet for
// STALL_END_MS with no disconnect event, the session is ended and saved here.
const WATCHDOG_S        = 90;
const WATCHDOG_REARM_MS = 20_000;
// How often the running session's totals are saved on the phone, so a
// relaunched app ends it (or carries it on) at its true last moment.
const SESSION_PERSIST_MS = 1_000;
const STALL_END_MS      = 60_000;
// After the app is closed from recent apps (Android), how long the tracking
// service at least stays up so the last saves can reach Supabase.
const CLOSE_SAVE_GRACE_MS = 5_000;
const STALL_CHECK_MS    = 5_000;
const SESSION_STOPPED_TITLE = "your s'ession has ended";
// The app is still running but the s'pots went silent: it ends and saves the session itself.
const SESSION_STALLED_BODY  = "your s'pots stopped sending data, so we ended your s'ession and saved it.";
/**
 * True only when iOS launched the app in the background (Bluetooth state
 * restoration after it terminated the app). Opening the app by tapping it
 * reports "inactive" (or "unknown") at launch, not "active", so this must not
 * be read as `currentState !== "active"`. Android never relaunches the app
 * for the s'pots, so a dead session there is never carried on.
 */
const launchedInBackground = () => Platform.OS === "ios" && AppState.currentState === "background";

const clockTime = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/**
 * Push notification once a session the closed app left running has been
 * ended and saved, with the times it ran (it ended at its last save before
 * the app closed, not when the app was reopened).
 */
function notifyRecoveredSession(mode: string, startedAt?: number | null, endedAt?: number | null): void {
  const span = typeof startedAt === "number" && typeof endedAt === "number"
    ? ` from ${clockTime(startedAt)} ended at ${clockTime(endedAt)}`
    : " ended";
  notifySessionSaved(`your ${mode} has been saved`, `s'up was closed, so your ${mode}${span}. it's been saved.`);
}

// How long posture must stay out of the alerted state before the s'train
// notification is cleared — ignores ~10Hz classification flicker at a boundary.
const STRAIN_MOVED_HOLD_MS = 5_000;

// Minimum raw angle delta (deg) during calibration steps 2 (lean forward) and
// 3 (lean right) before we trust its SIGN as evidence of the kit's mounting
// orientation. Below this, the delta is close enough to sensor noise that a
// "backwards" reading could just be an unclear/incomplete lean rather than a
// genuinely reversed s'pot — so we keep the previous/default sign and flag
// the step as low-confidence instead (CalibrationModal prompts to redo it).
const MIN_RELIABLE_ORIENTATION_DEG = 5;

// Walk calibration steps: 1 stand still, 2–4 standing leans (fwd/right/left),
// 5 walk. Each captures for 3s except walking, which needs several strides.
// (The backward lean was dropped: it only gave a displayed range, never used.)
export type WalkCalibrationStep = 1 | 2 | 3 | 4 | 5;
const WALK_STEP_SECONDS: Record<WalkCalibrationStep, number> = { 1: 3, 2: 3, 3: 3, 4: 3, 5: 10 };
// Step 5 is flagged low-confidence unless walking moved the bottom s'pot at
// least this much (g of |accel| std dev) AND clearly more than standing did.
const MIN_WALKING_MOTION_G   = 0.04;
const MIN_WALK_TO_STILL_RATIO = 2;

// Live s'troll (walk) recognition — runs while s'troll is the active mode and
// walk calibration exists. Fed each new packet pair, judges activity and form
// over the last WALK_WINDOW_MS (≈2s of strides) every WALK_PUBLISH_MS, and
// pushes to React state only while the app is on screen.
const WALK_WINDOW_MS  = 2_000;
const WALK_PUBLISH_MS = 500;
const WALK_MIN_SAMPLES = 8;
// Hysteresis around the calibrated threshold so a pause mid-stride doesn't flicker.
const WALK_EXIT_RATIO = 0.8;
// s'troll totals: a gap between checks longer than this (data paused) isn't counted in full.
const WALK_MAX_TICK_MS = 2_000;
const WALK_STATS_PUBLISH_MS = 1_000;

// ── Cumulative Postural Load (CPL) ────────────────────────────────────────────
//
// Weight per second in each state (Solomonow et al. 2003 / Kang & Mirka 2024).
// upright recovers at 0.15/s regardless of state.
// Non-neutral states accumulate; recovery is ~3× slower than loading.

const CPL_WEIGHTS: Record<PostureState, number> = {
  upright:       0,    // neutral — handled by recovery rate
  transition:    0.2,  // early flexion — low accumulation
  forward_lean:  0.6,  // lumbar flexion, muscle fatigue
  slouched:      1.0,  // significant disc compression
  severe:        1.5,  // passive ligament zone — accumulates fastest
  tilted_left:   0.7,  // asymmetric disc loading
  tilted_right:  0.7,
};
const CPL_RECOVERY_RATE = 0.15; // pts/sec during neutral

// CPL thresholds for intervention (seconds of equivalent full-weight loading)
const CPL_THRESHOLDS: Partial<Record<PostureState, number>> = {
  forward_lean:  900,   // ≈ 15 min at full weight
  slouched:      1200,  // ≈ 20 min (McGill ligament creep threshold)
  severe:        300,   // ≈ 5 min — urgent
  tilted_left:   900,
  tilted_right:  900,
};

// ── Types ─────────────────────────────────────────────────────────────────────

/**
 * The running session, saved on the phone every SESSION_PERSIST_MS while
 * data flows. If iOS terminates the app in the background, Bluetooth state
 * restoration relaunches it when the s'pots next send data; the new process
 * reads this and carries on the SAME session instead of starting a new one —
 * as long as it's back before the "session ended" notification the old
 * process left scheduled (watchdogFiresAt). Otherwise the user has already
 * been told the session ended, so it's closed and a new one starts.
 */
interface ActiveSessionRecord {
  sessionId: string;
  userId: string | null;
  startedAt: number;
  savedAt: number;
  watchdogFiresAt: number;
  shs: number;
  cpl: number;
  shsSum: number;
  shsTicks: number;
  minShs: number;
  maxCpl: number;
  upperSumScoreMs: number;
  upperSumMs: number;
  gapMs: number;
  stateTotals: postureSync.StateTotals;
  interventionFired: boolean;
}

/**
 * Final totals of a session a dead app process left behind, from its last
 * save on the phone: tracked time runs up to that save (savedAt), never to
 * now. Null for a record from an older build that lacks the totals.
 */
function orphanFinal(rec: Partial<ActiveSessionRecord>): { aggregates: postureSync.SessionAggregates; endedAtMs: number } | null {
  const nums = [rec.startedAt, rec.savedAt, rec.shsSum, rec.shsTicks, rec.minShs, rec.maxCpl,
    rec.upperSumScoreMs, rec.upperSumMs, rec.gapMs];
  if (!nums.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  const r = rec as ActiveSessionRecord;
  return {
    endedAtMs: r.savedAt,
    aggregates: {
      avgShs: r.shsTicks > 0 ? r.shsSum / r.shsTicks : null,
      minShs: r.minShs,
      maxCpl: r.maxCpl,
      avgInstantScore: r.upperSumMs > 0 ? r.upperSumScoreMs / r.upperSumMs : null,
      totalDurationMs: Math.max(0, r.savedAt - r.startedAt - r.gapMs),
      stateTotals: r.stateTotals ?? {},
    },
  };
}

function isResumable(rec: Partial<ActiveSessionRecord> | null): rec is ActiveSessionRecord {
  return !!rec &&
    typeof rec.sessionId === "string" &&
    typeof rec.startedAt === "number" &&
    typeof rec.savedAt === "number" &&
    typeof rec.watchdogFiresAt === "number" &&
    Date.now() < rec.watchdogFiresAt;
}

/** The running s'troll as saved on the phone (see ACTIVE_STROLL_STORAGE_KEY). */
interface ActiveStrollRecord {
  strollId: string | null;
  userId: string | null;
  startedAt: number;
  savedAt: number;
  watchdogFiresAt: number;
  trackedMs: number;
  walkingMs: number;
  standingMs: number;
  stateMs: Partial<Record<DeskPostureState, number>>;
  scoreSumMs: number;
}

function isResumableStroll(rec: Partial<ActiveStrollRecord> | null): rec is ActiveStrollRecord {
  return !!rec &&
    typeof rec.startedAt === "number" &&
    typeof rec.watchdogFiresAt === "number" &&
    typeof rec.trackedMs === "number" &&
    Date.now() < rec.watchdogFiresAt;
}

export interface IMUSensorData {
  latest: ParsedIMU | null;
  state: SensorState;
}

export interface PostureResult {
  state: DeskPostureState;
  instantScore: number;
  severity: PostureSeverity;
  label: string;
  description: string;
  pitchDiff: number;
  rollDiff: number;
}

/** s'it calibration steps: 1 sit tall, 2 lean forward, 3 lean right, 4 lean left. */
export type DeskCalibrationStep = 1 | 2 | 3 | 4;

export interface CalibrationState {
  currentStep: DeskCalibrationStep | null;
  countdown: number | null;
  stepComplete: boolean[];
  isComplete: boolean;
  /**
   * Set to the step number (2 or 3) right after a capture whose lean was too
   * small to reliably tell which way the s'pot kit is oriented — the sign
   * used for that axis falls back to the previous/default value instead.
   * Cleared to null whenever a new step starts. CalibrationModal uses this
   * to prompt "lean further and redo this step."
   */
  lowConfidenceStep: number | null;
}

/** Walk-mode calibration progress (steps: see WalkCalibrationStep). */
export interface WalkCalibrationState {
  currentStep: WalkCalibrationStep | null;
  countdown: number | null;
  /** One entry per step, index = step - 1. */
  stepComplete: boolean[];
  isComplete: boolean;
  /**
   * Set right after a capture that can't be trusted: step 2/3 when the lean
   * was too small to tell which way the s'pots are mounted, step 5 when it
   * didn't look like walking. WalkCalibrationModal prompts a redo.
   */
  lowConfidenceStep: WalkCalibrationStep | null;
  /** Step 1's standing zero, once captured — the modal's live lean readout measures from it. */
  standingNeutral: NeutralOffset | null;
}

/**
 * Which tracking mode is running: "desk" = s'it (seated session, saved to
 * stats), "walk" = s'troll (live walk recognition). Only one at a time, and
 * nothing starts on connect — the user picks one (startMode).
 */
export type TrackingMode = "desk" | "walk" | "squat";

/** Live s'troll (walk mode) recognition result. */
export interface WalkPostureResult {
  activity: WalkActivity;
  /** Form over the last ~2s of strides — null while standing still. */
  state: DeskPostureState | null;
}

/** Running totals for the current s'troll, reset each time s'troll starts. */
export interface WalkSessionStats {
  startedAt: number;
  /** Tracked time (excludes time with a s'pot disconnected). */
  trackedMs: number;
  walkingMs: number;
  standingMs: number;
  /** Walking time per form state. */
  stateMs: Partial<Record<DeskPostureState, number>>;
  /** Σ instant score × ms while walking — for the saved avg_instant_score. */
  scoreSumMs: number;
  /** When the current activity/form state began (for "time in current state"). */
  currentSince: number;
  /**
   * What happened when, for the end-of-s'troll replay: walking form states,
   * or "standing_still". Only this app process's part of the s'troll (a
   * resumed s'troll starts a new timeline).
   */
  timeline: PostureSegment[];
}

/** A finished s'troll as handed to registerStrollEnded listeners. */
export type EndedStroll = WalkSessionStats & { endedAt: number };

export interface InterventionAlert {
  state: PostureState;
  title: string;
  body: string;
  cue: string;
  /** CPL value when alert fired — for display */
  cplAtAlert: number;
}

export interface IMUContextValue {
  squat: ReturnType<typeof useSquatTracking>;
  recoveredDeskSession: { userId: string; startedAt: number; savedAt: number; cpl: number; stateTotals: postureSync.StateTotals } | null;
  topSensor: IMUSensorData;
  bottomSensor: IMUSensorData;
  posture: PostureResult | null;
  bothConnected: boolean;
  /** Percent 0-100 derived from live top-sensor sagittal offset vs neutral (null if unavailable) */
  neckAlignmentPercent: number | null;
  /** Percent 0-100 derived from inter-s'pot lateral diff (null if unavailable) */
  shoulderBalancePercent: number | null;
  /** Time-weighted upper-back support percent (0-100) computed from per-packet instant scores */
  upperBackPercent: number | null;
  /**
   * True once BOTH s'pots have sent enough packets after connecting to trust
   * live classification. Gates calibration — starting a step before this is
   * true risks its 3s sampling window capturing zero packets and silently
   * failing. False again immediately on either slot disconnecting.
   */
  sensorsReady: boolean;

  discoveredDevices: Device[];
  isScanning: boolean;
  scan: () => Promise<void>;
  connect: (device: Device, slot: SensorSlot) => Promise<void>;
  disconnect: (slot: SensorSlot) => Promise<void>;
  disconnectAll: () => Promise<void>;
  /** Ends the current session but leaves the s'pots connected. */
  endSessionKeepConnected: () => void;
  /** Same as startMode("desk"): the next joint packet starts a fresh s'it session. */
  startNewSession: () => void;

  /** The running mode, or null when the user hasn't picked one yet. */
  activeMode: TrackingMode | null;
  /** Starts s'it or s'troll, ending whichever other mode is running. */
  startMode: (mode: TrackingMode) => void;
  /** Stops the running mode (an s'it session is ended and saved). */
  endMode: () => void;
  /** Seated zero from desk calibration step 1 (null until captured) — for live angle readouts. */
  deskNeutral: NeutralOffset | null;

  calibration: CalibrationState;
  clinicalBaseline: ClinicalBaseline | null;
  isNeutralCalibrated: boolean;
  startCalibrationStep: (step: DeskCalibrationStep) => void;
  resetCalibration: () => void;

  walkCalibration: WalkCalibrationState;
  walkBaseline: WalkBaseline | null;
  startWalkCalibrationStep: (step: WalkCalibrationStep) => void;
  resetWalkCalibration: () => void;
  /** Live standing/walking + walking form; null without walk calibration or both s'pots. */
  walkPosture: WalkPostureResult | null;
  /** Totals for the s'troll in progress (null when s'troll isn't running). */
  walkSession: WalkSessionStats | null;

  shs: number;
  /**
   * Cumulative Postural Load (0–∞).
   * Accumulates across multiple bad posture bouts.
   * Short neutral breaks barely dent it (3:1 recovery ratio).
   * Use for intervention threshold checks and UI display.
   */
  cpl: number;
  timeInCurrentStateMs: number;
  /** How long the s'pots have been connected this session (ms) */
  sessionDurationMs: number;
  /** Session start timestamp (ms since epoch) — null if not started */
  sessionStartTimeMs: number | null;
  shouldNudge: boolean;
  activeIntervention: InterventionAlert | null;
  confirmMovement: () => void;
  dismissIntervention: (moved: boolean) => void;
  /** Called by useSessionStats each tick to keep state_totals current for endSession */
  setSessionStateTotals: (totals: postureSync.StateTotals) => void;
  /** useSessionStats registers its tick here so packets can drive it while timers are stalled */
  registerStatsTick: (fn: ((state: DeskPostureState) => void) | null) => void;
  /**
   * SessionLiveNotification registers here to get every packet's confirmed
   * posture straight away — including in the background, where `posture`
   * (React state) isn't updated. Refs only, no re-render.
   */
  registerLiveStatus: (fn: LiveStatusListener | null) => void;
  /**
   * Called once each time a s'troll ends (end button, switching mode, or the
   * data stalling), with its final totals and timeline, so the desk screen can
   * show the end-of-s'troll summary however it ended.
   */
  registerStrollEnded: (fn: ((ended: EndedStroll) => void) | null) => void;
}

export type LiveStatusListener = (update: {
  /** Which mode the update is for. */
  mode: TrackingMode;
  state: DeskPostureState | null;
  /** s'troll only. */
  activity?: WalkActivity;
  /** s'quat only: completed repetitions from the packet-driven tracker. */
  squatReps?: number;
  sessionStartTimeMs: number | null;
}) => void;

// ── Defaults ──────────────────────────────────────────────────────────────────

const defaultSensorState: SensorState = {
  connected: false,
  deviceId: null,
  deviceName: null,
};

const defaultSensorData: IMUSensorData = {
  latest: null,
  state: defaultSensorState,
};

const defaultCalibration: CalibrationState = {
  currentStep: null, countdown: null,
  stepComplete: [false, false, false, false],
  isComplete: false,
  lowConfidenceStep: null,
};

const defaultWalkCalibration: WalkCalibrationState = {
  currentStep: null, countdown: null,
  stepComplete: [false, false, false, false, false],
  isComplete: false,
  lowConfidenceStep: null,
  standingNeutral: null,
};

interface WalkCapture {
  standing: { neutral: NeutralOffset; motionG: number } | null;
  walking:  { neutral: NeutralOffset; motionG: number } | null;
  maxForward: number | null;
  maxRight:   number | null; maxLeft:     number | null;
  sagittalSign: 1 | -1 | null; lateralSign: 1 | -1 | null;
}

const emptyWalkCapture = (): WalkCapture => ({
  standing: null, walking: null,
  maxForward: null, maxRight: null, maxLeft: null,
  sagittalSign: null, lateralSign: null,
});

interface EMAState {
  topRoll: number; topPitch: number;
  bottomRoll: number; bottomPitch: number;
  initialised: boolean;
}

// ── Context ───────────────────────────────────────────────────────────────────

const IMUContext = createContext<IMUContextValue | null>(null);

export function IMUProvider({ children }: { children: React.ReactNode }) {
  const { userId } = useAuth();
  const [topData,    setTopData]    = useState<IMUSensorData>(defaultSensorData);
  const [bottomData, setBottomData] = useState<IMUSensorData>(defaultSensorData);
  const [posture,    setPosture]    = useState<PostureResult | null>(null);
  const [discoveredDevices, setDiscoveredDevices] = useState<Device[]>([]);
  const [isScanning, setIsScanning] = useState(false);
  const [calibration, setCalibration] = useState<CalibrationState>(defaultCalibration);
  const [clinicalBaseline, setClinicalBaseline] = useState<ClinicalBaseline | null>(null);
  const [isNeutralCalibrated, setIsNeutralCalibrated] = useState(false);
  const [walkCalibration, setWalkCalibration] = useState<WalkCalibrationState>(defaultWalkCalibration);
  const [walkBaseline, setWalkBaseline] = useState<WalkBaseline | null>(null);
  const [walkPosture, setWalkPosture] = useState<WalkPostureResult | null>(null);
  const [walkSession, setWalkSession] = useState<WalkSessionStats | null>(null);
  // Lives outside the recognition effect so a s'pot dropping and reconnecting
  // mid-s'troll keeps the totals (the gap just isn't counted).
  const walkSessionRef = useRef<WalkSessionStats | null>(null);
  // ── s'troll persistence — mirrors the s'it session lifecycle ─────────────
  //   start  → stroll_sessions row (ensureStrollRow, retried on each snapshot)
  //   every 20s + on backgrounding → snapshotStroll
  //   every packet → watchdog notification pushed out + phone record saved
  //                  (strollPacket), so a killed app can resume the same row
  //   end    → endStroll, then stroll_daily rebuilt after the save (finalizeStroll)
  //   data stalls → ended and saved (stall check below)
  // stroll_sessions row for the running s'troll (see strollSyncService.ts).
  const strollIdRef         = useRef<string | null>(null);
  const strollRowPendingRef = useRef(false);
  // A s'troll that ended before its row was created — saved once the row exists.
  const endedStrollRef      = useRef<{ startedAt: number; agg: strollSync.StrollAggregates } | null>(null);
  // Set by the recognition effect; the packet handler feeds it every packet pair.
  const walkPacketRef       = useRef<((top: ParsedIMU, bottom: ParsedIMU) => void) | null>(null);
  const lastStrollPacketAtRef     = useRef<number | null>(null);
  const strollWatchdogArmAtRef    = useRef(0);
  const strollWatchdogFiresAtRef  = useRef(0);
  const strollPersistAtRef        = useRef(0);
  // True from an unexpected s'pot drop mid-s'troll until it reconnects (the prompt covers it).
  const strollDisconnectedRef     = useRef(false);
  const strollEndedRef            = useRef<((ended: EndedStroll) => void) | null>(null);

  const strollAggregates = (ws: WalkSessionStats): strollSync.StrollAggregates => ({
    totalDurationMs: ws.trackedMs,
    walkingMs:       ws.walkingMs,
    standingMs:      ws.standingMs,
    stateTotals:     ws.stateMs,
    avgInstantScore: ws.walkingMs > 0 ? ws.scoreSumMs / ws.walkingMs : null,
  });

  // Rebuild daily totals and sync XP after a successful save.
  const rebuildAfterStrollSave = (uid: string, startedAt: number, save: Promise<boolean>) => {
    void save.then(async saved => {
      if (saved) {
        const dateKey = toLocalDateKey(new Date(startedAt));
        await strollSync.rebuildStrollDaily(uid, dateKey);
        await syncDayXp(uid, dateKey);
      }
    }).catch(error => captureError(error, "stroll-save-and-rebuild"));
  };

  const persistActiveStroll = () => {
    const ws = walkSessionRef.current;
    if (!ws) return;
    strollPersistAtRef.current = Date.now();
    const rec: ActiveStrollRecord = {
      strollId:        strollIdRef.current,
      userId:          userIdRef.current,
      startedAt:       ws.startedAt,
      savedAt:         Date.now(),
      watchdogFiresAt: strollWatchdogFiresAtRef.current,
      trackedMs:       ws.trackedMs,
      walkingMs:       ws.walkingMs,
      standingMs:      ws.standingMs,
      stateMs:         ws.stateMs,
      scoreSumMs:      ws.scoreSumMs,
    };
    AsyncStorage.setItem(ACTIVE_STROLL_STORAGE_KEY, JSON.stringify(rec)).catch(() => {});
  };

  const clearActiveStroll = () => {
    AsyncStorage.removeItem(ACTIVE_STROLL_STORAGE_KEY).catch(() => {});
  };

  // A s'troll carried on after a background relaunch that hasn't had a packet
  // yet. Cleared by the first packet; until then it can still be abandoned.
  const pendingStrollResumeRef = useRef<ActiveStrollRecord | null>(null);
  // Final saves of sessions just ended (s'it, s'troll), so closing the app
  // can keep it running until they've reached Supabase.
  const endSavesRef = useRef<Promise<unknown>[]>([]);

  // Finishes a s'troll a dead app process left running: completed, with the
  // totals of its last save on the phone and ended at that save (not now).
  // Kept on the phone if the save fails, so the next launch retries.
  const closeOrphanedStroll = async (rec: Partial<ActiveStrollRecord>) => {
    if (typeof rec.startedAt !== "number") { clearActiveStroll(); return; }
    const startedAt = rec.startedAt;
    const uid = rec.userId ?? null;
    sentryBreadcrumb("closing stroll orphaned by app termination", { strollId: rec.strollId });
    // No row yet (offline or signed out when it started): create it now.
    const id = rec.strollId ?? (uid ? await strollSync.startStroll(uid, startedAt) : null);
    if (!id) { clearActiveStroll(); return; }
    const saved = await strollSync.endStroll(id, {
      totalDurationMs: rec.trackedMs ?? 0,
      walkingMs:       rec.walkingMs ?? 0,
      standingMs:      rec.standingMs ?? 0,
      stateTotals:     rec.stateMs ?? {},
      avgInstantScore: rec.walkingMs ? (rec.scoreSumMs ?? 0) / rec.walkingMs : null,
    }, rec.savedAt ?? startedAt);
    if (!saved) {
      AsyncStorage.setItem(ACTIVE_STROLL_STORAGE_KEY, JSON.stringify({ ...rec, strollId: id, watchdogFiresAt: 0 })).catch(() => {});
      return;
    }
    clearActiveStroll();
    if (uid) {
      const dateKey = toLocalDateKey(new Date(startedAt));
      await strollSync.rebuildStrollDaily(uid, dateKey);
      await syncDayXp(uid, dateKey);
    }
  };

  // A resumed s'troll that never got data: drop it from the screen without
  // the normal end (which would end it now and show a summary) and close it
  // at its last save instead.
  const abandonResumedStroll = (rec: ActiveStrollRecord, disarm = true) => {
    pendingStrollResumeRef.current = null;
    if (activeModeRef.current === "walk" && walkSessionRef.current?.startedAt === rec.startedAt) {
      walkSessionRef.current = null;
      strollIdRef.current = null;
      applyMode(null);
    }
    if (disarm) disarmSessionWatchdog();
    closeOrphanedStroll(rec).catch((e) => captureError(e, "stroll-orphan-recover"));
  };

  // Creates the stroll_sessions row if the running s'troll doesn't have one
  // yet. Retried from the snapshot tick (no login yet / offline at start).
  const ensureStrollRow = () => {
    const ws = walkSessionRef.current;
    const uid = userIdRef.current;
    if (!ws || !uid || strollIdRef.current || strollRowPendingRef.current) return;
    const startedAt = ws.startedAt;
    strollRowPendingRef.current = true;
    strollSync.startStroll(uid, startedAt).then((id) => {
      strollRowPendingRef.current = false;
      if (!id) return;
      if (walkSessionRef.current?.startedAt === startedAt) {
        strollIdRef.current = id;
        sentryBreadcrumb("stroll session started", { strollId: id });
        persistActiveStroll();
        return;
      }
      // The s'troll ended while the row was being created — save it now.
      const ended = endedStrollRef.current;
      if (ended?.startedAt === startedAt) {
        endedStrollRef.current = null;
        rebuildAfterStrollSave(uid, startedAt, strollSync.endStroll(id, ended.agg));
      }
    });
  };

  // Every 20s and on backgrounding, like s'it's snapshotCurrentSession.
  const snapshotStroll = () => {
    const ws = walkSessionRef.current;
    if (!ws) return;
    const id = strollIdRef.current;
    if (!id) { ensureStrollRow(); return; }
    const saved = strollSync.snapshotStroll(id, strollAggregates(ws));
    if (userIdRef.current) rebuildAfterStrollSave(userIdRef.current, ws.startedAt, saved);
    persistActiveStroll();
  };

  // Per packet pair while s'troll runs (also in the background).
  const strollPacket = (top: ParsedIMU, bottom: ParsedIMU) => {
    if (!walkSessionRef.current) return;
    // A s'troll resumed after a background relaunch only carries on while the
    // app is still in the background; once the user has opened it, it ended.
    if (pendingStrollResumeRef.current && AppState.currentState !== "background") {
      abandonPendingResumes();
      return;
    }
    const now = Date.now();
    lastStrollPacketAtRef.current = now;
    pendingStrollResumeRef.current = null; // data is back: the resumed s'troll carries on
    strollDisconnectedRef.current = false; // both s'pots streaming again
    // Data is flowing — move the resume window forward.
    if (now - strollWatchdogArmAtRef.current >= WATCHDOG_REARM_MS) {
      strollWatchdogArmAtRef.current   = now;
      strollWatchdogFiresAtRef.current = now + WATCHDOG_S * 1000;
      persistActiveStroll();
    } else if (now - strollPersistAtRef.current >= SESSION_PERSIST_MS) {
      persistActiveStroll();
    }
    walkPacketRef.current?.(top, bottom);
  };

  const finalizeStroll = () => {
    const ws = walkSessionRef.current;
    if (!ws) return;
    const agg = strollAggregates(ws);
    try {
      strollEndedRef.current?.({
        ...ws, stateMs: { ...ws.stateMs }, timeline: ws.timeline.map((seg) => ({ ...seg })), endedAt: Date.now(),
      });
    } catch (e) {
      captureError(e, "stroll-ended-listener");
    }
    const id = strollIdRef.current;
    const uid = userIdRef.current;
    if (id) {
      sentryBreadcrumb("stroll session ended", { strollId: id });
      const saved = strollSync.endStroll(id, agg);
      if (uid) rebuildAfterStrollSave(uid, ws.startedAt, saved);
      // Only forgotten on the phone once saved as completed (see finalizeSession).
      const startedAt = ws.startedAt;
      endSavesRef.current.push(saved.then(async (ok) => {
        if (!ok) return ok;
        const raw = await AsyncStorage.getItem(ACTIVE_STROLL_STORAGE_KEY);
        if (raw && JSON.parse(raw)?.startedAt === startedAt) await AsyncStorage.removeItem(ACTIVE_STROLL_STORAGE_KEY);
        return ok;
      }).catch(() => false));
    } else {
      if (strollRowPendingRef.current) endedStrollRef.current = { startedAt: ws.startedAt, agg };
      clearActiveStroll();
    }
    strollIdRef.current = null;
    pendingStrollResumeRef.current = null;
    disarmSessionWatchdog();
    lastStrollPacketAtRef.current  = null;
    strollDisconnectedRef.current  = false;
    strollWatchdogArmAtRef.current = 0;
  };
  const [activeMode, setActiveModeState] = useState<TrackingMode | null>(null);
  const squat = useSquatTracking(activeMode === "squat", userId);
  const { onPacket: onSquatPacket, interrupt: interruptSquat, background: backgroundSquat, refresh: refreshSquat } = squat;
  const squatStartedAtRef = useRef<number | null>(null);
  const lastSquatPacketAtRef = useRef<number | null>(null);
  // Mirror for the packet handler, whose closure is captured once at mount.
  const activeModeRef = useRef<TrackingMode | null>(null);
  // `resume`: carry on a s'troll a previous app process was recording.
  const applyMode = useCallback((mode: TrackingMode | null, resume?: ActiveStrollRecord) => {
    if (activeModeRef.current === 'squat' && mode !== 'squat') {
      disarmSessionWatchdog();
      lastSquatPacketAtRef.current = null;
    }
    if (mode === 'squat' && activeModeRef.current !== 'squat') squatStartedAtRef.current = Date.now();
    else if (mode !== 'squat') squatStartedAtRef.current = null;
    if (mode === "walk" && activeModeRef.current !== "walk") {
      const now = Date.now();
      walkSessionRef.current = resume
        ? {
            startedAt: resume.startedAt, trackedMs: resume.trackedMs, walkingMs: resume.walkingMs,
            standingMs: resume.standingMs, stateMs: { ...resume.stateMs }, scoreSumMs: resume.scoreSumMs,
            currentSince: now, timeline: [],
          }
        : { startedAt: now, trackedMs: 0, walkingMs: 0, standingMs: 0, stateMs: {}, scoreSumMs: 0, currentSince: now, timeline: [] };
      setWalkSession(walkSessionRef.current);
      strollIdRef.current = resume?.strollId ?? null;
      strollWatchdogFiresAtRef.current = resume?.watchdogFiresAt ?? 0;
      if (strollIdRef.current) persistActiveStroll(); else ensureStrollRow();
    } else if (mode !== "walk") {
      finalizeStroll();
      walkSessionRef.current = null;
      setWalkSession(null);
    }
    activeModeRef.current = mode;
    setActiveModeState(mode);
  }, []);
  const [deskNeutral, setDeskNeutral] = useState<NeutralOffset | null>(null);
  // Per-step captures, held until all 6 are done and saved as one WalkBaseline.
  const walkCaptureRef = useRef<WalkCapture>(emptyWalkCapture());
  const walkCalibTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);

  const [shs,                  setShs]                  = useState(100);
  const [cpl,                  setCpl]                  = useState(0);
  const [timeInCurrentStateMs, setTimeInCurrentStateMs] = useState(0);
  const [sessionDurationMs,    setSessionDurationMs]    = useState(0);
  const [sessionStartTimeMs,   setSessionStartTimeMs]   = useState<number | null>(null);
  // State mirror of sessionEndedRef — drives the Android foreground service
  const [sessionEnded,         setSessionEnded]         = useState(false);
  // True while the app, closed from recent apps (Android), finishes saving.
  const [savingOnClose,        setSavingOnClose]        = useState(false);
  const [recoveredDeskSession, setRecoveredDeskSession] = useState<IMUContextValue['recoveredDeskSession']>(null);
  const [shouldNudge,          setShouldNudge]          = useState(false);
  const [activeIntervention,   setActiveIntervention]   = useState<InterventionAlert | null>(null);
  const [neckAlignmentPercent, setNeckAlignmentPercent] = useState<number | null>(null);
  const [shoulderBalancePercent, setShoulderBalancePercent] = useState<number | null>(null);
  const [upperBackPercent, setUpperBackPercent] = useState<number | null>(null);
  // True once BOTH s'pots have sent enough packets to trust classification —
  // gates the calibration UI so a step can't be started before real data is
  // flowing (previously: starting immediately after connect could sample zero
  // packets during the 3s capture window and silently fail with no error).
  const [sensorsReady, setSensorsReady] = useState(false);

  // On-brand replacement for native Alert.alert on s'pot disconnect notices.
  const [brandAlert, setBrandAlert] = useState<{
    title: string;
    message?: string;
    buttons: BrandAlertButton[];
    dismissable?: boolean;
  } | null>(null);

  useEffect(() => {
    if (!squat.interrupted) return;
    let shown = false;
    let clearTimer: ReturnType<typeof setTimeout> | undefined;
    const show = () => {
      if (shown || AppState.currentState !== 'active') return;
      shown = true;
      const ended = squat.interruptedSession;
      notifyRecoveredSession("s'quat", ended?.startedAt, ended?.savedAt);
      // Leave the flag visible briefly so the s'quat tab can show the summary.
      clearTimer = setTimeout(squat.clearInterrupted, 3000);
    };
    show();
    const sub = AppState.addEventListener('change', show);
    return () => { sub.remove(); if (clearTimer) clearTimeout(clearTimer); };
  }, [squat.interrupted, squat.interruptedSession, squat.clearInterrupted]);

  // ── Refs ──────────────────────────────────────────────────────────────────

  const topLatestRef     = useRef<ParsedIMU | null>(null);
  const bottomLatestRef  = useRef<ParsedIMU | null>(null);
  const topPacketCountRef    = useRef(0);
  const bottomPacketCountRef = useRef(0);
  const sensorsReadyRef      = useRef(false);
  const neutralOffsetRef = useRef<NeutralOffset | null>(null);
  const baselineRef      = useRef<ClinicalBaseline | null>(null);
  const userIdRef        = useRef<string | null>(userId);

  const emaRef = useRef<EMAState>({
    topRoll: 0, topPitch: 0, bottomRoll: 0, bottomPitch: 0, initialised: false,
  });
  const lastUIUpdateRef         = useRef<number>(0);
  const postureStabilizerRef    = useRef(createPostureStabilizer());

  const stateStartTimeRef       = useRef<number>(Date.now());
  const lastPostureStateRef     = useRef<PostureState | null>(null);
  const interventionFiredRef    = useRef(false);
  const staticNudgeFiredRef     = useRef(false);
  const staticStartTimeRef      = useRef<number>(Date.now());
  const sessionStartTimeRef     = useRef<number | null>(null); // set on first packet after connect
  const sessionIdRef            = useRef<string | null>(null);
  // True from the moment a session is deliberately ended until the s'pots
  // reconnect / the app returns to the foreground. Stops in-flight packets
  // that arrive during BLE teardown from spawning a phantom new session.
  const sessionEndedRef         = useRef(false);
  // Cumulative time (ms) the s'pots were disconnected during the current
  // session, plus the start of the gap currently in progress (or null). Used
  // to subtract dead time from total_duration_ms so it matches the tracked
  // time in state_totals.
  const sessionGapMsRef         = useRef(0);
  const disconnectedAtRef       = useRef<number | null>(null);
  const shsRef                  = useRef(100);
  const cplRef                  = useRef(0);
  const sessionShsSumRef        = useRef<number>(0);
  const sessionShsTickCountRef  = useRef<number>(0);
  const sessionMinShsRef        = useRef<number>(100);
  const sessionMaxCplRef        = useRef<number>(0);
  const sessionStateTotalsRef   = useRef<postureSync.StateTotals>({});
  const statsTickRef            = useRef<((state: DeskPostureState) => void) | null>(null);
  const liveStatusRef           = useRef<LiveStatusListener | null>(null);
  const lastSnapshotAtRef       = useRef(0);
  const shsIntervalRef          = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastShsTickAtRef        = useRef<number>(Date.now());
  const lastDisplayTickAtRef    = useRef<number>(Date.now());
  // Background notifications that may still be in the tray, so they can be
  // cleared once no longer relevant without querying the tray every packet.
  const strainNotifStateRef     = useRef<PostureState | null>(null); // posture the s'train alert fired for
  const strainMovedSinceRef     = useRef<number | null>(null);
  const nudgeNotifPendingRef    = useRef(false);
  // Upper-back accumulators for time-weighted averaging
  const upperSumScoreMsRef      = useRef<number>(0);
  const upperSumMsRef           = useRef<number>(0);
  const lastPacketTimestampRef  = useRef<number | null>(null);
  // Live percents, computed per packet but only pushed to React state on the
  // UI throttle while the app is on screen.
  const neckPctRef              = useRef<number | null>(null);
  const shoulderPctRef          = useRef<number | null>(null);
  // Whether the app is on screen. All per-packet / per-tick React state
  // updates are skipped while false — see the packet handler.
  // "inactive"/"unknown" at launch is a normal open by the user, not a background launch.
  const appActiveRef            = useRef(AppState.currentState !== "background");
  // Last time a packet from BOTH s'pots fed the session, and last time the
  // session watchdog notification was pushed back.
  const lastSessionPacketAtRef  = useRef<number | null>(null);
  const lastWatchdogArmAtRef    = useRef(0);
  const watchdogFiresAtRef      = useRef(0);
  const lastPersistAtRef        = useRef(0);
  // True once calibration and any session left by a previous app process
  // have been loaded. Packets are ignored until then, so a background
  // relaunch can't start classifying with no calibration, or start a fresh
  // session before it has had the chance to resume the old one.
  const bootReadyRef            = useRef(false);
  const bootStartedRef          = useRef(false);
  // A session left by a previous process that can still be resumed.
  const resumableRef            = useRef<ActiveSessionRecord | null>(null);
  // Serialises the active-session record's writes and removal so a late
  // write can't resurrect a session that was just ended.
  const sessionStoreChainRef    = useRef<Promise<unknown>>(Promise.resolve());
  const sessionRowPendingRef    = useRef(false);

  const captureRef = useRef<{
    neutral: NeutralOffset | null;
    maxForward: number | null;
    maxRight: number | null;   maxLeft: number | null;
    // Detected during steps 2/3 from the sign of the raw lean — null until a
    // reliable (>= MIN_RELIABLE_ORIENTATION_DEG) lean has been captured.
    sagittalSign: 1 | -1 | null;
    lateralSign:  1 | -1 | null;
  }>({
    neutral: null, maxForward: null, maxRight: null, maxLeft: null,
    sagittalSign: null, lateralSign: null,
  });

  const resetPostureStability = useCallback(() => {
    postureStabilizerRef.current.reset();
    lastPostureStateRef.current = null;
    lastUIUpdateRef.current = 0;
    setPosture(null);
  }, []);

  useEffect(() => { userIdRef.current = userId; }, [userId]);

  // Pushes the ref-held live readings into React state. Called on the UI
  // throttle while on screen, and once on returning to the foreground.
  const publishLiveMetrics = useCallback(() => {
    setTopData((prev) => (prev.latest === topLatestRef.current ? prev : { ...prev, latest: topLatestRef.current }));
    setBottomData((prev) => (prev.latest === bottomLatestRef.current ? prev : { ...prev, latest: bottomLatestRef.current }));
    if (upperSumMsRef.current > 0) {
      const pct = upperSumScoreMsRef.current / upperSumMsRef.current;
      setUpperBackPercent(Math.round(Math.max(0, Math.min(100, pct))));
    }
    if (neckPctRef.current !== null) setNeckAlignmentPercent(neckPctRef.current);
    if (shoulderPctRef.current !== null) setShoulderBalancePercent(shoulderPctRef.current);
  }, []);

  // Catches the screen up with everything that was tracked on refs while the
  // app was in the background.
  const flushUIFromRefs = useCallback(() => {
    publishLiveMetrics();
    setShs(Math.round(shsRef.current));
    setCpl(Math.round(cplRef.current));
    setTimeInCurrentStateMs(Date.now() - stateStartTimeRef.current);
    if (sessionStartTimeRef.current !== null) {
      setSessionDurationMs(Date.now() - sessionStartTimeRef.current);
    }
    lastUIUpdateRef.current = 0; // next packet refreshes posture immediately
  }, [publishLiveMetrics]);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (next: AppStateStatus) => {
      const active = next === "active";
      if (active && !appActiveRef.current) { flushUIFromRefs(); refreshSquat(); }
      appActiveRef.current = active;
      if (!active) backgroundSquat();
    });
    return () => sub.remove();
  }, [flushUIFromRefs, backgroundSquat, refreshSquat]);

  // ── Load persisted data on mount ──────────────────────────────────────────

  // ── Active-session record (resume after relaunch) ───────────────────────

  const queueSessionStore = useCallback((op: () => Promise<unknown>) => {
    sessionStoreChainRef.current = sessionStoreChainRef.current.then(op).catch(() => {});
    return sessionStoreChainRef.current;
  }, []);

  const persistActiveSession = useCallback(() => {
    const sessionId = sessionIdRef.current;
    const startedAt = sessionStartTimeRef.current;
    if (!sessionId || startedAt === null) return;
    lastPersistAtRef.current = Date.now();
    const rec: ActiveSessionRecord = {
      sessionId,
      userId:            userIdRef.current,
      startedAt,
      savedAt:           Date.now(),
      watchdogFiresAt:   watchdogFiresAtRef.current,
      shs:               shsRef.current,
      cpl:               cplRef.current,
      shsSum:            sessionShsSumRef.current,
      shsTicks:          sessionShsTickCountRef.current,
      minShs:            sessionMinShsRef.current,
      maxCpl:            sessionMaxCplRef.current,
      upperSumScoreMs:   upperSumScoreMsRef.current,
      upperSumMs:        upperSumMsRef.current,
      gapMs:             sessionGapMsRef.current,
      stateTotals:       sessionStateTotalsRef.current,
      interventionFired: interventionFiredRef.current,
    };
    queueSessionStore(() => AsyncStorage.setItem(ACTIVE_SESSION_STORAGE_KEY, JSON.stringify(rec)));
  }, [queueSessionStore]);

  // A session left by a process that died, and that can't (or didn't) get
  // resumed. Write the phone's last saved totals, end it at that save (not
  // now) and mark it completed so it counts as a finished session, then
  // rebuild that day.
  const closeOrphanedRecord = useCallback((rec: Partial<ActiveSessionRecord>) => {
    const sessionId = rec.sessionId;
    if (!sessionId) return;
    if (rec.userId && typeof rec.startedAt === 'number' && typeof rec.savedAt === 'number') {
      setRecoveredDeskSession({ userId: rec.userId, startedAt: rec.startedAt, savedAt: rec.savedAt,
        cpl: rec.cpl ?? 0, stateTotals: rec.stateTotals ?? {} });
    }
    sentryBreadcrumb("closing session orphaned by app termination", { sessionId });
    (async () => {
      const final = orphanFinal(rec);
      const closed = final
        ? await postureSync.closeOrphanedSession(sessionId, final)
        : await postureSync.closeOrphanedSession(sessionId);
      if (!closed) return; // keep the record so the next launch retries
      await queueSessionStore(async () => {
        const raw = await AsyncStorage.getItem(ACTIVE_SESSION_STORAGE_KEY);
        const current = raw ? JSON.parse(raw) : null;
        if (current?.sessionId === sessionId) await AsyncStorage.removeItem(ACTIVE_SESSION_STORAGE_KEY);
      });
      if (rec.userId) {
        const dateKey = toLocalDateKey(new Date(rec.startedAt ?? Date.now()));
        await postureSync.rebuildDailyFromSessions(rec.userId, dateKey);
        await syncDayXp(rec.userId, dateKey);
      }
    })().catch((e) => captureError(e, "posture-orphan-recover"));
  }, [queueSessionStore]);

  // A session waiting to be carried on after a background relaunch, but the
  // app is now in the foreground (the user opened it): it ended when the app
  // closed, so close it at its last save and say so — never carry it on.
  const abandonPendingResumes = () => {
    const sit = resumableRef.current;
    const stroll = pendingStrollResumeRef.current;
    if (sit) {
      resumableRef.current = null;
      closeOrphanedRecord(sit);
      if (sessionStartTimeRef.current === null && activeModeRef.current === "desk") applyMode(null);
      notifyRecoveredSession("s'it", sit.startedAt, sit.savedAt);
    }
    if (stroll) {
      abandonResumedStroll(stroll, false);
      notifyRecoveredSession("s'troll", stroll.startedAt, stroll.savedAt);
    }
  };

  // Creates the Supabase row for the running session if it doesn't have one
  // yet. Retried from the snapshot tick, since on a background relaunch the
  // first packets can arrive before the login has loaded (or the network is
  // briefly unavailable) and the first attempt then has nothing to attach to.
  const ensureSessionRow = useCallback(() => {
    if (sessionIdRef.current || sessionRowPendingRef.current) return;
    const startedAt = sessionStartTimeRef.current;
    const uid = userIdRef.current;
    if (startedAt === null || !uid) return;
    sessionRowPendingRef.current = true;
    postureSync.startSession(uid, startedAt).then((id) => {
      sessionRowPendingRef.current = false;
      if (sessionStartTimeRef.current !== startedAt || !id) return; // session changed meanwhile
      sessionIdRef.current = id;
      sentryBreadcrumb("posture session started", { sessionId: id });
      persistActiveSession();
    });
  }, [persistActiveSession]);

  // ── Load persisted data on mount ──────────────────────────────────────────

  useEffect(() => {
    if (bootStartedRef.current) return;
    bootStartedRef.current = true;
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(BASELINE_STORAGE_KEY);
        if (raw) {
          const saved: ClinicalBaseline = JSON.parse(raw);
          baselineRef.current      = saved;
          neutralOffsetRef.current = saved.neutral;
          setDeskNeutral(saved.neutral);
          resetPostureStability();
          setClinicalBaseline(saved);
          setIsNeutralCalibrated(true);
          setCalibration((prev) => ({
            ...prev, stepComplete: defaultCalibration.stepComplete.map(() => true), isComplete: true,
          }));
        }
      } catch (e) {
        console.warn("[IMUContext] Failed to load baseline:", e);
      }

      try {
        const raw = await AsyncStorage.getItem(NEUTRAL_OFFSET_STORAGE_KEY);
        if (raw && !neutralOffsetRef.current) {
          const saved: NeutralOffset = JSON.parse(raw);
          neutralOffsetRef.current = saved;
          setDeskNeutral(saved);
          resetPostureStability();
          setIsNeutralCalibrated(true);
          setCalibration((prev) => {
            const updated = [...prev.stepComplete]; updated[0] = true;
            return { ...prev, stepComplete: updated };
          });
        }
      } catch (e) {
        console.warn("[IMUContext] Failed to load neutral offset:", e);
      }

      try {
        const raw = await AsyncStorage.getItem(WALK_BASELINE_STORAGE_KEY);
        if (raw) {
          const saved: WalkBaseline = JSON.parse(raw);
          walkCaptureRef.current = {
            standing: { neutral: saved.standingNeutral, motionG: saved.stillMotionG },
            walking:  { neutral: saved.walkingNeutral,  motionG: saved.walkingMotionG },
            maxForward: saved.maxForwardDeg,
            maxRight:   saved.maxRightDeg,   maxLeft:     saved.maxLeftDeg ?? null,
            sagittalSign: saved.sagittalSign, lateralSign: saved.lateralSign,
          };
          setWalkBaseline(saved);
          setWalkCalibration({
            ...defaultWalkCalibration,
            stepComplete: defaultWalkCalibration.stepComplete.map(() => true),
            isComplete: true,
            standingNeutral: saved.standingNeutral,
          });
        }
      } catch (e) {
        console.warn("[IMUContext] Failed to load walk baseline:", e);
      }

      // Older builds scheduled a "session ended" notification ahead while
      // tracking; drop one still pending, it's no longer used.
      disarmSessionWatchdog();

      // A session still saved here belongs to an app process that died
      // mid-session (iOS terminated it, a crash).
      try {
        const raw = await AsyncStorage.getItem(ACTIVE_SESSION_STORAGE_KEY);
        const rec: Partial<ActiveSessionRecord> | null = raw ? JSON.parse(raw) : null;
        if (rec?.sessionId) {
          if (isResumable(rec) && launchedInBackground()) {
            // A background relaunch (Bluetooth state restoration): resumed by
            // the first packet if the s'pots are back in time; past that point
            // the user has been told it ended, so close it. Opening the app
            // first closes it too (see abandonPendingResumes).
            resumableRef.current = rec;
            // It was an s'it session, so s'it is the mode to carry on with.
            applyMode("desk");
            setTimeout(() => {
              if (resumableRef.current !== rec) return;
              resumableRef.current = null;
              closeOrphanedRecord(rec);
              // Never resumed — don't let it auto-start a fresh session; the user picks again.
              if (sessionStartTimeRef.current === null && activeModeRef.current === "desk") applyMode(null);
            }, Math.max(0, rec.watchdogFiresAt - Date.now()));
          } else {
            closeOrphanedRecord(rec);
            // Replaces the "session ended" notification (cancels it if still pending).
            if (!launchedInBackground()) notifyRecoveredSession("s'it", rec.startedAt, rec.savedAt);
            else disarmSessionWatchdog();
          }
        }
      } catch (e) {
        captureError(e, "posture-orphan-recover");
      }

      // Same for a s'troll left running by a previous app process: carry it on
      // after a background relaunch that's back before its "session ended"
      // notification, else close it with what was saved (ending at the last
      // save, not now).
      try {
        const raw = await AsyncStorage.getItem(ACTIVE_STROLL_STORAGE_KEY);
        const rec: Partial<ActiveStrollRecord> | null = raw ? JSON.parse(raw) : null;
        if (rec && isResumableStroll(rec) && launchedInBackground() && activeModeRef.current === null) {
          applyMode("walk", rec);
          pendingStrollResumeRef.current = rec;
          sentryBreadcrumb("stroll resumed after relaunch", { strollId: rec.strollId });
          setTimeout(() => {
            // No s'pot data since relaunch — the user's been told it ended, so end it.
            if (pendingStrollResumeRef.current === rec) abandonResumedStroll(rec);
          }, Math.max(0, rec.watchdogFiresAt - Date.now()));
        } else if (rec) {
          if (!launchedInBackground() && typeof rec.startedAt === "number") {
            notifyRecoveredSession("s'troll", rec.startedAt, rec.savedAt ?? rec.startedAt);
          } else disarmSessionWatchdog();
          await closeOrphanedStroll(rec);
        }
      } catch (e) {
        captureError(e, "stroll-orphan-recover");
      }

      bootReadyRef.current = true;
    })();
  }, [resetPostureStability, closeOrphanedRecord, applyMode]);

  // The user opened the app while a session from a dead process was still
  // waiting to be carried on (background relaunch, no s'pot data yet): it
  // ended when the app closed, so close it now, at its last save, and say so.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (next: AppStateStatus) => {
      if (next === "active") abandonPendingResumes();
    });
    return () => sub.remove();
  }, [closeOrphanedRecord, applyMode]);

  // ── SHS + CPL accumulation — ticks every second ───────────────────────────
  //
  // CPL model (Solomonow et al. 2003):
  //   Non-neutral: CPL += weight/sec  (depends on state severity)
  //   Neutral:     CPL -= 0.15/sec   (slow 3:1 recovery ratio)
  //
  // This means brief neutral breaks barely reduce CPL, correctly modelling
  // how spinal creep accumulates across multiple loading bouts.

  const shsTick = useCallback(() => {
    const state = lastPostureStateRef.current;
    if (!state) return;

    // ── SHS ──
    const rate        = SHS_RATES[state] ?? 0;
    const gracePeriod = SHS_GRACE_PERIODS_MS[state] ?? 0;
    const stateElapsed = Date.now() - stateStartTimeRef.current;
    if (rate > 0 || stateElapsed >= gracePeriod) {
      const newShs = Math.max(0, Math.min(100, shsRef.current + rate));
      shsRef.current = newShs;
      if (appActiveRef.current) setShs(Math.round(newShs));
    }

    // ── CPL ──
    let newCpl: number;
    if (state === "upright") {
      newCpl = Math.max(0, cplRef.current - CPL_RECOVERY_RATE);
    } else {
      newCpl = cplRef.current + (CPL_WEIGHTS[state] ?? 0);
    }
    cplRef.current = newCpl;
    if (appActiveRef.current) setCpl(Math.round(newCpl));
    sessionShsSumRef.current += shsRef.current;
    sessionShsTickCountRef.current += 1;
    sessionMinShsRef.current = Math.min(sessionMinShsRef.current, shsRef.current);
    sessionMaxCplRef.current = Math.max(sessionMaxCplRef.current, newCpl);

    // Check CPL intervention threshold for current state
    const cplThreshold = CPL_THRESHOLDS[state];
    if (cplThreshold !== undefined && newCpl >= cplThreshold && !interventionFiredRef.current) {
      interventionFiredRef.current = true;
      const msg = INTERVENTION_MESSAGES[state];
      if (msg) {
        setActiveIntervention({ state, ...msg, cplAtAlert: Math.round(newCpl) });
        sendBackgroundAlert(NOTIF_INTERVENTION, msg.title, `${msg.body}\n\n${msg.cue}`);
        strainNotifStateRef.current = state;
        strainMovedSinceRef.current = null;
        // PHONE: Vibration.vibrate([0, 400, 100, 400, 100, 400]);
        // FUTURE S'POT HAPTIC: bleService.sendHapticPulse("top")
        console.log("[IMUContext] CPL intervention fired for", state, "CPL:", Math.round(newCpl));
      }
    }
  }, []);

  // ── Display timer — ticks every 10 seconds ────────────────────────────────

  const displayTick = useCallback(() => {
    // Current state duration
    if (appActiveRef.current) {
      setTimeInCurrentStateMs(Date.now() - stateStartTimeRef.current);
      if (sessionStartTimeRef.current !== null) {
        setSessionDurationMs(Date.now() - sessionStartTimeRef.current);
      }
    }

    // Static movement nudge (any posture held too long)
    // Only while posture is live — null when a s'pot is disconnected or no
    // session is running. The timer restarts when posture resumes, since
    // null → state counts as a state change in the packet handler.
    const staticElapsed = Date.now() - staticStartTimeRef.current;
    if (lastPostureStateRef.current !== null && staticElapsed >= STATIC_NUDGE_THRESHOLD_MS && !staticNudgeFiredRef.current) {
      staticNudgeFiredRef.current = true;
      setShouldNudge(true);
      sendBackgroundAlert(NOTIF_MOVEMENT, MOVEMENT_NUDGE.title, `${MOVEMENT_NUDGE.body}\n\n${MOVEMENT_NUDGE.cue}`);
      nudgeNotifPendingRef.current = true;
      // PHONE: Vibration.vibrate([0, 300, 100, 300]);
      // FUTURE S'POT HAPTIC: bleService.sendHapticPulse("top")
      console.log("[IMUContext] static nudge fired");
    }
  }, []);

  const clearStrainNotifs = useCallback(() => {
    strainNotifStateRef.current = null;
    strainMovedSinceRef.current = null;
    dismissBackgroundAlerts(NOTIF_INTERVENTION);
  }, []);

  const clearNudgeNotifs = useCallback(() => {
    if (!nudgeNotifPendingRef.current) return;
    nudgeNotifPendingRef.current = false;
    dismissBackgroundAlerts(NOTIF_MOVEMENT);
  }, []);

  // RN pauses JS timers while the app is backgrounded (Android and iOS), but
  // BLE packets keep arriving — so the ticks above are also driven from the
  // packet handler. Each tick is time-gated here so the interval and packets
  // never double-count.
  const runDueTicks = useCallback(() => {
    const now = Date.now();
    const sinceShs = now - lastShsTickAtRef.current;
    if (sinceShs >= SHS_TICK_MS) {
      // Step exactly one tick to hold 1/s; after a long gap, resync rather
      // than back-fill time whose posture is unknown.
      lastShsTickAtRef.current = sinceShs >= 2 * SHS_TICK_MS ? now : lastShsTickAtRef.current + SHS_TICK_MS;
      shsTick();
    }
    if (now - lastDisplayTickAtRef.current >= DISPLAY_TICK_MS) {
      lastDisplayTickAtRef.current = now;
      displayTick();
    }

    // Clear s'train notifications once posture has held away from the
    // alerted state (a disconnect, i.e. null posture, doesn't count as moving).
    const alerted = strainNotifStateRef.current;
    if (alerted !== null) {
      const state = lastPostureStateRef.current;
      if (state === null || state === alerted) {
        strainMovedSinceRef.current = null;
      } else if (strainMovedSinceRef.current === null) {
        strainMovedSinceRef.current = now;
      } else if (now - strainMovedSinceRef.current >= STRAIN_MOVED_HOLD_MS) {
        clearStrainNotifs();
      }
    }
  }, [shsTick, displayTick, clearStrainNotifs]);

  useEffect(() => {
    shsIntervalRef.current = setInterval(runDueTicks, TICK_CHECK_MS);
    return () => { if (shsIntervalRef.current) clearInterval(shsIntervalRef.current); };
  }, [runDueTicks]);

  // App backgrounding no longer ends the session — s'pots keep streaming and
  // accumulating SHS/CPL while backgrounded (react-native-ble-plx is
  // configured with isBackgroundEnabled/central mode for this). The session
  // now only ends via endCurrentSession(): manual disconnect, the "end
  // s'ession" button, or "end session" from the reconnect prompt.

  const computeSessionAggregates = useCallback((): postureSync.SessionAggregates => {
    const tickCount = sessionShsTickCountRef.current;

    // Duration excludes time the s'pots were disconnected — banked gaps plus a
    // gap still open right now (mid-session, or the session ended while
    // disconnected). This keeps total_duration_ms in step with the tracked
    // time in state_totals.
    const now      = Date.now();
    const openGapMs = disconnectedAtRef.current !== null ? now - disconnectedAtRef.current : 0;
    const rawMs     = sessionStartTimeRef.current ? now - sessionStartTimeRef.current : 0;
    const trackedMs = Math.max(0, rawMs - sessionGapMsRef.current - openGapMs);

    return {
      avgShs: tickCount > 0 ? sessionShsSumRef.current / tickCount : null,
      minShs: sessionMinShsRef.current,
      maxCpl: sessionMaxCplRef.current,
      avgInstantScore: upperSumMsRef.current > 0 ? upperSumScoreMsRef.current / upperSumMsRef.current : null,
      totalDurationMs: trackedMs,
      stateTotals: sessionStateTotalsRef.current,
    };
  }, []);

  const finalizeSession = useCallback(() => {
    const sessionId = sessionIdRef.current;
    if (!sessionId) return;
    sentryBreadcrumb("posture session ended", { sessionId });

    // posture_daily groups sessions by the local day they STARTED on, so a
    // session that runs past midnight is rebuilt under its start day.
    const todayDK = toLocalDateKey(new Date(sessionStartTimeRef.current ?? Date.now()));
    const uid     = userIdRef.current;

    // The phone's record of the running session is only removed once the
    // completed save has reached Supabase: if the app dies first (closed
    // right now), the next launch still finds it and completes the session.
    const save = postureSync.endSession(sessionId, computeSessionAggregates()).then((saved) => {
      if (saved) void queueSessionStore(async () => {
        const raw = await AsyncStorage.getItem(ACTIVE_SESSION_STORAGE_KEY);
        if (raw && JSON.parse(raw)?.sessionId === sessionId) await AsyncStorage.removeItem(ACTIVE_SESSION_STORAGE_KEY);
      });
      return saved;
    });
    endSavesRef.current.push(save);

    sessionIdRef.current          = null;
    sessionStateTotalsRef.current = {};
    sessionGapMsRef.current       = 0;
    disconnectedAtRef.current     = null;

    // Rebuild posture_daily after a short delay to ensure endSession has written to DB,
    // then recalculate that day's XP from the new session time (docs/xp.md).
    if (uid) {
      setTimeout(() => {
        void postureSync.rebuildDailyFromSessions(uid, todayDK).then(() => syncDayXp(uid, todayDK));
      }, 5000);
    }
  }, [computeSessionAggregates, queueSessionStore]);

  const snapshotCurrentSession = useCallback(() => {
    lastSnapshotAtRef.current = Date.now();
    const sessionId = sessionIdRef.current;
    if (!sessionId) { ensureSessionRow(); return; }
    postureSync.snapshotSession(sessionId, computeSessionAggregates());
  }, [computeSessionAggregates, ensureSessionRow]);

  // Deliberate end of the current session: writes it to Supabase
  // (finalizeSession) AND clears the local session timer so a brand-new
  // session starts on the next packet. Used for a manual disconnect and the
  // "end s'ession" button (including from the disconnect prompt). NOT used
  // for an unexpected drop the user might still reconnect through — that
  // path deliberately leaves the timer running so "reconnect s'pot" resumes
  // the same session.
  const endCurrentSession = useCallback(() => {
    resumableRef.current = null;
    finalizeSession();
    resetPostureStability();
    disarmSessionWatchdog();
    lastSessionPacketAtRef.current = null;
    lastWatchdogArmAtRef.current   = 0;
    sessionStartTimeRef.current = null;
    sessionEndedRef.current = true;
    setSessionEnded(true);
    setSessionStartTimeMs(null);
    setSessionDurationMs(0);
    // Back to "pick a mode" — also stops s'troll on a manual disconnect.
    applyMode(null);
  }, [finalizeSession, resetPostureStability, applyMode]);

  useEffect(() => {
    const interval = setInterval(() => {
      snapshotCurrentSession();
      snapshotStroll();
    }, SNAPSHOT_TICK_MS);
    return () => clearInterval(interval);
  }, [snapshotCurrentSession]);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (nextState: AppStateStatus) => {
      if (nextState === "background") {
        sentryBreadcrumb("app backgrounded — flushing session snapshot", { sessionId: sessionIdRef.current });
        snapshotCurrentSession();
        snapshotStroll();
        // Also on the phone, so an app closed right now ends at this moment.
        persistActiveSession();
      }
    });
    return () => sub.remove();
  }, [snapshotCurrentSession, persistActiveSession]);

  // ── BLE callbacks ─────────────────────────────────────────────────────────

  useEffect(() => {
    bleService.setCallbacks(
      (slot, dataView) => {
        const parsed = parseIMUPacket(dataView);
        if (!parsed) return;
        const squatReading = onSquatPacket(slot, parsed, appActiveRef.current);
        if (squatReading && activeModeRef.current === 'squat') {
          const now = Date.now();
          lastSquatPacketAtRef.current = now;
          liveStatusRef.current?.({ mode: 'squat', state: squatReading.form,
            squatReps: squatReading.cycles.length, sessionStartTimeMs: squatStartedAtRef.current });
        }

        if (slot === "top") {
          topLatestRef.current = parsed;
          topPacketCountRef.current += 1;
        } else {
          bottomLatestRef.current = parsed;
          bottomPacketCountRef.current += 1;
        }

        // Flip once, the first time both slots have enough packets — using a
        // ref (not the sensorsReady state) since this closure is captured
        // once at mount and would otherwise read a stale value.
        if (
          !sensorsReadyRef.current &&
          topPacketCountRef.current    >= READY_PACKET_THRESHOLD &&
          bottomPacketCountRef.current >= READY_PACKET_THRESHOLD
        ) {
          sensorsReadyRef.current = true;
          setSensorsReady(true);
        }

        const top    = slot === "top"    ? parsed : topLatestRef.current;
        const bottom = slot === "bottom" ? parsed : bottomLatestRef.current;
        if (!top || !bottom) return;

        // No s'it session should run when:
        //   - a session was just deliberately ended (packets still draining out
        //     of the BLE stack during teardown must not spawn a phantom
        //     session; cleared when the s'pots make a fresh connection), or
        //   - the user hasn't picked s'it — connecting alone starts nothing,
        //     and s'troll doesn't record a seated session.
        // Screens still show live s'pot readings then (calibration angles, raw
        // readings, s'troll), so keep topSensor/bottomSensor.latest fresh.
        if (sessionEndedRef.current || activeModeRef.current !== "desk") {
          // s'troll runs off these same packets (refs only, background included).
          if (activeModeRef.current === "walk" && bootReadyRef.current) strollPacket(top, bottom);
          const now = Date.now();
          if (appActiveRef.current && now - lastUIUpdateRef.current >= UI_THROTTLE_MS) {
            lastUIUpdateRef.current = now;
            setTopData((prev) => (prev.latest === topLatestRef.current ? prev : { ...prev, latest: topLatestRef.current }));
            setBottomData((prev) => (prev.latest === bottomLatestRef.current ? prev : { ...prev, latest: bottomLatestRef.current }));
          }
          return;
        }

        // Calibration / a resumable session are still loading (the first
        // fraction of a second after launch) — see bootReadyRef.
        if (!bootReadyRef.current) return;

        // Both slots are streaming again after a mid-session disconnect —
        // bank the dead gap so it's excluded from total_duration_ms.
        if (disconnectedAtRef.current !== null) {
          sessionGapMsRef.current += Date.now() - disconnectedAtRef.current;
          disconnectedAtRef.current = null;
        }

        // First packet of a session: carry on the one a previous app process
        // was recording if it's still resumable, otherwise start a new one.
        // Only while the app is still in the background: an app the user has
        // opened (even if the "active" event was missed) ends it instead.
        if (sessionStartTimeRef.current === null && resumableRef.current && AppState.currentState !== "background") {
          abandonPendingResumes();
          return;
        }
        const resumable = sessionStartTimeRef.current === null ? resumableRef.current : null;
        if (resumable) resumableRef.current = null;
        if (resumable && isResumable(resumable)) {
          const now = Date.now();
          sessionStartTimeRef.current    = resumable.startedAt;
          sessionIdRef.current           = resumable.sessionId;
          setSessionStartTimeMs(resumable.startedAt);
          shsRef.current                 = resumable.shs;
          cplRef.current                 = resumable.cpl;
          sessionShsSumRef.current       = resumable.shsSum;
          sessionShsTickCountRef.current = resumable.shsTicks;
          sessionMinShsRef.current       = resumable.minShs;
          sessionMaxCplRef.current       = resumable.maxCpl;
          upperSumScoreMsRef.current     = resumable.upperSumScoreMs;
          upperSumMsRef.current          = resumable.upperSumMs;
          sessionStateTotalsRef.current  = resumable.stateTotals ?? {};
          interventionFiredRef.current   = resumable.interventionFired;
          // Nothing was tracked between the last save and now.
          sessionGapMsRef.current        = resumable.gapMs + Math.max(0, now - resumable.savedAt);
          disconnectedAtRef.current      = null;
          lastPacketTimestampRef.current = now;
          if (appActiveRef.current) { setShs(Math.round(resumable.shs)); setCpl(Math.round(resumable.cpl)); }
          sentryBreadcrumb("posture session resumed after relaunch", {
            sessionId: resumable.sessionId, gapMs: now - resumable.savedAt,
          });
        } else if (sessionStartTimeRef.current === null) {
          if (resumable) closeOrphanedRecord(resumable);
          sessionStartTimeRef.current = Date.now();
          setSessionStartTimeMs(sessionStartTimeRef.current);
          console.log("[IMUContext] session started at", new Date(sessionStartTimeRef.current).toISOString());
          // reset upper-back accumulators for new session
          upperSumScoreMsRef.current = 0;
          upperSumMsRef.current = 0;
          lastPacketTimestampRef.current = Date.now();
          sessionShsSumRef.current = 0;
          sessionShsTickCountRef.current = 0;
          sessionMinShsRef.current = 100;
          sessionMaxCplRef.current = 0;
          sessionGapMsRef.current = 0;
          disconnectedAtRef.current = null;

          ensureSessionRow();
        }

        // Data is flowing — move the resume window forward.
        const pktAt = Date.now();
        lastSessionPacketAtRef.current = pktAt;
        if (pktAt - lastWatchdogArmAtRef.current >= WATCHDOG_REARM_MS) {
          lastWatchdogArmAtRef.current = pktAt;
          watchdogFiresAtRef.current   = pktAt + WATCHDOG_S * 1000;
          persistActiveSession();
        } else if (pktAt - lastPersistAtRef.current >= SESSION_PERSIST_MS) {
          persistActiveSession();
        }

        // EMA smoothing
        const ema = emaRef.current;
        if (!ema.initialised) {
          ema.topRoll = top.angle.roll; ema.topPitch = top.angle.pitch;
          ema.bottomRoll = bottom.angle.roll; ema.bottomPitch = bottom.angle.pitch;
          ema.initialised = true;
        } else {
          ema.topRoll     = EMA_ALPHA * top.angle.roll     + (1 - EMA_ALPHA) * ema.topRoll;
          ema.topPitch    = EMA_ALPHA * top.angle.pitch    + (1 - EMA_ALPHA) * ema.topPitch;
          ema.bottomRoll  = EMA_ALPHA * bottom.angle.roll  + (1 - EMA_ALPHA) * ema.bottomRoll;
          ema.bottomPitch = EMA_ALPHA * bottom.angle.pitch + (1 - EMA_ALPHA) * ema.bottomPitch;
        }

        const smoothedTop: ParsedIMU    = { ...top,    angle: { ...top.angle,    roll: ema.topRoll,    pitch: ema.topPitch    } };
        const smoothedBottom: ParsedIMU = { ...bottom, angle: { ...bottom.angle, roll: ema.bottomRoll, pitch: ema.bottomPitch } };

        const offsetToUse = baselineRef.current ?? neutralOffsetRef.current;
        const result = postureStabilizerRef.current.update(
          smoothedTop, smoothedBottom, offsetToUse, Date.now(),
        );
        // --- Upper-back time-weighted accumulation (per-packet) ---
        try {
          const pktNow = Date.now();
          const last = lastPacketTimestampRef.current ?? pktNow;
          const dt = Math.max(0, pktNow - last);
          lastPacketTimestampRef.current = pktNow;

          const instant = result.instantScore ?? 0; // 0-100
          upperSumScoreMsRef.current += instant * dt;
          upperSumMsRef.current += dt;
        } catch (e) {
          // defensive
        }
        // Neck alignment and shoulder balance percents from live, offset-corrected
        // angles — computed into refs here, published on the UI throttle below.
        try {
          const neutral = offsetToUse ? ("neutral" in offsetToUse ? offsetToUse.neutral : offsetToUse) : null;
          const topNeutralRoll = neutral ? neutral.topRoll : 0;
          const topRollDelta = smoothedTop.angle.roll - topNeutralRoll;
          const NECK_TOLERANCE_DEG = 12; // 12° maps to ~0% alignment
          const neckPct = Math.max(0, Math.min(100, 100 - (Math.abs(topRollDelta) / NECK_TOLERANCE_DEG) * 100));
          neckPctRef.current = Math.round(neckPct);

          const rollDiffDeg = result.rollDiff ?? 0;
          const LATERAL_MAX_DEG = 8; // matches imuParser lateral threshold
          const shoulderPct = Math.max(0, Math.min(100, 100 - (Math.abs(rollDiffDeg) / LATERAL_MAX_DEG) * 100));
          shoulderPctRef.current = Math.round(shoulderPct);
        } catch (e) {
          // defensive: do not crash the BLE handler
        }

        // All consumers use the same confirmed state, including scores and timers.
        if (result.state !== lastPostureStateRef.current) {
          lastPostureStateRef.current  = result.state;
          stateStartTimeRef.current    = Date.now();
          staticStartTimeRef.current   = Date.now();
          staticNudgeFiredRef.current  = false;
          if (appActiveRef.current) setTimeInCurrentStateMs(0);
          setShouldNudge(false);
          // Clear the movement nudge notification after a confirmed posture change.
          clearNudgeNotifs();

          // An active intervention still requires the user's explicit answer;
          // even a confirmed posture change must not dismiss it automatically.

          // Reset intervention fired flag when state changes
          // BUT only reset if CPL drops below 80% of threshold
          // This prevents immediate re-trigger on brief state flicker
          const newThreshold = CPL_THRESHOLDS[result.state];
          if (!newThreshold || cplRef.current < newThreshold * 0.8) {
            interventionFiredRef.current = false;
          }

          // Force UI update on state change (bypass throttle)
          lastUIUpdateRef.current = 0;
        }

        // Keeps SHS/CPL, alerts and the nudge running while backgrounded
        runDueTicks();

        // Same for the per-state stats and the Supabase snapshot: their
        // intervals stall in the background once the screen is off, but
        // packets keep arriving (Android foreground service / iOS BLE mode).
        statsTickRef.current?.(result.state as DeskPostureState);
        if (Date.now() - lastSnapshotAtRef.current >= SNAPSHOT_TICK_MS) snapshotCurrentSession();
        // Live session notification (Android): fed per packet so it updates
        // instantly and keeps updating while backgrounded.
        liveStatusRef.current?.({ mode: "desk", state: result.state as DeskPostureState, sessionStartTimeMs: sessionStartTimeRef.current });

        // Everything below only feeds the screen. While backgrounded nobody can
        // see it, and re-rendering the app's whole context tree ~20×/s on the
        // throttled background CPU is what got iOS to kill the app
        // (cpu_resource_fatal: >80% CPU over 60s). Tracking above keeps
        // running on refs; flushUIFromRefs() catches the UI up on foreground.
        if (!appActiveRef.current) return;

        // UI throttle
        const now = Date.now();
        if (now - lastUIUpdateRef.current < UI_THROTTLE_MS) return;
        lastUIUpdateRef.current = now;

        publishLiveMetrics();
        setPosture({
          state:        result.state as DeskPostureState,
          instantScore: result.instantScore,
          severity:     result.severity,
          label:        POSTURE_LABELS[result.state],
          description:  POSTURE_CUES[result.state],
          pitchDiff:    result.pitchDiff,
          rollDiff:     result.rollDiff,
        });
      },

      (slot, state) => {
        // Signal-level cleanup only. The session is NOT ended here — a
        // deliberate end goes through endCurrentSession() (manual disconnect
        // or the "end s'ession" button on the prompt below), and an
        // unexpected drop the user may still reconnect through must keep the
        // session timer running.

        // A fresh connection means the user wants to track again — lift the
        // post-end packet suppression so the next packet can start a session.
        if (state.connected) {
          sessionEndedRef.current = false;
          setSessionEnded(false);
          // This s'pot is back, so its "disconnected" notifications no longer apply
          dismissBackgroundAlerts(`${NOTIF_DISCONNECT}-${slot}`);
        } else if (sessionStartTimeRef.current !== null && disconnectedAtRef.current === null) {
          // A slot dropped mid-session — start timing the dead gap. It's
          // banked in the packet handler once BOTH slots stream again (the
          // moment tracking truly resumes).
          disconnectedAtRef.current = Date.now();
        }

        if (!state.connected) {
          // Save from the BLE callback immediately, even if React has not
          // rendered the disconnected state or shown the reconnect prompt yet.
          interruptSquat();
          if (activeModeRef.current === 'squat') lastSquatPacketAtRef.current = null;
          if (activeModeRef.current === "walk" && !strollDisconnectedRef.current) {
            snapshotStroll();
            strollDisconnectedRef.current = true;
          }
        }

        if (slot === "top") {
          setTopData((prev) => ({ ...prev, state }));
          if (!state.connected) {
            topLatestRef.current = null;
            resetPostureStability();
            emaRef.current.initialised  = false;
            // Drop the per-packet timestamp so the first packet after a
            // reconnect doesn't fold the whole disconnected gap into the
            // upper-back time-weighted average.
            lastPacketTimestampRef.current = null;
            // Not ready until this slot streams enough fresh packets again
            topPacketCountRef.current = 0;
            sensorsReadyRef.current = false;
            setSensorsReady(false);
          }
        } else {
          setBottomData((prev) => ({ ...prev, state }));
          if (!state.connected) {
            bottomLatestRef.current = null;
            resetPostureStability();
            emaRef.current.initialised  = false;
            lastPacketTimestampRef.current = null;
            // Not ready until this slot streams enough fresh packets again
            bottomPacketCountRef.current = 0;
            sensorsReadyRef.current = false;
            setSensorsReady(false);
          }
        }
      },

      // Unexpected drop (not a manual disconnect). Ask the user: reconnect the
      // s'pot and stay on the same session, or end the session now (which
      // saves it to Supabase like a normal end). The session timer keeps
      // running while this prompt is up, so "reconnect s'pot" resumes the
      // same session with no gap.
      (slot, device) => {
        if (sessionStartTimeRef.current === null
          && (activeModeRef.current === "walk" || activeModeRef.current === "squat")) {
          const isSquat = activeModeRef.current === "squat";
          const modeName = isSquat ? "s'quat" : "s'troll";
          if (isSquat) interruptSquat();
          else {
            if (!strollDisconnectedRef.current) snapshotStroll();
            disarmSessionWatchdog();
            strollWatchdogArmAtRef.current = 0;
            strollDisconnectedRef.current = true;
          }
          const label = slot === "top" ? "top" : "bottom";
          if (isSquat) disarmSessionWatchdog();
          const title = `${label} s'pot disconnected`;
          const message = `tracking is paused. reconnect the s'pot to carry on, or end your ${modeName}.`;
          sendBackgroundAlert(`${NOTIF_DISCONNECT}-${slot}`, title, message);
          setBrandAlert({
            title, message, dismissable: false,
            buttons: [
              {
                text: `end ${modeName}`,
                style: "destructive",
                onPress: () => { bleService.cancelReconnect(slot); applyMode(null); },
              },
              {
                text: "reconnect s'pot",
                onPress: () => bleService.confirmReconnect(device, slot),
              },
            ],
          });
          return;
        }

        // No session running (e.g. the other s'pot was switched off after the
        // session already ended) — a drop is just a drop, don't prompt.
        if (sessionStartTimeRef.current === null) return;

        // Save what we have right away, and stand the watchdog down — this
        // disconnect notification already tells the user tracking stopped.
        snapshotCurrentSession();
        disarmSessionWatchdog();
        lastWatchdogArmAtRef.current = 0;

        const label = slot === "top" ? "top" : "bottom";
        const title = `${label} s'pot disconnected`;
        const message = "reconnect the s'pot to carry on, or end your session now; it'll be saved either way.";
        sendBackgroundAlert(`${NOTIF_DISCONNECT}-${slot}`, title, message);
        setBrandAlert({
          title,
          message,
          dismissable: false,
          buttons: [
            {
              text: "end s'ession",
              style: "destructive",
              onPress: () => {
                const startedAt = sessionStartTimeRef.current, uid = userIdRef.current;
                if (uid && startedAt !== null) setRecoveredDeskSession({ userId: uid, startedAt,
                  savedAt: disconnectedAtRef.current ?? Date.now(), cpl: cplRef.current,
                  stateTotals: { ...sessionStateTotalsRef.current } });
                bleService.cancelReconnect(slot); endCurrentSession();
              },
            },
            {
              text: "reconnect s'pot",
              onPress: () => bleService.confirmReconnect(device, slot),
            },
          ],
        });
      }
    );
  }, [
    endCurrentSession, resetPostureStability, snapshotCurrentSession, publishLiveMetrics,
    ensureSessionRow, persistActiveSession, closeOrphanedRecord,
    interruptSquat, onSquatPacket, applyMode,
  ]);

  // ── 4-position calibration: sit tall, lean forward, lean right, lean left ─

  const startCalibrationStep = useCallback((step: DeskCalibrationStep) => {
    resetPostureStability();
    // Clear any stale low-confidence warning from a previous attempt at this
    // (or another) step — it only applies to the capture that's about to happen.
    setCalibration((prev) => ({ ...prev, currentStep: step, countdown: 3, lowConfidenceStep: null }));
    const t1 = setTimeout(() => setCalibration((prev) => ({ ...prev, countdown: 2 })), 1000);
    const t2 = setTimeout(() => setCalibration((prev) => ({ ...prev, countdown: 1 })), 2000);

    const samples: Array<{ top: ParsedIMU; bottom: ParsedIMU }> = [];
    const samplingInterval = setInterval(() => {
      const top = topLatestRef.current; const bottom = bottomLatestRef.current;
      if (top && bottom) samples.push({ top, bottom });
    }, 200);

    const t3 = setTimeout(() => {
      clearInterval(samplingInterval);
      if (samples.length === 0) {
        setCalibration((prev) => ({ ...prev, countdown: null, currentStep: null })); return;
      }

      const avg = (key: (s: typeof samples[0]) => number) =>
        samples.reduce((sum, s) => sum + key(s), 0) / samples.length;

      const topPitch = avg((s) => s.top.angle.pitch);
      const topRoll  = avg((s) => s.top.angle.roll);
      const bottomPitch = avg((s) => s.bottom.angle.pitch);
      const bottomRoll  = avg((s) => s.bottom.angle.roll);

      // Set when a step's lean was too small to trust its sign as evidence
      // of mounting orientation — see MIN_RELIABLE_ORIENTATION_DEG above.
      let lowConfidence = false;

      if (step === 1) {
        const offset: NeutralOffset = { topPitch, topRoll, bottomPitch, bottomRoll };
        captureRef.current.neutral   = offset;
        neutralOffsetRef.current     = offset;
        setDeskNeutral(offset);
        resetPostureStability();
        setIsNeutralCalibrated(true);
        emaRef.current.initialised   = false;
        AsyncStorage.setItem(NEUTRAL_OFFSET_STORAGE_KEY, JSON.stringify(offset))
          .catch((e) => console.warn("[IMUContext] Failed to save neutral offset:", e));
      } else if (step === 2) {
        const neutral = captureRef.current.neutral;
        const tRoll = neutral ? topRoll    - neutral.topRoll    : topRoll;
        const bRoll = neutral ? bottomRoll - neutral.bottomRoll : bottomRoll;
        const rawDiff = tRoll - bRoll;
        captureRef.current.maxForward  = Math.max(Math.abs(rawDiff), 10);

        // Orientation detection: in the DEFAULT_SAGITTAL_SIGN mounting, a real
        // forward lean makes (topRoll - bottomRoll) negative (see imuParser.ts
        // classifySpinePosture doc comment). If it comes out positive instead,
        // this kit's sagittal axis is mounted the other way around for this
        // session — flip the sign we'll use instead of forcing the user to
        // physically remount the kit.
        if (Math.abs(rawDiff) >= MIN_RELIABLE_ORIENTATION_DEG) {
          captureRef.current.sagittalSign = rawDiff < 0 ? -1 : 1;
        } else {
          lowConfidence = true;
        }
      } else if (step === 3) {
        const neutral = captureRef.current.neutral;
        const tPitch = neutral ? topPitch    - neutral.topPitch    : topPitch;
        const bPitch = neutral ? bottomPitch - neutral.bottomPitch : bottomPitch;
        const rawDiff = tPitch - bPitch;
        captureRef.current.maxRight    = Math.max(Math.abs(rawDiff), 5);

        // Same idea as step 2, for the lateral axis: in the DEFAULT_LATERAL_SIGN
        // mounting, leaning right makes (topPitch - bottomPitch) positive.
        if (Math.abs(rawDiff) >= MIN_RELIABLE_ORIENTATION_DEG) {
          captureRef.current.lateralSign = rawDiff > 0 ? 1 : -1;
        } else {
          lowConfidence = true;
        }
      } else if (step === 4) {
        const neutral = captureRef.current.neutral;
        const tPitch = neutral ? topPitch    - neutral.topPitch    : topPitch;
        const bPitch = neutral ? bottomPitch - neutral.bottomPitch : bottomPitch;
        captureRef.current.maxLeft     = Math.max(Math.abs(tPitch - bPitch), 5);
      }

      setCalibration((prev) => {
        const updated = [...prev.stepComplete];
        updated[step - 1] = true;
        const allDone = updated.every(Boolean);
        if (allDone) {
          const { neutral, maxForward, maxRight, maxLeft, sagittalSign, lateralSign } = captureRef.current;
          if (neutral && maxForward !== null && maxRight !== null && maxLeft !== null) {
            const baseline: ClinicalBaseline = {
              neutral, maxForwardDeg: maxForward,
              maxRightDeg: maxRight, maxLeftDeg: maxLeft, capturedAt: new Date().toISOString(),
              // Fall back to the historical defaults if steps 2/3 never got a
              // reliable lean (e.g. user skipped straight through) — matches
              // the app's pre-detection behaviour rather than guessing.
              sagittalSign: sagittalSign ?? DEFAULT_SAGITTAL_SIGN,
              lateralSign:  lateralSign  ?? DEFAULT_LATERAL_SIGN,
            };
            baselineRef.current = baseline;
            emaRef.current.initialised = false;
            resetPostureStability();
            setClinicalBaseline(baseline);
            AsyncStorage.setItem(BASELINE_STORAGE_KEY, JSON.stringify(baseline))
              .catch((e) => console.warn("[IMUContext] Failed to save baseline:", e));
          }
        }
        return {
          ...prev, stepComplete: updated, isComplete: allDone, countdown: 0,
          currentStep: allDone ? null : step,
          lowConfidenceStep: lowConfidence ? step : null,
        };
      });

      setTimeout(() =>
        setCalibration((prev) => ({ ...prev, countdown: null, currentStep: null })), 1500);
    }, 3000);

    return () => { clearTimeout(t1); clearTimeout(t2); clearTimeout(t3); clearInterval(samplingInterval); };
  }, [resetPostureStability]);

  // ── Walk-mode calibration (5 steps) ───────────────────────────────────────
  // Step 1:    stand tall & still → standing neutral angles + still motion level.
  // Steps 2–4: standing leans fwd/right/left → lean ranges measured from
  //            the standing neutral, same maths as desk steps 2–4 (incl.
  //            mounting-orientation detection on steps 2 and 3).
  // Step 5:    walk naturally    → walking neutral angles (averaged over strides)
  //                                 + walking motion level.
  // Motion level = std dev of the bottom s'pot's |accel| — near 0 standing,
  // clearly higher with each step's impact. Halfway between the two levels is
  // the standing_still / walking line (walkMotionThreshold in imuParser.ts).

  const clearWalkCalibTimers = () => {
    walkCalibTimersRef.current.forEach((t) => { clearTimeout(t); clearInterval(t); });
    walkCalibTimersRef.current = [];
  };

  const startWalkCalibrationStep = useCallback((step: WalkCalibrationStep) => {
    clearWalkCalibTimers();
    const seconds = WALK_STEP_SECONDS[step];
    setWalkCalibration((prev) => ({ ...prev, currentStep: step, countdown: seconds, lowConfidenceStep: null }));
    for (let i = 1; i < seconds; i++) {
      walkCalibTimersRef.current.push(setTimeout(
        () => setWalkCalibration((prev) => ({ ...prev, countdown: seconds - i })), i * 1000,
      ));
    }

    // Packets arrive at ~10Hz; sample each new pair once.
    const samples: Array<{ top: ParsedIMU; bottom: ParsedIMU }> = [];
    let lastTop: ParsedIMU | null = null; let lastBottom: ParsedIMU | null = null;
    walkCalibTimersRef.current.push(setInterval(() => {
      const top = topLatestRef.current; const bottom = bottomLatestRef.current;
      if (!top || !bottom || (top === lastTop && bottom === lastBottom)) return;
      lastTop = top; lastBottom = bottom;
      samples.push({ top, bottom });
    }, 50));

    walkCalibTimersRef.current.push(setTimeout(() => {
      clearWalkCalibTimers();
      if (samples.length === 0) {
        setWalkCalibration((prev) => ({ ...prev, countdown: null, currentStep: null }));
        return;
      }

      const avg = (key: (s: typeof samples[0]) => number) =>
        samples.reduce((sum, s) => sum + key(s), 0) / samples.length;
      const neutral: NeutralOffset = {
        topPitch:    avg((s) => s.top.angle.pitch),
        topRoll:     avg((s) => s.top.angle.roll),
        bottomPitch: avg((s) => s.bottom.angle.pitch),
        bottomRoll:  avg((s) => s.bottom.angle.roll),
      };
      const motionG = stdDev(samples.map((s) => accelMagnitude(s.bottom)));

      const cap = walkCaptureRef.current;
      // Lean deltas measured from the standing zero (raw if step 1 isn't done yet, like desk).
      const zero = cap.standing?.neutral;
      const sagittalDiff = (neutral.topRoll - (zero?.topRoll ?? 0)) - (neutral.bottomRoll - (zero?.bottomRoll ?? 0));
      const lateralDiff  = (neutral.topPitch - (zero?.topPitch ?? 0)) - (neutral.bottomPitch - (zero?.bottomPitch ?? 0));

      let lowConfidence = false;
      if (step === 1) {
        cap.standing = { neutral, motionG };
      } else if (step === 2) {
        cap.maxForward = Math.max(Math.abs(sagittalDiff), 10);
        // Orientation detection — see desk step 2 above.
        if (Math.abs(sagittalDiff) >= MIN_RELIABLE_ORIENTATION_DEG) {
          cap.sagittalSign = sagittalDiff < 0 ? -1 : 1;
        } else {
          lowConfidence = true;
        }
      } else if (step === 3) {
        cap.maxRight = Math.max(Math.abs(lateralDiff), 5);
        // Orientation detection — see desk step 3 above.
        if (Math.abs(lateralDiff) >= MIN_RELIABLE_ORIENTATION_DEG) {
          cap.lateralSign = lateralDiff > 0 ? 1 : -1;
        } else {
          lowConfidence = true;
        }
      } else if (step === 4) {
        cap.maxLeft = Math.max(Math.abs(lateralDiff), 5);
      } else {
        cap.walking = { neutral, motionG };
        const still = cap.standing?.motionG ?? 0;
        lowConfidence = motionG < MIN_WALKING_MOTION_G || motionG < still * MIN_WALK_TO_STILL_RATIO;
      }

      setWalkCalibration((prev) => {
        const updated = [...prev.stepComplete];
        updated[step - 1] = true;
        const allDone = updated.every(Boolean);
        const { standing, walking, maxForward, maxRight, maxLeft, sagittalSign, lateralSign } = cap;
        if (allDone && standing && walking
            && maxForward !== null && maxRight !== null && maxLeft !== null) {
          const baseline: WalkBaseline = {
            standingNeutral: standing.neutral,
            walkingNeutral:  walking.neutral,
            maxForwardDeg:   maxForward,
            maxRightDeg:     maxRight,
            maxLeftDeg:      maxLeft,
            // Same fallback as desk when steps 2/3 never got a reliable lean.
            sagittalSign:    sagittalSign ?? DEFAULT_SAGITTAL_SIGN,
            lateralSign:     lateralSign  ?? DEFAULT_LATERAL_SIGN,
            stillMotionG:    standing.motionG,
            walkingMotionG:  walking.motionG,
            capturedAt:      new Date().toISOString(),
          };
          setWalkBaseline(baseline);
          AsyncStorage.setItem(WALK_BASELINE_STORAGE_KEY, JSON.stringify(baseline))
            .catch((e) => console.warn("[IMUContext] Failed to save walk baseline:", e));
        }
        return {
          ...prev, stepComplete: updated, isComplete: allDone, countdown: 0,
          currentStep: allDone ? null : step,
          lowConfidenceStep: lowConfidence ? step : null,
          standingNeutral: standing?.neutral ?? null,
        };
      });

      walkCalibTimersRef.current.push(setTimeout(
        () => setWalkCalibration((prev) => ({ ...prev, countdown: null, currentStep: null })), 1500,
      ));
    }, seconds * 1000));
  }, []);

  const resetWalkCalibration = useCallback(() => {
    clearWalkCalibTimers();
    walkCaptureRef.current = emptyWalkCapture();
    setWalkBaseline(null);
    setWalkCalibration(defaultWalkCalibration);
    AsyncStorage.removeItem(WALK_BASELINE_STORAGE_KEY).catch(() => {});
  }, []);

  useEffect(() => () => clearWalkCalibTimers(), []);

  const resetCalibration = useCallback(() => {
    resetPostureStability();
    captureRef.current = {
      neutral: null, maxForward: null, maxRight: null, maxLeft: null,
      sagittalSign: null, lateralSign: null,
    };
    baselineRef.current    = null; neutralOffsetRef.current = null;
    setDeskNeutral(null);
    emaRef.current.initialised = false;
    setClinicalBaseline(null); setIsNeutralCalibrated(false);
    setCalibration(defaultCalibration);
    AsyncStorage.removeItem(BASELINE_STORAGE_KEY).catch(() => {});
    AsyncStorage.removeItem(NEUTRAL_OFFSET_STORAGE_KEY).catch(() => {});
  }, [resetPostureStability]);

  // ── User actions ──────────────────────────────────────────────────────────

  const confirmMovement = useCallback(() => {
    setShouldNudge(false);
    staticNudgeFiredRef.current = false;
    staticStartTimeRef.current  = Date.now();
    clearNudgeNotifs();
  }, [clearNudgeNotifs]);

  const dismissIntervention = useCallback((moved: boolean) => {
    if (!moved) {
      const penalised = Math.max(0, shsRef.current - 5);
      shsRef.current  = penalised;
      setShs(Math.round(penalised));
      console.log("[IMUContext] intervention ignored — -5 SHS structural debt");
    } else {
      // Partial CPL reset on acknowledged movement
      cplRef.current = Math.max(0, cplRef.current * 0.5);
      setCpl(Math.round(cplRef.current));
      clearStrainNotifs();
    }
    // Allow intervention to re-fire if CPL stays high
    interventionFiredRef.current = false;
    setActiveIntervention(null);
  }, [clearStrainNotifs]);

  // ── BLE actions ───────────────────────────────────────────────────────────

  const scan = useCallback(async () => {
    const ok = await bleService.requestPermissions();
    if (!ok) return;
    setDiscoveredDevices([]);
    setIsScanning(true);
    const started = await bleService.scan(
      (device) => {
        setDiscoveredDevices((prev) => {
          const idx = prev.findIndex((d) => d.id === device.id);
          if (idx === -1) return [...prev, device];
          // allowDuplicates means the same device can be re-sighted with a
          // name it didn't carry on its first advertisement (name and
          // service UUID can arrive in separate AD packets) — replace the
          // stored sighting so the picker doesn't get stuck showing a blank
          // name for a device that does have one.
          if (!prev[idx].name && device.name) {
            const updated = [...prev];
            updated[idx] = device;
            return updated;
          }
          return prev;
        });
      },
      10000,
      (message) => console.warn("[IMUContext] scan didn't start:", message)
    );
    if (!started) {
      setIsScanning(false);
      return;
    }
    setTimeout(() => setIsScanning(false), 10000);
  }, []);

  const connect       = useCallback(async (device: Device, slot: SensorSlot) => { bleService.stopScan(); setIsScanning(false); await bleService.connectDevice(device, slot); }, []);
  const disconnect    = useCallback(async (slot: SensorSlot) => {
    await bleService.disconnectSlot(slot);
    endCurrentSession();
  }, [endCurrentSession]);
  const disconnectAll = useCallback(async () => {
    endCurrentSession();
    await bleService.disconnectAll();
    setPosture(null);
  }, [endCurrentSession]);

  // Android: the user swiped s'up away mid-session. The tracking service keeps
  // the app running, so end and save the session now (it ends at this
  // moment), let go of the s'pots, and tell the user with a push notification.
  useEffect(() => addAppClosedListener(() => {
    const mode = activeModeRef.current;
    const running =
      mode === "desk" && sessionStartTimeRef.current !== null ? { name: "s'it", startedAt: sessionStartTimeRef.current }
      : mode === "walk" && walkSessionRef.current ? { name: "s'troll", startedAt: walkSessionRef.current.startedAt }
      : mode === "squat" && squatStartedAtRef.current !== null ? { name: "s'quat", startedAt: squatStartedAtRef.current }
      : null;
    sentryBreadcrumb("app closed from recent apps", { mode });
    const endedAt = Date.now();
    // Keeps the tracking service (and so the app) running until the final
    // saves reach Supabase: Android may end the app soon after it stops.
    setSavingOnClose(true);
    endSavesRef.current = [];
    void disconnectAll();
    const saves = endSavesRef.current;
    // s'quat saves from its own queue on the next render; give it a moment too.
    const squatGrace = new Promise((resolve) => setTimeout(resolve, CLOSE_SAVE_GRACE_MS));
    void Promise.allSettled([...saves, squatGrace]).then(() => setSavingOnClose(false));
    if (running) notifyRecoveredSession(running.name, running.startedAt, endedAt);
  }), [disconnectAll]);

  // Ends the session without touching BLE. Packets are suppressed by
  // sessionEndedRef, so also clear live posture state to stop the SHS/CPL
  // ticker and the UI from running on stale data.
  const endSessionKeepConnected = useCallback(() => {
    endCurrentSession();
    lastPostureStateRef.current = null;
    emaRef.current.initialised  = false;
    lastPacketTimestampRef.current = null;
    setPosture(null);
  }, [endCurrentSession]);

  // ── Safety net: tracking that stopped without the user ending it ──────────

  useEffect(() => {
    const id = setInterval(() => {
      const last = lastSquatPacketAtRef.current;
      if (activeModeRef.current !== 'squat' || last === null || Date.now() - last < STALL_END_MS) return;
      applyMode(null);
      sendBackgroundAlert('session-stopped', SESSION_STOPPED_TITLE, SESSION_STALLED_BODY);
      if (appActiveRef.current) setBrandAlert({ title: SESSION_STOPPED_TITLE, message: SESSION_STALLED_BODY,
        buttons: [{ text: 'ok' }] });
    }, STALL_CHECK_MS);
    return () => clearInterval(id);
  }, [applyMode]);

  // The app is alive but no data has arrived from the s'pots for a while,
  // with no disconnect event (e.g. a s'pot froze). End and save the session
  // rather than leave it silently open, and tell the user.
  // s'troll: same rule — data stopped with no disconnect event → end and save it.
  useEffect(() => {
    const id = setInterval(() => {
      const last = lastStrollPacketAtRef.current;
      if (
        last === null ||
        activeModeRef.current !== "walk" ||
        strollDisconnectedRef.current || // a disconnect prompt already covers this
        Date.now() - last < STALL_END_MS
      ) return;
      sentryBreadcrumb("s'pot data stalled — ending s'troll", { strollId: strollIdRef.current });
      applyMode(null);
      sendBackgroundAlert("session-stopped", SESSION_STOPPED_TITLE, SESSION_STALLED_BODY);
      if (appActiveRef.current) {
        setBrandAlert({ title: SESSION_STOPPED_TITLE, message: SESSION_STALLED_BODY, buttons: [{ text: "ok" }] });
      }
    }, STALL_CHECK_MS);
    return () => clearInterval(id);
  }, [applyMode]);

  useEffect(() => {
    const id = setInterval(() => {
      const last = lastSessionPacketAtRef.current;
      if (
        last === null ||
        sessionStartTimeRef.current === null ||
        sessionEndedRef.current ||
        disconnectedAtRef.current !== null || // a disconnect prompt already covers this
        Date.now() - last < STALL_END_MS
      ) return;
      sentryBreadcrumb("s'pot data stalled — ending session", { sessionId: sessionIdRef.current });
      endSessionKeepConnected();
      sendBackgroundAlert("session-stopped", SESSION_STOPPED_TITLE, SESSION_STALLED_BODY);
      if (appActiveRef.current) {
        setBrandAlert({
          title: SESSION_STOPPED_TITLE,
          message: SESSION_STALLED_BODY,
          buttons: [{ text: "ok" }],
        });
      }
    }, STALL_CHECK_MS);
    return () => clearInterval(id);
  }, [endSessionKeepConnected]);

  // ── Mode selection (one of s'it / s'troll at a time) ─────────────────────

  const startMode = useCallback((mode: TrackingMode) => {
    if (mode === activeModeRef.current) return;
    if (mode === "squat" && (!squat.baseline || !squat.available)) return;
    setRecoveredDeskSession(null);
    if (mode === "walk" || mode === "squat") {
      // Switching from s'it: end and save the seated session first.
      if (sessionStartTimeRef.current !== null) endSessionKeepConnected();
      applyMode(mode);
    } else {
      // Lift the post-end packet suppression; the next joint packet starts the session.
      sessionEndedRef.current = false;
      setSessionEnded(false);
      applyMode("desk");
    }
  }, [endSessionKeepConnected, applyMode, squat.baseline, squat.available]);

  const endMode = useCallback(() => {
    if (activeModeRef.current === "desk" && sessionStartTimeRef.current !== null) {
      endSessionKeepConnected(); // also clears the mode
    } else {
      applyMode(null);
    }
  }, [endSessionKeepConnected, applyMode]);

  const startNewSession = useCallback(() => startMode("desk"), [startMode]);

  const registerStatsTick = useCallback((fn: ((state: DeskPostureState) => void) | null) => {
    statsTickRef.current = fn;
  }, []);

  const registerLiveStatus = useCallback((fn: LiveStatusListener | null) => {
    liveStatusRef.current = fn;
  }, []);

  const registerStrollEnded = useCallback((fn: ((ended: EndedStroll) => void) | null) => {
    strollEndedRef.current = fn;
  }, []);

  const bothConnected = topData.state.connected && bottomData.state.connected;
  useEffect(() => { if (!bothConnected) interruptSquat(); }, [bothConnected, interruptSquat]);

  // ── Live s'troll recognition ──────────────────────────────────────────────
  // standing_still vs walking: bottom s'pot |accel| std dev over the window vs
  // the calibrated threshold (with hysteresis). Form while walking: angles
  // averaged over the window, classified like desk mode from the walking zero.
  // Paused during walk calibration so it can't fight the capture.
  //
  // Driven by every s'pot packet (the packet handler calls walkPacketRef), not
  // a timer — same as s'it, so it keeps counting in the background, where
  // timers stall but BLE packets keep arriving. No packets (a s'pot dropped)
  // = nothing counted, so disconnected time is left out of the totals.
  const walkCalibrating = walkCalibration.currentStep !== null;
  useEffect(() => {
    if (activeMode !== "walk" || !walkBaseline || walkCalibrating) {
      walkPacketRef.current = null;
      setWalkPosture(null);
      return;
    }
    const threshold = walkMotionThreshold(walkBaseline);
    const classifierBaseline = walkClassifierBaseline(walkBaseline);
    const window: Array<{ at: number; top: ParsedIMU; bottom: ParsedIMU }> = [];
    let lastTop: ParsedIMU | null = null; let lastBottom: ParsedIMU | null = null;
    let lastEvalAt = 0;
    let lastStatsPublishAt = 0;
    let classified = false;
    let activity: WalkActivity = "standing_still";
    let formState: DeskPostureState | null = null;
    let instantScore = 0;

    walkPacketRef.current = (top, bottom) => {
      const now = Date.now();
      if (top !== lastTop || bottom !== lastBottom) {
        lastTop = top; lastBottom = bottom;
        window.push({ at: now, top, bottom });
      }
      while (window.length && now - window[0].at > WALK_WINDOW_MS) window.shift();

      if (now - lastEvalAt < WALK_PUBLISH_MS) return;
      const dt = lastEvalAt ? Math.min(now - lastEvalAt, WALK_MAX_TICK_MS) : 0;
      lastEvalAt = now;
      if (window.length < WALK_MIN_SAMPLES) return;
      const prevActivity = activity; const prevState = formState;

      const motion = stdDev(window.map((s) => accelMagnitude(s.bottom)));
      activity = activity === "walking"
        ? (motion >= threshold * WALK_EXIT_RATIO ? "walking" : "standing_still")
        : (motion > threshold ? "walking" : "standing_still");

      if (activity === "walking") {
        const avg = (key: (s: typeof window[0]) => number) =>
          window.reduce((sum, s) => sum + key(s), 0) / window.length;
        const avgTop: ParsedIMU = {
          ...top, angle: { pitch: avg((s) => s.top.angle.pitch), roll: avg((s) => s.top.angle.roll), yaw: top.angle.yaw },
        };
        const avgBottom: ParsedIMU = {
          ...bottom, angle: { pitch: avg((s) => s.bottom.angle.pitch), roll: avg((s) => s.bottom.angle.roll), yaw: bottom.angle.yaw },
        };
        const result = classifySpinePosture(avgTop, avgBottom, classifierBaseline, formState);
        formState = result.state as DeskPostureState;
        instantScore = result.instantScore ?? 0;
      } else {
        formState = null;
      }

      // Totals: count the time since the last check under the current result.
      const ws = walkSessionRef.current;
      if (ws) {
        if (!classified || activity !== prevActivity || formState !== prevState) ws.currentSince = now;
        if (classified) {
          ws.trackedMs += dt;
          if (activity === "walking") {
            ws.walkingMs += dt;
            ws.scoreSumMs += instantScore * dt;
            if (formState) ws.stateMs[formState] = (ws.stateMs[formState] ?? 0) + dt;
          } else {
            ws.standingMs += dt;
          }
          // Timeline for the end-of-s'troll replay: extend the last stretch, or
          // start a new one on a change (or after a gap, e.g. a s'pot drop).
          const segState = activity === "walking" ? formState ?? "upright" : "standing_still";
          const last = ws.timeline[ws.timeline.length - 1];
          if (last && last.state === segState && last.endMs >= now - dt) last.endMs = now;
          else ws.timeline.push({ state: segState, startMs: now - dt, endMs: now });
        }
        // Live status (Android notification / iOS Live Activity), also in the background.
        liveStatusRef.current?.({
          mode: "walk", state: formState, activity, sessionStartTimeMs: ws.startedAt,
        });
      }
      classified = true;

      // React state only while on screen (refs keep counting in the background).
      if (!appActiveRef.current) return;
      const next: WalkPostureResult = { activity, state: formState };
      setWalkPosture((prev) =>
        prev && prev.activity === next.activity && prev.state === next.state ? prev : next);
      if (ws && now - lastStatsPublishAt >= WALK_STATS_PUBLISH_MS) {
        lastStatsPublishAt = now;
        setWalkSession({ ...ws, stateMs: { ...ws.stateMs }, timeline: ws.timeline.slice() });
      }
    };

    return () => { walkPacketRef.current = null; };
  }, [activeMode, walkBaseline, walkCalibrating]);


  // Android: a foreground service is the only thing that keeps the BLE
  // stream, the JS session tracking and Supabase writes alive once the app is
  // backgrounded. iOS: the same calls start/end the live s'ession Live Activity
  // (iOS keeps tracking alive itself via bluetooth-central). Starts when the
  // user starts s'it, s'troll or s'quat (in the foreground, which iOS requires to start
  // a Live Activity), stays up through an unexpected drop the user may still
  // reconnect through (still running), and stops when the mode ends.
  const trackingActive = savingOnClose
    || sessionStartTimeMs !== null
    || (bothConnected && !sessionEnded && activeMode === "desk")
    || activeMode === "walk"
    || activeMode === "squat";
  useEffect(() => {
    if (!trackingActive) return;
    try {
      // Placeholder until the first live update: SessionLiveNotification then
      // keeps this same notification updated with posture, time and XP.
      const mode = activeModeRef.current;
      startTrackingService("s'pots connected",
        mode === "walk" ? "starting your s'troll…" : mode === "squat" ? "starting your s'quat…" : "starting your s'ession…");
      sentryBreadcrumb("tracking service started");
    } catch (e) {
      captureError(e, "tracking-service-start");
    }
    return () => {
      try { stopTrackingService(); } catch (e) { captureError(e, "tracking-service-stop"); }
    };
  }, [trackingActive]);

  const setSessionStateTotals = useCallback((totals: postureSync.StateTotals) => {
    sessionStateTotalsRef.current = totals;
  }, []);

  // Memoised so consumers only re-render when something they could read
  // actually changed — an inline object here re-rendered every screen using
  // this context on every render of the provider.
  const value = useMemo<IMUContextValue>(() => ({
    squat,
    recoveredDeskSession,
    topSensor: topData,
    bottomSensor: bottomData,
    posture,
    bothConnected,
    sensorsReady,
    discoveredDevices, isScanning, scan, connect, disconnect, disconnectAll,
    endSessionKeepConnected, startNewSession,
    activeMode, startMode, endMode, deskNeutral,
    calibration, clinicalBaseline, isNeutralCalibrated,
    startCalibrationStep, resetCalibration,
    walkCalibration, walkBaseline, startWalkCalibrationStep, resetWalkCalibration, walkPosture, walkSession,
    shs, cpl, timeInCurrentStateMs, sessionDurationMs, sessionStartTimeMs,
    neckAlignmentPercent, shoulderBalancePercent, upperBackPercent,
    shouldNudge, activeIntervention, confirmMovement, dismissIntervention,
    setSessionStateTotals,
    registerStatsTick,
    registerLiveStatus,
    registerStrollEnded,
  }), [
    squat, recoveredDeskSession, topData, bottomData, posture, bothConnected, sensorsReady,
    discoveredDevices, isScanning, scan, connect, disconnect, disconnectAll,
    endSessionKeepConnected, startNewSession,
    activeMode, startMode, endMode, deskNeutral,
    calibration, clinicalBaseline, isNeutralCalibrated,
    startCalibrationStep, resetCalibration,
    walkCalibration, walkBaseline, startWalkCalibrationStep, resetWalkCalibration, walkPosture, walkSession,
    shs, cpl, timeInCurrentStateMs, sessionDurationMs, sessionStartTimeMs,
    neckAlignmentPercent, shoulderBalancePercent, upperBackPercent,
    shouldNudge, activeIntervention, confirmMovement, dismissIntervention,
    setSessionStateTotals, registerStatsTick, registerLiveStatus, registerStrollEnded,
  ]);

  return (
    <IMUContext.Provider value={value}>
      {children}
      <BrandAlert
        visible={brandAlert !== null}
        title={brandAlert?.title ?? ""}
        message={brandAlert?.message}
        buttons={brandAlert?.buttons ?? [{ text: "ok" }]}
        dismissable={brandAlert?.dismissable ?? true}
        onRequestClose={() => setBrandAlert(null)}
      />
    </IMUContext.Provider>
  );
}

export function useIMUContext(): IMUContextValue {
  const ctx = useContext(IMUContext);
  if (!ctx) throw new Error("useIMUContext must be used inside <IMUProvider>");
  return ctx;
}
