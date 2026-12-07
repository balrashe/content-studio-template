import test from 'node:test';
import assert from 'node:assert/strict';
import {compute,examples,inWindow,floorConfig,floors,average,total,median,num,accounts,sourceRole,isCapped,minutesSince,syncIsStale,SYNC_MAX_AGE_MINUTES} from '../lib/model.ts';
import {normalize,handleMatches,slim,dedupeByAccount} from '../lib/normalize.ts';
import {heuristics,hookFromCaption,ctaFromCaption,themeTagsFromCaption,formatFromRaw} from '../lib/heuristics.ts';
import {readFileSync} from 'node:fs';
import {parseWebVtt,vttSeconds,readTranscript,hookFromSegments,applyTranscript,selectForTranscription,eligibleForTranscription,keysOfUrl,keysOfRow,timecode,TRANSCRIPT_LIMIT} from '../lib/transcripts.ts';
// Tracked, so the suite is reproducible in a fresh checkout. These were rebuilt from the real
// paid actor output still stored on the rows: every timing and every word is what the actors
// returned, re-emitted in each actor's own wire shape. They used to live in the gitignored
// work/apify/, which meant these two tests failed for anyone who had not run a paid scrape.
const sample=name=>JSON.parse(readFileSync(new URL('./fixtures/'+name,import.meta.url),'utf8'));
const base=()=>({...examples()[0],example:false,url:null,id:'test',published_at:'2026-09-05T12:00:00.000Z'});
// Own accounts are measured against the creator's supplied floors (Instagram 1200, TikTok 400),
// with an absolute 50k rule that applies on every platform, including YouTube where no floor exists.
test('Own outliers use 3x the supplied floor or an absolute 50k, and missing stays distinct from zero',()=>{
 const ig=floors.Instagram*floorConfig.outlier_multiple;
 const rows=compute([{...base(),views:ig},{...base(),id:'below',views:ig-1},{...base(),id:'none',views:null},{...base(),id:'zero',views:0},{...base(),id:'tt',platform:'TikTok',views:floors.TikTok*floorConfig.outlier_multiple},{...base(),id:'yt',platform:'YouTube',views:floorConfig.own_outlier_absolute},{...base(),id:'yt-low',platform:'YouTube',views:floorConfig.own_outlier_absolute-1}]);
 assert.equal(ig,3600);
 assert.equal(rows[0].is_outlier,true);assert.equal(rows[1].is_outlier,false);assert.equal(rows[2].is_outlier,null);
 assert.equal(rows[3].views_vs_floor,0);assert.equal(rows[3].is_outlier,false);
 assert.equal(rows[4].is_outlier,true);
 assert.equal(rows[5].is_outlier,true);
 // No YouTube floor, so anything under the absolute rule is unknown rather than false.
 assert.equal(rows[6].is_outlier,null);assert.equal(rows[6].baseline,null);
});
// Competitor baselines are the median of that account's last 12 posts. Fewer than 12 means no baseline at all.
test('Competitor baseline is the median of 12 prior posts and excludes candidate, future, other platforms and examples',()=>{
 const history=Array.from({length:12},(_,i)=>({...base(),id:'prior'+i,own:false,account_id:'c-Instagram',published_at:`2026-08-${String(i+10).padStart(2,'0')}T01:00:00.000Z`,views:100}));
 const candidate={...base(),own:false,account_id:'c-Instagram',views:300};
 const extraneous=[{...candidate,id:'future',published_at:'2026-09-06T12:00:00Z',views:100000},{...candidate,id:'other',account_id:'c-TikTok',platform:'TikTok',views:99999},{...history[0],id:'example',example:true,views:99999}];
 const result=compute([...history,candidate,...extraneous]).find(x=>x.id==='test');
 assert.equal(result.baseline,100);assert.equal(result.baseline_n,12);assert.equal(result.is_outlier,true);
 assert.equal(compute([...history.slice(0,11),candidate]).at(-1).baseline,null);
 assert.equal(compute([...history.slice(0,11),candidate]).at(-1).is_outlier,null);
});
test('Median takes the middle value, not the mean, so one viral post cannot move the baseline',()=>{
 assert.equal(median([1,2,3,4,900]),3);assert.equal(median([1,2,3,4]),2.5);assert.equal(median([]),null);
});
test('studio time windows include only the selected local calendar dates',()=>{
 const now=new Date('2026-09-06T18:00:00Z');assert.equal(inWindow({...base(),published_at:'2026-08-31T04:00:00Z'},7,now),true);assert.equal(inWindow({...base(),published_at:'2026-08-31T03:59:59Z'},7,now),false);assert.equal(inWindow({...base(),published_at:'2026-09-07T12:00:00Z'},7,now),false);
});
test('Normalizer validates ownership, keeps zero, and never treats a caption as a hook',()=>{
 const source={platform:'Instagram',account_id:'your_handle-Instagram',handle:'your_handle',fields:{id:'id',url:'url',published_at:'date',handle:'owner',views:'views'}};
 const raw={id:'unit-fixture',url:'https://www.instagram.com/',date:'2026-09-05T12:00:00Z',owner:'your_handle',views:0,caption:'This must not become the spoken hook'};
 const p=normalize(raw,source,'2026-09-06T12:00:00Z');assert.equal(p.views,0);assert.equal(p.hook,null);assert.equal(p.saves,null);assert.throws(()=>normalize({...raw,owner:'wrong-owner'},source,'2026-09-06T12:00:00Z'));
});
// Saves are nullable forever: Instagram does not expose them. Nulls must never become zero.
test('Null metrics survive compute and are excluded from aggregates rather than counted as zero',()=>{
 const [row]=compute([{...base(),saves:null,views:1000}]);
 assert.equal(row.saves,null);
 assert.equal(num(row.saves),'—');assert.equal(num(0),'0');
 assert.equal(average([100,null,200]),150);assert.equal(average([null,null]),null);
 assert.equal(total([100,null,200]),300);assert.equal(total([null]),null);
});
test('Caption heuristics read the hook, CTA, format and tags without inventing data',()=>{
 const caption='Comment "Spade" and I\'ll send you the digging checklist 👇\n\nfollow @your_handle for more garden tips\n\n#garden #soil #compost #beds #your_handle #extra';
 const h=heuristics({caption,isCarousel:false});
 assert.equal(h.hook,'Comment "Spade" and I\'ll send you the digging checklist 👇');
 assert.equal(h.hook_source,'caption');
 assert.equal(h.cta_type,'keyword_comment');assert.equal(h.cta_keyword,'Spade');
 assert.equal(h.format_class,'comment-gate');
 assert.deepEqual(h.theme_tags,['garden','soil','compost','beds','your_handle']);
 assert.equal(hookFromCaption('#onlytags @onlymention\nReal first line').length>0,true);
 assert.equal(hookFromCaption(null),null);
 // The word after "comment" is taken verbatim, so a generic ask still records a keyword.
 assert.deepEqual(ctaFromCaption('Drop a comment below if this helped'),{cta_type:'keyword_comment',cta_keyword:'below'});
 assert.equal(ctaFromCaption('Anyone commenting gets it').cta_type,'any_comment');
 assert.equal(ctaFromCaption('Full guide, link in bio').cta_type,'link_in_bio');
 assert.equal(ctaFromCaption('No ask at all').cta_type,'none');
 assert.deepEqual(themeTagsFromCaption('no tags here'),[]);
 assert.equal(formatFromRaw({isCarousel:true},'anything','none'),'carousel');
 assert.equal(formatFromRaw({},'1. first\n2. second','none'),'list');
 assert.equal(formatFromRaw({},'a plain caption','none'),'other');
 // No caption means nothing to classify, and this app reports missing as missing.
 assert.equal(formatFromRaw({},null,'none'),'missing');
 assert.equal(heuristics({}).hook,null);
});
// The editorial role comes from lib/model.ts; whether a source collects comes from
// config/sources.json, which the collector owns.
test('Source roles mark own accounts, competitors, and example_creator_four as idea only',()=>{
 const roleOf=id=>sourceRole(accounts.find(a=>a.id===id));
 assert.equal(roleOf('example_creator_four-Instagram'),'idea_only');
 assert.equal(roleOf('your_handle-Instagram'),'own');
 assert.equal(roleOf('your_handle-YouTube'),'own');
 assert.equal(roleOf('example_creator_two-TikTok'),'competitor');
 assert.equal(accounts.filter(a=>sourceRole(a)==='idea_only').length,1);
 // yt-dlp reports the YouTube handle as @your_handle, so the account list must match it.
 assert.equal(accounts.find(a=>a.id==='your_handle-YouTube').handle,'your_handle');
});
test('Apify hard limits are recognised from the run reason',()=>{
 assert.equal(isCapped('Monthly usage hard limit exceeded'),true);
 assert.equal(isCapped('HTTP 402 payment required'),true);
 assert.equal(isCapped('Actor run capped'),true);
 assert.equal(isCapped('Source disabled. Verify field mapping'),false);
 assert.equal(isCapped(null),false);
});

