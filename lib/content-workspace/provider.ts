import type {ContentPost,CreatorAccount,JevStatus,LinkLookup,Platform,QueueStatus,WorkspaceProvider} from './model';
import {api,readApi} from '@/lib/client-api';
import {dropEarlyData,takeEarlyData} from '@/lib/early-data';
import {nextCollection} from '@/lib/freshness';
import {accounts as watchlist,type Post,type QueueItem,type Source} from '@/lib/model';
import {ownGains,type MetricSnapshot} from '@/lib/performance';
import {rankCreators} from './metrics';
import {queueBlockedReason} from './eligibility';
import {openingLine} from '@/lib/hooks-analysis';
import {listPost,unpackList,type ListPost,type WirePost} from '@/lib/posts-read';
import {storedHook} from '@/lib/heuristics';
import {NO_OPENING_LINE} from '../cross-posts';
const cue=(start:number)=>Math.floor(start/60)+':'+String(Math.floor(start%60)).padStart(2,'0');
const https=(v:string|null)=>v&&/^https:\/\//.test(v)?v:null;
/**
 * A listed post (GET /api/data, lib/posts-read.ts listPost) as the pages hold it. It carries no script, beats or review
 * fields: a view of one post fetches them (usePostDetail) and lays them over this row with withDetail.
 */
export function adaptListPost(p:ListPost):ContentPost{return {id:p.id,accountId:p.account_id,creator:p.creator,platform:p.platform,own:p.own,publishedAt:p.published_at,hook:p.hook||NO_OPENING_LINE,hookIsCaption:p.hook_is_caption,format:p.format_class,formatSource:p.format_class==='carousel'||p.format_class==='missing'?null:p.format_by??'rules',views:p.views,likes:p.likes,comments:p.comments,saves:p.saves,sponsored:p.sponsored,missingReason:p.missing_reason,url:p.url,thumbnail:https(p.thumbnail),baseline:null,multiple:null,ageHours:0,bucket:'no-baseline',caption:p.caption,transcript:[],transcriptSource:null,beats:[],why:p.why,themes:p.theme_tags,cta:p.cta_keyword?`Comment “${p.cta_keyword}” · keyword`:p.cta_type,duration:p.duration,reviewed:p.human_reviewed?'Reviewed':null,gain:null,topic:p.theme,nicheFit:p.jev?.niche_fit??null,labelled:!!p.jev,creative:p.jev?.creative??null,creativeConfidence:p.jev?.creative_confidence??null,commentGate:p.jev?.comment_gate??null,observedAt:p.observed_at??null};}
/** A whole stored post (one post's detail, a saved review, a bought transcript, a looked-up link): the listed fields plus the script, beats and review. */
export function adaptPost(p:Post):ContentPost{const spoken=openingLine(p);return {...adaptListPost(listPost(p)),transcript:p.transcript_segments.length?p.transcript_segments.map(s=>({t:cue(s.start),text:s.text})):p.transcript?[{t:'—',text:p.transcript}]:[],transcriptSource:p.transcript_source==='apify-instagram'||p.transcript_source==='apify-tiktok'?'paid':spoken?p.transcript_source==='manual'?'manual':'unknown':null,beats:p.beats.map(text=>({t:'—',text})),review:{version:p.review_version??0,hook:storedHook(p),format:p.format_class,ctaType:p.cta_type,ctaKeyword:p.cta_keyword,themeTags:p.theme_tags??[],theme:p.theme,beats:p.beats??[],why:p.why,onScreen:p.on_screen}};}
/**
 * Lay a whole stored post (its detail, a saved review, a bought transcript) over the row a view opened. Only the stored
 * fields are taken: the baseline, multiple and bucket were computed over the whole window by the provider and are not in a
 * single-post answer, so copying the adapted post wholesale would replace them with nulls.
 */
export function withDetail(post:ContentPost,next:Post):ContentPost{
 const a=adaptPost(next);
 return {...post,hook:a.hook,hookIsCaption:a.hookIsCaption,caption:a.caption,thumbnail:a.thumbnail??post.thumbnail,transcript:a.transcript,transcriptSource:a.transcriptSource,beats:a.beats,why:a.why,format:a.format,themes:a.themes,cta:a.cta,topic:a.topic,reviewed:a.reviewed,duration:a.duration??post.duration,review:a.review};
}
/** A write, read through the shared error shape: the server's own sentence and code reach the page (lib/client-api.ts). */
async function request(path:string,body?:unknown){return api<Record<string,unknown>>(path,body===undefined?{}:{method:'POST',json:body});}
/**
 * Every watched account for the creator page: the sources table as stored (its role decides idea-only), joined to the built-in
 * watchlist for the display name, the scrape tier and a profile address. Either side marking it idea-only is enough, as in
 * lib/research-only.ts. An account only in the watchlist is still listed.
 */
export function watchedAccounts(sources:Source[]):CreatorAccount[]{
 const out=new Map<string,CreatorAccount>();
 for(const a of watchlist)out.set(a.id,{id:a.id,creator:a.creator,handle:a.handle,platform:a.platform,role:a.own?'own':a.ideaOnly?'idea_only':'competitor',tier:a.tier,url:a.url});
 for(const s of sources){const known=out.get(s.id);out.set(s.id,{id:s.id,creator:known?.creator??s.id.replace(/-(Instagram|TikTok|YouTube|Facebook)$/,''),handle:s.handle,platform:s.platform,role:known?.role==='idea_only'?'idea_only':s.source_role,tier:known?.tier??null,url:s.url??known?.url??null});}
 return [...out.values()];
}
/**
 * Creators the owner dropped from the roster: every watched source of theirs is disabled (config/sources.json `enabled:false`, or the
 * Sources toggle). Their stored posts stay in the database; Decode stops ranking and listing them. A creator with one source still on stays.
 */
