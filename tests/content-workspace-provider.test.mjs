import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({configFile:false,cacheDir:'node_modules/.vite-test',appType:'custom',root,resolve:{alias:{'@':root}},server:{middlewareMode: true, hmr: false, ws: false}});
after(()=>vite.close());
const {queueBlockedReason}=await vite.ssrLoadModule('/lib/content-workspace/eligibility.ts');
const {examples}=await vite.ssrLoadModule('/lib/model.ts');
const eligible={...examples()[1],example:false,own:false,human_reviewed:true,is_outlier:true,theme:'security',hook:'Security setup',beats:['Review setup'],format_class:'screen',url:'https://example.com/post',raw:{},sponsored:false};
test('Queue eligibility matches the server: any organic competitor post can go on the film list',()=>{
 assert.equal(queueBlockedReason(eligible,[]),null);
 // Since 2026-09-29 the owner saves in one click; review, outlier, beats and topic no longer gate it.
 for(const override of [{human_reviewed:false},{is_outlier:false},{beats:[]},{hook:null},{url:null},{format_class:'missing'},{theme:null,theme_tags:[],hook:'Lunch',raw:{}}])assert.equal(queueBlockedReason({...eligible,...override},[]),null);
 for(const override of [{own:true},{sponsored:true}])assert.ok(queueBlockedReason({...eligible,...override},[]));
 assert.ok(queueBlockedReason(eligible,[{id:eligible.account_id,source_role:'idea_only'}]));
});
test('Live provider keeps sync failures, transcript provenance and queue eligibility',async()=>{
 const {liveProvider,withDetail}=await vite.ssrLoadModule('/lib/content-workspace/provider.ts');
 const {listPost}=await vite.ssrLoadModule('/lib/posts-read.ts');
 const whole={...eligible,transcript:'Why is this public?',transcript_source:'manual',transcript_segments:[]};
 const saved=globalThis.fetch;
 globalThis.fetch=async()=>Response.json({posts:[listPost(whole)],queue:[],sources:[],snapshots:[],sync_error:'Source read failed'});
 try{
  const data=await liveProvider.load();assert.equal(data.syncError,'Source read failed');assert.equal(data.posts[0].queueBlockedReason,null);
  // The listed row shows the spoken line; where the script came from is part of the one-post detail (GET /api/posts/:id).
  assert.equal(data.posts[0].hook,'Why is this public?');assert.equal(data.posts[0].transcriptSource,null);
  assert.equal(withDetail(data.posts[0],whole).transcriptSource,'manual');
 }finally{globalThis.fetch=saved;}
});
test('Insufficient baseline history remains visible, with an open action',async()=>{
 const {Underperformers,Ideas}=await vite.ssrLoadModule('/components/content-workspace/panels.tsx');
 const {handoffData}=await vite.ssrLoadModule('/lib/content-workspace/fixtures.ts');
 const props={data:handoffData,posts:[{...handoffData.posts[0],bucket:'no-baseline',baseline:null,multiple:null}],onOpen:()=>{},onSave:()=>{},onQueueStatus:()=>{},busy:false};
 const html=renderToStaticMarkup(React.createElement(Underperformers,props));assert.match(html,/No usual yet · 1 posts/);assert.match(html,/Fewer than 12 prior measured posts/);
 const candidate={...handoffData.posts.find(p=>p.id==='dana-tools'),queueBlockedReason:'Review the original URL'};
 // Ideas has one candidate definition, the remake run's (tests/ideas.test.mjs); a reviewed post is not a candidate by
 // itself, so nothing is listed or offered for saving from the review alone. The blocked control is asserted on FilmButton.
 const ideas=renderToStaticMarkup(React.createElement(Ideas,{...props,posts:[candidate]}));assert.doesNotMatch(ideas,/Candidates · 1/);assert.doesNotMatch(ideas,/Save to (queue|film list)/);
});

