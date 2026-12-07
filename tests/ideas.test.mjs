// The Ideas page (lib/content-workspace/ideas.ts, components/content-workspace/ideas.tsx): one candidate definition from the
// remake spec, your review as evidence only, the film list order, and the plain text "Copy all keepers" produces.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ideaCandidates,filmList,keepersText,keeperText,skeletonText,sourceLine,IDEA_WINDOWS} from '../lib/content-workspace/ideas.ts';

const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({configFile:false,cacheDir:'node_modules/.vite-test',appType:'custom',root,resolve:{alias:{'@':root}},server:{middlewareMode: true, hmr: false, ws: false}});
after(()=>vite.close());

const row=(over={})=>({id:'k1',url:'https://www.instagram.com/p/k1/',creator:'demo.creator',platform:'Instagram',publishedAt:'2026-11-02T12:00:00Z',hook:'Stop paying for the chatbot',views:120000,multiple:4.2,commentsMultiple:3.1,verdict:'keep',why:'An enemy-kill hook on a free tool.',twist:null,queued:false,...over});
const post=(over={})=>({id:'k1',own:false,reviewed:null,why:null,beats:[],...over});
const research=(over={})=>({id:'k1',url:'https://www.instagram.com/p/k1/',creator:'demo.creator',platform:'Instagram',publishedAt:'2026-11-02T12:00:00Z',
 baseline:{views:120000,comments:900,saves:null,medianViews:28500,medianComments:290,priorPosts:12,viewsMultiple:4.2,commentsMultiple:3.1,source:'Median of 12 prior posts.',observedAt:null,sponsored:false,sponsoredReason:null},
 dropoff:{label:'mid_slump',line:'and then it keeps going',at:12,why:'Nothing new for 9 seconds.'},
 script:{hook:{text:'Stop paying for the chatbot.',at:0,seconds:2},proof:{text:'I saved 60 dollars.',at:4,seconds:2},mechanism:null,cta:{text:'Comment free.',at:20,seconds:2}},
 map:{duration:24,timed:true,lines:[],firstRisk:null,note:''},own:null,verdict:{verdict:'keep',why:'An enemy-kill hook on a free tool.',twist:null},
 skeleton:{textOnScreen:'[your on-screen line]',verbalHook:'"Stop paying for the chatbot." (source, verbatim)',proof:'[your proof]',mechanism:'[how it works]',cta:'[your CTA]',pinned:'[pinned comment]',format:'talking head',notes:['Say it in your voice.']},
 evidence:{transcript:true,transcriptSource:'apify-instagram',lines:6,nicheFit:0.9,nicheSource:'jev'},...over});
const run={days:30,candidates:5,generatedAt:'2026-11-13T16:00:00Z',keepers:[row(),row({id:'k2',url:null,verdict:'twist',twist:'Swap the tool for Claude.',creator:'example_creator_two'})],pending:[row({id:'p1',verdict:'pending',why:'No spoken script on record.'})],skipped:[row({id:'s1',verdict:'skip',why:'Idea-only source: research material, not a remake to film.',creator:'example_creator_one'}),row({id:'s2',verdict:'skip',why:'Would be a keep, but the run is capped at 4 keepers.'})]};

test('one definition: candidates come only from the run, keepers first, then needs-script and skips with their reasons',()=>{
 const reviewedOutsideRun=post({id:'old-reviewed',reviewed:'Reviewed',why:'I liked it'});
 const c=ideaCandidates(run,[post(),reviewedOutsideRun,post({id:'s1'})]);
 assert.deepEqual(c.keepers.map(k=>k.row.id),['k1','k2']);
 assert.deepEqual(c.others.map(k=>[k.row.id,k.row.verdict]),[['p1','pending'],['s1','skip'],['s2','skip']]);
 assert.ok(![...c.keepers,...c.others].some(k=>k.row.id==='old-reviewed'),'a reviewed post that is not a 3x candidate is not a candidate');
 assert.equal(c.keepers[1].post,null,'a candidate outside the loaded posts has no post, so the page cannot open it');
});

test('the owner\'s review is attached as evidence and never changes the verdict or the order',()=>{
 const c=ideaCandidates(run,[post({id:'s2',reviewed:'Reviewed',why:'Great hook, I would film this',beats:[{t:'0:00',text:'hook'}]})]);
 const s2=c.others.find(k=>k.row.id==='s2');
 assert.deepEqual(s2.review,{why:'Great hook, I would film this',beats:['hook']});
 assert.equal(s2.row.verdict,'skip');assert.deepEqual(c.others.map(k=>k.row.id),['p1','s1','s2']);
 assert.equal(ideaCandidates(run,[post({reviewed:'Reviewed',why:null})]).keepers[0].review,null,'a review with no why is not evidence');
});

test('the old candidate rule and the eligible list are gone from the workspace',async()=>{
 for(const f of ['panels.tsx','ideas.tsx','index.tsx']){
  const src=await readFile(new URL('../components/content-workspace/'+f,import.meta.url),'utf8');
  assert.doesNotMatch(src,/p\.reviewed&&p\.why/,f);assert.doesNotMatch(src,/'Candidates'/,f);
 }
 assert.deepEqual([...IDEA_WINDOWS],[7,14,30,90]);
});

test('the film list runs Filming, Saved, Published, Removed, and one stage can be picked',()=>{
 const q=[{id:'a',status:'Published'},{id:'b',status:'Removed'},{id:'c',status:'Saved'},{id:'d',status:'Filming'}];
 assert.deepEqual(filmList(q).map(x=>x.id),['d','c','a','b']);
 assert.deepEqual(filmList(q,'Saved').map(x=>x.id),['c']);
});

