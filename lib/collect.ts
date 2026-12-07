import {lastRunUnitCost,runState,startTaskRun,taskInput,type RunState} from './apify';
import {cycleBudgetUsd,cycleSpend,reservePaidRun,runMaxUsd} from './apify-budget';
import {allSourceConfigs} from './source-config';
import type {SourceConfig} from './normalize';

/**
 * Owner-started scrapes: the only way the dashboard spends Apify credit on collection.
 *
 * The daily Apify schedules keep a 7-day window. This module lets the owner reach further back on
 * demand, but only through a quote: `quoteCollection` prices each task from what its last run
 * really cost per row, `startCollection` re-prices on the server, refuses if the price rose past
 * what the owner saw, reserves the money against the cycle budget, and starts each run with Apify's
 * own `maxTotalChargeUsd` set to its quote. The quote is therefore a ceiling, not a guess.
 */

type Env=Record<string,string|undefined>;
export type Scope='own'|'competitors';
/** How a task's actor limits a scrape by date. `null` means it cannot: every run returns the whole profile. */
type WindowField='until'|'oldestPostDate'|'onlyPostsNewerThan'|'oldestPostDateUnified'|null;
export type CollectTarget={key:string;label:string;platform:SourceConfig['platform'];scope:Scope;taskEnv:string;window:WindowField;capField:string|null};

export const COLLECT_TARGETS:CollectTarget[]=[
 {key:'ig-own',label:'Your Instagram',platform:'Instagram',scope:'own',taskEnv:'APIFY_TASK_IG_OWN',window:'until',capField:'maxItems'},
 {key:'tt-own',label:'Your TikTok',platform:'TikTok',scope:'own',taskEnv:'APIFY_TASK_TT_OWN',window:'oldestPostDateUnified',capField:'resultsPerPage'},
 {key:'yt-own',label:'Your YouTube',platform:'YouTube',scope:'own',taskEnv:'APIFY_TASK_YT_OWN',window:'oldestPostDate',capField:'maxResultsShorts'},
 {key:'fb-own',label:'Your Facebook',platform:'Facebook',scope:'own',taskEnv:'APIFY_TASK_FB_OWN',window:'onlyPostsNewerThan',capField:'resultsLimit'},
 {key:'ig-comp',label:'Competitors on Instagram',platform:'Instagram',scope:'competitors',taskEnv:'APIFY_TASK_IG_COMPETITORS',window:'until',capField:'maxItems'},
 {key:'tt-comp',label:'Competitors on TikTok',platform:'TikTok',scope:'competitors',taskEnv:'APIFY_TASK_TT_COMPETITORS',window:'oldestPostDateUnified',capField:'resultsPerPage'}
];
/** Ranges the dialog offers. The owner capped every scrape at a week: older posts are history, not signal. */
export const COLLECT_RANGES=[3,5,7] as const;

/** Price per row when a task has no measured run yet, from the September 2026 runs. */
const FALLBACK_PER_ITEM:Record<SourceConfig['platform'],number>={Instagram:0.0005,TikTok:0.003,YouTube:0.004,Facebook:0.005};
/** Headroom over the estimate, plus Apify's per-run start charge. */
const MARGIN=1.25,START_USD=0.005;
const ceilCent=(usd:number)=>Math.ceil(usd*100-1e-9)/100;

export type TargetQuote={key:string;label:string;platform:string;scope:Scope;expectedPosts:number;perPostUsd:number;quoteUsd:number;windowed:boolean;blocked:string|null};
export type CollectQuote={days:number;targets:TargetQuote[];runMaxUsd:number;cycleBudgetUsd:number;cycleSpentUsd:number|null;cycleLeftUsd:number;
 /** Why the spent figure is unknown. While it is, nothing is left to spend: an unreadable ledger never unlocks a run. */
 cycleSpentReason:string|null};

