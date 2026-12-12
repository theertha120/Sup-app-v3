import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeAsyncStorage, flush, imuPacket } from './helpers/harness.mjs';
import { setupImu } from './helpers/imuProvider.mjs';
const base={neutral:{topRoll:0,bottomRoll:0,topPitch:0,bottomPitch:0},maxForwardDeg:20,maxBackwardDeg:10,maxRightDeg:12,maxLeftDeg:12,sagittalSign:-1,lateralSign:1,capturedAt:'2026-12-13T00:00:00Z'};
async function setup(calibrated=true){
 const s=setupImu({autoDesk:false,storage:fakeAsyncStorage(calibrated?{sup_squat_baseline_v1:JSON.stringify(base)}:{})});
 await flush();s.rerender();s.connected('top');s.connected('bottom');s.rerender();
 const stream=(ms,topRoll=0,bottomRoll=topRoll,topPitch=0,bottomPitch=0)=>{
  for(let t=0;t<ms;t+=100){s.onData('top',imuPacket({roll:topRoll,pitch:topPitch}));s.onData('bottom',imuPacket({roll:bottomRoll,pitch:bottomPitch}));s.clock.advance(100);s.rerender();}
 };
 stream(500);
 const cycle=()=>{stream(600);for(let d=0;d>=-40;d-=2)stream(100,d);stream(600,-40);for(let d=-40;d<=0;d+=2)stream(100,d);stream(800);};
 return {...s,stream,cycle};
}
test('squat cycles run separately from desk and stroll, end preserves summary',async()=>{
 const s=await setup();s.ctx().startMode('squat');s.rerender();s.cycle();
 assert.equal(s.ctx().squat.reading.cycles.length,1);assert.equal(s.calls.start.length,0);assert.equal(s.calls.strollStart.length,0);
 s.ctx().endMode();s.rerender();s.cycle();assert.equal(s.ctx().activeMode,null);assert.equal(s.ctx().squat.reading.cycles.length,1);
 s.ctx().startMode('squat');s.rerender();s.rerender();assert.equal(s.ctx().squat.reading,null);
});
test('disconnect and stale packets cannot complete an interrupted cycle',async()=>{
 const s=await setup();s.ctx().startMode('squat');s.rerender();s.stream(600);s.stream(1000,-40);
 s.dropped('bottom');s.rerender();s.clock.advance(2000);s.rerender();assert.equal(s.ctx().squat.available,false);
 s.connected('bottom');s.rerender();s.stream(1000);assert.equal(s.ctx().squat.reading.cycles.length,0);
 s.cycle();assert.equal(s.ctx().squat.reading.cycles.length,1);
});
test('requires calibration before starting, captures five independent standing positions',async()=>{
 const s=await setup(false);s.ctx().startMode('squat');s.rerender();assert.equal(s.ctx().activeMode,null);
 for(const args of [[0,0,0,0],[-20,0,0,0],[10,0,0,0],[0,0,12,0],[0,0,-12,0]]){
  s.stream(400,...args);s.ctx().squat.captureStep();s.rerender();s.stream(2800,...args);
 }
 await flush();s.rerender();assert.ok(s.ctx().squat.baseline);assert.equal(s.ctx().squat.baseline.sagittalSign,-1);
 assert.equal(s.ctx().clinicalBaseline,null);assert.equal(s.ctx().walkBaseline,null);
 s.ctx().startMode('squat');s.rerender();assert.equal(s.ctx().activeMode,'squat');
});
