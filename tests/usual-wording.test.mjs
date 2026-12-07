// The app calls a creator's middle view count their "usual" everywhere a person reads it; "median" survives only in the
// sentences that define the usual, and "typical" nowhere. The QA pass found the old words on Overview, the Leaderboard
// lede, the UGC tiles, Decode and the own-retention chart.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read=f=>readFileSync(new URL('../'+f,import.meta.url),'utf8');
const files=['components/content-workspace/panels.tsx','components/content-workspace/shell.tsx','components/content-workspace/ugc.tsx','components/content-workspace/decode.tsx','components/content-workspace/remake.tsx','components/content-workspace/tables.tsx','components/content-workspace/creator.tsx','components/trials-panel.tsx'];

test('labels and headings say usual, never median or typical',()=>{
 for(const f of files){
  const s=read(f);
  for(const bad of [/position by median/i,/a typical post/i,/<dt>Median views/,/>Median views</,/ranked by median views/i,/(watchlist|outside|combined) median'/,/your typical/i,/· typical /,/Typical is the median/,/your median there/,/a median of \{/,/\)\} median</])
   assert.doesNotMatch(s,bad,`${f}: ${bad}`);
 }
 assert.match(read('components/content-workspace/panels.tsx'),/Your position by usual views/);
 assert.match(read('components/content-workspace/ugc.tsx'),/<dt>Usual views<\/dt>/);
});