/** Accounts a target's task collects, so their stored posts can predict what a new run returns. */
async function accountsFor(db:D1Database,target:CollectTarget){
 return (await allSourceConfigs(db)).filter(s=>s.type==='apify'&&!s.fallback&&(s.shared_task_env??s.task_env)===target.taskEnv).map(s=>s.account_id);
}

/** Posts per day those accounts published over the last 30 days, from what is already stored. */
async function postsPerDay(db:D1Database,accounts:string[],now:Date){
 if(!accounts.length)return 0;
 const since=new Date(now.getTime()-30*86400000).toISOString();
 const row=await db.prepare(`SELECT COUNT(*) AS n FROM posts WHERE published_at>=? AND account_id IN (${accounts.map(()=>'?').join(',')})`).bind(since,...accounts).first<{n:number}>();
 return Number(row?.n??0)/30;
}

export async function quoteCollection(db:D1Database,env:Env,days:number,options:{now?:Date;signal?:AbortSignal}={}):Promise<CollectQuote>{
 const now=options.now??new Date();
 const token=env.APIFY_TOKEN;
 const runMax=runMaxUsd(env),budget=cycleBudgetUsd(env);
 const {spent_usd,reason}=await cycleSpend(db,now);
 const left=spent_usd===null?0:Math.max(0,budget-spent_usd);
 const targets=await Promise.all(COLLECT_TARGETS.map(async(t):Promise<TargetQuote>=>{
  const base={key:t.key,label:t.label,platform:t.platform,scope:t.scope,windowed:t.window!==null};
  const taskId=env[t.taskEnv]?.trim();
  if(!token||!taskId)return {...base,expectedPosts:0,perPostUsd:0,quoteUsd:0,blocked:`Not configured: ${t.taskEnv} is not set on the Worker.`};
  const measured=await lastRunUnitCost(taskId,token,options.signal).catch(()=>null);
  const perPost=measured?.perItem??FALLBACK_PER_ITEM[t.platform];
  // A task that cannot filter by date returns what its last run returned, whatever range is picked.
  const expected=t.window===null?(measured?.items??150):Math.max(3,Math.ceil((await postsPerDay(db,await accountsFor(db,t),now))*days*1.15)+2);
  const quote=Math.max(0.01,ceilCent(expected*perPost*MARGIN+START_USD));
  const blocked=quote>runMax?`Quoted $${quote.toFixed(2)} is over the $${runMax.toFixed(2)} per-run limit. Pick a shorter range.`:null;
  return {...base,expectedPosts:expected,perPostUsd:perPost,quoteUsd:quote,blocked};
 }));
 return {days,targets,runMaxUsd:runMax,cycleBudgetUsd:budget,cycleSpentUsd:spent_usd,cycleLeftUsd:left,cycleSpentReason:reason};
}

/** The task input for a `days` window: the saved input, with only the date filter and its row cap changed. */
export function windowedInput(target:CollectTarget,saved:Record<string,unknown>,days:number,expected:number,now:Date):Record<string,unknown>{
 const input={...saved};
 if(target.window==='until')input.until=new Date(now.getTime()-days*86400000).toISOString().slice(0,10);
 else if(target.window)input[target.window]=`${days} days`;
 // Raise, never lower, the row cap: a shared competitor task fills profiles in order until the cap,
 // so a cap sized for 7 days would starve the later profiles on a 90-day pull.
 if(target.capField){const cur=Number(saved[target.capField]);input[target.capField]=Math.max(Number.isFinite(cur)?cur:0,expected*2);}
 return input;
}

export type StartedRun={key:string;label:string;runId:string|null;quoteUsd:number;error:string|null};

/**
 * Start the chosen tasks. `acceptedTotalUsd` is the total the owner saw; if the server's own
 * re-quote comes out higher, nothing starts and the new quote is returned for a fresh confirm.
 */
