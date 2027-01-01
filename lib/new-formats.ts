/**
 * The format radar (the New formats tab, route /formats): talking formats that are popping and catching on
 * across niches, from English-speaking creators, and how the owner would use each one in your own lane.
 * Design decision: across niches, talking formats only, English, no skits, no AI-generated video.
 *
 * Decode ranks what the watchlist repeats and Hot now shows single viral videos; neither says "this
 * way of making a video is working for small accounts right now, and nobody you watch does it yet".
 * A sweep answers that in bounded steps:
 *   1. Sweep    Instagram Reels by a rotating mix of format and niche hashtags (lib/formats-instagram.ts, paid,
 *               your main source) and YouTube Shorts by keyword (lib/youtube-search.ts, free quota).
 *   2. Filter   Reels whose caption is not in an allowed language are dropped; then high views for the
 *               age, minus watchlist accounts, collected posts and dismissed videos (lib/new-formats-rank.ts).
 *   3. Jev      the format gate (lib/new-formats-store.ts): talking to camera, skit, AI-generated, English
 *               audience, plus hook, structure and delivery, and niche fit as a marker only. On Instagram it runs
 *               inside the sweep, before the paid account check, so no money goes to a skit or an AI video;
 *               for Shorts it runs in the label pass.
 *   4. Account  each candidate against its creator's usual, and whether that creator goes viral all the
 *               time (then a spike proves nothing about the format).
 *   5. Claude   Haiku names the format, confirms or corrects the gate and writes "how you'd use it"
 *               (lib/format-describe.ts), hash-cached (`formats:desc:<video>`). Optional: without its key the
 *               page runs on Jev alone, with rough format keys and a labelled template.
 * The label pass (Jev for what is left, then Claude) runs after a sweep and in later hourly ticks, a few calls
 * at a time, until the per-sweep caps are used, because one tick shares its Worker subrequest budget with
 * every other job. No transcripts: nothing here pretends to know what a video says.
 *
 * This file keeps the config, the label pass, the health row, the cron tick, the button and the film-list
 * adapter. Storage is lib/new-formats-store.ts; the page read is lib/new-formats-read.ts.
 */
import cfgJson from '../config/new-formats.json';
import {sweepYoutube,type SweepRun} from './youtube-search.ts';
import {pool,errorText,billedTokens,readFailures,writeFailures,updateBook,triage} from './jev.ts';
import {describeHash,describeVideo,haikuClient,type MessagesClient,type StoredDescription} from './format-describe.ts';
import {radarOwner} from './niche-feedback.ts';
import {readNiche} from './niche-store.ts';
import {gateOf,perHour,platformOf,takeTurns,handleKey,type FormatsRules,type SweepVideo} from './new-formats-rank.ts';
import {DESC_PREFIX,DISMISS_PREFIX,FORMATS_JEV_VERSION,VIDEO_PREFIX,jevGate,parse,readStored,scoreFit,upsertLabel,type JevPass,type Known,type Stored} from './new-formats-store.ts';
import {describeInputOf,readHealth,sweepDue,HEALTH_ID} from './new-formats-read.ts';
import {PROD_VERSION,scoreProduction} from './new-formats-production.ts';
import {excludedFormats} from './production-formats.ts';
import {IG_PREFIX,coverImage,reelPageCover,instagramReady,readInstagramConfig,sweepInstagram,type ActorRunner,type IgSweepRun,type InstagramConfig} from './formats-instagram.ts';
import {intIn,numIn,rec} from './config-read.ts';
import {dayKey} from './performance.ts';
import {claimJob} from './daily-jobs.ts';
import type {JevImage} from './jev.ts';
import type {Post} from './model.ts';

type Env=Record<string,string|undefined>;
type Fetcher=(input:string,init?:RequestInit)=>Promise<Response>;

/* ---------------------------------------------------------------- config */

