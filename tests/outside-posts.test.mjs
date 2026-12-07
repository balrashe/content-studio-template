// Outside posts: the helpers Decode's outside videos and Hot now share for `discovered_posts`.
//
// The field mapping is pinned against real clockworks/free-tiktok-scraper output captured on
// 2026-09-08 in tests/fixtures/outside-tiktok-samples.json, so an actor that renames a key fails
// the build instead of quietly reporting every view count as unavailable. The end-to-end paid
// search is covered in tests/decode-outside.test.mjs.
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

const {
 readTikTokRow,dedupe,watchKey,buildWatchlist,storeDiscovered,runSearchActor,termEchoOf,normaliseUrl,
 dayIndexOf,chargeCeiling,COST_PER_RESULT_USD,NO_BASELINE_REASON,actors
}=await import('../lib/outside-posts.ts');

const samples=JSON.parse(readFileSync(new URL('./fixtures/outside-tiktok-samples.json',import.meta.url),'utf8'));
const TERM={term:'aitools',kind:'hashtag',theme:'ai-tools'};
const AT='2026-09-08T13:00:00.000Z';

function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 const db={prepare(query){return {bind(...values){return statement(query,values);},...statement(query,[])};},async batch(statements){sql.exec('BEGIN');try{const results=statements.map(s=>s.run());sql.exec('COMMIT');return results;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 function statement(query,values){return {async all(){return {results:sql.prepare(query).all(...values)};},async first(){return sql.prepare(query).get(...values)??null;},run(){const r=sql.prepare(query).run(...values);return {meta:{changes:Number(r.changes)}};}};}
 return {db,sql};
}

const post=over=>({
 id:'tiktok:1',platform:'TikTok',handle:'someone',author_name:null,author_id:null,author_followers:null,
 url:'https://www.tiktok.com/@someone/video/1',published_at:'2026-09-01T00:00:00.000Z',observed_at:AT,
 views:1000,likes:10,comments:1,saves:null,shares:null,duration:30,caption:'x',hashtags:[],theme:null,theme_id:null,
 sponsored:false,sponsored_reason:null,search_term:'aitools',search_kind:'hashtag',actor:'a',run_id:null,
 missing_reason:NO_BASELINE_REASON,raw:{},...over});

test('the charge ceiling always covers the measured price of what the run asked for',()=>{
 for(const platform of ['Instagram','TikTok'])for(const items of [1,5,12,60]){
  assert.ok(chargeCeiling(platform,items)>=items*COST_PER_RESULT_USD[platform],`${platform} ceiling too low for ${items} items`);
 }
 assert.ok(chargeCeiling('TikTok',1)>=0.01,'Apify rejects a ceiling that divides to under one result');
});

test('the studio time day index advances once per local day',()=>{
 const late=dayIndexOf(new Date('2026-09-08T03:30:00.000Z'));   // 2026-09-07 23:30 studio time
 const next=dayIndexOf(new Date('2026-09-08T05:30:00.000Z'));   // 2026-09-08 01:30 studio time
 assert.equal(next-late,1);
});

test('a real TikTok hashtag result maps onto every field the table stores',()=>{
 const read=readTikTokRow(samples.tiktok_hashtag[1],TERM,AT,'run2');
 assert.equal(read.ok,true);
 const p=read.post;
 assert.equal(p.id,'tiktok:3238928873149463060');
 assert.equal(p.handle,'outside_creator_f');
 assert.equal(p.url,'https://www.tiktok.com/@outside_creator_f/video/3238928873149463060');
 assert.equal(p.views,100000);
 assert.equal(p.likes,75000);
 assert.equal(p.comments,400);
 assert.equal(p.saves,45000);
 assert.equal(p.shares,1500);
 assert.equal(p.author_followers,2500);
 assert.equal(p.duration,70);
 assert.equal(p.published_at,'2026-06-09T17:15:00.000Z');
 assert.equal(p.actor,actors.TikTok);
});

test('keyword results map exactly as hashtag results do',()=>{
 const p=readTikTokRow(samples.tiktok_keyword[0],{term:'claude code tutorial',kind:'keyword',theme:null},AT).post;
 assert.match(p.id,/^tiktok:/);
 assert.equal(p.search_kind,'keyword');
});

test('every row says which of the run\'s terms found it',()=>{
 assert.equal(termEchoOf('TikTok',samples.tiktok_hashtag[0]),'aitools');
 assert.equal(termEchoOf('TikTok',samples.tiktok_keyword[0]),'claude code tutorial');
 assert.equal(termEchoOf('TikTok',{}),null,'a row with no search in it must not invent one');
});

test('a missing view count is null with a reason, never zero',()=>{
 const row={...samples.tiktok_hashtag[0]};
 delete row.playCount;
 const p=readTikTokRow(row,TERM,AT).post;
 assert.equal(p.views,null);
 assert.notEqual(p.views,0);
 assert.match(p.missing_reason,/views unavailable in source/);
});

test('every outside post says it has no baseline, permanently',()=>{
 for(const row of samples.tiktok_hashtag)assert.ok(readTikTokRow(row,TERM,AT).post.missing_reason.includes(NO_BASELINE_REASON));
 assert.match(NO_BASELINE_REASON,/baseline/i);
 assert.match(NO_BASELINE_REASON,/absolute views/);
});

test('a sponsored post is measured and flagged, never dropped and never judged',()=>{
 const tt=readTikTokRow({...samples.tiktok_hashtag[0],isAd:true},TERM,AT).post;
 assert.equal(tt.sponsored,true);
 assert.match(tt.sponsored_reason,/isAd/);
 assert.ok(tt.views>0,'the metric is still recorded');
 assert.equal('is_outlier' in tt,false);
 assert.equal('views_vs_floor' in tt,false);
});

test('a row with no id, URL, handle or timestamp is refused with a reason instead of half stored',()=>{
 assert.deepEqual(readTikTokRow({id:'1',webVideoUrl:'u'},TERM,AT),{ok:false,reason:'Missing id, URL, author handle or publish timestamp'});
 assert.equal(readTikTokRow({id:'1',webVideoUrl:'u',authorMeta:{name:'x'},createTimeISO:'not a date'},TERM,AT).ok,false);
 assert.equal(readTikTokRow('a string',TERM,AT).ok,false);
});

test('an outside post is never one we already collect, from an account we already watch, or a repeat',()=>{
 const rows=[
  post({id:'tiktok:known',url:'https://www.tiktok.com/@a/video/10'}),
  post({id:'tiktok:byurl',url:'https://www.tiktok.com/@a/video/11?is_from_webapp=1'}),
  post({id:'tiktok:watched',handle:'example_creator_five',url:'https://www.tiktok.com/@example_creator_five/video/1'}),
  post({id:'tiktok:old',url:'https://www.tiktok.com/@a/video/12'}),
  post({id:'tiktok:new',url:'https://www.tiktok.com/@a/video/13'}),
  post({id:'tiktok:new',url:'https://www.tiktok.com/@a/video/13'})
 ];
 const result=dedupe({
  rows,
  knownPostIds:new Set(['tiktok:known']),
  knownPostUrls:new Set([normaliseUrl('https://www.tiktok.com/@a/video/11')]),
  watchlist:buildWatchlist([{platform:'TikTok',handle:'example_creator_five'}]),
  knownDiscoveredIds:new Set(['tiktok:old'])
 });
 assert.deepEqual(result.keep.map(r=>r.id),['tiktok:new']);
 assert.deepEqual(result.refresh.map(r=>r.id),['tiktok:old']);
 assert.deepEqual(result.dropped,{already_collected:2,watchlisted:1,seen_before:1,duplicate_in_run:1});
 assert.equal(result.total_dropped,5);
});

test('the watchlist key ignores case and a leading at sign, the two ways a handle is written',()=>{
 assert.equal(watchKey('TikTok','@example_creator_five'),watchKey('TikTok','example_creator_five'));
 assert.notEqual(watchKey('TikTok','example_creator_five'),watchKey('Instagram','example_creator_five'));
});

test('storing is idempotent: a second sighting refreshes the metrics and keeps the provenance',async()=>{
 const d=database();
 await storeDiscovered(d.db,[post({id:'tiktok:x',views:100,search_term:'aitools',run_id:'run1'})],'2026-09-08T13:00:00.000Z');
 await storeDiscovered(d.db,[post({id:'tiktok:x',views:900,search_term:'n8n',run_id:'run2'})],'2026-09-09T13:00:00.000Z');
 const rows=d.sql.prepare('SELECT * FROM discovered_posts').all();
 assert.equal(rows.length,1,'the same post is never stored twice');
 assert.equal(rows[0].views,900,'the metrics are refreshed');
 assert.equal(rows[0].first_seen_at,'2026-09-08T13:00:00.000Z','the first sighting is never rewritten');
 assert.equal(rows[0].last_seen_at,'2026-09-09T13:00:00.000Z');
 assert.equal(rows[0].search_term,'aitools','the term that found it is provenance, not a metric');
 assert.equal(rows[0].run_id,'run1','the run that paid for it is provenance too');
});

test('a write of many rows stays inside D1\'s bound-parameter limit',async()=>{
 // D1 refuses a query with more than 100 bound parameters and this table has 29 columns, so the
 // rows go in as one JSON array per statement, which is one parameter however many rows it holds.
 const d=database();
 const rows=Array.from({length:30},(_,i)=>post({id:'tiktok:bulk'+i,views:i}));
 assert.equal(await storeDiscovered(d.db,rows,AT),30);
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM discovered_posts').get().n,30);
 const source=readFileSync(new URL('../lib/outside-posts.ts',import.meta.url),'utf8');
 const write=source.slice(source.indexOf('export async function storeDiscovered'));
 assert.match(write.slice(0,1200),/json_each\(\?\)/,'the bulk write must bind one JSON array, not one parameter per column');
});

test('outside posts live in their own table and never touch posts',async()=>{
 const d=database();
 await storeDiscovered(d.db,[post({id:'tiktok:z',views:999999})],AT);
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM posts').get().n,0);
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM metric_snapshots').get().n,0);
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM discovered_posts').get().n,1);
});

test('the actor call sends the ceiling, the bearer token and reads the whole dataset, and redacts the token in errors',async()=>{
 const seen=[];
 const original=globalThis.fetch;
 globalThis.fetch=async(url,init)=>{
  const target=String(url);seen.push({target,auth:init?.headers?.Authorization});
  if(/\/runs\?/.test(target))return new Response(JSON.stringify({data:{id:'r1',status:'SUCCEEDED',defaultDatasetId:'ds1',usageTotalUsd:0.01}}),{status:200});
  return new Response(JSON.stringify([{id:'1'},{id:'2'}]),{status:200});
 };
 try{
  const {rows,run}=await runSearchActor(actors.TikTok,{hashtags:['aitools']},'secret-token',{maxChargeUsd:0.05,items:12});
  assert.equal(rows.length,2);assert.equal(run.id,'r1');
  assert.match(seen[0].target,/acts\/clockworks~free-tiktok-scraper\/runs\?timeout=180&maxTotalChargeUsd=0.05/);
  assert.equal(seen[0].auth,'Bearer secret-token');
  assert.match(seen[1].target,/datasets\/ds1\/items\?clean=true&limit=12/);
  globalThis.fetch=async()=>new Response(JSON.stringify({error:{type:'bad secret-token'}}),{status:500});
  await assert.rejects(()=>runSearchActor(actors.TikTok,{},'secret-token',{maxChargeUsd:0.05,items:1}),e=>!String(e.message).includes('secret-token'));
 }finally{globalThis.fetch=original;}
});
