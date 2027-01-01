/**
 * The one YouTube Data API client: the Hot now Shorts search and the New formats keyword sweep.
 *
 * The watchlist only shows creators already listed, and the free story feeds carry no videos, so a
 * Short doing 2M views in the niche from an unknown channel never reached the dashboard. The
 * YouTube Data API v3 is free up to 10,000 quota units a day: search.list costs 100 units and
 * returns ids, videos.list costs 1 and returns the view counts. Both features charge one
 * per-studio time-day unit ledger in daily_jobs (`youtube:units:<day>`), always with one atomic statement
 * per request, under the one cap in config/hot-now.json, so together they stay well under the quota.
 *
 * Hot now: each run searches a few niche queries from config/hot-now.json, rotating through the list;
 * results land in hot_items as source `youtube` and Jev scores them with the Hot now questions.
 * New formats: `sweepYoutube` searches config/new-formats.json's queries, shortlists, and checks the
 * shortlisted channels against their own usual (lib/new-formats-rank.ts), storing through
 * lib/new-formats-store.ts.
 *
 * Docs: https://developers.google.com/youtube/v3/docs/search/list
 */
import {config,scoreFetched,storeItems,type HotConfig,type HotItem,type ScoreRun} from './hot-now.ts';
import {zoneDay} from './window.ts';
import {costText} from './jev.ts';
import {checkAccount,onWatchlist,shortlist,type RecentShort,type ShortlistDrops,type SweepVideo} from './new-formats-rank.ts';
import {prune,readContext,saveCandidates,type Known} from './new-formats-store.ts';
import {normaliseUrl} from './outside-posts.ts';
import {rec} from './config-read.ts';
import type {FormatsConfig} from './new-formats.ts';
import {rotate,wideSwitchedOn} from './wide-rotation.ts';

type Env=Record<string,string|undefined>;
type Fetcher=(input:string,init?:RequestInit)=>Promise<Response>;
const API='https://www.googleapis.com/youtube/v3';
export const SEARCH_UNITS=100;
export const VIDEOS_UNITS=1;
/** Shorts are three minutes at most; videoDuration=short alone lets through anything under four. */
export const MAX_SHORT_SECONDS=180;
export const YT_HEALTH_ID='youtube:health';
/** Shown on the page, so no setting name: Settings & sources names it. */
export const NO_KEY='YouTube search needs a YouTube key, which is not connected here. Settings & sources has the details.';

const items=(body:unknown):unknown[]=>{const x=rec(body).items;return Array.isArray(x)?x:[];};
const count=(v:unknown)=>{const n=typeof v==='string'||typeof v==='number'?Number(v):NaN;return Number.isFinite(n)&&n>=0?n:null;};
const text=(v:unknown)=>typeof v==='string'&&v.trim()?v.trim():null;

/* ---------------------------------------------------------------- the shared unit ledger */

export const unitsId=(now:Date)=>'youtube:units:'+zoneDay(now);
/** The one cap both features share: whatever config/hot-now.json says a studio time day may spend. */
export const dailyUnitCap=()=>config.youtube.daily_unit_cap;
/** Add units in one statement, so two runs in two requests add up instead of one overwriting the other. */
async function chargeUnits(db:D1Database,now:Date,units:number){
 await db.prepare("INSERT INTO daily_jobs (id,status,started_at,finished_at,detail) VALUES (?,'succeeded',?,?,json_object('units',?)) ON CONFLICT(id) DO UPDATE SET finished_at=excluded.finished_at,detail=json_set(COALESCE(daily_jobs.detail,'{}'),'$.units',COALESCE(json_extract(daily_jobs.detail,'$.units'),0)+?)")
  .bind(unitsId(now),now.toISOString(),new Date().toISOString(),units,units).run();
}
/** Units used this studio time day: 0 with no row, null when the row cannot be read. Unknown is never 0: a caller treats it as no room. */
export async function unitsToday(db:D1Database,now:Date):Promise<number|null>{
 try{
  const row=await db.prepare('SELECT detail FROM daily_jobs WHERE id=?').bind(unitsId(now)).first<{detail:string|null}>();
  if(!row?.detail)return 0;
  const n=Number(JSON.parse(row.detail).units);return Number.isFinite(n)?n:null;
 }catch{return null;}
}
const UNREADABLE='Today\'s YouTube unit counter could not be read, so nothing was searched.';

/* ---------------------------------------------------------------- the client */

