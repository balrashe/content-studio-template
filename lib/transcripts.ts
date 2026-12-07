/**
 * Competitor transcripts.
 *
 * Two Apify actors, both verified live against real competitor outliers 
 * (samples in work/apify/):
 *   Instagram  apple_yang/instagram-transcripts-scraper       input {bulkUrls:[url]}
 *                                                             output {text, segments:[{start,end,text}]}
 *   TikTok     scrape-creators/best-tiktok-transcripts-scraper input {videos:[url]}
 *                                                             output {transcript: WEBVTT}
 * A local Whisper pipeline was explored and rejected: at roughly half a cent per video it
 * buys nothing.
 *
 * Unlike the sync, which only ever reads a finished run, this module STARTS actors (through
 * runActorForRows in lib/apify.ts), so every call spends Apify credit. That is why the candidate
 * list is narrow (see reviewForTranscription) and hard capped at TRANSCRIPT_LIMIT. The parsing
 * of actor rows is lib/transcript-parse.ts and the selection rules lib/transcript-rules.ts; this
 * module keeps the paid calls, the claims and ledgers, and the writes, and re-exports the rest.
 */
import {CHARGE_MARGIN,chargeFor,runActorForRows,type ActorRun} from './apify.ts';
import {claimCounter,claimJob} from './daily-jobs.ts';
import type {Post,TranscriptSegment,TranscriptSource} from './model';
import {compute} from './model.ts';
import {readListPosts} from './posts-read.ts';
import {dayKey} from './performance.ts';
import {themeFit} from './theme-fit.ts';
import {jevFit} from './jev.ts';
import {reservePaidRun,runMaxUsd} from './apify-budget.ts';
import {keysOfRow,keysOfUrl,readTranscript,rowError,type Candidate,type TranscribablePlatform,type TranscriptRow,type TranscriptSkip} from './transcript-parse.ts';
import {TRANSCRIPT_LIMIT,applyTranscript,isTranscribable,nextChunk,reviewBacklog,reviewForTranscription,reviewRecentForTranscription,transcriptCap,type BeatDeriver,type SponsorCheck} from './transcript-rules.ts';
// The parsing and the selection rules live in their own modules; every name stays importable from here.
export * from './transcript-parse.ts';
export * from './transcript-rules.ts';

export type {TranscriptSegment,TranscriptSource};
export type TranscribeFailure={id:string;reason:string};
export type {ActorRun};
export type TranscribeResult={ran:boolean;attempted:number;transcribed:number;deferred:number;skipped:TranscriptSkip[];failures:TranscribeFailure[];actorRuns?:{platform:TranscribablePlatform;id:string;dataset:string}[];error:string|null};
/**
 * One owner-initiated transcription of one named post.
 *
 * `ran` means a script was produced, so it always tracks `transcribed`. `reason` is a plain
 * sentence the dashboard shows verbatim when nothing was produced. A refusal is not an error:
 * `error` stays null unless the call itself broke, because "we will not pay to transcribe an ad"
 * is an answer, not a fault.
 */
export type TranscribeOneResult={ran:boolean;transcribed:number;post:Post|null;reason:string|null;error:string|null};

/**
 * Videos the owner may buy per studio time day outside the nightly batch, single clicks and backlog
 * runs together, metered in one ledger row so there is exactly one number to reason about.
 *
 * Lowered from 700 to 25  as part of the Apify spend guard (lib/apify-budget.ts): the
 * account is out of room for the rest of this billing cycle, and this ceiling is a second, cheaper
 * gate in front of the real one, not the real one. The real ceiling is the cycle budget in
 * lib/apify-budget.ts, which every actor start now clears first regardless of this number.
 *
 * A loop cannot actually spend it repeatedly, because a post that already has a transcript is
 * never a candidate again, so a second run finds nothing to buy. The ceiling exists for the case
 * idempotence does not cover: a jammed button or a retry storm against posts that keep failing.
 */
export const ON_DEMAND_DAILY_LIMIT=25;

