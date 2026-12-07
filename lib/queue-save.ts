import type {Post} from './model';
import {isResearchOnly} from './research-only';

/**
 * The film list write, shared by the owner route (app/api/queue) and the agent route
 * (app/api/agent/queue) so both enforce exactly the same rules.
 *
 * Any competitor post can be saved in one click from the post drawer: the owner
 * decides what to remake, so review, outlier and beat checks no longer gate it. Only research-only
 * rows stay out: your own posts, idea-only sources and paid partnerships.
 */
export const QUEUE_STATUSES=['saved','filming','published','removed'];

/** Thrown for a request the rules refuse; the message is safe to show to the caller. */
export class QueueSaveError extends Error{}

const upsert='INSERT INTO remake_queue (post_id,status,updated_at) VALUES (?,?,?) ON CONFLICT(post_id) DO UPDATE SET status=excluded.status,updated_at=excluded.updated_at';

/** Validate `body` ({post_id,status}) and write one film-list row. Throws on anything refused. */
export async function saveQueue(db:D1Database,body:unknown):Promise<void>{
 const {post_id,status}=body as {post_id:string;status:string};
 if(typeof post_id!=='string'||!QUEUE_STATUSES.includes(status))throw new QueueSaveError('Invalid queue request');
 // One row by primary key. The rule below reads only own, account_id and the raw record, which compute() never changes, so
 // the whole-table read and compute this used to run (on every save, for one post) could not alter the answer.
 const row=await db.prepare('SELECT payload FROM posts WHERE id=?').bind(post_id).first<{payload:string}>();
 const p=row?JSON.parse(row.payload) as Post:null;
 if(!p){
  // A pasted-link lookup is not a collected post, but the owner looked it up to decide whether to
  // remake it, so it can go on the film list. Ads stay out, as they do for collected posts.
  const lookup=await db.prepare("SELECT payload FROM link_lookups WHERE post_id=? AND status='done'").bind(post_id).first<{payload:string}>();
  if(!lookup)throw new QueueSaveError('Post is missing');
  const looked=JSON.parse(lookup.payload) as {sponsored?:boolean};
  if(status!=='removed'&&looked.sponsored)throw new QueueSaveError('This video is a paid partnership, not an organic remake candidate');
  await db.prepare(upsert).bind(post_id,status,new Date().toISOString()).run();
  return;
 }
 const source=await db.prepare('SELECT source_role FROM sources WHERE id=?').bind(p.account_id).first<{source_role:string}>();
 if(status!=='removed'){
  if(isResearchOnly(p,source?.source_role))throw new QueueSaveError('This source is research-only, not an organic remake candidate');
 }
 await db.prepare(upsert).bind(post_id,status,new Date().toISOString()).run();
}
