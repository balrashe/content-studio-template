// On-demand single-post transcription: POST /api/transcribe {"post_id":...}.
//
// The nightly batch only ever selected outliers, and 477 of the 514 competitor posts are not
// outliers, so under that rule alone most of the library could never be transcribed at any price.
// These tests pin the rules that survive the widening: an ad is still never bought, a post with
// no URL or no wired-up actor is refused with a readable sentence rather than failing, a script
// already paid for is returned rather than bought again, and a plain non-outlier post now works.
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
const {transcribeOne,storedSponsorship,ON_DEMAND_DAILY_LIMIT}=await import('../lib/transcripts.ts');
const {beatsFromSegments}=await import('../lib/beats.ts');
const {sponsorSignal}=await import('../lib/sponsored.ts');

// The exact check app/api/transcribe/route.ts injects, so the tests exercise the real path.
const sponsored=post=>sponsorSignal(post.raw).reason??storedSponsorship(post);
const options={sponsored,beats:beatsFromSegments};

function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 const db={prepare(query){return {bind(...values){return statement(query,values);},...statement(query,[])};},async batch(statements){sql.exec('BEGIN');try{const results=statements.map(s=>s.run());sql.exec('COMMIT');return results;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 function statement(query,values){return {async all(){return {results:sql.prepare(query).all(...values)};},async first(){return sql.prepare(query).get(...values)??null;},run(){const result=sql.prepare(query).run(...values);return {meta:{changes:Number(result.changes)}};}};}
 return {db,sql};
}

// A collected competitor post. Deliberately ordinary: no outlier flag, modest views, the exact
// shape the batch refuses and your click is now allowed to buy.
const post=(id,over={})=>({...examples()[0],id,example:false,own:false,account_id:'example_creator_one-Instagram',views:1200,
 published_at:'2026-09-01T12:00:00.000Z',observed_at:'2026-09-07T12:00:00.000Z',
 url:'https://www.instagram.com/reel/'+id+'/',human_reviewed:false,hook:null,hook_source:null,theme:null,beats:[],
 transcript:null,transcript_source:null,transcript_segments:[],raw:{caption:'Claude coding workflow'},...over});

/** Write a post and then patch its stored payload, for shapes the import schema will not accept. */
async function seed(d,row,patch){
 await ingest(d.db,{posts:[row],runs:[]});
 if(patch){
  const stored={...JSON.parse(d.sql.prepare('SELECT payload FROM posts WHERE id=?').get(row.id).payload),...patch};
  d.sql.prepare('UPDATE posts SET payload=? WHERE id=?').run(JSON.stringify(stored),row.id);
 }
 return d;
}

/** Stand in for Apify. Records every call so a test can prove that a refusal spent nothing. */
function actor(reply){
 const original=globalThis.fetch;
 const calls=[];
 globalThis.fetch=async(url,init)=>{
  calls.push(String(url));
  if(String(url).includes('/runs?'))return Response.json({data:{id:'run-1',status:'SUCCEEDED',defaultDatasetId:'set-1'}});
  return Response.json(reply(init));
 };
 return {calls,runs:()=>calls.filter(u=>u.includes('/runs?')).length,restore(){globalThis.fetch=original;}};
}
const igRow=(id,text)=>[{code:id,url:'https://www.instagram.com/reel/'+id+'/',text,segments:[{start:0,end:2,text:'Stop using the same password everywhere.'},{start:2,end:5,text:'Here is what I switched to instead.'}]}];
const script='Stop using the same password everywhere. Here is what I switched to instead.';

test('A plain non-outlier competitor post transcribes on demand',async()=>{
 const d=await seed(database(),post('plain'));
 const stored=JSON.parse(d.sql.prepare('SELECT payload FROM posts WHERE id=?').get('plain').payload);
 // The premise: this post is exactly what the outlier-only rule could never select.
 assert.notEqual(stored.is_outlier,true);
 const apify=actor(()=>igRow('plain',script));
 try{
  const result=await transcribeOne(d.db,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},'plain',options);
  assert.equal(result.error,null);
  assert.equal(result.ran,true);
  assert.equal(result.transcribed,1);
  assert.equal(result.reason,null);
  assert.equal(result.post.transcript,script);
  assert.equal(result.post.transcript_segments.length,2);
  // The derived hook is the first spoken cue, verbatim, and it says where it came from.
  assert.equal(result.post.hook,'Stop using the same password everywhere.');
  assert.equal(result.post.hook_source,'transcript');
  // Beats are derived on this path too, or the purchase leaves the post out of the remake queue.
  assert.ok(result.post.beats.length>0);
  assert.equal(result.post.beats_source,'transcript');
  assert.equal(result.post.beats.join(' '),script);
  // Written through to the row, not just returned.
  const row=d.sql.prepare('SELECT hook,hook_source,transcript,payload FROM posts WHERE id=?').get('plain');
  assert.equal(row.transcript,script);
  assert.equal(row.hook_source,'transcript');
  assert.equal(JSON.parse(row.payload).beats.join(' '),script);
  assert.equal(apify.runs(),1);
 }finally{apify.restore();}
});

test('A sponsored post is refused and no actor is ever started',async()=>{
 const d=await seed(database(),post('ad',{raw:{caption:'Paid partnership with ExampleBrand'}}));
 const apify=actor(()=>igRow('ad',script));
 try{
  const result=await transcribeOne(d.db,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},'ad',options);
  assert.equal(result.ran,false);
  assert.equal(result.transcribed,0);
  // A refusal is not an error: the UI shows the sentence, it does not show a failure.
  assert.equal(result.error,null);
  assert.match(result.reason,/paid partnership/i);
  assert.match(result.reason,/do not pay to transcribe an ad/i);
  assert.equal(apify.runs(),0,'a refused ad must not cost anything');
  assert.equal(d.sql.prepare('SELECT transcript FROM posts WHERE id=?').get('ad').transcript,null);
  // The ledger is untouched, so refusing an ad does not use up your day.
  assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM daily_jobs').get().n,0);
 }finally{apify.restore();}
});

