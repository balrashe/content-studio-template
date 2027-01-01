// Overview, My content, the drawer and global search after the own-screens QA pass (2026-11-13). Each test runs the code:
// the platform split on the Views gained card, the accumulated chart's wording, the caption on every platform, the empty
// states and the search result tag.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({configFile:false,cacheDir:'node_modules/.vite-test',appType:'custom',root,resolve:{alias:{'@':root}},server:{middlewareMode:true,hmr:false,ws:false}});
after(()=>vite.close());
const {handoffData}=await vite.ssrLoadModule('/lib/content-workspace/fixtures.ts');
const {selectWorkspace}=await vite.ssrLoadModule('/lib/content-workspace/metrics.ts');
const {dailyChartPoints,dailyChartLabel}=await vite.ssrLoadModule('/components/content-workspace/chart.tsx');
const {adaptPost,switchedOff}=await vite.ssrLoadModule('/lib/content-workspace/provider.ts');
const {emptyPostsText}=await vite.ssrLoadModule('/lib/content-workspace/copy.ts');
const {filterPosts,ALL}=await vite.ssrLoadModule('/lib/content-workspace/filters.ts');
const {dailyPerformance}=await vite.ssrLoadModule('/lib/performance.ts');
const {examples}=await vite.ssrLoadModule('/lib/model.ts');
const text=html=>html.replace(/<[^>]+>/g,' ').replace(/&#x27;/g,"'").replace(/&quot;/g,'"').replace(/&amp;/g,'&').replace(/\s+/g,' ');
const live=extra=>({...handoffData,mode:'live',...extra});
const props=(data,over={})=>({...selectWorkspace(data,'overview',over.days??14,over.platform??'All platforms'),days:14,platform:'All platforms',onPlatform:()=>{},onOpen:()=>{},onSave:()=>{},onQueueStatus:()=>{},onSync:()=>{},busy:false,...over});

// One day of 3,092 gained views: 2,150 Instagram and 542 TikTok are averaged across a gap, 400 YouTube is averaged too.
const today=handoffData.now.slice(0,10);
const gainDay={date:today,value:3521,kind:'gain',platforms:{Instagram:2470,TikTok:632,YouTube:419},averaged:3092,averagedPlatforms:{Instagram:2150,TikTok:542,YouTube:400},averagedFrom:today,averagedThrough:today};

test('A platform view splits measured and averaged for that platform, never from the all-platform total',async()=>{
 const {Overview}=await vite.ssrLoadModule('/components/content-workspace/panels.tsx');
 const all=text(renderToStaticMarkup(React.createElement(Overview,props(live({snapshots:[gainDay]})))));
 // 3,092 of 3,521 is an even split: the label and the number say so, not only the Info beside them (the "i" is its summary).
 assert.match(all,/VIEWS GAINED · 14 DAYS · MOSTLY ESTIMATED ~3,521 i 429 measured \+ 3,092 estimated: views gained across days a post was not read, split evenly by day/);
 for(const [platform,measured,averaged] of [['Instagram',320,2150],['TikTok',90,542],['YouTube',19,400]]){
  const data=live({snapshots:[gainDay]}),html=text(renderToStaticMarkup(React.createElement(Overview,props(data,{platform}))));
  assert.match(html,new RegExp(`${measured} measured \\+ ${averaged.toLocaleString('en-US')} estimated: `),platform);
  assert.doesNotMatch(html,/-\d[\d,]* measured/,'a measured figure is never negative');
 }
});
test('A platform with nothing averaged on the day has no averaged share at all',()=>{
 const sel=selectWorkspace(live({snapshots:[{...gainDay,averagedPlatforms:{Instagram:2150}}]}),'overview',14,'TikTok');
 assert.equal(sel.data.snapshots[0].value,632);assert.equal(sel.data.snapshots[0].averaged,undefined);assert.equal(sel.data.snapshots[0].averagedFrom,undefined);
});
test('dailyPerformance carries the averaged share per platform, and the parts add up to the day',()=>{
 const mine=(id,platform)=>({...examples()[0],id,own:true,example:false,platform,published_at:'2026-11-01T15:00:00Z'}),a=mine('a','Instagram'),b=mine('b','TikTok');
 const snaps=[{post_id:a.id,observed_at:'2026-11-02T15:00:00Z',views:100},{post_id:a.id,observed_at:'2026-11-05T15:00:00Z',views:400},{post_id:b.id,observed_at:'2026-11-02T15:00:00Z',views:10},{post_id:b.id,observed_at:'2026-11-05T15:00:00Z',views:70}];
 const days=dailyPerformance([a,b],snaps,7,new Date('2026-11-06T15:00:00Z'),{averageGaps:true});
 const gap=days.filter(d=>d.averaged);
 assert.ok(gap.length>=2,'the three-day gap is averaged');
 for(const d of gap){assert.equal(Object.values(d.averaged_platforms).reduce((x,y)=>x+y,0),d.averaged);for(const [pl,v] of Object.entries(d.averaged_platforms))assert.ok(v<=d.platforms[pl]);}
 // Both posts were first seen within a week of publishing, so everything they gained is spread, 400 and 70 views.
 assert.equal(gap.reduce((x,d)=>x+(d.averaged_platforms.Instagram??0),0),400);assert.equal(gap.reduce((x,d)=>x+(d.averaged_platforms.TikTok??0),0),70);
});

test('Accumulated mode does not call averaged days measured',()=>{
 const snaps=[{date:'2026-11-10',value:100,kind:'gain'},{date:'2026-11-11',value:50,kind:'gain',averaged:50},{date:'2026-11-12',value:null,kind:'gain'},{date:'2026-11-13',value:30,kind:'gain'}];
 const points=dailyChartPoints(snaps,[],'Accumulated');
 assert.deepEqual(points.map(p=>p.value),[100,150,null,180]);
 assert.match(dailyChartLabel(points[0]),/100 measured views gained so far.*1 measured day through this date/);
 assert.match(dailyChartLabel(points[1]),/150 views gained so far, including averaged days.*1 measured day and 1 day with averaged views \(an estimate\)/);
 assert.doesNotMatch(dailyChartLabel(points[1]),/150 measured/);
 assert.match(points[3].detail,/2 measured days and 1 day with averaged views.*1 missing comparison day excluded/);
});

test('The caption is read from whichever key the source uses, by the one reader the import uses',()=>{
 const base=examples()[1];
 const post=raw=>adaptPost({...base,raw,transcript:null,transcript_segments:[]});
 assert.equal(post({caption:'insta caption'}).caption,'insta caption');
 assert.equal(post({text:'We are cooked #ai'}).caption,'We are cooked #ai','TikTok keeps it in text');
 assert.equal(post({title:'A YouTube title'}).caption,'A YouTube title');
 assert.equal(post({}).caption,null);assert.equal(post(null).caption,null);
});
test('The Script tab shows a TikTok caption instead of "No caption collected"',async()=>{
 const {ScriptTab}=await vite.ssrLoadModule('/components/content-workspace/post-drawer.tsx');
 const p=adaptPost({...examples()[1],raw:{text:'Example caption about a very big day online'},transcript:null,transcript_segments:[]});
 const html=text(renderToStaticMarkup(React.createElement(ScriptTab,{post:p,mode:'live',notice:null,onDismiss:()=>{},onResolved:()=>{}})));
 assert.match(html,/Example caption about a very big day online/);assert.doesNotMatch(html,/No caption collected/);
 assert.doesNotMatch(html,/caption availability is unknown/,'a caption that exists is not "unknown"');
});

test('A platform is switched off only when it has sources and none are enabled',()=>{
 const s=(platform,enabled)=>({platform,enabled});
 assert.deepEqual(switchedOff([s('Facebook',false),s('Instagram',true),s('Instagram',false),s('TikTok',true)]),['Facebook']);
 assert.deepEqual(switchedOff([]),[],'no sources is not the same as switched off');
});
test('An empty list names its real cause: a filter, a switched-off platform, a platform, then the window',()=>{
 assert.match(emptyPostsText({platform:'All platforms',filtered:true,off:[]}),/No posts match this filter/);
 assert.match(emptyPostsText({platform:'Facebook',filtered:true,off:['Facebook']}),/No posts match this filter/,'a typed filter is the nearer cause');
 const off=emptyPostsText({platform:'Facebook',filtered:false,off:['Facebook']});
 assert.match(off,/Facebook is switched off in Settings & sources/);assert.doesNotMatch(off,/longer window/);
 assert.match(emptyPostsText({platform:'TikTok',filtered:false,off:['Facebook']}),/No TikTok posts in this window\. Try a longer window/);
 assert.match(emptyPostsText({platform:'All platforms',filtered:false,off:['Facebook']}),/^No posts in this window\. Try a longer window/);
});

test('My content counts in the right number, and says when the usual differs by platform',async()=>{
 const {MyContent}=await vite.ssrLoadModule('/components/content-workspace/tables.tsx');
 const own=handoffData.posts.filter(p=>p.own);
 const one=text(renderToStaticMarkup(React.createElement(MyContent,props(live(),{posts:[{...own[0],baseline:466}]}))));
 assert.match(one,/ 1 post · your usual 466 views/);assert.doesNotMatch(one,/1 posts/);
 const many=text(renderToStaticMarkup(React.createElement(MyContent,props(live(),{posts:[{...own[0],baseline:466},{...own[1],baseline:900}]}))));
 assert.match(many,/2 posts · your usual differs by platform/);assert.doesNotMatch(many,/by platform views/);
});
test('My content empty state says Facebook is switched off, not that the window is short',async()=>{
 const {MyContent}=await vite.ssrLoadModule('/components/content-workspace/tables.tsx');
 const data=live({freshness:{...handoffData.freshness,offPlatforms:['Facebook']}});
 const html=text(renderToStaticMarkup(React.createElement(MyContent,props(data,{posts:[],platform:'Facebook'}))));
 assert.match(html,/Facebook is switched off in Settings & sources/);assert.doesNotMatch(html,/Try a longer window/);
 assert.match(html,/0 posts/);
});
test('The My content filter ignores spaces around what was typed',()=>{
 const own=handoffData.posts.filter(p=>p.own),word=own[0].hook.split(/\s+/).find(w=>w.length>3).toLowerCase();
 const find=q=>filterPosts(own,{q,creator:ALL.creator,tier:ALL.tier,platform:ALL.platform}).map(p=>p.id);
 assert.ok(find(word).length>0);
 assert.deepEqual(find(`  ${word}  `),find(word));assert.deepEqual(find(`\n${word}\t`),find(word));
 assert.deepEqual(find('zzzqq'),[]);
});

test('A search result shows a caption opening line with the Caption tag, a spoken one without',async()=>{
 const {PostRow}=await vite.ssrLoadModule('/components/content-workspace/search.tsx');
 const hit=over=>({id:'p',creator:'example_creator_one',platform:'TikTok',own:false,publishedAt:'2026-11-01T15:00:00Z',views:1000,multiple:2,hook:'Comment CYBER and I will send it',hookIsCaption:true,field:'hook',snippet:{before:'',match:'',after:''},...over});
 const caption=renderToStaticMarkup(React.createElement(PostRow,{hit:hit(),missing:false}));
 assert.match(caption,/cw-caption-tag[^>]*>Caption</);assert.match(caption,/“Comment CYBER and I will send it”/);
 assert.doesNotMatch(renderToStaticMarkup(React.createElement(PostRow,{hit:hit({hookIsCaption:false}),missing:false})),/cw-caption-tag/);
});

// Wave-3 UI walk (2026-11-14): the headline read as measured, the tooltip blamed a scrape that did run, and the top 3 said
// "gain unknown" beside a total made of those same posts.
test('A fully measured window carries no estimate mark, and a mostly measured one says partly',async()=>{
 const {Overview}=await vite.ssrLoadModule('/components/content-workspace/panels.tsx');
 const measured=text(renderToStaticMarkup(React.createElement(Overview,props(live({snapshots:[{date:today,value:500,kind:'gain',platforms:{Instagram:500}}]})))));
 assert.match(measured,/VIEWS GAINED · 14 DAYS 500 i all measured from daily snapshots/);assert.doesNotMatch(measured,/ESTIMATED|~500/);
 const partly=text(renderToStaticMarkup(React.createElement(Overview,props(live({snapshots:[{date:today,value:500,kind:'gain',platforms:{Instagram:500},averaged:100,averagedPlatforms:{Instagram:100},averagedFrom:today,averagedThrough:today}]})))));
 assert.match(partly,/VIEWS GAINED · 14 DAYS · PARTLY ESTIMATED ~500 i 400 measured \+ 100 estimated/);
});
test('The tooltip on an estimated day says a post went unread, never that no scrape ran',()=>{
 const [point]=dailyChartPoints([{date:'2026-11-14',value:240048,kind:'gain',averaged:239858,averagedFrom:'2026-11-13',averagedThrough:'2026-11-14'}],[],'Measured gains');
 const label=dailyChartLabel(point);
 assert.doesNotMatch(label,/No scrape ran/);
 assert.match(label,/240,048 views gained, estimated\. Estimate\. One or more of your posts went without a read of its own/);
 assert.match(label,/239,858 of this day's 240,048 is estimated/);
});
test('Your top 3 shows each post\'s share of the gain, marked as an estimate where it is one',async()=>{
 const {Overview}=await vite.ssrLoadModule('/components/content-workspace/panels.tsx');
 const own=handoffData.posts.filter(p=>p.own&&!p.sponsored&&p.views!==null).sort((a,b)=>b.views-a.views);
 const [a,b]=own,day=handoffData.now.slice(0,10);
 const posts=handoffData.posts.map(p=>p.id===a.id?{...p,dailyGains:[{date:day,value:900,averaged:900}]}:p.id===b.id?{...p,dailyGains:[{date:day,value:70}]}:p);
 const sel=selectWorkspace(live({posts}),'overview',14,'All platforms');
 assert.equal(sel.data.posts.find(p=>p.id===a.id).gain,900);assert.equal(sel.data.posts.find(p=>p.id===a.id).gainAveraged,900);
 assert.equal(sel.data.posts.find(p=>p.id===b.id).gainAveraged,0);
 const html=text(renderToStaticMarkup(React.createElement(Overview,props(live({posts})))));
 assert.match(html,/~\+900 gained, estimated/);
});

test('A creator\'s latest post is dated in calendar days, so yesterday evening is not "today"',async()=>{
 const {ago}=await vite.ssrLoadModule('/components/content-workspace/creator.tsx');
 // Nov 13 21:00 studio time, read Nov 14 16:00 studio time: 19 hours apart, one calendar day.
 assert.equal(ago('2026-11-14T21:00:00Z','2026-11-14T02:00:00Z'),'yesterday');
 assert.equal(ago('2026-11-14T21:00:00Z','2026-11-14T15:00:00Z'),'today');
 assert.equal(ago('2026-11-14T21:00:00Z','2026-11-09T15:00:00Z'),'5 days ago');
});
test('No window is shown as pressed until the saved one has been read',async()=>{
 const {WindowControl}=await vite.ssrLoadModule('/components/content-workspace/shell.tsx');
 const pending=renderToStaticMarkup(React.createElement(WindowControl,{days:14,onChange:()=>{},pending:true}));
 assert.doesNotMatch(pending,/aria-pressed="true"/);
 const read=renderToStaticMarkup(React.createElement(WindowControl,{days:30,onChange:()=>{}}));
 assert.match(read,/aria-pressed="true"[^>]*>30 days/);
});

// UI revamp (2026-11-24, Lane B): the Overview is numbers and buttons; every explanation sits in one quiet Info per card.
test('Overview shows one fresh or stale pill and keeps the collection detail inside its Info',async()=>{
 const {Overview}=await vite.ssrLoadModule('/components/content-workspace/panels.tsx');
 const html=renderToStaticMarkup(React.createElement(Overview,props(live({freshness:{...handoffData.freshness,attention:0}}),{onScrape:()=>{}})));
 assert.match(text(html),/ Fresh /);
 assert.match(text(renderToStaticMarkup(React.createElement(Overview,props(live({freshness:{...handoffData.freshness,attention:2}}))))),/ Stale /);
 const body=text(html.slice(html.indexOf('cp-freshness'),html.indexOf('cw-four-col')));
 assert.match(body,/Scrape now/);assert.match(body,/Refresh/);
 // The detail is in the Info, not a visible paragraph: the sentence follows the "i" summary.
 assert.match(body,/ i .*Competitors are re-read 1 day back daily and 7 days back on Sundays/);
 assert.match(body,/Refresh is free; scrape shows its price first/);
 assert.doesNotMatch(html,/cp-source-line|cp-footnote|Show each source/,'the footers and the source toggle are gone');
 assert.ok((html.match(/<details class="cw-info"/g)??[]).length>=5,'each card carries its own Info');
 assert.doesNotMatch(html,/<summary[^>]*>(?!i<)/,'every Info summary is the single letter i');
});
test('A failed sync or a failed label run stays on the page as a short pill',async()=>{
 const {Overview}=await vite.ssrLoadModule('/components/content-workspace/panels.tsx');
 const sync=text(renderToStaticMarkup(React.createElement(Overview,props(live({syncError:'Apify said no'})))));
 assert.match(sync,/Last sync failed/);
 const jev=text(renderToStaticMarkup(React.createElement(Overview,props(live({jev:{configured:true,current:1,eligible:2,backlog:1,newestLabelAt:null,model:null,lastRunAt:'2026-09-11T10:00:00Z',lastStatus:'failed',lastError:'bad key',lastSuccessAt:null}})))));
 assert.match(jev,/AI labels: last run failed/);
});
test('The Overview film list shows at most five live rows with a stage select, and an empty state of one line',async()=>{
 const {Overview}=await vite.ssrLoadModule('/components/content-workspace/panels.tsx');
 const entry=(n,status)=>({id:'q'+n,postId:null,hook:'Film idea '+n,creator:'someone',lift:2,status});
 const queue=[...[1,2,3,4,5,6].map(n=>entry(n,'Saved')),entry(7,'Removed')];
 const html=renderToStaticMarkup(React.createElement(Overview,props(live({queue}))));
 const card=html.slice(html.indexOf('cp-film'));
 assert.equal((card.match(/class="cp-film-row"/g)??[]).length,5,'five rows, never the whole list');
 assert.doesNotMatch(card,/Film idea 7/,'a removed item is not on the glance');
 assert.match(text(card),/All 6 →/);
 assert.match(card,/<select class="cp-status cp-status-saved"[^>]*aria-label="Stage for Film idea 1"/);
 for(const stage of ['Saved','Filming','Published'])assert.match(card,new RegExp('<option[^>]*>'+stage+'</option>'));
 assert.doesNotMatch(card,/<option>Removed<\/option>/);
 const none=text(renderToStaticMarkup(React.createElement(Overview,props(live({queue:[]})))));
 assert.match(none,/Film list.*Nothing saved yet\./);
});
