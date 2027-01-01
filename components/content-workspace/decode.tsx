'use client';
import {useCallback,useEffect,useMemo,useRef,useState,type CSSProperties} from 'react';
import {api,failureText} from '@/lib/client-api';
import type {ContentPost,ScreenProps} from '@/lib/content-workspace/model';
import {adaptOutside,creatorAdvice,decode,isNew,isoWeek,sinceLastWeek,sureCreative,takeaways,weekDelta,windowNotice,MIN_CREATIVE_CONFIDENCE,MIN_VIDEOS,MIN_LABELLED,SILENT_DAYS,withoutWatchlist,freeSkip,outsideKept,outsideCounts,leftOutLine,topicDeep,DEFAULT_TOPIC,TOPIC_NAMES,type DecodeTopic,type DecodeSource,type FormatRow,type OutsideVideo,type Verdict,type WeeklySnapshot} from '@/lib/content-workspace/decode';
import {inWindow} from '@/lib/content-workspace/metrics';
import {defaultSource} from '@/lib/content-workspace/shortlist';
import {LABEL_VERSION} from '@/lib/jev';
import {creativeLabel} from '@/lib/creative-formats';
import {Bar,Card,CardTitle,Empty,Notice,number,usePaged,useToast} from './ui';
import {thumbSources} from '@/lib/thumb-url';
import Link from 'next/link';
import {CreatorLink} from './creator-link';
import {liveProvider} from '@/lib/content-workspace/provider';
import {ago as agoAt,compact,dayYear,percent,ratio} from '@/lib/format';
import {DecodeShortlist,ShortlistPointer,SHORTLIST_DAYS,useOutsideActions,type FinderStatus,type WideStatus} from './decode-shortlist';
import {DecodeInspector} from './decode-inspector';
import type {CoverView} from '@/lib/cover-view';
import {NicheMark,NicheSheet,useNicheActions,type NicheSubject,type ReviewItem} from './niche-feedback';
import {Info} from './info';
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
 /** Wide discovery: whether it is on and which terms each paid search last used. Absent from a server older than earlier. */
 wide?:WideStatus;
 /** The owner's niche verdicts, cut and agreement figures (lib/niche-feedback.ts). Absent from a server older than earlier. */
 niche?:NicheSummary};
type Feed={weeks:WeeklySnapshot[];firstSeen:Record<string,string>;outside:OutsideVideo[];outsideStatus:OutsideStatus|null;
 /** What each outside video's cover looks like (lib/jev-cover.ts), by video id. Absent from a server older than earlier. */
 covers:Record<string,CoverView>;
 /** Deep labels of recent competitor posts, by post id, so the shortlist reads competitors and outside videos on one scale. */
 postDeep:Record<string,DeepView>};

/** Snapshots, first-seen times and outside videos from /api/decode. Live mode only; fixtures have none. */
function useFeed(live:boolean){
 const [feed,setFeed]=useState<Feed>({weeks:[],firstSeen:{},outside:[],outsideStatus:null,covers:{},postDeep:{}}),[loaded,setLoaded]=useState(!live),[loadError,setLoadError]=useState<string|null>(null),[saving,setSaving]=useState(false),[saveError,setSaveError]=useState<string|null>(null);
 const toast=useToast();
 // A load failure is the page's to show at the top, where the comparison it breaks is read; a save failure sits by Save.
 const load=useCallback(()=>api<Partial<Feed>>('/api/decode',{},'Loading weekly snapshots and outside videos').then(b=>{setLoadError(null);setFeed({weeks:b.weeks??[],firstSeen:b.firstSeen??{},outside:b.outside??[],outsideStatus:b.outsideStatus??null,covers:b.covers??{},postDeep:b.postDeep??{}});}).catch(e=>setLoadError(failureText(e,'Weekly snapshots and outside videos could not be loaded.'))).finally(()=>setLoaded(true)),[]);
 useEffect(()=>{if(live)void load();},[live,load]);
 async function save(){setSaving(true);setSaveError(null);try{const b=await api<{saved?:boolean;week?:string;reason?:string}>('/api/decode',{method:'POST'},'Saving this week’s snapshots');toast(b.saved?`Saved the ${b.week} snapshots.${b.reason?' '+b.reason:''}`:b.reason??`${b.week} was already saved; it is kept as it was.`);await load();}catch(e){setSaveError(failureText(e,'The snapshots were not saved.'));}finally{setSaving(false);}}
 return {...feed,loaded,loadError,retry:()=>void load(),saving,saveError,clearSaveError:()=>setSaveError(null),save};
}
const sourceNames:Record<DecodeSource,string>={outside:'Outside',competitors:'Watchlist',all:'Both'};
const ago=(at:string,now:string)=>agoAt(at,now);
/** A video's deep label as the topic mode reads it (lib/content-workspace/decode.ts topicDeep). One that cannot be read counts as not asked, and outsideCounts says how many. */
const underTopic=(p:ContentPost,topic:DecodeTopic):ContentPost=>topic==='niche'||!p.deep?p:{...p,deep:topicDeep(p.deep,topic)};

