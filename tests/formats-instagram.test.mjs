// New formats on Instagram: the paid half of the sweep.
//
// Nothing here reaches Apify, Jev or Claude. The two actors are one fake runner that records every start (actor, input,
// charge ceiling) and answers from the fixture rows below, so a test can prove both what was bought and what was never
// started. The rows are HAND-WRITTEN in the shape apify/instagram-hashtag-scraper returns (its field
// names, likesCount -1 for hidden likes, the same reel under two hashtags); they are not captured output. The account
// rows use the same field names, which an account run confirmed.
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

const R=await import('../lib/new-formats-rank.ts');
const F=await import('../lib/new-formats.ts');
const S=await import('../lib/new-formats-store.ts');
const RD=await import('../lib/new-formats-read.ts');
const I=await import('../lib/formats-instagram.ts');
const Y=await import('../lib/youtube-search.ts');
const D=await import('../lib/format-describe.ts');
const B=await import('../lib/apify-budget.ts');

const NOW=new Date('2026-11-13T16:00:00Z');
const hoursAgo=h=>new Date(NOW.getTime()-h*3600000).toISOString();
const TOKEN='apify-secret-token';
const ON={FORMATS_INSTAGRAM_ENABLED:'1',APIFY_TOKEN:TOKEN};
// The deployed Worker's environment: only it lets a cron tick buy (lib/new-formats.ts cronMayBuy).
const DEPLOYED={...ON,APP_ENV:'production'};
const base={queries:['ai tools'],results_per_query:5,max_queries_per_sweep:1};
const cfgWith=(instagram={})=>F.readFormatsConfig({...base,instagram:{hashtags:['aitools','vibecoding','cybersecurity','chatgpt'],...instagram}});
const cfg=cfgWith();

function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 const db={prepare(query){return {bind(...values){return statement(query,values);},...statement(query,[])};},async batch(statements){return statements.map(s=>s.run());}};
 function statement(query,values){return {async all(){return {results:sql.prepare(query).all(...values)};},async first(){return sql.prepare(query).get(...values)??null;},run(){const result=sql.prepare(query).run(...values);return {meta:{changes:Number(result.changes)}};}};}
 return {db,sql};
}

/* ---------------------------------------------------------------- fixture rows */

const reel=(shortCode,owner,o={})=>({inputUrl:'https://www.instagram.com/explore/tags/aitools',id:'37600000000000'+shortCode.length+shortCode.charCodeAt(2),type:'Video',shortCode,caption:'I replaced my hose with one drip line\n#aitools #ai',
 url:'https://www.instagram.com/p/'+shortCode+'/',commentsCount:310,likesCount:21000,videoPlayCount:610000,igPlayCount:480000,timestamp:hoursAgo(48),ownerFullName:'Owner '+owner,ownerUsername:owner,ownerId:'55'+owner.length,
 productType:'clips',videoDuration:31.4,paidPartnership:false,isPinned:false,sharesCount:null,hashtags:['aitools','ai'],mentions:[],displayUrl:'https://cdn.example/media/1'+shortCode+'.jpg?oe=ABC',videoUrl:'https://scontent.cdninstagram.com/v/'+shortCode+'.mp4',...o});
const HASHTAG_ROWS=[
 reel('DOaiY0Reitk','ai.builder.sam'),
 // The same reel again under a second hashtag: one candidate, not two.
 reel('DOaiY0Reitk','ai.builder.sam',{inputUrl:'https://www.instagram.com/explore/tags/vibecoding'}),
 // Hidden likes (-1) and no Instagram-only play count: likes unknown, views from videoPlayCount.
 reel('DRhiddenLk1','secops.lena',{inputUrl:'https://www.instagram.com/explore/tags/cybersecurity',likesCount:-1,igPlayCount:null,videoPlayCount:95000,timestamp:hoursAgo(72),caption:'How weeds get around mulch #cybersecurity'}),
 reel('DRpaidPrt01','promo.pete',{paidPartnership:true,igPlayCount:300000,timestamp:hoursAgo(24)}),
 reel('DRtooSmall1','tiny.tim',{igPlayCount:9000,videoPlayCount:9000}),
 reel('DRtooOld001','old.olga',{timestamp:hoursAgo(24*20)}),
 {error:'not_found',errorDescription:'Hashtag page returned no reels'},
 reel('DRaPhoto001','photo.phil',{type:'Image',igPlayCount:null,videoPlayCount:null}),
 reel('DRwatched01','Demo.Creator',{igPlayCount:200000}),
 reel('DRnoViews01','hidden.hal',{igPlayCount:-1,videoPlayCount:null})
];
/** ai.builder.sam: the candidate, 8 settled organic reels at 12k, one pinned hit, one paid reel, one too fresh. secops.lena: 3 reels. */
const ACCOUNT_ROWS=[
 reel('DOaiY0Reitk','ai.builder.sam'),
 ...Array.from({length:8},(_,i)=>reel('DRprior000'+i,'ai.builder.sam',{igPlayCount:12000,videoPlayCount:15000,timestamp:hoursAgo(96+i*48)})),
 reel('DRpinnedHit','ai.builder.sam',{igPlayCount:5000000,isPinned:true,timestamp:hoursAgo(24*200)}),
 reel('DRpaidPrior','ai.builder.sam',{igPlayCount:900000,paidPartnership:true,timestamp:hoursAgo(24*6)}),
 reel('DRfreshOne1','ai.builder.sam',{igPlayCount:400,timestamp:hoursAgo(10)}),
 reel('DRhiddenLk1','secops.lena',{igPlayCount:null,videoPlayCount:95000,timestamp:hoursAgo(72)}),
 reel('DRlenaOld01','secops.lena',{igPlayCount:8000,timestamp:hoursAgo(200)}),
 reel('DRlenaOld02','secops.lena',{igPlayCount:7000,timestamp:hoursAgo(300)})
];
/** A runner that never reaches Apify. It records each start and reports the run before answering, as the real one does. */
function actors(o={}){
 const starts=[];
 const run=async(actor,input,token,tuning,onStarted)=>{
  starts.push({actor,input,token,tuning});
  const hashtag=actor===I.IG_HASHTAG_ACTOR;
  await onStarted?.({id:hashtag?'run-hashtag':'run-account',status:'RUNNING',defaultDatasetId:'d'});
  if(o.fail===actor)throw new Error('Apify actor returned HTTP 500 for token '+token);
  return {rows:hashtag?o.hashtagRows??HASHTAG_ROWS:o.accountRows??ACCOUNT_ROWS,run:{id:hashtag?'run-hashtag':'run-account',status:'SUCCEEDED',defaultDatasetId:'d',usageTotalUsd:hashtag?0.0207:0.0353}};
 };
 return {starts,run};
}
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
/** Jev's answer to the radar questions; `over` replaces single answers, e.g. {skit:'yes'}. */
const radar=(over={},niche=0.9)=>{const c=(choice,confidence=0.9)=>({type:'choice',choice,confidence});
 const base={talking:'yes',skit:'no',ai_generated:'no',english:'yes',hook_type:'bold_claim',structure:'list',delivery:'talking_head',account_kind:'creator',production:'talking_to_camera',...over};
 return json({model:'jev-1.14.0',answers:{in_niche:{type:'noul',noul:niche},...Object.fromEntries(Object.entries(base).map(([k,v])=>[k,c(v)]))},usage:{input_tokens:100}});};
const isJev=url=>String(url).startsWith('https://api.typesafe.ai/');
/** A minimal JPEG: SOI, an APP0 segment, then a baseline frame header with this size. Enough for the size check; never decoded. */
const jpeg=(width,height)=>new Uint8Array([0xff,0xd8,0xff,0xe0,0x00,0x10,0x4a,0x46,0x49,0x46,0x00,0x01,0x01,0x00,0x00,0x01,0x00,0x01,0x00,0x00,0xff,0xc0,0x00,0x11,0x08,height>>8,height&255,width>>8,width&255,0x03,0x01,0x22,0x00,0x02,0x11,0x01,0x03,0x11,0x01,0xff,0xd9]);
const ledger=(sql,id)=>{const r=sql.prepare('SELECT detail FROM daily_jobs WHERE id=?').get(id);return r?JSON.parse(r.detail):null;};
/** The one ledger: the app's cycle row, which also carries the Instagram total as `formats_ig_usd`. */
const cycleRow=sql=>ledger(sql,B.billingCycle(NOW).key);
const LEGACY='formats:ig:spend:2026-11-06';
const watchlist=async()=>new Set(['Instagram|demo.creator','TikTok|someoneelse']);

/* ---------------------------------------------------------------- the mappers */

