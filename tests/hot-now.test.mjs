// Hot now: free trend feeds, Jev fit scoring, and competitor posts blowing up.
//
// The feeds are free but each has its own shape and failure mode (Reddit refuses JSON from most
// networks and rate-limits bursts), so the parsers are pinned on payloads shaped like the live ones
// read on 2026-10-12. Jev is paid, so the cache and the per-run cap are tested against a counting
// stub, and the cron test proves an Apify failure cannot stop the free feeds or their scoring.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {registerHooks,stripTypeScriptTypes} from 'node:module';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
// lib/automation.ts reads the studio time clock from lib/window.ts; the stripped source gets the real one, which reaches no provider.
import * as Win from '../lib/window.ts';
import * as Jobs from '../lib/daily-jobs.ts';
import * as Api from '../lib/apify.ts';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){if(/\/config\/[a-z-]+\.json$/.test(url))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};return next(url,context);}});

const H=await import('../lib/hot-now.ts');
const NOW=new Date('2026-10-12T12:00:00Z');
const sec=iso=>Date.parse(iso)/1000;

const hn={hits:[
 {objectID:'1',title:'Every recipe now fits on one card',url:'https://example.com/wasm',points:400,num_comments:120,created_at_i:sec('2026-10-12T10:00:00Z')},
 {objectID:'2',title:'Ask HN: what are you working on?',url:null,points:30,num_comments:80,created_at_i:sec('2026-10-12T02:00:00Z')},
 {objectID:'3',title:'',points:5,created_at_i:sec('2026-10-12T11:00:00Z')}
]};
const reddit={data:{children:[
 {data:{id:'pin',title:'Weekly rules thread',stickied:true,created_utc:sec('2026-10-01T00:00:00Z'),score:5,num_comments:1,permalink:'/r/netsec/comments/pin/'}},
 {data:{id:'a1',title:'PS5 kernel exploit released &amp; confirmed',url:'https://blog.example/ps5',is_self:false,domain:'blog.example',created_utc:sec('2026-10-12T09:00:00Z'),score:3000,num_comments:400,permalink:'/r/netsec/comments/a1/ps5/'}},
 {data:{id:'a2',subreddit:'HomeNetworking',title:'Is my router hacked?',is_self:true,url:'https://www.reddit.com/r/netsec/comments/a2/',selftext:'Lights blink at night',created_utc:sec('2026-10-12T11:30:00Z'),score:12,num_comments:9,permalink:'/r/netsec/comments/a2/router/'}},
 {data:{id:'nsfw',title:'x',over_18:true,created_utc:sec('2026-10-12T11:00:00Z'),permalink:'/r/x/'}}
]}};
const atom=`<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>hot</title>
<entry><author><name>/u/AutoModerator</name></author><id>t3_mod</id><link href="https://www.reddit.com/r/LocalLLaMA/comments/mod/"/><published>2026-10-10T00:00:00+00:00</published><title>Daily thread</title></entry>
<entry><author><name>/u/someone</name></author><category term="LocalLLaMA" label="r/LocalLLaMA"/><content type="html">&lt;p&gt;Runs on a laptop &amp;amp; beats GPT&lt;/p&gt; submitted by /u/someone</content><id>t3_b7</id><link href="https://www.reddit.com/r/LocalLLaMA/comments/b7/new_model/"/><updated>2026-10-12T08:00:00+00:00</updated><published>2026-10-12T07:00:00+00:00</published><title>New 8B model tops the leaderboard</title></entry>
<entry><author><name>/u/other</name></author><category term="netsec" label="r/netsec"/><id>t3_c9</id><link href="https://www.reddit.com/r/LocalLLaMA/comments/c9/x/"/><published>2026-10-12T06:00:00+00:00</published><title>Second post</title></entry>
</feed>`;
const rss=q=>`<?xml version="1.0"?><rss><channel><title>"${q}" - Google News</title>
<item><title>Hackers breach a major airline&#39;s app - The Verge</title><link>https://news.google.com/rss/articles/abc?oc=5</link><pubDate>Mon, 12 Oct 2026 09:00:00 GMT</pubDate><source url="https://www.theverge.com">The Verge</source></item>
<item><title>No date item - Somewhere</title><link>https://news.google.com/rss/articles/nodate</link></item>
</channel></rss>`;
const github={items:[{full_name:'openai/math',html_url:'https://github.com/openai/math',description:null,stargazers_count:14150,created_at:'2026-10-06T15:10:00Z',language:'Python'},{full_name:'x/agent',html_url:'https://github.com/x/agent',description:'A terminal agent',stargazers_count:900,created_at:'2026-10-11T12:00:00Z'}]};

test('Hacker News hits keep points, comments and a thread link, and drop untitled hits',()=>{
 const items=H.parseHn(hn);
 assert.equal(items.length,2);
 assert.deepEqual([items[0].id,items[0].score,items[0].comments,items[0].rank,items[0].of],['hn:1',400,120,1,2]);
 assert.equal(items[0].published_at,'2026-10-12T10:00:00.000Z');
 assert.equal(items[1].url,'https://news.ycombinator.com/item?id=2','an Ask HN with no link opens its thread');
});

test('Reddit JSON drops pinned and adult posts, links out for link posts and to the thread for self posts',()=>{
 const items=H.parseRedditJson(reddit,'netsec');
 assert.deepEqual(items.map(x=>x.id),['reddit:a1','reddit:a2']);
 assert.equal(items[0].title,'PS5 kernel exploit released & confirmed');
 assert.equal(items[0].url,'https://blog.example/ps5');
 assert.equal(items[0].discussion_url,'https://www.reddit.com/r/netsec/comments/a1/ps5/');
 assert.equal(items[1].url,'https://www.reddit.com/r/netsec/comments/a2/router/');
 assert.equal(items[0].channel,'r/netsec','no subreddit field: the fallback');
 assert.equal(items[1].channel,'r/HomeNetworking');
});

