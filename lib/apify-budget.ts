/**
 * Apify spend guard.
 *
 * A hard stop on every path that starts a paid actor, sitting in front of lib/transcripts.ts and
 * lib/decode-outside.ts rather than inside either of them, so both obey one rule instead of two. Two
 * gates, checked in order: a freeze that refuses every paid start outright until a date, and a
 * billing-cycle budget that survives the freeze. Everything here is a db read/write; nothing here
 * ever calls fetch, so a refusal costs nothing and reaches Apify never.
 */

/** One row per billing cycle, so `daily_jobs` (id,status,started_at,finished_at,detail) is reused rather than migrated. */
export type Cycle={start:Date;end:Date;key:string};

const pad=(n:number)=>String(n).padStart(2,'0');

/**
 * The Apify billing cycle containing `now`: it starts on the 6th at 00:00 UTC and runs to the next
 * 6th, exclusive. Sep 6 00:00Z through Oct 5 23:59:59Z is one cycle; Oct 6 00:00Z starts the next.
 */
export function billingCycle(now:Date|string=new Date()):Cycle{
 const d=now instanceof Date?now:new Date(now);
 const y=d.getUTCFullYear(),m=d.getUTCMonth(),day=d.getUTCDate();
 let startY=y,startM=m;
 if(day<6){startM=m-1;if(startM<0){startM=11;startY=y-1;}}
 const start=new Date(Date.UTC(startY,startM,6,0,0,0,0));
 let endY=startY,endM=startM+1;if(endM>11){endM=0;endY=startY+1;}
 const end=new Date(Date.UTC(endY,endM,6,0,0,0,0));
 return {start,end,key:`apify:cycle:${start.getUTCFullYear()}-${pad(start.getUTCMonth()+1)}-${pad(start.getUTCDate())}`};
}

/**
 * Every paid actor is refused until this instant, unless env overrides it. Set to the day after
 * the current Apify billing cycle closes, because this account is out of room until then.
 */
export const DEFAULT_FREEZE_UNTIL='2026-10-06T00:00:00Z';

/** The active freeze deadline, or null when APIFY_PAID_FREEZE_UNTIL explicitly turns it off. */
export function freezeUntilOf(env:Record<string,string|undefined>):string|null{
 const raw=env.APIFY_PAID_FREEZE_UNTIL;
 if(raw===''||raw==='off')return null;
 return typeof raw==='string'&&raw.trim()?raw.trim():DEFAULT_FREEZE_UNTIL;
}

/** True while `now` is still inside the freeze window. */
export function isPaidFrozen(env:Record<string,string|undefined>,now:Date|string=new Date()):boolean{
 const until=freezeUntilOf(env);
 if(!until)return false;
 const deadline=Date.parse(until);
 return Number.isFinite(deadline)&&(now instanceof Date?now.getTime():Date.parse(now))<deadline;
}

/**
 * What this cycle may spend in total. Env can lower it, never raise it past the hard ceiling. $10 by default,
 * sized so the Format radar's Instagram sweeps and the Decode finder's keyword sweeps both fit. Each of those also has its own smaller monthly cap inside this one.
 */
export const DEFAULT_CYCLE_BUDGET_USD=10.00;
const HARD_CYCLE_BUDGET_USD=10.00;
export function cycleBudgetUsd(env:Record<string,string|undefined>):number{
 const raw=env.APIFY_CYCLE_BUDGET_USD;
 const n=raw!==undefined&&raw.trim()!==''?Number(raw):NaN;
 return Math.min(Number.isFinite(n)&&n>0?n:DEFAULT_CYCLE_BUDGET_USD,HARD_CYCLE_BUDGET_USD);
}

/** What a single actor run may ask for. Env can lower it, never raise it past the hard ceiling. */
const HARD_RUN_MAX_USD=0.50;
export function runMaxUsd(env:Record<string,string|undefined>):number{
 const raw=env.APIFY_RUN_MAX_USD;
 const n=raw!==undefined&&raw.trim()!==''?Number(raw):NaN;
 return Math.min(Number.isFinite(n)&&n>0?n:0.25,HARD_RUN_MAX_USD);
}

export type Reservation={ok:true;charge:number}|{ok:false;reason:string};

