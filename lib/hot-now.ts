/**
 * Hot now: what the niche is talking about this hour, from free sources, judged by Jev.
 *
 * The competitor pages only ever show what the watchlist already posted, which is a day late by
 * the time it is a pattern. This reads the places stories break first (Hacker News, Reddit, Google
 * News, new GitHub repos) and keeps a velocity for each, so a story climbing fast outranks a big
 * one that peaked yesterday. Every source is keyless and free; config/hot-now.json lists them.
 *
 * Jev cannot browse. It only reads the headline and snippet these sources return and answers three
 * questions: is this inside your niche, would it make a good short video for @your_handle,
 * and which theme it belongs to. Each item is asked once, hash-cached on exactly what was sent like
 * the post labels in lib/jev.ts, so a climbing score never buys a second answer.
 *
 * The competitor half of the tab ("Blowing up in your niche") reads posts already stored by the
 * Apify sync. It never scrapes.
 */
import hotConfig from '../config/hot-now.json';
import {askJev,badShape,billedTokens,captionOf,costText,costTotal,errorText,hashOf,isCurrent,pool,readFailures,tokensOf,triage,updateBook,writeFailures,QUESTIONS} from './jev.ts';
import {taxonomy,type ThemeId} from './themes.ts';
import type {Post} from './model.ts';
import {openingLine} from './hooks-analysis.ts';
import {priorBaselines,ratio} from './metrics.ts';
import {baselineInput} from './model.ts';
import {compact} from './format.ts';
import {groupCrossPosts} from './cross-posts.ts';
import {POST_THUMB_SQL} from './thumb-fetch.ts';

type Env=Record<string,string|undefined>;
type Fetcher=(input:string,init?:RequestInit)=>Promise<Response>;
export type HotConfig=typeof hotConfig;
export const config:HotConfig=hotConfig;

/** `youtube` rows come from lib/youtube-search.ts and feed the viral-videos section, not the story list. */
export type HotSource='hn'|'reddit'|'news'|'github'|'youtube';
export const SOURCE_NAMES:Record<HotSource,string>={hn:'Hacker News',reddit:'Reddit',news:'Google News',github:'GitHub',youtube:'YouTube'};
export type HotItem={
 id:string;source:HotSource;
 /** Where inside the source: "r/netsec", a news query, "Hacker News front page". */
 channel:string;title:string;url:string;
 /** The comment thread when it differs from the link, so the card can open the discussion. */
 discussion_url:string|null;publisher:string|null;snippet:string|null;published_at:string;
 /** Points, upvotes or stars. Null when the source gives none (news, Reddit RSS); never guessed. */
 score:number|null;comments:number|null;
 /** Position in the list it came from (1 is top) and that list's length. Reddit's hot order is its own velocity ranking. */
 rank:number;of:number;
};
/** Bump when a HOT_QUESTIONS wording changes, so every stored score is asked again. Its own constant: post label versions never touch it. */
export const HOT_VERSION=2;
/** `input_tokens` null: the response carried no usage figure, so the cost is unknown, not zero. */
export type HotJev={v:number;hash:string;model:string;in_niche:number;short_video:number;theme_id:ThemeId|null;theme_confidence:number;input_tokens:number|null;scored_at:string};

/** The story sources the items came from, in the fixed display order, each with its name: the Hot now source filter offers only these. */
export function hotSources(items:readonly {source:HotSource;also?:readonly {source:HotSource}[]}[]):{source:HotSource;name:string;count:number}[]{
 return (Object.keys(SOURCE_NAMES) as HotSource[]).map(source=>({source,name:SOURCE_NAMES[source],count:items.filter(x=>fromSource(x,source)).length})).filter(s=>s.count>0);
}
/** A merged story counts for every source that carried it, so picking Reddit still lists a story whose first copy is on Hacker News. */
const fromSource=(x:{source:HotSource;also?:readonly {source:HotSource}[]},source:HotSource)=>x.source===source||!!x.also?.some(a=>a.source===source);
/**
 * The Hot now list's filters, applied together: the time window, one source (null is every source), then the fit cut.
 * `inWindow` is everything the window and the source keep; `visible` is what the fit cut then shows (good fits and
 * stories still waiting for a current score), so the page can say how many are hidden.
 */
export function filterHot<T extends {source:HotSource;also?:readonly {source:HotSource}[];age_hours:number;shown:boolean;waiting?:boolean}>(items:readonly T[],f:{maxAgeHours:number;source?:HotSource|null;showAll?:boolean}):{inWindow:T[];visible:T[]}{
 const inWindow=items.filter(x=>x.age_hours<=f.maxAgeHours&&(!f.source||fromSource(x,f.source)));
 // A story Jev has not judged under the current question is listed, marked, never hidden as a poor fit: a question change must not blank the tab.
 return {inWindow,visible:f.showAll?inWindow:inWindow.filter(x=>x.shown||x.waiting)};
}

/** Score per hour since posting. The hour floor stops a two-minute-old post with 3 points reading as 90/h. */
export function velocity(score:number|null,publishedAt:string,now:Date):number|null{
 const at=Date.parse(publishedAt);
 if(score===null||!Number.isFinite(score)||!Number.isFinite(at))return null;
 return score/Math.max(1,(now.getTime()-at)/3600000);
}

/* ---------------------------------------------------------------- parsers */