/**
 * One API request, its units charged before it leaves because YouTube charges a failed request too. Google's
 * error body names the reason (quotaExceeded, keyInvalid); the key is scrubbed from every message anyway.
 */
async function youtubeGet(db:D1Database,now:Date,key:string,path:string,params:Record<string,string>,units:number,o:{fetcher?:Fetcher;signal?:AbortSignal}):Promise<unknown>{
 await chargeUnits(db,now,units);
 const r=await (o.fetcher??fetch)(`${API}/${path}?${new URLSearchParams({...params,key})}`,{signal:o.signal});
 if(r.ok)return r.json();
 const body=await r.json().catch(()=>null) as {error?:{message?:string;errors?:{reason?:string}[]}}|null;
 const reason=body?.error?.errors?.[0]?.reason??body?.error?.message??'';
 throw new Error(`HTTP ${r.status}${reason?': '+String(reason).slice(0,160):''}`);
}
const failed=(e:unknown,key:string)=>(e instanceof Error?e.message:'failed').replaceAll(key,'[key]');
/** search.list for Shorts by views: the one parameter set both features send. */
const shortsSearch=(q:string,publishedAfter:string,maxResults:number,region:string)=>({part:'id',type:'video',videoDuration:'short',order:'viewCount',publishedAfter,q,maxResults:String(maxResults),regionCode:region,relevanceLanguage:'en'});
const STATS='snippet,statistics,contentDetails';

/* ---------------------------------------------------------------- parsers */

/** ISO 8601 durations as YouTube writes them (PT1M5S, PT45S); null when absent or unreadable. */
export function seconds(duration:unknown):number|null{
 const m=typeof duration==='string'?duration.match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/):null;
 if(!m||duration==='P'||duration==='PT')return null;
 return Number(m[1]??0)*86400+Number(m[2]??0)*3600+Number(m[3]??0)*60+Number(m[4]??0);
}
const tooLong=(r:Record<string,unknown>)=>{const s=seconds(rec(r.contentDetails).duration);return s!==null&&s>MAX_SHORT_SECONDS;};

/** search.list: the video ids, in the order YouTube ranked them by views. */
export function parseSearch(body:unknown):string[]{
 return items(body).map(x=>rec(rec(x).id).videoId).filter((id):id is string=>typeof id==='string'&&!!id);
}

/**
 * videos.list as Hot now items: one per Short with its counts. A hidden count stays null rather than zero, and
 * anything over three minutes is dropped because it is not a Short.
 */
export function parseVideos(body:unknown,query:string):HotItem[]{
 const out:HotItem[]=[];
 for(const x of items(body)){
  const r=rec(x),sn=rec(r.snippet),st=rec(r.statistics);
  const published=Date.parse(String(sn.publishedAt??''));
  if(typeof r.id!=='string'||typeof sn.title!=='string'||!Number.isFinite(published)||tooLong(r))continue;
  out.push({id:'youtube:'+r.id,source:'youtube',channel:'YouTube: '+query,title:sn.title.trim(),url:'https://www.youtube.com/shorts/'+r.id,discussion_url:null,
   publisher:typeof sn.channelTitle==='string'?sn.channelTitle:null,snippet:typeof sn.description==='string'&&sn.description.trim()?sn.description.trim().slice(0,300):null,
   published_at:new Date(published).toISOString(),score:count(st.viewCount),comments:count(st.commentCount),rank:0,of:0});
 }
 out.sort((a,b)=>(b.score??-1)-(a.score??-1));
 return out.map((x,i)=>({...x,rank:i+1,of:out.length}));
}

