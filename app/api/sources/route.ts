import {env} from 'cloudflare:workers';
import {authorize} from '@/lib/auth';
import {listSources,seedSources,toSource} from '@/lib/sources';
import {sourceInput} from '@/lib/validation';
import {apiError,issuesText,readJson,serve} from '@/lib/api';

// "Not initialized" only when a table or column is really missing; any other failure is a logged generic 500, because
// sending the owner to run migrations that were already applied hid real faults.
export async function GET(req:Request){return serve('/api/sources',req,async()=>{const denied=await authorize(req,env);if(denied)return denied;return Response.json({sources:await listSources(env.DB),error:null},{headers:{'Cache-Control':'no-store'}});},
{missing:'Missing: database is not initialized. Run npm run db:init locally, or apply the deployment migrations.',extra:{sources:[]}});}

export async function POST(req:Request){return serve('/api/sources',req,async()=>{
 const denied=await authorize(req,env);if(denied)return denied;
 const parsed=sourceInput.safeParse(await readJson(req));
 if(!parsed.success)return apiError(400,'invalid_request',issuesText(parsed.error.issues));
 const {id,enabled,action}=parsed.data;
 await seedSources(env.DB);
 const now=new Date().toISOString();
 // "Test" cannot run Apify from here. The collector owns that. It records the attempt and
 // reports back whatever the last collector run left behind for this source.
 if(action==='test')await env.DB.prepare('UPDATE sources SET last_tested_at=?,updated_at=? WHERE id=?').bind(now,now,id).run();
 if(enabled!==undefined)await env.DB.prepare('UPDATE sources SET enabled=?,updated_at=? WHERE id=?').bind(enabled?1:0,now,id).run();
 const row=await env.DB.prepare('SELECT * FROM sources WHERE id=?').bind(id).first();
 if(!row)return apiError(404,'not_found','Unknown source: '+id);
 return Response.json({source:toSource(row as never)});
},{message:()=>'Update failed. The server log has the details.'});}
