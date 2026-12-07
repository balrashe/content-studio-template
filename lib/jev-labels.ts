import type {Post} from './model.ts';
import {applyJev,billedTokens,costText,costTotal,failureState,inputHash,isCurrent,labelMany,needsLabel,readFailures,triage,updateBook,writeFailures,LABEL_VERSION} from './jev.ts';
import {readLabelRows,type LabelRow} from './label-rows.ts';

type Env=Record<string,string|undefined>;
type Fetcher=(input:string,init?:RequestInit)=>Promise<Response>;
export type LabelRunResult={ran:boolean;labeled:number;failed:number;remaining:number;input_tokens:number;cost_usd:number;failures:{id:string;error:string}[];error:string|null;
 /** Posts Jev can read (not examples, with a caption or transcript), and how many carried a current label before this run. */
 eligible:number;current:number;model:string|null;
 /** Calls that reported no usage figure: their cost is unknown, so cost_usd is a lower bound when this is above 0. */
 unknown_cost_calls:number;
 /** Posts Jev failed to answer JEV_MAX_ATTEMPTS times about this exact text; not asked again until the text changes. Not in `remaining`. */
 given_up:number;
 /** Posts in `remaining` that are backing off after a failure and were not asked this run. */
 waiting:number;
 /** Labels whose first write lost to a concurrent rewrite and were saved on a re-read, because the text Jev read had not changed. */
 rescued:number};

/**
 * Jev calls per hourly call, shared by posts and outside videos (lib/decode-outside.ts). Posts take all of it unless
 * the caller's `reserve` holds some back for outside videos that are waiting; outside videos get what the run leaves.
 */
export const JEV_RUN_LIMIT=40;
/** Re-reads after a lost compare-and-swap write. A label is paid for, so it is worth a second try, not a loop. */
const WRITE_RETRIES=2;

/**
 * Label the posts that have no current Jev label, newest first, and write the result back.
 *
 * Bounded per call because the cron shares one Worker invocation's subrequest budget with the
 * Apify sync; at the default 40 an hourly tick covers a whole day's new posts many times over,
 * and the backlog script in scripts/jev-label.mjs handles the one-off catch-up locally.
 *
 * Writes compare the exact payload read, like the review route, so a concurrent review or resync
 * wins. A lost write is not thrown away: the post is re-read, and when the text Jev read is still
 * the same (same input hash) the label is applied to the fresh payload, so a views refresh during
 * the call no longer costs a second paid answer.
 *
 * A post Jev keeps failing on is remembered (lib/jev.ts failure memory, `jev:failures:posts`): it
 * backs off, and after JEV_MAX_ATTEMPTS bad answers about the same text it is given up on, so it
 * no longer takes one of the run's slots every hour.
 */