/** videos.list as New formats candidates: Shorts only; a video with no channel or date is skipped, not guessed. */
function parseSweepVideos(body:unknown,queryOf:(id:string)=>string,now:Date):SweepVideo[]{
 const at=now.toISOString();const out:SweepVideo[]=[];
 for(const x of items(body)){
  const r=rec(x),sn=rec(r.snippet),st=rec(r.statistics);const id=text(r.id),title=text(sn.title),channel_id=text(sn.channelId);
  const published=Date.parse(String(sn.publishedAt??''));
  if(!id||!title||!channel_id||!Number.isFinite(published)||tooLong(r))continue;
  const th=rec(sn.thumbnails),thumb=text(rec(th.high).url)??text(rec(th.medium).url)??text(rec(th.default).url);
  out.push({id,url:'https://www.youtube.com/shorts/'+id,title,description:text(sn.description)?.slice(0,1000)??null,channel_id,channel:text(sn.channelTitle)??channel_id,
   published_at:new Date(published).toISOString(),views:count(st.viewCount),comments:count(st.commentCount),duration:seconds(rec(r.contentDetails).duration),thumbnail:thumb&&/^https:\/\//.test(thumb)?thumb:null,
   query:queryOf(id),first_seen_at:at,last_seen_at:at,account:null});
 }
 return out;
}
/** channels.list: a hidden subscriber count stays null; the uploads playlist is what playlistItems reads. */
type ChannelInfo={id:string;subscribers:number|null;handle:string|null;uploads:string|null};
function parseChannels(body:unknown):Map<string,ChannelInfo>{
 const out=new Map<string,ChannelInfo>();
 for(const x of items(body)){const r=rec(x),sn=rec(r.snippet),st=rec(r.statistics),cd=rec(rec(r.contentDetails).relatedPlaylists);const id=text(r.id);if(!id)continue;
  out.set(id,{id,subscribers:st.hiddenSubscriberCount===true?null:count(st.subscriberCount),handle:text(sn.customUrl)?.replace(/^@/,'')??null,uploads:text(cd.uploads)});}
 return out;
}
const parsePlaylist=(body:unknown):string[]=>items(body).map(x=>text(rec(rec(x).contentDetails).videoId)).filter((v):v is string=>!!v);
/** A channel's recent uploads, Shorts only, so a long video's views never set a Short's usual. */
function parseRecent(body:unknown):RecentShort[]{
 const out:RecentShort[]=[];
 for(const x of items(body)){const r=rec(x),sn=rec(r.snippet),id=text(r.id),p=Date.parse(String(sn.publishedAt??''));
  if(!id||!Number.isFinite(p)||tooLong(r))continue;out.push({id,published_at:new Date(p).toISOString(),views:count(rec(r.statistics).viewCount)});}
 return out;
}

/* ---------------------------------------------------------------- Hot now */

/**
 * Which queries this run may afford: at most `max_queries_per_run`, and never more than the day's
 * unit cap leaves room for, counting the videos.list call each one needs. Rotates from `offset` so
 * every query is searched over a day instead of the first few every time.
 */
export function planQueries(cfg:HotConfig['youtube'],offset:number,usedToday:number,wideOn=false):{queries:string[];units:number;next:number;wide?:string[]}{
 const room=Math.max(0,cfg.daily_unit_cap-usedToday);
 const wideList=(cfg as {wide_queries?:string[]}).wide_queries??[];
 // Wide discovery (lib/wide-rotation.ts): the same number of queries, so the same units, taken from the niche and wide lists by rotation.
 // `offset` is then the stream slot. With no wide list, or the switch off, the niche list rotates exactly as before.
 if(wideOn&&wideList.length){
  const n=Math.min(cfg.max_queries_per_run,cfg.queries.length+wideList.length,Math.floor(room/(SEARCH_UNITS+VIDEOS_UNITS)));
  const rot=rotate(cfg.queries,wideList,n,(cfg as {wide_share?:number}).wide_share??0.5,offset);
  return {queries:rot.terms.map(t=>t.term),units:rot.terms.length*(SEARCH_UNITS+VIDEOS_UNITS),next:rot.next,wide:rot.terms.filter(t=>t.group==='wide').map(t=>t.term)};
 }
 const n=Math.min(cfg.max_queries_per_run,cfg.queries.length,Math.floor(room/(SEARCH_UNITS+VIDEOS_UNITS)));
 const queries=Array.from({length:n},(_,i)=>cfg.queries[(offset+i)%cfg.queries.length]);
 return {queries,units:n*(SEARCH_UNITS+VIDEOS_UNITS),next:cfg.queries.length?(offset+n)%cfg.queries.length:0};
}

export type YoutubeRun={at:string;status:'succeeded'|'partial'|'failed'|'skipped'|'not_due';reason:string|null;
 queries:string[];units_run:number;units_today:number|null;stored:number;viral:number;errors:string[];next_offset:number;
 /** The searched queries that came from the wide group (lib/wide-rotation.ts). Absent: none, or a run recorded before 2026-11-24. */
 wide_queries?:string[]}&Partial<ScoreRun>;
export type YoutubeHealth={last_run_at:string|null;last_attempt_at:string;status:YoutubeRun['status'];reason:string|null;next_offset:number;run:YoutubeRun|null};

