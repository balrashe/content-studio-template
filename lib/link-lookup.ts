/**
 * Link lookup: the owner pastes any Instagram or TikTok video link and gets its script with
 * timestamps, its numbers and its caption, without the creator being on the watchlist.
 *
 * Three answers, cheapest first, so the same link is never paid for twice:
 *   1. The video is already a collected post: return it, buying only its missing transcript through
 *      transcribeOne (same ledger, same refusals as the drawer's button).
 *   2. The link was looked up before: return the stored row from `link_lookups`.
 *   3. Otherwise buy it. Instagram is one call: apple_yang/instagram-transcripts-scraper returns the
 *      script plus likes, comments, duration, author and post time, but no play count, so views stay
 *      null with a reason. TikTok's transcript actor returns only the script, so apidojo/tiktok-scraper
 *      (about $0.0003 a video) runs beside it for the numbers.
 *
 * A looked-up post lives in `link_lookups`, never in `posts`: it is research, and letting it into a
 * creator's baseline or your own metrics would move numbers the owner did not collect.
 */
import type {Post} from './model';
import {actors,applyTranscript,claimUnits,closeOnDemand,guardedRunActor,inputFor,keysOfRow,keysOfUrl,ON_DEMAND_DAILY_LIMIT,readTranscript,rowError,transcribeOne,type BeatDeriver,type SponsorCheck,type TranscribablePlatform} from './transcripts.ts';

export const STATS_ACTOR='apidojo~tiktok-scraper';
/** A lookup row stuck in `pending` this long is treated as abandoned, so the link can be retried. */
export const PENDING_STALE_MS=5*60000;

export type LinkTarget={platform:TranscribablePlatform;key:string;url:string;handle:string|null};
export type LookupResult={post:Post|null;source:'library'|'cache'|'bought'|null;reason:string|null;error:string|null};

/**
 * The canonical form of a pasted link, or null when it is not a single Instagram or TikTok video.
 * Short links (vm.tiktok.com, instagr.am) are refused rather than resolved: following them would mean
 * fetching a page the Worker cannot see reliably, and the full link is one tap away in either app.
 */
