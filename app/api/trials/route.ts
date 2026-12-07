import {env} from 'cloudflare:workers';
import {authorize} from '@/lib/auth';
import type {Post} from '@/lib/model';
import {TRIAL_METRIC_KEYS,hasAnyMetric,normalisePublishedAt,readReelRef,toTrial,trialId,trialMissingReason,type LinkedPost,type TrialMetrics,type TrialRow} from '@/lib/trials';
import {trialInput,trialUpdateInput} from '@/lib/validation';
import {apiError,readJson,serve} from '@/lib/api';

/**
 * Trial reels, typed in by hand.
 *
 * This route writes to `trials` and to nothing else. It never inserts into `posts`, never touches
 * `metric_snapshots`, and nothing in the analytics path reads from `trials`: a trial reaches a
 * cold, non-following audience, so putting one through the shared ingest would put a different
 * kind of measurement inside every median, multiple, leaderboard row and outlier verdict in the
 * workspace. The separation is the product decision, and this file is where it is kept.
 *
 * Auth is the same `authorize` every other route uses, so a mutating call needs the owner identity
 * and a same-origin request. There is no machine path here: no collector produces trials.
 */

const bad=(error:string,status=400)=>apiError(status,status===404?'not_found':'invalid_request',error);
const MISSING='Trials are unavailable. Run npm run db:init to apply the trials migration.';
const ok=(body:Record<string,unknown>)=>Response.json({...body,error:null},{headers:{'Cache-Control':'no-store'}});

const SELECT='SELECT id,platform,reel_ref,reel_url,published_at,views,likes,comments,shares,saves,hook,theme,format_class,note,missing_reason,linked_post_id,linked_at,created_at,updated_at FROM trials';

/** The metric half of a row, which is the only part `missing_reason` is derived from. */
const metricsOf=(row:Partial<TrialMetrics>):TrialMetrics=>({
 views:row.views??null,likes:row.likes??null,comments:row.comments??null,shares:row.shares??null,saves:row.saves??null
});

/**
 * The published-to-grid copies of the linked trials, read straight from the posts table.
 *
 * Read-only and one query. The link exists so the owner can see the before and after of the same
 * idea; it is never used to merge the two rows, and the post keeps counting as exactly one post
 * in every calculation that already ran before this feature existed.
 */
async function linkedPosts(db:D1Database,ids:string[]):Promise<Map<string,LinkedPost>>{
 const wanted=[...new Set(ids.filter(Boolean))];
 if(!wanted.length)return new Map();
 const rows=await db.prepare(`SELECT id,payload,is_outlier FROM posts WHERE id IN (${wanted.map(()=>'?').join(',')})`).bind(...wanted).all<{id:string;payload:string;is_outlier:number|null}>();
 const found=new Map<string,LinkedPost>();
 for(const r of rows.results){
  let p:Partial<Post>={};
  try{p=JSON.parse(r.payload) as Post;}catch{p={};}
  found.set(r.id,{id:r.id,url:p.url??null,published_at:p.published_at??'',views:p.views??null,likes:p.likes??null,comments:p.comments??null,saves:p.saves??null,is_outlier:r.is_outlier===null?null:r.is_outlier===1});
 }
 return found;
}

/** The post a trial may be linked to has to exist and has to be your own. */
async function ownPost(db:D1Database,id:string):Promise<{ok:true}|{ok:false;reason:string}>{
 const row=await db.prepare('SELECT payload FROM posts WHERE id=?').bind(id).first<{payload:string}>();
 if(!row)return {ok:false,reason:`No collected post has the id ${id}. Open the post on the My content page and copy its id, or leave the trial unlinked.`};
 try{
  const p=JSON.parse(row.payload) as Post;
  if(!p.own)return {ok:false,reason:'That post belongs to a competitor. A trial can only be linked to one of your own posts.'};
 }catch{return {ok:false,reason:'That post could not be read, so the link was not made.'};}
 return {ok:true};
}

export async function GET(req:Request){return serve('/api/trials',req,async()=>{
 const denied=await authorize(req,env);if(denied)return denied;
  const rows=await env.DB.prepare(SELECT+' ORDER BY published_at DESC').all<TrialRow>();
  const linked=await linkedPosts(env.DB,rows.results.map(r=>r.linked_post_id).filter((v):v is string=>!!v));
  return ok({trials:rows.results.map(r=>toTrial(r,r.linked_post_id?linked.get(r.linked_post_id)??null:null))});
},{missing:MISSING,message:()=>'Trials could not be read. The server log has the details.'});}

