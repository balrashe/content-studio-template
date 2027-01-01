import {plainKeys} from './copy.ts';
import type {ContentPost} from './model';
import {CREATIVE_FORMATS,NO_FORMAT_LABEL,creativeLabel} from '../creative-formats.ts';
import {median} from '../metrics.ts';
import {STUDIO_TZ} from '../window.ts';
import {screenOf,type DeepView} from '../jev-deep.ts';
import type {Owner} from '../niche-feedback.ts';
import {TOPIC_LABELS,WIDE_TOPICS,type WideTopic,type WideView} from '../jev-wide.ts';

/**
 * The decode: every competitor video grouped by the formula it copies, ranked by median views.
 * Pure, and shaped on the few fields both the browser (ContentPost) and the Worker (Post) carry,
 * so the page and the weekly snapshot compute the same numbers.
 */
export type DecodeInput={creator:string;own:boolean;sponsored:boolean;views:number|null;multiple:number|null;creative?:string|null;creativeConfidence?:number|null;nicheFit?:number|null;publishedAt?:string};

/** Jev's confidence cut, the same as MIN_CONFIDENCE in lib/jev.ts. Below it a video's format is shown as uncertain and kept out of the ranking. */
export const MIN_CREATIVE_CONFIDENCE=0.6;
/** A weekly snapshot is only kept, and only compared, once Jev has labelled this share of competitor videos. */
export const MIN_LABEL_COVERAGE=0.9;
/** A format Jev is sure of, or null when it is unlabelled or under the confidence cut. A missing confidence (older callers) counts as sure. */
export const sureCreative=(p:Pick<DecodeInput,'creative'|'creativeConfidence'>)=>p.creative&&!(typeof p.creativeConfidence==='number'&&p.creativeConfidence<MIN_CREATIVE_CONFIDENCE)?p.creative:null;

/** Below this many videos a format is listed but not ranked; one breakout would carry it. */
export const MIN_VIDEOS=5;
/** A creator needs this many labelled videos before their niche share means anything. */
export const MIN_LABELLED=10;
export const KEEP_SHARE=0.6,DROP_SHARE=0.3;

export {median};

export type FormatRow={key:string;label:string;videos:number;creators:string[];median:number|null;ratio:number|null;lift:number|null;mine:number;mineMedian:number|null;
 /** Median of your videos in this format against your own usual. */
 mineLift:number|null;call:boolean};
export type Decode={watchlistMedian:number|null;ownMedian:number|null;videos:number;labelled:number;
 /** Competitor videos Jev labelled under MIN_CREATIVE_CONFIDENCE: counted here, never in a format row. */
 uncertain:number;creators:number;rows:FormatRow[];winner:FormatRow|null;common:FormatRow|null};

const measured=(p:DecodeInput)=>!p.sponsored&&p.views!==null;

export function decode(posts:DecodeInput[]):Decode{
 const theirs=posts.filter(p=>!p.own&&measured(p)),mine=posts.filter(p=>p.own&&measured(p));
 const M=median(theirs.map(p=>p.views));
 const keys=[...CREATIVE_FORMATS.map(f=>f.id as string),'none'];
 const rows=keys.map(key=>{
  const g=theirs.filter(p=>sureCreative(p)===key),m=mine.filter(p=>sureCreative(p)===key),med=median(g.map(p=>p.views));
  return {key,label:key==='none'?NO_FORMAT_LABEL:creativeLabel(key),videos:g.length,creators:[...new Set(g.map(p=>p.creator))],median:med,ratio:med!==null&&M?med/M:null,lift:median(g.map(p=>p.multiple)),mine:m.length,mineMedian:median(m.map(p=>p.views)),mineLift:median(m.map(p=>p.multiple)),call:g.length>=MIN_VIDEOS};
 }).filter(r=>r.videos||r.mine)
  // Ranked formats first by median views; the ones too small to call follow, largest first.
  .sort((a,b)=>Number(b.call)-Number(a.call)||(a.call?(b.median??0)-(a.median??0):b.videos-a.videos));
 const called=rows.filter(r=>r.call&&r.key!=='none');
 return {watchlistMedian:M,ownMedian:median(mine.map(p=>p.views)),videos:theirs.length,labelled:theirs.filter(p=>p.creative).length,uncertain:theirs.filter(p=>p.creative&&!sureCreative(p)).length,creators:new Set(theirs.map(p=>p.creator)).size,rows,winner:called[0]??null,common:[...called].sort((a,b)=>b.videos-a.videos)[0]??null};
}

