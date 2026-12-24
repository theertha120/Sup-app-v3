import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs, fakeSupabase, fakeAsyncStorage, opArg, eqs, flush } from './helpers/harness.mjs';
const id='12345678-1234-4234-8234-123456789abc';
const session={id,userId:'user-1',startedAt:Date.parse('2026-12-16T09:00:00+08:00'),savedAt:Date.parse('2026-12-16T09:01:00+08:00'),totalDurationMs:55000,squatCount:3,formCounts:{upright:2,tilted_left:1},completed:false,date:'2026-12-16',dayStart:'2026-12-15T16:00:00.000Z',dayEnd:'2026-12-16T16:00:00.000Z'};
const key='sup_squat_outbox_v1:user-1';
function service(respond,user={id:'user-1'}) {
 const fake=fakeSupabase(respond,{user});
 const mod=loadTs('src/services/posture/squatSyncService.ts',{mocks:{'@/src/lib/supabase':fake.module}});
 return {...mod,...fake};
}
function outbox(storage=fakeAsyncStorage(), save=async()=>{}, daily=async()=>{}, log=async()=>{}) {
 const calls=[];
 const mod=loadTs('src/services/posture/squatOutbox.ts',{mocks:{
  '@react-native-async-storage/async-storage':storage,
  './squatSyncService':{
   saveSquatSession:async s=>{calls.push(['save',structuredClone(s)]);await save(s);},
   rebuildSquatDaily:async s=>{calls.push(['daily',structuredClone(s)]);await daily(s);},
   logSquatWorkout:async s=>{await log(s);},
  },}});
 return {storage,calls,create:()=>mod.createSquatOutbox('user-1'),...mod};
}
test('session upsert uses stable ID, rep counts and only columns in the supplied SQL',async()=>{
 const s=service();await s.saveSquatSession(session);
 const row=opArg(s.queries[0],'upsert');
 assert.equal(s.queries[0].table,'squat_sessions');
 assert.equal(row.id,id);assert.equal(row.user_id,'user-1');assert.equal(row.squat_count,3);
 assert.equal(row.form_counts.upright,2);assert.equal(row.form_counts.tilted_left,1);
 assert.equal(row.form_counts.severe,0);assert.equal(row.total_duration_ms,55000);
 assert.equal(row.is_completed_session,false);assert.equal(row.ended_at,new Date(session.savedAt).toISOString());
 await s.saveSquatSession({...session,completed:true});
 assert.equal(opArg(s.queries[1],'upsert').id,id);assert.equal(opArg(s.queries[1],'upsert').is_completed_session,true);
});
test('account mismatch blocks session writes and database errors are retriable',async()=>{
 const other=service(undefined,{id:'user-2'});await assert.rejects(other.saveSquatSession(session));assert.equal(other.queries.length,0);
 const fail=service(()=>({error:new Error('offline')}));await assert.rejects(fail.saveSquatSession(session),/offline/);
});
test('completed squat sessions create a retry-safe exercise log with an estimated score',async()=>{
 const s=service();
 await s.logSquatWorkout(session);
 await s.logSquatWorkout({...session,completed:true,squatCount:0,formCounts:{}});
 assert.equal(s.queries.length,0);
 await s.logSquatWorkout({...session,completed:true});
 const q=s.queries[0], row=opArg(q,'upsert');
 assert.equal(q.table,'exercise_workouts');assert.equal(row.id,id);assert.equal(row.source,'squat');
 assert.equal(row.performed_on,session.date);assert.equal(row.created_at,new Date(session.savedAt).toISOString());
 assert.equal(row.back_feeling,4);assert.equal(row.exercises[0].name,'Squat');assert.equal(row.exercises[0].values[0],3);
 assert.equal(q.ops.find(o=>o[0]==='upsert')[2].ignoreDuplicates,true);
 const worst=service();await worst.logSquatWorkout({...session,completed:true,formCounts:{tilted_left:3}});
 assert.equal(opArg(worst.queries[0],'upsert').back_feeling,1);
 const best=service();await best.logSquatWorkout({...session,completed:true,formCounts:{upright:3}});
 assert.equal(opArg(best.queries[0],'upsert').back_feeling,5);
 for (const [upright, score] of [[1, 2], [2, 3], [3, 4]]) {
  const partial=service();await partial.logSquatWorkout({...session,completed:true,squatCount:4,formCounts:{upright}});
  assert.equal(opArg(partial.queries[0],'upsert').back_feeling,score);
 }
 const failed=service(()=>({error:new Error('offline')}));
 await assert.rejects(failed.logSquatWorkout({...session,completed:true}),/offline/);
});
test('daily totals are rebuilt from all sessions by start-day bounds, not incremented',async()=>{
 const s=service(q=>q.table==='squat_sessions'?{data:[
  {total_duration_ms:1000,squat_count:1,form_counts:{upright:1}},
  {total_duration_ms:9000,squat_count:9,form_counts:{upright:4,tilted_left:5}},
 ],error:null}:{error:null});
 await s.rebuildSquatDaily(session);await s.rebuildSquatDaily(session);
 const queries=s.queries.filter(q=>q.table==='squat_daily');
 const {updated_at:firstTime,...firstTotals}=opArg(queries[0],'upsert');
 const {updated_at:secondTime,...secondTotals}=opArg(queries[1],'upsert');
 assert.deepEqual(firstTotals,secondTotals);
 const row=opArg(queries[0],'upsert');assert.equal(row.squat_count,10);assert.equal(row.session_count,2);
 assert.equal(row.form_counts.upright,5);assert.equal(row.form_counts.tilted_left,5);assert.equal(row.total_duration_ms,10000);
 const select=s.queries[0];assert.equal(eqs(select).user_id,'user-1');
 assert.deepEqual(select.ops.find(o=>o[0]==='gte'),['gte','started_at',session.dayStart]);
 assert.deepEqual(select.ops.find(o=>o[0]==='lt'),['lt','started_at',session.dayEnd]);
 assert.equal(row.date,'2026-12-16');
});
test('daily rebuild pages beyond the response limit and a failed read never overwrites totals',async()=>{
 const s=service(q=>{
  if(q.table==='squat_daily')return {error:null};
  const offset=opArg(q,'range');return {data:Array.from({length:offset===0?500:1},()=>({squat_count:1,total_duration_ms:1000,form_counts:{upright:1}})),error:null};
 });
 await s.rebuildSquatDaily(session);assert.equal(opArg(s.queries.at(-1),'upsert').squat_count,501);
 const broken=service(()=>({error:new Error('read failed')}));await assert.rejects(broken.rebuildSquatDaily(session));
 assert.ok(!broken.queries.some(q=>q.table==='squat_daily'));
});
test('offline outbox survives relaunch and retries the same ID; recovered sessions end at last snapshot',async()=>{
 const s=outbox(undefined,async()=>{throw new Error('offline');});let box=s.create();
 await box.enqueue(session);await assert.rejects(box.flush(),/offline/);
 const retry=outbox(s.storage);box=retry.create();await box.flush();
 assert.deepEqual(retry.calls.map(c=>c[0]),['save','daily']);
 assert.equal(retry.calls[0][1].id,id);assert.equal(retry.calls[0][1].completed,true);
 assert.equal(retry.calls[0][1].savedAt,session.savedAt);assert.equal(retry.calls[0][1].totalDurationMs,55000);
 assert.deepEqual(JSON.parse(s.storage.store.get(key)).entries,[]);
});
test('daily failure retains the final snapshot until the session and daily writes both succeed',async()=>{
 let failed=true;const s=outbox(undefined,undefined,async()=>{if(failed)throw new Error('daily failed');});const box=s.create();
 await box.enqueue({...session,completed:true});await assert.rejects(box.flush());
 assert.equal(JSON.parse(s.storage.store.get(key)).entries.length,1);
 failed=false;await box.flush();assert.deepEqual(s.calls.map(c=>c[0]),['save','daily','save','daily']);
 assert.deepEqual(JSON.parse(s.storage.store.get(key)).entries,[]);
});
test('a failed exercise log stays in the outbox and is retried before completion',async()=>{
 let fail=true, attempts=0;
 const s=outbox(undefined,undefined,undefined,async()=>{attempts++;if(fail)throw new Error('log failed');});
 const box=s.create();await box.enqueue({...session,completed:true});
 await assert.rejects(box.flush(),/log failed/);
 assert.equal(JSON.parse(s.storage.store.get(key)).entries.length,1);
 fail=false;await box.flush();assert.equal(attempts,2);
 assert.deepEqual(JSON.parse(s.storage.store.get(key)).entries,[]);
});
test('a final snapshot arriving during a network request is written last with no duplicate IDs',async()=>{
 let release;let first=true;
 const s=outbox(undefined,async()=>{if(first){first=false;await new Promise(resolve=>{release=resolve;});}});
 const box=s.create();await box.enqueue(session);const pending=box.flush();await flush();
 await box.enqueue({...session,savedAt:session.savedAt+1000,squatCount:4,formCounts:{upright:3,tilted_left:1},completed:true});
 release();await pending;
 const saves=s.calls.filter(c=>c[0]==='save').map(c=>c[1]);
 assert.equal(saves.length,2);assert.equal(saves[1].completed,true);assert.equal(saves[1].squatCount,4);
 assert.equal(new Set(saves.map(s=>s.id)).size,1);assert.deepEqual(JSON.parse(s.storage.store.get(key)).entries,[]);
});
test('multiple offline sessions and different owners are kept separate',async()=>{
 const s=outbox(undefined,async()=>{throw new Error('offline');});const box=s.create();
 await box.enqueue({...session,completed:true});await box.enqueue({...session,id:'22345678-1234-4234-8234-123456789abc',completed:true});
 await assert.rejects(box.flush());assert.equal(JSON.parse(s.storage.store.get(key)).entries.length,2);
 await assert.rejects(box.enqueue({...session,userId:'user-2'}));
 const retry=outbox(s.storage);await retry.createSquatOutbox('user-2').flush();assert.equal(retry.calls.length,0);
 await retry.create().flush();assert.equal(retry.calls.filter(c=>c[0]==='save').length,2);
});
test('locally acknowledged active sessions are still closed after an app kill',async()=>{
 const s=outbox();const box=s.create();await box.enqueue(session);await box.flush();
 assert.equal(JSON.parse(s.storage.store.get(key)).entries[0].dirty,false);
 const reopened=outbox(s.storage);await reopened.create().flush();assert.equal(reopened.calls[0][1].completed,true);
});
test('only an unfinished session from a previous process reports an interruption',async()=>{
 const s=outbox();let notices=0;
 const box=s.createSquatOutbox('user-1',undefined,()=>notices++);
 await box.enqueue(session);await box.flush();
 assert.equal(notices,0,'saving a live session is not an interruption');
 const reopened=outbox(s.storage);
 await reopened.createSquatOutbox('user-1',undefined,()=>notices++).flush();
 assert.equal(notices,1);
 assert.equal(reopened.calls[0][1].completed,true);
 await outbox(s.storage).createSquatOutbox('user-1',undefined,()=>notices++).flush();
 assert.equal(notices,1,'an already recovered session is not reported twice');
});
test('XP is synced only once a finished session and its day are saved',async()=>{
 const s=outbox();const done=[];
 const box=s.createSquatOutbox('user-1',sess=>done.push([sess.userId,sess.date,s.calls.length]));
 await box.enqueue(session);await box.flush();
 assert.deepEqual(done,[],'a running session’s snapshot earns nothing yet');
 await box.enqueue({...session,completed:true});await box.flush();
 assert.deepEqual(done,[['user-1','2026-12-16',4]],'after the final save and day rebuild');
});
test('a failed local save blocks upload until the durable snapshot can be written',async()=>{
 const storage=fakeAsyncStorage();const original=storage.setItem;let failed=true;
 storage.setItem=storage.default.setItem=async(...args)=>{if(failed)throw new Error('disk full');return original(...args);};
 const s=outbox(storage);const box=s.create();await assert.rejects(box.enqueue(session));
 await assert.rejects(box.flush());assert.equal(s.calls.length,0);
 failed=false;await box.flush();assert.equal(s.calls[0][1].id,id);
});
test('corrupt queue data is left intact and cannot be uploaded',async()=>{
 const storage=fakeAsyncStorage({[key]:'{"version":1,"entries":[{"session":null,"dirty":true}]}'});
 const before=storage.store.get(key);const s=outbox(storage);await assert.rejects(s.create().flush());
 assert.equal(s.calls.length,0);assert.equal(storage.store.get(key),before);
});
