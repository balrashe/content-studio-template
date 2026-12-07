// One video posted to several platforms is one row on Overview, and a caption-sourced opening line is tagged, not
// prefixed. The grouping rule is pure (lib/cross-posts.ts); the rest is rendered, in the style of
// tests/unknown-states.test.mjs. Sums cover only the copies with a count: unknown is never zero.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({configFile:false,cacheDir:'node_modules/.vite-test',appType:'custom',root,resolve:{alias:{'@':root}},server:{middlewareMode: true, hmr: false, ws: false}});
after(()=>vite.close());
const {handoffData}=await vite.ssrLoadModule('/lib/content-workspace/fixtures.ts');
const {groupCrossPosts,NO_OPENING_LINE}=await vite.ssrLoadModule('/lib/cross-posts.ts');
const text=html=>html.replace(/<[^>]+>/g,' ').replace(/&#x27;/g,"'").replace(/\s+/g,' ');
const base=handoffData.posts.find(p=>p.own);
const post=(id,platform,publishedAt,views,extra={})=>({...base,id,platform,publishedAt,views,gain:null,sponsored:false,caption:'I made a small shed that sorts my seedlings for me #ai #buildinpublic',hook:'I made a small shed that sorts my seedlings for me',...extra});
const ids=groups=>groups.map(g=>g.posts.map(p=>p.id));

test('the same caption on three platforms within a day is one video, with views summed over the measured copies',()=>{
 const groups=groupCrossPosts([post('ig','Instagram','2026-11-10T15:00:00Z',1200),post('yt','YouTube','2026-11-10T15:20:00Z',300),post('tt','TikTok','2026-11-11T02:00:00Z',4500)]);
 assert.deepEqual(ids(groups),[['tt','ig','yt']],'one group, the most-viewed copy first');
 assert.equal(groups[0].lead.id,'tt');assert.deepEqual(groups[0].views,{total:6000,measured:3,of:3});
});

test('the same caption with its hashtags in another order is one video; a different tag is not',()=>{
 const first=post('ig','Instagram','2026-11-10T15:00:00Z',10,{caption:'notes on the beekeeper to honey seller season #bees #honey #startup',hook:'x'});
 const same=post('tt','TikTok','2026-11-10T15:05:00Z',20,{caption:'notes on the beekeeper to honey seller season  #honey #bees #startup',hook:'y'});
 const other=post('tt2','TikTok','2026-11-10T15:05:00Z',20,{caption:'notes on the beekeeper to honey seller season  #honey #bees #market',hook:'y'});
 assert.deepEqual(ids(groupCrossPosts([first,same])),[['tt','ig']]);
 assert.deepEqual(ids(groupCrossPosts([first,other])),[['ig'],['tt2']]);
});

test('a copy with no count stays in the group but out of the sum: unknown, never zero',()=>{
 const [g]=groupCrossPosts([post('ig','Instagram','2026-11-10T15:00:00Z',1200,{gain:40}),post('yt','YouTube','2026-11-10T15:20:00Z',null),post('tt','TikTok','2026-11-10T16:00:00Z',800)]);
 assert.deepEqual(g.posts.map(p=>p.id),['ig','tt','yt'],'the unmeasured copy is listed last');
 assert.deepEqual(g.views,{total:2000,measured:2,of:3});assert.deepEqual(g.gain,{total:40,measured:1,of:3});
 const [none]=groupCrossPosts([post('ig','Instagram','2026-11-10T15:00:00Z',null),post('tt','TikTok','2026-11-10T16:00:00Z',null)]);
 assert.equal(none.views.total,null,'nothing measured is unknown');assert.equal(none.lead.id,'ig','the earliest copy leads when none has a count');
});

test('never merged: two posts on one platform, copies days apart, different videos, or posts with nothing to match on',()=>{
 assert.deepEqual(ids(groupCrossPosts([post('a','Instagram','2026-11-10T15:00:00Z',10),post('b','Instagram','2026-11-10T18:00:00Z',20)])),[['a'],['b']],'one platform twice is two videos');
 assert.deepEqual(ids(groupCrossPosts([post('a','Instagram','2026-11-10T15:00:00Z',10),post('b','TikTok','2026-11-13T15:00:00Z',20)])),[['a'],['b']],'three days apart is a repost, not a crosspost');
 assert.deepEqual(ids(groupCrossPosts([post('a','Instagram','2026-11-10T15:00:00Z',10),post('b','TikTok','2026-11-10T15:00:00Z',20,{caption:'Four knots I use every week #ai',hook:'Four knots I use every week'})])),[['a'],['b']]);
 const blank={caption:null,hook:NO_OPENING_LINE};
 assert.deepEqual(ids(groupCrossPosts([post('a','Instagram','2026-11-10T15:00:00Z',10,blank),post('b','TikTok','2026-11-10T15:00:00Z',20,blank)])),[['a'],['b']],'the "no opening line" label is not a match');
 assert.deepEqual(ids(groupCrossPosts([post('a','Instagram','2026-11-10T15:00:00Z',10,{caption:null,hook:'Watch this'}),post('b','TikTok','2026-11-10T15:00:00Z',20,{caption:null,hook:'Watch this'})])),[['a'],['b']],'a two-word opening is too generic');
 assert.deepEqual(ids(groupCrossPosts([post('a','Instagram','not a date',10),post('b','TikTok','2026-11-10T15:00:00Z',20)])),[['a'],['b']],'an unreadable date stays alone');
});

test('a YouTube title differs from the caption, so the opening line also matches; a reused caption pairs each day with itself',()=>{
 const yt=post('yt','YouTube','2026-11-10T16:00:00Z',50,{caption:'Contract reader app'});
 assert.deepEqual(ids(groupCrossPosts([post('ig','Instagram','2026-11-10T15:00:00Z',10),yt])),[['yt','ig']]);
 const twoDays=groupCrossPosts([post('ig1','Instagram','2026-11-10T15:00:00Z',10),post('ig2','Instagram','2026-11-11T15:00:00Z',10),post('tt1','TikTok','2026-11-10T15:30:00Z',5),post('tt2','TikTok','2026-11-11T15:30:00Z',5)]);
 assert.deepEqual(ids(twoDays),[['ig1','tt1'],['ig2','tt2']]);
});

test('Overview top 3: a crossposted video is one row with combined views and a per-platform breakdown',async()=>{
 const {Overview}=await vite.ssrLoadModule('/components/content-workspace/panels.tsx');
 const props=posts=>({data:{...handoffData,mode:'live'},posts,days:14,platform:'All platforms',onPlatform:()=>{},onOpen:()=>{},onSave:()=>{},onQueueStatus:()=>{},onSync:()=>{},busy:false});
 const other=(id,views)=>post(id,'Instagram','2026-11-0'+id.slice(-1)+'T15:00:00Z',views,{caption:'Another cut number '+id+' entirely',hook:'Another cut number '+id+' entirely'});
 const posts=[post('ig','Instagram','2026-11-10T15:00:00Z',1200),post('yt','YouTube','2026-11-10T15:20:00Z',null),post('tt','TikTok','2026-11-10T16:00:00Z',800),other('o1',1500),other('o2',900),other('o3',100)];
 const html=renderToStaticMarkup(React.createElement(Overview,props(posts)));
 const card=text(html.slice(html.indexOf('Your top 3 in this window'),html.indexOf('WHAT THEY DROPPED')));
 assert.equal(card.split('I made a small shed that sorts my seedlings for me').length-1,1,'the video appears once, not once per platform');
 assert.match(card,/01 .*I made a small shed.*Instagram 1,200 .*TikTok 800 .*YouTube Shorts no count yet .* 2,000 2 of 3 platforms measured/);
 assert.match(card,/02 .*Another cut number o1 entirely.* 1,500 /);assert.match(card,/03 .*Another cut number o2 entirely/);assert.doesNotMatch(card,/Another cut number o3/);
 assert.match(card,/a copy with no count is left out, not counted as zero/);
 const all=text(renderToStaticMarkup(React.createElement(Overview,props(posts.map(p=>p.id==='yt'?{...p,views:500}:p)))));
 assert.match(all,/ 2,500 3 platforms combined/);
});

test('a caption-sourced opening line carries a small tag outside the quoted sentence, never a "Caption ·" prefix inside it',async()=>{
 const {adaptPost}=await vite.ssrLoadModule('/lib/content-workspace/provider.ts');
 const {Hook,PostIdentity}=await vite.ssrLoadModule('/components/content-workspace/ui.tsx');
 const stored={id:'p',account_id:'instagram-x',creator:'x',platform:'Instagram',own:true,published_at:'2026-11-10T15:00:00Z',hook:'I made a small shed',hook_source:'caption',transcript:null,transcript_segments:[],transcript_source:null,format_class:'talking head',views:1,likes:null,comments:null,saves:null,sponsored:false,missing_reason:null,url:null,raw:{},beats:[],why:null,theme_tags:[],cta_keyword:null,cta_type:null,duration:null,human_reviewed:false,theme:null};
 const fromCaption=adaptPost(stored);
 assert.equal(fromCaption.hook,'I made a small shed');assert.equal(fromCaption.hookIsCaption,true);
 const spoken=adaptPost({...stored,transcript:'Here is what I said. And more.'});
 assert.equal(spoken.hook,'Here is what I said.');assert.equal(spoken.hookIsCaption,false,'a spoken opening is not tagged');
 assert.equal(adaptPost({...stored,hook:null}).hook,NO_OPENING_LINE);assert.equal(adaptPost({...stored,hook:null}).hookIsCaption,false);
 const html=renderToStaticMarkup(React.createElement(Hook,{post:fromCaption,className:'cw-ellipsis'}));
 assert.match(html,/^<span class="cw-ellipsis"><span class="cw-caption-tag"[^>]*>Caption<\/span>“I made a small shed”<\/span>$/);
 assert.doesNotMatch(renderToStaticMarkup(React.createElement(Hook,{post:spoken})),/cw-caption-tag/);
 assert.match(renderToStaticMarkup(React.createElement(PostIdentity,{post:fromCaption})),/cw-caption-tag/,'the shared row uses the same tag');
 // No screen builds the quoted line by hand any more, so the tag cannot be missed in one place.
 for(const file of ['panels.tsx','tables.tsx','wins.tsx','post-drawer.tsx','decode.tsx']){
  const source=await readFile(new URL('../components/content-workspace/'+file,import.meta.url),'utf8');
  assert.doesNotMatch(source,/“\{(p|post|extra)\.hook\}”|Caption · /,file);
 }
 assert.doesNotMatch(await readFile(new URL('../lib/content-workspace/provider.ts',import.meta.url),'utf8'),/Caption · /);
});
