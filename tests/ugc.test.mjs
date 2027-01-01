// The UGC view shows your client accounts. The claim that matters most is the one the owner
// asked for: client work never pollutes the your_handle numbers. These tests hold that, plus the honest
// arithmetic on the page (null is not zero, a lagging YouTube count is not a flop) and the Hooks tab
// being gone with "What wins" in its place.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){if(/\/config\/[a-z-]+\.json$/.test(url))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};return next(url,context);}});
const {ugcAccounts,ugcClients,summarize,withinDays,totalFollowers}=await import('../lib/ugc-model.ts');
const {toUgcPost,syncUgc,readUgc}=await import('../lib/ugc.ts');
const {accounts}=await import('../lib/model.ts');
const {YOUTUBE_LAG_NOTE,instagramPk}=await import('../lib/oneup.ts');
const samples=JSON.parse(readFileSync(new URL('./fixtures/oneup-samples.json',import.meta.url),'utf8'));
const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');

function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 const statement=(query,values)=>({async all(){return {results:sql.prepare(query).all(...values)};},async first(){return sql.prepare(query).get(...values)??null;},async run(){const r=sql.prepare(query).run(...values);return {meta:{changes:Number(r.changes)}};},runSync(){const r=sql.prepare(query).run(...values);return {meta:{changes:Number(r.changes)}};}});
 const db={prepare(query){return {bind(...values){return statement(query,values);},...statement(query,[])};},async batch(statements){sql.exec('BEGIN');try{const results=statements.map(s=>s.runSync());sql.exec('COMMIT');return results;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 return {db,sql};
}
const NOW=new Date('2026-10-08T16:00:00.000Z');
const byId=id=>ugcAccounts.find(a=>a.id===id);
const fake=routes=>({sleep:async()=>{},fetch:async url=>{const u=new URL(url);const body=routes[u.pathname+'|'+u.searchParams.get('social_network_id')];return typeof body==='number'?new Response('{}',{status:body}):body?Response.json(body):new Response('{}',{status:404});}});

test('the registry is well formed and shares no account with the your_handle roster',()=>{
 const ids=ugcAccounts.map(a=>a.id);assert.equal(new Set(ids).size,ids.length);
 const clients=new Set(ugcClients.map(c=>c.id));
 for(const a of ugcAccounts){
  assert.ok(clients.has(a.client),a.id);assert.ok(a.platform===null||['Instagram','TikTok','YouTube','Facebook'].includes(a.platform),a.id);
  // The id never encodes the client, so reassigning a client is a one-field edit.
  assert.equal(a.id,`${(a.platform??'unknown').toLowerCase()}-${a.handle}`);
 }
 // A UGC id or handle on the roster would let ingest file client posts as your_handle's.
 const roster=new Set(accounts.map(a=>a.id)),handles=new Set(accounts.map(a=>a.platform+':'+a.handle.toLowerCase()));
 for(const a of ugcAccounts){assert.ok(!roster.has(a.id),a.id);assert.ok(!handles.has(a.platform+':'+a.handle.toLowerCase()),a.handle);}
 const ownOneUp=new Set(JSON.parse(read('config/sources.json')).sources.map(s=>s.oneup_id).filter(Boolean));
 for(const a of ugcAccounts)assert.ok(!ownOneUp.has(a.oneup_id),a.id+' is an own account');
});

test('the confirmed list: the example clients and the free own group, brand accounts excluded',()=>{
 assert.deepEqual(ugcClients.map(c=>c.name),['Client A','Client B','Client C','Client D','Free / own','Unassigned']);
 assert.equal(ugcAccounts.length,13);assert.equal(ugcAccounts.filter(a=>a.oneup_id).length,10);
 assert.equal(byId('youtube-example_ugc_03').client,'client_b','the YouTube channel stays with Client B, as in OneUp');
 assert.deepEqual(ugcAccounts.filter(a=>a.client==='free').map(a=>a.id),['instagram-example_ugc_06','tiktok-example_ugc_06']);
 assert.equal(ugcClients.find(c=>c.id==='free').free,true);
 assert.ok(!ugcAccounts.some(a=>['client_x','client_y'].includes(a.client)),'accounts of clients that are not set up yet are not listed');
 assert.equal(byId('instagram-example_ugc_07').client,'unassigned');
 assert.ok(ugcAccounts.every(a=>a.platform),'every account has a known platform now');
 for(const a of ugcAccounts.filter(a=>!a.oneup_id))assert.match(a.note,/Not connected to OneUp/,a.id);
 for(const brand of ['25451769347772413','_678669d74AI68BuJTAOknRK6NBFMVai25mr','KVnCkx2mivEM35lLjLRl1c6_','7909934158875724','28723622595668162'])assert.ok(!ugcAccounts.some(a=>a.oneup_id===brand),brand);
 for(const a of ugcAccounts)assert.equal(a.url,{Instagram:`https://www.instagram.com/${a.handle}`,TikTok:`https://www.tiktok.com/@${a.handle}`,YouTube:`https://www.youtube.com/@${a.handle}`}[a.platform]);
});

test('a OneUp row becomes a UGC post with shares, and a young YouTube 0 becomes unknown',()=>{
 const ig=toUgcPost(byId('instagram-example_ugc_05'),samples.instagram_ugc.data.posts[0],NOW.toISOString(),NOW);
 assert.equal(ig.id,'instagram:'+instagramPk('https://www.instagram.com/reel/DJhou4u8mkH/'));assert.match(ig.id,/^instagram:\d{15,}$/);
 assert.equal(ig.views,2000000);assert.equal(ig.shares,70);assert.equal(ig.url,'https://www.instagram.com/reel/DJhou4u8mkH/');assert.equal(ig.published_at,'2026-10-05T07:50:00.000Z');
 assert.match(ig.caption,/Example caption/);assert.doesNotMatch(ig.missing_reason??'',/Hook, format/);
 const [old,young]=samples.youtube_ugc.data.posts.map(r=>toUgcPost(byId('youtube-example_ugc_04_yt'),r,NOW.toISOString(),NOW));
 assert.equal(old.views,2000000);assert.equal(old.url,'https://www.youtube.com/shorts/ChERRGJfZTx');
 assert.equal(young.views,null,'OneUp reads 0 while YouTube analytics catch up');assert.ok(young.missing_reason.includes(YOUTUBE_LAG_NOTE));
});

test('TikTok, Instagram and YouTube rows carry the OneUp cover image, and a re-read replaces an expiring one',async()=>{
 const tt=toUgcPost(byId('tiktok-example_ugc_04'),samples.tiktok_own.data.posts[0],NOW.toISOString(),NOW);
 assert.match(tt.thumbnail,/^https:\/\/cdn\.example\//);
 assert.match(toUgcPost(byId('instagram-example_ugc_05'),samples.instagram_ugc.data.posts[0],NOW.toISOString(),NOW).thumbnail,/^https:\/\/cdn\.example\//);
 assert.match(toUgcPost(byId('youtube-example_ugc_04_yt'),samples.youtube_ugc.data.posts[0],NOW.toISOString(),NOW).thumbnail,/^https:\/\/cdn\.example\//);
 const d=database(),ttRows=thumb=>({data:{posts:[{...samples.tiktok_own.data.posts[0],thumbnail_url:thumb}]}});
 for(const [i,thumb] of ['https://cdn.example/media/1','https://cdn.example/media/new.jpeg'].entries())
  await syncUgc(d.db,{ONEUP_API_KEY:'k'},{now:new Date(NOW.getTime()+i*8*3600000),accounts:[byId('tiktok-example_ugc_04')],client:fake({'/api/tiktok/posts|_678hu1PR7Ih3fYlRj7m8atCR1VrpPcWdFc6':ttRows(thumb),'/api/tiktok/overview|_678hu1PR7Ih3fYlRj7m8atCR1VrpPcWdFc6':samples.tiktok_overview})});
 assert.equal(d.sql.prepare('SELECT thumbnail FROM ugc_posts').get().thumbnail,'https://cdn.example/media/new.jpeg');
 assert.match(read('components/content-workspace/ugc.tsx'),/<RowThumb id=\{p\.id\} src=\{https\(p\.thumbnail\)\}/,'the row uses the shared picture, which swaps a failed image for the pastel');
});

test('summaries never turn a missing count into zero',()=>{
 const p=(views,likes=1,comments=0,shares=0)=>({id:Math.random()+'',account_id:'a',published_at:'2026-10-07T00:00:00Z',url:'u',caption:null,thumbnail:null,views,likes,comments,shares,saves:null,observed_at:'',missing_reason:null});
 const s=summarize([p(100,5,3,2),p(300,10),p(null,50)]);
 assert.equal(s.posts,3);assert.equal(s.measured,2);assert.equal(s.views,400);
 // Likes plus comments over views, on posts where all three are measured; shares stay out because Instagram and YouTube
 // never report them (changed deliberately in W4c: the old rate added a missing share or like count as 0).
 assert.equal(s.engagement,(5+3+10+0)/400,'the unmeasured post\'s 50 likes do not inflate the rate');assert.equal(s.engaged,2);
 const partial=summarize([p(100,5,3),p(1000,null,4)]);assert.equal(partial.engaged,1);assert.equal(partial.engagement,8/100,'a post with no like count is left out of the rate, not added as 0 likes');
 assert.equal(s.medianViews,200);assert.equal(s.best.views,300);
 const none=summarize([p(null)]);assert.equal(none.views,null);assert.equal(none.engagement,null);assert.equal(none.medianViews,null);
 assert.equal(summarize([]).views,null);
 assert.equal(withinDays([{...p(1),published_at:'2026-09-01T00:00:00Z'},p(2)],7,NOW).length,1);
 assert.equal(totalFollowers([{state:null},{state:{followers:null}}]),null);
 assert.equal(totalFollowers([{state:{followers:5}},{state:{followers:27}},{state:null}]),32);
});

test('a UGC sync writes only the UGC tables, records followers and failures, and reads back joined',async()=>{
 const d=database();
 const accountsUnderTest=[byId('instagram-example_ugc_05'),byId('youtube-example_ugc_04_yt'),byId('tiktok-example_ugc_04'),{...byId('instagram-example_ugc_02'),oneup_id:null}];
 const r=await syncUgc(d.db,{ONEUP_API_KEY:'k'},{now:NOW,accounts:accountsUnderTest,client:fake({
  '/api/instagram/posts|25897986688249228':samples.instagram_ugc,'/api/instagram/overview|25897986688249228':samples.instagram_overview,
  '/api/youtube/posts|KVLVPD996YjmwhpFGAZdFwQe':samples.youtube_ugc,'/api/youtube/overview|KVLVPD996YjmwhpFGAZdFwQe':500,
  '/api/tiktok/posts|_678hu1PR7Ih3fYlRj7m8atCR1VrpPcWdFc6':401
 })});
 assert.deepEqual(r.accounts.map(a=>[a.account_id,a.status]),[['instagram-example_ugc_05','succeeded'],['youtube-example_ugc_04_yt','succeeded'],['tiktok-example_ugc_04','failed'],['instagram-example_ugc_02','skipped']]);
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM posts').get().n,0,'client posts never enter the your_handle posts table');
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM metric_snapshots').get().n,0);
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM ugc_posts').get().n,4);
 const state=id=>d.sql.prepare('SELECT * FROM ugc_accounts WHERE account_id=?').get(id);
 assert.equal(state('instagram-example_ugc_05').followers,6);
 assert.equal(state('instagram-example_ugc_05').source,'oneup','the page names the collector that wrote the row');
 assert.equal(state('youtube-example_ugc_04_yt').followers,null,'a failed overview keeps the posts and leaves followers unknown');
 assert.equal(state('tiktok-example_ugc_04').last_status,'failed');assert.match(state('tiktok-example_ugc_04').last_error,/401/);
 // A later failure keeps the last good follower count instead of blanking it.
 await syncUgc(d.db,{ONEUP_API_KEY:'k'},{now:new Date(NOW.getTime()+3600000),accounts:[byId('instagram-example_ugc_05')],client:fake({'/api/instagram/posts|25897986688249228':samples.instagram_ugc,'/api/instagram/overview|25897986688249228':503})});
 assert.equal(state('instagram-example_ugc_05').followers,6);
 const payload=await readUgc(d.db,NOW);
 assert.equal(payload.accounts.length,ugcAccounts.length,'every registry account is listed, read or not');
 const client_d=payload.accounts.find(a=>a.id==='instagram-example_ugc_05');
 assert.equal(client_d.clientName,'Client D');assert.equal(client_d.posts.length,2);assert.equal(client_d.posts[0].published_at>client_d.posts[1].published_at,true);
 assert.equal(payload.accounts.find(a=>a.id==='instagram-example_ugc_01').state,null);
});

// /api/data's answer is checked on a seeded UGC row and payment in tests/ugc-auth.test.mjs, and the route's auth with real
// requests there. What stays here is the lint-style guard that the shared libraries and the overview never name UGC.
test('the overview and the shared libraries never name UGC',()=>{
 for(const file of ['app/api/data/route.ts','lib/content-workspace/provider.ts','lib/content-workspace/metrics.ts','lib/model.ts','lib/ingest.ts'])assert.doesNotMatch(read(file),/ugc/i,file);
});

test('the Hooks tab is gone, UGC has its own mode, and /hooks lands on What wins',()=>{
 const shell=read('components/content-workspace/shell.tsx'),routes=read('lib/content-workspace/routes.ts');
 assert.doesNotMatch(routes,/\['hooks','/);assert.match(routes,/ugcPaths=\[\['ugc','UGC overview','\/ugc'\]\]/);
 assert.match(shell,/cw-view-switch/);assert.match(routes,/hooks:'wins'/);
 assert.ok(!existsSync(new URL('../components/dashboard.tsx',import.meta.url)),'the old shell, which once held the Hooks tab, is gone');
 assert.ok(!existsSync(new URL('../components/hooks-panel.tsx',import.meta.url)));
});

// Audit 2026-10-09, finding 11: a refresh that reads no view count kept overwriting a good one with null.
test('a UGC refresh with no view count keeps the last good views, with when and by whom they were read',async()=>{
 const d=database(),route='/api/instagram/posts|25897986688249228';
 const sync=(at,body)=>syncUgc(d.db,{ONEUP_API_KEY:'k'},{now:at,accounts:[byId('instagram-example_ugc_05')],client:fake({[route]:body,'/api/instagram/overview|25897986688249228':samples.instagram_overview})});
 await sync(NOW,samples.instagram_ugc);
 const row=()=>d.sql.prepare('SELECT views,observed_at,views_observed_at,views_source FROM ugc_posts ORDER BY published_at DESC').get();
 const first=row();assert.ok(first.views>0);assert.equal(first.views_observed_at,NOW.toISOString());assert.equal(first.views_source,'oneup');
 const blank=structuredClone(samples.instagram_ugc);for(const p of blank.data.posts)delete p.stats.views;
 const later=new Date(NOW.getTime()+8*3600000);
 await sync(later,blank);
 const kept=row();
 assert.equal(kept.views,first.views,'the good count survives');assert.equal(kept.observed_at,later.toISOString(),'the row itself was re-read');
 assert.equal(kept.views_observed_at,NOW.toISOString(),'and still says when the views were actually read');assert.equal(kept.views_source,'oneup');
 const fresh=structuredClone(samples.instagram_ugc);for(const p of fresh.data.posts)p.stats.views=(p.stats.views??0)+100;
 const latest=new Date(NOW.getTime()+16*3600000);await sync(latest,fresh);
 assert.equal(row().views,first.views+100);assert.equal(row().views_observed_at,latest.toISOString(),'a real new count replaces it');
 assert.match(read('components/content-workspace/ugc.tsx'),/Views kept from the \$\{p\.views_source\?\?'earlier'\} read at/);
});

test('a read older than two days is stale, so an empty recent window is unknown rather than zero',async()=>{
 const {isStale,STALE_AFTER_HOURS}=await import('../lib/ugc-model.ts');
 const now=Date.parse('2026-11-14T12:00:00Z');
 assert.equal(STALE_AFTER_HOURS,48);
 assert.equal(isStale('2026-11-14T04:00:00Z',now),false,'an 8-hour read is current');
 assert.equal(isStale('2026-11-12T13:00:00Z',now),false,'under two days is current');
 assert.equal(isStale('2026-10-09T12:00:00Z',now),true,'36 days ago is stale');
 assert.equal(isStale(null,now),false,'never read is its own state ("Not read yet"), not a stale one');
 assert.equal(isStale('not a date',now),false);
});
