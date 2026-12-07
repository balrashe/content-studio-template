import test from 'node:test';
import assert from 'node:assert/strict';
import {compute} from '../lib/model.ts';
import {lines,dropoffOf,scriptMapOf,baselineOf,skeletonOf,remakeResearch,remakeRun,retentionMapOf,holdsOf,MAX_KEEPERS,MOST_PEOPLE,IDEA_ONLY_SKIP} from '../lib/remake.ts';

/** Cues the TikTok actor emits: uniform slices, sentence boundaries inside them. */
const council=[
 {start:0,end:3,text:"Your door squeaks every morning and you have no idea why. The routine is called"},
 {start:3,end:8,text:"the Candle Rub, and it is completely free. You only need a stub of wax and one minute."},
 {start:8,end:12,text:"Open the door halfway, rub the wax along each hinge pin, then swing it ten times."},
 {start:12,end:22,text:"That is why it never really goes away unless you do something."},
 {start:22,end:27,text:"Wax stays put because it does not drip, and that is the whole reason it lasts."},
 {start:27,end:32,text:"If you want the printable checklist, just comment hinge and I'll send it over."}
];
const day=86400000,at=(daysAgo)=>new Date(Date.UTC(2026,9,27)-daysAgo*day).toISOString();
const base={platform:'Instagram',own:false,url:'https://www.instagram.com/p/x/',likes:null,saves:null,hook:null,hook_source:null,transcript:null,transcript_source:null,transcript_segments:[],format_class:'other',cta_type:null,cta_keyword:null,theme:null,theme_tags:[],human_reviewed:false,duration:34,on_screen:null,beats:[],beats_source:null,why:null,sponsored:false,sponsored_reason:null,missing_reason:null,example:false,observed_at:at(0),raw:{caption:'Comment council and I will send the setup #claude'},baseline:null,baseline_n:0,views_vs_floor:null,is_outlier:null};
/** A creator with twelve quiet prior posts and one breakout, plus your own post. */
function world({views=2500000,comments=13000,segments=council,extra={}}={}){
 const prior=Array.from({length:12},(_,i)=>({...base,id:'prior'+i,account_id:'jane-Instagram',creator:'jane',published_at:at(40+i),views:16000+i*100,comments:300+i}));
 const hit={...base,id:'hit',account_id:'jane-Instagram',creator:'jane',published_at:at(13),views,comments,transcript:segments.map(s=>s.text).join(' '),transcript_source:'apify-instagram',transcript_segments:segments,...extra};
 const own={...base,id:'own',account_id:'your_handle-Instagram',creator:'your_handle',own:true,published_at:at(2),views:9000,comments:40};
 return compute([...prior,hit,own]);
}

test('lines: sentences cut on punctuation, timed to the cue that holds their first character',()=>{
 const l=lines({transcript:null,transcript_segments:council});
 assert.equal(l[0].text,'Your door squeaks every morning and you have no idea why.');
 assert.equal(l[0].at,0);
 assert.equal(l[1].text,"The routine is called the Candle Rub, and it is completely free.");
 assert.equal(l[1].at,0,'a sentence starting inside cue 0 is timed to cue 0, not invented');
 assert.equal(l.at(-1).text,"If you want the printable checklist, just comment hinge and I'll send it over.");
 assert.deepEqual(lines({transcript:'One. Two!',transcript_segments:[]}).map(x=>[x.text,x.at]),[['One.',null],['Two!',null]],'flat text yields sentences with no timing');
 assert.deepEqual(lines({transcript:null,transcript_segments:[]}),[]);
 const bare=[{start:0,end:6.44,text:"hey everyone so if you ever wondered how a joint holds a shelf at a very low angle"},{start:6.44,end:12.1,text:'you could use this free gauge it brings measuring capabilities'},{start:12.1,end:18.7,text:'straight to your workshop with a clamp and a level you can mark boards and check planes'}];
 const cuesOnly=lines({transcript:null,transcript_segments:bare});
 assert.deepEqual(cuesOnly.map(x=>[x.text,x.at]),bare.map(c=>[c.text,c.start]),'an unpunctuated transcript falls back to the actor cues, each still verbatim');
 assert.equal(lines({transcript:Array.from({length:40},(_,i)=>'w'+i).join(' '),transcript_segments:[]}).length,3,'flat unpunctuated text is chunked, never one 40-word line');
});

