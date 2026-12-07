// One copy of the paid plumbing (lane W3b, part 4): one actor-run helper, one charge-ceiling rule, one claim and one
// counter for daily_jobs, and one error mapping for every Apify call. The transcript paths' requests, ceilings, ledgers
// and claims are pinned whole by tests/transcribe-golden.test.mjs; these pin the shared pieces and the dead-key message.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import * as Api from '../lib/apify.ts';
import {claimJob,claimCounter} from '../lib/daily-jobs.ts';
import {APIFY_KEY_REJECTED} from '../lib/apify-key.ts';
import {chargeCeiling as transcriptCeiling,COST_PER_VIDEO_USD,DEFAULT_MAX_CHARGE_USD,runActor} from '../lib/transcripts.ts';
import {chargeCeiling as searchCeiling,COST_PER_RESULT_USD,MIN_CHARGE_USD,runSearchActor} from '../lib/outside-posts.ts';

function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 const statement=(query,values)=>({bind(...v){return statement(query,v);},async first(){return sql.prepare(query).get(...values)??null;},async run(){const r=sql.prepare(query).run(...values);return {meta:{changes:Number(r.changes)}};}});
 return {db:{prepare:q=>statement(q,[])},sql};
}
async function withFetch(fn,body){const original=globalThis.fetch;globalThis.fetch=fn;try{return await body();}finally{globalThis.fetch=original;}}

test('both charge ceilings are the old formulas, item for item',()=>{
 const old=(per,n,floor)=>Math.max(floor,Math.ceil(Math.max(1,n)*per*2*1000)/1000);
 for(const n of [0,1,2,3,7,13,25,30,50,100,357]){
  for(const p of ['Instagram','TikTok']){
   assert.equal(transcriptCeiling(p,n),old(COST_PER_VIDEO_USD[p],n,DEFAULT_MAX_CHARGE_USD),`${p} transcripts ${n}`);
   assert.equal(searchCeiling(p,n),old(COST_PER_RESULT_USD[p],n,MIN_CHARGE_USD),`${p} search ${n}`);
  }
 }
 assert.equal(transcriptCeiling('Instagram',13),0.182);assert.equal(searchCeiling('TikTok',30),0.12);
});

test('runActor and runSearchActor send the same three requests they always did, through one helper',async()=>{
 for(const [call,start,limit] of [
  [()=>runActor('a~b',{videos:['u']},'tok',undefined,undefined,{maxChargeUsd:0.07,items:4}),'/v2/acts/a~b/runs?timeout=120&maxTotalChargeUsd=0.07','limit=4'],
  [()=>runSearchActor('c~d',{hashtags:['x']},'tok',{maxChargeUsd:0.12,items:0}),'/v2/acts/c~d/runs?timeout=180&maxTotalChargeUsd=0.12','limit=1']
 ]){
  const seen=[];
  const rows=await withFetch(async(url,init)=>{const u=new URL(url);seen.push([init.method,u.pathname+u.search,init.headers]);
   if(init.method==='POST')return Response.json({data:{id:'r1',status:'RUNNING',defaultDatasetId:'d1'}});
   if(u.pathname.includes('actor-runs'))return Response.json({data:{id:'r1',status:'SUCCEEDED',defaultDatasetId:'d1'}});
   return Response.json([{n:1}]);},call);
  assert.deepEqual(seen.map(s=>s.slice(0,2)),[['POST',start],['GET','/v2/actor-runs/r1?waitForFinish=60'],['GET','/v2/datasets/d1/items?clean=true&'+limit]]);
  assert.deepEqual(seen[0][2],{Authorization:'Bearer tok','Content-Type':'application/json',Accept:'application/json'});
  assert.ok(Array.isArray(rows)?rows.length===1:rows.rows.length===1);
 }
});

test('a pending run keeps each caller\'s own words, and the token never reaches an error',async()=>{
 const pending=async()=>Response.json({data:{id:'r',status:'RUNNING',defaultDatasetId:'d'}});
 await assert.rejects(withFetch(pending,()=>runActor('a',{},'tok',undefined,undefined,{waits:0})),/^Error: Transcript run is still pending/);
 await assert.rejects(withFetch(pending,()=>runSearchActor('a',{},'tok',{maxChargeUsd:0.01,items:1,waits:0})),/^Error: Search run is still pending/);
 const leaky=async()=>Response.json({error:{type:'bad tok here'}},{status:400});
 await assert.rejects(withFetch(leaky,()=>runActor('a',{},'tok')),e=>e.message==='Apify actor a returned HTTP 400: bad [redacted] here');
});

