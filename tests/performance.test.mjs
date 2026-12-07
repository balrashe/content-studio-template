import test from 'node:test';
import assert from 'node:assert/strict';
import {dailyPerformance,dayKey,calendarDays,publishedPerformance,platformTotals,bucketLabel,chartSeries,coverageNote,defaultShape,axisTicks,axisLabel,longDate,platformSplit,topPostsForDay,ownGains} from '../lib/performance.ts';
const post={id:'one',own:true,example:false,platform:'Instagram',published_at:'2026-09-01T12:00:00Z'};
const row=(date,views,id='one')=>({post_id:id,observed_at:date,views});
const now=new Date('2026-09-04T02:00:00Z');
test('An older video resurging on September 3 counts on September 3',()=>{
 const days=dailyPerformance([post],[row('2026-09-01T20:00:00Z',1000),row('2026-09-02T20:00:00Z',1100),row('2026-09-03T20:00:00Z',5000),row('2026-09-03T22:00:00Z',5200)],3,now);
 assert.deepEqual(days.map(d=>d.views),[null,100,4100]);
 assert.equal(days[2].posts,1);
});
test('First observations, multi-day gaps and corrections are not fabricated gains',()=>{
 const days=dailyPerformance([post],[row('2026-08-30T20:00:00Z',100),row('2026-09-02T20:00:00Z',800),row('2026-09-03T20:00:00Z',700)],3,now);
 assert.deepEqual(days.map(d=>d.views),[null,null,null]);
 assert.equal(days[1].gaps,1);assert.equal(days[2].corrections,1);
});
test('Aggregates all own posts, excludes competitors, and preserves measured zero',()=>{
 const posts=[post,{...post,id:'two',platform:'TikTok'},{...post,id:'competitor',own:false}];
 const samples=posts.flatMap(p=>[row('2026-09-02T20:00:00Z',100,p.id),row('2026-09-03T20:00:00Z',p.id==='two'?140:100,p.id)]);
 const d=dailyPerformance(posts,samples,1,now)[0];assert.equal(d.views,40);assert.deepEqual(d.platforms,{Instagram:0,TikTok:40});assert.equal(d.posts,2);
});
test('studio time day boundaries, DST days, null values and future data are handled',()=>{
 assert.equal(dayKey('2026-09-04T02:00:00Z'),'2026-09-03');
 assert.deepEqual(calendarDays(3,new Date('2026-03-09T16:00:00Z')),['2026-03-07','2026-03-08','2026-03-09']);
 const d=dailyPerformance([post],[row('2026-09-02T20:00:00Z',100),row('2026-09-03T19:00:00Z',null),row('2026-09-03T20:00:00Z',110),row('2026-09-05T20:00:00Z',999)],1,now)[0];assert.equal(d.views,10);
});

