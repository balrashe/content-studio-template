// Backlog transcription: POST /api/transcribe {"mode":"backlog"}.
//
// The owner asked for full coverage rather than a curated sample, because the scripts go to a
// person who reads them to work out what made a video land, and a video that flopped is evidence
// too. These tests pin the three properties that make that safe to run: it is resumable, it is
// chunked, and it is idempotent. Plus the refusal rules, which do not change with the mode.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){if(url.endsWith('/config/sources.json'))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};return next(url,context);}});
const {ingest}=await import('../lib/ingest.ts');
const {examples}=await import('../lib/model.ts');
const T=await import('../lib/transcripts.ts');
const {transcribeBacklog,reviewBacklog,backlogForTranscription,nextChunk,chargeCeiling,storedSponsorship,
 ON_DEMAND_DAILY_LIMIT,COST_PER_VIDEO_USD,DEFAULT_MAX_CHARGE_USD}=T;
const {beatsFromSegments}=await import('../lib/beats.ts');
const {sponsorSignal}=await import('../lib/sponsored.ts');

const sponsored=post=>sponsorSignal(post.raw).reason??storedSponsorship(post);
const options={sponsored,beats:beatsFromSegments};

function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 const db={prepare(query){return {bind(...values){return statement(query,values);},...statement(query,[])};},async batch(statements){sql.exec('BEGIN');try{const results=statements.map(s=>s.run());sql.exec('COMMIT');return results;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 function statement(query,values){return {async all(){return {results:sql.prepare(query).all(...values)};},async first(){return sql.prepare(query).get(...values)??null;},run(){const result=sql.prepare(query).run(...values);return {meta:{changes:Number(result.changes)}};}};}
 return {db,sql};
}

const day=n=>new Date(Date.UTC(2026,0,1+n,12)).toISOString();
const post=(id,over={})=>({...examples()[0],id,example:false,own:false,account_id:'example_creator_one-Instagram',views:1200,
 published_at:day(0),observed_at:'2026-09-07T12:00:00.000Z',url:'https://www.instagram.com/reel/'+id+'/',
 human_reviewed:false,hook:null,hook_source:null,theme:null,beats:[],transcript:null,transcript_source:null,
 transcript_segments:[],raw:{caption:'Claude coding workflow'},...over});

async function seed(d,rows,patches={}){
 await ingest(d.db,{posts:rows,runs:[]});
 for(const [id,patch] of Object.entries(patches)){
  const stored={...JSON.parse(d.sql.prepare('SELECT payload FROM posts WHERE id=?').get(id).payload),...patch};
  d.sql.prepare('UPDATE posts SET payload=? WHERE id=?').run(JSON.stringify(stored),id);
 }
 return d;
}

/** Stand in for Apify. Records every run and the URLs each one asked for. */
function actor(behaviour={}){
 const original=globalThis.fetch;
 const runs=[];
 let n=0;
 globalThis.fetch=async(url,init)=>{
  const u=String(url);
  if(u.includes('/runs?')){
   n++;
   const sent=JSON.parse(init.body);
   const urls=sent.bulkUrls??sent.videos;
   const charge=Number(new URL(u).searchParams.get('maxTotalChargeUsd'));
   runs.push({urls,charge,platform:sent.bulkUrls?'Instagram':'TikTok'});
   if(behaviour.failRun&&behaviour.failRun(n))return Response.json({error:{type:'run-rejected'}},{status:400});
   return Response.json({data:{id:'run-'+n,status:'SUCCEEDED',defaultDatasetId:'set-'+n}});
  }
  const which=Number(u.match(/set-(\d+)/)[1]);
  const asked=runs[which-1];
  const limit=Number(new URL(u).searchParams.get('limit'));
  const rows=asked.urls.map(one=>{
   const id=one.match(/(?:reel|video)\/([^/]+)/)[1];
   if(behaviour.silent&&behaviour.silent(id))return {code:id,url:one,errMsg:'No audio track found'};
   return asked.platform==='Instagram'
    ? {code:id,url:one,text:'Line one for '+id+'. Line two for '+id+'.',segments:[{start:0,end:2,text:'Line one for '+id+'.'},{start:2,end:4,text:'Line two for '+id+'.'}]}
    : {id,url:one,transcript:'WEBVTT\n\n00:00.000 --> 00:02.000\nLine one for '+id+'.\n\n00:02.000 --> 00:04.000\nLine two for '+id+'.'};
  });
  // Honour the read limit the caller asked for, the way the real dataset endpoint does.
  return Response.json(rows.slice(0,limit));
 };
 return {runs,restore(){globalThis.fetch=original;}};
}
const ids=n=>Array.from({length:n},(_,i)=>'p'+String(i).padStart(3,'0'));

test('The backlog is everything still missing a script, oldest first, own posts included',()=>{
 const library=[
  post('newest',{published_at:day(9)}),
  post('mine',{own:true,published_at:day(2)}),
  post('oldest',{published_at:day(0)}),
  post('middle',{published_at:day(5)}),
  post('done',{published_at:day(1),transcript:'already paid for'}),
  post('sample',{published_at:day(1),example:true})
 ];
 // Outlier status, view counts and the topic filter are all ignored: coverage is the point.
 assert.deepEqual(backlogForTranscription(library,sponsored).map(c=>c.id),['oldest','mine','middle','newest']);
 // A post that already has a script is not a candidate at all, which is what makes a rerun free.
 const {skipped}=reviewBacklog(library,sponsored);
 assert.deepEqual(skipped,[],'nothing here needs a refusal reason');
});

test('The refusal rules do not change with the mode',()=>{
 const library=[
  post('ad',{raw:{caption:'Paid partnership with ExampleBrand'}}),
  post('flagged',{raw:{caption:'plain',isPaidPartnership:true}}),
  post('no-url',{url:null}),
  post('yt',{platform:'YouTube',url:'https://www.youtube.com/shorts/abc'}),
  post('fb',{platform:'Facebook',url:'https://www.facebook.com/reel/123'}),
  post('good')
 ];
 const {candidates,skipped}=reviewBacklog(library,sponsored);
 assert.deepEqual(candidates.map(c=>c.id),['good']);
 const why=Object.fromEntries(skipped.map(s=>[s.id,s.reason]));
 assert.match(why.ad,/paid partnership/i);
 assert.match(why.flagged,/paid partnership/i);
 assert.match(why['no-url'],/No source URL/);
 assert.match(why.yt,/No transcript actor is wired up for YouTube/);
 assert.match(why.fb,/No transcript actor is wired up for Facebook/);
});

test('A chunk only ever covers one platform, anchored on the oldest post',()=>{
 const queue=[
  {id:'a',platform:'TikTok',url:'u'},{id:'b',platform:'Instagram',url:'u'},
  {id:'c',platform:'TikTok',url:'u'},{id:'d',platform:'TikTok',url:'u'}
 ];
 // One actor run can only address one platform, so the chunk takes the oldest post's platform.
 assert.deepEqual(nextChunk(queue,10).map(c=>c.id),['a','c','d']);
 assert.deepEqual(nextChunk(queue,2).map(c=>c.id),['a','c']);
 assert.deepEqual(nextChunk([],5),[]);
});

test('The charge ceiling is sized to the chunk, which is what the fixed one got wrong',()=>{
 // A fixed $0.05 is why the nightly batch stopped working: 13 Instagram videos need $0.065, so
 // the run aborted partway at $0.048 with most of the batch unbought.
 assert.ok(13*COST_PER_VIDEO_USD.Instagram>DEFAULT_MAX_CHARGE_USD,'the old fixed ceiling was too small for 13');
 assert.ok(chargeCeiling('Instagram',13)>=13*COST_PER_VIDEO_USD.Instagram*2);
 assert.ok(chargeCeiling('TikTok',25)>=25*COST_PER_VIDEO_USD.TikTok*2);
 // A small run keeps asking for exactly what it always asked for.
 assert.equal(chargeCeiling('Instagram',1),DEFAULT_MAX_CHARGE_USD);
});

test('A backlog pass transcribes everything, in chunks, with hooks and beats derived',async()=>{
 const d=database();
 await seed(d,ids(12).map((id,i)=>post(id,{published_at:day(i)})));
 const apify=actor();
 try{
  const r=await transcribeBacklog(d.db,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},{...options,chunk:5});
  assert.equal(r.error,null);
  assert.equal(r.ran,true);
  assert.equal(r.attempted,12);
  assert.equal(r.transcribed,12);
  assert.equal(r.remaining,0);
  assert.deepEqual(r.failures,[]);
  // Chunked: 12 posts at 5 per run is three runs, not one giant one and not twelve small ones.
  assert.equal(apify.runs.length,3);
  assert.deepEqual(apify.runs.map(x=>x.urls.length),[5,5,2]);
  // Oldest first, so a run that stops early leaves the recent weeks rather than the whole history.
  assert.match(apify.runs[0].urls[0],/p000/);
  assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM posts WHERE transcript IS NOT NULL').get().n,12);
  const one=JSON.parse(d.sql.prepare('SELECT payload FROM posts WHERE id=?').get('p007').payload);
  assert.equal(one.hook,'Line one for p007.');
  assert.equal(one.hook_source,'transcript');
  assert.equal(one.beats_source,'transcript');
  assert.ok(one.beats.length>0);
 }finally{apify.restore();}
});

test('Running it again is free, because a post with a script is never a candidate',async()=>{
 const d=database();
 await seed(d,ids(6).map((id,i)=>post(id,{published_at:day(i)})));
 const first=actor();
 try{
  const a=await transcribeBacklog(d.db,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},{...options,chunk:3});
  assert.equal(a.transcribed,6);
  assert.equal(first.runs.length,2);
 }finally{first.restore();}
 const second=actor();
 try{
  const b=await transcribeBacklog(d.db,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},{...options,chunk:3});
  assert.equal(b.ran,true);
  assert.equal(b.attempted,0);
  assert.equal(b.transcribed,0);
  assert.equal(b.remaining,0);
  assert.equal(second.runs.length,0,'a second pass must not start any actor');
  assert.match(b.reason,/already has a script/);
  // And the day's ledger did not move, so a rerun costs nothing at all.
  assert.equal(JSON.parse(d.sql.prepare("SELECT detail FROM daily_jobs WHERE id LIKE 'transcripts:on-demand:%'").get().detail).spent,6);
 }finally{second.restore();}
});

