// The owner routes moved off whole-table reads: the film-list save, the remake run, Hot now and the link lookup's library
// match. Each test runs the old logic (copied here as it was before the change) and the new read on the same fixture and
// requires identical output, then checks the new read touched a fraction of the payload bytes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';
import {DAY,now,world,seedDb} from './fixtures/post-world.mjs';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){if(url.endsWith('.json')&&url.includes('/config/'))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};return next(url,context);}});
const R=await import('../lib/posts-read.ts');
const {compute}=await import('../lib/model.ts');
const {remakeRun,MAX_KEEPERS}=await import('../lib/remake.ts');
const {blowingUp,viralVideos}=await import('../lib/hot-now.ts');
const {saveQueue,QueueSaveError}=await import('../lib/queue-save.ts');
const {isResearchOnly}=await import('../lib/research-only.ts');
const {lookupLink}=await import('../lib/link-lookup.ts');

const raw=world();
const parsed=()=>raw.map(p=>JSON.parse(JSON.stringify(p)));
const all=compute(parsed());
const same=(a,b,label)=>assert.equal(JSON.stringify(b),JSON.stringify(a),label);
const total=raw.reduce((s,p)=>s+JSON.stringify(p).length,0);

/**
 * lib/queue-save.ts saveQueue() before this change: compute over every payload, then find the one post. The rule set is kept as the
 * oracle (it is independent of the shipped single-row read), but compute() now runs once for the fixture instead of once per call:
 * the posts table never changes inside this test, so `all` is exactly what each per-call compute returned, and the per-call
 * recompute was the whole cost of this test (every post x three statuses x the full table).
 */
async function oldSaveQueue(db,body){
 const {post_id,status}=body;
 if(typeof post_id!=='string'||!['saved','filming','published','removed'].includes(status))throw new QueueSaveError('Invalid queue request');
 const p=all.find(p=>p.id===post_id);
 const upsert='INSERT INTO remake_queue (post_id,status,updated_at) VALUES (?,?,?) ON CONFLICT(post_id) DO UPDATE SET status=excluded.status,updated_at=excluded.updated_at';
 if(!p){
  const lookup=await db.prepare("SELECT payload FROM link_lookups WHERE post_id=? AND status='done'").bind(post_id).first();
  if(!lookup)throw new QueueSaveError('Post is missing');
  if(status!=='removed'&&JSON.parse(lookup.payload).sponsored)throw new QueueSaveError('This video is a paid partnership, not an organic remake candidate');
  await db.prepare(upsert).bind(post_id,status,'t').run();return;
 }
 const source=await db.prepare('SELECT source_role FROM sources WHERE id=?').bind(p.account_id).first();
 if(status!=='removed'&&isResearchOnly(p,source?.source_role))throw new QueueSaveError('This source is research-only, not an organic remake candidate');
 await db.prepare(upsert).bind(post_id,status,'t').run();
}

test('film-list save: the same refusals and the same rows as the whole-table version, reading one payload',async()=>{
 const oldDb=seedDb(raw),newDb=seedDb(raw);
 for(const d of [oldDb,newDb]){
  d.sql.prepare("INSERT INTO sources (id,handle,platform,enabled,source_role,created_at,updated_at) VALUES ('creator2-Instagram','creator2','Instagram',1,'idea_only','x','x')").run();
  d.sql.prepare("INSERT INTO link_lookups (id,url,platform,status,post_id,payload,created_at,updated_at) VALUES ('ig:a','u','Instagram','done','instagram:9',?,'x','x'),('ig:b','u','Instagram','done','instagram:10',?,'x','x')").run(JSON.stringify({id:'instagram:9',sponsored:false}),JSON.stringify({id:'instagram:10',sponsored:true}));
 }
 // Every sixth post (the old path computes the whole table per call), plus each kind the rules branch on.
 const paid=all.filter(p=>!p.own&&isResearchOnly(p)).slice(0,5).map(p=>p.id);
 const ids=[...all.filter((_,i)=>i%6===0).map(p=>p.id),...paid,'creator2-Instagram-p5','own3','idea1','example-1','odd-string-raw','odd-no-raw','instagram:9','instagram:10','not-a-post',7];
 const outcome=async(fn,db,body)=>{try{await fn(db,body);return 'ok';}catch(e){return (e instanceof QueueSaveError?'refused: ':'error: ')+e.message;}};
 const seen=new Set();
 for(const id of ids)for(const status of ['saved','removed','bogus']){
  const body={post_id:id,status};
  const a=await outcome(oldSaveQueue,oldDb.db,body),b=await outcome(saveQueue,newDb.db,body);
  assert.equal(b,a,`${id} ${status}`);seen.add(a);
 }
 for(const reason of ['ok','refused: Post is missing','refused: This source is research-only, not an organic remake candidate','refused: This video is a paid partnership, not an organic remake candidate','refused: Invalid queue request'])assert.ok(seen.has(reason),'fixture covers '+reason);
 const rows=d=>d.sql.prepare('SELECT post_id,status FROM remake_queue ORDER BY post_id').all().map(r=>({...r}));
 assert.deepEqual(rows(newDb),rows(oldDb));
 newDb.counter.bytes=0;
 await saveQueue(newDb.db,{post_id:'creator4-Instagram-p10',status:'saved'});
 assert.ok(newDb.counter.bytes<20000,`one save read ${newDb.counter.bytes} payload chars of ${total}`);
});

