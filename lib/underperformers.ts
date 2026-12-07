/**
 * The arithmetic behind the Underperformers page: which of your own posts
 * sat at the bottom, and what those posts happen to have in common.
 *
 * The ask was "scrape my losing content and break down why it was bad". Half of
 * that is possible and half of it is not, and the file is built around the
 * difference.
 *
 * Nothing needs scraping. Every post the owner has published is already
 * collected. What did not exist was a view that looks at the ones that did
 * badly, so that is what this computes.
 *
 * The half that is not possible is "why". Nothing in this data establishes cause.
 * A post can sit at the bottom because of the opening, the thumbnail, the hour it
 * went out, the algorithm, a topic that had gone stale, or nothing at all. So
 * every function here answers a question of the form "how many" or "how much",
 * and none of them answers "because". A caller that wants a causal sentence will
 * not find one to render.
 *
 * The rules, which are the product invariants in ARCHITECTURE.md section 5
 * applied to this page:
 *
 *  - Order by multiple against the platform floor, never by raw views. A quiet
 *    day and a bad post are different things.
 *  - A post with no floor has no multiple. Instagram and TikTok have supplied
 *    floors; YouTube and Facebook have none, so those posts cannot be ranked at
 *    all and are counted and named rather than silently dropped.
 *  - Sponsored posts are out of every list and every statistic. Bought reach
 *    makes a view count unreadable.
 *  - A caption-derived hook is a guess. It is listed, badged, and never counted
 *    as a spoken opening.
 *  - A pattern with fewer than MIN_PATTERN_POSTS behind it is listed with the
 *    reason instead of ranked. Too few posts is unknown, not last place.
 */
import {median,type Platform,type Post} from './model.ts';
import {MIN_PATTERN_POSTS,csvCell,derivePattern,openingLine,patternLabel,type PatternKey} from './hooks-analysis.ts';

export {MIN_PATTERN_POSTS};

/* -----------------------------------------------------------------------------
   Which posts can be ranked at all
   -------------------------------------------------------------------------- */

/** Why a post of your own cannot take a place in this ranking. */
export type Excluded={post:Post;reason:string};

export type Rankable={
 /** Own, unsponsored, and carrying a multiple against a supplied floor. */
 ranked:Post[];
 /** Own but unrankable, each with the sentence saying which kind of not-knowing it is. */
 excluded:Excluded[];
};

/**
 * Split your own posts into the ones that have a multiple and the ones
 * that do not.
 *
 * The three exclusions are three different things and each keeps its own
 * sentence. Collapsing them into one "excluded" count would hide that most of
 * the unrankable posts are unrankable because two of the four platforms were
 * never given a floor, which is a decision the owner can revisit, not a gap in
 * the collection.
 */
export function rankable(posts:Post[]):Rankable{
 const ranked:Post[]=[];const excluded:Excluded[]=[];
 for(const post of posts){
  if(!post.own||post.example)continue;
  if(post.sponsored){excluded.push({post,reason:'Paid partnership. Bought reach makes the view count unreadable, so this post is out of every list and every count on this page.'});continue;}
  if(post.views===null){excluded.push({post,reason:'No view count was recorded for this post, so there is nothing to divide by the floor.'});continue;}
  if(typeof post.views_vs_floor!=='number'||!Number.isFinite(post.views_vs_floor)){
   excluded.push({post,reason:`No floor is set for ${post.platform}, so this post has no multiple and cannot be placed in an order. Instagram and TikTok have floors you supplied; ${post.platform} does not.`});continue;}
  ranked.push(post);
 }
 return {ranked,excluded};
}

/* -----------------------------------------------------------------------------
   Choosing the weakest
   -------------------------------------------------------------------------- */

export type Selection='quartile'|'floor';

export const SELECTIONS:{key:Selection;label:string;spoken:string}[]=[
 {key:'quartile',label:'Bottom quarter on its platform',spoken:'Show the weakest quarter of your posts on each platform separately'},
 {key:'floor',label:'Under 1× your floor',spoken:'Show only posts that came in under the floor you set for that platform'},
];