const SEEN_KEY='dc-seen:v1',SEEN_KEPT=400;
const readSeen=():string[]=>{try{const v=JSON.parse(window.localStorage.getItem(SEEN_KEY)??'[]');return Array.isArray(v)?v.filter((x):x is string=>typeof x==='string').slice(-SEEN_KEPT):[];}catch{return [];}};
/**
 * Videos opened in this browser, a per-viewer convenience: storage can be missing or blocked, and the page then just remembers nothing.
 * The set that orders the shortlist is read once when the page opens, so a card does not jump down the list the moment it is pressed;
 * it is written at once and so counts from the next visit.
 */
function useSeen():[ReadonlySet<string>,(id:string)=>void]{
 const [before,setBefore]=useState<ReadonlySet<string>>(new Set());
 useEffect(()=>setBefore(new Set(readSeen())),[]);
 const mark=useCallback((id:string)=>{try{window.localStorage.setItem(SEEN_KEY,JSON.stringify([...readSeen().filter(x=>x!==id),id].slice(-SEEN_KEPT)));}catch{/* no storage: not remembered */}},[]);
 return [before,mark];
}

export function Decode({data,posts:inWindowPosts,days,platform,onOpen}:ScreenProps){
 const live=data.mode==='live';
 // Creators dropped from the roster keep their stored posts, but Decode no longer ranks, lists or counts them.
 const droppedSet=useMemo(()=>new Set(data.dropped??[]),[data.dropped]);
 const watchPosts=useMemo(()=>data.posts.filter(p=>p.own||!droppedSet.has(p.creator)),[data.posts,droppedSet]);
 const windowed=useMemo(()=>inWindowPosts.filter(p=>p.own||!droppedSet.has(p.creator)),[inWindowPosts,droppedSet]);
 const {weeks,firstSeen,outside:fed,outsideStatus,postDeep,covers,loaded,loadError,retry,saving,saveError,clearSaveError,save}=useFeed(live);
 // The owner's niche verdicts. A write reloads this feed, because the server applies them to every screen (lib/niche-feedback.ts).
 const niche=outsideStatus?.niche??null,book=useMemo(()=>bookOf(niche?.verdicts??[]),[niche]),actions=useNicheActions(retry);
 // A video from a creator that has watchlist posts is the watchlist's, whatever the stored dedupe said when it was collected.
 const outside=useMemo(()=>withoutWatchlist(fed,data.posts),[fed,data.posts]);
 const [chosen,setSource]=useState<DecodeSource|null>(null),[onlyNew,setOnlyNew]=useState(false),[topic,setTopic]=useState<DecodeTopic>(DEFAULT_TOPIC),[teachOpen,setTeachOpen]=useState(false);
 // The Outside picture, ranking and counts are built from kept videos only. What the free checks or Jev's screen leave out is counted, not drawn.
 // "Any topic" keeps a video Jev dropped only for not being about AI; every other check still applies (lib/content-workspace/decode.ts topicDeep).
 const keptOutside=useMemo(()=>outside.filter(v=>outsideKept(v,topic)),[outside,topic]);
 // Decode is about creators the owner does not already watch, so a live page opens on Outside. Any press of the toggle is his choice and is kept.
 const outsideRecent=useMemo(()=>outside.filter(v=>freeSkip(v)===null).map(v=>underTopic(adaptOutside(v),topic)).filter(p=>(platform==='All platforms'||p.platform===platform)&&inWindow(p,SHORTLIST_DAYS,data.now)),[outside,platform,data.now,topic]);
 const source=chosen??defaultSource(live);
 // Outside videos are windowed here with the page's own studio time-day test, since the workspace only windows its posts.
 const outsidePosts=useMemo(()=>keptOutside.map(adaptOutside).filter(p=>(platform==='All platforms'||p.platform===platform)&&inWindow(p,days,data.now)),[keptOutside,platform,days,data.now]);
 const outsideLeft=useMemo(()=>outsideCounts(outside.filter(v=>(platform==='All platforms'||v.platform===platform)&&inWindow(adaptOutside(v),days,data.now)),topic),[outside,platform,days,data.now,topic]);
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
  inWindow:pool.filter(p=>!p.sponsored).length,outsideLeft:source==='outside'?outsideLeft.unsure+outsideLeft.dropped+outsideLeft.unchecked+outsideLeft.language+outsideLeft.short+outsideLeft.music+(outsideLeft.unreadable??0):undefined,keptLonger:source==='outside'?keptOutside.filter(v=>(platform==='All platforms'||v.platform===platform)&&inWindow(adaptOutside(v),30,data.now)).length:undefined,unmeasured:pool.filter(p=>!p.sponsored&&p.views===null).length,
  newest:(source==='outside'?keptOutside.map(v=>v.published_at):watchPosts.filter(p=>!p.own).map(p=>p.publishedAt)).sort().at(-1)??null,
  jev:source==='outside'?(outsideStatus?{configured:outsideStatus.jevConfigured,lastError:outsideStatus.labels?.error??null,backlog:outsideStatus.labels?.remaining??null}:null)
   :data.jev?{configured:data.jev.configured,lastError:data.jev.lastStatus==='failed'?data.jev.lastError:null,lastRunAt:data.jev.lastRunAt,backlog:data.jev.backlog}:null});
 // Every video Jev has answered the niche question about, as a subject for your buttons. A creator's own number is the median of those answers.
 const nicheItems=useMemo(()=>[...outside.filter(v=>freeSkip(v)===null).map(adaptOutside),...competitorPosts.filter(p=>!p.own&&!p.sponsored)],[outside,competitorPosts]);
 const creatorProb=useMemo(()=>{const by=new Map<string,number[]>();for(const p of nicheItems)if(p.deep)by.set(p.platform+'|'+p.creator.toLowerCase(),[...(by.get(p.platform+'|'+p.creator.toLowerCase())??[]),p.deep.ai_tech]);return (platform:string,creator:string)=>median(by.get(platform+'|'+creator.toLowerCase())??[]);},[nicheItems]);
 const subjectOf=useCallback((p:ContentPost):NicheSubject=>({platform:p.platform,creator:p.creator,videoId:p.outside?p.id.slice('outside:'.length):p.id,caption:p.caption??p.hook,videoProb:p.deep?.ai_tech??null,creatorProb:creatorProb(p.platform,p.creator)}),[creatorProb]);
 const reviewItems=useMemo<ReviewItem[]>(()=>niche?unsureQueue(nicheItems.map(p=>({id:p.outside?p.id.slice('outside:'.length):p.id,platform:p.platform,creator:p.creator,caption:p.caption??p.hook,aiTech:p.deep?.ai_tech??null,subject:subjectOf(p),where:p.outside?'outside your watchlist':'on your watchlist',postId:p.id,thumbnail:p.thumbnail,url:p.url})),book,niche.cut):[],[nicheItems,niche,book,subjectOf]);
 // Left out by the niche question alone: every other check passed, so Jev's "no" is the only thing between the video and the shortlist.
 const passedItems=useMemo<ReviewItem[]>(()=>nicheItems.filter(p=>p.deep?.screen.verdict==='dropped'&&p.deep.screen.reasons.length===1&&p.deep.screen.reasons[0]==='not about AI or tech'&&!p.nicheOwner).sort((a,b)=>(b.deep!.ai_tech)-(a.deep!.ai_tech)).map(p=>({id:p.outside?p.id.slice('outside:'.length):p.id,platform:p.platform,creator:p.creator,caption:p.caption??p.hook,aiTech:p.deep?.ai_tech??null,subject:subjectOf(p),where:p.outside?'outside your watchlist':'on your watchlist',postId:p.id,thumbnail:p.thumbnail,url:p.url})),[nicheItems,subjectOf]);
 // "Teach niche" is a sheet opened from the toolbar, not a card on the page; the queue of unsure videos is the first thing in it.
 const nicheSheet=live&&<NicheSheet open={teachOpen} onOpenChange={setTeachOpen} niche={niche} items={reviewItems} passed={passedItems} book={book} actions={actions} live={live}/>;
 const nicheTools={book,actions,subjectOf};
 // Buying a script and removing a creator are the Inspector's buttons; the state is the page's so the sweep button on the shortlist disables with them.
 const acts=useOutsideActions({lookup:liveProvider.lookup?url=>liveProvider.lookup!(url):undefined,onOpen,onChanged:retry});
 // The shortlist has its own 7d / 14d / 30d control (default 14d) and is not cut to the page window above: reels up to SHORTLIST_DAYS old are
 // handed to it and it lists the fresh ones first, so the page window cannot hide a reel the finder just bought.
 const shortlistPosts=useMemo(()=>{const all=[...(source==='all'?competitorPosts.filter(p=>!p.own).map(p=>underTopic(p,topic)):[]),...outsideRecent];return onlyNew?all.filter(p=>isNew(p.firstSeenAt,data.now)):all;},[source,competitorPosts,outsideRecent,onlyNew,data.now,topic]);
 const [active,setActive]=useState<string|null>(null),[showMine,setShowMine]=useState(false),[failed,setFailed]=useState<Map<string,number>>(new Map()),[cursor,setCursor]=useState<string|null>(null);
 const [picked,setSelected]=useState<ContentPost|null>(null),[phase,setPhase]=useState<'rest'|'grid'|'fly'>('rest'),[hover,setHover]=useState<ContentPost|null>(null),[inspectorOpen,setInspectorOpen]=useState(false);
 // Videos this browser already opened: kept per viewer, so the shortlist puts them after unopened ones of the same age band.
 const [seen,markSeen]=useSeen();
 // One way to pick a video: a card, a dot on the picture or a format. The Inspector shows it, and under 1020px its drawer opens.
 const pickPost=(p:ContentPost)=>{setCursor(p.id);setSelected(p);setInspectorOpen(true);markSeen(p.id);};
 const role=(p:ContentPost):Role=>p.own?'mine':sureCreative(p)===result.winner?.key?'win':sureCreative(p)===result.common?.key?'common':'rest';
 // A pick from another window or source is not shown; the panel falls back to the winner's biggest video,
 // so the first frame of every window already shows its finding.
 const selected=picked&&(posts.some(p=>p.id===picked.id)||shortlistPosts.some(p=>p.id===picked.id))?picked:theirs.filter(p=>!!result.winner&&sureCreative(p)===result.winner.key).sort((a,b)=>(b.views??0)-(a.views??0))[0]??null;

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
  if(e.key==='Enter'||e.key===' '){e.preventDefault();pickPost(p);}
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
 // Where the outside videos come from, and what the counts rest on: all of it behind the shortlist's "i", none of it on the page.
 const outsideNote=source!=='competitors'&&outsideStatus&&<p>Outside videos: {outsideStatus.radar?.enabled?`${outsideStatus.radar.videos} Reels and Shorts the Format radar already found (free); `:''}{outsideStatus.youtube.configured?`YouTube Shorts with ${short(outsideStatus.youtube.minViews)}+ views from the Hot now search`:'YouTube search is off until a YouTube key is connected (Settings & sources has the details)'}; {outsideStatus.tiktok.enabled?`TikTok ${outsideStatus.tiktok.hashtags.map(t=>'#'+t).join(', ')} (${outsideStatus.tiktok.resultsPerHashtag} each, every ${outsideStatus.tiktok.everyDays} days, about $${outsideStatus.tiktok.monthly_usd.toFixed(2)} a month)${outsideStatus.tiktok.last?`, last run ${outsideStatus.tiktok.last.status} ${ago(outsideStatus.tiktok.last.at,data.now)}`:', not run yet'}`:'TikTok hashtag search is off'}. They have no creator history, so they never show a multiple of their usual.</p>;
 // One row: source, topic, the new-since-yesterday switch and the niche sheet. Nothing here explains itself.
 const controls=<div className="dc-toolbar">
  <div className="cw-segments" role="group" aria-label="Video source">{(['outside','competitors','all'] as DecodeSource[]).map(k=><button key={k} aria-pressed={source===k} onClick={()=>setSource(k)}>{sourceNames[k]}{k!=='competitors'&&<small>{k==='all'?competitorCount+outsidePosts.length:outsidePosts.length}</small>}</button>)}</div>
  {source!=='competitors'&&<div className="cw-segments" role="group" aria-label="Topic">{(['niche','any'] as DecodeTopic[]).map(k=><button key={k} aria-pressed={topic===k} onClick={()=>setTopic(k)}>{TOPIC_NAMES[k]}</button>)}</div>}
  <button type="button" role="switch" aria-checked={onlyNew} className="dc-switch" onClick={()=>setOnlyNew(!onlyNew)} title="Videos first collected in the last 24 hours, whenever they were posted"><span className="dc-switch-track" aria-hidden="true"><i/></span>Collected since yesterday <span className="dc-new">{fresh.length}</span></button>
  {live&&<button type="button" className="cw-button cw-primary dc-teach" onClick={()=>setTeachOpen(true)}><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z"/></svg>Teach niche{reviewItems.length>0&&<span className="dc-new">{reviewItems.length}</span>}</button>}
 </div>;
 const span=days===1?'today':`in the last ${days} days`;
 const leftOut=live&&source!=='competitors'&&<p>{leftOutLine(outsideLeft,span,topic)}</p>;
 const topicNote=source!=='competitors'&&topic==='any'&&<p>Any topic keeps a video Jev dropped only because it is not about AI or tech. English, a person talking, no skit, 25 seconds or more and an original sound still apply. Showing it asks nothing and buys nothing: it reads the answers already stored, including the topic and remake fit when Jev has given them.</p>;
 const loadFailed=loadError&&<Notice onRetry={retry}>{loadError}</Notice>;
 // The window notice is one short pill when it applies; its detail is behind its "i".
 const status=notice&&<div className={'dc-status dc-status-'+notice.tone} role="status"><span className="dc-pill">{notice.title}</span>{notice.lines.length>0&&<Info label="About this window">{notice.lines.map(l=><p key={l}>{l}</p>)}</Info>}</div>;
 // The shortlist sits on the Outside and All views: it is where outside videos are read one by one, and where a sweep is bought.
 const shortlistCard=live&&source!=='competitors'&&<DecodeShortlist posts={shortlistPosts} seen={seen} now={data.now} live={live} finder={outsideStatus?.finder??null} removed={outsideStatus?.removed??[]} deepPending={outsideStatus?.labels?.remaining??null} jevConfigured={outsideStatus?.jevConfigured??true}
  lookup={liveProvider.lookup?url=>liveProvider.lookup!(url):undefined} niche={niche?nicheTools:undefined} topic={topic} covers={covers} wide={outsideStatus?.wide??null} info={<>{leftOut}{topicNote}{outsideNote}</>} acts={acts} selectedId={selected?.id??null} onPick={pickPost} onOpen={onOpen} onChanged={retry}/>;
 // The shortlist is not drawn on the Watchlist view: a one-line pill and a button lead to it, and the reason nothing ranks is behind the pill's "i".
 const outsideScreens=outsideRecent.map(p=>p.deep?.screen.verdict);
 const pointer=live&&source==='competitors'&&<ShortlistPointer kept={outsideScreens.filter(v=>v==='kept').length} unsure={outsideScreens.filter(v=>v==='unsure').length} total={outsideRecent.length} onOpen={()=>setSource('outside')}
  why={result.winner?null:!theirs.length?`No competitor video with a view count ${days===1?'today':`in the last ${days} days`}.`:`Only ${result.labelled-result.uncertain} of ${result.videos} competitor videos are confidently labelled, and a format needs ${MIN_VIDEOS} before it is ranked.`}/>;
 // The formats that have enough videos to be called, as bars against the usual. A format with too few videos is in More, not drawn as a short bar.
 const called=result.rows.filter(r=>r.videos>0&&r.call),topRatio=Math.max(1,...called.map(r=>r.ratio??0));
 const formatsCard=<Card className="cp-padded dc-formats"><div className="cw-listhead"><h2 className="cw-card-title">Formats that win</h2><span className="cw-meta">vs {medianName}</span></div>{called.length?<div className="dc-fbars">{called.map(r=><div className="dc-fbar" key={r.key}><div><button type="button" className="dc-row-pick" onClick={()=>focus(active===r.key?null:r.key)} aria-label={`Show ${r.label} on the chart`}>{r.label}</button><strong>{times(r.ratio)}</strong></div><Bar value={r.ratio} max={topRatio} color={(r.ratio??0)>=1.5?'var(--cw-orange)':'rgba(10,132,255,.35)'} label={`${r.label}: ${times(r.ratio)} the ${medianName} · ${r.videos} videos`}/></div>)}</div>:<Empty>No format has enough confidently labelled videos to rank yet.</Empty>}</Card>;
const keptCount=shortlistPosts.filter(p=>!p.own&&!p.sponsored&&(p.deep?.screen.verdict??(p.nicheOwner?.verdict==='out'?'dropped':null))==='kept').length;
 const inspector=<DecodeInspector post={selected} now={data.now} fixture={data.mode==='fixture'} live={live} acts={acts} niche={niche?nicheTools:undefined} topic={topic} covers={covers} open={inspectorOpen} onClose={()=>setInspectorOpen(false)} onOpen={onOpen}/>;
 // Four numbers above the picture. A missing value stays a dash or a sentence, never 0.
 const kpis=<div className="dc-kpis"><div className="cw-card dc-kpi-win"><b>{times(w?.ratio)}</b><span>Winning format</span><small>{w?.label??'Not enough videos yet'}</small></div>
  <div className="cw-card"><b>{short(M)}</b><span>{medianName.charAt(0).toUpperCase()+medianName.slice(1)}</span><small>views per video</small></div>
  <div className="cw-card"><b>{number(result.videos)}</b><span>Videos decoded</span><small>{result.labelled} labelled by Jev{result.uncertain?` · ${result.uncertain} uncertain, not ranked`:''}</small></div>
  {live&&source!=='competitors'?<div className="cw-card"><b>{keptCount}</b><span>Shortlist kept</span><small>outside, last {SHORTLIST_DAYS} days</small></div>:<div className="cw-card"><b>{result.creators}</b><span>Creators</span><small>{source==='competitors'?'on your watchlist':'watchlist and outside'}</small></div>}</div>;
 if(!theirs.length)return <div className="dc-page"><div className="dc-split"><div className="dc-main">{controls}{loadFailed}{status}{pointer}{shortlistCard}{notice||loadError||shortlistCard?null:<Empty/>}</div>{inspector}</div>{nicheSheet}</div>;

 return <div className="dc-page"><div className="dc-split"><div className="dc-main">
  {controls}
  {loadFailed}
  {status}
  {pointer}
  {kpis}

  <Card className="dc-figure">
    <div className="dc-head"><div className="dc-title"><CardTitle title="The picture"/><Info label="About the picture">
     <p>Decode ranks specific creative formulas, such as “Save these N sites”, by raw views against {source==='outside'?'the other videos from creators outside your watchlist':source==='all'?'every video shown, watchlist and outside':'the whole watchlist'}; <Link className="cw-link" href={data.mode==='fixture'?'/wins?fixture=handoff':'/wins'}>What wins</Link> ranks broad formats and topics by how far each post beat its own creator’s usual.</p>
     <p>▶ Decode replays this chart from labels already stored by Jev, the AI labeller, and tapping a format or a dot picks a stored example. Nothing here calls Jev; new videos are labelled by the hourly job.</p>
     {w&&<p>{w.label} gets <b>{times(w.ratio)}</b> the {medianName}{w.creators.length===1?` (careful: all ${w.videos} from ${w.creators[0]})`:''}. The format they post most, {c?.label}, gets {times(c?.ratio)}.</p>}
    </Info></div><div className="dc-tools"><button className="cw-button cw-small" aria-pressed={showMine} onClick={()=>setShowMine(!showMine)}>{showMine?'Hide my videos':'Show my videos'}</button><button className="cw-button cw-small cw-primary" onClick={replay} title="Replays the chart over the labels already stored. It does not ask Jev anything.">▶ Decode</button></div></div>
    <div className="dc-chips" role="group" aria-label="Formats">{result.rows.filter(r=>r.videos).map(r=><button key={r.key} className="dc-chip" aria-pressed={active===r.key} onClick={()=>focus(active===r.key?null:r.key)} style={{'--c':r.key===w?.key?'var(--dc-win)':r.key===c?.key?'var(--dc-common)':'var(--dc-rest)'} as CSSProperties}><i/>{r.label}<small>{r.videos}</small></button>)}</div>
    <div className="dc-chart">
     <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${theirs.length} competitor videos, views by likes, log scale`}>
      {Array.from({length:x1-x0+1},(_,i)=>x0+i).map(e=><g key={'x'+e}><line x1={X(10**e)} y1={T} x2={X(10**e)} y2={H-B} className="dc-grid"/><text x={X(10**e)} y={H-B+18} textAnchor="middle" className="dc-tick">{short(10**e)}</text></g>)}
      {Array.from({length:y1-y0+1},(_,i)=>y0+i).map(e=><g key={'y'+e}><line x1={L} y1={Y(10**e)} x2={W-R} y2={Y(10**e)} className="dc-grid"/><text x={L-8} y={Y(10**e)+3.5} textAnchor="end" className="dc-tick">{short(10**e)}</text></g>)}
      <text x={W-R} y={H-4} textAnchor="end" className="dc-tick">views →</text><text x={L+4} y={T+10} className="dc-tick">likes ↑</text>
      {M!==null&&<><line x1={X(M)} y1={T} x2={X(M)} y2={H-B} className="dc-median"/><text x={X(M)>W-160?X(M)-5:X(M)+5} y={T+10} textAnchor={X(M)>W-160?'end':'start'} className="dc-tick dc-median-text">{medianName} {short(M)}</text></>}
      {marks.map(p=>{const r=role(p),[gx,gy,i]=gridPos.get(p.id)??[0,0,0],tx=X(p.views),ty=Y(p.likes);
       const style:CSSProperties=phase==='grid'?{transform:`translate(${gx}px,${gy}px)`,transition:'none'}:phase==='fly'?{transform:`translate(${tx}px,${ty}px)`,transition:`transform .9s cubic-bezier(.2,.8,.2,1) ${i*2.2}ms`}:{transform:`translate(${tx}px,${ty}px)`};
       // The best address first (YouTube's vertical frame), then the normal fallback chain: an SVG <image> cannot step through fallbacks itself, so each load error moves to the next address and, past the last, the circle.
       const chain=thumbSources({id:p.id,src:p.thumbnail,platform:p.platform,url:p.url}),tried=failed.get(p.id)??0,thumb=chain[tried]??null,showThumb=thumb&&r!=='mine';
       return <g key={p.id} className={'dc-mark dc-'+r+(active&&sureCreative(p)!==active?' dc-dim':'')+(selected?.id===p.id?' dc-sel':'')} style={style} onClick={()=>pickPost(p)} onMouseEnter={()=>setHover(p)} onMouseLeave={()=>setHover(null)} ref={el=>{if(el)markRefs.current.set(p.id,el);else markRefs.current.delete(p.id);}} role="button" tabIndex={walk[focusAt]===p.id?0:-1} aria-pressed={selected?.id===p.id} aria-label={`${p.own?'Your video':p.creator}: ${short(p.views)} views, ${short(p.likes)} likes, ${p.creative?creativeLabel(p.creative):'not labelled by Jev yet'}`} onKeyDown={e=>markKey(e,p)} onFocus={()=>setHover(p)} onBlur={()=>setHover(null)}>
        {showThumb?<><image href={thumb!} x={-7} y={-9} width={14} height={18} preserveAspectRatio="xMidYMid slice" onError={()=>setFailed(s=>new Map(s).set(p.id,(s.get(p.id)??0)+1))}/><rect className="dc-ring" x={-7} y={-9} width={14} height={18} rx={2}/></>:<circle className="dc-ring" r={r==='rest'?4.4:5.2}/>}
       </g>;})}
     </svg>
     {hover&&<div className="dc-tip" role="status">{hover.creator} · {short(hover.views)} views{hover.outside?' · outside':''}{isNew(hover.firstSeenAt,data.now)?' · new':''}<br/>{hover.creative?creativeLabel(hover.creative):'Not labelled by Jev yet'}{hover.creative&&!sureCreative(hover)?' (uncertain)':''}</div>}
    </div>
    <div className="dc-legend">{w&&<span className="dc-key" style={{'--c':'var(--dc-win)'} as CSSProperties}>{w.label} ({w.videos} videos, usual {short(w.median)})</span>}{c&&<span className="dc-key" style={{'--c':'var(--dc-common)'} as CSSProperties}>{c.label} ({c.videos} videos, usual {short(c.median)})</span>}<span className="dc-key" style={{'--c':'var(--dc-rest)'} as CSSProperties}>everything else</span>{showMine&&<span className="dc-key dc-key-mine">your videos</span>}{unplotted>0&&<span className="dc-unplotted">{unplotted} not plotted: likes unknown</span>}</div>
   </Card>

  {shortlistCard}

  {formatsCard}

  <details className="dc-more"><summary>More</summary>
  <Card className="dc-section">
   <div className="dc-head"><div className="dc-title"><CardTitle eyebrow="THE PROOF" title="Every format, ranked by usual views"/><Info label="About the ranking"><p>The usual is a median, so one viral video cannot carry a format, and a format needs {MIN_VIDEOS} videos before it is ranked; videos Jev was under {Math.round(MIN_CREATIVE_CONFIDENCE*100)}% sure of are left out.</p><p>“Change” compares with the latest weekly snapshot, and only when it covered the same window (7 or 30 days), all platforms, watchlist competitors and label rules.</p></Info></div>{live&&<div className="dc-tools"><button className="cw-button cw-small" onClick={()=>void save()} disabled={saving}>{saving?'Saving…':'Save this week’s snapshots'}</button></div>}</div>
   {saveError&&<Notice onDismiss={clearSaveError}>{saveError}</Notice>}
   {formatPage.shown.length?<><div className="dc-table"><table><thead><tr><th>Format</th><th className="r">Videos</th><th className="r">Creators</th><th className="r dc-med">Usual</th><th className="r">vs {medianName}</th><th className="r" title="Since last week">Change</th><th className="r">Vs their usual</th><th className="r">Yours</th></tr></thead>
    <tbody>{formatPage.shown.map(r=><FormatLine key={r.key} row={r} winner={w?.key} delta={delta.get(r.key)??null} onPick={()=>focus(r.key)}/>)}</tbody></table></div>{formatPage.more}</>
    :<Empty>Nothing to rank yet: no {source==='outside'?'outside':'competitor'} video here has a confident format label.</Empty>}
  </Card>

   <div className="dc-blocks">
    <div><span className="cw-eyebrow">CREATORS</span><b>{result.creators}</b><small>{source==='competitors'?'on your watchlist':source==='outside'?'outside your watchlist':'watchlist and outside'} · {days===1?'today':`last ${days} days`}{onlyNew?' · new since yesterday':''}</small></div>
    <div className="dc-soft"><span className="cw-eyebrow">SINCE LAST WEEK</span><b>{w&&delta.get(w.key)!=null?(delta.get(w.key)!>=0?'+':'')+times(delta.get(w.key)):'—'}</b><small>{!loaded?'loading weekly snapshots…':loadError?'weekly snapshots could not be loaded':previous?'vs '+previous.week:noCompare??'first snapshot saves Monday'}</small></div>
   </div>

   {source!=='outside'&&<Card className="dc-section">
    <div className="dc-head"><div className="dc-title"><CardTitle eyebrow="YOUR WATCHLIST" title="How much of each creator is in your niche"/><Info label="About this table"><p>Jev scores every video for security, AI or building with AI, and this table is recomputed from those current labels each time the page loads, worst fit first. The “labelled” count under each share is how many videos it rests on; under {MIN_LABELLED} it is not judged.</p><p>Apify charges per video collected, so a creator who is mostly off-topic, or silent for {SILENT_DAYS} days or more, is research you pay for and rarely use. This only advises; a creator is dropped by disabling their sources.</p></Info></div></div>
    <div className="dc-table"><table><thead><tr><th>Creator</th><th className="r">Videos</th><th className="r dc-med">In your niche</th><th className="r">Last posted</th><th className="r">Usual</th><th className="r">Scrape share</th><th>Advice</th><th>Your call</th></tr></thead>
     <tbody>{advicePage.shown.map(a=><tr key={a.creator} className={'dc-v-'+a.verdict}><td><CreatorLink creator={a.creator} fixture={data.mode==='fixture'}/></td><td className="r">{a.videos}</td><td className="r dc-med">{percent(a.share)}<small>{a.inNiche} of {a.labelled} labelled</small></td><td className="r">{a.last?ago(a.last,data.now):<small>unknown</small>}{a.last&&<small>{dayYear(a.last)}</small>}</td><td className="r">{short(a.median)}</td><td className="r">{percent(a.scrapeShare)}</td><td><span className={'dc-pill dc-pill-'+a.verdict}>{verdictText[a.verdict]}</span>{a.silentDays!==null&&a.silentDays>=SILENT_DAYS&&<span className="dc-pill dc-pill-watch">Silent {a.silentDays} days</span>}</td><td>{niche&&live?<NicheMark creatorOnly book={book} actions={actions} subject={{platform:platformsOf(a.creator)[0],platforms:platformsOf(a.creator),creator:a.creator,creatorProb:creatorProb(platformsOf(a.creator)[0],a.creator)}}/>:<small>unavailable</small>}</td></tr>)}</tbody></table></div>{advicePage.more}
   </Card>}

   <div className="dc-moves">
    {moves.more&&<div className="dc-strong"><span className="cw-eyebrow">DO MORE</span><b>{moves.more.label}</b><span>{times(moves.more.ratio)} the {medianName}; you made {moves.more.mine}.</span></div>}
    <div className="dc-stop"><span className="cw-eyebrow">STOP DOING</span>{moves.stop?<><b>{moves.stop.label}</b><span>You made {moves.stop.mine}; it loses on both sides.</span></>:<b>Nothing to cut right now</b>}</div>
    <div className="dc-moveon"><span className="cw-eyebrow">MOVE ON FROM</span>{moves.moveOn?<><b>{moves.moveOn.row.label}</b><span>{moves.moveOn.reason==='fading'?<>Cooling for {rival}: down {Math.abs(moves.moveOn.drop??0).toFixed(1)}× since last week.</>:<>Yours do {times(moves.moveOn.row.mineLift)} your usual; {rival} get {times(moves.moveOn.row.ratio)}.</>}</span></>:<b>Nothing to retire yet</b>}</div>
    {moves.best&&<div><span className="cw-eyebrow">KEEP DOING</span><b>{moves.best.label}</b><span>Usually {short(moves.best.mineMedian)} views across {moves.best.mine} videos.</span></div>}
    {moves.most&&moves.most.key!==moves.stop?.key&&moves.most.key!==moves.best?.key&&moves.most.key!==moves.moveOn?.row.key&&<div><span className="cw-eyebrow">YOUR MOST-MADE</span><b>{moves.most.label}</b><span>You posted {moves.most.mine}; {rival} get {times(moves.most.ratio)}.</span></div>}
    {source!=='outside'&&drops.length>0&&<div><span className="cw-eyebrow">SCRAPING TO REVIEW</span><b>{drops.map(d=>d.creator).join(', ')}</b><span>Under {30}% in your niche, {Math.round(drops.reduce((s,d)=>s+d.scrapeShare,0)*100)}% of your scraping.</span></div>}
   </div>
  </details>
  </div>{inspector}</div>
  {nicheSheet}
 </div>;
}

function FormatLine({row:r,winner,delta,onPick}:{row:FormatRow;winner?:string;delta:number|null;onPick:()=>void}){
 const cls=!r.call?'dc-thin':r.key===winner||(r.ratio??0)>=1.5&&r.key!=='none'?'dc-win':'';
 // The row stays clickable for a pointer; the format name is the keyboard's way in, a real button in the first cell.
 return <tr className={cls} onClick={onPick}><td><button type="button" className="dc-row-pick" onClick={e=>{e.stopPropagation();onPick();}} aria-label={`Show ${r.label} on the chart`}>{r.label}</button>{!r.call?<small>too few videos to call</small>:r.creators.length===1?<small>all from {r.creators[0]}</small>:null}</td><td className="r">{r.videos}</td><td className="r">{r.creators.length}</td><td className="r dc-med">{short(r.median)}</td><td className="r"><span className={(r.ratio??0)>=1?'dc-up':'dc-down'}>{times(r.ratio)}</span></td><td className="r">{delta===null?'—':<span className={delta>=0?'dc-up':'dc-down'}>{(delta>=0?'+':'−')+Math.abs(delta).toFixed(1)}×</span>}</td><td className="r">{times(r.lift)}</td><td className="r">{r.mine?<>{r.mine}<small>{short(r.mineMedian)} usual</small></>:<small>none</small>}</td></tr>;
}