test('A dead chunk loses only itself, and the next run picks those posts up again',async()=>{
 const d=database();
 await seed(d,ids(9).map((id,i)=>post(id,{published_at:day(i)})));
 // The middle chunk is rejected outright, the way an undersized charge ceiling rejects a run.
 const apify=actor({failRun:n=>n===2});
 try{
  const r=await transcribeBacklog(d.db,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},{...options,chunk:3});
  assert.equal(r.ran,true);
  assert.equal(r.attempted,9);
  assert.equal(r.transcribed,6,'the two healthy chunks are kept');
  assert.equal(r.failures.length,3);
  assert.match(r.failures[0].reason,/HTTP 400/);
  // Written per chunk, so the first chunk survived a failure in the second.
  assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM posts WHERE transcript IS NOT NULL').get().n,6);
 }finally{apify.restore();}
 const retry=actor();
 try{
  const r=await transcribeBacklog(d.db,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},{...options,chunk:3});
  assert.equal(r.transcribed,3,'the failed chunk is still missing, so it is bought now');
  assert.equal(r.remaining,0);
  assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM posts WHERE transcript IS NOT NULL').get().n,9);
 }finally{retry.restore();}
});

test('A video with no speech is reported, never invented, and does not block the chunk',async()=>{
 const d=database();
 await seed(d,ids(4).map((id,i)=>post(id,{published_at:day(i)})));
 const apify=actor({silent:id=>id==='p002'});
 try{
  const r=await transcribeBacklog(d.db,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},{...options,chunk:4});
  assert.equal(r.transcribed,3);
  assert.deepEqual(r.failures,[{id:'p002',reason:'No audio track found'}]);
  assert.equal(d.sql.prepare('SELECT transcript FROM posts WHERE id=?').get('p002').transcript,null);
 }finally{apify.restore();}
});