/**
 * The cut-off multiple per platform, under which a post is in the weak set.
 *
 * Two modes, because the two answer different questions and the floors are not
 * comparable across platforms. The Instagram floor is 1200 views and the TikTok
 * floor is 400 plays, so "under 1x the floor" is a much harder line to fall
 * under on Instagram than on TikTok, and a cross-platform list ordered by that
 * multiple can fill up with one platform for a reason that is about the floors
 * rather than about the posts. `quartile` cuts each platform against its own
 * distribution, which removes that effect. `floor` is the stricter, more literal
 * reading and is kept because the floor is a number the owner chose.
 */
export function thresholds(ranked:Post[],selection:Selection):Map<Platform,number>{
 const out=new Map<Platform,number>();
 if(selection==='floor'){
  for(const p of ranked)out.set(p.platform,1);
  return out;
 }
 for(const platform of new Set(ranked.map(p=>p.platform))){
  const values=ranked.filter(p=>p.platform===platform).map(p=>p.views_vs_floor!).sort((a,b)=>a-b);
  // The lower quartile by nearest rank, so the cut is an observed value from the
  // owner's own posts rather than an interpolated number no post ever had.
  out.set(platform,values[Math.max(0,Math.ceil(values.length*0.25)-1)]);
 }
 return out;
}

/* -----------------------------------------------------------------------------
   Rows
   -------------------------------------------------------------------------- */

export type UnderRow={
 post:Post;
 /** views_vs_floor: this post against the floor supplied for its platform. Never null on a row. */
 multiple:number;
 views:number|null;
 /** The verbatim first spoken cue, or null when no script was collected for this post. */
 opening:string|null;
 /** The derived shape of the spoken opening. Null when there is no spoken opening to read. */
 shape:PatternKey|null;
 /** True only when hook_source is 'transcript', the one value that records speech. */
 spoken:boolean;
 /** The stored hook, whatever its provenance, so a caption guess is visible rather than blank. */
 hook:string|null;
};

const toRow=(post:Post):UnderRow=>{
 const opening=post.hook_source==='transcript'?openingLine(post):null;
 return {post,multiple:post.views_vs_floor!,views:post.views??null,opening,
  shape:opening?derivePattern(opening):null,spoken:post.hook_source==='transcript',hook:post.hook??null};
};

/** Every ranked post as a row, weakest multiple first. Ties fall back to oldest first, so the order is total. */
export function allRows(ranked:Post[]):UnderRow[]{
 return ranked.map(toRow).sort((a,b)=>a.multiple-b.multiple||Date.parse(a.post.published_at)-Date.parse(b.post.published_at));
}

/**
 * The weak set: rows at or under the cut-off for their own platform, weakest first.
 *
 * "Weak" here means one thing only, and it is the thing the number says: this
 * post got fewer views relative to its platform floor than the posts it is being
 * compared with. It is not a judgement about the post.
 */
export function underperformers(ranked:Post[],selection:Selection):UnderRow[]{
 const cut=thresholds(ranked,selection);
 return allRows(ranked).filter(r=>{
  const limit=cut.get(r.post.platform);
  return limit!==undefined&&(selection==='floor'?r.multiple<limit:r.multiple<=limit);
 });
}

/* -----------------------------------------------------------------------------
   Contrast
   -------------------------------------------------------------------------- */

export type Contrast={
 /** What the two sides have in common, as a phrase: a theme name or a shape label. */
 basis:string;
 kind:'theme'|'shape';
 /** Your own strongest posts sharing that basis, strongest first. */
 best:UnderRow[];
 /** How many of your ranked posts share the basis, so a two-row comparison is not read as the whole set. */
 pool:number;
 /** Median multiple across the whole pool. Context for the two rows shown. */
 poolMedian:number|null;
};

/**
 * Put a weak post next to your own strongest posts that share its theme,
 * and next to the strongest that share its opening shape.
 *
 * The page contrasts rather than explains. Two posts on the same theme, one at
 * the bottom and one at the top, put the difference in front of the owner
 * without anyone having to assert what the difference was. Nothing here claims
 * the shared theme or the shared shape is why either post did what it did.
 */