export type FormatsConfig=FormatsRules&{enabled:boolean;every_days:number;hour:number;region:string;published_within_days:number;results_per_query:number;
 max_queries_per_sweep:number;max_units_per_sweep:number;queries:string[];
 /** Wide group of YouTube searches (lib/wide-rotation.ts), rotated in with `queries` while WIDE_DISCOVERY_ENABLED is "1"; `wide_share` of a sweep's searches come from it. Absent: none. */
 wide_queries?:string[];wide_share?:number;jev_cap_per_sweep:number;haiku_cap_per_sweep:number;jev_per_tick:number;haiku_per_tick:number;
 keep_days:number;watchlist_window_days:number;instagram:InstagramConfig;
 /** Production formats (lib/production-formats.ts) the owner does not want listed; `excluded_ignored` are ids in the file this code does not know. */
 excluded_formats:string[];excluded_ignored:string[];prod_cap_per_sweep:number;prod_per_tick:number;
 /** Read a stored reel's cover from its public page for the production question (lib/formats-instagram.ts reelPageCover). */
 production_cover_from_page:boolean};

/**
 * Validate and clamp. Ceilings the file cannot raise: 12 queries and 2,000 units a sweep (the free
 * quota is 10,000 a day and Hot now shares it), 50 channels, 150 Jev and 40 Claude calls a sweep, 60 Jev
 * calls a pass (a Jev call is about $0.00002; the pass shares a Worker invocation with the other cron jobs).
 */
export function readFormatsConfig(raw:unknown):FormatsConfig{
 const r=rec(raw),s=rec(r.shortlist),a=rec(r.account_check),v=rec(r.viral_rule),b=rec(r.badges);
 const queries=[...new Set((Array.isArray(r.queries)?r.queries:[]).filter((q):q is string=>typeof q==='string').map(q=>q.trim()).filter(Boolean))];
 return {
  enabled:r.enabled!==false&&queries.length>0,every_days:intIn(r.every_days,3,1,30),hour:intIn(r.hour,11,0,23),
  region:typeof r.region==='string'&&/^[A-Z]{2}$/.test(r.region)?r.region:'US',published_within_days:intIn(r.published_within_days,7,1,30),
  results_per_query:intIn(r.results_per_query,25,1,50),max_queries_per_sweep:intIn(r.max_queries_per_sweep,8,1,12),max_units_per_sweep:intIn(r.max_units_per_sweep,1000,0,2000),queries,
  wide_queries:[...new Set((Array.isArray(r.wide_queries)?r.wide_queries:[]).filter((q):q is string=>typeof q==='string').map(q=>q.trim()).filter(Boolean))].filter(q=>!queries.includes(q)).slice(0,40),wide_share:numIn(r.wide_share,0.5,0,1),
  shortlist:{min_views:intIn(s.min_views,50000,0,1e9),min_views_per_hour:numIn(s.min_views_per_hour,400,0,1e9),max:intIn(s.max,30,1,100)},
  account_check:{max_channels:intIn(a.max_channels,15,0,50),recent_uploads:intIn(a.recent_uploads,30,1,50),min_prior_posts:intIn(a.min_prior_posts,8,1,50),settled_hours:intIn(a.settled_hours,48,0,720)},
  viral_rule:{min_multiple:numIn(v.min_multiple,3,1,1000),max_prior_share:numIn(v.max_prior_share,0.25,0,1)},
  badges:{catching_on_channels:intIn(b.catching_on_channels,2,2,20),catching_on_days:intIn(b.catching_on_days,7,1,60)},
  jev_cap_per_sweep:intIn(r.jev_cap_per_sweep,90,0,150),haiku_cap_per_sweep:intIn(r.haiku_cap_per_sweep,20,0,40),
  jev_per_tick:intIn(r.jev_per_tick,30,0,60),haiku_per_tick:intIn(r.haiku_per_tick,8,0,40),
  keep_days:intIn(r.keep_days,30,7,90),watchlist_window_days:intIn(r.watchlist_window_days,30,1,90),
  instagram:readInstagramConfig(r.instagram),
  excluded_formats:excludedFormats(r.excluded_formats).ids,excluded_ignored:excludedFormats(r.excluded_formats).ignored,
  prod_cap_per_sweep:intIn(r.prod_cap_per_sweep,90,0,150),prod_per_tick:intIn(r.prod_per_tick,30,0,60),production_cover_from_page:r.production_cover_from_page!==false
 };
}
export const formatsConfig=readFormatsConfig(cfgJson);

