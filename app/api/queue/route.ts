import {env} from 'cloudflare:workers';
import {authorize} from '@/lib/auth';
import {QueueSaveError,saveQueue} from '@/lib/queue-save';
import {apiError,serve} from '@/lib/api';

/** The film list write. The rules live in lib/queue-save.ts, shared with the agent route. */
export async function POST(req:Request){return serve('/api/queue',req,async()=>{
 const denied=await authorize(req,env);if(denied)return denied;
 let body:unknown;
 try{body=await req.json();}catch{return apiError(400,'invalid_request','Invalid queue request');}
 await saveQueue(env.DB,body);
 return Response.json({ok:true});
// A refusal is the caller's to read; anything else is a server fault, logged by serve() and never echoed to the browser.
},{expose:e=>e instanceof QueueSaveError?{status:400,code:'refused'}:null,message:()=>'The film list could not be saved. The server log has the details.'});}
