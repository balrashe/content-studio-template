import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
test('paper is the only root theme and keeps its accessibility fallbacks',async()=>{
 const layout=await readFile(new URL('../app/layout.tsx',import.meta.url),'utf8');
 const paper=await readFile(new URL('../app/paper-theme.css',import.meta.url),'utf8');
 assert.match(layout,/className="paper"/);
 assert.doesNotMatch(layout,/glass-theme|light-theme/);
 assert.match(paper,/color-scheme:light/);
 assert.match(paper,/focus-visible/);
 assert.match(paper,/prefers-reduced-motion:reduce/);

 // Cupertino Light: a flat #f5f5f7 ground, white cards, near-black ink, the emerald positive, behind the long-standing token names so pages inherit it.
 for(const [token,value] of [['--surface-0','#f5f5f7'],['--surface-1','#ffffff'],['--surface-raised','#fbfbfd'],['--text-1','#111113'],['--text-2','#636366'],['--text-strong','#111113'],['--line','rgba(0,0,0,.08)'],['--line-strong','rgba(0,0,0,.14)'],['--cw-orange','#0A84FF'],['--cw-green','#15803d'],['--cw-green-soft','rgba(21,128,61,.10)'],['--cw-magenta','#c9342c'],['--platform-instagram','#7c5cff'],['--platform-tiktok','#0D9488'],['--platform-youtube','#dc2626'],['--platform-facebook','#3b6fe0'],['--bar-neutral','#18181b'],['--bar-muted','#d4d4d8'],['--background','#f5f5f7']])assert.ok(paper.includes(token+':'+value),token+' is '+value);
 // The thumbnail stand-ins are six near-white greys, so a missing picture never reads as colour.
 for(const [i,hex] of [[1,'#f0f0f3'],[2,'#ececf0'],[3,'#f2f2f5'],[4,'#eeeef1'],[5,'#f1f1f4'],[6,'#ebebef']])assert.ok(paper.includes('--pastel-'+i+':'+hex),'pastel '+i);
 assert.ok(!/#0e7a64/i.test(paper),'the old teal accent is gone');assert.ok(!paper.includes('#0071e3'),'the old accent blue is gone');
 for(const [token,value] of [['--radius-control','12px'],['--radius-row','14px'],['--radius-card','20px'],['--radius-sheet','22px'],['--radius-pill','999px'],['--space-1','4px'],['--space-2','8px'],['--space-3','12px'],['--space-4','16px'],['--space-5','24px'],['--space-6','32px'],['--glass-bg','rgba(255,255,255,.72)'],['--glass-flat-bg','#ffffff'],['--glass-blur','blur(28px) saturate(180%)'],['--glass-border','rgba(0,0,0,.07)'],['--card-shadow','0 2px 12px rgba(0,0,0,.03)']])assert.ok(paper.includes(token+':'+value),token+' is '+value);
 // The type scale: title 32 at line-height 35, section 16, card 15, body 15, secondary 13, caption 12, minimum 11.
 for(const [token,value] of [['--fs-title','32px'],['--lh-title','35px'],['--fs-section','16px'],['--fs-card','15px'],['--fs-body','15px'],['--fs-secondary','13px'],['--fs-caption','12px'],['--fs-min','11px']])assert.ok(paper.includes(token+':'+value),token+' is '+value);
 assert.match(paper,/--font-ui:-apple-system,BlinkMacSystemFont,"SF Pro Display",Inter,system-ui,sans-serif/);
 assert.match(paper,/--font-mono-ui:ui-monospace,"SF Mono",Menlo,monospace/);
 assert.match(paper,/font-variant-numeric:tabular-nums/);
 assert.doesNotMatch(paper,/Manrope|Geist Mono'|"Geist/);assert.doesNotMatch(layout,/Manrope|Geist|fonts\.googleapis/);
 // The light-only app gains no dark mode.
 assert.doesNotMatch(paper,/prefers-color-scheme/);assert.doesNotMatch(layout,/prefers-color-scheme|data-theme/);
});
test('glass is limited to the capsule, the inspector, the sheet and drawer, popovers and the toast; cards are flat; no glow, no gradient fill; reduced-transparency fallback',async()=>{
 const paper=await readFile(new URL('../app/paper-theme.css',import.meta.url),'utf8');
 const sheet=await readFile(new URL('../components/ui/sheet.tsx',import.meta.url),'utf8');
 const rule=/([^{}]*)\{background:var\(--glass-bg\);-webkit-backdrop-filter:var\(--glass-blur\);backdrop-filter:var\(--glass-blur\);border:1px solid var\(--glass-border\);box-shadow:var\(--glass-highlight\),var\(--glass-shadow\)\}/.exec(paper);
 assert.ok(rule,'one glass recipe');
 const selectors=rule[1].trim().split('\n').pop().split(',');
 for(const surface of ['.cw-capsule','.cw-sheet','.cw-drawer','.cw-toast','.cw-info-body','.dc-inspector','.cw-menu'])assert.ok(selectors.includes(surface),surface+' is glass');
 for(const flat of ['.cw-card','.cw-search','.cw-button','.cw-segments','table','input','.cw-page-header','.cw-vcard','.cw-glassbtn'])assert.ok(!selectors.includes(flat),flat+' is not a glass surface');
 assert.match(paper,/\.cw-card\{background:var\(--surface-1\);border:1px solid var\(--line\);box-shadow:var\(--card-shadow\)\}/,'a card is flat: white, a hairline, a faint shadow');
 assert.match(paper,/\.cw-card\.cw-flat,\.cw-flat\{background:var\(--glass-flat-bg\)\}/);
 assert.match(paper,/@media\(prefers-reduced-transparency:reduce\)\{[^}]*--glass-blur:none/);
 assert.match(paper,/prefers-reduced-transparency:reduce\)\{[^@]*\.cw-spot-panel\{[^}]*backdrop-filter:none/,'the spotlight loses its blur too');
 // No glow and no gradient fill anywhere in the theme; the hatched unknown and estimated markers (bar.css, chart.css) are the only gradients left.
 assert.doesNotMatch(paper,/radial-gradient|linear-gradient|filter:blur\(4|filter:blur\(5|\.cw-workspace::before|\.cw-workspace::after/);
 for(const file of ['panels','glass','tables','hot','decode','chart'])assert.doesNotMatch(await readFile(new URL('../components/content-workspace/'+file+'.css',import.meta.url),'utf8'),/radial-gradient/,file+'.css has no glow');
 assert.match(sheet,/cw-scrim/);assert.match(sheet,/cw-sheet/);assert.doesNotMatch(sheet,/bg-black\/50|bg-background/);
 assert.match(paper,/\.cw-scrim\{[^}]*backdrop-filter:blur/);
 // backdrop-filter is used only by the glass recipe, the scrim, the spotlight and its panel.
 const uses=[...paper.matchAll(/(?:^|\n)([^\n{]*?)\{[^}]*(?<!-webkit-)backdrop-filter:(?!none)/g)].map(m=>m[1].trim());
 assert.ok(uses.every(u=>/\.cw-capsule|\.cw-scrim|\.cw-spot/.test(u)),'unexpected blur on: '+uses.join(' | '));
});
test('the app has no left sidebar: a sticky top bar holds the brand, a glass capsule of tabs and the icon buttons',async()=>{
 const paper=await readFile(new URL('../app/paper-theme.css',import.meta.url),'utf8');
 assert.doesNotMatch(paper,/\.cw-sidebar|\.cw-channel/);
 assert.match(paper,/\.cw-workspace\{position:relative;min-height:100dvh/);
 assert.match(paper,/\.cw-nav\{position:sticky;top:0;z-index:30;display:grid;grid-template-columns:1fr auto 1fr[^}]*pointer-events:none\}/);
 assert.match(paper,/\.cw-nav>\*\{pointer-events:auto\}/);
 // The white pill is its own element (shell.tsx, polish.css) so it can slide between tabs; the link keeps only the bolder, darker label.
 assert.match(paper,/\.cw-capsule a\[aria-current=page\]\{color:var\(--text-1\);font-weight:600\}/);
 assert.match(paper,/\.cw-capsule\{[^}]*overflow-x:auto/,'the capsule scrolls inside itself, so it never widens the page');
 assert.match(paper,/@media\(max-width:1000px\)\{\.cw-nav\{[^}]*grid-template-areas:"brand utils" "capsule capsule"/);
 assert.match(paper,/\.cw-glassbtn\{[^}]*width:40px;height:40px[^}]*border-radius:14px/);
});
test('the shared primitives follow the Cupertino look: hairline pill segments, white ghost buttons, the ink primary, flat 20px cards, the "i" popover',async()=>{
 const paper=await readFile(new URL('../app/paper-theme.css',import.meta.url),'utf8');
 const info=await readFile(new URL('../components/content-workspace/info.tsx',import.meta.url),'utf8');
 assert.match(paper,/\.cw-card\{border-radius:var\(--radius-card\);min-width:0;overflow:hidden/);
 assert.match(paper,/\.cw-button\{[^}]*min-height:36px[^}]*border-radius:var\(--radius-pill\)[^}]*background:var\(--surface-1\)/);
 assert.match(paper,/\.cw-primary,\.cw-primary:hover:not\(:disabled\)\{background:var\(--ink\)/);
 assert.match(paper,/\.cw-primary\{min-height:40px/);
 assert.match(paper,/\.cw-segments\{[^}]*padding:3px;background:var\(--surface-raised\);border:1px solid var\(--line\);border-radius:var\(--radius-pill\)/);
 assert.match(paper,/\.cw-segments button\{[^}]*min-height:32px[^}]*font-weight:500/);
 assert.match(paper,/\.cw-segments button\[aria-pressed=true\]\{background:#ffffff;[^}]*font-weight:600;box-shadow:0 1px 3px rgba\(0,0,0,\.08\)\}/);
 assert.match(paper,/\.cw-menu \.cw-view-switch a\[aria-current=true\]\{background:#ffffff/,'the mode switch is in the settings menu');
 assert.match(paper,/\.cw-page-header h1\{font-size:var\(--fs-title\);line-height:1\.1;font-weight:700;letter-spacing:-\.03em\}/);
 assert.match(paper,/\.cw-subline \.cw-dot\{width:7px;height:7px;background:var\(--cw-green\)\}/,'the status dot is the 7px emerald one');
 assert.match(paper,/\.cw-bar\{display:block;height:8px;border-radius:var\(--radius-pill\);background:var\(--bar-track\)/);
 assert.match(paper,/\.cw-info\{display:inline-block;position:relative/);
 assert.match(paper,/\.cw-info>summary\{[^}]*width:20px;height:20px[^}]*border-radius:50%/);
 assert.match(paper,/\.cw-info-body\{position:absolute;[^}]*max-width:min\(320px,calc\(100vw - 32px\)\)[^}]*font-size:var\(--fs-secondary\)/);
 assert.match(info,/<details className="cw-info">/);assert.match(info,/<summary aria-label=\{label\} title=\{label\}>i<\/summary>/);
});