test('Reddit RSS has no score, so score and comments stay null rather than zero, and AutoModerator is skipped',()=>{
 const items=H.parseRedditAtom(atom,'technology');
 assert.deepEqual(items.map(x=>x.id),['reddit:b7','reddit:c9']);
 assert.deepEqual(items.map(x=>x.channel),['r/LocalLLaMA','r/netsec'],'each entry keeps its own subreddit from the combined feed');
 assert.equal(items[0].score,null);assert.equal(items[0].comments,null);
 assert.equal(items[0].snippet,'Runs on a laptop & beats GPT');
 assert.equal(items[0].published_at,'2026-10-12T07:00:00.000Z');
 assert.deepEqual([items[1].rank,items[1].of],[1,1],'ranked within its own subreddit, not the combined list');
});

test('Google News splits the publisher off the headline, so the same story under two queries is one id',()=>{
 const a=H.parseNewsRss(rss('hacked'),'hacked'),b=H.parseNewsRss(rss('cybersecurity'),'cybersecurity');
 assert.equal(a.length,1,'an item with no date is dropped, not dated now');
 assert.equal(a[0].title,"Hackers breach a major airline's app");
 assert.equal(a[0].publisher,'The Verge');
 assert.equal(a[0].id,b[0].id);
 assert.equal(a[0].score,null);
});

test('GitHub repos use stars as the score and the creation time as published',()=>{
 const items=H.parseGithub(github);
 assert.equal(items[0].title,'openai/math');
 assert.equal(items[1].title,'x/agent: A terminal agent');
 assert.deepEqual([items[1].score,items[1].published_at],[900,'2026-10-11T12:00:00.000Z']);
});

test('Velocity is score per hour since posting, floored at one hour, and null without a score',()=>{
 assert.equal(H.velocity(400,'2026-10-12T10:00:00Z',NOW),200);
 assert.equal(H.velocity(30,'2026-10-12T11:58:00Z',NOW),30,'two minutes old reads as one hour, not 900/h');
 assert.equal(H.velocity(null,'2026-10-12T10:00:00Z',NOW),null);
 assert.equal(H.velocity(10,'not a date',NOW),null);
});

const item=(over={})=>({id:'hn:1',source:'hn',channel:'Hacker News front page',title:'Story',url:'https://x',discussion_url:null,publisher:null,snippet:null,published_at:'2026-10-12T10:00:00Z',score:100,comments:10,rank:1,of:1,...over});
const jevFor=(x,over={})=>({v:H.HOT_VERSION,hash:H.hotHash(x),model:'jev-test',in_niche:0.9,short_video:0.8,theme_id:'security',theme_confidence:0.9,input_tokens:300,scored_at:NOW.toISOString(),...over});

test('Ranking: heat x fit; unscored and stale-scored items are listed after the good fits and never pass the cut',()=>{
 const fast=item({id:'hn:fast',title:'Fast',score:800}),slow=item({id:'hn:slow',title:'Slow',score:50}),off=item({id:'hn:off',title:'Off niche',score:900}),none=item({id:'hn:none',title:'Unscored',score:1000}),stale=item({id:'hn:stale',title:'Edited',score:700}),old=item({id:'hn:old',published_at:'2026-10-10T00:00:00Z'});
 const rows=[[fast,jevFor(fast)],[slow,jevFor(slow)],[off,jevFor(off,{in_niche:0.2})],[none,null],[stale,{...jevFor(stale),hash:'00000000'}],[old,jevFor(old)]].map(([x,j])=>({payload:JSON.stringify(x),jev:j?JSON.stringify(j):null}));
 const cards=H.rankHot(rows,NOW,24);
 assert.ok(!cards.some(c=>c.id==='hn:old'),'outside the 24h window');
 assert.deepEqual(cards.filter(c=>c.shown).map(c=>c.id),['hn:fast','hn:slow']);
 assert.equal(cards.find(c=>c.id==='hn:stale').jev,null,'a score about other text is not used');
 assert.ok(cards.findIndex(c=>c.id==='hn:none')>cards.findIndex(c=>c.id==='hn:slow'),'the hottest unscored story still ranks behind a scored fit');
 assert.match(cards[0].why,/800 points, 10 comments in 2h on Hacker News · 400\/h/);
 assert.equal(H.rankHot(rows,NOW,72).length,6);
 assert.deepEqual(cards.filter(c=>c.waiting).map(c=>c.id),['hn:none','hn:stale'],'unscored, then text-changed, both waiting, by momentum');
 assert.ok(cards.findIndex(c=>c.id==='hn:stale')<cards.findIndex(c=>c.id==='hn:off'),'a waiting story is listed before one Jev scored below the cut');
 assert.deepEqual(H.filterHot(cards,{maxAgeHours:24}).visible.map(c=>c.id),['hn:fast','hn:slow','hn:none','hn:stale'],'waiting stories stay on the default list; only the poor fit is hidden');
});

test('A question version bump never blanks Hot now: old-version scores are listed as waiting and ranked by momentum',()=>{
 // The 2026-11-13 state: every stored score answers the version-1 question, the code asks version 2.
 const xs=[item({id:'hn:a',score:900}),item({id:'hn:b',score:90}),item({id:'reddit:c',source:'reddit',channel:'r/artificial',score:null,rank:1,of:9})];
 const rows=xs.map(x=>({payload:JSON.stringify(x),jev:JSON.stringify(jevFor(x,{v:H.HOT_VERSION-1,hash:'old-hash'}))}));
 const cards=H.rankHot(rows,NOW,24);
 assert.equal(cards.filter(c=>c.shown).length,0,'an old answer never passes the current cut');
 assert.ok(cards.every(c=>c.waiting&&c.score_state==='old'&&c.jev===null),'each is marked as scored under the old question');
 assert.deepEqual(H.filterHot(cards,{maxAgeHours:24}).visible.map(c=>c.id),['hn:a','reddit:c','hn:b'],'all listed, hottest first by momentum alone');
 const never=H.rankHot([{payload:JSON.stringify(item({id:'hn:n'})),jev:null}],NOW,24)[0];
 assert.equal(never.score_state,'none');assert.ok(never.waiting);
});

