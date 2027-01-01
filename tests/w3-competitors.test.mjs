// Competitors, wave 3: the stale-account notice, the server-side 404 for an unknown creator, and the stored tier following the roster.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync,readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('@/'))return next(new URL('../'+specifier.slice(2)+'.ts',import.meta.url).href,context);
 if(specifier.startsWith('.')&&context.parentURL){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){
 if(url.endsWith('.json')&&url.includes('/config/'))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};
 return next(url,context);
}});

const {staleAccounts,staleLines,STALE_DAYS}=await import('../lib/content-workspace/stale.ts');
const K=await import('../lib/creator-known.ts');
const {accounts}=await import('../lib/model.ts');

const NOW='2026-11-14T22:00:00.000Z';
const acct=(creator,platform,role='competitor')=>({id:`${creator}-${platform}`,creator,handle:creator,platform,role,tier:2,url:null});
const post=(creator,platform,publishedAt,over={})=>({id:creator+platform+publishedAt,creator,platform,own:false,publishedAt,accountId:`${creator}-${platform}`,...over});

test('an account with nothing new for 14 days or more is named with its silence; a quiet week, a new account and a switched-off source are not',()=>{
 assert.equal(STALE_DAYS,14);
 const accountsList=[acct('demo.creator','Instagram'),acct('demo.creator','TikTok'),acct('example_creator_three','Instagram'),acct('example_creator_three','TikTok'),acct('example_creator_four','Instagram','idea_only'),
  acct('example_creator_eight','Instagram'),acct('example_creator_six','Instagram'),acct('example_creator_two','TikTok'),acct('your_handle','Instagram','own')];
 const posts=[post('demo.creator','Instagram','2026-09-23T12:00:00Z'),post('demo.creator','Instagram','2026-08-01T12:00:00Z'),post('demo.creator','TikTok','2026-09-23T15:00:00Z'),
  post('example_creator_three','Instagram','2026-11-04T12:00:00Z'),post('example_creator_three','TikTok','2026-10-29T12:00:00Z'),post('example_creator_four','Instagram','2026-10-29T12:00:00Z'),
  post('example_creator_eight','Instagram','2026-11-08T12:00:00Z'),post('example_creator_two','TikTok','2026-09-01T12:00:00Z'),post('your_handle','Instagram','2026-01-01T00:00:00Z',{own:true}),
  post('nodate','Instagram','not a date')];
 const all=staleAccounts({accounts:accountsList,posts,now:NOW});
 assert.deepEqual(all.map(s=>[s.creator,s.platform,s.days]),[['example_creator_two','TikTok',74],['demo.creator','Instagram',52],['demo.creator','TikTok',52],['example_creator_four','Instagram',16],['example_creator_three','TikTok',16]]);
 assert.equal(all.find(s=>s.creator==='example_creator_four').ideaOnly,true);
 assert.ok(!all.some(s=>s.creator==='example_creator_eight'),'6 days is a quiet week, not stale');
 assert.ok(!all.some(s=>s.creator==='example_creator_six'),'no post at all is "not collected yet", a different notice');
 assert.ok(!all.some(s=>s.creator==='your_handle'),'never the owner');
 // With the enabled sources known, a switched-off source is not reported: that silence was chosen.
 const on=accountsList.filter(a=>!(a.creator==='example_creator_two')).map(a=>({handle:a.handle,platform:a.platform,role:a.role,lastRunAt:null,status:null,error:null}));
 const live=staleAccounts({accounts:accountsList,posts,now:NOW,sources:on});
 assert.ok(!live.some(s=>s.creator==='example_creator_two'));
 assert.deepEqual(staleLines(live),[{creator:'demo.creator',text:'52 days on Instagram, 52 days on TikTok'},{creator:'example_creator_four',text:'16 days on Instagram'},{creator:'example_creator_three',text:'16 days on TikTok'}]);
 // Unknown stays unknown: no accounts or an unreadable clock reports nothing rather than guessing.
 assert.deepEqual(staleAccounts({posts,now:NOW}),[]);assert.deepEqual(staleAccounts({accounts:accountsList,posts,now:'x'}),[]);
 // The sample posts carry no account id: creator and platform stand in.
 assert.equal(staleAccounts({accounts:[acct('a','TikTok')],posts:[{...post('a','TikTok','2026-10-01T00:00:00Z'),accountId:undefined}],now:NOW})[0].days,44);
});