const made=(id,published_at,views,platform='Instagram')=>({id,own:true,example:false,platform,published_at,views});
test('Publish-date buckets reach back past collection and never invent an empty month',()=>{
 const {buckets,granularity}=publishedPerformance([
  made('a','2025-09-14T12:00:00Z',766765),
  made('b','2026-08-02T12:00:00Z',400,'TikTok'),
  made('c','2026-08-20T12:00:00Z',600),
  made('d','2026-09-01T12:00:00Z',null)]);
 assert.equal(granularity,'month');
 assert.deepEqual(buckets.map(b=>b.key),['2025-09','2026-08','2026-09']);
 assert.deepEqual(buckets.map(b=>b.views),[766765,1000,null]);
 assert.deepEqual(buckets[1].platforms,{TikTok:400,Instagram:600});
 assert.equal(buckets[2].posts,1);
});
test('A short library stays on daily buckets and example posts are excluded',()=>{
 const {buckets,granularity}=publishedPerformance([
  made('a','2026-09-01T12:00:00Z',10),
  made('b','2026-09-01T18:00:00Z',5),
  made('c','2026-09-03T12:00:00Z',7),
  {...made('x','2026-09-02T12:00:00Z',9999),example:true}]);
 assert.equal(granularity,'day');
 assert.deepEqual(buckets.map(b=>b.key),['2026-09-01','2026-09-03']);
 assert.deepEqual(buckets.map(b=>b.views),[15,7]);
 assert.equal(publishedPerformance([]).buckets.length,0);
});
test('A window confines publish buckets to that window and keeps them daily',()=>{
 // Noon in studio time on 2026-09-08, so the 30-day window opens on 2026-08-10.
 const now=new Date('2026-09-08T16:00:00Z');
 const library=[
  made('old','2026-07-02T12:00:00Z',999999),
  made('a','2026-08-10T12:00:00Z',100),
  made('b','2026-08-10T18:00:00Z',50,'TikTok'),
  made('c','2026-09-04T12:00:00Z',7),
  made('future','2026-09-20T12:00:00Z',3)];
 const {buckets,granularity}=publishedPerformance(library,30,now);
 assert.equal(granularity,'day','a window always buckets by day, never by month');
 // 2026-07-02 is outside the 30 days and 2026-09-20 has not happened yet.
 assert.deepEqual(buckets.map(b=>b.key),['2026-08-10','2026-09-04']);
 assert.deepEqual(buckets.map(b=>b.views),[150,7]);
 assert.equal(buckets[0].posts,2);
 assert.deepEqual(buckets[0].platforms,{Instagram:100,TikTok:50});
 // A day with nothing published is absent, not a zero-height bar.
 assert.equal(buckets.some(b=>b.key==='2026-08-11'),false);
 assert.equal(publishedPerformance(library,1,now).buckets.length,0,'nothing was published on the last day of this window');
 // No window still means the whole library, which here spans more than ten weeks.
 assert.equal(publishedPerformance(library).granularity,'month');
});
test('Publish-day totals open as bars; gains and running totals open as lines',()=>{
 assert.equal(defaultShape('published'),'bar');
 assert.equal(defaultShape('daily'),'line');
 assert.equal(defaultShape('cumulative'),'line');
});
test('Platform totals keep a measured zero and leave an unmeasured platform absent',()=>{
 const totals=platformTotals([
  {platforms:{Instagram:10,Facebook:0}},
  {platforms:{Instagram:5}},
  {platforms:{}}]);
 assert.deepEqual(totals,{Instagram:15,Facebook:0});
 assert.equal(totals.TikTok,undefined);
});
test('Bucket labels read as dates at either granularity',()=>{
 assert.equal(bucketLabel('2026-09-06'),'Sep 6');
 assert.equal(bucketLabel('2025-09'),'Sep \u201925');
});

const measuredDays=[
 {date:'2026-09-06',views:8,platforms:{Instagram:8},posts:23,baseline_only:0,gaps:0,corrections:0,from:null,through:null},
 {date:'2026-09-07',views:3283,platforms:{Instagram:2032},posts:70,baseline_only:0,gaps:0,corrections:0,from:null,through:null},
 {date:'2026-09-08',views:3590,platforms:{Instagram:2229},posts:157,baseline_only:0,gaps:0,corrections:0,from:null,through:null}];
