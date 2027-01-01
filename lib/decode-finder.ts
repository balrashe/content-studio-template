/**
 * The Decode finder: a wide, shallow Instagram keyword sweep that feeds Decode's outside videos.
 *
 * Design decision: Decode should see past the watchlist without deep per-account scrapes. Jev cannot fetch
 * anything (it only judges text and images it is handed), so the raw list is still bought from Apify, but only the
 * cheapest list there is: `apify/instagram-hashtag-scraper` in keyword mode, reels only, no add-on. Each row already
 * carries the caption, views, likes, length, date, cover link and the paid-partnership flag. Keyword search returns
 * hits of any age, so the free filter below drops much of what is paid for. Jev then does the judging for fractions of a cent (lib/jev-deep.ts:
 * about 2,300 input tokens a reel, $0.0001).
 *
 * PAID, so every run is fenced the way the other paid cron steps are:
 *   - off unless DECODE_FINDER_ENABLED is exactly "1" (it ships "0"), and the config block is enabled;
 *   - the cron buys only on the deployed Worker (cronMayBuy in lib/new-formats.ts), on a due day and hour, after
 *     winning the day's claim; your Sweep button buys after the owner confirmed the quoted price;
 *   - the keywords are split into actor runs that each fit the app's per-run ceiling, and each run is reserved
 *     through lib/apify-budget.ts (freeze, per-run ceiling, cycle budget, and this feature's own monthly cap, scope
 *     `decode_finder`) before it starts. The reserved figure is the worst case and is also the run's charge ceiling.
 * A bearer token never reaches the button's route handler (lib/auth.ts), so it can never spend.
 *
 * Rows land in discovered_posts with search_kind 'finder', so Hot now's viral list (which reads that table) leaves
 * them out: nothing has screened them yet when they arrive. Nothing here buys a transcript or a second look at an
 * account; a creator's "usual" only appears once enough of their videos have been swept (lib/content-workspace/shortlist.ts).
 */
import outsideJson from '../config/decode-outside.json';
import {freezeUntilOf,isPaidFrozen,noteScopeUsage,reservePaidRun,runMaxUsd,scopeSpent,billingCycle} from './apify-budget.ts';
import {actors,dayIndexOf,dedupe,NO_BASELINE_REASON,runSearchActor,storeDiscovered,termEchoOf,type DedupeCounts,type DiscoveredPost} from './outside-posts.ts';
import {readReel,type IgReel} from './formats-instagram.ts';
import {themeFromPost} from './themes.ts';
import {cronMayBuy,CRON_NOT_DEPLOYED} from './new-formats.ts';
import {claimJob} from './daily-jobs.ts';
import {dayKey} from './performance.ts';
import {zoneHour} from './window.ts';
import {intIn,numIn,rec} from './config-read.ts';
import {chooseTerms,readRotation,termList,wideSwitchedOn,writeRotation,type RotationRecord,type Term} from './wide-rotation.ts';

type Env=Record<string,string|undefined>;
export const FINDER_ACTOR=actors.Instagram;
export const FINDER_KIND='finder';
export const FINDER_SCOPE='decode_finder';

/* ---------------------------------------------------------------- config */

/**
 * Ceilings the config file cannot raise, so a config edit cannot run up the bill.
 * HARD_KEYWORDS is the most terms ONE sweep may search (the config's `terms_per_sweep` is clamped to it). The lists themselves may be
 * longer (up to MAX_LIST_TERMS each): a sweep takes its terms from them by rotation (lib/wide-rotation.ts), so a longer list changes
 * which terms a sweep searches, never how many, and so never what it costs.
 */