test('Freshness halves every three days, so last week\'s repo cannot outrank this morning\'s story on heat alone',()=>{
 assert.equal(H.freshness(0),1);assert.equal(H.freshness(72),0.5);
 const fresh=item({id:'github:fresh',source:'github',score:400,published_at:'2026-10-12T06:00:00Z'}),old=item({id:'github:old',source:'github',score:30000,published_at:'2026-10-06T12:00:00Z'}),slow=item({id:'github:slow',source:'github',score:10,published_at:'2026-10-12T06:00:00Z'});
 const cards=H.rankHot([fresh,old,slow].map(x=>({payload:JSON.stringify(x),jev:JSON.stringify(jevFor(x))})),NOW,168);
 assert.ok(cards.find(c=>c.id==='github:old').heat>cards.find(c=>c.id==='github:fresh').heat,'the old repo moves faster per hour');
 assert.deepEqual(cards.map(c=>c.id),['github:fresh','github:old','github:slow'],'but six days of age outweigh it');
 assert.match(H.rankHot([{payload:JSON.stringify(item({id:'reddit:r',source:'reddit',channel:'r/x',score:null,rank:2,of:9})),jev:null}],NOW,24)[0].why,/#2 of 9 on r\/x's hot list at the last refresh/);
});

test('Heat ranks a velocity only against its own source; an unscored list item is capped below the top',()=>{
 const peers=[{source:'hn',velocity:10},{source:'hn',velocity:100},{source:'reddit',velocity:5000}];
 assert.equal(H.heatOf({...item(),velocity:100,age_hours:1},peers),1);
 assert.equal(H.heatOf({...item(),velocity:10,age_hours:1},peers),0.2);
 assert.ok(H.heatOf({...item({source:'reddit',score:null,rank:1,of:20}),velocity:null,age_hours:1},peers)<=0.7+1e-9);
 assert.ok(H.heatOf({...item({source:'news',score:null}),velocity:null,age_hours:0},peers)<=0.7+1e-9);
});

/** D1 over node:sqlite with every migration applied, as in tests/collect.test.mjs. */
function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 const db={prepare(query){return {bind(...values){return statement(query,values);},...statement(query,[])};},async batch(statements){return statements.map(s=>s.run());}};
 function statement(query,values){return {async all(){return {results:sql.prepare(query).all(...values)};},async first(){return sql.prepare(query).get(...values)??null;},run(){const result=sql.prepare(query).run(...values);return {meta:{changes:Number(result.changes)}};}};}
 return {db,sql};
}
const cfg={...H.config,reddit:{...H.config.reddit,subreddits:['netsec','LocalLLaMA']},google_news:{...H.config.google_news,queries:['hacked']}};
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
/** Every feed and Jev behind one counting stub. `redditJson` false makes Reddit refuse JSON the way it does live. */
function feeds({redditJson=true,hnScore=400,githubDown=false}={}){
 const calls={jev:0,urls:[]};
 const fetcher=async(url,init={})=>{
  const u=String(url);calls.urls.push(u);
  if(u.startsWith('https://api.typesafe.ai/')){calls.jev++;const body=JSON.parse(init.body);assert.deepEqual(Object.keys(body.questions).sort(),['in_niche','short_video','theme']);assert.ok(!('score' in body.state),'Jev never sees the score');
   return json({model:'jev-test',answers:{in_niche:{type:'noul',noul:0.9},short_video:{type:'noul',noul:body.state.headline.includes('Ask HN')?0.2:0.8},theme:{type:'choice',choice:'security',confidence:0.9}},usage:{input_tokens:250}});}
  if(u.includes('hn.algolia.com'))return json({hits:hn.hits.map(h=>h.objectID==='1'?{...h,points:hnScore}:h)});
  if(u.includes('reddit.com')&&u.includes('.json'))return redditJson?json(reddit):new Response('blocked',{status:403});
  if(u.includes('reddit.com')&&u.includes('.rss'))return new Response(atom,{status:200});
  if(u.includes('news.google.com'))return new Response(rss('hacked'),{status:200});
  if(u.includes('api.github.com'))return githubDown?new Response('rate limited',{status:403}):json(github);
  throw new Error('unexpected '+u);
 };
 return {calls,fetcher};
}

test('Reddit is one combined request, falling back to RSS when JSON is refused; one broken feed empties nothing else',async()=>{
 const {calls,fetcher}=feeds({redditJson:false,githubDown:true});
 const {items,results}=await H.fetchSources({fetcher,now:NOW,cfg});
 assert.deepEqual(calls.urls.filter(u=>u.includes('reddit.com')),['https://www.reddit.com/r/netsec+LocalLLaMA/hot.json?limit=100&raw_json=1','https://www.reddit.com/r/netsec+LocalLLaMA/hot/.rss?limit=100'],'one feed read, not one per subreddit');
 assert.deepEqual(results.find(r=>r.source==='github'),{source:'github',channel:'New on GitHub',count:0,error:'HTTP 403'});
 assert.ok(items.some(x=>x.source==='hn')&&items.some(x=>x.source==='news')&&items.some(x=>x.id==='reddit:b7'));
});