/** Shown on the page, so plain words and no setting names. */
export const NO_CLAUDE='No Claude key is connected, so formats come from the AI labeller alone and no ideas for your own version are written yet.';
export const sweepJob=(now:Date)=>'formats:sweep:'+dayKey(now);

/* ---------------------------------------------------------------- the label pass */

export type LabelRun={jev:JevPass;
 /** The production-format pass (its own question, lib/new-formats-production.ts). Absent on records written before the field existed. */
 production?:JevPass;
 haiku:{asked:number;described:number;refused:number;failed:number;remaining:number;input_tokens:number;output_tokens:number;cost_usd:number;unknown_cost_calls:number;error:string|null}};
const needsDesc=(v:SweepVideo,d:StoredDescription|undefined)=>!d||d.hash!==describeHash(describeInputOf(v));

/**
 * Jev first, then Claude, each at most its cap, fastest videos first, Instagram and YouTube taking turns
 * (takeTurns) so the capped calls are shared between them. Claude is never asked about a video Jev's gate left
 * out (a skit, AI-generated, not for an English audience, or not a talking video); niche no longer matters. A
 * video that keeps failing backs off and is eventually given up (failure memory `jev:failures:formats`, ids
 * `jev:<video>` and `desc:<video>`).
 */
export async function labelFormats(db:D1Database,env:Env,options:{now?:Date;jevCap:number;haikuCap:number;/** Calls the production-format pass may make; absent or 0 skips it. */prodCap?:number;/** Where a reel's cover comes from for the production question; absent: none, so the question is asked on the text alone. */cover?:(v:SweepVideo)=>Promise<JevImage|null>;fetcher?:Fetcher;signal?:AbortSignal;client?:MessagesClient;stored?:Stored}):Promise<LabelRun>{
 const now=options.now??new Date();
 const s=options.stored??await readStored(db);
 const fast=(a:SweepVideo,b:SweepVideo)=>(perHour(b.views,b.published_at,now)??0)-(perHour(a.views,a.published_at,now)??0);
 const live=new Set(s.videos.flatMap(v=>['jev:'+v.id,'desc:'+v.id,'prod:'+v.id])),keep=(id:string)=>live.has(id);
 // Reels the owner said are not your niche are never described or asked how they are made either: no call is spent on them.
 const niche=await readNiche(db),wanted=(v:SweepVideo)=>radarOwner(niche.book,{id:v.id,channel:v.channel,platform:platformOf(v)})?.verdict!=='out';
 const jev=await scoreFit(db,env,takeTurns([...s.videos].sort(fast)),s.jev,{cap:options.jevCap,now,fetcher:options.fetcher,signal:options.signal,keep});
 // How each video is made, asked on its own after the gate and never about a video the gate left out. Its own caps and rows.
 const prodTodo=takeTurns(s.videos.filter(v=>wanted(v)&&gateOf(jevGate(v,s.jev.get(v.id))).verdict!=='left_out').sort(fast));
 const production=await scoreProduction(db,env,prodTodo,s.prod,{cap:options.prodCap??0,now,fetcher:options.fetcher,signal:options.signal,keep,cover:options.cover});
 const haiku:LabelRun['haiku']={asked:0,described:0,refused:0,failed:0,remaining:0,input_tokens:0,output_tokens:0,cost_usd:0,unknown_cost_calls:0,error:null};
 // Left out by Jev's gate: never described. Not asked yet stays eligible, so a missing Jev key does not block descriptions.
 const descTodo=takeTurns(s.videos.filter(v=>wanted(v)&&gateOf(jevGate(v,s.jev.get(v.id))).verdict!=='left_out'&&needsDesc(v,s.desc.get(v.id))).sort(fast));
 const book=await readFailures(db,'formats');
 const ht=triage(descTodo,book,v=>'desc:'+v.id,v=>describeHash(describeInputOf(v)),now);
 haiku.remaining=descTodo.length-ht.given_up;
 const claudeKey=env.ANTHROPIC_API_KEY?.trim();
 if(descTodo.length&&!claudeKey&&!options.client)haiku.error=NO_CLAUDE;
 else if(ht.ready.length&&options.haikuCap>0){
  const client=options.client??haikuClient(claudeKey!);
  const batch=ht.ready.slice(0,options.haikuCap);haiku.asked=batch.length;
  const outcomes:{id:string;hash:string;error?:unknown}[]=[],writes:D1PreparedStatement[]=[];
  (await pool(batch,4,v=>describeVideo(describeInputOf(v),client,{now,signal:options.signal}))).forEach((r,i)=>{const v=batch[i],hash=describeHash(describeInputOf(v));
   if(r.ok){const d=r.value;s.desc.set(v.id,d);writes.push(upsertLabel(db,DESC_PREFIX+v.id,d.hash,d,d.described_at));outcomes.push({id:'desc:'+v.id,hash});
    if(d.refused)haiku.refused++;else haiku.described++;
    if(d.cost_usd===null)haiku.unknown_cost_calls++;else{haiku.cost_usd+=d.cost_usd;haiku.input_tokens+=d.input_tokens!;haiku.output_tokens+=d.output_tokens!;}}
   else{haiku.failed++;haiku.unknown_cost_calls+=billedTokens(r.error)!==undefined?1:0;haiku.error??=errorText(r.error,claudeKey);outcomes.push({id:'desc:'+v.id,hash,error:r.error});}});
  haiku.remaining-=haiku.described+haiku.refused;
  if(writes.length)await db.batch(writes);
  if(updateBook(book,outcomes,now,keep))await writeFailures(db,'formats',book,now);
 }
 return {jev,production,haiku};
}

