import {median} from '../metrics.ts';
import {inZoneWindow} from '../window.ts';

/**
 * The Decode shortlist: outside videos (and, on the same scale, competitor videos) in the order worth looking at.
 * Pure, and shaped on the few fields the page already holds, so it is tested without a browser or a database.
 *
 * A swept outside video has no creator history, so it cannot be ranked by "times its creator's usual" the way
 * watchlist posts are. It is ranked on what a shallow list does carry: raw views, how many viewers liked it, and how
 * recent it is. Jev's answers decide whether a video is on the list at all (the screen) and are shown beside it; they
 * do not move its rank, so the order can always be explained from three numbers on the row.
 */
export type ShortlistInput={id:string;creator:string;platform:string;views:number|null;likes:number|null;publishedAt:string;
 /** Jev's screen verdict, or null when the video has not been asked yet. */
 screen:'kept'|'unsure'|'dropped'|null;
 /**
  * Jev's remake fit for this video (0 to 1, lib/jev-wide.ts), passed only in the "Any topic" view and only when it was asked. Absent or
  * null: unknown, which ranks as neutral, never as a bad or a good fit.
  */
 remakeFit?:number|null};

/** A video loses half its recency weight every this many days: a week-old hit still counts, a month-old one barely. */
export const RECENCY_HALF_LIFE_DAYS=10;
/** Likes per view that count as ordinary. Above it a video is lifted, below it lowered, within LIKE_WEIGHT_RANGE. */
export const TYPICAL_LIKE_RATE=0.03;
export const LIKE_WEIGHT_RANGE=[0.6,1.6] as const;
/** A creator needs this many other stored videos with a view count before "times their usual" is shown. */
export const MIN_CREATOR_VIDEOS=4;

/**
 * How far remake fit moves a rank: a video Jev is sure could be remade as the owner's kind of video is lifted up to this much, one it is
 * sure could not is lowered, and 0.5 changes nothing. It sits beside the like weight, so the order is still views x recency x likes x fit.
 */
export const REMAKE_WEIGHT_RANGE=[0.7,1.3] as const;
export const remakeWeight=(fit:number|null|undefined)=>typeof fit==='number'&&Number.isFinite(fit)?REMAKE_WEIGHT_RANGE[0]+(REMAKE_WEIGHT_RANGE[1]-REMAKE_WEIGHT_RANGE[0])*clamp(fit,0,1):1;
const clamp=(v:number,a:number,b:number)=>Math.min(b,Math.max(a,v));
export const ageDays=(publishedAt:string,now:string)=>{const t=Date.parse(publishedAt),n=Date.parse(now);return Number.isFinite(t)&&Number.isFinite(n)?Math.max(0,(n-t)/86400000):null;};
/** Likes over views, or null when either is unknown or there are no views to divide by. Never a guessed 0. */
export const likeRate=(views:number|null,likes:number|null)=>views!==null&&likes!==null&&views>0?likes/views:null;

export type RankParts={
 /** views x recency x likes, or null when the view count or the date is unknown: such a video is listed last, unranked. */
 score:number|null;recency:number|null;
 /** 1 when the like count is unknown: neutral, neither a reward nor a penalty. */
 likeWeight:number;likeRate:number|null;ageDays:number|null;
 /** 1 when remake fit is unknown or not in use (the "My niche" view): the score is then exactly what it was before fit existed. */
 fitWeight:number};
export function rankParts(v:Pick<ShortlistInput,'views'|'likes'|'publishedAt'|'remakeFit'>,now:string):RankParts{
 const age=ageDays(v.publishedAt,now),rate=likeRate(v.views,v.likes);
 const recency=age===null?null:0.5**(age/RECENCY_HALF_LIFE_DAYS);
 const likeWeight=rate===null?1:clamp(rate/TYPICAL_LIKE_RATE,LIKE_WEIGHT_RANGE[0],LIKE_WEIGHT_RANGE[1]);
 const fitWeight=remakeWeight(v.remakeFit);
 return {score:v.views===null||recency===null?null:v.views*recency*likeWeight*fitWeight,recency,likeWeight,fitWeight,likeRate:rate,ageDays:age};
}

export type Usual={
 /** Median views of the creator's OTHER stored videos, or null when there are fewer than MIN_CREATOR_VIDEOS of them. */
 usual:number|null;others:number;
 /** This video's views over that usual. Null whenever the usual is: unknown, never 1x or 0x. */
 multiple:number|null};
/**
 * Each video against its own creator's other stored videos. Only once a creator has been swept enough times does a
 * usual exist; until then it is null and the page says so, rather than calling one video its own baseline.
 */
export function creatorUsuals(videos:Pick<ShortlistInput,'id'|'creator'|'platform'|'views'>[],min=MIN_CREATOR_VIDEOS):Map<string,Usual>{
 const by=new Map<string,{id:string;views:number}[]>();
 for(const v of videos){if(v.views===null)continue;const k=v.platform+'|'+v.creator.toLowerCase();by.set(k,[...(by.get(k)??[]),{id:v.id,views:v.views}]);}
 const out=new Map<string,Usual>();
 for(const v of videos){
  const others=(by.get(v.platform+'|'+v.creator.toLowerCase())??[]).filter(o=>o.id!==v.id);
  const usual=others.length>=min?median(others.map(o=>o.views)):null;
  out.set(v.id,{usual,others:others.length,multiple:usual&&v.views!==null?v.views/usual:null});
 }
 return out;
}

