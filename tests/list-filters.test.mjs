// Competitors filters and grouping (lib/content-workspace/filters.ts), and the page-at-a-time lists in the workspace.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {filterPosts,competitorRows,tierOf,ALL} from '../lib/content-workspace/filters.ts';

let n=0;
const post=(over={})=>({id:'p'+n++,creator:'a',own:false,sponsored:false,platform:'Instagram',publishedAt:'2026-11-01T12:00:00Z',views:100,multiple:1,hook:'h',caption:null,themes:[],topic:null,accountId:'a-Instagram',...over});
const accounts=[{id:'a-Instagram',creator:'a',handle:'a',platform:'Instagram',role:'competitor',tier:1,url:null},{id:'b-TikTok',creator:'b',handle:'b',platform:'TikTok',role:'competitor',tier:2,url:null}];
const none={q:'',creator:ALL.creator,tier:ALL.tier,platform:ALL.platform};

test('each filter narrows, every word must match, and an unknown tier is never guessed',()=>{
 const posts=[post({id:'a1',hook:'Claude code agents'}),post({id:'b1',creator:'b',platform:'TikTok',accountId:'b-TikTok',caption:'free claude skill'}),post({id:'x1',creator:'x',accountId:'x-Instagram',hook:'other'})];
 assert.deepEqual(filterPosts(posts,none,accounts).map(p=>p.id),['a1','b1','x1']);
 assert.deepEqual(filterPosts(posts,{...none,q:'claude'},accounts).map(p=>p.id),['a1','b1']);
 assert.deepEqual(filterPosts(posts,{...none,q:'claude free'},accounts).map(p=>p.id),['b1']);
 assert.deepEqual(filterPosts(posts,{...none,q:'B'},accounts).map(p=>p.id),['b1'],'the creator name is searched too');
 assert.deepEqual(filterPosts(posts,{...none,creator:'a'},accounts).map(p=>p.id),['a1']);
 assert.deepEqual(filterPosts(posts,{...none,platform:'TikTok'},accounts).map(p=>p.id),['b1']);
 assert.deepEqual(filterPosts(posts,{...none,tier:'Tier 2'},accounts).map(p=>p.id),['b1']);
 assert.equal(tierOf(posts[2],accounts),null);
 assert.deepEqual(filterPosts(posts,{...none,tier:'Tier 1'},accounts).map(p=>p.id),['a1'],'x has no recorded tier, so a tier filter drops it');
});

test('grouping keeps each creator once, placed by their best post; the flat view lists every post',()=>{
 const posts=[post({id:'a1',multiple:2}),post({id:'b1',creator:'b',multiple:9}),post({id:'a2',multiple:5}),post({id:'u',multiple:null})];
 assert.deepEqual(competitorRows(posts,'multiple',true).map(([k,g])=>[k,g.map(p=>p.id)]),[['b',['b1']],['a',['a2','a1','u']]]);
 assert.deepEqual(competitorRows(posts,'multiple',false).map(([k])=>k),['b1','a2','a1','u']);
 assert.deepEqual(competitorRows(posts,'views',false).map(([k])=>k).length,4);
});

test('long lists render a page at a time: My content, Competitors, Decode tables, UGC show-all and the creator page',async()=>{
 const read=f=>readFile(new URL('../components/content-workspace/'+f,import.meta.url),'utf8');
 const tables=await read('tables.tsx');
 assert.match(tables,/usePaged\(rows,25/);assert.match(tables,/usePaged\(rows,30/);assert.match(tables,/'Vs your usual'/);
 assert.match(await read('decode.tsx'),/formatPage=usePaged\(result\.rows/);
 assert.match(await read('decode.tsx'),/advicePage=usePaged\(advice/);
 assert.match(await read('ugc.tsx'),/usePaged\(list,30/);
 assert.match(await read('creator.tsx'),/usePaged\(sorted,25/);
});
