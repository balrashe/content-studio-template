import {env} from 'cloudflare:workers';
import {authorize} from '@/lib/auth';
import {compute,syncIsStale,SYNC_MAX_AGE_MINUTES} from '@/lib/model';
import {listSources} from '@/lib/sources';
import {syncApify} from '@/lib/sync';
import {syncOneUp,ONEUP_SOURCE} from '@/lib/oneup';
import {listLookups} from '@/lib/link-lookup';
import {failureState,hasText,inputHash,needsLabel,readFailures,LABEL_VERSION} from '@/lib/jev';
import {readJevHealth} from '@/lib/jev-labels';
import {listPost,packList,readListPosts} from '@/lib/posts-read';
import {APIFY_MESSAGE,fallback,revalidated,serve} from '@/lib/api';
import type {Post} from '@/lib/model';

/** Total budget for an auto-sync before the request answers with whatever the database holds. */
const SYNC_BUDGET_MS=25_000;
/** When this process last asked OneUp, so a OneUp that fails or returns nothing new is not asked again on every page open. */
let oneupTriedAt=0;
const ONEUP_BEHIND='The automatic OneUp read of your own posts failed, so views gained may be behind.';
/**
 * True when the automatic sync should also read OneUp: a key is set, this process has not asked within the sync interval,
 * and no OneUp snapshot landed within it (a Refresh, or a run before the dev server restarted). Four free GETs, one per own account.
 */
async function oneupIsStale(vars:Record<string,string|undefined>,now=Date.now()){
 const window=SYNC_MAX_AGE_MINUTES*60000;
 if(!vars.ONEUP_API_KEY||now-oneupTriedAt<window)return false;
 const recent=await env.DB.prepare("SELECT 1 FROM metric_snapshots WHERE observed_at>=? AND json_extract(raw,'$.metric_source')=? LIMIT 1").bind(new Date(now-window).toISOString(),ONEUP_SOURCE).first().catch(fallback('/api/data','oneup-age',null));
 return !recent;
}