export async function labelBacklog(db:D1Database,env:Env,options:{limit?:number;concurrency?:number;fetcher?:Fetcher;now?:Date;signal?:AbortSignal;rows?:()=>Promise<LabelRow[]>;timeoutMs?:number;
 /** Slots of `limit` to leave unused this run (the cron passes lib/decode-outside.ts outsideReserve). Asked only when posts wait, so an idle hour reads nothing more. */
 reserve?:()=>Promise<number>}={}):Promise<LabelRunResult>{
 const now=options.now??new Date();
 // Which posts need a label is answered from the projected rows, so an hour with nothing new never
 // parses a payload. needsLabel() on a parsed post and `readable && !current` on its row are the same test.
 const rows=await (options.rows??(()=>readLabelRows(db)))();
 const stale=rows.filter(r=>r.readable&&!r.current).sort((a,b)=>Date.parse(b.published_at)-Date.parse(a.published_at));
 const eligible=rows.filter(r=>r.readable).length;
 // The failure book is read only when something is stale, so an idle hour reads nothing more.
 const book=stale.length?await readFailures(db,'posts'):{};
 const {ready,given_up,waiting}=triage(stale,book,r=>r.id,r=>inputHash(r),now);
 const empty={labeled:0,failed:0,remaining:stale.length-given_up,input_tokens:0,cost_usd:0,unknown_cost_calls:0,failures:[],eligible,current:eligible-stale.length,model:null,given_up,waiting,rescued:0};
 const key=env.TYPESAFE_API_KEY;
 if(!key)return {ran:false,...empty,error:'Missing TYPESAFE_API_KEY in the Worker environment.'};
 const limit=Math.max(0,options.limit??JEV_RUN_LIMIT);
 // A reserve that cannot be read holds nothing back: posts then take the whole cap, as before the reserve existed.
 const held=ready.length&&options.reserve?Math.min(limit,Math.max(0,Math.floor(await options.reserve().catch(()=>0))||0)):0;
 const wanted=ready.slice(0,limit-held);
 if(!wanted.length)return {ran:true,...empty,error:null};
 // Only the batch is read whole: Jev reads the post, and the write compares the exact payload read.
 const byId=await payloads(db,wanted.map(r=>r.id));
 // A post rewritten between the two reads is checked again on its fresh payload; one that no longer needs a label is left.
 const batch=wanted.flatMap(row=>{const payload=byId.get(row.id);if(payload===undefined)return [];const post=JSON.parse(payload) as Post;return needsLabel(post)?[{row,payload,post}]:[];});
 if(!batch.length)return {ran:true,...empty,error:null};
 const outcomes=await labelMany(batch.map(r=>r.post),key,{...options,now});
 const failures:{id:string;error:string}[]=[];const tokens:(number|null)[]=[];let model:string|null=null;
 const sent:{row:LabelRow;labels:NonNullable<Post['jev']>;post:Post;payload:string;saved:boolean}[]=[];
 outcomes.forEach((o,i)=>{
  if('error' in o){failures.push({id:o.id,error:o.error});const billed=billedTokens(o.cause);if(billed!==undefined)tokens.push(billed);return;}
  tokens.push(o.labels.input_tokens);model=o.labels.model;
  sent.push({row:batch[i].row,labels:o.labels,post:batch[i].post,payload:batch[i].payload,saved:false});
 });
 let rescued=0,pending=sent.map((_,i)=>i);
 for(let round=0;pending.length;round++){
  const written=await db.batch(pending.map(i=>{const s=sent[i],next=applyJev({...s.post,jev:s.labels});return db.prepare('UPDATE posts SET format_class=?,theme=?,payload=? WHERE id=? AND payload=?').bind(next.format_class,next.theme,JSON.stringify(next),next.id,s.payload);}));
  pending=pending.filter((i,k)=>{if(!written[k]?.meta.changes)return true;sent[i].saved=true;if(round)rescued++;return false;});
  if(!pending.length||round===WRITE_RETRIES)break;
  // Re-read what beat the write. The label still holds when Jev's input is unchanged and nothing
  // else has labelled the post since; otherwise it is about other text and is dropped.
  const fresh=await payloads(db,pending.map(i=>sent[i].row.id));
  pending=pending.filter(i=>{const s=sent[i],payload=fresh.get(s.row.id);if(payload===undefined)return false;const post=JSON.parse(payload) as Post;
   if(inputHash(post)!==s.labels.hash||isCurrent(post.jev,LABEL_VERSION,s.labels.hash))return false;s.post=post;s.payload=payload;return true;});
 }
 // Keep the tick's shared rows true to what was written, so the decode snapshot later in the same
 // tick counts these labels without a second read.
 const saved=sent.filter(s=>s.saved);
 for(const {row,labels} of saved){row.jev={v:labels.v,hash:labels.hash,creative:labels.creative,creative_confidence:labels.creative_confidence,niche_fit:labels.niche_fit};row.current=isCurrent(labels,LABEL_VERSION,inputHash(row));}
 const labeled=saved.length;
 const done=new Set(saved.map(s=>s.row.id)),stillStale=new Set(stale.map(r=>r.id));
 const changed=updateBook(book,[...saved.map(s=>({id:s.row.id,hash:s.labels.hash})),...outcomes.flatMap((o,i)=>'error' in o?[{id:o.id,hash:inputHash(batch[i].post),error:o.cause??new Error(o.error)}]:[])],now,id=>stillStale.has(id)&&!done.has(id));
 if(changed)await writeFailures(db,'posts',book,now);
 const givenUp=stale.filter(r=>!done.has(r.id)&&failureState(book[r.id],inputHash(r),now)==='given_up').length;
 const cost=costTotal(tokens);
 return {ran:true,labeled,failed:failures.length,remaining:stale.length-labeled-givenUp,...cost,failures,error:null,eligible,current:empty.current,model,given_up:givenUp,waiting,rescued};
}

