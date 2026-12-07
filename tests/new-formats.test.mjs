// New formats: the keyword sweep, its rules, and the two paid labellers behind it.
//
// YouTube, Jev and Claude are all stubs here: the sweep runs against a fake YouTube that counts every request, Jev is a
// counting fetcher, and Claude is a fake SDK client, so nothing leaves the process and nothing is billed. The rules
// (shortlist, the creator's usual, "not consistently viral", grouping, badges, rank) are pure and tested directly; the
// shared YouTube unit ledger is tested against the real Hot now planner so the two features provably share one cap.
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
const D=await import('../lib/format-describe.ts');
const Y=await import('../lib/youtube-search.ts');
const H=await import('../lib/hot-now.ts');
const {default:Anthropic}=await import('@anthropic-ai/sdk');

const NOW=new Date('2026-11-13T16:00:00Z');
const hoursAgo=h=>new Date(NOW.getTime()-h*3600000).toISOString();
const cfg=F.readFormatsConfig({queries:['ai tools','vibe coding','claude code'],max_queries_per_sweep:2,results_per_query:5,shortlist:{min_views:50000,min_views_per_hour:400,max:10},account_check:{max_channels:5,recent_uploads:30,min_prior_posts:8,settled_hours:48},viral_rule:{min_multiple:3,max_prior_share:0.25}});
const video=(id,o={})=>({id,url:'https://www.youtube.com/shorts/'+id,title:'Title '+id,description:null,channel_id:'UC'+id,channel:'Channel '+id,published_at:hoursAgo(24),views:200000,comments:null,duration:40,thumbnail:null,query:'ai tools',first_seen_at:NOW.toISOString(),last_seen_at:NOW.toISOString(),account:null,...o});
const ctx=(o={})=>({watch:new Set(),collected:()=>false,dismissed:new Set(),...o});

/** D1 over node:sqlite with every migration applied, as in tests/hot-now.test.mjs. */
function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 const db={prepare(query){return {bind(...values){return statement(query,values);},...statement(query,[])};},async batch(statements){return statements.map(s=>s.run());}};
 function statement(query,values){return {async all(){return {results:sql.prepare(query).all(...values)};},async first(){return sql.prepare(query).get(...values)??null;},run(){const result=sql.prepare(query).run(...values);return {meta:{changes:Number(result.changes)}};}};}
 return {db,sql};
}

/* ---------------------------------------------------------------- the rules */

test('shortlist keeps fast, high-view Shorts and drops watchlist, collected, dismissed and hidden counts',()=>{
 const vids=[video('fast',{views:300000,published_at:hoursAgo(10)}),video('slow',{views:60000,published_at:hoursAgo(160)}),video('small',{views:20000}),
  video('hidden',{views:null}),video('watched',{channel:'Some.Creator'}),video('mine'),video('gone'),video('ok',{views:120000})];
 const {keep,dropped}=R.shortlist(vids,cfg.shortlist,ctx({watch:new Set(['somecreator']),collected:v=>v.id==='mine',dismissed:new Set(['gone'])}),NOW);
 assert.deepEqual(keep.map(v=>v.id),['fast','ok'],'fastest views per hour first; 60k over 160h is under 400/h');
 assert.deepEqual(dropped,{no_views:1,below_bar:2,watchlist:1,collected:1,dismissed:1,over_cap:0});
 const capped=R.shortlist([video('a'),video('b',{views:900000}),video('c')],{...cfg.shortlist,max:2},ctx(),NOW);
 assert.equal(capped.keep.length,2);assert.equal(capped.dropped.over_cap,1);assert.equal(capped.keep[0].id,'b');
});

test('the watchlist matches across platforms by handle, and a short or empty name never matches',()=>{
 const watch=new Set(['yourhandle','ab']);
 assert.equal(R.onWatchlist(watch,'Your Handle'),true);
 assert.equal(R.onWatchlist(watch,null,'@your_handle'),true);
 assert.equal(R.onWatchlist(watch,'AB'),false,'two letters is too short to trust');
 assert.equal(R.onWatchlist(watch,'🔥🔥'),false);
});

const shorts=(n,views,start=72)=>Array.from({length:n},(_,i)=>({id:'p'+i,published_at:hoursAgo(start+i*24),views}));

