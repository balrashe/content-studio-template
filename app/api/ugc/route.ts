import {env} from 'cloudflare:workers';
import {z} from 'zod';
import {authorize} from '@/lib/auth';
import {deletePayment,logPayment,readUgc,syncUgc} from '@/lib/ugc';
import {apiError,serve} from '@/lib/api';

/** The UGC accounts page. Its own route so client accounts never travel inside /api/data. */
export async function GET(req:Request){return serve('/api/ugc',req,async()=>{const denied=await authorize(req,env);if(denied)return denied;
 return Response.json(await readUgc(env.DB),{headers:{'Cache-Control':'no-store'}});
},{missing:'Unable to read UGC accounts. Check the private database migrations.',extra:{accounts:[],clients:[],payments:[],window_days:30},message:()=>'Unable to read UGC accounts. The server log has the details.'});}

const paymentInput=z.object({action:z.literal('log_payment'),client:z.string().min(1).max(60),paid_on:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),amount_usd:z.number().positive().max(1_000_000),amount_cad:z.number().positive().max(1_500_000).nullable().optional(),note:z.string().max(500).nullable().optional(),post_ids:z.array(z.string().max(200)).max(200).optional()});

/**
 * `{"action":"log_payment",...}` records money received from a client. No body, `{}` or `{"action":"refresh"}` refreshes
 * every connected UGC account from OneUp now, which is free with the plan. Anything else is refused before the refresh runs:
 * a broken body used to be read as "refresh" and ran the whole 7 s OneUp read.
 */
export async function POST(req:Request){return serve('/api/ugc',req,async()=>{const denied=await authorize(req,env);if(denied)return denied;
 const text=await req.text().catch(()=>'');let body:{action?:unknown}|null=null;
 if(text.trim()){try{body=JSON.parse(text);}catch{return apiError(400,'invalid_request','The request body is not valid JSON.');}}
 if(body!==null&&(typeof body!=='object'||Array.isArray(body)))return apiError(400,'invalid_request','Send a JSON object, or no body to refresh the accounts.');
 if(body?.action!==undefined&&body.action!=='refresh'&&body.action!=='log_payment')return apiError(400,'invalid_request','Unknown action. Send "log_payment", "refresh" or no body.');
 if(body?.action==='log_payment'){
  const parsed=paymentInput.safeParse(body);
  if(!parsed.success)return apiError(400,'invalid_request',parsed.error.issues.slice(0,3).map(i=>i.path.join('.')+': '+i.message).join('; '));
  return Response.json({payment:await logPayment(env.DB,parsed.data),error:null});
 }
 const result=await syncUgc(env.DB,env as unknown as Record<string,string|undefined>,{client:{signal:AbortSignal.timeout(60000)}});
 // Nothing ran (no OneUp key, no account configured): lib/ugc.ts names why for the owner, so its sentence is kept.
 if(result.error&&!result.ran)return apiError(503,'unavailable',result.error,result as unknown as Record<string,unknown>);
 return Response.json(result,{status:200});
// lib/ugc.ts refuses an unknown client by name; that sentence describes your input. Anything else is generic.
},{expose:e=>/^Unknown client: /.test(e.message)?{status:400,code:'invalid_request'}:null,extra:{ran:false,accounts:[]},message:()=>'The UGC request failed. The server log has the details.'});}

/** Remove a logged payment: `{"id":"..."}`. */
export async function DELETE(req:Request){return serve('/api/ugc',req,async()=>{const denied=await authorize(req,env);if(denied)return denied;
 const body=await req.json().catch(()=>null) as {id?:unknown}|null;
 if(typeof body?.id!=='string'||!body.id)return apiError(400,'invalid_request','Send the payment id.');
 return (await deletePayment(env.DB,body.id))?Response.json({deleted:true,error:null}):apiError(404,'not_found','No such payment.',{deleted:false});
},{message:()=>'Unable to delete the payment. The server log has the details.'});}