test('The measured-gains series plots only measured days',()=>{
 assert.deepEqual(chartSeries('daily',measuredDays,[]).map(p=>[p.label,p.value]),[['Sep 6',8],['Sep 7',3283],['Sep 8',3590]]);
 assert.equal(chartSeries('daily',[],[]).length,0);
});
test('Publish-date points come from the buckets, not the observation window',()=>{
 const buckets=[{key:'2025-09',label:"Sep \u201925",views:766765,posts:1,platforms:{}},{key:'2026-09',label:"Sep \u201926",views:null,posts:4,platforms:{}}];
 assert.deepEqual(chartSeries('published',measuredDays,buckets).map(p=>[p.key,p.value]),[['2025-09',766765],['2026-09',null]]);
});
test('The running total accumulates published view totals, not measured gains',()=>{
 const buckets=[
  {key:'2026-09-04',label:'Sep 4',views:100,posts:1,platforms:{}},
  {key:'2026-09-05',label:'Sep 5',views:250,posts:2,platforms:{}},
  {key:'2026-09-06',label:'Sep 6',views:50,posts:1,platforms:{}}];
 const points=chartSeries('cumulative',measuredDays,buckets);
 // Three publish days, not the three measured days, and it ends at the sum.
 assert.deepEqual(points.map(p=>p.key),['2026-09-04','2026-09-05','2026-09-06']);
 assert.deepEqual(points.map(p=>p.value),[100,350,400]);
 assert.deepEqual(points.map(p=>p.posts),[1,2,1]);
 // The measured gains are 8, 3283 and 3590 and none of them appear here.
 assert.equal(points.some(p=>p.value===8||p.value===6881),false);
 assert.equal(chartSeries('cumulative',measuredDays,[]).length,0);
});
test('A publish day with no view count leaves the running total unknown, never flat',()=>{
 const buckets=[
  {key:'2026-09-04',label:'Sep 4',views:100,posts:1,platforms:{}},
  {key:'2026-09-05',label:'Sep 5',views:null,posts:1,platforms:{}},
  {key:'2026-09-06',label:'Sep 6',views:50,posts:1,platforms:{}}];
 // Null is not zero, so the total through that day is unknown rather than
 // repeated, and the next known day resumes from what was actually counted.
 assert.deepEqual(chartSeries('cumulative',[],buckets).map(p=>p.value),[100,null,150]);
});
test('The coverage note names the unmeasured days instead of drawing them',()=>{
 const pub={buckets:[],granularity:'month'};
 assert.equal(coverageNote('daily',30,measuredDays,pub),'3 observation days recorded, one added each morning. The other 27 days of the 30-day window were not measured, so they are absent rather than zero.');
 assert.equal(coverageNote('daily',3,measuredDays,pub),'3 observation days recorded, one added each morning.');
 assert.equal(coverageNote('daily',1,[],pub),'No snapshot has been recorded today yet. The morning collection adds one.');
 // The running total is drawn from publish dates now, so it is described by the
 // publish-date sentence rather than by the snapshot one.
 assert.equal(coverageNote('cumulative',7,measuredDays,pub),'Nothing was published in the last 7 days, so there is nothing to group.');
 assert.equal(coverageNote('daily',7,[],pub),'No day in the last 7 has two comparable snapshots yet, so there is nothing to plot.');
 assert.equal(coverageNote('published',7,measuredDays,pub),'Nothing was published in the last 7 days, so there is nothing to group.');
 assert.equal(coverageNote('published',1,measuredDays,pub),'Nothing published today yet, so there is nothing to group.');
 assert.match(coverageNote('published',7,measuredDays,{granularity:'month',buckets:[{key:'2025-09',label:"Sep \u201925"},{key:'2026-09',label:"Sep \u201926"}]}),/^2 months with tracked posts, Sep \u201925 to Sep \u201926\./);
});
test('The publish-date note counts posts and names the days that had none',()=>{
 const buckets=[
  {key:'2026-08-10',label:'Aug 10',views:100,posts:1,platforms:{}},
  {key:'2026-09-04',label:'Sep 4',views:null,posts:2,platforms:{}}];
 assert.equal(coverageNote('published',30,[],{buckets,granularity:'day'}),
  '3 posts on 2 of the last 30 days, Aug 10 to Sep 4. A day you published nothing is left out, never drawn at zero.');
 assert.equal(coverageNote('published',1,[],{buckets:[buckets[1]],granularity:'day'}),
  '2 posts published today, holding the views shown.');
 assert.equal(coverageNote('cumulative',30,[],{buckets,granularity:'day'}),
  '3 posts on 2 of the last 30 days, Aug 10 to Sep 4. A day you published nothing is left out, never drawn at zero.');
});

/* The axis. The chart library chose its own ticks off the data and printed
   "0, 9,000, 18K, 27K": three notations on one ruler, which is what the owner
   meant by not being able to see the measures. These choose them instead. */