export const HARD_KEYWORDS=8,HARD_REELS_PER_KEYWORD=30,MIN_EVERY_DAYS=3,HARD_MONTHLY_USD=7,MAX_LIST_TERMS=40;
export type FinderConfig={enabled:boolean;
 /** The niche group: AI, tech and security searches. */
 keywords:string[];
 /** The wide group: topic-neutral and adjacent-topic searches (lib/wide-rotation.ts). Searched only while WIDE_DISCOVERY_ENABLED is "1". */
 wide_keywords:string[];
 /** Terms one sweep searches, drawn from both groups by rotation. At most HARD_KEYWORDS, so a sweep costs what it always did. */
 terms_per_sweep:number;
 /** Share of a sweep's terms taken from the wide group, 0 to 1 (0.5: half and half). */
 wide_share:number;
 /**
  * How the actor is asked. "hashtag" (the default since earlier): each term is searched as a hashtag, spaces removed ("ai tools" is #aitools),
  * and the actor lists the RECENT reels under it. "keyword": the
  * actor's keyword search, which returns hits of any age. The input has no date or
  * sort field (checked on the actor's public input schema), so the mode is the only lever for freshness. Same rows asked for, same price.
  */
 search_mode:'hashtag'|'keyword';
 reels_per_keyword:number;every_days:number;hour:number;max_age_days:number;
 /** Send each reel's cover to Jev with the screen questions while its link is fresh. TypeSafe marks images experimental. */
 jev_cover_image:boolean;price_per_result_usd:number;budget:{monthly_usd:number}};

/** Validate and clamp. Anything that would only cost more is clamped down, never trusted; a price cannot be set under a twentieth of a cent. */
export function readFinderConfig(raw:unknown):FinderConfig{
 const r=rec(raw),b=rec(r.budget);
 // The actor takes letters, digits and spaces in keyword mode; anything else is dropped rather than sent.
 const clean=(k:string)=>k.trim().replace(/\s+/g,' ').toLowerCase(),ok=(k:string)=>/^[\p{L}\p{N} ]{2,60}$/u.test(k);
 const keywords=termList(r.keywords,ok,MAX_LIST_TERMS,clean),wide_keywords=termList(r.wide_keywords,ok,MAX_LIST_TERMS,clean).filter(k=>!keywords.includes(k));
 return {enabled:r.enabled===true&&keywords.length+wide_keywords.length>0,keywords,wide_keywords,
  terms_per_sweep:intIn(r.terms_per_sweep,HARD_KEYWORDS,1,HARD_KEYWORDS),wide_share:numIn(r.wide_share,0.5,0,1),search_mode:r.search_mode==='keyword'?'keyword':'hashtag',
  reels_per_keyword:intIn(r.reels_per_keyword,HARD_REELS_PER_KEYWORD,1,HARD_REELS_PER_KEYWORD),
  every_days:intIn(r.every_days,MIN_EVERY_DAYS,MIN_EVERY_DAYS,365),hour:intIn(r.hour,12,0,23),max_age_days:intIn(r.max_age_days,30,1,90),
  jev_cover_image:r.jev_cover_image!==false,price_per_result_usd:numIn(r.price_per_result_usd,0.0023,0.0005,0.05),
  budget:{monthly_usd:numIn(b.monthly_usd,6,0,HARD_MONTHLY_USD)}};
}
/** The hashtag a term is searched as in hashtag mode: the term with its spaces removed. */
export const tagOf=(term:string)=>term.replace(/\s+/g,'');
/** What the actor is sent for a term, and what a row's echo must equal to be matched back to it. */
export const searchTermOf=(c:Pick<FinderConfig,'search_mode'>,term:string)=>c.search_mode==='hashtag'?tagOf(term):term;
export const finderConfig=readFinderConfig(rec(outsideJson).instagram_keywords);

/** The actor's input for one run: reels only, nothing else, so no add-on of this actor is switched on. Hashtag mode leaves `keywordSearch` out (the actor's default is a hashtag search). */
export const finderInput=(c:Pick<FinderConfig,'search_mode'|'reels_per_keyword'>,terms:string[])=>({hashtags:terms.map(t=>searchTermOf(c,t)),...(c.search_mode==='keyword'?{keywordSearch:true}:{}),resultsType:'reels',resultsLimit:c.reels_per_keyword});

