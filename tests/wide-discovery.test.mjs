// Wide discovery (lib/wide-rotation.ts, lib/jev-wide.ts): Decode, Hot now and the format radar look past the AI niche.
// Everything paid is mocked end to end: every Apify actor run goes to an injected runner or a stubbed fetch, every Jev
// call to an injected fetcher, and the YouTube client is never called, so nothing leaves this file and nothing is charged.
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

const W=await import('../lib/wide-rotation.ts');
const J=await import('../lib/jev-wide.ts');
const F=await import('../lib/decode-finder.ts');
const O=await import('../lib/decode-outside.ts');
const D=await import('../lib/jev-deep.ts');
const S=await import('../lib/content-workspace/shortlist.ts');
const C=await import('../lib/content-workspace/decode.ts');
const B=await import('../lib/apify-budget.ts');
const Y=await import('../lib/youtube-search.ts');
const H=await import('../lib/hot-now.ts');
const NF=await import('../lib/new-formats.ts');
const {dayIndexOf}=await import('../lib/outside-posts.ts');
const samples=JSON.parse(readFileSync(new URL('./fixtures/outside-tiktok-samples.json',import.meta.url),'utf8'));
const raw=JSON.parse(readFileSync(new URL('../config/decode-outside.json',import.meta.url),'utf8'));

