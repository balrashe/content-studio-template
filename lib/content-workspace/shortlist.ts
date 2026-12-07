import {median} from '../metrics.ts';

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
 screen:'kept'|'unsure'|'dropped'|null};

/** A video loses half its recency weight every this many days: a week-old hit still counts, a month-old one barely. */
export const RECENCY_HALF_LIFE_DAYS=10;
/** Likes per view that count as ordinary. Above it a video is lifted, below it lowered, within LIKE_WEIGHT_RANGE. */
export const TYPICAL_LIKE_RATE=0.03;
export const LIKE_WEIGHT_RANGE=[0.6,1.6] as const;
/** A creator needs this many other stored videos with a view count before "times their usual" is shown. */
export const MIN_CREATOR_VIDEOS=4;

const clamp=(v:number,a:number,b:number)=>Math.min(b,Math.max(a,v));
export const ageDays=(publishedAt:string,now:string)=>{const t=Date.parse(publishedAt),n=Date.parse(now);return Number.isFinite(t)&&Number.isFinite(n)?Math.max(0,(n-t)/86400000):null;};
/** Likes over views, or null when either is unknown or there are no views to divide by. Never a guessed 0. */
export const likeRate=(views:number|null,likes:number|null)=>views!==null&&likes!==null&&views>0?likes/views:null;

export type RankParts={
 /** views x recency x likes, or null when the view count or the date is unknown: such a video is listed last, unranked. */
 score:number|null;recency:number|null;
 /** 1 when the like count is unknown: neutral, neither a reward nor a penalty. */
 likeWeight:number;likeRate:number|null;ageDays:number|null};
export function rankParts(v:Pick<ShortlistInput,'views'|'likes'|'publishedAt'>,now:string):RankParts{
 const age=ageDays(v.publishedAt,now),rate=likeRate(v.views,v.likes);
 const recency=age===null?null:0.5**(age/RECENCY_HALF_LIFE_DAYS);
 const likeWeight=rate===null?1:clamp(rate/TYPICAL_LIKE_RATE,LIKE_WEIGHT_RANGE[0],LIKE_WEIGHT_RANGE[1]);
 return {score:v.views===null||recency===null?null:v.views*recency*likeWeight,recency,likeWeight,likeRate:rate,ageDays:age};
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
/**
 * The shortlist: kept videos by score, then the unsure ones by score, with what was left out counted. A video with no
 * score (views or date unknown) sorts after every scored one in its group. The usual is computed over every video
 * given, including the dropped and unchecked ones: a creator's skit still says what their usual reach is.
 */
export function shortlist<T extends ShortlistInput>(videos:T[],now:string):Shortlist<T>{
 const usuals=creatorUsuals(videos);
 const rows=videos.map(video=>({video,rank:rankParts(video,now),usual:usuals.get(video.id)!}));
 const best=(a:ShortlistRow<T>,b:ShortlistRow<T>)=>(b.rank.score??-1)-(a.rank.score??-1)||a.video.id.localeCompare(b.video.id);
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
