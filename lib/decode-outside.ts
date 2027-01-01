/**
 * Decode's outside videos: what wins in the niche from accounts nobody listed.
 *
 * The Decode tab only ranked the 24 watchlist accounts, so a format going viral elsewhere never
 * showed. Three sources feed it, all already stored by other jobs or bounded here:
 *   Radar    the Format radar's swept Reels and Shorts (lib/new-formats-store.ts, `formats:video:` rows). Free to
 *            read: the sweep already paid for them, and they are from accounts nobody listed by construction.
 *            Stored here under ids `radar:<video id>`, with their own outside label.
 *   YouTube  the Hot now Shorts search (lib/youtube-search.ts) in hot_items, kept at 100k+ views.
 *            Free, needs YOUTUBE_API_KEY; this module only reads it.
 *   TikTok   a hashtag search through Apify (clockworks/free-tiktok-scraper, the actor lib/outside-posts.ts
 *            measured at $0.002 a result). PAID, so: at most 3 hashtags x 10 results, every other
 *            studio time day, one claimed run a day, and every run reserved against the app's Apify cycle
 *            budget in lib/apify-budget.ts before it starts. About $0.06 a run, $0.90 a month.
 *            Runs only when DECODE_TIKTOK_ENABLED is "1"; it ships "0".
 *            Results land in discovered_posts (the table the removed viral-discovery run also wrote),
 *            deduped against the watchlist and every collected post.
 *   Finder   the Instagram keyword sweep (lib/decode-finder.ts), also in discovered_posts. PAID and off unless
 *            DECODE_FINDER_ENABLED is "1"; this module reads its rows and runs it from the tick.
 * Jev labels both with the same creative-format question the posts get, from the title, description
 * or caption (no transcript is bought), inside what the hourly post labeller left of its own cap.
 * The post labeller leaves `jev_reserved_per_run` of that cap free while outside videos wait
 * (outsideReserve), so a post backlog can no longer starve them; a tick still asks at most JEV_RUN_LIMIT.
 * Labels live in outside_labels, keyed by row id and hash-cached on exactly what was sent.
 *
 * The deep decode (lib/jev-deep.ts: the screen, hook type, drop-off risk, remake fit, relevance) rides the same call:
 * a video missing either label is asked both question sets about the one state, and each answer is stored under its
 * own row and version. Competitor posts get the same deep questions from what the tick's Jev allowance has left.
 */
import outsideJson from '../config/decode-outside.json';
import {actors,chargeCeiling,COST_PER_RESULT_USD,dayIndexOf,dedupe,normaliseUrl,readTikTokRow,runSearchActor,storeDiscovered,termEchoOf,type DedupeCounts,type DiscoveredPost} from './outside-posts.ts';
import {freezeUntilOf,isPaidFrozen,reservePaidRun} from './apify-budget.ts';
import {askJev,badShape,billedTokens,costText,costTotal,errorText,hashOf,isCurrent,pool,readFailures,tokensOf,triage,updateBook,writeFailures,QUESTIONS} from './jev.ts';
import {JEV_RUN_LIMIT,type JevHealth} from './jev-labels.ts';
import {dayKey} from './performance.ts';
import {zoneHour} from './window.ts';
import {claimJob} from './daily-jobs.ts';
import {cronMayBuy,CRON_NOT_DEPLOYED} from './new-formats.ts';
import {intIn,numIn,rec} from './config-read.ts';
import {chooseTerms,readRotation,termList,wideSwitchedOn,writeRotation,type RotationRecord} from './wide-rotation.ts';
import type {OutsideVideo} from './content-workspace/decode.ts';
import type {SweepVideo} from './new-formats-rank.ts';
import {askDeep,currentDeep,deepHash,deepView,deepWrite,deepPostsWaiting,labelDeepPosts,postDeepState,readDeepAnswers,readDeepLabels,type DeepLabel,type DeepPostsRun,type DeepState,type DeepView} from './jev-deep.ts';
import {askWide,currentWide,readWideAnswers,readWideLabels,wideHash,wideView,wideWrite,type WideLabel} from './jev-wide.ts';
import {needsReask,ownerOf,REASK_PER_RUN,type NicheExamples} from './niche-feedback.ts';
import {readNiche,type NicheState} from './niche-store.ts';
import {creatorKey,finderConfig,readRemoved,releaseFinderLock,runFinder,takeFinderLock,FinderBusyError,FINDER_KIND,type ActorRunner as FinderRunner,type FinderRun} from './decode-finder.ts';
import {captionLanguage,coverImage} from './formats-instagram.ts';
import {freeSkip,topicDeep} from './content-workspace/decode.ts';
import {LABEL_ROWS_SQL,toLabelRow,type LabelRow} from './label-rows.ts';
import type {JevImage} from './jev.ts';
import {coversSwitchedOn,labelCovers,type CoverRun} from './jev-cover.ts';

type Env=Record<string,string|undefined>;
type Fetcher=(input:string,init?:RequestInit)=>Promise<Response>;

/**
 * Ceilings the config file cannot raise: 3 x 10 results every 2 days is the budget. HARD_HASHTAGS is the most hashtags
 * ONE run may search (`terms_per_run` is clamped to it); the lists may be longer (MAX_LIST_TERMS) because a run takes its hashtags from
 * them by rotation (lib/wide-rotation.ts), which changes which hashtags are searched and never how many.
 */
export const HARD_HASHTAGS=3,HARD_RESULTS_PER_HASHTAG=10,MIN_EVERY_DAYS=2,MAX_LIST_TERMS=40;
export type OutsideConfig={window_days:number;jev_cap_per_run:number;
 /** Slots of the post labeller's per-run cap kept free for outside videos while any wait. Never above jev_cap_per_run. */
 jev_reserved_per_run:number;radar:{enabled:boolean};youtube:{enabled:boolean;min_views:number};
 tiktok_hashtags:{enabled:boolean;
  /** The niche group. */
  hashtags:string[];
  /** The wide group (topic-neutral and adjacent topics), searched only while WIDE_DISCOVERY_ENABLED is "1". */
  wide_hashtags:string[];
  /** Hashtags one run searches, drawn from both groups by rotation. At most HARD_HASHTAGS. */
  terms_per_run:number;
  /** Share of a run's hashtags taken from the wide group, 0 to 1. */
  wide_share:number;
  results_per_hashtag:number;every_days:number;hour:number};
 /**
  * The deep decode (lib/jev-deep.ts). `enabled` false asks outside videos only the three label questions, as before. `post_window_days`: competitor posts this recent get the same deep questions; `posts_cap_per_run` bounds
  * them per tick on top of what the shared Jev allowance has left. `posts_reserved_per_run`: slots of the tick's allowance
  * held back from the post and outside labellers while competitor posts wait for a deep label, so they are asked every
  * hour instead of only when the others leave room. `cover_hours`: an Instagram cover link is shown to
  * Jev only this long after the sweep that stored it, because the link is signed and expires.
  */
 deep:{enabled:boolean;post_window_days:number;posts_cap_per_run:number;posts_reserved_per_run:number;cover_hours:number}};


