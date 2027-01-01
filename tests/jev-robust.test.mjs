// Jev calls made robust (lane W5): stored labels stay current, failures are remembered with backoff
// and a give-up state, every call has its own timeout, unknown cost is null and never $0, a label
// whose write lost a race is kept when the text Jev read is unchanged, and the remake questions are
// built but off. Every request goes to an injected fetch; nothing here reaches TypeSafe.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){
 if(url.endsWith('.json')&&url.includes('/config/'))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};
 return next(url,context);
}});

const J=await import('../lib/jev.ts');
const L=await import('../lib/jev-labels.ts');
const H=await import('../lib/hot-now.ts');
const O=await import('../lib/decode-outside.ts');
const R=await import('../lib/jev-remake.ts');
const {toLabelRow,LABEL_ROWS_SQL}=await import('../lib/label-rows.ts');

function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 const log={batches:0,statements:[]};
 const statement=(query,values)=>({bind(...v){return statement(query,v);},async all(){log.statements.push(query);return {results:sql.prepare(query).all(...values)};},async first(){log.statements.push(query);return sql.prepare(query).get(...values)??null;},async run(){return this.runSync();},runSync(){log.statements.push(query);const r=sql.prepare(query).run(...values);return {meta:{changes:Number(r.changes)}};}});
 const db={prepare:q=>statement(q,[]),async batch(list){log.batches++;sql.exec('BEGIN');try{const out=list.map(s=>s.runSync());sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 return {db,sql,log};
}

const post=(over={})=>({
 id:'instagram:1',account_id:'x-Instagram',creator:'someone',platform:'Instagram',own:false,example:false,
 published_at:'2026-11-10T12:00:00.000Z',url:'https://www.instagram.com/p/1/',views:90000,likes:10,comments:1,saves:null,
 hook:null,hook_source:null,transcript:null,transcript_source:null,transcript_segments:[],format_class:'comment-gate',
 cta_type:null,cta_keyword:null,theme:null,theme_tags:[],human_reviewed:false,duration:30,
 on_screen:null,beats:[],beats_source:null,why:null,sponsored:false,sponsored_reason:null,missing_reason:null,
 baseline:null,baseline_n:0,views_vs_floor:null,is_outlier:null,observed_at:'2026-11-10T12:00:00.000Z',
 raw:{caption:'5 tools that feel almost illegal to own'},...over});
const putPost=(sql,p)=>sql.prepare('INSERT INTO posts (id,account_id,published_at,url,format_class,payload) VALUES (?,?,?,?,?,?)').run(p.id,p.account_id,p.published_at,p.url??'',p.format_class,JSON.stringify(p));
const payloadOf=(sql,id)=>JSON.parse(sql.prepare('SELECT payload FROM posts WHERE id=?').get(id).payload);
const answer=(over={},usage={input_tokens:400})=>({model:'jev-test',answers:{
 theme:{type:'choice',choice:'ai-tools',confidence:0.9},visual:{type:'choice',choice:'screen',confidence:0.9},structure:{type:'choice',choice:'list',confidence:0.9},
 niche_fit:{type:'noul',noul:0.8},creative:{type:'choice',choice:'save_these',confidence:0.9},comment_gate:{type:'noul',noul:0.1},...over},...(usage?{usage}:{})});
const T0=new Date('2026-11-13T10:00:00Z');
const at=h=>new Date(T0.getTime()+h*3600000);

/* ------------------------------------------------ nothing stored goes stale */

test('Labels stored before this lane are still current: post, Hot now and outside hashes and questions are byte-for-byte the same',async()=>{
 // Golden values computed on origin/main (3144e81) before any W5 change. If one of these moves, every
 // stored label of that kind reads as stale and the next runs re-bill the whole library.
 const p={platform:'Instagram',raw:{caption:'5 pans that replace a whole kitchen #ai'},theme_tags:['ai','tools'],transcript:'Here are five pans you need. Number one.',duration:42};
 assert.equal(J.LABEL_VERSION,2);
 assert.equal(J.inputHash(p),'6b3ab2ba');
 assert.equal(J.hashOf(J.QUESTIONS),'2cb4dea4','post questions unchanged');
 const stored={...post(),...p,jev:{v:2,hash:'6b3ab2ba',model:'jev-1.13.0',theme_id:'ai-tools',theme_confidence:0.9,visual:'screen',visual_confidence:0.9,structure:'list',structure_confidence:0.9,niche_fit:0.9,creative:'save_these',creative_confidence:0.9,comment_gate:0.1,input_tokens:400,labeled_at:'2026-10-08T13:00:00.000Z'}};
 assert.equal(J.needsLabel(stored),false);
 assert.notEqual(J.jevFit(stored),null);
 assert.equal(J.applyJev(stored).format_class,'list');
 // The projected row the cron reads agrees.
 const {sql}=database();putPost(sql,stored);
 const row=toLabelRow(sql.prepare(LABEL_ROWS_SQL).get());
 assert.deepEqual([row.readable,row.current],[true,true]);

 const item={id:'hn:1',source:'hn',channel:'Hacker News front page',title:'Critical gate latch lets foxes in',url:'https://x',discussion_url:null,publisher:null,snippet:null,published_at:'2026-10-12T10:00:00Z',score:10,comments:1,rank:1,of:1};
 // Hot now moved on purpose on 2026-11-13 (owner review): the niche question now admits major AI-industry news, so
 // HOT_VERSION went 1 to 2 and every stored Hot now score is asked once more, at most jev_cap_per_run a run. The
 // old golden values were v1, hash 02bb7bba, questions 61c76776; a v1 score must now read as stale.
 assert.equal(H.HOT_VERSION,2);
 assert.equal(H.hotHash(item),'d6ee8045');
 assert.equal(J.hashOf(H.HOT_QUESTIONS),'fd6baf1a','Hot now questions unchanged since their last deliberate change (the hash covers the text, including the handle)');
 assert.equal(H.needsScore(item,{v:2,hash:'d6ee8045'}),false);
 assert.equal(H.needsScore(item,{v:1,hash:'02bb7bba'}),true,'a score from the old wording is never mixed with new ones');

 const vid={platform:'YouTube',text:'I tried every bike pump\nhere is the winner'};
 assert.equal(O.OUTSIDE_LABEL_VERSION,2,'starts at the post version every stored outside label was written under');
 assert.equal(O.outsideHash(vid),'19c627bc');
 assert.equal(J.hashOf(O.OUTSIDE_QUESTIONS),'d22b94b1','outside questions unchanged');
});

test('An outside label stored under the shared version still reads as a label after the split',async()=>{
 const {db,sql}=database();const now=new Date('2026-10-12T16:00:00Z');
 sql.prepare("INSERT INTO discovered_posts (id,platform,handle,url,published_at,first_seen_at,last_seen_at,observed_at,views,likes,comments,caption,search_term,search_kind,actor,sponsored,payload) VALUES ('tiktok:1','TikTok','stranger','https://www.tiktok.com/@stranger/video/1','2026-10-11T12:00:00.000Z','2026-10-12T13:00:00.000Z','2026-10-12T13:00:00.000Z','2026-10-12T13:00:00.000Z',300000,20000,100,'Stop watering a lawn like this','vibecoding','hashtag','a',0,'{}')").run();
 // Exactly what main wrote: v is the post LABEL_VERSION of the day (2), hash over {v:2,state}.
 const hash=J.hashOf({v:2,state:{platform:'TikTok',caption:'Stop watering a lawn like this',hashtags:[],transcript:null,duration_seconds:null}});
 sql.prepare('INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?)').run('tiktok:1',hash,JSON.stringify({v:2,hash,model:'jev-test',creative:'save_these',creative_confidence:0.9,niche_fit:0.8,comment_gate:0.1,input_tokens:300,labeled_at:'2026-10-12T14:00:00Z'}),'2026-10-12T14:00:00Z');
 const list=await O.readOutside(db,{now,known:async()=>({ids:new Set(),urls:new Set()})});
 assert.equal(list.find(v=>v.id==='tiktok:1').label.creative,'save_these');
 let asked=0;
 // With the deep decode off, as before 2026-11-15, the stored label is all a video needs: nothing is asked.
 const run=await O.labelOutside(db,{TYPESAFE_API_KEY:'k'},{now,cap:20,cfg:O.readOutsideConfig({deep:{enabled:false}}),known:async()=>({ids:new Set(),urls:new Set()}),fetcher:async()=>{asked++;throw new Error('must not be asked');}});
 assert.deepEqual([asked,run.labeled,run.remaining],[0,0,0],'nothing re-billed');
 // With it on, the video is asked once, and only the deep questions: its three label questions are not sent again.
 const keys=[];
 const deep=await O.labelOutside(db,{TYPESAFE_API_KEY:'k'},{now,cap:20,known:async()=>({ids:new Set(),urls:new Set()}),fetcher:async(url,init)=>{keys.push(Object.keys(JSON.parse(init.body).questions));
  return Response.json({model:'m',answers:{ai_tech:{type:'noul',noul:0.9},english:{type:'noul',noul:0.9},talking_head:{type:'noul',noul:0.8},skit:{type:'noul',noul:0.1},hook_type:{type:'choice',choice:'enemy_kill',confidence:0.8},dropoff_risk:{type:'choice',choice:'cannot_tell',confidence:0.9},remake_fit:{type:'noul',noul:0.7},owner_relevance:{type:'noul',noul:0.8}},usage:{input_tokens:5}});}});
 assert.deepEqual([keys.length,deep.labeled,deep.deep_labeled,keys[0].includes('creative')],[1,1,1,false]);
 assert.equal(JSON.parse(sql.prepare("SELECT label FROM outside_labels WHERE id='tiktok:1'").get().label).labeled_at,'2026-10-12T14:00:00Z','the stored outside label is untouched');
});

/* ------------------------------------------------ shared pieces */

test('One currency check: version and hash must both match',()=>{
 assert.equal(J.isCurrent({v:2,hash:'a'},2,'a'),true);
 assert.equal(J.isCurrent({v:1,hash:'a'},2,'a'),false);
 assert.equal(J.isCurrent({v:2,hash:'b'},2,'a'),false);
 assert.equal(J.isCurrent(null,2,'a'),false);
 assert.equal(J.isCurrent({failure:true},2,'a'),false);
});

test('The pool keeps a fixed number in flight and keeps each outcome on its own',async()=>{
 let live=0,peak=0;
 const out=await J.pool([1,2,3,4,5,6,7],3,async n=>{live++;peak=Math.max(peak,live);await new Promise(r=>setTimeout(r,5));live--;if(n===4)throw new Error('four');return n*2;});
 assert.equal(peak,3);
 assert.deepEqual(out.map(o=>o.ok?o.value:o.error.message),[2,4,6,'four',10,12,14]);
 assert.deepEqual(await J.pool([],5,async()=>1),[]);
});

test('Each call has its own timeout, so one hung request cannot eat the run, and a timeout is transient',async()=>{
 const hang=(url,init)=>new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason)));
 const started=Date.now();
 // AbortSignal.timeout does not keep Node running by itself, so hold it open while the fake request hangs.
 const alive=setInterval(()=>{},1000);
 const e=await J.askJev({},'k',{fetcher:hang,timeoutMs:50}).catch(x=>x).finally(()=>clearInterval(alive));
 assert.ok(Date.now()-started<2000);
 assert.ok(e instanceof J.JevError);
 assert.match(e.message,/timed out after/);
 assert.equal(e.transient,true);
 // The run's own budget still stops everything, and a spent budget asks nothing.
 const run=new AbortController();run.abort();let asked=0;
 await assert.rejects(J.askJev({},'k',{fetcher:async()=>{asked++;return Response.json(answer());},signal:run.signal}),/budget ran out/);
 assert.equal(asked,0);
});

