import {authorize,type AuthEnv} from './auth';
import {rateLimit,type RateLimitedEnv} from './agent-guard';
import {ApiError,apiError,choiceParam,fallback} from './api';
export {hotView} from './agent-guard';
import {median,type Post} from './model';
import {RAW_CAPTION_SQL,inWindow,planPosts,readHotPosts,readMeta,readPlanned,windowed} from './posts-read';
import {blowingUp,readHot,readViralRows,viralVideos,type DiscoveredRow} from './hot-now';
import {NEW_HOURS,decode,isNew,sureCreative} from './content-workspace/decode';
import {creativeLabel} from './creative-formats';
import {currentLabel,inputOf,weeklyDecodes} from './decode-weekly';
import {readOutside,readOutsideHealth} from './decode-outside';
import {hasText,needsLabel,captionOf,failureState,inputHash,readFailures,LABEL_VERSION} from './jev';
import {readJevHealth} from './jev-labels';
import {openingLine} from './hooks-analysis';
import {listLookups} from './link-lookup';
import {rosterFor} from './sources';

/**
 * Read-only views for the scoped agent API (app/api/agent/*). Every view is built from the same
 * libraries the dashboard pages use, trimmed to what an outside agent needs: no raw Apify payloads,
 * no headers, no environment values, no error text from upstream services.
 */
export type AgentEnv=AuthEnv&RateLimitedEnv&{DB:D1Database};

export const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});

/**
 * The one wrapper every agent route goes through, in this order: authorize, rate limit, handle.
 * Every response, errors included, is no-store, and each request leaves exactly one log line with
 * the route, method, status and time. A thrown error becomes a generic 500 so no internals leak.
 */
export async function agentRoute(req:Request,route:string,env:AgentEnv,handle:()=>Promise<Response>):Promise<Response>{
 const finish=(res:Response)=>{
  const headers=new Headers(res.headers);headers.set('Cache-Control','no-store');
  console.log(`agent ${route} ${req.method} ${res.status} ${new Date().toISOString()}`);
  return new Response(res.body,{status:res.status,statusText:res.statusText,headers});
 };
 const denied=await authorize(req,env);
 if(denied)return finish(denied);
 const limited=await rateLimit(env,route);
 if(limited)return finish(limited);
 try{return finish(await handle());}
 // A refusal of the caller's own input keeps its sentence and status; anything else stays a generic 500.
 catch(e){return finish(e instanceof ApiError?apiError(e.status,e.code,e.message):apiError(500,'internal','Agent request failed.'));}
}

/** `?days=` from a short allow-list: absent is the default, a value not on the list is a 400 (lib/api.ts choiceParam). */
export const daysParam=(req:Request,allowed:number[],fallback:number):number=>choiceParam(req,'days',allowed,fallback);

/*
 * The narrow post reads (index, planner, tiers, the cached studio time window) moved to lib/posts-read.ts so the owner routes
 * share them. Re-exported here so agent routes, agent-brief and their tests keep importing them from this module.
 */
export {inWindow,readMeta,groupMeta,priorsOf,ratioOf,planPosts,readPlanned,nearWindow,windowed,type PostMeta,type MetaGroups,type Tier} from './posts-read';

/**
 * Exactly the fields hasText() and needsLabel() read (caption keys, transcript, theme tags, duration, platform, example and the
 * label's version and hash), so label coverage over every post needs no transcript cues, beats or other `raw`. Strings are
 * not shortened here: the hash cuts by UTF-16 units, which SQL substr (characters) would not match.
 */
const STUB_SQL=`json_object('example',json_extract(payload,'$.example'),'platform',json_extract(payload,'$.platform'),'theme_tags',json_extract(payload,'$.theme_tags'),'transcript',json_extract(payload,'$.transcript'),'duration',json_extract(payload,'$.duration'),'raw',json_object(${RAW_CAPTION_SQL}),'jev',CASE WHEN json_type(payload,'$.jev')='object' THEN json_object('v',json_extract(payload,'$.jev.v'),'hash',json_extract(payload,'$.jev.hash')) END)`;
export async function readLabelStubs(db:D1Database):Promise<Post[]>{
 const rows=await db.prepare(`SELECT ${STUB_SQL} payload FROM posts`).all<{payload:string}>();
 return rows.results.map(r=>JSON.parse(r.payload) as Post);
}