test('The scale is whole steps in one unit, and invents nothing when nothing was measured',()=>{
 assert.deepEqual(axisTicks([3120,5010,12940,8120],4),[0,5000,10000,15000]);
 assert.deepEqual(axisTicks([27000,100],4),[0,10000,20000,30000]);
 assert.deepEqual(axisTicks([1200,40],4),[0,500,1000,1500]);
 // Views are counted things, so a scale that offers half a view is describing
 // a quantity that cannot exist.
 assert.deepEqual(axisTicks([3,7],4),[0,3,6,9]);
 // A day that measured zero is a measurement; a window that measured nothing is not.
 assert.deepEqual(axisTicks([0,0],4),[0]);
 assert.deepEqual(axisTicks([null,undefined],4),[]);
 assert.deepEqual(axisTicks([],4),[]);
 // Every tick is at or below the top, so no bar can be drawn past the last label.
 const ticks=axisTicks([37564,12000],4);
 assert.ok(ticks[ticks.length-1]>=37564);
});
test('Every label on one axis uses the unit its top tick chose',()=>{
 const ticks=axisTicks([27000,100],4),top=ticks[ticks.length-1];
 assert.deepEqual(ticks.map(v=>axisLabel(v,top)),['0','10K','20K','30K']);
 const small=axisTicks([1200,40],4);
 assert.deepEqual(small.map(v=>axisLabel(v,small[small.length-1])),['0','500','1,000','1,500']);
 assert.equal(axisLabel(1500000,1500000),'1.5M');
 // Zero is the bare digit. "0K" is noise on every scale.
 assert.equal(axisLabel(0,30000),'0');
});
test('A tooltip names the day it is describing without sliding it across a boundary',()=>{
 assert.equal(longDate('2026-09-08'),'Tue, Sep 8');
 assert.equal(longDate('2026-01-01'),'Thu, Jan 1');
 assert.equal(longDate('2026-09'),bucketLabel('2026-09'));
});
test('A platform split is ordered by size and omits the platforms nobody counted',()=>{
 assert.deepEqual(platformSplit({Instagram:100,TikTok:400,YouTube:0}),[['TikTok',400],['Instagram',100],['YouTube',0]]);
 // Facebook genuinely measures zero and must stay; a platform with no entry
 // was never counted, which is a different fact and stays out.
 assert.deepEqual(platformSplit({Facebook:0}),[['Facebook',0]]);
 assert.deepEqual(platformSplit({}),[]);
});
test('Plotted points carry the platform split, so a bar can answer who moved it',()=>{
 const posts=[post,{...post,id:'two',platform:'TikTok'}];
 const samples=posts.flatMap(p=>[row('2026-09-02T20:00:00Z',100,p.id),row('2026-09-03T20:00:00Z',p.id==='two'?140:120,p.id)]);
 const [only]=chartSeries('daily',dailyPerformance(posts,samples,1,now),[]);
 assert.deepEqual(platformSplit(only.platforms),[['TikTok',40],['Instagram',20]]);
 assert.equal(only.posts,2);
 const {buckets}=publishedPerformance([made('a','2026-09-01T12:00:00Z',10),made('b','2026-09-01T12:00:00Z',40,'TikTok')]);
 const [published]=chartSeries('published','',buckets);
 assert.deepEqual(platformSplit(published.platforms),[['TikTok',40],['Instagram',10]]);
});
test('averageGaps splits a gap gain evenly across the unscraped days and flags every share',()=>{
 const later=new Date('2026-09-08T02:00:00Z');
 // Scraped Sep 1, then nothing until Sep 5: 400 views gained over Sep 2, 3, 4 and 5.
 const samples=[row('2026-09-01T20:00:00Z',1000),row('2026-09-05T20:00:00Z',1400),row('2026-09-06T20:00:00Z',1450)];
 const days=dailyPerformance([post],samples,6,later,{averageGaps:true});
 assert.deepEqual(days.map(d=>d.date),['2026-09-02','2026-09-03','2026-09-04','2026-09-05','2026-09-06','2026-09-07']);
 assert.deepEqual(days.map(d=>d.views),[100,100,100,100,50,null]);
 assert.deepEqual(days.map(d=>d.averaged??0),[100,100,100,100,0,0]);
 assert.equal(days[0].averaged_from,'2026-09-02');assert.equal(days[0].averaged_through,'2026-09-05');
 assert.equal(days.reduce((a,d)=>a+(d.views??0),0),450,'the split never adds or loses a view');
});
test('averageGaps keeps an uneven remainder whole, ignores corrections, and is off by default',()=>{
 const later=new Date('2026-09-05T02:00:00Z');
 const days=dailyPerformance([post],[row('2026-09-01T20:00:00Z',0),row('2026-09-04T20:00:00Z',10)],3,later,{averageGaps:true});
 assert.deepEqual(days.map(d=>d.views),[3,3,4]);
 const drop=dailyPerformance([post],[row('2026-09-01T20:00:00Z',500),row('2026-09-04T20:00:00Z',400)],3,later,{averageGaps:true});
 assert.deepEqual(drop.map(d=>d.views),[null,null,null]);
 assert.deepEqual(dailyPerformance([post],[row('2026-09-01T20:00:00Z',0),row('2026-09-04T20:00:00Z',10)],3,later).map(d=>d.views),[null,null,null]);
});
test('averageGaps counts a new post first-seen views as gain since it was published',()=>{
 const later=new Date('2026-09-05T02:00:00Z');
 const fresh={...post,id:'fresh',published_at:'2026-09-02T15:00:00Z'};
 const old={...post,id:'old',published_at:'2026-06-01T15:00:00Z'};
 const days=dailyPerformance([fresh,old],[row('2026-09-04T20:00:00Z',900,'fresh'),row('2026-09-04T20:00:00Z',50000,'old')],3,later,{averageGaps:true});
 assert.deepEqual(days.map(d=>d.views),[300,300,300],'the fresh post earned 900 over three days; the old post found late earns nothing');
 const sameDay=dailyPerformance([{...fresh,published_at:'2026-09-04T12:00:00Z'}],[row('2026-09-04T20:00:00Z',700,'fresh')],1,later,{averageGaps:true});
 assert.equal(sameDay[0].views,700);assert.equal(sameDay[0].averaged??0,0,'published and first seen the same day is a measured gain');
 assert.deepEqual(dailyPerformance([fresh],[row('2026-09-04T20:00:00Z',900,'fresh')],3,later).map(d=>d.views),[null,null,null]);
});

