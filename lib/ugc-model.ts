import registry from '../config/ugc-accounts.json';
import type {Platform} from './model';
import type {UgcPayment} from './ugc-pay';

/**
 * Your UGC client accounts and the arithmetic the UGC page shows. Pure, so the browser and
 * the Worker share it; lib/ugc.ts holds the OneUp sync and the D1 reads.
 */
/** `free`: your own unpaid accounts, counted in reach but never in earnings. */
export type UgcClient={id:string;name:string;oneup_category:number|null;note?:string;free?:boolean};
/** `id` is platform plus handle so `client` can be edited alone; `note` explains an account with no data. */
/** A null platform is an account whose platform is not known yet: listed, with no link and no data. */
export type UgcAccount={id:string;client:string;platform:Platform|null;handle:string;url:string|null;oneup_id:string|null;note?:string};
export const ugcClients=(registry as {clients:UgcClient[]}).clients;
export const ugcAccounts=(registry as {accounts:UgcAccount[]}).accounts;

export type UgcPost={id:string;account_id:string;published_at:string;url:string;caption:string|null;thumbnail:string|null;views:number|null;likes:number|null;comments:number|null;shares:number|null;saves:number|null;observed_at:string;missing_reason:string|null;
 /** When `views` was last actually read, and by which collector. Older than observed_at when a later read had no count. */
 views_observed_at?:string|null;views_source?:string|null};
export type UgcAccountState={followers:number|null;followers_observed_at:string|null;last_run_at:string|null;last_status:string|null;last_error:string|null;posts_count:number;
 /** 'oneup' or 'apify': which collector last wrote this account. Null on a row written before 0012. */
 source:string|null};
export type UgcAccountView=UgcAccount&{clientName:string;connected:boolean;state:UgcAccountState|null;posts:UgcPost[]};
export type UgcPayload={accounts:UgcAccountView[];clients:UgcClient[];payments:UgcPayment[];window_days:number;error:string|null};

/**
 * `engaged` is how many posts the engagement rate rests on (views, likes and comments all measured); `measured` is how
 * many have a view count. Both travel with the numbers so the page can say "12 of 14 measured" instead of implying all.
 */
export type UgcSummary={posts:number;measured:number;engaged:number;views:number|null;likes:number|null;comments:number|null;shares:number|null;engagement:number|null;medianViews:number|null;best:UgcPost|null};
const sum=(xs:(number|null)[])=>{const v=xs.filter((x):x is number=>typeof x==='number');return v.length?v.reduce((a,b)=>a+b,0):null;};
const has=(x:number|null|undefined):x is number=>typeof x==='number';

/**
 * Headline numbers for a set of posts. Engagement is (likes + comments) / views over the posts where all three were
 * measured, so a post with no view count cannot inflate the rate and a missing like count is never added as 0. Shares are
 * left out of the rate because Instagram and YouTube never report them: adding them where TikTok does would make one
 * platform's rate count more than another's. With no fully measured post the rate is null, never 0.
 */
export function summarize(posts:UgcPost[]):UgcSummary{
 const measured=posts.filter(p=>has(p.views));
 const views=sum(measured.map(p=>p.views));
 const engaged=measured.filter(p=>has(p.likes)&&has(p.comments));
 const engagedViews=sum(engaged.map(p=>p.views)),interactions=sum(engaged.map(p=>p.likes!+p.comments!));
 const sorted=measured.map(p=>p.views!).sort((a,b)=>a-b),mid=sorted.length>>1;
 return {posts:posts.length,measured:measured.length,engaged:engaged.length,views,likes:sum(posts.map(p=>p.likes)),comments:sum(posts.map(p=>p.comments)),shares:sum(posts.map(p=>p.shares)),
  engagement:engagedViews&&interactions!==null?interactions/engagedViews:null,
  medianViews:sorted.length?sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2:null,
  best:measured.reduce<UgcPost|null>((b,p)=>!b||p.views!>b.views!?p:b,null)};
}
/** Posts published within the last `days` days. */
/** The UGC accounts are read every 8 hours, so a read older than two days means collection stopped, and a window counted back from today may be empty only because nothing was collected. */
export const STALE_AFTER_HOURS=48;
export const isStale=(lastRun:string|null|undefined,now=Date.now())=>!!lastRun&&Number.isFinite(Date.parse(lastRun))&&now-Date.parse(lastRun)>STALE_AFTER_HOURS*3600000;
export const withinDays=(posts:UgcPost[],days:number,now=new Date())=>posts.filter(p=>{const t=Date.parse(p.published_at);return t<=now.getTime()&&now.getTime()-t<=days*86400000;});
/** Followers summed only over accounts that report them; null when none does. */
export const totalFollowers=(accounts:UgcAccountView[])=>sum(accounts.map(a=>a.state?.followers??null));
