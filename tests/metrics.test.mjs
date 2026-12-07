// One baseline, one median, one studio time clock. The legacy implementations below are copied verbatim (as JS) from the code
// they replaced, so every surface is held to the numbers it showed before the merge. Each place a number was meant to change
// has its own test stating the rule; everything else must match the oracle exactly on the shared fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';
import {now,world,seedDb} from './fixtures/post-world.mjs';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){if(url.endsWith('.json')&&url.includes('/config/'))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};return next(url,context);}});
const M=await import('../lib/model.ts');
const R=await import('../lib/posts-read.ts');
const W=await import('../lib/content-workspace/metrics.ts');
const {handoffData}=await import('../lib/content-workspace/fixtures.ts');
const {baselineOf}=await import('../lib/remake.ts');
const {dayKey}=await import('../lib/performance.ts');

/* ------------------------------------------------------------------ legacy oracles, as they were before the merge */
// The only liberty taken: the oracles share one formatter instead of building one per call, which changes nothing but time.
const STUDIO_TZ=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
const L={
 median(values){if(!values.length)return null;const s=[...values].sort((a,b)=>a-b);const m=s.length>>1;return s.length%2?s[m]:(s[m-1]+s[m])/2;},
 cwMedian(values){const measured=values.filter(n=>typeof n==='number'&&Number.isFinite(n)&&n>=0).sort((a,b)=>a-b);if(!measured.length)return null;const i=Math.floor(measured.length/2);return measured.length%2?measured[i]:(measured[i-1]+measured[i])/2;},
 /** model.ts compute(), the baseline half. */
 compute(posts){
  const groups=new Map();
  for(const p of posts){const key=p.account_id+'|'+p.example;const group=groups.get(key)??[];group.push(p);groups.set(key,group);}
  for(const group of groups.values())group.sort((a,b)=>Date.parse(b.published_at)-Date.parse(a.published_at));
  return posts.map(p=>{
   const prior=[];
   if(!p.own&&!p.example)for(const x of groups.get(p.account_id+'|'+p.example)??[]){if(x.id!==p.id&&x.views!==null&&!x.sponsored&&Date.parse(x.published_at)<Date.parse(p.published_at))prior.push(x);if(prior.length===12)break;}
   const baseline=p.own?M.floors[p.platform]??null:p.example?p.baseline:prior.length>=12?L.median(prior.map(x=>x.views)):null;
   const ratio=p.views!==null&&baseline!==null&&baseline>0?p.views/baseline:null;
   const is_outlier=p.sponsored?null:p.views===null?null:p.own?(p.views>=50000||(baseline!==null&&p.views>=baseline*3)?true:baseline===null?null:false):ratio===null?null:ratio>=3;
   return {id:p.id,baseline,baseline_n:p.own?0:p.example?p.baseline_n:prior.length,views_vs_floor:ratio,is_outlier};
  });
 },
 /** lib/remake.ts prior() and the comments median of baselineOf(). */
 remakePrior(post,posts){return posts.filter(x=>x.account_id===post.account_id&&x.id!==post.id&&!x.example&&x.views!==null&&!x.sponsored&&Date.parse(x.published_at)<Date.parse(post.published_at)).sort((a,b)=>Date.parse(b.published_at)-Date.parse(a.published_at)).slice(0,12);},
 /** lib/content-workspace/metrics.ts priorBaseline() and derivePosts(). */
 priorBaseline(post,all){
  const at=Date.parse(post.publishedAt);if(!Number.isFinite(at))return null;
  const seen=new Set();
  const prior=all.filter(p=>{if(p.id===post.id||seen.has(p.id))return false;seen.add(p.id);return p.creator===post.creator&&p.platform===post.platform&&p.own===post.own&&!p.sponsored&&p.views!==null&&Number.isFinite(p.views)&&p.views>=0&&Date.parse(p.publishedAt)<at;}).sort((a,b)=>Date.parse(b.publishedAt)-Date.parse(a.publishedAt)).slice(0,12);
  return prior.length===12?L.cwMedian(prior.map(p=>p.views)):null;
 },
 derive(data){return data.posts.map(p=>{
  const ageHours=(Date.parse(data.now)-Date.parse(p.publishedAt))/3600000;
  const baseline=data.mode==='fixture'&&p.fixtureBaseline!==undefined?p.fixtureBaseline:L.priorBaseline(p,data.posts);
  const ratio=(v,b)=>v!==null&&Number.isFinite(v)&&v>=0&&b!==null&&Number.isFinite(b)&&b>0?v/b:null;
  let multiple=p.sponsored?null:ratio(p.views,baseline);
  if(data.mode==='fixture'&&!p.sponsored&&p.fixtureMultiple!==undefined)multiple=p.fixtureMultiple;
  const bucket=p.sponsored?'set-aside':p.views===null?'no-count':!Number.isFinite(ageHours)||ageHours<0?'no-baseline':ageHours<48?'too-early':multiple===null?'no-baseline':multiple<1?'below':'above';
  return {id:p.id,baseline,multiple,bucket};
 });},
 /** model.ts inWindow() and content-workspace inWindow(); both threw or refused differently on a bad date, so only valid dates are compared. */
 inWindow(p,days,now=new Date()){const key=d=>STUDIO_TZ.format(d);const today=key(now);const start=new Date(today+'T12:00:00Z');start.setUTCDate(start.getUTCDate()-days+1);return key(new Date(p.published_at))>=key(start)&&Date.parse(p.published_at)<=now.getTime();},
 cwInWindow(post,days,now){const day=at=>STUDIO_TZ.format(new Date(at));if(!Number.isFinite(Date.parse(post.publishedAt))||Date.parse(post.publishedAt)>Date.parse(now))return false;const start=new Date(day(now)+'T12:00:00Z');start.setUTCDate(start.getUTCDate()-days+1);return day(post.publishedAt)>=start.toISOString().slice(0,10);}
};

