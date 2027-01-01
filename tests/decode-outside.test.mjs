// Decode's outside videos (lib/decode-outside.ts): the paid TikTok hashtag search is mocked end to
// end, so no Apify actor and no Jev request ever leaves this file.
import test,{afterEach} from 'node:test';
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

const O=await import('../lib/decode-outside.ts');
const {dayIndexOf}=await import('../lib/outside-posts.ts');
const {billingCycle}=await import('../lib/apify-budget.ts');
const {JEV_RUN_LIMIT}=await import('../lib/jev-labels.ts');
const {adaptOutside,decode}=await import('../lib/content-workspace/decode.ts');
const samples=JSON.parse(readFileSync(new URL('./fixtures/outside-tiktok-samples.json',import.meta.url),'utf8'));
// The deep decode rides the same call since 2026-11-15 (lib/jev-deep.ts), so a mocked Jev answers its questions too.
const DEEP_ANSWERS={ai_tech:{type:'noul',noul:0.9},english:{type:'noul',noul:0.9},talking_head:{type:'noul',noul:0.8},skit:{type:'noul',noul:0.1},hook_type:{type:'choice',choice:'secret_list',confidence:0.8},dropoff_risk:{type:'choice',choice:'cannot_tell',confidence:0.9},remake_fit:{type:'noul',noul:0.7},owner_relevance:{type:'noul',noul:0.8}};

