// Link lookup: paste an Instagram or TikTok video link, get its script, numbers and caption.
// Every Apify call here goes to an injected fetch; no test can spend money.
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
const {parseLink,lookupPost,lookupLink,listLookups,STATS_ACTOR}=await import('../lib/link-lookup.ts');
const {ON_DEMAND_DAILY_LIMIT,onDemandJob,storedSponsorship}=await import('../lib/transcripts.ts');
const {beatsFromSegments}=await import('../lib/beats.ts');
const {sponsorSignal}=await import('../lib/sponsored.ts');
const {examples}=await import('../lib/model.ts');

const options={sponsored:post=>sponsorSignal(post.raw).reason??storedSponsorship(post),beats:beatsFromSegments,now:new Date('2026-10-07T15:00:00Z')};
const env={APIFY_TOKEN:'test-token',APIFY_PAID_FREEZE_UNTIL:'off'};

function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 const db={prepare(query){return {bind(...values){return statement(query,values);},...statement(query,[])};},async batch(statements){return statements.map(s=>s.run());}};
 function statement(query,values){return {async all(){return {results:sql.prepare(query).all(...values)};},async first(){return sql.prepare(query).get(...values)??null;},async run(){const result=sql.prepare(query).run(...values);return {meta:{changes:Number(result.changes)}};}};}
 return {db,sql};
}

