/**
 * New formats: everything the page shows, read from the stored rows only, so a page load is free. The sweeps
 * and the label pass that write those rows are in lib/youtube-search.ts, lib/formats-instagram.ts and
 * lib/new-formats.ts.
 */
import {catchingOnFormats,claudeAnswers,formatKey,gateOf,OWNER_OUT_GATE,paceOf,perHour,platformOf,rankReels,reelCheck,type CatchingOn,type FormatsKeys,type FormatsPlatform,type FormatsRules,type GateAnswers,type GateVerdict,type ReelCheck,type SweepVideo} from './new-formats-rank.ts';
import {currentJev,jevGate,readDismissed,readStored} from './new-formats-store.ts';
import {describeHash,type DescribeInput,type FormatDescription,type StoredDescription} from './format-describe.ts';
import type {Stored} from './new-formats-store.ts';
import {dailyUnitCap,unitsToday} from './youtube-search.ts';
import {instagramEstimate,instagramMonth,instagramReady,instagramRules,instagramSwitchedOn,type InstagramConfig,type InstagramEstimate,type InstagramMonth} from './formats-instagram.ts';
import {leftOutWhy,noveltyForAll,readWatchlistBuilds,type Formula,type LeftOutWhy,type Novelty,type WatchlistBuilds} from './new-formats-novelty.ts';
import {productionOf} from './new-formats-production.ts';
import {excludedFormats,productionLabel,type ProductionPick} from './production-formats.ts';
import {OUTSIDE_LABEL_VERSION,outsideHash,radarVideo,RADAR_PREFIX} from './decode-outside.ts';
import {creativeLabel} from './creative-formats.ts';
import {isCurrent} from './jev.ts';
import {dayIndexOf} from './outside-posts.ts';
import {radarOwner,summarise,type NicheSummary,type Owner} from './niche-feedback.ts';
import {readNiche} from './niche-store.ts';
import {zoneHour} from './window.ts';
import type {FormatsConfig,FormatsHealth} from './new-formats.ts';

type Env=Record<string,string|undefined>;

/** Due on every `every_days`-th studio time day at the configured studio time hour, as the Decode TikTok search is. */
export const sweepDue=(cfg:FormatsConfig,now:Date)=>dayIndexOf(now)%cfg.every_days===0&&zoneHour(now)===cfg.hour;
/** The next due studio time hour, found by stepping hour by hour (at most every_days days), so daylight saving needs no special case. */
export function nextSweep(cfg:FormatsConfig,now:Date):string|null{
 if(!cfg.enabled)return null;
 const start=Math.ceil(now.getTime()/3600000)*3600000;
 for(let t=start,i=0;i<=24*(cfg.every_days+1);i++,t+=3600000)if(sweepDue(cfg,new Date(t)))return new Date(t+45*60000).toISOString();
 return null;
}

export type FormatVideo=SweepVideo&{platform:FormatsPlatform;
 /** For a video the gate left out: which question, who answered and how sure (lib/new-formats-novelty.ts). Null for every other video. */
 left_out_why:LeftOutWhy|null;
 /** How the video is made, from its own Jev question; null: not asked yet (or the text changed). "cannot_tell" is an answer. */
 production:ProductionPick|null;
 /** Decode's named formula for this reel (`radar:` labels the Outside feed already writes), or null when it has none yet. `none` means it matches no named formula. */
 formula:Formula|null;
 /** For a confirmed (kept) reel: whether the stored facts show it is a new format, and the facts. Null for every other video. */
 novelty:Novelty|null;age_hours:number;per_hour:number|null;
 /** Views an hour over the platform's own shortlist floor: the order rows without an account check fall back to. */
 pace:number|null;
 /** Jev's current niche answer; null: not scored yet (no key, past the cap, or the text changed). A marker only: it never hides a row. */
 in_niche:number|null;
 /** Your own word on this reel or its account (lib/niche-feedback.ts). It beats Jev's answer: "not my niche" leaves the reel out, "in my niche" counts as close to your niche. */
 niche_owner:Owner|null;
 /** Claude's description of the format; `description` is the video's own YouTube description. */
 format_info:FormatDescription|null;
 /** yes: described; refused: Claude declined; pending: not described yet; left_out: the gate left it out, so Claude is never asked. */
 described:'yes'|'refused'|'pending'|'left_out';
 /** The gate's answers (Claude's when current, else Jev's) and its verdict. Null answers: not asked yet, listed under "not confirmed". */
 answers:GateAnswers|null;gate:GateVerdict;format_key:string|null;
 /** The reel against its own account: thin baseline, other big reels, breakout and the rank key (lib/new-formats-rank.ts reelCheck). */
 check:ReelCheck};
/**
 * `videos` is in breakout order (rankReels): checked reels by their capped multiple, then the rest by pace. The page
 * splits it by gate verdict (splitView). `catching_on` holds formats seen on 2+ accounts in a week among the shown reels.
 */
