// The Apify spend guard: lib/apify-budget.ts.
//
// This module is the one gate every paid actor start must clear, so these tests are about the
// three ways it can go wrong expensively: a cycle boundary computed one day off, a freeze that
// does not actually stop a call, and a per-run or per-cycle ceiling that lets a request through
// it should refuse. The last section proves the wiring, not just the math: with the freeze active,
// the three functions in lib/transcripts.ts that start actors must never call fetch at all.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){if(url.endsWith('/config/sources.json'))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};return next(url,context);}});

const {billingCycle,DEFAULT_FREEZE_UNTIL,freezeUntilOf,isPaidFrozen,cycleBudgetUsd,runMaxUsd,reservePaidRun,cycleSpend}=await import('../lib/apify-budget.ts');
const {ingest}=await import('../lib/ingest.ts');
const {examples}=await import('../lib/model.ts');
const {transcribeOne,transcribeBacklog,transcribeOutliers,storedSponsorship}=await import('../lib/transcripts.ts');
const {beatsFromSegments}=await import('../lib/beats.ts');
const {sponsorSignal}=await import('../lib/sponsored.ts');

function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 const db={prepare(query){return {bind(...values){return statement(query,values);},...statement(query,[])};},async batch(statements){sql.exec('BEGIN');try{const results=statements.map(s=>s.run());sql.exec('COMMIT');return results;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 function statement(query,values){return {async all(){return {results:sql.prepare(query).all(...values)};},async first(){return sql.prepare(query).get(...values)??null;},run(){const result=sql.prepare(query).run(...values);return {meta:{changes:Number(result.changes)}};}};}
 return {db,sql};
}

// ------------------------------------------------------------------ billingCycle

test('a cycle starts on the 6th at 00:00 UTC and includes the whole month up to the next 6th',()=>{
 const start=billingCycle('2026-09-06T00:00:00.000Z');
 assert.equal(start.key,'apify:cycle:2026-09-06');
 assert.equal(start.start.toISOString(),'2026-09-06T00:00:00.000Z');
 assert.equal(start.end.toISOString(),'2026-10-06T00:00:00.000Z');

 const lastMoment=billingCycle('2026-10-05T23:59:59.999Z');
 assert.equal(lastMoment.key,'apify:cycle:2026-09-06','the instant before the 6th is still last cycle');

 const rollover=billingCycle('2026-10-06T00:00:00.000Z');
 assert.equal(rollover.key,'apify:cycle:2026-10-06');
 assert.equal(rollover.end.toISOString(),'2026-11-06T00:00:00.000Z');

 // A day early in the month belongs to the PREVIOUS month's 6th, wrapping the year backward.
 const yearWrap=billingCycle('2026-01-03T12:00:00.000Z');
 assert.equal(yearWrap.key,'apify:cycle:2025-12-06');
 assert.equal(yearWrap.start.toISOString(),'2025-12-06T00:00:00.000Z');
 assert.equal(yearWrap.end.toISOString(),'2026-01-06T00:00:00.000Z');
});

// ------------------------------------------------------------------ the freeze

test('a paid start is refused until the freeze deadline, with a clear reason',async()=>{
 const d=database();
 const inFreeze=new Date('2026-09-23T12:00:00.000Z');
 assert.equal(isPaidFrozen({},inFreeze),true);
 assert.equal(freezeUntilOf({}),DEFAULT_FREEZE_UNTIL);
 const result=await reservePaidRun(d.db,{},{actor:'some~actor',maxChargeUsd:0.05,now:inFreeze});
 assert.equal(result.ok,false);
 assert.match(result.reason,/frozen until 2026-10-06T00:00:00Z/);
 assert.match(result.reason,/saved datasets|free sources/);
 // Nothing was written: a refusal costs nothing, not even a reservation row.
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM daily_jobs').get().n,0);
});

test('the freeze lifts exactly at the deadline, and env can move or disable it',()=>{
 assert.equal(isPaidFrozen({},new Date('2026-10-05T23:59:59.999Z')),true);
 assert.equal(isPaidFrozen({},new Date('2026-10-06T00:00:00.000Z')),false,'the deadline itself is not frozen');
 assert.equal(isPaidFrozen({APIFY_PAID_FREEZE_UNTIL:''},new Date('2026-09-23T12:00:00.000Z')),false,'empty string disables the freeze');
 assert.equal(isPaidFrozen({APIFY_PAID_FREEZE_UNTIL:'off'},new Date('2026-09-23T12:00:00.000Z')),false,'"off" disables the freeze');
 assert.equal(freezeUntilOf({APIFY_PAID_FREEZE_UNTIL:''}),null);
 assert.equal(freezeUntilOf({APIFY_PAID_FREEZE_UNTIL:'off'}),null);
 const moved={APIFY_PAID_FREEZE_UNTIL:'2027-01-01T00:00:00Z'};
 assert.equal(freezeUntilOf(moved),'2027-01-01T00:00:00Z');
 assert.equal(isPaidFrozen(moved,new Date('2026-10-06T00:00:00.000Z')),true,'env moves the freeze forward too');
});

// ------------------------------------------------------------------ ceilings

test('a per-run ceiling clamps env but is never raised by it',()=>{
 assert.equal(runMaxUsd({}),0.25);
 assert.equal(runMaxUsd({APIFY_RUN_MAX_USD:'0.10'}),0.10);
 assert.equal(runMaxUsd({APIFY_RUN_MAX_USD:'10'}),0.50,'the hard ceiling is $0.50 no matter what env asks for');
 assert.equal(cycleBudgetUsd({}),10);
 assert.equal(cycleBudgetUsd({APIFY_CYCLE_BUDGET_USD:'2'}),2);
 assert.equal(cycleBudgetUsd({APIFY_CYCLE_BUDGET_USD:'9999'}),10.00,'the hard ceiling is $10.00 no matter what env asks for');
});

test('a request over the per-run ceiling is refused, not silently shrunk',async()=>{
 const d=database();
 const now=new Date('2026-10-06T12:00:00.000Z'); // past the freeze, so the ceiling is what is under test
 const result=await reservePaidRun(d.db,{},{actor:'a',maxChargeUsd:0.30,now});
 assert.equal(result.ok,false);
 assert.match(result.reason,/exceeds the per-run ceiling/);
 // A caller must shrink its own batch (a smaller maxChargeUsd) and ask again; nothing was reserved.
 assert.equal((await cycleSpend(d.db,now)).spent_usd,0);
 // Exactly at the ceiling is allowed.
 const ok=await reservePaidRun(d.db,{},{actor:'a',maxChargeUsd:0.25,now});
 assert.equal(ok.ok,true);
 assert.equal(ok.charge,0.25);
});

// ------------------------------------------------------------------ cycle budget exhaustion

test('the cycle budget is reserved atomically, never refunded, and refuses once spent',async()=>{
 const d=database();
 const now=new Date('2026-10-06T12:00:00.000Z');
 // Default budget $10 (raised from $4.50 on 2026-11-15) at the default $0.25 per-run ceiling is exactly 40 runs.
 for(let i=0;i<40;i++){
  const r=await reservePaidRun(d.db,{},{actor:'a'+i,maxChargeUsd:0.25,now});
  assert.equal(r.ok,true,`run ${i} should still fit the budget`);
 }
 const spend=await cycleSpend(d.db,now);
 assert.equal(spend.spent_usd,10);
 assert.equal(spend.runs,40);
 const over=await reservePaidRun(d.db,{},{actor:'one-too-many',maxChargeUsd:0.25,now});
 assert.equal(over.ok,false);
 assert.match(over.reason,/\$0\.00 left/);
 // The refusal did not touch the ledger: still 40 runs, still $10.
 assert.deepEqual(await cycleSpend(d.db,now),{...spend});
});

test('a smaller request still fits after a bigger one is refused',async()=>{
 const d=database();
 const now=new Date('2026-10-06T12:00:00.000Z');
 await reservePaidRun(d.db,{},{actor:'a',maxChargeUsd:0.25,now});
 // The $10 budget is filled by 40 reservations of $0.25: this one and 39 more.
 for(let i=0;i<39;i++)await reservePaidRun(d.db,{},{actor:'a'+i,maxChargeUsd:0.25,now});
 assert.equal((await cycleSpend(d.db,now)).spent_usd,10);
 const refused=await reservePaidRun(d.db,{},{actor:'z',maxChargeUsd:0.05,now});
 assert.equal(refused.ok,false,'the budget is fully spent, so even a small request is refused');
});

test('a new billing cycle is a new ledger row, so last cycle’s spend does not carry over',async()=>{
 const d=database();
 // Both instants are past the default freeze (2026-10-06), so only the cycle boundary is under test.
 const closing=new Date('2026-11-05T23:00:00.000Z');
 await reservePaidRun(d.db,{},{actor:'a',maxChargeUsd:0.25,now:closing});
 assert.equal((await cycleSpend(d.db,closing)).spent_usd,0.25);
 const nextCycle=new Date('2026-11-06T01:00:00.000Z');
 assert.equal((await cycleSpend(d.db,nextCycle)).spent_usd,0,'a new cycle starts at zero');
 const r=await reservePaidRun(d.db,{},{actor:'b',maxChargeUsd:0.25,now:nextCycle});
 assert.equal(r.ok,true);
});

test('an env-lowered cycle budget is respected',async()=>{
 const d=database();
 const now=new Date('2026-10-06T12:00:00.000Z');
 const env={APIFY_CYCLE_BUDGET_USD:'0.30',APIFY_RUN_MAX_USD:'0.25'};
 const first=await reservePaidRun(d.db,env,{actor:'a',maxChargeUsd:0.25,now});
 assert.equal(first.ok,true);
 const second=await reservePaidRun(d.db,env,{actor:'b',maxChargeUsd:0.25,now});
 assert.equal(second.ok,false,'$0.25 already spent leaves only $0.05 of a $0.30 budget');
});

// ------------------------------------------------------------------ zero fetch calls while frozen

// An explicit freeze far in the future: these tests used the module default, which expired on
// 2026-10-06 and silently stopped freezing anything.
const FROZEN={APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'2099-01-01T00:00:00Z'};

// A fetch stub that fails the test loudly if a paid path ever reaches the network while frozen.
function noFetch(){
 const original=globalThis.fetch;
 let calls=0;
 globalThis.fetch=async(...args)=>{calls++;throw new Error('a frozen run must never call fetch: '+String(args[0]));};
 return {calls:()=>calls,restore(){globalThis.fetch=original;}};
}

const sponsored=post=>sponsorSignal(post.raw).reason??storedSponsorship(post);
const options={sponsored,beats:beatsFromSegments};

test('transcribeOne makes zero fetch calls while frozen',async()=>{
 const d=database();
 const row={...examples()[0],id:'frozen-one',example:false,own:false,account_id:'example_creator_one-Instagram',views:1200,
  published_at:'2026-09-01T12:00:00.000Z',observed_at:'2026-09-07T12:00:00.000Z',
  url:'https://www.instagram.com/reel/frozen-one/',human_reviewed:false,hook:null,hook_source:null,theme:null,beats:[],
  transcript:null,transcript_source:null,transcript_segments:[],raw:{caption:'Claude coding workflow'}};
 await ingest(d.db,{posts:[row],runs:[]});
 const fetch=noFetch();
 try{
  // No APIFY_PAID_FREEZE_UNTIL override: the module default freezes every paid start until
  // 2026-10-06, and this suite runs well before that date.
  const result=await transcribeOne(d.db,FROZEN,'frozen-one',options);
  assert.equal(result.ran,false);
  assert.equal(result.error,null,'a freeze is a refusal, not a fault');
  assert.match(result.reason,/frozen until/);
  assert.equal(fetch.calls(),0);
  // The on-demand ledger was never touched: the freeze is checked before it is claimed.
  assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM daily_jobs').get().n,0);
 }finally{fetch.restore();}
});

test('transcribeBacklog makes zero fetch calls while frozen',async()=>{
 const d=database();
 const row={...examples()[0],id:'frozen-backlog',example:false,own:false,account_id:'example_creator_one-Instagram',views:1200,
  published_at:'2026-09-01T12:00:00.000Z',observed_at:'2026-09-07T12:00:00.000Z',
  url:'https://www.instagram.com/reel/frozen-backlog/',human_reviewed:false,hook:null,hook_source:null,theme:null,beats:[],
  transcript:null,transcript_source:null,transcript_segments:[],raw:{caption:'Claude coding workflow'}};
 await ingest(d.db,{posts:[row],runs:[]});
 const fetch=noFetch();
 try{
  const result=await transcribeBacklog(d.db,FROZEN,options);
  assert.equal(result.ran,true);
  assert.equal(result.transcribed,0);
  assert.equal(result.error,null);
  assert.match(result.reason,/frozen until/);
  assert.deepEqual(result.skipped.map(s=>s.id),['frozen-backlog']);
  assert.equal(fetch.calls(),0);
 }finally{fetch.restore();}
});

test('transcribeOutliers makes zero fetch calls while frozen',async()=>{
 const d=database();
 // Thirteen posts, one far above the others, so compute() marks it an outlier on its own —
 // the same shape tests/database.test.mjs uses to get a real candidate without faking is_outlier.
 const post=(id,views=100)=>({...examples()[0],id,example:false,views,published_at:'2026-09-01T12:00:00.000Z',observed_at:'2026-09-07T12:00:00.000Z',url:'https://www.instagram.com/p/'+id+'/',human_reviewed:false,hook:null,theme:null,beats:[],raw:{caption:'Claude coding workflow'}});
 const candidates=Array.from({length:13},(_,i)=>({...post('video'+i,i===12?10000:100),account_id:'example_creator_one-Instagram',published_at:new Date(Date.UTC(2026,7,i+1,12)).toISOString()}));
 await ingest(d.db,{posts:candidates,runs:[]});
 const fetch=noFetch();
 try{
  const result=await transcribeOutliers(d.db,FROZEN,options);
  assert.equal(result.ran,true);
  assert.equal(result.transcribed,0);
  assert.deepEqual(result.failures,[],'a freeze is not a network failure');
  assert.ok(result.skipped.some(s=>/frozen until/.test(s.reason)),'the outlier must be skipped with the freeze reason, not silently dropped');
  assert.equal(fetch.calls(),0);
 }finally{fetch.restore();}
});

test('an unreadable ledger row is unknown spend: cycleSpend says null with a reason and reservePaidRun refuses',async()=>{
 const d=database();
 const now=new Date('2026-10-06T12:00:00.000Z');
 d.sql.prepare("INSERT INTO daily_jobs (id,status,started_at,detail) VALUES (?,'running',?,?)").run(billingCycle(now).key,now.toISOString(),'{"spent_usd":"lots"}');
 const spend=await cycleSpend(d.db,now);
 assert.equal(spend.spent_usd,null);assert.match(spend.reason,/unreadable/);
 const r=await reservePaidRun(d.db,{},{actor:'a',maxChargeUsd:0.10,now});
 assert.equal(r.ok,false);assert.match(r.reason,/could not be read/);
 const failing={prepare:()=>({bind:()=>({first:async()=>{throw new Error('D1 down');}})})};
 const down=await cycleSpend(failing,now);
 assert.equal(down.spent_usd,null,'a failed read is unknown, not $0');assert.match(down.reason,/could not be read/);
});

test('a scoped reservation checks and writes the cycle and the scope in one statement; a refusal leaves both untouched',async()=>{
 const {db,sql}=database();const now=new Date('2026-11-13T16:00:00Z');const env={APIFY_PAID_FREEZE_UNTIL:'off',APIFY_CYCLE_BUDGET_USD:'5'};const key=billingCycle(now).key;
 const scope={key:'feature_x',capUsd:0.3,label:'Feature X'};
 assert.equal((await reservePaidRun(db,env,{actor:'a',maxChargeUsd:0.2,now,scope})).ok,true);
 const row=()=>JSON.parse(sql.prepare('SELECT detail FROM daily_jobs WHERE id=?').get(key).detail);
 assert.deepEqual(row(),{spent_usd:0.2,runs:1,feature_x_usd:0.2});
 const no=await reservePaidRun(db,env,{actor:'b',maxChargeUsd:0.2,now,scope});
 assert.equal(no.ok,false);assert.match(no.reason,/Feature X has reserved \$0\.20 of its \$0\.30 budget this cycle/);
 assert.deepEqual(row(),{spent_usd:0.2,runs:1,feature_x_usd:0.2},'nothing reserved on the cycle for a run the scope refused');
 assert.equal((await reservePaidRun(db,env,{actor:'c',maxChargeUsd:0.2,now})).ok,true,'an unscoped run is not held to the scope');
 assert.deepEqual(row(),{spent_usd:0.4,runs:2,feature_x_usd:0.2});
 assert.equal((await reservePaidRun(db,env,{actor:'d',maxChargeUsd:0.05,now,scope:{...scope,key:'Bad-Key'}})).ok,false,'a scope key is never spliced into SQL unchecked');
});