test('limit bounds one invocation and remaining says how much is left',async()=>{
 const d=database();
 await seed(d,ids(10).map((id,i)=>post(id,{published_at:day(i)})));
 const apify=actor();
 try{
  const r=await transcribeBacklog(d.db,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},{...options,limit:4,chunk:3});
  assert.equal(r.attempted,4);
  assert.equal(r.transcribed,4);
  assert.equal(r.remaining,6,'the caller can see another pass is needed');
  // The chunk never overruns the limit: 3 then 1, not 3 then 3.
  assert.deepEqual(apify.runs.map(x=>x.urls.length),[3,1]);
 }finally{apify.restore();}
});

test('The day ceiling stops a backlog run with a reason rather than failing',async()=>{
 const d=database();
 await seed(d,ids(8).map((id,i)=>post(id,{published_at:day(i)})));
 const today=new Date().toLocaleDateString('en-CA',{timeZone:'America/New_York'});
 d.sql.prepare("INSERT INTO daily_jobs (id,status,started_at,detail) VALUES (?,'running',?,?)")
  .run('transcripts:on-demand:'+today,new Date().toISOString(),JSON.stringify({spent:ON_DEMAND_DAILY_LIMIT-3}));
 const apify=actor();
 try{
  const r=await transcribeBacklog(d.db,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},{...options,chunk:5});
  assert.equal(r.ran,true);
  assert.equal(r.error,null,'a spent budget is a reason, not a failure');
  // Only the three units still available were bought, and the chunk narrowed itself to match.
  assert.equal(r.attempted,3);
  assert.equal(r.transcribed,3);
  assert.equal(r.remaining,5);
  assert.match(r.reason,/budget is spent \(25 videos\)/);
  assert.match(r.reason,/5 posts are still missing/);
  assert.deepEqual(apify.runs.map(x=>x.urls.length),[3]);
 }finally{apify.restore();}
});