async function readJson<T>(db:D1Database,id:string):Promise<T|null>{
 const row=await db.prepare('SELECT detail FROM daily_jobs WHERE id=?').bind(id).first<{detail:string|null}>();
 try{return row?.detail?JSON.parse(row.detail) as T:null;}catch{return null;}
}
export const readYoutubeHealth=(db:D1Database)=>readJson<YoutubeHealth>(db,YT_HEALTH_ID);

/**
 * One search pass. Not due (inside `every_hours` of the last real run) and missing key are answers,
 * not errors. Units are charged to the day's ledger as each request is sent.
 */
export async function searchYoutube(db:D1Database,env:Env,options:{now?:Date;fetcher?:Fetcher;signal?:AbortSignal;cfg?:HotConfig;force?:boolean}={}):Promise<YoutubeRun>{
 const now=options.now??new Date();const cfg=options.cfg??config;const yt=cfg.youtube;const at=now.toISOString();
 const health=await readYoutubeHealth(db);const offset=health?.next_offset??0;
 const base={at,queries:[] as string[],units_run:0,units_today:0 as number|null,stored:0,viral:0,errors:[] as string[],next_offset:offset};
 if(!yt.enabled)return {...base,status:'skipped',reason:'YouTube search is switched off in the app settings.'};
 const key=env.YOUTUBE_API_KEY?.trim();
 if(!key)return {...base,status:'skipped',reason:NO_KEY};
 if(!options.force&&health?.last_run_at&&now.getTime()-Date.parse(health.last_run_at)<yt.every_hours*3600000)return {...base,status:'not_due',reason:null};
 const used=await unitsToday(db,now);
 if(used===null)return {...base,units_today:null,status:'skipped',reason:UNREADABLE};
 const plan=planQueries(yt,offset,used,wideSwitchedOn(env));
 if(!plan.queries.length)return {...base,units_today:used,status:'skipped',reason:`Today's YouTube cap of ${yt.daily_unit_cap} units is used up; it resets at studio time midnight.`};
 let units=0;const errors:string[]=[];
 const get=(path:string,params:Record<string,string>,n:number)=>{units+=n;return youtubeGet(db,now,key,path,params,n,options);};
 const after=new Date(now.getTime()-yt.published_within_days*86400000).toISOString();
 const found:{query:string;ids:string[]}[]=[];
 for(const q of plan.queries){
  try{found.push({query:q,ids:parseSearch(await get('search',shortsSearch(q,after,yt.results_per_query,yt.region),SEARCH_UNITS))});}
  catch(e){errors.push(`${q}: ${failed(e,key)}`);}
 }
 const hot:HotItem[]=[];
 for(const {query,ids} of found){
  if(!ids.length)continue;
  try{hot.push(...parseVideos(await get('videos',{part:STATS,id:ids.slice(0,50).join(',')},VIDEOS_UNITS),query));}
  catch(e){errors.push(`${query} stats: ${failed(e,key)}`);}
 }
 const stored=await storeItems(db,hot,now);
 const score=await scoreFetched(db,env,at,cfg.jev_cap_per_run,now,{fetcher:options.fetcher,signal:options.signal,youtube:true});
 const status=errors.length&&!hot.length?'failed':errors.length?'partial':'succeeded';
 return {...base,...score,status,reason:errors[0]??null,queries:plan.queries,units_run:units,units_today:used+units,stored:stored.length,viral:stored.filter(x=>(x.score??0)>=cfg.viral_min_views).length,errors,next_offset:plan.next,...(plan.wide?.length?{wide_queries:plan.wide}:{})};
}

