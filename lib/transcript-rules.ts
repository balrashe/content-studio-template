/**
 * Which posts a transcript run may buy, in what order and how many, and how a bought script is applied to its post. Pure:
 * the paid calls and the ledgers stay in lib/transcripts.ts, which re-exports every name here, so the selection rules can
 * be read and tested apart from the money.
 */
import type {Post,TranscriptSegment} from './model';
import {hookFromSegments,type Candidate,type TranscribablePlatform,type TranscriptRow,type TranscriptSkip} from './transcript-parse.ts';

/** New transcripts per run. One daily run therefore costs about eleven cents, whatever the backlog. */
export const TRANSCRIPT_LIMIT=25;

/**
 * The absolute view bar a post with no baseline must clear before it is worth paying for.
 * This is floorConfig.own_outlier_absolute, written out rather than imported: tests load this
 * module directly under node's type stripper, which cannot follow an extensionless relative
 * import, so lib/model.ts stays a types-only dependency here. tests/transcripts.test.mjs asserts
 * the two numbers are still equal, so "exceptional with nothing to compare against" cannot
 * quietly become two different thresholds.
 */
export const NO_BASELINE_MIN_VIEWS=50000;
/** Only these two platforms have a verified transcript actor. YouTube is not wired up yet. */
export const isTranscribable=(platform:string):platform is TranscribablePlatform=>platform==='Instagram'||platform==='TikTok';

/** Why a post is a paid partnership, or null when it is not. Backed by lib/sponsored.ts. */
export type SponsorCheck=(post:Post)=>string|null;

/**
 * Turns a script's cues into ordered verbatim beats. Backed by lib/beats.ts, and injected for the
 * same reason SponsorCheck is: this module is loaded directly by node --experimental-strip-types in
 * tests, so a relative runtime import here would fail to resolve and take the suite down with it.
 * transcribeOutliers demands one, because a transcript bought without beats leaves the post out of
 * the remake queue and the money buys nothing.
 */
export type BeatDeriver=(segments:readonly TranscriptSegment[])=>string[];

/**
 * The fallback sponsorship check: the verdict lib/ingest.ts recorded on the row.
 *
 * lib/sponsored.ts holds the actual detection and is deliberately not imported here (see
 * NO_BASELINE_MIN_VIEWS), so a caller that can reach it passes it in. Rows collected before the
 * stored field existed carry only the raw source record, which is exactly why transcribeOutliers
 * demands a real check rather than defaulting to this one.
 */
export const storedSponsorship:SponsorCheck=post=>{
 const p=post as Post&{sponsored?:unknown;sponsored_reason?:unknown};
 if(p.sponsored!==true)return null;
 return typeof p.sponsored_reason==='string'&&p.sponsored_reason.trim()?p.sponsored_reason.trim():'Recorded as a paid partnership.';
};

/**
 * Split the library into what a run may transcribe and what it deliberately refuses.
 *
 * Two kinds of post earn a script. A confirmed outlier, as before. And a competitor post whose
 * is_outlier is null only because the account has no baseline yet: a creator needs
 * floorConfig.competitor_baseline_posts prior posts before a median means anything, so their
 * single biggest video arrives unproven and the outlier-only rule skipped exactly the ones worth
 * studying, an eleven-million-view TikTok among them. Raw views are the fallback signal precisely
 * when the computed ratio is unavailable. is_outlier===false is left out on purpose: there a
 * baseline exists and the evidence says no.
 *
 * Confirmed outliers rank ahead of unproven ones, so a small cap always spends the budget on the
 * strongest evidence first. Refusals are returned rather than dropped: a sponsored post's reach
 * was bought and a YouTube post has no actor wired up, and the caller has to be able to say so
 * instead of appearing to lose them.
 *
 * Idea-only creators (example_creator_one) stay in — their scripts are research. The remake queue already
 * refuses to offer them as script copy, in lib/model.ts and app/api/queue.
 */