test('Jev scores each item once: a rerun with a higher score asks nothing, and the cost is logged',async()=>{
 const {db,sql}=database();
 const first=feeds();
 const run=await H.refreshHotNow(db,{TYPESAFE_API_KEY:'k'},{fetcher:first.fetcher,now:NOW,cfg});
 const stored=sql.prepare('SELECT COUNT(*) n FROM hot_items').get().n;
 assert.equal(run.stored,stored);
 assert.equal(first.calls.jev,stored,'every new item asked once');
 assert.deepEqual([run.scored,run.failed,run.cached,run.remaining],[stored,0,0,0]);
 assert.equal(run.input_tokens,250*stored);
 assert.ok(Math.abs(run.cost_usd-250*stored/1e6*0.04)<1e-12);
 const second=feeds({hnScore:900});
 const again=await H.refreshHotNow(db,{TYPESAFE_API_KEY:'k'},{fetcher:second.fetcher,now:new Date(NOW.getTime()+3600000),cfg});
 assert.equal(second.calls.jev,0,'a climbing score does not buy a second answer');
 assert.deepEqual([again.scored,again.cached],[0,stored]);
 assert.equal(JSON.parse(sql.prepare("SELECT payload FROM hot_items WHERE id='hn:1'").get().payload).score,900,'the score itself still moves');
 const health=await H.refreshAndRecord(db,{TYPESAFE_API_KEY:'k'},NOW,{fetcher:feeds().fetcher});
 assert.ok(health);
 assert.equal(sql.prepare('SELECT status FROM daily_jobs WHERE id=?').get(H.HOT_HEALTH_ID).status,'succeeded');
});

test('The per-run cap bounds Jev calls, the rest wait for the next run, and a missing key scores nothing',async()=>{
 const {db}=database();
 const capped=feeds();
 const run=await H.refreshHotNow(db,{TYPESAFE_API_KEY:'k'},{fetcher:capped.fetcher,now:NOW,cfg:{...cfg,reddit:{...cfg.reddit,enabled:false}},cap:2});
 assert.equal(capped.calls.jev,2);
 assert.equal(run.remaining,run.stored-2);
 const {db:db2,sql:sql2}=database();
 const nokey=feeds();
 const skipped=await H.refreshHotNow(db2,{},{fetcher:nokey.fetcher,now:NOW,cfg});
 assert.equal(nokey.calls.jev,0);
 assert.ok(skipped.stored>0,'feeds are free and stored without a key');
 assert.match(skipped.jev_error,/TYPESAFE_API_KEY/);
 assert.equal(sql2.prepare('SELECT COUNT(*) n FROM hot_items WHERE jev IS NOT NULL').get().n,0);
});

test('refreshAndRecord never throws, even when the database is unusable',async()=>{
 const db={prepare(){throw new Error('no such table: hot_items');},async batch(){throw new Error('no such table');}};
 const run=await H.refreshAndRecord(db,{},NOW,{fetcher:feeds().fetcher});
 assert.equal(run,null);
});

// The real scheduler with inert dependencies, as in tests/release-safety.test.mjs.
const source=stripTypeScriptTypes(readFileSync(new URL('../lib/automation.ts',import.meta.url),'utf8')).replace(/^import .*;$/gm,'').replace(/export /g,'');
function scheduler(syncApify){
 const calls=[];
 const db={prepare(){return {bind(){return {async run(){},async first(){return null;}};}};}};
 const context={Intl,Date,Number,Error,JSON,AbortSignal,console,zoneDay:Win.zoneDay,zoneHour:Win.zoneHour,zoneWeekday:Win.zoneWeekday,remakeAndRecord:async()=>null,formatsTick:async()=>null,claimJob:Jobs.claimJob,taskInput:Api.taskInput,putTaskInput:Api.putTaskInput,
  syncApify:async()=>{calls.push('apify');return syncApify();},
  labelAndRecord:async()=>{calls.push('jev');return null;},labelRowsOnce:()=>async()=>[],recheckSponsorship:async()=>null,
  refreshAndRecord:async()=>{calls.push('hot');return null;},
  youtubeAndRecord:async()=>{calls.push('youtube');return null;},
  transcribeOutliers:async()=>{calls.push('transcripts');},runDiscovery:async()=>({}),listCompetitors:async()=>[],
  buildWatchlist:()=>new Set(),accounts:[],sourceConfigs:[],storedSponsorship:()=>null,sponsorSignal:()=>({}),
  beatsFromSegments:()=>[],dayKey:()=>'2026-10-12',isPaidFrozen:()=>true,freezeUntilOf:()=>null,
  saveWeeklyDecode:async()=>({saved:false}),decodeOutsideTick:async()=>null,saveWeeklyDecodes:async()=>({saved:false,results:[]}),fetch:()=>{throw new Error('Unexpected provider request');}};
 vm.createContext(context);vm.runInContext(source,context);
 return {calls,run:()=>context.scheduledCollection(db,{},new Date('2026-10-12T13:45:00Z'))};
}

test('The hourly cron fetches Hot now and YouTube whether Apify succeeds, returns an error, throws, or is frozen',async()=>{
 const returned=scheduler(()=>({error:'Apify token rejected'}));
 await assert.rejects(returned.run(),/Apify token rejected/);
 assert.deepEqual(returned.calls,['apify','jev','hot','youtube']);
 const thrown=scheduler(()=>{throw new Error('network down');});
 await assert.rejects(thrown.run(),/network down/);
 assert.deepEqual(thrown.calls,['apify','jev','hot','youtube']);
 const frozen=scheduler(()=>({imported:3}));
 assert.equal((await frozen.run()).imported,3);
 assert.deepEqual(frozen.calls,['apify','jev','hot','youtube'],'the paid-Apify freeze does not gate the free feeds');
});

const post=(over={})=>({id:'p',account_id:'a',creator:'rival',platform:'TikTok',own:false,example:false,sponsored:false,published_at:'2026-10-12T06:00:00Z',observed_at:'2026-10-12T12:00:00Z',url:'https://t/p',views:6000,hook:'This AI tool is illegal',raw:{},...over});

