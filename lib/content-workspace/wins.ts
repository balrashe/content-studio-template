import type {ContentPost} from './model';
import {median} from './metrics.ts';

/** Below this many measured competitor posts a group is shown but not ranked: one breakout would carry it. */
export const MIN_POSTS=5;

export type WinRow={
 key:string;
 /** Competitor posts in the group, paid partnerships excluded. */
 theirs:number;
 /** Median of each post's views against its own creator's usual, so a small account's breakout counts like a big one's. */
 theirLift:number|null;
 theirViews:number|null;
 yours:number;
 yourLift:number|null;
 /** False when there are too few measured competitor posts to rank the group. */
 call:boolean;
 top:ContentPost[];
};

const keyOf=(p:ContentPost,by:'format'|'topic')=>by==='format'?p.format:p.topic??'No topic';

/**
 * Formats or topics ranked by how far competitor posts beat their own creator's usual. The
 * owner's own posts are counted alongside, never in the ranking, so the page answers "what wins
 * for them" and "how much of that am I making" separately.
 */
export function winsBy(posts:ContentPost[],by:'format'|'topic'):WinRow[]{
 const groups=new Map<string,ContentPost[]>();
 for(const p of posts){
  if(p.sponsored||(by==='format'&&p.format==='missing'))continue;
  const key=keyOf(p,by);groups.set(key,[...(groups.get(key)??[]),p]);
 }
 const rows=[...groups.entries()].map(([key,group])=>{
  const theirs=group.filter(p=>!p.own),yours=group.filter(p=>p.own);
  const measured=theirs.filter(p=>p.multiple!==null);
  return {
   key,theirs:theirs.length,theirLift:median(measured.map(p=>p.multiple)),theirViews:median(theirs.map(p=>p.views)),
   yours:yours.length,yourLift:median(yours.map(p=>p.multiple)),call:measured.length>=MIN_POSTS,
   top:[...measured].sort((a,b)=>(b.multiple??0)-(a.multiple??0)).slice(0,3)
  };
 }).filter(r=>r.theirs+r.yours>0);
 // Ranked groups first by lift; groups too small to call follow, largest first, so they stay visible.
 return rows.sort((a,b)=>Number(b.call)-Number(a.call)||(a.call?(b.theirLift??0)-(a.theirLift??0):b.theirs-a.theirs));
}

export function labelCoverage(posts:ContentPost[]){
 const theirs=posts.filter(p=>!p.own&&!p.sponsored);
 return {posts:theirs.length,labelled:theirs.filter(p=>p.labelled).length,inNiche:theirs.filter(p=>(p.nicheFit??0)>=0.5).length};
}
