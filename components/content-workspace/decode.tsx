'use client';
import {useCallback,useEffect,useMemo,useRef,useState,type CSSProperties} from 'react';
import {api,failureText} from '@/lib/client-api';
import type {ContentPost,ScreenProps} from '@/lib/content-workspace/model';
import {adaptOutside,creatorAdvice,decode,isNew,isoWeek,sinceLastWeek,sureCreative,takeaways,weekDelta,windowNotice,MIN_CREATIVE_CONFIDENCE,MIN_VIDEOS,MIN_LABELLED,SILENT_DAYS,withoutWatchlist,freeSkip,outsideKept,outsideCounts,leftOutLine,type DecodeSource,type FormatRow,type OutsideVideo,type Verdict,type WeeklySnapshot} from '@/lib/content-workspace/decode';
import {inWindow} from '@/lib/content-workspace/metrics';
import {defaultSource} from '@/lib/content-workspace/shortlist';
import {LABEL_VERSION} from '@/lib/jev';
import {creativeLabel} from '@/lib/creative-formats';
import {Card,CardTitle,Dot,Empty,Hook,Notice,number,platformNames,usePaged,useToast} from './ui';
import Link from 'next/link';
import {CreatorLink} from './creator-link';
import {usePostDetail} from './remake';
import {liveProvider,withDetail} from '@/lib/content-workspace/provider';
import {ago as agoAt,compact,dayYear,percent,ratio} from '@/lib/format';
import {DecodeShortlist,ShortlistPointer,SHORTLIST_DAYS,type FinderStatus} from './decode-shortlist';
import {NicheMark,NichePanel,useNicheActions,type NicheSubject,type ReviewItem} from './niche-feedback';
import {bookOf,ownerOf,unsureQueue,type NicheSummary} from '@/lib/niche-feedback';
import {median} from '@/lib/metrics';
import type {DeepView} from '@/lib/jev-deep';
import './decode.css';

const W=640,H=400,L=52,R=16,T=14,B=34;
const lg=(v:number|null|undefined)=>Math.log10(Math.max(1,v??1));
const short=compact,times=ratio;
/** The value at quantile `q` of `a` (a percentile, not a percent), used to start each axis above the stray near-zero videos. */
const quantile=(a:number[],q:number)=>{const s=[...a].sort((x,y)=>x-y);return s[Math.floor((s.length-1)*q)]??0;};
const clamp=(v:number,a:number,b:number)=>Math.min(b,Math.max(a,v));
const verdictText:Record<Verdict,string>={keep:'Keep',watch:'Watch',drop:'Consider dropping',unknown:'Too few labelled'};
type Role='win'|'common'|'rest'|'mine';

type OutsideStatus={radar?:{enabled:boolean;videos:number};youtube:{enabled:boolean;configured:boolean;minViews:number};tiktok:{enabled:boolean;hashtags:string[];resultsPerHashtag:number;everyDays:number;per_run_usd:number;monthly_usd:number;last:{status:string;at:string;stored:number;reason:string|null}|null};labels:{labeled:number;remaining:number;error:string|null}|null;jevConfigured:boolean;
 /** The Instagram keyword sweep and the creators removed from the outside feed. Absent from a server older than this one. */
 finder?:FinderStatus;removed?:{platform:string;creator:string}[];
 /** Your niche verdicts, cut and agreement figures (lib/niche-feedback.ts). Absent from a server older than this one. */
 niche?:NicheSummary};
type Feed={weeks:WeeklySnapshot[];firstSeen:Record<string,string>;outside:OutsideVideo[];outsideStatus:OutsideStatus|null;
 /** Deep labels of recent competitor posts, by post id, so the shortlist reads competitors and outside videos on one scale. */
 postDeep:Record<string,DeepView>};

/** Snapshots, first-seen times and outside videos from /api/decode. Live mode only; fixtures have none. */
function useFeed(live:boolean){
 const [feed,setFeed]=useState<Feed>({weeks:[],firstSeen:{},outside:[],outsideStatus:null,postDeep:{}}),[loaded,setLoaded]=useState(!live),[loadError,setLoadError]=useState<string|null>(null),[saving,setSaving]=useState(false),[saveError,setSaveError]=useState<string|null>(null);
 const toast=useToast();
 // A load failure is the page's to show at the top, where the comparison it breaks is read; a save failure sits by Save.
 const load=useCallback(()=>api<Partial<Feed>>('/api/decode',{},'Loading weekly snapshots and outside videos').then(b=>{setLoadError(null);setFeed({weeks:b.weeks??[],firstSeen:b.firstSeen??{},outside:b.outside??[],outsideStatus:b.outsideStatus??null,postDeep:b.postDeep??{}});}).catch(e=>setLoadError(failureText(e,'Weekly snapshots and outside videos could not be loaded.'))).finally(()=>setLoaded(true)),[]);
 useEffect(()=>{if(live)void load();},[live,load]);
 async function save(){setSaving(true);setSaveError(null);try{const b=await api<{saved?:boolean;week?:string;reason?:string}>('/api/decode',{method:'POST'},'Saving this week’s snapshots');toast(b.saved?`Saved the ${b.week} snapshots.${b.reason?' '+b.reason:''}`:b.reason??`${b.week} was already saved; it is kept as it was.`);await load();}catch(e){setSaveError(failureText(e,'The snapshots were not saved.'));}finally{setSaving(false);}}
 return {...feed,loaded,loadError,retry:()=>void load(),saving,saveError,clearSaveError:()=>setSaveError(null),save};
}
const sourceNames:Record<DecodeSource,string>={outside:'Outside',competitors:'Your watchlist',all:'Both'};
const ago=(at:string,now:string)=>agoAt(at,now);

