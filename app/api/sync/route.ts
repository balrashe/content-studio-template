import {env} from 'cloudflare:workers';
import {syncApify} from '@/lib/sync';
import {syncOneUp} from '@/lib/oneup';
import {authorize} from '@/lib/auth';
import {apiError,apifyExposed,fallback,serve} from '@/lib/api';

/**
 * Pull every enabled Apify source server side, then the own accounts from OneUp. No local script,
 * no actor start, read only. OneUp runs second so its newer read is the one the posts keep; a
 * OneUp failure is reported beside the Apify result and never fails the request.
 */
export async function POST(req:Request){return serve('/api/sync',req,async()=>{
 const denied=await authorize(req,env);if(denied)return denied;
 const vars=env as unknown as Record<string,string|undefined>;
 // An owner's sync re-reads every run in full, even one the hourly cron already ingested, so it is
 // the way to make a normalizer or taxonomy change land. `{"force":false}` asks for the cheap read.
 // No body is the default forced sync; a body that is not JSON is refused before anything heavy runs, rather than read as one.
 const text=await req.text().catch(()=>'');let body:{force?:unknown}|null=null;
 if(text.trim()){try{body=JSON.parse(text);}catch{return apiError(400,'invalid_request','The request body is not valid JSON.');}}
 const result=await syncApify(env.DB,vars,{force:body?.force!==false});
 const oneup=await syncOneUp(env.DB,vars).catch(e=>({ran:false,imported:0,skipped_snapshots:0,runs:[],error:fallback('/api/sync','oneup','OneUp sync failed. The server log has the details.')(e)}));
 // Nothing ran: lib/sync.ts names why (no token, no task configured) for the owner to fix, so its sentence is kept.
 if(result.error&&!result.ran)return apiError(503,'unavailable',result.error,{...result,oneup});
 return Response.json({...result,oneup},{status:200});
},{extra:{ran:false,imported:0,skipped_snapshots:0,runs:[],skipped:[]},expose:apifyExposed,message:()=>'Sync failed. The server log has the details.'});}
