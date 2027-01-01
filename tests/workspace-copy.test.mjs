// The words the workspace shows: one term for views against typical ("usual"), one name for the saved list ("film list"),
// your two different comparisons labelled apart, and no environment variable names or internal jargon on screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';

const dir=new URL('../components/content-workspace/',import.meta.url);
const files=(await readdir(dir)).filter(f=>f.endsWith('.tsx'));
const sources=Object.fromEntries(await Promise.all(files.map(async f=>[f,await readFile(new URL(f,dir),'utf8')])));
// Comments explain code to the next reader and may name anything; only what can reach the screen is checked.
const shown=src=>src.replace(/\/\*[\s\S]*?\*\//g,'').replace(/(^|[^:'"`])\/\/.*$/gm,'$1');

test('one word for a post against typical: "usual"; the retired names are gone from the screen',()=>{
 const retired=[/Their lift/,/lift observed/,/Lift vs own usual/,/“Lift”/,/median lift/,/\} lift</,/vs median</,/vs baseline/,/BELOW BASELINE/,/No baseline yet/,/Below baseline/,/Against your median/,/' baseline'/,/their median</];
 for(const [f,src] of Object.entries(sources))for(const r of retired)assert.doesNotMatch(shown(src),r,`${f}: ${r}`);
});

test('one name for the saved list: "film list"',()=>{
 const retired=[/REMAKE QUEUE/i,/Save to queue/,/Your queue/,/Saved ideas/i,/production queue/i,/update queue/,/queue status was/,/have queued/];
 for(const [f,src] of Object.entries(sources))for(const r of retired)assert.doesNotMatch(shown(src),r,`${f}: ${r}`);
 assert.match(sources['ideas.tsx'],/<strong>Film list<\/strong>/);
});

test('your own posts carry two labelled comparisons: vs your usual, and vs floor in the Research tab',()=>{
 const drawer=sources['post-drawer.tsx'],remake=sources['remake.tsx'],ui=sources['ui.tsx'];
 assert.match(drawer,/p\.own\?'vs your usual':'vs their usual'/);
 assert.match(drawer,/The Research tab judges your posts against your floor instead, a different number\./);
 assert.match(remake,/vs=own\?'vs floor':'vs their usual'/);assert.match(drawer,/<RemakeTab [^>]*own=\{p\.own\}/);
 assert.match(ui,/export const YOUR_USUAL_HINT=/);assert.match(ui,/export const FLOOR_HINT=/);assert.match(ui,/export const THEIR_USUAL_HINT=/);
});

test('no environment variable name or "handoff" reaches the screen, except the one technical disclosure on Settings',async()=>{
 for(const [f,src] of Object.entries(sources)){
  const visible=f==='sources.tsx'?shown(src).replace(/const KEYS[\s\S]*?\];/,''):shown(src);
  assert.doesNotMatch(visible,/TYPESAFE_API_KEY|YOUTUBE_API_KEY|APIFY_TOKEN/,f);
  assert.doesNotMatch(visible.replace(/fixture=handoff|handoffData/g,''),/[Hh]andoff (preview|sample|does)/,f);
 }
 assert.match(sources['sources.tsx'],/<details className="sr-details"><summary[^>]*>Technical details/);
 const {plainKeys}=await import('../lib/content-workspace/copy.ts');
 assert.equal(plainKeys('Missing TYPESAFE_API_KEY and YOUTUBE_API_KEY'),'Missing the AI labeller key and the YouTube key');
});

test('Jev is introduced as the AI labeller where a page first names it',()=>{
 // The shell header copy map was deleted in the UI revamp; Decode's Info now introduces Jev, and Hot now's Info and the status line follow.
 assert.match(sources['decode.tsx'],/Jev, the AI labeller, and tapping a format/);
 assert.match(sources['hot.tsx'],/Jev, the AI labeller, judges these stories/);assert.match(sources['panels.tsx'],/AI labels \(Jev\)/);
});

test('a task id and a task variable name reach the screen as words',async()=>{
 const {plainTasks,taskLabel}=await import('../lib/content-workspace/copy.ts');
 assert.equal(plainTasks('No matching rows for @example_creator_three in the latest run of task demo4weeklyTask5I'),'No matching rows for @example_creator_three in the latest run of its Apify task');
 assert.equal(plainTasks('Task APIFY_TASK_TT_COMPETITORS_WEEKLY is slow'),'Task the TikTok competitors weekly task is slow');
 assert.equal(taskLabel('APIFY_TASK_IG_OWN'),'the Instagram own task');
 assert.equal(taskLabel(null),'a shared task');assert.equal(taskLabel('SOMETHING_ELSE'),'a shared task');
});