// A fake Apify: each actor answers with its own dataset, and every call is recorded.
function apify(datasets,{fail}={}){
 const calls=[];
 globalThis.fetch=async(url,init={})=>{
  const path=String(url).replace('https://api.apify.com/v2/','');calls.push({path,body:init.body?JSON.parse(init.body):null});
  const actor=path.match(/^acts\/([^/]+)\/runs/)?.[1];
  if(actor){if(fail===actor)return new Response(JSON.stringify({error:{type:'actor-failed'}}),{status:500});return Response.json({data:{id:'run-'+actor,status:'SUCCEEDED',defaultDatasetId:'ds-'+actor}});}
  const ds=path.match(/^datasets\/ds-([^/]+)\/items/)?.[1];
  if(ds)return Response.json(datasets[ds]??[]);
  throw new Error('Unexpected request '+path);
 };
 return calls;
}
const paidRuns=calls=>calls.filter(c=>/^acts\//.test(c.path)).map(c=>c.path.split('/')[1]);

const IG_ROW={url:'https://www.instagram.com/reel/Dz_895Koz9g/',code:'Dz_895Koz9g',pk:'4395499897397395296',title:'Comment “stew” and I’ll send you the recipe',img:'',duration:32.41,createTime:1791025582,likeCount:16148,commentCount:9885,userName:'example_creator_two',text:'You can now cook any stew with one pot.',segments:[{start:0,end:1.46,text:' You can now cook any stew with one pot,'},{start:1.46,end:3,text:' so you never pay again.'}],errMsg:''};
const TT_URL='https://www.tiktok.com/@example_creator_three/video/3711223344556677889';
const TT_WORDS={id:'3711223344556677889',url:TT_URL,transcript:'WEBVTT\n\n00:00:00.000 --> 00:00:02.260\nAI in your group chats\n\n00:00:02.260 --> 00:00:04.000\nwithout your control'};
const TT_STATS={id:'3711223344556677889',title:'Pots in your group kitchen #ai',views:1250,likes:40,comments:5,shares:3,bookmarks:13,channel:{username:'example_creator_three'},uploadedAt:1791263000,uploadedAtFormatted:'2026-10-06T05:03:20.000Z',video:{duration:39.984,cover:'https://cdn.example/media/1'}};

test('parseLink accepts reel, post and profile-prefixed Instagram links and full TikTok video links',()=>{
 for(const link of ['https://www.instagram.com/reel/Dz_895Koz9g/','instagram.com/p/Dz_895Koz9g?igsh=abc','https://www.instagram.com/example_creator_two/reel/Dz_895Koz9g/','https://m.instagram.com/reels/Dz_895Koz9g'])
  assert.equal(parseLink(link)?.key,'ig:Dz_895Koz9g',link);
 assert.equal(parseLink('https://www.instagram.com/reel/Dz_895Koz9g/').url,'https://www.instagram.com/reel/Dz_895Koz9g/');
 const tt=parseLink('https://www.tiktok.com/@Example_Creator_Three/video/3711223344556677889?is_from_webapp=1');
 assert.deepEqual({...tt},{platform:'TikTok',key:'tt:3711223344556677889',url:'https://www.tiktok.com/@Example_Creator_Three/video/3711223344556677889',handle:'example_creator_three'});
 for(const bad of ['','https://vm.tiktok.com/ZMabc/','https://www.instagram.com/example_creator_two/','https://youtube.com/shorts/x','not a link','https://evil.com/instagram.com/reel/X/'])assert.equal(parseLink(bad),null,bad);
});

test('an unknown Instagram reel is bought once: script, likes, comments, duration, creator, date, caption; views stay null with a reason',async()=>{
 const {db}=database();const calls=apify({'apple_yang~instagram-transcripts-scraper':[IG_ROW]});
 const first=await lookupLink(db,env,'https://www.instagram.com/reel/Dz_895Koz9g/?igsh=x',options);
 assert.equal(first.source,'bought');assert.equal(first.error,null);
 const p=first.post;
 assert.equal(p.id,'instagram:4395499897397395296');assert.equal(p.creator,'example_creator_two');assert.equal(p.platform,'Instagram');
 assert.equal(p.views,null);assert.match(p.missing_reason,/play count/);
 assert.equal(p.likes,16148);assert.equal(p.comments,9885);assert.equal(p.saves,null);assert.equal(p.duration,32.41);
 assert.equal(p.published_at,new Date(1791025582*1000).toISOString());
 assert.equal(p.raw.caption,IG_ROW.title);
 assert.equal(p.transcript_segments.length,2);assert.equal(p.transcript_source,'apify-instagram');assert.equal(p.hook_source,'transcript');
 assert.deepEqual(paidRuns(calls),['apple_yang~instagram-transcripts-scraper']);
 // Pasting the same reel again, in any form, costs nothing.
 const again=await lookupLink(db,env,'instagram.com/p/Dz_895Koz9g',options);
 assert.equal(again.source,'cache');assert.equal(again.post.id,p.id);
 assert.deepEqual(paidRuns(calls),['apple_yang~instagram-transcripts-scraper'],'the second paste started no actor');
 assert.equal((await listLookups(db)).length,1);
});

test('a TikTok link runs the transcript actor and the numbers actor, and maps saves from bookmarks',async()=>{
 const {db}=database();const calls=apify({'scrape-creators~best-tiktok-transcripts-scraper':[TT_WORDS],[STATS_ACTOR]:[TT_STATS]});
 const {post,source}=await lookupLink(db,env,TT_URL,options);
 assert.equal(source,'bought');
 assert.equal(post.id,'tiktok:3711223344556677889');assert.equal(post.creator,'example_creator_three');
 assert.equal(post.views,1250);assert.equal(post.likes,40);assert.equal(post.comments,5);assert.equal(post.saves,13);
 assert.equal(post.duration,39.984);assert.equal(post.published_at,'2026-10-06T05:03:20.000Z');
 assert.equal(post.raw.caption,'Pots in your group kitchen #ai');assert.equal(post.raw.thumbnailUrl,'https://cdn.example/media/1');
 assert.equal(post.transcript_segments[0].start,0);assert.equal(post.missing_reason,null);
 assert.deepEqual(paidRuns(calls).sort(),[STATS_ACTOR,'scrape-creators~best-tiktok-transcripts-scraper'].sort());
 assert.deepEqual(calls.find(c=>c.path.startsWith('acts/'+STATS_ACTOR)).body,{startUrls:[TT_URL],maxItems:1});
});

test('TikTok numbers that do not come back stay null and are named, while the script is still returned',async()=>{
 const {db}=database();apify({'scrape-creators~best-tiktok-transcripts-scraper':[TT_WORDS],[STATS_ACTOR]:[{noResults:true,error:true,message:'No post found'}]});
 const {post}=await lookupLink(db,env,TT_URL,options);
 for(const k of ['views','likes','comments','saves'])assert.equal(post[k],null,k);
 assert.match(post.missing_reason,/No post found/);assert.ok(post.transcript);
 assert.equal(post.creator,'example_creator_three','the handle in the link stands in when the numbers actor returns nothing');
});

test('a video already collected opens from the library and buys nothing when it has a script',async()=>{
 const {db,sql}=database();const calls=apify({});
 const stored={...examples()[0],id:'instagram:42',account_id:'example_creator_two-Instagram',example:false,url:'https://www.instagram.com/p/Dz_895Koz9g/',transcript:'already bought',transcript_source:'apify-instagram'};
 sql.prepare("INSERT INTO posts (id,account_id,published_at,url,format_class,human_reviewed,sponsored,payload) VALUES (?,?,?,?,?,0,0,?)").run(stored.id,stored.account_id,stored.published_at,stored.url,'other',JSON.stringify(stored));
 const result=await lookupLink(db,env,'https://www.instagram.com/reel/Dz_895Koz9g/',options);
 assert.equal(result.source,'library');assert.equal(result.post.id,'instagram:42');
 assert.equal(calls.length,0);
});

test('a spent daily ledger refuses before any actor starts',async()=>{
 const {db,sql}=database();const calls=apify({'apple_yang~instagram-transcripts-scraper':[IG_ROW]});
 sql.prepare("INSERT INTO daily_jobs (id,status,started_at,detail) VALUES (?,?,?,?)").run(onDemandJob(options.now),'succeeded',options.now.toISOString(),JSON.stringify({spent:ON_DEMAND_DAILY_LIMIT}));
 const result=await lookupLink(db,env,IG_ROW.url,options);
 assert.equal(result.post,null);assert.match(result.reason,/budget is spent/);assert.equal(calls.length,0);
});

test('a failed actor leaves no pending row, so the same link can be retried',async()=>{
 const {db}=database();apify({},{fail:'apple_yang~instagram-transcripts-scraper'});
 const failed=await lookupLink(db,env,IG_ROW.url,options);
 assert.equal(failed.post,null);assert.ok(failed.error);
 apify({'apple_yang~instagram-transcripts-scraper':[IG_ROW]});
 const retried=await lookupLink(db,env,IG_ROW.url,options);
 assert.equal(retried.source,'bought');
});

test('a second paste while the first is still running is refused instead of paying twice',async()=>{
 const {db,sql}=database();const calls=apify({'apple_yang~instagram-transcripts-scraper':[IG_ROW]});
 sql.prepare("INSERT INTO link_lookups (id,url,platform,status,created_at,updated_at) VALUES ('ig:Dz_895Koz9g',?, 'Instagram','pending',?,?)").run(IG_ROW.url,options.now.toISOString(),options.now.toISOString());
 const result=await lookupLink(db,env,IG_ROW.url,options);
 assert.match(result.reason,/already being looked up/);assert.equal(calls.length,0);
});

test('a link that is not a video is refused with how to paste one, and costs nothing',async()=>{
 const {db}=database();const calls=apify({});
 const result=await lookupLink(db,env,'https://www.instagram.com/example_creator_two/',options);
 assert.equal(result.post,null);assert.match(result.reason,/instagram\.com\/reel/);assert.equal(calls.length,0);
});

test('an Instagram reel with no date or speech keeps both unknown rather than guessed',()=>{
 const p=lookupPost(parseLink(IG_ROW.url),{...IG_ROW,createTime:null},undefined,options.now);
 assert.equal(p.published_at,new Date(0).toISOString());assert.match(p.missing_reason,/No post date/);
 assert.equal(p.views,null);
});
