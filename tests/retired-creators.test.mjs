// A creator taken off the watchlist (retiredCreators in lib/model.ts ) keeps her stored posts in D1,
// but no list, ranking or recommendation may read them. Every shared read path is checked on one table that holds her posts as
// loud outliers: if any path let them through, they would top Hot now, the brief, Decode and the competitor medians.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';
import {now,at,world,seedDb,base} from './fixtures/post-world.mjs';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){if(url.endsWith('.json')&&url.includes('/config/'))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};return next(url,context);}});
const R=await import('../lib/posts-read.ts');
const A=await import('../lib/agent-api.ts');
const B=await import('../lib/agent-brief.ts');
const M=await import('../lib/model.ts');
const {readLabelRows}=await import('../lib/label-rows.ts');
const {listSources}=await import('../lib/sources.ts');
const {creatorIsKnown}=await import('../lib/creator-known.ts');
const {watchlistOf}=await import('../lib/automation.ts');
const sources=JSON.parse(readFileSync(new URL('../config/sources.json',import.meta.url),'utf8')).sources;

const ID=['example_retired_creator-Instagram','example_retired_creator-TikTok'];
// Her posts: recent, ten times anyone else's reach, with a caption, so no ranking could miss them.
const hers=ID.flatMap((account_id,k)=>Array.from({length:14},(_,i)=>({...base,id:account_id+'-p'+i,account_id,platform:k?'TikTok':'Instagram',creator:'example_retired_creator',
 published_at:at(i*0.5+0.2),observed_at:at(0.1),views:i===13?9e6:900000+i,comments:50,sponsored:false,url:k?`https://www.tiktok.com/@example_retired_creator/video/8${i}`:`https://www.instagram.com/p/so${i}/`,
 raw:{caption:'retired creator outlier '+i}})));
// world() draws from a shared random stream, so it is built once and both tables are made from the same rows.
const rest=world();
const D=seedDb([...rest,...hers]);
const cleanDb=seedDb(rest);
const herIds=new Set(hers.map(p=>p.id));
const mentions=x=>/example_retired/i.test(JSON.stringify(x));

test('she is off the account list and the source file, and her name is on the retired list',()=>{
 assert.deepEqual(M.retiredCreators,['example_retired_creator']);
 assert.ok(M.isRetired('Example_Retired_Creator')&&!M.isRetired('example_creator_two')&&!M.isRetired(null));
 assert.equal(M.accounts.some(a=>a.creator==='example_retired_creator'),false,'lib/model.ts roster');
 assert.equal(sources.some(s=>/example_retired/i.test(s.account_id+s.handle)),false,'config/sources.json');
});

test('the index read for lists leaves her out, and a read of her own id or accounts still finds her',async()=>{
 const every=await R.readMeta(D.db);
 assert.equal(every.some(m=>herIds.has(m.id)),false);
 assert.equal(every.length,(await R.readMeta(cleanDb.db)).length,'the rest of the table is untouched');
 assert.equal((await R.readMeta(D.db,{since:at(30)})).some(m=>herIds.has(m.id)),false,'a since read is a list too');
 assert.equal((await R.readMeta(D.db,{id:hers[0].id})).length,1,'the drawer and the film list open one post by id');
 assert.equal((await R.readMeta(D.db,{accountId:ID[0]})).length,14);
 assert.equal((await R.readMeta(D.db,{accounts:ID})).length,28,'search and ingest name accounts on purpose');
 assert.equal((await R.readPostById(D.db,hers[3].id)).post?.id,hers[3].id,'GET /api/posts/:id still opens her post');
});

test('/api/data, Hot now and the transcript backlog read posts that leave her out',async()=>{
 assert.equal((await R.readListPosts(D.db)).some(p=>herIds.has(p.id)),false,'readListPosts feeds /api/data: Competitors, Hot now, Decode, Ideas, creator page, Overview');
 const hot=await R.readHotPosts(D.db,168,now);
 assert.equal(hot.some(p=>herIds.has(p.id)),false,'readHotPosts feeds /api/hot and the agent hot read');
 assert.equal(hot.length,(await R.readHotPosts(cleanDb.db,168,now)).length);
 const win=await R.readWindowMeta(D.db,now.getTime()-14*86400000);
 assert.equal(win.some(m=>herIds.has(m.id)),false,'the remake window and its baselines');
 assert.equal((await R.readOutlierWindow(D.db,now.getTime()-14*86400000,now)).some(p=>herIds.has(p.id)),false,'POST /api/remake candidates');
});

test('the agent API (competitors, decode, brief, audit, hot) never names her',async()=>{
 const competitors=await A.competitorsView(D.db);
 assert.equal(mentions(competitors),false,'/api/agent/competitors');
 assert.deepEqual(competitors.watchlist,(await A.competitorsView(cleanDb.db)).watchlist,'the watchlist median and counts are the same as without her posts');
 assert.equal(mentions(await A.decodeView(D.db,30,now)),false,'/api/agent/decode');
 assert.equal(mentions(await B.readBrief(D.db,14,4,now)),false,'/api/agent/brief and what to record today');
 assert.equal(mentions(await B.readAudit(D.db,30,'all',now)),false,'/api/agent/audit');
 assert.equal(mentions(await A.hotView(D.db,10,now)),false,'/api/agent/hot');
});

test('the Jev labeller and the creator page do not see her either',async()=>{
 assert.equal((await readLabelRows(D.db)).some(r=>herIds.has(r.id)),false,'no Jev call is spent on her posts');
 // A stored sources row outlives the removal (rows are never deleted); it must not list her or keep her page alive.
 D.sql.prepare("INSERT INTO sources (id,handle,platform,enabled,source_role,created_at,updated_at) VALUES ('example_retired_creator-Instagram','example_retired_creator','Instagram',0,'competitor','x','x')").run();
 assert.equal((await listSources(D.db)).some(s=>/example_retired/.test(s.id)),false,'/api/data sources and the Sources page');
 assert.equal(await creatorIsKnown(D.db,'example_retired_creator'),false,'/competitors/example_retired_creator is a 404');
 assert.equal(await creatorIsKnown(D.db,' EXAMPLE_RETIRED_CREATOR '),false);
 assert.equal(await creatorIsKnown(D.db,'example_creator_two'),true,'the other creators are still known');
 assert.ok((await watchlistOf(D.db)).has('Instagram|example_retired_creator'),'a sweep still knows her, so it does not offer her back as an outside find');
});