export type Verdict='keep'|'watch'|'drop'|'unknown';
/** A creator who has posted nothing for this long is flagged: collecting them buys nothing new. */
export const SILENT_DAYS=45;
export type CreatorRow={creator:string;videos:number;labelled:number;inNiche:number;share:number|null;median:number|null;scrapeShare:number;verdict:Verdict;
 /** The newest published_at among their collected videos, or null when none has a date. */
 last:string|null;
 /** Whole days from `last` to `now`, or null when either is unknown. */
 silentDays:number|null};

/**
 * Who is worth scraping. Each creator costs Apify money per video collected, so a creator whose
 * videos are mostly outside your niche is research the owner pays for and rarely uses.
 * This only advises; removing a profile from the Apify task stays your call.
 */
export function creatorAdvice(posts:DecodeInput[],now?:string):CreatorRow[]{
 const theirs=posts.filter(p=>!p.own);
 const byCreator=new Map<string,DecodeInput[]>();
 for(const p of theirs)byCreator.set(p.creator,[...(byCreator.get(p.creator)??[]),p]);
 return [...byCreator.entries()].map(([creator,g])=>{
  const labelled=g.filter(p=>typeof p.nicheFit==='number'),inNiche=labelled.filter(p=>(p.nicheFit as number)>=0.5).length;
  const share=labelled.length?inNiche/labelled.length:null;
  const verdict:Verdict=labelled.length<MIN_LABELLED||share===null?'unknown':share>=KEEP_SHARE?'keep':share>=DROP_SHARE?'watch':'drop';
  const last=g.map(p=>p.publishedAt??'').filter(t=>Number.isFinite(Date.parse(t))).sort().at(-1)??null,at=Date.parse(now??'');
  return {creator,videos:g.length,labelled:labelled.length,inNiche,share,median:median(g.filter(measured).map(p=>p.views)),scrapeShare:theirs.length?g.length/theirs.length:0,verdict,last,silentDays:last&&Number.isFinite(at)?Math.max(0,Math.floor((at-Date.parse(last))/86400000)):null};
 // Judged creators first, worst fit first; a creator with too few labelled videos to judge follows, in the same order.
 }).sort((a,b)=>Number(a.labelled<MIN_LABELLED)-Number(b.labelled<MIN_LABELLED)||(a.share??2)-(b.share??2));
}

/** ISO week key such as 2026-W40, so one snapshot per Monday-to-Sunday week. */
export function isoWeek(date:Date):string{
 const d=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),date.getUTCDate()));
 const day=d.getUTCDay()||7;d.setUTCDate(d.getUTCDate()+4-day);
 const year=d.getUTCFullYear(),week=Math.ceil(((d.getTime()-Date.UTC(year,0,1))/86400000+1)/7);
 return `${year}-W${String(week).padStart(2,'0')}`;
}

/**
 * A saved weekly ranking. The fields after `formats` record what the ranking was built from, so a
 * later page can tell whether the two are comparable; snapshots saved before the field existed lack them.
 */
export type WeeklySnapshot={week:string;saved_at:string;window_days:number;watchlist_median:number|null;videos:number;formats:{key:string;videos:number;median:number|null;ratio:number|null}[];
 labelled?:number;uncertain?:number;label_version?:number;min_confidence?:number;platform?:string};

/** The scope every saved snapshot covers: all platforms. */
export const SNAPSHOT_PLATFORM='All platforms';
/** The windows a weekly snapshot is saved for: the page's 7-day default and the longer 30-day view. */
export const SNAPSHOT_WINDOWS=[7,30] as const;

