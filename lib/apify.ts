// Minimal Apify REST client for the Worker. The sync path is read-only: it reads the last SUCCEEDED run
// of a saved task and pages that run's dataset, so a sync cannot spend money. The paid starts (a saved
// task for lib/collect.ts, an actor for the transcript and outside-search paths) live here too, so every
// Apify call shares one error mapping: a 401 always reads as the dead-key message from lib/apify-key.ts.
import {apifyHttpError} from './apify-key.ts';
const API='https://api.apify.com/v2';
export const PAGE_SIZE=100;
export const MAX_ROWS=500;

const headers=(token:string)=>({Authorization:`Bearer ${token}`,Accept:'application/json'});

/** `id` is the run's own id, which is what lets the sync tell a run it already ingested from a new one. */
export type LastRun={id:string|null;datasetId:string;keyValueStoreId:string|null;startedAt:string|null;finishedAt:string|null};

type RunData={id?:string;defaultDatasetId?:string;defaultKeyValueStoreId?:string;startedAt?:string;finishedAt?:string;usageTotalUsd?:number};
/** The last succeeded run's record as Apify returns it; null when the task has never run (404). Read by the sync and the quote. */
async function lastSucceededData(taskId:string,token:string,signal?:AbortSignal):Promise<RunData|null>{
 const r=await fetch(`${API}/actor-tasks/${encodeURIComponent(taskId)}/runs/last?status=SUCCEEDED`,{headers:headers(token),signal});
 if(r.status===404)return null;
 if(!r.ok)throw new Error(apifyHttpError(r.status,`Apify task ${taskId} returned HTTP ${r.status}`));
 return (await r.json() as {data?:RunData}).data??null;
}

/** Last successful run of a saved task, or null when the task has never succeeded. */
export async function lastSucceededRun(taskId:string,token:string,signal?:AbortSignal):Promise<LastRun|null>{
 const data=await lastSucceededData(taskId,token,signal);
 const datasetId=data?.defaultDatasetId;
 if(!datasetId)return null;
 return {id:data?.id??null,datasetId,keyValueStoreId:data?.defaultKeyValueStoreId??null,startedAt:data?.startedAt??null,finishedAt:data?.finishedAt??null};
}

/** A dataset's metadata, or null when Apify will not give it: both callers treat a missing figure as unknown. */
async function datasetInfo(datasetId:string,token:string,signal?:AbortSignal):Promise<{modifiedAt?:string;itemCount?:number}|null>{
 const r=await fetch(`${API}/datasets/${encodeURIComponent(datasetId)}`,{headers:headers(token),signal});
 if(!r.ok)return null;
 return (await r.json() as {data?:{modifiedAt?:string;itemCount?:number}}).data??{};
}

/** Dataset metadata, used for the collection timestamp when reading a pinned dataset. */
export async function datasetModifiedAt(datasetId:string,token:string,signal?:AbortSignal):Promise<string|null>{
 return (await datasetInfo(datasetId,token,signal))?.modifiedAt??null;
}

/** Pages a dataset up to MAX_ROWS. Stops early on a short page. */
export async function datasetItems(datasetId:string,token:string,cap=MAX_ROWS,signal?:AbortSignal):Promise<unknown[]>{
 const rows:unknown[]=[];
 for(let offset=0;offset<cap;offset+=PAGE_SIZE){
  const limit=Math.min(PAGE_SIZE,cap-offset);
  const r=await fetch(`${API}/datasets/${encodeURIComponent(datasetId)}/items?clean=true&limit=${limit}&offset=${offset}`,{headers:headers(token),signal});
  if(!r.ok)throw new Error(apifyHttpError(r.status,`Apify dataset ${datasetId} returned HTTP ${r.status}`));
  const page=await r.json() as unknown[];
  if(!Array.isArray(page)||!page.length)break;
  rows.push(...page);
  if(page.length<limit)break;
 }
 return rows;
}

/**
 * A saved task's input.
 *
 * The competitor tasks keep both their profile list (`startUrls`) and their item ceiling
 * (`maxItems`) in the input, so the two are always read and written together. Writing one without
 * the other is exactly how a profile gets added to a task that then starves the profiles after it.
 */
