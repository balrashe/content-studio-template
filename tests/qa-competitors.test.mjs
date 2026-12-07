// The Competitors, creator, Leaderboard and Underperformers fixes from the 2026-11-13 QA walk, as rendered:
// one word and visible windows for "usual", one breakout threshold, the right reason for a paid-only creator, and a waiting
// list that shows the numbers it has. Render tests in the style of tests/unknown-states.test.mjs.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({configFile:false,cacheDir:'node_modules/.vite-test',appType:'custom',root,resolve:{alias:{'@':root}},server:{middlewareMode:true,hmr:false,ws:false}});
after(()=>vite.close());
const {handoffData}=await vite.ssrLoadModule('/lib/content-workspace/fixtures.ts');
const {BREAKOUT}=await vite.ssrLoadModule('/lib/content-workspace/creator.ts');
const text=html=>html.replace(/<[^>]+>/g,' ').replace(/&#x27;/g,"'").replace(/&amp;/g,'&').replace(/\s+/g,' ');
const read=f=>readFile(new URL('../'+f,import.meta.url),'utf8');

const now=handoffData.now,day=d=>new Date(Date.parse(now)-d*86400000).toISOString();
const base=handoffData.posts.find(p=>!p.own);
let n=0;
const comp=(over={})=>({...base,id:'c'+n++,creator:'example_creator_one',own:false,platform:'Instagram',sponsored:false,publishedAt:day(2),views:1000,baseline:500,multiple:2,bucket:'above',missingReason:null,...over});
const props=(posts,over={})=>({data:{...handoffData,mode:'live',posts,...over},posts,days:14,platform:'All platforms',onPlatform:()=>{},onOpen:()=>{},onSave:()=>{},onQueueStatus:()=>{},onSync:()=>{},busy:false});

test('Overview and the creator page count breakouts at the same multiple, the one constant',async()=>{
 const {Overview}=await vite.ssrLoadModule('/components/content-workspace/panels.tsx');
 const posts=[comp({multiple:BREAKOUT-0.5}),comp({multiple:BREAKOUT}),comp({multiple:BREAKOUT+4}),comp({multiple:BREAKOUT+1,sponsored:true})];
 const html=text(renderToStaticMarkup(React.createElement(Overview,props(posts))));
 assert.match(html,new RegExp(`Competitor breakouts · 2 at ${BREAKOUT}× their usual or more in the last 14 days`),'2x is no longer a breakout; a paid post never is');
 assert.doesNotMatch(html,/Competitor breakouts · 3/);
});

test('the Competitors summary shows the breakout count, the paid posts set aside and the platform-aware creator total',async()=>{
 const {Competitors}=await vite.ssrLoadModule('/components/content-workspace/tables.tsx');
 const posts=[comp({multiple:BREAKOUT+1}),comp({multiple:1.2}),comp({sponsored:true,multiple:null,creator:'example_creator_one'}),comp({views:90000,multiple:null,baseline:null,creator:'example_creator_one'})];
 const html=text(renderToStaticMarkup(React.createElement(Competitors,props(posts))));
 assert.match(html,new RegExp(`1 at ${BREAKOUT}× their usual or more`));
 assert.match(html,/1 paid, set aside/);
 assert.match(html,/2 posts ranked/);assert.match(html,/1 not ranked yet/);
 assert.match(html,/1 paid partnership post is set aside and not ranked/);
 assert.doesNotMatch(html,/Facebook/,'no competitor has Facebook posts, so the platform menu does not offer it');
});

test('a ranked row shows the usual it was measured against, so a 0.7x on the creator\'s own usual is explained',async()=>{
 const {Competitors}=await vite.ssrLoadModule('/components/content-workspace/tables.tsx');
 const html=text(renderToStaticMarkup(React.createElement(Competitors,props([comp({views:74170,baseline:101234,multiple:0.7})]))));
 assert.match(html,/0\.7×\s+their usual 101,234/);
 assert.match(renderToStaticMarkup(React.createElement(Competitors,props([comp()]))),/title="[^"]*when the post went out/,'the hover text says it is the usual at the time');
});

