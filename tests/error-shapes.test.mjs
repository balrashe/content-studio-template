// Errors and edge cases from the second QA pass, each run against the real code: no source file names in a sentence a
// person reads; a bad body or query value is a 400 in the one {error, code} shape before any work; an unknown /api/ path or
// method answers that JSON shape instead of the app page or an empty body; a refused page address gets a page, not JSON.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
import {createServer} from 'vite';

const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({configFile:false,cacheDir:'node_modules/.vite-test',appType:'custom',root,resolve:{alias:{'@':root}},server:{middlewareMode:true,hmr:false,ws:false},logLevel:'silent',
 plugins:[{name:'stub-cloudflare-workers',enforce:'pre',resolveId:id=>id==='cloudflare:workers'?'\0cfw':null,load:id=>id==='\0cfw'?'export const env={};':null}]});
after(()=>vite.close());
const {env}=await vite.ssrLoadModule('cloudflare:workers');
const {finalShape,choiceParam}=await vite.ssrLoadModule('/lib/api.ts');
const {duplicateReason}=await vite.ssrLoadModule('/lib/competitors.ts');
const {accounts}=await vite.ssrLoadModule('/lib/model.ts');

/** A database that records and refuses every statement, so a test proves nothing was read or run. */
const untouchable=()=>{const touched=[];return {touched,db:{prepare(q){touched.push(q);throw new Error('must not be read');},batch(){touched.push('batch');throw new Error('must not be read');}}};};
const dev=db=>{for(const k of Object.keys(env))delete env[k];Object.assign(env,{APP_ENV:'development',DB:db});};
const req=(path,method='GET',body)=>new Request('http://localhost'+path,{method,headers:{origin:'http://localhost','content-type':'application/json'},body});
const page=(status,html='<!doctype html><html><body>app</body></html>')=>new Response(html,{status,headers:{'content-type':'text/html; charset=utf-8'}});

test('an unknown /api/ path or method answers the JSON error shape, not the app page or an empty body',async()=>{
 for(const [path,method] of [['/api/nope','GET'],['/api/','GET'],['/api/formats/x','POST'],['/API/NOPE','GET']]){
  const r=await finalShape(req(path,method),page(404,'x'.repeat(21000)));
  assert.equal(r.status,404);assert.deepEqual(await r.json(),{error:'There is no API route at this address.',code:'not_found'});
 }
 const wrong=await finalShape(req('/api/data','DELETE'),new Response(null,{status:405}));
 assert.equal(wrong.status,405);assert.deepEqual(await wrong.json(),{error:'This API route does not accept DELETE.',code:'method_not_allowed'});
 // A route's own JSON answer and every page are left exactly as they were.
 const own=Response.json({error:'Post not found.',code:'not_found'},{status:404});
 assert.equal(await finalShape(req('/api/posts/x'),own),own);
 const notFound=page(404);assert.equal(await finalShape(req('/competitors/nobody'),notFound),notFound);
});

test('a page address the door refuses as badly encoded gets a short not-found page, an API one keeps its JSON',async()=>{
 const refused=()=>Response.json({error:'Invalid request path.',code:'bad_path'},{status:400});
 const shown=await finalShape(req('/competitors/%E0%A4%A'),refused());
 assert.equal(shown.status,404);assert.match(shown.headers.get('content-type'),/text\/html/);
 const html=await shown.text();assert.match(html,/Page not found/);assert.doesNotMatch(html,/bad_path|"error"/);
 const api=await finalShape(req('/api/%E0%A4%A'),refused());
 assert.equal(api.status,400);assert.equal((await api.json()).code,'bad_path');
 assert.match(readFileSync(new URL('../worker/index.ts',import.meta.url),'utf8'),/finalShape\(request,response\)/,'the Worker applies it to every answer');
});

test('a bad query value is a 400 in one shape, never silently replaced by the default',async()=>{
 const q=s=>new Request('http://localhost/x'+s);
 assert.equal(choiceParam(q(''),'days',[7,14,30,90],30),30,'absent is the default');
 assert.equal(choiceParam(q('?days=14'),'days',[7,14,30,90],30),14);
 for(const bad of ['abc','-5','999999','21','','7.0x'])assert.throws(()=>choiceParam(q('?days='+bad),'days',[7,14,30,90],30),e=>e.status===400&&e.code==='invalid_request'&&e.message==='days must be one of 7, 14, 30, 90.',bad);
 const D=untouchable();dev(D.db);
 const {GET}=await vite.ssrLoadModule('/app/api/remake/route.ts');
 for(const path of ['/api/remake?days=abc','/api/remake?days=-5','/api/remake?days=999999','/api/remake?days=21','/api/remake?id=instagram:1&days=abc']){
  const r=await GET(req(path));
  assert.equal(r.status,400,path);assert.deepEqual(await r.json(),{error:'days must be one of 7, 14, 30, 90.',code:'invalid_request'});
 }
 const long=await GET(req('/api/remake?id='+'x'.repeat(201)));
 assert.equal(long.status,400);assert.equal((await long.json()).error,'That post ID is too long.');
 assert.deepEqual(D.touched,[],'refused before any read');
});

test('POST /api/ugc refuses a broken body before the OneUp refresh runs',async()=>{
 const D=untouchable();dev(D.db);env.ONEUP_API_KEY='k';
 const saved=globalThis.fetch;let calls=0;globalThis.fetch=async()=>{calls++;throw new Error('network disabled');};
 try{
  const {POST}=await vite.ssrLoadModule('/app/api/ugc/route.ts');
  for(const [body,error] of [['{not json','The request body is not valid JSON.'],['[1,2]','Send a JSON object, or no body to refresh the accounts.'],['"refresh"','Send a JSON object, or no body to refresh the accounts.'],['{"action":"sync-everything"}','Unknown action. Send "log_payment", "refresh" or no body.']]){
   const r=await POST(req('/api/ugc','POST',body));
   assert.equal(r.status,400,body);assert.deepEqual(await r.json(),{error,code:'invalid_request'});
  }
  assert.deepEqual(D.touched,[]);assert.equal(calls,0,'no OneUp request');
 }finally{globalThis.fetch=saved;}
});

test('a sentence a person reads never names a source file',()=>{
 const known=accounts.map(a=>({account_id:a.id,handle:a.handle,platform:a.platform,origin:'roster'}));
 const roster=duplicateReason('example_creator_one','Instagram',known);
 assert.equal(roster,'@example_creator_one is already on your watchlist as example_creator_one-Instagram. Enable or re-enable it on this page instead of adding it a second time.');
 const config=duplicateReason('x','Instagram',[{account_id:'x-Instagram',handle:'x',platform:'Instagram',origin:'config'}]);
 for(const s of [roster,config])assert.doesNotMatch(s,/lib\/|config\/|\.ts\b|\.json\b/);
 for(const f of ['lib/decode-outside.ts','lib/youtube-search.ts','lib/competitors.ts','app/api/competitors/route.ts']){
  const strings=readFileSync(new URL('../'+f,import.meta.url),'utf8').split('\n').filter(l=>!/^\s*(\/\/|\*|\/\*)/.test(l)&&/reason:|SWEEP_OFF=|bad\(|const where=|:hit\.origin/.test(l));
  for(const l of strings)assert.doesNotMatch(l,/(lib|config)\/[\w-]+\.(ts|json)/,`${f}: ${l.trim().slice(0,90)}`);
 }
});
