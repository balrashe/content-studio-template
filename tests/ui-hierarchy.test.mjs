import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';

const read=path=>readFile(new URL('../'+path,import.meta.url),'utf8');
test('secondary tools and review controls remain behind explicit disclosure',async()=>{
 const index=await read('components/content-workspace/index.tsx'),drawer=await read('components/content-workspace/post-drawer.tsx'),panels=await read('components/content-workspace/panels.tsx');
 // Scrape and Refresh appear once each, in the Overview's collection card beside "refresh is free · scrape shows its price
 // first" (W4c removed the duplicate Actions menu); review editing sits behind its own drawer tab.
 assert.doesNotMatch(index,/cw-actions|Scrape new data|Refresh \(free\)/);
 assert.equal((panels.match(/>Scrape now</g)??[]).length,1);assert.equal((panels.match(/onClick=\{onSync\}/g)??[]).length,1);
 assert.match(panels,/scrape shows its price first/);
 assert.match(drawer,/\['Overview','Script','Research','Edit review'\]/);
 assert.match(drawer,/tab==='Edit review'&&canReview\?<ReviewForm /);
 // The one per-post spend says so before the click and asks again before it charges.
 assert.match(drawer,/Spends money/);assert.match(drawer,/Yes, buy it for/);
});
test('there is one shell: the old dashboard and its sidebar are gone',async()=>{
 assert.ok(!existsSync(new URL('../components/dashboard.tsx',import.meta.url)));
 assert.ok(!existsSync(new URL('../components/ui/sidebar.tsx',import.meta.url)));
 const index=await read('components/content-workspace/index.tsx');
 assert.doesNotMatch(index,/Dashboard|setInterval/,'no fallback shell and no background poll');
 assert.doesNotMatch(await read('app/layout.tsx'),/Toaster|sonner/);
});
test('moving between workspace pages is a client navigation, never a full reload',async()=>{
 for(const file of ['index.tsx','post-drawer.tsx','shell.tsx','tables.tsx','panels.tsx','sources.tsx']){
  const source=await read('components/content-workspace/'+file);
  // An internal plain anchor reloads the page and refetches /api/data; only external and skip links may be <a>.
  const internal=[...source.matchAll(/<a [^>]*href=(?:"\/|\{[^}]*'\/)[^>]*>/g)].map(m=>m[0]);
  assert.deepEqual(internal,[],file);
 }
});