test('Failures are classified: a bad answer or 400/422 is about the item, rate limits, 5xx, 401 and network are not',async()=>{
 const status=s=>async()=>new Response('{}',{status:s});
 for(const [s,transient] of [[400,false],[422,false],[401,true],[403,true],[429,true],[503,true]]){
  const e=await J.askJev({},'k',{fetcher:status(s),retries:0}).catch(x=>x);
  assert.equal(e.transient,transient,String(s));
 }
 const e=await J.labelPost(post(),'k',{fetcher:async()=>Response.json({model:'m',answers:{},usage:{input_tokens:77}})}).catch(x=>x);
 assert.equal(e.transient,false);
 assert.equal(J.billedTokens(e),77,'a bad answer was still billed, and its tokens are kept');
 assert.equal(J.isTransient(new TypeError('fetch failed')),true);
});

test('Backoff: 6h then 24h after answer failures, given up on the third; transient failures back off but never give up',()=>{
 let f=null;
 f=J.nextFailure(f,'h1',J.badShape(),T0);assert.deepEqual([f.attempts,f.next_at],[1,at(6).toISOString()]);
 assert.equal(J.failureState(f,'h1',at(5)),'waiting');assert.equal(J.failureState(f,'h1',at(6)),'ready');
 f=J.nextFailure(f,'h1',J.badShape(),at(6));assert.deepEqual([f.attempts,f.next_at],[2,at(30).toISOString()]);
 f=J.nextFailure(f,'h1',J.badShape(),at(30));assert.deepEqual([f.attempts,f.next_at],[3,null]);
 assert.equal(J.failureState(f,'h1',at(1000)),'given_up');
 assert.equal(J.failureState(f,'h2',at(31)),'ready','changed input gets a fresh try');
 assert.equal(J.nextFailure(f,'h2',J.badShape(),at(31)).attempts,1,'and a fresh count');
 let t=null;const hours=[];
 for(let i=0;i<8;i++){t=J.nextFailure(t,'h',new J.JevError('Jev HTTP 503',true),T0);hours.push((Date.parse(t.next_at)-T0.getTime())/3600000);}
 assert.deepEqual(hours,[1,2,4,6,6,6,6,6]);
 assert.deepEqual([t.attempts,t.transient],[0,8]);
});