function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 const db={prepare(query){return {bind(...values){return statement(query,values);},...statement(query,[])};},async batch(statements){sql.exec('BEGIN');try{const results=statements.map(s=>s.run());sql.exec('COMMIT');return results;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 function statement(query,values){return {async all(){return {results:sql.prepare(query).all(...values)};},async first(){return sql.prepare(query).get(...values)??null;},run(){const r=sql.prepare(query).run(...values);return {meta:{changes:Number(r.changes)}};}};}
 return {db,sql};
}
const known=async()=>({ids:new Set(),urls:new Set()});
const original=globalThis.fetch;
afterEach(()=>{globalThis.fetch=original;});

const NICHE=raw.instagram_keywords.keywords,WIDE=raw.instagram_keywords.wide_keywords;
const termsOf=r=>r.terms.map(t=>t.term);

/* ---------------------------------------------------------------- the rotation */

test('The rotation is deterministic, takes the same number of terms every sweep, and splits them by the configured share',()=>{
 for(let start=0;start<40;start+=8){
  const a=W.rotate(NICHE,WIDE,8,0.5,start),b=W.rotate(NICHE,WIDE,8,0.5,start);
  assert.deepEqual(a,b,'the same slot always gives the same terms');
  assert.equal(a.terms.length,8);assert.equal(a.terms.filter(t=>t.group==='wide').length,4,'half and half');assert.equal(a.next,start+8);
  assert.equal(new Set(termsOf(a)).size,8,'no term twice in one sweep');
 }
 assert.deepEqual(termsOf(W.rotate(['a','b','c'],['x','y'],4,0.5,0)),['a','x','b','y'],'niche, wide, niche, wide');
 assert.equal(W.rotate(NICHE,WIDE,8,0.25,0).terms.filter(t=>t.group==='wide').length,2,'a quarter wide is 2 of 8');
 assert.equal(W.rotate(NICHE,WIDE,8,0,0).terms.filter(t=>t.group==='wide').length,0);
 assert.equal(W.rotate(NICHE,WIDE,8,1,0).terms.filter(t=>t.group==='niche').length,0);
});

test('Every term of both groups comes round over successive sweeps, whatever the sizes',()=>{
 const cases=[[NICHE,WIDE,8,0.5],[raw.tiktok_hashtags.hashtags,raw.tiktok_hashtags.wide_hashtags,3,0.5],[['a','b','c','d','e'],['x'],3,0.4],[['a'],['x','y','z','w'],2,0.5]];
 for(const [niche,wide,take,share] of cases){
  const seen=new Set();let slot=0;
  for(let sweep=0;sweep<niche.length+wide.length&&seen.size<niche.length+wide.length;sweep++){const r=W.rotate(niche,wide,take,share,slot);r.terms.forEach(t=>seen.add(t.term));slot=r.next;}
  assert.deepEqual([...seen].sort(),[...niche,...wide].sort(),`all ${niche.length+wide.length} terms were searched`);
 }
 // 3 niche + 6 wide terms, 3 a run: the shipped TikTok lists are all covered inside 6 runs.
 const tt=raw.tiktok_hashtags,seen=new Set();let slot=0;
 for(let run=0;run<6;run++){const r=W.rotate(tt.hashtags,tt.wide_hashtags,3,0.5,slot);assert.equal(r.terms.length,3);r.terms.forEach(t=>seen.add(t.term));slot=r.next;}
 assert.equal(seen.size,9);
});

test('An empty group gives its slots to the other, a short list never makes a sweep bigger, and with the switch off only the niche list is used as before',()=>{
 assert.deepEqual(termsOf(W.rotate(['a','b'],[],2,0.5,0)),['a','b']);
 assert.deepEqual(termsOf(W.rotate([],['x','y'],2,0.5,0)),['x','y']);
 assert.ok(W.rotate(['a'],['x'],8,0.5,0).terms.length<=2,'two terms exist, so at most two are searched');
 const off=W.chooseTerms({on:false,niche:NICHE,wide:WIDE,take:8,share:0.5,cursor:99,fallbackSlot:99});
 assert.deepEqual(termsOf(off),NICHE.slice(0,8),'off: the first niche terms, whatever the cursor says');
 assert.equal(W.wideSwitchedOn({WIDE_DISCOVERY_ENABLED:'1'}),true);
 for(const v of ['0','true','yes',' 1','',undefined])assert.equal(W.wideSwitchedOn({WIDE_DISCOVERY_ENABLED:v}),false,'only exactly "1"');
 const cfg=JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8').replace(/^\s*\/\/.*$/gm,''));
 // Owner approved the three sweeps on 2026-11-24; the switch-off behaviour above is tested with an explicit env, not this file.
 for(const k of ['WIDE_DISCOVERY_ENABLED','DECODE_TIKTOK_ENABLED','DECODE_FINDER_ENABLED'])assert.equal(cfg.vars[k],'0',k+' ships off');
 for(const k of ['FORMATS_INSTAGRAM_ENABLED','JEV_REMAKE_ENABLED','TRANSCRIPTS_ENABLED'])assert.equal(cfg.vars[k],'0',k+' stays off');
});

/* ---------------------------------------------------------------- the price does not move */

test('A sweep and a run cost what they always did: the same terms, the same quote, the same monthly caps, with or without a wide list',()=>{
 const f=F.finderConfig,e=F.finderEstimate(f,0.25);
 assert.deepEqual([e.keywords,e.reels,e.runs,e.total_usd,e.sweeps_per_month,e.month_usd,e.monthly_cap_usd],[8,240,3,0.552,11,6,6],'the figures in ARCHITECTURE section 5 and the existing finder test');
 const bare=F.readFinderConfig({...raw.instagram_keywords,wide_keywords:[]});
 assert.deepEqual(F.finderEstimate(bare,0.25),e,'adding the wide group does not change the quote');
 assert.equal(F.readFinderConfig({...raw.instagram_keywords,terms_per_sweep:50}).terms_per_sweep,F.HARD_KEYWORDS,'the config cannot ask for a bigger sweep');
 assert.deepEqual(f.wide_keywords,['storytime','money tips','side hustle','productivity','business advice','self improvement','fitness tips','career advice','marketing tips','psychology facts','life hacks','founder story']);
 const t=O.outsideConfig.tiktok_hashtags,cost=O.tiktokCost(t);
 assert.deepEqual([cost.items,cost.per_run_usd,cost.runs_per_month,cost.monthly_usd,cost.ceiling_usd],[30,0.06,15,0.9,0.12]);
 assert.deepEqual(t.wide_hashtags,['storytime','moneytok','productivity','businesstok','selfimprovement','fitnesstips']);
 assert.equal(O.tiktokItems(t),O.tiktokItems({...t,wide_hashtags:[]}));
 // The Format radar and Hot now: the same queries per run, so the same free units.
 const hot=H.config.youtube,offPlan=Y.planQueries(hot,0,0,false),onPlan=Y.planQueries(hot,0,0,true);
 assert.equal(onPlan.queries.length,offPlan.queries.length);assert.equal(onPlan.units,offPlan.units);
 assert.equal(onPlan.wide.length,2,'half of 4');assert.deepEqual(offPlan.queries,hot.queries.slice(0,4),'off: as before');
 const cfg=NF.formatsConfig,offSweep=Y.planSweep(cfg,0,0,2500,false),onSweep=Y.planSweep(cfg,0,0,2500,true);
 assert.equal(onSweep.queries.length,offSweep.queries.length);assert.equal(onSweep.units,offSweep.units);assert.equal(onSweep.wide.length,4,'half of 8');
 assert.deepEqual(Y.planSweep(cfg,0,0,2500,true).queries,onSweep.queries,'deterministic');
});

test('Hot now and the radar cover every wide and niche query over successive runs, inside the same units',()=>{
 const hot=H.config.youtube;let slot=0;const seen=new Set();
 for(let i=0;i<6;i++){const p=Y.planQueries(hot,slot,0,true);assert.equal(p.queries.length,4);assert.equal(p.units,404);p.queries.forEach(q=>seen.add(q));slot=p.next;}
 assert.deepEqual([...seen].sort(),[...hot.queries,...hot.wide_queries].sort());
 const cfg=NF.formatsConfig;slot=0;const radar=new Set();
 for(let i=0;i<5;i++){const p=Y.planSweep(cfg,slot,0,2500,true);p.queries.forEach(q=>radar.add(q));slot=p.next;}
 assert.deepEqual([...radar].sort(),[...cfg.queries,...cfg.wide_queries].sort());
});

/* ---------------------------------------------------------------- the paid searches */

const ON={APIFY_TOKEN:'test-token',APIFY_PAID_FREEZE_UNTIL:'off',DECODE_FINDER_ENABLED:'1',APP_ENV:'production'};
const WIDE_ON={...ON,WIDE_DISCOVERY_ENABLED:'1'};
const cfg=F.finderConfig;
const dueDay=['2026-11-16','2026-11-17','2026-11-18'].find(d=>dayIndexOf(d+'T17:30:00Z')%cfg.every_days===0);
const DUE=new Date(dueDay+'T17:30:00Z');
const later=n=>new Date(DUE.getTime()+n*cfg.every_days*86400000);
const reel=(i,over={})=>({inputUrl:'https://www.instagram.com/explore/tags/aitools/',id:'37000000000000000'+String(i).padStart(2,'0'),type:'Video',shortCode:'Dabcde'+String(i).padStart(4,'0'),
 caption:`Storytime: how I paid off my debt in two years, part ${i}`,url:`https://www.instagram.com/p/Dabcde${String(i).padStart(4,'0')}/`,commentsCount:40+i,displayUrl:`https://scontent.cdninstagram.com/v/cover${i}.jpg`,
 likesCount:3000+i,videoPlayCount:120000+i*1000,igPlayCount:100000+i*1000,timestamp:'2026-11-12T12:00:00.000Z',ownerFullName:'Stranger '+i,ownerUsername:'stranger'+i,ownerId:'9'+i,
 productType:'clips',videoDuration:41.5,paidPartnership:false,isPinned:false,sharesCount:12,hashtags:['storytime'],musicInfo:{uses_original_audio:true,song_name:'Original audio',artist_name:'stranger'+i},...over});
function actor(rowsFor=()=>[]){
 const starts=[];
 const run=async(name,input,token,tuning,onStarted)=>{const id='run-'+(starts.length+1);starts.push({name,input,token,tuning});await onStarted?.({id,status:'RUNNING',defaultDatasetId:'ds'});
  const rows=rowsFor(input);return {rows,run:{id,status:'SUCCEEDED',defaultDatasetId:'ds',usageTotalUsd:rows.length*0.0023}};};
 return {run,starts};
}
const spent=(sql,now,field='spent_usd')=>JSON.parse(sql.prepare('SELECT detail FROM daily_jobs WHERE id=?').get(B.billingCycle(now).key)?.detail??'{}')[field]??0;
// The sweep sends each term as a hashtag (spaces removed); the record and the page keep the term as written.
const TAGS=list=>list.map(t=>t.replace(/\s+/g,''));
const searched=a=>a.starts.flatMap(s=>s.input.hashtags);

test('With wide discovery on, three sweeps cost $0.552 each, search 8 terms, half wide, and between them search all 20 terms; the terms are on record',async()=>{
 const {db,sql}=database();const a=actor();const seen=new Set();
 for(let n=0;n<3;n++){
  const before=a.starts.length,now=later(n);
  const r=await F.runFinder(db,WIDE_ON,{now,known,runActor:a.run});
  assert.equal(r.status,'succeeded');assert.equal(r.reserved_usd,0.552,'the same price as a sweep of niche terms');
  assert.equal(a.starts.length-before,3,'the same three actor runs');
  const terms=a.starts.slice(before).flatMap(s=>s.input.hashtags);
  assert.equal(terms.length,8);assert.equal(r.wide_keywords.length,4,'the run says which of its terms came from the wide group');
  assert.ok(r.wide_keywords.every(k=>WIDE.includes(k))&&terms.filter(t=>TAGS(WIDE).includes(t)).length===4);
  terms.forEach(t=>seen.add(t));
 }
 assert.deepEqual([...seen].sort(),TAGS([...NICHE,...WIDE]).sort(),'every niche and wide term came round in three sweeps');
 assert.equal(Math.round(spent(sql,later(2),'decode_finder_usd')*1000)/1000,1.656,'three sweeps, three reservations, the same monthly scope');
 const rot=await W.readRotation(db,'finder');
 assert.equal(rot.next,Math.floor(dayIndexOf(DUE)/cfg.every_days)*8+24,'with no cursor yet the first sweep starts at the slot its date gives, and the cursor moved past all three');assert.equal(rot.history.length,3);assert.equal(rot.history[0].terms.length,8,'each sweep\'s terms are recorded, newest first');
 assert.deepEqual(rot.history[0].terms.filter(t=>t.group==='wide').map(t=>t.term),a.starts.slice(6).flatMap(s=>s.input.hashtags).filter(t=>TAGS(WIDE).includes(t)).map(t=>WIDE.find(w=>w.replace(/\s+/g,'')===t)));
});

test('With wide discovery off, a sweep searches exactly the eight niche terms it always did and writes no rotation record',async()=>{
 const {db,sql}=database();const a=actor();
 const r=await F.runFinder(db,ON,{now:DUE,known,runActor:a.run});
 assert.equal(r.status,'succeeded');
 assert.deepEqual(a.starts.map(s=>s.input.hashtags),[['aitools','vibecoding','claudecode'],['chatgpttips','aiagents','aiautomation'],['cursorai','aiforbusiness']]);
 assert.equal(r.reserved_usd,0.552);assert.equal(r.wide_keywords.length,0);
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM daily_jobs WHERE id LIKE 'wide-rotation:%'").get().n,0);
});

test('Flags off means no paid call is even attempted, with wide discovery on or off',async()=>{
 globalThis.fetch=async url=>{throw new Error('a request left the process: '+url);};
 // The wide switch alone buys nothing: the finder and the TikTok search keep their own switches.
 const a=actor();const {db,sql}=database();
 for(const env of [{...WIDE_ON,DECODE_FINDER_ENABLED:'0'},{...WIDE_ON,DECODE_FINDER_ENABLED:undefined}]){
  const r=await F.runFinder(db,env,{now:DUE,known,runActor:a.run});
  assert.equal(r.status,'skipped');assert.match(r.reason,/off: DECODE_FINDER_ENABLED is not 1/);
 }
 assert.equal(a.starts.length,0);assert.equal(spent(sql,DUE),0);
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM daily_jobs WHERE id LIKE 'wide-rotation:%'").get().n,0,'a refused sweep does not move the cursor');
 const tiktokDay=['2026-10-12','2026-10-13'].find(d=>dayIndexOf(d+'T16:00:00Z')%2===0);
 const t=await O.runTiktokHashtags(db,{APIFY_TOKEN:'t',WIDE_DISCOVERY_ENABLED:'1',DECODE_TIKTOK_ENABLED:'0',APP_ENV:'production'},{now:new Date(tiktokDay+'T14:30:00Z')});
 assert.equal(t.status,'skipped');assert.match(t.reason,/DECODE_TIKTOK_ENABLED is not 1/);
 // The Jev side: no key means no call, and wide discovery off means the request carries no wide question.
 const j=jev();const {db:d2}=database();
 const out=await O.labelOutside(d2,{WIDE_DISCOVERY_ENABLED:'1'},{now:DUE,cap:20,known,fetcher:j.fetcher});
 assert.equal(out.labeled,0);assert.equal(j.calls.length,0);
 // Without TYPESAFE_API_KEY a candidate waits and nothing is requested.
 await F.runFinder(d2,ON,{now:DUE,known,runActor:actor(()=>[reel(1)]).run});
 const keyless=await O.labelOutside(d2,{WIDE_DISCOVERY_ENABLED:'1'},{now:DUE,cap:20,known,fetcher:j.fetcher});
 assert.match(keyless.error,/Missing TYPESAFE_API_KEY/);assert.equal(j.calls.length,0);
});

const tiktokDue=['2026-10-12','2026-10-13'].find(d=>dayIndexOf(d+'T16:00:00Z')%2===0);
const TT_DUE=new Date(tiktokDue+'T14:30:00Z');
const TT_ENV={APIFY_TOKEN:'test-token',APIFY_PAID_FREEZE_UNTIL:'off',DECODE_TIKTOK_ENABLED:'1',APP_ENV:'production'};
function apify(rows){
 const calls=[];
 globalThis.fetch=async(url,init)=>{calls.push({url:String(url),body:init?.body?JSON.parse(init.body):null});
  if(String(url).includes('/runs?'))return Response.json({data:{id:'run-1',status:'SUCCEEDED',defaultDatasetId:'ds-1',usageTotalUsd:0.06}});
  if(String(url).includes('/datasets/ds-1/items'))return Response.json(rows);
  throw new Error('unexpected request '+url);};
 return calls;
}
test('The TikTok search takes three hashtags a run from both groups at the same $0.12 ceiling, and the next run takes the next ones',async()=>{
 const {db,sql}=database();const tt=O.outsideConfig.tiktok_hashtags,slots=n=>termsOf(W.rotate(tt.hashtags,tt.wide_hashtags,3,0.5,n));
 const row=(i)=>({...samples.tiktok_hashtag[0],id:'90000'+i,webVideoUrl:`https://www.tiktok.com/@stranger${i}/video/90000${i}`,authorMeta:{...samples.tiktok_hashtag[0].authorMeta,name:'stranger'+i},input:'vibecoding',createTimeISO:'2026-10-11T12:00:00.000Z',playCount:200000+i});
 let calls=apify([row(1)]);
 const first=await O.runTiktokHashtags(db,{...TT_ENV,WIDE_DISCOVERY_ENABLED:'1'},{now:TT_DUE});
 let start=calls.find(c=>c.url.includes('/runs?'));
 assert.match(start.url,/maxTotalChargeUsd=0\.12/,'the same ceiling as a niche-only run');
 // With no cursor yet the run starts at the slot its date gives; whichever it is, it is three hashtags and the cursor moves past them.
 const at=(await W.readRotation(db,'tiktok')).next-3;
 assert.deepEqual(start.body.hashtags,slots(at));assert.equal(start.body.resultsPerPage,10);
 assert.equal(first.requested,30);assert.deepEqual(first.wide_hashtags,start.body.hashtags.filter(h=>tt.wide_hashtags.includes(h)));
 assert.equal(spent(sql,TT_DUE),0.12);
 calls=apify([row(2)]);
 await O.runTiktokHashtags(db,{...TT_ENV,WIDE_DISCOVERY_ENABLED:'1'},{now:new Date(TT_DUE.getTime()+2*86400000)});
 start=calls.find(c=>c.url.includes('/runs?'));
 assert.deepEqual(start.body.hashtags,slots(at+3),'the next three slots of the stream');
 assert.equal((await W.readRotation(db,'tiktok')).next,at+6);
 // From slot 0 the stream runs niche, wide, niche; the run after takes wide, niche, wide.
 const zero=database();await W.writeRotation(zero.db,'tiktok',{terms:[],start:0,next:0},TT_DUE.toISOString(),null);calls=apify([row(4)]);
 await O.runTiktokHashtags(zero.db,{...TT_ENV,WIDE_DISCOVERY_ENABLED:'1'},{now:TT_DUE});
 assert.deepEqual(calls.find(c=>c.url.includes('/runs?')).body.hashtags,['vibecoding','storytime','cybersecurity']);
 calls=apify([row(5)]);await O.runTiktokHashtags(zero.db,{...TT_ENV,WIDE_DISCOVERY_ENABLED:'1'},{now:new Date(TT_DUE.getTime()+2*86400000)});
 assert.deepEqual(calls.find(c=>c.url.includes('/runs?')).body.hashtags,['moneytok','aitools','productivity']);
 // Switch off: the niche hashtags, exactly as before.
 const off=database();calls=apify([row(3)]);
 await O.runTiktokHashtags(off.db,TT_ENV,{now:TT_DUE});
 assert.deepEqual(calls.find(c=>c.url.includes('/runs?')).body.hashtags,O.outsideConfig.tiktok_hashtags.hashtags);
});

/* ---------------------------------------------------------------- Jev */

const DEEP_OK={ai_tech:{type:'noul',noul:0.04},english:{type:'noul',noul:0.95},talking_head:{type:'noul',noul:0.85},skit:{type:'noul',noul:0.05},hook_type:{type:'choice',choice:'story',confidence:0.8},dropoff_risk:{type:'choice',choice:'cannot_tell',confidence:0.9},owner_relevance:{type:'noul',noul:0.2}};
const LABEL_OK={creative:{type:'choice',choice:'save_these',confidence:0.9},niche_fit:{type:'noul',noul:0.1},comment_gate:{type:'noul',noul:0.1}};
const WIDE_OK={wide_topic:{type:'choice',choice:'money_business',confidence:0.9},wide_remake_fit:{type:'noul',noul:0.8}};
/** Answers exactly the questions asked. `usage` false: a response with no usage figure. */
const jev=(over={},usage=true)=>{const calls=[];return {calls,fetcher:async(url,init)=>{const body=JSON.parse(init.body);calls.push(body);const all={...LABEL_OK,...DEEP_OK,...WIDE_OK,...over};
 return Response.json({model:'jev-test',answers:Object.fromEntries(Object.keys(body.questions).map(k=>[k,all[k]])),...(usage?{usage:{input_tokens:1500}}:{})});}};};
const KEYS_BEFORE=['ai_tech','comment_gate','creative','english','hook_type','niche_fit','owner_relevance','skit','talking_head'];

test('The new Jev questions ride the same request as the old ones, and a request with wide discovery off is the request it always was',async()=>{
 const {db,sql}=database();
 await F.runFinder(db,ON,{now:DUE,known,runActor:actor(i=>i.hashtags[0]==='aitools'?[reel(1)]:[]).run});
 const wideJev=jev();
 const run=await O.labelOutside(db,{TYPESAFE_API_KEY:'k',WIDE_DISCOVERY_ENABLED:'1'},{now:DUE,cap:20,known,fetcher:wideJev.fetcher,cover:async()=>null});
 assert.equal(wideJev.calls.length,1,'one request for the outside label, the deep questions and the wide questions');
 assert.deepEqual(Object.keys(wideJev.calls[0].questions).sort(),[...KEYS_BEFORE,'wide_remake_fit','wide_topic'].sort());
 assert.deepEqual([run.labeled,run.deep_labeled,run.wide_labeled,run.wide_only],[1,1,1,0]);assert.equal(run.input_tokens,1500,'one call is counted once although it stored three labels');
 // The wide questions have concrete criteria and the fixed topic list the owner asked for.
 const q=wideJev.calls[0].questions;
 assert.deepEqual(Object.keys(q.wide_topic.criteria),['ai_tech','money_business','productivity_self','health_fitness','education_facts','entertainment_story','lifestyle','other']);
 assert.match(q.wide_remake_fit.instructions,/AI tools, building with AI/);assert.match(q.wide_remake_fit.instructions,/one creator talking to the camera/);
 assert.ok(q.wide_remake_fit.criteria.true&&q.wide_remake_fit.criteria.false);
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM outside_labels WHERE id LIKE 'wide:%'").get().n,1);
 const [v]=await O.readOutside(db,{now:DUE});
 assert.deepEqual(v.wide,{topic:'money_business',remake_fit:0.8});
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM outside_labels WHERE id NOT LIKE 'deep:%' AND id NOT LIKE 'wide:%'").get().n,1,'the outside label read stays a plain outside label');
 // Off: the same video asked the same way gets no wide question at all.
 const off=database();await F.runFinder(off.db,ON,{now:DUE,known,runActor:actor(i=>i.hashtags[0]==='aitools'?[reel(1)]:[]).run});
 const offJev=jev();
 const offRun=await O.labelOutside(off.db,{TYPESAFE_API_KEY:'k'},{now:DUE,cap:20,known,fetcher:offJev.fetcher,cover:async()=>null});
 assert.deepEqual(Object.keys(offJev.calls[0].questions).sort(),KEYS_BEFORE);assert.equal(offRun.wide_labeled,undefined);
 assert.equal(off.sql.prepare("SELECT COUNT(*) n FROM outside_labels WHERE id LIKE 'wide:%'").get().n,0);
});

test('A video that already has its niche labels is asked only the two wide questions, so no niche label is billed again, and one that cannot be shown in either view is never asked',async()=>{
 const {db,sql}=database();
 await F.runFinder(db,ON,{now:DUE,known,runActor:actor(i=>i.hashtags[0]==='aitools'?[reel(1),reel(2,{caption:'POV: your boss finds a new app'}),reel(3)]:[]).run});
 const skit=jev();
 const skitFetch=async(url,init)=>{const body=JSON.parse(init.body);if(/POV/.test(body.state.caption)){skit.calls.push(body);return Response.json({model:'jev-test',answers:{...LABEL_OK,...DEEP_OK,skit:{type:'noul',noul:0.95},talking_head:{type:'noul',noul:0.2}},usage:{input_tokens:1400}});}return skit.fetcher(url,init);};
 const first=await O.labelOutside(db,{TYPESAFE_API_KEY:'k'},{now:DUE,cap:20,known,fetcher:skitFetch,cover:async()=>null});
 assert.equal(first.labeled,3);
 const before=sql.prepare("SELECT id,labeled_at,hash FROM outside_labels WHERE id NOT LIKE 'wide:%' ORDER BY id").all();
 const backfill=jev();
 const second=await O.labelOutside(db,{TYPESAFE_API_KEY:'k',WIDE_DISCOVERY_ENABLED:'1'},{now:new Date(DUE.getTime()+3600000),cap:20,known,fetcher:backfill.fetcher});
 assert.equal(backfill.calls.length,2,'two videos can be shown in "Any topic"; the skit cannot, so it is not asked');
 for(const c of backfill.calls)assert.deepEqual(Object.keys(c.questions).sort(),['wide_remake_fit','wide_topic'],'only the new questions');
 assert.deepEqual([second.wide_labeled,second.wide_only,second.deep_labeled],[2,2,0]);
 assert.deepEqual(sql.prepare("SELECT id,labeled_at,hash FROM outside_labels WHERE id NOT LIKE 'wide:%' ORDER BY id").all(),before,'no existing label was rewritten');
 // A third pass has nothing left to ask.
 const third=jev();await O.labelOutside(db,{TYPESAFE_API_KEY:'k',WIDE_DISCOVERY_ENABLED:'1'},{now:new Date(DUE.getTime()+7200000),cap:20,known,fetcher:third.fetcher});
 assert.equal(third.calls.length,0);
});

test('A response with no usage figure leaves the wide label\'s cost unknown (null), never zero',async()=>{
 const {db,sql}=database();
 await F.runFinder(db,ON,{now:DUE,known,runActor:actor(i=>i.hashtags[0]==='aitools'?[reel(1)]:[]).run});
 await O.labelOutside(db,{TYPESAFE_API_KEY:'k'},{now:DUE,cap:20,known,fetcher:jev().fetcher,cover:async()=>null});
 const quiet=jev({},false);
 const run=await O.labelOutside(db,{TYPESAFE_API_KEY:'k',WIDE_DISCOVERY_ENABLED:'1'},{now:new Date(DUE.getTime()+3600000),cap:20,known,fetcher:quiet.fetcher});
 const label=JSON.parse(sql.prepare("SELECT label FROM outside_labels WHERE id LIKE 'wide:%'").get().label);
 assert.equal(label.input_tokens,null);assert.equal(run.unknown_cost_calls,1);
 // A made-up topic is a bad answer, not a guess: nothing is stored.
 const {db:d2,sql:s2}=database();
 await F.runFinder(d2,ON,{now:DUE,known,runActor:actor(i=>i.hashtags[0]==='aitools'?[reel(1)]:[]).run});
 const bad=jev({wide_topic:{type:'choice',choice:'cooking',confidence:0.9}});
 const r=await O.labelOutside(d2,{TYPESAFE_API_KEY:'k',WIDE_DISCOVERY_ENABLED:'1'},{now:DUE,cap:20,known,fetcher:bad.fetcher,cover:async()=>null});
 assert.equal(r.failed,1);assert.equal(s2.prepare("SELECT COUNT(*) n FROM outside_labels").get().n,0,'a bad shape stores nothing, so the niche answers are asked again with the wide ones');
});

test('The wide labels have their own version and rows: they change no deep or outside hash, and each is current only for the text it was asked about',()=>{
 const state={platform:'Instagram',caption:'Storytime',hashtags:[],transcript:null,duration_seconds:null};
 assert.notEqual(J.wideHash(state),D.deepHash(state));
 assert.equal(D.DEEP_VERSION,1,'the deep version is untouched, so no deep label is stale');
 assert.equal(O.OUTSIDE_LABEL_VERSION,2,'and neither is any outside label');
 const l=J.readWideAnswers({model:'m',answers:WIDE_OK,usage:{input_tokens:900}},state,new Date('2026-11-24T00:00:00Z'));
 assert.equal(J.currentWide(l,state)?.topic,'money_business');
 assert.equal(J.currentWide(l,{...state,caption:'Different'}),null);assert.equal(J.currentWide({...l,v:J.WIDE_VERSION+1},state),null);
 assert.deepEqual(J.wideView({...l,topic_confidence:0.5}),{topic:null,remake_fit:0.8},'a topic Jev was not sure of is shown as no topic');
});

/* ---------------------------------------------------------------- the screen, the topic filter and the ranking */

const view=(over={})=>{const l={ai_tech:0.9,english:0.95,talking_head:0.85,skit:0.05,owner_relevance:0.5,hook_type:'story',hook_confidence:0.8,dropoff_risk:null,dropoff_confidence:null,...over};return D.deepView(l);};
const vid=(id,deep,wide=null,over={})=>({id,source:'instagram',platform:'Instagram',creator:'c'+id,title:'t',text:'text',url:null,views:100000,likes:3000,comments:5,published_at:'2026-11-20T00:00:00Z',first_seen_at:'2026-11-20T00:00:00Z',thumbnail:null,found_by:'x',label:null,language:'en',duration:40,music:false,deep,wide,...over});

test('Niche mode is unchanged; Any topic keeps a non-AI talking-head video and still drops non-English and skit videos',()=>{
 const owned=D.deepView({ai_tech:0.05,english:0.95,talking_head:0.85,skit:0.05,owner_relevance:0.5,hook_type:'story',hook_confidence:0.8,dropoff_risk:null,dropoff_confidence:null},{owner:{verdict:'out',scope:'creator'}});
 const nonAi=vid('a',view({ai_tech:0.05})),aiOne=vid('b',view()),foreign=vid('c',view({ai_tech:0.05,english:0.1})),skit=vid('d',view({ai_tech:0.05,skit:0.95})),mute=vid('e',view({ai_tech:0.05,talking_head:0.1}));
 const niche=[nonAi,aiOne,foreign,skit,mute].map(v=>C.outsideKept(v)),explicit=[nonAi,aiOne,foreign,skit,mute].map(v=>C.outsideKept(v,'niche'));
 assert.deepEqual(niche,[false,true,false,false,false],'niche: only the AI talking video is kept, as before');
 assert.deepEqual(explicit,niche);
 assert.deepEqual([nonAi,aiOne,foreign,skit,mute].map(v=>C.outsideKept(v,'any')),[true,true,false,false,false],'any: the non-AI talking video is kept; non-English, skit and nobody-talking stay out');
 assert.equal(C.outsideKept(vid('f',view({ai_tech:0.05}),null,{language:'es'}),'any'),false,'a free check (language) still applies');
 assert.equal(C.outsideKept(vid('g',owned,null,{owner_niche:{verdict:'out',scope:'creator'}}),'any'),false,'the owner\'s own word still applies');
 // Counts in Any topic add up and name nothing new in Niche mode.
 const counts=C.outsideCounts([nonAi,aiOne,foreign,skit,mute],'any');assert.deepEqual([counts.kept,counts.dropped],[2,3]);
 assert.equal(C.outsideCounts([nonAi,aiOne],'niche').unreadable,undefined);
});

test('The topic pills count what is there, name the unlabelled ones, and never guess a topic for a row without the new labels',()=>{
 const rows=[{wide:{topic:'money_business',remake_fit:0.8}},{wide:{topic:'money_business',remake_fit:0.4}},{wide:{topic:'health_fitness',remake_fit:0.6}},{wide:null},{},{wide:{topic:null,remake_fit:0.5}}];
 assert.deepEqual(C.topicCounts(rows),[{key:'money_business',label:'Money and business',count:2},{key:'health_fitness',label:'Health and fitness',count:1},{key:'none',label:'Unlabelled',count:3}]);
 assert.deepEqual(C.topicCounts([]),[]);
 assert.equal(C.adaptOutside(vid('x',view(),{topic:'lifestyle',remake_fit:0.3})).wide.topic,'lifestyle');
 assert.equal(C.adaptOutside(vid('y',view())).wide,null);
});

test('Ranking in Any topic uses remake fit beside views, likes and recency; unknown fit is neutral, and with no fit the score is what it was',()=>{
 const NOW='2026-11-24T00:00:00Z',base={views:100000,likes:3000,publishedAt:'2026-11-22T00:00:00Z'};
 const plain=S.rankParts(base,NOW),unknown=S.rankParts({...base,remakeFit:null},NOW);
 assert.equal(plain.fitWeight,1);assert.equal(plain.score,base.views*plain.recency*plain.likeWeight,'no fit: exactly views x recency x likes, as before');
 assert.equal(unknown.score,plain.score);
 assert.ok(S.rankParts({...base,remakeFit:0.9},NOW).score>plain.score);assert.ok(S.rankParts({...base,remakeFit:0.1},NOW).score<plain.score);
 assert.equal(S.rankParts({...base,remakeFit:0.5},NOW).score,plain.score,'0.5 is neutral');
 assert.deepEqual([S.remakeWeight(0),S.remakeWeight(1),S.remakeWeight(7),S.remakeWeight(undefined)],[S.REMAKE_WEIGHT_RANGE[0],S.REMAKE_WEIGHT_RANGE[1],S.REMAKE_WEIGHT_RANGE[1],1]);
 const input=(id,views,fit)=>({id,creator:id,platform:'Instagram',views,likes:views*0.03,publishedAt:'2026-11-22T00:00:00Z',screen:'kept',remakeFit:fit});
 const ranked=S.shortlist([input('plain-big',120000,null),input('fit-small',100000,0.95),input('poor-fit',130000,0.05)],NOW).kept.map(r=>r.video.id);
 assert.deepEqual(ranked,['fit-small','plain-big','poor-fit'],'a good remake fit lifts a slightly smaller video over a bigger one; a poor one drops');
 assert.deepEqual(S.shortlist([input('plain-big',120000,undefined),input('fit-small',100000,undefined)],NOW).kept.map(r=>r.video.id),['plain-big','fit-small'],'without fit the order is by views as before');
});
