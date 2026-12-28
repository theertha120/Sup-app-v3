import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSquatSessionSync } from './useSquatSessionSync';
import { useSquatCoachSummary } from './useSquatCoachSummary';
import { useSquatReplay } from './useSquatReplay';
import type { InsightColor } from '../../services/ai/aiProvider';
import type { SquatCycle } from './squatTracker';
import { POSTURE_LABELS, type ParsedIMU } from '../../lib/imuParser';
import { createSquatTracker, type SquatReading } from './squatTracker';
import {
  SQUAT_CAPTURE_MS, emptySquatCaptures, readAngles, meanSquatAngles, stableSquatHold,
  squatAngles, replaceSquatCapture, calibrationPrerequisite, buildSquatBaseline, validSquatBaseline,
  upgradeSquatBaseline, SQUAT_STEP, SQUAT_STEPS,
  type SquatBaseline, type SquatCapture, type SquatCaptures, type SquatSample,
} from './squatCalibrationModel';
export { SQUAT_STEPS };
// Old standing-only calibrations do not qualify as squat calibration.
const STORAGE_KEY = 'sup_squat_baseline_v2';

export function useSquatTracking(active: boolean, userId: string | null = null) {
  const { replay, record: recordReplay, interrupt: interruptReplay } = useSquatReplay(active, userId);
  const { onReading: syncReading, interrupt: interruptSync, syncError, interrupted, interruptedSession, clearInterrupted } = useSquatSessionSync(active, userId);
  const sessionKey = `sup_squat_last_session_v1:${userId ?? 'guest'}`;
  const [baseline, setBaseline] = useState<SquatBaseline | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [step, setStep] = useState(0);
  const [captures, setCaptures] = useState<SquatCaptures>(emptySquatCaptures);
  const [capturing, setCapturing] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState<SquatReading | null>(null);
  const liveReading = useRef<SquatReading | null>(null);
  const liveAvailable = useRef(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const sessionRevision = useRef(0);
  const savedCycles = useRef(0);
  const [available, setAvailable] = useState(false);
  const tracker = useRef<ReturnType<typeof createSquatTracker> | null>(null);
  const refs = useRef({ active, captures, sessionKey }); refs.current = { active, captures, sessionKey };
  const packets = useRef<{ top: ParsedIMU | null; bottom: ParsedIMU | null; topAt: number; bottomAt: number }>({ top:null,bottom:null,topAt:0,bottomAt:0 });
  const capture = useRef<{ index: number; start: number; samples: SquatSample[] } | null>(null);
  const lastEval = useRef(0);
  const alive = useRef(true);
  const saveChain = useRef(Promise.resolve());
  const persistCoachSummary = useCallback((cycles: SquatCycle[], result: { message: string; color: InsightColor }) => {
    const key = sessionKey;
    const payload = JSON.stringify({ version: 1, savedAt: new Date().toISOString(), cycles, coachSummary: result });
    saveChain.current = saveChain.current.then(() => AsyncStorage.setItem(key, payload))
      .then(() => { if (alive.current && refs.current.sessionKey === key) setSessionError(null); })
      .catch(() => { if (alive.current && refs.current.sessionKey === key) setSessionError('could not save your squat summary on your phone.'); });
  }, [sessionKey]);
  const { summary: coachSummary, recordCycles, recordUpdate, restoreSummary, recoverSummary } = useSquatCoachSummary(active, userId, persistCoachSummary);

  useEffect(() => {
    alive.current = true;
    AsyncStorage.getItem(STORAGE_KEY).then(raw => {
      if (!alive.current || !raw) return;
      // Older 7-step / 5-step baselines (with back / side leans) are converted, not discarded.
      const saved = upgradeSquatBaseline(JSON.parse(raw));
      if (validSquatBaseline(saved)) { setBaseline(saved); setCaptures(saved.captures); }
      else setError('please complete the new squat calibration.');
    }).catch(() => { if (alive.current) setError('could not load calibration. please calibrate again.'); })
      .finally(() => { if (alive.current) setLoaded(true); });
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    let cancelled = false;
    const revision = sessionRevision.current;
    setReading(null); setSessionError(null);
    AsyncStorage.getItem(sessionKey).then(raw => {
      if (cancelled || !raw || refs.current.active || sessionRevision.current !== revision) return;
      const saved = JSON.parse(raw);
      if (saved?.version !== 1 || !Array.isArray(saved.cycles)
        || !saved.cycles.every((cycle: { number: number; durationMs: number; form: string }, index: number) =>
          cycle && cycle.number === index + 1 && Number.isFinite(cycle.durationMs) && cycle.durationMs > 0
          && Object.prototype.hasOwnProperty.call(POSTURE_LABELS, cycle.form))) return;
      if (!saved.cycles.length && !saved.coachSummary) return;
      setReading({ phase: 'standing', excursion: 0, progress: 0, form: 'upright', ready: false, cycles: saved.cycles });
      if (typeof saved.coachSummary?.message === 'string' && saved.coachSummary.message.trim()
        && ['green', 'yellow', 'red'].includes(saved.coachSummary.color)) {
        restoreSummary({ message: saved.coachSummary.message, color: saved.coachSummary.color });
      } else if (userId) recoverSummary(saved.cycles, userId);
    }).catch(() => {
      if (!cancelled) setSessionError('could not load your last squat session.');
    });
    return () => { cancelled = true; };
  }, [sessionKey, userId, restoreSummary, recoverSummary]);
  const cancelCapture = useCallback(() => {
    capture.current = null; setCapturing(false); setCountdown(0); setError(null);
  }, []);
  useEffect(() => {
    tracker.current?.interrupt();
    if (active) cancelCapture();
    if (active && baseline) {
      sessionRevision.current++; savedCycles.current = 0;
      tracker.current = createSquatTracker(baseline); liveReading.current = null; setReading(null); setSessionError(null);
    }
  }, [active, baseline, cancelCapture, sessionKey]);
  const interrupt = useCallback(() => {
    interruptReplay();
    interruptSync();
    packets.current = { top:null,bottom:null,topAt:0,bottomAt:0 };
    tracker.current?.interrupt(); liveAvailable.current = false; setAvailable(false);
    if (capture.current) {
      capture.current = null; setCapturing(false); setCountdown(0);
      setError('readings interrupted. reconnect both s’pots and retry this step.');
    }
  }, [interruptSync, interruptReplay]);
  // Calibration needs on-screen guidance; backgrounding must not interrupt a running rep.
  const background = useCallback(() => {
    if (capture.current) {
      capture.current = null; setCapturing(false); setCountdown(0);
      setError('calibration interrupted. return to the app and retry this step.');
    }
  }, []);
  const refresh = useCallback(() => {
    if (refs.current.active) setReading(liveReading.current);
    setAvailable(liveAvailable.current);
  }, []);
  useEffect(() => {
    const timer = setInterval(() => {
      const p = packets.current;
      if (p.top && p.bottom && Date.now() - Math.min(p.topAt,p.bottomAt) > 1000) interrupt();
    }, 500);
    return () => clearInterval(timer);
  }, [interrupt]);
  const onPacket = useCallback((slot: 'top' | 'bottom', data: ParsedIMU, foreground: boolean) => {
    const now = Date.now(), p = packets.current;
    // Timers may be suspended in the background; detect real packet gaps here too.
    if (p.top && p.bottom && now - Math.min(p.topAt, p.bottomAt) > 1000) interrupt();
    const current = packets.current;
    current[slot] = data; current[slot === 'top' ? 'topAt' : 'bottomAt'] = now;
    // Wait for both sensors to advance: combining a new top reading with the
    // previous bottom reading can create a false starting level for a cycle.
    if (!current.top || !current.bottom || Math.min(current.topAt,current.bottomAt) <= lastEval.current
      || now - Math.min(current.topAt,current.bottomAt) > 750 || now - lastEval.current < 80) return;
    lastEval.current = now; liveAvailable.current = true; if (foreground) setAvailable(true);
    const top = current.top, bottom = current.bottom, c = capture.current;
    if (c) {
      c.samples.push({ top, bottom, at: now });
      const duration = SQUAT_CAPTURE_MS[c.index];
      setCountdown(Math.max(0, Math.ceil((duration - (now - c.start)) / 1000)));
      if (now - c.start < duration) return;
      capture.current = null; setCapturing(false);
      if (c.samples.length < duration / 200) { setError('not enough readings. please retry.'); return; }
      const records = refs.current.captures;
      const angles = meanSquatAngles(c.samples);
      const record: SquatCapture = { angles, capturedAt: new Date(now).toISOString() };
      if (c.index === SQUAT_STEP.movement) {
        const temporaryBaseline = buildSquatBaseline(records);
        if (!temporaryBaseline) { setError('complete the reference and form steps first.'); return; }
        const detector = createSquatTracker(temporaryBaseline);
        let result: SquatReading | null = null;
        let peak = 0;
        for (const sample of c.samples) {
          result = detector.update(sample.top, sample.bottom, sample.at);
          const excursion = squatAngles(readAngles(sample.top,sample.bottom), temporaryBaseline.neutral).excursion;
          if (excursion * temporaryBaseline.movementSign > peak * temporaryBaseline.movementSign) peak = excursion;
        }
        if (!result?.cycles.length) {
          setError('stand briefly at the start, then make one down-and-up movement and pause upright. no need to match your exact starting angle.'); return;
        }
        record.excursion = peak; record.cycles = result.cycles.length;
      } else {
        if (!stableSquatHold(c.samples, angles)) { setError('hold the position still during capture, then retry.'); return; }
        if (c.index > SQUAT_STEP.standing) {
          const standing = records[0]!.angles;
          const values = squatAngles(angles, standing, records[1]?.angles ?? standing);
          if (c.index === SQUAT_STEP.squat && Math.abs(values.excursion) < 6) {
            setError('we could not distinguish this squat from standing using the back angles. check placement and retry a comfortable squat.'); return;
          }
          // The forward lean is captured from the comfortable squat.
          if (c.index > SQUAT_STEP.squat) {
            const squatDirection = Math.sign(squatAngles(records[1]!.angles, standing).excursion);
            if (values.excursion * squatDirection < 6) {
              setError('return to your comfortable squat before capturing this form position.'); return;
            }
          }
          if (c.index === SQUAT_STEP.forward && Math.abs(values.sagittal) < 3) {
            setError('that change was too small to establish sensor orientation. retry a gentle, comfortable lean.'); return;
          }
        }
      }
      const next = replaceSquatCapture(records,c.index,record);
      refs.current.captures = next; setCaptures(next); setError(null);
      if (next.every(Boolean)) {
        const saved = buildSquatBaseline(next)!;
        setBaseline(saved);
        saveChain.current = saveChain.current.then(() => AsyncStorage.setItem(STORAGE_KEY,JSON.stringify(saved)))
          .catch(() => { if (alive.current) setError('calibration works for now, but could not be saved.'); });
      }
      return;
    }
    if (refs.current.active && tracker.current) {
      const next = tracker.current.update(top,bottom,now);
      recordReplay(next, now);
      liveReading.current = next;
      if (foreground) setReading(next);
      recordCycles(next.cycles);
      syncReading(next.cycles, now);
      // Save completed reps immediately, not only when the user taps End.
      if (next.cycles.length > savedCycles.current) {
        savedCycles.current = next.cycles.length;
        const key = refs.current.sessionKey;
        const payload = JSON.stringify({ version: 1, savedAt: new Date(now).toISOString(), cycles: next.cycles });
        saveChain.current = saveChain.current.then(() => AsyncStorage.setItem(key, payload))
          .then(() => { if (alive.current && refs.current.sessionKey === key) setSessionError(null); })
          .catch(() => { if (alive.current && refs.current.sessionKey === key) setSessionError('could not save this squat session on your phone.'); });
      }
      return next;
    }
  }, [interrupt, syncReading, recordCycles, recordReplay]);
  const captureStep = useCallback((index = step) => {
    if (!loaded || !available || refs.current.active || capture.current || index < 0 || index >= SQUAT_STEPS.length) return;
    const prerequisite = calibrationPrerequisite(refs.current.captures,index);
    if (prerequisite) { setError(prerequisite); return; }
    setError(null); setStep(index); setCountdown(SQUAT_CAPTURE_MS[index] / 1000);
    capture.current = { index, start: Date.now(), samples: [] }; setCapturing(true);
  }, [loaded,available,step]);
  const selectStep = useCallback((index: number) => {
    if (!capture.current && index >= 0 && index < SQUAT_STEPS.length) { setStep(index); setError(null); }
  }, []);
  const restartCalibration = useCallback(() => {
    cancelCapture(); const empty = emptySquatCaptures(); refs.current.captures = empty;
    setCaptures(empty); setStep(0);
  }, [cancelCapture]);
  const complete = captures.every(Boolean);
  return useMemo(() => ({ baseline,loaded,step,captures,complete,capturing,countdown,error,reading,available,sessionError,syncError,interrupted,interruptedSession,clearInterrupted,coachSummary,recordUpdate,replay,
    captureStep,selectStep,cancelCapture,restartCalibration,onPacket,interrupt,background,refresh }),
  [baseline,loaded,step,captures,complete,capturing,countdown,error,reading,available,sessionError,syncError,interrupted,interruptedSession,clearInterrupted,coachSummary,recordUpdate,replay,captureStep,selectStep,cancelCapture,restartCalibration,onPacket,interrupt,background,refresh]);
}
