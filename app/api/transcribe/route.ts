import {env} from 'cloudflare:workers';
import {TRANSCRIPT_LIMIT,storedSponsorship,transcribeBacklog,transcribeOne,transcribeOutliers,type SponsorCheck} from '@/lib/transcripts';
import {sponsorSignal} from '@/lib/sponsored';
import {beatsFromSegments} from '@/lib/beats';
import {transcribeInput} from '@/lib/validation';
import {authorize} from '@/lib/auth';
import {serve} from '@/lib/api';

/**
 * The live sponsorship check the run refuses candidates with. lib/transcripts.ts cannot import
 * lib/sponsored.ts itself, so the route supplies it: the raw source record is read first because
 * rows collected before ingest stored a verdict have nothing else to go on.
 */
const sponsored:SponsorCheck=post=>sponsorSignal(post.raw).reason??storedSponsorship(post);

/**
 * The batch failure shape, kept identical across both modes so one caller can read either.
 * `request_id` and `phase` are additive: they let a failure on screen be matched to a log line and
 * say which step it died in, without changing any field a caller already reads.
 */
const failed=(error:string,request_id?:string,phase?:string)=>({ran:false,attempted:0,transcribed:0,deferred:0,skipped:[],failures:[],error,...(request_id?{request_id,phase}:{})});
/** The same shape as an apiError() body, for the exits that build `failed` themselves: `code` joins the stable core. */
const failedWith=(code:string,error:string,request_id:string,phase:string)=>({...failed(error,request_id,phase),code});

/**
 * Transcribe competitor posts that still have no script.
 *
 * This is the one route that starts Apify actors, so it spends money on every call. Two modes:
 *
 * `{"post_id":"instagram:123"}` transcribes that one post because the owner asked for it, whether
 * or not it is an outlier. The batch rule below could never reach most of the library — 477 of the
 * 514 competitor posts are not outliers — and "I am looking at this post and I want its script" is
 * a better reason to spend a tenth of a cent than any computed ratio. Refusals come back as
 * `{ran:false,reason}` with HTTP 200, because declining to pay to transcribe an ad is an answer,
 * not a fault, and the dashboard shows the sentence as written.
 *
 * `{"mode":"backlog"}` buys scripts for every post still missing one, oldest first, in chunks,
 * resumably. The owner asked for full coverage rather than a curated sample, because the scripts
 * go to a person who reads them to work out what made a video land, and a video that flopped is
 * evidence too. A second run buys only what is still missing, so running it twice is safe.
 *
 * No body, or `{"limit":n}`, runs the nightly batch instead: at most TRANSCRIPT_LIMIT new
 * transcripts, one actor run per platform, ranked by evidence. The daily job calls it after the
 * metrics sync, once the day's outliers are known. `limit` only ever narrows a run.
 *
 * All three modes share the refusal rules, the hook and beat derivation, the compare-and-swap
 * write and one daily spend ledger. Only the selection differs.
 *
 * Owner only, like /api/scrape: this is deliberately not a machine path in lib/auth.ts, because
 * every mode spends and a bearer token must never be able to spend. `TRANSCRIPTS_ENABLED` gates
 * the batch and backlog modes here exactly as it gates the cron in lib/automation.ts, so turning
 * automatic buying off cannot be undone by calling the route. The single-post mode is your
 * own "Buy transcript" click on one post the owner is looking at, so the flag does not apply to it; the
 * daily ledger and the Apify budget guard still do.
 */
export async function POST(req:Request){
 // The Cloudflare ray id when there is one, so the page, the log and Cloudflare's own dashboard all
 // name the same request; a random id otherwise (local dev, tests).
 const request_id=req.headers.get('cf-ray')??crypto.randomUUID().slice(0,8);
 let phase='authorize';
 // Every exit goes through here so an unexpected throw is still JSON. The page reads the body to
 // tell a refusal from a fault, and an HTML error page from the platform gives it nothing to read.
 const out=(body:unknown,status:number)=>Response.json(body,{status,headers:{'x-request-id':request_id,'Cache-Control':'no-store'}});
 // serve() logs the request id and the step beside the outcome, so the sentence on screen, which no longer carries the
 // error's own text, still leads straight to the log line that does.
 return serve('/api/transcribe',req,async()=>{
  const denied=await authorize(req,env);if(denied)return denied;
  phase='parse';
  const body=req.headers.get('content-length')==='0'?{}:await req.json().catch(()=>({}));
  const parsed=transcribeInput.safeParse(body??{});
  if(!parsed.success)return out({error:parsed.error.issues.map(x=>x.path.join('.')+': '+x.message).join('\n'),code:'invalid_request',request_id,phase},400);
  const single=parsed.data.mode!=='backlog'&&!!parsed.data.post_id;
  if(!single&&(env as unknown as Record<string,string|undefined>).TRANSCRIPTS_ENABLED!=='1')return out(failedWith('disabled','Batch transcription is off (TRANSCRIPTS_ENABLED is not 1). Nothing was bought. Single posts can still be bought from the post drawer.',request_id,'disabled'),403);
  const options={sponsored,beats:beatsFromSegments,phase:(name:string)=>{phase=name;}};
  if(parsed.data.mode==='backlog'){
   phase='backlog';
   const backlog=await transcribeBacklog(env.DB,env as unknown as Record<string,string|undefined>,{limit:parsed.data.limit,chunk:parsed.data.chunk,sponsored,beats:beatsFromSegments});
   if(backlog.error&&!backlog.ran)return out(failedWith('unavailable',backlog.error,request_id,phase),503);
   return out(backlog,200);
  }
  if(parsed.data.post_id){
   const one=await transcribeOne(env.DB,env as unknown as Record<string,string|undefined>,parsed.data.post_id,options);
   // A missing token is the one condition that leaves nothing running and nothing spent, so it is
   // the one that reports unavailable rather than broken, exactly as the batch mode does.
   if(one.error){const missingKey=one.error.startsWith('Missing APIFY_TOKEN');return out(failedWith(missingKey?'not_configured':'transcribe_failed',one.error,request_id,phase),missingKey?503:500);}
   return out({ran:one.ran,transcribed:one.transcribed,post:one.post,reason:one.reason,error:null},200);
  }
  phase='nightly';
  const result=await transcribeOutliers(env.DB,env as unknown as Record<string,string|undefined>,{limit:parsed.data.limit??TRANSCRIPT_LIMIT,sponsored,beats:beatsFromSegments});
  return result.error&&!result.ran?out({...result,code:'unavailable'},503):out(result,200);
 },{
  // An unexpected throw: the step and request id reach the page, the error's own text (SQL, upstream bodies) only the log.
  extra:()=>failed('',request_id,phase),
  message:()=>`Transcription failed (step: ${phase}, request ${request_id}). The server log has the details.`,
  headers:()=>({'x-request-id':request_id}),
  notes:()=>({request_id,phase})
 });
}
