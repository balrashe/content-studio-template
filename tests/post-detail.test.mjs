// GET /api/posts/:id, the one-post detail the drawer, the review form and the Decode panel read now that GET /api/data
// lists posts without their script, beats and review fields. Owner only, read-only, and it reads the post and its own
// account's history, never the table. In-memory D1 over the real migrations; nothing is spent.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {generateKeyPair,exportJWK,SignJWT} from 'jose';
import {createServer} from 'vite';
import {seedDb,world} from './fixtures/post-world.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({configFile:false,cacheDir:'node_modules/.vite-test',appType:'custom',root,resolve:{alias:{'@':root}},server:{middlewareMode:true,hmr:false,ws:false},logLevel:'silent',
 plugins:[{name:'stub-cloudflare-workers',enforce:'pre',resolveId:id=>id==='cloudflare:workers'?'\0cfw':null,load:id=>id==='\0cfw'?'export const env={};':null}]});
after(()=>vite.close());
const {env}=await vite.ssrLoadModule('cloudflare:workers');
const {GET}=await vite.ssrLoadModule('/app/api/posts/[id]/route.ts');
const {compute}=await vite.ssrLoadModule('/lib/model.ts');
const {adaptPost}=await vite.ssrLoadModule('/lib/content-workspace/provider.ts');

const posts=world(),D=seedDb(posts);
const call=(id,headers={},origin='http://localhost')=>GET(new Request(origin+'/api/posts/'+encodeURIComponent(id),{headers}),{params:Promise.resolve({id})});
const dev=()=>{for(const k of Object.keys(env))delete env[k];Object.assign(env,{APP_ENV:'development',DB:D.db});};

test('a stored post comes back whole: script, cues, beats, review fields and its raw record',async()=>{
 dev();
 const target=posts.find(p=>p.transcript_segments.length&&!p.own&&typeof p.raw==='object');
 const before=D.counter.statements.length;
 const res=await call(target.id);
 assert.equal(res.status,200);assert.equal(res.headers.get('cache-control'),'private, no-store');
 const {post}=await res.json();
 assert.equal(post.id,target.id);
 assert.equal(post.transcript,target.transcript);
 assert.deepEqual(post.transcript_segments.map(s=>s.text),target.transcript_segments.map(s=>s.text));
 assert.equal(post.raw.caption??post.raw.text??post.raw.description??post.raw.title,target.raw.caption??target.raw.text??target.raw.description??target.raw.title);
 assert.ok('review_version' in post||adaptPost(post).review.version===0);
 // The drawer adapts it exactly as it adapts the computed stored post, baseline included.
 const computed=compute(posts.filter(p=>p.account_id===target.account_id).map(p=>JSON.parse(JSON.stringify(p)))).find(p=>p.id===target.id);
 assert.deepEqual(adaptPost(post),adaptPost(computed));
 // Narrow: the post's own account, by index, never a whole-table payload read.
 for(const q of D.counter.statements.slice(before))if(/\bpayload\b/.test(q)&&/FROM posts/.test(q))assert.match(q,/WHERE/,q);
});

test('an unknown id is a 404 and a bad id a 400, both in the one error shape',async()=>{
 dev();
 const missing=await call('instagram:does-not-exist');
 assert.equal(missing.status,404);assert.deepEqual(await missing.json(),{error:'Post not found.',code:'not_found'});
 const long=await call('x'.repeat(201));
 assert.equal(long.status,400);assert.deepEqual(await long.json(),{error:'That post ID is too long.',code:'invalid_request'});
});

test('owner only: no Access token, the ingest bearer or another signed-in person is refused before any read',async()=>{
 const {privateKey,publicKey}=await generateKeyPair('RS256');const jwk={...await exportJWK(publicKey),kid:'k1',alg:'RS256'};
 const access={APP_ENV:'production',ACCESS_TEAM_DOMAIN:'https://studio-test.cloudflareaccess.com',ACCESS_AUD:'studio',OWNER_EMAIL:'owner@example.com',INGEST_TOKEN:'ingest-token-1234567890'};
 const sign=email=>new SignJWT({email}).setProtectedHeader({alg:'RS256',kid:'k1'}).setIssuer(access.ACCESS_TEAM_DOMAIN).setAudience(access.ACCESS_AUD).setSubject('s').setIssuedAt().setExpirationTime('5m').sign(privateKey);
 const saved=globalThis.fetch;
 globalThis.fetch=async url=>{if(String(url)===access.ACCESS_TEAM_DOMAIN+'/cdn-cgi/access/certs')return Response.json({keys:[jwk]});throw new Error('network disabled');};
 try{
  for(const k of Object.keys(env))delete env[k];
  const touched=[];Object.assign(env,access,{DB:{prepare(q){touched.push(q);throw new Error('must not be read');},batch(){throw new Error('must not be read');}}});
  const id=posts[0].id,host='https://studio.example.com';
  for(const [headers,status,code] of [[{},401,'unauthorized'],[{authorization:'Bearer '+access.INGEST_TOKEN},401,'unauthorized'],[{'cf-access-jwt-assertion':await sign('someone@example.com')},403,'forbidden']]){
   const res=await call(id,headers,host);
   assert.equal(res.status,status);assert.equal((await res.json()).code,code);
  }
  assert.deepEqual(touched,[]);
  env.DB=D.db;
  const ok=await call(id,{'cf-access-jwt-assertion':await sign(access.OWNER_EMAIL)},host);
  assert.equal(ok.status,200);assert.equal((await ok.json()).post.id,id);
 }finally{globalThis.fetch=saved;}
});
