// The hourly cron hit Cloudflare's CPU limit (error 1102). These pin what made an idle tick cheap:
// the sync remembers the run it ingested per task, ingest isolates a bad row instead of aborting the
// batch, an unchanged snapshot is not rewritten, and a tick with nothing due parses no payload.
// Apify is a stubbed fetch and D1 is SQLite from the real migrations; nothing leaves this file.
import test,{afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){if(url.endsWith('.json')&&url.includes('/config/'))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};return next(url,context);}});
const {syncApify,RUN_MARK_PREFIX,SYNC_HEALTH_ID}=await import('../lib/sync.ts');
const {ingest}=await import('../lib/ingest.ts');
const {scheduledCollection,pruneJobs,PRUNABLE_JOB_PREFIXES,SCRAPE_RUN_RETENTION_DAYS}=await import('../lib/automation.ts');
const {examples}=await import('../lib/model.ts');

/** D1 over SQLite. Logs every statement; `beforeBatch` runs once, just before the next batch commits. */
function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 const log=[];let beforeBatch=null;
 const statement=(q,v)=>({bind(...a){return statement(q,a);},async all(){return {results:sql.prepare(q).all(...v)};},async first(){return sql.prepare(q).get(...v)??null;},async run(){return this.runSync();},runSync(){const r=sql.prepare(q).run(...v);return {meta:{changes:Number(r.changes)}};}});
 const db={prepare(q){log.push(q.replace(/\s+/g,' '));return statement(q,[]);},async batch(list){const hook=beforeBatch;beforeBatch=null;hook?.(sql);sql.exec('BEGIN');try{const out=list.map(s=>s.runSync());sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 return {db,sql,log,intercept(fn){beforeBatch=fn;}};
}
/** Statements that parse every stored payload in the Worker: the cost this lane removes from an idle tick. */
const payloadScans=log=>log.filter(q=>/^SELECT (id,)?payload FROM posts$/.test(q.trim()));
const postWrites=log=>log.filter(q=>/^INSERT INTO posts /.test(q.trim()));

const NOW=Date.now();
const igRow=(i,over={})=>({id:String(5000+i),url:'https://www.instagram.com/reel/R'+i+'/',createdAt:new Date(NOW-(i+1)*3600000*5).toISOString(),owner:{username:'your_handle'},caption:'Claude coding workflow '+i,videoPlayCount:1000+i,likeCount:10,commentCount:2,video:{duration:30},isVideo:true,...over});

/** Every task in config/sources.json gets an id; only the own Instagram task has rows. */
const env={APIFY_TOKEN:'test-token'};
for(const s of JSON.parse(readFileSync(new URL('../config/sources.json',import.meta.url),'utf8')).sources){const k=s.shared_task_env||s.task_env;if(k)env[k]='task-'+k.toLowerCase();}
const IG_TASK=env.APIFY_TASK_IG_OWN;

const original=globalThis.fetch;
afterEach(()=>{globalThis.fetch=original;});
/** Apify as the sync reads it. `state` is mutable, so a test can publish a new run between syncs. */
function apify(state){
 const calls={downloads:0,requests:0};
 globalThis.fetch=async(url)=>{calls.requests++;url=String(url);
  const m=url.match(/actor-tasks\/([^/]+)\/runs\/last/);
  if(m){const ig=m[1]===IG_TASK;return Response.json({data:{id:ig?state.run:'run-'+m[1],defaultDatasetId:ig?'ds-'+state.run:'ds-'+m[1],defaultKeyValueStoreId:null,startedAt:new Date(NOW-3600000).toISOString(),finishedAt:ig?state.finishedAt:new Date(NOW-3000000).toISOString()}});}
  if(url.includes('/datasets/')){calls.downloads++;if(!url.includes('/datasets/ds-'+state.run+'/'))return Response.json([]);const u=new URL(url);const o=Number(u.searchParams.get('offset')),l=Number(u.searchParams.get('limit'));return Response.json(state.rows.slice(o,o+l));}
  if(url.includes('/actor-tasks/'))return Response.json({data:{input:{}}});
  return new Response('not stubbed',{status:503});};
 return calls;
}
const newState=(n=20)=>({run:'run-1',finishedAt:new Date(NOW-1800000).toISOString(),rows:Array.from({length:n},(_,i)=>igRow(i))});

test('A second sync of the same run downloads no dataset and writes no posts; the mark names the run',async()=>{
 const d=database();const state=newState();const calls=apify(state);
 const first=await syncApify(d.db,env);
 assert.equal(first.error,null);assert.equal(first.imported,20);
 assert.ok(calls.downloads>0);
 const mark=JSON.parse(d.sql.prepare('SELECT detail FROM daily_jobs WHERE id=?').get(RUN_MARK_PREFIX+IG_TASK).detail);
 assert.equal(mark.run,'run-1@'+state.finishedAt);assert.deepEqual(mark.accounts,['your_handle-Instagram']);assert.equal(mark.rows,20);
 calls.downloads=0;d.log.length=0;
 const runsBefore=d.sql.prepare('SELECT COUNT(*) n FROM scrape_runs').get().n;
 const second=await syncApify(d.db,env);
 assert.equal(second.error,null);
 assert.equal(calls.downloads,0,'no dataset page was requested');
 assert.equal(second.imported,0);
 assert.ok(second.unchanged.includes('your_handle-Instagram'));
 assert.deepEqual(postWrites(d.log),[],'no post statement at all');
 assert.deepEqual(payloadScans(d.log),[],'the library is not read either');
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM scrape_runs').get().n,runsBefore,'nothing new happened, so no new run is recorded');
 // The source still shows the sync looked this hour.
 assert.ok(Date.parse(d.sql.prepare("SELECT last_run_at FROM sources WHERE id='your_handle-Instagram'").get().last_run_at)>=NOW);
});

test('A forced sync re-reads and re-merges a run it already ingested',async()=>{
 const d=database();const calls=apify(newState());
 await syncApify(d.db,env);
 calls.downloads=0;d.log.length=0;
 const forced=await syncApify(d.db,env,{force:true});
 assert.ok(calls.downloads>0);
 assert.equal(forced.imported,20,'every row is merged again, so a normalizer or taxonomy change lands');
 assert.equal(payloadScans(d.log).length,0,'ingest reads only the rows in the batch, never the whole library');
});

test('A new run id is downloaded and ingested, and its newer metrics land',async()=>{
 const d=database();const state=newState();const calls=apify(state);
 await syncApify(d.db,env);
 Object.assign(state,{run:'run-2',finishedAt:new Date(NOW-600000).toISOString(),rows:state.rows.map(r=>({...r,videoPlayCount:r.videoPlayCount+500}))});
 calls.downloads=0;
 const next=await syncApify(d.db,env);
 assert.ok(calls.downloads>0);assert.equal(next.imported,20);
 assert.equal(JSON.parse(d.sql.prepare("SELECT payload FROM posts WHERE id='instagram:5000'").get().payload).views,1500);
 assert.equal(JSON.parse(d.sql.prepare('SELECT detail FROM daily_jobs WHERE id=?').get(RUN_MARK_PREFIX+IG_TASK).detail).run,'run-2@'+state.finishedAt);
});

test('A source enabled after its run was ingested is not skipped: the run is read again for it',async()=>{
 const d=database();const calls=apify(newState());
 await syncApify(d.db,env);
 // Pretend the mark was written before your_handle-Instagram was on: it names no account.
 d.sql.prepare("UPDATE daily_jobs SET detail=json_set(detail,'$.accounts',json('[]')) WHERE id=?").run(RUN_MARK_PREFIX+IG_TASK);
 calls.downloads=0;
 const again=await syncApify(d.db,env);
 assert.ok(calls.downloads>0);assert.ok(!again.unchanged.includes('your_handle-Instagram'));
});

test('A run whose row lost to a concurrent review stays unmarked, so the next sync retries it',async()=>{
 const d=database();const state=newState(5);apify(state);
 await syncApify(d.db,env);
 Object.assign(state,{run:'run-2',finishedAt:new Date(NOW-600000).toISOString(),rows:state.rows.map(r=>({...r,videoPlayCount:9999}))});
 // The owner saves a review between the sync's read and its write.
 d.intercept(sql=>{const row=sql.prepare("SELECT payload FROM posts WHERE id='instagram:5001'").get();const p={...JSON.parse(row.payload),hook:'Owner correction',human_reviewed:true};sql.prepare("UPDATE posts SET payload=? WHERE id='instagram:5001'").run(JSON.stringify(p));});
 const raced=await syncApify(d.db,env);
 assert.equal(raced.imported,4);
 assert.match(JSON.parse(d.sql.prepare('SELECT detail FROM daily_jobs WHERE id=?').get(RUN_MARK_PREFIX+IG_TASK).detail).run,/^run-1@/,'still the old run');
 const retried=await syncApify(d.db,env);
 assert.equal(retried.imported,1,'the four that landed are unchanged now; only the raced row is merged');
 const stored=JSON.parse(d.sql.prepare("SELECT payload FROM posts WHERE id='instagram:5001'").get().payload);
 assert.deepEqual([stored.hook,stored.human_reviewed,stored.views],['Owner correction',true,9999],'the review wins and the new metrics land under it');
 assert.match(JSON.parse(d.sql.prepare('SELECT detail FROM daily_jobs WHERE id=?').get(RUN_MARK_PREFIX+IG_TASK).detail).run,/^run-2@/);
});

const post=(id,over={})=>({...examples()[0],id,account_id:'your_handle-Instagram',example:false,views:100,published_at:'2026-09-01T12:00:00.000Z',observed_at:'2026-09-07T12:00:00.000Z',url:'https://www.instagram.com/p/'+id+'/',human_reviewed:false,hook:null,theme:null,beats:[],raw:{caption:'Claude coding workflow'},...over});

test('One bad row is left out with its reason; the good rows of every account still land',async()=>{
 const d=database();
 const result=await ingest(d.db,{posts:[post('good1'),post('good2'),post('future',{published_at:'2999-01-01T00:00:00.000Z'}),post('nobody',{account_id:'nobody-Instagram'}),post('wronghost',{url:'https://www.tiktok.com/@x/video/1'}),post('good3',{account_id:'example_creator_one-Instagram'})],
  runs:[{account_id:'your_handle-Instagram',status:'succeeded',reason:null,posts_count:5},{account_id:'ghost-TikTok',status:'succeeded',reason:null,posts_count:1}]});
 assert.equal(result.imported,3);
 assert.deepEqual(result.rejected.map(r=>[r.id,r.reason]).sort(),[
  [null,'Unknown run account'],['future','Future timestamps are not accepted'],['nobody','Unknown account: nobody-Instagram'],['wronghost','Source URL does not match account platform']].sort());
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM posts').get().n,3);
 // The account's run says so, beside whatever the normalizer said.
 assert.match(d.sql.prepare("SELECT reason FROM scrape_runs WHERE account_id='your_handle-Instagram'").get().reason,/2 rows rejected at ingest: /);
 assert.equal(d.sql.prepare("SELECT COUNT(*) n FROM scrape_runs WHERE account_id='ghost-TikTok'").get().n,0);
});

test('A post id claimed by another account is a rejected row, not a failed batch',async()=>{
 const d=database();
 await ingest(d.db,{posts:[post('shared')],runs:[]});
 const r=await ingest(d.db,{posts:[post('shared',{account_id:'example_creator_one-Instagram',views:5}),post('fresh')],runs:[]});
 assert.equal(r.imported,1);
 assert.deepEqual(r.rejected.map(x=>x.reason),['Post ID belongs to a different account']);
 assert.equal(JSON.parse(d.sql.prepare("SELECT payload FROM posts WHERE id='shared'").get().payload).account_id,'your_handle-Instagram');
});

test('The sync surfaces a rejected row in its result and its health row',async()=>{
 const d=database();const state=newState(3);
 state.rows.push(igRow(9,{id:'bad-future',createdAt:'2999-01-01T00:00:00.000Z'}));
 apify(state);
 const r=await syncApify(d.db,env);
 assert.equal(r.error,null);assert.equal(r.imported,3);
 assert.equal(r.rejected.length,1);assert.equal(r.rejected[0].account_id,'your_handle-Instagram');
 const health=d.sql.prepare('SELECT status,detail FROM daily_jobs WHERE id=?').get(SYNC_HEALTH_ID);
 assert.equal(health.status,'partial');
 assert.equal(JSON.parse(health.detail).rejected_count,1);
 assert.match(JSON.parse(health.detail).rejected[0].reason,/./);
});

test('An equal snapshot is a no-op only when the caller asks, and never over a human claim',async()=>{
 const d=database();
 const posts=[post('a'),post('b'),post('c')];
 await ingest(d.db,{posts,runs:[]});
 const quiet=await ingest(d.db,{posts,runs:[]},{skipUnchanged:true});
 assert.deepEqual([quiet.imported,quiet.unchanged],[0,3]);
 const plain=await ingest(d.db,{posts,runs:[]});
 assert.equal(plain.imported,3,'without the option every row merges as before');
 // Same observation but a changed record, or a human claim, still merges.
 const changed=await ingest(d.db,{posts:[post('a',{views:101}),{...post('b'),human_reviewed:true,hook:'Mine'},post('c')],runs:[]},{skipUnchanged:true});
 assert.deepEqual([changed.imported,changed.unchanged],[2,1]);
 assert.equal(JSON.parse(d.sql.prepare("SELECT payload FROM posts WHERE id='b'").get().payload).hook,'Mine');
 // An older snapshot is still refused, whatever the option.
 const older=await ingest(d.db,{posts:[post('a',{views:1,observed_at:'2026-09-01T00:00:00.000Z'})],runs:[]},{skipUnchanged:true});
 assert.equal(older.imported,0);
 assert.equal(JSON.parse(d.sql.prepare("SELECT payload FROM posts WHERE id='a'").get().payload).views,101);
});

test('A cron tick with nothing new parses no payload and downloads no dataset',async()=>{
 const d=database();const state=newState(50);const calls=apify(state);
 // 11:45 studio time: after the 10:00 decode gate, clear of the 04:00 prune and 07:00 window hours.
 const at=new Date(NOW);const hourNow=Number(new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',hour:'2-digit',hourCycle:'h23'}).format(at));
 const tick=new Date(NOW+((11-hourNow+24)%24)*3600000);
 const quiet={...env};
 const first=d.log.length;
 await scheduledCollection(d.db,quiet,tick);
 const firstTick=d.log.slice(first);
 assert.equal(payloadScans(firstTick).length,0,'the first tick merges a new run without reading the whole library');
 calls.downloads=0;d.log.length=0;
 const second=await scheduledCollection(d.db,quiet,new Date(tick.getTime()+3600000));
 assert.equal(second.error,null);
 assert.equal(calls.downloads,0);
 assert.deepEqual(payloadScans(d.log),[],'labels and the weekly decode read the projection, not payloads');
 assert.deepEqual(postWrites(d.log),[]);
 const projections=d.log.filter(q=>q.startsWith("SELECT id,json_extract(payload,'$.example')"));
 assert.equal(projections.length,1,'one projected read, shared by the labeller and the decode snapshot');
 assert.ok(d.log.length<firstTick.length,`an idle tick runs fewer statements (${d.log.length}) than one that ingests (${firstTick.length})`);
});

test('Pruning drops scrape runs older than 90 days and keeps the rest, and the daily prune hour calls it',async()=>{
 const d=database();const now=new Date('2026-11-13T09:00:00Z');
 assert.equal(SCRAPE_RUN_RETENTION_DAYS,90);
 const at=days=>new Date(now.getTime()-days*86400000).toISOString();
 const ins=d.sql.prepare("INSERT INTO scrape_runs (id,account_id,status,reason,started_at,posts_count) VALUES (?,?,?,?,?,?)");
 for(const [id,days] of [['old-1',200],['old-2',91],['edge-in',89.9],['recent',5],['today',0]])ins.run(id,'a','ok',null,at(days),3);
 assert.equal(await pruneJobs(d.db,now),2,'only the two past 90 days');
 assert.deepEqual(d.sql.prepare('SELECT id FROM scrape_runs ORDER BY id').all().map(r=>r.id),['edge-in','recent','today']);
 assert.equal(await pruneJobs(d.db,now),0,'a second run finds nothing');
 // A failure in the job table does not stop this one, and the other way round: each is its own try.
 const e=database();e.sql.prepare("INSERT INTO scrape_runs (id,account_id,status,reason,started_at,posts_count) VALUES ('x','a','ok',NULL,?,1)").run(at(300));
 const real=console.error;console.error=()=>{};
 try{
  const flaky={prepare(q){if(/daily_jobs/.test(q))throw new Error('jobs table down');return e.db.prepare(q);}};
  assert.equal(await pruneJobs(flaky,now),1);
  assert.equal(e.sql.prepare('SELECT COUNT(*) n FROM scrape_runs').get().n,0);
 }finally{console.error=real;}
});

test('Pruning drops only old free-work records; ledgers, claims, snapshots, marks and health rows stay',async()=>{
 const d=database();const now=new Date('2026-11-13T09:00:00Z');
 const old='2026-09-01T12:00:00.000Z',recent='2026-11-12T12:00:00.000Z';
 const rows={
  'window:2026-09-01':old,'apify:frozen:2026-09-01':old,'oneup:2026-09-01:1':old,'ugc:2026-09-01:2':old,
  'window:2026-11-12':recent,'oneup:2026-11-12:1':recent,
  'apify:cycle:2026-09-06':old,'transcripts:2026-09-01':old,'transcripts:on-demand:2026-09-01':old,'discovery:2026-09-01':old,'discovery:job:2026-09-01':old,
  'youtube:units:2026-09-01':old,'decode-outside:tiktok:2026-09-01':old,'collect:abcdefgh12':old,'decode:week:2026-W36':old,'decode:week:2026-W36:7d':old,
  [RUN_MARK_PREFIX+'task-x']:old,'jev:health':old,'hot:health':old,'youtube:health':old,'decode-outside:health':old,[SYNC_HEALTH_ID]:old};
 for(const [id,at] of Object.entries(rows))d.sql.prepare("INSERT INTO daily_jobs (id,status,started_at) VALUES (?,'succeeded',?)").run(id,at);
 assert.equal(await pruneJobs(d.db,now),4);
 const left=new Set(d.sql.prepare('SELECT id FROM daily_jobs').all().map(r=>r.id));
 for(const id of ['window:2026-09-01','apify:frozen:2026-09-01','oneup:2026-09-01:1','ugc:2026-09-01:2'])assert.ok(!left.has(id),id);
 assert.equal(left.size,Object.keys(rows).length-4);
 assert.deepEqual([...PRUNABLE_JOB_PREFIXES],['window:','apify:frozen:','oneup:','ugc:']);
 assert.equal(await pruneJobs({prepare(){throw new Error('down');}},now),0,'never throws');
});
