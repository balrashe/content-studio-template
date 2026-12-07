import {compute,isCapped,sponsoredHold,withReason,withoutReason,type Post} from './model';
import {heuristics} from './heuristics';
import {beatsFromSegments} from './beats';
import {NO_THEME_REASON,themeFromPost} from './themes';
import {SPONSOR_RAW_KEYS,SPONSOR_VERSION,sponsorSignal} from './sponsored';
import {applyJev} from './jev';
import {rosterFor,seedSources} from './sources';
import {bulk} from './bulk';
import {planPosts,readMeta,readPayloads,readRows} from './posts-read';
import {zoneDay} from './window';
import type {importInput} from './validation';
import type {z} from 'zod';

export type ImportPayload=z.infer<typeof importInput>;
/** A row or run left out of the merge, and why. Reported, never silent. */
export type IngestRejection={id:string|null;account_id:string;reason:string};
export type IngestResult={imported:number;skipped:number;runs:number;capped:boolean;
 /** Rows that repeat the stored snapshot exactly. Only counted when the caller asks for the skip. */
 unchanged:number;
 rejected:IngestRejection[];
 /** Rows a concurrent review or newer write won (the compare-and-swap missed); a later sync retries them. */
 conflicted:string[]};
export type IngestOptions={
 /**
  * Leave a row alone when it repeats the stored snapshot exactly: same observed_at, same raw source
  * record, same metrics, no human claim. The Apify sync asks for this because its rows are a pure
  * function of the raw record. A forced sync does not, so a changed normalizer or taxonomy still
  * reaches every stored post.
  */
 skipUnchanged?:boolean};

/**
 * What a snapshot row keeps of the raw source record. It used to keep all of it on every read (about 56 MB locally),
 * while the only reader, /api/data, takes `$.metric_source`; the full latest record already lives on the post payload.
 * The column is NOT NULL, so a record without a source stores `{}`, which that reader reads as null exactly as it read a
 * full record without the key. Rows written before this keep their full copy.
 */
export const snapshotRaw=(raw:unknown):string=>{
 const source=raw&&typeof raw==='object'&&!Array.isArray(raw)?(raw as Record<string,unknown>).metric_source:undefined;
 return JSON.stringify(source===undefined?{}:{metric_source:source});
};

type SnapshotRow={post_id:string;observed_at:string;views:number|null;likes:number|null;comments:number|null;saves:number|null;source:string|null};
/** Whether a read adds a point to the post's snapshot history (see the write in ingest()). No earlier row always does. */
export function addsPoint(last:SnapshotRow|undefined,next:Post):boolean{
 if(!last)return true;
 const source=next.raw&&typeof next.raw==='object'&&!Array.isArray(next.raw)?(next.raw as Record<string,unknown>).metric_source??null:null;
 return last.views!==next.views||last.likes!==next.likes||last.comments!==next.comments||last.saves!==next.saves
  ||(last.source??null)!==source||zoneDay(last.observed_at)!==zoneDay(next.observed_at);
}

const sameSnapshot=(previous:Post,next:Post)=>previous.observed_at===next.observed_at&&previous.views===next.views&&previous.likes===next.likes&&previous.comments===next.comments&&previous.saves===next.saves
 &&previous.url===next.url&&previous.published_at===next.published_at&&JSON.stringify(previous.raw??{})===JSON.stringify(next.raw??{});

/**
 * The one path that writes posts. Both POST /api/import and the server-side Apify sync
 * call this, so a browser import, a CLI push and an automatic sync all merge identically.
 *
 * A row that fails its identity checks is left out with its reason instead of thrown: one
 * creator's bad row used to abort the whole batch, every other account's posts included.
 */
