/**
 * Outside posts: the shared read, dedupe and storage helpers for `discovered_posts`.
 *
 * `discovered_posts` holds videos from accounts nobody listed. Decode's outside videos
 * (lib/decode-outside.ts) write it through a bounded Apify TikTok hashtag search, and Hot now
 * (app/api/hot/route.ts) reads it. The old general viral-discovery run that also wrote it was
 * removed; these are the helpers the live features still share.
 *
 * Actor shape, measured  (samples in tests/fixtures/outside-tiktok-samples.json):
 *   TikTok   clockworks/free-tiktok-scraper    input {hashtags|searchQueries, resultsPerPage}
 *                                              output {id, text, webVideoUrl, createTimeISO, playCount,
 *                                                      diggCount, commentCount, collectCount, shareCount,
 *                                                      authorMeta:{name,nickName,id,fans}, videoMeta:{duration},
 *                                                      hashtags:[{name}], isAd, isSponsored}
 *                                              MEASURED $0.0020 per result (3 results billed $0.0060)
 * Every charged add-on of that actor is left off by the caller. Rows already in the table may carry
 * `Instagram` as their platform from the removed run, so that platform stays in the types.
 */
import {chargeFor,runActorForRows,type ActorRun} from './apify.ts';
import {dayKey} from './performance.ts';
import {slim} from './normalize.ts';
import {sponsorSignal} from './sponsored.ts';
import {themeFromPost} from './themes.ts';

export type DiscoveryPlatform='Instagram'|'TikTok';
/** `finder`: the Decode finder's Instagram keyword sweep (lib/decode-finder.ts). Hot now leaves those rows out: nothing has screened them when they arrive. */
export type SearchKind='hashtag'|'keyword'|'finder';
export type SearchTerm={term:string;kind:SearchKind;theme:string|null};
export const actors:Record<DiscoveryPlatform,string>={Instagram:'apify~instagram-hashtag-scraper',TikTok:'clockworks~free-tiktok-scraper'};

/**
 * Measured Apify cost per returned result, per platform, from the probe runs  on
 * this account's STARTER/BRONZE tier. Not list prices: what the account was actually billed.
 *
 * They exist to SIZE a ceiling, never to report a spend. The truth about a spend is Apify's own
 * usage figure for the run, which the caller reads back from the run.
 */
export const COST_PER_RESULT_USD:Record<DiscoveryPlatform,number>={Instagram:0.0023,TikTok:0.002};

/** Apify refuses a ceiling that divides to less than one charged result, so never go under this. */
export const MIN_CHARGE_USD=0.01;

/**
 * The charge ceiling for one actor run of `items` results.
 *
 * The measured price times the item count times a safety margin. lib/transcripts.ts learned this
 * the expensive way: a fixed ceiling that was correct for one video aborted the nightly batch
 * partway through and left most of it unbought.
 */
export const chargeCeiling=(platform:DiscoveryPlatform,items:number):number=>chargeFor(COST_PER_RESULT_USD[platform],items,MIN_CHARGE_USD);

/** Said on every stored row. A discovered post is permanently baseline-less, and that never changes. */
export const NO_BASELINE_REASON='No account baseline: this creator is not on the watchlist, so this post is measured on absolute views rather than as a multiple.';

const numeric=(v:unknown):number|null=>{const n=typeof v==='number'?v:typeof v==='string'&&v.trim()!==''?Number(v):NaN;return Number.isFinite(n)&&n>=0?Math.round(n):null;};
const positive=(v:unknown):number|null=>{const n=typeof v==='number'?v:typeof v==='string'&&v.trim()!==''?Number(v):NaN;return Number.isFinite(n)&&n>=0?n:null;};
const asRecord=(v:unknown):Record<string,unknown>|null=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:null;
const text=(v:unknown):string|null=>typeof v==='string'&&v.trim()?v.trim():null;

/**
 * Days since the epoch in studio time. The rotation offset, so it advances exactly once per local
 * day whatever daylight saving is doing, the same reason lib/automation.ts gates on the studio time
 * hour instead of trusting the cron's own clock.
 */
export const dayIndexOf=(now:Date|string=new Date()):number=>Math.floor(Date.parse(dayKey(now)+'T12:00:00Z')/86400000);