/* ---------------------------------------------------------------- health, the cron tick and the button */

/** `used` counts the Jev and Claude calls since the last sweep, so the per-sweep caps hold across ticks. */
export type FormatsHealth={last_sweep:SweepRun|null;last_attempt:SweepRun|null;last_labels:LabelRun|null;labels_at:string|null;used:{jev:number;haiku:number;/** Production-format calls since the last sweep; absent on older records. */prod?:number};pending:number;next_offset:number;
 /** The Instagram half: the last sweep that bought something, the last attempt (which may be a refusal), and the hashtag rotation. Absent before the first attempt. */
 instagram?:{last_sweep:IgSweepRun|null;last_attempt:IgSweepRun|null;next_offset:number};
 /**
  * The Jev question version the last label pass ran under. Absent on rows written before the field existed. When it differs from
  * FORMATS_JEV_VERSION every stored answer is stale, so the next tick runs a label pass even with `pending` 0.
  */
 jev_version?:number;
 /** The production question version the last label pass ran under (lib/new-formats-production.ts). Absent on older records, so the first tick after it asks every stored reel once. */
 prod_version?:number;
 /** Spend since the last sweep, known part only; `unknown_cost_calls` says how many calls reported no usage. */
 spend:{jev_usd:number;haiku_usd:number;unknown_cost_calls:number}};
const writeHealth=(db:D1Database,h:FormatsHealth,now:Date,status:string)=>db.prepare("INSERT INTO daily_jobs (id,status,started_at,finished_at,detail) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,finished_at=excluded.finished_at,detail=excluded.detail").bind(HEALTH_ID,status,now.toISOString(),new Date().toISOString(),JSON.stringify(h)).run();

type RunOptions={fetcher?:Fetcher;/** Fetches page and cover images; see pageCovers. */coverFetcher?:Fetcher;signal?:AbortSignal;cfg?:FormatsConfig;client?:MessagesClient;watchlist?:()=>Promise<Set<string>>;collected?:()=>Promise<Known>;
 /** Whether this run may buy the Instagram half, and for whom. Absent: Instagram is not attempted at all. `owner` is the button after a confirmed price. */
 instagram?:'cron'|'owner';runActor?:ActorRunner};

/**
 * The cover source for the production question on stored reels: a reel's own public page for Instagram, the Short's thumbnail for
 * YouTube. A caller that injects its own `fetcher` (a test) gets no page requests unless it also passes `coverFetcher`, so a fake
 * Jev never receives a request meant for Instagram.
 */
function pageCovers(cfg:FormatsConfig,o:RunOptions):((v:SweepVideo)=>Promise<JevImage|null>)|undefined{
 if(!cfg.production_cover_from_page||(o.fetcher&&!o.coverFetcher))return undefined;
 const f=o.coverFetcher??undefined;
 return v=>platformOf(v)==='Instagram'?reelPageCover(v.url,{fetcher:f,signal:o.signal}):coverImage(v.thumbnail,{fetcher:f,signal:o.signal});
}

