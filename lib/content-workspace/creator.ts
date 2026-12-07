import type {ContentPost,CreatorAccount,Platform} from './model';
import {inWindow,median} from './metrics.ts';
import {winsBy,type WinRow} from './wins.ts';

/** A breakout is the spec's outlier: at least 3x the creator's own usual (floorConfig.outlier_multiple in lib/model.ts). */
export const BREAKOUT=3;
export type CreatorSort='multiple'|'views'|'date';
export type CreatorView={
 creator:string;own:boolean;ideaOnly:boolean;
 /** The lowest tier across their accounts (1 is scraped daily, 2 weekly); null when no account records one. */
 tier:number|null;
 handles:{handle:string;platform:Platform;url:string|null}[];platforms:Platform[];tracked:number;
 /** Median views per platform over every tracked, measured, unpaid post: what a normal post of theirs gets. */
 typical:{platform:Platform;median:number|null;measured:number}[];
 posts:ContentPost[];breakouts:ContentPost[];formats:WinRow[];topics:WinRow[]
};

/** The public profile, for a source saved without one. Null for a platform whose address cannot be built from the handle. */
export function profileUrl(handle:string,platform:Platform):string|null{
 const h=encodeURIComponent(handle.replace(/^@/,''));
 return platform==='Instagram'?`https://www.instagram.com/${h}/`:platform==='TikTok'?`https://www.tiktok.com/@${h}`:platform==='YouTube'?`https://www.youtube.com/@${h}`:platform==='Facebook'?`https://www.facebook.com/${h}`:null;
}

/** The watchlist's own spelling of a creator in an address, matched without case. Null when nobody by that name is tracked. */
export function findCreator(posts:ContentPost[],accounts:CreatorAccount[]|undefined,name:string):string|null{
 const want=name.toLowerCase();
 return posts.find(p=>!p.own&&p.creator.toLowerCase()===want)?.creator??accounts?.find(a=>a.role!=='own'&&a.creator.toLowerCase()===want)?.creator??null;
}

/**
 * Posts in the chosen order, unknowns last whichever way: a post with no view count or no usual has no place in a ranking,
 * and sorting it as zero would put it at the bottom of a descending list and the top of an ascending one.
 */
export function sortCreatorPosts(posts:ContentPost[],by:CreatorSort):ContentPost[]{
 const key=(p:ContentPost)=>by==='date'?Date.parse(p.publishedAt):by==='views'?p.views:p.sponsored?null:p.multiple;
 return [...posts].sort((a,b)=>{const x=key(a),y=key(b);if(x===null||!Number.isFinite(x))return y===null||!Number.isFinite(y)?b.publishedAt.localeCompare(a.publishedAt):1;if(y===null||!Number.isFinite(y))return -1;return y-x||b.publishedAt.localeCompare(a.publishedAt);});
}

/**
 * Everything the creator page shows, from the loaded posts. `posts` must be every derived post (all time), so the header
 * counts what is tracked; the breakouts follow the page's window. What wins reuses the workspace rule over their posts only.
 */
export function creatorView(posts:ContentPost[],accounts:CreatorAccount[]|undefined,name:string,days:number,now:string):CreatorView|null{
 const creator=findCreator(posts,accounts,name);if(creator===null)return null;
 const theirs=posts.filter(p=>!p.own&&p.creator===creator),mine=(accounts??[]).filter(a=>a.role!=='own'&&a.creator===creator);
 const handles=mine.map(a=>({handle:a.handle,platform:a.platform,url:a.url??profileUrl(a.handle,a.platform)}));
 // A creator whose accounts are not listed (the handoff sample) still gets one handle per platform from the posts.
 for(const p of theirs)if(!handles.some(h=>h.platform===p.platform))handles.push({handle:p.creator,platform:p.platform,url:null});
 const platforms=[...new Set([...handles.map(h=>h.platform),...theirs.map(p=>p.platform)])];
 const tiers=mine.map(a=>a.tier).filter((t):t is number=>typeof t==='number');
 const typical=platforms.map(platform=>{const measured=theirs.filter(p=>p.platform===platform&&!p.sponsored&&p.views!==null);return {platform,median:median(measured.map(p=>p.views)),measured:measured.length};});
 const breakouts=sortCreatorPosts(theirs.filter(p=>!p.sponsored&&(p.multiple??0)>=BREAKOUT&&inWindow(p,days,now)),'multiple');
 return {creator,own:false,ideaOnly:mine.some(a=>a.role==='idea_only'),tier:tiers.length?Math.min(...tiers):null,handles,platforms,tracked:theirs.length,typical,posts:theirs,breakouts,formats:winsBy(theirs,'format'),topics:winsBy(theirs,'topic')};
}
