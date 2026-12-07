// lib/posts-read.ts: the narrow reads the owner routes share with the agent API. Each test runs the old whole-table path
// (compute over every parsed payload) and the narrow one on the same fixture and requires identical output.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';
import {now,at,world,seedDb} from './fixtures/post-world.mjs';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){if(url.endsWith('.json')&&url.includes('/config/'))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};return next(url,context);}});
const R=await import('../lib/posts-read.ts');
const A=await import('../lib/agent-api.ts');
const {compute}=await import('../lib/model.ts');
const {remakeResearch}=await import('../lib/remake.ts');
const {researchBrief}=await import('../lib/research.ts');

const raw=world();
const D=seedDb(raw);
const all=compute(raw.map(p=>JSON.parse(JSON.stringify(p))));
const same=(a,b,label)=>assert.equal(JSON.stringify(b),JSON.stringify(a),label);
const total=raw.reduce((s,p)=>s+JSON.stringify(p).length,0);

test('agent-api re-exports the moved readers, so agent routes keep importing them unchanged',()=>{
 for(const name of ['inWindow','readMeta','groupMeta','priorsOf','ratioOf','planPosts','readPlanned','nearWindow','windowed'])assert.equal(A[name],R[name],name);
});

test('readMeta filters on the trusted columns return exactly the rows a filter over the whole index would',async()=>{
 const every=await R.readMeta(D.db);
 assert.equal(every.length,raw.length);
 same(every.filter(m=>m.id==='creator3-TikTok-p20'),await R.readMeta(D.db,{id:'creator3-TikTok-p20'}),'id');
 same(every.filter(m=>m.account_id==='creator2-Instagram'),await R.readMeta(D.db,{accountId:'creator2-Instagram'}),'account');
 const two=['creator2-Instagram','your_handle-TikTok'];
 same(every.filter(m=>two.includes(m.account_id)),await R.readMeta(D.db,{accounts:two}),'accounts');
 same(every.filter(m=>m.published_at>=at(10)),await R.readMeta(D.db,{since:at(10)}),'since');
 assert.deepEqual(await R.readMeta(D.db,{id:'no-such-post'}),[]);
 const m=every.find(x=>x.id==='creator0-Instagram-p0');
 assert.equal(m.observed_at,raw.find(p=>p.id===m.id).observed_at,'meta carries observed_at for pace maths');
});

// Every post used to be checked, which made this one test about half of `npm run test:logic` (each post recomputes research over
// the whole fixture). The old whole-table path it compares against is not a copy of deleted code: remakeResearch, researchBrief
// and compute are the shipped functions, so the comparison stays honest on a subset. The subset is fixed, not random: every 40th
// post plus each kind the readers branch on (example rows, odd `raw`, the idea-only source, own posts with and without retention,
// the first and last post of every account, an outlier and a post under 12 priors), so a failing id is the same on every run.
const sampleIds=()=>{
 const ids=new Set(all.filter((_,i)=>i%40===0).map(p=>p.id));
 for(const id of ['example-1','example-own','odd-string-raw','odd-array-raw','odd-no-raw','idea1','idea11','own3','own4','own7'])ids.add(id);
 const byAccount=new Map();for(const p of all){const list=byAccount.get(p.account_id)??[];list.push(p);byAccount.set(p.account_id,list);}
 for(const list of byAccount.values()){ids.add(list[0].id);ids.add(list[list.length-1].id);}
 return [...ids];
};

test('readPostById: the post, its remake research and its research brief equal the whole-table answers on a fixed sample covering every kind',async()=>{
 const docs=[{id:'d1',title:'Claude agents',content:'how to quiet a squeaky hinge candle rub',origin:'01_NOTES/a.md',reference_at:at(30)},{id:'v',title:'Voice',content:'voice',origin:'02_VOICE/v.md',reference_at:at(40)}];
 const byId=new Map(all.map(p=>[p.id,p]));
 let competitor=0,own=0,fullBaseline=0,ownRetention=0,ownComments=0,thin=0;
 const ids=sampleIds();
 assert.ok(ids.length>=25&&ids.length<=80,'the sample stays small: '+ids.length);
 for(const id of ids){
  const p=byId.get(id);assert.ok(p,'sample id exists: '+id);
  const one=await R.readPostById(D.db,id);
  same(p,one.post,'post '+id);
  const whole=remakeResearch(p,all);
  same(whole,remakeResearch(one.post,one.posts),'remake '+id);
  const brief=await R.readPostById(D.db,id,{withOwn:true,ownTier:'caption'});
  same(researchBrief(p,all,docs),researchBrief(brief.post,brief.posts,docs),'research '+id);
  if(p.own){own++;if(whole.own)ownRetention++;if(whole.baseline.medianComments!==null)ownComments++;}
  else{competitor++;if(whole.baseline.medianComments!==null)fullBaseline++;if(whole.baseline.priorPosts<12)thin++;}
 }
 assert.ok(competitor>=15&&own>=3,'both kinds were checked: '+competitor+' competitor, '+own+' own');
 assert.ok(ownRetention>0,'the sample exercises own retention');
 assert.ok(fullBaseline>=8,'and full 12-post baselines: '+fullBaseline);
 assert.ok(ownComments>0,'and an own post comment median');
 assert.ok(thin>0,'and a post with fewer than 12 priors');
 assert.deepEqual(await R.readPostById(D.db,'no-such-post'),{post:null,posts:[]});
});

