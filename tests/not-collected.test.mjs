// example_creator_seven and example_creator_six were missing from the Competitors Creator list and the Leaderboard. Not a handle mismatch: both are
// tier 2 sources added on 2026-11-10 and 11, read by the weekly Sunday task, and the latest runs had no rows for them yet
// ("No matching rows for @example_creator_seven in the latest run"), so no post exists. They are now listed with that reason.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({configFile:false,cacheDir:'node_modules/.vite-test',appType:'custom',root,resolve:{alias:{'@':root}},server:{middlewareMode:true,hmr:false,ws:false},logLevel:'silent'});
after(()=>vite.close());
const {handoffData}=await vite.ssrLoadModule('/lib/content-workspace/fixtures.ts');
const {notCollected,NOT_COLLECTED}=await vite.ssrLoadModule('/lib/content-workspace/metrics.ts');
const {Competitors,Leaderboard}=await vite.ssrLoadModule('/components/content-workspace/tables.tsx');
const text=html=>html.replace(/<[^>]+>/g,' ').replace(/&#x27;/g,"'").replace(/&amp;/g,'&').replace(/\s+/g,' ');

const now=handoffData.now,day=d=>new Date(Date.parse(now)-d*86400000).toISOString();
const base=handoffData.posts.find(p=>!p.own);
const posts=Array.from({length:6},(_,i)=>({...base,id:'m'+i,creator:'example_creator_one',own:false,platform:'Instagram',sponsored:false,publishedAt:day(i+1),views:1000+i,baseline:500,multiple:2,bucket:'above',missingReason:null}));
const account=(creator,platform,role='competitor')=>({id:creator+'-'+platform,creator,handle:creator,platform,role,tier:2,url:null});
const accounts=[account('example_creator_one','Instagram'),account('example_creator_seven','Instagram'),account('example_creator_seven','TikTok'),account('example_creator_six','Instagram'),account('example_creator_six','TikTok'),account('your_handle','Instagram','own')];
const data={...handoffData,mode:'live',posts,accounts,creators:[{creator:'example_creator_one',own:false,platforms:['Instagram'],median:1002.5,measured:6,volume:6,rank:1}]};
const props={data,posts,days:30,platform:'All platforms',onPlatform:()=>{},onOpen:()=>{},onSave:()=>{},onQueueStatus:()=>{},onSync:()=>{},busy:false};

test('a watched creator with no post collected on any platform is named, with its platforms; others and own are not',()=>{
 assert.deepEqual(notCollected(data).map(c=>[c.creator,c.platforms]),[['example_creator_seven',['Instagram','TikTok']],['example_creator_six',['Instagram','TikTok']]]);
 assert.deepEqual(notCollected({...data,mode:'fixture'}),[],'the sample preview has no sources to speak for');
});

test('the Creator list and the Leaderboard list them with the reason',()=>{
 const list=renderToStaticMarkup(React.createElement(Competitors,props));
 for(const c of ['example_creator_seven','example_creator_six'])assert.match(list,new RegExp(`<option disabled="">${c} · no posts collected yet</option>`));
 assert.doesNotMatch(text(list),/\b1 posts ranked/);
 const board=text(renderToStaticMarkup(React.createElement(Leaderboard,props)));
 assert.match(board,/1 ranked · 2 listed/);
 assert.match(board,/LISTED, NOT RANKED/);
 for(const c of ['example_creator_seven','example_creator_six'])assert.match(board,new RegExp(c+' Competitor .*?'+NOT_COLLECTED.replace(/[.]/g,'\\.')));
});
