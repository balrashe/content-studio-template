// The Cupertino Light layout as stylesheets and sources pin it: the Overview bento, the Competitors card, the Decode split and its
// Inspector drawer, the measured / estimated / unknown chart bars, and the top bar. No browser is available to the test runner, so
// these read the shipped CSS and component source; the rendered markup is covered in workspace-mode, decode and decode-shortlist-render.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const cw=n=>read('components/content-workspace/'+n);

test('Overview: four centred KPI cards with the number above its label, then the chart beside the competitor pulse at 1.9 : 1, then the lists',()=>{
 const css=cw('panels.css'),tsx=cw('panels.tsx');
 assert.match(css,/\.cp-metric\{align-items:center;text-align:center/);
 assert.match(css,/\.cp-metric>strong\{order:-1;font-size:40px/);
 assert.match(css,/\.cp-bento\{display:grid;grid-template-columns:minmax\(0,1\.9fr\) minmax\(0,1fr\);gap:16px/);
 assert.match(css,/@media\(max-width:1020px\)\{\.cp-bento\{grid-template-columns:minmax\(0,1fr\)\}\}/);
 // Source order: KPI row, then the bento (chart then pulse), then the lists with the film list among them.
 const at=s=>tsx.indexOf(s);
 assert.ok(at('className="cw-four-col"')<at('className="cp-bento"')&&at('className="cp-bento"')<at('className="cp-padded cp-pulse"')&&at('className="cp-padded cp-pulse"')<at('className="cp-row cp-row-lists"')&&at('className="cp-row cp-row-lists"')<at('<FilmListCard'));
 assert.ok(at('className="cp-padded cp-chartcard"')<at('className="cp-padded cp-pulse"'),'the chart is the left card');
});

test('the daily bars: near-black measured days, a muted hatched estimated day and a dash for an unknown one, so the three stay apart',()=>{
 const css=cw('chart.css');
 assert.match(css,/\.cw-daily-plot\{height:170px;gap:8px/);
 assert.match(css,/\.cw-daily-fill\{background-color:var\(--bar-neutral\);opacity:1;border-radius:5px 5px 2px 2px\}/);
 assert.match(css,/\.cw-daily-averaged\{opacity:1;background-color:var\(--bar-muted\);background-image:repeating-linear-gradient/,'an estimated day is muted and hatched');
 assert.match(cw('chart.tsx'),/cw-daily-missing" aria-hidden="true">—/,'an unknown day is a dash, never a zero bar');
});

test('the video card: flat, 14px padding, 18px radius, a 9:16 frame with a pale placeholder dot, two lines of hook',()=>{
 const css=cw('glass.css');
 assert.match(css,/\.cw-vcard\{padding:14px;display:flex;flex-direction:column;gap:10px;border-radius:18px/);
 assert.match(css,/\.cw-vcard:hover\{border-color:var\(--line-strong\)\}/);
 assert.match(css,/\.cw-vthumb\{[^}]*aspect-ratio:9\/16;border-radius:12px/);
 assert.match(css,/\.cw-vthumb:not\(:has\(img\)\)::after\{/);
 assert.match(css,/\.cw-vtitle\{font-size:13px;font-weight:500;line-height:1\.35;min-height:35px;display:-webkit-box;-webkit-line-clamp:2/);
 assert.match(css,/\.cw-vgrid\{display:grid;grid-template-columns:repeat\(auto-fill,minmax\(200px,1fr\)\);gap:14px\}/);
 assert.doesNotMatch(css,/translateY\(-3px\)/,'no lift on hover');
});

test('Competitors: the card keeps views, the multiple, the bookmark and the creator link; a multiple under the breakout line is neutral, not a win',()=>{
 const tsx=cw('tables.tsx'),css=cw('tables.css');
 assert.match(tsx,/cw-ccard/);assert.match(tsx,/<CreatorLink className="cw-ellipsis"/);assert.match(tsx,/<FilmSave /);
 assert.match(tsx,/data-tone=\{p\.multiple!==null&&p\.multiple>=BREAKOUT\?undefined:'neutral'\}/);
 assert.match(css,/\.cw-mult\[data-tone=neutral\]\{background:var\(--surface-raised\)/);
 assert.doesNotMatch(tsx,/aria-label="Competitor platform"/,'the platform dropdown moved to the page header');
 assert.match(cw('index.tsx'),/'competitors','leaderboard'[^\]]*\]\.includes\(section\)&&creator===null&&<PlatformControl/);
 assert.match(css,/\.cw-search\{min-height:36px/);
});

test('Decode: an editorial split of 1.65fr and a 360px Inspector, the Inspector a drawer from the bottom under 1020px, and the series colours of the spec',()=>{
 const css=cw('decode.css'),tsx=cw('decode.tsx'),paper=read('app/paper-theme.css');
 assert.match(css,/\.dc-split\{display:grid;grid-template-columns:minmax\(0,1\.65fr\) 360px;gap:20px;align-items:start\}/);
 assert.match(css,/\.dc-inspector\{position:sticky;top:92px/);
 assert.match(css,/@media\(max-width:1020px\)\{[\s\S]*\.dc-split\{grid-template-columns:minmax\(0,1fr\)\}[\s\S]*\.dc-inspector\{position:fixed;left:0;right:0;bottom:0[^}]*visibility:hidden/);
 assert.match(css,/\.dc-inspector\[data-open=true\]\{transform:none;visibility:visible/);
 assert.match(css,/\.dc-ins-close\{display:none\}/);assert.match(css,/\.dc-ins-close\{display:inline-flex\}/);
 assert.match(css,/--dc-win:var\(--cw-green\);--dc-common:var\(--cw-violet\);--dc-rest:var\(--mark-rest\)/);
 assert.match(paper,/--mark-rest:#8e8e93/);assert.match(paper,/--cw-violet:#4f46e5/);assert.match(paper,/--cw-green:#15803d/);
 assert.match(css,/prefers-reduced-motion:reduce\)\{\.dc-inspector\{transition:none/);
 // One pick path: a card, a dot or Enter on a dot all call pickPost, which selects and opens the drawer.
 assert.match(tsx,/const pickPost=\(p:ContentPost\)=>\{setCursor\(p\.id\);setSelected\(p\);setInspectorOpen\(true\);markSeen\(p\.id\);\}/);
 assert.match(tsx,/onClick=\{\(\)=>pickPost\(p\)\}/);assert.match(tsx,/onPick=\{pickPost\}/);
 // The chart's dots start from the best picture (YouTube's vertical frame) and step down the normal chain on each load error; they used to take the last, blurriest address.
 assert.doesNotMatch(tsx,/thumbSources\([^)]*\)\.at\(-1\)/);assert.match(tsx,/thumb=chain\[tried\]/);
 // The existing controls survive: source, topic, the new-since-yesterday switch, Teach niche, and the closed More.
 for(const word of ['aria-label="Video source"','aria-label="Topic"','role="switch"','Teach niche','<details className="dc-more">'])assert.ok(tsx.includes(word),word);
});

test('the top bar: five tabs in order, search opens a spotlight (Cmd/Ctrl K, "/"), refresh and settings are icon buttons, and the page stays inside the viewport on a phone',()=>{
 const shell=cw('shell.tsx'),paper=read('app/paper-theme.css');
 assert.match(shell,/const ownNav=\['overview','hot','competitors','leaderboard','decode'\] as const/);
 assert.match(shell,/e\.key==='k'\|\|e\.key==='K'\)&&\(e\.metaKey\|\|e\.ctrlKey\)/);
 assert.match(shell,/aria-label="Refresh finished scrapes \(free\)"/);assert.match(shell,/aria-label="Settings"/);
 assert.match(shell,/onPointerDown=\{e=>\{if\(e\.target===e\.currentTarget\)setSpot\(false\);\}\}/,'a press on the dimmed page closes the spotlight');
 assert.match(paper,/\.cw-spot\{position:fixed;inset:0;z-index:60;[^}]*padding:min\(14dvh,120px\) 16px 16px/);
 assert.match(paper,/\.cw-spot-panel\{width:min\(560px,100%\)/);
 assert.match(paper,/\.cw-capsule\{[^}]*max-width:100%;overflow-x:auto/);
 assert.match(paper,/\.cw-workspace\{[^}]*overflow-x:clip/);
});
