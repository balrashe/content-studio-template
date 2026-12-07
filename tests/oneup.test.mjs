// OneUp is read first for the own accounts and Apify stays the fallback. These tests hold the claims
// that make that safe: a OneUp row lands on the SAME post Apify stored (no duplicates), Facebook's
// different counter is labelled and never charted as a gain, a lagging YouTube 0 is never written,
// an older Apify read cannot overwrite OneUp, and the key never leaks into an error.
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
const {instagramPk,utc,oneupGet,syncOneUp,FACEBOOK_PLAYS_NOTE,FACEBOOK_COMMENTS_NOTE,TIKTOK_SAVES_NOTE,CARRIED_NOTE,oneupConfig}=await import('../lib/oneup.ts');
const {ingest}=await import('../lib/ingest.ts');
const {examples}=await import('../lib/model.ts');
const {dailyPerformance}=await import('../lib/performance.ts');
const samples=JSON.parse(readFileSync(new URL('./fixtures/oneup-samples.json',import.meta.url),'utf8'));
const sources=JSON.parse(readFileSync(new URL('../config/sources.json',import.meta.url),'utf8'));

function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 const statement=(query,values)=>({async all(){return {results:sql.prepare(query).all(...values)};},async first(){return sql.prepare(query).get(...values)??null;},async run(){const r=sql.prepare(query).run(...values);return {meta:{changes:Number(r.changes)}};},runSync(){const r=sql.prepare(query).run(...values);return {meta:{changes:Number(r.changes)}};}});
 const db={prepare(query){return {bind(...values){return statement(query,values);},...statement(query,[])};},async batch(statements){sql.exec('BEGIN');try{const results=statements.map(s=>s.runSync());sql.exec('COMMIT');return results;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 return {db,sql};
}
const NOW=new Date('2026-10-08T16:00:00.000Z');
/** A fetch that answers by endpoint and account, and records every URL it was asked for. */
function fakeOneUp(routes){
 const calls=[];
 const fetch=async url=>{calls.push(url);const u=new URL(url);const body=routes[u.pathname+'|'+u.searchParams.get('social_network_id')]??routes[u.pathname];if(typeof body==='number')return new Response('{}',{status:body});return body?Response.json(body):new Response('{}',{status:404});};
 return {fetch,calls,sleep:async()=>{}};
}
const own={
 '/api/instagram/posts|25451769347772413':samples.instagram_own,'/api/tiktok/posts|_678669d74AI68BuJTAOknRK6NBFMVai25mr':samples.tiktok_own,
 '/api/youtube/posts|KVnCkx2mivEM35lLjLRl1c6_':samples.youtube_own,'/api/facebook/reels|7909934158875724':samples.facebook_own
};
const stored=(id,account_id,url,published_at,views,raw={})=>({...examples()[0],id,account_id,example:false,views,likes:1,comments:1,saves:null,url,published_at,observed_at:'2026-10-08T12:30:00.000Z',human_reviewed:false,hook:null,theme:null,beats:[],missing_reason:'Apify',raw});

test('an Instagram shortcode decodes to the media pk Apify stores',()=>{
 // Pairs of url and id as the Apify collector writes them.
 assert.equal(instagramPk('https://www.instagram.com/p/DBwAxLT3sHp/'),'3490293090611020265');
 assert.equal(instagramPk('https://www.instagram.com/reel/DA9r5-lBjHD/'),'3476127587603198403');
 assert.equal(instagramPk('https://www.instagram.com/reel/DssdbHs126Z/?igsh=x'),'4263912354256219801');
 assert.equal(instagramPk('https://example.com/reel/abc/'),null);
 assert.equal(instagramPk(undefined),null);
});
test('OneUp timestamps are read as UTC, never as local time',()=>{
 assert.equal(utc('2026-10-07 16:02:00'),'2026-10-07T16:02:00.000Z');
 assert.equal(utc('2026-10-07T16:02:00Z'),'2026-10-07T16:02:00.000Z');
 assert.equal(utc(''),null);assert.equal(utc('not a date'),null);
});
test('a 503 is retried, a 401 is not, and the key never appears in an error',async()=>{
 let n=0;const flaky={fetch:async()=>++n<3?new Response('{}',{status:503}):Response.json({ok:1}),sleep:async()=>{}};
 assert.deepEqual(await oneupGet('/api/tiktok/posts',{social_network_id:'x'},'SECRET-KEY',flaky),{ok:1});assert.equal(n,3);
 n=0;const denied={fetch:async()=>{n++;return new Response('{}',{status:401});},sleep:async()=>{}};
 await assert.rejects(oneupGet('/api/tiktok/posts',{},'SECRET-KEY',denied),e=>{assert.equal(n,1);assert.doesNotMatch(e.message,/SECRET-KEY|apiKey/);return true;});
 const down={fetch:async()=>new Response('{}',{status:503}),sleep:async()=>{}};
 await assert.rejects(oneupGet('/api/x',{},'SECRET-KEY',down),e=>!/SECRET-KEY/.test(e.message));
});
test('config: every own account carries a OneUp id and every platform a full field map',()=>{
 const ownIds=Object.fromEntries(sources.sources.filter(s=>s.oneup_id).map(s=>[s.account_id,s.oneup_id]));
 assert.deepEqual(Object.keys(ownIds).sort(),['your_handle-Facebook','your_handle-Instagram','your_handle-TikTok','your_handle-YouTube']);
 for(const [platform,cfg] of Object.entries(oneupConfig.platforms)){
  for(const key of ['id','url','published_at','handle','views','likes'])assert.ok(cfg.fields[key],`${platform} maps ${key}`);
  assert.ok(cfg.posts.startsWith('/api/'),platform);
 }
 // Competitors cannot be read through OneUp: it only sees accounts the owner connected.
 assert.ok(sources.sources.filter(s=>s.oneup_id).every(s=>s.account_id.startsWith('your_handle-')));
});
test('without a key the sync reports it and touches nothing',async()=>{
 const d=database();const r=await syncOneUp(d.db,{},{now:NOW});
 assert.equal(r.ran,false);assert.match(r.error,/ONEUP_API_KEY/);
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM posts').get().n,0);
});

test('OneUp rows land on the stored posts, keep their URLs, and label what OneUp cannot say',async()=>{
 const d=database();
 await ingest(d.db,{posts:[
  stored('instagram:3490293090611020265','your_handle-Instagram','https://www.instagram.com/p/DBwAxLT3sHp/','2026-10-04T11:20:00.000Z',3500,{caption:'Comment AGENT',videoUrl:'x',thumbnailUrl:'https://old.example/thumb.jpg'}),
  stored('facebook:122100000000000123','your_handle-Facebook','https://www.facebook.com/reel/0050000000000001/','2026-10-04T15:40:00.000Z',1)
 ],runs:[]});
 const api=fakeOneUp(own);
 const r=await syncOneUp(d.db,{ONEUP_API_KEY:'k'},{now:NOW,client:api});
 assert.equal(r.error,null);
 assert.deepEqual(r.runs.map(x=>[x.account_id,x.status]).sort(),[['your_handle-Facebook','succeeded'],['your_handle-Instagram','succeeded'],['your_handle-TikTok','succeeded'],['your_handle-YouTube','succeeded']]);
 const post=id=>{const row=d.sql.prepare('SELECT payload FROM posts WHERE id=?').get(id);return row&&JSON.parse(row.payload);};
 // Same Instagram row, Apify's /p/ URL and extras kept, OneUp's count in.
 const ig=post('instagram:3490293090611020265');
 assert.equal(ig.views,1000000);assert.equal(ig.url,'https://www.instagram.com/p/DBwAxLT3sHp/');assert.equal(ig.raw.videoUrl,'x');assert.equal(ig.raw.metric_source,'oneup');
 assert.equal(ig.raw.oneup.media_url,undefined,'the expiring video URL is not stored');
 assert.equal(d.sql.prepare("SELECT COUNT(*) n FROM posts WHERE account_id='your_handle-Instagram'").get().n,2,'one matched, one new: no duplicate');
 assert.ok(post('instagram:'+instagramPk('https://www.instagram.com/reel/Dc35i0qP2fQ/')));
 // Facebook: matched by video id in the stored URL, plays labelled, the stored Apify comment count kept and said so.
 const fb=post('facebook:122100000000000123');
 assert.equal(fb.views,2);assert.equal(fb.comments,1);assert.ok(fb.missing_reason.includes(CARRIED_NOTE('Comments')));
 assert.equal(post('facebook:6468457379929626').comments,null,'nothing stored, nothing carried');assert.match(fb.missing_reason,new RegExp(FACEBOOK_PLAYS_NOTE.slice(0,40)));assert.ok(fb.missing_reason.includes(FACEBOOK_COMMENTS_NOTE));
 assert.equal(fb.published_at,'2026-10-04T15:40:00.000Z');
 assert.ok(post('facebook:6468457379929626'),'an unseen reel is keyed by its video id');
 // TikTok: query string stripped, saves null and said so, duration in seconds not minutes.
 const tt=post('tiktok:3787219053318614580');
 assert.equal(tt.url,'https://www.tiktok.com/@your_handle/video/3787219053318614580');assert.equal(tt.saves,null);assert.ok(tt.missing_reason.includes(TIKTOK_SAVES_NOTE));assert.equal(tt.duration,18);
 // YouTube: the settled short is read with its /shorts/ URL; the 23-hour-old 0 is left to Apify.
 assert.equal(post('youtube:k0965Mr0apt').url,'https://www.youtube.com/shorts/k0965Mr0apt');
 assert.equal(post('youtube:TUhzwVvISO0'),undefined);
 assert.match(r.runs.find(x=>x.account_id==='your_handle-YouTube').reason,/1 YouTube posts under 72 hours left to Apify/);
 // Snapshots say where they came from, so the chart can tell the counters apart.
 assert.equal(d.sql.prepare("SELECT json_extract(raw,'$.metric_source') s FROM metric_snapshots WHERE post_id=? ORDER BY observed_at DESC").get('instagram:3490293090611020265').s,'oneup');
 assert.ok(api.calls.every(u=>new URL(u).searchParams.get('preset')==='last_30_days'));
});

test('an Apify read older than the OneUp read is skipped, so Apify only fills gaps',async()=>{
 const d=database();
 await syncOneUp(d.db,{ONEUP_API_KEY:'k'},{now:NOW,client:fakeOneUp(own)});
 const apify={...stored('tiktok:3787219053318614580','your_handle-TikTok','https://www.tiktok.com/@your_handle/video/3787219053318614580','2026-10-03T13:30:00.000Z',530),observed_at:'2026-10-08T12:30:00.000Z',saves:4,missing_reason:null,hook:'x',likes:9,comments:1};
 const r=await ingest(d.db,{posts:[apify],runs:[]});
 assert.equal(r.imported,0);
 assert.equal(JSON.parse(d.sql.prepare('SELECT payload FROM posts WHERE id=?').get('tiktok:3787219053318614580').payload).views,200);
});

test('a TikTok save count Apify stored survives every OneUp read, and the next Apify read refreshes it',async()=>{
 const d=database();
 const apify=at=>({...stored('tiktok:3787219053318614580','your_handle-TikTok','https://www.tiktok.com/@your_handle/video/3787219053318614580','2026-10-03T13:30:00.000Z',530),observed_at:at,saves:at.startsWith('2026-10-08T12')?6:4,missing_reason:null,hook:'x',likes:9,comments:1});
 const saves=()=>JSON.parse(d.sql.prepare('SELECT payload FROM posts WHERE id=?').get('tiktok:3787219053318614580').payload);
 await ingest(d.db,{posts:[apify('2026-10-07T12:30:00.000Z')],runs:[]});
 await syncOneUp(d.db,{ONEUP_API_KEY:'k'},{now:new Date('2026-10-08T04:45:00.000Z'),client:fakeOneUp(own)});
 assert.equal(saves().saves,4);assert.equal(saves().views,200);assert.ok(saves().missing_reason.includes(CARRIED_NOTE('Saves')));
 // The morning Apify run is newer than the overnight OneUp read, so it lands, then OneUp keeps its saves.
 assert.equal((await ingest(d.db,{posts:[apify('2026-10-08T12:30:00.000Z')],runs:[]})).imported,1);
 await syncOneUp(d.db,{ONEUP_API_KEY:'k'},{now:NOW,client:fakeOneUp(own)});
 assert.equal(saves().saves,6);assert.equal(saves().views,200);
});

test('one failing account fails alone and says Apify stays the fallback',async()=>{
 const d=database();
 const r=await syncOneUp(d.db,{ONEUP_API_KEY:'k'},{now:NOW,client:fakeOneUp({...own,'/api/tiktok/posts|_678669d74AI68BuJTAOknRK6NBFMVai25mr':503})});
 const tt=r.runs.find(x=>x.account_id==='your_handle-TikTok');
 assert.equal(tt.status,'failed');assert.match(tt.reason,/503.*Apify stays the fallback/);
 assert.equal(r.runs.filter(x=>x.status==='succeeded').length,3);
 assert.equal(d.sql.prepare("SELECT last_run_status s FROM sources WHERE id='your_handle-TikTok'").get().s,'failed');
});

test('switching a post from a scraped count to OneUp re-baselines instead of charting a gain',()=>{
 const post={id:'facebook:1',account_id:'your_handle-Facebook',platform:'Facebook',own:true,example:false,published_at:'2026-10-01T12:00:00.000Z'};
 const snaps=[
  {post_id:'facebook:1',observed_at:'2026-10-06T12:30:00.000Z',views:4,source:null},
  {post_id:'facebook:1',observed_at:'2026-10-07T12:30:00.000Z',views:5,source:null},
  {post_id:'facebook:1',observed_at:'2026-10-08T13:00:00.000Z',views:260,source:'oneup'},
  {post_id:'facebook:1',observed_at:'2026-10-08T21:00:00.000Z',views:270,source:'oneup'}
 ];
 const days=dailyPerformance([post],snaps,3,new Date('2026-10-08T23:00:00.000Z'));
 const oct8=days.find(d=>d.date==='2026-10-08');
 assert.equal(oct8.views,10,'only the OneUp-to-OneUp change counts; the 5 to 260 switch does not');
 assert.equal(oct8.corrections,1);
 assert.equal(days.find(d=>d.date==='2026-10-07').views,1);
});

test('a sync reads raw records only for the stored posts OneUp returned, not for every own post',async()=>{
 const d=database();
 // Forty older own posts outside OneUp's window, each with a few KB of raw record, plus the two OneUp does return.
 const old=Array.from({length:40},(_,i)=>stored('instagram:9'+String(i).padStart(17,'0'),'your_handle-Instagram',`https://www.instagram.com/p/old${i}/`,'2026-08-01T00:00:00.000Z',100+i,{caption:'old '+i,blob:'z'.repeat(4000)}));
 await ingest(d.db,{posts:[...old,
  stored('instagram:3490293090611020265','your_handle-Instagram','https://www.instagram.com/p/DBwAxLT3sHp/','2026-10-04T11:20:00.000Z',3500,{caption:'Comment AGENT',videoUrl:'x'}),
  stored('facebook:122100000000000123','your_handle-Facebook','https://www.facebook.com/reel/0050000000000001/','2026-10-04T15:40:00.000Z',1)],runs:[]});
 const seen=[];const raw=d.db.prepare.bind(d.db);
 d.db.prepare=q=>{const s=raw(q);return {...s,bind(...v){seen.push({q,v});return s.bind(...v);}};};
 await syncOneUp(d.db,{ONEUP_API_KEY:'k'},{now:NOW,client:fakeOneUp(own)});
 const rawReads=seen.filter(x=>/\$\.raw/.test(x.q)&&/FROM posts/.test(x.q)&&!/INSERT|UPDATE/.test(x.q));
 assert.ok(rawReads.length>=1);
 for(const r of rawReads){
  assert.match(r.q,/WHERE id IN \(SELECT value FROM json_each\(\?\)\)/,'raw records are read by id only');
  assert.deepEqual(JSON.parse(r.v[0]).sort(),['facebook:122100000000000123','instagram:3490293090611020265'],'only the rows OneUp returned');
 }
 // The merge still keeps Apify's extras and lands the Facebook reel on the post its stored URL names.
 const post=id=>JSON.parse(d.sql.prepare('SELECT payload FROM posts WHERE id=?').get(id).payload);
 assert.equal(post('instagram:3490293090611020265').raw.videoUrl,'x');assert.equal(post('instagram:3490293090611020265').views,1000000);
 assert.equal(post('facebook:122100000000000123').views,2);
 assert.equal(post('instagram:9'+'0'.repeat(17)).views,100,'a post OneUp did not return is untouched');
});