export function Decode({data,posts:inWindowPosts,days,platform,onOpen}:ScreenProps){
 const live=data.mode==='live';
 // Creators dropped from the roster keep their stored posts, but Decode no longer ranks, lists or counts them.
 const droppedSet=useMemo(()=>new Set(data.dropped??[]),[data.dropped]);
 const watchPosts=useMemo(()=>data.posts.filter(p=>p.own||!droppedSet.has(p.creator)),[data.posts,droppedSet]);
 const windowed=useMemo(()=>inWindowPosts.filter(p=>p.own||!droppedSet.has(p.creator)),[inWindowPosts,droppedSet]);
 const {weeks,firstSeen,outside:fed,outsideStatus,postDeep,loaded,loadError,retry,saving,saveError,clearSaveError,save}=useFeed(live);
 // Your niche verdicts. A write reloads this feed, because the server applies them to every screen (lib/niche-feedback.ts).
 const niche=outsideStatus?.niche??null,book=useMemo(()=>bookOf(niche?.verdicts??[]),[niche]),actions=useNicheActions(retry);
 // A video from a creator that has watchlist posts is the watchlist's, whatever the stored dedupe said when it was collected.
 const outside=useMemo(()=>withoutWatchlist(fed,data.posts),[fed,data.posts]);
 // The Outside picture, ranking and counts are built from kept videos only. What the free checks or Jev's screen leave out is counted, not drawn.
 const keptOutside=useMemo(()=>outside.filter(outsideKept),[outside]);
 const [chosen,setSource]=useState<DecodeSource|null>(null),[onlyNew,setOnlyNew]=useState(false);
 // Decode is about creators the owner does not already watch, so a live page opens on Outside. Any press of the toggle is your choice and is kept.
 const outsideRecent=useMemo(()=>outside.filter(v=>freeSkip(v)===null).map(adaptOutside).filter(p=>(platform==='All platforms'||p.platform===platform)&&inWindow(p,SHORTLIST_DAYS,data.now)),[outside,platform,data.now]);
 const source=chosen??defaultSource(live);
 // Outside videos are windowed here with the page's own studio time-day test, since the workspace only windows its posts.
 const outsidePosts=useMemo(()=>keptOutside.map(adaptOutside).filter(p=>(platform==='All platforms'||p.platform===platform)&&inWindow(p,days,data.now)),[keptOutside,platform,days,data.now]);
 const outsideLeft=useMemo(()=>outsideCounts(outside.filter(v=>(platform==='All platforms'||v.platform===platform)&&inWindow(adaptOutside(v),days,data.now))),[outside,platform,days,data.now]);
 const competitorPosts=useMemo(()=>windowed.map(p=>{const seen=p.firstSeenAt===undefined&&firstSeen[p.id]?firstSeen[p.id]:undefined,deep=p.own?undefined:postDeep[p.id],owner=p.own?null:ownerOf(book,p);return seen||deep||owner?{...p,...(seen?{firstSeenAt:seen}:{}),...(deep?{deep}:{}),...(owner?{nicheOwner:owner}:{})}:p;}),[windowed,firstSeen,postDeep,book]);
 const sourced=useMemo(()=>{const own=competitorPosts.filter(p=>p.own),comp=competitorPosts.filter(p=>!p.own);return [...own,...(source==='outside'?[]:comp),...(source==='competitors'?[]:outsidePosts)];},[competitorPosts,outsidePosts,source]);
 const fresh=useMemo(()=>sourced.filter(p=>!p.own&&isNew(p.firstSeenAt,data.now)),[sourced,data.now]);
 const posts=useMemo(()=>onlyNew?[...sourced.filter(p=>p.own),...fresh]:sourced,[sourced,fresh,onlyNew]);
 const theirs=useMemo(()=>posts.filter(p=>!p.own&&!p.sponsored&&p.views!==null),[posts]);
 const mine=useMemo(()=>posts.filter(p=>p.own&&!p.sponsored&&p.views!==null),[posts]);
 const result=useMemo(()=>decode(posts),[posts]);
 // Scrape advice reads every video collected, not just this window: a creator's niche share needs history.
 const advice=useMemo(()=>creatorAdvice(watchPosts,data.now),[watchPosts,data.now]);
 // The platforms each watchlist creator posts on: a creator verdict covers all of them.
 const platformsOf=useMemo(()=>{const by=new Map<string,string[]>();for(const p of watchPosts)if(!p.own&&!(by.get(p.creator)??[]).includes(p.platform))by.set(p.creator,[...(by.get(p.creator)??[]),p.platform]);return (creator:string)=>by.get(creator)??['Instagram'];},[watchPosts]);
 const thisWeek=isoWeek(new Date(data.now));
 // Only a snapshot built the same way as this view is compared; anything else shows its reason instead of a change.
 // Snapshots hold watchlist competitors only, so an outside or "new" view never borrows one.
 const scoped=source!=='competitors'?'Weekly snapshots cover watchlist competitors only, so no change is shown here.':onlyNew?'The new-since-yesterday view is not compared with a weekly snapshot.':null;
 const since=sinceLastWeek(weeks,thisWeek,{days,platform,labelVersion:LABEL_VERSION,videos:result.videos,labelled:result.labelled});
 const previous=scoped?null:since.previous,noCompare=scoped??since.reason;
 const delta=useMemo(()=>weekDelta(result,previous),[result,previous]);
 const pool=posts.filter(p=>!p.own);
 // Every collected video of this source and platform, not only the window: how far the labels reach, and what 30 days would rank.
 const collected=useMemo(()=>{const onPlatform=(p:ContentPost)=>platform==='All platforms'||p.platform===platform;
  return [...(source==='outside'?[]:watchPosts.filter(p=>!p.own&&onPlatform(p))),...(source==='competitors'?[]:keptOutside.map(adaptOutside).filter(onPlatform))];},[watchPosts,keptOutside,source,platform]);
 const newestLabelled=collected.filter(p=>p.labelled).map(p=>p.publishedAt).sort().at(-1)??null;
 const longerSure=collected.filter(p=>!p.sponsored&&p.views!==null&&sureCreative(p)&&inWindow(p,30,data.now)).length;
 const notice=windowNotice({days,now:data.now,source,result,onlyNew,newestLabelled,longerSure,
  inWindow:pool.filter(p=>!p.sponsored).length,outsideLeft:source==='outside'?outsideLeft.unsure+outsideLeft.dropped+outsideLeft.unchecked+outsideLeft.language+outsideLeft.short+outsideLeft.music:undefined,keptLonger:source==='outside'?keptOutside.filter(v=>(platform==='All platforms'||v.platform===platform)&&inWindow(adaptOutside(v),30,data.now)).length:undefined,unmeasured:pool.filter(p=>!p.sponsored&&p.views===null).length,
  newest:(source==='outside'?keptOutside.map(v=>v.published_at):watchPosts.filter(p=>!p.own).map(p=>p.publishedAt)).sort().at(-1)??null,
  jev:source==='outside'?(outsideStatus?{configured:outsideStatus.jevConfigured,lastError:outsideStatus.labels?.error??null,backlog:outsideStatus.labels?.remaining??null}:null)
   :data.jev?{configured:data.jev.configured,lastError:data.jev.lastStatus==='failed'?data.jev.lastError:null,lastRunAt:data.jev.lastRunAt,backlog:data.jev.backlog}:null});
 // Every video Jev has answered the niche question about, as a subject for your buttons. A creator's own number is the median of those answers.
 const nicheItems=useMemo(()=>[...outside.filter(v=>freeSkip(v)===null).map(adaptOutside),...competitorPosts.filter(p=>!p.own&&!p.sponsored)],[outside,competitorPosts]);
 const creatorProb=useMemo(()=>{const by=new Map<string,number[]>();for(const p of nicheItems)if(p.deep)by.set(p.platform+'|'+p.creator.toLowerCase(),[...(by.get(p.platform+'|'+p.creator.toLowerCase())??[]),p.deep.ai_tech]);return (platform:string,creator:string)=>median(by.get(platform+'|'+creator.toLowerCase())??[]);},[nicheItems]);
 const subjectOf=useCallback((p:ContentPost):NicheSubject=>({platform:p.platform,creator:p.creator,videoId:p.outside?p.id.slice('outside:'.length):p.id,caption:p.caption??p.hook,videoProb:p.deep?.ai_tech??null,creatorProb:creatorProb(p.platform,p.creator)}),[creatorProb]);
 const reviewItems=useMemo<ReviewItem[]>(()=>niche?unsureQueue(nicheItems.map(p=>({id:p.outside?p.id.slice('outside:'.length):p.id,platform:p.platform,creator:p.creator,caption:p.caption??p.hook,aiTech:p.deep?.ai_tech??null,subject:subjectOf(p),where:p.outside?'outside your watchlist':'on your watchlist'})),book,niche.cut):[],[nicheItems,niche,book,subjectOf]);
 // Left out by the niche question alone: every other check passed, so Jev's "no" is the only thing between the video and the shortlist.
 const passedItems=useMemo<ReviewItem[]>(()=>nicheItems.filter(p=>p.deep?.screen.verdict==='dropped'&&p.deep.screen.reasons.length===1&&p.deep.screen.reasons[0]==='not about AI or tech'&&!p.nicheOwner).sort((a,b)=>(b.deep!.ai_tech)-(a.deep!.ai_tech)).map(p=>({id:p.outside?p.id.slice('outside:'.length):p.id,platform:p.platform,creator:p.creator,caption:p.caption??p.hook,aiTech:p.deep?.ai_tech??null,subject:subjectOf(p),where:p.outside?'outside your watchlist':'on your watchlist'})),[nicheItems,subjectOf]);
 const nichePanel=live&&<NichePanel niche={niche} items={reviewItems} passed={passedItems} book={book} actions={actions} live={live}/>;
 const nicheTools={book,actions,subjectOf};
 const [active,setActive]=useState<string|null>(null),[showMine,setShowMine]=useState(false),[failed,setFailed]=useState<Set<string>>(new Set()),[cursor,setCursor]=useState<string|null>(null);
 const [picked,setSelected]=useState<ContentPost|null>(null),[phase,setPhase]=useState<'rest'|'grid'|'fly'>('rest'),[hover,setHover]=useState<ContentPost|null>(null);
 const role=(p:ContentPost):Role=>p.own?'mine':sureCreative(p)===result.winner?.key?'win':sureCreative(p)===result.common?.key?'common':'rest';
 // A pick from another window or source is not shown; the panel falls back to the winner's biggest video,
 // so the first frame of every window already shows its finding.
 const selected=picked&&posts.some(p=>p.id===picked.id)?picked:theirs.filter(p=>!!result.winner&&sureCreative(p)===result.winner.key).sort((a,b)=>(b.views??0)-(a.views??0))[0]??null;

 // One log scale per axis, starting at the 1st percentile so a few near-zero videos cannot squash the rest.
 // The scale fits what is drawn, so hidden own videos cannot stretch it.
 // A video with no like count has no height, so it is left off the picture and counted below it, never drawn at the floor
 // where it would read as a video nobody liked.
 const drawn=[...theirs,...(showMine?mine:[])],all=drawn.filter(p=>p.likes!==null),unplotted=drawn.length-all.length;
 const xs=all.map(p=>lg(p.views)),ys=all.map(p=>lg(p.likes));
 const x0=Math.floor(quantile(xs,.01)),x1=Math.max(x0+1,Math.ceil(Math.max(0,...xs))),y0=Math.floor(quantile(ys,.01)),y1=Math.max(y0+1,Math.ceil(Math.max(0,...ys)));
 const X=(v:number|null)=>L+(clamp(lg(v),x0,x1)-x0)/(x1-x0)*(W-L-R),Y=(v:number|null)=>H-B-(clamp(lg(v),y0,y1)-y0)/(y1-y0)*(H-T-B);
 const order={rest:0,common:1,win:2,mine:3};
 const marks=[...all].sort((a,b)=>order[role(a)]-order[role(b)]);
 const byViews=[...marks].sort((a,b)=>(a.views??0)-(b.views??0)),cols=Math.ceil(Math.sqrt(marks.length*.55));
 // The chart is one tab stop (a roving tabindex): arrows walk the videos from fewest to most views, Home and End jump to
 // the ends, Enter or Space picks one for the panel, as a click does.
 const walk=byViews.map(p=>p.id),focusAt=Math.max(0,walk.indexOf(cursor??selected?.id??'')),markRefs=useRef(new Map<string,SVGGElement>());
 function markKey(e:React.KeyboardEvent,p:ContentPost){
  const i=walk.indexOf(p.id),next=e.key==='ArrowRight'||e.key==='ArrowUp'?Math.min(walk.length-1,i+1):e.key==='ArrowLeft'||e.key==='ArrowDown'?Math.max(0,i-1):e.key==='Home'?0:e.key==='End'?walk.length-1:null;
  if(next!==null){e.preventDefault();setCursor(walk[next]);markRefs.current.get(walk[next])?.focus();return;}
  if(e.key==='Enter'||e.key===' '){e.preventDefault();setSelected(p);}
 }
 const gridPos=new Map(byViews.map((p,i)=>[p.id,[6+(i%cols)*5.2,T+Math.floor(i/cols)*5.2,i] as const]));
 const reduce=typeof window!=='undefined'&&window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
 function replay(){if(reduce)return;setPhase('grid');requestAnimationFrame(()=>requestAnimationFrame(()=>setPhase('fly')));}

 function focus(key:string|null){setActive(key);if(key){const top=theirs.filter(p=>sureCreative(p)===key).sort((a,b)=>(b.views??0)-(a.views??0))[0];if(top)setSelected(top);}}

 const w=result.winner,c=result.common,M=result.watchlistMedian;
 const moves=takeaways(result,delta),rival=source==='outside'?'outside creators':'competitors';
 const drops=advice.filter(a=>a.verdict==='drop');
 // Both tables grow with the watchlist and the label set, so each shows a page at a time.
 // A row with only your videos has nothing to rank by median views, so the table lists competitor formats only.
 const formatPage=usePaged(result.rows.filter(r=>r.videos>0),15,source+days),advicePage=usePaged(advice,15,source+days);
 const competitorCount=competitorPosts.filter(p=>!p.own).length;
 const medianName=source==='competitors'?'watchlist usual':source==='outside'?'outside usual':'combined usual';
 const outsideNote=source!=='competitors'&&outsideStatus&&<p className="dc-note">Outside videos: {outsideStatus.radar?.enabled?`${outsideStatus.radar.videos} Reels and Shorts the Format radar already found (free); `:''}{outsideStatus.youtube.configured?`YouTube Shorts with ${short(outsideStatus.youtube.minViews)}+ views from the Hot now search`:'YouTube search is off until a YouTube key is connected (Settings & sources has the details)'}; {outsideStatus.tiktok.enabled?`TikTok ${outsideStatus.tiktok.hashtags.map(t=>'#'+t).join(', ')} (${outsideStatus.tiktok.resultsPerHashtag} each, every ${outsideStatus.tiktok.everyDays} days, about $${outsideStatus.tiktok.monthly_usd.toFixed(2)} a month)${outsideStatus.tiktok.last?`, last run ${outsideStatus.tiktok.last.status} ${ago(outsideStatus.tiktok.last.at,data.now)}`:', not run yet'}`:'TikTok hashtag search is off'}. They have no creator history, so they never show a multiple of their usual.</p>;
 const controls=<div className="dc-filters">
  <div className="cw-segments" role="group" aria-label="Video source">{(['outside','competitors','all'] as DecodeSource[]).map(k=><button key={k} aria-pressed={source===k} onClick={()=>setSource(k)}>{sourceNames[k]}{k!=='competitors'&&<small>{k==='all'?competitorCount+outsidePosts.length:outsidePosts.length}</small>}</button>)}</div>
  <button className="cw-button cw-small dc-new-toggle" aria-pressed={onlyNew} onClick={()=>setOnlyNew(!onlyNew)} title="Videos first collected in the last 24 hours, whenever they were posted">Collected since yesterday <span className="dc-new">{fresh.length}</span></button>
 </div>;
 // One plain sentence on how this page differs from What wins, which can name a different winner from the same videos.
 const lede=<p className="cw-page-lede">Decode ranks specific creative formulas, such as “Save these N sites”, by raw views against {source==='outside'?'the other videos from creators outside your watchlist':source==='all'?'every video shown, watchlist and outside':'the whole watchlist'}; <Link className="cw-link" href={data.mode==='fixture'?'/wins?fixture=handoff':'/wins'}>What wins</Link> ranks broad formats and topics by how far each post beat its own creator’s usual.</p>;
 const leftOut=live&&source!=='competitors'&&<p className="dc-note dc-leftout">{leftOutLine(outsideLeft,days===1?'today':`in the last ${days} days`)}</p>;
 const loadFailed=loadError&&<Notice onRetry={retry}>{loadError}</Notice>;
 const banner=<>{notice&&<div className={'dc-notice dc-notice-'+notice.tone} role="status"><b>{notice.title}</b>{notice.lines.map(l=><span key={l}>{l}</span>)}</div>}</>;
 // The shortlist is not cut to the 7 or 30 day window above: the finder keeps reels up to SHORTLIST_DAYS old and the ranking already
 // lets recency count, so at the default 7 days most of what Jev kept (9 of 10 ) would be filtered out before it was ranked.
 const shortlistPosts=useMemo(()=>{const all=[...(source==='all'?competitorPosts.filter(p=>!p.own):[]),...outsideRecent];return onlyNew?all.filter(p=>isNew(p.firstSeenAt,data.now)):all;},[source,competitorPosts,outsideRecent,onlyNew,data.now]);
 // The shortlist sits on the Outside and All views: it is where outside videos are read one by one, and where a sweep is bought.
 const shortlistCard=live&&source!=='competitors'&&<DecodeShortlist posts={shortlistPosts} now={data.now} live={live} finder={outsideStatus?.finder??null} removed={outsideStatus?.removed??[]} deepPending={outsideStatus?.labels?.remaining??null} jevConfigured={outsideStatus?.jevConfigured??true}
  lookup={liveProvider.lookup?url=>liveProvider.lookup!(url):undefined} niche={niche?nicheTools:undefined} onPick={p=>{setCursor(p.id);setSelected(p);}} onOpen={onOpen} onChanged={retry}/>;
 // Decode opens on Competitors, where the shortlist is not drawn. Say so, and say why nothing ranks when that is the case.
 const outsideScreens=outsideRecent.map(p=>p.deep?.screen.verdict);
 const pointer=live&&source==='competitors'&&<ShortlistPointer kept={outsideScreens.filter(v=>v==='kept').length} unsure={outsideScreens.filter(v=>v==='unsure').length} total={outsideRecent.length} onOpen={()=>setSource('outside')}
  why={result.winner?null:!theirs.length?`No competitor video with a view count ${days===1?'today':`in the last ${days} days`}.`:`Only ${result.labelled-result.uncertain} of ${result.videos} competitor videos are confidently labelled, and a format needs ${MIN_VIDEOS} before it is ranked.`}/>;
 if(!theirs.length)return <div className="dc-page">{lede}{controls}{pointer}{loadFailed}{nichePanel}{shortlistCard}{leftOut}{notice?banner:loadError?null:!shortlistCard?<Empty/>:null}{outsideNote}</div>;

 return <div className="dc-page">
  {lede}
  {controls}
  {pointer}
  {loadFailed}
  {nichePanel}
  {shortlistCard}
  {leftOut}
  {banner}
  {outsideNote}
  <div className="dc-blocks">
   <div><span className="cw-eyebrow">VIDEOS DECODED</span><b>{number(result.videos)}</b><small>{result.labelled} labelled by Jev{result.uncertain?` · ${result.uncertain} uncertain (under ${Math.round(MIN_CREATIVE_CONFIDENCE*100)}%), not ranked`:''} · {days===1?'today':`last ${days} days`}{onlyNew?' · new since yesterday':''}</small></div>
   <div><span className="cw-eyebrow">CREATORS</span><b>{result.creators}</b><small>{source==='competitors'?'on your watchlist':source==='outside'?'outside your watchlist':'watchlist and outside'}</small></div>
   <div><span className="cw-eyebrow">{medianName.toUpperCase()}</span><b>{short(M)}</b><small>views per video</small></div>
   <div className="dc-dark"><span className="cw-eyebrow">WINNING FORMAT</span><b>{times(w?.ratio)}</b><small>{w?.label??'Not enough videos yet'}</small></div>
   <div className="dc-lime"><span className="cw-eyebrow">SINCE LAST WEEK</span><b>{w&&delta.get(w.key)!=null?(delta.get(w.key)!>=0?'+':'')+times(delta.get(w.key)):'—'}</b><small>{!loaded?'loading weekly snapshots…':loadError?'weekly snapshots could not be loaded':previous?'vs '+previous.week:noCompare??'first snapshot saves Monday'}</small></div>
  </div>
  {w&&<p className="dc-thesis">{w.label} gets <b>{times(w.ratio)}</b> the {medianName}{w.creators.length===1?` (careful: all ${w.videos} from ${w.creators[0]})`:''}. The format they post most, {c?.label}, gets {times(c?.ratio)}.</p>}

  <div className="dc-board">
   <Card className="dc-figure">
    <div className="dc-head"><CardTitle eyebrow="THE PICTURE" title="Views across, likes up"/><div className="dc-tools"><button className="cw-button cw-small" aria-pressed={showMine} onClick={()=>setShowMine(!showMine)}>{showMine?'Hide my videos':'Show my videos'}</button><button className="cw-button cw-small cw-primary" onClick={replay} title="Replays the chart over the labels already stored. It does not ask Jev anything.">▶ Decode</button></div></div>
    <p className="dc-note">▶ Decode replays this chart from labels Jev already stored, and tapping a format or a dot picks a stored example. Nothing here calls Jev; new videos are labelled by the hourly job.</p>
    <div className="dc-chips" role="group" aria-label="Formats">{result.rows.filter(r=>r.videos).map(r=><button key={r.key} className="dc-chip" aria-pressed={active===r.key} onClick={()=>focus(active===r.key?null:r.key)} style={{'--c':r.key===w?.key?'var(--dc-lime-dot)':r.key===c?.key?'var(--dc-violet)':'var(--dc-grey)'} as CSSProperties}><i/>{r.label}<small>{r.videos}</small></button>)}</div>
    <div className="dc-chart">
     <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${theirs.length} competitor videos, views by likes, log scale`}>
      {Array.from({length:x1-x0+1},(_,i)=>x0+i).map(e=><g key={'x'+e}><line x1={X(10**e)} y1={T} x2={X(10**e)} y2={H-B} className="dc-grid"/><text x={X(10**e)} y={H-B+18} textAnchor="middle" className="dc-tick">{short(10**e)}</text></g>)}
      {Array.from({length:y1-y0+1},(_,i)=>y0+i).map(e=><g key={'y'+e}><line x1={L} y1={Y(10**e)} x2={W-R} y2={Y(10**e)} className="dc-grid"/><text x={L-8} y={Y(10**e)+3.5} textAnchor="end" className="dc-tick">{short(10**e)}</text></g>)}
      <text x={W-R} y={H-4} textAnchor="end" className="dc-tick">views →</text><text x={L+4} y={T+10} className="dc-tick">likes ↑</text>
      {M!==null&&<><line x1={X(M)} y1={T} x2={X(M)} y2={H-B} className="dc-median"/><text x={X(M)>W-160?X(M)-5:X(M)+5} y={T+10} textAnchor={X(M)>W-160?'end':'start'} className="dc-tick dc-median-text">{medianName} {short(M)}</text></>}
      {marks.map(p=>{const r=role(p),[gx,gy,i]=gridPos.get(p.id)??[0,0,0],tx=X(p.views),ty=Y(p.likes);
       const style:CSSProperties=phase==='grid'?{transform:`translate(${gx}px,${gy}px)`,transition:'none'}:phase==='fly'?{transform:`translate(${tx}px,${ty}px)`,transition:`transform .9s cubic-bezier(.2,.8,.2,1) ${i*2.2}ms`}:{transform:`translate(${tx}px,${ty}px)`};
       const thumb=p.thumbnail&&!failed.has(p.id)&&r!=='mine';
       return <g key={p.id} className={'dc-mark dc-'+r+(active&&sureCreative(p)!==active?' dc-dim':'')+(selected?.id===p.id?' dc-sel':'')} style={style} onClick={()=>{setCursor(p.id);setSelected(p);}} onMouseEnter={()=>setHover(p)} onMouseLeave={()=>setHover(null)} ref={el=>{if(el)markRefs.current.set(p.id,el);else markRefs.current.delete(p.id);}} role="button" tabIndex={walk[focusAt]===p.id?0:-1} aria-pressed={selected?.id===p.id} aria-label={`${p.own?'Your video':p.creator}: ${short(p.views)} views, ${short(p.likes)} likes, ${p.creative?creativeLabel(p.creative):'not labelled by Jev yet'}`} onKeyDown={e=>markKey(e,p)} onFocus={()=>setHover(p)} onBlur={()=>setHover(null)}>
        {thumb?<><image href={p.thumbnail!} x={-7} y={-9} width={14} height={18} preserveAspectRatio="xMidYMid slice" onError={()=>setFailed(s=>new Set(s).add(p.id))}/><rect className="dc-ring" x={-7} y={-9} width={14} height={18} rx={2}/></>:<circle className="dc-ring" r={r==='rest'?3.6:4.4}/>}
       </g>;})}
     </svg>
     {hover&&<div className="dc-tip" role="status">{hover.creator} · {short(hover.views)} views{hover.outside?' · outside':''}{isNew(hover.firstSeenAt,data.now)?' · new':''}<br/>{hover.creative?creativeLabel(hover.creative):'Not labelled by Jev yet'}{hover.creative&&!sureCreative(hover)?' (uncertain)':''}</div>}
    </div>
    <div className="dc-legend">{w&&<span className="dc-key" style={{'--c':'var(--dc-lime-dot)'} as CSSProperties}>{w.label} ({w.videos} videos, {short(w.median)} median)</span>}{c&&<span className="dc-key" style={{'--c':'var(--dc-violet)'} as CSSProperties}>{c.label} ({c.videos} videos, {short(c.median)} median)</span>}<span className="dc-key" style={{'--c':'var(--dc-grey)'} as CSSProperties}>everything else</span>{showMine&&<span className="dc-key dc-key-mine">your videos</span>}{unplotted>0&&<span className="dc-unplotted">{unplotted} not plotted: likes unknown</span>}</div>
   </Card>
   <Card className="dc-panel">{selected?<Panel post={selected} now={data.now} onOpen={onOpen} fixture={data.mode==='fixture'}/>:<Empty>Tap a video on the chart.</Empty>}</Card>
  </div>

  <Card className="dc-section">
   <div className="dc-head"><CardTitle eyebrow="THE PROOF" title="Every format, ranked by usual views"/>{live&&<div className="dc-tools"><button className="cw-button cw-small" onClick={()=>void save()} disabled={saving}>{saving?'Saving…':'Save this week’s snapshots'}</button></div>}</div>
   {saveError&&<Notice onDismiss={clearSaveError}>{saveError}</Notice>}
   <p className="dc-note">The usual is a median, not an average, so one viral video cannot carry a format. A format needs {5} videos before it is ranked. “Vs their usual” compares each video with that creator’s usual. A snapshot saves itself every Monday; “since last week” compares with the latest one only when it covered the same window (7 or 30 days), all platforms, watchlist competitors and label rules. Videos Jev was under {Math.round(MIN_CREATIVE_CONFIDENCE*100)}% sure of are left out. </p>
   {formatPage.shown.length?<><p className="dc-scroll-hint">Swipe the table sideways for more columns.</p><div className="dc-table"><table><thead><tr><th>Format</th><th className="r">Videos</th><th className="r">Creators</th><th className="r dc-med">Usual views</th><th className="r">vs {medianName}</th><th className="r">Since last week</th><th className="r">Vs their usual</th><th className="r">Your videos</th></tr></thead>
    <tbody>{formatPage.shown.map(r=><FormatLine key={r.key} row={r} winner={w?.key} delta={delta.get(r.key)??null} onPick={()=>focus(r.key)}/>)}</tbody></table></div>{formatPage.more}</>
    :<Empty>No {source==='outside'?'outside':'competitor'} video in this window has a confident format label yet, so there is nothing to rank.</Empty>}
  </Card>

  {source!=='outside'&&<Card className="dc-section">
   <CardTitle eyebrow="YOUR WATCHLIST · RECOMPUTED ON EVERY LOAD FROM JEV'S CURRENT LABELS" title="How much of each creator is in your niche"/>
   <p className="dc-note">Jev scores every video for security, AI or building with AI, and this table is recomputed from those current labels each time the page loads, worst fit first. The “labelled” count under each share is how many videos it rests on; under {MIN_LABELLED} it is not judged. Apify charges per video collected, so a creator who is mostly off-topic, or silent for {SILENT_DAYS} days or more, is research you pay for and rarely use. This only advises; a creator is dropped by setting their sources to disabled in config/sources.json.</p>
   <p className="dc-scroll-hint">Swipe the table sideways for more columns.</p>
   <div className="dc-table"><table><thead><tr><th>Creator</th><th className="r">Videos</th><th className="r dc-med">In your niche</th><th className="r">Last posted</th><th className="r">Usual views</th><th className="r">Share of your scraping</th><th>Advice</th><th>Your call</th></tr></thead>
    <tbody>{advicePage.shown.map(a=><tr key={a.creator} className={'dc-v-'+a.verdict}><td><CreatorLink creator={a.creator} fixture={data.mode==='fixture'}/></td><td className="r">{a.videos}</td><td className="r dc-med">{percent(a.share)}<small>{a.inNiche} of {a.labelled} labelled</small></td><td className="r">{a.last?ago(a.last,data.now):<small>unknown</small>}{a.last&&<small>{dayYear(a.last)}</small>}</td><td className="r">{short(a.median)}</td><td className="r">{percent(a.scrapeShare)}</td><td><span className={'dc-pill dc-pill-'+a.verdict}>{verdictText[a.verdict]}</span>{a.silentDays!==null&&a.silentDays>=SILENT_DAYS&&<span className="dc-pill dc-pill-watch">Silent {a.silentDays} days</span>}</td><td>{niche&&live?<NicheMark creatorOnly book={book} actions={actions} subject={{platform:platformsOf(a.creator)[0],platforms:platformsOf(a.creator),creator:a.creator,creatorProb:creatorProb(platformsOf(a.creator)[0],a.creator)}}/>:<small>unavailable</small>}</td></tr>)}</tbody></table></div>{advicePage.more}
  </Card>}

  <div className="dc-moves">
   {moves.more&&<div className="dc-dark"><span className="cw-eyebrow">DO MORE</span><b>{moves.more.label}</b><span>{moves.more.videos} {source==='outside'?'outside':'competitor'} videos from {moves.more.creators.length} creators, {times(moves.more.ratio)} the {medianName}. You made {moves.more.mine} in this window.</span></div>}
   <div className="dc-stop"><span className="cw-eyebrow">STOP DOING</span>{moves.stop?<><b>{moves.stop.label}</b><span>You made {moves.stop.mine}, and it loses on both sides: your usual there is {short(moves.stop.mineMedian)} views against your usual {short(result.ownMedian)}, and {rival} get {times(moves.stop.ratio)} the {medianName} with it.</span></>:<><b>Nothing to cut right now</b><span>No format you make 3 or more of is under both your own usual and the {medianName}.</span></>}</div>
   <div className="dc-moveon"><span className="cw-eyebrow">MOVE ON FROM</span>{moves.moveOn?<><b>{moves.moveOn.row.label}</b><span>{moves.moveOn.reason==='fading'?<>It is cooling for {rival}: down {Math.abs(moves.moveOn.drop??0).toFixed(1)}× against the {medianName} since last week. Finish what is on your film list, then shift{moves.more?<> toward {moves.more.label}</>:null}.</>:<>Your {moves.moveOn.row.mine} videos here do {times(moves.moveOn.row.mineLift)} your own usual, and {rival} only get {times(moves.moveOn.row.ratio)} the {medianName} with it. Put that slot{moves.more?<> into {moves.more.label}</>:<> into a format that is winning</>} instead.</>}</span></>:<><b>Nothing to retire yet</b><span>No format you make 3 or more of is both under 0.8× your usual and losing for {rival}. Once two weekly snapshots exist, this also flags formats cooling for {rival}.</span></>}</div>
   {moves.best&&<div><span className="cw-eyebrow">KEEP DOING</span><b>{moves.best.label}</b><span>Your best: usually {short(moves.best.mineMedian)} views across {moves.best.mine} videos, your highest format with 3 or more.</span></div>}
   {moves.most&&moves.most.key!==moves.stop?.key&&moves.most.key!==moves.best?.key&&moves.most.key!==moves.moveOn?.row.key&&<div><span className="cw-eyebrow">YOUR MOST-MADE</span><b>{moves.most.label}</b><span>You posted {moves.most.mine}. For {rival} it runs at {times(moves.most.ratio)} the {medianName}{(moves.most.ratio??0)>=1.3&&(moves.most.mineLift??1)<1?<>, but yours do {times(moves.most.mineLift)} your usual. The format works; compare your hooks with theirs before making more.</>:'.'}</span></div>}
   {source!=='outside'&&drops.length>0&&<div><span className="cw-eyebrow">SCRAPING TO REVIEW</span><b>{drops.map(d=>d.creator).join(', ')}</b><span>Under {30}% of their videos are in your niche, together {Math.round(drops.reduce((s,d)=>s+d.scrapeShare,0)*100)}% of your competitor scraping.</span></div>}
  </div>
 </div>;
}

function FormatLine({row:r,winner,delta,onPick}:{row:FormatRow;winner?:string;delta:number|null;onPick:()=>void}){
 const cls=!r.call?'dc-thin':r.key===winner||(r.ratio??0)>=1.5&&r.key!=='none'?'dc-win':'';
 // The row stays clickable for a pointer; the format name is the keyboard's way in, a real button in the first cell.
 return <tr className={cls} onClick={onPick}><td><button type="button" className="dc-row-pick" onClick={e=>{e.stopPropagation();onPick();}} aria-label={`Show ${r.label} on the chart`}>{r.label}</button>{!r.call?<small>too few videos to call</small>:r.creators.length===1?<small>all from {r.creators[0]}</small>:null}</td><td className="r">{r.videos}</td><td className="r">{r.creators.length}</td><td className="r dc-med">{short(r.median)}</td><td className="r"><span className={(r.ratio??0)>=1?'dc-up':'dc-down'}>{times(r.ratio)}</span></td><td className="r">{delta===null?'—':<span className={delta>=0?'dc-up':'dc-down'}>{(delta>=0?'+':'−')+Math.abs(delta).toFixed(1)}×</span>}</td><td className="r">{times(r.lift)}</td><td className="r">{r.mine?<>{r.mine}<small>{short(r.mineMedian)} usual</small></>:<small>none</small>}</td></tr>;
}

function Panel({post,now,onOpen,fixture}:{post:ContentPost;now:string;onOpen:ScreenProps['onOpen'];fixture:boolean}){
 // The listed row carries no script; the panel reads this one post's (lib/posts-read.ts) and shows the caption meanwhile.
 const detail=usePostDetail(post,fixture?'fixture':'live'),p=detail.post?withDetail(post,detail.post):post;
 const conf=p.creativeConfidence??0,script=p.transcript.map(b=>b.text).join(' ').slice(0,700);
 return <div className="dc-panel-body">
  <span className="cw-eyebrow">{p.own?'YOUR VIDEO':p.outside?'OUTSIDE VIDEO · '+p.outside.foundBy.toUpperCase():'THE VIDEO'}{isNew(p.firstSeenAt,now)&&<span className="dc-new"> NEW · first seen {ago(p.firstSeenAt!,now)}</span>}</span>
  <div className="dc-who">{p.thumbnail?<img src={p.thumbnail} alt="" loading="lazy" onError={e=>{(e.target as HTMLImageElement).style.visibility='hidden';}}/>:<span className="dc-ph" aria-hidden="true"/>}<div><b>{p.outside?p.creator:<CreatorLink creator={p.creator} own={p.own} fixture={fixture}/>}</b><span><Dot platform={p.platform}/>{platformNames[p.platform]} · {dayYear(p.publishedAt)}</span></div></div>
  <p className="dc-hook"><Hook post={p}/></p>
  <div className="dc-stats"><div><span className="cw-eyebrow">VIEWS</span><b>{short(p.views)}</b></div><div><span className="cw-eyebrow">LIKES</span><b>{short(p.likes)}</b></div><div><span className="cw-eyebrow">COMMENTS</span><b>{short(p.comments)}</b></div><div><span className="cw-eyebrow">VS THEIR USUAL</span><b>{p.outside?'no usual':times(p.multiple)}</b></div></div>
  <div className="dc-pills">{p.creative?<><span className="dc-pill dc-pill-keep">{creativeLabel(p.creative)}</span><span className="dc-pill">Jev {conf>=.7?'sure':conf>=MIN_CREATIVE_CONFIDENCE?'fairly sure':'unsure, not ranked'} · {Math.round(conf*100)}%</span></>:<span className="dc-pill">Not labelled by Jev yet, so not in any format</span>}{(p.commentGate??0)>=.5&&<span className="dc-pill">comment-keyword gate</span>}</div>
  <span className="cw-eyebrow">{script?'SCRIPT (START)':detail.loading?'CAPTION · READING THE SCRIPT':'CAPTION · NO TRANSCRIPT YET'}</span>
  <p className="dc-script">{script||p.caption||'Nothing collected.'}</p>
  <div className="dc-tools">{!p.outside&&<button className="cw-button cw-small" onClick={()=>onOpen(p)}>Open full details</button>}{p.url&&<a className="cw-button cw-small" href={p.url} target="_blank" rel="noopener noreferrer">Open on {platformNames[p.platform]} ↗</a>}</div>
 </div>;
}