/** Sweep (when asked), then one bounded label pass, then the health row. Shared by the cron and the button. */
async function runOnce(db:D1Database,env:Env,now:Date,sweep:boolean,options:RunOptions):Promise<FormatsHealth>{
 const cfg=options.cfg??formatsConfig;
 const prev=await readHealth(db);
 const h:FormatsHealth=prev??{last_sweep:null,last_attempt:null,last_labels:null,labels_at:null,used:{jev:0,haiku:0},pending:0,next_offset:0,spend:{jev_usd:0,haiku_usd:0,unknown_cost_calls:0}};
 const addJev=(p:JevPass)=>{h.used.jev+=p.asked;h.spend.jev_usd+=p.cost_usd;h.spend.unknown_cost_calls+=p.unknown_cost_calls;};
 // The production-format question is billed to the same Jev spend line, but counted against its own allowance.
 const addProd=(p:JevPass|null|undefined)=>{if(!p)return;h.used.prod=(h.used.prod??0)+p.asked;h.spend.jev_usd+=p.cost_usd;h.spend.unknown_cost_calls+=p.unknown_cost_calls;};
 if(sweep){
  const run=await sweepYoutube(db,env,{...options,now,cfg,offset:h.next_offset});
  h.last_attempt=run;
  let fresh=run.units_run>0;
  if(fresh){h.last_sweep=run;h.next_offset=run.next_offset;}
  let ig:IgSweepRun|null=null;
  if(options.instagram){
   const prior=h.instagram??{last_sweep:null,last_attempt:null,next_offset:0};
   // A new Instagram sweep is a new allowance of Jev calls, at most one pass's worth inside the sweep.
   ig=await sweepInstagram(db,env,{now,cfg,offset:prior.next_offset,signal:options.signal,owner:options.instagram==='owner',runActor:options.runActor,watchlist:options.watchlist,collected:options.collected,
    fetcher:options.fetcher,jevCap:Math.min(cfg.jev_per_tick,cfg.jev_cap_per_sweep),prodCap:Math.min(cfg.prod_per_tick,cfg.prod_cap_per_sweep)});
   // A sweep that reserved money is the last sweep even when it failed after the start: the page must show what it cost.
   h.instagram={last_attempt:ig,last_sweep:ig.reserved_usd>0?ig:prior.last_sweep,next_offset:ig.next_offset};
   fresh||=ig.swept>0;
  }
  // A new sweep on either platform starts a new allowance of label calls; the Instagram sweep's own Jev calls count against it.
  if(fresh){h.used={jev:0,haiku:0,prod:0};h.spend={jev_usd:0,haiku_usd:0,unknown_cost_calls:0};}
  if(ig?.jev)addJev(ig.jev);
  addProd(ig?.production);
 }
 // New questions are a new allowance too, like a sweep: the stored reels are asked again through the same cached,
 // capped path (at most jev_per_tick a tick and jev_cap_per_sweep in all), instead of waiting days for the next sweep.
 if(h.jev_version!==FORMATS_JEV_VERSION){if(prev&&!sweep)h.used.jev=0;h.jev_version=FORMATS_JEV_VERSION;}
 // The production question is new work for the stored reels too: its own allowance, so it never waits for a sweep or eats the gate's.
 if(h.prod_version!==PROD_VERSION){if(prev&&!sweep)h.used.prod=0;h.prod_version=PROD_VERSION;}
 const labels=await labelFormats(db,env,{now,fetcher:options.fetcher,signal:options.signal,client:options.client,
  jevCap:Math.min(cfg.jev_per_tick,Math.max(0,cfg.jev_cap_per_sweep-h.used.jev)),haikuCap:Math.min(cfg.haiku_per_tick,Math.max(0,cfg.haiku_cap_per_sweep-h.used.haiku)),
  prodCap:Math.min(cfg.prod_per_tick,Math.max(0,cfg.prod_cap_per_sweep-(h.used.prod??0))),cover:pageCovers(cfg,options)});
 addJev(labels.jev);addProd(labels.production);h.used.haiku+=labels.haiku.asked;
 h.spend.haiku_usd+=labels.haiku.cost_usd;h.spend.unknown_cost_calls+=labels.haiku.unknown_cost_calls;
 h.last_labels=labels;h.labels_at=now.toISOString();
 // Pending only while there is work AND cap left AND a key to do it with, so an idle or keyless tick reads one row and stops.
 const jevLeft=env.TYPESAFE_API_KEY?Math.min(labels.jev.remaining,cfg.jev_cap_per_sweep-h.used.jev):0;
 const haikuLeft=env.ANTHROPIC_API_KEY||options.client?Math.min(labels.haiku.remaining,cfg.haiku_cap_per_sweep-h.used.haiku):0;
 const prodLeft=env.TYPESAFE_API_KEY?Math.min(labels.production?.remaining??0,cfg.prod_cap_per_sweep-(h.used.prod??0)):0;
 h.pending=Math.max(0,jevLeft)+Math.max(0,haikuLeft)+Math.max(0,prodLeft);
 await writeHealth(db,h,now,h.last_attempt?.status==='failed'||h.instagram?.last_attempt?.status==='failed'?'failed':'succeeded');
 return h;
}

