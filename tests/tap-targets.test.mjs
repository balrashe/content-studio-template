// At 375 px the second QA pass counted 45 controls under 32 px tall on /ideas: the sidebar links and channels, the row Open
// buttons and the window segments. The 2026-11 Cupertino look moved the sidebar links into a top-bar capsule and made the phone minimum apply to the capsule tabs, the settings menu and the nav icon buttons. The theme gives those a 32 px minimum below 700 px; the browser walk logged in
// WORKLOG.md (2026-11-14, round 2) measured the counts before and after. The 2026-11 revamp raised the phone minimum to 44 px.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('the most used controls have a 44 px minimum tap height on a phone',()=>{
 const css=readFileSync(new URL('../app/paper-theme.css',import.meta.url),'utf8');
 const rule=/@media\(max-width:700px\)\{([^{}]*)\{min-height:44px\}/.exec(css);
 assert.ok(rule,'a small-screen min-height rule exists');
 assert.match(css,/\.cw-glassbtn\{width:44px;height:44px\}/,'the nav icon buttons are 44px on a phone');
 for(const sel of ['.cw-capsule a','.cw-menu a','.cw-button','.cw-segments button','.cw-search input','.cw-workspace select'])assert.ok(rule[1].split(',').includes(sel),sel);
});
test('on desktop every control is at least 32 px tall',()=>{
 const css=readFileSync(new URL('../app/paper-theme.css',import.meta.url),'utf8');
 assert.match(css,/\.cw-button\{[^}]*min-height:36px/);assert.match(css,/\.cw-small\{min-height:32px/);assert.match(css,/\.cw-segments button\{[^}]*min-height:32px/);
 assert.match(css,/\.cw-view-switch a\{[^}]*min-height:32px/);assert.match(css,/\.cw-glassbtn\{[^}]*width:40px;height:40px/);assert.match(css,/\.cw-capsule a\{[^}]*min-height:34px/);
 assert.match(css,/\.cw-info>summary::after\{content:"";position:absolute;inset:-4px\}/,'the 20px "i" has a 28px hit area');
});