test('Blowing up ranks recent competitor posts by the shared multiple: views against the account\'s usual, as Competitors shows it',async()=>{
 // Twelve earlier measured posts make a usual (lib/metrics.ts BASELINE_POSTS); `account_id` is the baseline's group.
 const past=(creator,views,n=12)=>Array.from({length:n},(_,i)=>post({id:creator+'-h'+i,account_id:creator,creator,published_at:new Date(Date.parse('2026-10-05T00:00:00Z')-i*86400000).toISOString(),observed_at:'2026-10-11T00:00:00Z',views}));
 const posts=[
  post({id:'hot',account_id:'rival',views:60000}),...past('rival',6000),
  post({id:'meh',account_id:'big',creator:'big',views:240000}),...past('big',240000),
  post({id:'new',account_id:'fresh',creator:'fresh',views:500}),...past('fresh',400,3),
  post({id:'own',account_id:'me',own:true,views:1e6}),post({id:'ad',account_id:'rival',sponsored:true,views:1e6}),
  post({id:'old',account_id:'other',creator:'other',published_at:'2026-10-09T00:00:00Z'})
 ];
 const ranked=H.blowingUp(posts,NOW);
 assert.deepEqual(ranked.map(b=>b.id),['hot','meh','new'],'own, sponsored, and posts older than 48h are left out');
 assert.deepEqual([ranked[0].usual,ranked[0].times,ranked[0].usual_n,ranked[0].pace],[6000,10,12,10000],'views over the usual; the pace is shown, it does not set the multiple');
 assert.equal(ranked[1].times,1);
 assert.deepEqual([ranked[2].usual,ranked[2].times,ranked[2].usual_n],[null,null,3],'too few past posts: no usual invented, ranked after those with one');
 // The same number the rest of the app prints for this post.
 const {priorBaselines,ratio}=await import('../lib/metrics.ts');const {baselineInput}=await import('../lib/model.ts');
 const base=priorBaselines(posts,baselineInput);
 assert.equal(ranked[0].times,ratio(60000,base[0].median));
 // The reported case: an 11-hour-old post is no longer compared with views averaged over days. 88,300 views on a usual of 4,746 is 18.6x, not 122.8x.
 const mav=[post({id:'mav',account_id:'mav-tt',creator:'example_creator_one',published_at:'2026-10-12T01:00:00Z',observed_at:'2026-10-12T11:45:00Z',views:88300}),...Array.from({length:12},(_,i)=>post({id:'mav-h'+i,account_id:'mav-tt',creator:'example_creator_one',published_at:new Date(Date.parse('2026-10-10T00:00:00Z')-i*86400000).toISOString(),observed_at:'2026-10-11T00:00:00Z',views:i%2?4745:4747}))];
 const m=H.blowingUp(mav,NOW)[0];
 assert.equal(m.usual,4746);assert.equal(m.times.toFixed(1),'18.6');
 assert.ok(!H.blowingUp([...posts,post({id:'under',account_id:'big',creator:'big',views:120000})],NOW).some(b=>b.id==='under'),'0.5x the usual is not blowing up');
 // A paid post never sets the usual, and null views are unknown, never zero.
 const paid=H.blowingUp([post({id:'p1',account_id:'paidacct',creator:'paid',views:9000}),...past('paid',3000).map((x,i)=>({...x,account_id:'paidacct',sponsored:i===0,views:i===1?null:3000})),post({id:'p-extra1',account_id:'paidacct',creator:'paid',published_at:'2026-09-01T00:00:00Z',views:3000}),post({id:'p-extra2',account_id:'paidacct',creator:'paid',published_at:'2026-09-02T00:00:00Z',views:3000})],NOW).find(b=>b.id==='p1');
 assert.deepEqual([paid.usual,paid.times],[3000,3]);
 // One reel on TikTok and Instagram, a straight quote in one caption and a curly one in the other.
 const line=q=>`Schreib „PFLANZEN${q} unter das Video, dann bekommst du von mir den Pflanzplan per Nachricht.`;
 const twice=[post({id:'x1',account_id:'tw-tt',creator:'twice',views:9000,hook:line('"'),raw:{text:line('"')}}),post({id:'x2',account_id:'tw-ig',creator:'twice',platform:'Instagram',published_at:'2026-10-12T06:04:00Z',views:6000,hook:line('\u201c'),raw:{caption:line('\u201c')}})];
 assert.deepEqual(H.blowingUp(twice,NOW).map(b=>b.id),['x1'],'one video on two platforms is listed once, at its fastest copy');
 // Two posts on one platform are two videos, as on the Competitors page, even with the same opening.
 const repost=H.blowingUp([post({id:'r1',creator:'again',views:9000}),post({id:'r2',creator:'again',views:6000})],NOW);
 assert.deepEqual(repost.map(b=>b.id),['r1','r2']);
});

