// /api/data lists every post with only what the lists, charts and filters render (lib/posts-read.ts listPost); one post's
// script, cues, beats and review fields come from GET /api/posts/:id when a view of that post opens. This proves the split
// hides nothing: every listed field equals what the whole stored post gives, every page section selects the same, and a
// listed row with its detail laid over it (withDetail) is exactly the post the drawer showed when the list carried it all.
// It also keeps the raw-tier cut honest: every browser reader of `raw` answers the same on the cut post.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {now,world,seedDb} from './fixtures/post-world.mjs';
const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({configFile:false,cacheDir:'node_modules/.vite-test',appType:'custom',root,resolve:{alias:{'@':root}},server:{middlewareMode: true, hmr: false, ws: false},logLevel:'silent'});
after(()=>vite.close());
const R=await vite.ssrLoadModule('/lib/posts-read.ts');
const {compute}=await vite.ssrLoadModule('/lib/model.ts');
const {liveProvider,adaptPost,withDetail}=await vite.ssrLoadModule('/lib/content-workspace/provider.ts');
const {selectWorkspace}=await vite.ssrLoadModule('/lib/content-workspace/metrics.ts');
const {sponsorSignal,isSponsored}=await vite.ssrLoadModule('/lib/sponsored.ts');
const {themeFit}=await vite.ssrLoadModule('/lib/theme-fit.ts');
const {captionOf,hasText,needsLabel,inputHash,LABEL_VERSION}=await vite.ssrLoadModule('/lib/jev.ts');
const {queueBlockedReason}=await vite.ssrLoadModule('/lib/content-workspace/eligibility.ts');

// The stored flag as the hourly recheck leaves it (lib/ingest.ts recheckSponsorship): what the rules read in `raw`.
const raw=world().map(p=>{const s=sponsorSignal(p.raw);return {...p,sponsored:s.sponsored,sponsored_reason:s.reason};});
// A few current Jev labels and a stale one, so the server-side "is this label current" check is exercised both ways.
for(const [i,p] of raw.entries())if(i%7===0&&typeof p.raw==='object'&&p.raw)p.jev={v:LABEL_VERSION,hash:i%14===0?'stale':inputHash(p),labeled_at:'2026-11-01T00:00:00Z',model:'jev',niche_fit:0.8,creative:'listicle',creative_confidence:0.9,comment_gate:0.2,theme_id:null,theme_confidence:0,visual:'talking_head',visual_confidence:0.9,structure:'list',structure_confidence:0.9};
const D=seedDb(raw);
const full=()=>compute(raw.map(p=>JSON.parse(JSON.stringify(p))));
const sources=[{id:'creator2-Instagram',handle:'creator2',platform:'Instagram',url:null,enabled:true,source_role:'idea_only',source_type:'apify',config_enabled:true,last_tested_at:null,last_error:null,last_run_at:null,last_run_status:null,created_at:'x',updated_at:'x'}];
const snapshots=raw.filter(p=>p.own).flatMap((p,i)=>[{post_id:p.id,observed_at:new Date(now.getTime()-3*86400000).toISOString(),views:Math.max(0,(p.views??0)-i*10),source:null},{post_id:p.id,observed_at:new Date(now.getTime()-86400000).toISOString(),views:p.views,source:null}]);
const queue=[{post_id:'creator3-TikTok-p20',status:'saved'},{post_id:'own5',status:'filming'},{post_id:'gone',status:'saved'}];
/** The route's body, as GET /api/data builds it from the list-tier read. */
const body=async()=>({posts:compute(await R.readListPosts(D.db)).map(R.listPost),lookups:[],jev:null,snapshots,queue,runs:[],sources,sync_error:null,error:null});
async function load(){
 const sent=JSON.parse(JSON.stringify(await body())),saved=globalThis.fetch;
 globalThis.fetch=async()=>Response.json(sent);
 try{return await liveProvider.load();}finally{globalThis.fetch=saved;}
}
/** What only a single post's view reads: the script, its source, the beats and the review fields. */
const DETAIL=['transcript','transcriptSource','beats','review'];
const listed=post=>Object.fromEntries(Object.entries(post).filter(([k])=>!DETAIL.includes(k)));
const noDetail=(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)&&'publishedAt' in v?listed(v):v;