export function snapshotOf(result:Decode,now:Date,windowDays:number,labelVersion:number):WeeklySnapshot{
 return {week:isoWeek(now),saved_at:now.toISOString(),window_days:windowDays,watchlist_median:result.watchlistMedian,videos:result.videos,formats:result.rows.map(r=>({key:r.key,videos:r.videos,median:r.median,ratio:r.ratio})),
  labelled:result.labelled,uncertain:result.uncertain,label_version:labelVersion,min_confidence:MIN_CREATIVE_CONFIDENCE,platform:SNAPSHOT_PLATFORM};
}

/**
 * Why an earlier snapshot cannot be compared with what the page shows now, or null when it can.
 * A snapshot is never rebuilt from today's numbers; one that does not match is simply not compared.
 */
export function incomparable(s:WeeklySnapshot,current:{days:number;platform:string;labelVersion:number;videos?:number;labelled?:number}):string|null{
 if(s.label_version===undefined||s.labelled===undefined)return `${s.week} was saved before label coverage was recorded, so it is not compared.`;
 if(!s.videos||s.labelled/s.videos<MIN_LABEL_COVERAGE)return `${s.week} had only ${s.videos?Math.round(s.labelled/s.videos*100):0}% of videos labelled, so it is not compared.`;
 if(s.label_version!==current.labelVersion||s.min_confidence!==MIN_CREATIVE_CONFIDENCE)return `${s.week} used older Jev label rules, so it is not compared.`;
 if(s.window_days!==current.days||(s.platform??SNAPSHOT_PLATFORM)!==current.platform)return `${s.week} covers ${s.window_days} days on all platforms. Set the page to match to compare.`;
 // Both sides must be labelled: a thinly labelled window against a full snapshot reads as every format cooling.
 if(current.videos!==undefined&&current.labelled!==undefined&&(!current.videos||current.labelled/current.videos<MIN_LABEL_COVERAGE))return `Jev has labelled only ${current.videos?Math.round(current.labelled/current.videos*100):0}% of this window's videos, so no change is shown.`;
 return null;
}

/**
 * The latest snapshot from before this week, when it can be compared; otherwise why not.
 * Snapshots are saved for several windows (SNAPSHOT_WINDOWS), so the one covering the page's own
 * window is preferred; only when none exists is the latest of any window used, for its reason.
 */
export function sinceLastWeek(weeks:WeeklySnapshot[],thisWeek:string,current:{days:number;platform:string;labelVersion:number;videos?:number;labelled?:number}):{previous:WeeklySnapshot|null;reason:string|null}{
 const earlier=weeks.filter(w=>w.week<thisWeek).sort((a,b)=>b.week.localeCompare(a.week));
 const latest=earlier.find(w=>w.window_days===current.days)??earlier[0];
 if(!latest)return {previous:null,reason:null};
 const reason=incomparable(latest,current);
 return {previous:reason?null:latest,reason};
}

/** Change in "vs watchlist" since an earlier snapshot, per format. Null when either side is missing. */
export function weekDelta(current:Decode,previous:WeeklySnapshot|null|undefined):Map<string,number|null>{
 const before=new Map((previous?.formats??[]).map(f=>[f.key,f.ratio]));
 return new Map(current.rows.map(r=>{const b=before.get(r.key);return [r.key,r.ratio!==null&&typeof b==='number'?r.ratio-b:null];}));
}

/** Enough of your own videos in a format to judge it for them. */
export const MIN_MINE=3;
export type Takeaways={more:FormatRow|null;stop:FormatRow|null;moveOn:{row:FormatRow;reason:'fading'|'flat';drop?:number}|null;best:FormatRow|null;most:FormatRow|null};

