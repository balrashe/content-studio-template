/**
 * Two agent views built on the stored posts, shared by the REST routes (app/api/agent/brief,
 * app/api/agent/audit) and the MCP tools (lib/agent-mcp.ts) so they cannot drift:
 *
 *  - briefView: "what should I record today". The remake run (docs/REMAKE-RESEARCH-SPEC.md,
 *    lib/remake.ts) cut to at most four keepers, each with its baseline, drop-off guess, verbatim
 *    script map and teleprompter skeleton, plus how your own last 14 days went and which shapes
 *    have underperformed for the owner.
 *  - auditView: analytics across all of your posts and every competitor.
 *
 * Both are pure over already-read posts. Null means unknown and is never counted as 0; a metric
 * the platform or collector did not report is carried as null with its reason. Output is compact:
 * no raw payloads, captions cut to 280 characters.
 */
import {floorConfig,median,total,type Account,type Post} from './model.ts';
import {MAX_KEEPERS,remakeResearch,remakeRun} from './remake.ts';
import {captionOf} from './jev.ts';
import {currentLabel} from './decode-weekly.ts';
import {sureCreative} from './content-workspace/decode.ts';
import {creativeLabel} from './creative-formats.ts';
import {derivePattern,openingLine,patternLabel} from './hooks-analysis.ts';
import {durationBand} from './underperformers.ts';
import {groupMeta,inWindow,planPosts,ratioOf,readMeta,readPlanned,windowed} from './agent-api.ts';
import {rosterFor} from './sources.ts';

export const CAPTION_MAX=280;
export type AuditScope='own'|'competitors'|'all';
export const AUDIT_SCOPES:AuditScope[]=['own','competitors','all'];

const DAY=86400000;
export const clip=(text:string|null|undefined,max=CAPTION_MAX):string|null=>{const t=text?.replace(/\s+/g,' ').trim();return t?(t.length>max?t.slice(0,max-1).trimEnd()+'…':t):null;};
const round=(n:number|null|undefined,digits=1):number|null=>typeof n==='number'&&Number.isFinite(n)?Math.round(n*10**digits)/10**digits:null;
/** Change from prior to current as a whole percent; null when either side is unknown or the prior is zero. */
const change=(cur:number|null,prev:number|null):number|null=>cur===null||prev===null||prev===0?null:Math.round((cur-prev)/prev*100);
const measuredViews=(g:Post[])=>g.filter(p=>!p.sponsored&&p.views!==null).map(p=>p.views!);
const byViewsDesc=(a:Post,b:Post)=>(b.views??-1)-(a.views??-1);
const dayCount=(ms:number)=>round(ms/DAY,1);

/** The first thing said (spoken), else the first caption line. Spoken is what a hook is; the source is carried so a guess is never read as speech. */
const hookOf=(p:Post)=>{const spoken=openingLine(p);return spoken?{hook:clip(spoken,160),hook_source:'spoken' as const}:{hook:clip(captionOf(p).split('\n')[0],160)??clip(p.hook,160),hook_source:'caption' as const};};

/* ----------------------------------------------------------------- shared pieces */

/**
 * Each own post against your usual on the same platform (median of that platform's measured posts in `pool`).
 * Platforms differ by an order of magnitude, so a raw median across them would only say which platform was used.
 * A platform with fewer than MIN_BASE measured posts gives no multiple.
 */
const MIN_BASE=4;
function ownRelative(pool:Post[]):Map<string,number>{
 const out=new Map<string,number>();
 for(const platform of new Set(pool.map(p=>p.platform))){
  const g=pool.filter(p=>p.platform===platform&&!p.sponsored&&p.views!==null),base=g.length>=MIN_BASE?median(g.map(p=>p.views!)):null;
  if(base)for(const p of g)out.set(p.id,p.views!/base);
 }
 return out;
}