// Ranking the videos behind one day. Fixture: three own posts observed on Sep 2 and Sep 3 (studio time).
const rankPosts=[
 {id:'a',own:true,example:false,platform:'Instagram',published_at:'2026-08-01T12:00:00Z',views:900,hook:'A'},
 {id:'b',own:true,example:false,platform:'TikTok',published_at:'2026-09-03T15:00:00Z',views:500,hook:'B'},
 {id:'c',own:true,example:false,platform:'YouTube',published_at:'2026-09-03T18:00:00Z',views:null,hook:'C'},
 {id:'d',own:true,example:false,platform:'Facebook',published_at:'2026-08-01T12:00:00Z',views:50,hook:'D'},
 {id:'rival',own:false,example:false,platform:'Instagram',published_at:'2026-09-03T12:00:00Z',views:99999,hook:'R'},
];
const rankRows=[
 row('2026-09-02T20:00:00Z',100,'a'),row('2026-09-03T20:00:00Z',400,'a'),
 row('2026-09-02T20:00:00Z',10,'b'),row('2026-09-03T20:00:00Z',80,'b'),
 row('2026-09-02T20:00:00Z',50,'d'),row('2026-09-03T20:00:00Z',50,'d'),
 row('2026-09-02T20:00:00Z',1,'rival'),row('2026-09-03T20:00:00Z',9000,'rival'),
];
test('Daily ranking orders posts by the gain dailyPerformance credits to that day and sums to the bar',()=>{
 const r=topPostsForDay(rankPosts,rankRows,'2026-09-03','daily',3,now);
 assert.deepEqual(r.rows.map(x=>[x.post.id,x.value]),[['a',300],['b',70]]);
 assert.equal(r.basis,'gain');
 assert.equal(r.rows.reduce((n,x)=>n+x.value,0),dailyPerformance(rankPosts,rankRows,3,now).at(-1).views);
});
test('A measured flat post is counted but not listed, and an unmeasured post is not counted at all',()=>{
 const r=topPostsForDay(rankPosts,rankRows,'2026-09-03','daily',3,now);
 assert.equal(r.considered,3);
 assert.ok(!r.rows.some(x=>x.post.id==='d'),'a zero gain must not be listed as a winner');
 assert.ok(!r.rows.some(x=>x.post.id==='c'),'a post with no snapshots has no gain');
});
test('A day nobody measured yields no rows and considered 0, not a list of zeros',()=>{
 const r=topPostsForDay(rankPosts,rankRows,'2026-09-01','daily',3,now);
 assert.deepEqual(r.rows,[]);assert.equal(r.considered,0);
 assert.deepEqual(topPostsForDay(rankPosts,[],'2026-09-03','daily',3,now).rows,[]);
});
test('Competitor posts never enter the ranking, even with a huge gain',()=>{
 const r=topPostsForDay(rankPosts,rankRows,'2026-09-03','daily',3,now);
 assert.ok(!r.rows.some(x=>x.post.id==='rival'));
});
test('Accumulated total falls back to the same daily gains',()=>{
 assert.deepEqual(topPostsForDay(rankPosts,rankRows,'2026-09-03','cumulative',3,now),topPostsForDay(rankPosts,rankRows,'2026-09-03','daily',3,now));
});
test('By publish day lists that day\'s posts by lifetime views and counts the ones with no view count',()=>{
 const r=topPostsForDay(rankPosts,rankRows,'2026-09-03','published',3,now);
 assert.equal(r.basis,'lifetime');
 assert.deepEqual(r.rows.map(x=>[x.post.id,x.value]),[['b',500]]);
 assert.equal(r.considered,2);assert.equal(r.unreported,1);
 assert.deepEqual(topPostsForDay(rankPosts,rankRows,'2026-09-02','published',3,now).rows,[]);
});
test('Ties break by newest publication, then id, so the order is stable',()=>{
 const posts=[{...rankPosts[0],id:'x',published_at:'2026-08-01T12:00:00Z'},{...rankPosts[0],id:'y',published_at:'2026-08-05T12:00:00Z'}];
 const rows=['x','y'].flatMap(id=>[row('2026-09-02T20:00:00Z',10,id),row('2026-09-03T20:00:00Z',30,id)]);
 assert.deepEqual(topPostsForDay(posts,rows,'2026-09-03','daily',3,now).rows.map(x=>x.post.id),['y','x']);
});