test('the usual needs 8 settled prior Shorts: too little history is no baseline, never a smaller median',()=>{
 const recent=[...shorts(7,10000),{id:'cand',published_at:hoursAgo(24),views:200000},{id:'fresh',published_at:hoursAgo(10),views:1}];
 const a=R.checkAccount({id:'cand',views:200000},recent,cfg,{subscribers:null,handle:'x'},NOW);
 assert.equal(a.baseline,null);assert.equal(a.multiple,null);assert.equal(a.spike,null);assert.equal(a.consistently_viral,null);
 assert.equal(a.prior_n,7,'the candidate and the post under 48h are not priors');
 assert.match(a.reason,/Not enough history: 7 settled Shorts, 8 needed/);
 assert.equal(a.subscribers,null,'a hidden subscriber count stays null');
 const ok=R.checkAccount({id:'cand',views:200000},[...recent,...shorts(3,20000,300)],cfg,{subscribers:1200,handle:'x'},NOW);
 assert.equal(ok.prior_n,10);assert.equal(ok.baseline,10000,'median of 7x10k and 3x20k');assert.equal(ok.multiple,20);
});

test('"not consistently viral": a channel that clears the bar often is not proof the format works',()=>{
 const rare=[...shorts(9,8000),...shorts(1,90000,400)];// 1 of 10 cleared 50k: 10%
 const a=R.checkAccount({id:'cand',views:100000},rare,cfg,{subscribers:5000,handle:null},NOW);
 assert.equal(a.prior_cleared,1);assert.equal(a.consistently_viral,false);assert.equal(a.spike,true,'12.5x from a channel that rarely goes viral');
 const often=[...shorts(6,8000),...shorts(4,90000,400)];// 4 of 10: 40% > 25%
 const b=R.checkAccount({id:'cand',views:500000},often,cfg,{subscribers:5000,handle:null},NOW);
 assert.equal(b.consistently_viral,true);assert.equal(b.spike,false);assert.equal(b.prior_cleared,4);assert.equal(b.bar,50000);
 const small=R.checkAccount({id:'cand',views:20000},rare,cfg,{subscribers:5000,handle:null},NOW);
 assert.equal(small.spike,false,'2.5x is under the 3x breakout bar');
});

const desc=(o={})=>({format:'phone screen recording, one tool',hook_type:'bold_claim',structure:'single_tip',layout:'phone_screen',cta:'none',topic:'AI tool',summary:'A person shows one app.',fits_known:'none',confidence:0.8,
 talking:'yes',skit:'no',ai_generated:'no',how_to_use:'Same format: hold up a gauge, say "this one valve wastes your heat", then show the fix in 3 steps.',...o});
test('the gate: the default list is confirmed talking AND English; cannot tell waits behind "not confirmed"; skits, AI, voiceover and pages are left out',()=>{
 const pick=(choice,confidence=0.9)=>({choice,confidence});
 const jev=(o={})=>R.jevAnswers({model:'jev-1.14.0',talking:pick('yes'),skit:pick('no'),ai_generated:pick('no'),english:pick('yes'),hook_type:pick('bold_claim'),structure:pick('list'),delivery:pick('talking_head'),account_kind:pick('creator'),...o});
 assert.deepEqual(R.gateOf(jev()),{verdict:'kept',reason:null});
 assert.deepEqual(R.gateOf(jev({skit:pick('yes')})),{verdict:'left_out',reason:'skit'});
 assert.deepEqual(R.gateOf(jev({ai_generated:pick('yes')})),{verdict:'left_out',reason:'ai_generated'});
 assert.deepEqual(R.gateOf(jev({english:pick('no')})),{verdict:'left_out',reason:'not_english'});
 assert.deepEqual(R.gateOf(jev({talking:pick('no')})),{verdict:'left_out',reason:'not_talking'});
 assert.deepEqual(R.gateOf(jev({talking:pick('cannot_tell')})),{verdict:'unconfirmed',reason:null});
 assert.deepEqual(R.gateOf(jev({talking:pick('yes',0.4)})),{verdict:'unconfirmed',reason:null},'an unsure yes is "cannot tell"');
 assert.deepEqual(R.gateOf(jev({english:pick('cannot_tell')})),{verdict:'unconfirmed',reason:null},'English must be judged yes for the default list');
 assert.deepEqual(R.gateOf(jev({skit:pick('yes',0.5)})),{verdict:'kept',reason:null},'an unsure skit answer drops nothing');
 assert.deepEqual(R.gateOf(null),{verdict:'unconfirmed',reason:null},'not asked yet: not confirmed, never a guess');
 assert.equal(jev().rough,true);assert.equal(jev().decided_by,'jev-1.14.0');
 // Claude, when present, confirms or corrects Jev, and the page can say which model decided.
 const fixed=R.claudeAnswers(desc({skit:'yes'}),'claude-haiku-5-5',jev());
 assert.deepEqual(R.gateOf(fixed),{verdict:'left_out',reason:'skit'});assert.equal(fixed.decided_by,'claude-haiku-5-5');assert.equal(fixed.rough,false);assert.equal(fixed.english,'yes','Claude is not asked about the audience: Jev stands');
 assert.equal(R.formatKey(jev()),'bold_claim|list|talking_head');
 assert.equal(R.leftOutLine({skit:12,ai_generated:9,not_english:31,not_talking:0}),'12 skits, 9 AI-generated, 31 not in English');
 assert.equal(R.leftOutLine({skit:1,not_talking:1}),'1 skit, 1 not a talking video');assert.equal(R.leftOutLine({}),null);
 assert.deepEqual(R.rowUnknowns({gate:R.gateOf(jev({talking:pick('cannot_tell')})),answers:jev({talking:pick('cannot_tell')})}),['talking to camera not confirmed']);
});

