import {env} from 'cloudflare:workers';
import type {Post} from '@/lib/model';
import {reviewInput} from '@/lib/validation';
import {authorize} from '@/lib/auth';
import {apiError,issuesText,readJson,serve} from '@/lib/api';
import {browserPost,readPostById} from '@/lib/posts-read';

/**
 * One post's detail: transcript, cues, beats, review fields and its raw record, which GET /api/data leaves out of the list.
 * The drawer, the review form and the Decode panel read it when they open a post. Owner only, read-only, free; it reads the
 * post and, for a competitor, the 12 earlier posts its numbers come from (lib/posts-read.ts), never the table.
 */
export async function GET(req:Request,{params}:{params:Promise<{id:string}>}){return serve('/api/posts/[id]',req,async()=>{
 const denied=await authorize(req,env);if(denied)return denied;
 const {id}=await params;
 if(!id||id.length>200)return apiError(400,'invalid_request',id?'That post ID is too long.':'A post ID is required.');
 const {post}=await readPostById(env.DB,id,{ownTier:'bare'});
 if(!post)return apiError(404,'not_found','Post not found.');
 return Response.json({post:browserPost(post)},{headers:{'Cache-Control':'private, no-store'}});
},{missing:'Post detail is unavailable. Check the private database migrations.'});}

/** Manual review. Saving any field marks the post human reviewed, so later imports stop guessing at it. */
export async function PATCH(req:Request,{params}:{params:Promise<{id:string}>}){return serve('/api/posts/[id]',req,async()=>{
 const denied=await authorize(req,env);if(denied)return denied;
  const {id}=await params;
  const parsed=reviewInput.safeParse(await readJson(req));
  if(!parsed.success)return apiError(400,'invalid_request',issuesText(parsed.error.issues));
  const row=await env.DB.prepare('SELECT payload FROM posts WHERE id=?').bind(id).first<{payload:string}>();
  if(!row)return apiError(404,'not_found','Post is missing');
  const previous=JSON.parse(row.payload) as Post;
  const edit=parsed.data;
  if(edit.expected_version!==(previous.review_version??0))return apiError(409,'conflict','A newer review exists. Close and reopen this post before saving.');
  const hook=edit.hook===undefined?previous.hook:edit.hook?.trim()||null;
  const next:Post={...previous,
   review_version:(previous.review_version??0)+1,
   hook,
   hook_source:edit.hook===undefined?previous.hook_source:hook?'manual':null,
   format_class:edit.format_class??previous.format_class,
   cta_type:edit.cta_type===undefined?previous.cta_type:edit.cta_type,
   cta_keyword:edit.cta_keyword===undefined?previous.cta_keyword:edit.cta_keyword?.trim()||null,
   theme_tags:(edit.theme_tags??previous.theme_tags??[]).map(t=>t.trim().toLowerCase()).filter(Boolean).slice(0,20),
   theme:edit.theme===undefined?previous.theme:edit.theme?.trim()||null,
   beats:edit.beats??previous.beats,
   why:edit.why===undefined?previous.why:edit.why?.trim()||null,
   on_screen:edit.on_screen===undefined?previous.on_screen:edit.on_screen?.trim()||null,
   human_reviewed:true};
  // Baselines and outlier flags stay untouched here: /api/data recomputes them across the whole set.
  const saved=await env.DB.prepare('UPDATE posts SET format_class=?,hook=?,hook_source=?,human_reviewed=1,cta_type=?,cta_keyword=?,theme=?,payload=? WHERE id=? AND payload=?').bind(next.format_class,next.hook,next.hook_source,next.cta_type,next.cta_keyword,next.theme,JSON.stringify(next),id,row.payload).run();
  if(!saved.meta.changes)return apiError(409,'conflict','This post changed while saving. Refresh and review the latest version before retrying.');
  return Response.json({post:next});
},{message:()=>'Save failed. The server log has the details.'});}