/** `?limit=` for the hot read: 1 to 30 stories, default 10, the range the agent tool table documents. Anything else is a 400. */
export const HOT_LIMITS=Array.from({length:30},(_,i)=>i+1);
export const hotLimitParam=(req:Request):number=>choiceParam(req,'limit',HOT_LIMITS,10);
const HOT_WINDOW_HOURS=168;

/**
 * What GET /api/agent/hot answers from, before hotView trims the fields. It does the owner route's reads (app/api/hot) and
 * ranking but only for what an agent is sent: the top `limit` stories, the competitor posts blowing up and the viral list.
 * The tab's own extras (Jev run health, YouTube quota and key state) are left unread because hotView drops them, and nothing
 * is serialised and parsed again on the way. Measured on the real data: the owner JSON was 894 KB with 535 of 818 stories never shown,
 * and live `studio hot --limit 10` hit Cloudflare error 1102 (CPU limit) where `--limit 5` did not; the limit was applied only by the client, so both asks cost the server the same work.
 */
export async function readAgentHot(db:D1Database,now:Date,limit:number){
 const since=new Date(now.getTime()-HOT_WINDOW_HOURS*3600000).toISOString();
 const [items,stored,viralRows]=await Promise.all([readHot(db,now,HOT_WINDOW_HOURS),readHotPosts(db,HOT_WINDOW_HOURS,now),
  readViralRows(db,since,fallback('/api/agent/hot','discovered_posts',{results:[] as DiscoveredRow[]}))]);
 return {now:now.toISOString(),items:items.slice(0,limit),blowing:blowingUp(stored,now).slice(0,12),
  viral:viralVideos({posts:stored,...viralRows},now,HOT_WINDOW_HOURS).slice(0,60),error:null};
}

/** Your own posts in the window. Own posts are measured against fixed floors, so no other post can change their numbers. */
export async function readOwnPosts(db:D1Database,days:number,now=new Date()):Promise<Post[]>{
 const meta=await readMeta(db);
 return readPlanned(db,planPosts(meta,m=>m.own&&!m.example&&windowed(m,days,now)?'full':null));
}

const clip=(text:string|null|undefined,max:number)=>{const t=text?.trim();return t?(t.length>max?t.slice(0,max):t):null;};
const byViews=(a:{views:number|null},b:{views:number|null})=>(b.views??-1)-(a.views??-1);
const rec=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
const finite=(v:unknown):number|null=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:null;

/** Shares are not a column; they exist only where OneUp or the actor reported them. Unknown stays null, never 0. */
export function sharesOf(raw:unknown):number|null{
 const r=rec(raw),o=rec(r.oneup),s=rec(o.stats);
 for(const v of [s.shares,o.shares,r.shareCount,r.sharesCount,r.shares]){const n=finite(v);if(n!==null)return n;}
 return null;
}

const transcriptOf=(p:Post)=>clip(p.transcript?.trim()||p.transcript_segments.map(s=>s.text).join(' '),6000);

/** When each recent video was first collected (its earliest metric read), for "new since yesterday". */
export async function firstSeenSince(db:D1Database,since:string):Promise<Record<string,string>>{
 const {results}=await db.prepare('SELECT post_id,MIN(observed_at) first FROM metric_snapshots GROUP BY post_id HAVING first>=?').bind(since).all<{post_id:string;first:string}>();
 return Object.fromEntries(results.map(r=>[r.post_id,r.first]));
}

/**
 * Label coverage counted from the posts themselves plus the hourly job's last outcome. Counts and statuses only.
 * `backlog` is what the labeller will still ask about; a post Jev failed on JEV_MAX_ATTEMPTS times about the same text is
 * never asked again until that text changes, so it is counted apart as `given_up` rather than as waiting.
 */
export async function labelHealth(db:D1Database,posts:Post[],now=new Date()){
 const eligible=posts.filter(p=>!p.example&&hasText(p)),stale=eligible.filter(needsLabel);
 const [h,book]=await Promise.all([readJevHealth(db).catch(()=>null),stale.length?readFailures(db,'posts'):Promise.resolve({} as Awaited<ReturnType<typeof readFailures>>)]);
 const given_up=stale.filter(p=>failureState(book[p.id],inputHash(p),now)==='given_up').length,backlog=stale.length-given_up;
 return {label_version:LABEL_VERSION,eligible:eligible.length,labelled_current:eligible.length-stale.length,backlog,given_up,
  last_run_at:h?.last_run_at??null,last_status:h?.last_status??null,last_success_at:h?.last_success_at??null,labeled_last_run:h?.labeled_last_run??null,failed_last_run:h?.failed_last_run??null};
}

