// Owner-started scrapes: lib/collect.ts and the ownerConfirmed path through lib/apify-budget.ts.
//
// This is the one dashboard button that spends money on collection, so the tests pin the ways it
// could overspend: a quote that is not what gets charged, a price that rose between quote and click,
// a run started without Apify's own charge ceiling, and a freeze bypass that also skipped the caps.
// Every test drives a stub fetch; nothing here reaches Apify.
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

const {COLLECT_TARGETS,quoteCollection,startCollection,windowedInput,collectionStatus}=await import('../lib/collect.ts');
const {reservePaidRun,cycleSpend}=await import('../lib/apify-budget.ts');

function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 const db={prepare(query){return {bind(...values){return statement(query,values);},...statement(query,[])};},async batch(statements){return statements.map(s=>s.run());}};
 function statement(query,values){return {async all(){return {results:sql.prepare(query).all(...values)};},async first(){return sql.prepare(query).get(...values)??null;},run(){const result=sql.prepare(query).run(...values);return {meta:{changes:Number(result.changes)}};}};}
 return {db,sql};
}

const NOW=new Date('2026-09-28T18:00:00Z');
const env={APIFY_TOKEN:'t',APIFY_TASK_IG_OWN:'igown',APIFY_TASK_TT_OWN:'ttown',APIFY_TASK_YT_OWN:'ytown',APIFY_TASK_FB_OWN:'fbown',APIFY_TASK_IG_COMPETITORS:'igcomp',APIFY_TASK_TT_COMPETITORS:'ttcomp',APIFY_RUN_MAX_USD:'0.25',APIFY_CYCLE_BUDGET_USD:'4.50'};
// What each task's last run returned and cost, as Apify would report it.
const LAST={igown:[11,0.0055],ttown:[150,0.045],ytown:[7,0.028],fbown:[13,0.066],igcomp:[139,0.068],ttcomp:[300,0.09]};

/** A stub Apify: records every call, answers run metadata, and starts runs. */
function apify(){
 const calls=[];
 const fetch=async(url,init={})=>{
  const u=new URL(String(url));calls.push({url:u,method:init.method??'GET',body:init.body?JSON.parse(init.body):null});
  const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
  let m;
  if((m=u.pathname.match(/actor-tasks\/(\w+)\/runs\/last$/)))return json({data:{usageTotalUsd:LAST[m[1]][1],defaultDatasetId:'ds-'+m[1]}});
  if((m=u.pathname.match(/datasets\/ds-(\w+)$/)))return json({data:{itemCount:LAST[m[1]][0]}});
  if((m=u.pathname.match(/actor-tasks\/(\w+)\/runs$/))&&init.method==='POST')return json({data:{id:'run'+m[1].padEnd(8,'x'),status:'READY'}},201);
  if((m=u.pathname.match(/actor-tasks\/(\w+)$/)))return json({data:{name:m[1],input:{startUrls:['https://x/'+m[1]],maxItems:50,until:'2026-09-21'}}});
  if((m=u.pathname.match(/actor-runs\/(\w+)$/)))return json({data:{status:'SUCCEEDED',usageTotalUsd:0.004,chargedEventCounts:{result:3},finishedAt:NOW.toISOString()}});
  return json({error:{message:'unexpected '+u.pathname}},404);
 };
 return {calls,fetch};
}

async function withFetch(stub,fn){const real=globalThis.fetch;globalThis.fetch=stub.fetch;try{return await fn();}finally{globalThis.fetch=real;}}

function seedPosts(sql,account,count,daysBack){
 const insert=sql.prepare("INSERT INTO posts (id,account_id,published_at,url,format_class,payload) VALUES (?,?,?,?,'missing','{}')");
 for(let i=0;i<count;i++)insert.run(account+':'+i,account,new Date(NOW.getTime()-(i%daysBack)*86400000).toISOString(),'https://x/'+i);
}

test('every target reads a task env key the Worker actually sets',()=>{
 for(const t of COLLECT_TARGETS)assert.match(t.taskEnv,/^APIFY_TASK_(IG|TT|YT|FB)_(OWN|COMPETITORS)$/);
 assert.equal(new Set(COLLECT_TARGETS.map(t=>t.key)).size,COLLECT_TARGETS.length);
});

