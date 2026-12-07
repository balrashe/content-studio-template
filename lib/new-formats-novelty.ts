/**
 * The format radar answers two questions the owner asked of its list: "what did you leave out, and why?" and
 * "how is this a new format?". Both are built from stored facts only: nothing here calls a model or buys anything, and a
 * number that is not stored is null, never zero.
 *
 * THREE format vocabularies exist in this app and they do not match:
 *   1. the radar's own key, hook | structure | delivery (lib/new-formats-rank.ts), which only radar reels carry;
 *   2. the watchlist's Jev labels `jev.structure` (list, ranking, single) and `jev.visual`, which only watchlist posts carry;
 *   3. the watchlist's 11 named formulas `jev.creative` (lib/creative-formats.ts), also watchlist only.
 * A radar reel can therefore be compared with the watchlist only where the two sets of words describe the same thing, and
 * `buildOf` is that bridge, kept to the three pairs whose own definitions say so. The radar's hook, and delivery, have no
 * counterpart on the watchlist; saying "new" about them would be a guess.
 */
import {MIN_CONFIDENCE} from './jev.ts';
import {day} from './format.ts';
import {productionLabel} from './production-formats.ts';
import {creativeLabel} from './creative-formats.ts';
import {multipleWords,words,type GateAnswers,type GateVerdict,type LeftOutReason,type ReelCheck,type Structure,type SweepVideo} from './new-formats-rank.ts';
import type {FormatsJev} from './new-formats-store.ts';

/* ---------------------------------------------------------------- why a video was left out */

/** Who decided: Jev (with the probability it stored) or Claude (a description gives no probability). */
export type LeftOutWhy={reason:LeftOutReason;by:'jev'|'claude';/** What the labeller said, as a clause that follows "sure". */says:string;/** The stored probability of that answer, 0 to 1; null when the deciding labeller gives none. */confidence:number|null;/** The cut the answer had to reach to count. */cut:number};

/** Each is a clause that follows "sure", so a row reads "Jev is 81% sure it is a brand, company or shop page". */
const SAYS:Record<LeftOutReason,string>={owner_niche:'you said this is not your niche',skit:'it is an acted scene or comedy skit',ai_generated:'it is AI-generated, or an AI art or avatar showcase',not_english:'it is not written in English for English speakers',
 not_creator:'it is a brand, news or meme page',not_talking:'nobody talks to the viewer',voiceover:'it is a voice over footage with nobody on camera',excluded_format:'it is made in a format on your do-not-want list'};
const KIND_SAYS:Record<string,string>={brand:'it is a brand, company or shop page',news:'it is a news outlet or media publisher',aggregator:'it is a meme, repost or aggregator page'};

/**
 * The exact stored reason a video was left out: which question, who answered, how sure. Jev decides every reason on a
 * row it alone has read; once Claude has described the video its talking, skit, AI and layout answers win (claudeAnswers),
 * while English and who posts it stay Jev's. Null for a video that was not left out.
 */
export function leftOutWhy(gate:GateVerdict,answers:GateAnswers|null,jev:FormatsJev|null):LeftOutWhy|null{
 if(gate.verdict!=='left_out'||!gate.reason||!answers)return null;
 // Your own list: Jev's production answer with its probability, in your words.
 if(gate.reason==='excluded_format'){const p=answers.production;return {reason:'excluded_format',by:'jev',says:`it is made as ${productionLabel(p?.format)}, a format on your do-not-want list`,confidence:p&&Number.isFinite(p.confidence)?p.confidence:null,cut:MIN_CONFIDENCE};}
 const r=gate.reason,jevOnly=r==='not_english'||r==='not_creator';
 const claude=!jevOnly&&!answers.rough;
 const pick=r==='skit'?jev?.skit:r==='ai_generated'?jev?.ai_generated:r==='not_english'?jev?.english:r==='not_creator'?jev?.account_kind:r==='not_talking'?jev?.talking:jev?.delivery;
 const says=r==='not_creator'?KIND_SAYS[answers.account_kind]??SAYS[r]:SAYS[r];
 return {reason:r,by:claude?'claude':'jev',says,confidence:claude||!pick||!Number.isFinite(pick.confidence)?null:pick.confidence,cut:MIN_CONFIDENCE};
}

