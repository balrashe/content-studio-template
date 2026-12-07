// The /api/data request the HTML starts at parse time (lib/early-data.ts, components/early-data.tsx). The first load of a page
// reads that answer instead of asking again; a stale, failed or spent one means a normal request. No network, nothing spent.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({configFile:false,cacheDir:'node_modules/.vite-test',appType:'custom',root,resolve:{alias:{'@':root}},server:{middlewareMode: true, hmr: false, ws: false},logLevel:'silent'});
after(()=>vite.close());
const E=await vite.ssrLoadModule('/lib/early-data.ts');
const {liveProvider}=await vite.ssrLoadModule('/lib/content-workspace/provider.ts');
const body=(tag)=>({posts:[],queue:[],sources:[],snapshots:[],sync_error:tag});

/** Runs `fn` with a window-less global fetch that answers `tag` and counts its calls. */
async function withFetch(tag,fn){
 const saved=globalThis.fetch,calls=[];
 globalThis.fetch=async(url)=>{calls.push(String(url));return Response.json(body(tag));};
 try{await fn(calls);}finally{globalThis.fetch=saved;delete globalThis.__cwData;}
}

test('the first load reads the request the page already started, and does not ask again',async()=>{
 await withFetch('server',async calls=>{
  globalThis.__cwData={at:Date.now(),promise:Promise.resolve(Response.json(body('early')))};
  assert.equal((await liveProvider.load()).syncError,'early');
  assert.equal(calls.length,0,'no second request');
  assert.equal(globalThis.__cwData,undefined,'the early answer is spent');
  assert.equal((await liveProvider.load()).syncError,'server','the next load (a Refresh) reads the server');
  assert.deepEqual(calls,['/api/data']);
 });
});

test('two loads started together (a development remount) both read the one early answer',async()=>{
 await withFetch('server',async calls=>{
  globalThis.__cwData={at:Date.now(),promise:Promise.resolve(Response.json(body('early')))};
  const first=new AbortController(),a=liveProvider.load(first.signal);first.abort();
  const b=liveProvider.load();
  await assert.rejects(a,{name:'AbortError'});
  assert.equal((await b).syncError,'early');
  assert.equal(calls.length,0);
 });
});

test('a stale or failed early request is ignored and the page asks the server',async()=>{
 await withFetch('server',async calls=>{
  globalThis.__cwData={at:Date.now()-E.EARLY_DATA_MAX_AGE_MS-1,promise:Promise.resolve(Response.json(body('early')))};
  assert.equal((await liveProvider.load()).syncError,'server');
  const failed=Promise.reject(new TypeError('network'));failed.catch(()=>{});
  globalThis.__cwData={at:Date.now(),promise:failed};
  assert.equal((await liveProvider.load()).syncError,'server');
  assert.equal(calls.length,2);
 });
});

test('an early refusal reaches the page as the server\'s own sentence',async()=>{
 await withFetch('server',async()=>{
  globalThis.__cwData={at:Date.now(),promise:Promise.resolve(Response.json({error:'Your sign-in has expired.',code:'unauthorized'},{status:401}))};
  await assert.rejects(liveProvider.load(),/Your sign-in has expired/);
 });
});

test('the script is constant, skips the sample preview, and is on the pages that load live data',async()=>{
 assert.match(E.EARLY_DATA_SCRIPT,/fixture=/);
 assert.match(E.EARLY_DATA_SCRIPT,/fetch\('\/api\/data'\)/);
 assert.doesNotMatch(E.EARLY_DATA_SCRIPT,/\$\{|document\.cookie|localStorage/);
 const {EarlyData}=await vite.ssrLoadModule('/components/early-data.tsx');
 assert.equal(renderToStaticMarkup(React.createElement(EarlyData)),`<script>${E.EARLY_DATA_SCRIPT}</script>`);
 // The script itself, run against a stand-in for the browser.
 for(const [search,expected] of [['',1],['?fixture=handoff',0],['?x=1',1]]){
  const calls=[],win={};
  new Function('location','fetch','window','Date',E.EARLY_DATA_SCRIPT)({search},(u)=>{calls.push(u);return Promise.resolve(new Response('{}'));},win,Date);
  assert.equal(calls.length,expected,search);
  assert.equal(!!win.__cwData,!!expected);
 }
 const {readFile}=await import('node:fs/promises');
 for(const file of ['app/page.tsx','app/[...view]/page.tsx'])assert.match(await readFile(new URL('../'+file,import.meta.url),'utf8'),/<EarlyData\/><ContentWorkspace\/>/,file);
});
