// The workspace adapts to the window by itself: a fluid page container and gutter, no viewport-width (100vw) sizing, viewport heights in dvh, grids that can shrink on a
// 320px phone, and nothing measured once in script. No browser is available to the test runner, so the stylesheets and sources are read; a browser check
// is the check that drives a real window.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const dir='components/content-workspace/';
const sheets=[...readdirSync(new URL('../'+dir,import.meta.url)).filter(f=>f.endsWith('.css')).map(f=>dir+f),'app/paper-theme.css'];
const all=sheets.map(f=>[f,read(f)]);
const paper=read('app/paper-theme.css');

test('the page container and its gutter are fluid: one token, used by the top bar and the page, wider on a big monitor and never narrower than before',()=>{
 assert.match(paper,/--page-max:clamp\(1384px,76vw,2000px\)/);assert.match(paper,/--gutter:clamp\(16px,3vw,40px\)/);
 assert.match(paper,/\.cw-nav\{[^}]*max-width:var\(--page-max\);margin:0 auto;padding:16px var\(--gutter\)/);
 assert.match(paper,/\.cw-main\{[^}]*max-width:var\(--page-max\);margin:0 auto;padding:8px var\(--gutter\) 56px/);
 assert.doesNotMatch(paper,/max-width:1384px/,'no fixed 1384px cap is left');
});

test('no width is sized from 100vw (it counts the scrollbar) and no panel is as tall as 100vh (it ignores a phone toolbar): 100% and dvh instead',()=>{
 for(const [file,css] of all){
  assert.doesNotMatch(css.replace(/calc\(100vw - \d+px\)/g,''),/(?<![-\w])(?:max-)?width:\s*100vw/,file+': a width of 100vw');
  assert.doesNotMatch(css,/\d+vh\b/,file+': a vh length (use dvh)');
 }
 assert.match(paper,/\.cw-drawer\{width:520px!important;max-width:100%!important/);
 assert.match(paper,/\.cw-spot\{[^}]*overflow-y:auto;padding:min\(14dvh,120px\) 16px 16px/,'the spotlight scrolls inside a short window');
 assert.match(paper,/\.cw-spot-panel\{width:min\(560px,100%\)/);
 assert.match(paper,/\.cw-menu\{[^}]*max-height:calc\(100dvh - 88px\);overflow:auto/);
 assert.match(read(dir+'decode.css'),/\.dc-inspector\{position:sticky;top:92px;max-height:calc\(100dvh - 112px\);overflow:auto/);
 assert.match(read(dir+'scrape-dialog.css'),/max-height:calc\(100dvh - 32px\)/);
});

test('a grid track that has a minimum never has one wider than a 320px phone can give: min(100%,N) inside auto-fit and auto-fill',()=>{
 for(const [file,css] of all)for(const m of css.matchAll(/repeat\(auto-(?:fit|fill),minmax\((\d+)px,/g))assert.ok(+m[1]<=200,file+': auto-fit/auto-fill minimum '+m[1]+'px has no min(100%,...)');
 assert.match(read(dir+'panels.css'),/\.cp-row-lists\{[^}]*repeat\(auto-fit,minmax\(min\(100%,340px\),1fr\)\)/);
 assert.match(read(dir+'decode.css'),/\.dc-fbars\{[^}]*repeat\(auto-fit,minmax\(min\(100%,260px\),1fr\)\)/);
 assert.match(read(dir+'ugc.css'),/\.cw-ugc-grid\{[^}]*repeat\(auto-fill,minmax\(min\(100%,380px\),1fr\)\)/,'UGC accounts add columns on a wide window instead of three fixed ones');
 assert.match(read(dir+'glass.css'),/\.cw-vgrid\{[^}]*repeat\(auto-fill,minmax\(200px,1fr\)\)/,'video cards add columns as the window widens');
});

test('nothing is measured once in script: the pill follows its tab on resize, fonts and tab changes; the charts are viewBox + 100% wide; the bar tooltip closes on resize',()=>{
 const shell=read(dir+'shell.tsx');
 assert.match(shell,/new ResizeObserver\(settle\)/);assert.match(shell,/addEventListener\('resize',settle\)/);
 const measuring=readdirSync(new URL('../'+dir,import.meta.url)).filter(f=>f.endsWith('.tsx')&&/innerWidth|innerHeight|clientWidth|offsetWidth/.test(read(dir+f)));
 assert.deepEqual(measuring,['shell.tsx','ui.tsx'],'shell.tsx measures its tabs (observed) and ui.tsx measures a tooltip at the moment it opens');
 assert.match(read(dir+'ui.tsx'),/window\.addEventListener\('resize',hide\)/,'an open tooltip is closed by a resize, not left where the old window put it');
});