/* ------------------------------------------------------------------ the shared fixture, as the server and the browser see it */
const raw=world();
const clone=()=>raw.map(p=>JSON.parse(JSON.stringify(p)));
const computed=M.compute(clone());
/** What provider.adaptPost() carries into a ContentPost for the baseline: the browser never sees example rows. */
const toContent=p=>({id:p.id,accountId:p.account_id,creator:p.creator,platform:p.platform,own:p.own,publishedAt:p.published_at,views:p.views,sponsored:p.sponsored,hook:'',format:p.format_class,likes:null,comments:p.comments,saves:null,missingReason:null,url:p.url,thumbnail:null,baseline:null,multiple:null,ageHours:0,bucket:'no-baseline',caption:null,transcript:[],transcriptSource:null,beats:[],why:null,themes:[],cta:null,duration:null,reviewed:null,gain:null});
const live={...handoffData,mode:'live',now:now.toISOString(),posts:raw.filter(p=>!p.example).map(toContent)};
const pick=(o,keys)=>Object.fromEntries(keys.map(k=>[k,o[k]]));

test('compute() gives every post of the fixture the same baseline, count, multiple and verdict as before',()=>{
 const want=L.compute(clone());
 assert.equal(computed.length,want.length);
 computed.forEach((p,i)=>assert.deepEqual(pick(p,['id','baseline','baseline_n','views_vs_floor','is_outlier']),want[i],p.id));
 assert.ok(computed.filter(p=>!p.own&&p.baseline!==null).length>500,'the fixture exercises many full competitor windows');
});

test('the narrow-read index gives the same ratio as compute() for every post',async()=>{
 const meta=await R.readMeta(seedDb(raw).db),groups=R.groupMeta(meta);
 const byId=new Map(computed.map(p=>[p.id,p]));
 for(const m of meta){
  assert.equal(R.ratioOf(m,groups),m.own||m.example?null:byId.get(m.id).views_vs_floor,m.id);
  const legacy=m.own||m.example?[]:L.remakePrior(raw.find(p=>p.id===m.id),raw).map(x=>x.id);
  assert.deepEqual(R.priorsOf(m,groups).map(x=>x.id),legacy,m.id);
 }
});