/** The deploy-time switch, off unless it is exactly "1", like DECODE_TIKTOK_ENABLED and FORMATS_INSTAGRAM_ENABLED. */
export const finderSwitchedOn=(env:Env)=>env.DECODE_FINDER_ENABLED==='1';
export const FINDER_OFF='The Instagram keyword sweep is off: DECODE_FINDER_ENABLED is not 1. Nothing was searched or charged.';
export const FINDER_OFF_CONFIG='The Instagram keyword sweep is turned off in config/decode-outside.json.';

/* ---------------------------------------------------------------- price */

const upToMill=(usd:number)=>Math.ceil(usd*1000-1e-9)/1000;
/** Worst case for one actor run of `keywords` keywords: every reel asked for is returned and charged. */
export const finderRunCost=(c:FinderConfig,keywords:number)=>keywords>0?upToMill(keywords*c.reels_per_keyword*c.price_per_result_usd):0;
/**
 * The keywords split into actor runs that each fit the per-run ceiling (lib/apify-budget.ts runMaxUsd), so the guard
 * is never asked to wave a larger run through. Empty when even one keyword does not fit.
 */
export function planFinderRuns(c:FinderConfig,runMax:number,terms:string[]=c.keywords.slice(0,c.terms_per_sweep)):string[][]{
 const one=finderRunCost(c,1);
 const per=one>0?Math.floor((runMax+1e-9)/one):0;
 if(per<1)return [];
 const out:string[][]=[];
 for(let i=0;i<terms.length;i+=per)out.push(terms.slice(i,i+per));
 return out;
}
/** How many terms one sweep searches at most: `terms_per_sweep`, and never more terms than the two groups hold. The same whether wide is on or off, so the quote does not move. */
export const sweepTermCount=(c:FinderConfig)=>Math.min(c.terms_per_sweep,c.keywords.length+c.wide_keywords.length);
export type FinderEstimate={keywords:number;reels:number;runs:number;total_usd:number;sweeps_per_month:number;month_usd:number;monthly_cap_usd:number};
/** What one sweep costs at worst, and a 31-day month of scheduled sweeps before the monthly cap stops them. Arithmetic only. */
export function finderEstimate(c:FinderConfig,runMax:number):FinderEstimate{
 const runs=planFinderRuns(c,runMax,Array.from({length:sweepTermCount(c)},(_,i)=>String(i))),total=Math.round(runs.reduce((s,k)=>s+finderRunCost(c,k.length),0)*1000)/1000,sweeps=Math.ceil(31/c.every_days);
 return {keywords:runs.flat().length,reels:runs.flat().length*c.reels_per_keyword,runs:runs.length,total_usd:total,sweeps_per_month:sweeps,month_usd:Math.round(Math.min(c.budget.monthly_usd,total*sweeps)*1000)/1000,monthly_cap_usd:c.budget.monthly_usd};
}
/** The price the owner confirmed against the price a sweep costs now, to the tenth of a cent both are quoted in. */
export const finderQuoteMatches=(confirmed:unknown,now:number)=>typeof confirmed==='number'&&Number.isFinite(confirmed)&&Math.abs(confirmed-now)<0.0005;

/** Due on every `every_days`-th studio time day, at the configured studio time hour. */
export const finderDue=(c:FinderConfig,now:Date)=>dayIndexOf(now)%c.every_days===0&&zoneHour(now)===c.hour;
export const finderJob=(now:Date)=>'decode-finder:sweep:'+dayKey(now);

/* ---------------------------------------------------------------- the free filter */

export type FinderDrops={error:number;unreadable:number;too_old:number;paid:number;duplicate:number};
export type FinderRead={reels:{reel:IgReel;row:Record<string,unknown>}[];dropped:FinderDrops};
/**
 * The free filter, before anything is stored or shown to Jev. In order: an error row (the actor marks a page it could
 * not open, such as `restricted_page`; its counts are partial), a row that is not a readable reel, a reel published
 * more than `maxAgeDays` ago (keyword search returns old hits; their views say nothing about what works now), a paid
 * partnership (its reach was bought), and a reel already seen in this read. Every drop is counted, never silent.
 */
