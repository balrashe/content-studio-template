import {datasetItems, datasetModifiedAt, lastSucceededRun, runInput, taskInput, MAX_ROWS} from './apify';
import {ingest} from './ingest';
import {get, handleMatches, normalize, type SourceConfig} from './normalize';
import {allSourceConfigs, taskIdFor, datasetIdFor} from './source-config';
import {recordUnrecognised, starvationSignature} from './competitors';
import {seedSources} from './sources';
import {importInput,postInput} from './validation';
import {z} from 'zod';
import {syncWindowDays, withinWindow} from './window';

export type SyncRun={account_id:string;status:'succeeded'|'failed'|'missing'|'stale';reason:string|null;posts_count:number};
/** A handle a shared task collected that no account here claims. See lib/competitors.ts. */
export type UnclaimedHandle={handle:string;platform:SourceConfig['platform'];task_env:string|null;posts:number};
/** A row left out of the sync, by the normalizer, the import schema or ingest. Counted and named, never silent. */
export type SyncRejection={account_id:string;id:string|null;reason:string};
export type SyncResult={ran:boolean;imported:number;skipped_snapshots:number;runs:SyncRun[];skipped:string[];unrecognised:UnclaimedHandle[];error:string|null;
 /** Accounts whose task's last succeeded run was already ingested, so nothing was downloaded for them. */
 unchanged:string[];
 rejected:SyncRejection[]};

/** Per task: the run the sync last ingested in full. Never pruned (lib/automation.ts pruneJobs). */
export const RUN_MARK_PREFIX='sync:run:';
/** The sync's last outcome that did any work, with its rejected rows. Rewritten in place, so it never grows. */
export const SYNC_HEALTH_ID='sync:health';
type RunMark={run:string;accounts:string[];at:string;rows:number};
const REJECTIONS_KEPT=20;

/** Only Apify sources have a Worker collector; a source of any other type is skipped with this reason. */
const YT_DLP_REASON='has no Worker collector';
/** Past this age an Apify collection is old news. It is still the newest data there is. */
const MAX_OBSERVATION_AGE_MS=48*3600000;
/**
 * The TikTok profile scraper answers a profile with no videos in the date window with one row that
 * holds only the author (`authorMeta`): no video id, no URL. With a 1-day competitor window that is
 * a normal quiet day, so it is read as "no posts in the window" instead of a rejected row.
 */
export function profileOnly(row:unknown,source:SourceConfig):boolean{
 return get(row,source.fields.id)==null&&(!source.fields.url||get(row,source.fields.url)==null)&&get(row,source.fields.handle)!=null;
}
/** A `_WEEKLY` task runs once a week by design, so its last run is up to seven days old and still current. */
const MAX_WEEKLY_OBSERVATION_AGE_MS=8*24*3600000;

type Env=Record<string,string|undefined>;

/**
 * Pull every enabled Apify source straight from the Apify REST API and merge the result
 * through the same ingest path as a manual import.
 *
 * It only reads: the last SUCCEEDED run of each saved task, then that run's dataset. It never
 * starts an actor, so a sync costs nothing and cannot exceed the Apify plan on its own.
 * Sources that share one task fetch that dataset once and split the rows by handle.
 *
 * Apify schedules run once a day and the cron reads hourly, so most reads find the run already
 * ingested. Each task remembers the run it last ingested in full (a `sync:run:<task>` row in
 * daily_jobs), and a run it has seen is not downloaded or merged again. `force` (your manual
 * sync) re-reads and re-merges everything, which is what makes a normalizer or taxonomy change land.
 */