const asRecord=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
const num=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?v:null;
const iso=(ms:number)=>Number.isFinite(ms)?new Date(ms).toISOString():null;
const ENTITIES:Record<string,string>={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
export function decodeXml(text:string):string{
 return text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,(m,e:string)=>e[0]==='#'?String.fromCodePoint(e[1]==='x'||e[1]==='X'?parseInt(e.slice(2),16):Number(e.slice(1))):ENTITIES[e.toLowerCase()]??m);
}
const tag=(block:string,name:string)=>{const m=block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`,'i'));return m?decodeXml(m[1]).trim():null;};
const stripHtml=(html:string)=>decodeXml(html.replace(/<[^>]+>/g,' ')).replace(/\s+/g,' ').trim();

/** Algolia's Hacker News front page: one request with points, comments and creation time. */
export function parseHn(body:unknown):HotItem[]{
 const hits=Array.isArray(asRecord(body).hits)?asRecord(body).hits as unknown[]:[];
 const out:HotItem[]=[];
 hits.forEach(h=>{const r=asRecord(h);const id=String(r.objectID??'');const published=iso(Number(r.created_at_i)*1000);
  if(!id||typeof r.title!=='string'||!r.title.trim()||!published)return;
  const thread='https://news.ycombinator.com/item?id='+id;
  out.push({id:'hn:'+id,source:'hn',channel:'Hacker News front page',title:r.title.trim(),url:typeof r.url==='string'&&r.url?r.url:thread,discussion_url:thread,publisher:null,snippet:null,published_at:published,score:num(r.points),comments:num(r.num_comments),rank:0,of:0});});
 return out.map((x,i)=>({...x,rank:i+1,of:out.length}));
}

/** Rank within each subreddit, since one combined listing interleaves them and a big sub would own every top slot. */
function rankBySub(items:HotItem[]):HotItem[]{
 const seen=new Map<string,number>();const totals=new Map<string,number>();
 for(const x of items)totals.set(x.channel,(totals.get(x.channel)??0)+1);
 return items.map(x=>{const n=(seen.get(x.channel)??0)+1;seen.set(x.channel,n);return {...x,rank:n,of:totals.get(x.channel)!};});
}

/** Reddit's public listing JSON, one combined multireddit. Pinned and adult posts are dropped: a pinned rules thread is not news. */
export function parseRedditJson(body:unknown,fallbackSub:string):HotItem[]{
 const children=Array.isArray(asRecord(asRecord(body).data).children)?asRecord(asRecord(body).data).children as unknown[]:[];
 const out:HotItem[]=[];
 children.forEach(c=>{const d=asRecord(asRecord(c).data);const published=iso(Number(d.created_utc)*1000);
  if(d.stickied||d.over_18||!d.id||typeof d.title!=='string'||!published)return;
  const thread='https://www.reddit.com'+String(d.permalink??'');
  out.push({id:'reddit:'+d.id,source:'reddit',channel:'r/'+(typeof d.subreddit==='string'&&d.subreddit?d.subreddit:fallbackSub),title:decodeXml(d.title).trim(),url:!d.is_self&&typeof d.url==='string'&&/^https?:\/\//.test(d.url)?d.url:thread,discussion_url:thread,publisher:typeof d.domain==='string'&&!d.is_self?d.domain:null,snippet:typeof d.selftext==='string'&&d.selftext.trim()?d.selftext.trim().slice(0,400):null,published_at:published,score:num(d.score),comments:num(d.num_comments),rank:0,of:0});});
 return rankBySub(out);
}

/**
 * Reddit's public Atom feed, used when Reddit refuses the JSON listing (it answers 403 to
 * unauthenticated JSON from most networks since 2025). It carries no score or comment count, so
 * those stay null and the item's heat comes from its place in Reddit's own hot order.
 */
export function parseRedditAtom(xml:string,fallbackSub:string):HotItem[]{
 const out:HotItem[]=[];
 for(const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)){
  const e=m[1];const id=tag(e,'id');const title=tag(e,'title');const link=e.match(/<link[^>]*href="([^"]+)"/)?.[1];const published=iso(Date.parse(tag(e,'published')??tag(e,'updated')??''));
  if(!id||!title||!link||!published)continue;
  if(/^\/u\/AutoModerator$/i.test(tag(e,'name')??''))continue;
  const thread=decodeXml(link);const content=tag(e,'content');const sub=e.match(/<category[^>]*term="([^"]+)"/)?.[1]??fallbackSub;
  out.push({id:'reddit:'+id.replace(/^t3_/,''),source:'reddit',channel:'r/'+sub,title,url:thread,discussion_url:thread,publisher:null,snippet:content?stripHtml(content).replace(/submitted by .*$/,'').trim().slice(0,400)||null:null,published_at:published,score:null,comments:null,rank:0,of:0});
 }
 return rankBySub(out);
}

/**
 * A Google News RSS search. Titles arrive as "Headline - Publisher"; the publisher is split off so
 * the same story from one outlet under two queries collapses to one id, and Jev reads the headline.
 */
export function parseNewsRss(xml:string,query:string):HotItem[]{
 const out:HotItem[]=[];
 for(const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)){
  const block=m[1];const raw=tag(block,'title');const link=tag(block,'link');const published=iso(Date.parse(tag(block,'pubDate')??''));
  if(!raw||!link||!published)continue;
  const publisher=tag(block,'source');
  const title=publisher&&raw.endsWith(' - '+publisher)?raw.slice(0,-(publisher.length+3)).trim():raw;
  out.push({id:'news:'+hashOf(title.toLowerCase()),source:'news',channel:'News: '+query,title,url:link,discussion_url:null,publisher,snippet:null,published_at:published,score:null,comments:null,rank:0,of:0});
 }
 return out.map((x,i)=>({...x,rank:i+1,of:out.length}));
}

/** GitHub search for repos created in the last few days, by stars: the closest free stand-in for trending. */
export function parseGithub(body:unknown):HotItem[]{
 const items=Array.isArray(asRecord(body).items)?asRecord(body).items as unknown[]:[];
 const out:HotItem[]=[];
 items.forEach(x=>{const r=asRecord(x);const published=iso(Date.parse(String(r.created_at??'')));
  if(typeof r.full_name!=='string'||typeof r.html_url!=='string'||!published)return;
  const description=typeof r.description==='string'&&r.description.trim()?r.description.trim():null;
  out.push({id:'github:'+r.full_name.toLowerCase(),source:'github',channel:'New on GitHub',title:description?`${r.full_name}: ${description}`.slice(0,300):r.full_name,url:r.html_url,discussion_url:null,publisher:typeof r.language==='string'?r.language:null,snippet:description,published_at:published,score:num(r.stargazers_count),comments:null,rank:0,of:0});});
 return out.map((x,i)=>({...x,rank:i+1,of:out.length}));
}

/* ---------------------------------------------------------------- fetching */

export type SourceResult={source:HotSource;channel:string;count:number;error:string|null};

/**
 * The feeds that failed on the last run, as one plain sentence per source for the page. The stored channel is a machine id
 * (Reddit's is the whole multireddit, "r/technology+cybersecurity+..."), and "HTTP 429" means nothing to a reader.
 */
export function feedTrouble(results:SourceResult[]):string[]{
 const failed=[...new Set(results.filter(r=>r.error).map(r=>r.source))];
 return failed.map(source=>{
  const errors=results.filter(r=>r.source===source&&r.error).map(r=>r.error!),busy=errors.some(e=>/\b429\b/.test(e));
  const some=results.some(r=>r.source===source&&!r.error)?'Some '+SOURCE_NAMES[source]+' searches':SOURCE_NAMES[source];
  return `${some} did not answer this time${busy?' (it was getting too many requests)':''}, so its stories are from the last refresh that worked.`;
 });
}

/**
 * Every configured source, each failure kept to its own row so one blocked feed never empties the
 * tab. Reddit is one combined multireddit request, because unauthenticated Reddit allows about one
 * feed read a minute; JSON first, and
 * the RSS feed when JSON is refused.
 */
export async function fetchSources(options:{fetcher?:Fetcher;now?:Date;signal?:AbortSignal;cfg?:HotConfig}={}):Promise<{items:HotItem[];results:SourceResult[]}>{
 const fetcher=options.fetcher??fetch;const cfg=options.cfg??config;const now=options.now??new Date();
 const headers={'User-Agent':cfg.user_agent,Accept:'application/json, application/xml;q=0.9, */*;q=0.5'};
 const get=async(url:string)=>{const r=await fetcher(url,{headers,signal:options.signal});if(!r.ok)throw new Error('HTTP '+r.status);return r;};
 const items:HotItem[]=[];const results:SourceResult[]=[];
 const run=async(source:HotSource,channel:string,read:()=>Promise<HotItem[]>)=>{
  try{const got=await read();items.push(...got);results.push({source,channel,count:got.length,error:null});}
  catch(e){results.push({source,channel,count:0,error:e instanceof Error?e.message:'failed'});}
 };
 const tasks:Promise<void>[]=[];
 if(cfg.hacker_news.enabled)tasks.push(run('hn','Hacker News front page',async()=>parseHn(await (await get(`https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=${cfg.hacker_news.hits}`)).json())));
 // One request per query, so the list is capped: a long list would eat the hourly tick's subrequest budget.
 if(cfg.google_news.enabled)for(const q of cfg.google_news.queries.slice(0,cfg.google_news.max_queries))tasks.push(run('news','News: '+q,async()=>parseNewsRss(await (await get(`https://news.google.com/rss/search?q=${encodeURIComponent(q+' when:1d')}&hl=en-US&gl=US&ceid=US:en`)).text(),q).slice(0,cfg.google_news.per_query)));
 if(cfg.github.enabled){const since=new Date(now.getTime()-cfg.github.created_within_days*86400000).toISOString().slice(0,10);
  tasks.push(run('github','New on GitHub',async()=>parseGithub(await (await get(`https://api.github.com/search/repositories?q=${encodeURIComponent('created:>'+since)}&sort=stars&order=desc&per_page=${cfg.github.per_page}`)).json())));}
 if(cfg.reddit.enabled){const subs=cfg.reddit.subreddits.join('+');
  tasks.push(run('reddit','r/'+subs,async()=>{
   const r=await fetcher(`https://www.reddit.com/r/${subs}/hot.json?limit=${cfg.reddit.limit}&raw_json=1`,{headers,signal:options.signal});
   if(r.ok)return parseRedditJson(await r.json(),cfg.reddit.subreddits[0]);
   if(r.status!==403&&r.status!==401)throw new Error('HTTP '+r.status);
   return parseRedditAtom(await (await get(`https://www.reddit.com/r/${subs}/hot/.rss?limit=${cfg.reddit.limit}`)).text(),cfg.reddit.subreddits[0]);
  }));}
 await Promise.all(tasks);
 return {items,results};
}

