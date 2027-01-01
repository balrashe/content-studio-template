// The Decode finder (lib/decode-finder.ts), the deep decode (lib/jev-deep.ts) and the shortlist ranking
// (lib/content-workspace/shortlist.ts). The paid Instagram keyword sweep is mocked end to end: every actor run goes to
// an injected runner and every Jev call to an injected fetcher, so nothing leaves this file and nothing is charged.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){
 if(url.endsWith('.json')&&url.includes('/config/'))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};
 return next(url,context);
}});

const F=await import('../lib/decode-finder.ts');
const O=await import('../lib/decode-outside.ts');
const D=await import('../lib/jev-deep.ts');
const S=await import('../lib/content-workspace/shortlist.ts');
const B=await import('../lib/apify-budget.ts');
const {dayIndexOf}=await import('../lib/outside-posts.ts');
const {readLabelRows}=await import('../lib/label-rows.ts');
const {JEV_RUN_LIMIT}=await import('../lib/jev-labels.ts');

function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 let writes=0;
 const db={prepare(query){return {bind(...values){return statement(query,values);},...statement(query,[])};},async batch(statements){sql.exec('BEGIN');try{const results=statements.map(s=>s.run());sql.exec('COMMIT');return results;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 function statement(query,values){return {async all(){return {results:sql.prepare(query).all(...values)};},async first(){return sql.prepare(query).get(...values)??null;},run(){if(!/^\s*SELECT/i.test(query))writes++;const r=sql.prepare(query).run(...values);return {meta:{changes:Number(r.changes)}};}};}
 return {db,sql,writes:()=>writes};
}

// A studio time day the every-third-day rotation runs on, at the configured hour (12:30 studio time, EST in November).
const cfg=F.finderConfig;
const dueDay=['2026-11-16','2026-11-17','2026-11-18'].find(d=>dayIndexOf(d+'T17:30:00Z')%cfg.every_days===0);
const DUE=new Date(dueDay+'T17:30:00Z');
const ON={APIFY_TOKEN:'test-token',APIFY_PAID_FREEZE_UNTIL:'off',DECODE_FINDER_ENABLED:'1',APP_ENV:'production'};
const known=async()=>({ids:new Set(),urls:new Set()});
const spent=(sql,now,field='spent_usd')=>JSON.parse(sql.prepare('SELECT detail FROM daily_jobs WHERE id=?').get(B.billingCycle(now).key)?.detail??'{}')[field]??0;

/** One reel as apify/instagram-hashtag-scraper returns it (field names checked on the 2026-11-15 keyword run; the hashtag run's inputUrl is the tag page, as the Format radar reads it). */
const reel=(i,over={})=>({inputUrl:'https://www.instagram.com/explore/tags/aitools/',id:'37000000000000000'+String(i).padStart(2,'0'),type:'Video',shortCode:'Dabcde'+String(i).padStart(4,'0'),
 caption:`Three AI tools I use every day, number ${i} is free #aitools`,url:`https://www.instagram.com/p/Dabcde${String(i).padStart(4,'0')}/`,commentsCount:40+i,displayUrl:`https://scontent.cdninstagram.com/v/cover${i}.jpg`,
 likesCount:3000+i,videoPlayCount:120000+i*1000,igPlayCount:100000+i*1000,timestamp:'2026-11-10T12:00:00.000Z',ownerFullName:'Stranger '+i,ownerUsername:'stranger'+i,ownerId:'9'+i,
 productType:'clips',videoDuration:41.5,paidPartnership:false,isPinned:false,sharesCount:12,hashtags:['aitools'],musicInfo:{uses_original_audio:true,song_name:'Original audio',artist_name:'stranger'+i},...over});
/** A stand-in for the actor runner: records each start and returns `rowsFor(input)`. */
function actor(rowsFor=()=>[]){
 const starts=[];
 const run=async(name,input,token,tuning,onStarted)=>{const id='run-'+(starts.length+1);starts.push({name,input,token,tuning});await onStarted?.({id,status:'RUNNING',defaultDatasetId:'ds'});
  const rows=rowsFor(input);if(rows instanceof Error)throw rows;return {rows,run:{id,status:'SUCCEEDED',defaultDatasetId:'ds',usageTotalUsd:rows.length*0.0023}};};
 return {run,starts};
}
const DEEP_OK={ai_tech:{type:'noul',noul:0.9},english:{type:'noul',noul:0.95},talking_head:{type:'noul',noul:0.8},skit:{type:'noul',noul:0.05},hook_type:{type:'choice',choice:'secret_list',confidence:0.8},dropoff_risk:{type:'choice',choice:'cannot_tell',confidence:0.9},remake_fit:{type:'noul',noul:0.7},owner_relevance:{type:'noul',noul:0.85}};
const LABEL_OK={creative:{type:'choice',choice:'save_these',confidence:0.9},niche_fit:{type:'noul',noul:0.8},comment_gate:{type:'noul',noul:0.1}};
/** Answers exactly the questions asked, so a missing or extra question set shows up as a failed call. */
const jev=(over={})=>{const calls=[];return {calls,fetcher:async(url,init)=>{const body=JSON.parse(init.body);calls.push(body);const all={...LABEL_OK,...DEEP_OK,...over};
 return Response.json({model:'jev-test',answers:Object.fromEntries(Object.keys(body.questions).map(k=>[k,all[k]])),usage:{input_tokens:1500}});}};};

/* ---------------------------------------------------------------- config and price */

test('The shipped finder is 8 keywords x 30 reels every 3 days at $0.0023 a reel: three runs under the per-run ceiling, $0.552 a sweep, capped at $6 a month',()=>{
 const raw=JSON.parse(readFileSync(new URL('../config/decode-outside.json',import.meta.url),'utf8')).instagram_keywords;
 assert.equal(raw.enabled,true);
 assert.deepEqual([cfg.enabled,cfg.keywords.length,cfg.reels_per_keyword,cfg.every_days,cfg.max_age_days,cfg.price_per_result_usd,cfg.budget.monthly_usd],[true,8,30,3,30,0.0023,6]);
 assert.equal(cfg.search_mode,'hashtag','the shipped sweep asks for the recent reels under each tag, not keyword hits of any age');
 assert.deepEqual(cfg.keywords,['ai tools','vibe coding','claude code','chatgpt tips','ai agents','ai automation','cursor ai','ai for business']);
 assert.equal(F.FINDER_ACTOR,'apify~instagram-hashtag-scraper');
 const runs=F.planFinderRuns(cfg,0.25);
 assert.deepEqual(runs.map(r=>r.length),[3,3,2],'3 keywords x 30 x $0.0023 = $0.207 fits $0.25; a fourth would not');
 for(const r of runs)assert.ok(F.finderRunCost(cfg,r.length)<=0.25);
 const e=F.finderEstimate(cfg,0.25);
 assert.deepEqual([e.keywords,e.reels,e.runs,e.total_usd,e.sweeps_per_month,e.month_usd,e.monthly_cap_usd],[8,240,3,0.552,11,6,6],'eleven sweeps would be $6.07, so the month is quoted at its $6 cap');
 assert.deepEqual(F.planFinderRuns(cfg,0.05),[],'a ceiling under one keyword plans nothing rather than an oversized run');
 assert.equal(F.finderQuoteMatches(0.552,e.total_usd),true);assert.equal(F.finderQuoteMatches(0.5,e.total_usd),false);assert.equal(F.finderQuoteMatches(undefined,e.total_usd),false);
});

test('The config file cannot raise what the sweep costs: more keywords, more reels, a shorter interval, a bigger month or a free price are clamped',()=>{
 const c=F.readFinderConfig({enabled:true,keywords:Array.from({length:20},(_,i)=>'keyword '+i),reels_per_keyword:500,every_days:1,max_age_days:400,price_per_result_usd:0,budget:{monthly_usd:999}});
 // The list itself may be long (a sweep takes its terms from it by rotation); what is clamped is how many terms ONE sweep searches.
 assert.deepEqual([c.keywords.length,c.terms_per_sweep,c.reels_per_keyword,c.every_days,c.max_age_days,c.budget.monthly_usd],[20,F.HARD_KEYWORDS,F.HARD_REELS_PER_KEYWORD,F.MIN_EVERY_DAYS,90,F.HARD_MONTHLY_USD]);
 assert.equal(F.finderEstimate(c,0.25).keywords,F.HARD_KEYWORDS,'a 20 keyword list still quotes and buys 8 terms a sweep');
 assert.equal(F.readFinderConfig({enabled:true,keywords:['ai tools'],terms_per_sweep:99}).terms_per_sweep,F.HARD_KEYWORDS);
 assert.equal(c.price_per_result_usd,0.0005,'a price of 0 would make every run look free to the caps');
 // A keyword the actor would reject or split is dropped, never sent; an empty list switches the sweep off.
 assert.deepEqual(F.readFinderConfig({enabled:true,keywords:[' AI   Tools ','#bad','x','semi;colon','ai tools']}).keywords,['ai tools']);
 assert.equal(F.readFinderConfig({enabled:true,keywords:['#bad']}).enabled,false);
 assert.equal(F.readFinderConfig({keywords:['ai tools']}).enabled,false,'enabled must be true in the file, not merely absent');
});

/* ---------------------------------------------------------------- the money guard */

test('DECODE_FINDER_ENABLED must be exactly "1": unset, "0" or "true" starts no actor, claims nothing and reserves nothing',async()=>{
 for(const flag of [undefined,'0','true',' 1']){
  const {db,sql,writes}=database();const a=actor(()=>[reel(1)]);
  const run=await F.runFinder(db,{...ON,DECODE_FINDER_ENABLED:flag},{now:DUE,known,runActor:a.run});
  assert.equal(run.status,'skipped');assert.equal(run.reason,F.FINDER_OFF);
  assert.equal(a.starts.length,0);assert.equal(writes(),0,'flag '+flag);assert.equal(spent(sql,DUE),0);
  // The owner's button obeys the same switch.
  const owner=await F.runFinder(db,{...ON,DECODE_FINDER_ENABLED:flag},{now:DUE,owner:true,known,runActor:a.run});
  assert.equal(owner.status,'skipped');assert.equal(a.starts.length,0);assert.equal(writes(),0);
 }
});

test('The cron buys only on the deployed Worker, on a due day and hour, with a key, unfrozen, once a day',async()=>{
 const a=actor(()=>[reel(1)]);
 // A local dev server with the switch on in .dev.vars: APP_ENV is "development", or unset, or anything but "production".
 for(const appEnv of ['development',undefined,'Production','staging']){
  const {db,writes}=database();
  const local=await F.runFinder(db,{...ON,APP_ENV:appEnv},{now:DUE,known,runActor:a.run});
  assert.equal(local.status,'skipped');assert.match(local.reason,/not the deployed app/);
  assert.equal(writes(),0,'APP_ENV '+appEnv+': no claim, no reservation');
 }
 const off=database();
 assert.equal((await F.runFinder(off.db,ON,{now:new Date(DUE.getTime()+86400000),known,runActor:a.run})).status,'not_due','not a due day');
 assert.equal((await F.runFinder(off.db,ON,{now:new Date(DUE.getTime()+3600000),known,runActor:a.run})).status,'not_due','a due day, the wrong hour');
 assert.equal(off.writes(),0,'an off hour writes nothing');
 assert.equal((await F.runFinder(database().db,{...ON,APIFY_TOKEN:''},{now:DUE,known,runActor:a.run})).reason,'Missing APIFY_TOKEN, so the Instagram keyword sweep cannot start.');
 const frozen=database();
 const ice=await F.runFinder(frozen.db,{...ON,APIFY_PAID_FREEZE_UNTIL:'2099-01-01T00:00:00Z'},{now:DUE,known,runActor:a.run});
 assert.equal(ice.status,'refused');assert.match(ice.reason,/frozen until/);assert.equal(frozen.writes(),0,'a frozen day makes no claim and no reservation attempt');
 assert.equal(a.starts.length,0,'none of the refusals started an actor');
 // Deployed, due, unfrozen: it buys, three runs, each under its own ceiling; a second tick the same day does not.
 const {db,sql}=database();
 const first=await F.runFinder(db,ON,{now:DUE,known,runActor:a.run});
 assert.equal(first.status,'succeeded');assert.equal(a.starts.length,3);
 assert.deepEqual(a.starts.map(s=>s.tuning.maxChargeUsd),[0.207,0.207,0.138]);
 assert.deepEqual(a.starts.map(s=>s.input),[
  {hashtags:['aitools','vibecoding','claudecode'],resultsType:'reels',resultsLimit:30},
  {hashtags:['chatgpttips','aiagents','aiautomation'],resultsType:'reels',resultsLimit:30},
  {hashtags:['cursorai','aiforbusiness'],resultsType:'reels',resultsLimit:30}],'reels only, hashtag mode (no keywordSearch), no add-on switched on, the same terms with their spaces removed');
 assert.equal(first.reserved_usd,0.552);assert.equal(spent(sql,DUE),0.552);assert.equal(spent(sql,DUE,'decode_finder_usd'),0.552,'reserved under the finder\'s own scope too');
 assert.equal(sql.prepare('SELECT status FROM daily_jobs WHERE id=?').get(F.finderJob(DUE)).status,'succeeded');
 const again=await F.runFinder(db,ON,{now:new Date(DUE.getTime()+600000),known,runActor:a.run});
 assert.equal(again.status,'not_due');assert.equal(a.starts.length,3,'the day\'s claim stops a second sweep');
 assert.equal(spent(sql,DUE),0.552);
});

test('Every budget stops the sweep before a request: the finder\'s monthly cap, the cycle budget and the per-run ceiling',async()=>{
 const a=actor(()=>[reel(1)]);
 // The finder's own month is nearly used: the first run fits, the second is refused, and the sweep says so.
 const month=database();
 month.sql.prepare("INSERT INTO daily_jobs (id,status,started_at,detail) VALUES (?,'running',?,?)").run(B.billingCycle(DUE).key,DUE.toISOString(),JSON.stringify({spent_usd:5.75,runs:20,decode_finder_usd:5.75}));
 const partial=await F.runFinder(month.db,ON,{now:DUE,known,runActor:a.run});
 assert.equal(partial.status,'partial');assert.equal(a.starts.length,1,'only the run that fit the $6.00 month was started');
 assert.match(partial.reason,/Decode finder has reserved \$5\.96 of its \$6\.00 budget/);
 assert.equal(partial.reserved_usd,0.207);assert.equal(spent(month.sql,DUE,'decode_finder_usd'),5.957);
 // The app-wide cycle budget is full: nothing starts at all, and the day's claim is closed as failed.
 const cycle=database();
 cycle.sql.prepare("INSERT INTO daily_jobs (id,status,started_at,detail) VALUES (?,'running',?,?)").run(B.billingCycle(DUE).key,DUE.toISOString(),JSON.stringify({spent_usd:9.9,runs:40}));
 const full=await F.runFinder(cycle.db,ON,{now:DUE,known,runActor:a.run});
 assert.equal(full.status,'refused');assert.match(full.reason,/billing cycle's Apify budget is \$10\.00/);
 assert.equal(a.starts.length,1);assert.equal(spent(cycle.sql,DUE),9.9);
 assert.equal(cycle.sql.prepare('SELECT status FROM daily_jobs WHERE id=?').get(F.finderJob(DUE)).status,'failed');
 // A per-run ceiling below one keyword: refused outright, before the claim.
 const tiny=database();
 const none=await F.runFinder(tiny.db,{...ON,APIFY_RUN_MAX_USD:'0.05'},{now:DUE,known,runActor:a.run});
 assert.equal(none.status,'refused');assert.match(none.reason,/more than the per-run ceiling of \$0\.05/);assert.equal(tiny.writes(),0);
 // A lower ceiling that still fits one keyword just means more, smaller runs: never one over the ceiling.
 const small=database();const b=actor(()=>[]);
 await F.runFinder(small.db,{...ON,APIFY_RUN_MAX_USD:'0.10'},{now:DUE,known,runActor:b.run});
 assert.equal(b.starts.length,8);assert.ok(b.starts.every(s=>s.tuning.maxChargeUsd<=0.10));
});

test('A sweep that cannot read the collected posts buys nothing, and a failed run keeps its reservation without printing the key',async()=>{
 const {db,sql}=database();const a=actor(()=>[reel(1)]);
 const blind=await F.runFinder(db,ON,{now:DUE,known:async()=>{throw new Error('D1 read failed');},runActor:a.run});
 assert.equal(blind.status,'failed');assert.match(blind.reason,/nothing was searched or charged/);assert.equal(a.starts.length,0);assert.equal(spent(sql,DUE),0);
 const second=database();const bad=actor(()=>new Error('Apify actor returned HTTP 500 for token test-token'));
 const failed=await F.runFinder(second.db,ON,{now:DUE,known,runActor:bad.run});
 assert.equal(failed.status,'failed');assert.doesNotMatch(JSON.stringify(failed),/test-token/);assert.match(failed.reason,/\[redacted\]/);
 assert.equal(failed.reserved_usd,0.552,'never refunded: a failed run may still have been charged');
 assert.deepEqual(failed.run_ids,['run-1','run-2','run-3'],'the ids are kept so the runs can be looked up');
});

/* ---------------------------------------------------------------- the free filter */

test('The free filter drops error rows, unreadable rows, old reels, paid partnerships and duplicates, and counts each',()=>{
 const now=new Date('2026-11-15T12:00:00Z');
 const rows=[
  reel(1),
  reel(2,{error:'restricted_page',likesCount:-1}),
  reel(3,{timestamp:'2026-10-10T12:00:00.000Z'}),                       // 36 days old
  reel(4,{paidPartnership:true}),
  reel(1),                                                              // the same reel under a second keyword
  {inputUrl:'x',error:'no_items',errorDescription:'Empty or private data'},
  reel(5,{type:'Sidecar'}),                                             // a carousel, not a reel
  reel(6,{timestamp:'2026-10-16T12:00:01.000Z'}),                       // just inside 30 days
  reel(7,{caption:'Honest review of this tool #ad'}),                   // a disclosure hashtag is a paid post too
  'not an object'
 ];
 const read=F.filterFinderRows(rows,now,30);
 assert.deepEqual(read.reels.map(r=>r.reel.code),['Dabcde0001','Dabcde0006']);
 assert.deepEqual(read.dropped,{error:2,unreadable:2,too_old:1,paid:2,duplicate:1});
 assert.equal(read.reels.length+Object.values(read.dropped).reduce((a,b)=>a+b,0),rows.length,'every row is kept or counted, none vanishes');
 // A hidden like count is unknown, never -1 or 0, and the stored row keeps only what later steps need.
 const p=F.reelToDiscovered(F.filterFinderRows([reel(8,{likesCount:-1})],now,30).reels[0].reel,reel(8),'ai tools','2026-11-15T12:00:00.000Z','run-1');
 assert.deepEqual([p.id,p.platform,p.handle,p.views,p.likes,p.search_kind,p.search_term,p.sponsored,p.saves],['instagram:3700000000000000008','Instagram','stranger8',108000,null,'finder','ai tools',false,null]);
 assert.match(p.missing_reason,/likes unavailable in source/);
 assert.deepEqual(Object.keys(p.raw).sort(),['audio','caption','displayUrl','ownerFullName','productType'],'the actor\'s 16 KB row is not stored');
});

test('A sweep stores strangers only: watchlist accounts, collected posts, removed creators and repeats are left out, and Hot now does not read them',async()=>{
 const {db,sql}=database();
 await F.removeCreator(db,'Instagram','@Stranger5');
 const a=actor(input=>input.hashtags[0]==='aitools'?[reel(1),reel(2),reel(3),reel(4),reel(5),reel(6,{timestamp:'2026-09-01T00:00:00.000Z'})]:[reel(1)]);
 const run=await F.runFinder(db,ON,{now:DUE,runActor:a.run,
  watchlist:async()=>new Set(['Instagram|stranger2']),
  known:async()=>({ids:new Set(['instagram:3700000000000000003']),urls:new Set(['https://www.instagram.com/p/dabcde0004'])})});
 assert.equal(run.status,'succeeded');
 assert.deepEqual([run.returned,run.dropped.too_old,run.dropped.duplicate,run.removed_creators],[8,1,2,1]);
 assert.deepEqual(run.deduped,{already_collected:2,watchlisted:1,seen_before:0,duplicate_in_run:0});
 assert.equal(run.stored,1);
 const stored=sql.prepare('SELECT id,handle,search_kind,search_term,views,sponsored FROM discovered_posts').all().map(r=>({...r}));
 assert.deepEqual(stored,[{id:'instagram:3700000000000000001',handle:'stranger1',search_kind:'finder',search_term:'ai tools',views:101000,sponsored:0}]);
 // A later sweep refreshes the counts of a reel it already has instead of storing it twice.
 const later=new Date(DUE.getTime()+3*86400000);
 const b=actor(input=>input.hashtags[0]==='aitools'?[reel(1,{igPlayCount:250000})]:[]);
 const next=await F.runFinder(db,ON,{now:later,known,runActor:b.run});
 assert.deepEqual([next.stored,next.refreshed,next.deduped.seen_before],[0,1,1]);
 assert.equal(sql.prepare('SELECT views FROM discovered_posts').get().views,250000);
 // Decode reads it as an outside video named by the search that found it; the Jev-only `cover` field never reaches the page, but the stored cover does as `thumbnail`: the shared Thumbnail loads it only through /api/thumb, never from the signed link itself.
 const list=await O.readOutside(db,{now:later});
 assert.equal(list.length,1);
 assert.deepEqual([list[0].source,list[0].creator,list[0].found_by,list[0].thumbnail,'cover' in list[0],list[0].deep],['instagram','stranger1','Instagram search: ai tools','https://scontent.cdninstagram.com/v/cover1.jpg',false,null]);
 // Hot now's viral list reads discovered_posts; its query leaves the finder's unscreened rows out.
 assert.match(readFileSync(new URL('../lib/hot-now.ts',import.meta.url),'utf8'),/FROM discovered_posts WHERE views>=\? AND published_at>=\? AND search_kind<>'finder'/);
});

test('Removing a creator sticks until restored: their videos leave the outside feed and are not asked about',async()=>{
 const {db}=database();const a=actor(input=>input.hashtags[0]==='aitools'?[reel(1),reel(2)]:[]);
 await F.runFinder(db,ON,{now:DUE,known,runActor:a.run});
 assert.equal((await O.readOutside(db,{now:DUE})).length,2);
 await F.removeCreator(db,'Instagram','stranger1');await F.removeCreator(db,'Instagram','stranger1');
 assert.deepEqual([...await F.readRemoved(db)],['Instagram|stranger1']);
 assert.deepEqual((await O.readOutside(db,{now:DUE})).map(v=>v.creator),['stranger2']);
 const j=jev();
 const run=await O.labelOutside(db,{TYPESAFE_API_KEY:'k'},{now:DUE,cap:20,fetcher:j.fetcher,cover:async()=>null});
 assert.equal(run.labeled,1,'the removed creator\'s video costs no Jev call');
 await F.restoreCreator(db,'Instagram','stranger1');
 assert.equal((await O.readOutside(db,{now:DUE})).length,2);
});

/* ---------------------------------------------------------------- the owner's button */

test('The Sweep button buys once for a confirmed press: it skips the schedule and the deployed-only rule, lifts the freeze, and a second press while one runs is refused',async()=>{
 const {db,sql}=database();const a=actor(input=>input.hashtags[0]==='aitools'?[reel(1),reel(2)]:[]);const j=jev();
 // Local dev, an off day, a frozen account: the owner's confirmed sweep still runs, inside every budget.
 const env={...ON,APP_ENV:'development',APIFY_PAID_FREEZE_UNTIL:'2099-01-01T00:00:00Z',TYPESAFE_API_KEY:'k'};
 const now=new Date(DUE.getTime()+86400000);
 const r=await O.sweepFinderNow(db,env,now,{runActor:a.run,fetcher:j.fetcher,cover:async()=>null});
 assert.equal(r.finder.status,'succeeded');assert.equal(a.starts.length,3);assert.equal(r.finder.stored,2);
 assert.equal(spent(sql,now),0.552);
 assert.equal(sql.prepare('SELECT COUNT(*) n FROM daily_jobs WHERE id=?').get(F.finderJob(now)).n,0,'the button does not take the cron\'s daily claim');
 assert.deepEqual([r.labels.labeled,r.labels.deep_labeled,j.calls.length],[2,2,2],'one Jev call per new reel, right after the sweep');
 assert.equal((await O.readOutsideHealth(db)).last_finder.stored,2,'the page can show what the sweep did');
 assert.equal(sql.prepare('SELECT status FROM daily_jobs WHERE id=?').get(F.FINDER_LOCK).status,'released');
 // A press while a sweep holds the lock buys nothing.
 const token=await F.takeFinderLock(db,now);assert.ok(token);
 await assert.rejects(O.sweepFinderNow(db,env,now,{runActor:a.run}),F.FinderBusyError);
 assert.equal(a.starts.length,3);assert.equal(spent(sql,now),0.552);
 await F.releaseFinderLock(db,token);
 // A lock left by a killed Worker frees itself.
 await F.takeFinderLock(db,now);
 assert.ok(await F.takeFinderLock(db,new Date(now.getTime()+F.FINDER_LOCK_STALE_MS+1000)));
});

/* ---------------------------------------------------------------- the deep decode */

test('The screen keeps a video only when every check is settled the right way, drops it on one settled failure, and otherwise says it is unsure',()=>{
 const ok={ai_tech:0.9,english:0.9,talking_head:0.8,skit:0.1};
 assert.deepEqual(D.screenOf(ok),{verdict:'kept',reasons:[]});
 assert.deepEqual(D.screenOf({...ok,ai_tech:0.2}),{verdict:'dropped',reasons:['not about AI or tech']});
 assert.deepEqual(D.screenOf({...ok,english:0.1,skit:0.9}),{verdict:'dropped',reasons:['not in English','a skit']});
 assert.deepEqual(D.screenOf({...ok,talking_head:0.5}),{verdict:'unsure',reasons:['cannot tell if someone talks']});
 assert.deepEqual(D.screenOf({...ok,talking_head:0.5,skit:0.95}),{verdict:'dropped',reasons:['a skit']},'a settled failure outranks an open question');
 // The thresholds are the documented starting points: yes from 0.7, no up to 0.3.
 assert.equal(D.screenOf({...ok,ai_tech:0.7}).verdict,'kept');assert.equal(D.screenOf({...ok,ai_tech:0.69}).verdict,'unsure');assert.equal(D.screenOf({...ok,ai_tech:0.3}).verdict,'dropped');
 assert.equal(D.screenOf({...ok,skit:0.3}).verdict,'kept');assert.equal(D.screenOf({...ok,skit:0.31}).verdict,'unsure');assert.equal(D.screenOf({...ok,skit:0.7}).verdict,'dropped');
});

test('One request asks an outside video its label and its deep questions; each is stored under its own row and version, and neither is asked twice',async()=>{
 const {db,sql}=database();const a=actor(input=>input.hashtags[0]==='aitools'?[reel(1),reel(2,{caption:'POV: your boss finds ChatGPT'})]:[]);
 await F.runFinder(db,ON,{now:DUE,known,runActor:a.run});
 const covers=[];
 const j=jev();
 // The second reel is a skit by Jev's answer: it is stored and read, and its screen says dropped.
 const skitJev={calls:j.calls,fetcher:async(url,init)=>{const body=JSON.parse(init.body);if(/POV/.test(body.state.caption)){j.calls.push(body);return Response.json({model:'jev-test',answers:{...LABEL_OK,...DEEP_OK,skit:{type:'noul',noul:0.95},talking_head:{type:'noul',noul:0.2}},usage:{input_tokens:1400}});}return j.fetcher(url,init);}};
 const run=await O.labelOutside(db,{TYPESAFE_API_KEY:'k'},{now:DUE,cap:20,fetcher:skitJev.fetcher,cover:async url=>{covers.push(url);return {data_base64:'AAAA',format:'jpeg'};}});
 assert.deepEqual([run.labeled,run.deep_labeled,run.with_image,run.failed,j.calls.length],[2,2,2,0,2]);
 assert.equal(run.input_tokens,2900,'each call is counted once although it stored two labels');
 assert.deepEqual(Object.keys(j.calls[0].questions).sort(),['ai_tech','comment_gate','creative','english','hook_type','niche_fit','owner_relevance','skit','talking_head'],'no script on an outside video, so no drop-off question; remake fit is no longer asked');
 assert.equal(j.calls[0].state.cover,D.DEEP_COVER_REF,'the state names the image; the image itself travels in assets');
 assert.deepEqual(Object.keys(j.calls[0].assets),[D.DEEP_COVER_REF]);
 assert.equal(covers.length,2);assert.match(covers[0],/^https:\/\/scontent/);
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM outside_labels WHERE id LIKE 'deep:%'").get().n,2);
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM outside_labels WHERE id NOT LIKE 'deep:%'").get().n,2);
 const list=await O.readOutside(db,{now:DUE});
 const good=list.find(v=>v.creator==='stranger1'),skit=list.find(v=>v.creator==='stranger2');
 assert.deepEqual([good.label.creative,good.deep.screen.verdict,good.deep.hook_type,good.deep.owner_relevance],['save_these','kept','secret_list',0.85]);
 assert.deepEqual([good.deep.dropoff_risk,good.deep.dropoff_confidence,'remake_fit' in good.deep],[null,null,false],'no script: drop-off is unknown, not a risk level, and remake fit is not read');
 assert.deepEqual([skit.deep.screen.verdict,skit.deep.screen.reasons],['dropped',['nobody talking','a skit']]);
 // Nothing is asked again while the text is unchanged; the image link is not part of the hash, so a new link bills nothing.
 sql.prepare("UPDATE discovered_posts SET payload=json_set(payload,'$.displayUrl','https://scontent.cdninstagram.com/v/another.jpg')").run();
 const again=await O.labelOutside(db,{TYPESAFE_API_KEY:'k'},{now:DUE,cap:20,fetcher:j.fetcher,cover:async()=>null});
 assert.deepEqual([again.labeled,j.calls.length],[0,2]);
 // An old cover link is not fetched: past `cover_hours` the screen is asked on the text alone.
 sql.prepare("UPDATE discovered_posts SET caption=caption||' edited'").run();
 const stale=await O.labelOutside(db,{TYPESAFE_API_KEY:'k'},{now:new Date(DUE.getTime()+5*86400000),cap:20,fetcher:j.fetcher,cover:async url=>{covers.push(url);return {data_base64:'AAAA',format:'jpeg'};}});
 assert.deepEqual([stale.labeled,stale.with_image,covers.length],[2,0,2]);
});

test('A refused cover image is retried once on the text alone, and a bad deep answer counts as a failed call that stores nothing',async()=>{
 const {db,sql}=database();const a=actor(input=>input.hashtags[0]==='aitools'?[reel(1)]:[]);
 await F.runFinder(db,ON,{now:DUE,known,runActor:a.run});
 let n=0;
 const run=await O.labelOutside(db,{TYPESAFE_API_KEY:'k'},{now:DUE,cap:20,cover:async()=>({data_base64:'AAAA',format:'jpeg'}),
  fetcher:async(url,init)=>{n++;const body=JSON.parse(init.body);if(body.assets)return new Response('image rejected',{status:400});return Response.json({model:'m',answers:{...LABEL_OK,...DEEP_OK},usage:{input_tokens:10}});}});
 assert.deepEqual([n,run.labeled,run.with_image],[2,1,0]);
 assert.equal(JSON.parse(sql.prepare("SELECT label FROM outside_labels WHERE id LIKE 'deep:%'").get().label).image,false);
 const second=database();await F.runFinder(second.db,ON,{now:DUE,known,runActor:actor(input=>input.hashtags[0]==='aitools'?[reel(1)]:[]).run});
 const bad=await O.labelOutside(second.db,{TYPESAFE_API_KEY:'k'},{now:DUE,cap:20,cover:async()=>null,fetcher:async()=>Response.json({model:'m',answers:LABEL_OK,usage:{input_tokens:10}})});
 assert.deepEqual([bad.labeled,bad.failed],[0,1]);
 assert.equal(second.sql.prepare('SELECT COUNT(*) n FROM outside_labels').get().n,0,'half an answer stores neither label');
});

test('Competitor posts get the same deep questions, only recent organic ones, most viewed first, inside the cap, under their own version',async()=>{
 const {db,sql}=database();const now=new Date('2026-11-15T16:00:00Z');
 const put=(id,over={})=>{const p={id,platform:'Instagram',creator:'rival',own:false,example:false,sponsored:false,published_at:'2026-11-10T12:00:00.000Z',views:1000,raw:{caption:'Caption of '+id},transcript:null,theme_tags:[],duration:30,...over};
  sql.prepare('INSERT INTO posts (id,account_id,published_at,url,format_class,payload) VALUES (?,?,?,?,?,?)').run(id,'a',p.published_at,'https://x/'+id,'other',JSON.stringify(p));};
 put('p-low',{views:500});put('p-high',{views:90000,transcript:'Stop using ChatGPT like this. Here is what to do instead.'});put('p-mid',{views:7000});
 put('p-own',{own:true});put('p-paid',{sponsored:true});put('p-old',{published_at:'2026-09-01T00:00:00.000Z'});put('p-empty',{raw:{},transcript:null});
 const rows=()=>readLabelRows(db);
 const j=jev();
 const first=await D.labelDeepPosts(db,{TYPESAFE_API_KEY:'k'},{now,cap:2,days:30,rows,fetcher:j.fetcher});
 assert.deepEqual([first.candidates,first.labeled,first.remaining,j.calls.length],[3,2,1,2],'own, paid, old and unreadable posts are not candidates');
 assert.deepEqual(Object.keys(j.calls[0].questions).sort(),['ai_tech','dropoff_risk','english','hook_type','owner_relevance','skit','talking_head'],'a post keeps its own label: only the deep questions are asked, drop-off too because this post has a transcript');
 assert.ok(!('dropoff_risk' in j.calls[1].questions),'the next post has no transcript, so drop-off is not asked');
 assert.equal(JSON.parse(sql.prepare("SELECT label FROM outside_labels WHERE id='deep:p-mid'").get().label).dropoff_missing,'needs a transcript');
 assert.match(j.calls[0].state.transcript,/Stop using ChatGPT/,'the most viewed goes first, with its transcript');
 assert.deepEqual(sql.prepare("SELECT id FROM outside_labels ORDER BY id").all().map(r=>r.id),['deep:p-high','deep:p-mid']);
 assert.equal(JSON.parse(sql.prepare("SELECT label FROM outside_labels WHERE id='deep:p-high'").get().label).v,D.DEEP_VERSION);
 // The page reads them back by post id; a post whose text changed since reads as not asked.
 assert.deepEqual(Object.keys(await O.readPostDeep(db,now)).sort(),['p-high','p-mid']);
 sql.prepare("UPDATE posts SET payload=json_set(payload,'$.raw.caption','A new caption') WHERE id='p-mid'").run();
 assert.deepEqual(Object.keys(await O.readPostDeep(db,now)),['p-high']);
 const second=await D.labelDeepPosts(db,{TYPESAFE_API_KEY:'k'},{now,cap:10,days:30,rows,fetcher:j.fetcher});
 assert.deepEqual([second.labeled,second.remaining,j.calls.length],[2,0,4],'the changed post and the one left over, nothing else');
 // No allowance, no key: nothing is asked.
 assert.equal((await D.labelDeepPosts(db,{TYPESAFE_API_KEY:'k'},{now,cap:0,days:30,rows,fetcher:j.fetcher})).ran,false);
 sql.prepare("UPDATE posts SET payload=json_set(payload,'$.raw.caption','Yet another caption') WHERE id='p-low'").run();
 assert.match((await D.labelDeepPosts(db,{},{now,cap:5,days:30,rows,fetcher:j.fetcher})).error,/TYPESAFE_API_KEY/);
 assert.equal(j.calls.length,4);
 // The post label's own version is untouched by any of this.
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM posts WHERE json_type(payload,'$.jev') IS NOT NULL").get().n,0);
});

test('The tick gives competitor posts only what the shared Jev allowance has left, and never runs the finder off its hour',async()=>{
 const {db,sql}=database();const now=new Date(DUE.getTime()+86400000);
 for(let i=0;i<30;i++){const id='p'+i,p={id,platform:'Instagram',creator:'rival',own:false,example:false,sponsored:false,published_at:new Date(now.getTime()-86400000).toISOString(),views:1000+i,raw:{caption:'Caption '+i},transcript:null,theme_tags:[],duration:30};
  sql.prepare('INSERT INTO posts (id,account_id,published_at,url,format_class,payload) VALUES (?,?,?,?,?,?)').run(id,'a',p.published_at,'https://x/'+id,'other',JSON.stringify(p));}
 const rows=()=>readLabelRows(db);
 const env={...ON,TYPESAFE_API_KEY:'k',DECODE_TIKTOK_ENABLED:'0'};
 const j=jev();
 // The post labeller used 33 of the 40 calls this tick: 7 are left, under the configured 20.
 const health=await O.decodeOutsideTick(db,env,now,{jev:{labeled_last_run:30,failed_last_run:3},rows,fetcher:j.fetcher});
 assert.equal(health.deep_posts.labeled,JEV_RUN_LIMIT-33);assert.equal(j.calls.length,7);
 assert.equal(health.finder.status,'not_due');
 // A full allowance leaves nothing; no post-run health or no rows asks nothing either.
 const before=j.calls.length;
 await O.decodeOutsideTick(db,env,now,{jev:{labeled_last_run:40,failed_last_run:0},rows,fetcher:j.fetcher});
 await O.decodeOutsideTick(db,env,now,{jev:null,rows,fetcher:j.fetcher});
 await O.decodeOutsideTick(db,env,now,{jev:{labeled_last_run:0,failed_last_run:0},fetcher:j.fetcher});
 assert.equal(j.calls.length,before);
 // An idle allowance is still bounded by the configured cap per tick.
 await O.decodeOutsideTick(db,env,now,{jev:{labeled_last_run:0,failed_last_run:0},rows,fetcher:j.fetcher});
 assert.equal(j.calls.length,before+O.outsideConfig.deep.posts_cap_per_run);
});

test('Drop-off is read only with a transcript, remake fit is never asked, and an old stored remake fit is kept but not shown',async()=>{
 const base={ai_tech:{type:'noul',noul:0.9},english:{type:'noul',noul:0.9},talking_head:{type:'noul',noul:0.8},skit:{type:'noul',noul:0.1},owner_relevance:{type:'noul',noul:0.8},hook_type:{type:'choice',choice:'secret_list',confidence:0.8}};
 const drop={dropoff_risk:{type:'choice',choice:'mid_slump',confidence:0.7}};
 const state=(transcript)=>({platform:'Instagram',caption:'c',hashtags:[],transcript,duration_seconds:30});
 const now=new Date('2026-11-15T12:00:00Z');
 const none=D.readDeepAnswers({model:'m',answers:base},state(null),false,now);
 assert.deepEqual([none.dropoff_risk,none.dropoff_confidence,none.dropoff_missing,'remake_fit' in none],[null,null,'needs a transcript',false]);
 assert.throws(()=>D.readDeepAnswers({model:'m',answers:base},state('Stop doing this. Do that.'),false,now),'a script on record needs its drop-off answer');
 const told=D.readDeepAnswers({model:'m',answers:{...base,...drop}},state('Stop doing this. Do that.'),false,now);
 assert.deepEqual([told.dropoff_risk,told.dropoff_confidence,told.dropoff_missing],['mid_slump',0.7,undefined]);
 assert.ok(!('dropoff_risk' in D.deepQuestions(null,{transcript:false})),'not asked without a script');
 assert.ok('dropoff_risk' in D.deepQuestions(null,{transcript:true})&&'dropoff_risk' in D.deepQuestions(null));
 assert.ok(!('remake_fit' in D.deepQuestions(null)),'never asked');
 // A label stored before this change keeps its remake fit in the row; the page view does not carry it.
 const legacy={...told,remake_fit:0.9};
 assert.equal(legacy.remake_fit,0.9);assert.ok(!('remake_fit' in D.deepView(legacy)));
});

test('Competitor posts waiting for a deep label hold a share of the tick, so a post backlog cannot starve them',async()=>{
 const {db,sql}=database();const now=new Date(DUE.getTime()+86400000);
 for(let i=0;i<100;i++){const id='p'+i,p={id,platform:'Instagram',creator:'rival',own:false,example:false,sponsored:false,published_at:new Date(now.getTime()-86400000).toISOString(),views:1000+i,raw:{caption:'Caption '+i},transcript:null,theme_tags:[],duration:30};
  sql.prepare('INSERT INTO posts (id,account_id,published_at,url,format_class,payload) VALUES (?,?,?,?,?,?)').run(id,'a',p.published_at,'https://x/'+id,'other',JSON.stringify(p));}
 const rows=()=>readLabelRows(db);
 const dcfg=O.outsideConfig;
 assert.equal(dcfg.deep.posts_reserved_per_run,8,'the shipped share');
 assert.equal(await O.deepPostsReserve(db,now,dcfg,rows),8,'100 wait: the whole share');
 assert.equal(await O.deepPostsReserve(db,now,O.readOutsideConfig({deep:{enabled:false}}),rows),0,'deep decode off holds nothing');
 assert.equal(await O.deepPostsReserve(db,now,O.readOutsideConfig({deep:{posts_reserved_per_run:0}}),rows),0);
 assert.equal(await O.deepPostsReserve(db,now,dcfg,async()=>[]),0,'nothing waits, nothing held');
 assert.equal(await O.outsideReserve(db,now,{rows}),8,'outsideReserve adds it to the outside share (none wait outside here)');
 assert.equal(await O.outsideReserve(db,now),0,'without rows (the backlog script) nothing is held');
 // The post labeller leaves the share, and the tick's deep step spends exactly it: 40 calls, both kinds progress.
 const L=await import('../lib/jev-labels.ts');
 const j=jev();
 const env={...ON,TYPESAFE_API_KEY:'k',DECODE_TIKTOK_ENABLED:'0'};
 const run=await L.labelBacklog(db,env,{now,fetcher:j.fetcher,rows,reserve:()=>O.outsideReserve(db,now,{rows})});
 assert.equal(run.labeled+run.failed,JEV_RUN_LIMIT-8,'posts used the cap less the deep share');
 const before=j.calls.length;
 const health=await O.decodeOutsideTick(db,env,now,{jev:{labeled_last_run:run.labeled,failed_last_run:run.failed},rows,fetcher:j.fetcher});
 assert.equal(health.deep_posts.labeled,8);assert.equal(j.calls.length-before,8);
 // Before the share existed, the same backlog took all 40 and left competitor posts none.
 const plain=database();
 for(const r of sql.prepare('SELECT id,account_id,published_at,url,format_class,payload FROM posts').all())plain.sql.prepare('INSERT INTO posts (id,account_id,published_at,url,format_class,payload) VALUES (?,?,?,?,?,?)').run(r.id,r.account_id,r.published_at,r.url,r.format_class,r.payload);
 const all=await L.labelBacklog(plain.db,env,{now,fetcher:jev().fetcher,rows:()=>readLabelRows(plain.db)});
 assert.equal(all.labeled+all.failed,JEV_RUN_LIMIT);
 const none=await O.decodeOutsideTick(plain.db,env,now,{jev:{labeled_last_run:all.labeled,failed_last_run:all.failed},rows:()=>readLabelRows(plain.db),fetcher:jev().fetcher});
 assert.equal(none,null,'no allowance left for competitor posts: the old starvation');
});

/* ---------------------------------------------------------------- the ranking */

const NOW='2026-11-15T12:00:00.000Z';
const vid=(id,over={})=>({id,creator:'c-'+id,platform:'Instagram',views:100000,likes:3000,publishedAt:'2026-11-14T12:00:00.000Z',screen:'kept',...over});

test('The shortlist ranks on views, likes and recency, and each part moves the order the way the page says',()=>{
 const base=S.rankParts(vid('a'),NOW);
 assert.equal(base.ageDays,1);assert.equal(base.likeRate,0.03);assert.equal(base.likeWeight,1);
 assert.ok(Math.abs(base.score-100000*0.5**(1/S.RECENCY_HALF_LIFE_DAYS))<1e-6);
 // More views, same age and like rate: higher.
 assert.ok(S.rankParts(vid('b',{views:200000,likes:6000}),NOW).score>base.score);
 // Same views, older: lower, by half per half-life.
 const old=S.rankParts(vid('c',{publishedAt:'2026-11-04T12:00:00.000Z'}),NOW);
 assert.ok(Math.abs(old.score/base.score-0.5)<1e-9,'ten days older is half the weight');
 // Same views, better liked: higher; the weight is bounded both ways.
 assert.ok(S.rankParts(vid('d',{likes:4500}),NOW).score>base.score);
 assert.equal(S.rankParts(vid('e',{likes:90000}),NOW).likeWeight,S.LIKE_WEIGHT_RANGE[1]);
 assert.equal(S.rankParts(vid('f',{likes:10}),NOW).likeWeight,S.LIKE_WEIGHT_RANGE[0]);
 const list=S.shortlist([vid('old',{publishedAt:'2026-10-20T12:00:00.000Z',views:300000,likes:9000}),vid('fresh',{views:120000,likes:3600}),vid('liked',{views:100000,likes:5000}),vid('plain')],NOW);
 assert.deepEqual(list.kept.map(r=>r.video.id),['liked','fresh','plain','old'],'a 26-day-old 300k video sits under a day-old 100k one');
});

test('Unknown stays unknown in the ranking: hidden likes are neutral, a hidden view count is listed last, and neither is treated as zero',()=>{
 const hiddenLikes=S.rankParts(vid('a',{likes:null}),NOW);
 assert.equal(hiddenLikes.likeRate,null);assert.equal(hiddenLikes.likeWeight,1,'no reward and no penalty for a hidden like count');
 assert.equal(hiddenLikes.score,S.rankParts(vid('b'),NOW).score);
 const hiddenViews=S.rankParts(vid('c',{views:null}),NOW);
 assert.equal(hiddenViews.score,null);assert.equal(hiddenViews.likeRate,null);
 assert.equal(S.rankParts(vid('d',{publishedAt:'not a date'}),NOW).score,null);
 assert.equal(S.likeRate(0,0),null,'zero views is not a 0% like rate');
 const list=S.shortlist([vid('no-views',{views:null}),vid('tiny',{views:10,likes:0}),vid('big')],NOW);
 assert.deepEqual(list.kept.map(r=>r.video.id),['big','tiny','no-views']);
});

test('Jev decides who is on the list, not where: kept and unsure are separate, dropped and unchecked are counted and never listed',()=>{
 const list=S.shortlist([vid('k1'),vid('u1',{screen:'unsure',views:900000}),vid('d1',{screen:'dropped',views:5000000}),vid('n1',{screen:null,views:8000000}),vid('k2',{views:50000})],NOW);
 assert.deepEqual(list.kept.map(r=>r.video.id),['k1','k2']);assert.deepEqual(list.unsure.map(r=>r.video.id),['u1']);
 assert.deepEqual([list.dropped,list.unchecked],[1,1]);
});

test('"Times their usual" appears only once a creator has enough other stored videos, and is null until then',()=>{
 const of=(n,over={})=>Array.from({length:n},(_,i)=>vid('m'+i,{creator:'Maker',views:10000*(i+1),...over}));
 // Four videos: each has three others, one short of the minimum.
 const few=S.creatorUsuals(of(S.MIN_CREATOR_VIDEOS));
 assert.deepEqual([...few.values()].map(u=>[u.usual,u.multiple,u.others]),Array(4).fill([null,null,3]));
 // Five: each is measured against the median of the other four, never against itself.
 const five=of(5),u=S.creatorUsuals(five);
 assert.deepEqual(u.get('m4'),{usual:25000,others:4,multiple:2},'50,000 against the median of 10k, 20k, 30k, 40k');
 assert.deepEqual(u.get('m0'),{usual:35000,others:4,multiple:10000/35000});
 // A video with no view count neither gets a multiple nor counts toward anyone's usual.
 const hidden=S.creatorUsuals([...of(4),vid('h',{creator:'Maker',views:null})]);
 assert.deepEqual(hidden.get('h'),{usual:25000,others:4,multiple:null});
 assert.equal(hidden.get('m0').usual,null,'the hidden one is not a fourth "other"');
 // Handles are compared without case, and a handle on another platform is another creator.
 assert.equal(S.creatorUsuals([...of(4),vid('x',{creator:'maker',views:60000})]).get('x').multiple,60000/25000);
 assert.equal(S.creatorUsuals([...of(4),vid('y',{creator:'Maker',platform:'TikTok'})]).get('y').usual,null);
 // Dropped and unchecked videos still say what a creator's reach usually is.
 const mixed=S.shortlist([...of(4,{screen:'dropped'}),vid('z',{creator:'Maker',views:100000})],NOW);
 assert.equal(mixed.kept[0].usual.multiple,4);
});

test('Creators the sweeps turned up are listed with what is stored for them, the ones with a kept video first',()=>{
 const t=S.trackedCreators([vid('a',{creator:'One',views:500000,screen:'dropped'}),vid('b',{creator:'Two',views:20000}),vid('c',{creator:'two',views:40000,screen:null,publishedAt:'2026-11-15T00:00:00.000Z'}),vid('d',{creator:'Three',views:null,screen:'unsure'})]);
 assert.deepEqual(t.map(c=>[c.creator,c.videos,c.kept,c.top,c.usual,c.latest]),[['Two',2,1,40000,null,'2026-11-15T00:00:00.000Z'],['One',1,0,500000,null,'2026-11-14T12:00:00.000Z'],['Three',1,0,null,null,'2026-11-14T12:00:00.000Z']]);
});

/* ---------------------------------------------------------------- freshness (2026-11-25) */

test('Freshness: the sweep searches recent reels by hashtag, the keyword mode is still one setting away, and each sweep records how many of its reels were new',async()=>{
 // The actor's public input has no date or sort field, so the mode is the only lever: hashtag mode sends no keywordSearch and no spaces.
 assert.deepEqual(F.finderInput(cfg,['ai tools','vibe coding']),{hashtags:['aitools','vibecoding'],resultsType:'reels',resultsLimit:30});
 const kw=F.readFinderConfig({enabled:true,keywords:['ai tools'],search_mode:'keyword'});
 assert.deepEqual(F.finderInput(kw,['ai tools']),{hashtags:['ai tools'],keywordSearch:true,resultsType:'reels',resultsLimit:30});
 assert.equal(F.readFinderConfig({enabled:true,keywords:['ai tools'],search_mode:'anything else'}).search_mode,'hashtag','an unknown mode is the default, not a third mode');
 assert.equal(F.readFinderConfig({}).max_age_days,30,'a reel older than the 31 days Decode reads would be bought and never shown');
 // The price is the same in both modes: the same reels asked for.
 assert.equal(F.finderEstimate({...cfg,search_mode:'keyword'},0.25).total_usd,F.finderEstimate(cfg,0.25).total_usd);
 // A sweep's record: the mode, and how many stored reels were posted in the last 14 days (the figure that shows the buy was new).
 const {db}=database();
 const a=actor(i=>i.hashtags[0]==='aitools'?[reel(1,{timestamp:new Date(DUE.getTime()-2*86400000).toISOString()}),reel(2,{timestamp:new Date(DUE.getTime()-20*86400000).toISOString()})]:[]);
 const run=await F.runFinder(db,ON,{now:DUE,known,runActor:a.run});
 assert.deepEqual([run.search_mode,run.fresh_14d,run.stored],['hashtag',1,2]);
 // The row's echo is the tag, and it is matched back to the term as written in the config.
 const found=(await O.readOutside(db,{now:DUE})).map(v=>v.found_by);
 assert.deepEqual(found.sort(),['Instagram search: ai tools','Instagram search: ai tools']);
});

test('Freshness: Decode\'s outside list comes back newest first, and the hourly labeller asks about the newest videos first',async()=>{
 const rows=[{id:'a',published_at:'2026-11-01T00:00:00Z'},{id:'c',published_at:'2026-11-14T00:00:00Z'},{id:'b',published_at:'2026-11-14T00:00:00Z'},{id:'bad',published_at:'nope'},{id:'d',published_at:'2026-11-10T00:00:00Z'}];
 assert.deepEqual(O.newestFirst(rows).map(r=>r.id),['b','c','d','a','bad'],'newest first, ties by id, an unreadable date last (unknown is not new)');
 // Through the real reader: a stored older reel and a newer one come back in that order whatever the order they were stored in.
 const {db}=database();
 const a=actor(i=>i.hashtags[0]==='aitools'?[reel(1,{timestamp:'2026-11-05T12:00:00.000Z'}),reel(2,{timestamp:'2026-11-14T12:00:00.000Z'}),reel(3,{timestamp:'2026-11-09T12:00:00.000Z'})]:[]);
 await F.runFinder(db,ON,{now:DUE,known,runActor:a.run});
 assert.deepEqual((await O.readOutside(db,{now:DUE})).map(v=>v.creator),['stranger2','stranger3','stranger1']);
 // The labeller takes the newest first: with room for one call, the 14 November reel is the one asked, not the one with the most views.
 const j=jev();
 const r=await O.labelOutside(db,{TYPESAFE_API_KEY:'k'},{now:DUE,cap:1,fetcher:j.fetcher,cover:async()=>null,known});
 assert.equal(r.labeled,1);
 assert.match(JSON.stringify(j.calls[0]),/number 2 is free/);
});

test('Freshness: a fresh-first shortlist orders by age band, then opened-or-not, then score; a window cuts by publish day and never lists an unknown date',()=>{
 const day=n=>new Date(Date.parse(NOW)-n*86400000).toISOString();
 const v=[vid('old-huge',{views:9000000,publishedAt:day(20)}),vid('week',{views:200000,publishedAt:day(6)}),vid('new',{views:20000,publishedAt:day(1)}),vid('new-big',{views:90000,publishedAt:day(2)}),vid('nodate',{views:5000000,publishedAt:'?'})];
 const plain=S.shortlist(v,NOW).kept.map(r=>r.video.id);
 assert.deepEqual([plain[0],plain.at(-1)],['old-huge','nodate'],'without the option the order is the score alone, as before: the old hit leads');
 assert.deepEqual(S.shortlist(v,NOW,{fresh:true}).kept.map(r=>r.video.id),['new-big','new','week','old-huge','nodate']);
 assert.deepEqual(S.shortlist(v,NOW,{fresh:true,seen:new Set(['new-big'])}).kept.map(r=>r.video.id).slice(0,2),['new','new-big'],'opened goes after unopened inside the band');
 assert.deepEqual(S.shortlist(v,NOW,{fresh:true,seen:new Set(['new','new-big'])}).kept.map(r=>r.video.id).slice(2,3),['week'],'but never behind an older band');
 const windowed=S.shortlist(v,NOW,{fresh:true,within:x=>S.isFresh(x.publishedAt,NOW,14)});
 assert.deepEqual(windowed.kept.map(r=>r.video.id),['new-big','new','week'],'the 20 day old hit and the video with no date are outside 14 days');
 assert.deepEqual([S.isFresh('?',NOW,30),S.isFresh(day(-1),NOW,30),S.isFresh(day(29),NOW,30)],[false,false,true],'unknown and future are never fresh');
 assert.deepEqual([null,0,3,3.1,7,14,15].map(S.freshBand),[4,0,0,1,1,2,3]);
 assert.deepEqual([S.DEFAULT_FRESH_DAYS,...S.FRESH_WINDOWS],[14,7,14,30]);
});