const formatOf=(creative:string|null|undefined,confidence:number|null|undefined)=>{
 const sure=sureCreative({creative,creativeConfidence:confidence});
 return {format:sure?creativeLabel(sure):null,format_key:sure,format_status:!creative?'unlabelled' as const:sure?'labelled' as const:'uncertain' as const};
};

/** The Decode page, trimmed: the window's videos with their format, the ranking summary, weekly snapshots and outside videos. */
export async function decodeView(db:D1Database,days:number,now=new Date()){
 const since=new Date(now.getTime()-2*NEW_HOURS*3600000).toISOString();
 const meta=await readMeta(db);
 // The window's posts (with their baseline posts) for the ranking; label coverage is counted over every post from a thin read.
 const [planned,healthPosts,weeks,first,outside,outsideHealth]=await Promise.all([readPlanned(db,planPosts(meta,m=>!m.example&&windowed(m,days,now)?'caption':null)),readLabelStubs(db),weeklyDecodes(db),firstSeenSince(db,since),readOutside(db,{now}),readOutsideHealth(db)]);
 return shapeDecode(db,days,now,{planned,healthPosts,weeks,first,outside,outsideHealth});
}

/** The shaping half of decodeView, split out so tests can feed it whole-table inputs and the selective ones and compare. */
export async function shapeDecode(db:D1Database,days:number,now:Date,input:{planned:Post[];healthPosts:Post[];weeks:Awaited<ReturnType<typeof weeklyDecodes>>;first:Record<string,string>;outside:Awaited<ReturnType<typeof readOutside>>;outsideHealth:Awaited<ReturnType<typeof readOutsideHealth>>}){
 const {planned,healthPosts,weeks,first,outside,outsideHealth}=input;
 // The read also carries baseline posts from outside the window; only the window itself is ranked.
 const inScope=planned.filter(p=>!p.example&&inWindow(p,days,now));
 const result=decode(inScope.map(inputOf));
 const nowIso=now.toISOString();
 const videos=inScope.filter(p=>!p.own&&!p.sponsored).map(p=>{
  const j=currentLabel(p);
  return {id:p.id,platform:p.platform,creator:p.creator,...formatOf(j?.creative,j?.creative_confidence),views:p.views,likes:p.likes,comments:p.comments,
   vs_creator_median:p.views_vs_floor,caption:clip(captionOf(p),1500),transcript:transcriptOf(p),url:p.url,published_at:p.published_at,
   first_seen_at:first[p.id]??null,new_since_yesterday:isNew(first[p.id],nowIso)};
 }).sort(byViews).slice(0,500);
 const row=(r:typeof result.winner)=>r?{key:r.key,label:r.label,videos:r.videos,median_views:r.median,multiple:r.ratio}:null;
 return {
  now:nowIso,days,
  summary:{videos:result.videos,labelled:result.labelled,uncertain:result.uncertain,creators:result.creators,watchlist_median:result.watchlistMedian,own_median:result.ownMedian,
   winning_format:row(result.winner),most_common_format:row(result.common),
   note:'multiple is the format median views divided by the watchlist median. vs_creator_median is a video against its own creator usual, null without 12 earlier posts.'},
  formats:result.rows.map(r=>({key:r.key,label:r.label,videos:r.videos,creators:r.creators.length,median_views:r.median,vs_watchlist_median:r.ratio,median_lift:r.lift,ranked:r.call,own_videos:r.mine,own_median_views:r.mineMedian})),
  videos,
  weeks:weeks.slice(0,8),
  outside:outside.filter(v=>inWindow({published_at:v.published_at} as Post,days,now)).map(v=>({id:v.id,platform:v.platform,creator:v.creator,title:v.title,
   ...formatOf(v.label?.creative,v.label?.creative_confidence),views:v.views,likes:v.likes,comments:v.comments,caption:clip(v.text,1500),url:v.url,published_at:v.published_at,first_seen_at:v.first_seen_at,found_by:v.found_by})).sort(byViews).slice(0,200),
  label_health:{posts:await labelHealth(db,healthPosts,now),outside:outsideHealth?.labels?{ran:outsideHealth.labels.ran,labeled:outsideHealth.labels.labeled,failed:outsideHealth.labels.failed,remaining:outsideHealth.labels.remaining}:null},
  error:null
 };
}

