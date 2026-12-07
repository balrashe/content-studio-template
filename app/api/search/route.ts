import {env} from 'cloudflare:workers';
import {authorize} from '@/lib/auth';
import {apiError,serve} from '@/lib/api';
import {MAX_QUERY,search} from '@/lib/search';

/**
 * The workspace search box: posts and creators matching `?q=`, grouped, with the matched words. Owner only, read-only and
 * free; it reads stored rows and never starts an actor, a model call or a purchase. The ingest token is not accepted here:
 * authorize() admits it only for POSTs to the collection endpoints. Failures use the shared {error, code} shape: a missing
 * table is db_missing with the migration sentence, anything else a logged generic 500.
 */
export async function GET(req:Request){return serve('/api/search',req,async()=>{
 const denied=await authorize(req,env);if(denied)return denied;
 const q=new URL(req.url).searchParams.get('q');
 if(q!==null&&q.length>MAX_QUERY*4)return apiError(400,'invalid_request','Search text is too long.');
 const started=Date.now(),result=await search(env.DB,q);
 return Response.json({...result,tookMs:Date.now()-started},{headers:{'Cache-Control':'private, no-store'}});
},{missing:'Search is unavailable. Check the private database migrations.'});}
