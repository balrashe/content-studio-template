// The agent views read a selected slice of the posts table instead of all of it (Worker error 1102 came from
// parsing every payload per request). Each test builds one fixture, runs the old whole-table path (compute over
// every post) and the new selective path, and requires byte-identical output.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){if(url.endsWith('.json')&&url.includes('/config/'))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};return next(url,context);}});
const A=await import('../lib/agent-api.ts');
const B=await import('../lib/agent-brief.ts');
const {compute,inWindow:modelInWindow}=await import('../lib/model.ts');
const {rosterFor}=await import('../lib/sources.ts');
const {inputHash}=await import('../lib/jev.ts');

const DAY=86400000,now=new Date(Date.UTC(2026,10,7,16)),at=d=>new Date(now.getTime()-d*DAY).toISOString();

/** In-memory D1 over the real migrations. `bytes` counts payload text that came back, the thing that costs the Worker. */
function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 const counter={bytes:0};
 const statement=(query,values)=>({
  async all(){const results=sql.prepare(query).all(...values);for(const r of results)if(typeof r.payload==='string')counter.bytes+=r.payload.length;return {results};},
  async first(){return sql.prepare(query).get(...values)??null;}
 });
 const db={prepare(query){return {bind(...values){return statement(query,values);},...statement(query,[])};},async batch(statements){return Promise.all(statements.map(s=>s.all()));}};
 return {db,sql,counter};
}

let seed=7;
const rand=()=>{seed=(seed*1664525+1013904223)%4294967296;return seed/4294967296;};
const script='Your door squeaks every morning and you have no idea why. The routine is called the Candle Rub and it is completely free. Rub wax along each hinge pin and swing the door ten times. Comment hinge and I will send the checklist.';
const cues=script.split('. ').map((t,i)=>({start:i*5,end:i*5+5,text:t.endsWith('.')?t:t+'.'}));
const base={platform:'Instagram',own:false,url:null,views:null,likes:null,comments:null,saves:null,hook:null,hook_source:null,transcript:null,transcript_source:null,transcript_segments:[],format_class:'other',cta_type:null,cta_keyword:null,theme:null,theme_tags:[],human_reviewed:false,duration:30,on_screen:null,beats:[],beats_source:null,why:null,sponsored:false,sponsored_reason:null,missing_reason:null,example:false,observed_at:at(0),baseline:null,baseline_n:0,views_vs_floor:null,is_outlier:null};
const junk=n=>({blob:'z'.repeat(n),nested:Array.from({length:20},(_,i)=>({i,t:'q'.repeat(50)}))});

/**
 * Eight competitor accounts with 70 posts each over 200 days: tied publish times, paid posts, posts with no view count,
 * outliers with transcripts, and `raw` carrying several KB of fields no view reads. Plus your own posts with OneUp stats.
 */
