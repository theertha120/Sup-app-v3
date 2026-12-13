import React, { useEffect } from 'react';
import { View } from 'react-native';
import Svg, { Circle, Line, Path } from 'react-native-svg';
import Animated, { useAnimatedProps, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { POSES, type Joints } from '../../components/desk/DeskPostureFigure';
import type { PostureState } from '../../lib/imuParser';
const APath = Animated.createAnimatedComponent(Path), ACircle = Animated.createAnimatedComponent(Circle);
// Illustrative legs; back-mounted s'pots do not measure hip height or knee angles.
function geometry(progress: number, pose: Joints) {
    'worklet';
    const hx = 100 - 27 * progress, hy = 130 + 43 * progress;
    const rotation = progress * 0.32, c = Math.cos(rotation), s = Math.sin(rotation);
    const point = (x: number, y: number) => {
        const dx = (x - 96) * 0.76, dy = (y - 150) * 0.76;
        return { x: hx + dx * c - dy * s, y: hy + dx * s + dy * c };
    };
    const head = point(pose.hx, pose.hy), neck = point(pose.n1x, pose.n1y), shoulder = point(pose.sx, pose.sy);
    const c1 = point(pose.c1x, pose.c1y), c2 = point(pose.c2x, pose.c2y);
    return { head, torso: `M ${neck.x} ${neck.y} L ${shoulder.x} ${shoulder.y} C ${c1.x} ${c1.y} ${c2.x} ${c2.y} ${hx} ${hy}`,
        leg: `M ${hx} ${hy} L ${100 + 30 * progress} ${182 + 8 * progress} L 100 232 L 121 232`,
        arm: `M ${shoulder.x} ${shoulder.y + 5} L ${shoulder.x + 8 + 23 * progress} ${shoulder.y + 35} L ${shoulder.x + 18 + 45 * progress} ${shoulder.y + 42 - 15 * progress}` };
}
export default function SquatFigure({ progress = 0, state = 'upright', color = '#4CAF50', pose: poseOverride, duration = 160, height = 290 }: {
    height?: number;
    pose?: Joints;
    duration?: number;
    progress?: number;
    state?: PostureState;
    color?: string;
}) {
    const reduced = useReducedMotion();
    const targetPose = poseOverride ?? POSES[state];
    const amount = useSharedValue(progress), pose = useSharedValue(targetPose);
    useEffect(() => { amount.value = withTiming(progress, { duration: reduced ? 0 : duration }); }, [progress, reduced, amount, duration]);
    useEffect(() => { pose.value = withTiming(targetPose, { duration: reduced ? 0 : Math.max(350, duration) }); }, [targetPose, reduced, pose, duration]);
    const head = useAnimatedProps(() => { const g = geometry(amount.value, pose.value); return { cx: g.head.x, cy: g.head.y }; });
    const torso = useAnimatedProps(() => ({ d: geometry(amount.value, pose.value).torso }));
    const leg = useAnimatedProps(() => ({ d: geometry(amount.value, pose.value).leg }));
    const arm = useAnimatedProps(() => ({ d: geometry(amount.value, pose.value).arm }));
    return <View accessible accessibilityLabel="Illustration of squat movement, not measured leg position" style={{ height, alignItems: 'center' }}>
    <Svg width={height * 240 / 290} height={height} viewBox="0 0 200 250">
      <Line x1="50" y1="241" x2="150" y2="241" stroke="#DDD4F1" strokeWidth="2"/>
      <APath animatedProps={leg} stroke={color} strokeWidth="10" strokeLinecap="round" strokeLinejoin="round" fill="none"/>
      <APath animatedProps={torso} stroke={color} strokeWidth="12" strokeLinecap="round" fill="none"/>
      <APath animatedProps={arm} stroke={color} strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" fill="none"/>
      <ACircle animatedProps={head} r="17" stroke={color} strokeWidth="4" fill="white"/>
    </Svg>
  </View>;
}