test('Unknown cost is null, never $0, and totals say "at least"',async()=>{
 const l=await J.labelPost(post(),'k',{fetcher:async()=>Response.json(answer({},null))});
 assert.equal(l.input_tokens,null);
 assert.deepEqual(J.costTotal([400,null,100]),{input_tokens:500,cost_usd:J.costOf(500),unknown_cost_calls:1});
 assert.equal(J.costText({cost_usd:0.00002,unknown_cost_calls:1}),'at least $0.00002, 1 call with unknown cost');
 assert.equal(J.costText({cost_usd:0.00002,unknown_cost_calls:0}),'$0.00002');
 const item={id:'hn:2',source:'hn',channel:'c',title:'t',url:'u',discussion_url:null,publisher:null,snippet:null,published_at:'2026-11-13T09:00:00Z',score:1,comments:0,rank:1,of:1};
 const s=await H.scoreItem(item,'k',{fetcher:async()=>Response.json({model:'m',answers:{in_niche:{type:'noul',noul:0.9},short_video:{type:'noul',noul:0.9},theme:{type:'choice',choice:'security',confidence:0.9}}})});
 assert.equal(s.input_tokens,null);
});

/* ------------------------------------------------ posts */

test('A post Jev keeps failing on backs off, is given up after three bad answers, stops taking a slot, and is asked again when its text changes',async()=>{
 const {db,sql}=database();
 putPost(sql,post({id:'bad',published_at:'2026-11-12T00:00:00Z'}));putPost(sql,post({id:'good',published_at:'2026-11-11T00:00:00Z',raw:{caption:'How slugs find lettuce'}}));
 const asked=[];
 const fetcher=async(url,init)=>{const b=JSON.parse(init.body);asked.push(b.state.caption);return b.state.caption.includes('illegal')?Response.json({model:'m',answers:{theme:{type:'choice'}},usage:{input_tokens:50}}):Response.json(answer());};
 const env={TYPESAFE_API_KEY:'k'};
 // limit 1: before this lane the newest (failing) post took the only slot every hour, forever.
 let r=await L.labelBacklog(db,env,{now:T0,fetcher,limit:1});
 assert.deepEqual([r.labeled,r.failed,r.given_up,r.input_tokens],[0,1,0,50],'the bad answer was billed and is counted');
 r=await L.labelBacklog(db,env,{now:at(1),fetcher,limit:1});
 assert.deepEqual([r.labeled,r.waiting,asked.at(-1)],[1,1,'How slugs find lettuce'],'the failing post waits; the next one gets the slot');
 await L.labelBacklog(db,env,{now:at(6),fetcher,limit:1});
 r=await L.labelBacklog(db,env,{now:at(30),fetcher,limit:1});
 assert.deepEqual([r.failed,r.given_up,r.remaining],[1,1,0],'third bad answer: given up, and not counted as waiting');
 const book=JSON.parse(sql.prepare('SELECT detail FROM daily_jobs WHERE id=?').get(J.failuresId('posts')).detail);
 assert.deepEqual([book.bad.attempts,book.bad.next_at,book.bad.hash],[3,null,J.inputHash(post({id:'bad'}))]);
 const before=asked.length;
 r=await L.labelBacklog(db,env,{now:at(500),fetcher,limit:1});
 assert.deepEqual([asked.length,r.given_up,r.remaining],[before,1,0],'given up: never asked again about this text');
 // The health row and the status line carry the given-up count.
 const health=L.nextHealth(null,r,at(500));
 assert.equal(health.given_up,1);
 // The caption changes: a fresh try.
 sql.prepare('UPDATE posts SET payload=? WHERE id=?').run(JSON.stringify(post({id:'bad',published_at:'2026-11-12T00:00:00Z',raw:{caption:'New caption about bike helpers'}})),'bad');
 r=await L.labelBacklog(db,env,{now:at(501),fetcher,limit:1});
 assert.deepEqual([r.labeled,r.given_up],[1,0]);
 assert.equal(JSON.parse(sql.prepare('SELECT detail FROM daily_jobs WHERE id=?').get(J.failuresId('posts')).detail).bad,undefined,'a success clears the record');
});