test('Instagram and TikTok go to their own actors, and the read limit covers the whole chunk',async()=>{
 const d=database();
 await seed(d,[
  post('t1',{platform:'TikTok',account_id:'your_handle-TikTok',published_at:day(0),url:'https://www.tiktok.com/@your_handle/video/7000000000000000001'}),
  post('t2',{platform:'TikTok',account_id:'your_handle-TikTok',published_at:day(1),url:'https://www.tiktok.com/@your_handle/video/7000000000000000002'}),
  post('i1',{published_at:day(2)}),
  post('i2',{published_at:day(3)})
 ]);
 const apify=actor();
 try{
  const r=await transcribeBacklog(d.db,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},{...options,chunk:10});
  assert.equal(r.transcribed,4);
  // Oldest first puts TikTok first here, and one run never mixes platforms.
  assert.deepEqual(apify.runs.map(x=>x.platform),['TikTok','Instagram']);
  assert.equal(JSON.parse(d.sql.prepare('SELECT payload FROM posts WHERE id=?').get('t1').payload).transcript_source,'apify-tiktok');
  assert.equal(JSON.parse(d.sql.prepare('SELECT payload FROM posts WHERE id=?').get('i1').payload).transcript_source,'apify-instagram');
 }finally{apify.restore();}
});

test('A missing token is a failure, and an empty backlog is a plain answer',async()=>{
 const d=await seed(database(),[post('only')]);
 const dead=await transcribeBacklog(d.db,{},{...options});
 assert.equal(dead.ran,false);
 assert.match(dead.error,/Missing APIFY_TOKEN/);
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM daily_jobs').get().n,0);

 const empty=await seed(database(),[post('done')],{done:{transcript:'already paid for'}});
 const r=await transcribeBacklog(empty.db,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},{...options});
 assert.equal(r.ran,true);
 assert.equal(r.attempted,0);
 assert.equal(r.error,null);
 assert.match(r.reason,/already has a script/);
});
