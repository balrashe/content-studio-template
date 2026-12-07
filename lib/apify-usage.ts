/**
 * Apify spend for the current billing cycle, for the Overview "Last collection" bar.
 *
 * The real number comes from GET /v2/users/me/limits, which reports the cycle dates, the month's
 * spend and the plan ceiling in one read. It is cached in memory for ten minutes so page loads do
 * not hammer the API. When the API is unreachable (no token, network error, bad payload) the
 * fallback is what lib/apify-budget.ts reserved for the cycle in daily_jobs, labelled "tracked"
 * because it counts only runs this app started, against the app's own cycle budget.
 */
import {cycleBudgetUsd,cycleSpend} from './apify-budget';
import {APIFY_KEY_REJECTED} from './apify-key.ts';

export type ApifyUsage={
 /** `api` is Apify's own figure; `tracked` is the budget guard's reservations. */
 source:'api'|'tracked';
 /** Null when the budget guard's ledger could not be read; `spentReason` says why. Unknown is never shown as $0. */
 spentUsd:number|null;
 spentReason?:string;
 limitUsd:number|null;
 /** Cycle start and end (end inclusive), ISO. `cycleFrom` says whose dates these are. */
 start:string;
 end:string;
 cycleFrom:'api'|'budget guard';
 /** Apify answered 401: the key is dead, so every sync and purchase will fail until it is swapped. */
 keyRejected?:true;
};

export const USAGE_TTL_MS=10*60*1000;
const LIMITS_URL='https://api.apify.com/v2/users/me/limits';

/** Pull the figures out of a /users/me/limits body, or null when any of them is missing or malformed. */
export function parseLimits(body:unknown):ApifyUsage|null{
 // eslint-disable-next-line @typescript-eslint/no-explicit-any -- an untyped upstream body; every field is checked below
 const data=(body as {data?:Record<string,any>}|null)?.data;
 const spent=data?.current?.monthlyUsageUsd,limit=data?.limits?.maxMonthlyUsageUsd;
 const start=Date.parse(data?.monthlyUsageCycle?.startAt),end=Date.parse(data?.monthlyUsageCycle?.endAt);
 if(typeof spent!=='number'||!Number.isFinite(spent)||!Number.isFinite(start)||!Number.isFinite(end))return null;
 return {source:'api',spentUsd:spent,limitUsd:typeof limit==='number'&&Number.isFinite(limit)&&limit>0?limit:null,start:new Date(start).toISOString(),end:new Date(end).toISOString(),cycleFrom:'api'};
}

/** The budget guard's view of this cycle: reserved spend against the app's own budget. */
export async function trackedUsage(db:D1Database,env:Record<string,string|undefined>,now:Date):Promise<ApifyUsage>{
 const {spent_usd,cycle,reason}=await cycleSpend(db,now);
 return {source:'tracked',spentUsd:spent_usd,...(reason?{spentReason:reason}:{}),limitUsd:cycleBudgetUsd(env),start:cycle.start.toISOString(),end:new Date(cycle.end.getTime()-1).toISOString(),cycleFrom:'budget guard'};
}

let cached:{at:number;usage:ApifyUsage}|null=null;
export function resetUsageCache(){cached=null;}

export async function apifyUsage(db:D1Database,env:Record<string,string|undefined>,options:{now?:Date;fetchImpl?:typeof fetch}={}):Promise<ApifyUsage>{
 const now=options.now??new Date();
 if(cached&&now.getTime()-cached.at<USAGE_TTL_MS&&now.getTime()>=cached.at)return cached.usage;
 const token=env.APIFY_TOKEN;
 if(token){
  try{
   const response=await (options.fetchImpl??fetch)(LIMITS_URL,{headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(8000)});
   // Not cached, so the warning clears on the next page load after the key is swapped.
   if(response.status===401)return {...await trackedUsage(db,env,now),keyRejected:true};
   if(response.ok){
    const usage=parseLimits(await response.json());
    if(usage){cached={at:now.getTime(),usage};return usage;}
   }
  }catch{/* fall through to the tracked figure */}
 }
 return trackedUsage(db,env,now);
}

const md=new Intl.DateTimeFormat('en-US',{timeZone:'UTC',month:'short',day:'numeric'});
import {usdCents as usd} from './format.ts';

/**
 * Names the scope, because the two figures differ: Apify's API reports every run on the account
 * against the account's usage limit, while the tracked fallback is only what this app reserved for
 * runs it started, against the app's own budget (the figure the Scrape dialog shows).
 */
export function apifyLine(u:ApifyUsage):string{
 if(u.keyRejected)return APIFY_KEY_REJECTED;
 const range=`${md.format(new Date(u.start))} – ${md.format(new Date(u.end))}`;
 if(u.source==='api')return `Apify account usage, all runs: ${usd(u.spentUsd)}${u.limitUsd===null?'':` of the ${usd(u.limitUsd).replace(/\.00$/,'')} account limit`} (${range})`;
 if(u.spentUsd===null)return `Apify spend this app reserved for its own runs: spend unknown (${u.spentReason??'the ledger could not be read'})${u.limitUsd===null?'':`, budget ${usd(u.limitUsd)}`} (${range}); account-wide usage unavailable`;
 return `Apify spend this app reserved for its own runs: ${usd(u.spentUsd)}${u.limitUsd===null?'':` of its ${usd(u.limitUsd)} budget`} (${range}); account-wide usage unavailable`;
}