export function droppedCreators(sources:Source[]):string[]{
 const by=new Map<string,{on:boolean}>();
 for(const s of sources){if(s.source_role==='own')continue;const creator=s.id.replace(/-(Instagram|TikTok|YouTube|Facebook)$/,'');const e=by.get(creator)??{on:false};e.on=e.on||s.enabled;by.set(creator,e);}
 return [...by.entries()].filter(([,e])=>!e.on).map(([c])=>c).sort();
}
/** A platform is switched off when it has sources and every one is disabled (Facebook, today). */
export const switchedOff=(sources:Source[]):Platform[]=>(['Instagram','TikTok','YouTube','Facebook'] as const).filter(pl=>{const mine=sources.filter(s=>s.platform===pl);return mine.length>0&&mine.every(s=>!s.enabled);});
export const liveProvider:WorkspaceProvider={
 async load(signal){
  // The first load of a page takes the request the HTML already started (lib/early-data.ts); every later load asks the server.
  const early=await takeEarlyData();if(signal?.aborted)throw new DOMException('The operation was aborted.','AbortError');
  const response=early??await fetch('/api/data',{signal});if(!signal?.aborted)dropEarlyData();
  const payload=await readApi<{posts:(WirePost|ListPost)[];missing_reasons?:string[];lookups?:Post[];snapshots?:MetricSnapshot[];queue:QueueItem[];sources:Source[];jev?:JevStatus|null;sync_error?:string|null;error?:string}>(response,'Loading your data');if(!Array.isArray(payload.posts))throw new Error('No post data returned.');const listed=unpackList(payload.posts,payload.missing_reasons);const posts=listed.filter(p=>!p.example).map(p=>({...adaptListPost(p),queueBlockedReason:queueBlockedReason(p as unknown as Post,payload.sources??[])}));const lookups=(payload.lookups??[]).map(adaptPost);const now=new Date().toISOString();
  // One pass gives the page total and each post's share of it, by one rule (lib/performance.ts ownGains), so the Views gained
  // card and "Your top 3" cannot disagree. A post with no credited gain keeps gain null: unknown, not zero.
  const gains=ownGains(listed as unknown as Post[],payload.snapshots??[],30,new Date(now));
  for(const post of posts){const mine=post.own?gains.byPost.get(post.id):undefined;if(mine)post.dailyGains=mine;}
  const dates=listed.map(p=>p.observed_at).filter((s):s is string=>!!s).sort();return {mode:'live',syncError:payload.sync_error??null,now,posts,creators:rankCreators(posts),lookups,queue:(payload.queue??[]).map((q,i)=>{const p=posts.find(p=>p.id===q.post_id)??lookups.find(p=>p.id===q.post_id);return {id:q.post_id||String(i),postId:q.post_id,hook:p?.hook??'Original post not in this window',creator:p?.creator??'Unknown creator',lift:null,status:(q.status.charAt(0).toUpperCase()+q.status.slice(1)) as QueueStatus};}),snapshots:gains.days.map(s=>({date:s.date,value:s.views,kind:'gain',platforms:s.platforms,averaged:s.averaged,averagedPlatforms:s.averaged_platforms,averagedFrom:s.averaged_from,averagedThrough:s.averaged_through})),channels:(['Instagram','TikTok','YouTube','Facebook'] as const).map(platform=>({platform,count:posts.filter(p=>p.own&&p.platform===platform).length})),jev:payload.jev??null,accounts:watchedAccounts(payload.sources??[]),dropped:droppedCreators(payload.sources??[]),freshness:{lastArrival:dates.at(-1)??null,nextCollection:new Date(nextCollection(Date.parse(now)).at).toISOString(),sources:(payload.sources??[]).filter(s=>s.enabled).map(s=>({handle:s.handle,platform:s.platform,role:s.source_role,lastRunAt:s.last_run_at,status:s.last_run_status,error:s.last_error})),collecting:(payload.sources??[]).filter(s=>s.enabled).length,attention:(payload.sources??[]).filter(s=>s.enabled&&!!s.last_error).length,off:(payload.sources??[]).filter(s=>!s.enabled).length,offPlatforms:switchedOff(payload.sources??[])}};},
 async sync(){await request('/api/sync',{});},
 async save(post,status){await request('/api/queue',{post_id:post.id,status:status.toLowerCase()});},
 async lookup(url){
  // Not request(): a refusal arrives as HTTP 200 with a reason, and a failure's own sentence is
  // more useful to the owner than a status code.
  const response=await fetch('/api/lookup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url})});
  const result=await response.json().catch(()=>({})) as {post?:Post|null;source?:LinkLookup['source'];reason?:string|null;error?:string|null};
  if(result.error&&!result.post)throw new Error(result.error);
  if(!response.ok&&!result.post)throw new Error(`Lookup failed (${response.status}).`);
  return {post:result.post?adaptPost(result.post):null,source:result.source??null,reason:result.reason??result.error??null};
 }
};
export async function getProvider(fixture:boolean):Promise<WorkspaceProvider>{if(!fixture)return liveProvider;const {handoffData}=await import('./fixtures');return {load:async()=>structuredClone(handoffData),sync:async()=>{},save:async()=>{}};}