test('Transient failures never give a post up',async()=>{
 const d=database();putPost(d.sql,post());
 for(let h=0;h<200;h+=6){const r=await L.labelBacklog(d.db,{TYPESAFE_API_KEY:'k'},{now:at(h),fetcher:async()=>new Response('no',{status:401})});assert.equal(r.given_up,0);}
 const book=JSON.parse(d.sql.prepare('SELECT detail FROM daily_jobs WHERE id=?').get(J.failuresId('posts')).detail);
 assert.equal(book['instagram:1'].attempts,0);assert.ok(book['instagram:1'].next_at);
});

test('A label whose write lost to a views refresh is kept; one about changed text is dropped',async()=>{
 const {db,sql}=database();putPost(sql,post({id:'a'}));putPost(sql,post({id:'b',raw:{caption:'Another post entirely'}}));
 // While Jev is answering, the sync rewrites both payloads: a views change on a, a caption change on b.
 const fetcher=async()=>{
  sql.prepare('UPDATE posts SET payload=? WHERE id=?').run(JSON.stringify(post({id:'a',views:123456})),'a');
  sql.prepare('UPDATE posts SET payload=? WHERE id=?').run(JSON.stringify(post({id:'b',raw:{caption:'Rewritten caption'}})),'b');
  return Response.json(answer());};
 const r=await L.labelBacklog(db,{TYPESAFE_API_KEY:'k'},{now:T0,fetcher,concurrency:1});
 assert.deepEqual([r.labeled,r.rescued],[1,1]);
 const a=payloadOf(sql,'a');
 assert.equal(a.views,123456,'the fresh payload is kept');
 assert.equal(J.needsLabel(a),false,'and carries the paid label');
 assert.equal(payloadOf(sql,'b').jev??null,null,'a label about other text is not applied');
});

