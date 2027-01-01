// The polish pass: captions held to two lines with a More button, hover and focus quick actions, the elevation scale, and the animated change
// between tabs. No browser is available to the test runner, so the stylesheets and sources are read and the pages are rendered once on the
// sample data (no DOM, nothing fetched). What the eye sees (the motion itself) is checked by hand.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
const root=fileURLToPath(new URL('..',import.meta.url));
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const cw=n=>read('components/content-workspace/'+n);
const vite=await createServer({configFile:false,cacheDir:'node_modules/.vite-test',appType:'custom',root,resolve:{alias:{'@':root}},server:{middlewareMode:true,hmr:false,ws:false}});
after(()=>vite.close());
const {handoffData}=await vite.ssrLoadModule('/lib/content-workspace/fixtures.ts');
const {selectWorkspace}=await vite.ssrLoadModule('/lib/content-workspace/metrics.ts');
const panels=await vite.ssrLoadModule('/components/content-workspace/panels.tsx');
const tables=await vite.ssrLoadModule('/components/content-workspace/tables.tsx');
const {ClampText}=await vite.ssrLoadModule('/components/content-workspace/clamp-text.tsx');
const shellMod=await vite.ssrLoadModule('/components/content-workspace/shell.tsx');
/** The sample posts carry no link; every one gets one, so Watch has somewhere to go. */
const linked=data=>({...data,posts:data.posts.map(p=>({...p,url:p.url??'https://example.com/watch/'+p.id}))});
const screen=(section,days=30)=>{const selected=selectWorkspace(linked(structuredClone(handoffData)),section,days,'All platforms');return {...selected,days,platform:'All platforms',onPlatform(){},onOpen(){},onSave(){},onQueueStatus(){},onSync(){},busy:false};};
/** A button inside a button is invalid HTML; the row pattern exists to avoid it. */
const nestedButton=html=>/<button\b(?:(?!<\/button>)[\s\S])*<button\b/.test(html);