/* ---------------------------------------------------------------- fake YouTube */

const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
/** A YouTube that answers every endpoint the sweep calls and counts them. Channel UCb has 10 quiet Shorts and one spike. */
function youtube(){
 const calls={search:0,videos:0,channels:0,playlistItems:0,urls:[]};
 const vid=(id,channel,views,hours)=>({id,snippet:{title:'Short '+id,description:'about AI',channelId:channel,channelTitle:'Chan '+channel,publishedAt:hoursAgo(hours),thumbnails:{high:{url:`https://cdn.example/media/1`}}},statistics:{viewCount:String(views)},contentDetails:{duration:'PT40S'}});
 const all={big1:vid('big1','UCb',400000,20),big2:vid('big2','UCc',90000,30),tiny:vid('tiny','UCd',900,5),long:{...vid('long','UCe',900000,10),contentDetails:{duration:'PT9M'}}};
 for(let i=0;i<10;i++)all['old'+i]=vid('old'+i,'UCb',12000,80+i*24);
 const fetcher=async url=>{
  const u=new URL(String(url));const path=u.pathname.split('/').pop();calls[path]++;calls.urls.push(u.pathname);
  assert.ok(u.searchParams.get('key'),'every YouTube call carries the key');
  if(path==='search')return json({items:['big1','big2','tiny','long'].map(id=>({id:{videoId:id}}))});
  if(path==='videos')return json({items:u.searchParams.get('id').split(',').map(id=>all[id]).filter(Boolean)});
  if(path==='channels')return json({items:u.searchParams.get('id').split(',').map(id=>({id,snippet:{customUrl:'@'+id.toLowerCase()},statistics:id==='UCc'?{hiddenSubscriberCount:true}:{subscriberCount:'4200'},contentDetails:{relatedPlaylists:{uploads:'UU'+id}}}))});
  if(path==='playlistItems')return json({items:u.searchParams.get('playlistId')==='UUUCb'?['big1',...Array.from({length:10},(_,i)=>'old'+i)].map(v=>({contentDetails:{videoId:v}})):[{contentDetails:{videoId:'big2'}}]});
  throw new Error('unexpected '+u.pathname);
 };
 return {calls,fetcher};
}
const env={YOUTUBE_API_KEY:'yt-secret-key'};

