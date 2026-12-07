import configJson from '../config/sources.json';
import {get,normalize,type FieldMap,type SourceConfig} from './normalize';
import {sourceConfigs} from './source-config';
import {ingest} from './ingest';
import {importInput,postInput} from './validation';
import {withReason,type Platform} from './model';
import type {SyncRun} from './sync';
import {z} from 'zod';

/**
 * OneUp analytics: your own accounts read from the platforms' own insights, free with the
 * OneUp plan. It is read FIRST for every own account that carries a `oneup_id` in
 * config/sources.json; the Apify task on the same entry keeps running and stays the fallback, and
 * because a OneUp read is newer than the morning Apify run, ingest's "older snapshot never replaces
 * a newer one" rule is what makes Apify fill in only what OneUp did not cover.
 *
 * Field maps live in config/sources.json under `oneup`, like every other source; this file only
 * lifts what OneUp does not hand over directly (the D1 post id, the stored URL, a UTC timestamp)
 * into `_oneup` so lib/normalize.ts can stay the one normalizer.
 */
export type OneUpPlatform={posts:string;list:string;overview:string|null;followers:string|null;fields:FieldMap};
export const oneupConfig=(configJson as unknown as {oneup:{window:string;platforms:Record<Platform,OneUpPlatform>}}).oneup;
export const ONEUP_BASE='https://analyze.oneupapp.io';
/** Snapshots carry this so a chart never reads the switch from a scraped count to OneUp's as a gain. */
export const ONEUP_SOURCE='oneup';
/** YouTube Analytics lags 1-3 days: a short this young reads 0 views in OneUp while it has thousands. */
export const YOUTUBE_LAG_MS=72*3600000;
export const FACEBOOK_PLAYS_NOTE='Facebook views are Meta reel plays from OneUp, about 2.2x the scraped count used before this change, so earlier Facebook snapshots are not comparable';
export const FACEBOOK_COMMENTS_NOTE='OneUp reports Facebook comments only combined with shares';
export const TIKTOK_SAVES_NOTE='OneUp does not report TikTok saves per post';
export const CARRIED_NOTE=(field:string)=>`${field} carried from the last Apify read, which OneUp does not report`;
/**
 * A count OneUp cannot give (TikTok saves, Facebook comments) keeps the value the last Apify read
 * stored instead of being nulled every 8 hours. Apify's morning read lands first in the same tick,
 * so the carried value is at most a day old, and the row says where it came from.
 */
export function carryForward<T extends {saves:number|null;comments:number|null;missing_reason:string|null}>(post:T,stored:Prior|undefined):T{
 let next=post;
 for(const field of ['saves','comments'] as const){
  const kept=stored?.[field];
  if(next[field]===null&&typeof kept==='number'){
   const reason=(next.missing_reason??'').split('; ').filter(x=>x&&x!==field+' unavailable in source').join('; ');
   next={...next,[field]:kept,missing_reason:withReason(reason,CARRIED_NOTE(field==='saves'?'Saves':'Comments'))};
  }
 }
 return next;
}
export const YOUTUBE_LAG_NOTE='YouTube analytics lag 1-3 days, so views under 72 hours old are not read from OneUp';

export type OneUpClient={fetch?:typeof fetch;sleep?:(ms:number)=>Promise<void>;signal?:AbortSignal};

/**
 * One GET. The key travels as a query parameter, so no error message ever includes the URL.
 * OneUp intermittently answers 503 "temporarily unable to verify your API key"; that and 429/5xx
 * are retried twice with backoff, anything else fails at once.
 */
