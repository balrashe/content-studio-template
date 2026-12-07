import {baselineInput,compute,floorConfig,inWindow,isRetired,type Post} from './model.ts';
import {priorBaselines,ratio} from './metrics.ts';
import {LABEL_VERSION,formatByOf,inputHash,isCurrent} from './jev.ts';
import {captionOf,storedHook} from './heuristics.ts';
import {openingLine} from './hooks-analysis.ts';
/** The studio time window (lib/window.ts, one cached formatter). Re-exported because the agent routes import it from here. */
export {inWindow};

/*
 * Narrow reads of the posts table, shared by the owner routes and the agent API.
 *
 * Every payload is about 7 KB, two thirds of it the source record `raw`, and a whole-table read parsed all of them per
 * request, which tripped Cloudflare error 1102 (Worker over its CPU/memory limit). These helpers read a payload-free index
 * first, decide which rows a view needs, and fetch only those, at the smallest tier that still carries what it reads.
 *
 * Columns trusted for SQL filtering: `id`, `account_id`, `published_at` and `url`. ingest.ts writes them in the same
 * statement as the payload and nothing else ever changes them (jev-labels, transcripts and the review PATCH rewrite only
 * editorial columns), and ingest refuses to move a post to another account. Every other mirrored column can lag its
 * payload: `is_outlier` and `views_vs_floor` are written only for the rows a sync touched, so a later post that moves a
 * baseline leaves older rows stale. Those values are always taken from the payload and recomputed, never filtered on.
 *
 * compute() gives a competitor post its baseline from that account's 12 newest earlier measured posts, so a post outside a
 * window can still change a post inside it. planPosts() therefore adds exactly the rows compute() would have used, in the
 * same order, so every number is identical to computing over the whole table.
 */

export type PostMeta={rid:number;ts:number;id:string;account_id:string;platform:Post['platform'];creator:string;own:boolean;example:boolean|undefined;sponsored:boolean;published_at:string;observed_at:string|null;views:number|null};
/**
 * full: payload as stored. caption: `raw` cut to the four caption keys captionOf() reads. bare: only the scalar fields a
 * baseline needs. list: `raw` cut to every key a dashboard list reads (see LIST_RAW_SQL), transcripts and labels kept.
 */
export type Tier='full'|'caption'|'bare'|'list';
export const RAW_CAPTION_KEYS=['caption','text','description','title'];
/** The caption keys as SQL: a key that is not text is nulled, exactly as captionOf() would ignore it. */
export const RAW_CAPTION_SQL=RAW_CAPTION_KEYS.map(k=>`'${k}',CASE WHEN json_type(payload,'$.raw.${k}')='text' THEN json_extract(payload,'$.raw.${k}') END`).join(',');
/**
 * What the browser reads from `raw`, and nothing else: the caption keys (captionOf, themeFit, the drawer), the thumbnail keys
 * (provider safeImage) and the paid-partnership signals (sponsorSignal: the platform flags, hashtags and tags). `->` keeps
 * each value's JSON type, so a flag stays `true` rather than 1, and json_patch over {} drops the keys that are absent,
 * which every one of those readers already treats exactly like a missing key.
 */
const nested=(key:string,keys:string[])=>`'${key}',CASE WHEN json_type(payload,'$.raw.${key}')='object' THEN json_object(${keys.map(k=>`'${k}',payload->'$.raw.${key}.${k}'`).join(',')}) END`;
export const LIST_RAW_KEYS=[...RAW_CAPTION_KEYS,'thumbnailUrl','isPaidPartnership','isPaidContent','paidPartnership','is_paid_partnership','hashtags','tags'];
const LIST_RAW_SQL=`json_patch('{}',json_object(${[...LIST_RAW_KEYS.map(k=>`'${k}',payload->'$.raw.${k}'`),nested('video',['cover','thumbnail']),nested('videoMeta',['coverUrl']),nested('image',['url'])].join(',')}))`;
/** Done in SQL so the dropped bytes never leave D1. */
const TIER_SQL:Record<Tier,string>={
 full:'payload',
 caption:`json_set(payload,'$.raw',json_object(${RAW_CAPTION_SQL}))`,
 bare:"json_remove(payload,'$.raw','$.transcript_segments','$.transcript','$.beats','$.jev')",
 // A raw that is not an object reads as empty to every list reader, so it passes through untouched.
 list:`CASE WHEN json_type(payload,'$.raw')='object' THEN json_set(payload,'$.raw',${LIST_RAW_SQL}) ELSE payload END`
};
const TIER_RANK:Record<Tier,number>={bare:0,caption:1,list:2,full:3};