function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 let writes=0;
 const db={prepare(query){return {bind(...values){return statement(query,values);},...statement(query,[])};},async batch(statements){sql.exec('BEGIN');try{const results=statements.map(s=>s.run());sql.exec('COMMIT');return results;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 function statement(query,values){return {async all(){return {results:sql.prepare(query).all(...values)};},async first(){return sql.prepare(query).get(...values)??null;},run(){if(!/^\s*SELECT/i.test(query))writes++;const r=sql.prepare(query).run(...values);return {meta:{changes:Number(r.changes)}};}};}
 return {db,sql,writes:()=>writes};
}

// A studio time day the every-other-day rotation runs on, at the configured hour (10:30 studio time, EDT).
const dueDay=['2026-10-12','2026-10-13'].find(d=>dayIndexOf(d+'T16:00:00Z')%2===0);
const DUE=new Date(dueDay+'T14:30:00Z');
const OFF_DAY=new Date(Date.parse(DUE)+86400000);
// APP_ENV production is the deployed Worker: only it lets the cron buy (lib/new-formats.ts cronMayBuy).
const ENV={APIFY_TOKEN:'test-token',APIFY_PAID_FREEZE_UNTIL:'off',DECODE_TIKTOK_ENABLED:'1',APP_ENV:'production'};

const original=globalThis.fetch;
afterEach(()=>{globalThis.fetch=original;});
/** A mocked Apify: records every request and returns `rows` from the run's dataset. */
function apify(rows){
 const calls=[];
 globalThis.fetch=async(url,init)=>{calls.push({url:String(url),body:init?.body?JSON.parse(init.body):null});
  if(String(url).includes('/runs?'))return Response.json({data:{id:'run-1',status:'SUCCEEDED',defaultDatasetId:'ds-1',usageTotalUsd:0.06}});
  if(String(url).includes('/datasets/ds-1/items'))return Response.json(rows);
  throw new Error('unexpected request '+url);};
 return calls;
}
const row=(i,over={})=>({...samples.tiktok_hashtag[0],id:'90000'+i,webVideoUrl:`https://www.tiktok.com/@stranger${i}/video/90000${i}`,authorMeta:{...samples.tiktok_hashtag[0].authorMeta,name:'stranger'+i},input:'vibecoding',createTimeISO:'2026-10-11T12:00:00.000Z',playCount:200000+i,...over});
const spent=(sql,now)=>JSON.parse(sql.prepare('SELECT detail FROM daily_jobs WHERE id=?').get(billingCycle(now).key)?.detail??'{}').spent_usd??0;

test('The shipped TikTok source is on, TikTok only, 3 hashtags x 10 results every other day, about $0.90 a month',()=>{
 const raw=JSON.parse(readFileSync(new URL('../config/decode-outside.json',import.meta.url),'utf8'));
 assert.equal(raw.tiktok_hashtags.enabled,true);
 const c=O.outsideConfig.tiktok_hashtags;
 assert.deepEqual([c.enabled,c.hashtags.length,c.results_per_hashtag,c.every_days],[true,3,10,2]);
 assert.equal(O.TIKTOK_ACTOR,'clockworks~free-tiktok-scraper');
 const cost=O.tiktokCost(c);
 assert.deepEqual([cost.items,cost.per_run_usd,cost.runs_per_month,cost.monthly_usd],[30,0.06,15,0.9]);
 assert.equal(cost.ceiling_usd,0.12,'the reserved ceiling is twice the measured price, as lib/outside-posts.ts sizes it');
});

test('The config cannot raise the spend: more hashtags, results or a daily cadence are clamped down',()=>{
 const c=O.readOutsideConfig({tiktok_hashtags:{enabled:true,hashtags:['a','b','c','d','#E','two words'],results_per_hashtag:500,every_days:1,hour:99},jev_cap_per_run:900});
 // The list may be longer than a run (it rotates); a run's size is `terms_per_run`, which cannot pass the approved 3.
 assert.deepEqual(c.tiktok_hashtags.hashtags,['a','b','c','d','e']);
 assert.equal(c.tiktok_hashtags.terms_per_run,O.HARD_HASHTAGS);
 assert.equal(O.tiktokItems(c.tiktok_hashtags),O.HARD_HASHTAGS*O.HARD_RESULTS_PER_HASHTAG,'five listed hashtags still buy 3 x 10 results');
 assert.equal(c.tiktok_hashtags.results_per_hashtag,O.HARD_RESULTS_PER_HASHTAG);
 assert.equal(c.tiktok_hashtags.every_days,O.MIN_EVERY_DAYS);
 assert.equal(c.tiktok_hashtags.hour,23);
 assert.equal(c.jev_cap_per_run,JEV_RUN_LIMIT);
 assert.equal(O.readOutsideConfig({tiktok_hashtags:{enabled:true,hashtags:[]}}).tiktok_hashtags.enabled,false,'no hashtag, no run');
});

test('A due run reserves its ceiling against the Apify cycle budget, stores outside rows and runs once a day',async()=>{
 const {db,sql}=database();
 sql.prepare("INSERT INTO posts (id,account_id,published_at,url,format_class,payload) VALUES ('tiktok:900003','a','2026-10-11T00:00:00Z','https://www.tiktok.com/@stranger3/video/900003','screen','{}')").run();
 const calls=apify([row(1),row(2),row(3),row(4,{authorMeta:{...samples.tiktok_hashtag[0].authorMeta,name:'listed'}})]);
 const r=await O.runTiktokHashtags(db,ENV,{now:DUE,watchlist:async()=>new Set(['TikTok|listed'])});
 assert.equal(r.status,'succeeded');
 const start=calls.find(c=>c.url.includes('/runs?'));
 assert.match(start.url,/acts\/clockworks~free-tiktok-scraper\/runs\?timeout=180&maxTotalChargeUsd=0\.12/);
 assert.deepEqual(start.body.hashtags,O.outsideConfig.tiktok_hashtags.hashtags);
 assert.equal(start.body.resultsPerPage,10);
 assert.equal(start.body.shouldDownloadVideos,false);
 assert.equal(spent(sql,DUE),0.12,'the budget guard counts the run before it starts');
 assert.deepEqual([r.stored,r.dropped.already_collected,r.dropped.watchlisted],[2,1,1]);
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM discovered_posts WHERE platform='TikTok' AND search_term='vibecoding'").get().n,2);
 // A second tick the same day neither reserves nor starts anything.
 const before=calls.length;
 const again=await O.runTiktokHashtags(db,ENV,{now:new Date(DUE.getTime()+600000)});
 assert.equal(again.status,'not_due');
 assert.equal(calls.length,before);
 assert.equal(spent(sql,DUE),0.12);
});

test('A full cycle budget refuses before any request, and so does a freeze, an off day or a missing token',async()=>{
 const {db,sql}=database();
 const calls=apify([row(1)]);
 sql.prepare("INSERT INTO daily_jobs (id,status,started_at,detail) VALUES (?,'running',?,json_object('spent_usd',9.95,'runs',40))").run(billingCycle(DUE).key,DUE.toISOString());
 const full=await O.runTiktokHashtags(db,ENV,{now:DUE});
 assert.equal(full.status,'refused');
 assert.match(full.reason,/budget is \$10\.00/);
 assert.equal(calls.length,0);
 assert.equal(spent(sql,DUE),9.95);
 const claim=sql.prepare('SELECT status,finished_at,detail FROM daily_jobs WHERE id=?').get(O.tiktokJob(DUE));
 assert.equal(claim.status,'failed','a refused reservation closes the day\'s claim instead of leaving it running');
 assert.ok(claim.finished_at);
 assert.equal(JSON.parse(claim.detail).status,'refused');
 assert.equal((await O.runTiktokHashtags(db,ENV,{now:new Date(DUE.getTime()+600000)})).status,'not_due','the closed claim still stops a second try today');
 assert.equal(calls.length,0);
 const frozen=database();
 const ice=await O.runTiktokHashtags(frozen.db,{APIFY_TOKEN:'t',APIFY_PAID_FREEZE_UNTIL:'2099-01-01T00:00:00Z',DECODE_TIKTOK_ENABLED:'1',APP_ENV:'production'},{now:DUE});
 assert.equal(ice.status,'refused');
 assert.equal(frozen.writes(),0,'a frozen day makes no claim and no reservation attempt');
 assert.equal((await O.runTiktokHashtags(database().db,ENV,{now:OFF_DAY})).status,'not_due');
 assert.equal((await O.runTiktokHashtags(database().db,{DECODE_TIKTOK_ENABLED:'1',APP_ENV:'production'},{now:DUE})).reason,'Missing APIFY_TOKEN, so the TikTok hashtag search cannot start.');
 assert.equal(calls.length,0);
});

test('The TikTok hashtag cron buys only on the deployed Worker, and writes nothing elsewhere',async()=>{
 const local=database();
 const calls=apify([row(1)]);
 const env={APIFY_TOKEN:'test-token',APIFY_PAID_FREEZE_UNTIL:'off',DECODE_TIKTOK_ENABLED:'1'};
 const skipped=await O.runTiktokHashtags(local.db,env,{now:DUE});
 assert.equal(skipped.status,'skipped');
 assert.match(skipped.reason,/not the deployed app/);
 assert.equal(calls.length,0,'no actor run was started');
 assert.equal(local.writes(),0,'no claim and no reservation');
 // The off days still stay quiet: the check comes after the due test.
 assert.equal((await O.runTiktokHashtags(database().db,env,{now:OFF_DAY})).status,'not_due');
});

const ytItem=(id,score,over={})=>({id:'youtube:'+id,source:'youtube',channel:'YouTube: AI tools',title:'This jar replaced my pantry shelf',url:'https://www.youtube.com/shorts/'+id,discussion_url:null,publisher:'Some Channel',snippet:'Save these sites',published_at:'2026-10-10T12:00:00.000Z',score,comments:12,rank:1,of:1,...over});
function seedOutside(sql){
 const put=(x)=>sql.prepare("INSERT INTO hot_items (id,source,published_at,first_seen_at,fetched_at,velocity,payload,jev) VALUES (?,'youtube',?,?,?,NULL,?,NULL)").run(x.id,x.published_at,'2026-10-11T08:00:00.000Z','2026-10-11T08:00:00.000Z',JSON.stringify(x));
 put(ytItem('aaaaaaaaaa1',250000));put(ytItem('bbbbbbbbbb2',90000));put(ytItem('ccccccccccc',400000,{url:'https://www.youtube.com/shorts/ccccccccccc'}));
 sql.prepare("INSERT INTO posts (id,account_id,published_at,url,format_class,payload) VALUES ('youtube:c','a','2026-10-10T00:00:00Z','https://www.youtube.com/shorts/ccccccccccc','screen','{}')").run();
 const disc=(id,sponsored)=>sql.prepare("INSERT INTO discovered_posts (id,platform,handle,url,published_at,first_seen_at,last_seen_at,observed_at,views,likes,comments,caption,search_term,search_kind,actor,sponsored,payload) VALUES (?,'TikTok','stranger',?,'2026-10-11T12:00:00.000Z','2026-10-12T13:00:00.000Z','2026-10-12T13:00:00.000Z','2026-10-12T13:00:00.000Z',300000,20000,100,'Stop watering a lawn like this','vibecoding','hashtag','clockworks~free-tiktok-scraper',?,'{}')").run(id,'https://www.tiktok.com/@stranger/video/'+id,sponsored);
 disc('tiktok:1',0);disc('tiktok:2',1);
}

test('DECODE_TIKTOK_ENABLED must be exactly "1": unset, "0" or "true" searches nothing, claims nothing and spends nothing',async()=>{
 const calls=apify([row(1)]);
 for(const flag of [undefined,'0','true',' 1']){
  const {db,sql,writes}=database();
  const env={APIFY_TOKEN:'test-token',APIFY_PAID_FREEZE_UNTIL:'off'};if(flag!==undefined)env.DECODE_TIKTOK_ENABLED=flag;
  const r=await O.runTiktokHashtags(db,env,{now:DUE});
  assert.equal(r.status,'skipped',String(flag));
  assert.match(r.reason,/DECODE_TIKTOK_ENABLED/);
  assert.equal(writes(),0,'no claim row and no budget reservation');
  assert.equal(spent(sql,DUE),0);
 }
 assert.equal(calls.length,0);
 // The free YouTube half does not read the switch: stored 100k+ Shorts still reach Decode with it off.
 const {db,sql}=database();seedOutside(sql);
 assert.ok((await O.readOutside(db,{now:new Date('2026-10-12T16:00:00Z')})).some(v=>v.source==='youtube'));
 const health=await O.decodeOutsideTick(db,{APIFY_TOKEN:'test-token',APIFY_PAID_FREEZE_UNTIL:'off'},DUE);
 assert.equal(health.tiktok.status,'skipped');
 assert.equal(calls.length,0);
});
test('The switch ships off in wrangler.jsonc and .dev.vars.example',()=>{
 assert.match(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8'),/"DECODE_TIKTOK_ENABLED": "0"/);
 assert.match(readFileSync(new URL('../.dev.vars.example',import.meta.url),'utf8'),/^DECODE_TIKTOK_ENABLED=0$/m);
});

test('Outside videos are the 100k+ YouTube results and unpaid discovered posts, never one already on the watchlist',async()=>{
 const {db,sql}=database();seedOutside(sql);
 const list=await O.readOutside(db,{now:new Date('2026-10-12T16:00:00Z')});
 assert.deepEqual(list.map(v=>v.id).sort(),['tiktok:1','youtube:aaaaaaaaaa1']);
 const yt=list.find(v=>v.source==='youtube');
 assert.equal(yt.text,'This jar replaced my pantry shelf\nSave these sites');
 assert.equal(yt.thumbnail,'https://i.ytimg.com/vi/aaaaaaaaaa1/hqdefault.jpg');
 assert.equal(list.find(v=>v.source==='tiktok').found_by,'TikTok #vibecoding');
 // On the page an outside video has no creator baseline, so no lift, and it is marked as outside.
 const p=adaptOutside(yt);
 assert.deepEqual([p.multiple,p.own,p.outside.source,p.firstSeenAt],[null,false,'youtube','2026-10-11T08:00:00.000Z']);
});

test('Jev labels outside videos inside what the post labeller left of its cap, and a stale label reads as none',async()=>{
 const {db,sql}=database();seedOutside(sql);
 assert.equal(O.outsideCap(O.outsideConfig,{labeled_last_run:35,failed_last_run:2}),3);
 assert.equal(O.outsideCap(O.outsideConfig,{labeled_last_run:40,failed_last_run:0}),0);
 // Unknown post-run outcome (its health did not come back): spend nothing rather than the full cap.
 assert.equal(O.outsideCap(O.outsideConfig,null),0);
 const asked=[];
 const fetcher=async(url,init)=>{const body=JSON.parse(init.body);asked.push(body);assert.deepEqual(Object.keys(body.questions).sort(),['ai_tech','comment_gate','creative','english','hook_type','niche_fit','owner_relevance','skit','talking_head'],'the label questions and the deep questions go in one request');
  return Response.json({model:'jev-test',answers:{creative:{type:'choice',choice:'save_these',confidence:0.9},niche_fit:{type:'noul',noul:0.8},comment_gate:{type:'noul',noul:0.1},...DEEP_ANSWERS},usage:{input_tokens:300}});};
 const none=await O.labelOutside(db,{},{now:new Date('2026-10-12T16:00:00Z'),cap:5,fetcher});
 assert.match(none.error,/TYPESAFE_API_KEY/);
 const one=await O.labelOutside(db,{TYPESAFE_API_KEY:'k'},{now:new Date('2026-10-12T16:00:00Z'),cap:1,fetcher});
 assert.deepEqual([one.labeled,one.remaining,asked.length],[1,1,1]);
 assert.equal(asked[0].state.caption,'Stop watering a lawn like this','the most viewed goes first');
 let list=await O.readOutside(db,{now:new Date('2026-10-12T16:00:00Z')});
 assert.equal(list.find(v=>v.id==='tiktok:1').label.creative,'save_these');
 // The caption changed after labelling: the stored hash no longer matches, so the label is not used.
 sql.prepare("UPDATE discovered_posts SET caption='A different video' WHERE id='tiktok:1'").run();
 list=await O.readOutside(db,{now:new Date('2026-10-12T16:00:00Z')});
 assert.equal(list.find(v=>v.id==='tiktok:1').label,null);
 assert.equal(JSON.parse(sql.prepare("SELECT label FROM outside_labels WHERE id NOT LIKE 'deep:%'").get().label).v,O.OUTSIDE_LABEL_VERSION);
 // Labelled outside videos rank in the decode like any other.
 const posts=Array.from({length:5},(_,i)=>adaptOutside({...list[0],id:'x'+i,views:1000*(i+1),label:{creative:'save_these',creative_confidence:0.9,niche_fit:0.9,comment_gate:0}}));
 assert.equal(decode(posts).winner.key,'save_these');
});

test('A quiet hour (nothing to label, TikTok not due) writes nothing and starts nothing',async()=>{
 const {db,writes}=database();
 const calls=apify([]);
 assert.equal(await O.decodeOutsideTick(db,ENV,OFF_DAY),null);
 assert.equal(writes(),0);
 assert.equal(calls.length,0);
});

test('decodeOutsideTick never throws, even when the database is unusable',async()=>{
 const db={prepare(){throw new Error('no such table');},async batch(){throw new Error('no such table');}};
 assert.equal(await O.decodeOutsideTick(db,ENV,DUE),null);
});

const jevOk=async()=>Response.json({model:'jev-test',answers:{creative:{type:'choice',choice:'save_these',confidence:0.9},niche_fit:{type:'noul',noul:0.8},comment_gate:{type:'noul',noul:0.1},...DEEP_ANSWERS},usage:{input_tokens:300}});
/** Every query reaches SQLite except the read of collected posts, which fails the way a D1 outage would. */
const postsDown=db=>({...db,prepare(q){if(/FROM posts/.test(q))return {bind(){return this;},async all(){throw new Error('D1 read failed');}};return db.prepare(q);}});

test('A failed read of the collected posts stops each outside step with a recorded failure, never an empty dedupe',async()=>{
 // Before: the read was caught as an empty list, so the dedupe ran against nothing and a watchlist
 // video (youtube:c here) was labelled and stored as an outside one.
 const {db,sql}=database();seedOutside(sql);
 const broken=postsDown(db);
 await assert.rejects(O.readOutside(broken,{now:DUE}),/D1 read failed/);
 let asked=0;
 await assert.rejects(O.labelOutside(broken,{TYPESAFE_API_KEY:'k'},{now:DUE,cap:5,fetcher:async()=>{asked++;return jevOk();}}),/D1 read failed/);
 assert.equal(asked,0,'nothing is labelled');
 assert.equal(sql.prepare('SELECT COUNT(*) n FROM outside_labels').get().n,0);
 // The paid search stops after its claim and before any reservation or actor start.
 const calls=apify([row(1)]);
 const r=await O.runTiktokHashtags(broken,ENV,{now:DUE});
 assert.equal(r.status,'failed');
 assert.match(r.reason,/Could not read the collected posts.*nothing was searched or charged: D1 read failed/);
 assert.equal(calls.length,0);
 assert.equal(spent(sql,DUE),0);
 assert.equal(sql.prepare('SELECT status FROM daily_jobs WHERE id=?').get(O.tiktokJob(DUE)).status,'failed');
 assert.equal(sql.prepare('SELECT COUNT(*) n FROM discovered_posts WHERE search_term=?').get('vibecoding').n,2,'only the two seeded rows');
});

test('The hourly outside pass records the failed read in its health row',async()=>{
 const {db,sql}=database();seedOutside(sql);
 const calls=apify([row(1)]);
 const health=await O.decodeOutsideTick(postsDown(db),{...ENV,TYPESAFE_API_KEY:'k'},DUE,{fetcher:jevOk});
 assert.match(health.labels.error,/D1 read failed/);
 assert.equal(health.tiktok.status,'failed');
 assert.equal(calls.length,0);
 assert.equal(sql.prepare('SELECT status FROM daily_jobs WHERE id=?').get(O.OUTSIDE_HEALTH_ID).status,'failed');
});

test('One outside pass reads the collected posts once for both steps, and not at all when every video is labelled',async()=>{
 const {db,sql}=database();seedOutside(sql);
 const count=d=>{let n=0;return {d:{...d,prepare(q){if(/FROM posts/.test(q))n++;return d.prepare(q);}},n:()=>n};};
 apify([row(1)]);
 const both=count(db);
 await O.decodeOutsideTick(both.d,{...ENV,TYPESAFE_API_KEY:'k'},DUE,{fetcher:jevOk});
 assert.equal(both.n(),1,'labels and the TikTok dedupe share one read');
 // Everything outside is labelled now, and on an off day the search is not due: nothing to dedupe.
 // (A video that duplicates a collected post is never labelled, so while one is stored the read stays.)
 await O.labelOutside(db,{TYPESAFE_API_KEY:'k'},{now:DUE,cap:40,fetcher:jevOk});
 sql.prepare("DELETE FROM hot_items WHERE id='youtube:ccccccccccc'").run();
 const quiet=count(db);
 await O.decodeOutsideTick(quiet.d,{...ENV,TYPESAFE_API_KEY:'k'},new Date(OFF_DAY.getTime()-3600000*2),{fetcher:jevOk});
 assert.equal(quiet.n(),0);
});

test('a null outside setting means the default, not the minimum',()=>{
 const c=O.readOutsideConfig({window_days:null,jev_cap_per_run:null,tiktok_hashtags:{enabled:true,hashtags:['ai'],results_per_hashtag:null,every_days:null,hour:null}});
 assert.equal(c.window_days,30);assert.equal(c.jev_cap_per_run,20);assert.equal(c.tiktok_hashtags.results_per_hashtag,O.HARD_RESULTS_PER_HASHTAG);assert.equal(c.tiktok_hashtags.every_days,O.MIN_EVERY_DAYS);assert.equal(c.tiktok_hashtags.hour,10);
});

/* ---------------------------------------------------------------- the Format radar feed and the reserved share */

const radarRow=(sql,id,over={})=>{const v={id,platform:'Instagram',url:'https://www.instagram.com/reel/'+id.slice(3)+'/',title:'Three small jars I use weekly',description:'Three small jars I use weekly\nSave this for later',channel_id:'someone',channel:'someone',
  published_at:'2026-10-10T12:00:00.000Z',views:150000,likes:900,comments:40,duration:31,thumbnail:null,query:'aitools',first_seen_at:'2026-10-11T08:00:00.000Z',last_seen_at:'2026-10-11T08:00:00.000Z',account:null,...over};
 sql.prepare("INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?)").run('formats:video:'+id,'sweep:x',JSON.stringify(v),'2026-10-11T08:00:00.000Z');return v;};
const NOW12=new Date('2026-10-12T16:00:00Z');
const jevAnswer=()=>Response.json({model:'jev-test',answers:{creative:{type:'choice',choice:'save_these',confidence:0.9},niche_fit:{type:'noul',noul:0.8},comment_gate:{type:'noul',noul:0.1},...DEEP_ANSWERS},usage:{input_tokens:300}});

test('Format radar reels are outside videos: free to read, never paid ones, never a collected or duplicate one, and unknown stays unknown',async()=>{
 const {db,sql,writes}=database();
 radarRow(sql,'ig-AAA');
 radarRow(sql,'ig-PAID',{paid_partnership:true});
 radarRow(sql,'ig-OLD',{published_at:'2026-08-01T00:00:00.000Z'});
 radarRow(sql,'ig-HIDDEN',{views:null,likes:null,description:null,title:'Reel with no caption'});
 radarRow(sql,'ig-MINE',{url:'https://www.instagram.com/reel/MINE/'});
 sql.prepare("INSERT INTO posts (id,account_id,published_at,url,format_class,payload) VALUES ('instagram:m','a','2026-10-10T00:00:00Z','https://www.instagram.com/reel/MINE/','screen','{}')").run();
 // A Short the radar and the Hot now search both found is listed once, under the Hot now id.
 radarRow(sql,'aaaaaaaaaa1',{platform:undefined,url:'https://www.youtube.com/shorts/aaaaaaaaaa1',title:'Short',description:'About AI',query:'ai tools'});
 radarRow(sql,'yyyyyyyyyy9',{platform:undefined,url:'https://www.youtube.com/shorts/yyyyyyyyyy9',title:'Short two',description:'About AI',query:'ai tools',thumbnail:'https://cdn.example/media/2'});
 sql.prepare("INSERT INTO hot_items (id,source,published_at,first_seen_at,fetched_at,velocity,payload,jev) VALUES ('youtube:aaaaaaaaaa1','youtube','2026-10-10T12:00:00.000Z','2026-10-11T08:00:00.000Z','2026-10-11T08:00:00.000Z',NULL,?,NULL)")
  .run(JSON.stringify({id:'youtube:aaaaaaaaaa1',title:'Short',url:'https://www.youtube.com/shorts/aaaaaaaaaa1',score:250000,published_at:'2026-10-10T12:00:00.000Z'}));
 const list=await O.readOutside(db,{now:NOW12});
 assert.deepEqual(list.map(v=>v.id).sort(),['radar:ig-AAA','radar:ig-HIDDEN','radar:yyyyyyyyyy9','youtube:aaaaaaaaaa1']);
 const a=list.find(v=>v.id==='radar:ig-AAA');
 assert.deepEqual([a.source,a.platform,a.creator,a.views,a.likes,a.found_by,a.thumbnail,a.label],['instagram','Instagram','someone',150000,900,'Format radar #aitools',null,null]);
 assert.equal(a.text,'Three small jars I use weekly\nSave this for later');
 const h=list.find(v=>v.id==='radar:ig-HIDDEN');
 assert.deepEqual([h.views,h.likes,h.text],[null,null,''],'a hidden count is null and a missing caption is no text, never the placeholder title');
 const y=list.find(v=>v.id==='radar:yyyyyyyyyy9');
 assert.deepEqual([y.source,y.found_by,y.text],['youtube','Format radar: ai tools','Short two\nAbout AI']);
 assert.equal(writes(),0,'reading writes nothing');
 // The switch in the config file turns the feed off.
 const off=await O.readOutside(db,{now:NOW12,cfg:O.readOutsideConfig({radar:{enabled:false}})});
 assert.deepEqual(off.map(v=>v.id),['youtube:aaaaaaaaaa1']);
 // Labelled under its own id: the radar's own rows are untouched and the label is read back.
 let asked=0;
 const run=await O.labelOutside(db,{TYPESAFE_API_KEY:'k'},{now:NOW12,cap:20,fetcher:async()=>{asked++;return jevAnswer();}});
 assert.deepEqual([run.labeled,asked],[3,3],'the reel with no caption is not sent');
 assert.equal((await O.readOutside(db,{now:NOW12})).find(v=>v.id==='radar:ig-AAA').label.creative,'save_these');
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM outside_labels WHERE id LIKE 'formats:video:%'").get().n,7);
 assert.ok(sql.prepare("SELECT 1 x FROM outside_labels WHERE id='radar:ig-AAA'").get());
 // A labelled radar reel ranks in Decode as an outside video.
 const post=adaptOutside((await O.readOutside(db,{now:NOW12})).find(v=>v.id==='radar:ig-AAA'));
 assert.deepEqual([post.creative,post.outside.source,post.outside.foundBy,post.multiple],['save_these','instagram','Format radar #aitools',null]);
});

test('The reserve holds a share of the post cap for waiting outside videos, and a tick never asks more than the cap',async()=>{
 const cfg=O.outsideConfig;
 assert.equal(cfg.jev_reserved_per_run,15);assert.ok(cfg.jev_reserved_per_run<=cfg.jev_cap_per_run&&cfg.jev_cap_per_run<=JEV_RUN_LIMIT);
 assert.equal(O.readOutsideConfig({jev_cap_per_run:5,jev_reserved_per_run:30}).jev_reserved_per_run,5,'never above the outside cap');
 const empty=database();
 assert.equal(await O.outsideReserve(empty.db,NOW12),0,'nothing waiting: posts keep the whole cap');
 const few=database();radarRow(few.sql,'ig-A1');radarRow(few.sql,'ig-A2');
 assert.equal(await O.outsideReserve(few.db,NOW12),2,'only as many as wait');
 const {db,sql}=database();
 for(let i=0;i<30;i++)radarRow(sql,'ig-R'+i,{views:1000+i,description:'Reel number '+i});
 assert.equal(await O.outsideReserve(db,NOW12),15);
 assert.equal(await O.outsideReserve(db,NOW12,{cfg:O.readOutsideConfig({jev_reserved_per_run:0})}),0);
 // An unreadable database reserves nothing instead of throwing into the post labeller.
 const real=console.error;console.error=()=>{};
 try{assert.equal(await O.outsideReserve({prepare(){throw new Error('D1 down');}},NOW12),0);}finally{console.error=real;}
 // The post labeller with a 300-post backlog: it leaves the reserve, and outside videos get exactly what it left.
 const L=await import('../lib/jev-labels.ts');
 const {LABEL_VERSION}=await import('../lib/jev.ts');
 const rows=Array.from({length:300},(_,i)=>({id:'p'+i,published_at:new Date(Date.parse('2026-10-01T00:00:00Z')+i*60000).toISOString()}));
 let reserveAsked=0;
 const posts=database();
 const stmt=posts.sql.prepare("INSERT INTO posts (id,account_id,published_at,url,format_class,payload) VALUES (?,?,?,?,?,?)");
 for(const r of rows)stmt.run(r.id,'a',r.published_at,'https://x/'+r.id,'other',JSON.stringify({id:r.id,platform:'Instagram',hook:'post '+r.id,raw:{caption:'post '+r.id},transcript:null,example:false,published_at:r.published_at}));
 const {readLabelRows}=await import('../lib/label-rows.ts');
 const live=await readLabelRows(posts.db);
 const stale=live.filter(r=>r.readable&&!r.current).length;
 assert.equal(stale,300,'the fixture posts all wait for a label');
 const postFetcher=async(url,init)=>{const q=JSON.parse(init.body).questions;const answers={};
  for(const [k,d] of Object.entries(q))answers[k]=d.type==='noul'?{type:'noul',noul:0.5}:{type:'choice',choice:Object.keys(d.criteria)[0],confidence:0.9};
  return Response.json({model:'jev-test',answers,usage:{input_tokens:100}});};
 const run=await L.labelBacklog(posts.db,{TYPESAFE_API_KEY:'k'},{now:NOW12,fetcher:postFetcher,rows:async()=>live,reserve:async()=>{reserveAsked++;return O.outsideReserve(db,NOW12);}});
 assert.equal(reserveAsked,1);
 assert.equal(run.labeled+run.failed,JEV_RUN_LIMIT-15,'posts used the cap less the reserve');
 const cap=O.outsideCap(cfg,{labeled_last_run:run.labeled,failed_last_run:run.failed});
 assert.equal(cap,15);
 let outsideCalls=0;
 const out=await O.labelOutside(db,{TYPESAFE_API_KEY:'k'},{now:NOW12,cap,fetcher:async()=>{outsideCalls++;return jevAnswer();}});
 assert.equal(out.labeled,15);
 assert.equal(run.labeled+run.failed+outsideCalls,JEV_RUN_LIMIT,'one tick, one cap: 40 calls with or without the reserve');
 // No reserve given (the backlog script, an older caller): posts take the whole cap, as before.
 const plain=await L.labelBacklog(posts.db,{TYPESAFE_API_KEY:'k'},{now:NOW12,fetcher:postFetcher,rows:async()=>readLabelRows(posts.db)});
 assert.equal(plain.labeled+plain.failed,JEV_RUN_LIMIT);
 // A reserve that fails to read holds nothing back.
 const failing=await L.labelBacklog(posts.db,{TYPESAFE_API_KEY:'k'},{now:NOW12,fetcher:postFetcher,rows:async()=>readLabelRows(posts.db),reserve:async()=>{throw new Error('no');}});
 assert.equal(failing.labeled+failing.failed,JEV_RUN_LIMIT);
 // An idle hour (no post waits) never asks for the reserve.
 let idle=0;await L.labelBacklog(posts.db,{TYPESAFE_API_KEY:'k'},{now:NOW12,fetcher:postFetcher,rows:async()=>[],reserve:async()=>{idle++;return 15;}});
 assert.equal(idle,0);assert.ok(LABEL_VERSION>0);
});

test('The free checks run at read time and before Jev: another language, under 25 seconds and a licensed track are never asked about, and unknown skips nothing',async()=>{
 const {db,sql}=database();
 const now=new Date('2026-10-12T16:00:00Z');
 const put=(id,caption,duration,audio)=>sql.prepare("INSERT INTO discovered_posts (id,platform,handle,url,published_at,first_seen_at,last_seen_at,observed_at,views,likes,comments,caption,duration,search_term,search_kind,actor,sponsored,payload) VALUES (?,'Instagram',?,?,'2026-10-11T12:00:00.000Z','2026-10-12T13:00:00.000Z','2026-10-12T13:00:00.000Z','2026-10-12T13:00:00.000Z',300000,9000,100,?,?,'ai tools','instagram_keyword','actor',0,?)")
  .run('instagram:'+id,'stranger'+id,'https://www.instagram.com/reel/'+id+'/',caption,duration,JSON.stringify(audio===undefined?{}:{audio}));
 const EN='Stop watering a lawn like this, here is what you should do with your hose instead of that';
 put('en',EN,40,{original:true,song:'Original audio',artist:'x'});
 put('ru','Это самый простой способ использовать нейросети для работы каждый день без лишних усилий',60,{original:true});
 put('fr',"Cette terre est mauvaise pour les tomates, mais avec du compost et une bonne couche dans le jardin tout pousse plus vite",45,{original:true});
 put('short',EN+' short',12,{original:true});
 put('music',EN+' music',50,{original:false,song:'Some hit',artist:'Someone'});
 put('unknown',EN+' unknown',null,undefined);
 const list=await O.readOutside(db,{now});
 const by=id=>list.find(v=>v.id==='instagram:'+id);
 assert.deepEqual(['en','ru','fr'].map(id=>by(id).language),['en','ru','fr']);
 assert.deepEqual([by('en').duration,by('short').duration,by('unknown').duration],[40,12,null],'an unstored length is null, never 0');
 assert.deepEqual([by('en').music,by('music').music,by('unknown').music],[false,true,null],'original audio is false, a licensed track true, not stored null');
 const {freeSkip,outsideCounts}=await import('../lib/content-workspace/decode.ts');
 assert.deepEqual(list.map(v=>[v.id.slice(10),freeSkip(v)]).sort(),[['en',null],['fr','language'],['music','music'],['ru','language'],['short','short'],['unknown',null]]);
 assert.deepEqual(outsideCounts(list),{kept:0,unsure:0,dropped:0,unchecked:2,language:2,short:1,music:1,owner_out:0});
 // Only the two that pass are sent to Jev: the cap is not spent on the others.
 const asked=[];
 const fetcher=async(url,init)=>{asked.push(JSON.parse(init.body).state.caption);return Response.json({model:'jev-test',answers:{creative:{type:'choice',choice:'save_these',confidence:0.9},niche_fit:{type:'noul',noul:0.8},comment_gate:{type:'noul',noul:0.1},...DEEP_ANSWERS},usage:{input_tokens:300}});};
 const run=await O.labelOutside(db,{TYPESAFE_API_KEY:'k'},{now,cap:10,fetcher});
 assert.equal(asked.length,2); assert.deepEqual(asked.map(c=>c.slice(0,30)).sort(),[EN.slice(0,30),(EN+' unknown').slice(0,30)].sort()); assert.equal(run.remaining,0);
});