export async function oneupGet(path:string,params:Record<string,string>,key:string,client:OneUpClient={}):Promise<unknown>{
 const call=client.fetch??fetch,sleep=client.sleep??((ms:number)=>new Promise<void>(r=>setTimeout(r,ms)));
 const url=new URL(path,ONEUP_BASE);
 for(const [k,v] of Object.entries(params))url.searchParams.set(k,v);
 url.searchParams.set('apiKey',key);
 let last=`OneUp ${path} failed`;
 for(let attempt=0;attempt<3;attempt++){
  if(attempt)await sleep(1500*attempt);
  let response:Response;
  try{response=await call(url.toString(),{signal:client.signal,headers:{accept:'application/json'}});}
  catch(e){last=`OneUp ${path}: ${e instanceof Error?e.name:'network error'}`;if(client.signal?.aborted)break;continue;}
  if(response.ok)return await response.json();
  last=`OneUp ${path} answered ${response.status}`;
  if(response.status!==429&&response.status<500)break;
 }
 throw new Error(last);
}

const SHORTCODE='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
/**
 * Instagram's media pk from a permalink. OneUp hands over the Graph media id, which is not what
 * Apify stores; the shortcode in the URL is the pk in base64url, so decoding it lands on the
 * existing `instagram:<pk>` row instead of a duplicate.
 */