export async function startCollection(db:D1Database,env:Env,request:{days:number;keys:string[];acceptedTotalUsd:number},options:{now?:Date;signal?:AbortSignal}={}):Promise<{started:StartedRun[];requote:CollectQuote|null;error:string|null}>{
 const now=options.now??new Date();
 const token=env.APIFY_TOKEN;
 if(!token)return {started:[],requote:null,error:'Missing APIFY_TOKEN in the Worker environment.'};
 const quote=await quoteCollection(db,env,request.days,{now,signal:options.signal});
 const chosen=quote.targets.filter(t=>request.keys.includes(t.key));
 if(!chosen.length)return {started:[],requote:null,error:'Pick at least one platform to scrape.'};
 const blocked=chosen.find(t=>t.blocked);
 if(blocked)return {started:[],requote:quote,error:`${blocked.label}: ${blocked.blocked}`};
 const total=chosen.reduce((a,t)=>a+t.quoteUsd,0);
 if(total>request.acceptedTotalUsd+0.005)return {started:[],requote:quote,error:`The price changed to $${total.toFixed(2)} since you looked. Nothing was started; confirm the new price.`};
 if(quote.cycleSpentUsd===null)return {started:[],requote:quote,error:`This cycle's Apify spend is unknown (${quote.cycleSpentReason}), so nothing was started or charged.`};
 if(total>quote.cycleLeftUsd+1e-9)return {started:[],requote:quote,error:`$${total.toFixed(2)} is more than the $${quote.cycleLeftUsd.toFixed(2)} left in this billing cycle's Apify budget.`};
 const started:StartedRun[]=[];
 for(const t of chosen){
  const target=COLLECT_TARGETS.find(x=>x.key===t.key)!;
  const taskId=env[target.taskEnv]!.trim();
  const reservation=await reservePaidRun(db,env,{actor:target.label,maxChargeUsd:t.quoteUsd,now,ownerConfirmed:true});
  if(!reservation.ok){started.push({key:t.key,label:t.label,runId:null,quoteUsd:t.quoteUsd,error:reservation.reason});continue;}
  try{
   const saved=(await taskInput(taskId,token,options.signal)).input;
   const run=await startTaskRun(taskId,token,windowedInput(target,saved,request.days,t.expectedPosts,now),t.quoteUsd,options.signal);
   await db.prepare("INSERT OR REPLACE INTO daily_jobs (id,status,started_at,detail) VALUES (?,'running',?,?)")
    .bind('collect:'+run.id,now.toISOString(),JSON.stringify({target:t.key,days:request.days,quote_usd:t.quoteUsd})).run();
   started.push({key:t.key,label:t.label,runId:run.id,quoteUsd:t.quoteUsd,error:null});
  }catch(e){started.push({key:t.key,label:t.label,runId:null,quoteUsd:t.quoteUsd,error:e instanceof Error?e.message:'Apify refused the run'});}
 }
 return {started,requote:null,error:null};
}

const RUN_ID=/^[A-Za-z0-9]{8,32}$/;
export const TERMINAL=new Set(['SUCCEEDED','FAILED','ABORTED','TIMED-OUT','TIMED_OUT']);

/** Progress of runs this dashboard started. Only ids it recorded are read. */
export async function collectionStatus(db:D1Database,env:Env,runIds:string[],signal?:AbortSignal):Promise<RunState[]>{
 const token=env.APIFY_TOKEN;
 if(!token)throw new Error('Missing APIFY_TOKEN in the Worker environment.');
 const ids=[...new Set(runIds)].filter(id=>RUN_ID.test(id)).slice(0,COLLECT_TARGETS.length);
 const states:RunState[]=[];
 for(const id of ids){
  const known=await db.prepare('SELECT id FROM daily_jobs WHERE id=?').bind('collect:'+id).first();
  if(!known)continue;
  const state=await runState(id,token,signal);
  if(TERMINAL.has(state.status))await db.prepare("UPDATE daily_jobs SET status=?,finished_at=COALESCE(finished_at,?),detail=json_set(COALESCE(detail,'{}'),'$.usd',?) WHERE id=?")
   .bind(state.status==='SUCCEEDED'?'succeeded':'failed',state.finishedAt??new Date().toISOString(),state.usd,'collect:'+id).run();
  states.push(state);
 }
 return states;
}
