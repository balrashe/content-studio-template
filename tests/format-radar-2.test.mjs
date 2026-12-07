// The format radar, round 2 (2026-11-14): what the default list shows, honest multiples, the breakout order, "Formats
// catching on", where the paid account checks go, and the sweep lock. Every test runs the shipped code on node:sqlite with
// every migration applied. Apify, Jev and Claude are fakes that record what they are asked: nothing leaves the process.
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
const P=await import('../lib/new-formats-production.ts');

const NOW=new Date('2026-11-13T16:00:00Z');
const hoursAgo=h=>new Date(NOW.getTime()-h*3600000).toISOString();
const ON={FORMATS_INSTAGRAM_ENABLED:'1',APIFY_TOKEN:'apify-secret-token',TYPESAFE_API_KEY:'jev-key'};
const cfg=F.readFormatsConfig({queries:['ai tools'],results_per_query:5,max_queries_per_sweep:1,instagram:{hashtags:['aitools','vibecoding','cybersecurity']}});

function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 const db={prepare(query){return {bind(...values){return statement(query,values);},...statement(query,[])};},async batch(statements){return statements.map(s=>s.run());}};
 function statement(query,values){return {async all(){return {results:sql.prepare(query).all(...values)};},async first(){return sql.prepare(query).get(...values)??null;},run(){const result=sql.prepare(query).run(...values);return {meta:{changes:Number(result.changes)}};}};}
 return {db,sql};
}
/** A hashtag or account scraper row in the field names apify/instagram-hashtag-scraper used on 2026-11-13. */
const reel=(shortCode,owner,o={})=>({id:'3760'+shortCode.length+shortCode.charCodeAt(4),type:'Video',shortCode,caption:'Here is the one rule I tell every new gardener',url:'https://www.instagram.com/p/'+shortCode+'/',
 commentsCount:10,likesCount:900,igPlayCount:480000,timestamp:hoursAgo(48),ownerFullName:'Owner '+owner,ownerUsername:owner,productType:'clips',videoDuration:30,isPinned:false,hashtags:['aitools'],...o});
const priors=(owner,n,views,start=96)=>Array.from({length:n},(_,i)=>reel('DRp'+owner.replace(/\W/g,'').slice(0,4)+String(i).padStart(4,'0'),owner,{igPlayCount:views,timestamp:hoursAgo(start+i*48)}));
function actors(rows){
 const starts=[];
 const run=async(actor,input,_token,tuning,onStarted)=>{starts.push({actor,input,tuning});await onStarted?.({id:'run-'+starts.length,status:'RUNNING',defaultDatasetId:'d'});
  return {rows:actor===I.IG_HASHTAG_ACTOR?rows.hashtag:rows.account??[],run:{id:'run-'+starts.length,status:'SUCCEEDED',defaultDatasetId:'d',usageTotalUsd:0.01}};};
 return {starts,run};
}
const json=data=>new Response(JSON.stringify(data),{status:200,headers:{'Content-Type':'application/json'}});
/** Jev's answer to every radar question; `over` replaces single answers. */
const radar=(over={})=>{const c=(choice,confidence=0.9)=>({type:'choice',choice,confidence});
 const base={talking:'yes',skit:'no',ai_generated:'no',english:'yes',hook_type:'warning',structure:'tutorial',delivery:'talking_head',account_kind:'creator',production:'talking_to_camera',...over};
 return json({model:'jev-1.14.0',answers:{in_niche:{type:'noul',noul:0.4},...Object.fromEntries(Object.entries(base).map(([k,v])=>[k,c(v)]))},usage:{input_tokens:100}});};