test('a caption is held to a few lines by a measured More button: aria-expanded, More and Less, no button when nothing is cut',()=>{
 const html=renderToStaticMarkup(React.createElement(ClampText,{lines:2},'A long caption'));
 assert.match(html,/<span class="cw-clamp"><span id="[^"]+" class="cw-clamp-text" style="--lines:2">A long caption<\/span><\/span>/,'a server render has nothing measured, so no button');
 const src=cw('clamp-text.tsx');
 assert.match(src,/scrollHeight>el\.clientHeight/);assert.match(src,/aria-expanded=\{open\}/);assert.match(src,/aria-controls=\{id\}/);assert.match(src,/\{open\?'Less':'More'\}/);
 assert.match(src,/\(cut\|\|open\)&&<button type="button" className="cw-more-btn"/,'the button stays while open so Less can close it');
 const css=cw('polish.css');
 assert.match(css,/\.cw-clamp-text\{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:var\(--lines,2\)/);
 assert.match(css,/\.cw-clamp\[data-open\] \.cw-clamp-text\{display:block;-webkit-line-clamp:unset/);
});

test('Overview: the top 3 and the competitor posts are rows with a hit target behind the text, a clamped caption and quick actions, never a button inside a button',()=>{
 const html=renderToStaticMarkup(React.createElement(panels.Overview,screen('overview')));
 assert.match(html,/class="cw-prow cw-prow-top"/);assert.match(html,/class="cw-prow cw-prow-drop"/);
 assert.doesNotMatch(html,/cp-top-row|cp-drop-row/);
 assert.match(html,/<button type="button" class="cw-prow-hit"[^>]*aria-label="Open /);
 assert.match(html,/<span class="cw-clamp"><span id="[^"]+" class="cw-clamp-text" style="--lines:2">/,'the top 3 caption is clamped to two lines');
 assert.match(html,/role="group" aria-label="Quick actions for /);
 assert.match(html,/class="cw-qa-btn" href="[^"]+" target="_blank" rel="noopener noreferrer" aria-label="Watch /,'Watch is the post\'s own link, in a new tab');
 assert.match(html,/class="cw-qa-btn"[^>]*aria-label="Details for /);
 assert.match(html,/class="cw-qa-btn"[^>]*aria-label="Save to film list"/,'the competitor rows reuse the film-list handler');
 assert.ok(!nestedButton(html),'no button nested in a button');
});

test('Competitors cards carry Watch and Details over the picture, beside the existing film-list bookmark',()=>{
 const html=renderToStaticMarkup(React.createElement(tables.Competitors,screen('competitors')));
 assert.match(html,/<div class="cw-vmedia">/);assert.match(html,/aria-label="Watch /);assert.match(html,/aria-label="Details for /);
 assert.ok(!nestedButton(html));
});

test('the quick actions show on hover and keyboard focus for a mouse, and always on a touch screen; the hit button keeps its focus ring',()=>{
 const css=cw('polish.css');
 assert.match(css,/@media\(hover:hover\) and \(pointer:fine\)\{[\s\S]*\.cw-prow:hover>\.cw-qa,\.cw-prow:has\(:focus-visible\)>\.cw-qa\{opacity:1\}/);
 assert.match(css,/@media\(hover:none\),\(pointer:coarse\)\{\.cw-prow>\.cw-qa\{/,'a touch screen shows them under the text');
 assert.match(css,/\.cw-vcard:hover \.cw-vmedia>\.cw-qa,\.cw-vmedia:has\(:focus-visible\)>\.cw-qa\{opacity:1/);
 assert.match(css,/\.cw-prow>\.cw-prow-hit:focus-visible\{outline:2px solid/);
 assert.match(css,/@media\(pointer:coarse\),\(max-width:700px\)\{\.cw-qa-btn\{width:44px;height:44px\}\}/);
 const qa=cw('quick-actions.tsx');
 assert.match(qa,/aria-label=\{'Watch '\+name\+' \(opens a new tab\)'\}/);assert.match(qa,/onClick=\{e=>e\.stopPropagation\(\)\}/);
 assert.match(qa,/\.closest\('a,button,select,input,textarea,summary'\)/,'a press on a row\'s own control does not also open the post');
});

test('the elevation scale is three tokens with one depth recipe for pictures, and cards, the capsule, thumbnails and the Inspector use it',()=>{
 const paper=read('app/paper-theme.css'),css=cw('polish.css');
 for(const token of ['--elev-1','--elev-2','--elev-3','--thumb-outer','--thumb-inner','--ease-apple'])assert.match(paper,new RegExp(token+':'),token);
 assert.match(paper,/--card-shadow:var\(--elev-1\)/);
 assert.match(css,/\.cw-workspace \.cw-capsule\{box-shadow:var\(--glass-highlight\),var\(--elev-2\)\}/);
 assert.match(css,/\.cw-workspace \.dc-inspector\{box-shadow:var\(--glass-highlight\),var\(--elev-3\)\}/);
 assert.match(css,/\.cw-rowthumb::before,\.cw-workspace \.cw-vthumb::before\{[^}]*box-shadow:var\(--thumb-inner\)/);
 assert.match(css,/@media\(hover:hover\)\{[\s\S]*?\.cw-workspace \.cw-vcard:hover\{transform:translateY\(-2px\);box-shadow:var\(--elev-3\)\}/,'a hovered card lifts two pixels');
 assert.match(css,/\.cw-workspace \.cw-vcard:hover:active\{transform:scale\(\.99\)/,'and settles when pressed, even while hovered');
 assert.doesNotMatch(css+paper,/radial-gradient|linear-gradient/,'no gradient glow');
});

test('tabMotion: a click in flight names the tab the pill heads for and marks the open page as leaving; it means nothing once the section has changed',()=>{
 const keys=['overview','hot','competitors','leaderboard','decode'];
 assert.deepEqual(shellMod.tabMotion('overview',null,keys),{leaving:false,active:'overview'});
 assert.deepEqual(shellMod.tabMotion('overview',{from:'overview',to:'decode'},keys),{leaving:true,active:'decode'},'pill goes to the clicked tab before the route has loaded');
 assert.deepEqual(shellMod.tabMotion('hot',{from:'overview',to:'decode'},keys),{leaving:false,active:'hot'},'the section changed: the click is spent and the real tab wins');
 assert.deepEqual(shellMod.tabMotion('sources',null,keys),{leaving:false,active:null},'a page with no tab has no active pill');
 assert.deepEqual(shellMod.tabMotion('sources',{from:'sources',to:'hot'},keys),{leaving:true,active:'hot'},'a click away from a settings page still moves the pill');
});

test('changing tabs: one persistent pill that slides, the open page pulls back while the new one settles in; no View Transitions; transform and opacity only; reduced motion removes it',()=>{
 const css=cw('polish.css'),shell=cw('shell.tsx');
 assert.doesNotMatch(css+shell,/view-transition|startViewTransition|data-cw-vt|cwVt|commits\+\+/,'the View Transitions code is gone');
 // The page: keyed by section, settles in on mount, pulls back when a click marks it leaving, no resting transform.
 assert.match(shell,/className="cw-page-view" key=\{section\} data-leaving=\{leaving\|\|undefined\}/);
 assert.match(css,/\.cw-workspace \.cw-page-view\{[^}]*animation:cw-view-in var\(--dur-view\) var\(--ease-apple\) backwards;transition:opacity 140ms ease-in,transform 140ms ease-in\}/);
 assert.match(css,/\.cw-workspace \.cw-page-view\[data-leaving\]\{opacity:0;transform:scale\(\.985\)/);
 assert.match(css,/@keyframes cw-view-in\{from\{opacity:0;transform:translateY\(8px\) scale\(\.985\)\}\}/);
 const view=css.match(/\.cw-workspace \.cw-page-view\{[^}]*\}/)[0];assert.doesNotMatch(view,/will-change|filter|[^-]transform:/,'at rest the view has no transform, filter or will-change');
 assert.match(css,/\.cw-page-view:has\(\.cw-scrape-backdrop,\.dc-inspector\[data-open=true\]\)\{animation:none\}/,'an already-open fixed panel is not carried by the entry keyframes');
 assert.match(read('app/paper-theme.css'),/--dur-view:\.3s/);
 // The pill: one element, first child of the capsule, outside every link; the numbers go on the capsule as custom properties.
 assert.match(shell,/ref=\{capsule\} aria-label="Workspace" data-mode=\{mode\} data-moving=\{leaving\|\|undefined\}><span className="cw-tab-pill" aria-hidden="true"\/>\{tabs\.map/);
 assert.match(shell,/setProperty\('--pill-x'/);assert.match(shell,/new ResizeObserver\(settle\)/);assert.match(shell,/document\.fonts\?\.ready/);assert.match(shell,/addEventListener\('resize',settle\)/);
 assert.match(shell,/onClick=\{e=>\{if\(section!==key&&plainClick\(e\)\)setGo\(\{from:section,to:key\}\);\}\}/,'only a plain click on another tab starts it, and it never prevents the navigation');
 assert.match(shell,/window\.setTimeout\(\(\)=>setGo\(null\),GO_HOLD\)/);assert.match(shell,/const GO_HOLD=1500/);assert.match(shell,/return\(\)=>window\.clearTimeout\(t\)/,'the timer is cancelled on unmount');
 assert.match(css,/\.cw-tab-pill\{[^}]*left:0;[^}]*transform:translateX\(var\(--pill-x,0\)\)[^}]*transition:transform 320ms var\(--ease-apple\),width 320ms var\(--ease-apple\)\}/);
 assert.match(css,/\.cw-capsule\[data-snap\] \.cw-tab-pill\{transition:none\}/,'a resize moves the pill without a slide');
 assert.match(css,/\.cw-capsule:not\(\[data-pill\]\) \.cw-tab-pill,\.cw-capsule\[data-pill=off\] \.cw-tab-pill\{opacity:0\}/);
 assert.match(css,/\.cw-workspace \.cw-capsule:not\(\[data-pill\]\) a\[aria-current=page\]\{background:#ffffff;box-shadow:var\(--pill-shadow\)\}/,'the server render and no-script look the same as the pill');
 assert.match(css,/\.cw-workspace \.cw-capsule a\{position:relative;z-index:1;/);
 // Only compositor properties move in the keyframes.
 for(const frames of css.match(/@keyframes[^{]+\{(?:[^{}]|\{[^{}]*\})*\}/g))assert.doesNotMatch(frames.replace(/@keyframes[^{]+/,''),/(?:left|top|width|height|margin|padding)\s*:/,frames);
 assert.doesNotMatch(css,/transition:\s*all/);
 // Reduced motion: the pill jumps, a leaving page stays fully visible.
 assert.match(css,/@media\(prefers-reduced-motion:reduce\)\{[\s\S]*\.cw-workspace \.cw-page-view\[data-leaving\]\{animation:none;transition:none;opacity:1;transform:none[\s\S]*\.cw-tab-pill\{transition:none\}[\s\S]*\.cw-workspace \.cw-vcard:hover[^{]*\{transform:none\}/);
});

test('a hovered card or button that lifts keeps its hit area where it was, so the pointer on its edge does not flicker',()=>{
 const css=cw('polish.css');
 assert.match(css,/\.cw-workspace \.cw-vcard::after\{content:"";position:absolute;left:0;right:0;top:100%;height:2px\}/);
 assert.match(css,/\.cw-workspace \.cw-vcard\{overflow:visible\}/,'a clip would cut the strip');
 assert.match(css,/\.cw-qa-btn::after\{content:"";position:absolute;left:0;right:0;top:100%;height:1px\}/);
});

test('overlap fixes: KPI numbers scale to their card, pulse names are cut with an ellipsis, and the top bar stacks before its three zones collide',()=>{
 const css=cw('polish.css'),paper=read('app/paper-theme.css');
 assert.match(css,/\.cw-workspace \.cp-metric>strong\{[^}]*font-size:clamp\(20px,calc\(4\.8vw - 13px\),40px\);overflow-wrap:anywhere/);assert.doesNotMatch(css,/container-type:/,'a container query would make each KPI card a stacking context and bury its popover');
 assert.match(css,/\.cp-pulse-list div>span:not\(\.cw-avatar\)\{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap\}/);
 assert.match(paper,/@media\(max-width:1000px\)\{\.cw-nav\{grid-template-columns:1fr auto;/);
});
