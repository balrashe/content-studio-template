import {env} from 'cloudflare:workers';
import {storedSponsorship,type SponsorCheck} from '@/lib/transcripts';
import {sponsorSignal} from '@/lib/sponsored';
import {beatsFromSegments} from '@/lib/beats';
import {lookupLink} from '@/lib/link-lookup';
import {authorize} from '@/lib/auth';
import {apiError,serve} from '@/lib/api';

const sponsored:SponsorCheck=post=>sponsorSignal(post.raw).reason??storedSponsorship(post);

/**
 * Look up one pasted Instagram or TikTok video link: `{"url":"…"}`.
 *
 * Can spend money (about half a cent) when the link is new, so it sits behind the owner check and
 * lib/link-lookup.ts reuses the drawer's daily on-demand ledger and the Apify budget guard. A refusal
 * is `{post,reason}` with HTTP 200, like /api/transcribe: declining is an answer, not a fault.
 */
export async function POST(req:Request){return serve('/api/lookup',req,async()=>{
 const denied=await authorize(req,env);if(denied)return denied;
 const body=await req.json().catch(()=>({})) as {url?:unknown};
 if(typeof body.url!=='string'||!body.url.trim())return apiError(400,'invalid_request','Paste a video link first.');
 const result=await lookupLink(env.DB,env as unknown as Record<string,string|undefined>,body.url,{sponsored,beats:beatsFromSegments});
 // lib/link-lookup.ts writes these sentences for the owner (missing key, Apify refusal, unsupported link); they stay verbatim.
 if(result.error&&!result.post){const missingKey=result.error.startsWith('Missing APIFY_TOKEN');return apiError(missingKey?503:502,missingKey?'not_configured':'upstream',result.error,{post:null,source:null,reason:null});}
 return Response.json(result,{status:200});
},{extra:{post:null,source:null,reason:null},message:()=>'Lookup failed. The server log has the details.'});}