export async function syncApify(db:D1Database,env:Env,options:{signal?:AbortSignal;enabledOnly?:boolean;force?:boolean}={}):Promise<SyncResult>{
 const token=env.APIFY_TOKEN;
 if(!token)return {ran:false,imported:0,skipped_snapshots:0,runs:[],skipped:[],unrecognised:[],error:'Missing APIFY_TOKEN in the Worker environment. Add it to .dev.vars next to INGEST_TOKEN.',unchanged:[],rejected:[]};

 await seedSources(db);
 const now=new Date().toISOString();
 // Same retention rule the CLI collector applies, so neither path can widen the window the
 // other one respects.
 const windowDays=syncWindowDays(env);
 const runs:SyncRun[]=[];
 const skipped:string[]=[];
 const posts:{id?:unknown;account_id?:unknown}[]=[];
 const rejected:SyncRejection[]=[];
 const unchanged:string[]=[];
 // Accounts whose run is already in, touched so the dashboard still sees when the sync last looked.
 const touched:{account_id:string;status:SyncRun['status']|null;reason:string|null}[]=[];
 // Runs downloaded this time, marked only once their rows are safely written.
 const fresh:{taskId:string;mark:RunMark}[]=[];

 // Which sources are live is the dashboard's call, so read `enabled` from the database
 // rather than from config. The dashboard toggle is what an operator actually sees.
 const {results}=await db.prepare('SELECT id,enabled,source_type FROM sources').all<{id:string;enabled:number;source_type:string}>();
 const enabledIds=new Set(results.filter(r=>r.enabled===1).map(r=>r.id));
 // A `fallback` entry is a documented standby for a source that is collected another way
 // today (YouTube kept its yt-dlp definition when it moved to Apify). It shares its
 // account_id with the live entry, so collecting it would double-report the same source.
 const allConfigs=await allSourceConfigs(db);
 const selected=allConfigs.filter(s=>!s.fallback&&(options.enabledOnly===false||enabledIds.has(s.account_id)));
 // Built from every config, not just the selected ones. A disabled source is recognised and
 // deliberately not collected; calling its rows unrecognised would report a setting as a surprise.
 const claimed=new Set(allConfigs.map(s=>s.platform+':'+s.handle.toLowerCase()));
 const unclaimed=new Map<string,UnclaimedHandle>();

 // A non-Apify source cannot be collected by the Worker. Say so on the source instead of failing silently.
 const ytdlp=selected.filter(s=>s.type!=='apify');
 for(const s of ytdlp){
  skipped.push(s.account_id);
  await db.prepare('UPDATE sources SET last_error=?,updated_at=? WHERE id=?').bind(YT_DLP_REASON,now,s.account_id).run();
 }

 // Group by task so a shared task's dataset is fetched once, not once per profile.
 const apify=selected.filter(s=>s.type==='apify');
 const groups=new Map<string,{taskId:string;sources:SourceConfig[]}>();
 for(const s of apify){
  const task=taskIdFor(s,env);
  if(!task){
   runs.push({account_id:s.account_id,status:'missing',reason:`No Apify task id in the Worker environment. Set ${s.shared_task_env||s.task_env||'the task env key'} in .dev.vars.`,posts_count:0});
   continue;
  }
  const group=groups.get(task.id)??{taskId:task.id,sources:[]};
  group.sources.push(s);groups.set(task.id,group);
 }
 const marks=new Map<string,RunMark>();
 if(!options.force&&groups.size){
  const {results:stored}=await db.prepare('SELECT id,detail FROM daily_jobs WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify([...groups.keys()].map(t=>RUN_MARK_PREFIX+t))).all<{id:string;detail:string|null}>();
  for(const r of stored){try{const m=JSON.parse(r.detail??'') as RunMark;if(m&&typeof m.run==='string'&&Array.isArray(m.accounts))marks.set(r.id.slice(RUN_MARK_PREFIX.length),m);}catch{/* an unreadable mark only costs one full re-read */}}
 }

 for(const group of groups.values()){
  let rows:unknown[]=[];
  // A schedule that has not fired for two days is worth flagging, but its rows are still the
  // freshest data available. Reporting the source as stale and importing anyway beats
  // throwing, which used to discard a whole task's rows over a late run.
  let stale:string|null=null;
  // `observed_at` is when Apify actually collected the rows, not when this sync read them.
  // Claiming `now` would overstate freshness and would make every later collector push look
  // like an older snapshot, which the merge correctly rejects.
  let observedAt=now;
  // A shared task fills its dataset in start-URL order until it hits maxItems, so a run that
  // returns exactly the ceiling stopped early and the profiles after that point were never
  // reached. Reading the ceiling is what lets an empty account be reported as starved instead of
  // as a creator who posted nothing. It has to be the ceiling THAT RUN used, not the task's
  // current one: raising the cap is the fix, so judging an old run by the new number would call
  // a truncated run healthy the moment someone fixed it.
  let cap:number|null=null;
  let profiles=group.sources.length;
  let runKey='';
  try{
   const run=await lastSucceededRun(group.taskId,token,options.signal);
   let datasetId=run?.datasetId??null;
   if(datasetId){
    observedAt=run?.finishedAt??run?.startedAt??now;
   }else{
    // Fall back to a pinned dataset when the task has never succeeded.
    datasetId=group.sources.map(s=>datasetIdFor(s,env)).find(Boolean)??null;
    if(datasetId)observedAt=await datasetModifiedAt(datasetId,token,options.signal)??now;
   }
   if(!datasetId)throw new Error(`Apify task ${group.taskId} has no successful run and no fallback dataset`);
   if(!Number.isFinite(Date.parse(observedAt)))throw new Error(`Apify task ${group.taskId} returned no collection timestamp`);
   const weekly=group.sources.some(s=>(s.shared_task_env??s.task_env??'').endsWith('_WEEKLY'));
   if(Date.now()-Date.parse(observedAt)>(weekly?MAX_WEEKLY_OBSERVATION_AGE_MS:MAX_OBSERVATION_AGE_MS))stale=`Stale: the latest Apify collection for task ${group.taskId} finished ${Math.floor((Date.now()-Date.parse(observedAt))/3600000)} hours ago. Check the Apify schedule. Imported anyway.`;
   // The run id when Apify gives one; a pinned dataset has none, so its modification time stands in.
   runKey=(run?.id??'dataset:'+datasetId)+'@'+observedAt;
   // Already ingested for every source in the group: nothing to download. A source enabled or added
   // since is not in the mark, so the run is read again for it.
   const mark=marks.get(group.taskId);
   if(mark&&mark.run===runKey&&group.sources.every(s=>mark.accounts.includes(s.account_id))){
    for(const s of group.sources){unchanged.push(s.account_id);touched.push({account_id:s.account_id,status:stale?'stale':null,reason:stale});}
    continue;
   }
   rows=await datasetItems(datasetId,token,MAX_ROWS,options.signal);
   const used=run?.keyValueStoreId?await runInput(run.keyValueStoreId,token,options.signal):null;
   // Fall back to the task's current ceiling only when the run's own input cannot be read.
   cap=used?.maxItems??(await taskInput(group.taskId,token,options.signal).then(t=>t.maxItems).catch(()=>null));
   if(used?.profiles)profiles=used.profiles;
  }catch(e){
   const reason=e instanceof Error?e.message:'Apify request failed';
   for(const s of group.sources)runs.push({account_id:s.account_id,status:'failed',reason,posts_count:0});
   continue;
  }
  const starved=starvationSignature(rows.length,cap,profiles);
  // Sources on one task share an actor, so they share the key its owner handle lives under.
  const handlePath=group.sources[0]?.fields.handle;
  const platform=group.sources[0]?.platform;
  const taskEnv=group.sources[0]?.shared_task_env??group.sources[0]?.task_env??null;
  if(handlePath&&platform)for(const row of rows){
   const raw=get(row,handlePath);
   const handle=raw==null?'':String(raw).replace(/^@/,'').toLowerCase();
   if(!handle||claimed.has(platform+':'+handle))continue;
   const key=platform+':'+handle;
   const entry=unclaimed.get(key)??{handle,platform,task_env:taskEnv,posts:0};
   entry.posts++;unclaimed.set(key,entry);
  }
  for(const source of group.sources){
   // Split a shared dataset by handle first, so a sibling profile's rows are not counted as rejects.
   const mine=rows.filter(r=>handleMatches(r,source));
   const normalized:{id?:unknown;account_id?:unknown;published_at:string}[]=[];
   let refused=0;let outsideWindow=0;let lastReason='';let quiet=false;
   for(const row of mine){
    if(profileOnly(row,source)){quiet=true;continue;}
    try{
     const p=normalize(row,source,observedAt);
     if(!p)continue;
     // Anything published before the retention window is history, not current signal, and
     // would drag every floor and median it lands in.
     if(!withinWindow(p.published_at,windowDays)){outsideWindow++;continue;}
     normalized.push(p);
    }
    catch(e){refused++;lastReason=e instanceof Error?e.message:'row rejected';const id=get(row,source.fields.id);rejected.push({account_id:source.account_id,id:id==null?null:String(id),reason:lastReason});}
   }
   posts.push(...normalized);
   const notes=[stale,starved.reason,refused?`${refused} rows rejected: ${lastReason}`:null,outsideWindow?`${outsideWindow} rows published before the ${windowDays}-day window`:null].filter(Boolean);
   runs.push(normalized.length
    ?{account_id:source.account_id,status:stale?'stale':'succeeded',reason:notes.length?notes.join('; '):null,posts_count:normalized.length}
    // The profile was reached and had nothing in the date window: a quiet day, not a failure.
    :quiet&&!refused?{account_id:source.account_id,status:stale?'stale':'succeeded',reason:[...notes,'No posts in the scrape window.'].join('; '),posts_count:0}
    :{account_id:source.account_id,status:stale?'stale':'missing',reason:[...notes,rows.length?`No matching rows for @${source.handle} in the latest scrape. It may have posted nothing in the window, or its Apify task may point at another profile.`:`The latest scrape of its Apify task came back empty.`].join('; '),posts_count:0});
  }
  fresh.push({taskId:group.taskId,mark:{run:runKey,accounts:group.sources.map(s=>s.account_id),at:now,rows:rows.length}});
 }

 // A run already ingested is not merged again, but the source still records that the sync looked,
 // and a run that has since gone stale says so, as it did when every hour re-imported it.
 if(touched.length)await db.prepare(`UPDATE sources SET last_run_at=?,updated_at=?,last_run_status=COALESCE(json_extract(r.value,'$.status'),last_run_status),last_error=CASE WHEN json_extract(r.value,'$.status') IS NULL THEN last_error ELSE json_extract(r.value,'$.reason') END FROM json_each(?) r WHERE sources.id=json_extract(r.value,'$.account_id')`).bind(now,now,JSON.stringify(touched)).run();

 // Route through the same validation the manual import uses, one row at a time, so one malformed
 // row is named and left out instead of failing every account's sync.
 const valid:z.infer<typeof postInput>[]=[];
 for(const p of posts){
  const checked=postInput.safeParse(p);
  if(checked.success)valid.push(checked.data);
  else rejected.push({account_id:String(p.account_id??''),id:p.id==null?null:String(p.id),reason:'Invalid row: '+checked.error.issues.slice(0,2).map(x=>x.path.join('.')+': '+x.message).join('; ')});
 }
 const parsedRuns=importInput.shape.runs.safeParse(runs);
 if(valid.length>10000||!parsedRuns.success){
  const error=parsedRuns.success?`Sync returned ${valid.length} posts, over the 10000 a sync may merge`:parsedRuns.error.issues.slice(0,5).map(x=>x.path.join('.')+': '+x.message).join('\n');
  await db.prepare('UPDATE sources SET last_error=?,updated_at=? WHERE source_type=?').bind('Sync validation failed: '+error,now,'apify').run();
  return {ran:true,imported:0,skipped_snapshots:0,runs,skipped,unrecognised:[...unclaimed.values()],error,unchanged,rejected};
 }
 // Nothing downloaded and nothing to report: ingest would only read the whole posts table to merge nothing.
 const result=valid.length||parsedRuns.data.length?await ingest(db,{posts:valid,runs:parsedRuns.data},{skipUnchanged:!options.force}):null;
 for(const r of result?.rejected??[])rejected.push({account_id:r.account_id,id:r.id,reason:r.reason});
 const unrecognised=[...unclaimed.values()].sort((a,b)=>b.posts-a.posts||a.handle.localeCompare(b.handle));
 await recordUnrecognised(db,unrecognised,now);
 // Mark a run done only now its rows are written. A row a concurrent review won is retried by
 // reading that task's run again next hour, so its task is left unmarked.
 const conflicted=new Set(result?.conflicted??[]);
 const owner=new Map(valid.map(p=>[p.id,p.account_id]));
 const retry=new Set([...conflicted].map(id=>owner.get(id)));
 const done=fresh.filter(f=>!f.mark.accounts.some(a=>retry.has(a)));
 const writes=done.map(f=>db.prepare("INSERT INTO daily_jobs (id,status,started_at,finished_at,detail) VALUES (?,'succeeded',?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,started_at=excluded.started_at,finished_at=excluded.finished_at,detail=excluded.detail").bind(RUN_MARK_PREFIX+f.taskId,now,new Date().toISOString(),JSON.stringify(f.mark)));
 if(fresh.length||rejected.length||runs.some(r=>r.status==='failed')){
  const health={at:now,forced:!!options.force,imported:result?.imported??0,skipped_snapshots:result?.skipped??0,unchanged_rows:result?.unchanged??0,unchanged_accounts:unchanged.length,
   runs_read:fresh.map(f=>({task:f.taskId,run:f.mark.run,rows:f.mark.rows,marked:done.includes(f)})),failed:runs.filter(r=>r.status==='failed').map(r=>r.account_id),
   rejected_count:rejected.length,rejected:rejected.slice(0,REJECTIONS_KEPT)};
  writes.push(db.prepare("INSERT INTO daily_jobs (id,status,started_at,finished_at,detail) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,started_at=excluded.started_at,finished_at=excluded.finished_at,detail=excluded.detail").bind(SYNC_HEALTH_ID,rejected.length||health.failed.length?'partial':'succeeded',now,new Date().toISOString(),JSON.stringify(health)));
 }
 if(writes.length)await db.batch(writes);
 return {ran:true,imported:result?.imported??0,skipped_snapshots:result?.skipped??0,runs,skipped,unrecognised,error:null,unchanged,rejected};
}
