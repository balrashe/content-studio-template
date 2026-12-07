import {env} from 'cloudflare:workers';
import {COLLECT_RANGES,collectionStatus,quoteCollection,startCollection} from '@/lib/collect';
import {authorize} from '@/lib/auth';
import {apiError,apifyExposed,serve} from '@/lib/api';

type Env=Record<string,string|undefined>;
const e=()=>env as unknown as Env;
const range=(v:unknown)=>COLLECT_RANGES.includes(Number(v) as typeof COLLECT_RANGES[number])?Number(v):null;
const fail=(error:string)=>apiError(400,'invalid_request',error);
/** Apify's own refusals (bad key, missing task) are your to act on, so they reach the dialog; anything else is generic. */
const apify=apifyExposed;

/**
 * Owner-only paid scrape. Named /api/scrape because tracker blocklists drop POSTs to /api/collect.
 * Not a machine path in lib/auth.ts on purpose: a bearer token must never
 * be able to spend, only the signed-in owner who read the price.
 *
 * GET ?days=7        price each task for that window (free: reads run metadata only)
 * GET ?runs=a,b      progress of runs this dashboard started (free)
 * POST {days,keys,acceptedTotalUsd}   start the chosen tasks, capped at their quotes
 */
export async function GET(req:Request){return serve('/api/scrape',req,async()=>{
 const denied=await authorize(req,env);if(denied)return denied;
 const url=new URL(req.url);
 const runs=url.searchParams.get('runs');
 if(runs!==null)return Response.json({runs:await collectionStatus(env.DB,e(),runs.split(','))},{headers:{'Cache-Control':'no-store'}});
 const days=range(url.searchParams.get('days')??7);
 if(!days)return fail(`Range must be one of ${COLLECT_RANGES.join(', ')} days.`);
 return Response.json(await quoteCollection(env.DB,e(),days),{headers:{'Cache-Control':'no-store'}});
},{expose:apify,message:()=>'Quote failed. The server log has the details.'});}

export async function POST(req:Request){return serve('/api/scrape',req,async()=>{
 const denied=await authorize(req,env);if(denied)return denied;
 const body=await req.json().catch(()=>null) as {days?:unknown;keys?:unknown;acceptedTotalUsd?:unknown}|null;
 const days=range(body?.days);
 const keys=Array.isArray(body?.keys)?body.keys.filter((k):k is string=>typeof k==='string'):[];
 const accepted=Number(body?.acceptedTotalUsd);
 if(!days)return fail(`Range must be one of ${COLLECT_RANGES.join(', ')} days.`);
 if(!Number.isFinite(accepted)||accepted<=0)return fail('Confirm the quoted price before scraping.');
 const result=await startCollection(env.DB,e(),{days,keys,acceptedTotalUsd:accepted});
 // A refusal (price changed, over budget, nothing startable) stays 409: the dialog reads `requote` and `error` from it.
 if(result.error)return apiError(409,'refused',result.error,result as unknown as Record<string,unknown>);
 return Response.json(result,{status:200,headers:{'Cache-Control':'no-store'}});
},{expose:apify,message:()=>'Scrape failed. The server log has the details.'});}