/**
 * Measured Apify cost per transcribed video, per platform, from real run usage .
 *
 * These are not list prices; they are what the account was actually billed, compute included.
 * They exist so a run's charge ceiling can be sized to the work it is about to do. Treat them as
 * an estimate that drifts: they are used only to set a ceiling with a safety margin, never to
 * report a spend. The truth about a spend is Apify's own usage figure for the run.
 */
export const COST_PER_VIDEO_USD:Record<TranscribablePlatform,number>={Instagram:0.007,TikTok:0.002};
/** The floor keeps a one-video run identical to what it has always requested. */
export const DEFAULT_MAX_CHARGE_USD=0.05;

/**
 * The charge ceiling for one actor run of `count` videos.
 *
 * A fixed $0.05 was the original ceiling, and it is why the nightly batch stopped working: at the
 * measured $0.00625 an Instagram video, thirteen candidates need $0.081, so the run aborted partway
 * at $0.048 with most of the batch unbought. Apify also refuses a request outright, HTTP 400
 * `max-items-must-be-greater-than-zero`, when the ceiling divides to fewer than one charged
 * result, so a ceiling that is too small fails loudly rather than quietly buying less.
 */
export const chargeCeiling=(platform:TranscribablePlatform,count:number):number=>chargeFor(COST_PER_VIDEO_USD[platform],count,DEFAULT_MAX_CHARGE_USD);
/** Actor ids in REST path form (`~` replaces `/`). */
export const actors:Record<TranscribablePlatform,string>={Instagram:'apple_yang~instagram-transcripts-scraper',TikTok:'scrape-creators~best-tiktok-transcripts-scraper'};
export const inputFor=(platform:TranscribablePlatform,urls:string[])=>platform==='Instagram'?{bulkUrls:urls}:{videos:urls};

/**
 * Start an actor and wait for its dataset.
 *
 * This is the only call in the app that spends Apify credit, so the caller must already have
 * applied the cap. run-sync-get-dataset-items keeps one HTTP request per platform per run.
 */
export async function runActor(actor:string,input:unknown,token:string,signal?:AbortSignal,onStarted?:(run:ActorRun)=>Promise<void>,tuning?:{maxChargeUsd?:number;items?:number;waits?:number;timeoutMs?:number}):Promise<unknown[]>{
 // Defaults reproduce the original call exactly, so the nightly batch is byte-for-byte unchanged.
 return (await runActorForRows(actor,input,token,{maxChargeUsd:tuning?.maxChargeUsd??DEFAULT_MAX_CHARGE_USD,items:tuning?.items??TRANSCRIPT_LIMIT,
  runTimeoutSecs:120,timeoutMs:tuning?.timeoutMs??200000,waits:tuning?.waits??3,signal,
  pending:'Transcript run is still pending; its saved run ID can be recovered without starting another actor',noDataset:'Transcript run returned no dataset'},onStarted)).rows;
}

/**
 * runActor, gated by lib/apify-budget.ts. Every paid start in this module goes through here first:
 * a refusal is `{ok:false,reason}`, never a throw, so a frozen account or an exhausted cycle budget
 * reads exactly like the other refusals this module already returns, not like a failed run to
 * retry. Nothing before this point touches fetch, so a refusal never reaches Apify.
 */
export async function guardedRunActor(db:D1Database,env:Record<string,string|undefined>,actor:string,input:unknown,token:string,signal?:AbortSignal,onStarted?:(run:ActorRun)=>Promise<void>,tuning?:{maxChargeUsd?:number;items?:number;waits?:number;timeoutMs?:number}):Promise<{ok:true;rows:unknown[]}|{ok:false;reason:string}>{
 const reservation=await reservePaidRun(db,env,{actor,maxChargeUsd:tuning?.maxChargeUsd??DEFAULT_MAX_CHARGE_USD});
 if(!reservation.ok)return {ok:false,reason:reservation.reason};
 return {ok:true,rows:await runActor(actor,input,token,signal,onStarted,tuning)};
}

/**
 * Transcribe up to `limit` eligible competitor posts and write the scripts back.
 *
 * One actor run per platform, capped, so a run's cost is bounded no matter how large the backlog
 * is: `limit` exists so a manual trigger can ask for a handful instead of a full batch. Anything
 * the actors could not return is reported per post rather than thrown, so one dead reel cannot
 * lose the other twenty-four scripts.
 */