// lib/normalize.ts is the only normalizer, so pin what it does to a raw row once.
test('normalize maps a raw row, keeps zero views, drops heavy keys and filters non-video rows',()=>{
 const source={platform:'Instagram',account_id:'your_handle-Instagram',handle:'your_handle',require_video:true,fields:{id:'id',url:'url',published_at:'date',handle:'owner',views:'views',is_video:'isVideo'}};
 const raw={id:'abc',url:'https://www.instagram.com/p/x/',date:'2026-09-05T12:00:00Z',owner:'@your_handle',views:0,isVideo:true,caption:'hello',formats:[{huge:'x'.repeat(1000)}]};
 const observed='2026-09-06T12:00:00.000Z';
 const b=normalize(raw,source,observed);
 assert.equal(b.id,'instagram:abc');
 assert.equal(b.account_id,'your_handle-Instagram');
 assert.equal(b.views,0);
 assert.equal(b.observed_at,observed);
 // Heavy keys are dropped from raw, the caption survives for the heuristics.
 assert.equal(b.raw.formats,undefined);
 assert.equal(b.raw.caption,'hello');
 // A non-video row is filtered out rather than imported, on a video-only source.
 assert.equal(normalize({...raw,isVideo:false},source,observed),null);
 assert.throws(()=>normalize({...raw,owner:'someone.else'},source,observed));
});
test('handleMatches splits a shared Apify dataset by profile',()=>{
 const source={platform:'Instagram',account_id:'a-Instagram',handle:'MyHandle',fields:{handle:'owner.username'}};
 assert.equal(handleMatches({owner:{username:'myhandle'}},source),true);
 assert.equal(handleMatches({owner:{username:'@MyHandle'}},source),true);
 assert.equal(handleMatches({owner:{username:'sibling'}},source),false);
 assert.equal(handleMatches({},source),false);
});
test('slim keeps the caption when a row is too big to store whole',()=>{
 const fat={caption:'keep me',text:'also me',isCarousel:true,blob:'x'.repeat(200000)};
 const out=slim(fat);
 assert.equal(out.raw_truncated,true);
 assert.equal(out.caption,'keep me');assert.equal(out.isCarousel,true);
 assert.equal(out.blob,undefined);
});
// The auto-sync in /api/data must fire on stale or never-run sources and stay quiet otherwise.
test('Sync staleness only counts enabled Apify sources',()=>{
 const now=Date.parse('2026-09-06T12:00:00Z');
 const fresh={source_type:'apify',enabled:true,last_run_at:'2026-09-06T11:30:00Z'};
 const old={source_type:'apify',enabled:true,last_run_at:'2026-09-06T10:00:00Z'};
 const never={source_type:'apify',enabled:true,last_run_at:null};
 assert.equal(syncIsStale([fresh],now),false);
 assert.equal(syncIsStale([old],now),true);
 assert.equal(syncIsStale([never],now),true);
 // One fresh source is enough; the newest run decides.
 assert.equal(syncIsStale([old,fresh],now),false);
 // yt-dlp cannot sync in the Worker, and a disabled source must not force one.
 assert.equal(syncIsStale([{source_type:'yt-dlp',enabled:true,last_run_at:null}],now),false);
 assert.equal(syncIsStale([{...never,enabled:false}],now),false);
 assert.equal(syncIsStale([],now),false);
 assert.equal(SYNC_MAX_AGE_MINUTES,60);
});
test('minutesSince reports null for a source that has never run',()=>{
 const now=Date.parse('2026-09-06T12:00:00Z');
 assert.equal(minutesSince(null,now),null);
 assert.equal(minutesSince('2026-09-06T11:00:00Z',now),60);
 assert.equal(minutesSince('2026-09-06T11:59:35Z',now),0);
});