export async function ingest(db:D1Database,payload:ImportPayload,options:IngestOptions={}):Promise<IngestResult>{
 // The reviewed roster in lib/model.ts plus the competitors added through the dashboard. Both are
 // resolved the same way here, so a post collected for an account added an hour ago merges exactly
 // like one for an account that has been in the file for months.
 const roster=await rosterFor(db);
 const rejected:IngestRejection[]=[];
 const incoming:Post[]=payload.posts.flatMap((p):Post[]=>{try{
  const a=roster.find(a=>a.id===p.account_id);if(!a)throw new Error('Unknown account: '+p.account_id);
  const host=new URL(p.url).hostname;const allowed=a.platform==='Instagram'?['instagram.com','www.instagram.com']:a.platform==='TikTok'?['www.tiktok.com','tiktok.com']:a.platform==='Facebook'?['facebook.com','www.facebook.com','web.facebook.com','m.facebook.com']:['youtube.com','www.youtube.com','youtu.be'];
  if(!allowed.includes(host)||new URL(p.url).protocol!=='https:')throw new Error('Source URL does not match account platform');
  if(Date.parse(p.published_at)>Date.now()||Date.parse(p.observed_at)>Date.now()+60000)throw new Error('Future timestamps are not accepted');
  if(!p.missing_reason&&[p.views,p.hook,p.likes,p.comments,p.saves].some(x=>x===null))throw new Error('Missing fields require missing_reason');
  // Bought reach is decided by the source record, not by anything editorial, so it is read once
  // here and carried into compute(), where it withholds the outlier verdict.
  const sponsor=sponsorSignal(p.raw);
  // Transcripts are never part of an import: /api/transcribe writes them, and the merge below carries them forward.
  return [{...p,raw:p.raw??{},platform:a.platform,creator:a.creator,own:a.own,example:false,beats_source:null,sponsored:sponsor.sponsored,sponsored_reason:sponsor.reason,transcript:null,transcript_source:null,transcript_segments:[],baseline:null,baseline_n:0,views_vs_floor:null,is_outlier:null}];
 }catch(e){rejected.push({id:p.id??null,account_id:p.account_id,reason:e instanceof Error?e.message:'row rejected'});return [];}});
 // A run for an account nobody knows is one misconfigured source, not a reason to drop everyone's.
 const runs=payload.runs.filter(r=>{if(roster.some(a=>a.id===r.account_id))return true;rejected.push({id:null,account_id:r.account_id,reason:'Unknown run account'});return false;});

 // Only the stored rows this batch touches are read, by id. The whole library used to be read and parsed here on every sync
 // (many MB on a large library), the same shape that tripped Cloudflare error 1102 (ARCHITECTURE.md section 8).
 const old=incoming.length?await readPayloads(db,incoming.map(p=>p.id)):[];
 const merged=new Map<string,Post>(old.map(r=>{const p=JSON.parse(r.payload) as Post;return [p.id,p];}));
 // A retried or overlapping run can arrive with a snapshot the database has already superseded. That is normal
 // overlap, not a failure: skip the row, count it, and let the rest of the batch through.
 const skipped=new Set<string>();const unchanged=new Set<string>();
 for(const raw of incoming){
  const previous=merged.get(raw.id);
  if(previous&&previous.account_id!==raw.account_id){rejected.push({id:raw.id,account_id:raw.account_id,reason:'Post ID belongs to a different account'});skipped.add(raw.id);continue;}
  if(previous&&Date.parse(previous.observed_at)>Date.parse(raw.observed_at)){skipped.add(raw.id);continue;}
  // Equal observation, equal record: the merge below would only rewrite what is already stored.
  if(options.skipUnchanged&&previous&&raw.human_reviewed!==true&&sameSnapshot(previous,raw)){skipped.add(raw.id);unchanged.add(raw.id);continue;}
  // Editorial fields: a human review wins permanently. Otherwise fill the gaps from caption
  // heuristics, then fall back to whatever the previous snapshot already held.
  const reviewed=raw.human_reviewed===true||previous?.human_reviewed===true;const claimed=raw.human_reviewed===true;const guess=heuristics(raw.raw);
  // A hook taken verbatim from the spoken transcript outranks the caption heuristic and
  // survives every later sync: the caption is what the creator wrote about the video, the
  // first cue is what they actually said.
  const spoken=previous?.hook_source==='transcript'&&previous.hook?{hook:previous.hook,hook_source:'transcript' as const}:null;
  const editorial=reviewed?{
   hook:(claimed?raw.hook:null)??previous?.hook??null,
   hook_source:((claimed?raw.hook_source:null)??previous?.hook_source??'manual') as Post['hook_source'],
   cta_type:(claimed?raw.cta_type:null)??previous?.cta_type??null,
   cta_keyword:(claimed?raw.cta_keyword:null)??previous?.cta_keyword??null,
   format_class:(claimed&&raw.format_class!=='missing'?raw.format_class:null)??previous?.format_class??raw.format_class,
   theme_tags:(claimed&&raw.theme_tags.length?raw.theme_tags:null)??previous?.theme_tags??[]
  }:{
   hook:raw.hook??spoken?.hook??guess.hook??previous?.hook??null,
   hook_source:(raw.hook?raw.hook_source??'manual':spoken?spoken.hook_source:guess.hook_source??previous?.hook_source??null) as Post['hook_source'],
   cta_type:raw.cta_type??guess.cta_type??previous?.cta_type??null,
   cta_keyword:raw.cta_keyword??guess.cta_keyword??previous?.cta_keyword??null,
   format_class:raw.format_class!=='missing'?raw.format_class:guess.format_class!=='missing'?guess.format_class:previous?.format_class??'missing',
   theme_tags:raw.theme_tags.length?raw.theme_tags:guess.theme_tags.length?guess.theme_tags:previous?.theme_tags??[]
  };
  // The script itself is never re-derived here, so a resync cannot drop a transcript we paid for.
  const segments=previous?.transcript_segments??[];const transcript=previous?.transcript??null;
  // A Jev label is paid for once and keyed to the text it read, so a resync carries it forward.
  // A video's length does not change, so a read that does not report it (OneUp gives none for Instagram or YouTube) keeps
  // the stored one rather than overwriting a known value with null.
  const p:Post={...raw,...editorial,duration:raw.duration??previous?.duration??null,jev:previous?.jev??null,review_version:previous?.review_version??0,human_reviewed:reviewed,beats_source:previous?.beats_source??null,transcript,transcript_source:previous?.transcript_source??null,transcript_segments:segments};
  // Fields that only ever come from a human or a source review, never from a heuristic.
  if(previous){for(const key of ['on_screen','why'] as const){if((previous.human_reviewed&&!claimed)||p[key]===null)p[key]=previous[key];}}
  // Theme comes from the curated taxonomy, never from the hashtags themselves. A reviewed post
  // keeps what the human settled on; every other post is re-derived, so widening the taxonomy
  // takes effect on the next sync instead of needing its own migration.
  const humanTheme=previous?.human_reviewed&&!claimed;
  p.theme=humanTheme?previous?.theme??null:themeFromPost(raw.raw,{tags:p.theme_tags,transcript}).label;
  // Reversible, so a post that later earns a theme stops carrying the stale explanation.
  p.missing_reason=p.theme?withoutReason(p.missing_reason,NO_THEME_REASON):withReason(p.missing_reason,NO_THEME_REASON);
  // A confident Jev label outranks the keyword rules for format and theme; applyJev leaves
  // reviewed posts, carousels and low-confidence answers exactly as the rules set them.
  Object.assign(p,applyJev(p));
  // Beats quoted from a transcript are derived, not reviewed. A human list, an imported list or
  // an earlier manual list outranks them and is never replaced by one, exactly as a reviewed
  // hook outranks a caption.
  const held=previous?.human_reviewed&&!claimed?previous.beats??[]:[];
  const authored=held.length?held:raw.beats.length?raw.beats:previous?.beats_source==='manual'?previous.beats??[]:[];
  const derived=beatsFromSegments(segments);
  p.beats=authored.length?authored:derived;
  p.beats_source=authored.length?'manual':derived.length?'transcript':null;
  merged.set(p.id,p);
 }
 const accepted=new Set(incoming.filter(p=>!skipped.has(p.id)).map(p=>p.id));
 const mine=[...accepted].map(id=>merged.get(id)!);
 // compute() gives a competitor post the median of its account's 12 newest earlier posts, so exactly those are read too, at
 // the bare tier. The batch's own values are laid over the index first, so a changed view count picks the same priors a
 // compute over the whole merged library would; a new post sorts after every stored one, as it would in table order.
 let computed:Post[]=[];
 if(mine.length){
  const rid=new Map(old.map(r=>[r.id,r.rid]));let next=Number.MAX_SAFE_INTEGER-mine.length;
  for(const p of mine)if(!rid.has(p.id))rid.set(p.id,next++);
  const accounts=[...new Set(mine.filter(p=>!p.own&&!p.example).map(p=>p.account_id))];
  const index=new Map((accounts.length?await readMeta(db,{accounts}):[]).map(m=>[m.id,m]));
  for(const p of mine)if(accounts.includes(p.account_id))index.set(p.id,{rid:rid.get(p.id)!,ts:Date.parse(p.published_at),id:p.id,account_id:p.account_id,platform:p.platform,creator:p.creator,own:p.own,example:p.example,sponsored:!!p.sponsored,published_at:p.published_at,observed_at:p.observed_at,views:p.views});
  const plan=planPosts([...index.values()].sort((a,b)=>a.rid-b.rid),m=>accepted.has(m.id)?'bare':null);
  for(const p of mine)plan.delete(rid.get(p.id)!);
  const priors=await readRows(db,plan);
  computed=compute([...priors,...mine.map(post=>({rid:rid.get(post.id)!,post}))].sort((a,b)=>a.rid-b.rid).map(r=>r.post));
 }
 await seedSources(db);

 const changed=computed.filter(p=>accepted.has(p.id));
 const columns=['id','account_id','published_at','url','format_class','hook','hook_source','human_reviewed','cta_type','cta_keyword','theme','transcript','transcript_source','views_vs_floor','is_outlier','sponsored','sponsored_reason','payload'];
 const stored=new Map(old.filter(p=>accepted.has(p.id)).map(p=>[p.id,p]));
 // bulk() binds all of its rows as one JSON document, so a whole sync in a single statement puts
 // hundreds of KB in one parameter and D1 rejects it with "string or blob too big". Chunking the
 // two statements that carry payloads keeps every bound value small without going back to the
 // per-row writes that used to blow the per-invocation statement limit instead.
 const chunk=<T,>(rows:T[],size=50):T[][]=>{const out:T[][]=[];for(let i=0;i<rows.length;i+=size)out.push(rows.slice(i,i+size));return out;};
 // A snapshot is written only when it adds a point: a post's first, a metric or the metric source changed since its last one,
 // or that one is from an earlier studio time day. Every OneUp read (each POST /api/sync) used to append an identical row per own
 // post. One row a day is kept on purpose: the charts (lib/performance.ts) read a day with no row as unmeasured, not as zero,
 // and a gap over 36 hours between rows as a gap, so dropping flat days would erase measured zero-gain days.
 const lastRows=(await Promise.all(chunk(mine.map(p=>p.id),500).map(ids=>db.prepare("SELECT s.post_id,s.observed_at,s.views,s.likes,s.comments,s.saves,json_extract(s.raw,'$.metric_source') source FROM metric_snapshots s WHERE s.post_id IN (SELECT value FROM json_each(?)) AND s.observed_at=(SELECT max(observed_at) FROM metric_snapshots m WHERE m.post_id=s.post_id)").bind(JSON.stringify(ids)).all<SnapshotRow>()))).flatMap(r=>r.results);
 const last=new Map(lastRows.map(r=>[r.post_id,r]));
 const snapshotRows=incoming.filter(p=>accepted.has(p.id)&&addsPoint(last.get(p.id),p));
 const statements:D1PreparedStatement[]=[
  bulk(db,'accounts',['id','creator','handle','platform','tier','own','url'],roster.map(a=>[a.id,a.creator,a.handle,a.platform,a.tier,a.own?1:0,a.url]),
   // The stored tier follows the roster. It used to be written once and never again, so after a re-tiering some
   // rows said "weekly" for accounts read daily (and the reverse) to anyone reading the table.
   'ON CONFLICT(id) DO UPDATE SET tier=excluded.tier WHERE accounts.tier<>excluded.tier')
 ];
 // Compare the exact payload read above. A concurrent review or newer snapshot wins;
 // the next sync can safely retry this row instead of silently replacing that work.
 const firstPostStatement=statements.length;
 for(const part of chunk(changed))statements.push(bulk(db,'posts',columns,part.map(p=>[p.id,p.account_id,p.published_at,p.url,p.format_class,p.hook,p.hook_source,p.human_reviewed?1:0,p.cta_type,p.cta_keyword,p.theme,p.transcript,p.transcript_source,p.views_vs_floor,p.is_outlier===null?null:p.is_outlier?1:0,p.sponsored?1:0,p.sponsored_reason,JSON.stringify(p)]),
  `ON CONFLICT(id) DO UPDATE SET ${columns.slice(2).map(c=>`${c}=excluded.${c}`).join(',')} WHERE posts.payload=(SELECT json_extract(value,'$.payload') FROM json_each(?) WHERE json_extract(value,'$.id')=posts.id)`,[JSON.stringify(part.map(p=>stored.get(p.id)).filter(Boolean))]));
 const afterPostStatements=statements.length;
 for(const part of chunk(snapshotRows))statements.push(bulk(db,'metric_snapshots',['id','post_id','observed_at','views','likes','comments','saves','raw'],part.map(p=>[p.id+'@'+p.observed_at,p.id,p.observed_at,p.views,p.likes,p.comments,p.saves,snapshotRaw(p.raw)]),'ON CONFLICT DO NOTHING'));
 const startedAt=new Date().toISOString();
 // Rows left out here are named on their account's run, so the scrape history shows them beside the normalizer's own rejects.
 const notes=new Map<string,IngestRejection[]>();for(const r of rejected)if(r.id!==null)notes.set(r.account_id,[...notes.get(r.account_id)??[],r]);
 const reported=runs.map(r=>{const bad=notes.get(r.account_id);return bad?{...r,reason:[r.reason,`${bad.length} rows rejected at ingest: ${bad[bad.length-1].reason}`].filter(Boolean).join('; ')}:r;});
 statements.push(bulk(db,'scrape_runs',['id','account_id','status','reason','started_at','posts_count'],reported.map(r=>[crypto.randomUUID(),r.account_id,r.status,r.reason,startedAt,r.posts_count])));
 statements.push(db.prepare(`UPDATE sources SET last_run_at=?,last_run_status=json_extract(r.value,'$.status'),last_error=CASE WHEN json_extract(r.value,'$.status')='succeeded' THEN NULL ELSE json_extract(r.value,'$.reason') END,updated_at=? FROM json_each(?) r WHERE sources.id=json_extract(r.value,'$.account_id')`).bind(startedAt,startedAt,JSON.stringify(reported)));
 const results=await db.batch(statements);
 // Every post chunk reports its own row count, so the total is the sum rather than one statement's.
 const imported=results.slice(firstPostStatement,afterPostStatements).reduce((sum,r)=>sum+(r.meta.changes??0),0);
 // Which rows the compare-and-swap refused is read back only after a miss, so a clean write costs nothing extra.
 const conflicted=imported<changed.length?await missedWrites(db,changed):[];
 if(skipped.size)console.log(`ingest: skipped ${skipped.size} of ${incoming.length} posts (older or unchanged snapshot)`);
 if(rejected.length)console.log(`ingest: rejected ${rejected.length}, last: ${rejected[rejected.length-1].reason}`);
 return {imported,skipped:incoming.length-imported,runs:reported.length,capped:reported.some(r=>r.status!=='succeeded'&&isCapped(r.reason)),unchanged:unchanged.size,rejected,conflicted};
}