export function reviewForTranscription(posts:Post[],sponsored:SponsorCheck=storedSponsorship):{candidates:Candidate[];skipped:TranscriptSkip[]}{
 const skipped:TranscriptSkip[]=[];
 const proven:Post[]=[];const unproven:Post[]=[];
 for(const p of posts){
  // Our own posts are not research, examples are synthetic, and a script already paid for is never bought twice.
  if(p.own||p.example||p.transcript)continue;
  const confirmed=p.is_outlier===true;
  if(!confirmed&&!(p.is_outlier===null&&(p.views??0)>=NO_BASELINE_MIN_VIEWS))continue;
  const paid=sponsored(p);
  if(paid){skipped.push({id:p.id,platform:p.platform,reason:paid});continue;}
  if(!p.url){skipped.push({id:p.id,platform:p.platform,reason:'No source URL to send to a transcript actor.'});continue;}
  if(!isTranscribable(p.platform)){skipped.push({id:p.id,platform:p.platform,reason:`No transcript actor is wired up for ${p.platform}.`});continue;}
  (confirmed?proven:unproven).push(p);
 }
 proven.sort((a,b)=>(b.views_vs_floor??0)-(a.views_vs_floor??0)||(b.views??0)-(a.views??0));
 unproven.sort((a,b)=>(b.views??0)-(a.views??0));
 return {candidates:[...proven,...unproven].map(p=>({id:p.id,url:p.url as string,platform:p.platform as TranscribablePlatform})),skipped};
}

/**
 * The daily rule: every post the 7-day scrape brought in that still has
 * no script, own posts included, on the two platforms with a transcript actor. The outlier rule
 * above only ever reached competitor breakouts; this one keeps the week's library complete so hook
 * and pattern analysis read spoken openings instead of captions. Highest views first, so a capped
 * day still buys the strongest evidence, and the same refusals apply: a paid partnership, a post
 * with no URL, a platform with no actor.
 */
export function reviewRecentForTranscription(posts:Post[],days:number,now:Date=new Date(),sponsored:SponsorCheck=storedSponsorship):{candidates:Candidate[];skipped:TranscriptSkip[]}{
 const skipped:TranscriptSkip[]=[];
 const since=now.getTime()-days*86400000;
 const picked:Post[]=[];
 for(const p of posts){
  if(p.example||p.transcript)continue;
  const at=Date.parse(p.published_at);
  if(!Number.isFinite(at)||at<since)continue;
  if(!isTranscribable(p.platform))continue;
  const paid=sponsored(p);
  if(paid){skipped.push({id:p.id,platform:p.platform,reason:paid});continue;}
  if(!p.url){skipped.push({id:p.id,platform:p.platform,reason:'No source URL to send to a transcript actor.'});continue;}
  picked.push(p);
 }
 picked.sort((a,b)=>(b.views??0)-(a.views??0));
 return {candidates:picked.map(p=>({id:p.id,url:p.url as string,platform:p.platform as TranscribablePlatform})),skipped};
}

/** Every post a run is allowed to transcribe, strongest evidence first. */
export const eligibleForTranscription=(posts:Post[],sponsored?:SponsorCheck):Candidate[]=>reviewForTranscription(posts,sponsored).candidates;

/** One run's cap. A caller may only narrow it, never raise it past the flat daily spend. */
export const transcriptCap=(limit?:number)=>typeof limit==='number'&&Number.isFinite(limit)?Math.max(0,Math.min(Math.floor(limit),TRANSCRIPT_LIMIT)):TRANSCRIPT_LIMIT;

/** The eligible list capped for one run. The cap is what keeps the daily Apify spend flat. */
export function selectForTranscription(posts:Post[],limit=TRANSCRIPT_LIMIT,sponsored?:SponsorCheck):Candidate[]{
 return eligibleForTranscription(posts,sponsored).slice(0,transcriptCap(limit));
}

/**
 * Attach a transcript to a post. The first spoken cue becomes the hook verbatim and the hook
 * source records where it came from, so a spoken hook visibly outranks the caption guess.
 * A human review always wins: the script is stored, the reviewed hook is left alone.
 */