export type FormatsView={now:string;videos:FormatVideo[];catching_on:CatchingOn[];health:FormatsHealth|null;
 /** What "new to your watchlist" compares with: the watchlist's last 30 days by Jev's structure label. Null when it could not be read. */
 watchlist_builds:WatchlistBuilds|null;
 /** The production formats the owner does not want listed (config/new-formats.json `excluded_formats`), in words, and any ids in the file this code does not know. */
 excluded_formats:{ids:string[];labels:string[];ignored:string[]};
 keys:FormatsKeys;units_today:number|null;daily_unit_cap:number;
 /** Your verdicts, cut and how often Jev agreed with the owner; the same summary Decode shows. */
 niche:NicheSummary;
 schedule:{every_days:number;hour:number;next_sweep:string|null};
 rules:Pick<FormatsConfig,'shortlist'|'viral_rule'|'badges'|'account_check'>;
 /**
  * The paid half. `configured`: on in the config file. `switched_on`: the deploy switch. `apify`: a key is
  * present (a boolean, never the key). `estimate`: the worst case of one sweep, which the button quotes and
  * sends back as the confirmed price. `month`: what is reserved this billing cycle against `budget.monthly_usd`.
  */
 instagram:{configured:boolean;switched_on:boolean;apify:boolean;ready:boolean;estimate:InstagramEstimate;budget:InstagramConfig['budget'];month:InstagramMonth;
  rules:Pick<FormatsRules,'shortlist'|'viral_rule'|'account_check'>;hashtags:string[];published_within_days:number;languages:string[]}};
/** The shortlist floor of each platform, for the cross-platform order. */
const floorsOf=(cfg:FormatsConfig):Record<FormatsPlatform,number>=>({YouTube:cfg.shortlist.min_views_per_hour,Instagram:cfg.instagram.shortlist.min_views_per_hour});
export const HEALTH_ID='formats:health';
export async function readHealth(db:D1Database):Promise<FormatsHealth|null>{
 const row=await db.prepare('SELECT detail FROM daily_jobs WHERE id=?').bind(HEALTH_ID).first<{detail:string|null}>();
 try{return row?.detail?JSON.parse(row.detail) as FormatsHealth:null;}catch{return null;}
}

/**
 * The answers a row is judged by: Claude's current description when there is one (it confirms or corrects Jev), else
 * Jev's current answer, else null. A row stored by the old niche-only pipeline has neither until it is asked again, so
 * it reads as "format not confirmed", never as a guess.
 */
export function answersOf(v:SweepVideo,s:Pick<Stored,'jev'|'desc'>&Partial<Pick<Stored,'prod'>>):{answers:GateAnswers|null;desc:StoredDescription|null;in_niche:number|null;production:ProductionPick|null}{
 const j=s.jev.get(v.id),jev=jevGate(v,j);
 const d=s.desc.get(v.id),desc=d&&d.hash===describeHash(describeInputOf(v))?d:null;
 const production=productionOf(v,s.prod?.get(v.id)),answers=desc?.description?claudeAnswers(desc.description,desc.model,jev):jev;
 return {answers:answers?{...answers,production}:null,desc,in_niche:currentJev(v,j)?.in_niche??null,production};
}

/** Decode's `radar:<video id>` labels (lib/decode-outside.ts), the formula each radar reel already carries. 57 rows; one read. */
type RadarLabel={v:number;hash:string;creative:string;creative_confidence:number};
async function readRadarFormulas(db:D1Database):Promise<Map<string,RadarLabel>>{
 try{
  const {results}=await db.prepare("SELECT id,label FROM outside_labels WHERE id LIKE ?").bind(RADAR_PREFIX+'%').all<{id:string;label:string}>();
  const out=new Map<string,RadarLabel>();
  for(const r of results){try{const l=JSON.parse(r.label) as RadarLabel;if(l&&typeof l.creative==='string')out.set(r.id.slice(RADAR_PREFIX.length),l);}catch{/* an unreadable row is no label */}}
  return out;
 }catch{return new Map();}
}
/** The label counts only when it was asked about this exact text under the current outside question set, the rule Decode applies. */
function formulaOf(v:SweepVideo,labels:Map<string,RadarLabel>):Formula|null{
 const l=labels.get(v.id),rv=radarVideo(v);
 if(!l||!rv||!isCurrent(l,OUTSIDE_LABEL_VERSION,outsideHash(rv)))return null;
 return {id:l.creative,label:creativeLabel(l.creative),confidence:Number.isFinite(l.creative_confidence)?l.creative_confidence:0};
}