export type TaskInput={name:string|null;input:Record<string,unknown>;startUrls:string[];maxItems:number|null};

export async function taskInput(taskId:string,token:string,signal?:AbortSignal):Promise<TaskInput>{
 const r=await fetch(`${API}/actor-tasks/${encodeURIComponent(taskId)}`,{headers:headers(token),signal});
 if(r.status===404)throw new Error(`Apify task ${taskId} does not exist, or this token cannot see it.`);
 if(!r.ok)throw new Error(apifyHttpError(r.status,`Apify task ${taskId} returned HTTP ${r.status}`));
 const body=await r.json() as {data?:{name?:string;input?:Record<string,unknown>}};
 const input=(body.data?.input??{}) as Record<string,unknown>;
 return {name:body.data?.name??null,input,startUrls:startUrlList(input),maxItems:maxItemsOf(input)};
}

/**
 * A TikTok task on clockworks/tiktok-profile-scraper lists bare usernames under `profiles` and
 * limits each profile separately (`resultsPerPage`), instead of `startUrls` plus one shared
 * `maxItems`. Everything below reads and writes both shapes, so the competitor form keeps working.
 */
const byProfile=(input:Record<string,unknown>)=>Array.isArray(input.profiles);
const tiktokUrl=(handle:string)=>`https://www.tiktok.com/@${handle.replace(/^@/,'')}`;
const handleOfUrl=(url:string)=>(url.match(/@([^/?#]+)/)?.[1]??url.replace(/\/+$/,'').split('/').pop()??'').toLowerCase();

/** Start URLs as plain strings. Some actors take strings, some take `{url}` objects; both are read. */
export const startUrlList=(input:Record<string,unknown>):string[]=>
 byProfile(input)?(input.profiles as unknown[]).map(h=>String(h??'')).filter(Boolean).map(tiktokUrl):
 Array.isArray(input.startUrls)?input.startUrls.map(u=>typeof u==='string'?u:String((u as {url?:unknown})?.url??'')).filter(Boolean):[];

/** The shared ceiling. A per-profile task has none, so it cannot starve its later profiles. */
export const maxItemsOf=(input:Record<string,unknown>):number|null=>
 !byProfile(input)&&typeof input.maxItems==='number'&&Number.isFinite(input.maxItems)?input.maxItems:null;

/** Apply a shared ceiling only to a task that has one; a per-profile task is left as it is. */
export const withCap=(input:Record<string,unknown>,cap:number|null):Record<string,unknown>=>byProfile(input)||cap===null?input:{...input,maxItems:cap};

/**
 * Put a URL into a task's start list without changing the shape of the entries already there.
 * An actor configured with `{url}` objects rejects a bare string, and the failure is a run that
 * scrapes nothing rather than an error anyone sees.
 */
export function withStartUrl(input:Record<string,unknown>,url:string):Record<string,unknown>{
 if(byProfile(input)){const handle=handleOfUrl(url);const list=(input.profiles as unknown[]).map(String);return list.some(h=>h.toLowerCase()===handle)?{...input}:{...input,profiles:[...list,handle]};}
 const existing=Array.isArray(input.startUrls)?input.startUrls:[];
 if(startUrlList(input).some(u=>u.replace(/\/+$/,'')===url.replace(/\/+$/,'')))return {...input};
 const asObjects=existing.length>0&&typeof existing[0]==='object';
 return {...input,startUrls:[...existing,asObjects?{url}:url]};
}

/** Drop a URL from a task's start list. Collected posts are never touched by this. */
export function withoutStartUrl(input:Record<string,unknown>,url:string):Record<string,unknown>{
 if(byProfile(input)){const handle=handleOfUrl(url);return {...input,profiles:(input.profiles as unknown[]).map(String).filter(h=>h.toLowerCase()!==handle)};}
 const existing=Array.isArray(input.startUrls)?input.startUrls:[];
 const same=(entry:unknown)=>(typeof entry==='string'?entry:String((entry as {url?:unknown})?.url??'')).replace(/\/+$/,'')===url.replace(/\/+$/,'');
 return {...input,startUrls:existing.filter(e=>!same(e))};
}

/**
 * Replace a saved task's input. The only write this client makes, and it still starts nothing:
 * changing a task input costs nothing until the task's own schedule next fires.
 */
export async function putTaskInput(taskId:string,token:string,input:Record<string,unknown>,signal?:AbortSignal):Promise<void>{
 const r=await fetch(`${API}/actor-tasks/${encodeURIComponent(taskId)}/input`,{method:'PUT',headers:{...headers(token),'Content-Type':'application/json'},body:JSON.stringify(input),signal});
 if(!r.ok)throw new Error(apifyHttpError(r.status,`Apify refused the new input for task ${taskId}: HTTP ${r.status}`));
}

/**
 * The input a finished run actually used, read from that run's own key-value store.
 *
 * The task's current input is the wrong number to judge a past run by: raising the ceiling is the
 * fix for starvation, so reading the ceiling as it is now would make the detector go quiet exactly
 * when someone has just raised it, and would call a truncated run healthy.
 */
export async function runInput(keyValueStoreId:string,token:string,signal?:AbortSignal):Promise<{maxItems:number|null;profiles:number}|null>{
 try{
  const r=await fetch(`${API}/key-value-stores/${encodeURIComponent(keyValueStoreId)}/records/INPUT`,{headers:headers(token),signal});
  if(!r.ok)return null;
  const input=await r.json() as Record<string,unknown>;
  if(!input||typeof input!=='object')return null;
  return {maxItems:maxItemsOf(input),profiles:startUrlList(input).length};
 }catch{return null;}
}

/**
 * Start a saved task, the one call in this client that spends money. Only lib/collect.ts calls
 * it, after the owner confirmed a quote and lib/apify-budget.ts reserved it. `maxTotalChargeUsd`
 * is Apify's own hard stop for pay-per-event actors, so a run that finds more posts than the quote
 * assumed ends early instead of billing past the number the owner agreed to.
 */
export async function startTaskRun(taskId:string,token:string,input:Record<string,unknown>,maxTotalChargeUsd:number,signal?:AbortSignal):Promise<{id:string;status:string}>{
 const r=await fetch(`${API}/actor-tasks/${encodeURIComponent(taskId)}/runs?maxTotalChargeUsd=${maxTotalChargeUsd.toFixed(2)}`,{method:'POST',headers:{...headers(token),'Content-Type':'application/json'},body:JSON.stringify(input),signal});
 const body=await r.json().catch(()=>({})) as {data?:{id?:string;status?:string};error?:{message?:string}};
 if(!r.ok||!body.data?.id)throw new Error(apifyHttpError(r.status,body.error?.message||`Apify refused to start task ${taskId}: HTTP ${r.status}`));
 return {id:body.data.id,status:body.data.status??'READY'};
}

export type RunState={id:string;status:string;usd:number|null;items:number|null;finishedAt:string|null};

/** One run's progress. Free: a read of run metadata, not of its dataset. */
export async function runState(runId:string,token:string,signal?:AbortSignal):Promise<RunState>{
 const r=await fetch(`${API}/actor-runs/${encodeURIComponent(runId)}`,{headers:headers(token),signal});
 if(!r.ok)throw new Error(apifyHttpError(r.status,`Apify run ${runId} returned HTTP ${r.status}`));
 const d=(await r.json() as {data?:{status?:string;usageTotalUsd?:number;finishedAt?:string|null;chargedEventCounts?:Record<string,number>}}).data??{};
 const counts=d.chargedEventCounts??{};
 const items=counts.result??counts['apify-default-dataset-item']??null;
 return {id:runId,status:d.status??'UNKNOWN',usd:typeof d.usageTotalUsd==='number'?d.usageTotalUsd:null,items:typeof items==='number'?items:null,finishedAt:d.finishedAt??null};
}

/**
 * What the task's last successful run cost per row returned. Measured rather than hard-coded, so a
 * price change or a paid add-on (YouTube's date filter bills per video) shows up in the next quote.
 */
export async function lastRunUnitCost(taskId:string,token:string,signal?:AbortSignal):Promise<{perItem:number;items:number}|null>{
 // A quote with no measured price falls back to the configured one, so any failure here is "unknown", never an error.
 const d=await lastSucceededData(taskId,token,signal).catch(()=>null);
 if(!d?.defaultDatasetId||typeof d.usageTotalUsd!=='number')return null;
 const ds=await datasetInfo(d.defaultDatasetId,token,signal);
 if(!ds)return null;
 const items=ds.itemCount??0;
 return items>0?{perItem:d.usageTotalUsd/items,items}:null;
}

/* ---------------------------------------------------------------- paid actor runs */

/** Doubled, so a price drift or a slow item cannot abort a run that was correctly sized. */
export const CHARGE_MARGIN=2;
/**
 * The one ceiling rule for a paid actor run: the measured price per item, times the items, times the margin, rounded up
 * to a tenth of a cent and never under `floorUsd`. The transcript and outside-search paths each keep their own price and
 * floor and call this, so the rule cannot drift between them.
 */
export const chargeFor=(perItemUsd:number,items:number,floorUsd:number):number=>
 Math.max(floorUsd,Math.ceil(Math.max(1,items)*perItemUsd*CHARGE_MARGIN*1000)/1000);

export type ActorRun={id:string;status:string;defaultDatasetId:string;usageTotalUsd?:number};
export type ActorRunOptions={
 /** Apify's own hard money stop for the run. */
 maxChargeUsd:number;
 /** The dataset read limit; it must cover the whole request or a large run silently returns its first page. */
 items:number;
 /** Seconds Apify lets the run go before it times it out. */
 runTimeoutSecs:number;
 /** Our wall-clock budget for the start, the waits and the read together. */
 timeoutMs:number;
 /** How many 60-second waits for a run that has not finished. */
 waits:number;
 signal?:AbortSignal;
 /** The errors a caller words for its own path: a pending run and a run with no dataset. */
 pending:string;noDataset:string;
};
const TERMINAL=new Set(['SUCCEEDED','FAILED','ABORTED','TIMED-OUT']);

/**
 * Start an actor, wait for it, and read its dataset: the one place in the app an actor is started. The caller must
 * already hold its claim and its budget reservation. The run is reported through `onStarted` before any wait, because a
 * request that times out after the start may still have been charged, and the run id is what recovers its results.
 */
export async function runActorForRows(actor:string,input:unknown,token:string,o:ActorRunOptions,onStarted?:(run:ActorRun)=>Promise<void>):Promise<{rows:unknown[];run:ActorRun}>{
 const bounded=o.signal?AbortSignal.any([o.signal,AbortSignal.timeout(o.timeoutMs)]):AbortSignal.timeout(o.timeoutMs);
 const request=async(path:string,body?:unknown)=>{
  const response=await fetch(API+'/'+path,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',Accept:'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:bounded});
  // Typed to what is read below; a null body fails at `.data` exactly as it did when this was `any`.
  const data=await response.json() as {error?:{type?:unknown};data:ActorRun};
  if(!response.ok){const reason=String(data?.error?.type||'request-failed').replaceAll(token,'[redacted]').slice(0,100);throw new Error(apifyHttpError(response.status,`Apify actor ${actor} returned HTTP ${response.status}: ${reason}`));}
  return data;
 };
 // The sync-output endpoint throws away partial datasets when a charge ceiling aborts a run, so the run is started,
 // its id kept, and its paid results read even after an abort.
 let run=(await request(`acts/${actor}/runs?timeout=${o.runTimeoutSecs}&maxTotalChargeUsd=${o.maxChargeUsd}`,input)).data as ActorRun;
 if(!run?.id)throw new Error('Apify returned no run ID');
 await onStarted?.(run);
 for(let attempt=0;!TERMINAL.has(run.status)&&attempt<o.waits;attempt++)run=(await request(`actor-runs/${encodeURIComponent(run.id)}?waitForFinish=60`)).data;
 if(!TERMINAL.has(run.status))throw new Error(o.pending);
 if(!run.defaultDatasetId)throw new Error(o.noDataset);
 const rows=await request(`datasets/${encodeURIComponent(run.defaultDatasetId)}/items?clean=true&limit=${o.items}`);
 return {rows:Array.isArray(rows)?rows:[],run};
}