export function contrasts(row:UnderRow,ranked:Post[],limit=2):Contrast[]{
 const out:Contrast[]=[];
 const rows=allRows(ranked).filter(r=>r.post.id!==row.post.id);
 const strongest=(pool:UnderRow[])=>[...pool].sort((a,b)=>b.multiple-a.multiple).slice(0,limit);
 if(row.post.theme){
  const pool=rows.filter(r=>r.post.theme===row.post.theme);
  if(pool.length)out.push({basis:row.post.theme,kind:'theme',best:strongest(pool),pool:pool.length,
   poolMedian:median(pool.map(r=>r.multiple))});
 }
 if(row.shape){
  const pool=rows.filter(r=>r.shape===row.shape);
  if(pool.length)out.push({basis:patternLabel(row.shape),kind:'shape',best:strongest(pool),pool:pool.length,
   poolMedian:median(pool.map(r=>r.multiple))});
 }
 return out;
}

/* -----------------------------------------------------------------------------
   What the weak set has more of
   -------------------------------------------------------------------------- */

export type FacetGroup='shape'|'theme'|'format'|'cta'|'duration';

export const FACET_GROUPS:{key:FacetGroup;label:string;note:string}[]=[
 {key:'shape',label:'Opening shape',note:'Derived from the first spoken cue. Only posts with a collected transcript can appear here, so this group is usually the smallest.'},
 {key:'theme',label:'Theme',note:'The curated topic label. A post the taxonomy could not place is counted as No theme rather than dropped.'},
 {key:'format',label:'Format',note:'The format class recorded on the post.'},
 {key:'cta',label:'Call to action',note:'The CTA type recorded on the post. "none" means no call to action was recorded, not that one was missed.'},
 {key:'duration',label:'Length',note:'Runtime in seconds, in bands. A post with no recorded duration is counted as Unknown, never as zero seconds.'},
];

/** Duration bands. Null stays Unknown; a missing duration is not a short video. */
export const durationBand=(seconds:number|null):string=>
 seconds===null||!Number.isFinite(seconds)?'Unknown':seconds<20?'Under 20s':seconds<35?'20 to 35s':seconds<60?'35 to 60s':'60s and over';

/** The value a row takes in one group, or null when the row cannot answer that group at all. */
export function facetValue(row:UnderRow,group:FacetGroup):string|null{
 switch(group){
  case 'shape':return row.shape?patternLabel(row.shape):null;
  case 'theme':return row.post.theme??'No theme';
  case 'format':return row.post.format_class||'missing';
  case 'cta':return row.post.cta_type??'none';
  case 'duration':return durationBand(row.post.duration);
 }
}

export type Facet={
 group:FacetGroup;
 value:string;
 /** How many of the weak set take this value, and out of how many that could answer the group. */
 inSet:number;
 setTotal:number;
 /** The same two counts across the comparison library. */
 inLibrary:number;
 libraryTotal:number;
 shareInSet:number;
 shareInLibrary:number;
 /** Share in the weak set minus share in the library, in percentage points. Positive means over-represented. */
 gap:number;
 /** False below MIN_PATTERN_POSTS in the weak set. A held facet is listed with the reason, never ordered. */
 rankable:boolean;
};

/**
 * How the weak set's mix differs from the library's mix, one group at a time.
 *
 * Both shares are computed over the rows that can answer the group, not over
 * every row, so a group most posts cannot answer (opening shape, which needs a
 * transcript) reports honest shares of a small base instead of shares diluted by
 * rows that were never eligible. Both counts are carried on every facet so the
 * page can print them, because a percentage with no count behind it is the
 * easiest way to make four posts look like a finding.
 */