function world(){
 const out=[];
 const platforms=['Instagram','TikTok'];
 for(let c=0;c<8;c++){
  const platform=platforms[c%2],account_id='creator'+c+'-'+platform;
  for(let i=0;i<70;i++){
   const hit=i%17===3,age=(i%35)*5+(i<35?1:0)+c%3;
   out.push({...base,id:account_id+'-p'+i,account_id,platform,creator:'creator'+c,published_at:at(age),views:i%11===5?null:Math.round((hit?9:1)*(8000+rand()*4000)),
    comments:100+Math.round(rand()*50),sponsored:i%13===7,sponsored_reason:i%13===7?'Paid partnership':null,url:i%29===0?null:`https://www.instagram.com/p/${account_id}${i}/`,
    transcript:hit?script:null,transcript_source:hit?'apify-instagram':null,transcript_segments:hit?cues:[],
    raw:{caption:'caption '+account_id+i,...junk(3000)}});
  }
 }
 // One heavy-tailed creator posting every other day, so many posts sit near the 3x line: a post pulled in only as someone's
 // baseline sees an incomplete history in the subset and must never be mistaken for a candidate there.
 for(let c=9;c<15;c++)for(let i=0;i<60+c*3;i++){
  const account_id='creator'+c+'-TikTok';
  out.push({...base,id:account_id+'-p'+i,account_id,platform:'TikTok',creator:'creator'+c,published_at:at(i*(1+c%3)+0.2),views:Math.round(2000*Math.exp(rand()*3)),comments:50,
   transcript:script,transcript_source:'apify-tiktok',transcript_segments:cues,raw:{caption:'heavy '+i,...junk(500)}});
 }
 for(let i=0;i<60;i++){
  const platform=platforms[i%2],account_id='your_handle-'+platform;
  out.push({...base,id:'own'+i,account_id,platform,creator:'your_handle',own:true,published_at:at(i*2+0.3),views:i%9===4?null:Math.round(300+rand()*6000),likes:20,comments:3,saves:i%3?null:5,
   format_class:i%4?'talking head':'list',cta_type:i%5?'none':'keyword_comment',duration:20+i%40,transcript:i%2?script:null,transcript_segments:i%2?cues:[],
   raw:{caption:'own caption '+i,description:i%7?undefined:'desc',oneup:{stats:{shares:i%6?i:undefined}},...junk(3000)}});
 }
 // Two example rows, which every view must ignore, and a competitor with a jev label that matches its inputs.
 out.push({...base,id:'example-1',account_id:'example-creator-Instagram',creator:'Example creator',example:true,published_at:at(1),views:5000,baseline:5000,baseline_n:12,raw:{example:true}});
 out.push({...base,id:'example-own',account_id:'your_handle-Instagram',own:true,creator:'your_handle',example:true,published_at:at(2),views:4800,raw:{example:true}});
 const labelled=out.find(p=>p.id==='creator0-Instagram-p3');
 labelled.jev={v:undefined,hash:'',creative:'screen_demo',creative_confidence:0.9,niche_fit:1};
 return out;
}

/** Same rows in the same order as the old path read them (payload, table order). */
function seedDb(posts){
 const d=database();
 const ins=d.sql.prepare('INSERT INTO posts (id,account_id,published_at,url,format_class,payload) VALUES (?,?,?,?,?,?)');
 for(const p of posts)ins.run(p.id,p.account_id,p.published_at,p.url??'',p.format_class,JSON.stringify(p));
 return d;
}
const oldPosts=posts=>compute(posts.map(p=>JSON.parse(JSON.stringify(p))));
const same=(a,b,label)=>assert.equal(JSON.stringify(b),JSON.stringify(a),label);

const raw=world();
{ // give the label a real version/hash so currentLabel() resolves it and the caption tier must preserve the hash inputs
 const {LABEL_VERSION}=await import('../lib/jev.ts');
 const p=raw.find(x=>x.id==='creator0-Instagram-p3');p.jev.v=LABEL_VERSION;p.jev.hash=inputHash(p);
}
const D=seedDb(raw);
const all=oldPosts(raw);

test('own view: identical to the whole-table path for every window, and reads only the window',async()=>{
 for(const days of [7,14,30,90]){
  D.counter.bytes=0;
  const fresh=await A.readOwnPosts(D.db,days,now);
  same(A.ownView(all,days,now),A.ownView(fresh,days,now),'own '+days);
  assert.ok(fresh.length>0);
  assert.ok(fresh.every(p=>p.own),'own posts only');
  if(days===7)assert.ok(D.counter.bytes<raw.reduce((s,p)=>s+JSON.stringify(p).length,0)/4,'a 7 day own read parses a fraction of the table');
 }
 assert.ok(A.ownView(await A.readOwnPosts(D.db,30,now),30,now).posts.some(p=>p.shares!==null),'shares come through from raw.oneup');
});

test('competitors view: identical, and never loads a payload',async()=>{
 D.counter.bytes=0;
 same(await A.competitorsView(D.db,all),await A.competitorsView(D.db),'competitors');
 assert.equal(D.counter.bytes,0,'the watchlist view reads the payload-free index only');
});

test('queue view: identical, including vs_creator_median from baseline posts outside the window',async()=>{
 const pick=['creator1-TikTok-p3','creator3-TikTok-p20','creator0-Instagram-p3','own5','example-1','not-a-post-id'];
 for(const [i,id] of pick.entries())D.sql.prepare('INSERT INTO remake_queue (post_id,status,updated_at) VALUES (?,?,?)').run(id,i%2?'saved':'queued',at(i));
 D.counter.bytes=0;
 const fresh=await A.queueView(D.db);
 const whole=D.counter.bytes;
 same(await A.queueView(D.db,all),fresh,'queue');
 assert.equal(fresh.queue.length,pick.length);
 const total=raw.reduce((s,p)=>s+JSON.stringify(p).length,0);
 assert.ok(whole<total/2,`queue read ${whole} of ${total} payload chars`);
});