test('baseline: median of the 12 prior non-sponsored posts for views and comments, saves n/a',()=>{
 const posts=world(),hit=posts.find(p=>p.id==='hit');
 const b=baselineOf(hit,posts);
 assert.equal(b.priorPosts,12);
 assert.equal(b.medianViews,16550);
 assert.equal(b.medianComments,305.5);
 assert.ok(Math.abs(b.viewsMultiple-2500000/16550)<1e-9);
 assert.ok(Math.abs(b.commentsMultiple-13000/305.5)<1e-9);
 assert.equal(b.saves,null,'saves are not in the payload and are never estimated');
 assert.match(b.source,/12 prior non-sponsored Instagram posts/);
 const thin=baselineOf(posts.find(p=>p.id==='prior0'),posts);
 assert.equal(thin.medianViews,null);
 assert.equal(thin.viewsMultiple,null);
 assert.match(thin.source,/needs 12/);
});

test('drop-off: the "most people" opener, a greeting and a long opening are hook risks; an abstract 6 s line is a mid slump',()=>{
 const slump=dropoffOf(lines({transcript:null,transcript_segments:council}));
 assert.equal(slump.label,'mid_slump');
 assert.equal(slump.line,'That is why it never really goes away unless you do something.');
 assert.equal(slump.at,12);
 const most=dropoffOf([{text:'Most people store basil wrong.',at:0,seconds:2}]);
 assert.equal(most.label,'hook_0_3s');
 assert.ok(MOST_PEOPLE.test(most.line));
 const greet=dropoffOf([{text:"What's up, guys?",at:0,seconds:1},{text:'So this toolkit is free.',at:1,seconds:3}]);
 assert.equal(greet.label,'hook_0_3s');
 assert.equal(greet.line,"What's up, guys?");
 const soft=dropoffOf([{text:'This tool is free.',at:0,seconds:2},{text:'Follow for more AI tips.',at:2,seconds:2}]);
 assert.equal(soft.label,'soft_cta');
 assert.equal(dropoffOf([]),null);
 assert.equal(dropoffOf([{text:'Claude Code is free.',at:0,seconds:2},{text:'It has 5 steps.',at:2,seconds:3}]),null,'no rule tripped is a null, not a verdict');
});

test('script map: hook first, CTA last ask, proof the first checkable claim, mechanism the longest line between; all verbatim',()=>{
 const m=scriptMapOf(lines({transcript:null,transcript_segments:council}));
 assert.equal(m.hook.text,'Your door squeaks every morning and you have no idea why.');
 assert.equal(m.proof.text,"The routine is called the Candle Rub, and it is completely free.");
 assert.equal(m.mechanism.text,'Open the door halfway, rub the wax along each hinge pin, then swing it ten times.');
 assert.equal(m.cta.text,"If you want the printable checklist, just comment hinge and I'll send it over.");
 const flat=council.map(s=>s.text).join(' ');
 for(const beat of Object.values(m))assert.ok(flat.includes(beat.text),'every beat is a substring of what was said');
 const bare=scriptMapOf([{text:'One line only.',at:0,seconds:1}]);
 assert.deepEqual([bare.proof,bare.mechanism,bare.cta],[null,null,null],'a beat the rules cannot find is (none), never a paraphrase');
});