test('a quote prices each task from its last run and predicts a week of posts, not the back catalog',async()=>{
 const {db,sql}=database();
 seedPosts(sql,'your_handle-Instagram',30,30);
 const q=await withFetch(apify(),()=>quoteCollection(db,env,7,{now:NOW}));
 const ig=q.targets.find(t=>t.key==='ig-own');
 assert.equal(ig.perPostUsd,0.0055/11);
 // 1 post a day for 7 days, padded: a small, windowed number rather than the 187-post back catalog.
 assert.ok(ig.expectedPosts>=7&&ig.expectedPosts<=12,'expected about a week of posts, got '+ig.expectedPosts);
 assert.ok(ig.quoteUsd>=0.01&&ig.quoteUsd<=0.02);
 assert.ok(q.targets.every(t=>t.windowed),'every task, TikTok included, is limited by date');
 assert.equal(q.cycleLeftUsd,4.5);
});

test('a longer range costs more, and a quote over the per-run limit is blocked, not shrunk',async()=>{
 const {db,sql}=database();
 seedPosts(sql,'your_handle-YouTube',60,30);
 const week=await withFetch(apify(),()=>quoteCollection(db,env,7,{now:NOW}));
 const quarter=await withFetch(apify(),()=>quoteCollection(db,env,90,{now:NOW}));
 const w=week.targets.find(t=>t.key==='yt-own'),q=quarter.targets.find(t=>t.key==='yt-own');
 assert.ok(q.quoteUsd>w.quoteUsd);
 assert.equal(w.blocked,null);
 assert.match(q.blocked,/per-run limit/);
});

test('a missing task env is reported, never priced at zero and started',async()=>{
 const {db}=database();
 const q=await withFetch(apify(),()=>quoteCollection(db,{...env,APIFY_TASK_FB_OWN:''},7,{now:NOW}));
 assert.match(q.targets.find(t=>t.key==='fb-own').blocked,/APIFY_TASK_FB_OWN/);
});

test('windowedInput changes only the date filter and raises, never lowers, the row cap',()=>{
 const ig=COLLECT_TARGETS.find(t=>t.key==='ig-own'),yt=COLLECT_TARGETS.find(t=>t.key==='yt-own'),tt=COLLECT_TARGETS.find(t=>t.key==='tt-own');
 const saved={startUrls:['a'],maxItems:50,until:'2026-09-21',deliverMode:'perPost'};
 const wide=windowedInput(ig,saved,5,100,NOW);
 assert.equal(wide.until,'2026-09-23');
 assert.equal(wide.maxItems,200);
 assert.equal(wide.deliverMode,'perPost');
 assert.equal(windowedInput(ig,saved,7,5,NOW).maxItems,50,'a small window keeps the saved cap');
 assert.equal(windowedInput(yt,{maxResultsShorts:30},14,10,NOW).oldestPostDate,'14 days');
 assert.deepEqual(windowedInput(tt,{profiles:['b'],resultsPerPage:30,oldestPostDateUnified:'7 days'},3,5,NOW),{profiles:['b'],resultsPerPage:30,oldestPostDateUnified:'3 days'});
 assert.equal(saved.until,'2026-09-21','the saved input object is not mutated');
});

test('starting charges at most the quote: each run carries maxTotalChargeUsd and the budget reserves it',async()=>{
 const {db,sql}=database();
 seedPosts(sql,'your_handle-Instagram',30,30);
 const stub=apify();
 const quote=await withFetch(stub,()=>quoteCollection(db,env,14,{now:NOW}));
 const ig=quote.targets.find(t=>t.key==='ig-own');
 const result=await withFetch(stub,()=>startCollection(db,env,{days:14,keys:['ig-own'],acceptedTotalUsd:ig.quoteUsd},{now:NOW}));
 assert.equal(result.error,null);
 assert.equal(result.started.length,1);
 assert.ok(result.started[0].runId);
 const start=stub.calls.find(c=>c.method==='POST');
 assert.equal(start.url.searchParams.get('maxTotalChargeUsd'),ig.quoteUsd.toFixed(2));
 assert.equal(start.body.until,'2026-09-14');
 assert.deepEqual(start.body.startUrls,['https://x/igown'],'the saved profile list is sent unchanged');
 const spend=await cycleSpend(db,NOW);
 assert.equal(spend.spent_usd,ig.quoteUsd);
});