const jevOnly=(over=()=>({}))=>async(url,init)=>String(url).startsWith('https://api.typesafe.ai/')?radar(over(JSON.parse(init.body))):new Response('no',{status:404});
const pick=(choice,confidence=0.9)=>({choice,confidence});
const answers=(o={})=>R.jevAnswers({model:'jev-1.14.0',talking:pick('yes'),skit:pick('no'),ai_generated:pick('no'),english:pick('yes'),hook_type:pick('warning'),structure:pick('tutorial'),delivery:pick('talking_head'),account_kind:pick('creator'),...o});
const putRaw=(sql,id,label)=>sql.prepare('INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET label=excluded.label').run(id,label.hash??'h',JSON.stringify(label),NOW.toISOString());
/** A Jev row seeded for a stored video also gets the answer to how it is made (a person talking to camera): that is part of being confirmed. */
const put=(sql,id,label)=>{putRaw(sql,id,label);
 if(!id.startsWith(S.JEV_PREFIX))return;
 const row=sql.prepare('SELECT label FROM outside_labels WHERE id=?').get(S.VIDEO_PREFIX+id.slice(S.JEV_PREFIX.length));
 if(row){const v=JSON.parse(row.label);putRaw(sql,S.PROD_PREFIX+v.id,{v:P.PROD_VERSION,hash:P.productionHash(v),model:'jev-1.14.0',format:'talking_to_camera',confidence:0.9,image:false,input_tokens:100,scored_at:NOW.toISOString()});}};
/** A stored Instagram candidate as the sweep writes it. */
const stored=(code,owner,o={})=>({id:'ig-'+code,platform:'Instagram',url:'https://www.instagram.com/reel/'+code+'/',title:'Caption of '+code,description:'Caption of '+code,channel_id:'ig:'+owner,channel:owner,
 published_at:hoursAgo(72),views:300000,comments:null,duration:30,thumbnail:null,query:'#aitools',first_seen_at:hoursAgo(70),last_seen_at:hoursAgo(70),account:null,language:'en',hashtags:[],audio:null,owner_name:null,...o});
const jevRow=(v,over={},version=S.FORMATS_JEV_VERSION)=>({v:version,hash:S.jevHash(v,version),model:'jev-1.14.0',in_niche:0.3,talking:pick('yes'),skit:pick('no'),ai_generated:pick('no'),english:pick('yes'),
 hook_type:pick('warning'),structure:pick('tutorial'),delivery:pick('talking_head'),...(version>=3?{account_kind:pick('creator')}:{}),image:false,input_tokens:100,scored_at:NOW.toISOString(),...over});

/* ---------------------------------------------------------------- the gate: what the default list shows */

test('voice over footage and brand, news or meme pages are left out; the default list needs talking AND English confirmed',()=>{
 assert.deepEqual(R.gateOf(answers({delivery:pick('voiceover')})),{verdict:'left_out',reason:'voiceover'},'the owner wants a person talking to camera');
 assert.deepEqual(R.gateOf(answers({delivery:pick('voiceover',0.5)})),{verdict:'kept',reason:null},'an unsure voiceover answer drops nothing');
 for(const kind of ['brand','news','aggregator'])assert.deepEqual(R.gateOf(answers({account_kind:pick(kind)})),{verdict:'left_out',reason:'not_creator'},kind);
 assert.deepEqual(R.gateOf(answers({account_kind:pick('cannot_tell')})),{verdict:'kept',reason:null},'unknown who posts it hides nothing');
 assert.deepEqual(R.gateOf(answers({english:pick('cannot_tell')})),{verdict:'unconfirmed',reason:null});
 assert.equal(R.jevAnswers({...Object.fromEntries(['talking','skit','ai_generated','english','hook_type','structure','delivery'].map(k=>[k,pick('no')])),model:'m'}).account_kind,'cannot_tell','a version 2 answer has no account kind: cannot tell, never "creator"');
 const split=R.splitView([{gate:R.gateOf(answers())},{gate:R.gateOf(answers({talking:pick('cannot_tell')}))},{gate:R.gateOf(null)},{gate:R.gateOf(answers({delivery:pick('voiceover')}))}]);
 assert.deepEqual([split.shown.length,split.unconfirmed.length,split.left_out.length],[1,2,1]);
 assert.equal(R.leftOutLine(split.counts),'1 voice over footage, nobody on camera');
 assert.equal(R.leftOutLine({not_creator:2}),'2 brand, news or meme pages');
});