/**
 * Whether a cron tick may buy the Instagram sweep: only on the deployed Worker. `wrangler.jsonc` sets APP_ENV to
 * "production" and scripts/deploy-preflight.mjs refuses to deploy without it; the local dev server sets "development"
 * (vite.config.ts), and a local `.dev.vars` can carry FORMATS_INSTAGRAM_ENABLED=1 for the Sweep now button. Without
 * this, anyone calling the local scheduled handler at the sweep hour of a due day bought a sweep nobody asked for.
 * Fails closed: an unset or unknown APP_ENV does not buy. The button (sweepNow, a confirmed price) does not read it.
 */
export const cronMayBuy=(env:Env)=>env.APP_ENV==='production';
export const CRON_NOT_DEPLOYED='this is not the deployed app, and only the deployed cron buys a sweep. The Sweep now button still works here.';

/**
 * The cron's New formats step. On a due hour it claims the day and sweeps; on any other hour it only
 * continues labelling when the last pass left work inside the per-sweep caps. Never throws.
 */
export async function formatsTick(db:D1Database,env:Env,now=new Date(),options:RunOptions={}):Promise<FormatsHealth|null>{
 try{
  const cfg=options.cfg??formatsConfig;
  // Either source is enough to sweep: YouTube needs its key, Instagram its switch and the Apify key.
  const wanted=instagramReady(cfg.instagram,env),ig=wanted&&cronMayBuy(env);
  // Said once, on the hour the sweep would have been bought, so a local tick shows why nothing was spent.
  if(wanted&&!ig&&cfg.enabled&&sweepDue(cfg,now))console.log('[formats] instagram sweep not bought: '+CRON_NOT_DEPLOYED);
  if(cfg.enabled&&(env.YOUTUBE_API_KEY?.trim()||ig)&&sweepDue(cfg,now)&&await claimJob(db,{id:sweepJob(now),status:'running',startedAt:now.toISOString()})){
   // Your Sweep now is running this very minute: that sweep is today's, so the cron does not buy a second one.
   const token=await takeSweepLock(db,now);
   if(!token){try{await db.prepare('UPDATE daily_jobs SET status=?,finished_at=?,detail=? WHERE id=?').bind('skipped',new Date().toISOString(),JSON.stringify({reason:'A Sweep now was running.'}),sweepJob(now)).run();}catch{/* the claim already stops a retry */}return null;}
   let h:FormatsHealth;
   try{h=await runOnce(db,env,now,true,{...options,instagram:ig?'cron':undefined});}finally{await releaseSweepLock(db,token);}
   // Best effort: the claimed row already stops a second sweep today whatever it says.
   try{await db.prepare('UPDATE daily_jobs SET status=?,finished_at=?,detail=? WHERE id=?').bind(h.last_attempt?.status==='failed'?'failed':'succeeded',new Date().toISOString(),JSON.stringify({...h.last_attempt,instagram:ig?h.instagram?.last_attempt??null:null}),sweepJob(now)).run();}catch{/* see above */}
   console.log(`[formats] sweep ${h.last_attempt?.status}: ${h.last_attempt?.shortlisted??0} shortlisted of ${h.last_attempt?.swept??0}, ${h.last_attempt?.units_run??0} units`);
   if(ig)console.log(`[formats] instagram ${h.instagram?.last_attempt?.status}: ${h.instagram?.last_attempt?.shortlisted??0} shortlisted of ${h.instagram?.last_attempt?.swept??0}, ${h.instagram?.last_attempt?.other_language??0} in another language, up to $${(h.instagram?.last_attempt?.reserved_usd??0).toFixed(3)} reserved`);
   return h;
  }
  const prev=await readHealth(db);
  // Nothing swept yet, or nothing left to label under the questions the last pass asked: one row read, then stop.
  if(!prev||(!prev.pending&&prev.jev_version===FORMATS_JEV_VERSION&&prev.prod_version===PROD_VERSION))return null;
  const h=await runOnce(db,env,now,false,options);
  console.log(`[formats] labels: Jev ${h.last_labels?.jev.scored}, Claude ${h.last_labels?.haiku.described}, $${(h.spend.jev_usd+h.spend.haiku_usd).toFixed(5)} since the sweep`);
  return h;
 }catch(e){console.error('[formats] '+(e instanceof Error?e.message:'failed'));return null;}
}