/**
 * Your moves, each from a different angle so no card repeats another.
 * - more: wins for several competitors and the owner barely makes it.
 * - stop: the owner makes it often and it loses on both sides, under the watchlist median for
 *   competitors and under your own median for the owner.
 * - move on from: a format the owner has made enough of that is cooling for competitors since the
 *   last weekly snapshot, or, without one, that your audience no longer rewards (under 0.8x
 *   their usual) and that competitors do not win with either.
 */
export function takeaways(d:Decode,delta?:Map<string,number|null>):Takeaways{
 const named=d.rows.filter(r=>r.key!=='none');
 const more=named.filter(r=>r.call&&(r.ratio??0)>=1.3&&r.creators.length>1).sort((a,b)=>a.mine-b.mine||(b.ratio??0)-(a.ratio??0))[0]??null;
 const stop=d.ownMedian===null?null:named.filter(r=>r.mine>=MIN_MINE&&r.call&&(r.ratio??1)<1&&r.mineMedian!==null&&r.mineMedian<(d.ownMedian as number)).sort((a,b)=>b.mine-a.mine)[0]??null;
 const pool=named.filter(r=>r.mine>=MIN_MINE&&r.key!==stop?.key&&r.key!==more?.key);
 const fading=pool.filter(r=>(delta?.get(r.key)??0)<=-0.3).sort((a,b)=>(delta?.get(a.key)??0)-(delta?.get(b.key)??0))[0];
 // A format that still wins for competitors is an execution problem, not one to leave, so it is never flagged here.
 const flat=pool.filter(r=>r.mineLift!==null&&r.mineLift<0.8&&(r.ratio??0)<1).sort((a,b)=>(a.mineLift??1)-(b.mineLift??1))[0];
 const moveOn=fading?{row:fading,reason:'fading' as const,drop:delta?.get(fading.key)??undefined}:flat?{row:flat,reason:'flat' as const}:null;
 const best=named.filter(r=>r.mine>=MIN_MINE&&r.key!==stop?.key&&r.key!==moveOn?.row.key).sort((a,b)=>(b.mineMedian??0)-(a.mineMedian??0))[0]??null;
 const most=[...named].sort((a,b)=>b.mine-a.mine)[0]??null;
 return {more,stop,moveOn,best,most:most&&most.mine?most:null};
}

export type DecodeSource='competitors'|'outside'|'all';
/** What the page can say about a window, beside or instead of a ranking. */
export type WindowFacts={
 days:number;now:string;source:DecodeSource;
 /** Non-own videos in the window before the view-count filter, sponsored ones excluded. */
 inWindow:number;
 /** Outside view only: outside videos in the window that are not in the picture (Jev dropped or was unsure, or a free check left them out). */
 outsideLeft?:number;
 /** Outside view only: kept outside videos in the last 30 days, for the "pick 30 days" hint. */
 keptLonger?:number;
 /** Of those, how many have no view count yet, so decode() could not use them. */
 unmeasured:number;
 result:Decode;
 /** Publish time of the newest non-own video collected at all, for an empty window. */
 newest:string|null;
 /**
  * The labeller's state. `lastRunAt` null means the hourly job has no recorded run (undefined: not known, so not said);
  * `backlog` is how many videos it still has to label.
  */
 jev?:{configured:boolean;lastError?:string|null;lastRunAt?:string|null;backlog?:number|null}|null;
 /** Publish time of the newest video of this source that Jev has labelled at all: what the labels actually reach. */
 newestLabelled?:string|null;
 /** Confidently labelled videos the 30-day window would have, so "pick 30 days" is only offered when it helps. */
 longerSure?:number|null;
 /** True when the "new since yesterday" filter narrowed the window. */
 onlyNew?:boolean;
};
export type WindowNotice={tone:'empty'|'thin'|'info';title:string;lines:string[]};