/** The `daily_jobs` row that records which SPONSOR_VERSION every stored post was last checked under. */
export const SPONSOR_CHECK_ID='sponsor:version';
const RECHECK_CHUNK=200;
const SPONSOR_RAW_SQL=`CASE WHEN json_type(payload,'$.raw')='object' THEN json_patch('{}',json_object(${SPONSOR_RAW_KEYS.map(k=>`'${k}',payload->'$.raw.${k}'`).join(',')})) END`;

/**
 * Re-apply the paid-partnership rules to every stored post, once per SPONSOR_VERSION. The flag is decided at ingest, so a
 * changed rule used to reach a post only when a paid scrape collected it again: "Anzeige |" posts stayed organic after the
 * rule learnt the label, and 16 Instagram rows from September with `isPaidPartnership: true` had no flag at all. Free: it
 * reads only the raw keys the rules read (SPONSOR_RAW_KEYS), 200 rows a statement by rowid, never whole payloads, and
 * rewrites only rows whose verdict changed. Baselines follow at once, because every reader takes `sponsored` from the
 * payload. The version row is written last, so a tick that dies part way simply starts again next hour.
 */
export async function recheckSponsorship(db:D1Database,now=new Date()):Promise<{checked:number;changed:number}|null>{
 const done=await db.prepare("SELECT json_extract(detail,'$.version') v FROM daily_jobs WHERE id=?").bind(SPONSOR_CHECK_ID).first<{v:number|null}>();
 if(done?.v===SPONSOR_VERSION)return null;
 let after=0,checked=0,changed=0;
 for(;;){
  const {results}=await db.prepare(`SELECT rowid rid,id,json_extract(payload,'$.sponsored') s,json_extract(payload,'$.sponsored_reason') r,json_extract(payload,'$.missing_reason') m,${SPONSOR_RAW_SQL} raw FROM posts WHERE rowid>? ORDER BY rowid LIMIT ${RECHECK_CHUNK}`).bind(after).all<{rid:number;id:string;s:unknown;r:string|null;m:string|null;raw:string|null}>();
  if(!results.length)break;
  after=results[results.length-1].rid;checked+=results.length;
  const writes=results.flatMap(row=>{
   const next=sponsorSignal(row.raw?JSON.parse(row.raw):null),was=row.s===1||row.s===true;
   if(next.sponsored===was&&(!was||next.reason===row.r))return [];
   // The stored missing_reason carries compute()'s hold sentence for a paid post, so the old one goes and the new one comes.
   const cleared=was?withoutReason(row.m,sponsoredHold(row.r)):row.m,missing=next.sponsored?withReason(cleared,sponsoredHold(next.reason)):cleared;
   return [db.prepare("UPDATE posts SET sponsored=?,sponsored_reason=?,payload=json_set(payload,'$.sponsored',json(?),'$.sponsored_reason',?,'$.missing_reason',?) WHERE id=?").bind(next.sponsored?1:0,next.reason,String(next.sponsored),next.reason,missing,row.id)];
  });
  if(writes.length){await db.batch(writes);changed+=writes.length;}
  if(results.length<RECHECK_CHUNK)break;
 }
 const detail=JSON.stringify({version:SPONSOR_VERSION,checked,changed});
 await db.prepare("INSERT INTO daily_jobs (id,status,started_at,finished_at,detail) VALUES (?,'succeeded',?,?,?) ON CONFLICT(id) DO UPDATE SET status='succeeded',started_at=excluded.started_at,finished_at=excluded.finished_at,detail=excluded.detail").bind(SPONSOR_CHECK_ID,now.toISOString(),new Date().toISOString(),detail).run();
 return {checked,changed};
}

/** Posts whose stored payload is not the one this merge wrote. */
async function missedWrites(db:D1Database,changed:Post[]):Promise<string[]>{
 const written=new Map(changed.map(p=>[p.id,JSON.stringify(p)]));
 const {results}=await db.prepare('SELECT id,payload FROM posts WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify([...written.keys()])).all<{id:string;payload:string}>();
 const stored=new Map(results.map(r=>[r.id,r.payload]));
 return [...written].filter(([id,payload])=>stored.get(id)!==payload).map(([id])=>id);
}