export type DiscoveredPost={
 id:string;platform:DiscoveryPlatform;handle:string;author_name:string|null;author_id:string|null;author_followers:number|null;
 url:string;published_at:string;observed_at:string;
 views:number|null;likes:number|null;comments:number|null;saves:number|null;shares:number|null;
 duration:number|null;caption:string|null;hashtags:string[];theme:string|null;theme_id:string|null;
 sponsored:boolean;sponsored_reason:string|null;
 search_term:string;search_kind:SearchKind;actor:string;run_id:string|null;
 missing_reason:string|null;raw:unknown;
};
export type RowRead={ok:true;post:DiscoveredPost}|{ok:false;reason:string};

/**
 * TikTok's own paid flags.
 *
 * lib/sponsored.ts knows the four Instagram-shaped flags and the disclosure hashtags, and it is
 * shared with the ingest path, so the TikTok pair is checked here rather than by widening a file
 * every other lane depends on. Same rule either way: a sponsored post is measured, never judged.
 */
const TIKTOK_PAID_FLAGS=['isAd','isSponsored'] as const;

function sponsorship(raw:Record<string,unknown>):{sponsored:boolean;reason:string|null}{
 const signal=sponsorSignal(raw);
 if(signal.sponsored)return signal;
 for(const flag of TIKTOK_PAID_FLAGS)if(raw[flag]===true)return {sponsored:true,reason:`Platform flagged this as promoted content (${flag}).`};
 return {sponsored:false,reason:null};
}

/**
 * Assemble the reason string.
 *
 * A missing metric is recorded as null with a reason, never as zero, and never as an absence.
 * A discovered post always carries at least NO_BASELINE_REASON, so no row in this table can be
 * mistaken for one that has a baseline behind it.
 */
function reasons(metrics:Record<string,number|null>,extra:string[]=[]):string{
 const missing=Object.entries(metrics).filter(([,v])=>v===null).map(([k])=>`${k} unavailable in source`);
 return [NO_BASELINE_REASON,...extra,...missing].join('; ');
}