/* ---------------------------------------------------------------- the watchlist side */

/** What the radar can compare with: the watchlist's `jev.structure` words. */
export type Build='list'|'ranking'|'single';
export const BUILD_WORDS:Record<Build,string>={list:'a list',ranking:'a ranking or comparison',single:'one idea, story or tip'};
/**
 * The bridge between vocabulary 1 and 2, only where the definitions read the same: the radar's list is the watchlist's list
 * ("several separate items one after another"), its comparison is the watchlist's ranking ("ranks or compares options"), and
 * one tip, a story or a news item are the watchlist's single ("one idea, story, opinion, news item, tip or demo"). A tutorial,
 * a reaction, a scene and "other" fit no pair, so they stay unbridged: null.
 */
export const buildOf=(s:Structure):Build|null=>s==='list'?'list':s==='comparison'?'ranking':s==='single_tip'||s==='story'||s==='news'?'single':null;

/** Fewer labelled watchlist videos than this and "none of them" proves nothing. */
export const MIN_LABELLED=20;
/** A build on at least this share of the labelled watchlist videos is common there. */
export const COMMON_SHARE=0.1;
/** Weeks of earlier radar history needed before "before" means anything: the earlier stretch must have been watched for this long. */
export const MIN_BEFORE_DAYS=7;
export const WATCHLIST_DAYS=30;

/** `posts`: every competitor video of the window. `labelled`: those Jev gave a confident list, ranking or single answer. Null in a field is not zero: see `readWatchlistBuilds`. */
export type WatchlistBuilds={window_days:number;posts:number;labelled:number;builds:Record<Build,number>;
 /** The same videos by Decode's named formula (`jev.creative`): how many have a confident one ("none" counts, it is an answer) and how many use each. The radar reels carry the same labels, so this is a like-for-like comparison. */
 creatives:{labelled:number;counts:Record<string,number>}};

/** Pure: count the competitor rows of a window. A row is [own, example, jev.structure, jev.structure_confidence]. */
export function tallyWatchlist(rows:unknown[][],days=WATCHLIST_DAYS):WatchlistBuilds{
 const w:WatchlistBuilds={window_days:days,posts:0,labelled:0,builds:{list:0,ranking:0,single:0},creatives:{labelled:0,counts:{}}};
 for(const [own,example,structure,confidence,creative,creativeConfidence] of rows){
  if(own||example)continue;
  w.posts++;
  if(typeof creative==='string'&&creative&&typeof creativeConfidence==='number'&&creativeConfidence>=MIN_CONFIDENCE){w.creatives.labelled++;w.creatives.counts[creative]=(w.creatives.counts[creative]??0)+1;}
  if((structure==='list'||structure==='ranking'||structure==='single')&&typeof confidence==='number'&&confidence>=MIN_CONFIDENCE){w.labelled++;w.builds[structure]++;}
 }
 return w;
}
/** Your watchlist videos of the last `days` days and what Jev said their structure is. D1 only, free; null when the read fails. */
export async function readWatchlistBuilds(db:D1Database,now:Date,days=WATCHLIST_DAYS):Promise<WatchlistBuilds|null>{
 try{
  const since=new Date(now.getTime()-days*86400000).toISOString();
  const {results}=await db.prepare("SELECT json_extract(payload,'$.own','$.example','$.jev.structure','$.jev.structure_confidence','$.jev.creative','$.jev.creative_confidence') v FROM posts WHERE published_at>=? AND published_at<=?").bind(since,now.toISOString()).all<{v:string}>();
  return tallyWatchlist(results.map(r=>JSON.parse(r.v) as unknown[]),days);
 }catch{return null;}
}

/* ---------------------------------------------------------------- the radar side */