test('a post tucked under a creator names its platform and the usual it was judged against',async()=>{
 const {Competitors}=await vite.ssrLoadModule('/components/content-workspace/tables.tsx');
 const posts=[comp({multiple:9,baseline:73946,views:668792}),comp({platform:'TikTok',multiple:1.1,baseline:7000,views:7700})];
 const html=text(renderToStaticMarkup(React.createElement(Competitors,props(posts))));
 assert.match(html,/Also from example_creator_one · TikTok/);
 assert.match(html,/1\.1× their usual 7,000/);
});

test('the unranked list shows each post\'s platform, date and views, biggest first, and says a missing count is missing',async()=>{
 const {UnrankedList}=await vite.ssrLoadModule('/components/content-workspace/tables.tsx');
 const {sortCreatorPosts}=await vite.ssrLoadModule('/lib/content-workspace/creator.ts');
 const waiting=sortCreatorPosts([comp({id:'small',views:900,multiple:null,baseline:null}),comp({id:'none',views:null,multiple:null,baseline:null,missingReason:'Source returned no count.'}),comp({id:'big',views:1433667,multiple:null,baseline:null,platform:'TikTok',creator:'example_creator_one'})],'views');
 const html=text(renderToStaticMarkup(React.createElement(UnrankedList,{posts:waiting,onOpen:()=>{}})));
 assert.ok(html.indexOf('1,433,667')<html.indexOf('900'),'the biggest post comes first');
 assert.ok(html.indexOf('900')<html.indexOf('no view count'),'a missing count comes last');
 assert.match(html,/example_creator_one ·.*TikTok · .*1,433,667 views · fewer than 12 earlier measured posts/);
 assert.match(html,/no view count · Source returned no count\./);
});

test('the Leaderboard gives a paid-only creator the right reason, not "no view counts"',async()=>{
 const {unrankedNote,Leaderboard}=await vite.ssrLoadModule('/components/content-workspace/tables.tsx');
 assert.equal(unrankedNote({measured:0,volume:1},1),'Their only post here is a paid partnership, set aside.');
 assert.equal(unrankedNote({measured:0,volume:3},3),'All 3 posts here are paid partnerships, set aside.');
 assert.match(unrankedNote({measured:0,volume:2},1),/^No view counts returned yet\. Not zero, not measured\. 1 paid partnership post set aside\.$/);
 assert.equal(unrankedNote({measured:0,volume:2},0),'No view counts returned yet. Not zero, not measured.');
 assert.equal(unrankedNote({measured:3,volume:5},0),'Needs 5 measured posts. 3 so far.');
 const creators=[{creator:'example_creator_two',own:false,platforms:['Instagram'],median:null,measured:0,volume:1,rank:null}];
 const posts=[comp({creator:'example_creator_two',sponsored:true,multiple:null,views:3509})];
 const html=text(renderToStaticMarkup(React.createElement(Leaderboard,{...props(posts,{creators}),days:7})));
 assert.match(html,/Their only post here is a paid partnership, set aside\./);
 assert.doesNotMatch(html,/No view counts returned yet/);
});

test('the Leaderboard with no posts of your own says so, and labels the window and the pooling',async()=>{
 const {Leaderboard}=await vite.ssrLoadModule('/components/content-workspace/tables.tsx');
 const creators=[{creator:'example_creator_one',own:false,platforms:['Instagram','TikTok'],median:62829,measured:79,volume:79,rank:1}];
 const html=text(renderToStaticMarkup(React.createElement(Leaderboard,{...props([comp()],{creators,accounts:[]}),days:30})));
 assert.match(html,/you have no posts in this window/);
 assert.doesNotMatch(html,/not on the watchlist/);
 assert.match(html,/Usual views per post/);assert.doesNotMatch(html,/Median views per post|TOP MEDIAN|typical/i);
 assert.match(html,/last 30 days · platforms pooled/);
 assert.doesNotMatch(html,/LISTED, NOT RANKED/,'no empty heading when every creator is ranked');
});