test('The health row keeps the given-up count and the run cost, and labelAndRecord returns health even when the row cannot be written',async()=>{
 const {db,sql}=database();putPost(sql,post());
 // Only the health row's upsert fails (it is the one that sets status on conflict).
 const failing={...db,prepare(q){if(/INSERT INTO daily_jobs.*DO UPDATE SET status=excluded\.status/.test(q))return {bind(){return {async run(){throw new Error('D1 write failed');}};}};return db.prepare(q);}};
 const h=await L.labelAndRecord(failing,{TYPESAFE_API_KEY:'k'},T0,{fetcher:async()=>Response.json(answer({},null))});
 assert.ok(h,'the outside labeller still learns what this run used');
 assert.deepEqual([h.labeled_last_run,h.unknown_cost_calls_last_run,h.given_up],[1,1,0]);
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM daily_jobs WHERE id='jev:health'").get().n,0);
 assert.equal(O.outsideCap(O.outsideConfig,h),Math.min(O.outsideConfig.jev_cap_per_run,L.JEV_RUN_LIMIT-1));
});

/* ------------------------------------------------ Hot now and outside */

test('A Hot now item Jev cannot answer is given up instead of taking the top slot every hour',async()=>{
 const {db,sql}=database();
 const item=(id,rank,title)=>({id,source:'hn',channel:'Hacker News front page',title,url:'https://x/'+id,discussion_url:null,publisher:null,snippet:null,published_at:'2026-11-13T09:00:00Z',score:10,comments:1,rank,of:2});
 const runAt=async h=>{const now=at(h);await H.storeItems(db,[item('hn:bad',1,'Unanswerable'),item('hn:ok',2,'Fine story')],now);return H.scoreFetched(db,{TYPESAFE_API_KEY:'k'},now.toISOString(),1,now,{fetcher:async(u,init)=>JSON.parse(init.body).state.headline==='Unanswerable'?Response.json({model:'m',answers:{}}):Response.json({model:'m',answers:{in_niche:{type:'noul',noul:0.9},short_video:{type:'noul',noul:0.9},theme:{type:'choice',choice:'security',confidence:0.9}},usage:{input_tokens:5}})});};
 let r=await runAt(0);assert.deepEqual([r.scored,r.failed,r.unknown_cost_calls],[0,1,1],'a bad answer with no usage is an unknown cost, not $0');
 r=await runAt(1);assert.deepEqual([r.scored,r.waiting],[1,1]);
 await runAt(6);r=await runAt(30);assert.equal(r.given_up,1);
 r=await runAt(40);assert.deepEqual([r.scored,r.failed,r.given_up,r.remaining],[0,0,1,0]);
 void sql;
});