/* ---------------------------------------------------------------- Jev */

/** Question ids are ours and never reach the model, so each question carries its full meaning. */
export const HOT_QUESTIONS={
 in_niche:{type:'noul',
  instructions:'Would the audience of a short-form creator who covers AI, cybersecurity, hacking and building software with AI (vibe coding) care about this story? Big technology and gaming stories that tech-savvy people talk about also count, such as a console getting jailbroken or every game now running in a browser. Major AI-industry news counts too, even when it is about business or people rather than the technology: the big AI and chip companies (such as Nvidia, OpenAI, Anthropic, Google, Microsoft, Meta) and the people who run them, for example a viral story about a CEO, a big launch, a deal, a lawsuit or a public fight.',
  criteria:{true:'About AI, security, hacking, building with AI, a big tech or gaming story tech fans would talk about, or major news about a big AI or chip company or its CEO',false:'Politics, sports, local news, business news that has nothing to do with AI or big tech, routine stock-price or earnings coverage, or a niche technical detail a general tech audience would not care about'}},
 short_video:{type:'noul',
  instructions:'Would this make a good 30 to 60 second short-form video for @your_handle, a creator who explains AI, cybersecurity and vibe-coding news to a general audience on TikTok and Instagram? Good ones are surprising or useful, can be explained in one sentence, and have something to show, try or warn people about.',
  criteria:{true:'A viewer would stop scrolling for this and the creator could explain it in under a minute',false:'Too dry, too niche, too slow, or nothing a general viewer would care about'}},
 theme:{type:'choice',
  instructions:'Which one topic is this story mainly about? Pick none if no option fits.',
  criteria:QUESTIONS.theme.criteria}
} as const;

/** Exactly what Jev reads: where it was seen, the headline, and at most a short snippet. Scores stay out so a climbing story keeps its cached answer. */
export const hotState=(x:HotItem)=>({seen_on:x.source==='reddit'?x.channel:SOURCE_NAMES[x.source],headline:x.title.slice(0,300),publisher:x.publisher,snippet:x.snippet?x.snippet.slice(0,400):null});
export const hotHash=(x:HotItem)=>hashOf({v:HOT_VERSION,state:hotState(x)});
/** True when an item has no current score: never asked, asked under an older version, or its text changed. */
export const needsScore=(x:HotItem,j:HotJev|null|undefined)=>!isCurrent(j,HOT_VERSION,hotHash(x));