test('Auxiliary fixture routes never render live dashboard or mutation controls',async()=>{
 const {WorkspaceRoute}=await vite.ssrLoadModule('/components/content-workspace/index.tsx');
 for(const path of ['/sources','/trials']){
  const html=renderToStaticMarkup(React.createElement(WorkspaceRoute,{path,fixture:true}));
  assert.match(html,/Not available in the sample preview/);
  assert.match(html,/No live controls are loaded in preview mode/);
  assert.match(html,/href="\/\?fixture=handoff"/);
  assert.doesNotMatch(html,/<form|<button|Sync now|Buy transcripts|Import verified data|Add trial|studio-sidebar/);
 }
});
test('Unknown addresses get the not-found view inside the shell, retired ones land on their replacement',async()=>{
 const {WorkspaceRoute,NotFound}=await vite.ssrLoadModule('/components/content-workspace/index.tsx');
 for(const fixture of [false,true]){
  const section=path=>WorkspaceRoute({path,fixture}).props.section;
  for(const path of ['/unknown','/posts/extra','/competitors/a/b','/settings'])assert.equal(section(path),'not-found',path);
  assert.equal(section('/themes'),'wins');assert.equal(section('/compare'),'leaderboard');assert.equal(section('/remakes'),'ideas');
  const html=renderToStaticMarkup(React.createElement(WorkspaceRoute,{path:'/unknown',fixture}));
  assert.match(html,/<h1>Page not found<\/h1>/);assert.match(html,/aria-label="Workspace"/,'the top bar is still there, so the nav is still the way out');
  assert.doesNotMatch(html,/studio-sidebar|Buy transcripts/,'the old shell is gone');
 }
 const html=renderToStaticMarkup(React.createElement(NotFound,{path:'/nope',fixture:false}));
 assert.match(html,/<code>\/nope<\/code>/);assert.match(html,/href="\/"[^>]*>Back to Overview/);
});
test('A creator address opens that creator\'s page and keeps the name for matching; the list links each creator to it',async()=>{
 const {WorkspaceRoute}=await vite.ssrLoadModule('/components/content-workspace/index.tsx');
 const el=WorkspaceRoute({path:'/competitors/Some%20Creator',fixture:false});
 assert.equal(el.props.section,'competitors');assert.equal(el.props.creator,'Some Creator');
 assert.equal(WorkspaceRoute({path:'/competitors',fixture:false}).props.creator,null);
 assert.equal(WorkspaceRoute({path:'/competitors/%E0%A4%A',fixture:false}).props.section,'not-found','a malformed name is not-found, not a crash');
 const {Competitors}=await vite.ssrLoadModule('/components/content-workspace/tables.tsx');
 const {handoffData}=await vite.ssrLoadModule('/lib/content-workspace/fixtures.ts');
 const posts=[{...handoffData.posts.find(p=>!p.own),views:1000,multiple:2,sponsored:false}];
 const html=renderToStaticMarkup(React.createElement(Competitors,{data:{...handoffData,mode:'live'},posts,platform:'All platforms',onPlatform:()=>{},onOpen:()=>{}}));
 assert.ok(html.includes(`href="/competitors/${encodeURIComponent(posts[0].creator)}"`),'the creator name links to their page');
 const {CreatorPage}=await vite.ssrLoadModule('/components/content-workspace/creator.tsx');
 const page=renderToStaticMarkup(React.createElement(CreatorPage,{creator:posts[0].creator.toUpperCase(),posts,days:30,now:handoffData.now,fixture:false,onOpen:()=>{}}));
 assert.match(page,/href="\/competitors">← Every competitor/);assert.match(page,/POSTS TRACKED/);
});
test('Overview auxiliary links retain preview mode without expanding primary navigation',async()=>{
 const {WorkspaceRoute}=await vite.ssrLoadModule('/components/content-workspace/index.tsx');
 for(const fixture of [true,false]){
  const html=renderToStaticMarkup(React.createElement(WorkspaceRoute,{path:'/',fixture}));
  const suffix=fixture?'?fixture=handoff':'';
  assert.ok(html.includes(`href="/sources${suffix}"`));
  assert.ok(html.includes(`href="/trials${suffix}"`));
  const nav=html.match(/<nav class="cw-capsule" aria-label="Workspace"[^>]*>(.*?)<\/nav>/)?.[1];
  // The capsule holds five pages; Sources and Trial reels are links in the settings menu, and the UGC pages live in their own mode behind the switch in that menu.
  assert.ok(nav);assert.equal([...nav.matchAll(/<a /g)].length,5);
  assert.doesNotMatch(nav,/Trial reels/);
 }
});

test('Changing data mode remounts provider state while primary navigation retains it',async()=>{
 const {WorkspaceRoute}=await vite.ssrLoadModule('/components/content-workspace/index.tsx');
 const live=WorkspaceRoute({path:'/',fixture:false});
 const fixture=WorkspaceRoute({path:'/',fixture:true});
 assert.notEqual(live.key,fixture.key,'React must discard a live provider before showing fixture controls');
 assert.equal(live.type,fixture.type);
 assert.equal(WorkspaceRoute({path:'/posts',fixture:false}).key,live.key,'screen navigation keeps shared live filters');
 assert.equal(WorkspaceRoute({path:'/posts',fixture:true}).key,fixture.key);
});
test('The drawer offers Save to film list, then shows the status once saved, and blocks own posts',async()=>{
 const {FilmButton}=await vite.ssrLoadModule('/components/content-workspace/post-drawer.tsx');
 const {handoffData}=await vite.ssrLoadModule('/lib/content-workspace/fixtures.ts');
 const post={...handoffData.posts.find(p=>!p.own),queueBlockedReason:null};
 const onSet=async()=>{};
 const fresh=renderToStaticMarkup(React.createElement(FilmButton,{post,film:{status:null,onSet}}));
 assert.match(fresh,/Save to film list/);assert.doesNotMatch(fresh,/On your film list/);
 const saved=renderToStaticMarkup(React.createElement(FilmButton,{post,film:{status:'Filming',onSet}}));
 assert.match(saved,/On your film list/);assert.match(saved,/<option selected="">Filming<\/option>/);assert.match(saved,/href="\/ideas"/);
 assert.match(renderToStaticMarkup(React.createElement(FilmButton,{post,film:{status:'Removed',onSet}})),/Save to film list/,'a removed post can be saved again');
 const blocked=renderToStaticMarkup(React.createElement(FilmButton,{post:{...post,queueBlockedReason:'Research only'},film:{status:null,onSet}}));
 assert.match(blocked,/disabled=""/);assert.match(blocked,/Research only/);
});