/** Which rows readMeta() returns, filtered only on the trusted columns above. `since` is an ISO time on published_at. */
export type MetaFilter={id?:string;accountId?:string;accounts?:string[];since?:string};

/** One row per post without its payload: just what compute() groups and ranks on, plus the names the watchlist view counts by. */
export async function readMeta(db:D1Database,filter:MetaFilter={}):Promise<PostMeta[]>{
 const where:string[]=[],binds:string[]=[];
 if(filter.id!==undefined){where.push('id=?');binds.push(filter.id);}
 if(filter.accountId!==undefined){where.push('account_id=?');binds.push(filter.accountId);}
 // One JSON bound value, because D1 allows only 100 bound variables per statement.
 if(filter.accounts!==undefined){where.push('account_id IN (SELECT value FROM json_each(?))');binds.push(JSON.stringify(filter.accounts));}
 if(filter.since!==undefined){where.push('published_at>=?');binds.push(filter.since);}
 // One json_extract with many paths parses each payload once and keeps JSON types (a missing `example` stays null).
 // A filtered read is put in table order here, not by ORDER BY rowid: given that clause SQLite walks the whole table in rowid
 // order rather than use the published_at index (checked with EXPLAIN QUERY PLAN).
 const sql=`SELECT rowid rid,json_extract(payload,'$.id','$.account_id','$.platform','$.creator','$.own','$.example','$.sponsored','$.published_at','$.views','$.observed_at') v FROM posts${where.length?' WHERE '+where.join(' AND '):' ORDER BY rowid'}`;
 const rows=await (binds.length?db.prepare(sql).bind(...binds):db.prepare(sql)).all<{rid:number;v:string}>();
 // A whole-table or `since` read feeds lists and rankings, so a creator the owner took off the watchlist is left out of it. A read of one id
 // or named accounts is a deliberate look at those rows (the drawer, the film list, ingest, search) and keeps them.
 const listing=filter.id===undefined&&filter.accountId===undefined&&filter.accounts===undefined;
 return rows.results.sort((a,b)=>a.rid-b.rid).map(r=>{
  const [id,account_id,platform,creator,own,example,sponsored,published_at,views,observed_at]=JSON.parse(r.v) as [string,string,Post['platform'],string,unknown,unknown,unknown,string,number|null,string|null];
  return {rid:r.rid,ts:Date.parse(published_at),id,account_id,platform,creator,own:!!own,example:example===null||example===undefined?undefined:!!example,sponsored:!!sponsored,published_at,observed_at:observed_at??null,views:views??null};
 }).filter(m=>!listing||!isRetired(m.creator));
}

/** Every indexed post's prior median and the posts it reads, from the one shared pass compute() uses (lib/metrics.ts). */
export type MetaGroups=Map<PostMeta,{median:number|null;priors:PostMeta[]}>;
export function groupMeta(meta:PostMeta[]):MetaGroups{
 const base=priorBaselines(meta,baselineInput);
 return new Map(meta.map((m,i)=>[m,{median:base[i].median,priors:base[i].priors.map(j=>meta[j])}]));
}
/** The up to 12 posts compute() builds a competitor post's baseline from: same account, earlier, measured and not paid, newest first. */
export function priorsOf(m:PostMeta,groups:MetaGroups):PostMeta[]{
 return m.own||m.example?[]:groups.get(m)?.priors??[];
}
/** compute()'s views_vs_floor for a competitor post, from the index alone: views over the median of a full 12 priors, null otherwise. */
export function ratioOf(m:PostMeta,groups:MetaGroups):number|null{
 return m.own||m.example?null:ratio(m.views,groups.get(m)?.median??null);
}

/**
 * Which rows to fetch, at which tier. `pick` names the posts a view needs (null skips one); every competitor post it picks
 * also pulls in the baseline posts compute() would read for it, at the bare tier unless something stronger already wants them.
 */
export function planPosts(meta:PostMeta[],pick:(m:PostMeta,i:number)=>Tier|null,groups=groupMeta(meta)):Map<number,Tier>{
 const plan=new Map<number,Tier>();
 const want=(rid:number,tier:Tier)=>{const have=plan.get(rid);if(have===undefined||TIER_RANK[tier]>TIER_RANK[have])plan.set(rid,tier);};
 meta.forEach((m,i)=>{
  const tier=pick(m,i);if(!tier)return;
  want(m.rid,tier);
  for(const x of priorsOf(m,groups))want(x.rid,'bare');
 });
 return plan;
}

