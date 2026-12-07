// Free YouTube Shorts search for the Hot now tab. The API is free only inside 10,000 units a day,
// and search.list costs 100 of them, so the tests are mostly about the ledger: a run never plans past
// the day's cap, a failed search is still charged, and a missing key costs nothing and says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){if(/\/config\/[a-z-]+\.json$/.test(url))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};return next(url,context);}});

const Y=await import('../lib/youtube-search.ts');
const H=await import('../lib/hot-now.ts');
const NOW=new Date('2026-10-12T16:00:00Z');

const video=(id,views,over={})=>({id,snippet:{publishedAt:'2026-10-11T16:00:00Z',title:'Short '+id,channelTitle:'chan '+id,description:'desc'},statistics:{viewCount:String(views),commentCount:'12'},contentDetails:{duration:'PT45S'},...over});

test('ISO durations parse to seconds, and nonsense is null rather than zero',()=>{
 assert.equal(Y.seconds('PT45S'),45);assert.equal(Y.seconds('PT1M5S'),65);assert.equal(Y.seconds('PT1H'),3600);
 assert.equal(Y.seconds('P'),null);assert.equal(Y.seconds(undefined),null);assert.equal(Y.seconds('5 minutes'),null);
});

test('search.list yields video ids in YouTube order and skips channels and playlists',()=>{
 assert.deepEqual(Y.parseSearch({items:[{id:{kind:'youtube#video',videoId:'a'}},{id:{kind:'youtube#channel',channelId:'c'}},{id:{videoId:'b'}}]}),['a','b']);
 assert.deepEqual(Y.parseSearch({}),[]);
});

test('videos.list keeps Shorts with their counts, drops anything over three minutes, and leaves a hidden count null',()=>{
 const items=Y.parseVideos({items:[video('small',5000),video('big',2_000_000),video('long',9e6,{contentDetails:{duration:'PT12M'}}),video('hidden',0,{statistics:{}}),{id:'bad',snippet:{}}]},'AI tools');
 assert.deepEqual(items.map(x=>x.id),['youtube:big','youtube:small','youtube:hidden']);
 assert.equal(items[0].url,'https://www.youtube.com/shorts/big');
 assert.deepEqual([items[0].score,items[0].comments,items[0].publisher,items[0].channel,items[0].rank,items[0].of],[2_000_000,12,'chan big','YouTube: AI tools',1,3]);
 assert.equal(items[2].score,null);
});

test('The query plan rotates, stops at the per-run cap, and never plans past the day\'s units',()=>{
 const cfg={...H.config.youtube,queries:['a','b','c','d','e'],max_queries_per_run:3,daily_unit_cap:1000};
 assert.deepEqual(Y.planQueries(cfg,0,0),{queries:['a','b','c'],units:303,next:3});
 assert.deepEqual(Y.planQueries(cfg,3,0).queries,['d','e','a']);
 assert.deepEqual(Y.planQueries(cfg,0,800).queries,['a'],'200 units left fits one search plus its stats call');
 assert.deepEqual(Y.planQueries(cfg,0,950).queries,[]);
});

function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 const db={prepare(query){return {bind(...values){return statement(query,values);},...statement(query,[])};},async batch(statements){return statements.map(s=>s.run());}};
 function statement(query,values){return {async all(){return {results:sql.prepare(query).all(...values)};},async first(){return sql.prepare(query).get(...values)??null;},run(){const result=sql.prepare(query).run(...values);return {meta:{changes:Number(result.changes)}};}};}
 return {db,sql};
}
const cfg={...H.config,youtube:{...H.config.youtube,queries:['AI tools','cybersecurity','vibe coding'],max_queries_per_run:2,daily_unit_cap:500,every_hours:4}};
function youtube({failSearch=false}={}){
 const calls={search:0,videos:0,jev:0,urls:[]};
 const fetcher=async(url)=>{
  const u=String(url);calls.urls.push(u);
  const json=(d,status=200)=>new Response(JSON.stringify(d),{status});
  if(u.startsWith('https://api.typesafe.ai/')){calls.jev++;return json({model:'jev-test',answers:{in_niche:{type:'noul',noul:0.9},short_video:{type:'noul',noul:0.9},theme:{type:'choice',choice:'ai-tools',confidence:0.8}},usage:{input_tokens:200}});}
  if(u.includes('/youtube/v3/search')){calls.search++;if(failSearch)return json({error:{code:403,message:'The request cannot be completed because you have exceeded your quota.',errors:[{reason:'quotaExceeded'}]}},403);const q=new URL(u).searchParams.get('q');return json({items:[{id:{videoId:q.slice(0,2)+'1'}},{id:{videoId:q.slice(0,2)+'2'}}]});}
  if(u.includes('/youtube/v3/videos')){calls.videos++;const ids=new URL(u).searchParams.get('id').split(',');return json({items:ids.map((id,i)=>video(id,i?50_000:400_000))});}
  throw new Error('unexpected '+u);
 };
 return {calls,fetcher};
}