export type ShortlistRow<T extends ShortlistInput>={video:T;rank:RankParts;usual:Usual};
export type Shortlist<T extends ShortlistInput>={
 /** Passed Jev's screen, best first. */
 kept:ShortlistRow<T>[];
 /** Jev could not settle one of the screen questions (usually whether someone talks: a caption rarely says). Best first. */
 unsure:ShortlistRow<T>[];
 /** Counted, not listed: failed the screen, or not asked yet. */
 dropped:number;unchecked:number};
/** The windows the shortlist's control offers, in days, and the one it opens on. A fresher list is the point of the tab: the owner asked for new videos first. */
export const FRESH_WINDOWS=[7,14,30] as const;
export const DEFAULT_FRESH_DAYS=14;
/**
 * Age bands, in days, a fresh-first list is ordered by before anything else: a video posted in the last 3 days comes before one posted
 * last week, whatever their views. Inside a band the usual score (views x recency x likes x fit) decides, so outlier strength still
 * orders videos of about the same age. A video with no readable date is in the last band and is never inside a window (unknown is not new).
 */
export const FRESH_BANDS=[3,7,14] as const;
export function freshBand(age:number|null):number{
 if(age===null)return FRESH_BANDS.length+1;
 const i=FRESH_BANDS.findIndex(b=>age<=b);
 return i<0?FRESH_BANDS.length:i;
}
/** Whether a video was published inside the last `days` studio time days. An unreadable or future date is not fresh: unknown is never new. */
export const isFresh=(publishedAt:string,now:string,days:number)=>inZoneWindow(publishedAt,days,now);

/**
 * The shortlist: kept videos by score, then the unsure ones by score, with what was left out counted. A video with no
 * score (views or date unknown) sorts after every scored one in its group. The usual is computed over every video
 * given, including the dropped and unchecked ones: a creator's skit still says what their usual reach is.
 *
 * `fresh` orders each group by age band first (see FRESH_BANDS) and, inside a band, puts a video the viewer has not opened (`seen`) ahead
 * of one he has, so the same few already-opened videos do not lead the list every visit. `within` keeps only the videos it accepts (the window). Without `fresh` the order is the score alone, as before.
 */
export function shortlist<T extends ShortlistInput>(videos:T[],now:string,options:{fresh?:boolean;seen?:ReadonlySet<string>;within?:(video:T)=>boolean}={}):Shortlist<T>{
 const usuals=creatorUsuals(videos),seen=options.seen;
 // `within` cuts the list after the usuals are known, so a creator's usual still rests on every stored video, not only the ones in the window.
 const rows=videos.map(video=>({video,rank:rankParts(video,now),usual:usuals.get(video.id)!})).filter(r=>!options.within||options.within(r.video));
 const byScore=(a:ShortlistRow<T>,b:ShortlistRow<T>)=>(b.rank.score??-1)-(a.rank.score??-1)||a.video.id.localeCompare(b.video.id);
 const best=options.fresh?(a:ShortlistRow<T>,b:ShortlistRow<T>)=>freshBand(a.rank.ageDays)-freshBand(b.rank.ageDays)||Number(!!seen?.has(a.video.id))-Number(!!seen?.has(b.video.id))||byScore(a,b):byScore;
 return {kept:rows.filter(r=>r.video.screen==='kept').sort(best),unsure:rows.filter(r=>r.video.screen==='unsure').sort(best),
  dropped:rows.filter(r=>r.video.screen==='dropped').length,unchecked:rows.filter(r=>r.video.screen===null).length};
}

export type TrackedCreator={creator:string;platform:string;videos:number;kept:number;usual:number|null;top:number|null;latest:string|null};
/**
 * The outside creators the sweeps have turned up, most promising first: those with a video that passed the screen,
 * then by their best view count. This is the "tracked" list: nothing extra is bought for them; their videos simply
 * accumulate with each sweep, and the usual appears once there are enough.
 */
export function trackedCreators(videos:ShortlistInput[]):TrackedCreator[]{
 const by=new Map<string,ShortlistInput[]>();
 for(const v of videos){const k=v.platform+'|'+v.creator.toLowerCase();by.set(k,[...(by.get(k)??[]),v]);}
 return [...by.values()].map(g=>{const views=g.map(v=>v.views).filter((x):x is number=>x!==null);
  return {creator:g[0].creator,platform:g[0].platform,videos:g.length,kept:g.filter(v=>v.screen==='kept').length,usual:views.length>=MIN_CREATOR_VIDEOS?median(views):null,top:views.length?Math.max(...views):null,latest:g.map(v=>v.publishedAt).sort().at(-1)??null};
 }).sort((a,b)=>Number(b.kept>0)-Number(a.kept>0)||(b.top??-1)-(a.top??-1)||a.creator.localeCompare(b.creator));
}

/** The view Decode opens on: Outside, the creators the owner does not already watch. Fixtures have no outside videos, so they open on the watchlist. */
export const defaultSource=(live:boolean):'outside'|'competitors'=>live?'outside':'competitors';