test('verdict: keep for an in-niche organic outlier with a script; twist names one change; skip states the disqualifier',()=>{
 const posts=world(),hit=posts.find(p=>p.id==='hit');
 const r=remakeResearch(hit,posts);
 assert.equal(r.verdict.verdict,'keep');
 assert.match(r.verdict.why,/151\.1x views, 42\.6x comments/);
 assert.equal(r.evidence.nicheSource,'words','no Jev label on this post, so the words rule decided');
 const most=[{start:0,end:3,text:'Most people sand a hinge wrong, honestly.'},...council.slice(1)];
 const twist=remakeResearch(world({segments:most}).find(p=>p.id==='hit'),world({segments:most}));
 assert.equal(twist.verdict.verdict,'twist');
 assert.match(twist.verdict.twist,/most people/);
 const ad=world({extra:{sponsored:true,sponsored_reason:'Caption discloses a paid partnership.'}});
 assert.equal(remakeResearch(ad.find(p=>p.id==='hit'),ad).verdict.verdict,'skip');
 assert.match(remakeResearch(ad.find(p=>p.id==='hit'),ad).verdict.why,/Paid partnership/);
 const mid=world({views:30000});
 const midV=remakeResearch(mid.find(p=>p.id==='hit'),mid).verdict;
 assert.equal(midV.verdict,'skip');
 assert.match(midV.why,/1\.8x their usual/);
 const ownV=remakeResearch(posts.find(p=>p.id==='own'),posts).verdict;
 assert.equal(ownV.verdict,'skip');
 assert.match(ownV.why,/Your own post/);
 const gambling=world({extra:{raw:{caption:'best casino bonus guide'}}});
 assert.match(remakeResearch(gambling.find(p=>p.id==='hit'),gambling).verdict.why,/^Gambling vertical/);
});

test('verdict: an outlier with nothing spoken is pending, not judged from its caption',()=>{
 const posts=world({segments:[]}),hit={...posts.find(p=>p.id==='hit'),transcript:null,transcript_segments:[]};
 const r=remakeResearch(hit,posts);
 assert.equal(r.verdict.verdict,'pending');
 assert.equal(r.dropoff,null);
 assert.deepEqual(r.script,{hook:null,proof:null,mechanism:null,cta:null});
 assert.equal(r.skeleton,null);
});

