// What the daily transcript run reads (lane W3b, part 3). With TRANSCRIPTS_ENABLED=1 the cron calls it every hour from
// 08:00, and it used to parse every post payload before learning today's run was already claimed. Now the cron asks the
// claim first (one indexed row), and a real run reads the list projection instead of whole payloads. What it buys, in
// what order, under what ceiling and claim is pinned by tests/transcribe-golden.test.mjs; these pin the reads.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){if(url.endsWith('.json')&&url.includes('/config/'))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};return next(url,context);}});
const {seedDb}=await import('./fixtures/post-world.mjs');
const {shiftedWorld}=await import('./fixtures/transcribe-cases.mjs');
const {transcribeOutliers,storedSponsorship,CLAIMED_TODAY}=await import('../lib/transcripts.ts');
const {sponsorSignal}=await import('../lib/sponsored.ts');
const {beatsFromSegments}=await import('../lib/beats.ts');
const {dayKey}=await import('../lib/performance.ts');

const sponsored=post=>sponsorSignal(post.raw).reason??storedSponsorship(post);
const ENV={APIFY_TOKEN:'test-token',APIFY_PAID_FREEZE_UNTIL:'off'};
const noApify=()=>{throw new Error('Unexpected provider request');};

test('on a claimed day the cron reads one daily_jobs row and no post, and asks Apify nothing',async()=>{
 const d=seedDb(shiftedWorld());
 d.sql.prepare("INSERT INTO daily_jobs (id,status,started_at) VALUES (?,'succeeded',?)").run('transcripts:'+dayKey(new Date()),new Date().toISOString());
 const original=globalThis.fetch;globalThis.fetch=noApify;
 try{
  const r=await transcribeOutliers(d.db,ENV,{sponsored,beats:beatsFromSegments,recentDays:7,claimedFirst:true});
  assert.deepEqual(r,{ran:false,attempted:0,transcribed:0,deferred:0,skipped:[],failures:[],error:CLAIMED_TODAY});
  assert.deepEqual(d.counter.statements,['SELECT 1 FROM daily_jobs WHERE id=?']);
  assert.equal(d.counter.bytes,0);
  // The route does not ask the claim first: it still reports what the claimed day deferred and skipped.
  d.counter.statements.length=0;
  const routed=await transcribeOutliers(d.db,ENV,{sponsored,beats:beatsFromSegments,recentDays:7});
  assert.equal(routed.error,CLAIMED_TODAY);
  assert.ok(routed.deferred>0&&routed.skipped.length>0);
 }finally{globalThis.fetch=original;}
});

test('an unclaimed day reads the list projection, not every whole payload',async()=>{
 const posts=shiftedWorld(),d=seedDb(posts);
 const full=posts.reduce((n,p)=>n+JSON.stringify(p).length,0);
 const original=globalThis.fetch;globalThis.fetch=async()=>Response.json({error:{type:'stop-here'}},{status:400});
 try{await transcribeOutliers(d.db,ENV,{sponsored,beats:beatsFromSegments,recentDays:7,claimedFirst:true});}finally{globalThis.fetch=original;}
 assert.ok(!d.counter.statements.includes('SELECT payload FROM posts'),'no whole-payload read of the library');
 assert.ok(d.counter.bytes<full/2,`read ${d.counter.bytes} of ${full} payload bytes`);
});

// That the cron passes claimedFirst, and checks the flag, the hour and the freeze before calling transcribeOutliers, is run (not read) in tests/cron-gating.test.mjs.

