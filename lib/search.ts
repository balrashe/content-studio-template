import {accounts,type Platform} from './model.ts';
import {groupMeta,readMeta} from './posts-read.ts';
import {ratio} from './metrics.ts';
import {instagramPk} from './oneup.ts';

/*
 * The workspace search: posts (hook, caption, spoken transcript, theme, tags, format and Jev's formula) and creators
 * (name and handle), free and read-only.
 *
 * It runs here rather than in the browser because the transcript is the text worth searching and the browser will stop
 * receiving transcripts. Measured with node:sqlite on a copy of the real table (1,647 posts, 12 MB of payload): a whole search
 * takes 9 to 26 ms; the same table copied ten times takes 54 to 145 ms, almost all of it the scan of every payload.
 * `payload LIKE` is a plain byte scan, so it runs first and the JSON fields are only parsed for rows that contain every
 * term somewhere; the precise test then drops rows whose only match was in the raw source record (other people's comments,
 * URLs). An FTS5 index would make the 10x case about a millisecond and is the next step if the table grows; it needs a
 * migration and a trigger on every payload write, which this lane does not own.
 */

export const MIN_QUERY=2,MAX_QUERY=80,MAX_TERMS=4,GROUP_LIMIT=8,CREATOR_LIMIT=6;
/** Where a post matched, best first. The order is the ranking: a creator or hook match beats a word deep in a transcript. */
export const FIELDS=['creator','hook','label','caption','transcript'] as const;
export type Field=typeof FIELDS[number];
export type Snippet={before:string;match:string;after:string};
export type PostHit={id:string;creator:string;platform:Platform;own:boolean;publishedAt:string;views:number|null;
 /** Views against the account's own usual (median of its 12 prior measured, unpaid posts); null when unknown or paid. */
 multiple:number|null;hook:string|null;
 /** True when `hook` is the caption's first line, not a spoken opening, so the result can tag it as the rest of the app does. */
 hookIsCaption:boolean;field:Field;snippet:Snippet};
export type CreatorHit={creator:string;own:boolean;ideaOnly:boolean;handles:{handle:string;platform:Platform}[];platforms:Platform[];posts:number};
export type SearchResult={query:string;terms:string[];creators:CreatorHit[];own:PostHit[];competitors:PostHit[];more:{own:boolean;competitors:boolean}};

/** Lower-cased words, at most four, each kept whole. Null when there is nothing worth sending to the database. */
export function searchTerms(q:string|null|undefined):string[]|null{
 const text=String(q??'').toLowerCase().replace(/\s+/g,' ').trim().slice(0,MAX_QUERY);
 if(text.length<MIN_QUERY)return null;
 const terms=[...new Set(text.split(' ').filter(Boolean))].slice(0,MAX_TERMS);
 return terms.length?terms:null;
}
/** A LIKE pattern that matches the term literally: %, _ and the escape character itself are escaped. */
export const likePattern=(term:string)=>'%'+term.replace(/[\\%_]/g,c=>'\\'+c)+'%';
/**
 * D1 refuses a LIKE pattern over 50 bytes ("LIKE or GLOB pattern too complex"), which made every word of 49 or more
 * characters, a pasted TikTok link among them, a 500. Such a term is matched with instr() instead, which has no limit;
 * it cannot fold case, so it reads the lower-cased payload, which costs more and is fine for a rare long word.
 */
export const LIKE_MAX_BYTES=50;
export const fitsLike=(term:string)=>new TextEncoder().encode(likePattern(term)).length<=LIKE_MAX_BYTES;
/**
 * JSON.stringify escapes a quote, a backslash and control characters, so a term holding one cannot be found by scanning
 * the stored payload text; such a term skips the cheap prefilter and is only tested on the parsed fields.
 */
