import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ParsedIMU } from '../../lib/imuParser';
import { createSquatTracker, type SquatReading } from './squatTracker';
import {
  SQUAT_CAPTURE_MS, emptySquatCaptures, readAngles, meanSquatAngles, stableSquatHold,
  squatAngles, replaceSquatCapture, calibrationPrerequisite, buildSquatBaseline, validSquatBaseline,
  type SquatBaseline, type SquatCapture, type SquatCaptures, type SquatSample,
} from './squatCalibrationModel';
export { SQUAT_STEPS } from './squatCalibrationModel';
// Old standing-only calibrations do not qualify as squat calibration.
const STORAGE_KEY = 'sup_squat_baseline_v2';

export function useSquatTracking(active: boolean) {
  const [baseline, setBaseline] = useState<SquatBaseline | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [step, setStep] = useState(0);
  const [captures, setCaptures] = useState<SquatCaptures>(emptySquatCaptures);
  const [capturing, setCapturing] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState<SquatReading | null>(null);
  const [available, setAvailable] = useState(false);
  const tracker = useRef<ReturnType<typeof createSquatTracker> | null>(null);
  const refs = useRef({ active, captures }); refs.current = { active, captures };
  const packets = useRef<{ top: ParsedIMU | null; bottom: ParsedIMU | null; topAt: number; bottomAt: number }>({ top:null,bottom:null,topAt:0,bottomAt:0 });
  const capture = useRef<{ index: number; start: number; samples: SquatSample[] } | null>(null);
  const lastEval = useRef(0);
  const alive = useRef(true);
  const saveChain = useRef(Promise.resolve());

  useEffect(() => {
    alive.current = true;
    AsyncStorage.getItem(STORAGE_KEY).then(raw => {
      if (!alive.current || !raw) return;
      const saved = JSON.parse(raw);
      if (validSquatBaseline(saved)) { setBaseline(saved); setCaptures(saved.captures); }
      else setError('please complete the new squat calibration.');
    }).catch(() => { if (alive.current) setError('could not load calibration. please calibrate again.'); })
      .finally(() => { if (alive.current) setLoaded(true); });
    return () => { alive.current = false; };
  }, []);
  const cancelCapture = useCallback(() => {
    capture.current = null; setCapturing(false); setCountdown(0); setError(null);
  }, []);
  useEffect(() => {
    tracker.current?.interrupt();
    if (active) cancelCapture();
    if (active && baseline) { tracker.current = createSquatTracker(baseline); setReading(null); }
  }, [active, baseline, cancelCapture]);
  const interrupt = useCallback(() => {
    packets.current = { top:null,bottom:null,topAt:0,bottomAt:0 };
    tracker.current?.interrupt(); setAvailable(false);
    if (capture.current) {
      capture.current = null; setCapturing(false); setCountdown(0);
      setError('readings interrupted. reconnect both s’pots and retry this step.');
    }
  }, []);
  useEffect(() => {
    const timer = setInterval(() => {
      const p = packets.current;
      if (p.top && p.bottom && Date.now() - Math.min(p.topAt,p.bottomAt) > 1000) interrupt();
    }, 500);
    return () => clearInterval(timer);
  }, [interrupt]);
  const onPacket = useCallback((slot: 'top' | 'bottom', data: ParsedIMU, foreground: boolean) => {
    if (!foreground) { interrupt(); return; }
    const now = Date.now(), p = packets.current;
    p[slot] = data; p[slot === 'top' ? 'topAt' : 'bottomAt'] = now;
    if (!p.top || !p.bottom || now - Math.min(p.topAt,p.bottomAt) > 750 || now - lastEval.current < 80) return;
    lastEval.current = now; setAvailable(true);
    const top = p.top, bottom = p.bottom, c = capture.current;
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
      if (c.index === 6) {
        const temporaryBaseline = buildSquatBaseline(records);
        if (!temporaryBaseline) { setError('complete the reference and form steps first.'); return; }
        // Calibration allows a less exact return to the saved standing pose.
        // Session counting keeps its normal noise bands and timing.
        const detector = createSquatTracker(temporaryBaseline, { returnDeg: 5, confirmMs: 150 });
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
        if (c.index > 0) {
          const standing = records[0]!.angles;
          const values = squatAngles(angles, standing, records[1]?.angles ?? standing);
          if (c.index === 1 && Math.abs(values.excursion) < 6) {
            setError('we could not distinguish this squat from standing using the back angles. check placement and retry a comfortable squat.'); return;
          }
          // Backward extension can bring both back sensors near their standing
          // angles while the legs stay bent, so those angles cannot gate step 4.
          if (c.index > 1 && c.index !== 3) {
            const squatDirection = Math.sign(squatAngles(records[1]!.angles, standing).excursion);
            if (values.excursion * squatDirection < 6) {
              setError('return to your comfortable squat before capturing this form position.'); return;
            }
          }
          if ((c.index === 2 && Math.abs(values.sagittal) < 3) || (c.index === 4 && Math.abs(values.lateral) < 3)) {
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
    if (refs.current.active && tracker.current) setReading(tracker.current.update(top,bottom,now));
  }, [interrupt]);
  const captureStep = useCallback((index = step) => {
    if (!loaded || !available || refs.current.active || capture.current || index < 0 || index > 6) return;
    const prerequisite = calibrationPrerequisite(refs.current.captures,index);
    if (prerequisite) { setError(prerequisite); return; }
    setError(null); setStep(index); setCountdown(SQUAT_CAPTURE_MS[index] / 1000);
    capture.current = { index, start: Date.now(), samples: [] }; setCapturing(true);
  }, [loaded,available,step]);
  const selectStep = useCallback((index: number) => {
    if (!capture.current && index >= 0 && index < 7) { setStep(index); setError(null); }
  }, []);
  const restartCalibration = useCallback(() => {
    cancelCapture(); const empty = emptySquatCaptures(); refs.current.captures = empty;
    setCaptures(empty); setStep(0);
  }, [cancelCapture]);
  const complete = captures.every(Boolean);
  const setStandingPosition = useCallback(() => {
    const p = packets.current;
    if (!refs.current.active || !tracker.current || !p.top || !p.bottom
      || Date.now() - Math.min(p.topAt, p.bottomAt) > 750) return;
    tracker.current.setStandingPosition(p.top, p.bottom);
    setReading(tracker.current.update(p.top, p.bottom, Date.now()));
  }, []);
  return useMemo(() => ({ baseline,loaded,step,captures,complete,capturing,countdown,error,reading,available,
    captureStep,selectStep,cancelCapture,restartCalibration,onPacket,interrupt,setStandingPosition }),
  [baseline,loaded,step,captures,complete,capturing,countdown,error,reading,available,captureStep,selectStep,cancelCapture,restartCalibration,onPacket,interrupt,setStandingPosition]);
}