type Group={by:'hook_shape'|'format'|'creative'|'cta'|'length';key:string;label:string};
/** The groups a post belongs to. A shape that was not measured (no spoken opening, no label) yields no group rather than a made-up one. */
function groupsOf(p:Post):Group[]{
 const out:Group[]=[];
 const opening=openingLine(p);
 if(opening){const key=derivePattern(opening);out.push({by:'hook_shape',key,label:patternLabel(key)});}
 if(p.format_class&&p.format_class!=='missing')out.push({by:'format',key:p.format_class,label:p.format_class});
 const j=currentLabel(p),creative=j?sureCreative({creative:j.creative,creativeConfidence:j.creative_confidence}):null;
 if(creative)out.push({by:'creative',key:creative,label:creativeLabel(creative)});
 if(p.cta_type)out.push({by:'cta',key:p.cta_type,label:p.cta_type});
 if(p.duration!==null&&Number.isFinite(p.duration))out.push({by:'length',key:durationBand(p.duration),label:durationBand(p.duration)});
 return out;
}

/* ----------------------------------------------------------------- brief */

const MIN_AVOID_POSTS=4;
const AVOID_AT=0.7;

/** Shapes that have underperformed for the owner: at least 4 of your posts, and a median of 0.7x your usual or lower. */
export function avoidList(posts:Post[]){
 const mine=posts.filter(p=>p.own&&!p.example),rel=ownRelative(mine);
 const groups=new Map<string,{g:Group;ratios:number[];views:number[]}>();
 for(const p of mine){
  const r=rel.get(p.id);if(r===undefined)continue;
  for(const g of groupsOf(p)){const k=g.by+'|'+g.key,e=groups.get(k)??{g,ratios:[],views:[]};e.ratios.push(r);e.views.push(p.views!);groups.set(k,e);}
 }
 return [...groups.values()].filter(e=>e.ratios.length>=MIN_AVOID_POSTS&&median(e.ratios)!<=AVOID_AT)
  .map(e=>({by:e.g.by,key:e.g.key,label:e.g.label,posts:e.ratios.length,median_views:median(e.views),vs_your_usual:round(median(e.ratios),2)}))
  .sort((a,b)=>a.vs_your_usual!-b.vs_your_usual!).slice(0,5)
  .map(r=>({...r,why:`${r.posts} of your posts, median ${r.vs_your_usual}x your usual on the same platform.`}));
}

/** How your own last `days` days went against the `days` before: per platform, best posts, and the gap since the owner last posted. */
export function ownRecent(posts:Post[],days:number,now:Date){
 const mine=posts.filter(p=>p.own&&!p.example);
 const cur=mine.filter(p=>inWindow(p,days,now)),prev=mine.filter(p=>inWindow(p,2*days,now)&&!inWindow(p,days,now));
 const last=mine.map(p=>p.published_at).sort().at(-1)??null;
 return {
  days,posts:cur.length,
  total_views:total(cur.map(p=>p.views)),
  by_platform:[...new Set([...cur,...prev].map(p=>p.platform))].map(platform=>{
   const c=cur.filter(p=>p.platform===platform),b=prev.filter(p=>p.platform===platform),m=median(measuredViews(c)),pm=median(measuredViews(b));
   return {platform,posts:c.length,measured:measuredViews(c).length,median_views:m,total_views:total(c.map(p=>p.views)),prior_posts:b.length,prior_median_views:pm,median_change_pct:change(m,pm)};
  }),
  best:[...cur].filter(p=>p.views!==null).sort(byViewsDesc).slice(0,3).map(p=>({id:p.id,platform:p.platform,url:p.url,views:p.views,published_at:p.published_at,...hookOf(p)})),
  last_post_at:last,days_since_last_post:last?Math.floor((now.getTime()-Date.parse(last))/DAY):null,
  note:cur.some(p=>p.views===null)?`${cur.filter(p=>p.views===null).length} post(s) have no view count yet (null, not 0).`:null
 };
}

const BRIEF_DAYS=[7,14,30,90];
export const briefDays=(n:number)=>BRIEF_DAYS.includes(n)?n:14;
export const briefLimit=(n:number)=>Number.isInteger(n)&&n>=1&&n<=MAX_KEEPERS?n:MAX_KEEPERS;