export async function GET(req:Request){return serve('/api/data',req,async()=>{const denied=await authorize(req,env);if(denied)return denied;
 // listSources seeds and reconciles the account list, so a fresh database is usable without a manual step.
 let sources=await listSources(env.DB);
 let syncError:string|null=null;
 // Development only: production is kept current by the Worker cron, which runs both reads.
 const vars=env as unknown as Record<string,string|undefined>;
 const apifyStale=env.APP_ENV==='development'&&syncIsStale(sources),oneupStale=env.APP_ENV==='development'&&await oneupIsStale(vars);
 if(apifyStale||oneupStale){
  // Stale data: pull before answering. A slow or failing source must not hang the dashboard, so both reads share one
  // capped budget and a failure is recorded rather than thrown.
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),SYNC_BUDGET_MS);
  try{
   if(apifyStale)try{
    const result=await syncApify(env.DB,vars,{signal:controller.signal});
    syncError=result.error;
   }catch(e){
    // Shown to the owner beside the data: Apify's own refusals are your to act on; anything else stays in the log.
    fallback('/api/data','auto-sync',null)(e);
    syncError=e instanceof Error&&APIFY_MESSAGE.test(e.message)?e.message:'Automatic sync failed. The server log has the details.';
    const now=new Date().toISOString();
    await env.DB.prepare("UPDATE sources SET last_error=?,last_run_status='failed',updated_at=? WHERE source_type='apify' AND enabled=1").bind(syncError,now).run();
   }
   // The own accounts from OneUp, second so its newer read is the one the posts keep, as POST /api/sync does. The Apify
   // tasks return a handful of your posts a day and OneUp returns all of them, so without this read the Views
   // gained card on first open was drawn from those few posts and jumped about 110 times when Refresh was pressed.
   if(oneupStale&&!controller.signal.aborted){
    oneupTriedAt=Date.now();
    const oneup=await syncOneUp(env.DB,vars,{client:{signal:controller.signal}}).catch(e=>{fallback('/api/data','auto-sync-oneup',null)(e);return {error:ONEUP_BEHIND};});
    if(oneup.error)syncError=syncError?syncError+' '+ONEUP_BEHIND:ONEUP_BEHIND;
   }
  }finally{clearTimeout(timer);}
  sources=await listSources(env.DB);
 }
 // Pasted-link lookups travel separately from `posts` so they never enter a baseline or a metric.
 // A database without the link_lookups migration still loads; the list is just empty.
 const lookups=await listLookups(env.DB).catch(fallback('/api/data','lookups',[]));
 // Every post is listed, but `raw` (two thirds of each payload) is cut in SQL to the keys the pages read; the rest never
 // leaves D1. Baselines and label coverage read no `raw` beyond the caption keys it keeps, so both are unchanged. What is
 // sent is only what the lists and charts render (listPost in lib/posts-read.ts); one post's script, beats and review
 // fields come from GET /api/posts/:id when a view of that post opens.
 const [stored,q,r,snapshots]=await Promise.all([readListPosts(env.DB),env.DB.prepare('SELECT post_id,status FROM remake_queue').all(),env.DB.prepare('SELECT * FROM scrape_runs ORDER BY started_at DESC LIMIT 100').all(),env.DB.prepare("SELECT s.post_id,s.observed_at,s.views,json_extract(s.raw,'$.metric_source') source FROM metric_snapshots s JOIN posts p ON p.id=s.post_id JOIN accounts a ON a.id=p.account_id WHERE a.own=1 AND s.observed_at>=? ORDER BY s.observed_at").bind(new Date(Date.now()-33*86400000).toISOString()).all()]);
 // packList sends each distinct missing_reason once and leaves the thumbnail and the caption's tail off posts older than any window a page lists.
 // A reload or a second visit re-asks with the tag it holds: an unchanged answer is a 304 and the 3.7 MB body is not sent again.
 const {posts,reasons}=packList(compute(stored).map(listPost));
 return revalidated(req,{posts,missing_reasons:reasons,lookups,jev:await jevStatus(stored),snapshots:snapshots.results,queue:q.results,runs:r.results,sources,sync_error:syncError,error:null});
},{missing:'Missing: database is not initialized. Run npm run db:init locally, or apply the deployment migrations.',extra:{posts:[],queue:[],runs:[],sources:[],sync_error:null}});}

/**
 * Label coverage counted from the posts themselves, plus the hourly job's last outcome. A missing record is unknown, not healthy.
 * `backlog` is what the next run will still ask about; posts Jev gave up on (lib/jev.ts failure book) are counted apart as
 * `givenUp`, because calling them "waiting" promised a label that no run will try for.
 */
async function jevStatus(posts:Post[]){
 const now=new Date(),book=await readFailures(env.DB,'posts');
 const eligible=posts.filter(p=>!p.example&&hasText(p)),stale=eligible.filter(needsLabel);
 const givenUp=stale.filter(p=>failureState(book[p.id],inputHash(p),now)==='given_up').length,backlog=stale.length-givenUp;
 const latest=posts.filter(p=>p.jev?.labeled_at).sort((a,b)=>a.jev!.labeled_at.localeCompare(b.jev!.labeled_at)).at(-1)?.jev??null,newest=latest?.labeled_at??null;
 const health=await readJevHealth(env.DB).catch(fallback('/api/data','jev-health',null));
 return {configured:!!(env as unknown as Record<string,unknown>).TYPESAFE_API_KEY,eligible:eligible.length,current:eligible.length-stale.length,backlog,givenUp,newestLabelAt:newest,labelVersion:LABEL_VERSION,
  lastRunAt:health?.last_run_at??null,lastStatus:health?.last_status??null,lastSuccessAt:health?.last_success_at??null,lastError:health?.last_error??null,lastErrorAt:health?.last_error_at??null,labeledLastRun:health?.labeled_last_run??null,failedLastRun:health?.failed_last_run??null,model:health?.model??latest?.model??null};
}