test('a research-only creator is marked as such on the Leaderboard, and one platform is not "1 platforms"',async()=>{
 const {Leaderboard}=await vite.ssrLoadModule('/components/content-workspace/tables.tsx');
 const creators=[{creator:'example_creator_one',own:false,platforms:['Instagram'],median:36199,measured:50,volume:50,rank:1},{creator:'you',own:true,platforms:['Instagram'],median:529,measured:14,volume:14,rank:2}];
 const accounts=[{id:'idea-ig',creator:'example_creator_one',handle:'example_creator_one',platform:'Instagram',role:'idea_only',tier:1,url:null}];
 const html=text(renderToStaticMarkup(React.createElement(Leaderboard,{...props([comp()],{creators,accounts}),days:30})));
 assert.match(html,/Competitor · research only/);
 assert.match(html,/You · 1 platform\b(?!s)/);
});

test('the creator page says "usual", labels all time, shows the latest post, and the row shows its usual at the time',async()=>{
 const {CreatorPage}=await vite.ssrLoadModule('/components/content-workspace/creator.tsx');
 const posts=[comp({views:74170,baseline:101234,multiple:0.7,publishedAt:day(5)}),...Array.from({length:4},()=>comp({views:60000,publishedAt:day(40)}))];
 const html=text(renderToStaticMarkup(React.createElement(CreatorPage,{creator:'example_creator_one',posts,days:30,now,fixture:false,onOpen:()=>{}})));
 assert.match(html,/USUAL VIEWS · INSTAGRAM · ALL TIME/);
 assert.doesNotMatch(html,/TYPICAL/);
 assert.match(html,/median of 5 measured posts, paid left out/);
 assert.match(html,/LATEST POST/);assert.match(html,/5 days ago/);
 assert.match(html,/0\.7×\s+their usual 101,234/);
 assert.match(html,/a post at exactly the usual above can still read below or above 1\.0x/);
 assert.match(html,/30 days is the longest window\./,'the longest window does not tell you to try a longer one');
 const short=text(renderToStaticMarkup(React.createElement(CreatorPage,{creator:'example_creator_one',posts,days:7,now,fixture:false,onOpen:()=>{}})));
 assert.match(short,/Try a longer window above\./);
});

test('Underperformers: the sponsored list names platform, date and views, and has no button when there is nothing to show',async()=>{
 const {Underperformers}=await vite.ssrLoadModule('/components/content-workspace/panels.tsx');
 const own=handoffData.posts.find(p=>p.own);
 const paid={...own,id:'paid1',sponsored:true,bucket:'set-aside',multiple:null,views:2500,platform:'TikTok',publishedAt:day(3)};
 const none=renderToStaticMarkup(React.createElement(Underperformers,props([])));
 assert.match(text(none),/0 sponsored posts in this window are set aside/);
 assert.doesNotMatch(none,/aria-expanded/,'no Show button for an empty list');
 const some=renderToStaticMarkup(React.createElement(Underperformers,props([paid])));
 assert.match(some,/aria-expanded="false"/);
});

test('every key column of the Competitors and below-usual tables stays reachable on a phone and a laptop',async()=>{
 const css=await read('components/content-workspace/tables.css'),panels=await read('components/content-workspace/panels.css');
 const minWidth=Number(css.match(/\.cw-competitor-table\{min-width:(\d+)px\}/)?.[1]);
 assert.ok(minWidth<=920,`the table fits a 1280 px laptop (966 px card) without sideways scrolling, min-width ${minWidth}`);
 const stacked=css.match(/@media\(max-width:(\d+)px\)\{\.cw-competitor-table\{min-width:0\}[^@]*\}/);
 assert.ok(stacked&&Number(stacked[1])>=1200,'below a laptop width each post is a stack');
 for(const col of [2,3,4,5,6,7,8])assert.match(stacked[0],new RegExp(`\\.cw-competitor-row>:nth-child\\(${col}\\)\\{grid-column`),`column ${col} is placed in the stack`);
 assert.doesNotMatch(css.match(/\.cw-ranking-mobile-count\{[^}]*\}/g).join(''),/position:absolute/,'the Leaderboard count no longer floats over the search box');
 assert.match(panels,/@media\(max-width:700px\)\{\.cp-below-table\{min-width:0;display:block/,'the below-usual table is cards on a phone');
});