// Wave 3 (2026-11-14): the Views gained card read 5,189 after the automatic sync (scraped reads only) and 575,159 after
// Refresh (OneUp too), and a post that flipped between the two sources lost its gain on every flip.
const mix=(id,at,views,source)=>({post_id:id,observed_at:at,views,...(source?{source}:{})});
const mixNow=new Date('2026-11-14T22:00:00Z');
const mixPost={id:'m1',own:true,example:false,platform:'Facebook',published_at:'2026-10-01T12:00:00Z'};
const scraped=[mix('m1','2026-11-11T14:00:00Z',1000),mix('m1','2026-11-12T14:00:00Z',1100),mix('m1','2026-11-13T14:00:00Z',1250),mix('m1','2026-11-14T14:00:00Z',1300)];
// OneUp counts Facebook plays at about twice the scraped number: a different counter, read at different hours.
const oneup=[mix('m1','2026-11-12T20:00:00Z',2300,'oneup'),mix('m1','2026-11-13T20:00:00Z',2600,'oneup'),mix('m1','2026-11-14T20:00:00Z',2700,'oneup')];
const total=days=>days.reduce((a,d)=>a+(d.views??0),0);
test('Two sources interleaved gain the same whatever order their rows were written in',()=>{
 const orders=[[...scraped,...oneup],[...oneup,...scraped],[...scraped,...oneup].reverse(),[oneup[0],scraped[0],oneup[2],scraped[3],scraped[1],oneup[1],scraped[2]]];
 const results=orders.map(rows=>dailyPerformance([mixPost],rows,7,mixNow,{averageGaps:true}));
 for(const r of results)assert.deepEqual(r,results[0]);
 // Never the difference of a scraped count and a OneUp count: 2300-1000 would have charted 1,300 views nobody gained.
 assert.equal(total(results[0]),300);
});
test('A second source joining does not change what the first one measured',()=>{
 const alone=dailyPerformance([mixPost],scraped,7,mixNow,{averageGaps:true}),both=dailyPerformance([mixPost],[...scraped,...oneup],7,mixNow,{averageGaps:true});
 assert.deepEqual(both.map(d=>[d.date,d.views]),alone.map(d=>[d.date,d.views]));
 assert.equal(total(alone),300);
});
test('A post that flips between sources keeps the gain each source measured, counted once',()=>{
 // Scraped in the morning on Nov 11 and 13, OneUp on Refresh on Nov 12 and 14: every read follows one from the other source.
 const flips=[mix('m1','2026-11-11T14:00:00Z',1000),mix('m1','2026-11-12T20:00:00Z',2300,'oneup'),mix('m1','2026-11-13T14:00:00Z',1250),mix('m1','2026-11-14T20:00:00Z',2700,'oneup')];
 const days=dailyPerformance([mixPost],flips,7,mixNow,{averageGaps:true});
 // Scraped 1000 to 1250 over Nov 11 to 13 is credited; the OneUp pair starts inside that stretch, so it is not added on top.
 assert.equal(total(days),250);
 assert.deepEqual(days,dailyPerformance([mixPost],[...flips].reverse(),7,mixNow,{averageGaps:true}));
});
test('ownGains gives each post a share that adds up to the page total, day by day',()=>{
 const posts=[mixPost,{id:'m2',own:true,example:false,platform:'Instagram',published_at:'2026-11-13T15:00:00Z'},{id:'m3',own:true,example:false,platform:'TikTok',published_at:'2026-09-01T12:00:00Z'},{id:'c1',own:false,example:false,platform:'Instagram',published_at:'2026-11-01T12:00:00Z'}];
 // m2 is first read a day after it went up (the wave-3 case: 432,752 views on its first read); m3 has one read and no gain.
 const rows=[...scraped,...oneup,mix('m2','2026-11-14T20:30:00Z',432752,'oneup'),mix('m3','2026-11-14T20:30:00Z',9000,'oneup'),mix('c1','2026-11-13T14:00:00Z',10),mix('c1','2026-11-14T14:00:00Z',99999)];
 const g=ownGains(posts,rows,14,mixNow);
 assert.deepEqual(g.days,dailyPerformance(posts,rows,14,mixNow,{averageGaps:true}));
 for(const d of g.days){
  const shares=[...g.byPost.values()].map(list=>list.find(x=>x.date===d.date)).filter(x=>x.value!==null);
  assert.equal(shares.length?shares.reduce((a,x)=>a+x.value,0):null,d.views,d.date);
  assert.equal(shares.reduce((a,x)=>a+(x.averaged??0),0),d.averaged??0,d.date);
 }
 // The post behind the total is not "gain unknown": its first read is spread over the days since it went up, flagged as an estimate.
 const m2=g.byPost.get('m2').filter(x=>x.value!==null);
 assert.equal(m2.reduce((a,x)=>a+x.value,0),432752);assert.equal(m2.reduce((a,x)=>a+(x.averaged??0),0),432752);
 assert.deepEqual(m2.map(x=>x.date),['2026-11-13','2026-11-14']);
 // Unknown stays unknown: an old post seen once and a competitor are absent, not zero.
 assert.equal(g.byPost.has('m3'),false);assert.equal(g.byPost.has('c1'),false);
 assert.deepEqual([...g.byPost.keys()].sort(),['m1','m2']);
});