const zoneClock=new Intl.DateTimeFormat('en-CA',{timeZone:STUDIO_TZ,weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
const zoneTime=(at:string)=>zoneClock.format(new Date(at));
const pctOf=(a:number,b:number)=>b?Math.round(a/b*100):0;

/**
 * Why a window shows no ranking, or a thin one. Before this, a window with no ranked format looked
 * the same as a broken page: "Not enough videos yet" and an empty chart, with no word on whether the
 * videos were missing, unmeasured, or simply not labelled by Jev yet. Each line states a counted
 * fact from the window itself, never a guess.
 */
export function windowNotice(f:WindowFacts):WindowNotice|null{
 const who=f.source==='competitors'?'competitor':f.source==='outside'?'outside':'competitor or outside';
 const span=f.days===1?'today (studio time)':`in the last ${f.days} days`;
 const r=f.result,sure=r.labelled-r.uncertain;
 const waiting=f.jev?.backlog?`, so ${f.jev.backlog} ${f.jev.backlog===1?'video is':'videos are'} waiting for a label`:'';
 // Only facts the page holds: whether the job ran at all, and how far its labels reach. Never "labels new videos as they arrive" on faith.
 const jevLine=()=>!f.jev?null:!f.jev.configured?'Jev, the AI labeller, is not connected here (no key), so new videos are not being labelled. Settings & sources has the details.'
  :f.jev.lastError?`Jev's last run failed: ${plainKeys(f.jev.lastError)}`
  :f.jev.lastRunAt===null?`The hourly labelling job has no recorded run on this database${waiting}.`
  :f.jev.lastRunAt?`The hourly labelling job last ran ${zoneTime(f.jev.lastRunAt)} studio time${waiting}.`:null;
 const reach=f.newestLabelled?`The newest ${who} video Jev has labelled was posted ${zoneTime(f.newestLabelled)} studio time.`:null;
 const longer=f.days<30&&(f.longerSure??0)>sure?`Pick 30 days: it has ${f.longerSure} confidently labelled videos.`:null;
 const unmeasured=f.unmeasured?`${f.unmeasured} more ${f.unmeasured===1?'video has':'videos have'} no view count yet (Instagram hides some), so ${f.unmeasured===1?'it is':'they are'} left out.`:null;
 const lines=(...xs:(string|null)[])=>xs.filter((x):x is string=>!!x);
 if(!r.videos){
  if(!f.inWindow){
   const title=f.onlyNew?`No ${who} video was first seen in the last 24 hours`:`No ${who} video posted ${span} has been collected yet`;
   if(f.source==='outside'&&f.outsideLeft)return {tone:'empty',title:`No outside video kept by Jev ${span}`,lines:lines(`${f.outsideLeft} outside ${f.outsideLeft===1?'video was':'videos were'} collected in this window and left out; the counts are under the shortlist.`,(f.keptLonger??0)>0&&f.days<30?`Pick 30 days: it has ${f.keptLonger} kept.`:null)};
   if(f.source==='outside')return {tone:'empty',title,lines:lines('Outside videos come from the Instagram keyword sweep, the Format radar, the Hot now YouTube search (100k+ views) and the TikTok hashtag search. None has stored a video in this window.',f.newest?`The newest outside video was posted ${zoneTime(f.newest)} studio time.`:null)};
   return {tone:'empty',title,lines:lines(
    f.newest?`The newest ${who} video collected was posted ${zoneTime(f.newest)} studio time.`:null,
    f.days===1&&!f.onlyNew?'Competitor profiles are scraped on your Apify schedule, usually once a day, so a video posted today usually arrives in the next scrape. Pick 7 days to see the latest ranking.':null)};
  }
  return {tone:'empty',title:`${f.inWindow} ${who} ${f.inWindow===1?'video':'videos'} ${span}, none with a view count yet`,lines:lines('A video without a view count cannot be ranked by views. Its count usually arrives with the next scrape.')};
 }
 if(!r.winner){
  if(pctOf(sure,r.videos)<MIN_LABEL_COVERAGE*100)return {tone:'thin',title:`Jev has confidently labelled ${sure} of ${r.videos} ${who} videos ${span} (${pctOf(sure,r.videos)}%), so no format can be ranked yet`,lines:lines(
   `A format needs ${MIN_VIDEOS} confidently labelled videos before it is ranked; the unlabelled ones are counted but sit in no format.`,jevLine(),reach,unmeasured,longer)};
  return {tone:'thin',title:`No format has ${MIN_VIDEOS} videos ${span} yet`,lines:lines(`All ${r.videos} videos are labelled, but every format has fewer than ${MIN_VIDEOS}, and one video cannot carry a format. Formats are listed below without a rank.`,unmeasured,f.days<30?'Pick a longer window to rank them.':null)};
 }
 if(pctOf(sure,r.videos)<MIN_LABEL_COVERAGE*100)return {tone:'info',title:`Ranked on ${sure} of ${r.videos} videos (${pctOf(sure,r.videos)}% labelled by Jev)`,lines:lines('The ranking can still move as Jev labels the rest.',jevLine(),reach,unmeasured)};
 return unmeasured?{tone:'info',title:`Ranked on ${r.videos} videos with a view count`,lines:[unmeasured]}:null;
}

/** Within the last 24 hours of `now`: the "new since yesterday" test. */
export const NEW_HOURS=24;
export const isNew=(firstSeenAt:string|null|undefined,now:string)=>{const t=Date.parse(firstSeenAt??''),n=Date.parse(now);return Number.isFinite(t)&&Number.isFinite(n)&&t<=n&&n-t<=NEW_HOURS*3600000;};

/**
 * A video from outside the competitor list, as /api/decode returns it (lib/decode-outside.ts).
 * It has no creator history here, so it never has a lift; Jev's label is attached only when it was
 * asked about exactly this text.
 */
export type OutsideVideo={id:string;source:'youtube'|'tiktok'|'instagram';platform:'YouTube'|'TikTok'|'Instagram';creator:string;title:string;
 /** What Jev reads: title and description on YouTube, the caption elsewhere. */
 text:string;url:string|null;views:number|null;likes:number|null;comments:number|null;published_at:string;first_seen_at:string;thumbnail:string|null;
 /** The search that found it: "YouTube search: AI tools" or "TikTok #vibecoding". */
 found_by:string;
 label:{creative:string;creative_confidence:number;niche_fit:number;comment_gate:number}|null;
 /** The deep decode (lib/jev-deep.ts): the screen and the remake judgments, when asked about exactly this text. Null or absent: not asked yet. */
 deep?:DeepView|null;
 /** Jev's wide answers (lib/jev-wide.ts): topic and remake fit, when asked about exactly this text. Null or absent: not asked yet, which "Any topic" shows as unlabelled, never as a guess. */
 wide?:WideView|null;
 /** The owner's own word on this video or its creator (lib/niche-feedback.ts), when he gave one. It beats Jev's niche answer. */
 owner_niche?:Owner|null;
 /** The caption's language code (lib/formats-instagram.ts captionLanguage); null: too short or unclear to judge. Absent on a server older than this one. */
 language?:string|null;
 /** Seconds, when the collector stored it; null or absent: unknown, never 0. */
 duration?:number|null;
 /** True when the stored audio is a licensed track rather than the creator's own sound, false when it is original, null when not stored. */
 music?:boolean|null};

/** A reel shorter than this is a clip or a loop, not a talking video worth remaking: a research pass kept none under 25 seconds. */
export const MIN_OUTSIDE_SECONDS=25;
export type FreeSkip='language'|'short'|'music';
/**
 * The checks that cost nothing and run before Jev is asked: a caption in another language, a video too short to hold a
 * talking script, a licensed music track in place of the creator's own audio. A fact that is not stored skips nothing:
 * unknown is neither foreign, short nor music.
 */
export function freeSkip(v:Pick<OutsideVideo,'language'|'duration'|'music'>):FreeSkip|null{
 if(v.language&&v.language!=='en')return 'language';
 if(typeof v.duration==='number'&&v.duration>0&&v.duration<MIN_OUTSIDE_SECONDS)return 'short';
 if(v.music===true)return 'music';
 return null;
}
/**
 * Where a video stands on the screen: Jev's verdict with your word already applied on the server, or, for a video the
 * owner said is not your niche that Jev was never asked about, dropped. Null: not asked yet.
 */
export type DecodeTopic='niche'|'any';
export const TOPIC_NAMES:Record<DecodeTopic,string>={niche:'My niche',any:'Any topic'};
export const DEFAULT_TOPIC:DecodeTopic='niche';
/**
 * A deep label as the topic mode reads it, or null when it cannot be read without a guess. In "any" the niche answer is set to
 * a pass and screenOf judges the other three from the stored probabilities, so a video Jev dropped only for not being about
 * AI is kept while a non-English, nobody-talking or skit drop still stands. The owner's "not my niche" still leaves a video
 * out, since it is his own word, and his "in my niche" changes nothing here. A label whose English, talking or skit answer is
 * not a number returns null: it is left out and counted, never assumed to pass.
 */
export function topicDeep(deep:DeepView,topic:DecodeTopic):DeepView|null{
 // Anything but "any" is the niche screen, so `list.filter(outsideKept)` (which passes an index second) keeps reading as it always did.
 if(topic!=='any'||deep.screen.owner?.verdict==='out')return deep;
 const ok=[deep.english,deep.talking_head,deep.skit].every(x=>typeof x==='number'&&Number.isFinite(x));
 if(!ok)return null;
 return {...deep,screen:{...screenOf({english:deep.english,talking_head:deep.talking_head,skit:deep.skit,ai_tech:1}),...(deep.screen.owner?{owner:deep.screen.owner}:{})}};
}
/**
 * Where a video stands on the screen: Jev's verdict with the owner's word already applied on the server, or, for a video the
 * owner said is not his niche that Jev was never asked about, dropped. Null: not asked yet (or, in "any", not readable).
 */
export const screenVerdict=(v:Pick<OutsideVideo,'deep'|'owner_niche'>,topic:DecodeTopic='niche')=>v.deep?(topicDeep(v.deep,topic)?.screen.verdict??null):(v.owner_niche?.verdict==='out'?'dropped' as const:null);
/** What the Outside picture and its rankings are built from: passed the free checks and kept by the screen. */
export const outsideKept=(v:OutsideVideo,topic:DecodeTopic='niche')=>freeSkip(v)===null&&screenVerdict(v,topic)==='kept';
export type OutsideCounts={kept:number;unsure:number;dropped:number;unchecked:number;language:number;short:number;music:number;
 /** Left out because the owner said their creator or the video is not his niche. Counted apart from Jev's own drops. */
 owner_out:number;
 /** "any" mode only: videos whose stored answers cannot be read, left out and counted, never guessed. Absent in "niche" mode. */
 unreadable?:number};
/** Each video counted once, by the first reason it is not in the picture: a free check, then Jev's screen. */
export function outsideCounts(videos:OutsideVideo[],topic:DecodeTopic='niche'):OutsideCounts{
 const c:OutsideCounts={kept:0,unsure:0,dropped:0,unchecked:0,language:0,short:0,music:0,owner_out:0};
 if(topic==='any')c.unreadable=0;
 for(const v of videos){
  const skip=freeSkip(v);
  if(skip){c[skip]++;continue;}
  if(v.owner_niche?.verdict==='out'){c.owner_out++;continue;}
  if(topic==='any'&&v.deep&&!topicDeep(v.deep,topic)){c.unreadable!++;continue;}
  const verdict=screenVerdict(v,topic);
  if(verdict==='kept')c.kept++;else if(verdict==='unsure')c.unsure++;else if(verdict==='dropped')c.dropped++;else c.unchecked++;
 }
 return c;
}

/** The page's post shape for an outside video, so the chart, the ranking and the side panel need no second code path. */
export function adaptOutside(v:OutsideVideo):ContentPost{
 return {id:'outside:'+v.id,creator:v.creator,platform:v.platform,own:false,publishedAt:v.published_at,hook:v.title||'No title collected',format:'missing',
  views:v.views,likes:v.likes,comments:v.comments,saves:null,sponsored:false,missingReason:'Outside the watchlist: no creator baseline, so no lift.',url:v.url,thumbnail:v.thumbnail,
  baseline:null,multiple:null,ageHours:0,bucket:'no-baseline',caption:v.text||null,transcript:[],transcriptSource:null,beats:[],why:null,themes:[],cta:null,duration:null,reviewed:null,gain:null,
  nicheFit:v.label?.niche_fit??null,labelled:!!v.label,creative:v.label?.creative??null,creativeConfidence:v.label?.creative_confidence??null,commentGate:v.label?.comment_gate??null,
  firstSeenAt:v.first_seen_at,outside:{source:v.source,foundBy:v.found_by},deep:v.deep??null,wide:v.wide??null,nicheOwner:v.owner_niche??null};
}

/* ---------------------------------------------------------------- topics (any-topic view) */

/** A topic filter key: one of Jev's topics, or `none` for a video with no topic label (not asked yet, or Jev was not sure). */
export type TopicKey=WideTopic|'none';
export const NO_TOPIC_LABEL='Unlabelled';
export const topicName=(k:TopicKey)=>k==='none'?NO_TOPIC_LABEL:TOPIC_LABELS[k];
export const topicKeyOf=(v:{wide?:WideView|null}):TopicKey=>v.wide?.topic??'none';
/** The filter pills: each topic that has a video, in the list's fixed order, then the unlabelled ones. A zero count is not a pill. */
export function topicCounts(videos:{wide?:WideView|null}[]):{key:TopicKey;label:string;count:number}[]{
 const n=new Map<TopicKey,number>();
 for(const v of videos){const k=topicKeyOf(v);n.set(k,(n.get(k)??0)+1);}
 return ([...WIDE_TOPICS,'none'] as TopicKey[]).filter(k=>n.get(k)).map(k=>({key:k,label:topicName(k),count:n.get(k)!}));
}

/**
 * Outside videos without any creator the watchlist already has posts from. The collectors dedupe against the watchlist when they
 * store a video, but a creator added to the watchlist afterwards would otherwise stay in the outside view with their old rows.
 */
export const withoutWatchlist=<T extends {platform:string;creator:string}>(videos:T[],posts:{own:boolean;platform:string;creator:string}[]):T[]=>{
 const key=(v:{platform:string;creator:string})=>v.platform.toLowerCase()+'|'+v.creator.toLowerCase().replace(/^@/,'').trim();
 const watched=new Set(posts.filter(p=>!p.own).map(key));
 return watched.size?videos.filter(v=>!watched.has(key(v))):videos;
};

/**
 * One plain sentence on what the Outside picture rests on and what it leaves out, each count only when it is not zero.
 * `span` is the window in words. Nothing is guessed: a video whose language, length or audio was never stored is not counted as skipped.
 * In "any" the sentence says the topic was not checked, and counts the videos whose stored answers could not be read.
 */
export function leftOutLine(c:OutsideCounts,span:string,topic:DecodeTopic='niche'):string{
 const out=[c.dropped&&`${c.dropped} dropped by Jev's screen`,c.language&&`${c.language} with a caption not in English`,c.short&&`${c.short} under ${MIN_OUTSIDE_SECONDS} seconds`,
  c.music&&`${c.music} on a licensed music track`,c.owner_out&&`${c.owner_out} you said not your niche`,c.unsure&&`${c.unsure} Jev was not sure about (in the shortlist, not ranked)`,c.unchecked&&`${c.unchecked} not checked yet`,
  topic==='any'&&c.unreadable&&`${c.unreadable} whose stored answers could not be read`].filter(Boolean);
 const tail=out.length?` Left out: ${out.join(', ')}.`:'';
 return topic==='any'?`Outside videos ${span}, any topic: ${c.kept} kept by every check except the topic and ranked below.${tail}`:`Outside videos ${span}: ${c.kept} kept by Jev and ranked below.${tail}`;
}
