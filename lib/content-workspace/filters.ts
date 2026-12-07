import type {ContentPost,CreatorAccount} from './model';
import {sortCreatorPosts,type CreatorSort} from './creator.ts';

export type ListFilter={q:string;creator:string;tier:string;platform:string};
export const ALL={creator:'All creators',tier:'All tiers',platform:'All platforms'} as const;
/** The words a list filter looks at: the opening line, the caption, the themes and the creator's name. Not the transcript. */
const text=(p:ContentPost)=>[p.hook,p.caption??'',...p.themes,p.topic??'',p.creator].join(' ').toLowerCase();
/** A post's scrape tier, from its account; null when the account records none (the handoff sample has no accounts). */
export const tierOf=(p:ContentPost,accounts?:CreatorAccount[])=>accounts?.find(a=>a.id===p.accountId)?.tier??null;

/** Every filter must pass; a tier filter drops posts whose tier is unknown rather than guessing one. */
export function filterPosts(posts:ContentPost[],f:ListFilter,accounts?:CreatorAccount[]):ContentPost[]{
 const words=f.q.toLowerCase().split(/\s+/).filter(Boolean);
 return posts.filter(p=>(f.creator===ALL.creator||p.creator===f.creator)&&(f.platform===ALL.platform||p.platform===f.platform)&&(f.tier===ALL.tier||String(tierOf(p,accounts))===f.tier.replace(/\D/g,''))&&(!words.length||words.every(w=>text(p).includes(w))));
}

/**
 * Competitor posts for the list: measured posts in the chosen order (unknowns last, lib/content-workspace/creator.ts), and
 * optionally grouped by creator with each creator placed by their best post, so a creator appears once with the rest nested.
 */
export function competitorRows(posts:ContentPost[],sort:CreatorSort,grouped:boolean):[string,ContentPost[]][]{
 const sorted=sortCreatorPosts(posts,sort);
 if(!grouped)return sorted.map(p=>[p.id,[p]]);
 const groups=new Map<string,ContentPost[]>();
 for(const p of sorted)groups.set(p.creator,[...(groups.get(p.creator)??[]),p]);
 return [...groups];
}