test('the freeze does not block an owner-confirmed scrape, but automation stays frozen',async()=>{
 const {db}=database();
 const frozen={...env,APIFY_PAID_FREEZE_UNTIL:'2026-10-06T00:00:00Z'};
 assert.equal((await reservePaidRun(db,frozen,{actor:'x',maxChargeUsd:0.05,now:NOW})).ok,false);
 assert.equal((await reservePaidRun(db,frozen,{actor:'x',maxChargeUsd:0.05,now:NOW,ownerConfirmed:true})).ok,true);
});

test('an owner-confirmed scrape still obeys the per-run and per-cycle ceilings',async()=>{
 const {db}=database();
 const over=await reservePaidRun(db,env,{actor:'x',maxChargeUsd:0.30,now:NOW,ownerConfirmed:true});
 assert.equal(over.ok,false);assert.match(over.reason,/per-run ceiling/);
 const tight={...env,APIFY_CYCLE_BUDGET_USD:'0.10'};
 assert.equal((await reservePaidRun(db,tight,{actor:'x',maxChargeUsd:0.08,now:NOW,ownerConfirmed:true})).ok,true);
 const out=await reservePaidRun(db,tight,{actor:'x',maxChargeUsd:0.05,now:NOW,ownerConfirmed:true});
 assert.equal(out.ok,false);assert.match(out.reason,/budget/);
});

test('a price that rose since the owner looked starts nothing and returns the new quote',async()=>{
 const {db,sql}=database();
 seedPosts(sql,'your_handle-Instagram',30,30);
 const stub=apify();
 const result=await withFetch(stub,()=>startCollection(db,env,{days:7,keys:['ig-own','yt-own'],acceptedTotalUsd:0.01},{now:NOW}));
 assert.match(result.error,/price changed/);
 assert.ok(result.requote);
 assert.equal(stub.calls.filter(c=>c.method==='POST').length,0,'no run was started');
 assert.equal((await cycleSpend(db,NOW)).spent_usd,0,'nothing was reserved');
});

test('a blocked target in the selection refuses the whole request before any spend',async()=>{
 const {db,sql}=database();
 seedPosts(sql,'your_handle-YouTube',60,30);
 const stub=apify();
 const result=await withFetch(stub,()=>startCollection(db,env,{days:90,keys:['yt-own'],acceptedTotalUsd:5},{now:NOW}));
 assert.match(result.error,/per-run limit/);
 assert.equal(stub.calls.filter(c=>c.method==='POST').length,0);
});

test('status reads only runs this dashboard started, and records how they ended',async()=>{
 const {db,sql}=database();
 seedPosts(sql,'your_handle-Instagram',30,30);
 const stub=apify();
 const q=await withFetch(stub,()=>quoteCollection(db,env,7,{now:NOW}));
 const {started}=await withFetch(stub,()=>startCollection(db,env,{days:7,keys:['ig-own'],acceptedTotalUsd:q.targets.find(t=>t.key==='ig-own').quoteUsd},{now:NOW}));
 const states=await withFetch(stub,()=>collectionStatus(db,env,[started[0].runId,'someoneElsesRun1','bad id!']));
 assert.equal(states.length,1);
 assert.equal(states[0].status,'SUCCEEDED');
 const row=sql.prepare('SELECT status,detail FROM daily_jobs WHERE id=?').get('collect:'+started[0].runId);
 assert.equal(row.status,'succeeded');
 assert.equal(JSON.parse(row.detail).usd,0.004);
});

test('an unreadable spend ledger leaves nothing to spend: the quote says unknown and starting is refused before Apify',async()=>{
 const {db,sql}=database();
 sql.prepare("INSERT INTO daily_jobs (id,status,started_at,detail) VALUES (?,'running',?,?)").run('apify:cycle:2026-09-06',NOW.toISOString(),'not json');
 const stub=apify();
 const quote=await withFetch(stub,()=>quoteCollection(db,env,7,{now:NOW}));
 assert.equal(quote.cycleSpentUsd,null,'unknown spend is null, never $0');
 assert.equal(quote.cycleLeftUsd,0,'an unreadable ledger never unlocks the budget');
 assert.match(quote.cycleSpentReason,/unreadable/);
 const before=stub.calls.length;
 const result=await withFetch(stub,()=>startCollection(db,env,{days:7,keys:['ig-own'],acceptedTotalUsd:1},{now:NOW}));
 assert.equal(result.started.length,0);assert.match(result.error,/spend is unknown/);
 assert.ok(!stub.calls.slice(before).some(c=>c.method==='POST'),'no run was started');
});