/** The cron's YouTube pass, recorded as youtube:health. Never throws: neither Apify nor the story feeds depend on it. */
export async function youtubeAndRecord(db:D1Database,env:Env,now=new Date(),options:{fetcher?:Fetcher;signal?:AbortSignal;force?:boolean}={}):Promise<YoutubeRun|null>{
 try{
  const run=await searchYoutube(db,env,{...options,now});
  if(run.status==='not_due')return run;
  if(run.units_run)console.log(`[youtube] ${run.queries.length} queries, ${run.units_run} units (${run.units_today} today), stored ${run.stored}, ${run.viral} at 100k+, Jev scored ${run.scored??0}, ${costText({cost_usd:run.cost_usd??0,unknown_cost_calls:run.unknown_cost_calls})}`);
  if(run.reason)console.error('[youtube] '+run.reason);
  const previous=await readYoutubeHealth(db);
  const ran=run.units_run>0;
  const health:YoutubeHealth={last_run_at:ran?run.at:previous?.last_run_at??null,last_attempt_at:run.at,status:run.status,reason:run.reason,next_offset:run.next_offset,run:ran?run:previous?.run??null};
  await db.prepare("INSERT INTO daily_jobs (id,status,started_at,finished_at,detail) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,started_at=excluded.started_at,finished_at=excluded.finished_at,detail=excluded.detail").bind(YT_HEALTH_ID,run.status,now.toISOString(),new Date().toISOString(),JSON.stringify(health)).run();
  return run;
 }catch(e){console.error('[youtube] '+(e instanceof Error?e.message:'search failed'));return null;}
}

/* ---------------------------------------------------------------- New formats */

export const NO_YOUTUBE='No YouTube key is connected, so nothing was swept. Settings & sources has the details.';
export const SWEEP_OFF='The Format radar sweep is switched off in the app settings.';

/**
 * What one sweep may search. The account check is reserved first (one channels.list per 50 channels,
 * then a playlistItems.list and a videos.list per channel) along with the stats call for every 50
 * search results, so a sweep never finds candidates it then cannot afford to check. Room is the
 * shared day's cap minus what Hot now and earlier sweeps already used, and never more than
 * `max_units_per_sweep`. Rotates from `offset` so every query gets its turn across sweeps.
 */
export function planSweep(cfg:FormatsConfig,offset:number,usedToday:number,dailyCap:number,wideOn=false):{queries:string[];reserve:number;units:number;next:number;wide?:string[]}{
 const room=Math.max(0,Math.min(dailyCap-usedToday,cfg.max_units_per_sweep));
 const reserve=Math.ceil(cfg.account_check.max_channels/50)+2*cfg.account_check.max_channels;
 const cost=(n:number)=>n*SEARCH_UNITS+Math.ceil(n*cfg.results_per_query/50)*VIDEOS_UNITS+reserve;
 const wideList=cfg.wide_queries??[];
 // Wide discovery (lib/wide-rotation.ts): the same number of searches, so the same units, from the niche and wide lists by rotation.
 if(wideOn&&wideList.length){
  let m=Math.min(cfg.max_queries_per_sweep,cfg.queries.length+wideList.length);
  while(m>0&&cost(m)>room)m--;
  const rot=rotate(cfg.queries,wideList,m,cfg.wide_share??0.5,offset);
  return {queries:rot.terms.map(t=>t.term),reserve,units:rot.terms.length?cost(rot.terms.length):0,next:rot.next,wide:rot.terms.filter(t=>t.group==='wide').map(t=>t.term)};
 }
 let n=Math.min(cfg.max_queries_per_sweep,cfg.queries.length);
 while(n>0&&cost(n)>room)n--;
 const queries=Array.from({length:n},(_,i)=>cfg.queries[(offset+i)%cfg.queries.length]);
 return {queries,reserve,units:n?cost(n):0,next:cfg.queries.length?(offset+n)%cfg.queries.length:0};
}

export type SweepRun={at:string;status:'succeeded'|'partial'|'failed'|'skipped';reason:string|null;queries:string[];
 /** The searched queries that came from the wide group (lib/wide-rotation.ts). Absent: none, or a sweep recorded before 2026-11-24. */
 wide_queries?:string[];units_run:number;units_today:number|null;
 swept:number;shortlisted:number;channels_checked:number;dropped:ShortlistDrops|null;errors:string[];next_offset:number};
const chunks=<T>(xs:T[],n:number)=>Array.from({length:Math.ceil(xs.length/n)},(_,i)=>xs.slice(i*n,i*n+n));

/**
 * One YouTube sweep for New formats: search, shortlist, account check, store. Never asks Jev or Claude; the
 * label pass in lib/new-formats.ts does that. A missing key or an empty quota is an answer, not an error.
 */