export async function scoreItem(x:HotItem,key:string,options:{fetcher?:Fetcher;now?:Date;signal?:AbortSignal;timeoutMs?:number}={}):Promise<HotJev>{
 const state=hotState(x);
 const body=await askJev(state,key,{...options,questions:HOT_QUESTIONS});
 const niche=body.answers?.in_niche,video=body.answers?.short_video,theme=body.answers?.theme;
 if(niche?.type!=='noul'||video?.type!=='noul'||theme?.type!=='choice')throw badShape(body);
 return {v:HOT_VERSION,hash:hashOf({v:HOT_VERSION,state}),model:body.model,in_niche:niche.noul,short_video:video.noul,theme_id:theme.choice==='none'?null:theme.choice as ThemeId,theme_confidence:theme.confidence,input_tokens:tokensOf(body),scored_at:(options.now??new Date()).toISOString()};
}

/* ---------------------------------------------------------------- storage and the run */

type Row={id:string;payload:string;jev:string|null;first_seen_at:string};
const parseJev=(s:string|null):HotJev|null=>{try{return s?JSON.parse(s) as HotJev:null;}catch{return null;}};
export const HOT_HEALTH_ID='hot:health';
export type HotRun={at:string;results:SourceResult[];fetched:number;stored:number;pruned:number;cap:number}&ScoreRun;

/**
 * One full pass: fetch every source, upsert, prune, then ask Jev about items without a current
 * score, the top of each source's list first, at most `cap` of them. Sources are free and always run; a missing
 * key or a Jev outage leaves items stored and unscored, to be scored on a later run.
 */
export async function refreshHotNow(db:D1Database,env:Env,options:{fetcher?:Fetcher;now?:Date;signal?:AbortSignal;cfg?:HotConfig;cap?:number}={}):Promise<HotRun>{
 const now=options.now??new Date();const cfg=options.cfg??config;
 const cap=Math.max(0,Math.min(200,options.cap??cfg.jev_cap_per_run));
 const {items,results}=await fetchSources({...options,now,cfg});
 const unique=await storeItems(db,items,now);const at=now.toISOString();
 const cutoff=new Date(now.getTime()-cfg.keep_days*86400000).toISOString();
 const pruned=(await db.prepare('DELETE FROM hot_items WHERE fetched_at<?').bind(cutoff).run()).meta?.changes??0;
 const score=await scoreFetched(db,env,at,cap,now,options);
 return {at,results,fetched:items.length,stored:unique.length,pruned,cap,...score};
}

/** Upsert keeps first_seen_at and the stored Jev answer; the score and rank move with every read. Returns the de-duplicated items. */
export async function storeItems(db:D1Database,items:HotItem[],now:Date):Promise<HotItem[]>{
 const unique=[...new Map(items.map(x=>[x.id,x])).values()];const at=now.toISOString();
 const statements=unique.map(x=>db.prepare('INSERT INTO hot_items (id,source,published_at,first_seen_at,fetched_at,velocity,payload,jev) VALUES (?,?,?,?,?,?,?,NULL) ON CONFLICT(id) DO UPDATE SET fetched_at=excluded.fetched_at,velocity=excluded.velocity,payload=excluded.payload').bind(x.id,x.source,x.published_at,at,at,velocity(x.score,x.published_at,now),JSON.stringify(x)));
 if(statements.length)await db.batch(statements);
 return unique;
}

/**
 * `remaining` excludes `given_up`: items Jev failed to answer JEV_MAX_ATTEMPTS times about the same
 * headline, which are not asked again unless the text changes. `unknown_cost_calls` counts calls with
 * no usage figure, so `cost_usd` is a lower bound when it is above 0.
 */
export type ScoreRun={scored:number;failed:number;cached:number;remaining:number;input_tokens:number;cost_usd:number;unknown_cost_calls:number;given_up:number;waiting:number;jev_error:string|null;model:string|null};
/** The share of a run's cap kept for stored stories that missed their first run, while any wait: a quarter. */
export const STORED_SHARE=0.25;
/**
 * Ask Jev about the stored items that have no current score, at most `cap`. The items fetched at `at` go first, the top
 * of each source's list leading; stories stored by an earlier run and still unscored (they dropped out of their feed
 * before their turn, or a run was capped) then take what is left, newest first, and are guaranteed STORED_SHARE of the
 * cap so a busy hour cannot leave them "waiting for Jev" until they are pruned. The cap, and so the cost of a run, is
 * unchanged. A missing key or a Jev outage leaves them unscored for a later run. An item Jev keeps failing on backs
 * off and is eventually given up (failure memory `jev:failures:hot`), so it stops taking a slot every hour.
 */