/** Your own posts across platforms. A metric the platform never reported is null, never 0. */
export function ownView(posts:Post[],days:number,now=new Date()){
 const mine=posts.filter(p=>p.own&&!p.example&&inWindow(p,days,now)).sort((a,b)=>Date.parse(b.published_at)-Date.parse(a.published_at));
 const platforms=[...new Set(mine.map(p=>p.platform))];
 return {
  now:now.toISOString(),days,
  summary:platforms.map(platform=>{const g=mine.filter(p=>p.platform===platform);return {platform,posts:g.length,median_views:median(g.filter(p=>p.views!==null).map(p=>p.views!))};}),
  posts:mine.map(p=>({id:p.id,platform:p.platform,published_at:p.published_at,url:p.url,views:p.views,likes:p.likes,comments:p.comments,shares:sharesOf(p.raw),saves:p.saves,duration:p.duration,
   hook:openingLine(p)??p.hook??clip(captionOf(p).split('\n')[0],200),hook_source:openingLine(p)?'spoken' as const:p.hook?p.hook_source:null,caption:clip(captionOf(p),1500),missing_reason:p.missing_reason})),
  error:null
 };
}

/** The fields the watchlist view reads, so it can run on the payload-free index instead of every parsed post. */
type WatchPost=Pick<Post,'account_id'|'creator'|'own'|'sponsored'|'views'|'published_at'>&{example?:boolean};

/** The watchlist with each creator's median views, from the same roster the dashboard collects. It counts every stored competitor post, so it reads the index, not payloads. */
export async function competitorsView(db:D1Database,posts?:WatchPost[]){
 const all:WatchPost[]=posts??await readMeta(db);
 const roster=(await rosterFor(db)).filter(a=>!a.own);
 const stored=all.filter(p=>!p.own&&!p.example);
 const measuredOf=(g:WatchPost[])=>g.filter(p=>!p.sponsored&&p.views!==null);
 const accounts=roster.map(a=>{
  const g=stored.filter(p=>p.account_id===a.id),m=measuredOf(g);
  return {account_id:a.id,creator:a.creator,handle:a.handle,platform:a.platform,tier:a.tier,role:a.ideaOnly?'idea_only':'competitor',url:a.url,posts:g.length,measured:m.length,
   median_views:median(m.map(p=>p.views!)),latest_post_at:g.map(p=>p.published_at).sort().at(-1)??null};
 });
 const creators=[...new Set(roster.map(a=>a.creator))].map(creator=>{
  const g=stored.filter(p=>p.creator===creator),m=measuredOf(g);
  return {creator,platforms:[...new Set(roster.filter(a=>a.creator===creator).map(a=>a.platform))],posts:g.length,measured:m.length,median_views:median(m.map(p=>p.views!))};
 }).sort((a,b)=>(b.median_views??-1)-(a.median_views??-1));
 return {watchlist:{accounts:accounts.length,creators:creators.length,median_views:median(measuredOf(stored).map(p=>p.views!))},accounts,creators,error:null};
}

/** The film list with the post each row points at. Pasted-link lookups are included when that is what was saved. */
export async function queueView(db:D1Database,posts?:Post[]){
 const {results}=await db.prepare('SELECT post_id,status,updated_at FROM remake_queue ORDER BY updated_at DESC').all<{post_id:string;status:string;updated_at:string}>();
 // Only the posts the film list points at are shown, so only those (plus their baseline posts, for vs_creator_median) are read.
 if(!posts){const ids=new Set(results.map(q=>q.post_id));posts=await readPlanned(db,planPosts(await readMeta(db),m=>ids.has(m.id)?'caption':null));}
 const byId=new Map(posts.map(p=>[p.id,p] as const));
 const looked=new Map((await listLookups(db).catch(()=>[] as Post[])).map(p=>[p.id,p] as const));
 return {
  queue:results.map(q=>{
   const p=byId.get(q.post_id)??looked.get(q.post_id)??null;
   return {post_id:q.post_id,status:q.status,updated_at:q.updated_at,source:byId.has(q.post_id)?'collected':p?'lookup':null,
    post:p?{creator:p.creator,platform:p.platform,url:p.url,published_at:p.published_at,views:p.views,likes:p.likes,comments:p.comments,vs_creator_median:p.views_vs_floor,
     hook:openingLine(p)??p.hook,caption:clip(captionOf(p),1500)}:null};
  }),
  error:null
 };
}