export async function sweepYoutube(db:D1Database,env:Env,options:{cfg:FormatsConfig;now?:Date;fetcher?:Fetcher;signal?:AbortSignal;offset?:number;dailyCap?:number;
 watchlist?:()=>Promise<Set<string>>;collected?:()=>Promise<Known>}):Promise<SweepRun>{
 const now=options.now??new Date(),cfg=options.cfg,at=now.toISOString(),offset=options.offset??0;
 const base:SweepRun={at,status:'skipped',reason:null,queries:[],units_run:0,units_today:null,swept:0,shortlisted:0,channels_checked:0,dropped:null,errors:[],next_offset:offset};
 if(!cfg.enabled)return {...base,reason:SWEEP_OFF};
 const key=env.YOUTUBE_API_KEY?.trim();
 if(!key)return {...base,reason:NO_YOUTUBE};
 const used=await unitsToday(db,now),cap=options.dailyCap??dailyUnitCap();
 // An unreadable ledger is unknown, so the sweep assumes the cap is spent rather than risk passing it.
 const plan=planSweep(cfg,offset,used??cap,cap,wideSwitchedOn(env));
 if(!plan.queries.length)return {...base,units_today:used,reason:used===null?UNREADABLE:`Today's shared YouTube cap of ${cap} units has too little left for a sweep; it resets at studio time midnight.`};
 let units=0;const errors:string[]=[];
 const get=async(path:string,params:Record<string,string>,n:number,what:string)=>{
  units+=n;
  try{return await youtubeGet(db,now,key,path,params,n,options);}catch(e){errors.push(`${what}: ${failed(e,key)}`);return null;}
 };
 const after=new Date(now.getTime()-cfg.published_within_days*86400000).toISOString();
 const foundBy=new Map<string,string>();
 for(const q of plan.queries){
  const body=await get('search',shortsSearch(q,after,cfg.results_per_query,cfg.region),SEARCH_UNITS,q);
  if(body)for(const id of parseSearch(body))if(!foundBy.has(id))foundBy.set(id,q);
 }
 const swept:SweepVideo[]=[];
 for(const ids of chunks([...foundBy.keys()],50)){
  const body=await get('videos',{part:STATS,id:ids.join(',')},VIDEOS_UNITS,'video stats');
  if(body)swept.push(...parseSweepVideos(body,id=>foundBy.get(id)??'',now));
 }
 const {watch,collected,dismissed}=await readContext(db,options);
 const isCollected=(v:SweepVideo)=>collected.ids.has('youtube:'+v.id)||collected.urls.has(normaliseUrl(v.url))||collected.urls.has(normaliseUrl('https://www.youtube.com/watch?v='+v.id));
 let {keep,dropped}=shortlist(swept,cfg.shortlist,{watch,collected:isCollected,dismissed},now);
 // Account check, fastest videos' channels first, at most max_channels.
 const channelIds=[...new Set(keep.map(v=>v.channel_id))].slice(0,cfg.account_check.max_channels);
 const info=new Map<string,ChannelInfo>();
 for(const ids of chunks(channelIds,50)){const body=await get('channels',{part:STATS,id:ids.join(',')},1,'channels');if(body)for(const [k,v] of parseChannels(body))info.set(k,v);}
 // The @handle is only known now, so the watchlist test runs again on it.
 const before=keep.length;keep=keep.filter(v=>!onWatchlist(watch,info.get(v.channel_id)?.handle));dropped={...dropped,watchlist:dropped.watchlist+before-keep.length};
 const recent=new Map<string,RecentShort[]>();
 for(const id of channelIds){
  const c=info.get(id);if(!c?.uploads||!keep.some(v=>v.channel_id===id))continue;
  const list=await get('playlistItems',{part:'contentDetails',playlistId:c.uploads,maxResults:String(Math.min(50,cfg.account_check.recent_uploads))},1,'uploads of '+id);
  const ids=list?parsePlaylist(list):[];if(!ids.length)continue;
  const stats=await get('videos',{part:STATS,id:ids.join(',')},1,'recent Shorts of '+id);
  if(stats)recent.set(id,parseRecent(stats));
 }
 const stored=await saveCandidates(db,keep,at,v=>{const c=info.get(v.channel_id),r=recent.get(v.channel_id);return {...v,account:c&&r?checkAccount(v,r,cfg,{subscribers:c.subscribers,handle:c.handle},now):null};});
 await prune(db,now,cfg.keep_days);
 const status=errors.length&&!swept.length?'failed':errors.length?'partial':'succeeded';
 return {...base,status,reason:errors[0]??null,queries:plan.queries,units_run:units,units_today:(used??0)+units,swept:swept.length,shortlisted:stored.length,channels_checked:recent.size,dropped,errors,next_offset:plan.next,...(plan.wide?.length?{wide_queries:plan.wide}:{})};
}