test('a sweep shortlists, checks accounts, stores, and charges the shared YouTube ledger',async()=>{
 const {db,sql}=database();const yt=youtube();
 const run=await Y.sweepYoutube(db,env,{now:NOW,fetcher:yt.fetcher,cfg,dailyCap:2500});
 assert.equal(run.status,'succeeded');assert.equal(run.swept,3,'the 9-minute video is not a Short');
 assert.equal(run.shortlisted,2,'900 views is under the bar');
 assert.equal(yt.calls.search,2);assert.equal(yt.calls.channels,1);assert.equal(yt.calls.playlistItems,2);
 const units=JSON.parse(sql.prepare('SELECT detail FROM daily_jobs WHERE id=?').get(Y.unitsId(NOW)).detail).units;
 assert.equal(units,run.units_run,'every unit spent is on the ledger Hot now reads');
 assert.equal(run.units_run,2*100+1+1+2*2,'two searches, one stats call, one channels call, two channels x (uploads + stats)');
 const s=await S.readStored(db);const big=s.videos.find(v=>v.id==='big1');
 assert.equal(big.account.subscribers,4200);assert.equal(big.account.baseline,12000);assert.equal(big.account.spike,true);
 const hidden=s.videos.find(v=>v.id==='big2');
 assert.equal(hidden.account.subscribers,null,'hidden subscriber count stays null');assert.equal(hidden.account.baseline,null,'one Short is not enough history');
 for(const r of sql.prepare('SELECT detail FROM daily_jobs').all())assert.doesNotMatch(r.detail??'',/yt-secret-key/);
});

test('Hot now and New formats share one cap: each sees what the other spent',async()=>{
 const {db}=database();const yt=youtube();
 // Hot now has used most of the day: the sweep plans fewer queries to fit what is left, account check reserved first.
 await db.prepare("INSERT INTO daily_jobs (id,status,started_at,detail) VALUES (?,'succeeded',?,?)").bind(Y.unitsId(NOW),NOW.toISOString(),JSON.stringify({units:2350})).run();
 const plan=Y.planSweep(cfg,0,2350,2500);
 assert.equal(plan.queries.length,1,'150 units left: one search plus the reserved account check');
 const run=await Y.sweepYoutube(db,env,{now:NOW,fetcher:yt.fetcher,cfg,dailyCap:2500});
 assert.equal(run.queries.length,1);assert.ok(run.units_today<=2500,'never past the shared cap');
 // Hot now's own planner now sees the sweep's units and has no room left for a 101-unit query.
 const hot=Y.planQueries(H.config.youtube,0,run.units_today);
 assert.equal(hot.queries.length,0);
 const none=await Y.sweepYoutube(db,env,{now:NOW,fetcher:async()=>{throw new Error('must not call YouTube');},cfg,dailyCap:2500});
 assert.equal(none.status,'skipped');assert.match(none.reason,/shared YouTube cap/);
 assert.equal(Y.planSweep({...cfg,max_units_per_sweep:0},0,0,2500).queries.length,0,'the per-sweep ceiling holds too');
});

test('no YouTube key: the sweep is skipped with a plain reason and nothing is fetched or charged',async()=>{
 const {db,sql}=database();
 const run=await Y.sweepYoutube(db,{},{now:NOW,fetcher:async()=>{throw new Error('must not fetch');},cfg});
 assert.equal(run.status,'skipped');assert.equal(run.reason,Y.NO_YOUTUBE);assert.doesNotMatch(run.reason,/[A-Z]+_[A-Z_]+/,'no env var name on screen');
 assert.equal(sql.prepare('SELECT COUNT(*) n FROM daily_jobs').get().n,0);
 assert.equal(await F.formatsTick(db,{},new Date('2026-11-13T16:45:00Z'),{cfg}),null,'the cron does nothing without a key and without pending labels');
});

/* ---------------------------------------------------------------- Claude Haiku */

const message=(o={})=>({id:'msg',type:'message',role:'assistant',model:'claude-haiku-5-5',stop_reason:'end_turn',stop_details:null,content:[{type:'text',text:JSON.stringify(desc({fits_known:'how_to',layout:'talking_head'}))}],usage:{input_tokens:1200,output_tokens:300},...o});
const fakeClient=(answer)=>{const calls=[];return {calls,messages:{async create(body,opts){calls.push({body,opts});return typeof answer==='function'?answer(body):answer;}}};};
const input={title:'I made a small bench in 10 minutes',description:'with Claude',duration_seconds:42,subscribers:900,thumbnail:'https://cdn.example/media/2'};