/**
 * A feature's own sub-budget inside the cycle budget, kept as `<key>_usd` on the same cycle row, so one statement
 * checks and writes both totals and a refusal leaves nothing behind on either. `seedUsd` is what the feature had
 * reserved elsewhere before its total moved onto this row; it counts only while the row has no `<key>_usd` yet.
 */
export type Scope={key:string;capUsd:number;label:string;seedUsd?:number};
const SCOPE_KEY=/^[a-z][a-z_]{0,30}$/;
/** Float sums of tenths of a cent: a run that exactly fills a scope cap must fit it. */
const EPS=1e-9;
/** The scope's reserved total on a cycle row, its seed when the row has none yet, or null when the field is unreadable. */
export function scopeSpent(detail:string|null|undefined,key:string,seedUsd=0):number|null{
 try{const v=(JSON.parse(detail||'{}') as Record<string,unknown>)[key+'_usd'];if(v===undefined)return seedUsd;return typeof v==='number'&&Number.isFinite(v)&&v>=0?v:null;}catch{return null;}
}

/**
 * Reserve `maxChargeUsd` against this cycle's budget for one actor run, or refuse and reserve
 * nothing.
 *
 * Checked in order: the freeze (a flat no while the account waits out the current cycle), the
 * per-run ceiling (refused rather than silently shrunk, so a caller that wants more has to shrink
 * its own batch and ask again, instead of quietly buying less than it thinks it did), then the
 * cycle budget itself, reserved atomically with the same INSERT ... ON CONFLICT DO UPDATE ... WHERE
 * pattern lib/transcripts.ts's claimUnits uses, so two callers racing each other cannot both read
 * the same spent total and both win. A reservation is never given back: a timed-out request may
 * still have charged Apify credit, so refunding one here would license a retry loop against a
 * failing actor all cycle.
 */
export async function reservePaidRun(db:D1Database,env:Record<string,string|undefined>,options:{actor:string;maxChargeUsd:number;now?:Date;ownerConfirmed?:boolean;scope?:Scope}):Promise<Reservation>{
 const now=options.now??new Date();
 // The freeze exists to stop automation spending unattended. A scrape the owner started from the
 // dashboard, after reading its quoted price, is the one exception the owner asked for; it still
 // clears the per-run and per-cycle ceilings below, so confirming cannot spend past either.
 if(!options.ownerConfirmed&&isPaidFrozen(env,now)){
  const until=freezeUntilOf(env);
  return {ok:false,reason:`Apify paid runs are frozen until ${until}. Use saved datasets or free sources instead of starting "${options.actor}".`};
 }
 const runMax=runMaxUsd(env);
 if(!(options.maxChargeUsd>0))return {ok:false,reason:'Requested charge must be a positive USD amount.'};
 if(options.maxChargeUsd>runMax)return {ok:false,reason:`Requested charge $${options.maxChargeUsd.toFixed(2)} for "${options.actor}" exceeds the per-run ceiling of $${runMax.toFixed(2)}. Shrink the batch and try again.`};
 const charge=options.maxChargeUsd;
 const budget=cycleBudgetUsd(env);
 const {key}=billingCycle(now);
 const scope=options.scope;
 if(scope&&!SCOPE_KEY.test(scope.key))return {ok:false,reason:'Unknown spend scope.'};
 const seed=scope?.seedUsd??0,field=scope?`'$.${scope.key}_usd'`:'';
 // With a scope, the same statement also adds to the scope's total and refuses when it would pass the scope's cap.
 const sql="INSERT INTO daily_jobs (id,status,started_at,detail) VALUES (?,'running',?,"+(scope?`json_set(json_object('spent_usd',?,'runs',1),${field},?)`:"json_object('spent_usd',?,'runs',1)")+") "+
  "ON CONFLICT(id) DO UPDATE SET status='running',detail=json_set(daily_jobs.detail,'$.spent_usd',json_extract(daily_jobs.detail,'$.spent_usd')+?,'$.runs',json_extract(daily_jobs.detail,'$.runs')+1"+(scope?`,${field},COALESCE(json_extract(daily_jobs.detail,${field}),?)+?`:'')+") "+
  "WHERE json_extract(daily_jobs.detail,'$.spent_usd')+?<=?"+(scope?` AND COALESCE(json_extract(daily_jobs.detail,${field}),?)+?<=?`:'');
 const binds=scope?[key,now.toISOString(),charge,seed+charge,charge,seed,charge,charge,budget,seed,charge,scope.capUsd+EPS]:[key,now.toISOString(),charge,charge,charge,budget];
 for(let attempt=0;attempt<3;attempt++){
  const row=await db.prepare('SELECT detail FROM daily_jobs WHERE id=?').bind(key).first<{detail:string|null}>();
  // No row is a cycle with nothing reserved yet. A row whose total cannot be read is unknown spend, and unknown spend
  // must never read as $0 here: that would hand out the whole budget again.
  const spent=row?ledgerSpent(row.detail):0;
  if(spent===null)return {ok:false,reason:`This billing cycle's Apify spend record could not be read, so "${options.actor}" was not started. Nothing was charged.`};
  if(spent+charge>budget)return {ok:false,reason:`This billing cycle's Apify budget is $${budget.toFixed(2)}, with $${Math.max(0,budget-spent).toFixed(2)} left; a $${charge.toFixed(2)} run for "${options.actor}" does not fit. Use saved datasets or free sources, or wait for the next cycle.`};
  if(scope){
   const mine=scopeSpent(row?.detail,scope.key,seed);
   if(mine===null)return {ok:false,reason:`${scope.label}'s spend this cycle could not be read, so "${options.actor}" was not started. Nothing was charged.`};
   if(mine+charge>scope.capUsd+EPS)return {ok:false,reason:`${scope.label} has reserved $${mine.toFixed(2)} of its $${scope.capUsd.toFixed(2)} budget this cycle; "${options.actor}" at up to $${charge.toFixed(2)} does not fit. It was not started and nothing was charged.`};
  }
  const claim=await db.prepare(sql).bind(...binds).run();
  if(claim.meta.changes)return {ok:true,charge};
 }
 return {ok:false,reason:'Could not reserve this cycle’s Apify budget after repeated attempts; try again.'};
}