test('remake run: identical keepers, pending and skips for every window, with and without film-list rows',async()=>{
 const D=seedDb(raw);
 let candidates=0,keepers=0,ideaOnly=0;
 for(const queued of [new Set(),new Set(all.filter(p=>!p.own).slice(0,400).map(p=>p.id))])for(const days of [7,14,30,90])for(const when of [now,new Date(now.getTime()-20*DAY)]){
  const old=remakeRun(all,{now:when,days,max:MAX_KEEPERS,queued});
  D.counter.bytes=0;
  const fresh=remakeRun(await R.readOutlierWindow(D.db,when.getTime()-days*DAY,when),{now:when,days,max:MAX_KEEPERS,queued});
  same(old,fresh,`run ${days} days at ${when.toISOString()}`);
  candidates+=old.candidates;keepers+=old.keepers.length;ideaOnly+=old.skipped.filter(r=>r.why.startsWith('Idea-only')).length;
  if(days===7)assert.ok(D.counter.bytes<total/4,`7 day run read ${D.counter.bytes} of ${total} payload chars`);
 }
 assert.ok(candidates>20&&keepers>0&&ideaOnly>0,'the fixture must produce candidates, keepers and idea-only skips or this proves nothing');
});

test('Hot now: blowing up and viral videos are identical to reading every payload',async()=>{
 const D=seedDb(raw);
 let blowing=0,viral=0;
 for(const when of [now,new Date(now.getTime()-2*DAY),new Date(now.getTime()-9*DAY)]){
  const stored=parsed();
  D.counter.bytes=0;
  const fresh=await R.readHotPosts(D.db,168,when);
  same(blowingUp(stored,when),blowingUp(fresh,when),'blowing '+when.toISOString());
  for(const min of [0,20000,100000])same(viralVideos({posts:stored,discovered:[],youtube:[]},when,168,min),viralVideos({posts:fresh,discovered:[],youtube:[]},when,168,min),`viral ${min} ${when.toISOString()}`);
  blowing+=blowingUp(stored,when).filter(b=>b.times!==null).length;viral+=viralVideos({posts:stored,discovered:[],youtube:[]},when,168,0).length;
  assert.ok(D.counter.bytes<total/4,`hot read ${D.counter.bytes} of ${total} payload chars`);
 }
 assert.ok(blowing>5&&viral>20,'the fixture must put posts in the window with a usual pace');
});

test('link lookup: a pasted link finds the same collected post as the full-table substring scan',async()=>{
 const D=seedDb(raw);
 const fetchBefore=globalThis.fetch;globalThis.fetch=()=>{throw new Error('no network in this test');};
 try{
  let found=0;
  for(const p of raw.filter(p=>p.platform==='Instagram'&&p.url)){
   const code=p.url.split('/p/')[1].replace(/\/$/,'');
   const old=D.sql.prepare('SELECT id,payload FROM posts WHERE instr(url,?)>0 LIMIT 1').get('/'+code+'/');
   if(!old||!JSON.parse(old.payload).transcript)continue;
   const r=await lookupLink(D.db,{},`https://www.instagram.com/reel/${code}/`,{sponsored:()=>null,beats:()=>[]});
   assert.equal(r.source,'library',code);assert.equal(r.post.id,old.id,code);found++;
  }
  assert.ok(found>10,'some links matched');
  const miss=await lookupLink(D.db,{},'https://www.instagram.com/reel/NOPE123/',{sponsored:()=>null,beats:()=>[]});
  assert.equal(miss.post,null);assert.match(miss.error,/APIFY_TOKEN/);
 }finally{globalThis.fetch=fetchBefore;}
});
