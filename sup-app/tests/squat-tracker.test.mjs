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
test('calibrated squat reference drives illustration without imposing its depth on counting',()=>{
 const custom={...baseline,formNeutral:{topRoll:-146,bottomRoll:-146,topPitch:0,bottomPitch:0},squatExcursion:60,movementSign:-1};
 const detector=createSquatTracker(custom);let time=0,result;
 const hold=(angle,n=12)=>{for(let i=0;i<n;i++)result=detector.update(imu(-106+angle),imu(-106+angle),time+=100);};
 hold(0);hold(-12);hold(0,20);assert.equal(result.cycles.length,1,'a shallow movement still counts');
 hold(30);hold(0);assert.equal(result.cycles.length,1,'opposite-direction movement is not a calibrated squat');
 hold(-30,30);assert.ok(Math.abs(result.progress-0.5)<0.01);
});
test('comfortable squat back shape becomes the form reference at that position',()=>{
 const detector=createSquatTracker({...baseline,formNeutral:{topRoll:-166,bottomRoll:-146,topPitch:0,bottomPitch:0},squatExcursion:70,movementSign:-1});
 let time=0,result;
 for(let i=0;i<20;i++)result=detector.update(imu(-106),imu(-106),time+=100);
 for(let i=0;i<30;i++)result=detector.update(imu(-166),imu(-146),time+=100);
 assert.equal(result.form,'upright');
});