test('the list-tier read lists exactly what the whole stored post would list',async()=>{
 const cut=new Map(compute(await R.readListPosts(D.db)).map(p=>[p.id,R.listPost(p)]));
 for(const p of full())assert.deepEqual(cut.get(p.id),R.listPost(p),p.id);
});

test('every listed field equals the whole post, and every page section selects the same with or without the detail',async()=>{
 const ws=await load(),byId=new Map(full().map(p=>[p.id,p]));
 assert.ok(ws.posts.some(p=>p.thumbnail)&&ws.posts.some(p=>p.caption)&&ws.posts.some(p=>p.queueBlockedReason)&&ws.posts.some(p=>p.labelled)&&ws.posts.some(p=>p.labelled===false),'the fixture exercises thumbnails, captions, refusals and labels');
 let spoken=0;
 for(const row of ws.posts){
  const whole=byId.get(row.id),a=adaptPost(whole);
  for(const [k,v] of Object.entries(listed(a)))assert.deepEqual(row[k],v,`${row.id} ${k}`);
  assert.equal(row.queueBlockedReason,queueBlockedReason(whole,sources),row.id);
  assert.deepEqual(row.transcript,[]);assert.equal(row.review,undefined,'a listed row is never reviewable on its own');
  if(a.transcript.length&&row.hook===a.transcript[0].text)spoken++;
 }
 assert.ok(spoken>20,'the opening line a row shows is the first spoken cue, worked out on the server');
 const detailed={...ws,posts:ws.posts.map(p=>withDetail(p,byId.get(p.id)))};
 for(const section of ['overview','posts','competitors','leaderboard','wins','decode','underperformers','ideas'])for(const days of [1,7,30])
  assert.equal(JSON.stringify(selectWorkspace(ws,section,days,'All platforms'),noDetail),JSON.stringify(selectWorkspace(detailed,section,days,'All platforms'),noDetail),`${section} ${days}`);
});

test('a listed row with its detail laid over it is the post the drawer showed before the split',async()=>{
 const ws=await load(),byId=new Map(full().map(p=>[p.id,p]));
 for(const row of ws.posts){
  const whole=byId.get(row.id),{baseline,multiple,ageHours,bucket,gain,dailyGains,queueBlockedReason:q}=row;
  // The detail as GET /api/posts/:id sends it: the computed post through browserPost.
  const shown=withDetail(row,JSON.parse(JSON.stringify(R.browserPost(whole))));
  const expected={...adaptPost(whole),baseline,multiple,ageHours,bucket,gain,...(dailyGains?{dailyGains}:{}),queueBlockedReason:q};
  assert.deepEqual(shown,expected,row.id);
 }
});

test('every browser reader of raw answers the same on the list-tier post',async()=>{
 const cut=await R.readListPosts(D.db),byId=new Map(cut.map(p=>[p.id,p]));
 let paid=0;
 for(const whole of full()){
  const p=compute([byId.get(whole.id)])[0];
  for(const [name,fn] of [['sponsorSignal',x=>sponsorSignal(x.raw)],['isSponsored',x=>isSponsored(x.raw)],['themeFit',themeFit],['captionOf',captionOf],['hasText',hasText],['needsLabel',needsLabel],['inputHash',inputHash],['adaptPost',adaptPost],['queueBlockedReason',x=>queueBlockedReason(x,sources)]])
   assert.deepEqual(fn(p),fn(whole),`${name} ${whole.id}`);
  if(isSponsored(whole.raw))paid++;
 }
 assert.ok(paid>10,'paid flags, hashtags and disclosure phrases are in the fixture');
});

test('the list body is a fraction of the body that carried every field',async()=>{
 const old=JSON.stringify({...await body(),posts:full().map(R.browserPost)}).length,cut=JSON.stringify(await body()).length;
 assert.ok(cut<old*0.35,`list ${cut} of ${old} bytes`);
});

