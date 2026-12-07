import test from 'node:test';
import assert from 'node:assert/strict';
import {cachePolicy,fetchStaticAsset} from '../lib/worker-assets.ts';

test('compiled scripts, styles and public files preserve asset body, MIME and missing status',async()=>{
 for(const [path,type] of [['/assets/app.js','text/javascript'],['/assets/app.css','text/css'],['/favicon.svg','image/svg+xml']]){
  const request=new Request('https://studio.example'+path);
  const response=await fetchStaticAsset(request,{fetch:async received=>{assert.equal(received,request);return new Response('asset',{headers:{'Content-Type':type}});}});
  assert.equal(response.headers.get('Content-Type'),type);
  assert.equal(await response.text(),'asset');
 }
 assert.equal((await fetchStaticAsset(new Request('https://studio.example/assets/missing.js'),{fetch:async()=>new Response(null,{status:404})})).status,404);
});
test('API, page, image-optimization and mutation requests stay with the application',async()=>{
 const assets={fetch:()=>{throw new Error('Must not request static assets');}};
 for(const path of ['/','/posts','/api/data','/api/posts/video.json','/_vinext/image'])assert.equal(await fetchStaticAsset(new Request('https://studio.example'+path),assets),null);
 assert.equal(await fetchStaticAsset(new Request('https://studio.example/assets/app.js',{method:'POST'}),assets),null);
});
test('a page RSC payload (/<page>.rsc) reaches the app, not the asset binding, and a missing binding never throws',async()=>{
 // dist/client has no .rsc files: asked of the binding, /posts.rsc was a 404 in production and a 500 in dev.
 const assets={fetch:()=>{throw new Error('Must not request static assets');}};
 for(const path of ['/posts.rsc','/index.rsc','/decode.rsc'])assert.equal(await fetchStaticAsset(new Request('https://studio.example'+path),assets),null,path);
 // Dev has no ASSETS binding; the Vite server serves files itself.
 for(const path of ['/favicon.svg','/assets/app.js','/posts.rsc'])assert.equal(await fetchStaticAsset(new Request('https://studio.example'+path),undefined),null,path);
});

// The Worker's one cache rule. Hashed build files are kept; a read that opted in is stored but re-checked on every use;
// everything else, and every refusal, stays out of the browser's cache.
const policy=(path,{status=200,method='GET',headers={}}={})=>cachePolicy({url:'https://studio.example'+path,method},new Response(null,{status,headers}));
test('hashed build files are cached for a year and nothing else is',()=>{
 for(const path of ['/assets/content-workspace-CwMnxo8q.js','/assets/index-CNUceOcx.css','/assets/rolldown-runtime-S-ySWqyJ.js'])assert.equal(policy(path),'private, max-age=31536000, immutable',path);
 assert.equal(policy('/assets/index-CNUceOcx.css',{status:304}),'private, max-age=31536000, immutable');
 for(const [path,options] of [['/assets/app.js',{}],['/favicon.svg',{}],['/assets/index-CNUceOcx.css',{status:404}],['/assets/index-CNUceOcx.css',{status:401}],['/assets/index-CNUceOcx.css',{method:'HEAD'}],['/',{}],['/posts',{}]])assert.equal(policy(path,options),'private, no-store',path+JSON.stringify(options));
});
test('an API read is stored only when it opted in with a tag, and is then re-checked on every use',()=>{
 const opted={etag:'"abc"','cache-control':'private, no-cache'};
 assert.equal(policy('/api/data',{headers:opted}),'private, no-cache');
 assert.equal(policy('/api/data',{status:304,headers:opted}),'private, no-cache');
 assert.equal(policy('/api/data',{headers:{'cache-control':'private, no-cache'}}),'private, no-store');
 assert.equal(policy('/api/data',{headers:{etag:'"abc"','cache-control':'no-store'}}),'private, no-store');
 assert.equal(policy('/api/data',{status:500,headers:opted}),'private, no-store');
 assert.equal(policy('/api/sync',{method:'POST',headers:opted}),'private, no-store');
 assert.equal(policy('/posts',{headers:opted}),'private, no-store');
});