test('audit view: identical for every scope and window, at a fraction of the payload',async()=>{
 const roster=await rosterFor(D.db);
 for(const scope of ['own','competitors','all'])for(const days of [7,14,30,60,90]){
  same(B.auditView(all,roster,{days,scope,now}),await B.readAudit(D.db,days,scope,now),`audit ${scope} ${days}`);
 }
 D.counter.bytes=0;await B.readAudit(D.db,7,'all',now);
 const total=raw.reduce((s,p)=>s+JSON.stringify(p).length,0);
 assert.ok(D.counter.bytes<total/2,`7 day audit read ${D.counter.bytes} of ${total} payload chars`);
});

test('brief view: identical keepers, pending, skipped, avoid list and own recap, with and without film-list rows',async()=>{
 const film=()=>new Map(D.sql.prepare('SELECT post_id,status FROM remake_queue').all().map(r=>[r.post_id,r.status]));
 let keepers=0;
 const check=async(label)=>{
  for(const days of [7,14,30,90])for(const limit of [1,4]){
   const old=B.briefView(all,{days,limit,status:film(),now});
   keepers+=old.keepers.length;
   same(old,await B.readBrief(D.db,days,limit,now),`brief ${label} ${days}/${limit}`);
  }
 };
 await check('queue as left by the queue test');
 D.sql.prepare("UPDATE remake_queue SET status='published' WHERE post_id='creator0-Instagram-p3'").run();
 D.sql.prepare("INSERT INTO remake_queue (post_id,status,updated_at) VALUES ('creator2-Instagram-p3','removed',?)").run(at(0));
 await check('published and removed rows');
 assert.ok(keepers>0,'the fixture must produce keepers or this proves nothing');
 const fresh=await B.readBrief(D.db,30,4,now);
 assert.ok(!fresh.keepers.some(k=>k.id==='creator0-Instagram-p3'),'a published post is not offered again');
 D.counter.bytes=0;await B.readBrief(D.db,7,4,now);
 const total=raw.reduce((s,p)=>s+JSON.stringify(p).length,0);
 assert.ok(D.counter.bytes<total/2,`brief read ${D.counter.bytes} of ${total} payload chars`);
});

test('planPosts adds exactly the 12 baseline posts compute() would read, in table order',()=>{
 const meta=[];
 for(let i=0;i<30;i++)meta.push({rid:i+1,ts:Date.parse(at(30-i)),id:'a'+i,account_id:'a',platform:'Instagram',creator:'a',own:false,example:false,sponsored:i%5===0,published_at:at(30-i),views:i%7===0?null:1000+i});
 const target=meta[29],plan=A.planPosts(meta,m=>m.id===target.id?'full':null);
 const expected=meta.slice(0,29).filter(x=>x.views!==null&&!x.sponsored).reverse().slice(0,12).map(x=>x.rid);
 assert.deepEqual([...plan.keys()].filter(r=>r!==target.rid).sort((a,b)=>a-b),expected.sort((a,b)=>a-b));
 assert.equal(plan.get(target.rid),'full');
 assert.ok([...plan].filter(([r])=>r!==target.rid).every(([,t])=>t==='bare'));
 const own=A.planPosts([{...meta[0],own:true}],()=>'full');
 assert.equal(own.size,1,'own posts pull no baseline');
});

test('brief: a post fetched only as someone else\'s baseline is never mistaken for a candidate',async()=>{
 // X (age 5, true multiple 2.67x) is a baseline post of T and sits where another target's (U) baseline posts also reach it.
 // In the subset X sees a different, shorter-history window whose median is lower, which would read as 5x and make X a candidate.
 const v=age=>age===1||age===20?100000:age===5?4000:age>=6&&age<=9?800:age>=10&&age<=17?1500:age>=21&&age<=24?500:1000;
 const posts=Array.from({length:45},(_,i)=>({...base,id:'z-p'+(i+1),account_id:'zz-Instagram',creator:'zz',published_at:at(i+1),views:v(i+1),comments:10,url:'https://www.instagram.com/p/z'+(i+1)+'/',transcript:script,transcript_segments:cues,raw:{caption:'z'+i}}));
 const d=seedDb(posts),full=oldPosts(posts);
 assert.ok(full.find(p=>p.id==='z-p5').views_vs_floor<3,'X is not an outlier on the whole table');
 for(const days of [14,30,90])same(B.briefView(full,{days,limit:4,status:new Map(),now}),await B.readBrief(d.db,days,4,now),'brief '+days);
 const sub=await A.readPlanned(d.db,A.planPosts(await A.readMeta(d.db),(m)=>m.id==='z-p1'||m.id==='z-p20'?'full':null));
 assert.ok(sub.find(p=>p.id==='z-p5').views_vs_floor===null,'a baseline-only post carries no ratio, because its own history is not loaded');
});