test('A missing key costs nothing and says YouTube search needs a key',async()=>{
 const {db,sql}=database();const {calls,fetcher}=youtube();
 const run=await Y.youtubeAndRecord(db,{},NOW,{fetcher});
 assert.equal(run.status,'skipped');assert.equal(run.reason,Y.NO_KEY);
 assert.match(Y.NO_KEY,/YouTube search needs a YouTube key/);assert.doesNotMatch(Y.NO_KEY,/[A-Z]+_[A-Z]+/,'no setting name on the page');
 assert.equal(calls.urls.length,0);
 assert.equal(JSON.parse(sql.prepare('SELECT detail FROM daily_jobs WHERE id=?').get(Y.YT_HEALTH_ID).detail).last_run_at,null);
});

test('A run searches, reads stats, stores Shorts for Jev, logs units, then waits until it is due',async()=>{
 const {db,sql}=database();const yt=youtube();const env={YOUTUBE_API_KEY:'secret-key',TYPESAFE_API_KEY:'k'};
 const first=await Y.youtubeAndRecord(db,env,NOW,{fetcher:yt.fetcher,cfg});
 assert.deepEqual([first.status,first.queries,first.units_run,first.stored,first.viral],['succeeded',['AI tools','cybersecurity'],202,4,2]);
 assert.equal(first.scored,4,'Jev scores the new Shorts');
 const q=new URL(yt.calls.urls.find(u=>u.includes('/search'))).searchParams;
 assert.deepEqual([q.get('type'),q.get('videoDuration'),q.get('order'),q.get('publishedAfter')],['video','short','viewCount','2026-10-05T16:00:00.000Z']);
 assert.equal(JSON.parse(sql.prepare('SELECT detail FROM daily_jobs WHERE id=?').get(Y.unitsId(NOW)).detail).units,202);
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM hot_items WHERE source='youtube' AND jev IS NOT NULL").get().n,4);
 const soon=youtube();
 const again=await Y.youtubeAndRecord(db,env,new Date(NOW.getTime()+2*3600000),{fetcher:soon.fetcher,cfg});
 assert.equal(again.status,'not_due');assert.equal(soon.calls.urls.length,0,'inside every_hours nothing is spent');
 const later=youtube();
 const next=await Y.youtubeAndRecord(db,env,new Date(NOW.getTime()+5*3600000),{fetcher:later.fetcher,cfg});
 assert.deepEqual(next.queries,['vibe coding','AI tools'],'the next run picks up where the rotation stopped');
 assert.equal(later.calls.jev,2,'videos already scored are not asked again');
});

test('The daily unit cap holds across runs, and a failed search is still charged without leaking the key',async()=>{
 const {db,sql}=database();const env={YOUTUBE_API_KEY:'secret-key'};
 const failing=youtube({failSearch:true});
 const run=await Y.youtubeAndRecord(db,env,NOW,{fetcher:failing.fetcher,cfg,force:true});
 assert.equal(run.status,'failed');assert.equal(run.units_run,200,'two searches sent, both charged');
 assert.match(run.reason,/HTTP 403: quotaExceeded/);
 assert.ok(!JSON.stringify(sql.prepare('SELECT detail FROM daily_jobs').all()).includes('secret-key'),'the key never reaches daily_jobs');
 const ok=youtube();
 const second=await Y.youtubeAndRecord(db,env,NOW,{fetcher:ok.fetcher,cfg,force:true});
 assert.deepEqual([second.queries.length,second.units_today],[2,402]);
 const capped=youtube();
 const third=await Y.youtubeAndRecord(db,env,NOW,{fetcher:capped.fetcher,cfg,force:true});
 assert.equal(third.status,'skipped');assert.match(third.reason,/cap of 500 units/);
 assert.equal(capped.calls.urls.length,0);
 assert.ok(third.units_today<=500);
});

test('Story refresh and YouTube search in one tick each score only their own rows',async()=>{
 const {db,sql}=database();const yt=youtube();
 await Y.searchYoutube(db,{YOUTUBE_API_KEY:'x'},{now:NOW,fetcher:yt.fetcher,cfg});
 const s=await H.scoreFetched(db,{TYPESAFE_API_KEY:'k'},NOW.toISOString(),60,NOW,{fetcher:yt.fetcher});
 assert.equal(s.scored,0,'the story scorer ignores youtube rows');
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM hot_items WHERE source='youtube'").get().n,4);
});