test('Stored stories that missed their first run take Jev slots too, inside the same cap, and are never starved by a busy hour',async()=>{
 const {db,sql}=database();
 const earlier=new Date(NOW.getTime()-5*3600000),at=NOW.toISOString();
 // 30 stories stored by an earlier run and never scored; 5 of them newer than the rest.
 const old=Array.from({length:30},(_,i)=>item({id:'hn:old'+i,title:'Old story number '+i,url:'https://x/old'+i,published_at:new Date(earlier.getTime()-i*60000).toISOString(),rank:i+1,of:30}));
 await H.storeItems(db,old,earlier);
 // This run fetched 50 new ones.
 const fresh=Array.from({length:50},(_,i)=>item({id:'hn:new'+i,title:'New story number '+i,url:'https://x/new'+i,published_at:new Date(NOW.getTime()-i*60000).toISOString(),rank:i+1,of:50}));
 await H.storeItems(db,fresh,NOW);
 const asked=[];
 const fetcher=async(url,init)=>{asked.push(JSON.parse(init.body).state.headline);return new Response(JSON.stringify({model:'jev-test',answers:{in_niche:{type:'noul',noul:0.9},short_video:{type:'noul',noul:0.8},theme:{type:'choice',choice:'none',confidence:0.5}},usage:{input_tokens:250}}),{status:200,headers:{'Content-Type':'application/json'}});};
 const run=await H.scoreFetched(db,{TYPESAFE_API_KEY:'k'},at,20,NOW,{fetcher});
 assert.equal(asked.length,20,'the cap is the cap: stored stories add no calls');
 assert.equal(H.STORED_SHARE,0.25);
 assert.equal(asked.filter(t=>t.startsWith('Old')).length,5,'a quarter of the cap goes to stored stories while any wait');
 assert.deepEqual(asked.filter(t=>t.startsWith('Old')).sort(),['Old story number 0','Old story number 1','Old story number 2','Old story number 3','Old story number 4'],'the newest stored ones first');
 assert.deepEqual(asked.filter(t=>t.startsWith('New')).slice(0,2),['New story number 0','New story number 1'],'this run\'s leaders still go first');
 assert.deepEqual([run.scored,run.remaining],[20,60],'remaining counts every stored story without a score, not only this run\'s');
 // A quiet hour (nothing new) gives stored stories the whole cap.
 const later=new Date(NOW.getTime()+3600000);
 asked.length=0;
 const quiet=await H.scoreFetched(db,{TYPESAFE_API_KEY:'k'},later.toISOString(),20,later,{fetcher});
 assert.equal(asked.length,20);assert.equal(quiet.remaining,40);
 // No stored backlog: this run's stories take the whole cap, as before.
 const clean=database();await H.storeItems(clean.db,fresh,NOW);asked.length=0;
 await H.scoreFetched(clean.db,{TYPESAFE_API_KEY:'k'},at,20,NOW,{fetcher});
 assert.equal(asked.length,20);assert.ok(asked.every(t=>t.startsWith('New')));
 // YouTube rows stay with the YouTube pass.
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM hot_items WHERE jev IS NOT NULL").get().n,40);
});

test('One story from two sources is listed once and names the others; different stories never merge',()=>{
 const card=(over)=>({...item(over),velocity:null,age_hours:1,jev:null,theme:null,heat:0.5,fit:null,shown:false,score_state:'none',waiting:true,rank_score:0.5,why:''});
 const cards=[
  card({id:'hn:1',source:'hn',title:'Bakeryco Allegedly Created Shortage by Funding Farms to Buy Its Flour',url:'https://example.com/nvidia-scarcity',discussion_url:'https://news.ycombinator.com/item?id=1'}),
  card({id:'reddit:1',source:'reddit',channel:'r/technology',title:'Bakeryco allegedly created shortage by funding farms to buy its flour',url:'https://www.example.com/nvidia-scarcity/?utm_source=reddit',discussion_url:'https://www.reddit.com/r/technology/comments/1/'}),
  // The same Google News article under two queries.
  card({id:'news:a',source:'news',channel:'News: AI',title:'Orchardco closes its cider group',publisher:'Fortune',url:'https://news.google.com/rss/articles/abc'}),
  card({id:'news:b',source:'news',channel:'News: OpenAI',title:'Orchardco closes its cider group',publisher:'Fortune',url:'https://news.google.com/rss/articles/abc?oc=5'}),
  // The same words, a different link: one story.
  card({id:'reddit:2',source:'reddit',channel:'r/OpenAI',title:'Orchardco closes its cider group!',url:'https://www.reddit.com/r/OpenAI/comments/2/',discussion_url:'https://www.reddit.com/r/OpenAI/comments/2/'}),
  // Related, not the same story: must stay.
  card({id:'hn:2',source:'hn',title:'A Bakeryco director sold large holdings weeks before the scandal',url:'https://example.com/nvidia-director'}),
  card({id:'hn:3',source:'hn',title:'Orchardco releases a new cider press',url:'https://example.com/openai-model'}),
  // Two self posts share only their thread host, never an article link.
  card({id:'reddit:3',source:'reddit',channel:'r/netsec',title:'Is my router hacked?',url:'https://www.reddit.com/r/netsec/comments/3/',discussion_url:'https://www.reddit.com/r/netsec/comments/3/'}),
  card({id:'reddit:4',source:'reddit',channel:'r/netsec',title:'Weekly hiring thread',url:'https://www.reddit.com/r/netsec/comments/4/',discussion_url:'https://www.reddit.com/r/netsec/comments/4/'})
 ];
 const merged=H.mergeStories(cards);
 assert.deepEqual(merged.map(c=>c.id),['hn:1','news:a','hn:2','hn:3','reddit:3','reddit:4']);
 assert.deepEqual(merged[0].also.map(a=>[a.source,a.channel]),[['reddit','r/technology']]);
 assert.deepEqual(merged[1].also.map(a=>a.source),['news','reddit']);
 assert.equal(merged[2].also,undefined);
 assert.equal(cards[0].also,undefined,'the input cards are not changed');
 assert.equal(H.storyUrl('https://www.Example.com/a/?utm=1#x'),'example.com/a');
 // The source filter and its counts follow a merged story to every source that carried it.
 assert.deepEqual(H.hotSources(merged).map(s=>[s.source,s.count]),[['hn',3],['reddit',4],['news',1]]);
 assert.deepEqual(H.filterHot(merged,{maxAgeHours:24,source:'reddit'}).inWindow.map(c=>c.id),['hn:1','news:a','reddit:3','reddit:4']);
});