/** Everything the page shows, from the stored rows only: free. */
export async function readFormats(db:D1Database,env:Env,now:Date,cfg:FormatsConfig):Promise<FormatsView>{
 const [s,dismissed,health,units,month,watchlist,radar,niche]=await Promise.all([readStored(db),readDismissed(db),readHealth(db),unitsToday(db,now),instagramMonth(db,now),readWatchlistBuilds(db,now),readRadarFormulas(db),readNiche(db)]);
 const excluded=excludedFormats(cfg.excluded_formats);
 const floors=floorsOf(cfg),igRules=instagramRules(cfg.instagram,cfg.badges);
 const videos:FormatVideo[]=[];
 for(const v of s.videos.filter(v=>!dismissed.has(v.id))){
  const {answers,desc,in_niche,production}=answersOf(v,s),platform=platformOf(v),owner=radarOwner(niche.book,{id:v.id,channel:v.channel,platform});
  // Your word first: a reel the owner said is not your niche is left out whatever the labeller answered, and it is not described or asked about again.
  const gate=owner?.verdict==='out'?OWNER_OUT_GATE:gateOf(answers,excluded.ids);
  const described=desc?.refused?'refused':desc?.description?'yes':gate.verdict==='left_out'?'left_out':'pending';
  videos.push({...v,platform,left_out_why:owner?.verdict==='out'?null:leftOutWhy(gate,answers,currentJev(v,s.jev.get(v.id))),niche_owner:owner,novelty:null,production,formula:formulaOf(v,radar),pace:paceOf(v,floors,now),age_hours:Math.max(0,(now.getTime()-Date.parse(v.published_at))/3600000),per_hour:perHour(v.views,v.published_at,now),in_niche,
   format_info:desc?.description??null,described,answers,gate,format_key:answers?formatKey(answers):null,
   check:reelCheck(v,(platform==='Instagram'?igRules:cfg).viral_rule.min_multiple)});
 }
 const shown=videos.filter(v=>v.gate.verdict==='kept'&&v.answers).map(v=>({video:v,answers:v.answers!}));
 // The earliest sighting of ANY stored reel (dismissed ones too) is how far back the radar's own history goes.
 const watching_since=s.videos.map(v=>v.first_seen_at).filter(Boolean).sort()[0]??null;
 const novelty=noveltyForAll(videos,watchlist,now,cfg.badges.catching_on_channels,watching_since);
 for(const v of videos)v.novelty=novelty.get(v.id)??null;
 return {now:now.toISOString(),videos:rankReels(videos),catching_on:catchingOnFormats(shown,cfg.badges),health,watchlist_builds:watchlist,excluded_formats:{ids:excluded.ids,labels:excluded.ids.map(productionLabel),ignored:cfg.excluded_ignored??[]},
  instagram:{configured:cfg.instagram.enabled,switched_on:instagramSwitchedOn(env),apify:!!env.APIFY_TOKEN?.trim(),ready:instagramReady(cfg.instagram,env),estimate:instagramEstimate(cfg.instagram,cfg.every_days),budget:cfg.instagram.budget,month,
   rules:{shortlist:igRules.shortlist,viral_rule:igRules.viral_rule,account_check:igRules.account_check},hashtags:cfg.instagram.hashtags,published_within_days:cfg.instagram.published_within_days,languages:cfg.instagram.languages},
  niche:summarise(niche.rows,niche.cut,niche.examples),
  keys:{youtube:!!env.YOUTUBE_API_KEY?.trim(),jev:!!env.TYPESAFE_API_KEY,claude:!!env.ANTHROPIC_API_KEY?.trim()},units_today:units,daily_unit_cap:dailyUnitCap(),
  schedule:{every_days:cfg.every_days,hour:cfg.hour,next_sweep:nextSweep(cfg,now)},
  rules:{shortlist:cfg.shortlist,viral_rule:cfg.viral_rule,badges:cfg.badges,account_check:cfg.account_check}};
}

/**
 * What Claude reads. A Reel gives its caption, hashtags, length, sound and account name: no thumbnail (Instagram's
 * image links expire within days, Claude runs in later ticks after the link may be dead, and a changed link would
 * change the hash and buy the description again) and no follower count (only known for the few accounts checked,
 * and it too would change the hash).
 */
export const soundOf=(v:SweepVideo)=>!v.audio?null:v.audio.original===true?'original audio':[v.audio.song,v.audio.artist].filter(Boolean).join(' by ')||(v.audio.original===false?'a song, name not read':null);
export const describeInputOf=(v:SweepVideo):DescribeInput=>platformOf(v)==='Instagram'?{platform:'Instagram',title:v.title,description:v.description,duration_seconds:v.duration,subscribers:null,thumbnail:null,hashtags:v.hashtags??[],sound:soundOf(v),owner:v.owner_name??v.channel}
 :{title:v.title,description:v.description,duration_seconds:v.duration,subscribers:v.account?.subscribers??null,thumbnail:v.thumbnail};