// Transcripts. Both fixtures are the real, paid output of the two verified Apify actors,
// so a change in how we read them fails here rather than in production.
test('The TikTok actor WEBVTT parses into timed cues and the first cue is the verbatim hook',()=>{
 const [row]=sample('tt-transcript-test.json');
 const parsed=readTranscript('TikTok',row);
 assert.equal(parsed.source,'apify-tiktok');
 assert.ok(parsed.segments.length>=20);
 assert.deepEqual(parsed.segments[0],{start:0,end:2.14,text:"This is synthetic cue number 1 of the example transcript, written only so the tests have enough words to split into beats."});
 assert.equal(hookFromSegments(parsed.segments),"This is synthetic cue number 1 of the example transcript, written only so the tests have enough words to split into beats.");
 // The full script keeps every cue, in order, without the WEBVTT scaffolding.
 assert.ok(!parsed.text.includes('WEBVTT'));
 assert.ok(!parsed.text.includes('-->'));
 assert.ok(parsed.text.startsWith("This is synthetic cue number 1 of the example transcript, written only so the tests have enough words to split into beats. This is synthetic cue number 2 of the example transcript, written only so the tests have enough words to split into beats."));
 assert.ok(parsed.text.endsWith('This is synthetic cue number 21 of the example transcript, written only so the tests have enough words to split into beats.'));
});
test('The Instagram actor segments parse and keep the actor’s own full script',()=>{
 const [row]=sample('ig-transcript-test.json');
 const parsed=readTranscript('Instagram',row);
 assert.equal(parsed.source,'apify-instagram');
 assert.equal(parsed.segments.length,10);
 assert.equal(parsed.segments[0].start,0);
 assert.equal(parsed.text,row.text);
 // Verbatim: the first cue is the hook, untouched.
 assert.equal(hookFromSegments(parsed.segments),'This is synthetic cue number 1 of the example transcript, written only so the tests have enough words to split into beats.');
 assert.deepEqual(keysOfRow('Instagram',row),['instagram.com/p/DqEx4mPl9Kw','ig:DqEx4mPl9Kw']);
});
test('WEBVTT timestamps, cue settings and non-cue blocks are handled without inventing timings',()=>{
 // An actor row with a script but no timings yields no invented segments.
 assert.deepEqual(readTranscript('Instagram',{text:'An untimed script.'}).segments,[]);
 assert.equal(vttSeconds('00:01:05.500'),65.5);
 assert.equal(vttSeconds('01:05'),65);
 assert.equal(vttSeconds('nonsense'),null);
 const cues=parseWebVtt('WEBVTT\n\nNOTE ignore me\n\n1\n00:00:01.000 --> 00:00:02.000 align:start\nFirst line\n\n00:00:02.000 --> 00:00:03.000\n\n\n00:00:03.000 --> 00:00:04.000\nLast line');
 assert.deepEqual(cues,[{start:1,end:2,text:'First line'},{start:3,end:4,text:'Last line'}]);
 // An empty or malformed transcript yields nothing rather than an empty-looking script.
 assert.deepEqual(parseWebVtt(''),[]);
 assert.equal(readTranscript('TikTok',{transcript:'WEBVTT\n\n'}),null);
 assert.equal(timecode(65.9),'1:05');
});
test('Only competitor outliers with a source URL and no transcript are queued, capped at 25',()=>{
 const competitor=(over,extra={})=>({...base(),own:false,id:'c'+over,account_id:'c-Instagram',url:'https://www.instagram.com/p/C'+over+'/',views:1000*over,views_vs_floor:over,is_outlier:true,...extra});
 const posts=[
  competitor(9),
  competitor(4),
  {...competitor(8),own:true,id:'own'},
  {...competitor(7),is_outlier:false,id:'not-outlier'},
  {...competitor(6),is_outlier:null,id:'unknown'},
  {...competitor(5),url:null,id:'no-url'},
  {...competitor(3),transcript:'already have it',id:'done'},
  {...competitor(2),platform:'YouTube',id:'yt',url:'https://www.youtube.com/shorts/abc'},
  {...competitor(1),example:true,id:'example'}
 ];
 const picked=eligibleForTranscription(posts);
 assert.deepEqual(picked.map(p=>p.id),['c9','c4']);
 // Strongest outlier first, so a cap always spends the budget on the best evidence.
 assert.equal(picked[0].platform,'Instagram');
 assert.equal(TRANSCRIPT_LIMIT,25);
 const many=Array.from({length:40},(_,i)=>competitor(i+1));
 assert.equal(selectForTranscription(many).length,25);
 assert.equal(selectForTranscription(many,5).length,5);
 // A caller cannot raise the cap, only lower it.
 assert.equal(selectForTranscription(many,999).length,25);
});
test('Idea-only creators are transcribed for research even though they are never remade',()=>{
 const idea={...base(),own:false,id:'idea',account_id:'example_creator_four-Instagram',creator:'example_creator_four',url:'https://www.instagram.com/p/CMARC/',views:9000,views_vs_floor:5,is_outlier:true};
 assert.deepEqual(eligibleForTranscription([idea]).map(p=>p.id),['idea']);
 assert.equal(accounts.find(a=>a.id==='example_creator_four-Instagram').ideaOnly,true);
 assert.equal(sourceRole(accounts.find(a=>a.id==='example_creator_four-Instagram')),'idea_only');
});
test('A transcript sets the verbatim spoken hook, and a human review is never overwritten',()=>{
 const t={segments:[{start:0,end:2,text:'Stop scrolling.'},{start:2,end:4,text:'Here is why.'}],text:'Stop scrolling. Here is why.',source:'apify-tiktok'};
 const auto=applyTranscript({...base(),hook:'caption guess',hook_source:'caption',human_reviewed:false},t);
 assert.equal(auto.hook,'Stop scrolling.');
 assert.equal(auto.hook_source,'transcript');
 assert.equal(auto.transcript,'Stop scrolling. Here is why.');
 assert.equal(auto.transcript_source,'apify-tiktok');
 assert.equal(auto.transcript_segments.length,2);
 const reviewed=applyTranscript({...base(),hook:'the editor wrote this',hook_source:'manual',human_reviewed:true},t);
 assert.equal(reviewed.hook,'the editor wrote this');
 assert.equal(reviewed.hook_source,'manual');
 // The script is still stored: a review governs the hook, not the research.
 assert.equal(reviewed.transcript,'Stop scrolling. Here is why.');
});
test('Actor rows match their post by URL, shortcode or video id',()=>{
 assert.deepEqual(keysOfUrl('https://www.instagram.com/reel/ABC123/?igsh=xyz'),['instagram.com/reel/ABC123','ig:ABC123']);
 assert.deepEqual(keysOfUrl('https://www.tiktok.com/@example_creator_three/video/3723178706126240562'),['tiktok.com/@example_creator_three/video/3723178706126240562','tt:3723178706126240562']);
 // A row whose echoed URL was rewritten still matches on the platform id.
 assert.ok(keysOfRow('TikTok',{url:'https://vm.tiktok.com/shortlink',id:'3723178706126240562'}).includes('tt:3723178706126240562'));
 assert.deepEqual(keysOfUrl('not a url'),[]);
});