/* ---------------------------------------------------------------- the sweep lock */

/**
 * One sweep at a time, button or cron. A double click, two tabs or a retry after a slow answer would otherwise each
 * buy their own Instagram sweep for one confirmed price. The lock is a `daily_jobs` row taken in ONE statement, the
 * pattern of the day claims and the pending link lookup: a new id inserts; an existing one is taken only when the
 * last holder released it or it is older than SWEEP_LOCK_STALE_MS (a Worker killed mid-sweep never releases). D1
 * reports `changes` 0 to the loser, so two simultaneous presses cannot both pass. The holder's random token is in
 * `detail`, so a late release never frees someone else's lock.
 */
export const SWEEP_LOCK='formats:sweep:lock';
/** Longer than any sweep may run (the route allows 170 s), short enough that a dead lock blocks the button for minutes, not a day. */
export const SWEEP_LOCK_STALE_MS=5*60000;
export class SweepBusyError extends Error{constructor(){super('A sweep is already running. Wait for it to finish and reload the page. Nothing more was swept or charged.');this.name='SweepBusyError';}}
export async function takeSweepLock(db:D1Database,now:Date):Promise<string|null>{
 const token=crypto.randomUUID(),stale=new Date(now.getTime()-SWEEP_LOCK_STALE_MS).toISOString();
 const r=await db.prepare("INSERT INTO daily_jobs (id,status,started_at,detail) VALUES (?,'running',?,?) ON CONFLICT(id) DO UPDATE SET status='running',started_at=excluded.started_at,finished_at=NULL,detail=excluded.detail WHERE daily_jobs.status<>'running' OR daily_jobs.started_at<?")
  .bind(SWEEP_LOCK,now.toISOString(),token,stale).run();
 return r.meta.changes?token:null;
}
export async function releaseSweepLock(db:D1Database,token:string):Promise<void>{
 // Best effort: if this write fails the lock frees itself after SWEEP_LOCK_STALE_MS.
 try{await db.prepare("UPDATE daily_jobs SET status='released',finished_at=? WHERE id=? AND detail=? AND status='running'").bind(new Date().toISOString(),SWEEP_LOCK,token).run();}catch{/* see above */}
}

/**
 * The Sweep now button: a forced sweep and one bounded label pass, under the sweep lock (a second press while one runs
 * throws SweepBusyError, which the route answers 409, before anything is read or bought). YouTube is free quota inside
 * the shared cap. Instagram is bought only when the caller passes `instagram:'owner'`, which the route does only after
 * the owner confirmed the quoted price; with the switch off that attempt is a skip with a plain reason.
 */
export async function sweepNow(db:D1Database,env:Env,now=new Date(),options:RunOptions={}):Promise<FormatsHealth>{
 const token=await takeSweepLock(db,now);
 if(!token)throw new SweepBusyError();
 try{return await runOnce(db,env,now,true,options);}
 finally{await releaseSweepLock(db,token);}
}