/** Hashtags in the two shapes the actors emit: bare strings on Instagram, `{name}` on TikTok. */
const tagsOf=(value:unknown):string[]=>Array.isArray(value)
 ? [...new Set(value.map(t=>typeof t==='string'?t:asRecord(t)?.name).filter((t):t is string=>typeof t==='string').map(t=>t.replace(/^#/,'').trim().toLowerCase()).filter(Boolean))]
 : [];

function common(raw:Record<string,unknown>,term:SearchTerm,platform:DiscoveryPlatform,observedAt:string,runId:string|null){
 const hashtags=tagsOf(raw.hashtags);
 const theme=themeFromPost(raw,{tags:hashtags});
 const paid=sponsorship(raw);
 return {platform,observed_at:observedAt,hashtags,theme:theme.label,theme_id:theme.id,sponsored:paid.sponsored,sponsored_reason:paid.reason,search_term:term.term,search_kind:term.kind,actor:actors[platform],run_id:runId,raw:slim(raw)};
}

/** One TikTok hashtag/search result. Verified against a real run's output . */
export function readTikTokRow(row:unknown,term:SearchTerm,observedAt:string,runId:string|null=null):RowRead{
 const raw=asRecord(row);
 if(!raw)return {ok:false,reason:'Row was not an object'};
 const author=asRecord(raw.authorMeta);
 const id=text(raw.id);
 const url=text(raw.webVideoUrl);
 const handle=text(author?.name);
 const published=text(raw.createTimeISO);
 if(!id||!url||!handle||!published)return {ok:false,reason:'Missing id, URL, author handle or publish timestamp'};
 const when=new Date(published);
 if(!Number.isFinite(when.getTime()))return {ok:false,reason:'Publish timestamp did not parse'};
 const metrics={views:numeric(raw.playCount),likes:numeric(raw.diggCount),comments:numeric(raw.commentCount),saves:numeric(raw.collectCount),shares:numeric(raw.shareCount)};
 return {ok:true,post:{
  id:'tiktok:'+id,handle:handle.toLowerCase(),author_name:text(author?.nickName),author_id:text(author?.id),author_followers:numeric(author?.fans),
  url,published_at:when.toISOString(),...metrics,
  duration:positive(asRecord(raw.videoMeta)?.duration),caption:text(raw.text),
  missing_reason:reasons(metrics),
  ...common(raw,term,'TikTok',observedAt,runId)}};
}

/**
 * Which of a run's terms actually found this row, read from the row itself.
 *
 * A run searches several terms at once, so without this every post in it would be filed under the
 * whole list and "which search found this winner" — the one question the screen exists to answer —
 * would have no answer. All four shapes echo the term, each in its own way:
 *   Instagram hashtag  inputUrl  https://www.instagram.com/explore/tags/<term>
 *   Instagram keyword  inputUrl  https://www.instagram.com/explore/search/keyword/?q=<term>
 *   TikTok    hashtag  input, and searchHashtag.name
 *   TikTok    keyword  searchQuery
 */
export function termEchoOf(platform:DiscoveryPlatform,row:unknown):string|null{
 const raw=asRecord(row);
 if(!raw)return null;
 if(platform==='TikTok'){
  const direct=text(raw.input)??text(raw.searchQuery)??text(asRecord(raw.searchHashtag)?.name);
  return direct?direct.replace(/^#/,'').toLowerCase():null;
 }
 const url=text(raw.inputUrl);
 if(!url)return null;
 try{
  const parsed=new URL(url);
  const query=parsed.searchParams.get('q');
  if(query)return query.trim().toLowerCase();
  const segments=parsed.pathname.split('/').filter(Boolean);
  const tag=segments[segments.indexOf('tags')+1];
  return segments.includes('tags')&&tag?decodeURIComponent(tag).toLowerCase():null;
 }catch{return null;}
}

// ------------------------------------------------------------------ deduplication

/** `<platform>|<handle>` for every account this app already watches, in any of its three registers. */
export const watchKey=(platform:string,handle:string)=>`${platform}|${handle.replace(/^@/,'').toLowerCase()}`;

export type DedupeInput={
 rows:DiscoveredPost[];
 /** `posts.id` for everything already collected. Same `<platform>:<native id>` convention. */
 knownPostIds:Set<string>;
 /** `posts.url`, normalised. A second key, because two actors can disagree about an id. */
 knownPostUrls:Set<string>;
 /** Every watchlisted account, as watchKey strings. */
 watchlist:Set<string>;
 /** Rows already in discovered_posts from an earlier run. */
 knownDiscoveredIds:Set<string>;
};
export type DedupeCounts={already_collected:number;watchlisted:number;seen_before:number;duplicate_in_run:number};
export type DedupeResult={keep:DiscoveredPost[];refresh:DiscoveredPost[];dropped:DedupeCounts;total_dropped:number};

export const normaliseUrl=(url:string):string=>url.trim().toLowerCase().replace(/[?#].*$/,'').replace(/\/+$/,'');

/**
 * Four rejections, in the order that makes the count readable.
 *
 * A discovered post must never be a post we already have, never be from an account on the
 * watchlist, and never be stored twice. The first two are the important ones: a watchlisted
 * creator has a real per-account baseline, and letting their post in here as a baseline-less
 * "stranger" would show the same creator twice under two different sets of maths.
 *
 * A row already in `discovered_posts` is returned in `refresh` rather than dropped outright: its
 * metrics have moved since the last run and updating them is not the same as storing it twice.
 */
export function dedupe(input:DedupeInput):DedupeResult{
 const keep:DiscoveredPost[]=[];const refresh:DiscoveredPost[]=[];
 const dropped:DedupeCounts={already_collected:0,watchlisted:0,seen_before:0,duplicate_in_run:0};
 const inRun=new Set<string>();
 for(const row of input.rows){
  if(inRun.has(row.id)){dropped.duplicate_in_run++;continue;}
  inRun.add(row.id);
  if(input.watchlist.has(watchKey(row.platform,row.handle))){dropped.watchlisted++;continue;}
  if(input.knownPostIds.has(row.id)||input.knownPostUrls.has(normaliseUrl(row.url))){dropped.already_collected++;continue;}
  if(input.knownDiscoveredIds.has(row.id)){dropped.seen_before++;refresh.push(row);continue;}
  keep.push(row);
 }
 return {keep,refresh,dropped,total_dropped:dropped.already_collected+dropped.watchlisted+dropped.seen_before+dropped.duplicate_in_run};
}


// ------------------------------------------------------------------ storage

const COLUMNS='id,platform,handle,author_name,author_id,author_followers,url,published_at,first_seen_at,last_seen_at,observed_at,views,likes,comments,saves,shares,duration,caption,hashtags,theme,theme_id,sponsored,sponsored_reason,search_term,search_kind,actor,run_id,missing_reason,payload';

const values=(p:DiscoveredPost,firstSeen:string,lastSeen:string)=>[
 p.id,p.platform,p.handle,p.author_name,p.author_id,p.author_followers,p.url,p.published_at,firstSeen,lastSeen,p.observed_at,
 p.views,p.likes,p.comments,p.saves,p.shares,p.duration,p.caption,JSON.stringify(p.hashtags),p.theme,p.theme_id,
 p.sponsored?1:0,p.sponsored_reason,p.search_term,p.search_kind,p.actor,p.run_id,p.missing_reason,JSON.stringify(p.raw)];

/**
 * Insert the new rows and refresh the ones seen before.
 *
 * `ON CONFLICT DO UPDATE` on the metrics only. The first-seen timestamp, the term that found it
 * and the run that paid for it are the provenance of the discovery and are never rewritten.
 */
export async function storeDiscovered(db:D1Database,rows:DiscoveredPost[],now:string):Promise<number>{
 if(!rows.length)return 0;
 // One bound parameter per statement, not one per column. D1 caps a query at 100 bound
 // parameters and this table has 29 columns, so a plain multi-row VALUES list fails at four
 // rows with "too many SQL variables". A run's whole chunk goes in as one JSON array instead,
 // which is the same shape lib/transcripts.ts writes its updates with.
 // `WHERE true` is required: SQLite cannot parse an upsert on INSERT...SELECT without it.
 const select=COLUMNS.split(',').map((_,i)=>`json_extract(value,'$[${i}]')`).join(',');
 const statements=[];
 for(let i=0;i<rows.length;i+=25){
  statements.push(db.prepare(
   `INSERT INTO discovered_posts (${COLUMNS}) SELECT ${select} FROM json_each(?) WHERE true `+
   'ON CONFLICT(id) DO UPDATE SET last_seen_at=excluded.last_seen_at,observed_at=excluded.observed_at,'+
   'views=excluded.views,likes=excluded.likes,comments=excluded.comments,saves=excluded.saves,shares=excluded.shares,'+
   'sponsored=excluded.sponsored,sponsored_reason=excluded.sponsored_reason,missing_reason=excluded.missing_reason,payload=excluded.payload'
  ).bind(JSON.stringify(rows.slice(i,i+25).map(p=>values(p,now,now)))));
 }
 const results=await db.batch(statements);
 return results.reduce((n,r)=>n+(r.meta?.changes??0),0);
}

// ------------------------------------------------------------------ the actor call

export type {ActorRun};

/**
 * Start one search actor and read its dataset.
 *
 * `maxTotalChargeUsd` is the hard money stop and is sized from the measured per-result price, so
 * a group that somehow returns more rows than it asked for cannot spend more than the plan said.
 */
export async function runSearchActor(actor:string,input:unknown,token:string,tuning:{maxChargeUsd:number;items:number;signal?:AbortSignal;waits?:number;timeoutMs?:number},onStarted?:(run:ActorRun)=>Promise<void>):Promise<{rows:unknown[];run:ActorRun}>{
 return runActorForRows(actor,input,token,{maxChargeUsd:tuning.maxChargeUsd,items:Math.max(1,tuning.items),runTimeoutSecs:180,timeoutMs:tuning.timeoutMs??240000,waits:tuning.waits??3,signal:tuning.signal,
  pending:'Search run is still pending; its run ID is saved, so its results can be read without starting another actor',noDataset:'Search run returned no dataset'},onStarted);
}

/** Every account this app already watches: the reviewed roster, the config file, the registry. */
export function buildWatchlist(sources:{platform:string;handle:string}[]):Set<string>{
 return new Set(sources.map(s=>watchKey(s.platform,s.handle)));
}