/**
 * What to record today. Keepers are the window's ~3x-or-better competitor outliers (remakeRun already ranks by multiple and
 * refuses gambling, peptides, music, paid partnerships and idea-only sources), then cut to `limit` (max 4). A keep with no source URL cannot be
 * cited, so it is skipped rather than shown; a post already on the film list as published is skipped as already made.
 */
export function briefView(posts:Post[],options:{days?:number;limit?:number;status?:Map<string,string>;now?:Date}={}){
 const now=options.now??new Date(),days=briefDays(options.days??14),limit=briefLimit(options.limit??MAX_KEEPERS),status=options.status??new Map<string,string>();
 const live=new Set([...status].filter(([,s])=>s!=='removed').map(([id])=>id));
 const run=remakeRun(posts,{now,days,max:1000,queued:live});
 const byId=new Map(posts.map(p=>[p.id,p] as const));
 const notes:string[]=[];
 const eligible=run.keepers.filter(r=>{
  if(!r.url){notes.push(`Skipped ${r.creator} ${r.id}: no source URL on record, so it cannot be cited as a keep.`);return false;}
  if(status.get(r.id)==='published'){notes.push(`Skipped ${r.creator} ${r.id}: already on your film list as published.`);return false;}
  return true;
 });
 const keepers=eligible.slice(0,limit).map((r,i)=>{
  const post=byId.get(r.id)!,study=remakeResearch(post,posts),s=study.skeleton,beat=(l:{text:string}|null)=>l?.text??'(none)';
  return {
   rank:i+1,verdict:r.verdict,why:r.why,twist:r.twist,
   id:r.id,creator:r.creator,platform:r.platform,url:r.url,published_at:r.publishedAt,
   views:r.views,multiple:round(r.multiple),comments_multiple:round(r.commentsMultiple),film_status:status.get(r.id)??null,
   baseline:{median_views:study.baseline.medianViews,prior_posts:study.baseline.priorPosts,source:study.baseline.source},
   caption:clip(captionOf(post)),
   dropoff:study.dropoff?{label:study.dropoff.label,at_s:study.dropoff.at,line:study.dropoff.line,why:study.dropoff.why}:null,
   script:{hook:beat(study.script.hook),proof:beat(study.script.proof),mechanism:beat(study.script.mechanism),cta:beat(study.script.cta)},
   skeleton:s?{text_on_screen:s.textOnScreen,verbal_hook:s.verbalHook,proof:s.proof,mechanism:s.mechanism,cta:s.cta,pinned_comment:s.pinned,format:s.format}:null
  };
 });
 const cut=eligible.length-keepers.length;
 if(cut>0)notes.push(`${cut} more keep/twist candidate(s) held back by the ${limit}-keeper cap.`);
 if(keepers.length<limit)notes.push(keepers.length?`Only ${keepers.length} candidate(s) cleared the bar in the last ${days} days.`:`No competitor outlier cleared the bar in the last ${days} days.`);
 const row=(r:typeof run.pending[number])=>({id:r.id,creator:r.creator,platform:r.platform,url:r.url,views:r.views,multiple:round(r.multiple),why:r.why});
 return {
  now:now.toISOString(),days,limit,candidates:run.candidates,
  keepers,
  pending:run.pending.slice(0,5).map(row),
  skipped:{count:run.skipped.length+(eligible.length-keepers.length),top:run.skipped.slice(0,3).map(row)},
  own_last_14d:ownRecent(posts,14,now),
  avoid:avoidList(posts),
  notes,
  legend:'multiple = views over that creator\'s median of 12 prior posts. script beats are verbatim; (none) means not found. verdict pending = outlier with no spoken transcript on record.'
 };
}

/* ----------------------------------------------------------------- audit */

export const AUDIT_DAYS=[7,14,30,60,90];
export const auditDays=(n:number)=>AUDIT_DAYS.includes(n)?n:30;
const MIN_GROUP=3;