test('the cached-formatter inWindow agrees with model.ts inWindow, including studio time day edges and DST',()=>{
 let n=0;
 for(const nowIso of ['2026-11-07T16:00:00Z','2026-11-07T04:59:59Z','2026-11-01T05:30:00Z','2026-03-08T07:30:00Z','2026-03-09T03:59:59Z'])
  for(const days of [1,2,7,30]){
   const at0=new Date(nowIso);
   for(let h=-24*(days+3);h<=48;h+=0.5){
    const published_at=new Date(at0.getTime()+h*3600000).toISOString();
    assert.equal(A.inWindow({published_at},days,at0),modelInWindow({published_at},days,at0),`${nowIso} ${days}d ${published_at}`);n++;
   }
  }
 assert.ok(n>2000);
});

test('ratioOf from the index equals compute()\'s views_vs_floor for every post',async()=>{
 const meta=await A.readMeta(D.db),groups=A.groupMeta(meta);
 assert.equal(meta.length,all.length);
 meta.forEach((m,i)=>{if(!m.own&&!m.example)assert.equal(A.ratioOf(m,groups),all[i].views_vs_floor,m.id);});
});

test('decode view: the window and the label coverage built selectively equal the whole-table inputs',async()=>{
 const {weeklyDecodes}=await import('../lib/decode-weekly.ts');
 const {readOutside,readOutsideHealth}=await import('../lib/decode-outside.ts');
 // Make label coverage interesting: a few labelled posts, one whose text changed after labelling.
 const {LABEL_VERSION}=await import('../lib/jev.ts');
 const d=seedDb(raw.map((p,i)=>{
  if(p.own||p.example||i%3)return p;
  const q=JSON.parse(JSON.stringify(p));q.jev={v:LABEL_VERSION,hash:inputHash(q),creative:'screen_demo',creative_confidence:0.9,niche_fit:1,model:'m'};
  if(i%9===0)q.transcript=(q.transcript??'')+' edited after labelling';
  return q;
 }));
 const rows=d.sql.prepare('SELECT payload FROM posts').all().map(r=>JSON.parse(r.payload)),whole=compute(rows);
 for(const days of [7,14,30])for(const at of [now,new Date(now.getTime()-25*DAY)]){
  const shared=await Promise.all([weeklyDecodes(d.db),A.firstSeenSince(d.db,new Date(at.getTime()-72*3600000).toISOString()),readOutside(d.db,{now:at}),readOutsideHealth(d.db)]);
  const [weeks,first,outside,outsideHealth]=shared;
  const meta=await A.readMeta(d.db);
  const planned=await A.readPlanned(d.db,A.planPosts(meta,m=>!m.example&&A.windowed(m,days,at)?'caption':null));
  const fresh=await A.shapeDecode(d.db,days,at,{planned,healthPosts:await A.readLabelStubs(d.db),weeks,first,outside,outsideHealth});
  const old=await A.shapeDecode(d.db,days,at,{planned:whole,healthPosts:whole,weeks,first,outside,outsideHealth});
  same(old,fresh,`decode ${days}`);
  assert.ok(fresh.summary.videos>0);
 }
 const health=(await A.shapeDecode(d.db,14,now,{planned:whole,healthPosts:whole,weeks:[],first:{},outside:[],outsideHealth:null})).label_health.posts;
 assert.ok(health.labelled_current>0&&health.backlog>0,'coverage fixture has both labelled and stale posts');
 d.counter.bytes=0;await A.decodeView(d.db,7,now);
 const total=raw.reduce((s,p)=>s+JSON.stringify(p).length,0);
 assert.ok(d.counter.bytes<total/2,`decode read ${d.counter.bytes} of ${total} payload chars`);
});
