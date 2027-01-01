import {env} from 'cloudflare:workers';
import {authorize} from '@/lib/auth';
import {accounts,type Platform} from '@/lib/model';
import {sourceConfigs} from '@/lib/source-config';
import {accountIdFor,clearUnrecognised,duplicateReason,listCompetitors,listUnrecognised,stillUnrecognised,loweredCap,parseProfile,profileUrl,raisedCap,repoSnippets,siblingFor,PER_PROFILE_ALLOWANCE,type CompetitorRow,type KnownAccount} from '@/lib/competitors';
import {putTaskInput,taskInput,withCap,withStartUrl,withoutStartUrl} from '@/lib/apify';
import {listSources,seedSources} from '@/lib/sources';
import {competitorInput,competitorUpdateInput} from '@/lib/validation';
import {APIFY_MESSAGE,ApiError,apiError,apifyExposed,issuesText,logFailure,readJson,serve} from '@/lib/api';

/**
 * Adding a competitor was three hand edits and one REST call: an `account()` line in lib/model.ts,
 * a source entry in config/sources.json copied from a sibling, and a profile URL PUT into the
 * shared Apify competitor task. This route is that job.
 *
 * The Worker has no filesystem, so it cannot append to the two files: both are compiled into the
 * deployed bundle and an edit would only take effect on the next deploy. The `competitors` table
 * is the runtime stand-in. Its field mapping is copied from a sibling entry in config/sources.json
 * rather than written here, so that file stays the only field-mapping authority, and the exact
 * snippets for promoting the addition into the repo come back in the response.
 */

const environment=env as unknown as Record<string,string|undefined>;
const bad=(error:string,status=400)=>apiError(status,({404:'not_found',409:'duplicate'} as Record<number,string>)[status]??'invalid_request',error);

type TaskState={env_key:string|null;task_id_present:boolean;profiles:number;max_items:number|null;in_task:boolean;changed:boolean;note:string|null};

/** Read a shared task without changing it. Used by GET so the page can show the real ceiling. */
async function readTask(key:string|null|undefined,token:string|undefined):Promise<{startUrls:string[];maxItems:number|null;note:string|null}>{
 if(!key)return {startUrls:[],maxItems:null,note:'This platform has no shared competitor task.'};
 const id=environment[key];
 if(!id)return {startUrls:[],maxItems:null,note:`No task id in the Worker environment. Set ${key}.`};
 if(!token)return {startUrls:[],maxItems:null,note:'No APIFY_TOKEN in the Worker environment.'};
 try{const t=await taskInput(id,token);return {startUrls:t.startUrls,maxItems:t.maxItems,note:null};}
 // Apify's own refusal (bad key, missing task) is your to fix and is shown as written; anything else is logged.
 catch(e){if(e instanceof Error&&APIFY_MESSAGE.test(e.message))return {startUrls:[],maxItems:null,note:e.message};logFailure('/api/competitors','task-read',e);return {startUrls:[],maxItems:null,note:'The Apify task could not be read. The server log has the details.'};}
}

export async function GET(req:Request){return serve('/api/competitors',req,async()=>{
 const denied=await authorize(req,env);if(denied)return denied;
  const rows=await listCompetitors(env.DB);
  const token=environment.APIFY_TOKEN;
  // Handles a shared task already collects that nothing here watches. They are the readiest
  // candidates for this form: someone is already paying to scrape them.
  const suggestions=stillUnrecognised(await listUnrecognised(env.DB),[...sourceConfigs,...accounts,...rows]);
  // One read per distinct shared task, not one per competitor.
  const keys=[...new Set(sourceConfigs.map(s=>s.shared_task_env).filter((k):k is string=>!!k))];
  const tasks=Object.fromEntries(await Promise.all(keys.map(async k=>[k,await readTask(k,token)] as const)));
  return Response.json({
   competitors:rows.map(r=>({...r,field_map:undefined,enabled:r.enabled===1,in_task:r.in_task===1,promote:repoSnippets(r)})),
   tasks:Object.fromEntries(Object.entries(tasks).map(([k,t])=>[k,{profiles:t.startUrls.length,max_items:t.maxItems,per_profile:t.startUrls.length&&t.maxItems!==null?Math.floor(t.maxItems/t.startUrls.length):null,note:t.note}])),
   unrecognised:suggestions.map(u=>({...u,profile_url:profileUrl(u.platform,u.handle)})),
   per_profile_allowance:PER_PROFILE_ALLOWANCE,
   error:null
  },{headers:{'Cache-Control':'no-store'}});
},{missing:'Could not list competitors. Run npm run db:init to apply the competitors migration.',message:()=>'Could not list competitors. The server log has the details.'});}