export function filterFinderRows(rows:unknown[],now:Date,maxAgeDays:number):FinderRead{
 const out:FinderRead={reels:[],dropped:{error:0,unreadable:0,too_old:0,paid:0,duplicate:0}};
 const seen=new Set<string>(),cutoff=now.getTime()-maxAgeDays*86400000;
 for(const row of rows){
  const r=rec(row);
  if(r.error||r.errorDescription){out.dropped.error++;continue;}
  const reel=readReel(row);
  if(!reel){out.dropped.unreadable++;continue;}
  if(Date.parse(reel.published_at)<cutoff){out.dropped.too_old++;continue;}
  if(reel.paid){out.dropped.paid++;continue;}
  if(seen.has(reel.code)){out.dropped.duplicate++;continue;}
  seen.add(reel.code);out.reels.push({reel,row:r});
 }
 return out;
}

const str=(v:unknown)=>typeof v==='string'&&v.trim()?v.trim():null;
const count=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)&&v>=0?Math.round(v):null;
/**
 * A filtered reel as a stored outside post. The id follows `posts.id` (`instagram:<media id>`) so the dedupe against
 * collected posts works by id as well as by link. The stored payload is a handful of fields, not the actor's row (about
 * 16 KB each with comments and image lists): the cover link is kept only so Jev can be shown it while it is fresh.
 */
export function reelToDiscovered(reel:IgReel,row:Record<string,unknown>,keyword:string,at:string,runId:string|null):DiscoveredPost{
 const theme=themeFromPost({caption:reel.caption??''},{tags:reel.hashtags});
 const metrics={views:reel.views,likes:reel.likes,comments:reel.comments,shares:count(row.sharesCount)};
 const missing=Object.entries({...metrics,saves:null}).filter(([,v])=>v===null).map(([k])=>`${k} unavailable in source`);
 return {id:reel.media_id?'instagram:'+reel.media_id:'instagram:code:'+reel.code,platform:'Instagram',handle:reel.username.toLowerCase(),author_name:reel.full_name,author_id:str(row.ownerId),author_followers:reel.followers,
  url:reel.url,published_at:reel.published_at,observed_at:at,...metrics,saves:null,duration:reel.duration,caption:reel.caption,hashtags:reel.hashtags,theme:theme.label,theme_id:theme.id,
  sponsored:false,sponsored_reason:null,search_term:keyword,search_kind:FINDER_KIND,actor:FINDER_ACTOR,run_id:runId,missing_reason:[NO_BASELINE_REASON,...missing].join('; '),
  raw:{caption:reel.caption,displayUrl:reel.cover,ownerFullName:reel.full_name,audio:reel.audio,productType:str(row.productType)}};
}

/* ---------------------------------------------------------------- removed creators */

/**
 * A creator the owner removed from the outside feed. One daily_jobs row per creator (`decode-finder:removed:<platform>|<handle>`),
 * like the Format radar's dismissals: it sticks until the owner restores it, and a later sweep neither stores nor shows them.
 */
export const REMOVED_PREFIX='decode-finder:removed:';
export const creatorKey=(platform:string,handle:string)=>`${platform}|${handle.replace(/^@/,'').trim().toLowerCase()}`;
export async function readRemoved(db:D1Database):Promise<Set<string>>{
 const {results}=await db.prepare("SELECT id FROM daily_jobs WHERE id LIKE 'decode-finder:removed:%'").all<{id:string}>().catch(()=>({results:[] as {id:string}[]}));
 return new Set(results.map(r=>r.id.slice(REMOVED_PREFIX.length)));
}
export async function removeCreator(db:D1Database,platform:string,handle:string,now=new Date()):Promise<void>{
 await claimJob(db,{id:REMOVED_PREFIX+creatorKey(platform,handle),status:'succeeded',startedAt:now.toISOString()});
}
export async function restoreCreator(db:D1Database,platform:string,handle:string):Promise<void>{
 await db.prepare('DELETE FROM daily_jobs WHERE id=?').bind(REMOVED_PREFIX+creatorKey(platform,handle)).run();
}

/* ---------------------------------------------------------------- the sweep */