// The wire form (packList): missing_reason travels once as a table, and a post older than LIST_FULL_DAYS leaves the thumbnail
// and the caption's tail to GET /api/posts/:id. Nothing a window lists may change; a null stays null.
const sentPacked=async()=>R.packList(compute(await R.readListPosts(D.db)).map(R.listPost),now.getTime());
const listWhole=()=>new Map(full().map(p=>[p.id,R.listPost(p)]));

test('packList sends each missing_reason once and unpackList gives every sentence back, null staying null',async()=>{
 const {posts,reasons}=await sentPacked(),whole=listWhole();
 assert.equal(new Set(reasons).size,reasons.length,'one entry per distinct sentence');
 assert.ok(reasons.length<posts.length,'the sentences repeat, so the table is shorter than the list');
 for(const p of R.unpackList(posts,reasons))assert.equal(p.missing_reason,whole.get(p.id).missing_reason,p.id);
 assert.equal(R.unpackList([{...posts[0],missing_reason:null}],reasons)[0].missing_reason,null,'no sentence stays no sentence');
 const [first]=[...whole.values()];
 assert.equal(R.unpackList([first],undefined)[0].missing_reason,first.missing_reason,'a row that holds its sentence passes through');
});

test('only a post older than the longest window loses its thumbnail and the tail of its caption, and nothing else changes',async()=>{
 const {posts,reasons}=await sentPacked(),whole=listWhole(),cutoff=now.getTime()-R.LIST_FULL_DAYS*86400000;
 let old=0,recent=0;
 for(const p of R.unpackList(posts,reasons)){
  const w=whole.get(p.id);
  if(Date.parse(w.published_at)<cutoff){
   old++;assert.equal(p.thumbnail,null,p.id);
   if(w.caption===null)assert.equal(p.caption,null,'an unknown caption stays unknown');
   else if(w.caption.length>R.TRIMMED_CAPTION_CHARS)assert.ok(p.caption.endsWith('…')&&w.caption.startsWith(p.caption.slice(0,-1)),'a prefix, marked as cut');
   else assert.equal(p.caption,w.caption);
   assert.deepEqual({...p,thumbnail:w.thumbnail,caption:w.caption},w,p.id);
  }else{recent++;assert.deepEqual(p,w,p.id);}
 }
 assert.ok(old>0&&recent>0,'the fixture has posts on both sides of the cutoff');
 assert.equal(R.captionStart('x'.repeat(200)),'x'.repeat(200));
 assert.equal(R.captionStart('x'.repeat(199)+'\u{1F600}'+'y'),'x'.repeat(199)+'…','a cut never leaves half an emoji');
});

test('a packed list loads into the same pages, and an old post opened in the drawer gets its caption and thumbnail from its detail',async()=>{
 const {posts,reasons}=await sentPacked(),sent=JSON.parse(JSON.stringify({posts,missing_reasons:reasons,lookups:[],jev:null,snapshots,queue,runs:[],sources,sync_error:null,error:null})),saved=globalThis.fetch;
 globalThis.fetch=async()=>Response.json(sent);
 let ws;try{ws=await liveProvider.load();}finally{globalThis.fetch=saved;}
 const byId=new Map(full().map(p=>[p.id,p])),cutoff=now.getTime()-R.LIST_FULL_DAYS*86400000;
 let opened=0;
 for(const row of ws.posts){
  const p=byId.get(row.id),a=adaptPost(p);
  assert.equal(row.missingReason,a.missingReason,row.id);
  if(Date.parse(row.publishedAt)<cutoff&&a.thumbnail){
   opened++;assert.equal(row.thumbnail,null);
   const shown=withDetail(row,p);assert.equal(shown.thumbnail,a.thumbnail,row.id);assert.equal(shown.caption,a.caption,row.id);
  }
 }
 assert.ok(opened>0,'an old post with a thumbnail is in the fixture');
});

test('the wire list is smaller than the plain list on a fixture whose sentences repeat',async()=>{
 const {posts,reasons}=await sentPacked(),plain=compute(await R.readListPosts(D.db)).map(R.listPost);
 assert.ok(JSON.stringify({posts,reasons}).length<JSON.stringify(plain).length);
});
