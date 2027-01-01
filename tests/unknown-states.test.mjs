// Unknown is not zero, as rendered: totals say how many posts they rest on, a missing value gets its own mark, and a
// chart never draws an unknown at its floor. Render tests in the style of tests/content-workspace-provider.test.mjs.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({configFile:false,cacheDir:'node_modules/.vite-test',appType:'custom',root,resolve:{alias:{'@':root}},server:{middlewareMode: true, hmr: false, ws: false}});
after(()=>vite.close());
const {handoffData}=await vite.ssrLoadModule('/lib/content-workspace/fixtures.ts');
const text=html=>html.replace(/<[^>]+>/g,' ').replace(/&#x27;/g,"'").replace(/\s+/g,' ');
const own=handoffData.posts.filter(p=>p.own);
const props=posts=>({data:{...handoffData,mode:'live'},posts,days:14,platform:'All platforms',onPlatform:()=>{},onOpen:()=>{},onSave:()=>{},onQueueStatus:()=>{},onSync:()=>{},busy:false});

test('Overview totals count only measured posts and say how many',async()=>{
 const {Overview}=await vite.ssrLoadModule('/components/content-workspace/panels.tsx');
 const posts=[...own.slice(0,3).map(p=>({...p,views:1000,likes:50})),{...own[3],views:null,likes:null}];
 const html=text(renderToStaticMarkup(React.createElement(Overview,props(posts))));
 // The compact label stays on the card; the long form sits in the card's Info (the "i" is its summary).
 assert.match(html,/VIEWS ON THESE POSTS 3,000 3 of 4 measured i lifetime · 3 of 4 posts measured/);
 assert.match(html,/LIKES ON THESE POSTS 150 3 of 4 measured i 3 of 4 posts measured · 5\.0% of views where both are known/);
 const none=text(renderToStaticMarkup(React.createElement(Overview,props(own.slice(0,2).map(p=>({...p,views:null,likes:null}))))));
 assert.match(none,/VIEWS ON THESE POSTS — none measured i lifetime · none of 2 posts measured yet, so unknown, not zero/);
});

test('My content platform totals say how many posts were measured; an all-unknown platform is a dash',async()=>{
 const {MyContent}=await vite.ssrLoadModule('/components/content-workspace/tables.tsx');
 const ig=own.filter(p=>p.platform==='Instagram');
 assert.ok(ig.length>=2,'the fixture has Instagram posts');
 const posts=[{...ig[0],views:500},{...ig[1],views:null},...own.filter(p=>p.platform==='TikTok').map(p=>({...p,views:null}))];
 const html=renderToStaticMarkup(React.createElement(MyContent,props(posts)));
 assert.match(text(html),/500 tracked views 1 of 2 posts measured/);
 assert.match(text(html),/— tracked views none of \d+ posts? measured yet, so unknown, not zero/);
 assert.match(html,/cw-bar-unknown/,'the all-unknown platform draws the unknown bar, not an empty zero bar');
});

test('A bar for an unknown value is a hatched placeholder with no fill; zero is an empty fill',async()=>{
 const {Bar}=await vite.ssrLoadModule('/components/content-workspace/ui.tsx');
 const unknown=renderToStaticMarkup(React.createElement(Bar,{value:null,label:'views unknown'}));
 const zero=renderToStaticMarkup(React.createElement(Bar,{value:0,label:'0 views'}));
 assert.match(unknown,/cw-bar-unknown/);assert.doesNotMatch(unknown,/width:/);
 assert.doesNotMatch(zero,/cw-bar-unknown/);assert.match(zero,/width:0%/);
});

test('Decode leaves a video with unknown likes off the chart and says so',async()=>{
 const {Decode}=await vite.ssrLoadModule('/components/content-workspace/decode.tsx');
 const theirs=handoffData.posts.filter(p=>!p.own&&!p.sponsored&&p.views!==null);
 assert.ok(theirs.length>2);
 const posts=theirs.map((p,i)=>i<2?{...p,likes:null}:{...p,likes:p.likes??10});
 const html=renderToStaticMarkup(React.createElement(Decode,{...props(posts),data:{...handoffData,mode:'fixture'},days:30}));
 assert.match(text(html),/2 not plotted: likes unknown/);
 assert.equal((html.match(/class="dc-mark /g)??[]).length,posts.length-2,'only videos with a like count are drawn');
});