test('the browser derives the same baseline, multiple and bucket as before, live and fixture',()=>{
 const got=W.derivePosts(live),want=L.derive(live);
 got.forEach((p,i)=>assert.deepEqual(pick(p,['id','baseline','multiple','bucket']),want[i],p.id));
 const fixture=W.derivePosts(handoffData),fixtureWant=L.derive(handoffData);
 fixture.forEach((p,i)=>assert.deepEqual(pick(p,['id','baseline','multiple','bucket']),fixtureWant[i],p.id));
 assert.equal(W.priorBaseline(live.posts[5],live.posts),L.priorBaseline(live.posts[5],live.posts));
});

test('remake baselineOf() keeps its views median, prior count and multiple for every competitor post',()=>{
 for(const p of computed.filter(p=>!p.example)){
  const b=baselineOf(p,computed),before=L.remakePrior(p,computed);
  assert.equal(b.medianViews,p.baseline,p.id);assert.equal(b.priorPosts,p.own?0:before.length,p.id);assert.equal(b.viewsMultiple,p.views_vs_floor??(p.views!==null&&p.baseline?p.views/p.baseline:null),p.id);
 }
});

test('studio time day keys and windows match the old helpers across day edges and both DST changes',()=>{
 let n=0;
 for(const nowIso of ['2026-11-07T16:00:00Z','2026-11-07T04:59:59Z','2026-11-01T05:30:00Z','2026-11-01T06:30:00Z','2026-03-08T07:30:00Z','2026-03-09T03:59:59Z','2026-12-31T23:59:59Z'])
  for(const days of [1,2,7,14,30,90]){
   const at0=new Date(nowIso);
   for(let h=-24*(days+3);h<=48;h+=0.5){
    const published_at=new Date(at0.getTime()+h*3600000).toISOString();
    const want=L.inWindow({published_at},days,at0);
    assert.equal(M.inWindow({published_at},days,at0),want,`model ${nowIso} ${days}d ${published_at}`);
    assert.equal(R.inWindow({published_at},days,at0),want,`posts-read ${nowIso} ${days}d ${published_at}`);
    assert.equal(W.inWindow({publishedAt:published_at},days,nowIso),L.cwInWindow({publishedAt:published_at},days,nowIso),`workspace ${nowIso} ${days}d ${published_at}`);
    assert.equal(dayKey(published_at),STUDIO_TZ.format(new Date(published_at)));
    n++;
   }
  }
 assert.ok(n>5000);
});

test('selectWorkspace returns the same rows for every window and platform',()=>{
 const derived=L.derive(live);
 for(const days of [1,7,30,90])for(const platform of ['All platforms','Instagram','TikTok'])for(const section of ['overview','content','competitors']){
  const {posts}=W.selectWorkspace(live,section,days,platform);
  const want=derived.filter((p,i)=>(platform==='All platforms'||live.posts[i].platform===platform)&&L.cwInWindow(live.posts[i],days,live.now)).map(p=>p.id);
  assert.deepEqual(posts.map(p=>p.id),want,`${section} ${days} ${platform}`);
 }
});

/* ------------------------------------------------------------------ the rules this merge settled, one test each */
const X=await import('../lib/metrics.ts');
const Win=await import('../lib/window.ts');
const D=await import('../lib/content-workspace/decode.ts');