// config/sources.json may carry two rows for one account while a source migrates between
// collectors, as YouTube did moving from yt-dlp to a saved Apify task. account_id is the primary
// key downstream, so the duplicates must collapse before sync sees them.
test('Duplicate account_id rows in the source config collapse to the enabled one',()=>{
 const ytdlp={account_id:'your_handle-YouTube',platform:'YouTube',type:'yt-dlp',enabled:false,handle:'your_handle',fields:{}};
 const apify={account_id:'your_handle-YouTube',platform:'YouTube',type:'apify',enabled:true,handle:'your_handle',fields:{}};
 const other={account_id:'your_handle-TikTok',platform:'TikTok',type:'apify',enabled:true,handle:'your_handle',fields:{}};
 // The enabled row wins regardless of which order the file lists them in.
 for(const rows of [[ytdlp,apify,other],[apify,ytdlp,other]]){
  const out=dedupeByAccount(rows);
  assert.equal(out.length,2);
  const yt=out.find(s=>s.account_id==='your_handle-YouTube');
  assert.equal(yt.type,'apify');assert.equal(yt.enabled,true);
 }
 // With none enabled the first is kept, so the account never vanishes from the list.
 const none=dedupeByAccount([{...ytdlp},{...apify,enabled:false}]);
 assert.equal(none.length,1);assert.equal(none[0].type,'yt-dlp');
});

