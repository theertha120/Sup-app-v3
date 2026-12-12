import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './helpers/harness.mjs';
const { createSquatTracker, angleDelta } = loadTs('src/features/squat/squatTracker.ts');
const baseline = { neutral: { topRoll: -106, bottomRoll: -106, topPitch: 0, bottomPitch: 0 }, sagittalSign: -1, lateralSign: 1 };
const imu = roll => ({ angle: { roll, pitch: 0, yaw: 0 }, accel: {x:0,y:0,z:1}, gyro:{x:0,y:0,z:0} });
function setup() {
 const tracker = createSquatTracker(baseline); let t = 0, result; const phases = new Set();
 const hold = (delta, count=10) => { for(let i=0;i<count;i++) { result=tracker.update(imu(-106+delta),imu(-106+delta),t+=100); phases.add(result.phase); } return result; };
 const cycle = depth => { hold(0); for(let d=0;d>=-depth;d-=2)hold(d,1); hold(-depth); for(let d=-depth;d<=0;d+=2)hold(d,1); return hold(0); };
 return {tracker,hold,cycle,phases};
}
test('counts five complete movement cycles with all phases',()=>{const s=setup();for(let i=0;i<5;i++)s.cycle(46);assert.equal(s.hold(0).cycles.length,5);assert.deepEqual([...s.phases].sort(),['ascending','bottom','descending','standing']);});
test('does not impose a depth requirement',()=>{const s=setup();assert.equal(s.cycle(12).cycles.length,1);});
test('noise and a held position do not count',()=>{const s=setup();s.hold(0);for(let i=0;i<30;i++)s.hold(i%2?2:-2,1);s.hold(-35,30);assert.equal(s.hold(-35).cycles.length,0);});
test('interruption discards a partial cycle but preserves completed cycles',()=>{const s=setup();s.cycle(30);s.hold(-30);s.tracker.interrupt();assert.equal(s.hold(0).cycles.length,1);assert.equal(s.cycle(30).cycles.length,2);});
test('starting bent requires returning to standing before counting',()=>{const s=setup();s.hold(-30);assert.equal(s.hold(0).cycles.length,0);assert.equal(s.cycle(30).cycles.length,1);});
test('angle differences wrap at 180 degrees',()=>{assert.equal(angleDelta(179,-179),-2);assert.equal(angleDelta(-179,179),2);});