test('readPostById reads one account for a competitor, not the table',async()=>{
 D.counter.bytes=0;D.counter.statements.length=0;
 const {post,posts}=await R.readPostById(D.db,'creator5-TikTok-p40');
 assert.equal(post.id,'creator5-TikTok-p40');
 assert.ok(posts.every(p=>p.account_id==='creator5-TikTok'),'only the account is loaded');
 assert.ok(posts.length<=13,'the post and its 12 baseline posts at most');
 assert.ok(D.counter.bytes<total/40,`read ${D.counter.bytes} of ${total} payload chars`);
 assert.ok(D.counter.statements.some(s=>/WHERE account_id=\?/.test(s)),'filtered on account_id in SQL');
});

test('readWindowMeta holds the window and the full history of every competitor account in it',async()=>{
 const every=await R.readMeta(D.db),groupsAll=R.groupMeta(every);
 for(const days of [1,7,30,90]){
  const since=now.getTime()-days*86400000,meta=await R.readWindowMeta(D.db,since),groups=R.groupMeta(meta);
  const inside=every.filter(m=>m.ts>=since&&m.ts<=now.getTime());
  for(const m of inside){
   const got=meta.find(x=>x.rid===m.rid);assert.ok(got,'window row '+m.id);
   assert.equal(R.ratioOf(got,groups),R.ratioOf(m,groupsAll),'ratio '+m.id);
  }
  assert.deepEqual(meta.map(m=>m.rid),[...meta.map(m=>m.rid)].sort((a,b)=>a-b),'table order');
 }
});

test('the list tier keeps every post the same except `raw`, which keeps only the keys the browser reads',async()=>{
 const posts=compute(await R.readListPosts(D.db));
 assert.equal(posts.length,all.length);
 const strip=p=>({...p,raw:null});
 for(const [i,p] of posts.entries())same(strip(all[i]),strip(p),'post '+p.id);
 const kept=new Set(posts.flatMap(p=>p.raw&&typeof p.raw==='object'&&!Array.isArray(p.raw)?Object.keys(p.raw):[]));
 for(const k of kept)assert.ok([...R.LIST_RAW_KEYS,'video','videoMeta','image'].includes(k),'unexpected raw key '+k);
 assert.equal(posts.find(p=>p.id==='odd-string-raw').raw,'not an object');
 assert.deepEqual(posts.find(p=>p.id==='odd-array-raw').raw,[{caption:'in an array'}]);
 assert.equal('raw' in posts.find(p=>p.id==='odd-no-raw'),false);
 const video=posts.find(p=>p.raw?.video);
 assert.deepEqual(Object.keys(video.raw.video),['cover'],'only the cover of a video object');
 assert.equal(posts.find(p=>p.raw?.isPaidPartnership!==undefined).raw.isPaidPartnership,true,'a flag keeps its JSON type');
});

test('migration 0017: the filtered reads use the new indexes rather than a table scan',async()=>{
 const plan=(sql,...binds)=>D.sql.prepare('EXPLAIN QUERY PLAN '+sql).all(...binds).map(r=>r.detail).join(' | ');
 const sqlOf=async filter=>{D.counter.statements.length=0;await R.readMeta(D.db,filter);return D.counter.statements[0];};
 assert.match(plan(await sqlOf({accountId:'a'}),'a'),/USING INDEX posts_account_published \(account_id=\?\)/);
 assert.match(plan(await sqlOf({accounts:['a','b']}),'["a","b"]'),/USING INDEX posts_account_published \(account_id=\?\)/);
 assert.match(plan(await sqlOf({since:at(7)}),at(7)),/USING INDEX posts_published \(published_at>\?\)/);
 assert.match(plan(await sqlOf({id:'x'}),'x'),/USING INDEX sqlite_autoindex_posts_1 \(id=\?\)/);
 const indexes=D.sql.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name IN ('posts_account_published','posts_published','posts_url','discovered_published')").all();
 assert.equal(indexes.length,4);
});

// readFailure was removed in W4c: its last caller, /api/search, now goes through serve() in lib/api.ts, whose missing-table
// rule (isMissingSchema) is tested in tests/api-surface.test.mjs and on the search route in tests/search.test.mjs.
test('readFailure is gone, so there is one rule for a missing table',()=>{assert.equal(R.readFailure,undefined);});
