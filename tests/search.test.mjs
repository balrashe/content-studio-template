// lib/search.ts and GET /api/search: the workspace search over posts, transcripts and creators. Runs the real SQL against an
// in-memory copy of the migrations (tests/fixtures/post-world.mjs); no network and no spend.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {world,seedDb,at,base} from './fixtures/post-world.mjs';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){if(url.endsWith('.json')&&url.includes('/config/'))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};return next(url,context);}});
const S=await import('../lib/search.ts');
const {compute}=await import('../lib/model.ts');

const extra=[
 // One word placed in each field of a different post, so the ranking between fields can be read off directly.
 {...base,id:'rank-hook',account_id:'creator2-Instagram',creator:'creator2',published_at:at(40),views:9000,hook:'The zebracorn trick nobody uses',raw:{caption:'plain'}},
 {...base,id:'rank-transcript',account_id:'creator3-TikTok',creator:'creator3',platform:'TikTok',published_at:at(1),views:9000,transcript:'so the zebracorn method is simple and it works',transcript_segments:[],raw:{caption:'plain'}},
 {...base,id:'rank-caption',account_id:'creator4-Instagram',creator:'creator4',published_at:at(2),views:9000,raw:{caption:'save this zebracorn list'}},
 {...base,id:'rank-label',account_id:'creator5-TikTok',creator:'creator5',platform:'TikTok',published_at:at(3),views:9000,theme:'Zebracorn workflows',raw:{caption:'plain'}},
 {...base,id:'own-zebra',account_id:'your_handle-Instagram',creator:'your_handle',own:true,published_at:at(4),views:3000,hook:'my zebracorn take',raw:{}},
 // Only in the raw record, where other people's comments live: must not be a hit.
 {...base,id:'raw-only',account_id:'creator6-Instagram',creator:'creator6',published_at:at(5),views:9000,raw:{caption:'plain',latestComments:[{text:'zebracorn spam'}]}},
 {...base,id:'example-zebra',account_id:'example-creator-Instagram',creator:'Example creator',example:true,published_at:at(1),views:5000,hook:'zebracorn example',raw:{}},
 // Many matches in transcripts, to test the group cap.
 ...Array.from({length:12},(_,i)=>({...base,id:'many'+i,account_id:'creator7-TikTok',creator:'creator7',platform:'TikTok',published_at:at(10+i),views:1000+i,transcript:'we talk about quokkaflow here',transcript_segments:[],raw:{}})),
 {...base,id:'solo',account_id:'solo-TikTok',creator:'solo',platform:'TikTok',published_at:at(7),views:5000,hook:'yakmode on',raw:{}},
 {...base,id:'pct',account_id:'creator1-TikTok',creator:'creator1',platform:'TikTok',published_at:at(6),views:100,hook:'grew 100% in a week',raw:{}}
];
extra.push(
 {...base,id:'cap-hook',account_id:'creator2-Instagram',creator:'creator2',published_at:at(3),views:900,hook:'quokkazip caption line',hook_source:'caption',raw:{}},
 {...base,id:'said-hook',account_id:'creator2-Instagram',creator:'creator2',published_at:at(4),views:900,hook:'quokkazip said aloud',hook_source:'transcript',raw:{}}
);
const raw=[...world(),...extra];
const D=seedDb(raw);

test('terms are lower-cased words, capped, and short input sends nothing',()=>{
 assert.equal(S.searchTerms(''),null);assert.equal(S.searchTerms(' a '),null);assert.equal(S.searchTerms(null),null);
 assert.deepEqual(S.searchTerms('  Claude   CODE claude '),['claude','code']);
 assert.equal(S.searchTerms('a b c d e f g h').length,S.MAX_TERMS);
 assert.ok(S.searchTerms('x'.repeat(500))[0].length<=S.MAX_QUERY);
 assert.equal(S.likePattern('100%_\\'),'%100\\%\\_\\\\%');
});

