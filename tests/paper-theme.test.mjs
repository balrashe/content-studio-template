import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
test('paper is the only root theme and keeps its accessibility fallbacks',async()=>{
 const layout=await readFile(new URL('../app/layout.tsx',import.meta.url),'utf8');
 const paper=await readFile(new URL('../app/paper-theme.css',import.meta.url),'utf8');
 assert.match(layout,/className="paper"/);
 assert.doesNotMatch(layout,/glass-theme|light-theme/);
 assert.match(paper,/color-scheme:light/);
 assert.match(paper,/#f4f6f8/);
 assert.match(paper,/focus-visible/);
 assert.match(paper,/prefers-reduced-motion:reduce/);
});