test('Haiku: structured output, the thumbnail as an image URL, a timeout, and a cost from the list price',async()=>{
 const c=fakeClient(message());
 const d=await D.describeVideo(input,c,{now:NOW});
 const {body,opts}=c.calls[0];
 assert.equal(body.model,'claude-haiku-5-5');assert.equal(body.output_config.format.type,'json_schema');
 assert.deepEqual(body.messages[0].content[0],{type:'image',source:{type:'url',url:input.thumbnail}});
 assert.ok(opts.timeout>0);
 assert.equal(d.refused,false);assert.equal(d.description.fits_known,'how_to');
 assert.equal(d.input_tokens,1200);assert.equal(d.output_tokens,300);
 assert.ok(Math.abs(d.cost_usd-(1200*0.10+300*0.50)/1e6)<1e-12);
 const noThumb=fakeClient(message());await D.describeVideo({...input,thumbnail:null},noThumb);
 assert.equal(noThumb.calls[0].body.messages[0].content.length,1,'no image block without a thumbnail');
});

test('Haiku: a refusal is stored, not retried; malformed and cut-off answers fail; unknown usage is null, never $0',async()=>{
 const refused=await D.describeVideo(input,fakeClient(message({stop_reason:'refusal',content:[]})));
 assert.equal(refused.refused,true);assert.equal(refused.description,null);
 const noUsage=await D.describeVideo(input,fakeClient(message({usage:{}})));
 assert.equal(noUsage.cost_usd,null);assert.equal(noUsage.input_tokens,null);
 await assert.rejects(D.describeVideo(input,fakeClient(message({content:[{type:'text',text:'{"format":"x"}'}]}))),e=>e instanceof D.DescribeError&&!e.transient);
 await assert.rejects(D.describeVideo(input,fakeClient(message({content:[{type:'text',text:'not json'}]}))),e=>e instanceof D.DescribeError&&!e.transient);
 await assert.rejects(D.describeVideo(input,fakeClient(message({content:[{type:'text',text:JSON.stringify(desc({layout:'hologram'}))}]}))),/does not match/,'a value outside its list is malformed');
 await assert.rejects(D.describeVideo(input,fakeClient(message({stop_reason:'max_tokens'}))),e=>e instanceof D.DescribeError&&!e.transient);
 const throwing=e=>({messages:{async create(){throw e;}}});
 await assert.rejects(D.describeVideo(input,throwing(Anthropic.APIError.generate(429,{},'slow down',new Headers()))),e=>e instanceof D.DescribeError&&e.transient);
 await assert.rejects(D.describeVideo(input,throwing(Anthropic.APIError.generate(400,{},'bad',new Headers()))),e=>e instanceof D.DescribeError&&!e.transient);
 await assert.rejects(D.describeVideo(input,throwing(new Anthropic.APIConnectionTimeoutError())),/timed out/);
 assert.deepEqual(D.usageOf(null),{input_tokens:null,output_tokens:null,cost_usd:null});
 assert.equal(D.parseDescription(JSON.stringify(desc({confidence:7}))).confidence,1,'confidence is clamped');
});

/* ---------------------------------------------------------------- the label pass */

/** Jev's answer to the radar questions; `over` replaces single answers, e.g. {skit:'yes'}. */
const radar=(over={},niche=0.9)=>{const c=(choice,confidence=0.9)=>({type:'choice',choice,confidence});
 const base={talking:'yes',skit:'no',ai_generated:'no',english:'yes',hook_type:'bold_claim',structure:'list',delivery:'talking_head',account_kind:'creator',production:'talking_to_camera',...over};
 return json({model:'jev-1',answers:{in_niche:{type:'noul',noul:niche},...Object.fromEntries(Object.entries(base).map(([k,v])=>[k,c(v)]))},usage:{input_tokens:100}});};
/** `n` counts the gate calls (the ones that ask `talking`); the production-format question is a second call per video, counted apart in `prod`. */
const jevFetcher=(over={})=>{const calls={n:0,prod:0,bodies:[]};return {calls,fetcher:async(_u,init)=>{const b=JSON.parse(init.body);if(b.questions.talking){calls.n++;calls.bodies.push(b);}else calls.prod++;return radar(over);}};};