test('stored version 2 answers keep the row on the page as not checked yet, and the next pass re-asks it with the account question',async()=>{
 const {db,sql}=database();
 const a=stored('DRmemePage1','meme.page'),b=stored('DRrealTalk1','real.talker');
 for(const v of [a,b]){put(sql,S.VIDEO_PREFIX+v.id,v);put(sql,S.JEV_PREFIX+v.id,jevRow(v,{},2));}
 const before=await RD.readFormats(db,{},NOW,cfg);
 // Version 2 never asked who posts it, so a news or meme page could not be told from a creator: such a row is never "kept".
 assert.deepEqual(before.videos.map(v=>[v.gate.verdict,v.answers.account_kind,v.answers.stale]),[['unconfirmed','cannot_tell',true],['unconfirmed','cannot_tell',true]],'a version 2 answer is read, but confirms nothing');
 assert.deepEqual(R.rowUnknowns(before.videos[0]),['not checked under the current questions yet']);
 const waiting=R.splitView(before.videos);
 assert.deepEqual([waiting.breakouts.length,waiting.not_checked.length,waiting.unsure.length],[0,2,0],'under "not checked yet", not under "could not confirm"');
 // What the old answers do show still leaves a row out: a skit is a skit under any question set.
 assert.deepEqual(R.gateOf({...answers({skit:pick('yes')}),stale:true}),{verdict:'left_out',reason:'skit'});
 assert.equal(R.claudeAnswers({talking:'yes',skit:'no',ai_generated:'no',hook_type:'warning',structure:'tutorial',layout:'talking_head'},'claude',before.videos[0].answers).stale,true,'Claude does not answer who posts it, so the row still waits');
 const asked=[];
 const run=await F.labelFormats(db,{TYPESAFE_API_KEY:'k'},{now:NOW,jevCap:5,haikuCap:0,fetcher:jevOnly(b=>{asked.push(b);return /meme/.test(b.state.account.username)?{account_kind:'aggregator'}:{};})});
 assert.equal(run.jev.scored,2,'both re-asked under version 3');assert.ok(asked.every(x=>'account_kind' in x.questions));
 const after=await RD.readFormats(db,{},NOW,cfg);
 assert.deepEqual(Object.fromEntries(after.videos.map(v=>[v.channel,v.gate.reason??v.gate.verdict])),{'meme.page':'not_creator','real.talker':'kept'});
 assert.ok(after.videos.every(v=>!v.answers.stale));
 // Confirmed, but its account was never measured: still not a breakout.
 const done=R.splitView(after.videos);
 assert.deepEqual([done.shown.length,done.breakouts.length,done.not_checked.map(v=>v.channel)],[1,0,['real.talker']]);
 const measured={...after.videos.find(v=>v.channel==='real.talker'),check:{state:'checked'}};
 assert.equal(R.splitView([measured]).breakouts.length,1);
 // The niche-only version 1 is still not read as an answer.
 put(sql,S.JEV_PREFIX+a.id,{v:1,hash:'0',model:'m',in_niche:0.1,input_tokens:1,scored_at:NOW.toISOString()});
 assert.equal((await RD.readFormats(db,{},NOW,cfg)).videos.find(v=>v.id===a.id).answers,null);
});

/* ---------------------------------------------------------------- honest multiples and the order */

