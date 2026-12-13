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
    const hx = 100 - 27 * progress, hy = 145 + 35 * progress;
    const rotation = progress * 0.32, c = Math.cos(rotation), s = Math.sin(rotation);
    const point = (x: number, y: number) => {
        const dx = (x - 96) * 0.76, dy = (y - 150) * 0.76;
        return { x: hx + dx * c - dy * s, y: hy + dx * s + dy * c };
    };
    const head = point(pose.hx, pose.hy), neck = point(pose.n1x, pose.n1y), shoulder = point(pose.sx, pose.sy);
    const c1 = point(pose.c1x, pose.c1y), c2 = point(pose.c2x, pose.c2y);
    return { head, neck: `M ${neck.x} ${neck.y} L ${shoulder.x} ${shoulder.y}`,
        torso: `M ${shoulder.x} ${shoulder.y} C ${c1.x} ${c1.y} ${c2.x} ${c2.y} ${hx} ${hy}`,
        leg: `M ${hx} ${hy} L ${100 + 30 * progress} ${190 + 6 * progress} L 100 231 Q 100 236 105 236 L 121 236`,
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
    const eye = useAnimatedProps(() => { const g = geometry(amount.value, pose.value); return { cx: g.head.x + 9, cy: g.head.y + 2 }; });
    const neck = useAnimatedProps(() => ({ d: geometry(amount.value, pose.value).neck }));
    const torso = useAnimatedProps(() => ({ d: geometry(amount.value, pose.value).torso }));
    const leg = useAnimatedProps(() => ({ d: geometry(amount.value, pose.value).leg }));
    const arm = useAnimatedProps(() => ({ d: geometry(amount.value, pose.value).arm }));
    return <View accessible accessibilityLabel="Illustration of squat movement, not measured leg position" style={{ height, alignItems: 'center' }}>
    <Svg width={height * 240 / 290} height={height} viewBox="0 12 200 250">
      <Line x1="10" y1="241" x2="190" y2="241" stroke={color} strokeWidth="4" strokeLinecap="round" strokeDasharray="20 21" opacity={0.3}/>
      <APath animatedProps={leg} stroke={color} strokeWidth="10" strokeLinecap="round" strokeLinejoin="round" fill="none"/>
      <APath animatedProps={torso} stroke={color} strokeWidth="12" strokeLinecap="round" fill="none"/>
      <APath animatedProps={arm} stroke={color} strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" fill="none"/>
      <APath animatedProps={neck} stroke={color} strokeWidth="5" strokeLinecap="round" fill="none"/>
      <ACircle animatedProps={head} r="20" stroke={color} strokeWidth="4" fill="white"/>
      <ACircle animatedProps={eye} r="2.5" fill={color}/>
    </Svg>
  </View>;
}