test('Hot now and a sweep charging the same day add up, never overwrite each other',async()=>{
 // Both start on an empty day and interleave: each request yields before it answers, so the two runs' charges alternate.
 const {db,sql}=database();const yt=youtube();
 const slow=async(u,i)=>{await new Promise(r=>setTimeout(r,1));return yt.fetcher(u,i);};
 const hot={...H.config,jev_cap_per_run:0,youtube:{...H.config.youtube,enabled:true,daily_unit_cap:2500,max_queries_per_run:2,queries:['ai','security']}};
 const [h,s]=await Promise.all([Y.searchYoutube(db,env,{now:NOW,fetcher:slow,cfg:hot,force:true}),Y.sweepYoutube(db,env,{now:NOW,fetcher:slow,cfg,dailyCap:2500})]);
 const units=JSON.parse(sql.prepare('SELECT detail FROM daily_jobs WHERE id=?').get(Y.unitsId(NOW)).detail).units;
 assert.ok(h.units_run>0&&s.units_run>0);
 assert.equal(units,h.units_run+s.units_run,'the shared ledger holds every unit both runs spent');
 // An unreadable counter is unknown: Hot now does not search on it.
 sql.prepare('UPDATE daily_jobs SET detail=? WHERE id=?').run('{"units":"many"',Y.unitsId(NOW));
 const blocked=await Y.searchYoutube(db,env,{now:NOW,fetcher:async()=>{throw new Error('must not call YouTube');},cfg:hot,force:true});
 assert.equal(blocked.status,'skipped');assert.equal(blocked.units_today,null);assert.match(blocked.reason,/could not be read/);
});

test('a null setting in the config file means the default, not the minimum',()=>{
 const c=F.readFormatsConfig({queries:['q'],every_days:null,jev_cap_per_sweep:null,shortlist:{min_views:null,max:''},instagram:{hashtags:['aitools'],reels_per_hashtag:null,budget:{monthly_usd:null}}});
 assert.equal(c.every_days,3);assert.equal(c.jev_cap_per_sweep,90);assert.equal(c.shortlist.min_views,50000);assert.equal(c.shortlist.max,30);
 assert.equal(c.instagram.reels_per_hashtag,30);assert.equal(c.instagram.budget.monthly_usd,4.5);
 assert.equal(F.readFormatsConfig({queries:['q'],every_days:0}).every_days,1,'a real 0 is still clamped to the minimum');
 assert.equal(F.formatsConfig.jev_cap_per_sweep,90);assert.equal(F.formatsConfig.jev_per_tick,30,'a default shortlist of 30 is scored in one pass');
});

test('the page says no sweep is next when none can run',()=>{
 assert.equal(R.nextSweepNote(false,'2026-11-15T16:45:00Z',()=>'Nov 15'),'none can run until setup is finished');
 assert.equal(R.nextSweepNote(true,'2026-11-15T16:45:00Z',()=>'Nov 15'),'next Nov 15');
 assert.equal(R.nextSweepNote(true,null,()=>'x'),'next not scheduled');
});

test('labels are cached by input hash: a second pass asks neither Jev nor Claude again',async()=>{
 const {db}=database();const yt=youtube();
 await Y.sweepYoutube(db,env,{now:NOW,fetcher:yt.fetcher,cfg,dailyCap:2500});
 const jev=jevFetcher(),claude=fakeClient(message());
 const keys={TYPESAFE_API_KEY:'jev-key',ANTHROPIC_API_KEY:'claude-key'};
 const first=await F.labelFormats(db,keys,{now:NOW,jevCap:10,haikuCap:10,prodCap:10,fetcher:jev.fetcher,client:claude});
 assert.equal(first.jev.scored,2);assert.equal(first.production.scored,2);assert.equal(first.haiku.described,2);assert.equal(jev.calls.n,2);assert.equal(claude.calls.length,2);
 const second=await F.labelFormats(db,keys,{now:new Date(NOW.getTime()+3600000),jevCap:10,haikuCap:10,prodCap:10,fetcher:jev.fetcher,client:claude});
 assert.equal(second.jev.asked,0);assert.equal(second.production.asked,0);assert.equal(second.haiku.asked,0);assert.equal(jev.calls.n,2);assert.equal(claude.calls.length,2,'nothing described twice');
 const view=await RD.readFormats(db,{...keys,...env},NOW,cfg);
 assert.equal(view.videos.filter(v=>v.gate.verdict==='kept').length,2);assert.equal(view.videos[0].format_info.fits_known,'how_to');assert.equal(view.videos.filter(v=>v.described==='yes').length,2);
});