test('the Competitors list and the creator page print the notice, and never in the sample preview',()=>{
 const list=readFileSync(new URL('../components/content-workspace/tables.tsx',import.meta.url),'utf8');
 assert.match(list,/const stale=useMemo\(\(\)=>fixture\?\[\]:staleLines\(staleAccounts\(/);
 assert.match(list,/className="cw-stale-notice" role="note"/);assert.match(list,/Stale · \{stale\.length\}/);assert.match(list,/title=\{`Nothing new for \$\{STALE_DAYS\} days or more`\}/);
 assert.match(list,/<Info label="Why stale"><p>\{STALE_WHY\}<\/p><\/Info>/,'the why is inside the Info');
 const page=readFileSync(new URL('../components/content-workspace/creator.tsx',import.meta.url),'utf8');
 assert.match(page,/const stale=fixture\?\[\]:staleAccounts\(\{accounts,posts,now\}\)\.filter\(s=>s\.creator===view\.creator\)/);
 assert.match(page,/Stale · \{stale\.map/);assert.match(page,/<Info label="Why stale"><p>\{STALE_WHY\}<\/p><\/Info>/);
});

function d1(setup){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 setup?.(sql);
 return {sql,db:{prepare(query){return {async all(){return {results:sql.prepare(query).all()};}};}}};
}

test('an unknown creator is a real 404: known names pass without case, an unreadable database decides nothing',async()=>{
 assert.equal(K.isWatchedCreator('example_creator_one',['example_creator_one']),true);assert.equal(K.isWatchedCreator('',['']),false);assert.equal(K.isWatchedCreator('mav',['example_creator_one']),false);
 // The reviewed roster needs no database, and your own accounts are not competitors.
 const rival=accounts.find(a=>!a.own).creator,mine=accounts.find(a=>a.own).creator;
 assert.equal(await K.creatorIsKnown(null,rival.toUpperCase()),true);
 assert.ok(!K.rosterCreators().includes(mine));
 const {db}=d1(sql=>{
  sql.prepare("INSERT INTO accounts (id,creator,handle,platform,tier,own,url) VALUES ('stored.one-TikTok','stored.one','stored.one','TikTok',2,0,NULL),('me-TikTok','me.myself','me','TikTok',0,1,NULL)").run();
 });
 assert.equal(await K.creatorIsKnown(db,'Stored.One'),true,'a stored account');
 assert.equal(await K.creatorIsKnown(db,'me.myself'),false,'the owner is not a competitor');
 assert.equal(await K.creatorIsKnown(db,'nobody.here'),false,'every list read, nobody by that name');
 assert.equal(await K.creatorIsKnown(null,'nobody.here'),null,'no database: not decided');
 assert.equal(await K.creatorIsKnown({prepare(){return {async all(){throw new Error('D1 down');}};}},'nobody.here'),null,'unreadable: not decided, so no false 404');
 // The page asks before rendering, skips the sample preview, and only a definite "no" is a 404.
 const page=readFileSync(new URL('../app/[...view]/page.tsx',import.meta.url),'utf8');
 assert.match(page,/creator!==null&&\(await searchParams\)\?\.fixture!=='handoff'&&await creatorIsKnown\([^)]*\)\.DB,creator\)===false\)notFound\(\)/);
});

test('the stored tier follows the roster instead of staying what it was first written as',()=>{
 const source=readFileSync(new URL('../lib/ingest.ts',import.meta.url),'utf8');
 assert.match(source,/ON CONFLICT\(id\) DO UPDATE SET tier=excluded\.tier WHERE accounts\.tier<>excluded\.tier/);
 const {sql}=d1();
 const upsert=sql.prepare("INSERT INTO accounts (id,creator,handle,platform,tier,own,url) VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET tier=excluded.tier WHERE accounts.tier<>excluded.tier");
 upsert.run('example_creator_two-Instagram','example_creator_two','example_creator_two','Instagram',2,0,'https://kept');
 assert.equal(Number(upsert.run('example_creator_two-Instagram','renamed','x','Instagram',1,0,null).changes),1);
 assert.deepEqual({...sql.prepare("SELECT creator,tier,url FROM accounts WHERE id='example_creator_two-Instagram'").get()},{creator:'example_creator_two',tier:1,url:'https://kept'},'only the tier moves');
 assert.equal(Number(upsert.run('example_creator_two-Instagram','example_creator_two','example_creator_two','Instagram',1,0,null).changes),0,'an unchanged tier writes nothing');
 // Every roster account's tier says how it is collected: tier 1 the daily task, tier 2 the weekly one.
 const cfg=JSON.parse(readFileSync(new URL('../config/sources.json',import.meta.url),'utf8'));
 for(const a of accounts.filter(a=>!a.own)){const s=cfg.sources.find(x=>x.account_id===a.id);assert.ok(s,a.id);assert.equal(s.shared_task_env.endsWith('_WEEKLY'),a.tier===2,a.id);}
});
