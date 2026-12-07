// The creator page (lib/content-workspace/creator.ts and components/content-workspace/creator.tsx): who is found, what a
// normal post of theirs gets, breakouts in the window, what wins for them, sorting with unknowns last, and the idea-only label.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {creatorView,findCreator,sortCreatorPosts,profileUrl,BREAKOUT} from '../lib/content-workspace/creator.ts';

const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({configFile:false,cacheDir:'node_modules/.vite-test',appType:'custom',root,resolve:{alias:{'@':root}},server:{middlewareMode: true, hmr: false, ws: false}});
after(()=>vite.close());
const {CreatorPage}=await vite.ssrLoadModule('/components/content-workspace/creator.tsx');
const {watchedAccounts}=await vite.ssrLoadModule('/lib/content-workspace/provider.ts');

const now='2026-11-13T16:00:00Z',day=d=>new Date(Date.parse(now)-d*86400000).toISOString();
let n=0;
const post=(over={})=>({id:'p'+n++,creator:'demo.creator',own:false,sponsored:false,platform:'Instagram',publishedAt:day(3),views:1000,multiple:1,format:'list',topic:'AI tools',hook:'h',themes:[],transcript:[],beats:[],labelled:true,...over});
const accounts=[{id:'demo.creator-Instagram',creator:'demo.creator',handle:'demo.creator',platform:'Instagram',role:'competitor',tier:1,url:null},{id:'demo.creator-TikTok',creator:'demo.creator',handle:'demo.creator',platform:'TikTok',role:'competitor',tier:2,url:'https://www.tiktok.com/@demo.creator'},{id:'example_creator_four-Instagram',creator:'example_creator_four',handle:'example_creator_four',platform:'Instagram',role:'idea_only',tier:1,url:null}];

test('a creator is found without case from posts or the watchlist; the owner and strangers are not',()=>{
 const posts=[post(),post({creator:'your_handle',own:true})];
 assert.equal(findCreator(posts,accounts,'DEMO.CREATOR'),'demo.creator');
 assert.equal(findCreator([],accounts,'example_creator_four'),'example_creator_four','a watched creator with no posts yet still has a page');
 assert.equal(findCreator(posts,accounts,'your_handle'),null);
 assert.equal(findCreator(posts,accounts,'nobody'),null);
 assert.equal(creatorView(posts,accounts,'nobody',30,now),null);
});

test('the header counts every tracked post and gives a median per platform; unmeasured and paid posts stay out of it',()=>{
 const posts=[post({views:100}),post({views:300}),post({views:200}),post({views:null,multiple:null}),post({views:90000,sponsored:true}),post({platform:'TikTok',views:null,multiple:null}),post({creator:'other',views:5})];
 const v=creatorView(posts,accounts,'demo.creator',30,now);
 assert.equal(v.tracked,6);
 assert.deepEqual(v.typical,[{platform:'Instagram',median:200,measured:3},{platform:'TikTok',median:null,measured:0}],'no measured TikTok post: unknown, not zero');
 assert.equal(v.tier,1,'the lowest tier across their accounts');
 assert.deepEqual(v.handles.map(h=>h.url),['https://www.instagram.com/demo.creator/','https://www.tiktok.com/@demo.creator'],'a missing profile link is built from the handle');
 assert.equal(v.ideaOnly,false);
});

test('breakouts are posts at the outlier multiple inside the window, paid posts excluded, best first',()=>{
 const posts=[post({id:'b1',multiple:BREAKOUT}),post({id:'b2',multiple:8}),post({id:'old',multiple:20,publishedAt:day(40)}),post({id:'paid',multiple:9,sponsored:true}),post({id:'mid',multiple:2.9})];
 assert.deepEqual(creatorView(posts,accounts,'demo.creator',30,now).breakouts.map(p=>p.id),['b2','b1']);
 assert.deepEqual(creatorView(posts,accounts,'demo.creator',90,now).breakouts.map(p=>p.id),['old','b2','b1']);
});

test('what wins is the workspace rule over this creator only',()=>{
 const posts=[...Array.from({length:5},()=>post({format:'list',multiple:2})),...Array.from({length:5},()=>post({format:'screen',multiple:0.5})),...Array.from({length:6},()=>post({creator:'other',format:'screen',multiple:50}))];
 const v=creatorView(posts,accounts,'demo.creator',30,now);
 assert.deepEqual(v.formats.map(r=>[r.key,r.theirs,r.theirLift]),[['list',5,2],['screen',5,0.5]]);
});

test('sorting puts unknown views and multiples last in every order',()=>{
 const posts=[post({id:'a',views:10,multiple:3,publishedAt:day(1)}),post({id:'u',views:null,multiple:null,publishedAt:day(0.5)}),post({id:'b',views:500,multiple:0.5,publishedAt:day(2)}),post({id:'p',views:900,multiple:7,sponsored:true,publishedAt:day(4)})];
 assert.deepEqual(sortCreatorPosts(posts,'multiple').map(p=>p.id),['a','b','u','p'],'paid and unknown multiples follow the measured ones, newest first');
 assert.deepEqual(sortCreatorPosts(posts,'views').map(p=>p.id),['p','b','a','u']);
 assert.deepEqual(sortCreatorPosts(posts,'date').map(p=>p.id),['u','a','b','p']);
});

test('profile links are built per platform',()=>{
 assert.equal(profileUrl('@x.y','Instagram'),'https://www.instagram.com/x.y/');
 assert.equal(profileUrl('x','YouTube'),'https://www.youtube.com/@x');
});

test('the watched accounts join the sources table to the built-in watchlist; either side marking idea-only wins',()=>{
 const list=watchedAccounts([{id:'example_creator_four-Instagram',handle:'example_creator_four',platform:'Instagram',url:null,enabled:true,source_role:'competitor'},{id:'newbie-TikTok',handle:'newbie_tt',platform:'TikTok',url:null,enabled:true,source_role:'competitor'}]);
 assert.equal(list.find(a=>a.id==='example_creator_four-Instagram').role,'idea_only');
 assert.deepEqual(list.find(a=>a.id==='newbie-TikTok'),{id:'newbie-TikTok',creator:'newbie',handle:'newbie_tt',platform:'TikTok',role:'competitor',tier:null,url:null});
});

test('the page labels an idea-only creator as research only, with the reason, and links out to the profile',()=>{
 const posts=[post({creator:'example_creator_four',multiple:5,id:'m1'})];
 const html=renderToStaticMarkup(React.createElement(CreatorPage,{creator:'example_creator_four',posts,accounts,days:30,now,fixture:false,onOpen(){}}));
 assert.match(html,/Research only/);assert.match(html,/for ideas, not to remake/);
 assert.match(html,/href="https:\/\/www.instagram.com\/example_creator_four\/"/);
 assert.match(html,/Tier 1 · collected daily/);
 const normal=renderToStaticMarkup(React.createElement(CreatorPage,{creator:'demo.creator',posts:[post({views:null,multiple:null})],accounts,days:7,now,fixture:false,onOpen(){}}));
 assert.doesNotMatch(normal,/Research only/);
 assert.match(normal,/usual unknown/);assert.match(normal,/No breakouts in this window/);
 assert.doesNotMatch(normal,/>0×</,'an unknown multiple is never drawn as zero');
});