test('missing Jev or Claude key: videos stay stored, unscored or "not described yet", with a plain reason',async()=>{
 const {db}=database();const yt=youtube();
 await Y.sweepYoutube(db,env,{now:NOW,fetcher:yt.fetcher,cfg,dailyCap:2500});
 const run=await F.labelFormats(db,{},{now:NOW,jevCap:10,haikuCap:10,fetcher:async()=>{throw new Error('must not call Jev');}});
 assert.equal(run.jev.error,S.NO_JEV);assert.equal(run.haiku.error,F.NO_CLAUDE);assert.equal(run.jev.asked,0);assert.equal(run.haiku.asked,0);
 const view=await RD.readFormats(db,env,NOW,cfg);
 assert.equal(view.videos.length,2);assert.ok(view.videos.every(v=>v.described==='pending'));assert.deepEqual(view.keys,{youtube:true,jev:false,claude:false});
 assert.ok(view.videos.every(v=>v.gate.verdict==='unconfirmed'&&v.answers===null),'never asked: behind "not confirmed", never shown as confirmed');
});

test('Claude is never asked about a video Jev\'s gate left out, niche does not matter, and per-tick caps hold',async()=>{
 const {db}=database();const yt=youtube();
 await Y.sweepYoutube(db,env,{now:NOW,fetcher:yt.fetcher,cfg,dailyCap:2500});
 const skit=jevFetcher({skit:'yes'});
 const claude=fakeClient(message());
 const run=await F.labelFormats(db,{TYPESAFE_API_KEY:'k',ANTHROPIC_API_KEY:'c'},{now:NOW,jevCap:1,haikuCap:5,fetcher:skit.fetcher,client:claude});
 assert.equal(run.jev.asked,1,'the per-tick Jev cap');
 assert.equal(claude.calls.length,1,'the skit is skipped; the one not asked yet is described');
 // Off-niche but a talking format: still asked, still described, still on the radar.
 const other=database();await Y.sweepYoutube(other.db,env,{now:NOW,fetcher:youtube().fetcher,cfg,dailyCap:2500});
 const offNiche={fetcher:async()=>radar({},0.05)};const c2=fakeClient(message());
 await F.labelFormats(other.db,{TYPESAFE_API_KEY:'k',ANTHROPIC_API_KEY:'c'},{now:NOW,jevCap:5,haikuCap:5,prodCap:5,fetcher:offNiche.fetcher,client:c2});
 assert.equal(c2.calls.length,2);
 const view=await RD.readFormats(other.db,env,NOW,cfg);
 assert.ok(view.videos.every(v=>v.in_niche===0.05&&v.gate.verdict==='kept'),'Jev scored it outside the niche and it is still on the radar, only marked');
 // The questions: one call per video carrying every radar question, with its own version.
 const body=skit.calls.bodies[0];
 assert.deepEqual(Object.keys(body.questions).sort(),['account_kind','ai_generated','delivery','english','hook_type','in_niche','skit','structure','talking']);
 assert.equal(S.FORMATS_JEV_VERSION,3);assert.equal(body.state.platform,'YouTube');assert.equal(body.state.duration_seconds,40);
});

test('dismissed videos leave the view and are not shortlisted again; Add to film list goes through the film-list rules',async()=>{
 const {db,sql}=database();const yt=youtube();
 await Y.sweepYoutube(db,env,{now:NOW,fetcher:yt.fetcher,cfg,dailyCap:2500});
 await F.dismiss(db,'big2',NOW);
 assert.deepEqual((await RD.readFormats(db,env,NOW,cfg)).videos.map(v=>v.id),['big1']);
 const again=await Y.sweepYoutube(db,env,{now:new Date(NOW.getTime()+3600000),fetcher:youtube().fetcher,cfg,dailyCap:2500});
 assert.equal(again.dropped.dismissed,1);
 const saved=[];const r=await F.addToFilm(db,'big1',async(_db,body)=>{saved.push(body);},NOW);
 assert.equal(r.post_id,'youtube:big1');assert.deepEqual(saved,[{post_id:'youtube:big1',status:'saved'}]);
 const lookup=sql.prepare("SELECT status,post_id,payload FROM link_lookups WHERE id='yt:big1'").get();
 assert.equal(lookup.status,'done');assert.equal(JSON.parse(lookup.payload).platform,'YouTube');assert.equal(JSON.parse(lookup.payload).sponsored,false);
 assert.equal(await F.addToFilm(db,'nope',async()=>{},NOW),null);
});

