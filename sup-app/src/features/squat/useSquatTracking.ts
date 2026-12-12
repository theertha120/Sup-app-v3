import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ClinicalBaseline, ParsedIMU } from '../../lib/imuParser';
import { angleDelta, createSquatTracker, type SquatReading } from './squatTracker';
const STORAGE_KEY = 'sup_squat_baseline_v1';
export const SQUAT_STEPS = ['stand tall and still', 'lean forward', 'lean backward', 'lean right', 'lean left'] as const;
type Pair = {
    top: ParsedIMU;
    bottom: ParsedIMU;
};
export function useSquatTracking(active: boolean) {
    const [baseline, setBaseline] = useState<ClinicalBaseline | null>(null);
    const [loaded, setLoaded] = useState(false);
    const [step, setStep] = useState(0);
    const [capturing, setCapturing] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [reading, setReading] = useState<SquatReading | null>(null);
    const [available, setAvailable] = useState(false);
    const tracker = useRef<ReturnType<typeof createSquatTracker> | null>(null);
    const refs = useRef({ active, baseline, step });
    refs.current = { active, baseline, step };
    const packets = useRef<{
        top: ParsedIMU | null;
        bottom: ParsedIMU | null;
        topAt: number;
        bottomAt: number;
    }>({ top: null, bottom: null, topAt: 0, bottomAt: 0 });
    const capture = useRef<{
        start: number;
        samples: Pair[];
    } | null>(null);
    const draft = useRef<ClinicalBaseline | null>(null);
    const lastEval = useRef(0);
    const alive = useRef(true);
    useEffect(() => {
        alive.current = true;
        AsyncStorage.getItem(STORAGE_KEY).then(raw => {
            if (!alive.current || !raw)
                return;
            const b = JSON.parse(raw);
            if ([b.neutral?.topRoll, b.neutral?.bottomRoll, b.neutral?.topPitch, b.neutral?.bottomPitch, b.maxForwardDeg, b.maxBackwardDeg, b.maxRightDeg, b.maxLeftDeg].every(Number.isFinite)
                && [1, -1].includes(b.sagittalSign) && [1, -1].includes(b.lateralSign))
                setBaseline(b);
        }).catch(() => { if (alive.current)
            setError('Could not load calibration. Please calibrate again.'); }).finally(() => { if (alive.current)
            setLoaded(true); });
        return () => { alive.current = false; };
    }, []);
    useEffect(() => {
        tracker.current?.interrupt();
        if (active) { capture.current = null; draft.current = null; setCapturing(false); setStep(0); }
        if (active && baseline) {
            tracker.current = createSquatTracker(baseline);
            setReading(null);
        }
    }, [active, baseline]);
    const interrupt = useCallback(() => {
        packets.current = { top: null, bottom: null, topAt: 0, bottomAt: 0 };
        tracker.current?.interrupt();
        setAvailable(false);
        if (capture.current) {
            capture.current = null;
            setCapturing(false);
            setError('Readings interrupted. Hold the position and retry.');
        }
    }, []);
    useEffect(() => {
        const timer = setInterval(() => {
            const p = packets.current;
            if (p.top && p.bottom && Date.now() - Math.min(p.topAt, p.bottomAt) > 1000)
                interrupt();
        }, 500);
        return () => clearInterval(timer);
    }, [interrupt]);
    const onPacket = useCallback((slot: 'top' | 'bottom', data: ParsedIMU, foreground: boolean) => {
        if (!foreground) {
            interrupt();
            return;
        }
        const now = Date.now(), p = packets.current;
        p[slot] = data;
        p[slot === 'top' ? 'topAt' : 'bottomAt'] = now;
        if (!p.top || !p.bottom || now - Math.min(p.topAt, p.bottomAt) > 750 || now - lastEval.current < 80)
            return;
        lastEval.current = now;
        setAvailable(true);
        const top = p.top, bottom = p.bottom;
        const c = capture.current;
        if (c) {
            c.samples.push({ top, bottom });
            if (now - c.start < 2500)
                return;
            capture.current = null;
            setCapturing(false);
            if (c.samples.length < 15) {
                setError('Not enough readings. Please retry.');
                return;
            }
            const mean = (slot: 'top' | 'bottom', axis: 'roll' | 'pitch') => {
                const first = c.samples[0][slot].angle[axis];
                return first + c.samples.reduce((sum, s) => sum + angleDelta(s[slot].angle[axis], first), 0) / c.samples.length;
            };
            const stable = (slot: 'top' | 'bottom', axis: 'roll' | 'pitch') => {
                const m = mean(slot, axis);
                return Math.sqrt(c.samples.reduce((sum, s) => sum + angleDelta(s[slot].angle[axis], m) ** 2, 0) / c.samples.length) < 3;
            };
            if (!(['top', 'bottom'] as const).every(s => (['roll', 'pitch'] as const).every(a => stable(s, a)))) {
                setError('Keep this position still for the capture, then retry.');
                return;
            }
            const index = refs.current.step;
            if (index === 0)
                draft.current = { neutral: { topRoll: mean('top', 'roll'), bottomRoll: mean('bottom', 'roll'), topPitch: mean('top', 'pitch'), bottomPitch: mean('bottom', 'pitch') }, maxForwardDeg: 0, maxBackwardDeg: 0, maxRightDeg: 0, maxLeftDeg: 0, sagittalSign: -1, lateralSign: 1, capturedAt: new Date().toISOString() };
            else if (draft.current) {
                const b = draft.current;
                const sagittal = angleDelta(mean('top', 'roll'), b.neutral.topRoll) - angleDelta(mean('bottom', 'roll'), b.neutral.bottomRoll);
                const lateral = angleDelta(mean('top', 'pitch'), b.neutral.topPitch) - angleDelta(mean('bottom', 'pitch'), b.neutral.bottomPitch);
                if ((index === 1 && Math.abs(sagittal) < 3) || (index === 3 && Math.abs(lateral) < 3)) {
                    setError('That lean was too small to establish orientation. Adjust and retry.');
                    return;
                }
                if (index === 1) {
                    b.maxForwardDeg = Math.abs(sagittal);
                    b.sagittalSign = sagittal < 0 ? -1 : 1;
                }
                if (index === 2)
                    b.maxBackwardDeg = Math.abs(sagittal);
                if (index === 3) {
                    b.maxRightDeg = Math.abs(lateral);
                    b.lateralSign = lateral < 0 ? -1 : 1;
                }
                if (index === 4)
                    b.maxLeftDeg = Math.abs(lateral);
            }
            setError(null);
            if (index === 4 && draft.current) {
                const b = { ...draft.current };
                setBaseline(b);
                setStep(0);
                draft.current = null;
                AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(b)).catch(() => { if (alive.current)
                    setError('Calibration works for now, but could not be saved.'); });
            }
            else
                setStep(index + 1);
            return;
        }
        if (refs.current.active && tracker.current)
            setReading(tracker.current.update(top, bottom, now));
    }, [interrupt]);
    const captureStep = useCallback(() => {
        if (!loaded || !available || refs.current.active || capture.current)
            return;
        setError(null);
        capture.current = { start: Date.now(), samples: [] };
        setCapturing(true);
    }, [loaded, available]);
    const restartCalibration = useCallback(() => { capture.current = null; draft.current = null; setStep(0); setCapturing(false); setError(null); }, []);
    return useMemo(() => ({ baseline, loaded, step, capturing, error, reading, available, captureStep, restartCalibration, onPacket, interrupt }), [baseline, loaded, step, capturing, error, reading, available, captureStep, restartCalibration, onPacket, interrupt]);
}