export async function scoreFetched(db:D1Database,env:Env,at:string,cap:number,now:Date,options:{fetcher?:Fetcher;signal?:AbortSignal;youtube?:boolean;timeoutMs?:number}={}):Promise<ScoreRun>{
 // The story refresh and the YouTube search can share one cron tick's timestamp, so each scores only its own rows.
 // Every stored row of this half, not only this run's: the table is pruned to a week, so this is a few hundred small rows.
 const {results:all}=await db.prepare(`SELECT id,payload,jev,first_seen_at,fetched_at FROM hot_items WHERE source${options.youtube?'=':'!='}'youtube'`).all<Row&{fetched_at:string}>();
 const parsed=all.flatMap(r=>{try{return [{item:JSON.parse(r.payload) as HotItem,jev:parseJev(r.jev),fresh:r.fetched_at===at}];}catch{return [];}});
 const rows=parsed.filter(r=>r.fresh);
 const stale=parsed.filter(r=>needsScore(r.item,r.jev));
 const book=stale.length?await readFailures(db,'hot'):{};
 const {ready,given_up,waiting}=triage(stale,book,r=>r.item.id,r=>hotHash(r.item),now);
 const run:ScoreRun={scored:0,failed:0,cached:rows.filter(r=>!needsScore(r.item,r.jev)).length,remaining:stale.length-given_up,input_tokens:0,cost_usd:0,unknown_cost_calls:0,given_up,waiting,jev_error:null,model:null};
 const key=env.TYPESAFE_API_KEY;
 if(!key){run.jev_error=stale.length?'Missing TYPESAFE_API_KEY, so new items are stored but not scored.':null;return run;}
 // Top of every list first, so a capped run covers each source's leaders before any one source's tail.
 const fresh=ready.filter(r=>r.fresh).sort((a,b)=>a.item.rank-b.item.rank||(velocity(b.item.score,b.item.published_at,now)??-1)-(velocity(a.item.score,a.item.published_at,now)??-1));
 const stored=ready.filter(r=>!r.fresh).sort((a,b)=>Date.parse(b.item.published_at)-Date.parse(a.item.published_at));
 const held=Math.min(stored.length,Math.ceil(cap*STORED_SHARE)),first=fresh.slice(0,Math.max(0,cap-held));
 const batch=[...first,...stored.slice(0,cap-first.length)];
 if(!batch.length)return run;
 const results=await pool(batch,6,r=>scoreItem(r.item,key,{fetcher:options.fetcher,now,signal:options.signal,timeoutMs:options.timeoutMs}));
 const writes:D1PreparedStatement[]=[];const tokens:(number|null)[]=[];let firstError:string|null=null;
 const outcomes=results.map((r,i)=>{const id=batch[i].item.id,hash=hotHash(batch[i].item);
  if(r.ok){tokens.push(r.value.input_tokens);run.model=r.value.model;run.scored++;writes.push(db.prepare('UPDATE hot_items SET jev=? WHERE id=?').bind(JSON.stringify(r.value),id));return {id,hash};}
  run.failed++;firstError??=errorText(r.error,key);const billed=billedTokens(r.error);if(billed!==undefined)tokens.push(billed);return {id,hash,error:r.error};});
 if(writes.length)await db.batch(writes);
 // Records older than the tab keeps items are about rows already pruned.
 const oldest=now.getTime()-(config.keep_days+1)*86400000;
 if(updateBook(book,outcomes,now,id=>Date.parse(book[id]?.last_at??'')>=oldest))await writeFailures(db,'hot',book,now);
 const newlyGivenUp=outcomes.filter(o=>o.error!==undefined&&book[o.id]?.next_at===null).length;
 Object.assign(run,costTotal(tokens));run.given_up=given_up+newlyGivenUp;run.remaining=stale.length-run.scored-run.given_up;
 if(run.failed)run.jev_error=`${run.failed} of ${batch.length} Jev calls failed: ${firstError}`;
 return run;
}

/** The hourly pass with its outcome kept in daily_jobs. Never throws: this must not fail the Apify sync, and Apify must not stop it. */
export async function refreshAndRecord(db:D1Database,env:Env,now=new Date(),options:{fetcher?:Fetcher;signal?:AbortSignal}={}):Promise<HotRun|null>{
 let run:HotRun|null=null,error:string|null=null;
 try{run=await refreshHotNow(db,env,{...options,now});}catch(e){error=e instanceof Error?e.message:'Hot now refresh failed';}
 if(run)console.log(`[hot] stored ${run.stored}, scored ${run.scored}, failed ${run.failed}, cached ${run.cached}, given up ${run.given_up}, ${costText(run)}`);
 if(error||run?.jev_error)console.error('[hot] '+(error??run?.jev_error));
 const status=error?'failed':run!.jev_error?'partial':'succeeded';
 try{await db.prepare("INSERT INTO daily_jobs (id,status,started_at,finished_at,detail) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,started_at=excluded.started_at,finished_at=excluded.finished_at,detail=excluded.detail").bind(HOT_HEALTH_ID,status,now.toISOString(),new Date().toISOString(),JSON.stringify(run??{at:now.toISOString(),error})).run();}
 catch(e){console.error('[hot] health not recorded: '+(e instanceof Error?e.message:'unknown error'));}
 return run;
}

/* ---------------------------------------------------------------- reading */

export type HotCard=HotItem&{velocity:number|null;age_hours:number;jev:HotJev|null;theme:string|null;
 /** 0 to 1: how hard this is moving against the other items from the same source right now. */
 heat:number;
 /** Geometric mean of Jev's two answers, so a great short outside the niche (or a dull story inside it) sinks; null until scored. */
 fit:number|null;
 /** Both Jev answers at or above the cut. */
 shown:boolean;
 /** current: scored under HOT_VERSION about this text. old: its only score answers an older question. none: never scored, or its text changed. */
 score_state:'current'|'old'|'none';
 /** No current score yet: listed and marked, ranked by momentum alone until Jev answers the current question. */
 waiting:boolean;rank_score:number;why:string;
 /** The other places the same story was found (mergeStories). Absent when it was found once. */
 also?:{source:HotSource;channel:string;url:string;discussion_url:string|null;publisher:string|null}[]};

const hours=(h:number)=>h<1?Math.max(1,Math.round(h*60))+'m':h<48?Math.round(h)+'h':Math.round(h/24)+'d';

/**
 * Heat puts sources on one scale. A score's velocity is ranked only against the same source, since
 * 500 points an hour on r/technology and on Hacker News mean very different things. A list with no
 * score falls back to its own order (Reddit's hot list is itself a velocity ranking) or, for news,
 * to freshness, and both are capped below the top so a measured climb outranks an inferred one.
 */
export function heatOf(item:HotItem&{velocity:number|null;age_hours:number},peers:{source:HotSource;velocity:number|null}[]):number{
 return heatFrom(item,velocitiesBySource(peers));
}
/** Each source's measured velocities, sorted once, so ranking n items is n log n instead of n x n. */
const velocitiesBySource=(peers:{source:HotSource;velocity:number|null}[])=>{
 const by=new Map<HotSource,number[]>();
 for(const p of peers)if(p.velocity!==null){const v=by.get(p.source);if(v)v.push(p.velocity);else by.set(p.source,[p.velocity]);}
 for(const v of by.values())v.sort((a,b)=>a-b);
 return by;
};
/** How many of the sorted values are below `x`. */
const countBelow=(sorted:number[],x:number)=>{let lo=0,hi=sorted.length;while(lo<hi){const mid=(lo+hi)>>1;if(sorted[mid]<x)lo=mid+1;else hi=mid;}return lo;};
function heatFrom(item:HotItem&{velocity:number|null;age_hours:number},bySource:Map<HotSource,number[]>):number{
 if(item.velocity!==null){
  const same=bySource.get(item.source)??[];
  const below=countBelow(same,item.velocity);
  return 0.2+0.8*(same.length>1?below/(same.length-1):1);
 }
 // A day-long decay, not half a day: a news item has no count, so a 12-hour decay buried the biggest headline of the morning by evening.
 if(item.source==='news')return 0.15+0.55*Math.exp(-item.age_hours/24);
 return 0.15+0.55*(item.of>1?1-(item.rank-1)/(item.of-1):1);
}