/** Views statistics for one group of posts. Totals skip nothing the platform reported; medians skip paid partnerships (bought reach). */
function stat(g:Post[],prior:Post[],countSponsoredViews:boolean){
 const views=(x:Post[])=>x.filter(p=>p.views!==null&&(countSponsoredViews||!p.sponsored)).map(p=>p.views!);
 const m=median(measuredViews(g)),pm=median(measuredViews(prior));
 return {
  posts:g.length,measured:measuredViews(g).length,no_views:g.filter(p=>p.views===null).length,sponsored:g.filter(p=>p.sponsored).length,
  total_views:total(views(g)),median_views:m,
  prior_posts:prior.length,prior_total_views:total(views(prior)),prior_median_views:pm,
  median_change_pct:change(m,pm),total_change_pct:change(total(views(g)),total(views(prior))),posts_change:g.length-prior.length
 };
}

/** Posting rhythm inside the window: rate, days since the last post, and the longest quiet stretches (3 days or more). */
function cadence(g:Post[],days:number,now:Date,lastEver:string|null){
 const t=g.map(p=>Date.parse(p.published_at)).filter(Number.isFinite).sort((a,b)=>a-b);
 const gaps:{from:string;to:string;days:number}[]=[];
 for(let i=1;i<t.length;i++)if(t[i]-t[i-1]>=3*DAY)gaps.push({from:new Date(t[i-1]).toISOString().slice(0,10),to:new Date(t[i]).toISOString().slice(0,10),days:dayCount(t[i]-t[i-1])!});
 const last=t.length?t[t.length-1]:lastEver?Date.parse(lastEver):NaN;
 const open=Number.isFinite(last)?now.getTime()-last:NaN;
 if(Number.isFinite(open)&&open>=3*DAY)gaps.push({from:new Date(last).toISOString().slice(0,10),to:'now',days:dayCount(open)!});
 gaps.sort((a,b)=>b.days-a.days);
 return {posts_per_week:round(g.length/days*7),days_since_last:Number.isFinite(open)?Math.floor(open/DAY):null,longest_gap_days:gaps[0]?.days??(t.length>1?dayCount(Math.max(...t.slice(1).map((x,i)=>x-t[i]))):null),gaps:gaps.slice(0,3)};
}

type Rel=Map<string,number>;
const postRow=(p:Post,rel:Rel)=>({id:p.id,platform:p.platform,creator:p.creator,url:p.url,published_at:p.published_at,views:p.views,vs_usual:round(rel.get(p.id)),...hookOf(p)});

/** Breakdown by hook shape, format, creative formula, CTA and length. `multiple` is the median of the posts' own vs-usual multiples. */
function breakdown(g:Post[],rel:Rel){
 const groups=new Map<string,{g:Group;posts:Post[]}>();
 for(const p of g){if(p.sponsored)continue;for(const x of groupsOf(p)){const k=x.by+'|'+x.key,e=groups.get(k)??{g:x,posts:[]};e.posts.push(p);groups.set(k,e);}}
 const out:Record<string,unknown[]>={};
 for(const by of ['hook_shape','format','creative','cta','length']){
  out[by]=[...groups.values()].filter(e=>e.g.by===by).map(e=>{
   const r=e.posts.map(p=>rel.get(p.id)).filter((x):x is number=>x!==undefined);
   return {key:e.g.key,label:e.g.label,posts:e.posts.length,median_views:median(measuredViews(e.posts)),multiple:r.length?round(median(r),2):null,ranked:e.posts.length>=MIN_GROUP&&r.length>0};
  }).sort((a,b)=>Number(b.ranked)-Number(a.ranked)||((b.multiple??-1)-(a.multiple??-1))||b.posts-a.posts).slice(0,8);
 }
 return out;
}

