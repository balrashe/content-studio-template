// Adding a competitor from the dashboard.
//
// The manual job was three edits and one REST call: an account() line in lib/model.ts, a source
// entry in config/sources.json copied from a sibling, and a profile URL PUT into the shared Apify
// competitor task. These tests pin the four things that go wrong when a machine does it instead:
// a pasted URL that still carries a share token, a creator added twice under two keys, a profile
// added to a shared task whose item ceiling was not raised to pay for it, and a run that returned
// exactly that ceiling being read as "those creators posted nothing".
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){if(url.endsWith('/config/sources.json'))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};return next(url,context);}});

const {parseProfile,profileUrl,accountIdFor,duplicateReason,siblingFor,raisedCap,starvationSignature,PER_PROFILE_ALLOWANCE,toSourceConfig,repoSnippets}=await import('../lib/competitors.ts');
const {withStartUrl,withoutStartUrl,startUrlList,maxItemsOf,taskInput,putTaskInput}=await import('../lib/apify.ts');
const {allSourceConfigs,sourceConfigs}=await import('../lib/source-config.ts');
const {seedSources,listSources,rosterFor}=await import('../lib/sources.ts');
const {ingest}=await import('../lib/ingest.ts');
const {accounts}=await import('../lib/model.ts');

function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 const db={prepare(query){return {bind(...values){return statement(query,values);},...statement(query,[])};},async batch(statements){sql.exec('BEGIN');try{const results=statements.map(s=>s.run());sql.exec('COMMIT');return results;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 function statement(query,values){return {async all(){return {results:sql.prepare(query).all(...values)};},async first(){return sql.prepare(query).get(...values)??null;},run(){const result=sql.prepare(query).run(...values);return {meta:{changes:Number(result.changes)}};}};}
 return {db,sql};
}

/** Write a registry row the way POST /api/competitors does, field map copied from a real sibling. */
function register(d,{handle,platform,tier=2}){
 const sibling=siblingFor(platform,sourceConfigs);
 const now=new Date().toISOString();
 d.sql.prepare('INSERT INTO competitors (account_id,creator,handle,platform,tier,url,source_type,shared_task_env,require_video,field_map,inherited_from,enabled,in_task,task_max_items,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
  .run(accountIdFor(handle,platform),handle,handle,platform,tier,profileUrl(platform,handle),sibling.type,sibling.shared_task_env??null,sibling.require_video?1:0,JSON.stringify(sibling.fields),sibling.account_id,1,1,300,now,now);
 return {sibling,account_id:accountIdFor(handle,platform)};
}

// ---------------------------------------------------------------- normalisation

test('a pasted Instagram URL keeps its handle and loses its share token',()=>{
 // The exact shape the share sheet produces. The token is the reason a hand-copied handle used to
 // come out as "example_creator_three?stkn=0a1b2c" and match nothing the actor ever returned.
 const read=parseProfile('https://www.instagram.com/example_creator_three/?stkn=0a1b2c3d4e5f','Instagram');
 assert.equal(read.ok,true);
 assert.equal(read.profile.handle,'example_creator_three');
 assert.equal(read.profile.url,'https://www.instagram.com/example_creator_three/');
});

test('every messy form of the same profile normalises to one handle',()=>{
 const messy=[
  'https://www.instagram.com/example_creator_three/?stkn=0a1b2c3d4e5f',
  'https://www.instagram.com/example_creator_three/',
  'https://www.instagram.com/example_creator_three',
  'https://instagram.com/example_creator_three/',
  'https://m.instagram.com/example_creator_three/',
  'http://www.instagram.com/example_creator_three/',
  'www.instagram.com/example_creator_three',
  'instagram.com/example_creator_three/?igsh=MXQ&utm_source=ig_web',
  'https://www.instagram.com/example_creator_three/',
  'https://www.instagram.com/example_creator_three/reel/DAbc123/',
  '@example_creator_three',
  'example_creator_three',
  '  @example_creator_three  '
 ];
 for(const input of messy){
  const read=parseProfile(input,'Instagram');
  assert.equal(read.ok,true,`rejected: ${input} (${read.reason})`);
  assert.equal(read.profile.handle,'example_creator_three',`wrong handle for ${input}`);
  assert.equal(read.profile.url,'https://www.instagram.com/example_creator_three/');
 }
});

test('TikTok, YouTube and Facebook profiles normalise too',()=>{
 const cases=[
  ['https://www.tiktok.com/@example_creator_one?_t=8k&_r=1','TikTok','example_creator_one','https://www.tiktok.com/@example_creator_one'],
  ['https://www.tiktok.com/@example_creator_one/video/7412345678901234567','TikTok','example_creator_one','https://www.tiktok.com/@example_creator_one'],
  ['@example_creator_one','TikTok','example_creator_one','https://www.tiktok.com/@example_creator_one'],
  ['https://m.youtube.com/@your_handle/shorts','YouTube','your_handle','https://www.youtube.com/@your_handle'],
  ['https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv','YouTube','UCabcdefghijklmnopqrstuv','https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv'],
  ['https://web.facebook.com/your.handle/?ref=page_internal','Facebook','your.handle','https://www.facebook.com/your.handle']
 ];
 for(const [input,platform,handle,url] of cases){
  const read=parseProfile(input,platform);
  assert.equal(read.ok,true,`rejected: ${input} (${read.reason})`);
  assert.equal(read.profile.handle,handle,`wrong handle for ${input}`);
  assert.equal(read.profile.url,url);
 }
});

test('anything that is not a recognisable profile is refused with a readable reason',()=>{
 const refusals=[
  ['','Instagram'],
  ['https://www.instagram.com/p/DAbc123/','Instagram'],
  ['https://www.instagram.com/reel/DAbc123/','Instagram'],
  ['https://www.tiktok.com/video/7412345678901234567','TikTok'],
  ['https://vm.tiktok.com/ZMabc123/','TikTok'],
  ['https://youtu.be/dQw4w9WgXcQ','YouTube'],
  ['https://www.youtube.com/watch?v=dQw4w9WgXcQ','YouTube'],
  ['https://www.facebook.com/profile.php?id=100001234567890','Facebook'],
  ['https://www.linkedin.com/in/someone/','Instagram'],
  ['https://www.instagram.com/','Instagram'],
  ['not a handle at all!!','Instagram']
 ];
 for(const [input,platform] of refusals){
  const read=parseProfile(input,platform);
  assert.equal(read.ok,false,`accepted what it should refuse: ${input}`);
  // The reason is shown to a person, so it has to be a sentence rather than a code.
  assert.ok(read.reason.length>15&&/[.!]$/.test(read.reason.trim()),`unreadable reason for ${input}: ${read.reason}`);
 }
});

test('a profile on the wrong platform is refused rather than filed under the selected one',()=>{
 // Filing an Instagram profile as TikTok produces an account that can never collect: every row
 // the shared task returns fails the owner-handle check in lib/normalize.ts.
 const read=parseProfile('https://www.instagram.com/example_creator_three/','TikTok');
 assert.equal(read.ok,false);
 assert.match(read.reason,/an Instagram profile, but TikTok is selected/);
});

test('a bare handle with no platform says so instead of guessing',()=>{
 const read=parseProfile('example_creator_three',null);
 assert.equal(read.ok,false);
 assert.match(read.reason,/which platform/);
});

// ---------------------------------------------------------------- the key convention

test('the derived account id matches the convention already in config/sources.json',()=>{
 assert.equal(accountIdFor('example_creator_three','Instagram'),'example_creator_three-Instagram');
 // Proven against the real file rather than restated: every competitor entry whose creator name
 // is its handle must round-trip through the same derivation.
 const competitors=sourceConfigs.filter(s=>s.shared_task_env&&s.account_id===`${s.handle}-${s.platform}`);
 assert.ok(competitors.length>=3,'expected the shared competitor tasks to carry most of the watchlist');
 for(const s of competitors)assert.equal(accountIdFor(s.handle,s.platform),s.account_id);
});

// ---------------------------------------------------------------- duplicates

test('a creator already on the watchlist is refused, not added a second time',()=>{
 const known=[
  ...accounts.map(a=>({account_id:a.id,handle:a.handle,platform:a.platform,origin:'roster'})),
  ...sourceConfigs.map(s=>({account_id:s.account_id,handle:s.handle,platform:s.platform,origin:'config'}))
 ];
 const reason=duplicateReason('example_creator_three','Instagram',known);
 assert.ok(reason,'example_creator_three is already on the watchlist and must be refused');
 assert.match(reason,/example_creator_three-Instagram/);
 assert.equal(duplicateReason('someone.brand.new','Instagram',known),null);
});

test('a duplicate is caught by handle even when the account id would differ',()=>{
 // example_creator_two collects for creator example_creator_two, so the derived key alone would miss it and the
 // same creator would end up under two account ids with half a history each.
 const known=[{account_id:'example_creator_two-TikTok',handle:'example_creator_two',platform:'TikTok',origin:'roster'}];
 const reason=duplicateReason('example_creator_two','TikTok',known);
 assert.ok(reason);
 assert.match(reason,/example_creator_two-TikTok/);
});

test('a competitor added through the form is refused on a second add',()=>{
 const known=[{account_id:'newcomer-Instagram',handle:'newcomer',platform:'Instagram',origin:'registry',created_at:'2026-09-08T23:00:00.000Z'}];
 const reason=duplicateReason('newcomer','Instagram',known);
 assert.match(reason,/already added through this form on 2026-09-08/);
});

// ---------------------------------------------------------------- inherited field mapping

test('a new source inherits a real sibling field map instead of one written by hand',()=>{
 for(const platform of ['Instagram','TikTok']){
  const sibling=siblingFor(platform,sourceConfigs);
  assert.ok(sibling,`no ${platform} sibling to inherit from`);
  assert.equal(sibling.platform,platform);
  assert.ok(sibling.shared_task_env,'a competitor sibling must sit on the shared task');
  // The mapping has to be the sibling's, byte for byte. A hand-written map is how a source ends
  // up reading views from a key its actor does not publish and reporting an empty account.
  const row={account_id:accountIdFor('newcomer',platform),creator:'newcomer',handle:'newcomer',platform,tier:2,url:profileUrl(platform,'newcomer'),source_type:sibling.type,shared_task_env:sibling.shared_task_env,require_video:sibling.require_video?1:0,field_map:JSON.stringify(sibling.fields),inherited_from:sibling.account_id,enabled:1,in_task:1,task_max_items:300,created_at:'x',updated_at:'x'};
  assert.deepEqual(toSourceConfig(row).fields,sibling.fields);
  assert.equal(toSourceConfig(row).require_video,!!sibling.require_video);
  // The promotion snippet has to be the same entry, so pasting it into the file changes nothing.
  assert.deepEqual(JSON.parse(repoSnippets(row).source_entry).fields,sibling.fields);
 }
});

// ---------------------------------------------------------------- the item ceiling

test('adding a profile raises the shared task cap by one profile allowance',()=>{
 // A TikTok task in the old shape: 4 profiles at 240.
 assert.equal(raisedCap(240,5),300);
 assert.equal(raisedCap(300,6),360);
 assert.equal(PER_PROFILE_ALLOWANCE,60);
});

test('a task with no ceiling recorded gets one sized for the list it now holds',()=>{
 assert.equal(raisedCap(null,5),300);
 assert.equal(raisedCap(0,2),120);
 assert.equal(raisedCap(undefined,1),60);
});

test('the cap only ever goes up',()=>{
 for(const [current,profiles] of [[160,5],[240,4],[1000,3],[60,1]]){
  assert.ok(raisedCap(current,profiles)>current,`cap fell from ${current}`);
 }
});

test('the profile and the raised cap are written to Apify in one PUT',async()=>{
 // End to end against a stubbed Apify: the input that comes back must carry both the new profile
 // and the higher ceiling, because writing one without the other is exactly how a profile gets
 // added to a task that then starves the profiles after it.
 const original=globalThis.fetch;
 const writes=[];
 let stored={startUrls:['https://www.tiktok.com/@example_creator_three','https://www.tiktok.com/@example_creator_one','https://www.tiktok.com/@example_creator_one','https://www.tiktok.com/@demo.creator'],maxItems:240};
 globalThis.fetch=async(url,init)=>{
  if(init?.method==='PUT'){writes.push(JSON.parse(init.body));stored=JSON.parse(init.body);return new Response('{}',{status:200});}
  return Response.json({data:{name:'competitors-tiktok-daily',input:stored}});
 };
 try{
  const before=await taskInput('task-tt','token');
  assert.equal(before.maxItems,240);
  assert.equal(before.startUrls.length,4);
  const url='https://www.tiktok.com/@newcomer';
  const cap=raisedCap(before.maxItems,before.startUrls.length+1);
  await putTaskInput('task-tt','token',{...withStartUrl(before.input,url),maxItems:cap});
  assert.equal(writes.length,1);
  assert.equal(writes[0].maxItems,300);
  assert.ok(writes[0].startUrls.includes(url));
  assert.equal(writes[0].startUrls.length,5);
  // Nothing was started. A task input write costs nothing until the task's own schedule fires.
  assert.equal(writes.filter(w=>w.runs).length,0);
 }finally{globalThis.fetch=original;}
});

test('a profile already in the task is not added twice and does not raise the cap',()=>{
 const input={startUrls:['https://www.instagram.com/example_creator_three/'],maxItems:200};
 assert.deepEqual(startUrlList(withStartUrl(input,'https://www.instagram.com/example_creator_three')),['https://www.instagram.com/example_creator_three/']);
 assert.equal(maxItemsOf(input),200);
});

test('removing a profile drops it from the task and leaves the ceiling alone',()=>{
 // Lowering the cap in the same breath would hand the starvation straight back to whoever is
 // last in the list. Freeing budget is the safe direction.
 const input={startUrls:['https://www.instagram.com/a/','https://www.instagram.com/b/'],maxItems:200};
 const next=withoutStartUrl(input,'https://www.instagram.com/b');
 assert.deepEqual(startUrlList(next),['https://www.instagram.com/a/']);
 assert.equal(maxItemsOf(next),200);
});

test('an actor configured with url objects keeps that shape',()=>{
 const input={startUrls:[{url:'https://www.instagram.com/a/'}],maxItems:200};
 assert.deepEqual(withStartUrl(input,'https://www.instagram.com/b/').startUrls,[{url:'https://www.instagram.com/a/'},{url:'https://www.instagram.com/b/'}]);
});

// ---------------------------------------------------------------- starvation

test('a run that returns exactly maxItems is reported as starved, not as empty',()=>{
 // The failure shape: a TikTok task capped at 160 where the first profiles took everything and the last one was
 // never reached. Four accounts, one of them silent,
 // and nothing anywhere said the silence was a budget rather than a creator.
 const starved=starvationSignature(160,160,4);
 assert.equal(starved.starved,true);
 assert.match(starved.reason,/exactly maxItems \(160\)/);
 assert.match(starved.reason,/4 profiles in start-URL order/);
 assert.match(starved.reason,/never reached/);
 assert.match(starved.reason,/60 per profile/);
});

test('a one-profile task is described as truncated, not as leaving later profiles unreached',()=>{
 // Your own TikTok task collects one account at a ceiling of 40 and returned exactly 40.
 // It is the same bug, but there is no later profile to have been starved, so it is not claimed.
 const starved=starvationSignature(40,40,1);
 assert.equal(starved.starved,true);
 assert.doesNotMatch(starved.reason,/never reached/);
 assert.match(starved.reason,/more posts than the run was allowed to collect/);
});

test('a run that stops short of the ceiling is not called starved',()=>{
 assert.equal(starvationSignature(159,160,4).starved,false);
 assert.equal(starvationSignature(0,160,4).starved,false);
 assert.equal(starvationSignature(240,240,4).starved,true);
});

test('a task with no ceiling cannot produce a starvation claim',()=>{
 // Null is not zero here either: an unknown ceiling means the question has no answer, and
 // claiming starvation from a missing number would invent a cause.
 assert.equal(starvationSignature(500,null,4).starved,false);
 assert.equal(starvationSignature(500,undefined,4).starved,false);
 assert.equal(starvationSignature(500,0,4).starved,false);
 assert.equal(starvationSignature(500,null,4).reason,null);
});

// ---------------------------------------------------------------- the registry is live

test('a registered competitor becomes a source, an account and a collectable config',async()=>{
 const d=database();
 const {sibling,account_id}=register(d,{handle:'newcomer',platform:'Instagram'});

 const configs=await allSourceConfigs(d.db);
 const added=configs.find(s=>s.account_id===account_id);
 assert.ok(added,'the sync would never look at this account');
 assert.deepEqual(added.fields,sibling.fields);
 assert.equal(added.shared_task_env,sibling.shared_task_env);
 assert.equal(configs.length,sourceConfigs.length+1);

 const roster=await rosterFor(d.db);
 assert.ok(roster.some(a=>a.id===account_id),'ingest would reject its posts as an unknown account');

 await seedSources(d.db);
 const sources=await listSources(d.db);
 const row=sources.find(s=>s.id===account_id);
 assert.ok(row,'the account would not appear on the Data sources page');
 assert.equal(row.enabled,true);
 assert.equal(row.source_role,'competitor');
 assert.equal(row.handle,'newcomer');
});

test('a newly added competitor appears immediately with an honest not-collected status',async()=>{
 const d=database();
 const {account_id}=register(d,{handle:'newcomer',platform:'Instagram'});
 await seedSources(d.db);
 const now=new Date().toISOString();
 d.sql.prepare('INSERT INTO scrape_runs (id,account_id,status,reason,started_at,posts_count) VALUES (?,?,?,?,?,0)')
  .run('run-1',account_id,'missing','Added today. Not yet collected: the shared Apify task collects on its own daily schedule, and a sync only reads finished runs.',now);
 const run=d.sql.prepare('SELECT * FROM scrape_runs WHERE account_id=?').get(account_id);
 // Not "succeeded with zero posts". Zero collected posts is not a fact about the creator yet.
 assert.equal(run.status,'missing');
 assert.equal(run.posts_count,0);
 assert.match(run.reason,/Not yet collected/);
});

test('posts collected for an added competitor merge instead of being rejected',async()=>{
 const d=database();
 const {account_id}=register(d,{handle:'newcomer',platform:'Instagram'});
 const post={id:'instagram:abc',account_id,published_at:'2026-09-01T12:00:00.000Z',observed_at:'2026-09-07T12:00:00.000Z',
  url:'https://www.instagram.com/reel/abc/',views:1200,likes:40,comments:5,saves:null,hook:null,hook_source:null,
  format_class:'missing',cta_type:null,cta_keyword:null,theme:null,theme_tags:[],human_reviewed:false,duration:20,
  on_screen:null,beats:[],why:null,missing_reason:'saves unavailable in source',raw:{caption:'Claude workflow'}};
 const result=await ingest(d.db,{posts:[post],runs:[{account_id,status:'succeeded',reason:null,posts_count:1}]});
 assert.equal(result.imported,1);
 const stored=JSON.parse(d.sql.prepare('SELECT payload FROM posts WHERE id=?').get('instagram:abc').payload);
 assert.equal(stored.creator,'newcomer');
 assert.equal(stored.own,false);
 // A brand-new account has no history, so its baseline is unknown. Unknown is null, never zero,
 // and an outlier verdict is withheld rather than guessed.
 assert.equal(stored.baseline,null);
 assert.equal(stored.is_outlier,null);
});

test('the reviewed files win a collision with the runtime registry',async()=>{
 const d=database();
 // A registry row for an account that has since been promoted into config/sources.json must not
 // produce a second config entry: the file is the reviewed one.
 register(d,{handle:'example_creator_three',platform:'Instagram'});
 const configs=await allSourceConfigs(d.db);
 assert.equal(configs.filter(s=>s.account_id==='example_creator_three-Instagram').length,1);
 assert.equal(configs.length,sourceConfigs.length);
 const roster=await rosterFor(d.db);
 assert.equal(roster.filter(a=>a.id==='example_creator_three-Instagram').length,1);
});

test('a database without the registry table still collects everything else',async()=>{
 // The migration lands with a deploy; a Worker running ahead of it must not lose the twenty-four
 // accounts that do not need the new table.
 const d=database();
 d.sql.exec('DROP TABLE competitors');
 const configs=await allSourceConfigs(d.db);
 assert.equal(configs.length,sourceConfigs.length);
 const sources=await listSources(d.db);
 assert.equal(sources.length,accounts.length);
});

test("a run is judged by the ceiling it used, not by the task's ceiling today",async()=>{
 // Raising the cap is the fix for starvation. Reading the current cap would make the detector go
 // quiet the moment someone applied the fix and would call the old truncated run healthy.
 const {runInput,lastSucceededRun}=await import('../lib/apify.ts');
 const original=globalThis.fetch;
 globalThis.fetch=async(url)=>{
  if(String(url).includes('/runs/last'))return Response.json({data:{defaultDatasetId:'set-1',defaultKeyValueStoreId:'kvs-1',startedAt:'2026-09-08T23:40:00.000Z',finishedAt:'2026-09-08T16:20:00.000Z'}});
  if(String(url).includes('/records/INPUT'))return Response.json({startUrls:['a','b','c','d'],maxItems:240});
  return Response.json({data:{input:{startUrls:['a','b','c','d','e'],maxItems:300}}});
 };
 try{
  const run=await lastSucceededRun('task-tt','token');
  assert.equal(run.keyValueStoreId,'kvs-1');
  const used=await runInput(run.keyValueStoreId,'token');
  assert.deepEqual(used,{maxItems:240,profiles:4});
  // 240 rows against the 240 the run was given is starvation; against today's 300 it would not be.
  assert.equal(starvationSignature(240,used.maxItems,used.profiles).starved,true);
  assert.equal(starvationSignature(240,300,5).starved,false);
 }finally{globalThis.fetch=original;}
});

test('removing a profile hands back exactly the allowance the add took',async()=>{
 const {loweredCap}=await import('../lib/competitors.ts');
 // Remove then re-add must land on the budget it started from, or every cycle ratchets the
 // shared task upward and the ceiling stops meaning anything.
 assert.equal(loweredCap(300,4),240);
 assert.equal(raisedCap(240,5),300);
 // A task that was always tight cannot be pushed UP by a removal. Thirteen Instagram profiles
 // share two hundred items; dropping one must not treble the run.
 assert.equal(loweredCap(200,12),200);
 // It can only ever go down.
 for(const [current,remaining] of [[300,4],[240,3],[200,12],[60,1]])assert.ok(loweredCap(current,remaining)<=current);
 assert.equal(loweredCap(null,4),null);
});

// ---------------------------------------------------------------- measured against sample runs

test('starvation is decided by the ceiling alone, never by how many profiles share a task',()=>{
 // The correction that matters. Thirteen Instagram competitors under one 200-item cap looks like
 // the starved shape, and it is not: the last run returned 143 of 200 and finished the list. The
 // uneven spread (example_creator_one 24 down to example_creator_two 3) is how often those creators post, not a budget
 // biting. A profile-count heuristic would have called this starved and sent someone chasing a
 // cause that does not exist.
 assert.equal(starvationSignature(143,200,13).starved,false);
 assert.equal(starvationSignature(143,200,13).reason,null);
 // The same 13 profiles at the same cap ARE starved once the run actually fills it.
 assert.equal(starvationSignature(200,200,13).starved,true);
 // The three runs measured against Apify on 2026-09-09.
 assert.equal(starvationSignature(240,240,4).starved,true,'TikTok competitors returned exactly 240 of 240');
 assert.equal(starvationSignature(60,60,1).starved,true,'the own Instagram task returned exactly 60 of 60');
 assert.equal(starvationSignature(40,40,1).starved,true,'the own TikTok task returned exactly 40 of 40');
 // Two own tasks record no ceiling at all, so no claim can be made about them either way.
 assert.equal(starvationSignature(40,null,1).starved,false,'an unknown ceiling is not evidence of anything');
});

test('a handle a shared task collects but nothing watches is recorded, not dropped',async()=>{
 const {listUnrecognised,recordUnrecognised,clearUnrecognised,unrecognisedId}=await import('../lib/competitors.ts');
 const d=database();
 const now='2026-09-09T00:00:00.000Z';
 // A handle like example_unknown_handle can appear twice in the Instagram competitor dataset and is in
 // no account list, so lib/normalize.ts rejected both rows and nothing said why.
 await recordUnrecognised(d.db,[{handle:'example_unknown_handle',platform:'Instagram',task_env:'APIFY_TASK_IG_COMPETITORS',posts:2}],now);
 let seen=await listUnrecognised(d.db);
 assert.equal(seen.length,1);
 assert.equal(seen[0].handle,'example_unknown_handle');
 assert.equal(seen[0].posts_count,2);
 assert.equal(seen[0].task_env,'APIFY_TASK_IG_COMPETITORS');
 assert.equal(seen[0].id,unrecognisedId('Instagram','example_unknown_handle'));

 // A later run overwrites the count rather than adding to it. Two syncs reading one dataset must
 // not imply the creator posted twice as much.
 await recordUnrecognised(d.db,[{handle:'example_unknown_handle',platform:'Instagram',task_env:'APIFY_TASK_IG_COMPETITORS',posts:2}],'2026-09-10T00:00:00.000Z');
 seen=await listUnrecognised(d.db);
 assert.equal(seen.length,1);
 assert.equal(seen[0].posts_count,2);
 assert.equal(seen[0].first_seen_at,now,'first sighting is not rewritten');
 assert.equal(seen[0].last_seen_at,'2026-09-10T00:00:00.000Z');

 // Adding it through the form stops it being a surprise.
 await clearUnrecognised(d.db,'Instagram','example_unknown_handle');
 assert.deepEqual(await listUnrecognised(d.db),[]);
});

test('a database without the unrecognised table still syncs',async()=>{
 const {listUnrecognised,recordUnrecognised,clearUnrecognised}=await import('../lib/competitors.ts');
 const d=database();
 d.sql.exec('DROP TABLE unrecognised_handles');
 await recordUnrecognised(d.db,[{handle:'x',platform:'Instagram',task_env:null,posts:1}],'2026-09-09T00:00:00.000Z');
 await clearUnrecognised(d.db,'Instagram','x');
 assert.deepEqual(await listUnrecognised(d.db),[]);
});

test('seeding a source list that is already in step rewrites nothing, and a changed row is updated',async()=>{
 const d=database();
 await seedSources(d.db);
 const old='2000-01-01T00:00:00.000Z';
 d.sql.prepare('UPDATE sources SET updated_at=?').run(old);
 await seedSources(d.db);
 await listSources(d.db);
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM sources WHERE updated_at!=?').get(old).n,0,'a read does not stamp every row with now');
 const id=d.sql.prepare('SELECT id FROM sources LIMIT 1').get().id;
 d.sql.prepare('UPDATE sources SET handle=? WHERE id=?').run('drifted',id);
 await seedSources(d.db);
 const row=d.sql.prepare('SELECT handle,updated_at FROM sources WHERE id=?').get(id);
 assert.notEqual(row.handle,'drifted','config wins for identity columns');
 assert.notEqual(row.updated_at,old,'a row that changed is stamped');
 // A toggle made in the dashboard survives, and does not make the row look changed.
 const other=d.sql.prepare('SELECT id,enabled FROM sources WHERE id!=? LIMIT 1').get(id);
 d.sql.prepare('UPDATE sources SET enabled=?,updated_at=? WHERE id=?').run(other.enabled?0:1,old,other.id);
 await seedSources(d.db);
 const kept=d.sql.prepare('SELECT enabled,updated_at FROM sources WHERE id=?').get(other.id);
 assert.equal(kept.enabled,other.enabled?0:1);assert.equal(kept.updated_at,old);
});

test('a handle now on the watchlist is not offered as one nobody watches',async()=>{
 const {stillUnrecognised}=await import('../lib/competitors.ts');
 const row=(handle,platform)=>({id:platform+':'+handle,handle,platform,task_env:null,posts_count:2,first_seen_at:'2026-09-09T00:00:00.000Z',last_seen_at:'2026-10-07T00:00:00.000Z'});
 const left=stillUnrecognised([row('example_creator_three','TikTok'),row('stranger','TikTok'),row('example_creator_three','Instagram')],[{platform:'TikTok',handle:'example_creator_three'}]);
 assert.deepEqual(left.map(r=>r.id),['TikTok:stranger','Instagram:example_creator_three'],'matched by platform and handle, ignoring case');
});