async function payloads(db:D1Database,ids:string[]):Promise<Map<string,string>>{
 const {results}=await db.prepare('SELECT id,payload FROM posts WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ids)).all<{id:string;payload:string}>();
 return new Map(results.map(r=>[r.id,r.payload]));
}

/**
 * Jev's own health, apart from scrape freshness: one `daily_jobs` row, rewritten every hourly run.
 * Keeps the last success and the last error side by side, so a failure never hides when labelling
 * last worked, and a recovery never erases what went wrong.
 */
export const JEV_HEALTH_ID='jev:health';
export type JevHealth={last_run_at:string;last_status:'succeeded'|'partial'|'failed'|'skipped';last_success_at:string|null;last_error:string|null;last_error_at:string|null;
 model:string|null;label_version:number;eligible:number|null;current:number|null;backlog:number|null;labeled_last_run:number;failed_last_run:number;
 /** Posts given up on after repeated bad answers about the same text. Optional: rows written before the field existed lack it, which reads as unknown. */
 given_up?:number|null;
 /** Last run's spend: known part and the calls with no usage figure. Optional for the same reason. */
 cost_usd_last_run?:number;unknown_cost_calls_last_run?:number};

/** Merge one run's outcome into the stored record. Pure, so the rules are tested without a database. */
export function nextHealth(previous:JevHealth|null,run:LabelRunResult|{error:string},now:Date):JevHealth{
 const at=now.toISOString();
 const failed='ran' in run?run.error!==null||(run.failed>0&&run.labeled===0):true;
 const error='ran' in run?run.error??(run.failed?`${run.failed} of ${run.failed+run.labeled} posts failed: ${run.failures[0]?.error??'unknown error'}`:null):run.error;
 // Some labelled and some failed is its own state: it neither counts as a clean success nor hides its error.
 const status:JevHealth['last_status']='ran' in run&&!run.ran?'skipped':failed?'failed':'ran' in run&&run.failed?'partial':'succeeded';
 return {
  last_run_at:at,last_status:status,
  last_success_at:status==='succeeded'?at:previous?.last_success_at??null,
  last_error:error?error.slice(0,300):previous?.last_error??null,last_error_at:error?at:previous?.last_error_at??null,
  model:'ran' in run&&run.model?run.model:previous?.model??null,label_version:LABEL_VERSION,
  eligible:'ran' in run?run.eligible:previous?.eligible??null,
  current:'ran' in run?run.current+run.labeled:previous?.current??null,
  backlog:'ran' in run?run.remaining:previous?.backlog??null,
  labeled_last_run:'ran' in run?run.labeled:0,failed_last_run:'ran' in run?run.failed:0,
  given_up:'ran' in run?run.given_up:previous?.given_up??null,
  cost_usd_last_run:'ran' in run?run.cost_usd:0,unknown_cost_calls_last_run:'ran' in run?run.unknown_cost_calls:0
 };
}

export async function readJevHealth(db:D1Database):Promise<JevHealth|null>{
 const row=await db.prepare('SELECT detail FROM daily_jobs WHERE id=?').bind(JEV_HEALTH_ID).first<{detail:string|null}>();
 try{return row?.detail?JSON.parse(row.detail) as JevHealth:null;}catch{return null;}
}

/**
 * One hourly labelling pass with its outcome recorded. Never throws: labelling must not fail the sync.
 * Returns the run's health even when the row could not be written, because the outside labeller
 * sizes its cap from it; null only when not even the run's outcome is known.
 */
export async function labelAndRecord(db:D1Database,env:Env,now=new Date(),options:{signal?:AbortSignal;fetcher?:Fetcher;rows?:()=>Promise<LabelRow[]>;reserve?:()=>Promise<number>}={}):Promise<JevHealth|null>{
 let run:LabelRunResult|{error:string};
 try{run=await labelBacklog(db,env,{signal:options.signal,fetcher:options.fetcher,now,rows:options.rows,reserve:options.reserve});}
 catch(e){run={error:e instanceof Error?e.message:'Jev labelling failed'};}
 if('ran' in run&&(run.labeled||run.failed))console.log(`[jev] labeled ${run.labeled}, failed ${run.failed}, remaining ${run.remaining}, given up ${run.given_up}, ${costText(run)}`);
 if(!('ran' in run)||run.error)console.error('[jev] '+run.error);
 let health:JevHealth|null=null;
 try{
  health=nextHealth(await readJevHealth(db).catch(()=>null),run,now);
  await db.prepare("INSERT INTO daily_jobs (id,status,started_at,finished_at,detail) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,finished_at=excluded.finished_at,detail=excluded.detail").bind(JEV_HEALTH_ID,health.last_status,now.toISOString(),new Date().toISOString(),JSON.stringify(health)).run();
  return health;
 }catch(e){console.error('[jev] health not recorded: '+(e instanceof Error?e.message:'unknown error'));return health;}
}