export type FinderRun={status:'succeeded'|'partial'|'failed'|'skipped'|'refused'|'not_due';reason:string|null;at:string;keywords:string[];
 /** How the actor was asked (see FinderConfig.search_mode); absent on a row written before earlier, which was a keyword search. */
 search_mode?:'hashtag'|'keyword';
 /** Of the reels stored or refreshed, how many were posted in the last 14 days: the figure that shows whether a sweep bought new reels. Absent when none was read. */
 fresh_14d?:number;
 /** Reels asked for, rows returned, what the free filter dropped, and what the dedupe dropped after it. */
 requested:number;returned:number;dropped:FinderDrops|null;deduped:DedupeCounts|null;removed_creators:number;stored:number;refreshed:number;
 run_ids:string[];reserved_usd:number;usage_usd:number|null;errors:string[];
 /** The terms of `keywords` that came from the wide group, so each sweep's record says which terms it used and from where. Absent: none, or a row written before earlier. */
 wide_keywords?:string[]};
export type ActorRunner=typeof runSearchActor;
type Known={ids:Set<string>;urls:Set<string>};
const usd=(n:number)=>'$'+n.toFixed(2);

/**
 * One keyword sweep, or the reason there is none. Nothing is bought before: the switch, the key, the freeze, the
 * deployed-only rule (cron) or the confirmed price (owner), today's claim (cron), a readable set of collected posts to
 * dedupe against, and a won reservation per actor run. A refused later run leaves the earlier ones standing: the sweep
 * is then partial and says why.
 */
