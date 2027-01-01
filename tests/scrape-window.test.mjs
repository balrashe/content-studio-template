import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
// lib/automation.ts reads the studio time clock from lib/window.ts; the stripped source gets the real one, which reaches no provider.
import * as Win from '../lib/window.ts';
import * as Jobs from '../lib/daily-jobs.ts';
import * as Api from '../lib/apify.ts';

// The real lib/automation.ts with its imports stripped, so no test can reach a paid provider: the
// only network it has is the fetch each test hands it.
const source=stripTypeScriptTypes(readFileSync(new URL('../lib/automation.ts',import.meta.url),'utf8')).replace(/^import .*;$/gm,'').replace(/export /g,'');
function load(fetch=()=>{throw new Error('Unexpected provider request');}){
 const context={AbortSignal,fetch,zoneDay:Win.zoneDay,zoneHour:Win.zoneHour,zoneWeekday:Win.zoneWeekday,remakeAndRecord:async()=>null,formatsTick:async()=>null,claimJob:Jobs.claimJob,taskInput:Api.taskInput,putTaskInput:Api.putTaskInput,};vm.createContext(context);vm.runInContext(source,context);
 return context;
}
// Values built inside the vm belong to another realm, so compare them as plain JSON.
const plain=v=>JSON.parse(JSON.stringify(v));
const sources=JSON.parse(readFileSync(new URL('../config/sources.json',import.meta.url),'utf8')).sources;
const modelSource=readFileSync(new URL('../lib/roster.ts',import.meta.url),'utf8');

// 2026-10-07 is a Wednesday; 2026-10-11 a Sunday. 11:45Z is 07:45 studio time in daylight time.
test('weekdays: competitors read 1 day, own tasks 3 days, daily cap 10 per profile',()=>{
 const p=plain(load().scrapePlan({},new Date('2026-10-07T11:45:00Z')));
 assert.equal(p.weekly,false);assert.equal(p.today,'2026-10-07');
 assert.deepEqual(p.cutoff,{own:'2026-10-04',competitor:'2026-10-06',weekly:'2026-09-30'});
 assert.deepEqual(p.cap,{own:null,competitor:10,weekly:25});
});
test('Sunday in studio time: every task reads 7 days at the weekly cap',()=>{
 const p=plain(load().scrapePlan({},new Date('2026-10-11T11:45:00Z')));
 assert.equal(p.weekly,true);
 assert.deepEqual(p.cutoff,{own:'2026-10-04',competitor:'2026-10-04',weekly:'2026-10-04'});
 assert.deepEqual(p.cap,{own:null,competitor:25,weekly:25});
});
test('the weekday is studio time\'s, not UTC\'s',()=>{
 // 02:00Z Monday is still Sunday 22:00 in studio time; 03:30Z Sunday is still Saturday 23:30 in studio time.
 assert.equal(load().scrapePlan({},new Date('2026-10-12T02:00:00Z')).weekly,true);
 assert.equal(load().scrapePlan({},new Date('2026-10-11T03:30:00Z')).weekly,false);
});
test('the 07:45 studio time refresh lands on the same day either side of the November DST change',()=>{
 // EDT ends 2026-11-01 (a Sunday). 07:45 studio time is 11:45Z before and 12:45Z after.
 const before=plain(load().scrapePlan({},new Date('2026-10-31T11:45:00Z')));
 const sunday=plain(load().scrapePlan({},new Date('2026-11-01T12:45:00Z')));
 const after=plain(load().scrapePlan({},new Date('2026-11-02T12:45:00Z')));
 assert.equal(before.today,'2026-10-31');assert.equal(before.weekly,false);assert.equal(before.cutoff.competitor,'2026-10-30');
 assert.equal(sunday.today,'2026-11-01');assert.equal(sunday.weekly,true);assert.equal(sunday.cutoff.own,'2026-10-25');
 assert.equal(after.today,'2026-11-02');assert.equal(after.cutoff.competitor,'2026-11-01');assert.equal(after.cutoff.own,'2026-10-30');
});
test('windows, caps and the weekly day are env-configurable and validated',()=>{
 const p=plain(load().scrapePlan({APIFY_WINDOW_COMPETITOR_DAYS:'2',APIFY_WINDOW_OWN_DAYS:'5',APIFY_WINDOW_WEEKLY_DAY:'Wednesday',APIFY_WINDOW_WEEKLY_DAYS:'10',APIFY_CAP_WEEKLY_PER_PROFILE:'40'},new Date('2026-10-07T11:45:00Z')));
 assert.equal(p.weekly,true);assert.equal(p.cutoff.competitor,'2026-09-27');assert.equal(p.cap.competitor,40);
 assert.equal(load().scrapePlan({APIFY_WINDOW_WEEKLY_DAY:'3'},new Date('2026-10-07T11:45:00Z')).weekly,true);
 for(const env of [{APIFY_WINDOW_COMPETITOR_DAYS:'0'},{APIFY_WINDOW_OWN_DAYS:'1.5'},{APIFY_WINDOW_WEEKLY_DAYS:'91'},{APIFY_CAP_DAILY_PER_PROFILE:'lots'},{APIFY_WINDOW_WEEKLY_DAY:'someday'}])
  assert.throws(()=>load().scrapePlan(env,new Date('2026-10-07T11:45:00Z')),/Invalid/);
});
test('windowedInput sets each actor\'s own date field and caps competitors per profile',()=>{
 const {windowedInput}=load();
 assert.deepEqual(plain(windowedInput({startUrls:['a','b','c'],maxItems:135,until:'2026-09-29'},'2026-10-06',10)),{startUrls:['a','b','c'],maxItems:30,until:'2026-10-06'});
 assert.deepEqual(plain(windowedInput({profiles:['x'],resultsPerPage:30,oldestPostDateUnified:'7 days'},'2026-10-06',10)),{profiles:['x'],resultsPerPage:10,oldestPostDateUnified:'2026-10-06'});
 // Own tasks keep their own item ceiling.
 assert.deepEqual(plain(windowedInput({startUrls:['y'],maxResultsShorts:30,oldestPostDate:'7 days'},'2026-10-04',null)),{startUrls:['y'],maxResultsShorts:30,oldestPostDate:'2026-10-04'});
 assert.throws(()=>windowedInput({startUrls:['z']},'2026-10-04',null),/no date field/);
});
test('refreshWindow writes only changed inputs, skips unset tasks, and reports a failed task without stopping the rest',async()=>{
 const inputs={ig:{startUrls:['a','b'],maxItems:135,until:'2026-09-29'},tt:{profiles:['p'],resultsPerPage:30,oldestPostDateUnified:'7 days'},own:{startUrls:['o'],maxItems:50,until:'2026-10-04'},bad:{startUrls:['q']}};
 const puts={};
 const fetch=async(url,init={})=>{
  const id=decodeURIComponent(url.split('/actor-tasks/')[1].split('/')[0]);
  if(init.method==='PUT'){assert.match(url,/\/input$/);puts[id]=JSON.parse(init.body);return {ok:true,status:200};}
  return {ok:true,status:200,json:async()=>({data:{name:id,input:inputs[id]}})};
 };
 const env={APIFY_TOKEN:'t',APIFY_TASK_IG_OWN:'own',APIFY_TASK_IG_COMPETITORS:'ig',APIFY_TASK_TT_COMPETITORS:'tt',APIFY_TASK_IG_COMPETITORS_WEEKLY:'bad'};
 // The task input is read and written by lib/apify.ts, which uses the real global fetch: stub it for the call.
 const original=globalThis.fetch;globalThis.fetch=fetch;
 try{await assert.rejects(load().refreshWindow(env,new Date('2026-10-07T11:45:00Z')),/APIFY_TASK_IG_COMPETITORS_WEEKLY: Task input has no date field/);}finally{globalThis.fetch=original;}
 assert.deepEqual(puts,{ig:{startUrls:['a','b'],maxItems:20,until:'2026-10-06'},tt:{profiles:['p'],resultsPerPage:10,oldestPostDateUnified:'2026-10-06'}},'own was already on its 3-day cutoff, so it is not rewritten');
});