test('Viral videos: 100k+ from posts, discovered and YouTube inside the window, fastest per hour first, no ads',()=>{
 const yt=item({id:'youtube:s1',source:'youtube',title:'Short',url:'https://www.youtube.com/shorts/s1',publisher:'chan',score:600000,published_at:'2026-10-12T06:00:00Z'});
 const list=H.viralVideos({
  posts:[post({id:'c',views:300000}),post({id:'own',own:true,url:'https://t/own',views:150000,published_at:'2026-10-06T12:00:00Z',observed_at:'2026-10-12T12:00:00Z'}),post({id:'small',views:99999}),post({id:'ad',sponsored:true,views:9e6}),post({id:'old',views:5e6,published_at:'2026-10-01T00:00:00Z'})],
  discovered:[{id:'d1',platform:'TikTok',handle:'stranger',url:'https://tt/d1',published_at:'2026-10-11T12:00:00Z',observed_at:'2026-10-12T12:00:00Z',views:2400000,caption:'Hidden AI site\n#ai',sponsored:0}],
  youtube:[{payload:JSON.stringify(yt),jev:JSON.stringify(jevFor(yt,{in_niche:0.81,short_video:1})),fetched_at:'2026-10-12T12:00:00Z'}]
 },NOW,168);
 assert.deepEqual(list.map(v=>[v.id,v.kind]),[['discovered:d1','discovered'],['youtube:s1','youtube'],['c','competitor'],['own','own']]);
 assert.equal(list[0].per_hour,100000);assert.equal(list[0].title,'Hidden AI site');
 assert.equal(list[1].fit,0.9);assert.equal(list[1].creator,'chan');
 assert.deepEqual(H.viralVideos({posts:[post({views:300000})],discovered:[],youtube:[]},NOW,2).length,0,'published 6h ago is outside a 2h window');
 assert.equal(H.config.viral_min_views,100000,'the threshold lives in config/hot-now.json');
});

test('A count the feed did not send is left out of the why line, never printed as 0',()=>{
 const x=item({id:'hn:nocount',score:null,comments:null}),y=item({id:'hn:nocomments',score:300,comments:null});
 const cards=H.rankHot([x,y].map(i=>({payload:JSON.stringify(i),jev:JSON.stringify(jevFor(i))})),NOW,24);
 const why=id=>cards.find(c=>c.id===id).why;
 assert.doesNotMatch(why('hn:nocount'),/\b0 (points|comments)/);assert.match(why('hn:nocount'),/On the Hacker News front page, posted 2h ago/);
 assert.match(why('hn:nocomments'),/^300 points in 2h on Hacker News/);assert.doesNotMatch(why('hn:nocomments'),/comments/);
});

test('the source filter offers only sources that sent a story and works together with the window and the fit cut',()=>{
 const card=(id,source,age_hours,shown)=>({id,source,age_hours,shown});
 const items=[card('h1','hn',1,true),card('h2','hn',30,true),card('r1','reddit',2,false),card('n1','news',3,true),card('n2','news',5,false)];
 assert.deepEqual(H.hotSources(items),[{source:'hn',name:'Hacker News',count:2},{source:'reddit',name:'Reddit',count:1},{source:'news',name:'Google News',count:2}],'GitHub sent nothing, so it is not offered');
 assert.deepEqual(H.hotSources([]),[]);
 const idsOf=r=>[r.inWindow.map(x=>x.id),r.visible.map(x=>x.id)];
 assert.deepEqual(idsOf(H.filterHot(items,{maxAgeHours:24})),[['h1','r1','n1','n2'],['h1','n1']],'no source picked is every source');
 assert.deepEqual(idsOf(H.filterHot(items,{maxAgeHours:24,source:null,showAll:true})),[['h1','r1','n1','n2'],['h1','r1','n1','n2']]);
 assert.deepEqual(idsOf(H.filterHot(items,{maxAgeHours:24,source:'news'})),[['n1','n2'],['n1']],'source and fit cut together');
 assert.deepEqual(idsOf(H.filterHot(items,{maxAgeHours:24,source:'news',showAll:true})),[['n1','n2'],['n1','n2']]);
 assert.deepEqual(idsOf(H.filterHot(items,{maxAgeHours:168,source:'hn'})),[['h1','h2'],['h1','h2']],'source and window together');
 assert.deepEqual(idsOf(H.filterHot(items,{maxAgeHours:2,source:'hn'})),[['h1'],['h1']]);
 assert.deepEqual(idsOf(H.filterHot(items,{maxAgeHours:24,source:'github'})),[[],[]],'a source with nothing is empty, not everything');
});

test('the shipped news queries cover AI-industry news and stay inside the request cap',async()=>{
 const news=H.config.google_news;
 assert.ok(news.queries.some(q=>/Nvidia/.test(q)&&/Jensen Huang/.test(q)),'Nvidia and its CEO');
 assert.ok(news.queries.some(q=>/Sam Altman/.test(q)),'the lab CEOs');assert.ok(news.queries.some(q=>/OpenAI/.test(q)&&/Anthropic/.test(q)));
 assert.ok(news.queries.some(q=>/AI company|tech CEO/.test(q)),'AI company and tech CEO news');
 assert.equal(new Set(news.queries).size,news.queries.length,'no query twice');
 assert.equal(news.queries.length,9);assert.ok(news.queries.length<=news.max_queries&&news.max_queries<=12,'one request each, capped');
 assert.equal(H.config.jev_cap_per_run,60,'more headlines never raise the paid Jev cap');
 // One refresh of the shipped config: 9 news + Hacker News + GitHub + one combined Reddit read = 12 requests, 13 when Reddit refuses JSON.
 for(const [redditJson,total] of [[true,12],[false,13]]){
  const {calls,fetcher}=feeds({redditJson});
  const {results}=await H.fetchSources({fetcher,now:NOW});
  assert.equal(calls.urls.length,total);assert.equal(calls.urls.filter(u=>u.includes('news.google.com')).length,9);assert.equal(results.length,12);
 }
 // A longer list is cut at max_queries, so editing the file cannot run the hourly tick out of requests.
 const long={...H.config,google_news:{...news,queries:Array.from({length:30},(_,i)=>'query '+i)}};
 const {calls,fetcher}=feeds();await H.fetchSources({fetcher,now:NOW,cfg:long});
 assert.equal(calls.urls.filter(u=>u.includes('news.google.com')).length,news.max_queries);
});