export function instagramPk(permalink:unknown):string|null{
 const match=typeof permalink==='string'?/instagram\.com\/(?:[^/?#]+\/)?(?:reels?|p|tv)\/([A-Za-z0-9_-]+)/.exec(permalink):null;
 if(!match)return null;
 let n=BigInt(0);const base=BigInt(64);
 for(const c of match[1].slice(0,11)){const i=SHORTCODE.indexOf(c);if(i<0)return null;n=n*base+BigInt(i);}
 return n.toString();
}
/** OneUp timestamps are UTC written as "Y-m-d H:i:s"; read bare, a JS Date would take them as local time. */
export function utc(value:unknown):string|null{
 if(typeof value!=='string'||!value.trim())return null;
 const s=value.trim();const iso=/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(s)?s.replace(' ','T')+'Z':s;
 const t=Date.parse(iso);return Number.isFinite(t)?new Date(t).toISOString():null;
}
const stripQuery=(u:unknown)=>typeof u==='string'?u.split('?')[0]:null;

/** What is already stored for a post, so a OneUp read keeps its URL, publish time and Apify extras. */
export type Prior={id:string;url:string;published_at:string;raw:Record<string,unknown>|null;saves?:number|null;comments?:number|null};

/**
 * Wrap a OneUp row so the shared field map can read it. Returns null for a row whose identity
 * cannot be derived (no permalink, no id). `prior` is keyed by D1 post id; `facebook` maps a
 * Facebook video id to the stored post, because Apify keyed Facebook by post id and OneUp by video id.
 */
export function envelope(platform:Platform,row:Record<string,unknown>,handle:string,prior:Map<string,Prior>,facebook:Map<string,Prior>=new Map()):Record<string,unknown>|null{
 const native=platform==='Instagram'?instagramPk(row.permalink):row.id==null?null:String(row.id);
 if(!native)return null;
 const stored=platform==='Facebook'?facebook.get(native)??prior.get('facebook:'+native):prior.get(platform.toLowerCase()+':'+native);
 const id=stored?stored.id.slice(stored.id.indexOf(':')+1):native;
 const fresh=platform==='Instagram'?row.permalink:platform==='TikTok'?stripQuery(row.share_url):platform==='YouTube'?`https://www.youtube.com/shorts/${native}`:row.permalink_url;
 const published=utc(platform==='Instagram'?row.timestamp:platform==='TikTok'?row.create_time:platform==='YouTube'?row.published_at:row.created_time);
 const {media_url:_media,...oneup}=row;
 const stats=(row.stats??{}) as Record<string,unknown>;
 // TikTok reports duration in minutes.
 const minutes=platform==='TikTok'&&typeof stats.video_duration==='number'?stats.video_duration:null;
 const thumbnail=row.thumbnail_url??row.full_picture;
 return {...(stored?.raw??{}),oneup,metric_source:ONEUP_SOURCE,...(typeof thumbnail==='string'?{thumbnailUrl:thumbnail}:{}),
  _oneup:{id,url:stored?.url??fresh??null,published:stored?.published_at??published,handle,duration:minutes===null?null:Math.round(minutes*60*10)/10}};
}

/** Platform caveats, said on the row instead of left for someone to rediscover. */
export function oneupNotes(platform:Platform,reason:string|null):string|null{
 let r=reason;
 if(platform==='TikTok')r=withReason(r??'',TIKTOK_SAVES_NOTE);
 if(platform==='Facebook'){r=withReason(r??'',FACEBOOK_PLAYS_NOTE);r=withReason(r,FACEBOOK_COMMENTS_NOTE);}
 return r||null;
}
export const youtubeLagging=(platform:Platform,published:string,now:Date)=>platform==='YouTube'&&now.getTime()-Date.parse(published)<YOUTUBE_LAG_MS;

/** A config entry shaped for normalize(): the account's identity with OneUp's field map. */
export const oneupSource=(account_id:string,handle:string,platform:Platform):SourceConfig=>({account_id,handle,platform,type:'apify',enabled:true,fields:oneupConfig.platforms[platform].fields});

export async function fetchOneUpPosts(platform:Platform,socialId:string,key:string,client:OneUpClient={}):Promise<Record<string,unknown>[]>{
 const cfg=oneupConfig.platforms[platform];
 const body=await oneupGet(cfg.posts,{social_network_id:socialId,preset:oneupConfig.window},key,client);
 const list=get(body,cfg.list);
 if(!Array.isArray(list))throw new Error(`OneUp ${cfg.posts} returned no ${cfg.list} list`);
 return list.filter((r):r is Record<string,unknown>=>!!r&&typeof r==='object');
}
export async function fetchOneUpFollowers(platform:Platform,socialId:string,key:string,client:OneUpClient={}):Promise<number|null>{
 const cfg=oneupConfig.platforms[platform];
 if(!cfg.overview||!cfg.followers)return null;
 const value=get(await oneupGet(cfg.overview,{social_network_id:socialId,preset:'last_7_days'},key,client),cfg.followers);
 return typeof value==='number'&&Number.isFinite(value)&&value>=0?value:null;
}

export type OneUpResult={ran:boolean;imported:number;skipped_snapshots:number;runs:SyncRun[];error:string|null};
type Env=Record<string,string|undefined>;

/**
 * Read every own account that has a `oneup_id` and merge it through the shared ingest path.
 * Ignores the dashboard's enable toggle on purpose: that toggle stops a paid Apify task (Facebook is
 * off to save money), and OneUp costs nothing.
 */
export async function syncOneUp(db:D1Database,env:Env,options:{client?:OneUpClient;now?:Date}={}):Promise<OneUpResult>{
 const key=env.ONEUP_API_KEY;
 if(!key)return {ran:false,imported:0,skipped_snapshots:0,runs:[],error:'Missing ONEUP_API_KEY in the Worker environment.'};
 const now=options.now??new Date(),observedAt=now.toISOString();
 const own=sourceConfigs.filter(s=>s.oneup_id&&!s.fallback);
 if(!own.length)return {ran:false,imported:0,skipped_snapshots:0,runs:[],error:null};
 // Stored rows are read in two steps so a sync reads raw records only for the posts OneUp returned: first the id and url of
 // every own post (no payload; the url maps a Facebook video to its post), then, after the fetch, the raw record, saves and
 // comments of just the rows a OneUp post lands on. It used to read and parse the raw record of every own post (632 posts,
 // 3.2 MB a sync and growing), although only the posts inside OneUp's 30-day window can match.
 const index=await db.prepare(`SELECT id,url FROM posts WHERE account_id IN (${own.map(()=>'?').join(',')})`).bind(...own.map(s=>s.account_id)).all<{id:string;url:string}>();
 const known=new Set(index.results.map(r=>r.id)),facebookIds=new Map<string,string>();
 for(const r of index.results){const m=/facebook\.com\/(?:reel|watch\/?\?v=|[^/]+\/videos)\/?(\d+)/.exec(r.url);if(r.id.startsWith('facebook:')&&m)facebookIds.set(m[1],r.id);}
 const fetched:{s:typeof own[number];rows:Record<string,unknown>[]|null;error:unknown}[]=[];
 for(const s of own){try{fetched.push({s,rows:await fetchOneUpPosts(s.platform,s.oneup_id!,key,options.client),error:null});}catch(e){fetched.push({s,rows:null,error:e});}}
 // The stored post each OneUp row lands on, by the same identity envelope() uses.
 const wanted=new Set<string>();
 for(const {s,rows} of fetched)for(const row of rows??[]){
  const native=s.platform==='Instagram'?instagramPk(row.permalink):row.id==null?null:String(row.id);if(!native)continue;
  const id=s.platform==='Facebook'?facebookIds.get(native)??'facebook:'+native:s.platform.toLowerCase()+':'+native;
  if(known.has(id))wanted.add(id);
 }
 const ids=[...wanted],parts:string[][]=[];for(let i=0;i<ids.length;i+=500)parts.push(ids.slice(i,i+500));
 const stored=(await Promise.all(parts.map(part=>db.prepare("SELECT id,url,published_at,json_extract(payload,'$.raw') raw,json_extract(payload,'$.saves') saves,json_extract(payload,'$.comments') comments FROM posts WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(part)).all<{id:string;url:string;published_at:string;raw:string|null;saves:number|null;comments:number|null}>()))).flatMap(r=>r.results);
 const prior=new Map<string,Prior>(stored.map(r=>{let raw:Record<string,unknown>|null=null;try{raw=r.raw?JSON.parse(r.raw):null;}catch{}return [r.id,{id:r.id,url:r.url,published_at:r.published_at,raw,saves:r.saves,comments:r.comments}];}));
 const facebook=new Map<string,Prior>();
 for(const [video,id] of facebookIds){const p=prior.get(id);if(p)facebook.set(video,p);}
 const runs:SyncRun[]=[];const posts:unknown[]=[];
 for(const {s,rows,error} of fetched){
  try{
   if(!rows)throw error;
   const source=oneupSource(s.account_id,s.handle,s.platform);
   let lagging=0,rejected=0;
   for(const row of rows){
    const wrapped=envelope(s.platform,row,s.handle,prior,facebook);
    if(!wrapped){rejected++;continue;}
    let p;try{p=normalize(wrapped,source,observedAt);}catch{rejected++;continue;}
    if(!p)continue;
    // Apify still collects the young shorts; a OneUp 0 would be written over a real count.
    if(youtubeLagging(s.platform,p.published_at,now)){lagging++;continue;}
    posts.push(carryForward({...p,missing_reason:oneupNotes(s.platform,p.missing_reason)},prior.get(p.id)));
   }
   const notes=[`Read from OneUp (${rows.length} posts in ${oneupConfig.window.replace(/_/g,' ')})`,lagging?`${lagging} YouTube posts under 72 hours left to Apify`:null,rejected?`${rejected} rows without a usable id or timestamp`:null,s.platform==='TikTok'&&rows.length>=100?'OneUp returned 100 TikTok posts, its apparent ceiling; older posts in the window may be missing':null].filter(Boolean);
   runs.push({account_id:s.account_id,status:'succeeded',reason:notes.join('; '),posts_count:rows.length-lagging-rejected});
  }catch(e){runs.push({account_id:s.account_id,status:'failed',reason:(e instanceof Error?e.message:'OneUp request failed')+'. Apify stays the fallback.',posts_count:0});}
 }
 const parsed=importInput.extend({posts:z.array(postInput).max(10000)}).safeParse({posts,runs});
 if(!parsed.success)return {ran:true,imported:0,skipped_snapshots:0,runs,error:'OneUp validation failed: '+parsed.error.issues.slice(0,5).map(x=>x.path.join('.')+': '+x.message).join('\n')};
 const result=await ingest(db,parsed.data);
 return {ran:true,imported:result.imported,skipped_snapshots:result.skipped,runs,error:null};
}