// Tier 1 is the daily task and tier 2 the weekly one. The roster and the task mapping live in two
// files, so a competitor moved in one and not the other would be scraped on the wrong cadence.
test('every competitor source sits on the task its tier says',()=>{
 for(const s of sources.filter(s=>s.shared_task_env)){
  const [creator,platform]=[s.account_id.slice(0,s.account_id.lastIndexOf('-')),s.account_id.slice(s.account_id.lastIndexOf('-')+1)];
  const line=modelSource.split(/account\(/).find(chunk=>chunk.startsWith(`'${creator}','`)&&chunk.includes(`'${platform}',`))??
   (modelSource.includes(`['example_creator_one','example_creator_one'].flatMap`)&&['example_creator_one','example_creator_one'].includes(creator)?`'${creator}','${creator}','${platform}',1`:null);
  assert.ok(line,'no roster entry for '+s.account_id);
  const tier=Number(line.match(/'(?:Instagram|TikTok)',(\d)/)[1]);
  assert.equal(s.shared_task_env.endsWith('_WEEKLY'),tier===2,`${s.account_id} is tier ${tier} but reads ${s.shared_task_env}`);
 }
});
test('Facebook is no longer collected, and its config entry is kept so stored rows stay attributed',()=>{
 const fb=sources.find(s=>s.account_id==='your_handle-Facebook');
 assert.ok(fb);assert.equal(fb.enabled,false);
});
// example_creator_three was added 2026-11-16 on Instagram only (the owner gave no TikTok handle). The roster, the source file and the weekly task
// must name the owner the same way, or a sync reads your reels from the Sunday task and attributes them to no account.
test('example_creator_three is a tier 2 Instagram competitor on the weekly task and has no TikTok entry',async()=>{
 const {accounts}=await import('../lib/model.ts');
 const mine=accounts.filter(a=>a.creator==='example_creator_three');
 assert.deepEqual(mine.map(a=>[a.id,a.handle,a.platform,a.tier,a.own,!!a.ideaOnly]),[['example_creator_three-Instagram','example_creator_three','Instagram',2,false,false]]);
 assert.equal(mine[0].url,'https://www.instagram.com/example_creator_three/');
 const s=sources.find(x=>x.account_id==='example_creator_three-Instagram');
 assert.ok(s);assert.equal(s.enabled,true);assert.equal(s.handle,'example_creator_three');assert.equal(s.shared_task_env,'APIFY_TASK_IG_COMPETITORS_WEEKLY');
 assert.equal(sources.some(x=>x.account_id==='example_creator_three-TikTok'),false);
});