test('major AI-industry news counts as in niche, and the wording change re-asks every stored score',()=>{
 const q=H.HOT_QUESTIONS.in_niche;
 assert.match(q.instructions,/Major AI-industry news counts too/);assert.match(q.instructions,/Nvidia/);assert.match(q.instructions,/the people who run them/);
 assert.match(q.criteria.true,/big AI or chip company or its CEO/);
 assert.doesNotMatch(q.criteria.false,/^Politics, business news/,'business news as such is no longer a reason to reject');
 assert.match(q.criteria.false,/business news that has nothing to do with AI or big tech/);
 assert.equal(H.HOT_VERSION,2);
 const x=item({id:'news:nvidia',source:'news',title:'A baker story goes viral',score:null});
 assert.equal(H.needsScore(x,jevFor(x)),false);
 assert.equal(H.needsScore(x,jevFor(x,{v:1})),true,'a score from the old wording is asked again, never mixed with new ones');
});

test('A feed that refused is said in plain words, never as its machine id or an HTTP code',()=>{
 const subs='r/technology+cybersecurity+netsec+artificial+LocalLLaMA+ChatGPT+ClaudeAI+vibecoding+gaming';
 const said=H.feedTrouble([{source:'reddit',channel:subs,count:0,error:'HTTP 429'},{source:'hn',channel:'Hacker News front page',count:30,error:null},{source:'news',channel:'News: AI',count:0,error:'HTTP 503'},{source:'news',channel:'News: security',count:8,error:null}]);
 assert.deepEqual(said,['Reddit did not answer this time (it was getting too many requests), so its stories are from the last refresh that worked.','Some Google News searches did not answer this time, so its stories are from the last refresh that worked.']);
 for(const line of said)assert.doesNotMatch(line,/HTTP|429|r\/|\+/);
 assert.deepEqual(H.feedTrouble([{source:'hn',channel:'x',count:3,error:null}]),[]);
 const page=readFileSync(new URL('../components/content-workspace/hot.tsx',import.meta.url),'utf8');
 assert.match(page,/feedTrouble\(broken\)/);assert.doesNotMatch(page,/Feeds that failed on the last run/);
});

// The ranking and the story merge were rewritten for speed (816 stories took 67 ms of CPU; the Worker's limit is the point).
// These are the earlier algorithms, kept here as the reference the fast ones must agree with exactly.
const naiveHeat=(it,peers)=>{
 if(it.velocity!==null){const same=peers.filter(p=>p.source===it.source&&p.velocity!==null).map(p=>p.velocity),below=same.filter(v=>v<it.velocity).length;return 0.2+0.8*(same.length>1?below/(same.length-1):1);}
 if(it.source==='news')return 0.15+0.55*Math.exp(-it.age_hours/24);
 return 0.15+0.55*(it.of>1?1-(it.rank-1)/(it.of-1):1);
};
const naiveMerge=cards=>{
 const out=[],byUrl=new Map(),words=new Map();
 const article=c=>c.url&&c.url!==c.discussion_url&&!/news\.ycombinator\.com\/item|reddit\.com\/r\/[^/]+\/comments/.test(c.url)?H.storyUrl(c.url):null;
 const same=(a,b)=>{let n=0;for(const w of a)if(b.has(w))n++;return n>=H.SAME_STORY_MIN_SHARED&&n>=H.SAME_STORY_OF_SMALLER*Math.min(a.size,b.size)&&n>=H.SAME_STORY_OF_UNION*(a.size+b.size-n);};
 for(const c of cards){
  const url=article(c),w=H.storyWords(c.title);
  const first=(url?byUrl.get(url):undefined)??out.find(o=>same(words.get(o),w));
  if(first){(first.also??=[]).push({source:c.source,channel:c.channel,url:c.url,discussion_url:c.discussion_url,publisher:c.publisher});if(url&&!byUrl.has(url))byUrl.set(url,first);continue;}
  const kept={...c};out.push(kept);words.set(kept,w);if(url)byUrl.set(url,kept);
 }
 return out;
};

test('The fast ranking and story merge give exactly what the n x n versions gave, ties and missing counts included',()=>{
 let seed=11;const rand=()=>{seed=(seed*1664525+1013904223)%4294967296;return seed/4294967296;};
 const vocab='openai claude nvidia robotics agent security router hacked model release stock director scandal browser kernel exploit github launch'.split(' ');
 const sources=['hn','reddit','news','github'];
 const rows=[];
 for(let i=0;i<400;i++){
  const source=sources[Math.floor(rand()*4)];
  const title=Array.from({length:4+Math.floor(rand()*4)},()=>vocab[Math.floor(rand()*vocab.length)]).join(' ');
  const x=item({id:source+':'+i,source,title,url:rand()<0.3?'https://example.com/a'+Math.floor(rand()*40):'https://example.com/u'+i,
   score:rand()<0.2?null:Math.floor(rand()*5)*100,rank:1+Math.floor(rand()*20),of:20,published_at:new Date(NOW.getTime()-Math.floor(rand()*60)*3600000).toISOString()});
  rows.push({payload:JSON.stringify(x),jev:rand()<0.6?JSON.stringify(jevFor(x,{in_niche:rand(),short_video:rand()})):null});
 }
 const cards=H.rankHot(rows,NOW,72);
 assert.ok(cards.length>300);
 // Heat: recomputed the old way from the same peers.
 const peers=cards.map(c=>({source:c.source,velocity:c.velocity}));
 for(const c of cards)assert.equal(c.heat,naiveHeat(c,peers),c.id);
 for(const c of cards.slice(0,40))assert.equal(H.heatOf(c,peers),naiveHeat(c,peers));
 // Merge: same survivors in the same order, with the same copies named.
 const fast=H.mergeStories(cards.map(c=>({...c}))),slow=naiveMerge(cards.map(c=>({...c})));
 assert.ok(fast.length<cards.length,'the fixture does merge stories');
 assert.deepEqual(fast.map(c=>[c.id,(c.also??[]).map(a=>a.url)]),slow.map(c=>[c.id,(c.also??[]).map(a=>a.url)]));
});