export async function POST(req:Request){return serve('/api/trials',req,async()=>{
 const denied=await authorize(req,env);if(denied)return denied;
  const parsed=trialInput.safeParse(await readJson(req));
  if(!parsed.success)return bad(parsed.error.issues.map(x=>(x.path.length?x.path.join('.')+': ':'')+x.message).join('\n'));
  const input=parsed.data;
  const published=normalisePublishedAt(input.published_at);
  if(!published)return bad('The publish date could not be read. Use the date picker, or type a date as YYYY-MM-DD.');
  const {ref,url}=readReelRef(input.reel);
  const metrics=metricsOf(input);
  const now=new Date();
  const row:TrialRow={
   id:trialId(now),platform:input.platform,reel_ref:ref,reel_url:url,published_at:published,
   ...metrics,hook:input.hook,theme:input.theme,format_class:input.format_class,note:input.note,
   missing_reason:trialMissingReason(metrics),linked_post_id:null,linked_at:null,
   created_at:now.toISOString(),updated_at:now.toISOString()
  };
  await env.DB.prepare('INSERT INTO trials (id,platform,reel_ref,reel_url,published_at,views,likes,comments,shares,saves,hook,theme,format_class,note,missing_reason,linked_post_id,linked_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
   .bind(row.id,row.platform,row.reel_ref,row.reel_url,row.published_at,row.views,row.likes,row.comments,row.shares,row.saves,row.hook,row.theme,row.format_class,row.note,row.missing_reason,row.linked_post_id,row.linked_at,row.created_at,row.updated_at).run();
  return ok({trial:toTrial(row)});
},{missing:MISSING,message:()=>'The trial could not be saved. The server log has the details.'});}

export async function PATCH(req:Request){return serve('/api/trials',req,async()=>{
 const denied=await authorize(req,env);if(denied)return denied;
  const parsed=trialUpdateInput.safeParse(await readJson(req));
  if(!parsed.success)return bad(parsed.error.issues.map(x=>(x.path.length?x.path.join('.')+': ':'')+x.message).join('\n'));
  const {id,...edit}=parsed.data;
  const current=await env.DB.prepare(SELECT+' WHERE id=?').bind(id).first<TrialRow>();
  if(!current)return bad('That trial no longer exists. Refresh the page.',404);

  // Merge field by field rather than spreading the request over the row: an absent key means
  // "leave it", a null means "make it unknown again", and those two must not collapse into one.
  const next:TrialRow={...current};
  if(edit.platform!==undefined)next.platform=edit.platform;
  if(edit.reel!==undefined){const {ref,url}=readReelRef(edit.reel);next.reel_ref=ref;next.reel_url=url;}
  if(edit.published_at!==undefined){
   const published=normalisePublishedAt(edit.published_at);
   if(!published)return bad('The publish date could not be read. Use the date picker, or type a date as YYYY-MM-DD.');
   next.published_at=published;
  }
  for(const key of TRIAL_METRIC_KEYS)if(edit[key]!==undefined)next[key]=edit[key] as number|null;
  for(const key of ['hook','theme','format_class','note'] as const)if(edit[key]!==undefined)next[key]=edit[key] as string|null;

  // Clearing the last metric would leave a row that records nothing at all, which is a different
  // thing from a row whose numbers have not arrived yet. Refused with the reason rather than saved.
  if(!hasAnyMetric(metricsOf(next)))return bad('A trial needs at least one metric. Clearing the last one would leave a row that records nothing, so the change was not saved.');

  if(edit.linked_post_id!==undefined){
   if(edit.linked_post_id===null){next.linked_post_id=null;next.linked_at=null;}
   else{
    const check=await ownPost(env.DB,edit.linked_post_id);
    if(!check.ok)return bad(check.reason);
    next.linked_post_id=edit.linked_post_id;
    next.linked_at=new Date().toISOString();
   }
  }

  next.missing_reason=trialMissingReason(metricsOf(next));
  next.updated_at=new Date().toISOString();
  await env.DB.prepare('UPDATE trials SET platform=?,reel_ref=?,reel_url=?,published_at=?,views=?,likes=?,comments=?,shares=?,saves=?,hook=?,theme=?,format_class=?,note=?,missing_reason=?,linked_post_id=?,linked_at=?,updated_at=? WHERE id=?')
   .bind(next.platform,next.reel_ref,next.reel_url,next.published_at,next.views,next.likes,next.comments,next.shares,next.saves,next.hook,next.theme,next.format_class,next.note,next.missing_reason,next.linked_post_id,next.linked_at,next.updated_at,next.id).run();
  const linked=next.linked_post_id?(await linkedPosts(env.DB,[next.linked_post_id])).get(next.linked_post_id)??null:null;
  return ok({trial:toTrial(next,linked)});
},{missing:MISSING,message:()=>'The trial could not be updated. The server log has the details.'});}

export async function DELETE(req:Request){return serve('/api/trials',req,async()=>{
 const denied=await authorize(req,env);if(denied)return denied;
  const id=new URL(req.url).searchParams.get('id');
  if(!id)return bad('Send the id of the trial to delete.');
  const row=await env.DB.prepare('SELECT id FROM trials WHERE id=?').bind(id).first<{id:string}>();
  if(!row)return bad('That trial no longer exists. Refresh the page.',404);
  await env.DB.prepare('DELETE FROM trials WHERE id=?').bind(id).run();
  // Deleting a trial deletes only the typed row. A post it was linked to was collected by the
  // scraper and is untouched, which is the whole reason the two are stored apart.
  return ok({deleted:id});
},{missing:MISSING,message:()=>'The trial could not be deleted. The server log has the details.'});}
