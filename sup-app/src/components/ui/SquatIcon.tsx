import React from 'react';
import Svg, { Circle, Path } from 'react-native-svg';

/** Side-view squat silhouette, drawn to stay legible at tab size. */
export default function SquatIcon({ size = 16, color }: { size?: number; color: string }) {
  return <Svg width={size} height={size} viewBox="0 0 24 24" accessible={false}>
    <Circle cx="12" cy="4" r="2.6" stroke={color} strokeWidth="1.6" fill="none"/>
    <Path
      d="M 9.5 7.5 Q 8.5 7.5 7.5 9 L 3.8 14.5 Q 2.5 17 5.5 17 L 10.5 17 L 7.5 21 Q 7 22 8.5 22 L 13 22 Q 13 20.5 10.5 20.5 L 14 16.5 Q 15 14.5 12.5 14 L 8.5 13.5 L 11 10.5 L 14 11.5 L 20 11.5 Q 22 11.5 22 10 Q 22 8.5 20 8.5 L 14 8.5 L 10.5 7.5 Z"
      stroke={color} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" fill="none"
    />
  </Svg>;
}