test('honest multiples: "100x+" above 100, the usual and its reel count, a thin baseline, other big reels, unchecked said plainly',()=>{
 assert.equal(R.multipleWords(1333.3),'100×+');assert.equal(R.multipleWords(100),'100×');assert.equal(R.multipleWords(25.38),'25×');assert.equal(R.multipleWords(2.27),'2.3×');assert.equal(R.multipleWords(null),null);
 // A thin account's 1333x: a usual of 1,800 from 6 reels, while the same account had just posted 80k, 25k and 12k.
 const acct={checked_at:NOW.toISOString(),subscribers:null,handle:'example_found_account',baseline:1800,prior_n:6,prior_cleared:0,bar:20000,multiple:1333.3,consistently_viral:false,spike:true,reason:null,
  recent:[{id:'ig-cand',published_at:hoursAgo(40),views:2400000},{id:'a',published_at:hoursAgo(20),views:80000},{id:'b',published_at:hoursAgo(30),views:25000},{id:'c',published_at:hoursAgo(35),views:12000},{id:'d',published_at:hoursAgo(90),views:1870},{id:'p',published_at:hoursAgo(30),views:90000,paid:true}]};
 const c=R.reelCheck({id:'ig-cand',account:acct},3);
 assert.equal(c.state,'checked');assert.equal(c.thin,true,'6 reels is under 8, and 1,800 is under 2,000');assert.equal(c.others_big,3,'80k, 25k and 12k clear 3x the usual; the paid reel does not count');
 assert.equal(c.breakout,true);assert.ok(Math.abs(c.score-Math.log10(11))<1e-12,'a thin baseline ranks as 10x at most');
 const solid=R.reelCheck({id:'x',account:{...acct,baseline:7000,prior_n:10,multiple:120.0,recent:[]}},3);
 assert.equal(solid.thin,false);assert.equal(solid.others_big,0);assert.ok(Math.abs(solid.score-Math.log10(101))<1e-12,'capped at 100');
 assert.equal(R.reelCheck({id:'y',account:{...acct,baseline:5000,prior_n:7,recent:[]}},3).thin,true,'7 reels is thin even on a big usual');
 assert.deepEqual(R.reelCheck({id:'z',account:null},3),{state:'unchecked',multiple:null,baseline:null,prior_n:0,thin:false,others_big:0,breakout:false,score:null});
 assert.equal(R.reelCheck({id:'z',account:{...acct,baseline:null,multiple:null,prior_n:3}},3).state,'no_history');
 // The order: checked first by capped score, the thin 1333x below a solid 120x and a solid 25x; unchecked last even with more views.
 const row=(id,check,views,pace)=>({id,check,views,pace});
 const ranked=R.rankReels([row('thin1333',c,2400000,9),row('unchecked',R.reelCheck({id:'u',account:null},3),9000000,500),row('solid120',solid,908137,3),
  row('solid25',R.reelCheck({id:'s',account:{...acct,baseline:5265,prior_n:8,multiple:25.4,recent:[]}},3),133646,1)]);
 assert.deepEqual(ranked.map(r=>r.id),['solid120','solid25','thin1333','unchecked']);
});

test('Formats catching on: a format on 2+ different accounts inside 7 days among shown reels; never one account, a week apart, an "other" key or an always-viral account',()=>{
 const v=(id,channel,hours,account=null)=>({video:stored(id,channel,{published_at:hoursAgo(hours),account}),answers:answers()});
 const rules=cfg.badges;
 const two=R.catchingOnFormats([v('A1','alpha',10),v('B1','beta',100)],rules);
 assert.equal(two.length,1);assert.equal(two[0].accounts,2);assert.equal(two[0].plain,'A warning + steps, talking to camera');assert.equal(two[0].rough,true);assert.deepEqual(two[0].video_ids,['ig-A1','ig-B1']);
 assert.deepEqual(R.catchingOnFormats([v('A1','alpha',10),v('A2','alpha',30)],rules),[],'one creator twice is one creator');
 assert.deepEqual(R.catchingOnFormats([v('A1','alpha',10),v('B1','beta',10+8*24)],rules),[],'8 days apart');
 const other=x=>({...x,answers:answers({hook_type:pick('other')})});
 assert.deepEqual(R.catchingOnFormats([other(v('A1','alpha',10)),other(v('B1','beta',20))],rules),[],'"an opening line" names nothing a creator could copy');
 assert.deepEqual(R.catchingOnFormats([v('A1','alpha',10),v('B1','beta',20,{consistently_viral:true})],rules),[],'an always-viral account says more about itself than the format');
});

