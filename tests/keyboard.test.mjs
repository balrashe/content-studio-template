// Keyboard access, as rendered: the Decode chart is one tab stop of real buttons, its format table has a button per row,
// the scrape dialog is a labelled modal with somewhere to put focus, and the drawer tabs follow the ARIA tabs pattern.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({configFile:false,cacheDir:'node_modules/.vite-test',appType:'custom',root,resolve:{alias:{'@':root}},server:{middlewareMode: true, hmr: false, ws: false}});
after(()=>vite.close());
const {handoffData}=await vite.ssrLoadModule('/lib/content-workspace/fixtures.ts');

test('Decode chart dots are buttons with names, and only one of them is in the tab order',async()=>{
 const {Decode}=await vite.ssrLoadModule('/components/content-workspace/decode.tsx');
 const posts=handoffData.posts.filter(p=>!p.own&&!p.sponsored&&p.views!==null).map(p=>({...p,likes:p.likes??10}));
 const html=renderToStaticMarkup(React.createElement(Decode,{data:handoffData,posts,days:30,platform:'All platforms',onOpen:()=>{},onSave:()=>{},onQueueStatus:()=>{},onSync:()=>{},busy:false}));
 const marks=[...html.matchAll(/<g[^>]*class="dc-mark[^"]*"[^>]*>/g)].map(m=>m[0]);
 assert.equal(marks.length,posts.length);
 assert.ok(marks.every(m=>/role="button"/.test(m)&&/aria-label="[^"]+ views, /.test(m)));
 assert.equal(marks.filter(m=>/tabindex="0"/.test(m)).length,1,'one tab stop; arrows move inside the chart');
 // The sample has no labelled format, so the format row's button is read from the source.
 assert.match(readFileSync(new URL('../components/content-workspace/decode.tsx',import.meta.url),'utf8'),/<button type="button" className="dc-row-pick".*aria-label=\{`Show \$\{r\.label\} on the chart`\}/);
});

test('The scrape dialog is a labelled modal whose title can take focus when it opens',async()=>{
 const {ScrapeDialog}=await vite.ssrLoadModule('/components/content-workspace/scrape-dialog.tsx');
 const html=renderToStaticMarkup(React.createElement(ScrapeDialog,{open:true,onClose:()=>{},onFinished:()=>{},send:()=>new Promise(()=>{})}));
 assert.match(html,/role="dialog" aria-modal="true" aria-labelledby="cw-scrape-title"/);
 assert.match(html,/<h2 id="cw-scrape-title" tabindex="-1">/);
 // Escape, Tab wrapping and focus return are pressed, not read, in tests/keyboard-behaviour.test.mjs.
});

// The drawer tabs' roving tabindex, ARIA wiring and arrow/Home/End keys are rendered and pressed in tests/keyboard-behaviour.test.mjs.

test('No native confirm() is left: deletes confirm in the page',()=>{
 for(const f of ['components/content-workspace/ugc.tsx','components/trials-panel.tsx']){
  const src=readFileSync(new URL('../'+f,import.meta.url),'utf8');
  assert.doesNotMatch(src,/(window\.|[;{(?:]\s*)confirm\(/,f);assert.match(src,/Yes, delete/,f);
 }
});