function whyOf(x:HotCard):string{
 const age=hours(x.age_hours);
 const parts:string[]=[];
 // A count the feed did not send is left out of the sentence, never printed as 0 points or 0 comments.
 const counts=(...xs:[number|null,string][])=>xs.filter(([v])=>v!==null).map(([v,w])=>`${compact(v!)} ${w}`).join(', ');
 const said=(text:string,tail:string,none:string)=>text?`${text} ${tail}`:none;
 if(x.source==='hn')parts.push(said(counts([x.score,'points'],[x.comments,'comments']),`in ${age} on Hacker News`,`On the Hacker News front page, posted ${age} ago`));
 else if(x.source==='reddit')parts.push(x.score!==null?said(counts([x.score,'upvotes'],[x.comments,'comments']),`in ${age} on ${x.channel}`,''):`#${x.rank} of ${x.of} on ${x.channel}'s hot list at the last refresh, posted ${age} ago`);
 else if(x.source==='youtube')parts.push(said(counts([x.score,'views']),`in ${age} on YouTube`,`On YouTube, posted ${age} ago`));
 else if(x.source==='github')parts.push(said(counts([x.score,'stars']),`${age} after the repo was created`,`New on GitHub, created ${age} ago`));
 else parts.push(`Fresh coverage ${age} ago${x.publisher?' from '+x.publisher:''} for "${x.channel.replace(/^News: /,'')}"`);
 if(x.velocity!==null)parts.push(`${compact(x.velocity)}/h`+(x.heat>=0.9?`, among the fastest on ${SOURCE_NAMES[x.source]} now`:''));
 return parts.join(' · ');
}

/** Halves every three days, so a repo or thread that peaked last week cannot outrank this morning's story on heat alone. */
export const freshness=(ageHours:number)=>0.5**(Math.max(0,ageHours)/72);

/**
 * Cards in the window: good fits first by heat x fit, then the stories still waiting for a current score by heat
 * alone, then the scored stories under the cut. An older-version score is never used as a current one; it only marks
 * the card as scored under the old question, because it answers different words.
 */
export function rankHot(rows:{payload:string;jev:string|null}[],now:Date,windowHours:number,fitCut=config.fit_cut):HotCard[]{
 const base=rows.map(r=>{const item=JSON.parse(r.payload) as HotItem;const j=parseJev(r.jev);const current=j&&!needsScore(item,j)?j:null;
  const score_state:HotCard['score_state']=current?'current':j&&j.v!==HOT_VERSION?'old':'none';
  return {...item,velocity:velocity(item.score,item.published_at,now),age_hours:Math.max(0,(now.getTime()-Date.parse(item.published_at))/3600000),jev:current,score_state};})
  .filter(x=>x.age_hours<=windowHours);
 const bySource=velocitiesBySource(base);
 const cards=base.map(x=>{const heat=heatFrom(x,bySource);const fit=x.jev?Math.sqrt(x.jev.in_niche*x.jev.short_video):null;
  const card:HotCard={...x,heat,fit,theme:x.jev?.theme_id?taxonomy.find(t=>t.id===x.jev!.theme_id)?.label??null:null,shown:!!x.jev&&x.jev.in_niche>=fitCut&&x.jev.short_video>=fitCut,
   waiting:!x.jev,rank_score:heat*(fit??1)*freshness(x.age_hours),why:''};
  card.why=whyOf(card);return card;});
 const tier=(c:HotCard)=>c.shown?0:c.waiting?1:2;
 return cards.sort((a,b)=>tier(a)-tier(b)||b.rank_score-a.rank_score||b.heat-a.heat);
}

const STOP=new Set('the a an and or of to in on for with from by at as is are was were be has have had its it this that after over into about amid says say said new how why what will not but you your can'.split(' '));
/** The link without its scheme, `www.`, query, fragment and trailing slash, so one article shared twice meets itself. */
export const storyUrl=(url:string)=>url.trim().toLowerCase().replace(/^https?:\/\//,'').replace(/^(www|m|old|amp)\./,'').replace(/[?#].*$/,'').replace(/\/+$/,'');
/** The headline's meaningful words: lower case, no punctuation, no filler words, nothing under three letters. */
export const storyWords=(title:string)=>new Set(title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9\s]/g,' ').split(/\s+/).filter(w=>w.length>=3&&!STOP.has(w)));
/** Two headlines are one story at this share of shared words (of the smaller set and of the union), with at least four in common. */
export const SAME_STORY_MIN_SHARED=4,SAME_STORY_OF_SMALLER=0.8,SAME_STORY_OF_UNION=0.6;
/**
 * One story listed once. Copies are found by the same link, or by headlines that are nearly the same words; the first
 * (best ranked) copy is kept and names the others in `also`. Deliberately strict: two outlets that word one event
 * differently stay two rows, because a wrong merge hides a story and a missed one only repeats it. A thread link
 * (Reddit self post, Hacker News item) is not an article link, so those merge by headline only.
 */