test('every Apify call reads a dead key the same way',async()=>{
 const dead=async()=>({ok:false,status:401,json:async()=>({error:{message:'user-or-token-not-found',type:'user-or-token-not-found'}})});
 const calls=[()=>Api.lastSucceededRun('t','k'),()=>Api.datasetItems('d','k'),()=>Api.taskInput('t','k'),()=>Api.putTaskInput('t','k',{}),()=>Api.startTaskRun('t','k',{},0.1),()=>Api.runState('r','k'),
  ()=>runActor('a',{},'k'),()=>runSearchActor('a',{},'k',{maxChargeUsd:0.01,items:1})];
 for(const call of calls)await assert.rejects(withFetch(dead,call),e=>e.message===APIFY_KEY_REJECTED,String(call));
 // Other statuses keep each call's own message.
 const down=async()=>({ok:false,status:503,json:async()=>({})});
 await assert.rejects(withFetch(down,()=>Api.datasetItems('d','k')),/Apify dataset d returned HTTP 503/);
 await assert.rejects(withFetch(down,()=>Api.taskInput('t','k')),/Apify task t returned HTTP 503/);
});

test('lastRunUnitCost reads the last run and its dataset once each, and any failure is unknown, not an error',async()=>{
 const seen=[];
 const ok=async(url)=>{seen.push(new URL(url).pathname);return url.includes('/runs/last')?Response.json({data:{usageTotalUsd:0.3,defaultDatasetId:'d'}}):Response.json({data:{itemCount:60}});};
 assert.deepEqual(await withFetch(ok,()=>Api.lastRunUnitCost('t','k')),{perItem:0.005,items:60});
 assert.deepEqual(seen,['/v2/actor-tasks/t/runs/last','/v2/datasets/d']);
 for(const status of [401,404,500])assert.equal(await withFetch(async()=>({ok:false,status,json:async()=>({})}),()=>Api.lastRunUnitCost('t','k')),null,String(status));
 assert.equal(await withFetch(async(url)=>url.includes('/runs/last')?Response.json({data:{defaultDatasetId:'d'}}):Response.json({data:{itemCount:5}}),()=>Api.lastRunUnitCost('t','k')),null,'no usage figure is unknown');
});

test('claimJob: the first caller wins, later ones learn they lost, and the row carries what was given',async()=>{
 const {db,sql}=database();
 assert.equal(await claimJob(db,{id:'j',status:'running',startedAt:'2026-11-13T00:00:00Z'}),true);
 assert.equal(await claimJob(db,{id:'j',status:'succeeded',startedAt:'2026-11-13T01:00:00Z',detail:'{}'}),false);
 assert.deepEqual({...sql.prepare('SELECT status,started_at,finished_at,detail FROM daily_jobs WHERE id=?').get('j')},{status:'running',started_at:'2026-11-13T00:00:00Z',finished_at:null,detail:null});
 assert.equal(await claimJob(db,{id:'k',status:'succeeded',startedAt:'a',finishedAt:'b',detail:'{"x":1}'}),true);
 assert.deepEqual({...sql.prepare('SELECT status,started_at,finished_at,detail FROM daily_jobs WHERE id=?').get('k')},{status:'succeeded',started_at:'a',finished_at:'b',detail:'{"x":1}'});
});

test('claimCounter grants whole requests, narrows to what is left, and never passes the ceiling',async()=>{
 const {db}=database();const now=new Date('2026-11-13T12:00:00Z');
 assert.equal(await claimCounter(db,'c',25,10,now),10);
 assert.equal(await claimCounter(db,'c',25,10,now),10);
 assert.equal(await claimCounter(db,'c',25,10,now),5,'narrowed to the remainder');
 assert.equal(await claimCounter(db,'c',25,1,now),0);
 for(const [limit,want] of [[0,1],[25,0],[NaN,1],[25,NaN]])assert.equal(await claimCounter(db,'d',limit,want,now),0);
});