test('Outside labels are written in one batch, not one statement per video',async()=>{
 const {db,sql,log}=database();const now=new Date('2026-10-12T16:00:00Z');
 for(const i of [1,2,3])sql.prepare("INSERT INTO discovered_posts (id,platform,handle,url,published_at,first_seen_at,last_seen_at,observed_at,views,likes,comments,caption,search_term,search_kind,actor,sponsored,payload) VALUES (?,'TikTok','s',?,'2026-10-11T12:00:00.000Z','2026-10-12T13:00:00.000Z','2026-10-12T13:00:00.000Z','2026-10-12T13:00:00.000Z',?,1,1,?,'t','hashtag','a',0,'{}')").run('tiktok:'+i,'https://t/'+i,1000*i,'caption '+i);
 const ok=async()=>Response.json({model:'m',answers:{creative:{type:'choice',choice:'save_these',confidence:0.9},niche_fit:{type:'noul',noul:0.8},comment_gate:{type:'noul',noul:0.1},
  ai_tech:{type:'noul',noul:0.9},english:{type:'noul',noul:0.9},talking_head:{type:'noul',noul:0.8},skit:{type:'noul',noul:0.1},hook_type:{type:'choice',choice:'enemy_kill',confidence:0.8},dropoff_risk:{type:'choice',choice:'cannot_tell',confidence:0.9},remake_fit:{type:'noul',noul:0.7},owner_relevance:{type:'noul',noul:0.8}},usage:{input_tokens:3}});
 const run=await O.labelOutside(db,{TYPESAFE_API_KEY:'k'},{now,cap:20,fetcher:ok,known:async()=>({ids:new Set(),urls:new Set()})});
 assert.equal(run.labeled,3);
 assert.equal(log.batches,1);
 // Each video's call wrote two rows, its outside label and its deep label (lib/jev-deep.ts), all in the one batch.
 assert.equal(log.statements.filter(q=>q.startsWith('INSERT INTO outside_labels')).length,6,'six statements, sent together');
 assert.equal(sql.prepare('SELECT COUNT(*) n FROM outside_labels').get().n,6);
 assert.equal(run.input_tokens,9,'a call that stored two labels is counted once');
});

/* ------------------------------------------------ remake questions, switched off */

const outlier=(over={})=>post({id:'tiktok:9',platform:'TikTok',views_vs_floor:5,transcript:'Stop watering a lawn like this. Here is a better way. Comment HOSE.',...over});