/** What the radar's own pool says about one format key: distinct accounts in the last 7 days, and in the stretch before it. */
export type PoolVideo={id:string;channel_id:string;published_at:string;format_key:string|null;consistently_viral:boolean};
export function accountsOnFormat(pool:PoolVideo[],key:string,now:Date,keepDays=WATCHLIST_DAYS):{this_week:number;before:number}{
 const t=now.getTime(),week=t-7*86400000,start=t-keepDays*86400000,a=new Set<string>(),b=new Set<string>();
 for(const p of pool){
  if(p.format_key!==key||p.consistently_viral)continue;
  const at=Date.parse(p.published_at);if(!Number.isFinite(at))continue;
  if(at>week&&at<=t)a.add(p.channel_id);else if(at>=start&&at<=week)b.add(p.channel_id);
 }
 return {this_week:a.size,before:b.size};
}
/** Days of the "before" stretch (the 23 days ending a week ago) the radar was watching for; 0 when it began after that. */
export function beforeSpanDays(watchingSince:string|null,now:Date,keepDays=WATCHLIST_DAYS):number{
 const since=watchingSince?Date.parse(watchingSince):NaN;if(!Number.isFinite(since))return 0;
 const t=now.getTime(),from=Math.max(since,t-keepDays*86400000),to=t-7*86400000;
 return Math.max(0,(to-from)/86400000);
}

/* ---------------------------------------------------------------- how is this a new format? */

export type NoveltyTag='new_to_watchlist'|'rare_on_watchlist'|'rising'|'known_format'|'already_common'|'cannot_show';
export type Novelty={tag:NoveltyTag;/** The plain tag the row prints. */label:string;/** The facts behind it, one short line. */why:string;
 /** True only when the stored facts show it is new or rising; every other tag says it could not be shown. */
 shown_new:boolean};
export type NoveltyContext={watch:WatchlistBuilds|null;pool:PoolVideo[];now:Date;/** The earliest stored sighting of any radar video. */watching_since:string|null;min_channels:number};

const plural=(n:number,one:string,many=one+'s')=>`${n} ${n===1?one:many}`;
const informative=(a:Pick<GateAnswers,'hook_type'|'structure'>)=>a.hook_type!=='other'&&a.structure!=='other';

/** The reel against its own account's usual, in the same words the row's right side uses. */
function viewsFact(c:ReelCheck):string{
 if(c.state==='checked')return `${multipleWords(c.multiple)} their usual${c.thin?` (thin baseline, from ${plural(c.prior_n,'reel')})`:''}`;
 if(c.state==='no_history')return 'too few settled reels to measure their usual';
 return "their account's usual is not measured yet";
}

/** Decode's formula label on a radar reel (`radar:` rows, lib/decode-outside.ts). `none` is an answer: it matches none of the named formulas. */
export type Formula={id:string;label:string;confidence:number};

/**
 * The honest answer to "how is this a new format?" for one confirmed reel, from three stored facts: how far above its own
 * account's usual it is, whether the watchlist already makes this kind of video, and how many different accounts made the
 * same radar format this week against the stretch before. The watchlist is compared in Decode's own vocabulary when the reel
 * has one of Decode's named formulas (a like-for-like test: both sides were labelled by the same question), else through the
 * three-word structure bridge `buildOf`. A tag claims "new" or "rising" only when those facts show it; a big talking video in a
 * format the watchlist already has is "a big video in a known format".
 */