export async function POST(req:Request){return serve('/api/competitors',req,async()=>{
 const denied=await authorize(req,env);if(denied)return denied;
 let restore:(()=>Promise<void>)|null=null;
 try{
  const parsed=competitorInput.safeParse(await readJson(req));
  if(!parsed.success)return bad(issuesText(parsed.error.issues));
  const {profile,platform,tier,add_to_task}=parsed.data;

  const read=parseProfile(profile,platform as Platform);
  if(!read.ok)return bad(read.reason);
  const {handle,url}=read.profile;
  const account_id=accountIdFor(handle,platform as Platform);

  // Refusing a duplicate is the whole point of deriving the key first. A second entry for the
  // same creator would split their posts across two account ids, and every per-account baseline
  // in lib/model.ts would then be computed from half a history.
  const registry=await listCompetitors(env.DB);
  const known:KnownAccount[]=[
   ...accounts.map(a=>({account_id:a.id,handle:a.handle,platform:a.platform,origin:'roster' as const})),
   ...sourceConfigs.map(s=>({account_id:s.account_id,handle:s.handle,platform:s.platform,origin:'config' as const})),
   ...registry.map(r=>({account_id:r.account_id,handle:r.handle,platform:r.platform,origin:'registry' as const,created_at:r.created_at}))
  ];
  const duplicate=duplicateReason(handle,platform as Platform,known);
  if(duplicate)return bad(duplicate,409);

  // The field map is inherited, never hand-written: config/sources.json is the only authority on
  // how an actor's output maps onto the canonical post shape.
  const sibling=siblingFor(platform as Platform,sourceConfigs);
  if(!sibling)return bad(`No ${platform} source is set up yet for a new account to copy its collection settings from, so a ${platform} account cannot be added here yet.`);

  const token=environment.APIFY_TOKEN;
  const key=sibling.shared_task_env??null;
  const taskId=key?environment[key]:undefined;
  const task:TaskState={env_key:key,task_id_present:!!taskId,profiles:0,max_items:null,in_task:false,changed:false,note:null};
  let capBefore:number|null=null;

  if(!add_to_task)task.note='Not added to the shared Apify task, as requested. It will collect nothing until it is.';
  else if(!key)task.note=`${platform} has no shared competitor task, so there is nothing to add the profile to. Collection for this account has to be configured separately.`;
  else if(!taskId)task.note=`No Apify task id in the Worker environment. Set ${key}, then press "Add back to task" on this account.`;
  else if(!token)task.note='No APIFY_TOKEN in the Worker environment, so the shared task was left alone.';
  else{
   const current=await taskInput(taskId,token);
   capBefore=current.maxItems;
   const present=current.startUrls.some(u=>u.replace(/\/+$/,'')===url.replace(/\/+$/,''));
   const after=present?current.startUrls.length:current.startUrls.length+1;
   // Raise the ceiling on the same write that adds the profile. A shared task fills its dataset
   // in start-URL order and stops at maxItems, so adding a profile without raising the cap takes
   // posts away from whoever is last in the list rather than collecting anything new.
   // A per-profile task (maxItems null) has no shared ceiling to raise.
   const cap=present||current.maxItems===null&&Array.isArray(current.input.profiles)?current.maxItems:raisedCap(current.maxItems,after);
   if(!present){
    const next=withCap(withStartUrl(current.input,url),cap);
    await putTaskInput(taskId,token,next);
    // Compensating undo. There is no transaction across Apify and D1, so if the write below
    // fails the task input is put back the way it was rather than left carrying a profile
    // nothing in the dashboard knows about.
    restore=async()=>{await putTaskInput(taskId,token,current.input);};
   }
   Object.assign(task,{profiles:after,max_items:cap,in_task:true,changed:!present,note:present?'That profile was already in the shared task input, so the cap was left where it was.':null});
  }

  const now=new Date().toISOString();
  const row:CompetitorRow={account_id,creator:handle,handle,platform:platform as Platform,tier,url,source_type:sibling.type,shared_task_env:key,require_video:sibling.require_video?1:0,field_map:JSON.stringify(sibling.fields),inherited_from:sibling.account_id,enabled:1,in_task:task.in_task?1:0,task_max_items:task.max_items,created_at:now,updated_at:now};
  await env.DB.prepare('INSERT INTO competitors (account_id,creator,handle,platform,tier,url,source_type,shared_task_env,require_video,field_map,inherited_from,enabled,in_task,task_max_items,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
   .bind(row.account_id,row.creator,row.handle,row.platform,row.tier,row.url,row.source_type,row.shared_task_env,row.require_video,row.field_map,row.inherited_from,row.enabled,row.in_task,row.task_max_items,row.created_at,row.updated_at).run();
  restore=null;

  // Seed the sources row, then record an honest "not collected yet" run. Without this the new
  // account exists but shows nothing at all until the shared task next fires, which reads as the
  // add having silently failed.
  await seedSources(env.DB);
  // It is watched now, so it is no longer a surprise in someone else's task.
  await clearUnrecognised(env.DB,platform as Platform,handle);
  await env.DB.prepare('INSERT INTO scrape_runs (id,account_id,status,reason,started_at,posts_count) VALUES (?,?,?,?,?,0)')
   .bind(crypto.randomUUID(),account_id,'missing',`Added ${now.slice(0,10)}. Not yet collected: the shared Apify task collects on its own daily schedule, and a sync only reads finished runs.`,now).run();

  const sources=await listSources(env.DB);
  return Response.json({
   ok:true,account_id,handle,platform,url,tier,
   inherited_from:sibling.account_id,
   source:sources.find(s=>s.id===account_id)??null,
   task:{...task,max_items_before:capBefore,max_items_after:task.max_items,per_profile_allowance:PER_PROFILE_ALLOWANCE},
   promote:repoSnippets(row),
   note:'Collected posts appear after the shared Apify task next runs and a sync reads it. Nothing was scraped by this request.',
   error:null
  },{status:201,headers:{'Cache-Control':'no-store'}});
 }catch(e){
  if(e instanceof ApiError)throw e;
  // A failed undo is logged; the message below already tells the owner the task may still carry the profile.
  if(restore){try{await restore();}catch(r){logFailure('/api/competitors','rollback',r);}}
  logFailure('/api/competitors','add',e);
  const apify=e instanceof Error?apifyExposed(e):null;
  const reason=apify?(e as Error).message.replace(/\.$/,''):'Could not add that competitor. The server log has the details';
  return apiError(apify?.status??500,apify?.code??'internal',restore?`${reason}. The shared Apify task input was rolled back; check it if this repeats.`:reason+'.');
 }
});}

export async function PATCH(req:Request){return serve('/api/competitors',req,async()=>{
 const denied=await authorize(req,env);if(denied)return denied;
  const parsed=competitorUpdateInput.safeParse(await readJson(req));
  if(!parsed.success)return bad(issuesText(parsed.error.issues));
  const {account_id,enabled,in_task}=parsed.data;

  const registry=await listCompetitors(env.DB);
  const added=registry.find(r=>r.account_id===account_id)??null;
  const reviewed=accounts.find(a=>a.id===account_id)??null;
  if(!added&&!reviewed)return bad('Unknown account: '+account_id,404);

  const platform=(added?.platform??reviewed!.platform) as Platform;
  const handle=added?.handle??reviewed!.handle;
  const url=added?.url??reviewed?.url??profileUrl(platform,handle);
  const key=added?.shared_task_env??sourceConfigs.find(s=>s.account_id===account_id)?.shared_task_env??null;
  const now=new Date().toISOString();
  const task:TaskState={env_key:key,task_id_present:false,profiles:0,max_items:null,in_task:added?added.in_task===1:false,changed:false,note:null};

  if(in_task!==undefined){
   const token=environment.APIFY_TOKEN;
   const taskId=key?environment[key]:undefined;
   task.task_id_present=!!taskId;
   if(!key)task.note=`${platform} has no shared competitor task.`;
   else if(!taskId)task.note=`No Apify task id in the Worker environment. Set ${key}.`;
   else if(!token)task.note='No APIFY_TOKEN in the Worker environment, so the shared task was left alone.';
   else{
    const current=await taskInput(taskId,token);
    const present=current.startUrls.some(u=>u.replace(/\/+$/,'')===url.replace(/\/+$/,''));
    if(in_task&&!present){
     const cap=Array.isArray(current.input.profiles)?null:raisedCap(current.maxItems,current.startUrls.length+1);
     await putTaskInput(taskId,token,withCap(withStartUrl(current.input,url),cap));
     Object.assign(task,{profiles:current.startUrls.length+1,max_items:cap,in_task:true,changed:true});
    }else if(!in_task&&present){
     // Hand back exactly the allowance the add took, and never more: loweredCap cannot drop below
     // what the remaining profiles already had, so removing one can never starve the rest, and a
     // remove followed by a re-add lands on the budget it started from instead of ratcheting up.
     const remaining=current.startUrls.length-1;
     const cap=loweredCap(current.maxItems,remaining);
     await putTaskInput(taskId,token,withCap(withoutStartUrl(current.input,url),cap));
     Object.assign(task,{profiles:remaining,max_items:cap,in_task:false,changed:true,note:`Removed from the shared task. Posts already collected are untouched; the account simply stops gaining new ones. The item ceiling went from ${current.maxItems??'not set'} to ${cap??'not set'}, which leaves every remaining profile the allowance it already had.`});
    }else Object.assign(task,{profiles:current.startUrls.length,max_items:current.maxItems,in_task:present,note:present?'Already in the shared task input.':'Was not in the shared task input.'});
   }
  }

  if(added)await env.DB.prepare('UPDATE competitors SET enabled=COALESCE(?,enabled),in_task=COALESCE(?,in_task),task_max_items=COALESCE(?,task_max_items),updated_at=? WHERE account_id=?')
   .bind(enabled===undefined?null:enabled?1:0,in_task===undefined?null:task.in_task?1:0,task.max_items,now,account_id).run();
  await seedSources(env.DB);
  if(enabled!==undefined)await env.DB.prepare('UPDATE sources SET enabled=?,updated_at=? WHERE id=?').bind(enabled?1:0,now,account_id).run();

  const sources=await listSources(env.DB);
  // The shared task is only read when membership was actually asked about. Reporting a zeroed
  // task state on an enable or disable would claim the task holds no profiles, which is a fact
  // nothing here checked.
  return Response.json({ok:true,account_id,source:sources.find(s=>s.id===account_id)??null,task:in_task===undefined?null:task,note:'No collected post was deleted.',error:null},{headers:{'Cache-Control':'no-store'}});
},{expose:apifyExposed,message:()=>'Could not update that competitor. The server log has the details.'});}
