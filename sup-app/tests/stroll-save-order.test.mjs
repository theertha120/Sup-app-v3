import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs, fakeSupabase, opArg, eqs, flush } from './helpers/harness.mjs';
const agg={totalDurationMs:1000,walkingMs:700,standingMs:300,stateTotals:{upright:700},avgInstantScore:100};
function setup(respond){
 const fake=fakeSupabase(respond);
 const mod=loadTs('src/services/posture/strollSyncService.ts',{mocks:{
  '@/src/lib/supabase':fake.module,
  '@/src/lib/sentry':{captureError(){},createThrottledErrorReporter:()=>()=>{}},
 }});
 return {...fake,...mod};
}
test('slow stroll snapshots finish before End and late snapshots cannot reopen completed rows',async()=>{
 let release;let first=true;
 const s=setup(async()=>{if(first){first=false;await new Promise(resolve=>{release=resolve;});}return {error:null};});
 const snapshot=s.snapshotStroll('stroll-1',agg);await flush();
 const end=s.endStroll('stroll-1',{...agg,totalDurationMs:2000});await flush();
 assert.equal(s.queries.length,1,'End waits for the older snapshot');
 release();assert.equal(await snapshot,true);assert.equal(await end,true);
 assert.equal(opArg(s.queries[0],'update').is_completed_session,false);
 assert.equal(opArg(s.queries[1],'update').is_completed_session,true);
 assert.equal(opArg(s.queries[1],'update').total_duration_ms,2000);
 await s.snapshotStroll('stroll-1',agg);
 assert.equal(eqs(s.queries.at(-1)).is_completed_session,false,'late snapshots only match still-running sessions');
});
test('failed stroll saves report failure so daily totals are not rebuilt from an unsuccessful write',async()=>{
 const s=setup(()=>({error:new Error('offline')}));
 assert.equal(await s.snapshotStroll('stroll-1',agg),false);
 assert.equal(await s.endStroll('stroll-1',agg),false);
});