export async function runFinder(db:D1Database,env:Env,options:{now?:Date;cfg?:FinderConfig;
 /** The Sweep button after the owner confirmed the quoted price: skips the schedule, the claim and the deployed-only rule, and lifts the freeze. */
 owner?:boolean;watchlist?:()=>Promise<Set<string>>;known:()=>Promise<Known>;runActor?:ActorRunner;signal?:AbortSignal}):Promise<FinderRun>{
 const now=options.now??new Date(),c=options.cfg??finderConfig,at=now.toISOString(),owner=options.owner===true;
 const base:FinderRun={status:'skipped',reason:null,at,keywords:c.keywords,requested:0,returned:0,dropped:null,deduped:null,removed_creators:0,stored:0,refreshed:0,run_ids:[],reserved_usd:0,usage_usd:null,errors:[]};
 if(!c.enabled)return {...base,reason:FINDER_OFF_CONFIG};
 if(!owner&&!finderDue(c,now))return {...base,status:'not_due'};
 // Checked after the due test so an off switch costs nothing on the other hours: they stay `not_due` and write nothing.
 if(!finderSwitchedOn(env))return {...base,reason:FINDER_OFF};
 const token=env.APIFY_TOKEN?.trim();
 if(!token)return {...base,reason:'Missing APIFY_TOKEN, so the Instagram keyword sweep cannot start.'};
 if(!owner&&!cronMayBuy(env))return {...base,reason:'The Instagram keyword sweep was not bought: '+CRON_NOT_DEPLOYED};
 if(!owner&&isPaidFrozen(env,now))return {...base,status:'refused',reason:`Apify paid runs are frozen until ${freezeUntilOf(env)}.`};
 // Which terms this sweep searches: the niche list as before while wide discovery is off, otherwise the next slots of the niche/wide
 // stream. Reading the cursor is free; it moves only once the sweep is funded below.
 const wideOn=wideSwitchedOn(env);
 const before:RotationRecord|null=wideOn?await readRotation(db,'finder'):null;
 const rot=chooseTerms({on:wideOn,niche:c.keywords,wide:c.wide_keywords,take:c.terms_per_sweep,share:c.wide_share,cursor:before?.next??null,fallbackSlot:Math.floor(dayIndexOf(now)/c.every_days)*c.terms_per_sweep});
 const runs=planFinderRuns(c,runMaxUsd(env),rot.terms.map(t=>t.term));
 if(!runs.length)return {...base,status:'refused',reason:`One keyword costs up to ${usd(finderRunCost(c,1))}, more than the per-run ceiling of ${usd(runMaxUsd(env))}. Nothing was searched or charged.`};
 if(!owner&&!await claimJob(db,{id:finderJob(now),status:'running',startedAt:at}))return {...base,status:'not_due',reason:'Already ran today.'};
 const close=async(r:FinderRun)=>{if(!owner)try{await db.prepare('UPDATE daily_jobs SET status=?,finished_at=?,detail=? WHERE id=?').bind(r.status==='succeeded'||r.status==='partial'?'succeeded':'failed',new Date().toISOString(),JSON.stringify(r),finderJob(now)).run();}catch{/* the claim already stops a second run today */}return r;};
 // Read what the rows are compared against before anything is reserved or bought: without it a watchlist video
 // would be stored as an outside one, so a failed read stops here, free.
 let known:Known,watch:Set<string>,removed:Set<string>;
 try{[known,watch,removed]=await Promise.all([options.known(),options.watchlist?.()??Promise.resolve(new Set<string>()),readRemoved(db)]);}
 catch(e){return close({...base,status:'failed',reason:'Could not read the collected posts to compare against, so nothing was searched or charged: '+(e instanceof Error?e.message:'read failed').slice(0,200)});}
 const out={...base,keywords:runs.flat(),search_mode:c.search_mode,requested:runs.flat().length*c.reels_per_keyword};
 const plain=(e:unknown)=>(e instanceof Error?e.message:'The Instagram keyword search failed').replaceAll(token,'[redacted]').slice(0,300);
 // Reserve run by run, in order; the first refusal stops the buying, and what was reserved before it still runs.
 const funded:{keywords:string[];cost:number}[]=[];
 for(const keywords of runs){
  const cost=finderRunCost(c,keywords.length);
  const r=await reservePaidRun(db,env,{actor:'the Instagram keyword search',maxChargeUsd:cost,now,ownerConfirmed:owner,scope:{key:FINDER_SCOPE,capUsd:c.budget.monthly_usd,label:'Decode finder'}});
  if(!r.ok){out.errors.push(r.reason);break;}
  funded.push({keywords,cost});out.reserved_usd=Math.round((out.reserved_usd+cost)*1000)/1000;
 }
 if(!funded.length)return close({...out,status:'refused',reason:out.errors[0]??'The sweep was refused.'});
 // Money is committed: the next sweep takes the next slots, and this one's terms are on record.
 const searched=new Set(funded.flatMap(f=>f.keywords));
 out.wide_keywords=rot.terms.filter((t:Term)=>t.group==='wide'&&searched.has(t.term)).map(t=>t.term);
 if(wideOn)await writeRotation(db,'finder',{...rot,terms:rot.terms.filter(t=>searched.has(t.term))},at,before);
 const runActor=options.runActor??runSearchActor;
 // Reels only and keyword mode, nothing else: no add-on of this actor is switched on. The runs go side by side so three
 // actor starts fit one cron tick.
 const results=await Promise.all(funded.map(async f=>{
  try{
   const {rows,run}=await runActor(FINDER_ACTOR,finderInput(c,f.keywords),token,
    {maxChargeUsd:f.cost,items:f.keywords.length*c.reels_per_keyword,signal:options.signal,waits:1,timeoutMs:100000},async started=>{out.run_ids.push(started.id);});
   return {f,rows:rows.slice(0,f.keywords.length*c.reels_per_keyword),run,error:null as string|null};
  }catch(e){return {f,rows:[] as unknown[],run:null,error:plain(e)};}
 }));
 const rows:unknown[]=[];const runOf=new Map<unknown,string|null>();
 for(const r of results){
  if(r.error){out.errors.push('keyword search ('+r.f.keywords.join(', ')+'): '+r.error);continue;}
  if(typeof r.run?.usageTotalUsd==='number'&&Number.isFinite(r.run.usageTotalUsd)&&r.run.usageTotalUsd>=0){out.usage_usd=(out.usage_usd??0)+r.run.usageTotalUsd;await noteScopeUsage(db,now,FINDER_SCOPE,r.run.usageTotalUsd);}
  for(const row of r.rows){rows.push(row);runOf.set(row,r.run?.id??null);}
 }
 out.returned=rows.length;
 if(!rows.length&&out.errors.length)return close({...out,status:'failed',reason:out.errors[0]});
 const read=filterFinderRows(rows,now,c.max_age_days);out.dropped=read.dropped;
 out.fresh_14d=read.reels.filter(({reel})=>now.getTime()-Date.parse(reel.published_at)<=14*86400000).length;
 const posts=read.reels.map(({reel,row})=>{const echo=termEchoOf('Instagram',row);return reelToDiscovered(reel,row,out.keywords.find(k=>searchTermOf(c,k)===echo)??out.keywords.join(', '),at,runOf.get(row)??null);});
 const allowed=posts.filter(p=>!removed.has(creatorKey(p.platform,p.handle)));out.removed_creators=posts.length-allowed.length;
 try{
  const seen=(await db.prepare('SELECT id FROM discovered_posts').all<{id:string}>()).results??[];
  const d=dedupe({rows:allowed,knownPostIds:known.ids,knownPostUrls:known.urls,watchlist:watch,knownDiscoveredIds:new Set(seen.map(s=>s.id))});
  out.deduped=d.dropped;
  out.stored=await storeDiscovered(db,d.keep,at);
  if(d.refresh.length)out.refreshed=await storeDiscovered(db,d.refresh,at);
 }catch(e){out.errors.push('storing the reels: '+plain(e));}
 out.status=out.errors.length?'partial':'succeeded';out.reason=out.errors[0]??null;
 return close(out);
}