test('the snippet shows the matched words in context without cutting a word in half',()=>{
 const s=S.snippetOf('one two three four five six seven eight nine ten zebracorn eleven twelve thirteen',['zebracorn'],20);
 assert.equal(s.match,'zebracorn');assert.ok(s.before.startsWith('…'));assert.ok(!/\S…$/.test(s.before.trim().slice(0,-1)));
 assert.equal(S.snippetOf('Zebracorn first',['zebracorn']).match,'Zebracorn','case is kept as written');
 assert.deepEqual(S.snippetOf('nothing here',['zebracorn']),{before:'',match:'',after:'nothing here'});
});

test('ranking: a hook beats a label, a label a caption, a caption a transcript, and the raw record is never a hit',async()=>{
 const r=await S.search(D.db,'zebracorn');
 assert.deepEqual(r.competitors.map(p=>[p.id,p.field]),[['rank-hook','hook'],['rank-label','label'],['rank-caption','caption'],['rank-transcript','transcript']]);
 assert.deepEqual(r.own.map(p=>p.id),['own-zebra']);
 assert.ok(!JSON.stringify(r).includes('raw-only'),'a word only in other people\'s comments is not a hit');
 assert.ok(!JSON.stringify(r).includes('example-zebra'),'example rows are never shown');
 const t=r.competitors.find(p=>p.id==='rank-transcript');
 assert.equal(t.snippet.match,'zebracorn');assert.match(t.snippet.after,/method/);
 // Only what the list draws: no transcript, payload or raw record travels back.
 assert.deepEqual(Object.keys(t).sort(),['creator','field','hook','hookIsCaption','id','multiple','own','platform','publishedAt','snippet','views']);
});

test('groups are capped per side, newest first within a field, and say when more matched',async()=>{
 const r=await S.search(D.db,'quokkaflow');
 assert.equal(r.competitors.length,S.GROUP_LIMIT);assert.equal(r.more.competitors,true);assert.equal(r.more.own,false);
 assert.deepEqual(r.competitors.map(p=>p.id),Array.from({length:S.GROUP_LIMIT},(_,i)=>'many'+i));
});

test('every term must match, in any field, and LIKE wildcards are literal',async()=>{
 assert.deepEqual((await S.search(D.db,'zebracorn trick')).competitors.map(p=>p.id),['rank-hook']);
 assert.equal((await S.search(D.db,'zebracorn nowhere')).competitors.length,0);
 assert.deepEqual((await S.search(D.db,'100%')).competitors.map(p=>p.id),['pct']);
 assert.equal((await S.search(D.db,'1_0')).competitors.length,0,'an underscore is not a wildcard');
});

test('the multiple is the account\'s own usual, as the workspace computes it, and null when unknown',async()=>{
 const computed=new Map(compute(raw.map(p=>JSON.parse(JSON.stringify(p)))).map(p=>[p.id,p]));
 const r=await S.search(D.db,'candle rub');
 assert.ok(r.competitors.length>0);
 for(const hit of r.competitors){const p=computed.get(hit.id);assert.equal(hit.multiple,p.sponsored?null:p.views_vs_floor,hit.id);}
 const solo=await S.search(D.db,'yakmode');
 assert.equal(solo.competitors[0].id,'solo');assert.equal(solo.competitors[0].multiple,null,'no prior posts: unknown, not zero');
});

test('a hit says whether its opening line is a caption, so the result can tag it',async()=>{
 const r=await S.search(D.db,'quokkazip');
 assert.deepEqual(r.competitors.map(p=>[p.id,p.hookIsCaption]).sort(),[['cap-hook',true],['said-hook',false]]);
});