export function facets(weak:UnderRow[],library:UnderRow[],group:FacetGroup):Facet[]{
 const setRows=weak.map(r=>facetValue(r,group)).filter((v):v is string=>v!==null);
 const libRows=library.map(r=>facetValue(r,group)).filter((v):v is string=>v!==null);
 const tally=(values:string[])=>values.reduce((m,v)=>m.set(v,(m.get(v)??0)+1),new Map<string,number>());
 const inSet=tally(setRows),inLib=tally(libRows);
 const values=[...new Set([...inSet.keys(),...inLib.keys()])];
 return values.map(value=>{
  const a=inSet.get(value)??0,b=inLib.get(value)??0;
  const shareInSet=setRows.length?a/setRows.length:0;
  const shareInLibrary=libRows.length?b/libRows.length:0;
  return {group,value,inSet:a,setTotal:setRows.length,inLibrary:b,libraryTotal:libRows.length,
   shareInSet,shareInLibrary,gap:(shareInSet-shareInLibrary)*100,rankable:a>=MIN_PATTERN_POSTS};
 }).sort((a,b)=>Number(b.rankable)-Number(a.rankable)||b.gap-a.gap||a.value.localeCompare(b.value));
}

export type FacetBoard={group:FacetGroup;label:string;note:string;ranked:Facet[];held:Facet[]};

/** Every group, split into the facets with enough posts behind them to order and the ones without. */
export function facetBoard(weak:UnderRow[],library:UnderRow[]):FacetBoard[]{
 return FACET_GROUPS.map(g=>{
  const all=facets(weak,library,g.key);
  return {group:g.key,label:g.label,note:g.note,
   ranked:all.filter(f=>f.rankable),
   held:all.filter(f=>!f.rankable&&f.inSet>0).sort((a,b)=>b.inSet-a.inSet||a.value.localeCompare(b.value))};
 });
}

/* -----------------------------------------------------------------------------
   Formatting
   -------------------------------------------------------------------------- */

/**
 * A multiple, printed with enough precision to stay a different number from its
 * neighbours. Under 1x every digit matters, so two decimals; above 10x the
 * decimal is noise on a number in the hundreds.
 */
export const times=(m:number|null):string=>
 m===null||!Number.isFinite(m)?'—':m<1?`${m.toFixed(2)}×`:m<10?`${m.toFixed(1)}×`:`${Math.round(m)}×`;

/** Seconds as a runtime. Null is unknown, never 0s. */
export const runtime=(seconds:number|null):string=>
 seconds===null||!Number.isFinite(seconds)?'—':seconds<60?`${Math.round(seconds)}s`:`${Math.floor(seconds/60)}m ${String(Math.round(seconds%60)).padStart(2,'0')}s`;

/** A share as whole percent. Kept separate so the page never prints a raw ratio. */
export const percent=(share:number):string=>`${Math.round(share*100)}%`;

/* -----------------------------------------------------------------------------
   Export
   -------------------------------------------------------------------------- */

export const UNDER_CSV_COLUMNS=['url','published_at','platform','views','multiple_vs_platform_floor','hook','hook_source','spoken_opening','opening_shape','theme','format_class','cta_type','cta_keyword','duration_seconds','duration_band'] as const;

/**
 * One CSV row per weak post, in the order shown, for the VA who works outside
 * this app.
 *
 * `csvCell` is the hooks page's escaper, reused rather than rewritten: a value
 * that opens with =, +, @, - or a control character is prefixed with an
 * apostrophe so a pasted export cannot execute in Excel or Sheets, and a null is
 * written as the word Missing rather than as a blank a reader would total as
 * zero.
 */
export function underperformersCsv(rows:UnderRow[]):string{
 const line=(r:UnderRow)=>{
  const p=r.post;
  const cells:Record<(typeof UNDER_CSV_COLUMNS)[number],unknown>={
   url:p.url,published_at:p.published_at,platform:p.platform,views:r.views,
   multiple_vs_platform_floor:Number(r.multiple.toFixed(3)),
   hook:p.hook,hook_source:p.hook_source,spoken_opening:r.opening,
   opening_shape:r.shape?patternLabel(r.shape):null,
   theme:p.theme,format_class:p.format_class,cta_type:p.cta_type,cta_keyword:p.cta_keyword,
   duration_seconds:p.duration===null?null:Number(p.duration.toFixed(1)),duration_band:durationBand(p.duration),
  };
  return UNDER_CSV_COLUMNS.map(c=>csvCell(cells[c])).join(',');
 };
 return [UNDER_CSV_COLUMNS.join(','),...rows.map(line)].join('\r\n');
}