test('The remake questions are off unless JEV_REMAKE_ENABLED is exactly "1": nothing is read or asked',async()=>{
 for(const flag of [undefined,'0','true',' 1']){
  let touched=0;const db={prepare(){touched++;throw new Error('no read');},async batch(){touched++;}};
  const env={TYPESAFE_API_KEY:'k'};if(flag!==undefined)env.JEV_REMAKE_ENABLED=flag;
  const r=await R.labelRemakeCandidates(db,env,{now:T0,fetcher:async()=>{throw new Error('must not be asked');}});
  assert.deepEqual([r.ran,r.enabled,touched],[false,false,0],String(flag));
  assert.match(r.reason,/JEV_REMAKE_ENABLED/);
 }
});

test('Only remake candidates are asked: competitor outliers, organic, with a transcript, in the window',()=>{
 const yes=outlier();
 assert.equal(R.isRemakeCandidate(yes,T0),true);
 for(const no of [outlier({own:true}),outlier({example:true}),outlier({sponsored:true}),outlier({views_vs_floor:2.9}),outlier({views_vs_floor:null}),outlier({transcript:null}),outlier({transcript:'  '}),outlier({published_at:'2026-09-01T00:00:00Z'})])
  assert.equal(R.isRemakeCandidate(no,T0),false);
});

test('Switched on, remake labels get their own storage and version, and the post label and its hash are untouched',async()=>{
 const {db,sql}=database();
 const p=outlier();const labelled={...p,jev:{v:J.LABEL_VERSION,hash:J.inputHash(p),model:'m',theme_id:null,theme_confidence:0.9,visual:'screen',visual_confidence:0.9,structure:'list',structure_confidence:0.9,niche_fit:0.9,creative:'save_these',creative_confidence:0.9,comment_gate:0.1,input_tokens:1,labeled_at:'x'}};
 putPost(sql,labelled);putPost(sql,post({id:'plain'}));
 const before=sql.prepare('SELECT payload FROM posts WHERE id=?').get(p.id).payload;
 const asked=[];
 const fetcher=async(url,init)=>{const b=JSON.parse(init.body);asked.push(b);return Response.json({model:'jev-test',answers:{hook_mechanic:{type:'choice',choice:'enemy_kill',confidence:0.8},dropoff_risk:{type:'choice',choice:'mid_slump',confidence:0.7},remake_fit:{type:'noul',noul:0.9},founder_relevance:{type:'noul',noul:0.4}}});};
 const env={TYPESAFE_API_KEY:'k',JEV_REMAKE_ENABLED:'1'};
 const est=await R.estimateRemake(db,env,T0);
 assert.deepEqual([est.enabled,est.candidates,est.would_ask,est.runs_to_clear],[true,1,1,1]);
 assert.ok(est.est_input_tokens>200&&est.est_usd>0);
 const r=await R.labelRemakeCandidates(db,env,{now:T0,fetcher});
 assert.deepEqual([r.labeled,r.candidates,asked.length,r.unknown_cost_calls],[1,1,1,1]);
 assert.deepEqual(Object.keys(asked[0].questions),['hook_mechanic','dropoff_risk','remake_fit','founder_relevance']);
 assert.ok(!JSON.stringify(asked[0].state).includes('someone'),'the creator name stays out');
 assert.equal(sql.prepare('SELECT payload FROM posts WHERE id=?').get(p.id).payload,before,'the post payload, label and hash are untouched');
 const labels=await R.readRemakeLabels(db);
 const l=R.remakeLabelOf(p,labels);
 assert.deepEqual([l.hook_mechanic,l.dropoff_risk,l.remake_fit,l.v],['enemy_kill','mid_slump',0.9,R.REMAKE_LABEL_VERSION]);
 assert.equal(R.remakeLabelOf({...p,transcript:'A different script'},labels),null,'a label about another script is not used');
 // Remake rows share outside_labels but never show up as outside videos.
 assert.equal((await O.readOutside(db,{now:T0,known:async()=>({ids:new Set(),urls:new Set()})})).length,0);
 // Asked once: a second run is free.
 const again=await R.labelRemakeCandidates(db,env,{now:T0,fetcher});
 assert.deepEqual([again.labeled,asked.length],[0,1]);
 assert.equal((await R.estimateRemake(db,env,T0)).would_ask,0);
});