test('A post the platform itself flagged as paid is refused too',async()=>{
 const d=await seed(database(),post('flagged',{raw:{caption:'ordinary caption',isPaidPartnership:true}}));
 const apify=actor(()=>igRow('flagged',script));
 try{
  const result=await transcribeOne(d.db,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},'flagged',options);
  assert.equal(result.ran,false);
  assert.match(result.reason,/paid partnership/i);
  assert.equal(apify.runs(),0);
 }finally{apify.restore();}
});

test('A post with no source URL is refused with a readable reason',async()=>{
 const d=await seed(database(),post('no-url'),{url:null});
 const apify=actor(()=>igRow('no-url',script));
 try{
  const result=await transcribeOne(d.db,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},'no-url',options);
  assert.equal(result.ran,false);
  assert.equal(result.transcribed,0);
  assert.equal(result.error,null);
  assert.match(result.reason,/No source URL recorded for this post/);
  assert.equal(apify.runs(),0);
 }finally{apify.restore();}
});

test('An already transcribed post returns the script it has and spends nothing',async()=>{
 const d=await seed(database(),post('done'),{transcript:'we already paid for this',transcript_source:'apify-instagram',hook:'we already paid for this',hook_source:'transcript'});
 const apify=actor(()=>igRow('done','a second script we must not buy'));
 try{
  const result=await transcribeOne(d.db,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},'done',options);
  assert.equal(result.ran,false);
  assert.equal(result.transcribed,0);
  assert.equal(result.error,null);
  assert.match(result.reason,/already has a transcript/);
  // The existing script comes back, so the dashboard can show it without a second call.
  assert.equal(result.post.transcript,'we already paid for this');
  assert.equal(apify.runs(),0,'a script already paid for is never bought twice');
  assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM daily_jobs').get().n,0);
 }finally{apify.restore();}
});

test('YouTube is refused with the reason, since no actor is wired up for it',async()=>{
 const d=await seed(database(),post('yt'),{platform:'YouTube',url:'https://www.youtube.com/shorts/abc123'});
 const apify=actor(()=>igRow('yt',script));
 try{
  const result=await transcribeOne(d.db,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},'yt',options);
  assert.equal(result.ran,false);
  assert.equal(result.error,null);
  assert.match(result.reason,/No transcript actor is wired up for YouTube/);
  assert.equal(apify.runs(),0);
 }finally{apify.restore();}
});

test('An unknown id and a synthetic example row are refused, not thrown',async()=>{
 const d=await seed(database(),post('real'));
 const apify=actor(()=>igRow('real',script));
 try{
  const missing=await transcribeOne(d.db,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},'nope',options);
  assert.equal(missing.ran,false);
  assert.equal(missing.error,null);
  assert.match(missing.reason,/No post is stored under that id/);
  await seed(d,post('sample'),{example:true});
  const sample=await transcribeOne(d.db,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},'sample',options);
  assert.equal(sample.ran,false);
  assert.match(sample.reason,/synthetic example row/);
  assert.equal(apify.runs(),0);
 }finally{apify.restore();}
});