/** Add what Apify reported for a finished run to a scope's display total. Best effort: no cap ever reads this number. */
export async function noteScopeUsage(db:D1Database,now:Date,key:string,usageUsd:unknown):Promise<void>{
 if(!SCOPE_KEY.test(key)||typeof usageUsd!=='number'||!Number.isFinite(usageUsd)||usageUsd<0)return;
 try{await db.prepare(`UPDATE daily_jobs SET detail=json_set(detail,'$.${key}_usage_usd',COALESCE(json_extract(detail,'$.${key}_usage_usd'),0)+?) WHERE id=?`).bind(usageUsd,billingCycle(now).key).run();}catch{/* display only */}
}

/** The reserved total in a ledger row's detail, or null when the row holds no readable number. */
function ledgerSpent(detail:string|null):number|null{
 try{const v=(JSON.parse(detail||'{}') as {spent_usd?:unknown}).spent_usd;return typeof v==='number'&&Number.isFinite(v)&&v>=0?v:null;}catch{return null;}
}

/**
 * What this billing cycle has reserved so far. Read-only, for the budget line the dashboard shows and the scrape quote.
 * No row means nothing was reserved this cycle, a known $0. A failed read or an unreadable row is unknown: spent_usd is
 * null with the reason, never 0, so neither the Overview nor the scrape quote shows room the ledger cannot vouch for.
 */
export async function cycleSpend(db:D1Database,now:Date|string=new Date()):Promise<{spent_usd:number|null;runs:number|null;cycle:Cycle;reason:string|null}>{
 const cycle=billingCycle(now);
 let row:{detail:string|null}|null;
 try{row=await db.prepare('SELECT detail FROM daily_jobs WHERE id=?').bind(cycle.key).first<{detail:string|null}>();}
 catch{return {spent_usd:null,runs:null,cycle,reason:'the spend ledger could not be read'};}
 if(!row)return {spent_usd:0,runs:0,cycle,reason:null};
 const spent=ledgerSpent(row.detail);
 if(spent===null)return {spent_usd:null,runs:null,cycle,reason:'the spend ledger row is unreadable'};
 const runs=Number((JSON.parse(row.detail||'{}') as {runs?:unknown}).runs);
 return {spent_usd:spent,runs:Number.isFinite(runs)?runs:null,cycle,reason:null};
}