test('the cron sweeps only on its due studio time hour, once a day, then keeps labelling while caps remain',async()=>{
 const {db}=database();
 const due=[...Array(24*cfg.every_days).keys()].map(h=>new Date(Date.parse('2026-11-13T00:45:00Z')+h*3600000)).find(t=>RD.sweepDue(cfg,t));
 assert.ok(due,'a due hour exists inside one cycle');
 const yt=youtube();const claude=fakeClient(message());
 const keys={...env,TYPESAFE_API_KEY:'k',ANTHROPIC_API_KEY:'c'};const jev=jevFetcher();
 const small={...cfg,jev_per_tick:1,haiku_per_tick:1};
 const h=await F.formatsTick(db,keys,due,{cfg:small,fetcher:async(u,i)=>String(u).includes('typesafe')?jev.fetcher(u,i):yt.fetcher(u,i),client:claude});
 assert.equal(h.last_sweep.status,'succeeded');assert.equal(h.used.haiku,1);assert.ok(h.pending>0);
 const searches=yt.calls.search;
 const again=await F.formatsTick(db,keys,due,{cfg:small,fetcher:async(u,i)=>String(u).includes('typesafe')?jev.fetcher(u,i):yt.fetcher(u,i),client:claude});
 assert.equal(yt.calls.search,searches,'the day is claimed: no second sweep');
 assert.equal(again.used.haiku,2,'the next tick continued labelling');
 assert.ok(RD.nextSweep(cfg,NOW),'a next sweep time is shown');
});

test('the config file cannot raise the ceilings',()=>{
 const c=F.readFormatsConfig({queries:Array.from({length:40},(_,i)=>'q'+i),max_queries_per_sweep:99,max_units_per_sweep:99999,haiku_cap_per_sweep:500,jev_cap_per_sweep:500,account_check:{max_channels:500}});
 assert.equal(c.max_queries_per_sweep,12);assert.equal(c.max_units_per_sweep,2000);assert.equal(c.haiku_cap_per_sweep,40);assert.equal(c.jev_cap_per_sweep,150);assert.equal(c.account_check.max_channels,50);
 assert.equal(F.readFormatsConfig({queries:[]}).enabled,false,'no queries is off');
 assert.equal(F.formatsConfig.enabled,true,'the shipped file is on: the YouTube half is free');
});

test('the page is told which setup steps are missing as booleans and plain words, never a key value or an env var name',async()=>{
 const {db}=database();
 const secret={YOUTUBE_API_KEY:'yt-secret-value',TYPESAFE_API_KEY:'jev-secret-value',ANTHROPIC_API_KEY:'claude-secret-value'};
 const all=await RD.readFormats(db,secret,NOW,cfg);
 assert.deepEqual(all.keys,{youtube:true,jev:true,claude:true});
 assert.doesNotMatch(JSON.stringify(all),/secret-value/,'no key value in what the API returns');
 assert.deepEqual((await RD.readFormats(db,{},NOW,cfg)).keys,{youtube:false,jev:false,claude:false});
 assert.deepEqual((await RD.readFormats(db,{YOUTUBE_API_KEY:'  ',ANTHROPIC_API_KEY:'c'},NOW,cfg)).keys,{youtube:false,jev:false,claude:true},'a blank key is not a key');
 assert.deepEqual(R.setupGaps({youtube:true,jev:true,claude:true}),[]);
 const gaps=R.setupGaps({youtube:false,jev:false,claude:false});
 assert.deepEqual(gaps.map(g=>[g.id,g.title,g.blocks]),[['youtube','YouTube search key not added yet',true],['jev','AI labeller key not added yet',true],['claude','Claude key not added yet',false]]);
 assert.match(gaps[0].effect,/nothing will appear here until it is added/);assert.match(gaps[1].effect,/no formats will appear until it is added/);
 assert.match(gaps[2].effect,/marked rough/,'Claude is optional: Jev alone still makes the radar work');assert.match(gaps[2].effect,/ideas for your own version appear once it is added/);
 assert.deepEqual(R.setupGaps({youtube:true,jev:false,claude:true}).map(g=>[g.id,g.blocks]),[['jev',false]],'Claude alone can still judge formats');
 for(const g of gaps)assert.doesNotMatch(g.title+' '+g.effect,/[A-Z]+_[A-Z_]+/,'no env var name on screen');
 assert.deepEqual(R.setupGaps({youtube:true,jev:true,claude:false}).map(g=>g.id),['claude']);
 // That the page shows the notice first, in these words and with no env var, is rendered and checked in tests/formats-render.test.mjs.
});