/** Why numbers are absent, grouped, so a gap reads as a gap and not as a low result. */
function coverage(g:Post[]){
 const reasons=new Map<string,number>();
 for(const p of g)if(p.views===null){const r=clip(p.missing_reason,120)??'no view count reported';reasons.set(r,(reasons.get(r)??0)+1);}
 const eligible=g.filter(p=>!p.sponsored);
 return {
  posts:g.length,views_known:g.filter(p=>p.views!==null).length,views_missing:g.filter(p=>p.views===null).length,
  missing_reasons:[...reasons].sort((a,b)=>b[1]-a[1]).slice(0,5).map(([reason,posts])=>({reason,posts})),
  saves_known:g.filter(p=>p.saves!==null).length,saves_missing:g.filter(p=>p.saves===null).length,
  spoken_script:g.filter(p=>openingLine(p)!==null).length,no_script:g.filter(p=>openingLine(p)===null).length,
  format_labelled:g.filter(p=>{const j=currentLabel(p);return !!j&&!!sureCreative({creative:j.creative,creativeConfidence:j.creative_confidence});}).length,
  paid_partnerships_excluded_from_medians:eligible.length===g.length?0:g.length-eligible.length
 };
}

function section(posts:Post[],prior:Post[],roster:Account[],days:number,now:Date,own:boolean){
 const rel:Rel=own?ownRelative(posts):new Map(posts.filter(p=>p.views_vs_floor!==null).map(p=>[p.id,p.views_vs_floor!] as const));
 const measured=posts.filter(p=>!p.sponsored&&p.views!==null&&rel.has(p.id));
 const order=(a:Post,b:Post)=>(rel.get(b.id)??-1)-(rel.get(a.id)??-1);
 const platforms=[...new Set([...posts,...prior].map(p=>p.platform))].sort().map(platform=>({platform,...stat(posts.filter(p=>p.platform===platform),prior.filter(p=>p.platform===platform),own)}));
 const lastEver=(id:string,all:Post[])=>all.filter(p=>p.account_id===id).map(p=>p.published_at).sort().at(-1)??null;
 const accountsOf=roster.filter(a=>a.own===own).map(a=>{
  const g=posts.filter(p=>p.account_id===a.id),b=prior.filter(p=>p.account_id===a.id);
  return {account_id:a.id,creator:a.creator,handle:a.handle,platform:a.platform,...stat(g,b,own),...cadence(g,days,now,lastEver(a.id,[...posts,...prior])),
   missing:g.length?null:'no posts collected in this window'};
 }).sort((a,b)=>(b.median_views??-1)-(a.median_views??-1)||b.posts-a.posts);
 const out:Record<string,unknown>={
  totals:{...stat(posts,prior,own),...cadence(posts,days,now,[...posts,...prior].map(p=>p.published_at).sort().at(-1)??null)},
  platforms,accounts:accountsOf.slice(0,60),
  best:[...measured].sort(order).slice(0,5).map(p=>postRow(p,rel)),
  worst:[...measured].sort((a,b)=>-order(a,b)).slice(0,5).map(p=>postRow(p,rel)),
  breakdown:breakdown(posts,rel),
  coverage:coverage(posts)
 };
 if(!own){
  const creators=[...new Set(roster.filter(a=>!a.own).map(a=>a.creator))].map(creator=>{
   const ids=new Set(roster.filter(a=>a.creator===creator).map(a=>a.id)),g=posts.filter(p=>ids.has(p.account_id)),b=prior.filter(p=>ids.has(p.account_id)),m=measuredViews(g),top=[...g].filter(p=>p.views!==null).sort(byViewsDesc)[0];
   const multiples=g.map(p=>p.views_vs_floor).filter((x):x is number=>x!==null);
   return {creator,platforms:[...new Set(roster.filter(a=>a.creator===creator).map(a=>a.platform))],posts:g.length,measured:m.length,median_views:median(m),prior_median_views:median(measuredViews(b)),median_change_pct:change(median(m),median(measuredViews(b))),
    outliers:g.filter(p=>p.is_outlier===true).length,best_multiple:multiples.length?round(Math.max(...multiples)):null,
    top_post:top?{url:top.url,views:top.views,multiple:round(top.views_vs_floor)}:null,posts_per_week:round(g.length/days*7),
    missing:g.length?null:'no posts collected in this window'};
  }).sort((a,b)=>(b.median_views??-1)-(a.median_views??-1)||b.posts-a.posts);
  const watch=median(measuredViews(posts));
  out.watchlist_ranking=creators.slice(0,60).map((c,i)=>({rank:i+1,...c,vs_watchlist_median:c.median_views!==null&&watch?round(c.median_views/watch,2):null}));
  out.silent_accounts=accountsOf.filter(a=>a.posts===0).map(a=>a.creator+' ('+a.platform+')').slice(0,30);
 }
 return out;
}