test('the page read: no groups, no averaged headline, the reels in breakout order with their check, catching-on from shown reels only',async()=>{
 const {db,sql}=database();
 const acct=(baseline,prior_n,multiple)=>({checked_at:hoursAgo(1),subscribers:null,handle:'x',recent:[],baseline,prior_n,prior_cleared:0,bar:20000,multiple,consistently_viral:false,spike:multiple>=3,reason:null});
 const rows=[stored('DRthin00001','thin.acct',{views:2400000,account:acct(1800,6,1333.3)}),stored('DRsolid0001','solid.acct',{views:908137,account:acct(7000,10,120.0)}),
  stored('DRnone00001','none.acct',{views:5000000}),stored('DRunsure001','unsure.acct',{views:900000}),stored('DRvoice0001','voice.acct',{views:7800000})];
 for(const v of rows){put(sql,S.VIDEO_PREFIX+v.id,v);put(sql,S.JEV_PREFIX+v.id,jevRow(v,v.channel==='unsure.acct'?{talking:pick('cannot_tell')}:v.channel==='voice.acct'?{delivery:pick('voiceover')}:{}));}
 const view=await RD.readFormats(db,{},NOW,cfg);
 assert.equal('groups' in view,false);assert.equal('watchlist' in view,false);
 const split=R.splitView(view.videos);
 assert.deepEqual(split.shown.map(v=>v.channel),['solid.acct','thin.acct','none.acct']);assert.deepEqual(split.unconfirmed.map(v=>v.channel),['unsure.acct']);assert.deepEqual(split.counts.voiceover,1);
 assert.deepEqual(view.catching_on.map(f=>f.accounts),[3],'the three shown reels share one format; the unsure and voiceover reels are not counted');
});

/* ---------------------------------------------------------------- where the paid account checks go */

test('account checks: reels from earlier sweeps that never got one go first, an account checked in the last 14 days is reused, not bought',async()=>{
 const {db,sql}=database();
 // Stored from an earlier sweep: a confirmed talking reel never checked, and an account checked three days ago (usual 10,000).
 const carried=stored('DRcarried01','carried.acct');put(sql,S.VIDEO_PREFIX+carried.id,carried);put(sql,S.JEV_PREFIX+carried.id,jevRow(carried));
 const checkedAt=hoursAgo(72),old=stored('DRreuseOld1','reuse.acct',{account:{checked_at:checkedAt,subscribers:null,handle:'reuse.acct',baseline:10000,prior_n:8,prior_cleared:0,bar:20000,multiple:30,consistently_viral:false,spike:true,reason:null,
  recent:Array.from({length:8},(_,i)=>({id:'ig-old'+i,published_at:hoursAgo(72+48+i*48),views:10000}))}});
 put(sql,S.VIDEO_PREFIX+old.id,old);put(sql,S.JEV_PREFIX+old.id,jevRow(old));
 const a=actors({hashtag:[reel('DRnewTalk01','new.talker'),reel('DRreuseNew1','reuse.acct',{igPlayCount:200000})],
  account:[reel('DRcarried01','carried.acct',{igPlayCount:350000,timestamp:hoursAgo(72)}),...priors('carried.acct',8,5000),...priors('new.talker',8,12000)]});
 const run=await I.sweepInstagram(db,ON,{now:NOW,cfg,runActor:a.run,fetcher:jevOnly(),jevCap:30});
 assert.deepEqual(a.starts[1].input.username,['carried.acct','new.talker'],'the carried reel first; reuse.acct is not bought again');
 assert.equal(a.starts[1].tuning.maxChargeUsd,I.accountRunCost(cfg.instagram,2),'priced for the accounts actually asked: never above the quoted 8');
 assert.equal(run.accounts_reused,1);assert.equal(run.carried,1);assert.equal(run.accounts_checked,2);
 assert.match(R.igSweepLine(run,['en']),/2 of 2 accounts checked \(1 from earlier sweeps\) · 1 reused from an earlier check/);
 const s=await S.readStored(db),get=id=>s.videos.find(v=>v.id===id);
 assert.equal(get('ig-DRcarried01').account.baseline,5000);assert.equal(get('ig-DRcarried01').views,350000,'the fresh count the account read returned');assert.equal(get('ig-DRcarried01').account.multiple,70);
 assert.equal(get('ig-DRcarried01').first_seen_at,carried.first_seen_at,'provenance kept');
 const reused=get('ig-DRreuseNew1').account;
 assert.equal(reused.baseline,10000);assert.equal(reused.multiple,20);assert.equal(reused.checked_at,checkedAt,'the reused check keeps its own date, so it is not reused forever');
 // Older than 14 days: bought again.
 const later=database();put(later.sql,S.VIDEO_PREFIX+old.id,{...old,account:{...old.account,checked_at:hoursAgo(24*20)}});
 const b=actors({hashtag:[reel('DRreuseNew1','reuse.acct',{igPlayCount:200000})],account:priors('reuse.acct',8,9000)});
 await I.sweepInstagram(later.db,ON,{now:NOW,cfg,runActor:b.run,fetcher:jevOnly(),jevCap:30});
 assert.deepEqual(b.starts[1].input.username,['reuse.acct']);
 // Nothing to buy: every account is fresh, so the account run is not started at all.
 const c=actors({hashtag:[reel('DRreuseNew1','reuse.acct',{igPlayCount:200000})]});const none=database();put(none.sql,S.VIDEO_PREFIX+old.id,old);
 const r3=await I.sweepInstagram(none.db,ON,{now:NOW,cfg,runActor:c.run,fetcher:jevOnly(),jevCap:30});
 assert.equal(c.starts.length,1);assert.equal(r3.accounts_asked,0);assert.equal(r3.reserved_usd,I.hashtagRunCost(cfg.instagram,3));
});

