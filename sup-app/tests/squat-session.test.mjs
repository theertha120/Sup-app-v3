import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeAsyncStorage, flush, imuPacket } from './helpers/harness.mjs';
import { setupImu } from './helpers/imuProvider.mjs';
const capturedAt='2026-12-13T00:00:00Z';
// stand, comfortable squat, forward lean in squat (then the movement). No back / side leans.
const positions=[[0,0,0,0],[-40,-40,0,0],[-60,-40,0,0]];
const FORWARD=2, MOVE=3;
const captures=positions.map(([topRoll,bottomRoll,topPitch,bottomPitch])=>({angles:{topRoll,bottomRoll,topPitch,bottomPitch},capturedAt}));
captures.push({angles:{topRoll:0,bottomRoll:0,topPitch:0,bottomPitch:0},capturedAt,excursion:-40,cycles:1});
const base={neutral:captures[0].angles,formNeutral:captures[1].angles,squatExcursion:40,movementSign:-1,captures,maxForwardDeg:20,sagittalSign:-1,lateralSign:1,capturedAt};
async function setup(calibrated=true){
 const s=setupImu({autoDesk:false,storage:fakeAsyncStorage(calibrated?{sup_squat_baseline_v2:JSON.stringify(base)}:{})});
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
test('ending a signed-in squat session generates a squat coach summary',async()=>{
 const s=await setup();s.ctx().startMode('squat');s.rerender();s.cycle();
 s.ctx().endMode();s.rerender();await flush();s.rerender();
 assert.equal(s.ctx().squat.coachSummary?.status,'ready');
 assert.equal(s.ctx().squat.coachSummary?.message,'squat summary');
 const saved=JSON.parse(s.storage.store.get('sup_squat_last_session_v1:user-1'));
 assert.equal(saved.coachSummary.message,'squat summary');
 assert.equal(saved.cycles.length,1);
 const reopened=setupImu({autoDesk:false,storage:s.storage});await flush();reopened.rerender();
 assert.equal(reopened.ctx().squat.coachSummary?.message,'squat summary');
 assert.equal(reopened.ctx().squat.reading.cycles.length,1);
});
test('disconnect and stale packets cannot complete an interrupted cycle',async()=>{
 const s=await setup();s.ctx().startMode('squat');s.rerender();s.stream(600);s.stream(1000,-40);
 s.dropped('bottom');s.rerender();s.clock.advance(2000);s.rerender();assert.equal(s.ctx().squat.available,false);
 s.connected('bottom');s.rerender();s.stream(1000);assert.equal(s.ctx().squat.reading.cycles.length,0);
 s.cycle();assert.equal(s.ctx().squat.reading.cycles.length,1);
});
async function captureHolds(s) {
 for(const [index,args] of positions.entries()) {
  s.stream(400,...args);s.ctx().squat.captureStep(index);s.rerender();s.stream(3300,...args);
 }
}
async function captureMovement(s) {
 s.stream(600);s.ctx().squat.captureStep(MOVE);s.rerender();s.cycle();s.stream(6500);await flush();s.rerender();
}
test('requires actual squat holds and a complete down-up capture before saving',async()=>{
 const s=await setup(false);s.ctx().startMode('squat');s.rerender();assert.equal(s.ctx().activeMode,null);
 await captureHolds(s);assert.equal(s.ctx().squat.baseline,null);assert.equal(s.ctx().squat.captures.filter(Boolean).length,3);
 await captureMovement(s);assert.ok(s.ctx().squat.baseline);assert.equal(s.ctx().squat.baseline.sagittalSign,-1);
 assert.equal(s.ctx().squat.baseline.movementSign,-1);assert.equal(s.ctx().squat.captures.length,4);
 assert.equal(s.ctx().squat.baseline.lateralSign,1,'no side lean: the default side-to-side orientation');
 assert.equal('maxRightDeg' in s.ctx().squat.baseline,false);assert.equal('maxBackwardDeg' in s.ctx().squat.baseline,false);
 assert.equal(s.ctx().clinicalBaseline,null);assert.equal(s.ctx().walkBaseline,null);
 assert.equal(JSON.parse(s.storage.store.get('sup_squat_baseline_v2')).captures.length,4);
 s.ctx().startMode('squat');s.rerender();assert.equal(s.ctx().activeMode,'squat');
});
test('a forward lean the other way round flips the front-to-back orientation',async()=>{
 const s=await setup(false);
 for(const [index,args] of [[0,0,0,0],[-40,-40,0,0],[-20,-40,0,0]].entries()) {
  s.stream(400,...args);s.ctx().squat.captureStep(index);s.rerender();s.stream(3300,...args);
 }
 await captureMovement(s);assert.equal(s.ctx().squat.baseline.sagittalSign,1);
});
test('review selection preserves saved angles and dates, cancel leaves previous calibration intact',async()=>{
 const s=await setup();s.ctx().squat.selectStep(FORWARD);s.rerender();
 assert.equal(s.ctx().squat.step,FORWARD);assert.equal(s.ctx().squat.captures[FORWARD].capturedAt,capturedAt);
 s.ctx().squat.captureStep(FORWARD);s.rerender();s.stream(400,-60,-40);s.ctx().squat.cancelCapture();s.rerender();s.stream(3500);
 assert.equal(s.ctx().squat.captures[FORWARD].capturedAt,capturedAt);assert.equal(s.ctx().squat.baseline.capturedAt,capturedAt);
});
test('recapturing squat zero invalidates dependent steps without replacing last complete baseline',async()=>{
 const s=await setup();s.stream(500,-35);s.ctx().squat.captureStep(1);s.rerender();s.stream(3300,-35);
 assert.equal(s.ctx().squat.captures.filter(Boolean).length,2);assert.equal(s.ctx().squat.complete,false);
 assert.equal(s.ctx().squat.baseline.capturedAt,capturedAt);
});
test('standing still cannot pass the movement step; missing prerequisites cannot start capture',async()=>{
 const s=await setup(false);s.ctx().squat.captureStep(FORWARD);s.rerender();assert.equal(s.ctx().squat.capturing,false);assert.match(s.ctx().squat.error,/standing reference/);
 await captureHolds(s);s.stream(500);s.ctx().squat.captureStep(MOVE);s.rerender();s.stream(12500);
 assert.equal(s.ctx().squat.baseline,null);assert.equal(s.ctx().squat.captures[MOVE],null);assert.match(s.ctx().squat.error,/down-and-up/);
});
test('old standing-only calibration is not accepted as squat calibration',async()=>{
 const s=setupImu({autoDesk:false,storage:fakeAsyncStorage({sup_squat_baseline_v1:JSON.stringify(base)})});
 await flush();s.rerender();assert.equal(s.ctx().squat.baseline,null);
});
const back={angles:{topRoll:-30,bottomRoll:-40,topPitch:0,bottomPitch:0},capturedAt};
const right={angles:{topRoll:-40,bottomRoll:-40,topPitch:12,bottomPitch:0},capturedAt};
const left={angles:{topRoll:-40,bottomRoll:-40,topPitch:-12,bottomPitch:0},capturedAt};
for (const [name,old] of [
 ['7-step (back, right and left leans)',{...base,maxBackwardDeg:10,maxRightDeg:12,maxLeftDeg:12,lateralSign:-1,captures:[captures[0],captures[1],captures[2],back,right,left,captures[3]]}],
 ['5-step (right lean)',{...base,maxRightDeg:12,lateralSign:-1,captures:[captures[0],captures[1],captures[2],right,captures[3]]}],
]) {
 test(`a calibration saved by the old ${name} flow still loads, minus the extra leans`,async()=>{
  const s=setupImu({autoDesk:false,storage:fakeAsyncStorage({sup_squat_baseline_v2:JSON.stringify(old)})});
  await flush();s.rerender();
  const b=s.ctx().squat.baseline;
  assert.ok(b,'old calibration accepted');assert.equal(s.ctx().squat.error,null);
  assert.deepEqual(b.captures,captures);
  for(const k of ['maxBackwardDeg','maxRightDeg','maxLeftDeg'])assert.equal(k in b,false,k);
  assert.equal(b.lateralSign,-1,'the side-to-side orientation it detected is kept');
  assert.equal(s.ctx().squat.complete,true);
 });
}
test('movement calibration accepts a slightly different upright angle',async()=>{
 const s=await setup();s.ctx().squat.captureStep(MOVE);s.rerender();s.stream(600);
 for(let d=0;d>=-30;d-=2)s.stream(100,d);
 s.stream(500,-30);
 for(let d=-30;d<=-4;d+=2)s.stream(100,d);
 s.stream(8500,-4);await flush();s.rerender();
 assert.equal(s.ctx().squat.error,null);
 assert.notEqual(s.ctx().squat.captures[MOVE].capturedAt,capturedAt);
 assert.ok(s.ctx().squat.captures[MOVE].cycles>=1);
});
test('movement calibration keeps a completed cycle even if another starts before time runs out',async()=>{
 const s=await setup();s.ctx().squat.captureStep(MOVE);s.rerender();s.cycle();
 s.stream(7000,-20);await flush();s.rerender();
 assert.equal(s.ctx().squat.error,null);
 assert.notEqual(s.ctx().squat.captures[MOVE].capturedAt,capturedAt);
});
test('movement calibration still rejects lowering without returning upright',async()=>{
 const s=await setup();s.ctx().squat.captureStep(MOVE);s.rerender();s.stream(600);s.stream(12000,-30);
 assert.equal(s.ctx().squat.captures[MOVE].capturedAt,capturedAt);
 assert.match(s.ctx().squat.error,/down-and-up/);
});
test('form capture still rejects unstable readings',async()=>{
 const s=await setup();s.ctx().squat.captureStep(FORWARD);s.rerender();
 for(let i=0;i<33;i++)s.stream(100,i%2 ? 10 : -10,0);
 assert.equal(s.ctx().squat.captures[FORWARD].capturedAt,capturedAt);
 assert.match(s.ctx().squat.error,/hold the position still/);
});
test('the forward lean keeps the comfortable squat check',async()=>{
 const s=await setup();s.ctx().squat.captureStep(FORWARD);s.rerender();s.stream(3300);
 assert.equal(s.ctx().squat.captures[FORWARD].capturedAt,capturedAt);
 assert.match(s.ctx().squat.error,/return to your comfortable squat/);
});
test('session counts figure down-and-up movements despite a shifted standing pose, without setup',async()=>{
 const s=await setup();s.ctx().startMode('squat');s.rerender();s.stream(400,-15);
 assert.equal(s.ctx().squat.reading.ready,true);
 assert.equal(s.ctx().squat.setStandingPosition,undefined);
 for(let rep=1;rep<=3;rep++) {
  for(let d=-15;d>=-55;d-=2)s.stream(100,d);
  s.stream(300,-55);
  for(let d=-55;d<=-15;d+=2)s.stream(100,d);
  s.stream(500,-15);
  assert.equal(s.ctx().squat.reading.cycles.length,rep);
 }
 assert.equal(s.ctx().squat.baseline.neutral.topRoll,0);
 assert.equal(JSON.parse(s.storage.store.get('sup_squat_baseline_v2')).neutral.topRoll,0);
});
const sessionKey='sup_squat_last_session_v1:user-1';
test('completed reps survive reopening even without ending the session, while partial reps do not',async()=>{
 const s=await setup();s.ctx().startMode('squat');s.rerender();s.cycle();s.cycle();
 s.stream(1000,-30);await flush();s.rerender();
 const saved=JSON.parse(s.storage.store.get(sessionKey));
 assert.equal(saved.cycles.length,2);
 const reopened=setupImu({autoDesk:false,storage:s.storage});await flush();reopened.rerender();
 assert.equal(reopened.ctx().activeMode,null);
 assert.deepEqual(reopened.ctx().squat.reading.cycles,saved.cycles);
 assert.equal(reopened.ctx().squat.reading.progress,0);
});
test('a new session replaces the saved count after its first rep, not on every sensor packet',async()=>{
 const s=await setup();let writes=0;
 const original=s.storage.default.setItem;
 s.storage.setItem=s.storage.default.setItem=async(key,value)=>{if(key===sessionKey)writes++;return original(key,value);};
 s.ctx().startMode('squat');s.rerender();s.cycle();s.cycle();await flush();
 assert.equal(writes,2);
 s.ctx().endMode();s.rerender();s.ctx().startMode('squat');s.rerender();s.stream(1000);await flush();
 assert.equal(JSON.parse(s.storage.store.get(sessionKey)).cycles.length,2);
 s.cycle();await flush();
 assert.equal(JSON.parse(s.storage.store.get(sessionKey)).cycles.length,1);
});
test('invalid saved summaries are ignored and another account cannot load them',async()=>{
 const saved={version:1,cycles:[{number:1,durationMs:1000,form:'upright'}]};
 const storage=fakeAsyncStorage({[sessionKey]:JSON.stringify(saved)});
 const other=setupImu({autoDesk:false,userId:'user-2',storage});await flush();other.rerender();
 assert.equal(other.ctx().squat.reading,null);
 storage.store.set(sessionKey,JSON.stringify({version:1,cycles:[{number:1,durationMs:1000,form:'unknown'}]}));
 const invalid=setupImu({autoDesk:false,storage});await flush();invalid.rerender();
 assert.equal(invalid.ctx().squat.reading,null);
});
test('a slow summary load cannot overwrite a newly started session',async()=>{
 const storage=fakeAsyncStorage({sup_squat_baseline_v2:JSON.stringify(base)});
 const original=storage.default.getItem;let resolveSaved;
 storage.getItem=storage.default.getItem=key=>key===sessionKey?new Promise(resolve=>{resolveSaved=resolve;}):original(key);
 const s=setupImu({autoDesk:false,storage});await flush();s.rerender();
 s.connected('top');s.connected('bottom');s.rerender();s.stream(500);
 s.ctx().startMode('squat');s.rerender();s.stream(500);
 resolveSaved(JSON.stringify({version:1,cycles:[{number:1,durationMs:1000,form:'upright'}]}));
 await flush();s.rerender();assert.equal(s.ctx().squat.reading.cycles.length,0);
});
test('cloud session starts, snapshots and finalizes one ID then rebuilds its day',async()=>{
 const s=await setup();s.ctx().startMode('squat');s.rerender();await flush();
 assert.equal(s.calls.squatSave.length,1);
 const started=s.calls.squatSave[0];assert.equal(started.userId,'user-1');assert.equal(started.squatCount,0);assert.equal(started.completed,false);
 s.cycle();await flush();s.rerender();
 assert.equal(s.calls.squatSave.at(-1).squatCount,1);
 s.stream(22000);await flush();
 assert.ok(s.calls.squatSave.at(-1).totalDurationMs>=20000);
 s.ctx().endMode();s.rerender();await flush();
 const ended=s.calls.squatSave.at(-1);assert.ok(ended.totalDurationMs>=27000);assert.equal(ended.completed,true);assert.equal(ended.id,started.id);
 assert.equal(Object.values(ended.formCounts).reduce((a,b)=>a+b,0),1);
 assert.equal(s.calls.squatRebuild.at(-1).id,started.id);
 assert.equal(s.calls.squatRebuild.at(-1).completed,true);
 assert.equal(s.calls.start.length,0);assert.equal(s.calls.strollStart.length,0);
});
test('background packets count reps and time; a real disconnect gap remains excluded',async()=>{
 const s=await setup();s.ctx().startMode('squat');s.rerender();s.cycle();await flush();
 s.background();s.cycle();s.stream(22000);await flush();
 const inBackground=s.calls.squatSave.at(-1);
 assert.equal(inBackground.squatCount,2);assert.ok(inBackground.totalDurationMs>=25000);
 assert.equal(s.ctx().squat.reading.cycles.length,1,'screen state stays quiet while backgrounded');
 s.active();s.rerender();assert.equal(s.ctx().squat.reading.cycles.length,2);
 s.dropped('bottom');s.rerender();await flush();const disconnected=s.calls.squatSave.at(-1).totalDurationMs;
 s.clock.advance(30000);s.connected('bottom');s.rerender();s.stream(1000);
 s.ctx().endMode();s.rerender();await flush();
 const end=s.calls.squatSave.at(-1);assert.equal(end.squatCount,2);
 assert.ok(end.totalDurationMs-disconnected<=1000);
});
test('a rep can cross the background boundary and appears in the replay and live status',async()=>{
 const s=await setup();const statuses=[];s.ctx().registerLiveStatus(value=>statuses.push(value));
 s.ctx().startMode('squat');s.rerender();s.stream(600);
 for(let d=0;d>=-40;d-=2)s.stream(100,d);
 s.background();s.stream(600,-40);
 for(let d=-40;d<=0;d+=2)s.stream(100,d);
 s.stream(800);await flush();
 assert.equal(statuses.filter(x=>x.mode==='squat').at(-1).squatReps,1);
 s.active();s.rerender();assert.equal(s.ctx().squat.reading.cycles.length,1);
 s.ctx().endMode();s.rerender();await flush();s.rerender();
 const samples=s.ctx().squat.replay.samples;
 assert.equal(samples.at(-1).reps,1);assert.ok(!samples.some(sample=>sample.gap));
});
test('a missing packet gap while backgrounded cannot complete an interrupted rep',async()=>{
 const s=await setup();s.ctx().startMode('squat');s.rerender();s.stream(600);s.stream(1000,-40);
 s.background();s.clock.advance(3000);s.stream(1000,0);s.active();s.rerender();
 assert.equal(s.ctx().squat.reading.cycles.length,0);
 s.cycle();assert.equal(s.ctx().squat.reading.cycles.length,1);
});
test('switching modes finalizes squat and a later start gets a fresh session ID',async()=>{
 const s=await setup();s.ctx().startMode('squat');s.rerender();s.cycle();await flush();
 const id=s.calls.squatSave.at(-1).id;
 s.ctx().startMode('walk');s.rerender();await flush();
 assert.equal(s.calls.squatSave.at(-1).completed,true);
 s.ctx().startMode('squat');s.rerender();await flush();
 assert.notEqual(s.calls.squatSave.at(-1).id,id);assert.equal(s.calls.squatSave.at(-1).squatCount,0);
});
test('guest sessions stay local and do not enter the cloud outbox',async()=>{
 const s=setupImu({autoDesk:false,userId:null,storage:fakeAsyncStorage({sup_squat_baseline_v2:JSON.stringify(base)})});
 await flush();s.rerender();s.connected('top');s.connected('bottom');s.rerender();s.stream(500);
 s.ctx().startMode('squat');s.rerender();s.stream(22000);s.ctx().endMode();s.rerender();await flush();
 assert.equal(s.calls.squatSave.length,0);assert.ok(![...s.storage.store.keys()].some(key=>key.startsWith('sup_squat_outbox')));
});
test('BLE disconnect saves squat immediately and offers reconnect or end with completed counts intact',async()=>{
 const s=await setup();s.ctx().startMode('squat');s.rerender();s.cycle();await flush();
 const id=s.calls.squatSave.at(-1).id;
 s.stream(1000);s.dropped('top');await flush();
 assert.equal(s.calls.squatSave.at(-1).id,id);
 assert.equal(s.calls.squatSave.at(-1).squatCount,1);
 s.onUnexpected('top',{id:'top-id'});s.rerender();
 assert.deepEqual(s.alert().buttons.map(b=>b.text),["end s'quat","reconnect s'pot"]);
 s.alert().buttons[0].onPress();s.rerender();await flush();
 assert.equal(s.ctx().activeMode,null);
 assert.equal(s.calls.squatSave.at(-1).completed,true);
 assert.equal(s.calls.squatSave.at(-1).squatCount,1);
 assert.equal(s.ctx().squat.reading.cycles.length,1);
});
test('squat reconnect choice keeps the same session and excludes the disconnected gap',async()=>{
 const s=await setup();s.ctx().startMode('squat');s.rerender();s.cycle();await flush();
 const id=s.calls.squatSave.at(-1).id;
 s.dropped('bottom');s.onUnexpected('bottom',{id:'bottom-id'});s.rerender();
 s.alert().buttons[1].onPress();assert.equal(s.ctx().activeMode,'squat');
 s.clock.advance(30000);s.connected('bottom');s.rerender();s.cycle();await flush();
 assert.equal(s.calls.squatSave.at(-1).id,id);assert.equal(s.calls.squatSave.at(-1).squatCount,2);
 assert.ok(s.calls.squatSave.at(-1).totalDurationMs<15000);
});

test('squat replay records movement and gaps, then restores the latest trace after reopening',async()=>{
 const s=await setup();s.ctx().startMode('squat');s.rerender();s.cycle();
 s.dropped('bottom');s.rerender();s.clock.advance(2000);s.connected('bottom');s.rerender();s.cycle();
 s.ctx().endMode();s.rerender();await flush();s.rerender();
 const replay=s.ctx().squat.replay;
 assert.ok(replay.samples.length>2);
 assert.ok(replay.samples.some(sample=>sample.progress>0.3));
 assert.ok(replay.samples.some(sample=>sample.gap));
 assert.equal(replay.samples.at(-1).reps,2);
 const reopened=setupImu({autoDesk:false,storage:s.storage});await flush();reopened.rerender();
 assert.equal(reopened.ctx().squat.replay.samples.at(-1).reps,2);
});