/** The planned rows as stored, uncomputed, in table order, in one batched D1 round trip. */
export async function readRows(db:D1Database,plan:Map<number,Tier>):Promise<{rid:number;post:Post}[]>{
 const tiers=(['full','list','caption','bare'] as Tier[]).map(tier=>({tier,ids:[...plan].filter(([,t])=>t===tier).map(([rid])=>rid)})).filter(t=>t.ids.length);
 if(!tiers.length)return [];
 // The ids travel as one JSON bound value, because D1 allows only 100 bound variables per statement.
 const results=await db.batch<{rid:number;payload:string}>(tiers.map(t=>db.prepare(`SELECT rowid rid,${TIER_SQL[t.tier]} payload FROM posts WHERE rowid IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(t.ids))));
 return results.flatMap(r=>r.results).sort((a,b)=>a.rid-b.rid).map(r=>({rid:r.rid,post:JSON.parse(r.payload) as Post}));
}

/**
 * The stored payloads of the given post ids, as text (ingest compares that exact text when it writes back), in table order.
 * Ids that are not stored are simply absent. 500 ids a statement (a whole sync batch) keeps the statement count flat.
 */
export async function readPayloads(db:D1Database,ids:string[]):Promise<{rid:number;id:string;payload:string}[]>{
 const unique=[...new Set(ids)],parts:string[][]=[];
 for(let i=0;i<unique.length;i+=500)parts.push(unique.slice(i,i+500));
 const results=await Promise.all(parts.map(p=>db.prepare('SELECT rowid rid,id,payload FROM posts WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(p)).all<{rid:number;id:string;payload:string}>()));
 return results.flatMap(r=>r.results).sort((a,b)=>a.rid-b.rid);
}

/**
 * The planned rows, parsed and run through compute() in table order.
 * A bare row was loaded only so someone else's baseline is right; its own baseline would be built from a partial history,
 * so its computed fields are cleared rather than left to be read as real (remakeRun would otherwise see a phantom outlier).
 */
export async function readPlanned(db:D1Database,plan:Map<number,Tier>):Promise<Post[]>{
 const rows=await readRows(db,plan);
 return compute(rows.map(r=>r.post)).map((p,i)=>plan.get(rows[i].rid)==='bare'?{...p,baseline:null,baseline_n:0,views_vs_floor:null,is_outlier:null}:p);
}

/** Every post as stored, in table order, with `raw` cut to what the dashboard lists read. The /api/data read; it computes. */
export async function readListPosts(db:D1Database):Promise<Post[]>{
 const {results}=await db.prepare(`SELECT ${TIER_SQL.list} payload FROM posts`).all<{payload:string}>();
 return results.map(r=>JSON.parse(r.payload) as Post).filter(p=>!isRetired(p.creator));
}

const record=(v:unknown)=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:undefined;
/**
 * One computed post as GET /api/posts/:id sends it to the drawer, the review form and the Decode panel: the whole post less
 * what no view reads. The thumbnail shown is the first of five raw keys, so only that value travels, under `thumbnailUrl`.
 * Jev's label keeps fit, formula and comment gate plus the version and hash that say it is current; its date and model feed
 * only the coverage count. A transcript cue keeps its start and text. The computed baseline fields go: the workspace computes
 * its own usual (lib/content-workspace/metrics.ts). Transcripts, beats, review fields and the rest of `raw` stay.
 */
export function browserPost(p:Post):Record<string,unknown>{
 const post:Record<string,unknown>={...p};
 for(const k of ['baseline','baseline_n','views_vs_floor','is_outlier'])delete post[k];
 const r=record(p.raw);
 if(r){
  const {video,videoMeta,image,thumbnailUrl,...rest}=r;
  const shown=thumbnailUrl??record(video)?.cover??record(video)?.thumbnail??record(videoMeta)?.coverUrl??record(image)?.url;
  post.raw=shown===undefined||shown===null?rest:{...rest,thumbnailUrl:shown};
 }
 const j=p.jev;
 if(j)post.jev={v:j.v,hash:j.hash,niche_fit:j.niche_fit,creative:j.creative,creative_confidence:j.creative_confidence,comment_gate:j.comment_gate};
 if(Array.isArray(p.transcript_segments))post.transcript_segments=p.transcript_segments.map(s=>({start:s.start,text:s.text}));
 return post;
}

/**
 * One post as GET /api/data lists it: what the lists, charts and filters render, and nothing a single post's view needs.
 * The transcript, its cues, the beats, the review fields and the rest of `raw` stay on the server; the drawer, the review
 * form and the Decode panel fetch them for one post from GET /api/posts/:id (browserPost). Three things are worked out
 * here so the browser does not need the big fields to work them out: the opening line a row shows (the first spoken cue
 * when there is a script), the one caption the filter box and the Script tab read, and whether Jev's label is current
 * (a stale label is sent as null, so the page needs neither its hash nor the transcript it hashes).
 */
export type ListPost=Pick<Post,'id'|'account_id'|'platform'|'creator'|'own'|'published_at'|'observed_at'|'url'|'views'|'likes'|'comments'|'saves'|'sponsored'|'missing_reason'|'format_class'|'cta_type'|'cta_keyword'|'theme'|'theme_tags'|'duration'|'human_reviewed'|'why'>&{
 example?:boolean;hook:string|null;hook_is_caption:boolean;caption:string|null;thumbnail:string|null;
 /** Who set the format: Jev's confident answer, or the owner. Absent: the keyword rule's (or no format to tag). Present only when it is not the rule, which keeps the wire small. */
 format_by?:'jev'|'review';
 jev:{niche_fit:number|null;creative:string|null;creative_confidence:number|null;comment_gate:number|null}|null};
export function listPost(p:Post):ListPost{
 const spoken=openingLine(p),hook=spoken??storedHook(p),r=record(p.raw),by=formatByOf(p),current=isCurrent(p.jev,LABEL_VERSION,inputHash(p))?p.jev!:null;
 const shown=r?r.thumbnailUrl??record(r.video)?.cover??record(r.video)?.thumbnail??record(r.videoMeta)?.coverUrl??record(r.image)?.url:null;
 return {id:p.id,account_id:p.account_id,platform:p.platform,creator:p.creator,own:p.own,...(p.example?{example:true}:{}),published_at:p.published_at,observed_at:p.observed_at,
  url:p.url,views:p.views,likes:p.likes,comments:p.comments,saves:p.saves,sponsored:p.sponsored,missing_reason:p.missing_reason,format_class:p.format_class,cta_type:p.cta_type,cta_keyword:p.cta_keyword,
  theme:p.theme,theme_tags:p.theme_tags,duration:p.duration,human_reviewed:p.human_reviewed,why:p.why??null,
  hook,hook_is_caption:!spoken&&!!hook&&p.hook_source==='caption',caption:captionOf(p.raw),thumbnail:typeof shown==='string'?shown:null,
  ...(by==='jev'||by==='review'?{format_by:by}:{}),
  jev:current?{niche_fit:current.niche_fit??null,creative:current.creative??null,creative_confidence:current.creative_confidence??null,comment_gate:current.comment_gate??null}:null};
}

/**
 * The list tier as GET /api/data puts it on the wire. Two things differ from listPost, both lossless for what a page reads:
 * `missing_reason` is an index into the `reasons` table sent once (74 sentences repeat across 2,007 posts), and a post older
 * than LIST_FULL_DAYS carries no thumbnail and only the start of its caption. No page lists a post that old (the longest
 * window is 30 days), so the baseline rows keep every number but not the heavy display fields; a drawer, which opens any post
 * through search, reads the whole caption and the thumbnail from GET /api/posts/:id. A null stays null at every step.
 */
export const LIST_FULL_DAYS=35;
export const TRIMMED_CAPTION_CHARS=200;
export type WirePost=Omit<ListPost,'missing_reason'>&{missing_reason:number|null};
/** The first `n` characters, with a mark that more exists; never a cut surrogate pair. */
export function captionStart(caption:string,n=TRIMMED_CAPTION_CHARS):string{
 if(caption.length<=n)return caption;
 let end=n;const last=caption.charCodeAt(end-1);if(last>=0xd800&&last<=0xdbff)end--;
 return caption.slice(0,end)+'…';
}
export function packList(list:ListPost[],now=Date.now()):{posts:WirePost[];reasons:string[]}{
 const reasons:string[]=[],index=new Map<string,number>(),cutoff=now-LIST_FULL_DAYS*86400000;
 const posts=list.map(p=>{
  let missing:number|null=null;
  if(p.missing_reason!==null&&p.missing_reason!==undefined){let i=index.get(p.missing_reason);if(i===undefined){i=reasons.push(p.missing_reason)-1;index.set(p.missing_reason,i);}missing=i;}
  const at=Date.parse(p.published_at),old=Number.isFinite(at)&&at<cutoff;
  return {...p,missing_reason:missing,...(old?{thumbnail:null,caption:p.caption===null?null:captionStart(p.caption)}:{})};
 });
 return {posts,reasons};
}
/** The reverse of packList for the browser. A row that already holds its sentence (a whole post listed in place) passes through. */
export function unpackList(posts:(WirePost|ListPost)[],reasons:string[]|undefined):ListPost[]{
 return posts.map(p=>{const m=p.missing_reason as number|string|null|undefined;return {...p,missing_reason:typeof m==='number'?reasons?.[m]??null:m??null} as ListPost;});
}

/**
 * One post by id, computed exactly as over the whole table, plus the posts its caller reads beside it. A competitor's numbers
 * depend only on its own account, so only that account's index is read (by the account_id index). An own post is measured
 * against the floor, but its retention panel compares it with your other posts, so `withOwn` adds every own post at `ownTier`.
 */
export async function readPostById(db:D1Database,id:string,options:{withOwn?:boolean;ownTier?:Tier}={}):Promise<{post:Post|null;posts:Post[]}>{
 const [target]=await readMeta(db,{id});
 if(!target)return {post:null,posts:[]};
 const own=options.withOwn||target.own;
 const meta=own?await readMeta(db):await readMeta(db,{accountId:target.account_id});
 // An own post's comment median and retention read your earlier posts on that platform (example rows included, as there).
 const posts=await readPlanned(db,planPosts(meta,m=>m.id===id?'full':own&&m.own&&(options.withOwn||m.platform===target.platform)?options.ownTier??'full':null));
 return {post:posts.find(p=>p.id===id)??null,posts};
}

/** Cheap pre-test for inWindow(): its studio time day key moves the edge by under a day either way, so two days of slack never drops a post. inWindow() then decides exactly. */
export const nearWindow=(m:Pick<PostMeta,'ts'>,days:number,now:Date)=>m.ts>=now.getTime()-(days+2)*86400000&&m.ts<=now.getTime();
export const windowed=(m:PostMeta,days:number,now:Date)=>nearWindow(m,days,now)&&inWindow(m,days,now);

/**
 * The index for a published window plus every post of each competitor account that posted in it, which is all a window's
 * baselines can read. published_at is stored as UTC ISO text, so it sorts as time; a day of slack covers any precision gap,
 * and callers still test the exact window on `ts`.
 */
export async function readWindowMeta(db:D1Database,sinceMs:number):Promise<PostMeta[]>{
 const recent=await readMeta(db,{since:new Date(sinceMs-86400000).toISOString()});
 const accounts=[...new Set(recent.filter(m=>!m.own&&!m.example).map(m=>m.account_id))];
 if(!accounts.length)return recent;
 const history=await readMeta(db,{accounts});
 const seen=new Set(history.map(m=>m.rid));
 return [...history,...recent.filter(m=>!seen.has(m.rid))].sort((a,b)=>a.rid-b.rid);
}

/**
 * What remakeRun() reads for a window: the competitor posts it would make candidates (3x or better on the index, inside
 * [since, now]) in full, plus their baseline posts bare. Nothing else in the table can change its answer.
 */
export async function readOutlierWindow(db:D1Database,sinceMs:number,now:Date):Promise<Post[]>{
 const meta=await readWindowMeta(db,sinceMs),groups=groupMeta(meta);
 return readPlanned(db,planPosts(meta,m=>!m.own&&!m.example&&m.views!==null&&m.ts>=sinceMs&&m.ts<=now.getTime()&&(ratioOf(m,groups)??0)>=floorConfig.outlier_multiple?'full':null,groups));
}

/**
 * The posts Hot now reads, as stored (it computes no baselines). blowingUp() measures a creator's usual pace over their posts
 * of any age, so every post comes as its index row, which carries every field the two views test. Only a post published
 * inside the window can be shown, so only those are read at the caption tier for their title; an hour of slack, and the
 * views still apply the exact window.
 */
export async function readHotPosts(db:D1Database,windowHours:number,now:Date):Promise<Post[]>{
 const meta=await readMeta(db),edge=now.getTime()-(windowHours+1)*3600000;
 const shown=await readRows(db,new Map(meta.filter(m=>m.ts>=edge&&m.ts<=now.getTime()).map(m=>[m.rid,'caption' as Tier])));
 const byRid=new Map(shown.map(r=>[r.rid,r.post]));
 return meta.map(m=>byRid.get(m.rid)??({id:m.id,account_id:m.account_id,platform:m.platform,creator:m.creator,own:m.own,example:m.example,sponsored:m.sponsored,published_at:m.published_at,observed_at:m.observed_at,views:m.views} as Post));
}

