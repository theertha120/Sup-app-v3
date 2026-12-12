/**
 * WalkPostureFigure
 *
 * Standing, walking side-profile figure — the walk-mode counterpart of
 * DeskPostureFigure, drawn in the same stroke style. Legs and arms swing in a
 * looping gait cycle, the body bobs slightly, and the ground scrolls past.
 *
 * The trunk shape comes from the desk posture key-frames (POSES), scaled and
 * moved onto standing hips, so `state` drives the same upright / lean / slouch
 * shapes while walking. Changing `state` eases the trunk to the new shape.
 *
 * The gait runs on the UI thread (Reanimated), so it costs no JS re-renders.
 */

import React, { useEffect } from "react";
import { View, StyleSheet } from "react-native";
import Svg, { Circle, Line, Path } from "react-native-svg";
import Animated, {
  cancelAnimation, Easing, useAnimatedProps, useReducedMotion, useSharedValue,
  withRepeat, withTiming,
} from "react-native-reanimated";
import { DeskPostureState } from "./mockDeskPostureData";
import { HEAD_R, JOINT_R, Joints, LIMB_W, NECK_W, POSES, TORSO_W } from "./DeskPostureFigure";

const AnimatedPath   = Animated.createAnimatedComponent(Path);
const AnimatedCircle = Animated.createAnimatedComponent(Circle);
const AnimatedLine   = Animated.createAnimatedComponent(Line);

// ─── Geometry ────────────────────────────────────────────────────────────────
// viewBox 0 0 200 242, figure faces RIGHT (+x). Angles are radians from
// vertical; positive = swung forward.

const HIP_X = 100, HIP_Y = 130;   // standing hip position
const TRUNK_SCALE = 0.82;          // seated trunk is scaled to fit above standing legs
const SEATED_HIP_X = 96, SEATED_HIP_Y = 150;

const THIGH_L = 52, SHIN_L = 50, FOOT_L = 20;
const UPPER_ARM_L = 36, FOREARM_L = 32;
const LEG_SWING  = 0.42;           // ~24° thigh swing each way
const KNEE_FLEX  = 0.8;            // ~45° max knee bend mid-swing
const ARM_SWING  = 0.34;
const BOB        = 2.5;            // vertical bob in px
const GROUND_Y   = 234;
const CYCLE_MS   = 1100;           // one full stride (two steps)

// Ground dashes scroll one stride per cycle so the planted foot looks fixed.
const DASH = 20, GAP = 21;          // pattern period 41
const STRIDE_PX = 164;              // ≈ 4 × (THIGH_L+SHIN_L)·sin(LEG_SWING), a multiple of 41

type Trunk = Pick<Joints, "hx" | "hy" | "n1x" | "n1y" | "n2x" | "n2y" | "sx" | "sy" | "c1x" | "c1y" | "c2x" | "c2y">;
const TRUNK_KEYS: (keyof Trunk)[] = ["hx", "hy", "n1x", "n1y", "n2x", "n2y", "sx", "sy", "c1x", "c1y", "c2x", "c2y"];

/** Moves a seated pose's trunk onto standing hips. */
function standingTrunk(j: Joints): Trunk {
  const out = {} as Trunk;
  for (const k of TRUNK_KEYS) {
    const isX = k.endsWith("x");
    out[k] = isX
      ? HIP_X + (j[k] - SEATED_HIP_X) * TRUNK_SCALE
      : HIP_Y + (j[k] - SEATED_HIP_Y) * TRUNK_SCALE;
  }
  return out;
}

function lerpTrunk(a: Trunk, b: Trunk, t: number): Trunk {
  "worklet";
  return {
    hx: a.hx + (b.hx - a.hx) * t,     hy: a.hy + (b.hy - a.hy) * t,
    n1x: a.n1x + (b.n1x - a.n1x) * t, n1y: a.n1y + (b.n1y - a.n1y) * t,
    n2x: a.n2x + (b.n2x - a.n2x) * t, n2y: a.n2y + (b.n2y - a.n2y) * t,
    sx: a.sx + (b.sx - a.sx) * t,     sy: a.sy + (b.sy - a.sy) * t,
    c1x: a.c1x + (b.c1x - a.c1x) * t, c1y: a.c1y + (b.c1y - a.c1y) * t,
    c2x: a.c2x + (b.c2x - a.c2x) * t, c2y: a.c2y + (b.c2y - a.c2y) * t,
  };
}

/** Vertical body offset: highest when the legs pass under the hips. */
function bobAt(phase: number, amt: number) {
  "worklet";
  return -BOB * amt * Math.cos(phase * 4 * Math.PI);
}

