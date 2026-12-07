import {env} from 'cloudflare:workers';
import {authorize} from '@/lib/auth';
import {addToFilm,dismiss,formatsConfig,sweepNow,SweepBusyError} from '@/lib/new-formats';
import {readFormats} from '@/lib/new-formats-read';
import {instagramEstimate,quoteMatches} from '@/lib/formats-instagram';
import {readKnownPosts} from '@/lib/decode-outside';
import {watchlistOf} from '@/lib/automation';
import {QueueSaveError,saveQueue} from '@/lib/queue-save';
import {ApiError,apiOk,readJson,serve} from '@/lib/api';

/**
 * The New formats tab. GET reads what the sweeps stored: free, D1 only. POST is owner-only, as every
 * non-GET is (lib/auth.ts admits a bearer token only on /api/import and /api/sync), and takes
 * {action:'sweep'} (the default: the Sweep now button), {action:'dismiss',id} or {action:'film',id}.
 * A sweep spends free YouTube quota inside the cap it shares with Hot now, then at most the per-tick
 * Jev and Claude calls. One sweep runs at a time (the sweep lock in lib/new-formats.ts): a second press while one
 * runs is a 409 `busy` before anything is read or bought.
 *
 * Instagram is the one paid part. A sweep buys it only when the body carries `instagram_max_usd` equal to
 * the worst-case price the page quoted (the same confirm-the-quote rule as POST /api/scrape): a missing
 * figure sweeps YouTube only, and a figure that no longer matches is refused before anything is bought.
 * A bearer token never reaches this handler, so it can never spend; with the deploy switch off the
 * Instagram half is skipped with a plain reason and the rest of the sweep still runs.
 */
const environment=env as unknown as Record<string,string|undefined>;
const VIDEO_ID=/^[\w-]{6,20}$/;

export async function GET(req:Request){return serve('/api/formats',req,async()=>{const denied=await authorize(req,env);if(denied)return denied;
 return apiOk({...await readFormats(env.DB,environment,new Date(),formatsConfig),error:null});
},{missing:'Unable to read New formats. Run npm run db:init to apply the migrations.',extra:{groups:[],videos:[],health:null}});}

export async function POST(req:Request){return serve('/api/formats',req,async()=>{const denied=await authorize(req,env);if(denied)return denied;
 const text=await req.text();
 const body=(text.trim()?await readJson(new Request(req.url,{method:'POST',body:text})):{}) as {action?:unknown;id?:unknown;instagram_max_usd?:unknown};
 const action=body.action??'sweep';
 if(action==='dismiss'||action==='film'){
  if(typeof body.id!=='string'||!VIDEO_ID.test(body.id))throw new ApiError(400,'invalid_request','Pick a video to '+(action==='film'?'add to the film list':'dismiss')+'.');
  if(action==='dismiss'){await dismiss(env.DB,body.id);return apiOk({ok:true,error:null});}
  const saved=await addToFilm(env.DB,body.id,saveQueue);
  if(!saved)throw new ApiError(404,'not_found','That video is no longer stored. Run a sweep and try again.');
  return apiOk({ok:true,post_id:saved.post_id,error:null});
 }
 if(action!=='sweep')throw new ApiError(400,'invalid_request','Unknown action.');
 const wantsInstagram=body.instagram_max_usd!==undefined&&body.instagram_max_usd!==null;
 if(wantsInstagram&&!quoteMatches(body.instagram_max_usd,instagramEstimate(formatsConfig.instagram,formatsConfig.every_days).total_usd))
  throw new ApiError(409,'quote_changed','The Instagram price changed since this page loaded. Nothing was swept or charged. Reload the page and press Sweep now again.');
 // Two actor runs need longer than the free sweep; the label pass after them is bounded per call either way.
 const health=await sweepNow(env.DB,environment,new Date(),{signal:AbortSignal.timeout(wantsInstagram?170000:80000),instagram:wantsInstagram?'owner':undefined,watchlist:()=>watchlistOf(env.DB),collected:()=>readKnownPosts(env.DB)});
 return apiOk({health,error:null});
},{expose:e=>e instanceof QueueSaveError?{status:400,code:'refused'}:e instanceof SweepBusyError?{status:409,code:'busy'}:null,extra:{health:null}});}