test('A human review outranks the spoken hook, and the script is still stored',async()=>{
 const d=await seed(database(),post('reviewed'),{human_reviewed:true,hook:'Owner wrote this hook',hook_source:'manual',beats:['Owner beat'],beats_source:'manual'});
 const apify=actor(()=>igRow('reviewed',script));
 try{
  const result=await transcribeOne(d.db,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},'reviewed',options);
  assert.equal(result.ran,true);
  assert.equal(result.post.transcript,script);
  assert.equal(result.post.hook,'Owner wrote this hook');
  assert.equal(result.post.hook_source,'manual');
  assert.deepEqual(result.post.beats,['Owner beat']);
 }finally{apify.restore();}
});

test('A video with no speech is reported, never invented',async()=>{
 const d=await seed(database(),post('silent'));
 const apify=actor(()=>[{code:'silent',url:'https://www.instagram.com/reel/silent/',errMsg:'No audio track found'}]);
 try{
  const result=await transcribeOne(d.db,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},'silent',options);
  assert.equal(result.ran,false);
  assert.equal(result.transcribed,0);
  assert.equal(result.error,null);
  assert.equal(result.reason,'No audio track found');
  assert.equal(d.sql.prepare('SELECT transcript FROM posts WHERE id=?').get('silent').transcript,null);
  // The run happened, so the attempt is still charged against today's ceiling.
  assert.equal(JSON.parse(d.sql.prepare("SELECT detail FROM daily_jobs WHERE id LIKE 'transcripts:on-demand:%'").get().detail).spent,1);
 }finally{apify.restore();}
});

test('The daily ceiling refuses rather than failing, and it cannot be raised by a caller',async()=>{
 // Lowered from 700 to 25 by the Apify spend guard (lib/apify-budget.ts); the real ceiling is now
 // that module's cycle budget, which every actor start clears first regardless of this number.
 assert.equal(ON_DEMAND_DAILY_LIMIT,25);
 const d=database();
 for(const id of ['last','over'])await seed(d,post(id));
 // Stand the ledger one unit below the ceiling rather than buying 699 videos to get there.
 const day=new Date().toLocaleDateString('en-CA',{timeZone:'America/New_York'});
 d.sql.prepare("INSERT INTO daily_jobs (id,status,started_at,detail) VALUES (?,'running',?,?)")
  .run('transcripts:on-demand:'+day,new Date().toISOString(),JSON.stringify({spent:ON_DEMAND_DAILY_LIMIT-1}));
 const apify=actor(()=>igRow('last',script));
 try{
  const ok=await transcribeOne(d.db,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},'last',options);
  assert.equal(ok.ran,true,'the last unit of the day is still spendable');
  // The ceiling is a whole day's count, not a per-call argument, so a loop cannot talk its way
  // past it. transcribeOne takes no limit at all: there is exactly one number.
  const over=await transcribeOne(d.db,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},'over',options);
  assert.equal(over.ran,false);
  assert.equal(over.transcribed,0);
  assert.equal(over.error,null,'a spent budget is a refusal, not a failure');
  assert.match(over.reason,/budget is spent \(25 posts\)/);
  assert.equal(apify.runs(),1,'the call past the ceiling must not start an actor');
  assert.equal(d.sql.prepare('SELECT transcript FROM posts WHERE id=?').get('over').transcript,null);
  assert.equal(JSON.parse(d.sql.prepare("SELECT detail FROM daily_jobs WHERE id LIKE 'transcripts:on-demand:%'").get().detail).spent,ON_DEMAND_DAILY_LIMIT);
 }finally{apify.restore();}
});

test('A missing token is a failure, not a refusal, and the batch ledger is left alone',async()=>{
 const d=await seed(database(),post('untokened'));
 const result=await transcribeOne(d.db,{},'untokened',options);
 assert.equal(result.ran,false);
 assert.match(result.error,/Missing APIFY_TOKEN/);
 assert.equal(result.reason,null);
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM daily_jobs').get().n,0);
});

