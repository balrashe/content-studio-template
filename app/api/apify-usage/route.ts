import {env} from 'cloudflare:workers';
import {authorize} from '@/lib/auth';
import {apifyLine,apifyUsage} from '@/lib/apify-usage';
import {serve} from '@/lib/api';

/** Read only: this cycle's Apify spend, cached ten minutes. It never starts an actor. */
export async function GET(req:Request){return serve('/api/apify-usage',req,async()=>{
 const denied=await authorize(req,env);if(denied)return denied;
 const usage=await apifyUsage(env.DB,env as unknown as Record<string,string|undefined>);
 return Response.json({...usage,line:apifyLine(usage)});
},{message:()=>'Apify usage unavailable. The server log has the details.'});}