export function parseLink(input:string):LinkTarget|null{
 const raw=input.trim();
 if(!raw||raw.length>500)return null;
 let u:URL;
 try{u=new URL(/^https?:\/\//i.test(raw)?raw:'https://'+raw);}catch{return null;}
 const host=u.hostname.toLowerCase().replace(/^(www\.|m\.)/,'');
 if(host==='instagram.com'){
  const m=u.pathname.match(/^\/(?:[A-Za-z0-9._]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/);
  return m?{platform:'Instagram',key:'ig:'+m[1],url:`https://www.instagram.com/reel/${m[1]}/`,handle:null}:null;
 }
 if(host==='tiktok.com'){
  const m=u.pathname.match(/^\/@([A-Za-z0-9._-]+)\/video\/(\d+)/);
  return m?{platform:'TikTok',key:'tt:'+m[2],url:`https://www.tiktok.com/@${m[1]}/video/${m[2]}`,handle:m[1].toLowerCase()}:null;
 }
 return null;
}

const rec=(v:unknown)=>v&&typeof v==='object'?v as Record<string,unknown>:{};
const num=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:null;
const str=(v:unknown)=>typeof v==='string'&&v.trim()?v.trim():null;
const https=(v:unknown)=>typeof v==='string'&&/^https:\/\//.test(v)?v:null;
const iso=(seconds:unknown)=>typeof seconds==='number'&&Number.isFinite(seconds)&&seconds>0?new Date(seconds*1000).toISOString():null;

/**
 * Build the Post the drawer renders. Metrics the source did not return stay null and are named in
 * `missing_reason`; nothing is estimated. `transcript` is applied afterwards by applyTranscript, the
 * same function every bought script goes through, so hooks and beats are derived identically.
 */
export function lookupPost(target:LinkTarget,transcriptRow:unknown,statsRow:unknown,now:Date):Post{
 const t=rec(transcriptRow),s=rec(statsRow);
 const missing:string[]=[];
 let id:string,creator:string|null,published:string|null,views:number|null,likes:number|null,comments:number|null,saves:number|null,duration:number|null,caption:string|null,thumbnail:string|null;
 if(target.platform==='Instagram'){
  id=str(t.pk)&&/^\d+$/.test(String(t.pk))?'instagram:'+t.pk:'lookup:'+target.key;
  creator=str(t.userName);published=iso(t.createTime);
  views=null;missing.push('Instagram does not return a play count to this lookup.');
  likes=num(t.likeCount);comments=num(t.commentCount);saves=null;duration=num(t.duration);
  caption=str(t.title);thumbnail=https(t.img);
 }else{
  const ok=statsRow!==undefined&&statsRow!==null&&!s.error&&!s.noResults;
  const video=rec(s.video),channel=rec(s.channel);
  id='tiktok:'+target.key.slice(3);
  creator=str(channel.username)??target.handle;
  published=str(s.uploadedAtFormatted)??iso(s.uploadedAt);
  views=ok?num(s.views):null;likes=ok?num(s.likes):null;comments=ok?num(s.comments):null;saves=ok?num(s.bookmarks):null;
  duration=num(video.duration);caption=str(s.title);thumbnail=https(video.cover);
  if(!ok)missing.push('TikTok returned no views, likes or comments for this video'+(str(s.message)?': '+str(s.message):'.'));
 }
 if(!published)missing.push('No post date was returned.');
 const handle=(creator??'unknown').replace(/^@/,'').toLowerCase();
 return {id,account_id:`lookup-${handle}-${target.platform}`,platform:target.platform,creator:handle,own:false,
  // An unknown date is not "now": the epoch keeps the row out of every recent window instead of
  // presenting it as fresh, and missing_reason says why.
  published_at:published??new Date(0).toISOString(),url:target.url,views,likes,comments,saves,
  hook:null,hook_source:null,transcript:null,transcript_source:null,transcript_segments:[],format_class:'other',cta_type:null,cta_keyword:null,theme:null,theme_tags:[],human_reviewed:false,duration,on_screen:null,beats:[],beats_source:null,why:null,
  sponsored:false,sponsored_reason:null,missing_reason:missing.length?missing.join(' '):null,example:false,baseline:null,baseline_n:0,views_vs_floor:null,is_outlier:null,observed_at:now.toISOString(),
  raw:{source:'link-lookup',caption,thumbnailUrl:thumbnail,transcript_error:rowError(transcriptRow)}};
}

type Options={sponsored:SponsorCheck;beats:BeatDeriver;signal?:AbortSignal;now?:Date};
const refuse=(reason:string,post:Post|null=null):LookupResult=>({post,source:null,reason,error:null});

/** A collected post for this link, matched by TikTok id or Instagram shortcode in its URL. */
async function collected(db:D1Database,target:LinkTarget):Promise<{id:string;payload:string}|null>{
 if(target.platform==='TikTok')return db.prepare('SELECT id,payload FROM posts WHERE id=?').bind('tiktok:'+target.key.slice(3)).first<{id:string;payload:string}>();
 // A substring match cannot seek an index, but SQLite scans the url index alone (url and rowid, no payloads) to find it, and
 // the lowest matching rowid is the row the old full-table scan stopped at.
 const {results}=await db.prepare('SELECT rowid rid FROM posts WHERE instr(url,?)>0').bind('/'+target.key.slice(3)+'/').all<{rid:number}>();
 if(!results.length)return null;
 return db.prepare('SELECT id,payload FROM posts WHERE rowid=?').bind(Math.min(...results.map(r=>r.rid))).first<{id:string;payload:string}>();
}

export async function lookupLink(db:D1Database,env:Record<string,string|undefined>,input:string,options:Options):Promise<LookupResult>{
 const now=options.now??new Date();
 const target=parseLink(input);
 if(!target)return refuse('Paste a full Instagram reel or post link (instagram.com/reel/…) or a TikTok video link (tiktok.com/@name/video/…). Short share links are not supported.');

 const known=await collected(db,target);
 if(known){
  const post=JSON.parse(known.payload) as Post;
  if(post.transcript)return {post,source:'library',reason:null,error:null};
  const one=await transcribeOne(db,env,known.id,options);
  if(one.error)return {post,source:'library',reason:null,error:one.error};
  return {post:one.post??post,source:'library',reason:one.reason,error:null};
 }

 const cached=await db.prepare('SELECT status,payload,updated_at FROM link_lookups WHERE id=?').bind(target.key).first<{status:string;payload:string|null;updated_at:string}>();
 if(cached?.status==='done'&&cached.payload)return {post:JSON.parse(cached.payload) as Post,source:'cache',reason:null,error:null};
 if(cached?.status==='pending'&&now.getTime()-Date.parse(cached.updated_at)<PENDING_STALE_MS)return refuse('This link is already being looked up. Try again in a minute.');

 const token=env.APIFY_TOKEN;
 if(!token)return {post:null,source:null,reason:null,error:'Missing APIFY_TOKEN in the Worker environment. Add it to .dev.vars next to INGEST_TOKEN.'};
 // The daily on-demand ledger is the drawer button's, so pasted links and clicked transcripts share
 // one ceiling. Claimed before the pending row, so a refused claim leaves nothing behind.
 if(!await claimUnits(db,ON_DEMAND_DAILY_LIMIT,1,now))return refuse(`Today's on-demand transcript budget is spent (${ON_DEMAND_DAILY_LIMIT} videos). Try again tomorrow.`);
 // The pending row is the lock: a second paste of the same link while the first is running is
 // refused above instead of paying again.
 const stamp=now.toISOString();
 await db.prepare("INSERT INTO link_lookups (id,url,platform,status,created_at,updated_at) VALUES (?,?,?,'pending',?,?) ON CONFLICT(id) DO UPDATE SET status='pending',updated_at=excluded.updated_at").bind(target.key,target.url,target.platform,stamp,stamp).run();
 const release=async(reason:string)=>{await db.prepare('DELETE FROM link_lookups WHERE id=? AND status=?').bind(target.key,'pending').run();await closeOnDemand(db,'partial',{last_error:reason},now);};

 let transcriptRows:unknown[],statsRows:unknown[]=[];
 try{
  const [words,numbers]=await Promise.all([
   guardedRunActor(db,env,actors[target.platform],inputFor(target.platform,[target.url]),token,options.signal,async run=>{await closeOnDemand(db,'running',{last_run:run.id,last_lookup:target.key},now);},{items:5}),
   target.platform==='TikTok'?guardedRunActor(db,env,STATS_ACTOR,{startUrls:[target.url],maxItems:1},token,options.signal,undefined,{items:2,maxChargeUsd:0.02}):Promise.resolve(null)
  ]);
  if(!words.ok){await release(words.reason);return refuse(words.reason);}
  transcriptRows=words.rows;
  // Missing numbers are not fatal: the script is the main thing the owner asked for.
  if(numbers?.ok)statsRows=numbers.rows;
 }catch(e){
  const message=e instanceof Error?e.message:'The lookup actor failed';
  await release(message);
  return {post:null,source:null,reason:null,error:message};
 }

 const keys=new Set(keysOfUrl(target.url));
 const row=transcriptRows.find(r=>keysOfRow(target.platform,r).some(k=>keys.has(k)))??(transcriptRows.length===1?transcriptRows[0]:undefined);
 if(target.platform==='Instagram'&&row===undefined){
  await release('no row');
  return refuse('Instagram returned nothing for this link. It may be private, deleted, or not a video.');
 }
 const stats=statsRows[0];
 let post=lookupPost(target,row,stats,now);
 const words=row===undefined?null:readTranscript(target.platform,row);
 if(words)post=applyTranscript(post,words,options.beats);
 else post={...post,missing_reason:[post.missing_reason,rowError(row)??'No speech was found in this video, so there is no transcript.'].filter(Boolean).join(' ')};
 // A pasted ad is still shown, but flagged, so it is never mistaken for an organic result.
 const paid=options.sponsored(post);
 if(paid)post={...post,sponsored:true,sponsored_reason:paid};
 // Stored even with no speech: the call was paid for, and a second paste must not pay again.
 await db.prepare("UPDATE link_lookups SET status='done',post_id=?,payload=?,updated_at=? WHERE id=?").bind(post.id,JSON.stringify(post),new Date().toISOString(),target.key).run();
 await closeOnDemand(db,'succeeded',{last_lookup:target.key},now);
 return {post,source:'bought',reason:null,error:null};
}

/** Every finished lookup, newest first, for the film list and the drawer. */
export async function listLookups(db:D1Database,limit=500):Promise<Post[]>{
 const {results}=await db.prepare("SELECT payload FROM link_lookups WHERE status='done' AND payload IS NOT NULL ORDER BY updated_at DESC LIMIT ?").bind(limit).all<{payload:string}>();
 return results.map(r=>JSON.parse(r.payload) as Post);
}