test('copy all keepers: every part, a cited source on every keep, estimates called estimates',()=>{
 const text=keepersText(run,new Map([['k1',{research:research(),error:null}],['k2',{research:research({id:'k2',url:null,verdict:{verdict:'twist',why:'Good shape, wrong tool.',twist:'Swap the tool for Claude.'}}),error:null}]]));
 const [head,first,second]=text.split('\n---\n');
 assert.match(head,/^WHAT TO FILM · 2 keepers from 5 candidates · last 30 days · 2026-11-13/);
 assert.match(first,/^1\. KEEP · demo\.creator · Instagram · 2026-11-02\nSOURCE: https:\/\/www\.instagram\.com\/p\/k1\//);
 assert.match(first,/BASELINE: 120,000 views, 4\.2× their usual of 28,500 \(median of 12 prior posts\)\. Comments 3\.1× their usual\. Saves not collected, so unknown\./);
 assert.match(first,/LIKELY DROP-OFF \(estimated from the script, not measured\): mid slump at 0:12 "and then it keeps going"/);
 assert.match(first,/  HOOK: 0:00 "Stop paying for the chatbot\."\n  PROOF: 0:04 "I saved 60 dollars\."\n  MECHANISM: \(none\)\n  CTA: 0:20 "Comment free\."/);
 assert.match(first,/VERDICT: KEEP\./);assert.match(first,/TELEPROMPTER SKELETON:\nTEXT ON SCREEN: \[your on-screen line\]/);
 assert.match(second,/SOURCE: no URL recorded for this post\. Find the original before filming; every keep needs a cited source\./);
 assert.match(second,/THE ONE CHANGE: Swap the tool for Claude\./);
 assert.doesNotMatch(text,/null|undefined|NaN/);
});

test('copy all keepers says plainly when research is missing, and an empty run says so',()=>{
 const text=keeperText(row(),0,null,'Post not found');
 assert.match(text,/BASELINE: 4\.2× views and 3\.1× comments vs their usual\./);
 assert.match(text,/could not be loaded: Post not found\. Open it in the dashboard before filming\./);
 assert.match(keepersText({...run,keepers:[]},new Map()),/No keepers in this window\./);
 assert.match(keeperText(row(),0,research({dropoff:null,evidence:{transcript:false,transcriptSource:null,lines:0,nicheFit:null,nicheSource:'words'}})),/LIKELY DROP-OFF: no spoken script on record/);
});

test('the per-keeper skeleton carries its source, or says there is none',()=>{
 assert.match(skeletonText(research()),/SOURCE: https:\/\/www\.instagram\.com\/p\/k1\/ · demo\.creator · 4\.2× views vs their usual$/);
 assert.match(skeletonText(research({url:null})),/SOURCE: no URL recorded/);
 assert.equal(skeletonText(research({skeleton:null})),'');
 assert.equal(sourceLine('https://x.example/1'),'SOURCE: https://x.example/1');
});

test('the page in the sample preview shows the film list and no candidates; a review alone never lists a post',async()=>{
 const {Ideas}=await vite.ssrLoadModule('/components/content-workspace/ideas.tsx');
 const {handoffData}=await vite.ssrLoadModule('/lib/content-workspace/fixtures.ts');
 const reviewed={...handoffData.posts.find(p=>!p.own),reviewed:'Reviewed',why:'A reviewed post'};
 const html=renderToStaticMarkup(React.createElement(Ideas,{data:{...handoffData,posts:[reviewed]},posts:[reviewed],days:30,onOpen(){},onSave(){},onQueueStatus(){},busy:false}));
 assert.match(html,/Candidates are judged from your live data only/);assert.match(html,/Film list/);
 assert.doesNotMatch(html,/A reviewed post/);assert.doesNotMatch(html,/widen the window above/);
 const live=renderToStaticMarkup(React.createElement(Ideas,{data:{...handoffData,mode:'live'},posts:[],days:14,onOpen(){},onSave(){},onQueueStatus(){},busy:false}));
 assert.match(live,/Judging the last 14 days…/,'a loading state before the run arrives');
});

test('saves: a number is shown only when the platform reported one, and the sentence under it says the same',async()=>{
 const {BaselineBlock,VerdictPill}=await vite.ssrLoadModule('/components/content-workspace/remake.tsx');
 const text=html=>html.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ');
 const tiktok=text(renderToStaticMarkup(React.createElement(BaselineBlock,{r:research({platform:'TikTok',baseline:{...research().baseline,saves:15864}})})));
 assert.match(tiktok,/Saves 15,864/);assert.doesNotMatch(tiktok,/did not report saves|show a dash/,'a reported number is not described as a dash');
 const instagram=text(renderToStaticMarkup(React.createElement(BaselineBlock,{r:research({platform:'Instagram'})})));
 assert.match(instagram,/Saves —/);assert.match(instagram,/Instagram did not report saves for this post, so they show a dash, never an estimate\./);
 assert.match(keeperText(row(),0,research({baseline:{...research().baseline,saves:57242}})),/Saves 57,242\./);
 assert.match(text(renderToStaticMarkup(React.createElement(VerdictPill,{verdict:'over'}))),/OVER THE LIMIT/,'a good post past the fourth is not labelled SKIP');
});

test('the film list has a Removed tab, so what the note says stays listed can be found',async()=>{
 const {Ideas}=await vite.ssrLoadModule('/components/content-workspace/ideas.tsx');
 const {handoffData}=await vite.ssrLoadModule('/lib/content-workspace/fixtures.ts');
 const text=html=>html.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ');
 const html=text(renderToStaticMarkup(React.createElement(Ideas,{data:{...handoffData,mode:'live'},posts:[],days:30,onOpen(){},onSave(){},onQueueStatus(){},busy:false})));
 assert.match(html,/Removed · \d+/);assert.match(html,/Removed items stay listed under their own tab/);
});