/** Leg joints for one leg; `offset` 0 = near leg, π = far leg. */
function legAt(phase: number, offset: number, amt: number) {
  "worklet";
  const a = phase * 2 * Math.PI + offset;
  const thigh = LEG_SWING * amt * Math.sin(a);
  const shin  = thigh - KNEE_FLEX * amt * Math.max(0, Math.cos(a)); // knee bends while the leg swings forward
  const hy = HIP_Y + bobAt(phase, amt);
  const kx = HIP_X + THIGH_L * Math.sin(thigh), ky = hy + THIGH_L * Math.cos(thigh);
  const ax = kx + SHIN_L * Math.sin(shin),      ay = ky + SHIN_L * Math.cos(shin);
  return { hy, kx, ky, ax, ay };
}

/** Arm joints for one arm; swings opposite to the same-side leg. */
function armAt(phase: number, offset: number, trunk: Trunk, amt: number) {
  "worklet";
  const a = phase * 2 * Math.PI + offset;
  const upper = -ARM_SWING * amt * Math.sin(a);
  const fore  = upper + 0.3 + Math.max(0, upper) * 0.6; // elbow bends more on the forward swing
  const sx = trunk.sx - 3, sy = trunk.sy + 8 + bobAt(phase, amt);
  const ex = sx + UPPER_ARM_L * Math.sin(upper), ey = sy + UPPER_ARM_L * Math.cos(upper);
  const wx = ex + FOREARM_L * Math.sin(fore),    wy = ey + FOREARM_L * Math.cos(fore);
  return { sx, sy, ex, ey, wx, wy };
}

function legPath(phase: number, offset: number, amt: number) {
  "worklet";
  const l = legAt(phase, offset, amt);
  return `M ${HIP_X} ${l.hy} L ${l.kx} ${l.ky} L ${l.ax} ${l.ay} L ${l.ax + FOOT_L} ${l.ay + 2}`;
}

function armPath(phase: number, offset: number, trunk: Trunk, amt: number) {
  "worklet";
  const r = armAt(phase, offset, trunk, amt);
  return `M ${r.sx} ${r.sy} L ${r.ex} ${r.ey} L ${r.wx} ${r.wy}`;
}

// ─── Component ───────────────────────────────────────────────────────────────

interface Props {
  /** Trunk posture shown while walking. */
  state?: DeskPostureState;
  /** Figure tint. */
  color: string;
  /** false = stand still with legs together. */
  walking?: boolean;
  /** Explicit trunk pose (e.g. BACKWARD_LEAN for calibration demos) — overrides `state`. */
  pose?: Joints;
}