export function mergeStories(cards:HotCard[]):HotCard[]{
 const out:HotCard[]=[],byUrl=new Map<string,HotCard>(),words=new Map<HotCard,Set<string>>();
 // Which kept stories carry each word, so a headline is compared only with the few that share words with it (the same
 // answer as scanning every kept story in order, without the n x n set walks).
 const carriers=new Map<string,HotCard[]>(),position=new Map<HotCard,number>();
 const article=(c:HotCard)=>c.url&&c.url!==c.discussion_url&&!/news\.ycombinator\.com\/item|reddit\.com\/r\/[^/]+\/comments/.test(c.url)?storyUrl(c.url):null;
 const same=(a:Set<string>,b:Set<string>)=>{let n=0;for(const w of a)if(b.has(w))n++;return n>=SAME_STORY_MIN_SHARED&&n>=SAME_STORY_OF_SMALLER*Math.min(a.size,b.size)&&n>=SAME_STORY_OF_UNION*(a.size+b.size-n);};
 for(const c of cards){
  const url=article(c),w=storyWords(c.title);
  const sameStory=()=>{
   const shared=new Map<HotCard,number>();
   for(const x of w)for(const o of carriers.get(x)??[])shared.set(o,(shared.get(o)??0)+1);
   let best:HotCard|undefined;
   for(const [o,n] of shared)if(n>=SAME_STORY_MIN_SHARED&&same(words.get(o)!,w)&&(best===undefined||position.get(o)!<position.get(best)!))best=o;
   return best;
  };
  const first=(url?byUrl.get(url):undefined)??sameStory();
  if(first){(first.also??=[]).push({source:c.source,channel:c.channel,url:c.url,discussion_url:c.discussion_url,publisher:c.publisher});if(url&&!byUrl.has(url))byUrl.set(url,first);continue;}
  const kept={...c};position.set(kept,out.length);out.push(kept);words.set(kept,w);if(url)byUrl.set(url,kept);
  for(const x of w){const list=carriers.get(x);if(list)list.push(kept);else carriers.set(x,[kept]);}
 }
 return out;
}

export async function readHot(db:D1Database,now:Date,windowHours:number):Promise<HotCard[]>{
 const since=new Date(now.getTime()-windowHours*3600000).toISOString();
 const {results}=await db.prepare("SELECT payload,jev FROM hot_items WHERE published_at>=? AND source!='youtube'").bind(since).all<{payload:string;jev:string|null}>();
 // Ranked first, merged second: the best-ranked copy of a story is the one that stays.
 return mergeStories(rankHot(results,now,windowHours));
}

export async function readHotHealth(db:D1Database):Promise<{status:string;run:HotRun|null}|null>{
 const row=await db.prepare('SELECT status,detail FROM daily_jobs WHERE id=?').bind(HOT_HEALTH_ID).first<{status:string;detail:string|null}>();
 if(!row)return null;
 try{const d=row.detail?JSON.parse(row.detail):null;return {status:row.status,run:d&&'results' in d?d as HotRun:null};}catch{return {status:row.status,run:null};}
}

/* ---------------------------------------------------------------- blowing up */

export type Blowing={id:string;creator:string;platform:string;url:string|null;hook:string;views:number;age_hours:number;
 /** Views per hour between posting and the last read. Shown beside the multiple; it no longer sets it. */
 pace:number;
 /** That account's usual views: the shared prior median (lib/metrics.ts), the figure the Competitors page prints. Null with too few earlier posts. */
 usual:number|null;
 /** views over usual, the same multiple every other page shows for this post. Null without a usual. */
 times:number|null;usual_n:number};
/** The spoken opening, else the caption's first line. Not `hook`, which for many reels is the caption's comment ask. */
function titleOf(p:Post):string{
 const caption=captionOf(p).split('\n').find(l=>l.trim())?.trim().slice(0,200)??'';
 return openingLine(p)??(caption||p.hook||'No caption collected');
}
/**
 * Competitor posts from the last `windowHours` already at or above that account's usual views (or with too little
 * history to say), ranked by how far above. The multiple is the shared one (priorBaselines in lib/metrics.ts: views over
 * the median of the account's 12 earlier measured, unpaid posts), so a post reads the same here as on Competitors, Ideas
 * and its drawer. Earlier versions compared views per hour against the pace of older posts read up to four days
 * after posting, which made every hours-old post read several times too high (far higher here than on Competitors).
 * Free: stored posts only.
 */
export function blowingUp(posts:Post[],now:Date,windowHours=48):Blowing[]{
 const ageAt=(p:Post)=>((p.observed_at?Date.parse(p.observed_at):now.getTime())-Date.parse(p.published_at))/3600000;
 const base=priorBaselines(posts,baselineInput);
 const usualOf=new Map(posts.map((p,i)=>[p,base[i]]));
 const measured=posts.filter(p=>!p.own&&!p.example&&!p.sponsored&&typeof p.views==='number'&&p.views>=0&&Number.isFinite(Date.parse(p.published_at)));
 const paceOf=(p:Post)=>p.views!/Math.max(1,ageAt(p));
 const out:Blowing[]=[];
 for(const p of measured){
  const since=(now.getTime()-Date.parse(p.published_at))/3600000;
  if(since<0||since>windowHours)continue;
  const b=usualOf.get(p)!,usual=b.median;
  out.push({id:p.id,creator:p.creator,platform:p.platform,url:p.url,hook:titleOf(p),views:p.views!,age_hours:Math.max(0,ageAt(p)),pace:paceOf(p),usual,times:ratio(p.views,usual),usual_n:b.priors.length});
 }
 // Under the creator's usual is not blowing up.
 const ranked=out.filter(b=>b.times===null||b.times>=1).sort((a,b)=>Number(b.times!==null)-Number(a.times!==null)||(b.times??0)-(a.times??0)||b.pace-a.pace);
 // One video posted to several platforms is listed once, at its fastest copy. The copies are found by the rule the
 // Competitors and Ideas pages use (lib/cross-posts.ts), per creator: the TikTok and Instagram copies of one reel rarely
 // carry the exact same text (a straight quote on one, a curly quote on the other), so comparing the line as a string
 // listed one example_creator_one reel twice.
 const byId=new Map(measured.map(p=>[p.id,p])),video=new Map<string,number>();
 for(const creator of new Set(ranked.map(b=>b.creator)))groupCrossPosts(ranked.filter(b=>b.creator===creator).map(b=>{const p=byId.get(b.id)!;return {id:b.id,platform:b.platform,publishedAt:p.published_at,hook:b.hook,caption:captionOf(p)||null,views:b.views};})).forEach(g=>{const key=video.size;for(const v of g.posts)video.set(v.id,key);});
 const seen=new Set<number>();
 return ranked.filter(b=>{const k=video.get(b.id)!;if(seen.has(k))return false;seen.add(k);return true;});
}

