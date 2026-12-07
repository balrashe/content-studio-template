import {sumMeasured,type Measured} from './format.ts';

/**
 * What the grouping reads from a post. The dashboard's rows (ContentPost) and the server's (Post, through lib/remake.ts) both
 * satisfy it, so the rule below exists once. `hook` is the opening line, or '' when there is none.
 */
export type Video={id:string;platform:string;publishedAt:string;hook:string;caption:string|null;views:number|null;gain?:number|null};

/**
 * One video posted to several platforms, shown as one row. Without this a cut that went to Instagram,
 * YouTube Shorts and TikTok fills a top-three list three times over.
 *
 * `views` and `gain` add only the copies that have a count and say how many that is: a copy with no
 * count is unknown and is left out of the sum, never added as zero.
 */
export type CrossPost<T extends Video=Video>={
 /** The copy with the most measured views (the earliest when none is measured): the row opens this one. */
 lead:T;
 /** Every copy, the lead first, then by views with unmeasured copies last. */
 posts:T[];views:Measured;gain:Measured};

/** Stored captions are cut at this length, so a caption that long may hide where two videos differ. */
export const CAPTION_LIMIT=500;
/**
 * The whole caption, hashtags included, without emoji, punctuation or spacing differences. Only a full
 * match counts as evidence of a crosspost: a shared opening ("Comment GO and I'll send you...") is a
 * CTA many different videos reuse, and "#storyA" vs "#storyB" are different videos. A caption that hit
 * the stored length limit is never matched, because the cut may have removed the difference.
 */
export const videoKey=(p:{caption:string|null})=>{
 const raw=p.caption??'';if(raw.length>=CAPTION_LIMIT)return '';
 const words=raw.toLowerCase().replace(/[^a-z0-9#]+/g,' ').trim();return words.split(' ').length>=3?words:'';
};
/** "About a day": the copies of one video go out together, or the next morning on the slower platform. */
export const CROSS_POST_HOURS=36;
/** What provider.ts shows for a post with no opening line. It is a label, not words from a video, so it never matches. */
export const NO_OPENING_LINE='No opening line collected';
/** An opening line shorter than this is too generic ("Watch this") to say two posts are one video. */
const MIN_WORDS=4;
const lineKey=(text:string)=>{const words=text.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();return words.split(' ').length>=MIN_WORDS?words:'';};
/**
 * What can identify the video: the whole caption (the rule lib/ugc-pay.ts uses for crossposts) and the
 * opening line. YouTube Shorts carry a title where the others carry a caption, so the caption alone
 * misses a copy the opening line catches.
 */
/** The same caption on two apps often lists its hashtags in another order, so the tags are compared as a set: the words, then the sorted tags. */
const tagSet=(key:string)=>{const w=key.split(' ');return [...w.filter(x=>!x.startsWith('#')),...w.filter(x=>x.startsWith('#')).sort()].join(' ');};
function keysOf(p:Video):string[]{
 const caption=tagSet(videoKey(p)),line=p.hook===NO_OPENING_LINE?'':lineKey(p.hook);
 return [caption&&'caption:'+caption,line&&'line:'+line].filter((k):k is string=>!!k);
}

/**
 * Groups posts that are one video. A post joins a group only when it shares the caption or the opening
 * line with a copy already in it, is on a platform the group does not have yet (two posts on one
 * platform are always two videos), and went up within `windowHours` of the group's first copy. A post
 * with nothing to match on, or an unreadable date, stays on its own. Order: the first copy's date.
 */
export function groupCrossPosts<T extends Video>(posts:readonly T[],windowHours=CROSS_POST_HOURS):CrossPost<T>[]{
 const groups:{keys:Set<string>;posts:T[];at:number}[]=[];
 const at=(p:Video)=>Date.parse(p.publishedAt);
 for(const p of [...posts].sort((a,b)=>(at(a)||0)-(at(b)||0)||a.id.localeCompare(b.id))){
  const keys=keysOf(p),t=at(p);
  // The latest group that fits, so a caption reused on two days pairs each day's copies with each other.
  const home=keys.length&&Number.isFinite(t)?groups.filter(g=>Number.isFinite(g.at)&&t-g.at<=windowHours*3600000&&keys.some(k=>g.keys.has(k))&&!g.posts.some(o=>o.platform===p.platform)).at(-1):undefined;
  if(home){home.posts.push(p);for(const k of keys)home.keys.add(k);}
  else groups.push({keys:new Set(keys),posts:[p],at:t});
 }
 return groups.map(g=>{
  const ordered=[...g.posts].sort((a,b)=>Number(b.views!==null)-Number(a.views!==null)||(b.views??0)-(a.views??0));
  return {lead:ordered[0],posts:ordered,views:sumMeasured(ordered.map(p=>p.views)),gain:sumMeasured(ordered.map(p=>p.gain))};
 });
}