const scannable=(term:string)=>!/["\\\u0000-\u001f]/.test(term);

/** The words around the first hit of the first term that appears, so the result can show why it matched. */
export function snippetOf(text:string,terms:string[],width=90):Snippet{
 const flat=text.replace(/\s+/g,' ').trim(),low=flat.toLowerCase();
 let at=-1,len=0;
 for(const t of terms){const i=low.indexOf(t);if(i>=0&&(at<0||i<at)){at=i;len=t.length;}}
 if(at<0)return {before:'',match:'',after:flat.slice(0,width*2)+(flat.length>width*2?'…':'')};
 const start=Math.max(0,at-width),end=Math.min(flat.length,at+len+width);
 // Cut on a space so a word is never shown in half; a single long word is cut where it falls.
 const space=flat.indexOf(' ',start),from=start===0?0:space>=0&&space<at?space+1:start;
 const back=flat.lastIndexOf(' ',end),to=end===flat.length?end:back>at+len?back:end;
 return {before:(from>0?'…':'')+flat.slice(from,at),match:flat.slice(at,at+len),after:flat.slice(at+len,to)+(to<flat.length?'…':'')};
}

const CAPTION="coalesce("+['caption','text','description','title'].map(k=>`CASE WHEN json_type(payload,'$.raw.${k}')='text' THEN json_extract(payload,'$.raw.${k}') END`).join(',')+",'')";
/** Each field's text as SQL, lower-cased once. Labels join the theme, the tags, the format and Jev's creative formula. */
const FIELD_SQL:Record<Field,string>={
 creator:"lower(coalesce(json_extract(payload,'$.creator'),''))",
 hook:"lower(coalesce(json_extract(payload,'$.hook'),''))",
 label:"lower(coalesce(json_extract(payload,'$.theme'),'')||' '||coalesce(json_extract(payload,'$.theme_tags'),'')||' '||coalesce(json_extract(payload,'$.format_class'),'')||' '||replace(coalesce(json_extract(payload,'$.jev.creative'),''),'_',' '))",
 caption:`lower(${CAPTION})`,
 transcript:"lower(coalesce(json_extract(payload,'$.transcript'),''))"
};
/** The display text of a field, unlowered, read only for the rows that are returned. */
const SHOW_SQL:Record<Field,string>={
 creator:"json_extract(payload,'$.creator')",hook:"json_extract(payload,'$.hook')",
 label:"trim(coalesce(json_extract(payload,'$.theme'),'')||' · '||coalesce((SELECT group_concat(value,', ') FROM json_each(payload,'$.theme_tags')),'')||' · '||coalesce(json_extract(payload,'$.format_class'),'')||' · '||replace(coalesce(json_extract(payload,'$.jev.creative'),''),'_',' '),' ·')",
 caption:CAPTION,transcript:"json_extract(payload,'$.transcript')"
};

/**
 * One statement for both post groups. Every term must appear in some field (AND across terms, any field each). The best
 * field is the first one, in FIELDS order, that holds the first term; within a field, newest first. A window function
 * keeps GROUP_LIMIT+1 rows per side, so one side cannot starve the other and the extra row says there is more.
 */
export function postSearchSql(terms:string[],limit=GROUP_LIMIT):{sql:string;binds:(string|number)[]}{
 // Positional binds, so they are listed in the order their ? appears in the text: prefilter, rank, precise, limit.
 const scan=terms.filter(scannable),all=`(${FIELDS.map(f=>'f_'+f).join("||' '||")})`;
 // The fields are already lower-cased, so the precise test is a plain instr() and has no pattern limit.
 const prefilter=scan.map(t=>fitsLike(t)?"payload LIKE ? ESCAPE '\\'":'instr(lower(payload),?)>0'),precise=terms.map(()=>`instr(${all},?)>0`);
 const rank=`CASE ${FIELDS.map((f,i)=>`WHEN instr(f_${f},?)>0 THEN ${i}`).join(' ')} ELSE ${FIELDS.length} END`;
 const binds:(string|number)[]=[...scan.map(t=>fitsLike(t)?likePattern(t):t),...FIELDS.map(()=>terms[0]),...terms,limit+1];
 // MATERIALIZED: each field is pulled out of the payload once per candidate row. Without it SQLite inlines the expressions
 // and re-parses the JSON for the match test and again for every branch of the rank (measured for a common word at 10x: 262 ms to 145 ms).
 const sql=`WITH fields AS MATERIALIZED (SELECT rowid AS rid,published_at,coalesce(json_extract(payload,'$.own'),0) AS own,${FIELDS.map(f=>FIELD_SQL[f]+' AS f_'+f).join(',')} FROM posts WHERE ${[...prefilter,"coalesce(json_extract(payload,'$.example'),0)=0"].join(' AND ')}),
 hits AS (SELECT rid,own,published_at,${rank} AS field FROM fields WHERE ${precise.join(' AND ')}),
 ranked AS (SELECT *,row_number() OVER (PARTITION BY own ORDER BY field,published_at DESC,rid) AS n FROM hits)
 SELECT p.id,r.field,json_extract(p.payload,'$.account_id','$.platform','$.creator','$.own','$.published_at','$.views','$.sponsored','$.hook','$.hook_source') AS v,
 CASE r.field ${FIELDS.map((f,i)=>`WHEN ${i} THEN ${SHOW_SQL[f].replaceAll('payload','p.payload')}`).join(' ')} ELSE ${SHOW_SQL.hook.replaceAll('payload','p.payload')} END AS shown
 FROM ranked r JOIN posts p ON p.rowid=r.rid WHERE r.n<=? ORDER BY r.field,r.published_at DESC,r.rid`;
 return {sql,binds};
}

type Row={id:string;field:number;v:string;shown:string|null};
type Parsed={id:string;account:string;platform:Platform;creator:string;own:boolean;publishedAt:string;views:number|null;sponsored:boolean;hook:string|null;hookIsCaption:boolean;field:Field;shown:string};
export function parseRow(r:Row):Parsed{
 const [account,platform,creator,own,publishedAt,views,sponsored,hook,hookSource]=JSON.parse(r.v) as [string,Platform,string,unknown,string,number|null,unknown,string|null,string|null];
 return {id:r.id,account,platform,creator,own:!!own,publishedAt,views:typeof views==='number'?views:null,sponsored:!!sponsored,hook:hook??null,hookIsCaption:hookSource==='caption',field:FIELDS[r.field]??'hook',shown:r.shown??''};
}

/** Split into the two groups, each capped, with whether more matched than are shown. */
export function groupPosts(rows:Parsed[],multiples:Map<string,number|null>,terms:string[],limit=GROUP_LIMIT){
 const hit=(p:Parsed):PostHit=>({id:p.id,creator:p.creator,platform:p.platform,own:p.own,publishedAt:p.publishedAt,views:p.views,multiple:multiples.get(p.id)??null,hook:p.hook,hookIsCaption:p.hookIsCaption,field:p.field,snippet:snippetOf(p.shown,terms)});
 const own=rows.filter(p=>p.own),theirs=rows.filter(p=>!p.own);
 return {own:own.slice(0,limit).map(hit),competitors:theirs.slice(0,limit).map(hit),more:{own:own.length>limit,competitors:theirs.length>limit}};
}

/** The display name an account belongs to: the watchlist's own name when known, otherwise its id without the platform. */
const PLATFORM_SUFFIX=/-(Instagram|TikTok|YouTube|Facebook)$/;
export const creatorOfAccount=(id:string)=>accounts.find(a=>a.id===id)?.creator??id.replace(PLATFORM_SUFFIX,'');
type SourceRow={id:string;handle:string;platform:Platform;source_role:string};
/**
 * Creators whose name or any handle contains every term, grouped across platforms. Accounts come from the sources table, the
 * built-in watchlist and any account that has posts, so a creator whose source was removed can still be found.
 */
export function matchCreators(sources:SourceRow[],counts:{account_id:string;n:number}[],terms:string[],limit=CREATOR_LIMIT):CreatorHit[]{
 const byAccount=new Map<string,{handle:string;platform:Platform;role:string}>();
 for(const a of accounts)byAccount.set(a.id,{handle:a.handle,platform:a.platform,role:a.own?'own':a.ideaOnly?'idea_only':'competitor'});
 for(const s of sources)byAccount.set(s.id,{handle:s.handle,platform:s.platform,role:s.source_role});
 for(const c of counts)if(!byAccount.has(c.account_id)){const m=c.account_id.match(PLATFORM_SUFFIX);if(m)byAccount.set(c.account_id,{handle:c.account_id.replace(PLATFORM_SUFFIX,''),platform:m[1] as Platform,role:'competitor'});}
 const posts=new Map(counts.map(c=>[c.account_id,Number(c.n)]));
 const groups=new Map<string,CreatorHit>();
 for(const [id,a] of byAccount){
  const creator=creatorOfAccount(id),key=creator.toLowerCase();
  const g=groups.get(key)??{creator,own:false,ideaOnly:false,handles:[],platforms:[],posts:0};
  g.own||=a.role==='own';g.ideaOnly||=a.role==='idea_only';
  if(!g.handles.some(h=>h.handle===a.handle&&h.platform===a.platform))g.handles.push({handle:a.handle,platform:a.platform});
  if(!g.platforms.includes(a.platform))g.platforms.push(a.platform);
  g.posts+=posts.get(id)??0;groups.set(key,g);
 }
 const text=(g:CreatorHit)=>[g.creator,...g.handles.map(h=>h.handle)].join(' ').toLowerCase();
 const names=(g:CreatorHit)=>[g.creator,...g.handles.map(h=>h.handle)].map(n=>n.toLowerCase()),typed=terms.join(' ');
 const score=(g:CreatorHit)=>names(g).includes(typed)?2:names(g).some(n=>n.startsWith(terms[0]))?1:0;
 // The exact name first, then names that start with what was typed, then names that only contain it; more posts first within each.
 return [...groups.values()].filter(g=>terms.every(t=>text(g).includes(t))).sort((a,b)=>score(b)-score(a)||b.posts-a.posts||a.creator.localeCompare(b.creator)).slice(0,limit);
}

/**
 * A pasted post link: the stored url it may equal (query, fragment and trailing slash ignored, with or without www) and the
 * post id its platform id gives. The id covers the forms a url cannot: an Instagram /reel/ link to a post stored as /p/, a
 * youtu.be or watch?v= link to a stored /shorts/ url. Null when the text is not a link.
 */
export function linkKeys(q:string|null|undefined):{ids:string[];urls:string[]}|null{
 const text=String(q??'').trim();
 if(!/^https?:\/\/\S+$/i.test(text))return null;
 let u:URL;try{u=new URL(text);}catch{return null;}
 const host=u.hostname.toLowerCase().replace(/^(www|m|web)\./,''),path=u.pathname.replace(/\/+$/,'');
 const ids:string[]=[];
 if(host==='instagram.com'){const pk=instagramPk(u.href);if(pk)ids.push('instagram:'+pk);}
 const tiktok=host.endsWith('tiktok.com')?/\/video\/(\d+)/.exec(path):null;if(tiktok)ids.push('tiktok:'+tiktok[1]);
 const youtube=host==='youtu.be'?path.slice(1):host==='youtube.com'?/^\/shorts\/([\w-]+)/.exec(path)?.[1]??u.searchParams.get('v'):null;if(youtube)ids.push('youtube:'+youtube);
 return {ids,urls:[`https://${host}${path}`,`https://www.${host}${path}`]};
}
const LINK_SQL=`SELECT p.id,${FIELDS.indexOf('hook')} AS field,json_extract(p.payload,'$.account_id','$.platform','$.creator','$.own','$.published_at','$.views','$.sponsored','$.hook') AS v,json_extract(p.payload,'$.hook') AS shown
 FROM posts p WHERE (p.id IN (SELECT value FROM json_each(?)) OR rtrim(p.url,'/') IN (SELECT value FROM json_each(?))) AND coalesce(json_extract(p.payload,'$.example'),0)=0 ORDER BY p.published_at DESC LIMIT ?`;

/**
 * The whole search: two statements and, for the accounts in the result, the index rows their usual is built from. A pasted
 * post link is looked up first and, when it names a stored post, answers alone; a link that names nothing is searched as text.
 */
export async function search(db:D1Database,q:string|null):Promise<SearchResult>{
 const terms=searchTerms(q);
 const empty={query:String(q??'').trim(),terms:terms??[],creators:[],own:[],competitors:[],more:{own:false,competitors:false}};
 if(!terms)return empty;
 const link=linkKeys(q);
 const linked=link?(await db.prepare(LINK_SQL).bind(JSON.stringify(link.ids),JSON.stringify(link.urls),GROUP_LIMIT+1).all<Row>()).results:[];
 let rows:Parsed[],creators:CreatorHit[]=[];
 if(linked.length)rows=linked.map(parseRow);
 else{
  const {sql,binds}=postSearchSql(terms);
  const [found,sources,counts]=await db.batch([
   db.prepare(sql).bind(...binds),
   db.prepare('SELECT id,handle,platform,source_role FROM sources'),
   db.prepare('SELECT account_id,count(*) AS n FROM posts GROUP BY account_id')
  ]) as [D1Result<Row>,D1Result<SourceRow>,D1Result<{account_id:string;n:number}>];
  rows=found.results.map(parseRow);creators=matchCreators(sources.results,counts.results,terms);
 }
 // The usual for a shown post depends only on its own account, so only those accounts' index rows are read.
 const shown=[...new Set(rows.map(r=>r.account))],multiples=new Map<string,number|null>();
 if(shown.length){
  const meta=await readMeta(db,{accounts:shown}),groups=groupMeta(meta);
  for(const m of meta)if(rows.some(r=>r.id===m.id))multiples.set(m.id,m.sponsored?null:ratio(m.views,groups.get(m)?.median??null));
 }
 return {...empty,creators,...groupPosts(rows,multiples,terms)};
}