/** This cycle's finder reservations and what Apify reported. No row is a known $0; an unreadable total is unknown, never $0. */
export async function finderMonth(db:D1Database,now:Date=new Date()):Promise<{reserved_usd:number|null;usage_usd:number|null}>{
 try{
  const row=await db.prepare('SELECT detail FROM daily_jobs WHERE id=?').bind(billingCycle(now).key).first<{detail:string|null}>();
  const usage=scopeSpent(row?.detail,FINDER_SCOPE+'_usage',NaN);
  return {reserved_usd:scopeSpent(row?.detail,FINDER_SCOPE,0),usage_usd:usage!==null&&!Number.isNaN(usage)?usage:null};
 }catch{return {reserved_usd:null,usage_usd:null};}
}

/* ---------------------------------------------------------------- the button's lock */

/**
 * One owner sweep at a time. A double click, two tabs or a retry after a slow answer would otherwise each buy a sweep
 * for one confirmed price. The same single-statement lock the Format radar's Sweep now uses (lib/new-formats.ts
 * takeSweepLock), under its own id: taken only when free or older than FINDER_LOCK_STALE_MS.
 */
export const FINDER_LOCK='decode-finder:lock';
export const FINDER_LOCK_STALE_MS=5*60000;
export class FinderBusyError extends Error{constructor(){super('A sweep is already running. Wait for it to finish and reload the page. Nothing more was searched or charged.');this.name='FinderBusyError';}}
export async function takeFinderLock(db:D1Database,now:Date):Promise<string|null>{
 const token=crypto.randomUUID(),stale=new Date(now.getTime()-FINDER_LOCK_STALE_MS).toISOString();
 const r=await db.prepare("INSERT INTO daily_jobs (id,status,started_at,detail) VALUES (?,'running',?,?) ON CONFLICT(id) DO UPDATE SET status='running',started_at=excluded.started_at,finished_at=NULL,detail=excluded.detail WHERE daily_jobs.status<>'running' OR daily_jobs.started_at<?")
  .bind(FINDER_LOCK,now.toISOString(),token,stale).run();
 return r.meta.changes?token:null;
}
export async function releaseFinderLock(db:D1Database,token:string):Promise<void>{
 // Best effort: if this write fails the lock frees itself after FINDER_LOCK_STALE_MS.
 try{await db.prepare("UPDATE daily_jobs SET status='released',finished_at=? WHERE id=? AND detail=? AND status='running'").bind(new Date().toISOString(),FINDER_LOCK,token).run();}catch{/* see above */}
}