/** Validate and clamp. Anything that would only cost more is clamped down, never trusted. */
export function readOutsideConfig(raw:unknown):OutsideConfig{
 const r=rec(raw),yt=rec(r.youtube),tt=rec(r.tiktok_hashtags),dp=rec(r.deep),cap=intIn(r.jev_cap_per_run,20,0,JEV_RUN_LIMIT),dpCap=intIn(dp.posts_cap_per_run,20,0,JEV_RUN_LIMIT);
 const clean=(t:string)=>t.trim().replace(/^#/,'').toLowerCase(),ok=(t:string)=>!/\s/.test(t);
 const tags=termList(tt.hashtags,ok,MAX_LIST_TERMS,clean),wideTags=termList(tt.wide_hashtags,ok,MAX_LIST_TERMS,clean).filter(t=>!tags.includes(t));
 return {
  window_days:intIn(r.window_days,30,1,30),
  jev_cap_per_run:cap,jev_reserved_per_run:intIn(r.jev_reserved_per_run,15,0,cap),radar:{enabled:rec(r.radar).enabled!==false},
  youtube:{enabled:yt.enabled!==false,min_views:intIn(yt.min_views,100000,0,1e12)},
  tiktok_hashtags:{enabled:tt.enabled===true&&tags.length+wideTags.length>0,hashtags:tags,wide_hashtags:wideTags,
   terms_per_run:intIn(tt.terms_per_run,HARD_HASHTAGS,1,HARD_HASHTAGS),wide_share:numIn(tt.wide_share,0.5,0,1),
   results_per_hashtag:intIn(tt.results_per_hashtag,HARD_RESULTS_PER_HASHTAG,1,HARD_RESULTS_PER_HASHTAG),
   every_days:intIn(tt.every_days,MIN_EVERY_DAYS,MIN_EVERY_DAYS,365),hour:intIn(tt.hour,10,0,23)},
  deep:{enabled:dp.enabled!==false,post_window_days:intIn(dp.post_window_days,30,1,30),posts_cap_per_run:dpCap,posts_reserved_per_run:intIn(dp.posts_reserved_per_run,8,0,dpCap),cover_hours:intIn(dp.cover_hours,48,0,168)}
 };
}
export const outsideConfig=readOutsideConfig(outsideJson);

export const TIKTOK_ACTOR=actors.TikTok;
/** Hashtags one run searches at most: `terms_per_run`, and never more than the two groups hold. The same with wide on or off, so the price does not move. */
export const tiktokTermCount=(c:OutsideConfig['tiktok_hashtags'])=>Math.min(c.terms_per_run,c.hashtags.length+c.wide_hashtags.length);
export const tiktokItems=(c:OutsideConfig['tiktok_hashtags'])=>tiktokTermCount(c)*c.results_per_hashtag;
/** Expected spend from the measured per-result price, and the ceiling reserved per run (twice that, as lib/outside-posts.ts sizes it). */
export function tiktokCost(c:OutsideConfig['tiktok_hashtags'],days=30){
 const items=tiktokItems(c),run=Math.round(items*COST_PER_RESULT_USD.TikTok*10000)/10000;
 const runs=Math.ceil(days/c.every_days);
 return {items,per_run_usd:run,ceiling_usd:items?chargeCeiling('TikTok',items):0,runs_per_month:runs,monthly_usd:Math.round(run*runs*100)/100};
}
/** Due on every `every_days`-th studio time day, at the configured studio time hour. */
export const tiktokDue=(c:OutsideConfig['tiktok_hashtags'],now:Date)=>dayIndexOf(now)%c.every_days===0&&zoneHour(now)===c.hour;
export const tiktokJob=(now:Date)=>'decode-outside:tiktok:'+dayKey(now);
/**
 * The deploy-time switch for the paid search, off unless it is exactly "1", like TRANSCRIPTS_ENABLED
 * and JEV_REMAKE_ENABLED. The config file says what the search would buy; this says whether the
 * cron may buy it at all, so spending can be stopped without a code change. YouTube is free and
 * does not read it.
 */
export const tiktokSwitchedOn=(env:Env)=>env.DECODE_TIKTOK_ENABLED==='1';

export type TiktokRun={status:'succeeded'|'partial'|'failed'|'skipped'|'refused'|'not_due';reason:string|null;at:string;hashtags:string[];
 /** The searched hashtags that came from the wide group. Absent: none, or a row written before earlier. */
 wide_hashtags?:string[];
 /** Of the videos read from the run, how many were posted in the last 14 days. The actor's public input has no date or sort field for hashtags (earlier), so this is the figure that shows whether a run bought new videos. Absent on a row written before then. */
 fresh_14d?:number;
 requested:number;returned:number;stored:number;refreshed:number;dropped:DedupeCounts|null;run_id:string|null;reserved_usd:number;usage_usd:number|null};

/**
 * One TikTok hashtag search, or the reason there is none. Never starts an actor without a won claim
 * on today's row and a won reservation on the cycle budget, in that order, so two ticks in one day
 * cannot both buy, and a full or frozen budget refuses before any request leaves.
 */
export async function runTiktokHashtags(db:D1Database,env:Env,options:{now?:Date;watchlist?:()=>Promise<Set<string>>;known?:()=>Promise<KnownPosts>;cfg?:OutsideConfig;force?:boolean;signal?:AbortSignal}={}):Promise<TiktokRun>{
 const now=options.now??new Date(),c=(options.cfg??outsideConfig).tiktok_hashtags,at=now.toISOString();
 const items=tiktokItems(c);
 const base:TiktokRun={status:'skipped',reason:null,at,hashtags:c.hashtags,requested:items,returned:0,stored:0,refreshed:0,dropped:null,run_id:null,reserved_usd:0,usage_usd:null};
 if(!c.enabled)return {...base,reason:'The TikTok hashtag search is switched off in the app settings.'};
 if(!options.force&&!tiktokDue(c,now))return {...base,status:'not_due'};
 // Checked after the due test so an off switch still costs nothing on the other 23 hours: they stay `not_due` and write nothing.
 if(!tiktokSwitchedOn(env))return {...base,reason:'The TikTok hashtag search is off: DECODE_TIKTOK_ENABLED is not 1. Nothing was searched or charged.'};
 // Bought only by the deployed Worker, like the Instagram sweeps: a local `.dev.vars` that turns the switch on and holds a token would
 // otherwise spend from your machine every day. `force` is the explicit override and no caller sets it yet.
 if(!options.force&&!cronMayBuy(env))return {...base,reason:'The TikTok hashtag search was not bought: '+CRON_NOT_DEPLOYED};
 const token=env.APIFY_TOKEN;
 if(!token)return {...base,reason:'Missing APIFY_TOKEN, so the TikTok hashtag search cannot start.'};
 // A frozen account makes no claim and no reservation attempt, the same rule the cron applies to transcripts.
 if(isPaidFrozen(env,now))return {...base,status:'refused',reason:`Apify paid runs are frozen until ${freezeUntilOf(env)}.`};
 if(!await claimJob(db,{id:tiktokJob(now),status:'running',startedAt:at}))return {...base,status:'not_due',reason:'Already ran today.'};
 // The collected posts are what keeps a watchlist video out of "outside". Read before anything is
 // reserved or bought: without them the dedupe would run against nothing and store watchlist videos
 // as outside ones, so a failed read stops the search here, recorded on today's claim.
 let known:KnownPosts;
 try{known=await (options.known??(()=>readKnownPosts(db)))();}
 catch(e){
  const failed={...base,status:'failed' as const,reason:'Could not read the collected posts to dedupe against, so nothing was searched or charged: '+(e instanceof Error?e.message:'read failed').slice(0,200)};
  try{await db.prepare('UPDATE daily_jobs SET status=?,finished_at=?,detail=? WHERE id=?').bind('failed',new Date().toISOString(),JSON.stringify(failed),tiktokJob(now)).run();}catch{/* the claim already stops a second run today */}
  return failed;
 }
 // The hashtags of this run: the niche list as before while wide discovery is off, otherwise the next slots of the niche/wide stream
 // (lib/wide-rotation.ts). The count is `terms_per_run` either way, so the price below is the price it always was.
 const wideOn=wideSwitchedOn(env);
 const before:RotationRecord|null=wideOn?await readRotation(db,'tiktok'):null;
 const rot=chooseTerms({on:wideOn,niche:c.hashtags,wide:c.wide_hashtags,take:c.terms_per_run,share:c.wide_share,cursor:before?.next??null,fallbackSlot:Math.floor(dayIndexOf(now)/c.every_days)*c.terms_per_run});
 const tags=rot.terms.map(t=>t.term),runItems=tags.length*c.results_per_hashtag;
 const ceiling=chargeCeiling('TikTok',runItems);
 const reservation=await reservePaidRun(db,env,{actor:TIKTOK_ACTOR,maxChargeUsd:ceiling,now});
 if(!reservation.ok){
  // Close today's claim: left `running` it would read as a search still in flight forever. It still blocks a second try today.
  const refused={...base,status:'refused' as const,reason:reservation.reason};
  try{await db.prepare('UPDATE daily_jobs SET status=?,finished_at=?,detail=? WHERE id=?').bind('failed',new Date().toISOString(),JSON.stringify(refused),tiktokJob(now)).run();}catch{/* the claim already stops a second run today */}
  return refused;
 }
 const result={...base,hashtags:tags,requested:runItems,wide_hashtags:rot.terms.filter(t=>t.group==='wide').map(t=>t.term),reserved_usd:ceiling};
 // Money is committed: the next run takes the next slots, and this one's hashtags are on record.
 if(wideOn)await writeRotation(db,'tiktok',rot,at,before);
 try{
  // Every charged add-on is off, exactly as the actor input below sends it.
  const input={hashtags:tags,resultsPerPage:c.results_per_hashtag,shouldDownloadVideos:false,shouldDownloadCovers:false,shouldDownloadSlideshowImages:false,shouldDownloadAvatars:false,shouldDownloadMusicCovers:false};
  const {rows,run}=await runSearchActor(TIKTOK_ACTOR,input,token,{maxChargeUsd:ceiling,items:runItems,signal:options.signal});
  result.run_id=run.id;result.returned=rows.length;result.usage_usd=typeof run.usageTotalUsd==='number'?run.usageTotalUsd:null;
  const read:DiscoveredPost[]=[];
  for(const row of rows.slice(0,runItems)){
   const echo=termEchoOf('TikTok',row);const tag=tags.find(t=>t===echo)??tags.join(', ');
   const r=readTikTokRow(row,{term:tag,kind:'hashtag',theme:null},at,run.id);
   if(r.ok)read.push(r.post);
  }
  result.fresh_14d=read.filter(p=>now.getTime()-Date.parse(p.published_at)<=14*86400000).length;
  const seen=(await db.prepare('SELECT id FROM discovered_posts').all<{id:string}>().catch(()=>({results:[] as {id:string}[]}))).results??[];
  const d=dedupe({rows:read,knownPostIds:known.ids,knownPostUrls:known.urls,watchlist:await (options.watchlist?.()??Promise.resolve(new Set<string>())),knownDiscoveredIds:new Set(seen.map(s=>s.id))});
  result.dropped=d.dropped;
  result.stored=await storeDiscovered(db,d.keep,at);
  if(d.refresh.length)result.refreshed=await storeDiscovered(db,d.refresh,at);
  result.status='succeeded';
 }catch(e){result.status=result.run_id?'partial':'failed';result.reason=(e instanceof Error?e.message:'TikTok hashtag search failed').replaceAll(token,'[redacted]').slice(0,300);}
 try{await db.prepare('UPDATE daily_jobs SET status=?,finished_at=?,detail=? WHERE id=?').bind(result.status==='succeeded'?'succeeded':'failed',new Date().toISOString(),JSON.stringify(result),tiktokJob(now)).run();}catch{/* the claimed row already stops a second run today */}
 return result;
}

/* ---------------------------------------------------------------- reading */

/** The tikTok cover the actor stored, when it is a plain https URL. */
function cover(payload:unknown):string|null{const p=rec(payload),m=rec(p.videoMeta),v=m.coverUrl??m.originalCoverUrl??rec(p.video).cover;return typeof v==='string'&&/^https:\/\//.test(v)?v:null;}
const parse=(s:string|null|undefined)=>{try{return s?JSON.parse(s):null;}catch{return null;}};
type HotRow={id:string;payload:string;first_seen_at:string};
type FoundRow={id:string;platform:string;handle:string;url:string;published_at:string;first_seen_at:string;last_seen_at:string;views:number|null;likes:number|null;comments:number|null;caption:string|null;duration:number|null;sponsored:number;search_term:string;search_kind:string;payload:string|null};
/** Original audio is false for a licensed track; absent or unreadable is unknown (null). */
const musicOf=(audio:unknown):boolean|null=>{const o=rec(audio).original;return o===false?true:o===true?false:null;};

export const OUTSIDE_QUESTIONS={creative:QUESTIONS.creative,comment_gate:QUESTIONS.comment_gate,niche_fit:QUESTIONS.niche_fit};
/**
 * The outside labels' own version. It used to be the post LABEL_VERSION, so a change to any post
 * question re-billed every outside label and the other way round. It starts at 2, the post version
 * every stored outside label was written under, so no stored label turns stale by the split. Bump
 * it only when OUTSIDE_QUESTIONS (or the creative formats they list) change.
 */
export const OUTSIDE_LABEL_VERSION=2;
/** What Jev reads, in the same shape as a post's state (lib/jev.ts stateOf); there is no transcript for an outside video. */
export const outsideState=(v:Pick<OutsideVideo,'platform'|'text'>)=>({platform:v.platform,caption:v.text.slice(0,1500),hashtags:[] as string[],transcript:null,duration_seconds:null});
export const outsideHash=(v:Pick<OutsideVideo,'platform'|'text'>)=>hashOf({v:OUTSIDE_LABEL_VERSION,state:outsideState(v)});
/** `input_tokens` null: the response carried no usage figure, so the cost is unknown, not zero. */
type StoredLabel={v:number;hash:string;model:string;creative:string;creative_confidence:number;niche_fit:number;comment_gate:number;input_tokens:number|null;labeled_at:string};

/** Collected post ids and normalised URLs: what an outside video is deduped against. */
export type KnownPosts={ids:Set<string>;urls:Set<string>};
/**
 * Two columns, not the payload. A failed read throws on purpose: an empty set would let a watchlist
 * video through as "outside", stored and labelled under the wrong maths.
 */
export async function readKnownPosts(db:D1Database):Promise<KnownPosts>{
 const {results}=await db.prepare('SELECT id,url FROM posts').all<{id:string;url:string|null}>();
 return {ids:new Set(results.map(r=>r.id)),urls:new Set(results.map(r=>r.url).filter((u):u is string=>!!u).map(normaliseUrl))};
}

/** A candidate with what only the labeller needs: a fresh Instagram cover link to show Jev. It is never sent to the page. */
type Candidate=OutsideVideo&{cover?:string|null};
/** The cover link the finder stored (lib/decode-finder.ts reelToDiscovered), when it is a plain https URL. */
const finderCover=(payload:unknown)=>{const v=rec(payload).displayUrl;return typeof v==='string'&&/^https:\/\//.test(v)?v:null;};
/** The outside videos before the watchlist dedupe, with their stored labels. A missing table reads empty. */
async function outsideCandidates(db:D1Database,now:Date,cfg:OutsideConfig,known?:NicheState):Promise<Candidate[]>{
 const since=new Date(now.getTime()-(cfg.window_days+1)*86400000).toISOString();
 const empty={results:[]};
 const [yt,found,labels,radar,deep,wide,removed,niche]=await Promise.all([
  cfg.youtube.enabled?db.prepare("SELECT id,payload,first_seen_at FROM hot_items WHERE source='youtube' AND published_at>=?").bind(since).all<HotRow>().catch(()=>empty):empty,
  db.prepare('SELECT id,platform,handle,url,published_at,first_seen_at,last_seen_at,views,likes,comments,caption,duration,sponsored,search_term,search_kind,payload FROM discovered_posts WHERE published_at>=?').bind(since).all<FoundRow>().catch(()=>empty),
  // outside_labels also holds the remake labels (lib/jev-remake.ts, ids 'remake:<post id>') and the New formats rows
  // (lib/new-formats.ts, ids 'formats:...'), the deep labels (lib/jev-deep.ts, ids 'deep:...') and the wide labels (lib/jev-wide.ts, ids 'wide:...'); none is an outside label, so none is read here.
  db.prepare("SELECT id,hash,label FROM outside_labels WHERE id NOT LIKE 'remake:%' AND id NOT LIKE 'formats:%' AND id NOT LIKE 'deep:%' AND id NOT LIKE 'wide:%'").all<{id:string;hash:string;label:string}>().catch(()=>empty),
  // The Format radar's swept videos themselves: read as outside videos, never written here.
  cfg.radar.enabled?db.prepare("SELECT id,label FROM outside_labels WHERE id LIKE 'formats:video:%'").all<{id:string;label:string}>().catch(()=>empty):empty,
  cfg.deep.enabled?readDeepLabels(db):new Map<string,DeepLabel>(),
  // The wide answers (topic, remake fit), read on the same switch as the deep ones; a video without one is unlabelled in "Any topic".
  cfg.deep.enabled?readWideLabels(db):new Map<string,WideLabel>(),
  // Creators the owner removed from the outside feed (lib/decode-finder.ts): their videos are neither shown nor asked about.
  readRemoved(db),
  // Your verdicts and cut (lib/niche-feedback.ts): they decide the niche part of every screen below and who is never asked.
  known?Promise.resolve(known):readNiche(db)
 ]) as [{results:HotRow[]},{results:FoundRow[]},{results:{id:string;hash:string;label:string}[]},{results:{id:string;label:string}[]},Map<string,DeepLabel>,Map<string,WideLabel>,Set<string>,NicheState];
 const stored=new Map(labels.results.map(l=>[l.id,l]));
 const out:Candidate[]=[];
 const coverUntil=cfg.deep.cover_hours*3600000;
 for(const r of yt.results){
  const x=parse(r.payload) as {id?:string;title?:string;snippet?:string|null;url?:string;publisher?:string|null;score?:number|null;comments?:number|null;published_at?:string;channel?:string}|null;
  if(!x?.url||typeof x.score!=='number'||x.score<cfg.youtube.min_views)continue;
  const vid=x.url.split('/').pop();
  out.push({id:r.id,source:'youtube',platform:'YouTube',creator:x.publisher??'YouTube',title:x.title??'',text:[x.title,x.snippet].filter(Boolean).join('\n'),url:x.url,views:x.score,likes:null,comments:x.comments??null,
   published_at:x.published_at??r.first_seen_at,first_seen_at:r.first_seen_at,thumbnail:vid&&/^[\w-]{6,20}$/.test(vid)?`https://i.ytimg.com/vi/${vid}/hqdefault.jpg`:null,found_by:x.channel??'YouTube search',label:null,language:captionLanguage([x.title,x.snippet].filter(Boolean).join('\n')),duration:null,music:null});
 }
 for(const r of found.results){
  if(r.sponsored)continue;
  const platform=r.platform==='TikTok'?'TikTok':r.platform==='Instagram'?'Instagram':null;if(!platform)continue;
  out.push({id:r.id,source:platform==='TikTok'?'tiktok':'instagram',platform,creator:r.handle,title:r.caption?.split('\n').find(l=>l.trim())?.trim().slice(0,200)??'',text:r.caption??'',url:r.url,views:r.views,likes:r.likes,comments:r.comments,
   published_at:r.published_at,first_seen_at:r.first_seen_at,thumbnail:cover(parse(r.payload))??finderCover(parse(r.payload)),
   // A keyword sweep's rows say which search found them; their cover is offered to Jev only while its signed link is fresh.
   found_by:r.search_kind===FINDER_KIND?`Instagram search: ${r.search_term}`:`${platform} #${r.search_term}`,label:null,
   language:captionLanguage(r.caption),duration:typeof r.duration==='number'&&r.duration>0?r.duration:null,music:musicOf(rec(parse(r.payload)).audio),
   cover:r.search_kind===FINDER_KIND&&now.getTime()-Date.parse(r.last_seen_at)<=coverUntil?finderCover(parse(r.payload)):null});
 }
 // One video found by two searches is one outside video: the Shorts search and a hashtag search come first, so their ids and labels stand.
 const seen=new Set(out.map(v=>v.url?normaliseUrl(v.url):''));
 for(const r of radar.results){
  const v=radarVideo(parse(r.label) as SweepVideo|null);
  if(!v||v.published_at<since||seen.has(normaliseUrl(v.url!)))continue;
  seen.add(normaliseUrl(v.url!));out.push(v);
 }
 return out.filter(v=>!removed.has(creatorKey(v.platform,v.creator))).map(v=>{
  const l=stored.get(v.id),label=l?parse(l.label) as StoredLabel|null:null;
  // A label asked about different text is stale and reads as unlabelled, the same rule as posts. The deep label follows it.
  const d=cfg.deep.enabled?currentDeep(deep.get(v.id),outsideState(v)):null;
  const owner=ownerOf(niche.book,v);
  const w=cfg.deep.enabled?currentWide(wide.get(v.id),outsideState(v)):null;
  return {...v,owner_niche:owner,wide:w?wideView(w):null,label:label&&isCurrent({v:label.v,hash:l!.hash},OUTSIDE_LABEL_VERSION,outsideHash(v))?{creative:label.creative,creative_confidence:label.creative_confidence,niche_fit:label.niche_fit,comment_gate:label.comment_gate}:null,deep:d?deepView(d,{cut:niche.cut,owner}):null};
 });
}
/** Still to ask: a video Jev can read that lacks its outside label or, with the deep decode on, its deep label. */
// A video the free checks already leave out (another language, under 25 seconds, a licensed track) is never sent to Jev.
// A video the owner said is not his niche is decided: Jev is never asked about it, which is what saves the call.
const needsAsk=(cfg:OutsideConfig,wideOn=false)=>(v:Candidate)=>!!v.text.trim()&&freeSkip(v)===null&&v.owner_niche?.verdict!=='out'&&(!v.label||(cfg.deep.enabled&&!v.deep)||wantsWide(cfg,wideOn,v));
/**
 * Whether a video still needs the wide answers (lib/jev-wide.ts): only while wide discovery is on, and only for a video "Any topic" can
 * show. One that failed the English, talking or skit check is shown in neither view, so it is never asked, which is what keeps the one-off
 * backfill to the videos that matter.
 */
const wantsWide=(cfg:OutsideConfig,wideOn:boolean,v:Candidate)=>wideOn&&cfg.deep.enabled&&!v.wide&&(!v.deep||topicDeep(v.deep,'any')?.screen.verdict!=='dropped');
/** What the failure memory keys a video's pending call on: both question sets' input, so a change to either gets a fresh try. */
const askHash=(cfg:OutsideConfig,wideOn=false)=>(v:Pick<OutsideVideo,'platform'|'text'>)=>cfg.deep.enabled?outsideHash(v)+'+'+deepHash(outsideState(v))+(wideOn?'+'+wideHash(outsideState(v)):''):outsideHash(v);
/** `radar:<video id>`: its own id space, so an outside label never collides with the radar's `formats:` rows. */
export const RADAR_PREFIX='radar:';
/**
 * A Format radar video as an outside video, or null when it cannot be one: no link or date, or a paid partnership
 * (its views say what a sponsor bought, the rule discovered posts follow). A hidden view count stays null, and a reel
 * with no caption has no text, so Jev is never asked about the placeholder title. An
 * Instagram cover is not passed on: its link expires within days and would only fill the page with broken images.
 */
export function radarVideo(v:SweepVideo|null):OutsideVideo|null{
 if(!v?.id||!v.url||!Number.isFinite(Date.parse(v.published_at))||v.paid_partnership)return null;
 const insta=v.platform==='Instagram';
 return {id:RADAR_PREFIX+v.id,source:insta?'instagram':'youtube',platform:insta?'Instagram':'YouTube',creator:v.channel,title:v.title??'',
  text:insta?v.description??'':[v.title,v.description].filter(Boolean).join('\n'),url:v.url,views:v.views??null,likes:v.likes??null,comments:v.comments??null,
  published_at:v.published_at,first_seen_at:v.first_seen_at,thumbnail:insta?null:v.thumbnail,found_by:'Format radar'+(v.query?(insta?' #':': ')+v.query.replace(/^#/,''):''),label:null,
  language:v.language!==undefined?v.language:captionLanguage(insta?v.description:[v.title,v.description].filter(Boolean).join('\n')),duration:typeof v.duration==='number'&&v.duration>0?v.duration:null,music:insta?musicOf(v.audio):null};
}
/**
 * Newest first by publish time; a video with an unreadable date goes last (unknown is not new), ties by id so the order is stable.
 * The sources used to come back in storage order (YouTube, then each sweep's rows, then the radar), so any reader that took the
 * first few, the agent door included, saw whatever was stored first and not what was posted last.
 */
export const newestFirst=<T extends {published_at:string;id:string}>(list:T[]):T[]=>{
 const t=(v:{published_at:string})=>{const n=Date.parse(v.published_at);return Number.isFinite(n)?n:-Infinity;};
 return [...list].sort((a,b)=>(t(a)===t(b)?0:t(b)>t(a)?1:-1)||a.id.localeCompare(b.id));
};
/** The order videos are asked about: newest first, so the capped hourly calls go to what is new and an old hit does not wait ahead of it; views break ties. */
const byAgeThenViews=(a:OutsideVideo,b:OutsideVideo)=>{const t=(v:OutsideVideo)=>{const n=Date.parse(v.published_at);return Number.isFinite(n)?n:-Infinity;};return (t(a)===t(b)?0:t(b)>t(a)?1:-1)||(b.views??-1)-(a.views??-1);};
const withoutKnown=<T extends OutsideVideo>(list:T[],known:KnownPosts)=>list.filter(v=>!v.url||!known.urls.has(normaliseUrl(v.url)));

/**
 * Every outside video published within `days` of `now`: YouTube search results at `min_views` or
 * more, and discovered posts that are not paid. A video already collected from the watchlist is left
 * out by URL, so one creator is never counted under two sets of maths. A missing outside table reads
 * empty; a failed posts read throws rather than letting watchlist videos through as outside ones.
 */
export async function readOutside(db:D1Database,options:{now?:Date;cfg?:OutsideConfig;known?:()=>Promise<KnownPosts>;niche?:NicheState}={}):Promise<OutsideVideo[]>{
 const list=(await outsideCandidates(db,options.now??new Date(),options.cfg??outsideConfig,options.niche)).map(v=>{const shown:Candidate={...v};delete shown.cover;return shown as OutsideVideo;});
 return newestFirst(list.length?withoutKnown(list,await (options.known??(()=>readKnownPosts(db)))()):list);
}

/* ---------------------------------------------------------------- labelling */

/**
 * `remaining` excludes `given_up` (videos Jev failed to answer JEV_MAX_ATTEMPTS times about the same
 * text). `unknown_cost_calls` counts calls with no usage figure, so `cost_usd` is then a lower bound.
 * Both are optional so a health row written before the field existed still reads.
 */
export type OutsideLabelRun={ran:boolean;cap:number;labeled:number;failed:number;remaining:number;input_tokens:number;cost_usd:number;error:string|null;unknown_cost_calls?:number;given_up?:number;waiting?:number;
 /** Of `labeled`, the calls that also stored a deep label, and those that carried a cover image. Absent on rows written before the field existed. */
 deep_labeled?:number;with_image?:number;
 /** Of `labeled`, the calls that stored wide answers, and those that asked only the wide questions (the one-off backfill). Absent on rows written before earlier and when wide discovery is off. */
 wide_labeled?:number;wide_only?:number;
 /**
  * Your niche feedback: videos left unasked because the owner said their creator is not your niche, and answers asked again
  * because they were unsure and the example set changed (nearest the cut first, at most REASK_PER_RUN, inside `cap`).
  */
 owner_skipped?:number;reasked?:number};

/**
 * What this hour may spend on outside labels: the config cap, and never more than the post labeller
 * left of its own per-run cap (JEV_RUN_LIMIT) this hour, so outside videos never take a post's slot.
 * When the post run's outcome is unknown (no health came back), nothing is spent: the post labeller
 * may have used its whole cap, and outside videos can wait an hour.
 */
export function outsideCap(cfg:OutsideConfig,jev:Pick<JevHealth,'labeled_last_run'|'failed_last_run'>|null):number{
 if(!jev)return 0;
 return Math.max(0,Math.min(cfg.jev_cap_per_run,JEV_RUN_LIMIT-(jev.labeled_last_run??0)-(jev.failed_last_run??0)));
}

/**
 * Slots held for the deep questions about competitor posts: at most `deep.posts_reserved_per_run`, and only as many as
 * posts actually wait (and are not backed off), so a quiet hour holds nothing. 0 when the deep decode is off or the read
 * fails, which is the behaviour before the reserve existed.
 */
export async function deepPostsReserve(db:D1Database,now:Date,cfg:OutsideConfig,rows:()=>Promise<LabelRow[]>):Promise<number>{
 if(!cfg.deep.enabled||cfg.deep.posts_reserved_per_run<1)return 0;
 return Math.min(cfg.deep.posts_reserved_per_run,await deepPostsWaiting(db,{now,days:cfg.deep.post_window_days,rows}));
}

/**
 * How many of the post labeller's slots to leave free this tick: the outside videos waiting for a label that Jev can
 * be asked about now, at most `jev_reserved_per_run`. 0 when none wait, so a tick with no outside work gives posts
 * the whole cap. The tick's total stays JEV_RUN_LIMIT: this moves slots, it adds none. Never throws: a failed read
 * reserves nothing, which is the behaviour before the reserve existed.
 */
export async function outsideReserve(db:D1Database,now=new Date(),options:{cfg?:OutsideConfig;known?:()=>Promise<KnownPosts>;rows?:()=>Promise<LabelRow[]>;
 /** Wide discovery is on (lib/wide-rotation.ts wideSwitchedOn): videos waiting only for their wide answers hold slots too. */
 wide?:boolean}={}):Promise<number>{
 const cfg=options.cfg??outsideConfig;
 // Competitor posts waiting for a deep label hold a share too, so the post labeller cannot use the whole allowance first.
 const deep=options.rows?await deepPostsReserve(db,now,cfg,options.rows):0;
 return deep+await outsideVideosReserve(db,now,cfg,options.known,options.wide===true);
}

/** The outside-video part of outsideReserve. */
async function outsideVideosReserve(db:D1Database,now:Date,cfg:OutsideConfig,known?:()=>Promise<KnownPosts>,wideOn=false):Promise<number>{
 try{
  if(cfg.jev_reserved_per_run<1)return 0;
  const unlabelled=(await outsideCandidates(db,now,cfg)).filter(needsAsk(cfg,wideOn));
  if(!unlabelled.length)return 0;
  const stale=withoutKnown(unlabelled,await (known??(()=>readKnownPosts(db)))());
  const {ready}=triage(stale,stale.length?await readFailures(db,'outside'):{},v=>v.id,askHash(cfg,wideOn),now);
  return Math.min(cfg.jev_reserved_per_run,ready.length);
 }catch(e){console.error('[decode-outside] reserve not read: '+(e instanceof Error?e.message:'failed'));return 0;}
}

/** Ask Jev about one outside video and return the label to store. */
export async function labelOneOutside(v:Pick<OutsideVideo,'platform'|'text'>,key:string,now:Date,options:{fetcher?:Fetcher;signal?:AbortSignal;timeoutMs?:number}={}):Promise<StoredLabel>{
 const body=await askJev(outsideState(v),key,{...options,questions:OUTSIDE_QUESTIONS});
 const a=body.answers??{};
 if(a.creative?.type!=='choice'||a.niche_fit?.type!=='noul'||a.comment_gate?.type!=='noul')throw badShape(body);
 return {v:OUTSIDE_LABEL_VERSION,hash:outsideHash(v),model:body.model,creative:a.creative.choice,creative_confidence:a.creative.confidence,niche_fit:a.niche_fit.noul,comment_gate:a.comment_gate.noul,input_tokens:tokensOf(body),labeled_at:now.toISOString()};
}

/**
 * One call for whatever a video still lacks: its outside label, its deep label, or both from one request (they read
 * the same state, so the state is paid for once). `tokens` is the call's own count; when both labels came from it each
 * stored row carries that same figure, so the two are never to be summed.
 */
async function askOutside(v:Candidate,key:string,now:Date,want:{label:boolean;deep:boolean;wide?:boolean},o:{fetcher?:Fetcher;signal?:AbortSignal;timeoutMs?:number;image?:JevImage|null;niche?:NicheExamples|null}):Promise<{label:StoredLabel|null;deep:DeepLabel|null;wide:WideLabel|null;tokens:number|null}>{
 const state:DeepState=outsideState(v);
 // The wide answers alone: this video already has its deep label (asked before wide discovery was on), so only the two new questions are paid for.
 if(want.wide&&!want.deep&&!want.label){const w=readWideAnswers(await askWide(state,key,o),state,now);return {label:null,deep:null,wide:w,tokens:w.input_tokens};}
 if(!want.deep){const label=await labelOneOutside(v,key,now,o);return {label,deep:null,wide:null,tokens:label.input_tokens};}
 // One request for everything this video lacks, the wide questions included: they read the same state, so it is paid for once.
 const {body,image}=await askDeep(state,key,{extra:want.label?OUTSIDE_QUESTIONS:undefined,image:o.image,niche:o.niche,wide:want.wide===true,fetcher:o.fetcher,signal:o.signal,timeoutMs:o.timeoutMs});
 const deep=readDeepAnswers(body,state,image,now,o.niche),a=body.answers??{};
 const wide=want.wide?readWideAnswers(body,state,now):null;
 if(!want.label)return {label:null,deep,wide,tokens:deep.input_tokens};
 if(a.creative?.type!=='choice'||a.niche_fit?.type!=='noul'||a.comment_gate?.type!=='noul')throw badShape(body);
 return {deep,wide,tokens:deep.input_tokens,label:{v:OUTSIDE_LABEL_VERSION,hash:outsideHash(v),model:body.model,creative:a.creative.choice,creative_confidence:a.creative.confidence,niche_fit:a.niche_fit.noul,comment_gate:a.comment_gate.noul,input_tokens:deep.input_tokens,labeled_at:now.toISOString()}};
}

/**
 * Label the unlabelled outside videos, most viewed first, at most `cap`. A missing key labels nothing
 * and says so. Labels are written in one batch after the calls. A video Jev keeps failing on backs
 * off and is eventually given up (failure memory `jev:failures:outside`), so the most viewed
 * unanswerable video no longer takes the first slot every hour.
 */
export async function labelOutside(db:D1Database,env:Env,options:{now?:Date;cap:number;cfg?:OutsideConfig;known?:()=>Promise<KnownPosts>;fetcher?:Fetcher;signal?:AbortSignal;timeoutMs?:number;niche?:NicheState;
 /** The cover image to show Jev for a stored cover link, or null. Defaults to fetching the link; tests inject their own. */
 cover?:(url:string)=>Promise<JevImage|null>}):Promise<OutsideLabelRun>{
 const now=options.now??new Date();const cfg=options.cfg??outsideConfig;
 // Wide discovery (lib/wide-rotation.ts): off, nothing below asks anything new. On, a video also lacking its wide answers is asked them.
 const wideOn=wideSwitchedOn(env);
 const niche=options.niche??await readNiche(db),version=niche.examples.version;
 const all=await outsideCandidates(db,now,cfg,niche);
 // Unlabelled first, deduped second: in the usual hour every candidate already carries a label, and
 // then the collected posts are not read at all.
 const unlabelled=all.filter(needsAsk(cfg,wideOn));
 const stale=(unlabelled.length?withoutKnown(unlabelled,await (options.known??(()=>readKnownPosts(db)))()):[]).sort((a,b)=>byAgeThenViews(a,b));
 // Unsure niche answers asked before the owner's current examples existed: asked again, nearest the cut first, capped. Never a confident one.
 const reaskable=cfg.deep.enabled?all.filter(v=>!!v.text.trim()&&freeSkip(v)===null&&!!v.deep&&needsReask({ai_tech:v.deep.ai_tech,niche_ex:v.deep.niche_ex},{cut:niche.cut,version,owner:v.owner_niche??null}))
  .sort((a,b)=>Math.abs(a.deep!.ai_tech-niche.cut)-Math.abs(b.deep!.ai_tech-niche.cut)||a.id.localeCompare(b.id)):[];
 const again=reaskable.length?withoutKnown(reaskable,await (options.known??(()=>readKnownPosts(db)))()):[];
 const book=stale.length||again.length?await readFailures(db,'outside'):{};
 const hashOfAsk=askHash(cfg,wideOn),rid=(v:Candidate)=>'niche:'+v.id,rhash=(v:Candidate)=>hashOfAsk(v)+'|ex:'+version;
 const {ready,given_up,waiting}=triage(stale,book,v=>v.id,hashOfAsk,now);
 const redo=triage(again,book,rid,rhash,now);
 const ownerSkipped=all.filter(v=>v.owner_niche?.verdict==='out'&&!!v.text.trim()&&freeSkip(v)===null&&(!v.label||(cfg.deep.enabled&&!v.deep))).length;
 const run:OutsideLabelRun={ran:false,cap:options.cap,labeled:0,failed:0,remaining:stale.length-given_up,input_tokens:0,cost_usd:0,unknown_cost_calls:0,given_up,waiting,error:null,deep_labeled:0,with_image:0,owner_skipped:ownerSkipped,reasked:0,...(wideOn?{wide_labeled:0,wide_only:0}:{})};
 if((!ready.length&&!redo.ready.length)||options.cap<1)return {...run,ran:true};
 const key=env.TYPESAFE_API_KEY;
 if(!key)return {...run,error:'Missing TYPESAFE_API_KEY, so outside videos are stored but not labelled.'};
 const batch=ready.slice(0,options.cap);
 const second=redo.ready.slice(0,Math.min(Math.max(0,options.cap-batch.length),REASK_PER_RUN));
 const jobs=[...batch.map(v=>({v,again:false})),...second.map(v=>({v,again:true}))];
 // The cover goes only with a deep ask (the screen is what looks at it), and only when the finder kept a fresh link.
 const cover=options.cover??((url:string)=>coverImage(url,{signal:options.signal}));
 const imageFor=async(v:Candidate)=>{if(!cfg.deep.enabled||v.deep||!v.cover||!finderConfig.jev_cover_image)return null;try{return await cover(v.cover);}catch{return null;}};
 const results=await pool(jobs,5,async j=>askOutside(j.v,key,now,j.again?{label:false,deep:true,wide:wantsWide(cfg,wideOn,j.v)}:{label:!j.v.label,deep:cfg.deep.enabled&&!j.v.deep,wide:wantsWide(cfg,wideOn,j.v)},{fetcher:options.fetcher,signal:options.signal,timeoutMs:options.timeoutMs,image:await imageFor(j.v),niche:niche.examples}));
 const writes:D1PreparedStatement[]=[];const tokens:(number|null)[]=[];const errors:string[]=[];let done=0;
 const outcomes=results.map((r,i)=>{const {v,again:isAgain}=jobs[i],id=isAgain?rid(v):v.id,hash=isAgain?rhash(v):hashOfAsk(v);
  if(r.ok){tokens.push(r.value.tokens);if(!isAgain)done++;else run.reasked!++;
   if(r.value.label)writes.push(db.prepare('INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET hash=excluded.hash,label=excluded.label,labeled_at=excluded.labeled_at').bind(v.id,r.value.label.hash,JSON.stringify(r.value.label),r.value.label.labeled_at));
   if(r.value.deep){writes.push(deepWrite(db,v.id,r.value.deep));run.deep_labeled!++;if(r.value.deep.image)run.with_image!++;}
   if(r.value.wide){writes.push(wideWrite(db,v.id,r.value.wide));run.wide_labeled=(run.wide_labeled??0)+1;if(!r.value.deep)run.wide_only=(run.wide_only??0)+1;}
   return {id,hash};}
  errors.push(errorText(r.error,key));const billed=billedTokens(r.error);if(billed!==undefined)tokens.push(billed);return {id,hash,error:r.error};});
 // One batch for every label: a failed batch loses this hour's labels, which are asked again next hour.
 if(writes.length)await db.batch(writes);
 run.labeled=done;run.failed=errors.length;
 const oldest=now.getTime()-(cfg.window_days+2)*86400000;
 if(updateBook(book,outcomes,now,id=>Date.parse(book[id]?.last_at??'')>=oldest))await writeFailures(db,'outside',book,now);
 run.given_up=given_up+outcomes.filter(o=>o.error!==undefined&&!o.id.startsWith('niche:')&&book[o.id]?.next_at===null).length;
 return {...run,ran:true,...costTotal(tokens),remaining:stale.length-run.labeled-run.given_up,error:errors[0]??null};
}

/* ---------------------------------------------------------------- the hourly tick */

export const OUTSIDE_HEALTH_ID='decode-outside:health';
export type OutsideHealth={at:string;labels:OutsideLabelRun|null;
 /** The cover-picture pass (lib/jev-cover.ts) of this tick, or null when JEV_COVERS_ENABLED is not "1". Absent on rows written before earlier. */
 covers?:CoverRun|null;tiktok:TiktokRun|null;last_tiktok:TiktokRun|null;
 /** The Instagram keyword sweep (lib/decode-finder.ts): this tick's outcome and the last one that was not just "not due". Absent on rows written before earlier. */
 finder?:FinderRun|null;last_finder?:FinderRun|null;
 /** The deep questions about competitor posts this tick, or null when the tick had no allowance, no key or no rows for them. */
 deep_posts?:DeepPostsRun|null};

/**
 * The cover pass: newest outside videos first, the ones the free checks leave out and the creators the owner called not his niche
 * skipped, so no cover is paid for that Decode would never show. Reads nothing and asks nothing while JEV_COVERS_ENABLED is not "1". Never throws.
 */
async function coverPass(db:D1Database,env:Env,now:Date,cfg:OutsideConfig,known:()=>Promise<KnownPosts>,o:{fetcher?:Fetcher;coverFetcher?:typeof fetch;signal?:AbortSignal}):Promise<CoverRun|null>{
 if(!coversSwitchedOn(env))return null;
 try{
  const videos=(await readOutside(db,{now,cfg,known})).filter(v=>!!v.thumbnail&&freeSkip(v)===null&&v.owner_niche?.verdict!=='out').map(v=>({id:v.id,thumbnail:v.thumbnail}));
  return await labelCovers(db,env,videos,{now,fetcher:o.coverFetcher,jevFetcher:o.fetcher,signal:o.signal});
 }catch(e){return {ran:false,enabled:true,cap:0,candidates:0,asked:0,labeled:0,skipped:0,failed:0,remaining:0,given_up:0,waiting:0,input_tokens:0,cost_usd:0,unknown_cost_calls:0,error:e instanceof Error?e.message.slice(0,200):'cover labelling failed'};}
}

/**
 * The cron's outside pass: labels first (fractions of a cent), then the TikTok search when it is due.
 * Never throws, so neither the Apify sync nor the post labels depend on it. Writes its health row only
 * when something happened, so a quiet hour costs no write.
 */
export async function decodeOutsideTick(db:D1Database,env:Env,now=new Date(),options:{jev?:JevHealth|null;watchlist?:()=>Promise<Set<string>>;fetcher?:Fetcher;signal?:AbortSignal;cfg?:OutsideConfig;
 /** The fetch the cover pictures are downloaded with; tests inject their own. */
 coverFetcher?:typeof fetch;
 /** The tick's shared post rows (lib/label-rows.ts). Without them the deep questions are not asked about competitor posts. */
 rows?:()=>Promise<LabelRow[]>}={}):Promise<OutsideHealth|null>{
 try{
  const cfg=options.cfg??outsideConfig;
  // One read of the collected posts per tick, shared by both steps, and only made when one needs it.
  let read:Promise<KnownPosts>|null=null;const known=()=>read??=readKnownPosts(db);
  // The outside labeller leaves the deep-post share unspent, so competitor posts get theirs this hour whatever waits outside.
  const deepHold=cfg.deep.enabled&&options.jev&&options.rows&&env.TYPESAFE_API_KEY?await deepPostsReserve(db,now,cfg,options.rows):0;
  const labels=await labelOutside(db,env,{now,cap:Math.max(0,outsideCap(cfg,options.jev??null)-deepHold),cfg,known,fetcher:options.fetcher,signal:options.signal}).catch((e):OutsideLabelRun=>({ran:false,cap:0,labeled:0,failed:0,remaining:0,input_tokens:0,cost_usd:0,error:e instanceof Error?e.message:'labelling failed'}));
  const tiktok=await runTiktokHashtags(db,env,{now,watchlist:options.watchlist,known,cfg,signal:options.signal}).catch(e=>({status:'failed',reason:e instanceof Error?e.message:'TikTok search failed',at:now.toISOString(),hashtags:cfg.tiktok_hashtags.hashtags,requested:0,returned:0,stored:0,refreshed:0,dropped:null,run_id:null,reserved_usd:0,usage_usd:null} as TiktokRun));
  // The Instagram keyword sweep: off unless DECODE_FINDER_ENABLED is "1", bought only by the deployed cron on its due hour.
  const finder=await runFinder(db,env,{now,watchlist:options.watchlist,known,signal:options.signal}).catch(e=>({status:'failed',reason:e instanceof Error?e.message:'Instagram keyword sweep failed',at:now.toISOString(),keywords:finderConfig.keywords,
   requested:0,returned:0,dropped:null,deduped:null,removed_creators:0,stored:0,refreshed:0,run_ids:[],reserved_usd:0,usage_usd:null,errors:[]} as FinderRun));
  // Competitor posts get the deep questions from what is left of the tick's shared Jev allowance: the post labeller's
  // calls and the outside calls above come off JEV_RUN_LIMIT first, so this never adds a call to a tick. No key, no
  // post-run health or no rows: nothing is asked and nothing is read.
  const used=(options.jev?.labeled_last_run??0)+(options.jev?.failed_last_run??0)+labels.labeled+labels.failed;
  const deepCap=cfg.deep.enabled&&options.jev&&options.rows&&env.TYPESAFE_API_KEY?Math.max(0,Math.min(cfg.deep.posts_cap_per_run,JEV_RUN_LIMIT-used)):0;
  const deepPosts=deepCap?await labelDeepPosts(db,env,{now,cap:deepCap,days:cfg.deep.post_window_days,rows:options.rows!,fetcher:options.fetcher,signal:options.signal}).catch((e):DeepPostsRun=>({ran:false,cap:deepCap,candidates:0,labeled:0,failed:0,remaining:0,given_up:0,waiting:0,input_tokens:0,cost_usd:0,unknown_cost_calls:0,error:e instanceof Error?e.message:'deep labelling failed'})):null;
  const deepQuiet=!deepPosts||(!deepPosts.labeled&&!deepPosts.failed&&!deepPosts.error);
  // Cover pictures (lib/jev-cover.ts): after every other step, so a slow picture fetch never delays a paid search; its own cap of 20 requests sits outside the tick's 40 text calls.
  const covers=await coverPass(db,env,now,cfg,known,{fetcher:options.fetcher,coverFetcher:options.coverFetcher,signal:options.signal});
  const coversQuiet=!covers||(!covers.labeled&&!covers.skipped&&!covers.failed&&!covers.error);
  if(!labels.labeled&&!labels.failed&&!labels.error&&tiktok.status==='not_due'&&finder.status==='not_due'&&deepQuiet&&coversQuiet)return null;
  if(labels.labeled||labels.failed)console.log(`[decode-outside] labelled ${labels.labeled}, failed ${labels.failed}, remaining ${labels.remaining}, given up ${labels.given_up??0}, ${costText(labels)}`);
  if(tiktok.status!=='not_due')console.log(`[decode-outside] tiktok ${tiktok.status}${tiktok.reason?': '+tiktok.reason:''}, stored ${tiktok.stored}`);
  const previous=await readOutsideHealth(db);
  if(finder.status!=='not_due')console.log(`[decode-outside] instagram keyword sweep ${finder.status}${finder.reason?': '+finder.reason:''}, stored ${finder.stored}, up to $${finder.reserved_usd.toFixed(3)} reserved`);
  if(deepPosts&&(deepPosts.labeled||deepPosts.failed))console.log(`[decode-outside] deep labels on competitor posts: ${deepPosts.labeled}, failed ${deepPosts.failed}, remaining ${deepPosts.remaining}, ${costText(deepPosts)}`);
  if(covers&&!coversQuiet)console.log(`[decode-outside] covers labelled ${covers.labeled}, skipped ${covers.skipped}, failed ${covers.failed}, remaining ${covers.remaining}, ${costText(covers)}`);
  const ranTiktok=tiktok.status!=='not_due'&&tiktok.status!=='skipped';
  const ranFinder=finder.status!=='not_due'&&finder.status!=='skipped';
  const health:OutsideHealth={at:now.toISOString(),labels,tiktok,last_tiktok:ranTiktok?tiktok:previous?.last_tiktok??null,finder,last_finder:ranFinder?finder:previous?.last_finder??null,deep_posts:deepPosts,covers};
  await db.prepare("INSERT INTO daily_jobs (id,status,started_at,finished_at,detail) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,finished_at=excluded.finished_at,detail=excluded.detail").bind(OUTSIDE_HEALTH_ID,labels.error||tiktok.status==='failed'||finder.status==='failed'?'failed':'succeeded',now.toISOString(),new Date().toISOString(),JSON.stringify(health)).run();
  return health;
 }catch(e){console.error('[decode-outside] '+(e instanceof Error?e.message:'failed'));return null;}
}

export async function readOutsideHealth(db:D1Database):Promise<OutsideHealth|null>{
 const row=await db.prepare('SELECT detail FROM daily_jobs WHERE id=?').bind(OUTSIDE_HEALTH_ID).first<{detail:string|null}>().catch(()=>null);
 return parse(row?.detail) as OutsideHealth|null;
}

/* ---------------------------------------------------------------- the Sweep button */

/**
 * Your Sweep button on the Decode page: one keyword sweep after the owner confirmed the quoted price (the route checks
 * the quote), then one bounded label pass so the new reels are screened without waiting for the hourly job, then the
 * health row. Under the finder's lock: a second press while one runs throws FinderBusyError before anything is bought.
 * With the deploy switch off the sweep is a skip with a plain reason and costs nothing.
 */
export async function sweepFinderNow(db:D1Database,env:Env,now=new Date(),options:{watchlist?:()=>Promise<Set<string>>;signal?:AbortSignal;fetcher?:Fetcher;cfg?:OutsideConfig;runActor?:FinderRunner;finderCfg?:typeof finderConfig;cover?:(url:string)=>Promise<JevImage|null>}={}):Promise<{finder:FinderRun;labels:OutsideLabelRun|null}>{
 const token=await takeFinderLock(db,now);
 if(!token)throw new FinderBusyError();
 try{
  const cfg=options.cfg??outsideConfig;
  let read:Promise<KnownPosts>|null=null;const known=()=>read??=readKnownPosts(db);
  const finder=await runFinder(db,env,{now,owner:true,watchlist:options.watchlist,known,signal:options.signal,runActor:options.runActor,cfg:options.finderCfg});
  // Only after a sweep that stored or refreshed something: a refusal or a skip asks Jev nothing.
  const labels=finder.stored||finder.refreshed?await labelOutside(db,env,{now,cap:cfg.jev_cap_per_run,cfg,known,fetcher:options.fetcher,signal:options.signal,cover:options.cover}).catch((e):OutsideLabelRun=>({ran:false,cap:0,labeled:0,failed:0,remaining:0,input_tokens:0,cost_usd:0,error:e instanceof Error?e.message:'labelling failed'})):null;
  try{
   const previous=await readOutsideHealth(db);
   const health:OutsideHealth={at:now.toISOString(),labels:labels??previous?.labels??null,tiktok:previous?.tiktok??null,last_tiktok:previous?.last_tiktok??null,finder,last_finder:finder.status==='skipped'?previous?.last_finder??null:finder,deep_posts:previous?.deep_posts??null};
   await db.prepare("INSERT INTO daily_jobs (id,status,started_at,finished_at,detail) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,finished_at=excluded.finished_at,detail=excluded.detail").bind(OUTSIDE_HEALTH_ID,finder.status==='failed'?'failed':'succeeded',now.toISOString(),new Date().toISOString(),JSON.stringify(health)).run();
  }catch(e){console.error('[decode-outside] sweep health not recorded: '+(e instanceof Error?e.message:'unknown error'));}
  return {finder,labels};
 }finally{await releaseFinderLock(db,token);}
}

/**
 * Current deep labels for competitor posts published in the last `post_window_days`, by post id, for the Decode page.
 * One projected read of that window's posts (not the whole table) and one of the deep rows; a label about older text
 * is left out.
 */
export async function readPostDeep(db:D1Database,now=new Date(),cfg:OutsideConfig=outsideConfig,niche?:NicheState):Promise<Record<string,DeepView>>{
 if(!cfg.deep.enabled)return {};
 const n=niche??await readNiche(db);
 const since=new Date(now.getTime()-(cfg.deep.post_window_days+1)*86400000).toISOString();
 const [posts,labels]=await Promise.all([db.prepare(LABEL_ROWS_SQL+' WHERE published_at>=?').bind(since).all<Record<string,unknown>>(),readDeepLabels(db)]);
 const out:Record<string,DeepView>={};
 for(const raw of posts.results){const r=toLabelRow(raw);if(r.own)continue;const l=currentDeep(labels.get(r.id),postDeepState(r));if(l)out[r.id]=deepView(l,{cut:n.cut,owner:ownerOf(n.book,{id:r.id,platform:r.platform,creator:r.creator})});}
 return out;
}