/* ---------------------------------------------------------------- viral videos */

export type ViralKind='own'|'competitor'|'discovered'|'youtube';
export type ViralVideo={id:string;kind:ViralKind;platform:string;creator:string;title:string;url:string|null;views:number;published_at:string;
 /** Hours since posting, now. */
 age_hours:number;
 /** Views per hour between posting and the read that counted them. */
 per_hour:number;
 /** Jev's fit for YouTube results (geometric mean of its two answers); null for posts, which carry their own labels elsewhere. */
 fit:number|null;theme:string|null;
 /** The stored picture link, or null. The page never loads it: it asks /api/thumb by `id`, and a YouTube video needs none (its picture follows from the id). */
 thumbnail:string|null};
export type DiscoveredRow={id:string;platform:string;handle:string;url:string;published_at:string;observed_at:string;views:number|null;caption:string|null;sponsored:number;
 /** The cover link inside the stored payload (TikTok's, or Instagram's `displayUrl`); absent on a row read without it. */
 thumb?:string|null};

/**
 * The stored videos the viral list is built from, besides competitor posts: unpaid discovered posts over the view floor and the
 * YouTube search items. The Decode finder's keyword sweep rows are left out: they arrive unscreened (skits, other niches) and belong
 * to Decode's shortlist. `missingTable` answers for a database without the discovery migration, so the tab still loads without them.
 */
export async function readViralRows(db:D1Database,since:string,missingTable:(e:unknown)=>{results:DiscoveredRow[]}){
 const [discovered,youtube]=await Promise.all([
  db.prepare("SELECT id,platform,handle,url,published_at,observed_at,views,caption,sponsored,COALESCE(NULLIF(json_extract(payload,'$.videoMeta.coverUrl'),''),NULLIF(json_extract(payload,'$.video.cover'),''),NULLIF(json_extract(payload,'$.displayUrl'),'')) AS thumb FROM discovered_posts WHERE views>=? AND published_at>=? AND search_kind<>'finder'").bind(config.viral_min_views,since).all<DiscoveredRow>().catch(missingTable),
  db.prepare("SELECT payload,jev,fetched_at FROM hot_items WHERE source='youtube' AND published_at>=?").bind(since).all<{payload:string;jev:string|null;fetched_at:string}>()
 ]);
 return {discovered:discovered.results,youtube:youtube.results};
}

/**
 * Fills in the stored picture link of the viral videos that are stored posts. The hot read keeps only each post's caption (it is
 * read for its title), so the link is looked up here for the few videos that are shown, in one statement. The page never loads
 * the link: it only needs to know a picture exists, and asks /api/thumb by id. A failed read leaves them without one.
 */
export async function viralThumbnails(db:D1Database,viral:ViralVideo[]):Promise<ViralVideo[]>{
 const ids=viral.filter(v=>(v.kind==='own'||v.kind==='competitor')&&v.platform!=='YouTube').map(v=>v.id);
 if(!ids.length)return viral;
 const rows=await db.prepare(`SELECT id,${POST_THUMB_SQL} AS u FROM posts WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)).all<{id:string;u:unknown}>().catch(()=>({results:[] as {id:string;u:unknown}[]}));
 const byId=new Map(rows.results.filter(r=>typeof r.u==='string'&&r.u).map(r=>[r.id,r.u as string]));
 return viral.map(v=>byId.has(v.id)?{...v,thumbnail:byId.get(v.id)!}:v);
}

/**
 * Every video at or above `minViews` published inside `windowHours`, from three places: stored
 * posts (own and watchlist), discovered posts, and YouTube search results. Sorted by views per hour,
 * because a Short at 400k in six hours is the story, not one at 900k after a week. Sponsored posts
 * are left out: a paid view count says nothing about the niche.
 */
export function viralVideos(input:{posts:Post[];discovered:DiscoveredRow[];youtube:{payload:string;jev:string|null;fetched_at:string}[]},now:Date,windowHours=168,minViews=config.viral_min_views):ViralVideo[]{
 const out:ViralVideo[]=[];const t=now.getTime();
 const add=(v:Omit<ViralVideo,'age_hours'|'per_hour'>,readAt:string|null)=>{
  const published=Date.parse(v.published_at);if(!Number.isFinite(published)||v.views<minViews)return;
  const age=(t-published)/3600000;if(age<0||age>windowHours)return;
  const read=readAt&&Number.isFinite(Date.parse(readAt))?Date.parse(readAt):t;
  out.push({...v,age_hours:age,per_hour:v.views/Math.max(1,(read-published)/3600000)});
 };
 for(const p of input.posts)if(!p.example&&!p.sponsored&&typeof p.views==='number')add({id:p.id,kind:p.own?'own':'competitor',platform:p.platform,creator:p.creator,title:titleOf(p),url:p.url,views:p.views,published_at:p.published_at,fit:null,theme:null,thumbnail:null},p.observed_at??null);
 for(const d of input.discovered)if(!d.sponsored&&typeof d.views==='number')add({id:'discovered:'+d.id,kind:'discovered',platform:d.platform,creator:d.handle,title:d.caption?.split('\n').find(l=>l.trim())?.trim().slice(0,200)||'No caption collected',url:d.url,views:d.views,published_at:d.published_at,fit:null,theme:null,thumbnail:d.thumb??null},d.observed_at);
 for(const r of input.youtube){
  const x=JSON.parse(r.payload) as HotItem;const j=parseJev(r.jev);const current=j&&!needsScore(x,j)?j:null;
  if(x.score===null)continue;
  add({id:x.id,kind:'youtube',platform:'YouTube',creator:x.publisher??'YouTube',title:x.title,url:x.url,views:x.score,published_at:x.published_at,fit:current?Math.sqrt(current.in_niche*current.short_video):null,theme:current?.theme_id?taxonomy.find(t=>t.id===current.theme_id)?.label??null:null,thumbnail:null},r.fetched_at);
 }
 const seen=new Set<string>();
 return out.filter(v=>{const k=v.url??v.id;if(seen.has(k))return false;seen.add(k);return true;}).sort((a,b)=>b.per_hour-a.per_hour);
}