export const CLAIMED_TODAY='Today\u2019s transcript budget is already claimed. Check the job status; retry tomorrow.';
/**
 * `claimedFirst` is for the hourly cron, which discards the report: it asks whether today's claim is already taken before
 * reading any post, so every tick after the day's run costs one indexed row instead of the library. The route leaves it
 * off, because its refusal reports what was deferred and skipped, which needs the selection. Either way the claim itself
 * is the same INSERT OR IGNORE below; this is only a read.
 */
export async function transcribeOutliers(db:D1Database,env:Record<string,string|undefined>,options:{limit?:number;signal?:AbortSignal;sponsored:SponsorCheck;beats:BeatDeriver;recentDays?:number;claimedFirst?:boolean}):Promise<TranscribeResult>{
 const token=env.APIFY_TOKEN;
 if(!token)return {ran:false,attempted:0,transcribed:0,deferred:0,skipped:[],failures:[],error:'Missing APIFY_TOKEN in the Worker environment. Add it to .dev.vars next to INGEST_TOKEN.'};
 if(options.claimedFirst&&await db.prepare('SELECT 1 FROM daily_jobs WHERE id=?').bind('transcripts:'+dayKey(new Date())).first())return {ran:false,attempted:0,transcribed:0,deferred:0,skipped:[],failures:[],error:CLAIMED_TODAY};

 // Recompute before selecting: which posts are outliers is a function of the whole library,
 // and a stale is_outlier would spend the budget on yesterday's answer. The list projection
 // keeps every field selection reads (the caption keys the topic screens and Jev's hash read,
 // the paid-partnership flags and hashtags sponsorSignal reads, transcript, labels, URL) and
 // drops the rest of `raw`, which nothing here reads; the payload written back is re-read whole.
 const posts=compute(await readListPosts(db));
 const byId=new Map(posts.map(p=>[p.id,p]));
 const review=options.recentDays?reviewRecentForTranscription(posts,options.recentDays,new Date(),options.sponsored):reviewForTranscription(posts,options.sponsored);
 const skipped=[...review.skipped];
 // Off-topic research is still a purchase. Refuse it with its reason rather than dropping it.
 const eligible=review.candidates.filter(c=>{
  const post=byId.get(c.id);
  // Theme fit screens research; your own posts are always on topic for their own library.
  if(post?.own)return true;
  // Jev reads the caption for free before a script is bought; the keyword screen covers posts it has not labelled yet.
  const fit=post?jevFit(post)??themeFit(post):{fits:true,reason:''};
  if(fit.fits)return true;
  skipped.push({id:c.id,platform:c.platform,reason:fit.reason});
  return false;
 });
 const candidates=eligible.slice(0,transcriptCap(options.limit));
 // Everything over the cap is not a failure, it is tomorrow's run.
 const deferred=eligible.length-candidates.length;
 if(!candidates.length)return {ran:true,attempted:0,transcribed:0,deferred,skipped,failures:[],error:null};

 // Never release a started claim: a timed-out HTTP request may still have charged credit.
 // One claim across cron/browser/machine calls bounds attempts to 25 per studio time day and
 // actor ceilings to $0.10/day. Failed attempts wait until tomorrow rather than looping.
 const job='transcripts:'+dayKey(new Date());
 if(!await claimJob(db,{id:job,status:'running',startedAt:new Date().toISOString()}))return {ran:false,attempted:0,transcribed:0,deferred:eligible.length,skipped,failures:[],error:CLAIMED_TODAY};
 const lookup=new Map<string,Candidate>();
 for(const c of candidates)for(const key of keysOfUrl(c.url))lookup.set(key,c);

 const failures:TranscribeFailure[]=[];
 const actorRuns:{platform:TranscribablePlatform;id:string;dataset:string}[]=[];
 const found=new Map<string,TranscriptRow>();
 for(const platform of ['Instagram','TikTok'] as TranscribablePlatform[]){
  const group=candidates.filter(c=>c.platform===platform);
  if(!group.length)continue;
  let guarded:{ok:true;rows:unknown[]}|{ok:false;reason:string};
  try{guarded=await guardedRunActor(db,env,actors[platform],inputFor(platform,group.map(c=>c.url)),token,options.signal,async run=>{
   actorRuns.push({platform,id:run.id,dataset:run.defaultDatasetId});
   await db.prepare('UPDATE daily_jobs SET detail=? WHERE id=?').bind(JSON.stringify({actorRuns,attempted:candidates.length}),job).run();
  });}
  catch(e){
   const reason=e instanceof Error?e.message:'Apify actor failed';
   for(const c of group)failures.push({id:c.id,reason});
   continue;
  }
  if(!guarded.ok){
   // A budget or freeze refusal is not a failed run: nothing was charged, nothing should be
   // retried, so it goes in `skipped` next to the sponsored/no-actor refusals, not `failures`.
   for(const c of group)skipped.push({id:c.id,platform,reason:guarded.reason});
   continue;
  }
  const rows=guarded.rows;
  for(const row of rows){
   const match=keysOfRow(platform,row).map(k=>lookup.get(k)).find(Boolean);
   if(!match)continue;
   const parsed=readTranscript(platform,row);
   if(parsed)found.set(match.id,parsed);
   else failures.push({id:match.id,reason:rowError(row)??'The actor returned no speech for this video'});
  }
  for(const c of group)if(!found.has(c.id)&&!failures.some(f=>f.id===c.id))failures.push({id:c.id,reason:`The ${platform} transcript actor returned no row for this URL`});
 }

 // Re-read after the network wait and compare-and-swap the exact current payload.
 const latest=await db.prepare('SELECT id,payload FROM posts WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify([...found.keys()])).all<{id:string;payload:string}>();
 const updates:unknown[][]=[];
 for(const [id,t] of found){
  const row=latest.results.find(r=>r.id===id);
  if(!row)continue;
  const next=applyTranscript(JSON.parse(row.payload),t,options.beats);
  updates.push([id,next.hook,next.hook_source,next.transcript,next.transcript_source,JSON.stringify(next),row.payload]);
 }
 const saved=await db.prepare(`UPDATE posts SET hook=json_extract(r.value,'$[1]'),hook_source=json_extract(r.value,'$[2]'),transcript=json_extract(r.value,'$[3]'),transcript_source=json_extract(r.value,'$[4]'),payload=json_extract(r.value,'$[5]') FROM json_each(?) r WHERE posts.id=json_extract(r.value,'$[0]') AND posts.payload=json_extract(r.value,'$[6]')`).bind(JSON.stringify(updates)).run();
 const result={ran:true,attempted:candidates.length,transcribed:saved.meta.changes,deferred,skipped,failures,actorRuns,error:saved.meta.changes<found.size?'A concurrent review changed a post; its transcript was not overwritten.':null};
 await db.prepare('UPDATE daily_jobs SET status=?,finished_at=?,detail=? WHERE id=?').bind(failures.length||result.error?'partial':'succeeded',new Date().toISOString(),JSON.stringify(result),job).run();
 return result;
}

/** The ledger row that meters owner-initiated transcriptions, one per studio time day. */
export const onDemandJob=(now=new Date())=>'transcripts:on-demand:'+dayKey(now);

/**
 * Take up to `want` units of today's budget and report how many were actually won.
 *
 * A counter rather than transcribeOutliers' boolean claim, because the point of these paths is
 * that the owner may use them repeatedly. The increment is one statement, so two callers racing
 * each other cannot both read the same count and both spend: the conflicting insert only applies
 * while the stored count leaves room for the whole request, and `changes` reports who won.
 *
 * All-or-nothing per attempt, so a chunk is never half funded. When a race narrows what is left,
 * the caller is told the smaller number and can shrink its chunk to match rather than fail.
 *
 * Nothing ever gives a unit back. A request that timed out may still have charged Apify credit, so
 * a refund here would be a licence to retry a failing actor all day.
 */
export async function claimUnits(db:D1Database,limit:number,want:number,now=new Date()):Promise<number>{
 return claimCounter(db,onDemandJob(now),limit,want,now);
}

/** Close today's on-demand ledger row, keeping the spend count and the last run id for cost recovery. */
export async function closeOnDemand(db:D1Database,status:string,detail:Record<string,unknown>,now=new Date()){
 await db.prepare("UPDATE daily_jobs SET status=?,finished_at=?,detail=json_patch(detail,?) WHERE id=?").bind(status,now.toISOString(),JSON.stringify(detail),onDemandJob(now)).run();
}

const refused=(reason:string,post:Post|null=null):TranscribeOneResult=>({ran:false,transcribed:0,post,reason,error:null});

/**
 * Transcribe one named post because the owner asked for it, outlier or not.
 *
 * The nightly batch buys evidence: it ranks the whole library and spends a flat budget on the
 * strongest candidates, which is why reviewForTranscription refuses everything else. That ranking
 * is the wrong answer to "I am looking at this post and I want its script". 477 of the 514
 * competitor posts are not outliers and never will be, so under the batch rule alone they could
 * never be selected at any price. An explicit click is better evidence of worth than a computed
 * ratio, so this path skips the outlier bar, the view floor and the topic filter entirely.
 *
 * What it does not skip is the money. A paid partnership is still refused, because the reach of an
 * ad was bought and we do not pay to transcribe advertising. A post with no URL or on a platform
 * with no wired-up actor is refused with the reason rather than failing silently. A script already
 * paid for is returned rather than bought twice. And every purchase is metered against
 * ON_DEMAND_DAILY_LIMIT, so this route cannot be looped to drain the Apify budget.
 *
 * `sponsored` and `beats` are required for the same reasons transcribeOutliers requires them: a
 * defaulted sponsor check reads only the verdict stored on the row, which older rows do not carry,
 * and a transcript written without beats leaves the post out of the remake queue.
 */
export async function transcribeOne(db:D1Database,env:Record<string,string|undefined>,id:string,options:{signal?:AbortSignal;sponsored:SponsorCheck;beats:BeatDeriver;phase?:(name:string)=>void}):Promise<TranscribeOneResult>{
 // Names the step in flight so the route can say where an unexpected throw happened. It is a label
 // and nothing else: no branch below depends on it.
 const at=(name:string)=>options.phase?.(name);
 const token=env.APIFY_TOKEN;
 if(!token)return {ran:false,transcribed:0,post:null,reason:null,error:'Missing APIFY_TOKEN in the Worker environment. Add it to .dev.vars next to INGEST_TOKEN.'};

 at('read-post');
 const stored=await db.prepare('SELECT payload FROM posts WHERE id=?').bind(id).first<{payload:string}>();
 if(!stored)return refused('No post is stored under that id.');
 const post=JSON.parse(stored.payload) as Post;

 // Example rows are synthetic: their URLs point at nothing, so an actor run on one is money for
 // a guaranteed empty answer.
 if(post.example)return refused('This is a synthetic example row, not a collected post.');
 // Checked before the existing-transcript shortcut so the rule reads as unconditional: no call on
 // this route ever hands an advertisement to an actor.
 const paid=options.sponsored(post);
 // No post is returned with this refusal: the sentence is the whole answer, and the dashboard
 // already holds the row it was clicked from.
 if(paid)return refused(`This post is a paid partnership, so we do not pay to transcribe an ad. ${paid}`);
 if(post.transcript)return refused('This post already has a transcript, so nothing was spent.',post);
 if(!post.url)return refused('No source URL recorded for this post, so there is nothing to send to a transcript actor.');
 // isTranscribable() is the single place a new platform gets wired up. Until YouTube has an actor,
 // say so plainly rather than starting a run that cannot work.
 if(!isTranscribable(post.platform))return refused(`No transcript actor is wired up for ${post.platform} yet, so this post cannot be transcribed.`);

 const platform=post.platform;
 const url=post.url;
 // Checked before the on-demand ledger is touched, so a frozen account or an exhausted cycle
 // budget leaves that ledger untouched too, exactly like every other refusal above it: the click
 // spent nothing, so nothing here should look spent either.
 at('reserve-budget');
 const reservation=await reservePaidRun(db,env,{actor:actors[platform],maxChargeUsd:DEFAULT_MAX_CHARGE_USD});
 if(!reservation.ok)return refused(reservation.reason);
 // Deliberately not overridable per call. transcriptCap lets the batch be narrowed because a
 // narrower batch is still one decision; here a per-call limit would only ever be the caller's
 // own honour system, since the next call could pass a larger one and the day's count is shared.
 at('claim-unit');
 if(!await claimUnits(db,ON_DEMAND_DAILY_LIMIT,1))return refused(`Today's on-demand transcript budget is spent (${ON_DEMAND_DAILY_LIMIT} posts). The nightly run can still pick this up, or try again tomorrow.`);

 let rows:unknown[];
 at('actor');
 try{
  // One URL went in, so five rows is already generous; the default dataset read asks for a full batch.
  rows=await runActor(actors[platform],inputFor(platform,[url]),token,options.signal,async run=>{
   // Retain the run id before waiting on it: a timed-out request may still have been charged, and
   // the paid dataset is recoverable from the id without starting a second actor.
   await closeOnDemand(db,'running',{last_run:run.id,last_post:id});
  },{items:5});
 }catch(e){
  const message=e instanceof Error?e.message:'The transcript actor failed';
  await closeOnDemand(db,'partial',{last_error:message});
  return {ran:false,transcribed:0,post:null,reason:null,error:message};
 }

 // Only one URL was ever sent, so a lone row can only belong to it. Key matching still runs first,
 // because the actors echo a rewritten URL often enough that the keys are the reliable signal.
 const keys=new Set(keysOfUrl(url));
 const row=rows.find(r=>keysOfRow(platform,r).some(k=>keys.has(k)))??(rows.length===1?rows[0]:undefined);
 if(row===undefined){
  await closeOnDemand(db,'partial',{last_error:'no row'});
  return refused(`The ${platform} transcript actor returned no row for this video.`);
 }
 const parsed=readTranscript(platform,row);
 if(!parsed){
  const reason=rowError(row)??'The transcript actor returned no speech for this video.';
  await closeOnDemand(db,'partial',{last_error:reason});
  return refused(reason);
 }

 // Re-read after the network wait and compare-and-swap the exact payload, so a review saved while
 // the actor was running is never overwritten by a row read before it.
 at('save');
 const current=await db.prepare('SELECT payload FROM posts WHERE id=?').bind(id).first<{payload:string}>();
 if(!current)return refused('That post was removed while its transcript was being fetched.');
 const next=applyTranscript(JSON.parse(current.payload) as Post,parsed,options.beats);
 // The swap and the ledger close travel as one batch: changes() reads the swap just before it, so
 // the ledger still says 'partial' when a concurrent review won, and it saves a D1 round trip.
 const [saved]=await db.batch([
  db.prepare('UPDATE posts SET hook=?,hook_source=?,transcript=?,transcript_source=?,payload=? WHERE id=? AND payload=?')
   .bind(next.hook,next.hook_source,next.transcript,next.transcript_source,JSON.stringify(next),id,current.payload),
  db.prepare("UPDATE daily_jobs SET status=CASE WHEN changes()>0 THEN 'succeeded' ELSE 'partial' END,finished_at=?,detail=json_patch(detail,CASE WHEN changes()>0 THEN ? ELSE ? END) WHERE id=?")
   .bind(new Date().toISOString(),JSON.stringify({last_post:id}),JSON.stringify({last_error:'concurrent review'}),onDemandJob()),
 ]);
 if(!saved.meta.changes)return refused('A concurrent review changed this post, so its transcript was not overwritten. Try again.');
 return {ran:true,transcribed:1,post:next,reason:null,error:null};
}

/** How many videos one backlog actor run asks for. Bounded so one bad chunk loses little. */
export const BACKLOG_CHUNK=25;
/** The most a single backlog invocation will buy, so one call cannot become the whole month. */
export const BACKLOG_MAX_PER_CALL=ON_DEMAND_DAILY_LIMIT;
export type BacklogResult={ran:boolean;attempted:number;transcribed:number;remaining:number;skipped:TranscriptSkip[];failures:TranscribeFailure[];actorRuns:{platform:TranscribablePlatform;id:string;dataset:string}[];reason:string|null;error:string|null};

/**
 * Write one chunk's transcripts back, compare-and-swapping each post's exact payload.
 *
 * Re-reads after the network wait so a review saved while the actor was running is never
 * overwritten by a row read before it started.
 */
async function saveTranscripts(db:D1Database,found:Map<string,TranscriptRow>,beats:BeatDeriver):Promise<number>{
 if(!found.size)return 0;
 const latest=await db.prepare('SELECT id,payload FROM posts WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify([...found.keys()])).all<{id:string;payload:string}>();
 const updates:unknown[][]=[];
 for(const [id,t] of found){
  const row=latest.results.find(r=>r.id===id);
  if(!row)continue;
  const next=applyTranscript(JSON.parse(row.payload) as Post,t,beats);
  updates.push([id,next.hook,next.hook_source,next.transcript,next.transcript_source,JSON.stringify(next),row.payload]);
 }
 if(!updates.length)return 0;
 const saved=await db.prepare(`UPDATE posts SET hook=json_extract(r.value,'$[1]'),hook_source=json_extract(r.value,'$[2]'),transcript=json_extract(r.value,'$[3]'),transcript_source=json_extract(r.value,'$[4]'),payload=json_extract(r.value,'$[5]') FROM json_each(?) r WHERE posts.id=json_extract(r.value,'$[0]') AND posts.payload=json_extract(r.value,'$[6]')`).bind(JSON.stringify(updates)).run();
 return saved.meta.changes;
}

/**
 * Buy scripts for the whole backlog, oldest first, in chunks, resumably.
 *
 * The owner asked for full coverage rather than a curated sample: the scripts go to a person who
 * reads them to work out what made a video land, so a video that flopped is evidence too. This is
 * the third mode of POST /api/transcribe and it shares everything that matters with the other two.
 * The refusal rules, the hook and beat derivation, the compare-and-swap write and the daily ledger
 * are the same code; only the selection is wider.
 *
 * Resumable, chunked and idempotent, in that order of importance:
 *
 * - Each chunk is written back to the database as soon as it returns, so a timeout, a crash or an
 *   aborted request keeps every script already paid for. Nothing is held until the end.
 * - Each chunk claims its own units from the day's ledger before it spends, so the ceiling holds
 *   across chunks, across concurrent calls and across separate invocations.
 * - Selection is "has no transcript", so a second run picks up exactly what is still missing and
 *   never re-spends on a post that already has one. Running this twice is safe by construction,
 *   which is the property that actually protects the budget; the ceiling is the backstop.
 *
 * `limit` bounds one invocation. `remaining` in the result says how much backlog is left, so a
 * caller can see at a glance whether another pass is needed.
 */
export async function transcribeBacklog(db:D1Database,env:Record<string,string|undefined>,options:{limit?:number;chunk?:number;signal?:AbortSignal;sponsored:SponsorCheck;beats:BeatDeriver}):Promise<BacklogResult> {
 const empty={ran:false,attempted:0,transcribed:0,remaining:0,skipped:[],failures:[],actorRuns:[],reason:null};
 const token=env.APIFY_TOKEN;
 if(!token)return {...empty,error:'Missing APIFY_TOKEN in the Worker environment. Add it to .dev.vars next to INGEST_TOKEN.'};

 // compute() is deliberately not called: nothing here depends on outlier status or baselines, and
 // recomputing the whole library to ignore the answer would only slow the run down. The list
 // projection carries everything reviewBacklog and the sponsor check read, as in transcribeOutliers.
 const review=reviewBacklog(await readListPosts(db),options.sponsored);
 const wanted=Math.max(0,Math.min(Math.floor(options.limit??BACKLOG_MAX_PER_CALL),BACKLOG_MAX_PER_CALL));
 const size=Math.max(1,Math.min(Math.floor(options.chunk??BACKLOG_CHUNK),BACKLOG_CHUNK*2));
 let queue=review.candidates.slice();
 if(!queue.length)return {...empty,ran:true,skipped:review.skipped,error:null,reason:'Every transcribable post already has a script.'};

 const skipped=[...review.skipped];
 const failures:TranscribeFailure[]=[];
 const actorRuns:{platform:TranscribablePlatform;id:string;dataset:string}[]=[];
 let attempted=0,transcribed=0,reason:string|null=null,error:string|null=null;

 while(queue.length&&attempted<wanted){
  const next=nextChunk(queue,Math.min(size,wanted-attempted));
  if(!next.length)break;
  // Sized to fit lib/apify-budget.ts's per-run ceiling. A 25-video Instagram chunk needs $0.35,
  // which the $0.25 ceiling refuses, so an unshrunk chunk would be refused every run forever.
  const chunk=next.slice(0,Math.max(1,Math.floor(runMaxUsd(env)/(COST_PER_VIDEO_USD[next[0].platform]*CHARGE_MARGIN))));
  // Claim before spending. A narrowed grant means the day's ceiling is nearly gone; take what was
  // won rather than failing, and stop once nothing is left.
  const granted=await claimUnits(db,ON_DEMAND_DAILY_LIMIT,chunk.length);
  if(!granted){reason=`Today's transcript budget is spent (${ON_DEMAND_DAILY_LIMIT} videos). ${queue.length} posts are still missing a script; run this again tomorrow.`;break;}
  const group=chunk.slice(0,granted);
  const platform=group[0].platform;
  attempted+=group.length;
  queue=queue.filter(c=>!group.some(g=>g.id===c.id));

  let guarded:{ok:true;rows:unknown[]}|{ok:false;reason:string};
  try{
   guarded=await guardedRunActor(db,env,actors[platform],inputFor(platform,group.map(c=>c.url)),token,options.signal,async run=>{
    actorRuns.push({platform,id:run.id,dataset:run.defaultDatasetId});
    await closeOnDemand(db,'running',{last_run:run.id,backlog_runs:actorRuns.length});
   },{maxChargeUsd:chargeCeiling(platform,group.length),items:group.length,waits:6,timeoutMs:540000});
  }catch(e){
   // One dead chunk must not lose the rest of the backlog. Record it and walk on; the posts stay
   // untranscribed, so the next run picks them up again.
   const message=e instanceof Error?e.message:'The transcript actor failed';
   for(const c of group)failures.push({id:c.id,reason:message});
   continue;
  }
  if(!guarded.ok){
   // A budget or freeze refusal will refuse every remaining chunk the same way this run, so it is
   // reported like the day-ceiling refusal above (a reason, not a failure to retry) and the pass
   // stops rather than spending the rest of this call re-asking the same question. The posts stay
   // untranscribed, so the next run picks them up again, same as a dead chunk.
   for(const c of group)skipped.push({id:c.id,platform,reason:guarded.reason});
   reason=guarded.reason;
   break;
  }
  const rows=guarded.rows;

  const lookup=new Map<string,Candidate>();
  for(const c of group)for(const key of keysOfUrl(c.url))lookup.set(key,c);
  const found=new Map<string,TranscriptRow>();
  for(const row of rows){
   const match=keysOfRow(platform,row).map(k=>lookup.get(k)).find(Boolean);
   if(!match)continue;
   const parsed=readTranscript(platform,row);
   if(parsed)found.set(match.id,parsed);
   else failures.push({id:match.id,reason:rowError(row)??'The actor returned no speech for this video'});
  }
  for(const c of group)if(!found.has(c.id)&&!failures.some(f=>f.id===c.id))failures.push({id:c.id,reason:`The ${platform} transcript actor returned no row for this URL`});
  // Written per chunk, not at the end: everything already paid for survives whatever happens next.
  const saved=await saveTranscripts(db,found,options.beats);
  transcribed+=saved;
  if(saved<found.size)error='A concurrent review changed a post; its transcript was not overwritten.';
 }

 const result:BacklogResult={ran:true,attempted,transcribed,remaining:queue.length,skipped,failures,actorRuns,reason,error};
 await closeOnDemand(db,failures.length||error?'partial':'succeeded',{backlog:{attempted,transcribed,remaining:queue.length,failures:failures.length}});
 return result;
}
