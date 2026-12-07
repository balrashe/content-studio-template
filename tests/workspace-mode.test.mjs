// The Studio/UGC switch flips the whole workspace: each mode has its own sidebar, the URL decides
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
const navOf=html=>html.match(/<nav aria-label="Workspace"[^>]*>(.*?)<\/nav>/)?.[1]??'';
const labels=html=>[...navOf(html).matchAll(/<\/svg>([^<]+)<\/a>/g)].map(m=>m[1]);
const switchOf=html=>html.match(/<div class="cw-view-switch"[^>]*>(.*?)<\/div>/)?.[1]??'';

test('Studio mode shows the Studio pages and no UGC item',()=>{
 for(const path of ['/','/posts','/wins','/ideas']){
  const html=render(path);
  assert.deepEqual(labels(html),['Overview','What wins','Decode','Ideas','Hot now','Competitors','Leaderboard','Format radar','My content','Underperformers'],path);
  assert.match(html,/data-mode="own"/);
  assert.match(html,/YOUR CHANNELS/);
 }
});
test('UGC mode has its own sidebar starting with UGC overview, and no Studio pages',()=>{
 const html=render('/ugc');
 assert.match(html,/data-mode="ugc"/);
 assert.equal(labels(html)[0],'UGC overview');
 for(const label of ['Overview','My content','Competitors','Decode','Ideas'])assert.ok(!labels(html).includes(label),label);
 assert.doesNotMatch(html,/YOUR CHANNELS/);
 assert.match(html,/<h1>UGC overview<\/h1>/);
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