test('the server and the browser give every post the same baseline and multiple, with the own-post trend named apart',()=>{
 const client=new Map(W.derivePosts(live).map(p=>[p.id,p]));
 const trend=X.priorBaselines(computed,M.baselineInput);
 let competitors=0,own=0;
 computed.forEach((s,i)=>{
  if(s.example){assert.ok(!client.has(s.id),'example rows never reach the browser');return;}
  const c=client.get(s.id);
  if(!s.own){
   // A competitor post: one rule, the median of its account's 12 prior measured unpaid posts.
   assert.equal(c.baseline,s.baseline,s.id);
   // A paid post keeps its server ratio for the record but is set aside, never compared, in the browser.
   assert.equal(c.multiple,s.sponsored?null:s.views_vs_floor,s.id);
   competitors++;
  }else{
   // An own post: the verdict is against the supplied floor; the browser's "vs your baseline" is your own prior median.
   assert.equal(s.baseline,M.floors[s.platform]??null,s.id);
   assert.equal(c.baseline,trend[i].median,s.id);
   assert.equal(c.multiple,s.sponsored?null:X.ratio(s.views,trend[i].median),s.id);
   own++;
  }
 });
 assert.ok(competitors>800&&own===60,`${competitors} competitor and ${own} own posts compared`);
 assert.ok([...client.values()].some(c=>c.own&&c.baseline!==null),'the fixture has own posts with a full trend window');
});

test('the browser computes baselines once per loaded post list, not on every filter change',()=>{
 const a=W.derivePosts(live),b=W.derivePosts({...live,queue:[]});
 assert.equal(a,b,'a queue change keeps the same posts and reuses the result');
 assert.notEqual(W.derivePosts({...live,now:'2026-11-08T16:00:00Z'}),a,'a new clock recomputes ages');
 assert.notEqual(W.derivePosts({...live,posts:[...live.posts]}),a,'a new load recomputes');
});

test('one median: unknown values are dropped, zero and negatives are kept, and every module uses the same function',()=>{
 assert.equal(X.median([null,0,10,20,30]),15);assert.equal(X.median([undefined,NaN,Infinity]),null);assert.equal(X.median([]),null);
 assert.equal(X.median([1,2,3,4,900]),3);assert.equal(X.median([-4,2]),-1);
 for(const [name,fn] of [['model',M.median],['workspace',W.median],['decode',D.median]])assert.equal(fn,X.median,name);
});

test('a remake comment median skips posts with no comment count rather than counting them as zero',()=>{
 let checked=0;
 for(const p of computed.filter(x=>!x.own&&!x.example&&x.baseline!==null)){
  const counts=L.remakePrior(p,computed).map(x=>x.comments);
  if(!counts.includes(null))continue;
  const b=baselineOf(p,computed);
  assert.equal(b.medianComments,L.median(counts.filter(c=>c!==null)),p.id);
  if(b.medianComments!==L.median(counts.map(c=>c??0)))checked++;
 }
 assert.ok(checked>10,`${checked} posts whose comment median the old zero-filling rule got wrong`);
});

test('an unparseable publish date is outside every window instead of throwing',()=>{
 for(const bad of ['','not a date'])for(const days of [1,30]){
  assert.equal(M.inWindow({published_at:bad},days,now),false);
  assert.equal(R.inWindow({published_at:bad},days,now),false);
  assert.equal(W.inWindow({publishedAt:bad},days,now.toISOString()),false);
 }
 assert.throws(()=>dayKey('not a date'),RangeError,'a day key of nothing is still an error, never a guessed day');
 assert.equal(Win.zoneHour('2026-11-07T04:30:00Z'),23);assert.equal(Win.windowStartDay(7,'2026-11-07T04:30:00Z'),'2026-10-31');
});

test('example rows never feed a real baseline, whether the flag is false or simply absent',()=>{
 const rows=Array.from({length:14},(_,i)=>({...raw[0],id:'u'+i,account_id:'mixed-Instagram',published_at:new Date(Date.UTC(2026,9,1+i)).toISOString(),views:1000*(i+1),sponsored:false,example:i%2?false:undefined}));
 const out=M.compute(rows),last=out.at(-1);
 assert.equal(last.baseline_n,12,'posts without the flag and posts with example:false are the same account');
 assert.equal(last.baseline,X.median(rows.slice(1,13).map(r=>r.views)));
 const withExample=M.compute([...rows.slice(0,13),{...rows[0],id:'ex',example:true,published_at:rows[12].published_at},rows[13]]);
 assert.equal(withExample.at(-1).baseline,last.baseline,'an example row is no one\'s prior');
});