export function noveltyOf(v:{answers:GateAnswers;check:ReelCheck;format_key:string|null;formula?:Formula|null},c:NoveltyContext):Novelty{
 const a=v.answers,build=buildOf(a.structure),w=c.watch;
 const views=viewsFact(v.check),parts=[`${views[0].toUpperCase()}${views.slice(1)}.`];
 // The watchlist fact: a named formula when the reel has one, else how it is built.
 const f=v.formula&&v.formula.id!=='none'&&v.formula.confidence>=MIN_CONFIDENCE?v.formula:null;
 let same:number|null=null,total=0,watchSentence:string;
 if(!w)watchSentence='Your watchlist could not be read, so nothing is compared with it.';
 else if(f){
  total=w.creatives.labelled;
  if(total<MIN_LABELLED)watchSentence=`Only ${total} of your ${plural(w.posts,'watchlist video')} from the last ${w.window_days} days have a formula label, too few to tell what is new there.`;
  else{same=w.creatives.counts[f.id]??0;watchSentence=`${same} of the ${total} labelled watchlist videos from the last ${w.window_days} days (of ${w.posts}) use the formula "${creativeLabel(f.id)}".`;}
 }else if(!build)watchSentence=a.structure==='other'?'It matches none of your watchlist\'s named formulas and the labeller could not name how it is built, so it cannot be compared with your watchlist.':`It matches none of your watchlist's named formulas, and a ${words(a.structure)} has no matching structure label there, so it cannot be compared with your watchlist.`;
 else{
  total=w.labelled;
  if(total<MIN_LABELLED)watchSentence=`Only ${total} of your ${plural(w.posts,'watchlist video')} from the last ${w.window_days} days have a structure label, too few to tell what is new there.`;
  else{same=w.builds[build];watchSentence=`It matches none of your watchlist's named formulas, so it is compared by how it is built: ${same} of the ${total} labelled watchlist videos from the last ${w.window_days} days (of ${w.posts}) ${same===1?'is':'are'} ${BUILD_WORDS[build]}.`;}
 }
 parts.push(watchSentence);
 const enough=same!==null,share=enough&&total>0?same!/total:null;
 // The radar fact: the same radar format on different accounts, this week against before.
 let rising=false,radarSentence:string;
 const span=beforeSpanDays(c.watching_since,c.now);
 if(v.format_key&&informative(a)){
  const n=accountsOnFormat(c.pool,v.format_key,c.now);
  if(span>=MIN_BEFORE_DAYS){rising=n.this_week>=c.min_channels&&n.this_week>n.before;radarSentence=`The same radar format: ${plural(n.this_week,'account')} this week, ${n.before} in the stretch before.`;}
  else radarSentence=`The same radar format: ${plural(n.this_week,'account')} this week, and no earlier week to compare because the radar first saw reels on ${c.watching_since?day(c.watching_since):'an unknown day'}.`;
  if(rising)return {tag:'rising',label:`Rising: ${plural(n.this_week,'account')} this week, ${n.before} before`,why:parts.concat(radarSentence).join(' '),shown_new:true};
 }else radarSentence='The radar could not name its hook and structure, so no other account is matched to it.';
 parts.push(radarSentence);
 const why=parts.join(' ');
 if(enough&&same===0)return {tag:'new_to_watchlist',label:'New to your watchlist',why,shown_new:true};
 if(enough&&share!==null&&share<COMMON_SHARE)return {tag:'rare_on_watchlist',label:`Rare on your watchlist: ${same} of ${total}`,why,shown_new:false};
 if(enough)return v.check.state==='checked'?{tag:'known_format',label:'A big video in a known format',why,shown_new:false}:{tag:'already_common',label:'Already common, not new',why,shown_new:false};
 return {tag:'cannot_show',label:'Cannot show it is new',why,shown_new:false};
}

/** The novelty of every confirmed reel in one pass. `videos` are the stored videos with their answers; only kept ones are judged. */
export function noveltyForAll<T extends {id:string;channel_id:string;published_at:string;format_key:string|null;answers:GateAnswers|null;gate:GateVerdict;check:ReelCheck;account:SweepVideo['account'];formula?:Formula|null}>(
 videos:T[],watch:WatchlistBuilds|null,now:Date,min_channels:number,watching_since:string|null):Map<string,Novelty>{
 const kept=videos.filter(v=>v.gate.verdict==='kept'&&v.answers);
 const pool:PoolVideo[]=kept.map(v=>({id:v.id,channel_id:v.channel_id,published_at:v.published_at,format_key:v.format_key,consistently_viral:v.account?.consistently_viral===true}));
 return new Map(kept.map(v=>[v.id,noveltyOf({answers:v.answers!,check:v.check,format_key:v.format_key,formula:v.formula},{watch,pool,now,watching_since,min_channels})]));
}