test('a reel seen again gets its multiple on the new view count, not the old one',async()=>{
 const {db}=database();
 const first=actors({hashtag:[reel('DRseenTwice','twice.acct',{igPlayCount:240000})],account:priors('twice.acct',8,8000)});
 await I.sweepInstagram(db,ON,{now:NOW,cfg,runActor:first.run,fetcher:jevOnly(),jevCap:30});
 assert.equal((await S.readStored(db)).videos[0].account.multiple,30);
 const again=actors({hashtag:[reel('DRseenTwice','twice.acct',{igPlayCount:480000})]});
 await I.sweepInstagram(db,ON,{now:new Date(NOW.getTime()+3600000),cfg,runActor:again.run,fetcher:jevOnly(),jevCap:30});
 const v=(await S.readStored(db)).videos[0];
 assert.equal(again.starts.length,1,'checked an hour ago: not bought again');assert.equal(v.views,480000);assert.equal(v.account.multiple,60);assert.equal(v.account.baseline,8000);
});

/* ---------------------------------------------------------------- the sweep lock */

test('two Sweep now presses at once buy one sweep; the lock is released after, and a dead lock frees itself',async()=>{
 const {db,sql}=database();
 let open;const gate=new Promise(r=>{open=r;});
 const a=actors({hashtag:[reel('DRlockTest1','lock.acct')],account:priors('lock.acct',8,9000)});
 const slow=async(...args)=>{await gate;return a.run(...args);};
 const options={cfg,runActor:slow,instagram:'owner',fetcher:jevOnly()};
 const p1=F.sweepNow(db,ON,NOW,options),p2=F.sweepNow(db,ON,NOW,options);
 await assert.rejects(p2,e=>e instanceof F.SweepBusyError&&/already running/.test(e.message));
 open();const h=await p1;
 assert.equal(h.instagram.last_sweep.status,'succeeded');assert.equal(a.starts.length,2,'one sweep: one hashtag run and one account run');
 assert.equal(sql.prepare('SELECT status FROM daily_jobs WHERE id=?').get(F.SWEEP_LOCK).status,'released');
 // Released: the next press runs.
 await F.sweepNow(db,ON,new Date(NOW.getTime()+60000),{...options,runActor:a.run});
 assert.equal(a.starts.length,3,'the second sweep reused the fresh account check and bought only the hashtag run');
 // A lock left running by a killed Worker blocks for SWEEP_LOCK_STALE_MS, then is taken over.
 sql.prepare("UPDATE daily_jobs SET status='running',started_at=?,detail='dead' WHERE id=?").run(NOW.toISOString(),F.SWEEP_LOCK);
 await assert.rejects(F.sweepNow(db,ON,new Date(NOW.getTime()+60000),options),F.SweepBusyError);
 assert.ok(await F.takeSweepLock(db,new Date(NOW.getTime()+F.SWEEP_LOCK_STALE_MS+1000)),'stale: taken over');
 // A late release with someone else's token frees nothing.
 await F.releaseSweepLock(db,'dead');assert.equal(sql.prepare('SELECT status FROM daily_jobs WHERE id=?').get(F.SWEEP_LOCK).status,'running');
});