test('creators match on name or handle, grouped across platforms, prefix first',async()=>{
 const r=await S.search(D.db,'creator1');
 // The exact name first even though the others have more posts; then prefixes by post count.
 assert.deepEqual(r.creators.map(c=>c.creator),['creator1','creator12','creator11','creator10']);
 const idea=(await S.search(D.db,'example_creator_f')).creators.find(c=>c.creator==='example_creator_four');
 assert.ok(idea.ideaOnly);assert.equal(idea.posts,30);
 const own=(await S.search(D.db,'your_handle')).creators[0];
 assert.equal(own.own,true);assert.ok(own.platforms.includes('TikTok')&&own.platforms.includes('Instagram'));
 // A handle that differs from the name still finds the creator, and a source row's role is read (example_creator_one is example_creator_one_tt on TikTok).
 const sources=[{id:'example_creator_one-Instagram',handle:'example_creator_one',platform:'Instagram',source_role:'competitor'},{id:'example_creator_one-TikTok',handle:'example_creator_one_tt',platform:'TikTok',source_role:'competitor'}];
 const mav=S.matchCreators(sources,[{account_id:'example_creator_one-TikTok',n:4}],['one_tt']);
 assert.deepEqual(mav.map(c=>[c.creator,c.posts,c.platforms.length]),[['example_creator_one',4,2]]);
});

test('nothing is queried for an empty search, and the post statement reads payload once per match',async()=>{
 const before=D.counter.statements.length;
 assert.deepEqual((await S.search(D.db,'a')).competitors,[]);
 assert.equal(D.counter.statements.length,before);
 const {sql}=S.postSearchSql(['zebracorn']);
 assert.match(sql,/payload LIKE \? ESCAPE/);assert.match(sql,/row_number\(\) OVER \(PARTITION BY/);
});

const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({appType:'custom',configFile:false,cacheDir:'node_modules/.vite-test',root,resolve:{alias:{'@':root}},server:{middlewareMode: true, hmr: false, ws: false},
 plugins:[{name:'stub-cloudflare-workers',enforce:'pre',resolveId:id=>id==='cloudflare:workers'?'\0cfw':null,load:id=>id==='\0cfw'?'export const env={};':null}]});
after(async()=>{await vite.close();});
const {env}=await vite.ssrLoadModule('cloudflare:workers');
const {GET}=await vite.ssrLoadModule('/app/api/search/route.ts');
const reset=v=>{for(const k of Object.keys(env))delete env[k];Object.assign(env,v);};

test('the route refuses the ingest token and anyone who is not the owner, before touching the database',async()=>{
 const touched=[];
 reset({APP_ENV:'production',ACCESS_TEAM_DOMAIN:'https://studio-test.cloudflareaccess.com',ACCESS_AUD:'studio',OWNER_EMAIL:'owner@example.com',INGEST_TOKEN:'test-only-machine-secret',DB:{prepare(q){touched.push(q);throw new Error('must not be read');},batch(){touched.push('batch');throw new Error('must not be read');}}});
 for(const headers of [{authorization:'Bearer test-only-machine-secret'},{},{'cf-access-authenticated-user-email':'owner@example.com'}]){
  const res=await GET(new Request('https://studio.example.com/api/search?q=claude',{headers}));
  assert.equal(res.status,401,JSON.stringify(headers));
 }
 assert.deepEqual(touched,[]);
});

test('the route answers the owner in development with grouped results and no-store',async()=>{
 reset({APP_ENV:'development',DB:D.db});
 const res=await GET(new Request('http://localhost/api/search?q=zebracorn'));
 assert.equal(res.status,200);assert.equal(res.headers.get('cache-control'),'private, no-store');
 const body=await res.json();
 assert.equal(body.competitors[0].id,'rank-hook');assert.equal(typeof body.tookMs,'number');
 assert.equal((await GET(new Request('http://localhost/api/search?q='+'x'.repeat(400)))).status,400);
 reset({APP_ENV:'development',DB:{prepare(){throw new Error('D1_ERROR: no such table: posts');},batch(){throw new Error('D1_ERROR: no such table: posts');}}});
 const failed=await GET(new Request('http://localhost/api/search?q=zebracorn'));
 const body503=await failed.json();
 assert.equal(failed.status,503);assert.match(body503.error,/Search is unavailable/);assert.equal(body503.code,'db_missing','the shared error shape, so the page can name the next step');
 const tooLong=await (await GET(new Request('http://localhost/api/search?q='+'x'.repeat(400)))).json();assert.equal(tooLong.code,'invalid_request');
});