export default function WalkPostureFigure({ state = "upright", color, walking = true, pose }: Props) {
  const targetPose = pose ?? POSES[state];
  const reduceMotion = useReducedMotion();
  const animate = walking && !reduceMotion;
  const phase     = useSharedValue(0);
  // 0 = standing still (legs straight & together, no bob), 1 = full stride.
  const stride    = useSharedValue(animate ? 1 : 0);
  const trunkFrom = useSharedValue<Trunk>(standingTrunk(targetPose));
  const trunkTo   = useSharedValue<Trunk>(standingTrunk(targetPose));
  const trunkT    = useSharedValue(1);

  // Gait loop: ease the stride in/out; the phase loop only runs while moving.
  useEffect(() => {
    if (animate) {
      cancelAnimation(phase);
      phase.value = 0;
      phase.value = withRepeat(withTiming(1, { duration: CYCLE_MS, easing: Easing.linear }), -1, false);
      stride.value = withTiming(1, { duration: 400 });
    } else {
      stride.value = withTiming(0, { duration: 400 }, (finished) => {
        if (finished) cancelAnimation(phase);
      });
    }
  }, [animate, phase, stride]);

  useEffect(() => () => { cancelAnimation(phase); cancelAnimation(stride); }, [phase, stride]);

  // Ease the trunk to the new posture
  useEffect(() => {
    const target = standingTrunk(targetPose);
    trunkFrom.value = lerpTrunk(trunkFrom.value, trunkTo.value, trunkT.value);
    trunkTo.value = target;
    trunkT.value = 0;
    trunkT.value = withTiming(1, { duration: 480, easing: Easing.out(Easing.cubic) });
  }, [targetPose, trunkFrom, trunkTo, trunkT]);

  const farLegProps  = useAnimatedProps(() => ({ d: legPath(phase.value, Math.PI, stride.value) }));
  const nearLegProps = useAnimatedProps(() => ({ d: legPath(phase.value, 0, stride.value) }));
  const nearKneeProps = useAnimatedProps(() => {
    const l = legAt(phase.value, 0, stride.value);
    return { cx: l.kx, cy: l.ky };
  });

  const farArmProps = useAnimatedProps(() => ({
    d: armPath(phase.value, Math.PI, lerpTrunk(trunkFrom.value, trunkTo.value, trunkT.value), stride.value),
  }));
  const nearArmProps = useAnimatedProps(() => ({
    d: armPath(phase.value, 0, lerpTrunk(trunkFrom.value, trunkTo.value, trunkT.value), stride.value),
  }));
  const nearElbowProps = useAnimatedProps(() => {
    const r = armAt(phase.value, 0, lerpTrunk(trunkFrom.value, trunkTo.value, trunkT.value), stride.value);
    return { cx: r.ex, cy: r.ey };
  });

  const spineProps = useAnimatedProps(() => {
    const t = lerpTrunk(trunkFrom.value, trunkTo.value, trunkT.value);
    const b = bobAt(phase.value, stride.value);
    return {
      d: `M ${t.sx} ${t.sy + b} C ${t.c1x} ${t.c1y + b}, ${t.c2x} ${t.c2y + b}, ${HIP_X} ${HIP_Y + b}`,
    };
  });
  const neckProps = useAnimatedProps(() => {
    const t = lerpTrunk(trunkFrom.value, trunkTo.value, trunkT.value);
    const b = bobAt(phase.value, stride.value);
    return { d: `M ${t.n1x} ${t.n1y + b} L ${t.n2x} ${t.n2y + b}` };
  });
  const headProps = useAnimatedProps(() => {
    const t = lerpTrunk(trunkFrom.value, trunkTo.value, trunkT.value);
    return { cx: t.hx, cy: t.hy + bobAt(phase.value, stride.value) };
  });
  const eyeProps = useAnimatedProps(() => {
    const t = lerpTrunk(trunkFrom.value, trunkTo.value, trunkT.value);
    return { cx: t.hx + 9, cy: t.hy + 2 + bobAt(phase.value, stride.value) };
  });

  const groundProps = useAnimatedProps(() => ({ strokeDashoffset: phase.value * STRIDE_PX }));

  return (
    <View style={styles.scene}>
      <Svg width={200} height={242} viewBox="0 0 200 242">
        {/* ── Ground ── */}
        <AnimatedLine
          x1={10} y1={GROUND_Y + 4} x2={190} y2={GROUND_Y + 4}
          stroke={color} strokeWidth={4} strokeLinecap="round" strokeDasharray={`${DASH} ${GAP}`}
          opacity={0.3} animatedProps={groundProps}
        />

        {/* ── Far-side limbs, faded for depth ── */}
        <AnimatedPath animatedProps={farArmProps} stroke={color} strokeWidth={LIMB_W} strokeLinecap="round" strokeLinejoin="round" fill="none" opacity={0.4} />
        <AnimatedPath animatedProps={farLegProps} stroke={color} strokeWidth={LIMB_W} strokeLinecap="round" strokeLinejoin="round" fill="none" opacity={0.4} />

        {/* ── Near leg ── */}
        <AnimatedPath animatedProps={nearLegProps} stroke={color} strokeWidth={LIMB_W} strokeLinecap="round" strokeLinejoin="round" fill="none" />
        <AnimatedCircle animatedProps={nearKneeProps} r={JOINT_R} fill={color} />

        {/* ── Torso / spine ── */}
        <AnimatedPath animatedProps={spineProps} stroke={color} strokeWidth={TORSO_W} strokeLinecap="round" fill="none" />

        {/* ── Near arm ── */}
        <AnimatedPath animatedProps={nearArmProps} stroke={color} strokeWidth={LIMB_W} strokeLinecap="round" strokeLinejoin="round" fill="none" />
        <AnimatedCircle animatedProps={nearElbowProps} r={JOINT_R} fill={color} />

        {/* ── Neck + head ── */}
        <AnimatedPath animatedProps={neckProps} stroke={color} strokeWidth={NECK_W} strokeLinecap="round" fill="none" />
        <AnimatedCircle animatedProps={headProps} r={HEAD_R} fill="white" stroke={color} strokeWidth={3.5} />
        <AnimatedCircle animatedProps={eyeProps} r={2.5} fill={color} />
      </Svg>
    </View>
  );
}

// ─── Styles ──────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  scene: {
    width: 260,
    height: 260,
    backgroundColor: "white",
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
});
