/**
 * Watched accounts that have had nothing new for a long time. The Competitors page used to drop such a creator from its
 * window without a word, so a creator who stopped posting and a scrape that stopped finding them looked the same as a
 * quiet week. This says which accounts went silent and for how long; it cannot say why, and does not guess.
 */
import type {ContentPost,CreatorAccount,Platform,SourceStatus} from './model';

/** Two weekly passes with nothing new. A weekly account is read every 7 days, so one empty pass is still an ordinary week. */
export const STALE_DAYS=14;
export type StaleAccount={creator:string;platform:Platform;handle:string;
 /** Whole days since their newest collected post went out. */
 days:number;lastPost:string;ideaOnly:boolean};

const key=(handle:string,platform:string)=>platform+'|'+handle.toLowerCase();
/**
 * Every watched (not own) account whose newest collected post is `days` or more old, longest silence first.
 * An account with no post at all is not stale, it is "not collected yet" (lib/content-workspace/metrics.ts notCollected).
 * When the source list is given, an account whose source is switched off is left out: its silence is your choice.
 */
export function staleAccounts(input:{accounts?:CreatorAccount[];posts:ContentPost[];now:string;sources?:SourceStatus[]},days=STALE_DAYS):StaleAccount[]{
 const now=Date.parse(input.now);if(!Number.isFinite(now))return [];
 const newest=new Map<string,number>();
 for(const p of input.posts){
  if(p.own)continue;const t=Date.parse(p.publishedAt);if(!Number.isFinite(t))continue;
  // The stored account id when the post carries one; the handoff sample has none, so creator and platform stand in.
  for(const k of [p.accountId??'',p.creator+'|'+p.platform])if(k&&(newest.get(k)??-Infinity)<t)newest.set(k,t);
 }
 const on=input.sources?new Set(input.sources.map(s=>key(s.handle,s.platform))):null;
 const out:StaleAccount[]=[];
 for(const a of input.accounts??[]){
  if(a.role==='own'||(on&&!on.has(key(a.handle,a.platform))))continue;
  const last=newest.get(a.id)??newest.get(a.creator+'|'+a.platform);
  if(last===undefined)continue;
  const quiet=Math.floor((now-last)/86400000);
  if(quiet>=days)out.push({creator:a.creator,platform:a.platform,handle:a.handle,days:quiet,lastPost:new Date(last).toISOString(),ideaOnly:a.role==='idea_only'});
 }
 return out.sort((a,b)=>b.days-a.days||a.creator.localeCompare(b.creator)||a.platform.localeCompare(b.platform));
}
/** One creator per line: "example_creator_three: nothing new for 52 days on Instagram and TikTok". Platforms with the same silence share a line. */
export function staleLines(list:StaleAccount[]):{creator:string;text:string}[]{
 const by=new Map<string,StaleAccount[]>();
 for(const s of list)by.set(s.creator,[...(by.get(s.creator)??[]),s]);
 return [...by].map(([creator,rows])=>({creator,text:rows.map(r=>`${r.days} days on ${r.platform}`).join(', ')}));
}
export const STALE_WHY='Either they stopped posting or the scrape stopped finding them; open the profile to tell which.';