export async function dismiss(db:D1Database,id:string,now=new Date()):Promise<void>{
 await claimJob(db,{id:DISMISS_PREFIX+id,status:'succeeded',startedAt:now.toISOString()});
}

/**
 * Put a swept video on the film list through the existing film-list path. The film list only accepts
 * collected posts and pasted-link lookups, so the video is stored as a finished lookup (free: nothing
 * was bought) and then saved by lib/queue-save.ts with its usual rules.
 */
function filmPost(v:SweepVideo,now:Date):Post{
 if(platformOf(v)==='Instagram')return {id:v.media_id?'instagram:'+v.media_id:'lookup:ig:'+v.id.slice(IG_PREFIX.length),account_id:`lookup-${v.channel}-Instagram`,platform:'Instagram',creator:v.channel,own:false,published_at:v.published_at,url:v.url,views:v.views,likes:v.likes??null,comments:v.comments,saves:null,
  hook:v.title,hook_source:'caption',transcript:null,transcript_source:null,transcript_segments:[],format_class:'other',cta_type:null,cta_keyword:null,theme:null,theme_tags:[],human_reviewed:false,duration:v.duration,on_screen:null,beats:[],beats_source:null,why:null,
  sponsored:v.paid_partnership===true,sponsored_reason:v.paid_partnership?'Marked as a paid partnership when the New formats sweep found it.':null,
  missing_reason:'Found by the New formats sweep: no transcript or saves are collected for outside Instagram Reels'+(v.likes==null?', and its like count is hidden.':'.'),example:false,baseline:v.account?.baseline??null,baseline_n:v.account?.prior_n??0,views_vs_floor:null,is_outlier:null,observed_at:v.last_seen_at??now.toISOString(),
  raw:{source:'new-formats',caption:v.description??'',thumbnailUrl:null}};
 const handle=(v.account?.handle??handleKey(v.channel))||v.channel_id;
 return {id:'youtube:'+v.id,account_id:`lookup-${handle}-YouTube`,platform:'YouTube',creator:handle,own:false,published_at:v.published_at,url:v.url,views:v.views,likes:null,comments:v.comments,saves:null,
  hook:v.title,hook_source:'caption',transcript:null,transcript_source:null,transcript_segments:[],format_class:'other',cta_type:null,cta_keyword:null,theme:null,theme_tags:[],human_reviewed:false,duration:v.duration,on_screen:null,beats:[],beats_source:null,why:null,
  sponsored:false,sponsored_reason:null,missing_reason:'Found by the New formats sweep: no transcript, likes or saves are collected for outside YouTube Shorts.',example:false,baseline:v.account?.baseline??null,baseline_n:v.account?.prior_n??0,views_vs_floor:null,is_outlier:null,observed_at:v.last_seen_at??now.toISOString(),
  raw:{source:'new-formats',caption:[v.title,v.description].filter(Boolean).join('\n'),thumbnailUrl:v.thumbnail}};
}
export async function addToFilm(db:D1Database,id:string,save:(db:D1Database,body:unknown)=>Promise<void>,now=new Date()):Promise<{post_id:string}|null>{
 const row=await db.prepare('SELECT label FROM outside_labels WHERE id=?').bind(VIDEO_PREFIX+id).first<{label:string}>();
 const v=parse<SweepVideo>(row?.label);if(!v)return null;
 const post=filmPost(v,now),stamp=now.toISOString();
 // The lookup id is the one a pasted link of the same video would get (lib/link-lookup.ts), so the two never duplicate.
 const insta=platformOf(v)==='Instagram';
 await db.prepare("INSERT INTO link_lookups (id,url,platform,status,post_id,payload,detail,created_at,updated_at) VALUES (?,?,?,'done',?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status='done',post_id=excluded.post_id,payload=excluded.payload,updated_at=excluded.updated_at")
  .bind(insta?'ig:'+v.id.slice(IG_PREFIX.length):'yt:'+v.id,v.url,insta?'Instagram':'YouTube',post.id,JSON.stringify(post),'Saved from New formats',stamp,stamp).run();
 await save(db,{post_id:post.id,status:'saved'});
 return {post_id:post.id};
}