test('the cron does not buy a sweep while a Sweep now holds the lock, and the route answers a busy press with 409',async()=>{
 const {db,sql}=database();
 const due=[...Array(24*cfg.every_days).keys()].map(h=>new Date(Date.parse('2026-11-13T00:45:00Z')+h*3600000)).find(t=>RD.sweepDue(cfg,t));
 assert.ok(await F.takeSweepLock(db,due));
 const a=actors({hashtag:[reel('DRcronLock1','cron.acct')]});
 assert.equal(await F.formatsTick(db,{...ON,APP_ENV:'production'},due,{cfg,runActor:a.run}),null);
 assert.equal(a.starts.length,0,'nothing bought');assert.equal(sql.prepare('SELECT status FROM daily_jobs WHERE id=?').get(F.sweepJob(due)).status,'skipped');
 const route=readFileSync(new URL('../app/api/formats/route.ts',import.meta.url),'utf8');
 assert.match(route,/e instanceof SweepBusyError\?\{status:409,code:'busy'\}/);
});

test('a changed question set is re-asked on the next ticks through the capped pass, without a sweep and without a second allowance',async()=>{
 const {db,sql}=database();
 const vids=Array.from({length:5},(_,i)=>stored('DRreask000'+i,'acct'+i));
 for(const v of vids){put(sql,S.VIDEO_PREFIX+v.id,v);put(sql,S.JEV_PREFIX+v.id,jevRow(v,{},2));}
 // The health row a sweep under the old questions left: nothing pending, the per-sweep allowance used up, no version recorded.
 const old={last_sweep:null,last_attempt:null,last_labels:null,labels_at:null,used:{jev:cfg.jev_cap_per_sweep,haiku:0},pending:0,next_offset:0,spend:{jev_usd:0,haiku_usd:0,unknown_cost_calls:0}};
 sql.prepare("INSERT INTO daily_jobs (id,status,started_at,detail) VALUES (?,?,?,?)").run(RD.HEALTH_ID,'succeeded',NOW.toISOString(),JSON.stringify(old));
 const offHour=[...Array(48).keys()].map(h=>new Date(NOW.getTime()+h*3600000)).find(t=>!RD.sweepDue(cfg,t));
 let asked=0;const fetcher=jevOnly(b=>{if(b.questions.talking)asked++;/* the production question is a second call per reel, counted apart */return {};});
 const small={...cfg,jev_per_tick:3};
 const first=await F.formatsTick(db,{TYPESAFE_API_KEY:'k'},offHour,{cfg:small,fetcher});
 assert.equal(asked,3,'the per-tick cap holds');assert.equal(first.jev_version,S.FORMATS_JEV_VERSION);assert.equal(first.used.jev,3,'a new question set starts a new allowance');assert.equal(first.pending,2);
 const second=await F.formatsTick(db,{TYPESAFE_API_KEY:'k'},offHour,{cfg:small,fetcher});
 assert.equal(asked,5);assert.equal(second.used.jev,5,'the allowance is not reset a second time');assert.equal(second.pending,0);
 assert.equal(await F.formatsTick(db,{TYPESAFE_API_KEY:'k'},offHour,{cfg:small,fetcher}),null,'all current: one row read, nothing asked');
 assert.equal(asked,5);
 const view=await RD.readFormats(db,{},offHour,cfg);
 assert.ok(view.videos.every(v=>v.gate.verdict==='kept'&&!v.answers.stale));
 // Nothing was ever swept: the tick still stops after one read.
 const empty=database();assert.equal(await F.formatsTick(empty.db,{TYPESAFE_API_KEY:'k'},offHour,{cfg:small,fetcher}),null);assert.equal(asked,5);
});