test('hashtag rows: hidden likes are null, the same reel is kept once, paid partnerships are marked, bad rows are skipped',()=>{
 const read=I.readHashtagRows(HASHTAG_ROWS,['aitools','vibecoding','cybersecurity'],NOW,14);
 assert.equal(read.rows,10);assert.equal(read.duplicates,1,'the reel found under two hashtags');
 assert.equal(read.unreadable,2,'the error row and the photo');assert.equal(read.too_old,1);
 const by=Object.fromEntries(read.videos.map(v=>[v.channel,v]));
 const sam=by['ai.builder.sam'];
 assert.equal(sam.id,'ig-DOaiY0Reitk');assert.equal(sam.platform,'Instagram');assert.equal(sam.url,'https://www.instagram.com/p/DOaiY0Reitk/','the scraped link is kept as the source');
 assert.equal(sam.query,'#aitools','the first hashtag that found it');
 assert.equal(sam.views,480000);assert.equal(sam.views_field,'igPlayCount','Instagram-only plays win when present');
 assert.equal(sam.likes,21000);assert.equal(sam.title,'I replaced my hose with one drip line','the first caption line stands in for a title');
 assert.match(sam.description,/#aitools #ai/);assert.equal(sam.thumbnail,null,'an expiring image link is not stored');assert.equal(sam.duration,31);
 const lena=by['secops.lena'];
 assert.equal(lena.likes,null,'-1 means hidden: unknown, never -1 and never 0');
 assert.equal(lena.views,95000);assert.equal(lena.views_field,'videoPlayCount','the fallback when the Instagram-only count is missing');
 assert.equal(lena.query,'#cybersecurity');
 assert.equal(by['promo.pete'].paid_partnership,true);assert.equal(sam.paid_partnership,false);
 assert.equal(by['hidden.hal'].views,null,'a negative play count is a hidden count');
 assert.equal(read.names.get('ig-DRwatched01'),'Owner Demo.Creator');
 assert.doesNotMatch(JSON.stringify(read.videos),/cdninstagram/,'no signed media link is kept');
});

test('a row is read defensively: other field names, a Unix time, a missing metric is null, an unusable row is dropped',()=>{
 const r=I.readReel({code:'DrQgAIh9uo1',owner:{username:'@Some.One',followersCount:5400},takenAtTimestamp:Math.floor(NOW.getTime()/1000)-3600,video:{playCount:'1200',duration:12.2},likeCount:40});
 assert.equal(r.code,'DrQgAIh9uo1');assert.equal(r.username,'Some.One');assert.equal(r.views,1200);assert.equal(r.views_field,'video.playCount');assert.equal(r.followers,5400);
 assert.equal(r.published_at,hoursAgo(1));assert.equal(r.comments,null);assert.equal(r.caption,null);assert.equal(r.media_id,null);
 assert.equal(r.url,'https://www.instagram.com/reel/DrQgAIh9uo1/','no scraped link: the canonical reel link');
 assert.equal(I.readReel({url:'https://www.instagram.com/reel/DLVUn-IH0jn/',ownerUsername:'a.b',timestamp:hoursAgo(5)}).code,'DLVUn-IH0jn','the shortcode can come from the link');
 assert.equal(I.readReel({shortCode:'DRnoOwner01',timestamp:hoursAgo(5)}),null,'no owner');
 assert.equal(I.readReel({shortCode:'DRnoDate001',ownerUsername:'a.b'}),null,'no date is not guessed');
 assert.equal(I.readReel(null),null);assert.equal(I.readReel('x'),null);
 // A disclosure in the caption marks it too, through the shared sponsorship rule.
 assert.equal(I.readReel(reel('DRadTagged1','x.y',{hashtags:['ad']})).paid,true);
});

test('the account check: pinned reels are dropped, paid partnerships never set the usual, and 6 settled reels are needed',()=>{
 const accounts=I.readAccountRows(ACCOUNT_ROWS);
 const sam=accounts.get('ig:ai.builder.sam'),lena=accounts.get('ig:secops.lena');
 assert.equal(sam.recent.length,11,'12 rows minus the pinned one');assert.ok(!sam.recent.some(r=>r.id==='ig-DRpinnedHit'));
 assert.equal(sam.recent.find(r=>r.id==='ig-DRpaidPrior').paid,true);assert.equal(sam.followers,null,'no follower field in the rows: unknown');
 const rules=I.instagramRules(cfg.instagram,cfg.badges);
 const a=R.checkAccount({id:'ig-DOaiY0Reitk',views:480000},sam.recent,rules,{subscribers:sam.followers,handle:'ai.builder.sam'},NOW,'reel');
 assert.equal(a.prior_n,8,'not the candidate, not the paid reel, not the one under 48 hours');
 assert.equal(a.baseline,12000);assert.equal(a.multiple,40);assert.equal(a.bar,20000);assert.equal(a.prior_cleared,0);assert.equal(a.consistently_viral,false);assert.equal(a.spike,true);
 // Had the paid reel counted, the median of nine would still be 12000, but its 900k would have cleared the bar.
 const withPaid=R.checkAccount({id:'ig-DOaiY0Reitk',views:480000},sam.recent.map(r=>({...r,paid:false})),rules,{subscribers:null,handle:'x'},NOW,'reel');
 assert.equal(withPaid.prior_n,9);assert.equal(withPaid.prior_cleared,1);
 const short=R.checkAccount({id:'ig-DRhiddenLk1',views:95000},lena.recent,rules,{subscribers:null,handle:'secops.lena'},NOW,'reel');
 assert.equal(short.baseline,null);assert.equal(short.spike,null);assert.match(short.reason,/Not enough history: 2 settled reels, 6 needed/);
 assert.equal(cfg.instagram.account_check.min_prior_posts,6);assert.equal(cfg.account_check.min_prior_posts,8,'YouTube keeps its own minimum');
});

/* ---------------------------------------------------------------- price and config */

test('the shipped defaults: 3 hashtags x 30 reels and 8 accounts x 12 reels is $0.429 a sweep at worst',()=>{
 const ig=F.formatsConfig.instagram;
 assert.equal(ig.enabled,true);assert.equal(ig.hashtags_per_sweep,3);assert.equal(ig.reels_per_hashtag,30);assert.equal(ig.hashtags.length,15);
 assert.ok(ig.hashtags.includes('cybersecurity')&&ig.hashtags.includes('vibecoding'),'the security angle and building with AI are both swept');
 // The radar's mix: a third niche tags, the rest talking-format tags, so every sweep of three takes one niche tag and two format tags.
 const niche=['aitools','cybersecurity','chatgpt','claudeai','vibecoding'];
 assert.equal(ig.hashtags.filter(h=>niche.includes(h)).length,5);
 for(let offset=0;offset<ig.hashtags.length;offset+=3)assert.equal(I.planHashtags(ig,offset).hashtags.filter(h=>niche.includes(h)).length,1,'one niche tag per sweep at offset '+offset);
 assert.ok(['storytime','hottake','unpopularopinion','greenscreen','commentary','talkinghead'].every(h=>ig.hashtags.includes(h)));
 // Tags that by nature bring faceless or footage-with-voiceover reels are out (didyouknow was 11 of 36 shown rows).
 assert.ok(['didyouknow','explained','productivity','moneytips'].every(h=>!ig.hashtags.includes(h)));
 assert.equal(ig.jev_cover_image,true);
 assert.deepEqual(ig.account_check,{max_accounts:8,reels_per_account:12,min_prior_posts:6,settled_hours:48,reuse_days:14});
 assert.deepEqual(ig.shortlist,{min_views:20000,min_views_per_hour:100,max:30});
 assert.deepEqual(ig.budget,{per_sweep_usd:0.5,monthly_usd:4.5});
 assert.equal(I.hashtagRunCost(ig,3),0.207);assert.equal(I.accountRunCost(ig,8),0.222,'96 x $0.0023 + the $0.001 start fee, up to the next tenth of a cent');
 const e=I.instagramEstimate(ig,F.formatsConfig.every_days);
 assert.equal(e.total_usd,0.429);assert.equal(e.reels,90);assert.equal(e.account_reels,96);
 assert.equal(e.sweeps_per_month,11);assert.equal(e.month_usd,4.719,'11 scheduled sweeps would pass $4.50: the monthly cap stops the last one');
 assert.ok(e.total_usd<=ig.budget.per_sweep_usd,'one default sweep fits the per-sweep cap');
 assert.ok(I.hashtagRunCost(ig,3)<=0.25&&I.accountRunCost(ig,8)<=0.25,'each run fits the app-wide $0.25 per-run ceiling in wrangler.jsonc');
 assert.equal(JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8')).vars.FORMATS_INSTAGRAM_ENABLED,'0','the paid switch ships off');
});

test('the config file cannot raise the Instagram ceilings, and the hashtags rotate',()=>{
 const c=I.readInstagramConfig({hashtags:Array.from({length:12},(_,i)=>'#Tag'+i),hashtags_per_sweep:99,reels_per_hashtag:999,account_check:{max_accounts:99,reels_per_account:99},budget:{per_sweep_usd:50,monthly_usd:500},price:{hashtag_per_result_usd:0,reel_per_result_usd:-1}});
 assert.equal(c.hashtags_per_sweep,5);assert.equal(c.reels_per_hashtag,50);assert.equal(c.account_check.max_accounts,15);assert.equal(c.account_check.reels_per_account,20);
 assert.deepEqual(c.budget,{per_sweep_usd:1,monthly_usd:5});
 assert.equal(c.price.hashtag_per_result_usd,0.0005,'a price cannot be zeroed to make a run look free');assert.equal(c.price.reel_per_result_usd,0.0005);
 assert.equal(c.hashtags[0],'tag0','the # and the case are dropped');
 assert.equal(I.readInstagramConfig({hashtags:[]}).enabled,false);assert.equal(I.readInstagramConfig(undefined).enabled,false,'no hashtags is off');
 const first=I.planHashtags(cfg.instagram,0),second=I.planHashtags(cfg.instagram,first.next);
 assert.deepEqual(first.hashtags,['aitools','vibecoding','cybersecurity']);assert.deepEqual(second.hashtags,['chatgpt','aitools','vibecoding']);
});

/* ---------------------------------------------------------------- the sweep */

test('a sweep buys two runs at their worst-case ceilings, stores candidates, and writes one ledger',async()=>{
 const {db,sql}=database();
 // One more row than the shared fixture: a reel your library already holds, by its link.
 const a=actors({hashtagRows:[...HASHTAG_ROWS,reel('DRcollect01','already.mine',{igPlayCount:700000})]});
 const run=await I.sweepInstagram(db,ON,{now:NOW,cfg,runActor:a.run,watchlist,collected:async()=>({ids:new Set(),urls:new Set(['https://www.instagram.com/p/drcollect01'])})});
 assert.equal(run.status,'succeeded');assert.equal(run.reason,null);
 assert.deepEqual(run.hashtags,['aitools','vibecoding','cybersecurity']);assert.equal(run.requested,90);assert.equal(run.returned,11);
 assert.equal(run.swept,7);assert.equal(run.duplicates,1);assert.equal(run.unreadable,2);assert.equal(run.too_old,1);
 assert.deepEqual(run.dropped,{no_views:1,below_bar:1,watchlist:1,collected:1,dismissed:0,over_cap:0,language:0});
 assert.equal(run.shortlisted,3);assert.equal(run.accounts_asked,3);assert.equal(run.accounts_checked,2,'promo.pete returned no rows');
 // What was started, with what, and capped at what.
 assert.equal(a.starts.length,2);
 assert.equal(a.starts[0].actor,'apify~instagram-hashtag-scraper');assert.deepEqual(a.starts[0].input,{hashtags:['aitools','vibecoding','cybersecurity'],resultsType:'reels',resultsLimit:30});
 assert.equal(a.starts[0].tuning.maxChargeUsd,0.207,'the run is capped at exactly the worst case that was reserved');
 assert.equal(a.starts[1].actor,'apify~instagram-reel-scraper');
 assert.deepEqual(a.starts[1].input,{username:['promo.pete','ai.builder.sam','secops.lena'],resultsLimit:12,skipPinnedPosts:true},'fastest candidates first, one run, no paid add-on');
 assert.equal(a.starts[1].tuning.maxChargeUsd,0.084,'3 accounts x 12 x $0.0023 + $0.001, rounded up');
 assert.equal(run.reserved_usd,0.291);assert.ok(Math.abs(run.usage_usd-0.056)<1e-9);assert.deepEqual(run.run_ids,['run-hashtag','run-account']);
 // One row holds both totals: the app-wide cycle and the New formats Instagram share of it.
 const app=cycleRow(sql);assert.ok(Math.abs(app.spent_usd-0.291)<1e-9);assert.equal(app.runs,2);
 assert.ok(Math.abs(app.formats_ig_usd-0.291)<1e-9);assert.ok(Math.abs(app.formats_ig_usage_usd-0.056)<1e-9);
 assert.equal(ledger(sql,LEGACY),null,'no second ledger row');
 // Stored like the YouTube rows, with the account check.
 const s=await S.readStored(db);
 assert.deepEqual(s.videos.map(v=>v.id).sort(),['ig-DOaiY0Reitk','ig-DRhiddenLk1','ig-DRpaidPrt01']);
 const sam=s.videos.find(v=>v.id==='ig-DOaiY0Reitk');
 assert.equal(sam.account.baseline,12000);assert.equal(sam.account.spike,true);assert.equal(sam.account.handle,'ai.builder.sam');
 assert.equal(s.videos.find(v=>v.id==='ig-DRhiddenLk1').account.baseline,null);
 assert.equal(s.videos.find(v=>v.id==='ig-DRpaidPrt01').account,null,'no rows came back for that account');
 for(const r of [...sql.prepare('SELECT detail FROM daily_jobs').all(),...sql.prepare('SELECT label detail FROM outside_labels').all()])assert.doesNotMatch(r.detail??'',new RegExp(TOKEN));
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM outside_labels WHERE id LIKE 'formats:video:%'").get().n,3,'no migration: formats:video:<id> rows');
});

test('a watched account is dropped before its account check is paid for, by username or full name',async()=>{
 const {db}=database();const a=actors({hashtagRows:[reel('DRwatched01','Demo.Creator'),reel('DRfullName1','unrelated.handle',{ownerFullName:'Example Creator Three'})]});
 const run=await I.sweepInstagram(db,ON,{now:NOW,cfg,runActor:a.run,watchlist:async()=>new Set(['Instagram|demo.creator','Instagram|example_creator_three'])});
 assert.equal(run.dropped.watchlist,2);assert.equal(run.shortlisted,0);
 assert.equal(a.starts.length,1,'no account run: there was nobody left to check');
 assert.deepEqual([...S.watchHandles(new Set(['Instagram|demo.creator','YouTube|@Some_One','plainhandle']))].sort(),['democreator','plainhandle','someone']);
});

test('the switch off, no key, or config off: nothing is started, reserved or charged, and the reason has no setting name',async()=>{
 const {db,sql}=database();const a=actors();
 for(const [env,c,reason] of [[{APIFY_TOKEN:TOKEN},cfg,I.IG_OFF],[{APIFY_TOKEN:TOKEN,FORMATS_INSTAGRAM_ENABLED:'true'},cfg,I.IG_OFF],[{FORMATS_INSTAGRAM_ENABLED:'1'},cfg,I.NO_APIFY],[ON,cfgWith({enabled:false}),I.IG_OFF_CONFIG]]){
  const run=await I.sweepInstagram(db,env,{now:NOW,cfg:c,runActor:a.run,owner:true});
  assert.equal(run.status,'skipped');assert.equal(run.reason,reason);assert.equal(run.reserved_usd,0);
 }
 assert.equal(a.starts.length,0);assert.equal(sql.prepare('SELECT COUNT(*) n FROM daily_jobs').get().n,0,'no ledger row was written');
 for(const text of [I.IG_OFF,I.NO_APIFY])assert.doesNotMatch(text,/[A-Z]+_[A-Z_]+/);
 assert.equal(I.instagramSwitchedOn({FORMATS_INSTAGRAM_ENABLED:'1'}),true);assert.equal(I.instagramSwitchedOn({FORMATS_INSTAGRAM_ENABLED:' 1'}),false,'exactly "1"');
});

/* ---------------------------------------------------------------- budget refusals */

test('the per-sweep cap: the hashtag search fits, the account check would pass the cap and is never started',async()=>{
 const {db,sql}=database();const a=actors();
 const tight=cfgWith({budget:{per_sweep_usd:0.25,monthly_usd:4.5}});
 const run=await I.sweepInstagram(db,ON,{now:NOW,cfg:tight,runActor:a.run});
 assert.equal(a.starts.length,1);assert.equal(a.starts[0].actor,I.IG_HASHTAG_ACTOR);
 assert.equal(run.status,'partial');assert.match(run.reason,/account check.*passes the \$0\.25 limit for one sweep.*not started and nothing was charged/);
 assert.equal(run.reserved_usd,0.207);assert.ok(Math.abs(cycleRow(sql).formats_ig_usd-0.207)<1e-9,'only the run that started is on the ledger');assert.ok(Math.abs(cycleRow(sql).spent_usd-0.207)<1e-9);
 assert.equal(run.shortlisted,4,'the candidates are still stored, without an account check');
 assert.ok((await S.readStored(db)).videos.every(v=>v.account===null));
 // A cap too small for even the hashtag search refuses the whole sweep.
 const none=actors();const refused=await I.sweepInstagram(database().db,ON,{now:NOW,cfg:cfgWith({budget:{per_sweep_usd:0.1}}),runActor:none.run});
 assert.equal(refused.status,'refused');assert.equal(none.starts.length,0);assert.equal(refused.reserved_usd,0);
});

test('the monthly cap is checked and written in the same statement as the cycle budget, so a refusal leaves nothing on either',async()=>{
 // A $5.00 cycle budget, so only the New formats cap ($4.50) can refuse.
 const roomy={...ON,APIFY_CYCLE_BUDGET_USD:'5'};
 const {db,sql}=database();const a=actors();
 sql.prepare("INSERT INTO daily_jobs (id,status,started_at,detail) VALUES (?,'running',?,?)").run(B.billingCycle(NOW).key,NOW.toISOString(),JSON.stringify({spent_usd:4.4,runs:20,formats_ig_usd:4.4}));
 const run=await I.sweepInstagram(db,roomy,{now:NOW,cfg,runActor:a.run});
 assert.equal(run.status,'refused');assert.equal(a.starts.length,0);
 assert.match(run.reason,/New formats Instagram has reserved \$4\.40 of its \$4\.50 budget this cycle.*up to \$0\.21 does not fit.*nothing was charged/);
 assert.deepEqual(cycleRow(sql),{spent_usd:4.4,runs:20,formats_ig_usd:4.4},'a refusal reserves nothing on the app budget either: no charge for a run that never started');
 // Exactly filling the cap is allowed; one more run is not, and the statement itself re-checks it.
 const exact=database();exact.sql.prepare("INSERT INTO daily_jobs (id,status,started_at,detail) VALUES (?,'running',?,?)").run(B.billingCycle(NOW).key,NOW.toISOString(),JSON.stringify({spent_usd:4.293,runs:20,formats_ig_usd:4.293}));
 const scope={key:I.IG_SCOPE,capUsd:4.5,label:'New formats Instagram'};
 assert.equal((await B.reservePaidRun(exact.db,roomy,{actor:'x',maxChargeUsd:0.207,now:NOW,scope})).ok,true);
 const full=await B.reservePaidRun(exact.db,roomy,{actor:'the instagram account check',maxChargeUsd:0.057,now:NOW,scope});
 assert.equal(full.ok,false);assert.match(full.reason,/reserved \$4\.50 of its \$4\.50 budget/);
 assert.ok(Math.abs(cycleRow(exact.sql).spent_usd-4.5)<1e-9);assert.ok(Math.abs(cycleRow(exact.sql).formats_ig_usd-4.5)<1e-9);
 // The next billing cycle starts from zero.
 assert.equal((await I.instagramMonth(db,new Date('2026-12-06T00:00:01Z'))).reserved_usd,0);
});

test('the old separate Instagram ledger row still counts for its own cycle, so moving to one ledger forgets nothing',async()=>{
 const {db,sql}=database();const a=actors();
 sql.prepare("INSERT INTO daily_jobs (id,status,started_at,detail) VALUES (?,'running',?,?)").run(LEGACY,NOW.toISOString(),JSON.stringify({reserved_usd:4.4,runs:20,usage_usd:0.277}));
 assert.deepEqual(await I.instagramMonth(db,NOW),{reserved_usd:4.4,usage_usd:0.277,cycle:B.billingCycle(NOW),reason:null});
 const run=await I.sweepInstagram(db,{...ON,APIFY_CYCLE_BUDGET_USD:'5'},{now:NOW,cfg,runActor:a.run});
 assert.equal(run.status,'refused');assert.equal(a.starts.length,0);assert.match(run.reason,/reserved \$4\.40 of its \$4\.50/);
 // Under the cap, the first reservation carries the old total onto the cycle row.
 const fits=database();fits.sql.prepare("INSERT INTO daily_jobs (id,status,started_at,detail) VALUES (?,'running',?,?)").run(LEGACY,NOW.toISOString(),JSON.stringify({reserved_usd:0.277,runs:2}));
 await I.sweepInstagram(fits.db,ON,{now:NOW,cfg,runActor:actors().run});
 assert.ok(Math.abs(cycleRow(fits.sql).spent_usd-0.319)<1e-9,"the app total is only what this sweep reserved");assert.ok(Math.abs(cycleRow(fits.sql).formats_ig_usd-(0.277+0.319))<1e-9);
 assert.ok(Math.abs((await I.instagramMonth(fits.db,NOW)).reserved_usd-(0.277+0.319))<1e-9);
});

test('an unreadable Instagram total refuses: unknown spend is never read as $0',async()=>{
 for(const [id,detail] of [[B.billingCycle(NOW).key,JSON.stringify({spent_usd:0.1,runs:1,formats_ig_usd:'lots'})],[LEGACY,'{"reserved_usd":"lots"}']]){
  const {db,sql}=database();const a=actors();
  sql.prepare("INSERT INTO daily_jobs (id,status,started_at,detail) VALUES (?,'running',?,?)").run(id,NOW.toISOString(),detail);
  const run=await I.sweepInstagram(db,ON,{now:NOW,cfg,runActor:a.run});
  assert.equal(run.status,'refused');assert.equal(a.starts.length,0);assert.match(run.reason,/could not be read.*not started. Nothing was charged/);
  const month=await I.instagramMonth(db,NOW);assert.equal(month.reserved_usd,null);assert.match(month.reason,/unreadable/);
 }
 const broken={prepare(){return {bind(){return {async first(){throw new Error('D1_ERROR');}};}};}};
 assert.equal((await I.instagramMonth(broken,NOW)).reserved_usd,null,'a failed read is unknown too');
});

test('the app-wide Apify guard still applies: its per-run ceiling, cycle budget and freeze each stop the run',async()=>{
 const a=actors();
 const small=database();const perRun=await I.sweepInstagram(small.db,{...ON,APIFY_RUN_MAX_USD:'0.10'},{now:NOW,cfg,runActor:a.run});
 assert.equal(perRun.status,'refused');assert.match(perRun.reason,/exceeds the per-run ceiling of \$0\.10/);
 assert.equal(cycleRow(small.sql),null,'refused by the app-wide guard: nothing reserved anywhere');
 const spent=database();spent.sql.prepare("INSERT INTO daily_jobs (id,status,started_at,detail) VALUES (?,'running',?,?)").run(B.billingCycle(NOW).key,NOW.toISOString(),JSON.stringify({spent_usd:9.9,runs:9}));
 const cycle=await I.sweepInstagram(spent.db,ON,{now:NOW,cfg,runActor:a.run});
 assert.equal(cycle.status,'refused');assert.match(cycle.reason,/billing cycle's Apify budget is \$10\.00/);
 const frozen=database();const cron=await I.sweepInstagram(frozen.db,{...ON,APIFY_PAID_FREEZE_UNTIL:'2027-01-01T00:00:00Z'},{now:NOW,cfg,runActor:a.run});
 assert.equal(cron.status,'refused');assert.match(cron.reason,/frozen until/);
 assert.equal(a.starts.length,0,'none of the three refusals started an actor');
 // Your confirmed sweep lifts the freeze and nothing else, as POST /api/scrape does.
 const owner=await I.sweepInstagram(frozen.db,{...ON,APIFY_PAID_FREEZE_UNTIL:'2027-01-01T00:00:00Z'},{now:NOW,cfg,runActor:a.run,owner:true});
 assert.equal(owner.status,'succeeded');assert.equal(a.starts.length,2);
});

test('a run that fails after it started keeps its reservation and its run id, and never prints the key',async()=>{
 const {db,sql}=database();const a=actors({fail:I.IG_REEL_ACTOR});
 const run=await I.sweepInstagram(db,ON,{now:NOW,cfg,runActor:a.run});
 assert.equal(run.status,'partial');assert.match(run.reason,/account check: Apify actor returned HTTP 500 for token \[redacted\]/);
 assert.doesNotMatch(JSON.stringify(run),new RegExp(TOKEN));
 assert.deepEqual(run.run_ids,['run-hashtag','run-account'],'the id of the failed run is kept so its results can be looked up');
 assert.equal(run.reserved_usd,0.319,'$0.207 + $0.112 for four accounts; never refunded, because a failed run may still have been charged');
 assert.equal(run.shortlisted,4);
 const dead=actors({fail:I.IG_HASHTAG_ACTOR});const failed=await I.sweepInstagram(database().db,ON,{now:NOW,cfg,runActor:dead.run});
 assert.equal(failed.status,'failed');assert.equal(failed.reserved_usd,0.207);assert.equal(failed.next_offset,0,'the same hashtags are tried again next time');
 assert.equal(cycleRow(sql).runs,2);
});


/* ---------------------------------------------------------------- caption language and niche fit before money */

test('the caption language test: a sweep\'s foreign captions are dropped, English is kept, too short is unknown',()=>{
 const foreign=[
  ['Komen "BIBIT" dan aku kirim 5 resepnya lewat DM','id'],
  ['Oven nahi hai? Koi baat nahi. Tawa se hi 7 simple roti banao','hi'],
  ['Mucha gente cultiva tomates en macetas, pero pocos explican cómo se riega.','es'],
  ['اكتب كلمة BEANS في التعليقات وسأرسل لك الوصفة مجانا','ar'],
  ['คอมเมนต์คำว่า BEANS แล้วเราจะส่งสูตรให้ทาง DM นะครับ','th'],
  ['评论“AI”我会把这个工具的链接私信发给你','zh'],
  ['Напиши СЕМЕНА в комментариях и я пришлю схему','ru']
 ];
 for(const [caption,code] of foreign){assert.equal(I.captionLanguage(caption),code,caption);assert.equal(I.languageAllowed(['en'],I.captionLanguage(caption)),false,caption);}
 for(const caption of ['Save this before your next long ride','Comment SEEDS to get access to my tomato planting plan'])assert.equal(I.captionLanguage(caption),'en',caption);
 for(const caption of ['#aitools #claude #coding #ai','Wait for it','',null])assert.equal(I.captionLanguage(caption),null,'too short to judge: unknown, '+caption);
 assert.equal(I.languageAllowed(['en'],null),true,'unknown is kept');assert.equal(I.languageAllowed([],'es'),true,'an empty list turns the test off');
 assert.deepEqual(F.formatsConfig.instagram.languages,['en'],'English by default');
 assert.deepEqual(I.readInstagramConfig({hashtags:['a1'],languages:['EN','es','english',3]}).languages,['en','es']);
 assert.deepEqual(I.readInstagramConfig({hashtags:['a1']}).languages,['en']);
});

test('reels not in English are dropped before the shortlist and never reach the paid account check',async()=>{
 const {db}=database();
 const rows=[reel('DRhindi0001','desi.ai',{caption:'Oven nahi hai? Koi baat nahi. Tawa se hi 7 simple roti banao'}),reel('DRindo00001','indo.ai',{caption:'Komen "BIBIT" dan aku kirim 5 resepnya lewat DM'}),
  reel('DRtags00001','tags.only',{caption:'#aitools #ai #claude'}),reel('DRenglish01','english.ai',{caption:'Save this before your next long ride'})];
 const a=actors({hashtagRows:rows});
 const run=await I.sweepInstagram(db,ON,{now:NOW,cfg,runActor:a.run});
 assert.equal(run.other_language,2);assert.equal(run.unknown_language,1);assert.equal(run.dropped.language,2,'its own reason in the sweep health');
 assert.deepEqual(a.starts[1].input.username.sort(),['english.ai','tags.only'],'no money for an account the owner cannot learn from');
 const stored=(await S.readStored(db)).videos;
 assert.deepEqual(stored.map(v=>v.id).sort(),['ig-DRenglish01','ig-DRtags00001']);
 assert.equal(stored.find(v=>v.id==='ig-DRtags00001').language,null,'hashtags only: kept and marked unknown');assert.equal(stored.find(v=>v.id==='ig-DRenglish01').language,'en');
 assert.equal(R.igSweepLine(run,['en']),'4 reels read · 2 not in English by caption · 2 shortlisted · 0 of 2 accounts checked.');
 assert.equal(R.igSweepLine({swept:9,other_language:1,shortlisted:3,off_niche:2,accounts_asked:1,accounts_checked:1},['en']),'9 reels read · 1 not in English by caption · 3 shortlisted · 1 of 1 accounts checked.','a sweep record from before the radar still reads');
});

test('the format gate runs before the paid account check: a sweep\'s slop is left out, talking formats are bought',async()=>{
 const {db,sql}=database();
 // Captions of the kinds a sweep returns. Jev is a fake here: it answers the way the gate expects for each, so the
 // test proves what the code does with the answers, not how good the model is.
 const rows=[reel('DRmeme00001','meme.central',{caption:'Please help me find this trail @@@@',musicInfo:{uses_original_audio:false,song_name:'Trending Song',artist_name:'Some Artist',audio_id:'1'},igPlayCount:900000}),
  reel('DRcartoon01','ai.toons',{caption:'#ai #aivideo #aitools #reelsdaily',hashtags:['ai','aicartoon','aitools','reelsinstagram']}),
  reel('DRskit00001','funny.office',{caption:'The goats finally took our lawn #viral #funny #aitools'}),
  reel('DRbill00001','money.ai',{caption:'Save this before your next long ride'}),
  reel('DRtaste0001','editor.ai',{caption:'Comment SEEDS to get access to my tomato planting plan + other garden routines',musicInfo:{uses_original_audio:true}})];
 const answersFor=c=>/find this trail/.test(c)?{talking:'no',delivery:'other'}:/aivideo/.test(c)?{ai_generated:'yes'}:/took our lawn/.test(c)?{skit:'yes',structure:'skit'}:/next long ride/.test(c)?{talking:'cannot_tell',delivery:'cannot_tell'}:{};
 const bodies=[];const fetcher=async(url,init)=>{if(!isJev(url))return new Response('not found',{status:404});const b=JSON.parse(init.body);bodies.push(b);return radar(answersFor(b.state.caption??''),/editor|bill/.test(b.state.account.username)?0.9:0.1);};
 const a=actors({hashtagRows:rows});
 const run=await I.sweepInstagram(db,{...ON,TYPESAFE_API_KEY:'jev-key'},{now:NOW,cfg,runActor:a.run,fetcher,jevCap:30,prodCap:30});
 assert.equal(run.other_language,0,'every one of them passed the caption language test');
 assert.equal(run.jev.scored,5);assert.deepEqual(run.left_out,{skit:1,ai_generated:1,not_english:0,not_creator:0,not_talking:1,voiceover:0,excluded_format:0,owner_niche:0});
 assert.deepEqual(a.starts[1].input.username,['editor.ai','money.ai'],'confirmed talking first, then not confirmed; never a skit, a cartoon or a meme');
 assert.match(R.igSweepLine(run,['en']),/left out before the account check: 1 skit, 1 AI-generated, 1 not a talking video/);
 assert.equal(run.shortlisted,5,'left-out reels are still stored, so the page can reveal them');
 // Every free signal reaches Jev: caption, hashtags, length, sound and the account's names.
 const meme=bodies.find(b=>/find this trail/.test(b.state.caption));
 assert.deepEqual(meme.state.sound,{original_audio:false,song:'Trending Song',artist:'Some Artist'});
 assert.deepEqual(meme.state.account,{username:'meme.central',name:'Owner meme.central'});assert.equal(meme.state.duration_seconds,31);assert.deepEqual(meme.state.hashtags,['aitools','ai']);
 assert.doesNotMatch(JSON.stringify(meme.state),/cdninstagram/,'never the image link: it expires and would change the cache key');
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM outside_labels WHERE id LIKE 'formats:jev:%'").get().n,5);
 // The page: the confirmed talking reel is the default list, the unsure one waits behind "not confirmed", the three left out are counted.
 const view=await RD.readFormats(db,ON,NOW,cfg);
 const rest=R.splitView(view.videos);
 assert.deepEqual(rest.shown.map(v=>v.id),['ig-DRtaste0001']);assert.deepEqual(rest.unconfirmed.map(v=>v.id),['ig-DRbill00001']);
 assert.deepEqual(rest.counts,{skit:1,ai_generated:1,not_english:0,not_creator:0,not_talking:1,voiceover:0,excluded_format:0,owner_niche:0});
 assert.equal(view.videos.find(v=>v.id==='ig-DRskit00001').described,'left_out');
 assert.deepEqual(R.rowUnknowns(view.videos.find(v=>v.id==='ig-DRbill00001')),['talking to camera not confirmed']);
 // No Jev key: nothing is judged, the fastest accounts are checked as before, and every row says its format is not confirmed.
 const plain=database();const b=actors({hashtagRows:rows});
 const unscored=await I.sweepInstagram(plain.db,ON,{now:NOW,cfg,runActor:b.run,jevCap:30});
 assert.equal(unscored.jev.error,S.NO_JEV);assert.equal(b.starts[1].input.username.length,5);
 const v2=await RD.readFormats(plain.db,ON,NOW,cfg);
 assert.ok(v2.videos.every(v=>R.rowUnknowns(v).includes('not checked yet')));assert.equal(R.splitView(v2.videos).shown.length,0);assert.equal(R.splitView(v2.videos).unconfirmed.length,5);
});

test('Jev gets the cover image at sweep time when TypeSafe can take it, and the answer is cached by reel, never by the expiring link',async()=>{
 const {db}=database();
 const rows=[reel('DRcover0001','fits.ok'),reel('DRcoverBig1','too.tall'),reel('DRnoCover01','no.cover',{displayUrl:null})];
 const bodies=[],images=[];
 const fetcher=async(url,init)=>{
  if(isJev(url)){bodies.push({body:JSON.parse(init.body),headers:init.headers});return radar();}
  images.push(String(url));
  // 640 x 1136 fits TypeSafe's 280 to 1568 px; a 1080 x 1920 cover does not, and TypeSafe would refuse it rather than resize.
  return new Response(/DRcoverBig1/.test(String(url))?jpeg(1080,1920):jpeg(640,1136),{status:200,headers:{'Content-Type':'image/jpeg'}});
 };
 const run=await I.sweepInstagram(db,{...ON,TYPESAFE_API_KEY:'jev-key'},{now:NOW,cfg,runActor:actors({hashtagRows:rows}).run,fetcher,jevCap:30});
 assert.equal(run.jev.scored,3);assert.equal(run.jev.with_image,1);assert.equal(images.length,2,'a reel with no cover link fetches nothing');
 const withImage=bodies.find(b=>b.body.assets);
 assert.equal(withImage.headers['TypeSafe-Danger-Zone-Images'],'true','the opt-in header TypeSafe asks for with any image');
 assert.equal(withImage.body.state.cover,S.COVER_REF);assert.equal(withImage.body.assets[S.COVER_REF].format,'jpeg');assert.ok(withImage.body.assets[S.COVER_REF].data_base64.length>10);
 assert.equal(withImage.body.state.account.username,'fits.ok');
 assert.ok(bodies.filter(b=>!b.body.assets).every(b=>!('TypeSafe-Danger-Zone-Images' in b.headers)&&!('cover' in b.body.state)),'text-only calls carry no image header');
 const stored=await S.readJev(db,['ig-DRcover0001','ig-DRcoverBig1']);
 assert.equal(stored.get('ig-DRcover0001').image,true);assert.equal(stored.get('ig-DRcoverBig1').image,false);
 // The next sweep sees the same reels with fresh signed links: nothing is asked or fetched again.
 const fresh=rows.map(r=>({...r,displayUrl:r.displayUrl?r.displayUrl.replace('oe=ABC','oe=XYZ'):null}));
 const again=await I.sweepInstagram(db,{...ON,TYPESAFE_API_KEY:'jev-key'},{now:new Date(NOW.getTime()+3600000),cfg,runActor:actors({hashtagRows:fresh}).run,fetcher,jevCap:30});
 assert.equal(again.jev.asked,0);assert.equal(bodies.length,3);assert.equal(images.length,2);
 // A refused image (TypeSafe answers 400) is asked once more on the text alone; switched off in the config, no image is fetched.
 const refusing=database();let calls=0;
 const strict=async(url,init)=>{if(!isJev(url))return new Response(jpeg(640,1136),{status:200});calls++;return JSON.parse(init.body).assets?new Response('image rejected',{status:400}):radar();};
 const r2=await I.sweepInstagram(refusing.db,{...ON,TYPESAFE_API_KEY:'jev-key'},{now:NOW,cfg,runActor:actors({hashtagRows:[rows[0]]}).run,fetcher:strict,jevCap:30});
 assert.equal(r2.jev.scored,1);assert.equal(calls,2);assert.equal((await S.readJev(refusing.db,['ig-DRcover0001'])).get('ig-DRcover0001').image,false);
 const off=database();const seen=[];
 await I.sweepInstagram(off.db,{...ON,TYPESAFE_API_KEY:'jev-key'},{now:NOW,cfg:cfgWith({jev_cover_image:false}),runActor:actors({hashtagRows:[rows[0]]}).run,fetcher:async u=>{seen.push(String(u));return radar();},jevCap:30});
 assert.ok(seen.every(isJev));
 // The size check reads only the header bytes.
 assert.deepEqual(I.imageSize(jpeg(640,1136)),{format:'jpeg',width:640,height:1136});assert.equal(I.imageSize(new Uint8Array([1,2,3])),null);
 assert.equal(await I.coverImage('http://insecure.example/x.jpg',{fetcher:async()=>{throw new Error('must not fetch');}}),null);
});

test('rows stored by the old niche-only pipeline still render, as "format not confirmed", until the next sweep re-asks them',async()=>{
 const {db,sql}=database();const at=NOW.toISOString();
 const old={id:'ig-DPxAnjcaVHg',url:'https://www.instagram.com/reel/DPxAnjcaVHg/',title:'Old reel',description:'An older caption about garden helpers',channel_id:'ig:old.acct',channel:'old.acct',published_at:hoursAgo(30),views:300000,comments:null,duration:20,thumbnail:null,query:'#aitools',first_seen_at:at,last_seen_at:at,account:null,platform:'Instagram',language:'en'};
 sql.prepare('INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?)').run(S.VIDEO_PREFIX+old.id,'h',JSON.stringify(old),at);
 // A version 1 Jev answer (niche only, scored outside it) and a version 1 Claude description: neither is current any more.
 sql.prepare('INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?)').run(S.JEV_PREFIX+old.id,'00000000',JSON.stringify({v:1,hash:'00000000',model:'jev-1',in_niche:0.1,input_tokens:80,scored_at:at}),at);
 sql.prepare('INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?)').run(S.DESC_PREFIX+old.id,'11111111',JSON.stringify({v:1,hash:'11111111',model:'claude-haiku-5-5',refused:false,description:{format:'x',hook_type:'question',structure:'list',layout:'unknown',cta:'none',topic:'t',summary:'s',fits_known:'none',confidence:0.5},input_tokens:1,output_tokens:1,cost_usd:0,described_at:at}),at);
 sql.prepare("INSERT INTO daily_jobs (id,status,started_at,detail) VALUES ('formats:health','succeeded',?,?)").run(at,JSON.stringify({last_sweep:null,last_attempt:null,last_labels:null,labels_at:null,used:{jev:0,haiku:0},pending:0,next_offset:0,spend:{jev_usd:0,haiku_usd:0,unknown_cost_calls:0},
  instagram:{last_sweep:{at,status:'succeeded',reason:null,hashtags:['aitools'],requested:30,returned:30,swept:20,duplicates:0,unreadable:0,too_old:0,other_language:5,unknown_language:1,shortlisted:4,off_niche:2,accounts_asked:2,accounts_checked:2,dropped:null,jev:null,reserved_usd:0.3,usage_usd:null,run_ids:[],errors:[],next_offset:3},last_attempt:null,next_offset:3}}));
 const view=await RD.readFormats(db,ON,NOW,cfg);
 const v=view.videos[0];
 assert.equal(v.answers,null);assert.deepEqual(v.gate,{verdict:'unconfirmed',reason:null});assert.equal(v.in_niche,null,'an old niche answer is not shown as current');assert.equal(v.format_info,null);
 assert.deepEqual(R.rowUnknowns(v),['not checked yet']);assert.equal(R.splitView(view.videos).unconfirmed.length,1,'listed under "not confirmed", never hidden');
 assert.equal(R.igSweepLine(view.health.instagram.last_sweep,['en']),'20 reels read · 5 not in English by caption · 4 shortlisted · 2 of 2 accounts checked.');
 // The next label pass re-asks it under the new questions.
 const run=await F.labelFormats(db,{TYPESAFE_API_KEY:'k'},{now:NOW,jevCap:5,haikuCap:0,prodCap:5,fetcher:async()=>radar()});
 assert.equal(run.jev.scored,1);
 assert.equal((await RD.readFormats(db,ON,NOW,cfg)).videos[0].gate.verdict,'kept');
});

test('a sweep through the button scores a full default shortlist in one go and counts those calls against the sweep',async()=>{
 const {db}=database();
 const rows=Array.from({length:30},(_,i)=>reel('DRfull'+String(i).padStart(5,'0'),'acct'+i,{caption:'I built a watering timer that feeds my pots, here is how'}));
 let asked=0;const fetcher=async (url,init)=>{if(!isJev(url))return new Response('not found',{status:404});if(JSON.parse(init.body).questions.talking)asked++;/* the production question is a second call per reel, counted apart */return radar();};
 const h=await F.sweepNow(db,{...ON,TYPESAFE_API_KEY:'jev-key'},NOW,{cfg:F.readFormatsConfig({...base,instagram:{hashtags:['aitools','vibecoding','cybersecurity']}}),runActor:actors({hashtagRows:rows}).run,instagram:'owner',fetcher});
 assert.equal(h.instagram.last_attempt.shortlisted,30);assert.equal(h.instagram.last_attempt.jev.scored,30,'all 30, not 15');
 assert.equal(asked,30);assert.equal(h.used.jev,30,'the in-sweep calls count against the per-sweep cap');
 assert.ok(h.spend.jev_usd>0);
});

/* ---------------------------------------------------------------- the cron, the button and the page */

test('the cron buys Instagram only with the switch on, works with no YouTube key, and sweeps once a day',async()=>{
 const due=[...Array(24*cfg.every_days).keys()].map(h=>new Date(Date.parse('2026-11-13T00:45:00Z')+h*3600000)).find(t=>RD.sweepDue(cfg,t));
 const off=database();const never=actors();
 assert.equal(await F.formatsTick(off.db,{APIFY_TOKEN:TOKEN},due,{cfg,runActor:never.run}),null,'switch off and no YouTube key: the tick does nothing');
 assert.equal(never.starts.length,0);assert.equal(off.sql.prepare('SELECT COUNT(*) n FROM daily_jobs').get().n,0);
 // Switch off but YouTube present: the free sweep runs and Instagram is not even attempted.
 const yt=database();const fetcher=async()=>new Response(JSON.stringify({items:[]}),{status:200,headers:{'Content-Type':'application/json'}});
 const free=await F.formatsTick(yt.db,{APIFY_TOKEN:TOKEN,YOUTUBE_API_KEY:'yt'},due,{cfg,runActor:never.run,fetcher});
 assert.equal(free.instagram,undefined);assert.equal(never.starts.length,0);
 // Switch on, no YouTube key: Instagram alone is a sweep.
 const {db,sql}=database();const a=actors();
 const h=await F.formatsTick(db,DEPLOYED,due,{cfg,runActor:a.run});
 assert.equal(h.last_attempt.status,'skipped');assert.equal(h.last_attempt.reason,Y.NO_YOUTUBE);
 assert.equal(h.instagram.last_sweep.status,'succeeded');assert.equal(h.instagram.next_offset,3);assert.equal(a.starts.length,2);
 assert.equal(sql.prepare("SELECT status FROM daily_jobs WHERE id=?").get(F.sweepJob(due)).status,'succeeded');
 await F.formatsTick(db,DEPLOYED,due,{cfg,runActor:a.run});
 assert.equal(a.starts.length,2,'the day is claimed: no second paid sweep');
 // The cron is not the owner: a freeze stops it.
 const frozen=database();const f=await F.formatsTick(frozen.db,{...DEPLOYED,APIFY_PAID_FREEZE_UNTIL:'2027-01-01T00:00:00Z'},due,{cfg,runActor:a.run});
 assert.equal(f.instagram.last_attempt.status,'refused');assert.equal(f.instagram.last_sweep,null);assert.equal(a.starts.length,2);
});

test('a tick outside the deployed app never buys the Instagram sweep, whatever the switch says',async()=>{
 const due=[...Array(24*cfg.every_days).keys()].map(h=>new Date(Date.parse('2026-11-13T00:45:00Z')+h*3600000)).find(t=>RD.sweepDue(cfg,t));
 const logs=[];const real=console.log;console.log=(...a)=>logs.push(a.join(' '));
 try{
  // The local dev server (vite.config.ts), an unset value and a typo all fail closed.
  for(const APP_ENV of ['development',undefined,'Production','']){
   const {db,sql}=database();const a=actors();
   assert.equal(await F.formatsTick(db,{...ON,APP_ENV},due,{cfg,runActor:a.run}),null,'APP_ENV '+APP_ENV);
   assert.equal(a.starts.length,0,'no actor started with APP_ENV '+APP_ENV);
   assert.equal(sql.prepare('SELECT COUNT(*) n FROM daily_jobs').get().n,0,'nothing claimed and nothing reserved');
  }
  assert.equal(logs.filter(l=>l.includes('instagram sweep not bought')).length,4,'the due hour says why');
  // With a YouTube key the free half still sweeps locally; Instagram is not even attempted.
  const yt=database();const a=actors();const fetcher=async()=>new Response(JSON.stringify({items:[]}),{status:200,headers:{'Content-Type':'application/json'}});
  const free=await F.formatsTick(yt.db,{...ON,APP_ENV:'development',YOUTUBE_API_KEY:'yt'},due,{cfg,runActor:a.run,fetcher});
  assert.equal(free.instagram,undefined);assert.equal(a.starts.length,0);
  assert.equal(yt.sql.prepare("SELECT COUNT(*) n FROM daily_jobs WHERE id LIKE 'apify:cycle:%'").get().n,0,'no reservation');
 }finally{console.log=real;}
 // Your button is not the cron: a confirmed price still buys on a local machine.
 const {db}=database();const a=actors();
 const h=await F.sweepNow(db,{...ON,APP_ENV:'development'},NOW,{cfg,runActor:a.run,instagram:'owner'});
 assert.equal(h.instagram.last_sweep.status,'succeeded');assert.equal(a.starts.length,2);
 assert.equal(F.cronMayBuy({APP_ENV:'production'}),true);assert.equal(F.cronMayBuy({}),false);
});

test('the button: Instagram is bought only when asked for, and with the switch off it says so instead of failing',async()=>{
 const {db}=database();const a=actors();
 const plain=await F.sweepNow(db,ON,NOW,{cfg,runActor:a.run});
 assert.equal(plain.instagram,undefined,'no confirmed price: Instagram is not attempted');assert.equal(a.starts.length,0);
 const off=await F.sweepNow(db,{APIFY_TOKEN:TOKEN},NOW,{cfg,runActor:a.run,instagram:'owner'});
 assert.equal(off.instagram.last_attempt.status,'skipped');assert.equal(off.instagram.last_attempt.reason,I.IG_OFF);assert.equal(a.starts.length,0);
 const on=await F.sweepNow(db,ON,NOW,{cfg,runActor:a.run,instagram:'owner'});
 assert.equal(on.instagram.last_sweep.status,'succeeded');assert.equal(a.starts.length,2);
 assert.equal(on.last_labels.haiku.error,F.NO_CLAUDE,'no Claude key: stored, not described');
 // The confirmed price must be the price a sweep costs now.
 assert.equal(I.quoteMatches(0.429,0.429),true);assert.equal(I.quoteMatches(0.43,0.429),false);assert.equal(I.quoteMatches('0.429',0.429),false);assert.equal(I.quoteMatches(undefined,0.429),false);
 const route=readFileSync(new URL('../app/api/formats/route.ts',import.meta.url),'utf8');
 assert.match(route,/const denied=await authorize\(req,env\);if\(denied\)return denied;\s*const text=await req\.text\(\)/,'the owner check runs before the body is even read');
 assert.match(route,/instagram:wantsInstagram\?'owner':undefined/);assert.match(route,/quoteMatches\(body\.instagram_max_usd/);
});

test('the page gets Instagram and YouTube in one order, each judged on its own floor, and works with no Claude key',async()=>{
 const {db,sql}=database();const a=actors();
 const at=NOW.toISOString();
 const yt=(id,views,hours)=>({id,url:'https://www.youtube.com/shorts/'+id,title:'Short '+id,description:null,channel_id:'UC'+id,channel:'Chan '+id,published_at:hoursAgo(hours),views,comments:null,duration:40,thumbnail:null,query:'ai tools',first_seen_at:at,last_seen_at:at,account:null});
 // 400k in 20h is 20,000 an hour, 50x YouTube's 400 floor. 90k in 100h is 900 an hour, 2.25x.
 for(const v of [yt('ytFastOne11',400000,20),yt('ytSlowOne11',90000,100)])sql.prepare('INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?)').run(S.VIDEO_PREFIX+v.id,'h',JSON.stringify(v),at);
 await I.sweepInstagram(db,ON,{now:NOW,cfg,runActor:a.run});
 const view=await RD.readFormats(db,ON,NOW,cfg);
 // sam was checked against your usual (40x), so the owner leads; the rest have no usual and follow by pace across both platforms.
 // promo.pete: 300k in 24h = 12,500/h = 125x Instagram's floor of 100. lena: 95k in 72h = 13.2x, three reels read: no usual.
 assert.deepEqual(view.videos.map(v=>v.id),['ig-DOaiY0Reitk','ig-DRpaidPrt01','ytFastOne11','ig-DRwatched01','ig-DRhiddenLk1','ytSlowOne11']);
 assert.deepEqual(view.videos.map(v=>v.platform),['Instagram','Instagram','YouTube','Instagram','Instagram','YouTube'],'a stored row without a platform is YouTube');
 assert.equal(view.videos[1].pace,125);assert.equal(view.videos[2].pace,50);
 assert.deepEqual(view.videos.map(v=>v.check.state),['checked','unchecked','unchecked','unchecked','no_history','unchecked']);
 assert.ok(view.videos.every(v=>v.described==='pending'&&v.format_info===null),'no Claude key: ranked rows, described "not yet"');
 assert.ok(view.videos.every(v=>/^https:\/\/www\.(instagram|youtube)\.com\//.test(v.url)),'every row keeps its source link');
 assert.equal(R.splitView(view.videos).shown.length,0,'no Jev key: nothing is confirmed, so the default list is empty');
 // What the page needs to quote the price and the month, as numbers and booleans only.
 const i=view.instagram;
 assert.equal(i.ready,true);assert.equal(i.switched_on,true);assert.equal(i.apify,true);assert.equal(i.estimate.total_usd,I.instagramEstimate(cfg.instagram,cfg.every_days).total_usd);
 assert.ok(Math.abs(i.month.reserved_usd-0.319)<1e-9,'the hashtag search plus a four-account check');assert.equal(i.budget.monthly_usd,4.5);assert.equal(i.rules.shortlist.min_views,20000);assert.equal(view.rules.shortlist.min_views,50000);
 assert.doesNotMatch(JSON.stringify(view),new RegExp(TOKEN),'the key never reaches the page');
 const offView=await RD.readFormats(db,{},NOW,cfg);
 assert.equal(offView.instagram.ready,false);assert.equal(offView.instagram.switched_on,false);assert.equal(offView.instagram.apify,false);
 assert.deepEqual(R.setupGaps({youtube:false,jev:true,claude:true},true).map(g=>[g.id,g.blocks]),[['youtube',false]],'YouTube is optional once Instagram can sweep');
});

test('labels: Jev and Claude get a Reel as a caption only, both platforms share the capped calls, and they group together',async()=>{
 const {db,sql}=database();const a=actors();const at=NOW.toISOString();
 const yt=id=>({id,url:'https://www.youtube.com/shorts/'+id,title:'Short '+id,description:'about AI',channel_id:'UC'+id,channel:'Chan '+id,published_at:hoursAgo(10),views:900000,comments:null,duration:40,thumbnail:'https://cdn.example/media/2'+id+'/hqdefault.jpg',query:'ai tools',first_seen_at:at,last_seen_at:at,account:null});
 for(const v of [yt('ytAAAAAAAAA'),yt('ytBBBBBBBBB'),yt('ytCCCCCCCCC')])sql.prepare('INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?)').run(S.VIDEO_PREFIX+v.id,'h',JSON.stringify(v),at);
 await I.sweepInstagram(db,ON,{now:NOW,cfg,runActor:a.run});
 const jevBodies=[];const jev=async(_u,init)=>{jevBodies.push(JSON.parse(init.body));return radar();};
 const answer={format:'one tool, claim about hours saved',hook_type:'bold_claim',structure:'single_tip',layout:'talking_head',cta:'none',topic:'AI agents',summary:'One tool that saves time.',fits_known:'none',confidence:0.8,
  talking:'yes',skit:'no',ai_generated:'no',how_to_use:'Same format: name one garden tool, say how many hours it saved, then show it on one bench.'};
 const claudeCalls=[];const claude={messages:{async create(body){claudeCalls.push(body);return {id:'m',type:'message',role:'assistant',model:'claude-haiku-5-5',stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify(answer)}],usage:{input_tokens:400,output_tokens:120}};}}};
 const run=await F.labelFormats(db,{TYPESAFE_API_KEY:'k',ANTHROPIC_API_KEY:'c'},{now:NOW,jevCap:4,haikuCap:4,fetcher:jev,client:claude});
 assert.equal(run.jev.asked,4);assert.equal(run.haiku.asked,4);
 const asked=claudeCalls.map(b=>/Reel/.test(b.messages[0].content.at(-1).text)?'ig':'yt');
 assert.deepEqual(asked.slice().sort(),['ig','ig','yt','yt'],'the capped calls are shared: two each, though every Short here is faster than every Reel');
 const reelCall=claudeCalls.find(b=>/Reel/.test(b.messages[0].content.at(-1).text));
 assert.equal(reelCall.messages[0].content.length,1,'no image block for a Reel');assert.match(reelCall.system,/Instagram Reel.*no picture/);
 assert.match(reelCall.messages[0].content[0].text,/"caption":/);assert.match(reelCall.messages[0].content[0].text,/"hashtags":\["aitools","ai"\]/);assert.doesNotMatch(JSON.stringify(reelCall),/cdninstagram/);
 assert.match(reelCall.system,/AI tools, building with AI and cybersecurity/,'"how you\'d use it" is written for the owner\'s lane');
 assert.ok(['talking','skit','ai_generated','how_to_use'].every(k=>reelCall.output_config.format.schema.required.includes(k)));assert.equal(D.DESCRIBE_VERSION,2);
 const shortCall=claudeCalls.find(b=>!/Reel/.test(b.messages[0].content.at(-1).text));
 assert.equal(shortCall.messages[0].content[0].type,'image');assert.match(shortCall.system,/YouTube Short/);
 assert.ok(jevBodies.some(b=>b.state.platform==='Instagram')&&jevBodies.some(b=>b.state.platform==='YouTube'),'each platform is named in what Jev reads');
 // Described reels of both platforms share one format key: the format is the unit, not the platform. Claude's answers win and its idea rides on the row.
 const view=await RD.readFormats(db,ON,NOW,cfg);
 const described=view.videos.filter(v=>v.described==='yes');
 assert.equal(described.length,4);assert.ok(described.every(v=>v.format_key==='bold_claim|single_tip|talking_head'&&v.answers.rough===false&&v.format_info.how_to_use===answer.how_to_use));
 assert.ok(described.every(v=>v.answers.decided_by==='claude-haiku-5-5'),'the page can say which model decided');
 assert.deepEqual([...new Set(described.map(v=>v.platform))].sort(),['Instagram','YouTube']);
 // A Short's inputs and hashes are what they were before Instagram existed, so nothing stored is asked again.
 const short=yt('ytAAAAAAAAA');
 assert.deepEqual(D.describeState(RD.describeInputOf(short)),{title:'Short ytAAAAAAAAA',description:'about AI',duration_seconds:40,subscribers:null,thumbnail:short.thumbnail});
 assert.deepEqual(S.jevState(short),{platform:'YouTube',title:'Short ytAAAAAAAAA',description:'about AI',duration_seconds:40,account:{name:'Chan ytAAAAAAAAA'}});
 assert.deepEqual(R.takeTurns([{id:1},{id:2,platform:'Instagram'},{id:3},{id:4,platform:'Instagram'},{id:5}]).map(x=>x.id),[2,1,4,3,5]);
});

test('Add to film list and Dismiss work for a Reel; a paid partnership is saved as one, so the film list can refuse it',async()=>{
 const {db,sql}=database();const a=actors();
 await I.sweepInstagram(db,ON,{now:NOW,cfg,runActor:a.run});
 const saved=[];const r=await F.addToFilm(db,'ig-DOaiY0Reitk',async(_db,body)=>{saved.push(body);},NOW);
 assert.match(r.post_id,/^instagram:\d+$/);assert.deepEqual(saved,[{post_id:r.post_id,status:'saved'}]);
 const lookup=sql.prepare("SELECT url,platform,status,post_id,payload FROM link_lookups WHERE id='ig:DOaiY0Reitk'").get();
 assert.equal(lookup.platform,'Instagram');assert.equal(lookup.status,'done');assert.equal(lookup.url,'https://www.instagram.com/p/DOaiY0Reitk/');
 const post=JSON.parse(lookup.payload);
 assert.equal(post.platform,'Instagram');assert.equal(post.creator,'ai.builder.sam');assert.equal(post.views,480000);assert.equal(post.likes,21000);assert.equal(post.saves,null);
 assert.equal(post.hook_source,'caption','a caption is not a spoken hook');assert.equal(post.transcript,null);assert.equal(post.sponsored,false);assert.equal(post.baseline,12000);
 await F.addToFilm(db,'ig-DRhiddenLk1',async()=>{},NOW);
 const hidden=JSON.parse(sql.prepare("SELECT payload FROM link_lookups WHERE id='ig:DRhiddenLk1'").get().payload);
 assert.equal(hidden.likes,null);assert.match(hidden.missing_reason,/like count is hidden/);
 await F.addToFilm(db,'ig-DRpaidPrt01',async()=>{},NOW);
 assert.equal(JSON.parse(sql.prepare("SELECT payload FROM link_lookups WHERE id='ig:DRpaidPrt01'").get().payload).sponsored,true);
 await F.dismiss(db,'ig-DOaiY0Reitk',NOW);
 assert.ok(!(await RD.readFormats(db,ON,NOW,cfg)).videos.some(v=>v.id==='ig-DOaiY0Reitk'));
 const again=await I.sweepInstagram(db,ON,{now:new Date(NOW.getTime()+3600000),cfg,runActor:a.run});
 assert.equal(again.dropped.dismissed,1,'a dismissed reel is not shortlisted again');
 assert.match('ig-DOaiY0Reitk',/^[\w-]{6,20}$/,'the stored id passes the route\'s id check');
});

test('the page never names a setting, shows the price before it spends, and has a platform filter',()=>{
 const page=readFileSync(new URL('../components/content-workspace/formats.tsx',import.meta.url),'utf8');
 assert.doesNotMatch(page,/FORMATS_INSTAGRAM_ENABLED|APIFY_TOKEN|APIFY_[A-Z_]+/,'no env var name in the page');
 assert.match(page,/Sweep now · up to \$\{money\(ig!\.estimate\.total_usd\)\}/,'the worst-case price is on the button');
 assert.match(page,/instagram_max_usd:data!\.instagram\.estimate\.total_usd/,'and the same figure is what the request confirms');
 assert.match(page,/Instagram is switched off, so sweeps search YouTube only and cost nothing/);
 assert.match(page,/Instagram this month/);assert.match(page,/label="Platform"/);assert.match(page,/Paid partnership/);
});
