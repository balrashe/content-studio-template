// The addresses the workspace answers, the HTTP answer the server page gives for the rest, and what the shell does with them.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFile} from 'node:fs/promises';
import {resolveRoute,knownSections,channelSections,documentTitle,ownPaths,utilityPaths,ugcPaths} from '../lib/content-workspace/routes.ts';
const root=fileURLToPath(new URL('..',import.meta.url));
// The page reads the Worker binding through `cloudflare:workers`, which only the Workers runtime provides: a stand-in whose
// `env` each test sets, so the creator check runs against a database this file controls.
globalThis.__routeEnv={};
const workers={name:'cloudflare-workers-stub',enforce:'pre',resolveId(id){return id==='cloudflare:workers'?'\0cloudflare-workers':null;},load(id){return id==='\0cloudflare-workers'?'export const env=new Proxy({},{get:(_t,k)=>globalThis.__routeEnv[k]});':null;}};
const vite=await createServer({configFile:false,cacheDir:'node_modules/.vite-test',appType:'custom',root,plugins:[workers],resolve:{alias:{'@':root}},server:{middlewareMode:true,hmr:false,ws:false}});
after(()=>vite.close());

test('an address is a section, a creator page, a retired address with its replacement, or not found',()=>{
 assert.deepEqual(resolveRoute('/'),{section:'overview',creator:null,redirect:null});
 assert.deepEqual(resolveRoute('/ideas'),{section:'ideas',creator:null,redirect:null});
 assert.deepEqual(resolveRoute('/competitors/example_creator_one'),{section:'competitors',creator:'example_creator_one',redirect:null});
 assert.deepEqual(resolveRoute('/competitors/a%20b'),{section:'competitors',creator:'a b',redirect:null});
 for(const path of ['/content','/nonsense','/ugc/nothing','/ideas/x','/competitors/a/b','/competitors/%E0%A4%A','/settings'])assert.equal(resolveRoute(path).section,'not-found',path);
 assert.deepEqual(resolveRoute('/themes'),{section:'wins',creator:null,redirect:'/wins'},'a retired address is a redirect to its page');
 assert.equal(resolveRoute('/compare').redirect,'/leaderboard');assert.equal(resolveRoute('/remakes').redirect,'/ideas');assert.equal(resolveRoute('/hooks').redirect,'/wins');
 assert.equal(resolveRoute('/themes/extra').redirect,null,'a retired address with a tail is simply not found');
});

test('every route in the nav is a known section, and the platform filter applies only to pages that read the loaded posts',()=>{
 for(const [key,,url] of [...ownPaths,...ugcPaths,...utilityPaths]){assert.ok(knownSections.includes(key),key);assert.equal(resolveRoute(url).section,key,url);}
 for(const off of ['ideas','hot','formats','sources','trials','ugc','not-found'])assert.ok(!channelSections.includes(off),off);
 for(const on of channelSections)assert.ok(knownSections.includes(on),on);
});

test('the tab title names the page',()=>{
 assert.equal(documentTitle('Ideas'),'Ideas | Content Studio');
 assert.notEqual(documentTitle('Overview'),documentTitle('Page not found'));
});

test('the server page raises 404 for an unknown address and a redirect for a retired one',async()=>{
 const page=(await vite.ssrLoadModule('/app/[...view]/page.tsx')).default;
 const outcome=async view=>{try{await page({params:Promise.resolve({view})});return 'renders';}catch(e){return String(e?.digest??e?.message??e);}};
 assert.match(await outcome(['content']),/NEXT_(HTTP_ERROR_FALLBACK;404|NOT_FOUND)/i);
 assert.match(await outcome(['ugc','nothing']),/NEXT_(HTTP_ERROR_FALLBACK;404|NOT_FOUND)/i);
 assert.equal(await outcome(['ideas']),'renders');
 assert.match(await outcome(['themes']),/NEXT_REDIRECT.*\/wins/);
 // A creator page: a watched name renders, an unknown one is a 404 once the watched lists have been read.
 const lists={accounts:[{name:'stored.creator'}],sources:[{name:'from.source-TikTok'}],competitors:[]};
 const db=broken=>({prepare(q){return {async all(){if(broken)throw new Error('D1 down');return {results:lists[/FROM (\w+)/.exec(q)[1]]};}};}});
 globalThis.__routeEnv={DB:db(false)};
 assert.match(await outcome(['competitors','anyone']),/NEXT_(HTTP_ERROR_FALLBACK;404|NOT_FOUND)/i,'nobody by that name is watched');
 assert.equal(await outcome(['competitors','example_creator_one']),'renders','the reviewed roster');
 assert.equal(await outcome(['competitors','Stored.Creator']),'renders','a stored account, without case');
 assert.equal(await outcome(['competitors','from.source']),'renders','a source row');
 const fixture=async view=>{try{await page({params:Promise.resolve({view}),searchParams:Promise.resolve({fixture:'handoff'})});return 'renders';}catch(e){return String(e?.digest??e?.message??e);}};
 assert.equal(await fixture(['competitors','anyone']),'renders','the sample preview has its own creators, judged in the browser');
 // No database, or one that cannot be read, decides nothing: the page renders and the browser judges, as before.
 globalThis.__routeEnv={DB:db(true)};assert.equal(await outcome(['competitors','anyone']),'renders');
 globalThis.__routeEnv={};assert.equal(await outcome(['competitors','anyone']),'renders');
});

test('the top bar has no channel buttons: the platform filter is each page\'s own control, and only on pages that read the loaded posts',async()=>{
 const {Shell}=await vite.ssrLoadModule('/components/content-workspace/shell.tsx');
 const {handoffData}=await vite.ssrLoadModule('/lib/content-workspace/fixtures.ts');
 const html=renderToStaticMarkup(React.createElement(Shell,{section:'ideas',data:handoffData,controls:null,fixture:false},null));
 assert.doesNotMatch(html,/cw-channel|cw-sidebar/);
 assert.match(html,/<header class="cw-nav">/);
 const index=await readFile(new URL('../components/content-workspace/index.tsx',import.meta.url),'utf8');
 assert.match(index,/\['overview','competitors','leaderboard','wins','decode','underperformers'\]\.includes\(section\)&&creator===null&&<PlatformControl/);
 for(const off of ['ideas','hot','formats'])assert.ok(!['overview','competitors','leaderboard','wins','decode','underperformers'].includes(off));
});