export function applyTranscript(post:Post,t:TranscriptRow,deriveBeats?:BeatDeriver):Post{
 const hook=hookFromSegments(t.segments);
 const takeHook=!post.human_reviewed&&!!hook;
 // A script bought here is written straight to the row and never passes through lib/ingest.ts,
 // so beats must be derived on this path too. Without them `eligible` in the dashboard keeps the
 // post out of the remake queue, which is the one thing the purchase was meant to unlock.
 // An authored list still outranks a derived one, exactly as it does on the import path.
 const authored=(post.human_reviewed||post.beats_source==='manual')&&post.beats?.length?post.beats:[];
 const derived=deriveBeats?deriveBeats(t.segments):[];
 return {...post,
  transcript:t.text,
  transcript_source:t.source,
  transcript_segments:t.segments,
  beats:authored.length?authored:derived.length?derived:post.beats,
  beats_source:authored.length?'manual':derived.length?'transcript':post.beats_source,
  hook:takeHook?hook:post.hook,
  hook_source:takeHook?'transcript':post.hook_source};
}

/**
 * Everything still missing a script, oldest first.
 *
 * reviewForTranscription answers a different question: given a flat nightly budget, which posts are
 * the strongest evidence to spend it on. That ranking is why most of the library was unreachable.
 * This function answers your question instead — which posts do we not yet have the words
 * for — and the answer ignores outlier status, view counts and the topic filter entirely. Coverage
 * is the point: the scripts go to a person who reads them to work out what made a video land, and
 * a video that did not land is evidence too.
 *
 * Our own posts are included here and excluded there, deliberately. The nightly run buys competitor
 * research; this run builds the full history the owner asked for, their own videos included.
 *
 * What still stands: an ad is never bought, a post with no URL or no wired-up actor is refused with
 * its reason rather than dropped, and a post that already has a script is not a candidate at all,
 * which is what makes a repeated run idempotent instead of expensive.
 */
export function reviewBacklog(posts:Post[],sponsored:SponsorCheck=storedSponsorship):{candidates:Candidate[];skipped:TranscriptSkip[]}{
 const skipped:TranscriptSkip[]=[];
 const ready:Post[]=[];
 for(const p of posts){
  // Example rows are synthetic and a script already paid for is never bought twice. Neither is
  // worth reporting as a refusal: nothing was asked for and nothing is missing.
  if(p.example||p.transcript)continue;
  const paid=sponsored(p);
  if(paid){skipped.push({id:p.id,platform:p.platform,reason:paid});continue;}
  if(!p.url){skipped.push({id:p.id,platform:p.platform,reason:'No source URL recorded for this post.'});continue;}
  if(!isTranscribable(p.platform)){skipped.push({id:p.id,platform:p.platform,reason:`No transcript actor is wired up for ${p.platform}.`});continue;}
  ready.push(p);
 }
 // Oldest first, so a run that stops early leaves the recent weeks rather than the whole history.
 ready.sort((a,b)=>Date.parse(a.published_at)-Date.parse(b.published_at)||a.id.localeCompare(b.id));
 return {candidates:ready.map(p=>({id:p.id,url:p.url as string,platform:p.platform as TranscribablePlatform})),skipped};
}

/** Everything still missing a script, oldest first, without the refusal detail. */
export const backlogForTranscription=(posts:Post[],sponsored?:SponsorCheck):Candidate[]=>reviewBacklog(posts,sponsored).candidates;

/**
 * The next chunk to buy: the oldest remaining candidate, plus the next oldest that share its
 * platform, because one actor run can only ever address one platform.
 *
 * Anchoring on the globally oldest post keeps the run walking forward through history rather than
 * draining one platform before it starts the other.
 */
export function nextChunk(queue:Candidate[],size:number):Candidate[]{
 if(!queue.length||size<1)return [];
 const platform=queue[0].platform;
 return queue.filter(c=>c.platform===platform).slice(0,size);
}