// A fallback row is a documented standby, never a collecting source. dedupeByAccount must agree
// with the `!s.fallback` filter in lib/sync.ts, or an account can be elected here and discarded
// there, vanishing from the sync entirely.
test('A fallback row never wins the account, even when it is the only enabled row',()=>{
 const id='your_handle-YouTube';
 const row=(type,enabled,fallback)=>({account_id:id,platform:'YouTube',type,enabled,fallback,handle:'your_handle',fields:{}});
 const pick=rows=>{const out=dedupeByAccount(rows);const m=out.filter(s=>s.account_id===id);return m.length?m[0]:null;};
 const survivesSync=s=>!!s&&!s.fallback;

 // Today's config: the Apify row collects, the yt-dlp row is parked.
 const a=pick([row('apify',true,undefined),row('yt-dlp',false,true)]);
 assert.equal(a.type,'apify');assert.equal(survivesSync(a),true);

 // A clean flip back to yt-dlp: both edits made.
 const b=pick([row('apify',false,undefined),row('yt-dlp',true,false)]);
 assert.equal(b.type,'yt-dlp');assert.equal(survivesSync(b),true);

 // The gap: flip back with `fallback` left true. The standby is the only enabled row, so ranking
 // on enabled alone would elect it and sync would then drop it. The Apify row must win instead.
 const c=pick([row('apify',false,undefined),row('yt-dlp',true,true)]);
 assert.equal(c.type,'apify');assert.equal(survivesSync(c),true);

 // Every row a fallback: the account is absent rather than elected-then-discarded.
 assert.equal(pick([row('apify',true,true),row('yt-dlp',true,true)]),null);

 // Whatever survives dedupe always survives the sync filter, for every combination.
 for(const ae of [true,false])for(const af of [true,false,undefined])
  for(const ye of [true,false])for(const yf of [true,false,undefined]){
   const got=pick([row('apify',ae,af),row('yt-dlp',ye,yf)]);
   if(got!==null)assert.equal(got.fallback??false,false,`elected a fallback row for ${ae}/${af} ${ye}/${yf}`);
  }
});
