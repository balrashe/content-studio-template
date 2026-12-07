// At 375 px the second QA pass counted 45 controls under 32 px tall on /ideas: the sidebar links and channels, the row Open
// buttons and the window segments. The theme gives those a 32 px minimum below 700 px; the browser walk logged in
// a past measurement measured the counts before and after.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('the most used controls have a 32 px minimum tap height on a phone',()=>{
 const css=readFileSync(new URL('../app/paper-theme.css',import.meta.url),'utf8');
 const rule=/@media\(max-width:700px\)\{([^{}]*)\{min-height:32px\}/.exec(css);
 assert.ok(rule,'a small-screen min-height rule exists');
 for(const sel of ['.cw-sidebar nav a','.cw-channel','.cw-button','.cw-segments button','.cw-search input'])assert.ok(rule[1].split(',').includes(sel),sel);
});