test('skeleton: only for keep/twist, quotes carry a source mark, slots are bracketed, never "most people"',()=>{
 const posts=world(),hit=posts.find(p=>p.id==='hit');
 const r=remakeResearch(hit,posts),s=r.skeleton;
 assert.ok(s);
 assert.match(s.verbalHook,/\(source, verbatim\)/);
 assert.match(s.proof,/Candle Rub.*\(source, verbatim\)/);
 assert.match(s.cta,/comment hinge/);
 assert.match(s.pinned,/^\[/);
 assert.match(s.format,/YOUR FORMAT/);
 assert.ok(s.notes.some(n=>/151\.1x/.test(n)),'the harvested hook carries its multiple');
 assert.ok(!MOST_PEOPLE.test(s.verbalHook.replace(/^\[.*?\]\s*source:\s*/,'')),'a skeleton never opens with most people');
 const most=[{start:0,end:3,text:'Most people sand a hinge wrong, honestly.'},...council.slice(1)];
 const w=world({segments:most}),t=remakeResearch(w.find(p=>p.id==='hit'),w);
 assert.match(t.skeleton.verbalHook,/^\[replace: the source opens with "most people"/);
 assert.equal(skeletonOf(hit,r.script,{verdict:'skip',why:'',twist:null},r.baseline),null);
});

test('run: outliers in the window, ranked by multiple, at most four keepers, pending listed apart, overflow marked over the limit and says so',()=>{
 const prior=Array.from({length:12},(_,i)=>({...base,id:'p'+i,account_id:'c-Instagram',creator:'c',published_at:at(40+i),views:1000,comments:10}));
 const hits=Array.from({length:7},(_,i)=>({...base,id:'h'+i,account_id:'c-Instagram',creator:'c',published_at:at(20-i),views:10000+i*1000,comments:100,transcript:'The trowel is free. Comment GO and I will send it.',transcript_source:'manual',transcript_segments:[{start:0,end:2,text:'Claude Code is free.'},{start:2,end:4,text:'Comment GO and I will send it.'}]}));
 const silent={...base,id:'silent',account_id:'c-Instagram',creator:'c',published_at:at(5),views:50000,comments:5};
 const old={...hits[0],id:'old',published_at:at(45),views:90000};
 const ad={...hits[0],id:'ad',published_at:at(3),views:90000,sponsored:true,sponsored_reason:'Platform flagged this as a paid partnership (isSponsored).'};
 const posts=compute([...prior,...hits,silent,old,ad]);
 const run=remakeRun(posts,{now:new Date(Date.UTC(2026,9,27)),days:30,queued:new Set(['h4'])});
 assert.equal(run.keepers.length,MAX_KEEPERS);
 // Each breakout joins the next one's 12-post window and lifts its median, so h5 and h6 fall under 3x
 // and are skipped as mid performers: the baseline is honest about a creator whose usual has risen.
 assert.deepEqual(run.keepers.map(k=>k.id),['h4','h3','h2','h1'],'ranked by multiple against a window that moves with the creator');
 assert.ok(![...run.keepers,...run.pending,...run.skipped].some(r=>r.id==='h6'||r.id==='h5'),'under 3x is not a candidate at all');
 assert.equal(run.keepers[0].queued,true);
 assert.deepEqual(run.pending.map(p=>p.id),['silent']);
 assert.ok(!run.skipped.some(s=>s.id==='old'),'a 45-day-old post is outside a 30-day window');
 const cut=run.skipped.find(s=>s.id==='h0');
 assert.equal(cut.verdict,'over','a good post the run had no slot for is not a skip');
 assert.match(cut.why,/^Would (keep|twist), over the limit of 4 keepers\./);
 assert.match(run.skipped.find(s=>s.id==='ad').why,/Paid partnership/);
 assert.equal(run.candidates,6,'h0 to h4 + ad judged; silent is listed as needing a script, not counted; h5, h6 and the 45-day-old post are not candidates');
});

test('run: an idea-only source is never a keeper; it is listed as a skip that says why',()=>{
 // example_creator_four is flagged idea-only in lib/model.ts (ARCHITECTURE.md: excluded from remake suggestions).
 const segs=[{start:0,end:2,text:'Claude Code is free.'},{start:2,end:4,text:'Comment GO and I will send it.'}];
 const prior=Array.from({length:12},(_,i)=>({...base,id:'m'+i,account_id:'example_creator_four-Instagram',creator:'example_creator_four',published_at:at(40+i),views:1000,comments:10}));
 const hit={...base,id:'idea-hit',account_id:'example_creator_four-Instagram',creator:'example_creator_four',published_at:at(5),views:90000,comments:900,transcript:'The trowel is free. Comment GO and I will send it.',transcript_source:'manual',transcript_segments:segs};
 const posts=compute([...prior,hit]),now=new Date(Date.UTC(2026,9,27));
 const single=remakeResearch(posts.find(p=>p.id==='idea-hit'),posts);
 assert.equal(single.verdict.verdict,'skip','the post drawer reads the same verdict as the run');
 assert.equal(single.verdict.why,IDEA_ONLY_SKIP);
 assert.equal(single.skeleton,null,'and offers no skeleton to film from');
 const run=remakeRun(posts,{now,days:30});
 assert.deepEqual(run.keepers,[]);
 assert.equal(run.candidates,1,'still counted and visible');
 const row=run.skipped.find(s=>s.id==='idea-hit');
 assert.equal(row.verdict,'skip');
 assert.equal(row.why,IDEA_ONLY_SKIP);
 assert.equal(row.twist,null);
});

test('retention map: every line on the axis with beat, risk and holds; the first risk matches dropoffOf',()=>{
 const spoken=lines({transcript:null,transcript_segments:council}),script=scriptMapOf(spoken),drop=dropoffOf(spoken);
 const m=retentionMapOf({duration:null,platform:'Instagram',own:false},spoken,script,drop);
 assert.equal(m.lines.length,spoken.length,'one map line per spoken line');
 assert.equal(m.timed,true);
 assert.equal(m.lines[0].beat,'hook');
 assert.equal(m.lines.at(-1).beat,'cta');
 assert.ok(m.lines.every((l,i)=>i===0||l.at>=m.lines[i-1].at),'lines stay in playback order');
 assert.ok(m.lines.every(l=>l.end===null||l.end>=l.at),'no line ends before it starts');
 assert.ok(m.duration>=Math.max(...spoken.map(l=>l.at+l.seconds)),'the axis covers the last cue when no duration was collected');
 if(drop){assert.equal(m.lines[m.firstRisk].text,drop.line,'the marker sits on the same line dropoffOf quoted');assert.equal(m.lines[m.firstRisk].risk,drop.label);}
 else assert.equal(m.firstRisk,null);
 assert.deepEqual(holdsOf("The routine is called the Candle Rub, and it is completely free."),['free','named'],'name and free are hold signals');
 assert.deepEqual(holdsOf("just comment hinge and I'll send it over."),['gate']);
 assert.deepEqual(holdsOf('and that was it.'),[],'an empty line has no hold signal');
 assert.match(m.note,/not from watch data/,'the map always says it is estimated');
 assert.match(m.note,/another creator's watch-time curve/,'and that the platform does not publish the real one');
 const flat=retentionMapOf({duration:30,platform:'TikTok',own:false},lines({transcript:'One thing. Two things. Three things.',transcript_segments:[]}),{hook:null,proof:null,mechanism:null,cta:null},null);
 assert.equal(flat.timed,false,'flat text has no cue timing');
 assert.equal(flat.lines.length,3);
 assert.ok(flat.lines.every(l=>l.at===null&&l.end===null),'untimed lines carry no invented timestamps');
 assert.deepEqual(retentionMapOf({duration:12,platform:'Instagram',own:false},[],{hook:null,proof:null,mechanism:null,cta:null},null).lines,[],'no script, no lines');
});

test('retention map: a mid-slump risk is flagged on its own line, not only as the first drop-off',()=>{
 const segs=[{start:0,end:2,text:'A hinge can do this in 3 steps.'},{start:2,end:12,text:'And then you just wait for it to work through everything you asked it to handle and review it.'},{start:12,end:14,text:'Step 2 costs $0.'},{start:14,end:24,text:'Then you sit and wonder whether it will ever finish the job you gave it.'},{start:24,end:26,text:'Comment STEPS for the file.'}];
 const spoken=lines({transcript:null,transcript_segments:segs}),script=scriptMapOf(spoken),drop=dropoffOf(spoken);
 const m=retentionMapOf({duration:26,platform:'Instagram',own:false},spoken,script,drop);
 assert.equal(drop.label,'mid_slump');
 assert.equal(m.firstRisk,1);
 assert.deepEqual(m.lines.map(l=>l.risk),[null,'mid_slump',null,'mid_slump',null],'the second slump is marked too');
 assert.deepEqual(m.lines.map(l=>l.end),[2,12,14,24,26],'each line ends where the next begins');
});

/** One creator with a quiet history on each platform, and breakouts the caller describes. */
function crossWorld(hits){
 const prior=['Instagram','TikTok'].flatMap(platform=>Array.from({length:12},(_,i)=>({...base,id:'p-'+platform+i,platform,account_id:'c-'+platform,creator:'c',published_at:at(60+i),views:1000,comments:10})));
 const segs=[{start:0,end:2,text:'Claude Code is free.'},{start:2,end:4,text:'Comment GO and I will send it.'}];
 const posts=hits.map(h=>({...base,account_id:'c-'+h.platform,creator:'c',comments:100,transcript:'The trowel is free. Comment GO and I will send it.',transcript_source:'manual',transcript_segments:segs,...h}));
 return compute([...prior,...posts]);
}
const now=new Date(Date.UTC(2026,9,27));

test('run: one video posted on two platforms (a TikTok caption lives in `text`) is one candidate and one keeper slot, shown on its better copy',()=>{
 const caption='Gardener to farmer journey, my first year #startup';
 const hits=[
  {id:'tt',platform:'TikTok',published_at:at(10),views:60000,raw:{text:caption}},
  {id:'ig',platform:'Instagram',published_at:new Date(Date.parse(at(10))+60000).toISOString(),views:20000,raw:{caption}},
  ...[1,2,3,4].map(i=>({id:'solo'+i,platform:'TikTok',published_at:at(10+i),views:10000+i*100,raw:{caption:'Different video number '+i+' about shipping'}}))
 ];
 const run=remakeRun(crossWorld(hits),{now,days:30});
 assert.equal(run.keepers.length,4,'four videos fill four slots');
 assert.equal(run.keepers[0].id,'tt','the better copy stands for the video');
 assert.deepEqual(run.keepers[0].copies.map(c=>[c.id,c.platform]),[['ig','Instagram']],'the other copy is named on the row, not ranked');
 const rows=[...run.keepers,...run.pending,...run.skipped];
 assert.ok(!rows.some(r=>r.id==='ig'),'the copy has no row of its own');
 assert.equal(run.candidates,5,'five videos, not six posts');
 assert.equal(run.keepers.filter(r=>r.copies).length,1,'a row with no other platform carries no copies field');
});

test('run: two posts that only share a platform are two videos even with the same caption',()=>{
 const caption='Same words, two different days on one platform #ai';
 const run=remakeRun(crossWorld([{id:'a',platform:'TikTok',published_at:at(10),views:20000,raw:{caption}},{id:'b',platform:'TikTok',published_at:at(9.9),views:30000,raw:{caption}}]),{now,days:30});
 assert.deepEqual(run.keepers.map(k=>k.id).sort(),['a','b']);
});

test('drawer and run give one verdict: a keep past the limit reads "over the limit" in both, and a post outside the run reads its own rules',()=>{
 const hits=Array.from({length:5},(_,i)=>({id:'h'+i,platform:'TikTok',published_at:at(10+i),views:30000-i*3000,raw:{caption:'Distinct video number '+i+' for the test'}}));
 const posts=crossWorld(hits),run=remakeRun(posts,{now,days:30});
 const over=run.skipped.find(r=>r.verdict==='over');
 assert.ok(over,'the fifth strong post is over the limit');
 const drawer=remakeResearch(posts.find(p=>p.id===over.id),posts,undefined,run).verdict;
 assert.deepEqual([drawer.verdict,drawer.why],[over.verdict,over.why]);
 assert.ok(['keep','twist'].includes(remakeResearch(posts.find(p=>p.id===over.id),posts).verdict.verdict),'with no run, the post is judged on its own rules');
 const kept=run.keepers[0];
 assert.equal(remakeResearch(posts.find(p=>p.id===kept.id),posts,undefined,run).verdict.verdict,kept.verdict,'a keeper reads as the run read it');
 assert.ok(remakeResearch(posts.find(p=>p.id===over.id),posts,undefined,run).skeleton,'an over-the-limit post still shows what it would be filmed from');
});

test('drawer: a copy of a video that is over the limit reads over the limit too',()=>{
 const caption='Third place video that has a copy on the other platform';
 const hits=[...Array.from({length:4},(_,i)=>({id:'top'+i,platform:'TikTok',published_at:at(10+i),views:90000-i*5000,raw:{caption:'Top video number '+i+' for sure'}})),
  {id:'low-tt',platform:'TikTok',published_at:at(20),views:12000,raw:{caption}},{id:'low-ig',platform:'Instagram',published_at:at(20),views:11000,raw:{caption}}];
 const posts=crossWorld(hits),run=remakeRun(posts,{now,days:30});
 assert.equal(run.skipped.find(r=>r.id==='low-tt').verdict,'over');
 assert.equal(remakeResearch(posts.find(p=>p.id==='low-ig'),posts,undefined,run).verdict.verdict,'over');
});