test('The on-demand ledger is a separate row, so a click never blocks the nightly batch',async()=>{
 const d=await seed(database(),post('separate'));
 const apify=actor(()=>igRow('separate',script));
 try{
  await transcribeOne(d.db,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},'separate',options);
  const jobs=d.sql.prepare('SELECT id FROM daily_jobs').all().map(r=>r.id);
  // Two rows now: the on-demand ledger this test is about, and the Apify spend guard's own
  // per-billing-cycle reservation row (lib/apify-budget.ts), which every actor start writes to.
  assert.equal(jobs.length,2);
  const onDemand=jobs.find(id=>id.startsWith('transcripts:on-demand:'));
  assert.match(onDemand,/^transcripts:on-demand:\d{4}-\d{2}-\d{2}$/);
  assert.ok(jobs.some(id=>id.startsWith('apify:cycle:')));
  // transcribeOutliers claims `transcripts:<day>` with INSERT OR IGNORE; a shared id would mean
  // one owner click silently cancelled the whole night's batch.
  assert.ok(!jobs.includes(onDemand.replace(':on-demand','')));
 }finally{apify.restore();}
});

// A Worker on the free plan may make 50 subrequests per invocation and every D1 call counts as
// one, so the happy path is held to a budget. A production cron already died of "Too many
// subrequests", which is why this number is pinned rather than left to drift upward.
test('A purchase stays inside a subrequest budget and closes the ledger as succeeded',async()=>{
 const d=await seed(database(),post('budget'));
 let d1=0;
 const counted={prepare(q){const st=d.db.prepare(q);const wrap=s=>({...s,raw:s,bind:(...v)=>wrap(s.bind(...v)),async first(){d1++;return s.first();},async all(){d1++;return s.all();},run(){d1++;return s.run();}});return wrap(st);},async batch(list){d1++;return d.db.batch(list.map(x=>x.raw));}};
 const apify=actor(()=>igRow('budget',script));
 try{
  const result=await transcribeOne(counted,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},'budget',options);
  assert.equal(result.ran,true);
  // 1 read, 2 budget reserve, 1 unit claim, 1 run-id save, 1 re-read, 1 swap+close batch = 7 D1 calls.
  assert.equal(d1,7);
  // Start, one status poll at most, dataset read.
  assert.ok(apify.calls.length<=5,String(apify.calls.length));
  assert.ok(d1+apify.calls.length<=15);
  const ledger=d.sql.prepare("SELECT status,finished_at,detail FROM daily_jobs WHERE id LIKE 'transcripts:on-demand:%'").get();
  assert.equal(ledger.status,'succeeded');
  assert.ok(ledger.finished_at);
  assert.equal(JSON.parse(ledger.detail).spent,1);
  assert.equal(JSON.parse(ledger.detail).last_post,'budget');
  // The dataset read asks for a handful of rows, not a nightly batch's worth.
  assert.ok(apify.calls.some(u=>u.includes('/items?clean=true&limit=5')));
 }finally{apify.restore();}
});

test('A lost compare-and-swap leaves the ledger partial and the spend counted',async()=>{
 const d=await seed(database(),post('raced'));
 const apify=actor(()=>{
  // The owner saves a review while the actor is still running.
  const stored={...JSON.parse(d.sql.prepare('SELECT payload FROM posts WHERE id=?').get('raced').payload),human_reviewed:true};
  d.sql.prepare('UPDATE posts SET payload=? WHERE id=?').run(JSON.stringify(stored),'raced');
  return igRow('raced',script);
 });
 // Make the swap lose: change the payload between the re-read and the batch by wrapping batch.
 const racing={prepare:(q)=>d.db.prepare(q),async batch(list){d.sql.prepare("UPDATE posts SET payload=payload||' ' WHERE id='raced'").run();return d.db.batch(list);}};
 try{
  const result=await transcribeOne(racing,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},'raced',options);
  assert.equal(result.ran,false);
  assert.match(result.reason,/concurrent review/);
  const ledger=d.sql.prepare("SELECT status,detail FROM daily_jobs WHERE id LIKE 'transcripts:on-demand:%'").get();
  assert.equal(ledger.status,'partial');
  assert.equal(JSON.parse(ledger.detail).last_error,'concurrent review');
  assert.equal(JSON.parse(ledger.detail).spent,1);
 }finally{apify.restore();}
});

test('An optimistic claim still narrows to what is left and never exceeds the ceiling',async()=>{
 const {claimUnits}=await import('../lib/transcripts.ts');
 const d=database();
 assert.equal(await claimUnits(d.db,5,99),5,'a fresh day is capped at the ceiling, not the request');
 assert.equal(await claimUnits(d.db,5,1),0,'a spent day grants nothing');
 const e=database();
 assert.equal(await claimUnits(e.db,5,3),3);
 assert.equal(await claimUnits(e.db,5,4),2,'the remainder is granted when the whole request does not fit');
 assert.equal(await claimUnits(e.db,5,1),0);
 assert.equal(JSON.parse(e.sql.prepare("SELECT detail FROM daily_jobs").get().detail).spent,5);
});