/**
 * Analytics for the last `days` days against the `days` before. `own` is your own accounts, `competitors` is the watchlist
 * (idea-only sources included, they are watched too), `all` is both. Medians skip paid partnerships; totals for your own
 * accounts keep them, because those views were real reach on your accounts.
 */
export function auditView(posts:Post[],roster:Account[],options:{days?:number;scope?:AuditScope;now?:Date}={}){
 const now=options.now??new Date(),days=auditDays(options.days??30),scope=AUDIT_SCOPES.includes(options.scope as AuditScope)?options.scope as AuditScope:'all';
 const real=posts.filter(p=>!p.example);
 const cut=(own:boolean)=>{
  const pool=real.filter(p=>p.own===own);
  return {cur:pool.filter(p=>inWindow(p,days,now)),prev:pool.filter(p=>inWindow(p,2*days,now)&&!inWindow(p,days,now))};
 };
 const body:Record<string,unknown>={now:now.toISOString(),days,scope};
 if(scope!=='competitors'){const c=cut(true);body.own=section(c.cur,c.prev,roster,days,now,true);}
 if(scope!=='own'){const c=cut(false);body.competitors=section(c.cur,c.prev,roster,days,now,false);}
 body.notes=[
  'null means the platform or collector did not report it; it is never counted as 0. See coverage for reasons.',
  'Trend compares the window with the same number of days before it. vs_usual/multiple: own posts against your median on the same platform in the window; competitor posts against that creator\'s median of 12 prior posts (null below 12).',
  'Hook shape uses only spoken openings; posts without a transcript are counted in coverage.no_script, not guessed from the caption.'
 ];
 return body;
}

/* ----------------------------------------------------------------- readers (D1) */

/** The film-list rows as post_id -> status. A database without the table yet reads as empty. */
async function filmStatus(db:D1Database){
 const {results}=await db.prepare('SELECT post_id,status FROM remake_queue').all<{post_id:string;status:string}>().catch(()=>({results:[] as {post_id:string;status:string}[]}));
 return new Map(results.map(r=>[r.post_id,r.status] as const));
}
/**
 * Brief reads only what briefView() can touch. Your own posts all come (avoidList spans your whole history) at the caption tier.
 * Competitor posts come only when remakeRun() would make them a candidate: 3x or better, inside the window. The multiples are
 * computed on the payload-free index, so the choice is the same one remakeRun makes; baseline posts ride along bare.
 */
export async function readBrief(db:D1Database,days:number,limit:number,now=new Date()){
 const d=briefDays(days),since=now.getTime()-d*DAY;
 const [meta,status]=await Promise.all([readMeta(db),filmStatus(db)]);
 const groups=groupMeta(meta);
 const posts=await readPlanned(db,planPosts(meta,m=>{
  if(m.example)return null;
  if(m.own)return 'caption';
  return m.views!==null&&m.ts>=since&&m.ts<=now.getTime()&&(ratioOf(m,groups)??0)>=floorConfig.outlier_multiple?'full':null;
 },groups));
 return briefView(posts,{days:d,limit,status,now});
}
/** Audit reads the window and the window before it, for the scope asked, at the caption tier; baseline posts ride along bare. */
export async function readAudit(db:D1Database,days:number,scope:AuditScope,now=new Date()){
 const d=auditDays(days);
 const [meta,roster]=await Promise.all([readMeta(db),rosterFor(db)]);
 const posts=await readPlanned(db,planPosts(meta,m=>!m.example&&(scope==='all'||(scope==='own')===m.own)&&windowed(m,2*d,now)?'caption':null));
 return auditView(posts,roster,{days:d,scope,now});
}
