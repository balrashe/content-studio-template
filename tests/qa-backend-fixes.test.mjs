// The 2026-11-13 backend QA findings, each run against the real code: long search words and pasted links, ingest reading
// only the rows a batch touches, snapshots only when they add a point, a known duration never overwritten with null, the
// slimmer /api/data post, and a refused Jev key stopping the run. In-memory D1 over the real migrations; nothing is spent.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {world,seedDb,at,base} from './fixtures/post-world.mjs';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){if(/\/config\/[a-z-]+\.json$/.test(url))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};return next(url,context);}});
const S=await import('../lib/search.ts');
const {ingest,addsPoint}=await import('../lib/ingest.ts');
const {compute,accounts}=await import('../lib/model.ts');
const {envelope,oneupSource}=await import('../lib/oneup.ts');
const {normalize}=await import('../lib/normalize.ts');
const J=await import('../lib/jev.ts');

/** In-memory D1 that logs every statement and, like D1, refuses a LIKE pattern over 50 bytes. */
function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 const log=[];
 const guard=(q,v)=>{if(/LIKE \?/.test(q))for(const x of v)if(typeof x==='string'&&x.startsWith('%')&&new TextEncoder().encode(x).length>50)throw new Error('D1_ERROR: LIKE or GLOB pattern too complex');};
 const statement=(q,v)=>({async all(){log.push(q);guard(q,v);return {results:sql.prepare(q).all(...v)};},async first(){log.push(q);return sql.prepare(q).get(...v)??null;},
  async run(){log.push(q);const r=sql.prepare(q).run(...v);return {meta:{changes:Number(r.changes)},results:[]};},
  runSync(){log.push(q);guard(q,v);if(/^\s*(SELECT|WITH)/i.test(q))return {results:sql.prepare(q).all(...v),meta:{changes:0}};const r=sql.prepare(q).run(...v);return {meta:{changes:Number(r.changes)},results:[]};}});
 const db={prepare(q){return {bind(...v){return statement(q,v);},...statement(q,[])};},async batch(list){sql.exec('BEGIN');try{const out=list.map(s=>s.runSync());sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 return {db,sql,log};
}

/* ---------------------------------------------------------------- 1. search */

const LONG='supercalifragilisticexpialidociousworkflowautomationsetup'+'abc';
const tiktok='https://www.tiktok.com/@demo.creator/video/3723455154080830209';
function searchDb(){
 const d=database();
 const rows=[...world(),
  {...base,id:'long-word',account_id:'creator2-Instagram',creator:'creator2',published_at:at(3),views:9000,hook:'try '+LONG+' today',raw:{caption:'plain'}},
  {...base,id:'tiktok:3723455154080830209',account_id:'creator3-TikTok',creator:'creator3',platform:'TikTok',published_at:at(2),views:5000,hook:'the pasted one',url:tiktok,raw:{caption:'x'}},
  {...base,id:'instagram:'+'9'.repeat(5),account_id:'creator4-Instagram',creator:'creator4',published_at:at(2),views:5000,hook:'stored as /p/',url:'https://www.instagram.com/p/DBwAxLT3sHp/',raw:{caption:'x'}}];
 const ins=d.sql.prepare('INSERT INTO posts (id,account_id,published_at,url,format_class,sponsored,payload) VALUES (?,?,?,?,?,?,?)');
 for(const p of rows)ins.run(p.id,p.account_id,p.published_at,p.url??'',p.format_class,p.sponsored?1:0,JSON.stringify(p));
 return d;
}

test('a word of 49 or more characters is searched with instr(), never a LIKE pattern D1 refuses',async()=>{
 assert.equal(LONG.length,60);assert.equal(S.fitsLike('x'.repeat(48)),true);assert.equal(S.fitsLike('x'.repeat(49)),false);
 const d=searchDb();
 const r=await S.search(d.db,LONG.toUpperCase());
 assert.deepEqual(r.competitors.map(p=>p.id),['long-word']);assert.equal(r.competitors[0].field,'hook');
 assert.deepEqual((await S.search(d.db,'zz'+'q'.repeat(70))).competitors,[],'a long word that matches nothing is an empty list, not an error');
 // A short word still takes the cheap LIKE prefilter.
 assert.match(S.postSearchSql(['claude']).sql,/payload LIKE \? ESCAPE/);assert.match(S.postSearchSql([LONG]).sql,/instr\(lower\(payload\),\?\)>0/);
});

test('a pasted post link finds that post by its url or the id it carries; an unknown link is searched as text',async()=>{
 const d=searchDb();
 assert.deepEqual((await S.search(d.db,tiktok+'?is_from_webapp=1&sender_device=pc')).competitors.map(p=>p.id),['tiktok:3723455154080830209']);
 // An Instagram /reel/ link names the post stored under /p/, through the shortcode.
 const pk=S.linkKeys('https://www.instagram.com/reel/DBwAxLT3sHp/?igsh=abc').ids[0];
 assert.match(pk,/^instagram:\d+$/);
 d.sql.prepare('UPDATE posts SET id=?,payload=json_set(payload,\'$.id\',?) WHERE id=?').run(pk,pk,'instagram:99999');
 assert.deepEqual((await S.search(d.db,'https://instagram.com/reel/DBwAxLT3sHp/?igsh=abc')).competitors.map(p=>p.id),[pk]);
 assert.deepEqual(S.linkKeys('https://youtu.be/1HMKOphfhky').ids,['youtube:1HMKOphfhky']);
 assert.equal(S.linkKeys('claude code'),null);
 const none=await S.search(d.db,'https://www.tiktok.com/@nobody/video/1234567890123456789');
 assert.deepEqual([none.own,none.competitors],[[],[]]);
});

/* ---------------------------------------------------------------- 2. ingest */

const competitor=accounts.find(a=>!a.own&&a.platform==='Instagram'&&!a.ideaOnly);
const own=accounts.find(a=>a.own&&a.platform==='Instagram');
const ig=(account,id,days,views,extra={})=>({id:'instagram:'+id,account_id:account.id,published_at:new Date(Date.UTC(2026,9,1)+days*86400000).toISOString(),observed_at:'2026-11-01T12:00:00.000Z',
 url:'https://www.instagram.com/p/'+id+'/',views,likes:10,comments:2,saves:1,hook:null,hook_source:null,format_class:'missing',cta_type:null,cta_keyword:null,theme:null,theme_tags:[],human_reviewed:false,
 duration:30,on_screen:null,beats:[],why:null,missing_reason:'hook not collected',raw:{caption:'claude workflow '+id},...extra});

test('ingest reads only the rows a batch touches, and computes exactly what a whole-library compute would',async()=>{
 const d=database();
 await ingest(d.db,{posts:Array.from({length:30},(_,i)=>ig(competitor,'c'+i,i,1000+i*37)),runs:[]});
 await ingest(d.db,{posts:Array.from({length:10},(_,i)=>ig(own,'o'+i,i,500+i)),runs:[]});
 d.log.length=0;
 // Changed views on old and recent posts (moving the priors of later ones), one now unmeasured, two new posts, one outlier.
 const batch=[ig(competitor,'c3',3,9999),ig(competitor,'c20',20,null,{missing_reason:'views hidden'}),ig(competitor,'c29',29,50000),ig(competitor,'c30',30,1200),ig(competitor,'c31',31,8000)]
  .map(p=>({...p,observed_at:'2026-11-02T12:00:00.000Z'}));
 const r=await ingest(d.db,{posts:batch,runs:[]});
 assert.equal(r.imported,5);
 assert.deepEqual(d.log.filter(q=>/^SELECT (id,)?payload FROM posts$/.test(q.trim())),[],'no whole-table payload read');
 const stored=d.sql.prepare('SELECT payload FROM posts ORDER BY rowid').all().map(x=>JSON.parse(x.payload));
 const whole=new Map(compute(stored.map(p=>({...p}))).map(p=>[p.id,p]));
 for(const p of batch){const s=stored.find(x=>x.id===p.id),w=whole.get(p.id);
  assert.deepEqual([s.baseline,s.baseline_n,s.views_vs_floor,s.is_outlier],[w.baseline,w.baseline_n,w.views_vs_floor,w.is_outlier],p.id);}
 assert.ok(stored.find(x=>x.id==='instagram:c31').baseline!==null,'a new post gets its prior median');
});

test('a snapshot is written only when it adds a point: first, changed, a new metric source, or a new studio time day',async()=>{
 const d=database();const count=()=>d.sql.prepare('SELECT COUNT(*) n FROM metric_snapshots').get().n;
 const read=(at,views,source)=>({...ig(own,'s1',1,views),observed_at:at,raw:{caption:'x',...(source?{metric_source:source}:{})}});
 await ingest(d.db,{posts:[read('2026-11-02T14:00:00.000Z',100)],runs:[]});assert.equal(count(),1);
 await ingest(d.db,{posts:[read('2026-11-02T18:00:00.000Z',100)],runs:[]});assert.equal(count(),1,'same day, same numbers: no row');
 await ingest(d.db,{posts:[read('2026-11-02T19:00:00.000Z',100,'oneup')],runs:[]});assert.equal(count(),2,'the source changed');
 await ingest(d.db,{posts:[read('2026-11-02T20:00:00.000Z',140,'oneup')],runs:[]});assert.equal(count(),3,'views changed');
 await ingest(d.db,{posts:[read('2026-11-02T22:00:00.000Z',140,'oneup')],runs:[]});assert.equal(count(),3);
 await ingest(d.db,{posts:[read('2026-11-03T13:00:00.000Z',140,'oneup')],runs:[]});assert.equal(count(),4,'one point a new studio time day, so a flat day reads as measured zero');
 assert.equal(JSON.parse(d.sql.prepare("SELECT payload FROM posts WHERE id='instagram:s1'").get().payload).observed_at,'2026-11-03T13:00:00.000Z','the post itself still records the newest read');
 assert.equal(addsPoint(undefined,read('2026-11-03T13:00:00.000Z',1)),true);
});

test('a merge never replaces a known duration with null, and OneUp reads Instagram and YouTube duration from the stored Apify record',async()=>{
 const d=database();
 await ingest(d.db,{posts:[ig(own,'d1',1,100,{duration:44.7})],runs:[]});
 await ingest(d.db,{posts:[{...ig(own,'d1',1,120,{duration:null}),observed_at:'2026-11-02T12:00:00.000Z'}],runs:[]});
 assert.equal(JSON.parse(d.sql.prepare("SELECT payload FROM posts WHERE id='instagram:d1'").get().payload).duration,44.7);
 // The envelope keeps the stored Apify keys at the top level, and the OneUp field maps now read them.
 const prior=new Map([['instagram:1',{id:'instagram:1',url:'https://www.instagram.com/p/A/',published_at:'2026-11-01T00:00:00.000Z',raw:{video:{duration:31.5}}}],
  ['youtube:abc',{id:'youtube:abc',url:'https://www.youtube.com/shorts/abc',published_at:'2026-10-01T00:00:00.000Z',raw:{duration:'00:00:14'}}]]);
 const igRow=envelope('Instagram',{permalink:'https://www.instagram.com/reel/B/',timestamp:'2026-11-01 00:00:00',stats:{views:5,likes:1,comments:0}},'your_handle',new Map([['instagram:'+(await import('../lib/oneup.ts')).instagramPk('https://www.instagram.com/reel/B/'),prior.get('instagram:1')]]));
 assert.equal(normalize(igRow,oneupSource('your_handle-Instagram','your_handle','Instagram'),'2026-11-02T00:00:00.000Z').duration,31.5);
 const ytRow=envelope('YouTube',{id:'abc',published_at:'2026-10-01 00:00:00',views:9,likes:1,comments:0},'your_handle',prior);
 assert.equal(normalize(ytRow,oneupSource('your_handle-YouTube','your_handle','YouTube'),'2026-11-02T00:00:00.000Z').duration,14);
 const fresh=envelope('YouTube',{id:'new',published_at:'2026-10-01 00:00:00',views:9,likes:1,comments:0},'your_handle',new Map());
 assert.equal(normalize(fresh,oneupSource('your_handle-YouTube','your_handle','YouTube'),'2026-11-02T00:00:00.000Z').duration,null,'no stored record: unknown, never guessed');
});

/* ---------------------------------------------------------------- 3. /api/data */

const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({configFile:false,cacheDir:'node_modules/.vite-test',appType:'custom',root,resolve:{alias:{'@':root}},server:{middlewareMode:true,hmr:false,ws:false},logLevel:'silent',
 plugins:[{name:'stub-cloudflare-workers',enforce:'pre',resolveId:id=>id==='cloudflare:workers'?'\0cfw':null,load:id=>id==='\0cfw'?'export const env={};':null}]});
after(()=>vite.close());

test('the one-post detail drops only what no view reads: the drawer adapts the same post from it',async()=>{
 const VR=await vite.ssrLoadModule('/lib/posts-read.ts');const {compute:vc}=await vite.ssrLoadModule('/lib/model.ts');
 const {adaptPost}=await vite.ssrLoadModule('/lib/content-workspace/provider.ts');
 const D=seedDb(world());const listed=vc(await VR.readListPosts(D.db));
 // GET /api/posts/:id sends browserPost of the computed post; the list (GET /api/data) is covered in tests/data-list.test.mjs.
 for(const p of listed)assert.deepEqual(adaptPost(JSON.parse(JSON.stringify(VR.browserPost(p)))),adaptPost(p),p.id);
 const a=JSON.stringify(listed).length,b=JSON.stringify(listed.map(VR.browserPost)).length;
 assert.ok(b<a,`slim ${b} of ${a} bytes`);
 const one=VR.browserPost(listed.find(p=>p.raw?.video));
 assert.deepEqual(Object.keys(one.raw).filter(k=>['video','videoMeta','image'].includes(k)),[]);assert.equal('views_vs_floor' in one,false);
});

/* ---------------------------------------------------------------- 4. Jev */

test('a refused Jev key stops the run: the body never reaches the message and items not asked are not backed off',async()=>{
 let calls=0;
 const fetcher=async()=>{calls++;return new Response(JSON.stringify({detail:{error_type:'authentication_error',message:'Cannot authenticate'}}),{status:401});};
 const posts=Array.from({length:30},(_,i)=>({...base,id:'p'+i,account_id:'x',creator:'x',published_at:at(1),raw:{caption:'claude agents '+i}}));
 const out=await J.labelMany(posts,'secret-key',{fetcher,concurrency:3});
 assert.ok(calls<=3,`only the calls already in flight were made, saw ${calls}`);
 assert.ok(out.every(o=>'error' in o));
 for(const o of out){assert.doesNotMatch(o.error,/authentication_error|Cannot authenticate|secret-key/);assert.match(o.error,/Jev refused the API key \(HTTP 401\)/);}
 const book={},now=new Date('2026-11-13T12:00:00Z');
 J.updateBook(book,out.map((o,i)=>({id:o.id,hash:'h'+i,error:o.cause})),now);
 assert.equal(Object.keys(book).length,calls,'only the items actually asked are remembered, as transient');
 assert.ok(Object.values(book).every(f=>f.attempts===0&&f.next_at));
});

/* ---------------------------------------------------------------- 5. /api/sync body */

test('POST /api/sync refuses a body that is not JSON before anything runs',async()=>{
 const {env}=await vite.ssrLoadModule('cloudflare:workers');
 const touched=[];Object.assign(env,{APP_ENV:'development',DB:{prepare(q){touched.push(q);throw new Error('must not be read');},batch(){touched.push('batch');throw new Error('must not be read');}}});
 const {POST}=await vite.ssrLoadModule('/app/api/sync/route.ts');
 const res=await POST(new Request('http://localhost/api/sync',{method:'POST',headers:{'content-type':'application/json',origin:'http://localhost'},body:'{not json'}));
 assert.equal(res.status,400);assert.equal((await res.json()).code,'invalid_request');assert.deepEqual(touched,[]);
});
