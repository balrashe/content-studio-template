// The Studio/UGC switch (in the settings menu) flips the whole workspace: each mode has its own tab capsule, the URL decides
// which mode is open (so a reload keeps it), and switching back returns to the page last left.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({configFile:false,cacheDir:'node_modules/.vite-test',appType:'custom',root,resolve:{alias:{'@':root}},server:{middlewareMode: true, hmr: false, ws: false}});
after(()=>vite.close());
const {WorkspaceRoute}=await vite.ssrLoadModule('/components/content-workspace/index.tsx');
const {modeOf,lastPages,ownRoutes,ugcRoutes}=await vite.ssrLoadModule('/components/content-workspace/shell.tsx');
const render=path=>renderToStaticMarkup(React.createElement(WorkspaceRoute,{path,fixture:false}));
const navOf=html=>html.match(/<nav class="cw-capsule" aria-label="Workspace"[^>]*>(.*?)<\/nav>/)?.[1]??'';
const labels=html=>[...navOf(html).matchAll(/<a [^>]*>(?:<span class="cw-tab-pill" aria-hidden="true"><\/span>)?([^<]+)<\/a>/g)].map(m=>m[1]);
const switchOf=html=>html.match(/<div class="cw-view-switch"[^>]*>(.*?)<\/div>/)?.[1]??'';

test('Studio mode shows exactly five pages in order, with no group headings and no UGC item',()=>{
 for(const path of ['/','/hot','/decode','/posts','/wins','/ideas']){
  const html=render(path);
  assert.deepEqual(labels(html),['Overview','Hot now','Competitors','Leaderboard','Decode'],path);
  assert.match(html,/data-mode="own"/);
  assert.doesNotMatch(html,/>Channels<|cw-sidebar/,'no left sidebar and no channel list');
  assert.doesNotMatch(navOf(html),/cw-nav-group|cw-nav-section/,'no group headings');
 }
});
test('pages left out of the nav still render at their addresses, with their own title',()=>{
 for(const [path,title] of [['/wins','What wins'],['/ideas','Ideas'],['/formats','Format radar'],['/posts','My content'],['/underperformers','Underperformers']]){
  const html=render(path);assert.match(html,new RegExp('<h1>'+title+'</h1>'),path);
  assert.ok(!labels(html).includes(title),title+' is not in the nav');
 }
});
test('Trial reels and Settings sit in the settings menu behind a gear icon button, with the mode switch, and not in the capsule',()=>{
 const html=render('/'),util=html.match(/<nav aria-label="Settings" class="cw-utility-nav">(.*?)<\/nav>/)?.[1]??'';
 assert.match(util,/href="\/trials"[^>]*>.*Trial reels/s);assert.match(util,/href="\/sources"/);
 assert.match(html,/<button type="button" class="cw-glassbtn" aria-label="Settings"/,'the gear is an icon button');
 assert.match(html,/<div class="cw-menu"[^>]* hidden=""/,'the menu is closed until the gear is pressed');
 assert.ok(html.indexOf('cw-utility-nav')>html.indexOf('data-mode="own"'),'the utility links come after the main nav');
 assert.ok(!labels(html).includes('Trial reels')&&!labels(html).includes('Settings & sources'),'neither is in the main nav');
});
test('a page header is the title, one status line (date, and when the data arrived) and the controls only: no eyebrow, no sentence',()=>{
 for(const path of ['/','/hot','/competitors','/leaderboard','/decode','/ugc']){
  const header=render(path).match(/<header class="cw-page-header">(.*?)<\/header>/s)?.[1]??'';
  assert.match(header,/^<div class="cw-page-title"><h1>[^<]+<\/h1><p class="cw-subline" data-state="(ok|stale)">(<span class="cw-dot" aria-hidden="true"><\/span><span>Updated [^<]+<\/span><span aria-hidden="true">·<\/span>)?<span class="cw-date">[A-Z][a-z]+day, [A-Z][a-z]+ \d+<\/span><\/p><\/div><div class="cw-header-controls">/,path);
  assert.doesNotMatch(header,/cw-eyebrow|<p>/,path);
 }
});
test('UGC mode has its own capsule starting with UGC overview, and no Studio pages',()=>{
 const html=render('/ugc');
 assert.match(html,/data-mode="ugc"/);
 assert.equal(labels(html)[0],'UGC overview');
 for(const label of ['Overview','Hot now','My content','Competitors','Leaderboard','Decode','Ideas'])assert.ok(!labels(html).includes(label),label);
 assert.doesNotMatch(html,/>Channels</);
 assert.match(html,/<h1>UGC overview<\/h1>/);
 assert.doesNotMatch(html,/class="cw-utility-nav"/,'the Studio-only utility links are not offered in UGC mode');
});
test('the switch marks the open mode and links to the other mode, not to a tab of this one',()=>{
 const base=switchOf(render('/wins')),ugc=switchOf(render('/ugc'));
 assert.match(base,/aria-current="true" href="\/wins">Studio/);assert.match(base,/href="\/ugc">UGC/);
 assert.match(ugc,/href="\/">Studio/);assert.match(ugc,/aria-current="true" href="\/ugc">UGC/);
});
test('mode comes from the URL, and the remembered page per mode only accepts real pages',()=>{
 assert.equal(modeOf('ugc'),'ugc');for(const r of ownRoutes)assert.equal(modeOf(r[0]),'own');
 assert.deepEqual(lastPages(null),{own:'/',ugc:'/ugc'});
 assert.deepEqual(lastPages({own:'/wins',ugc:'/ugc'}),{own:'/wins',ugc:'/ugc'});
 assert.deepEqual(lastPages({own:'/ugc',ugc:'/wins'}),{own:'/',ugc:'/ugc'},'a page from the other mode is ignored');
 assert.deepEqual(lastPages({own:'https://evil.example/'}),{own:'/',ugc:'/ugc'});
 assert.ok(!ownRoutes.some(r=>r[0]==='ugc'));assert.equal(ugcRoutes[0][1],'UGC overview');
});
test('the old Hooks address still lands on What wins in Studio mode',()=>{
 const html=render('/hooks');assert.match(html,/<h1>What wins<\/h1>/);assert.match(html,/data-mode="own"/);
});
