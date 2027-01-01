'use client';
import {useEffect,useMemo,useState} from 'react';
import {plainKeys} from '@/lib/content-workspace/copy';
import type {Blowing,HotCard,HotRun,HotSource,ViralVideo} from '@/lib/hot-now';
import type {YoutubeHealth} from '@/lib/youtube-search';
import {SOURCE_NAMES,feedTrouble,filterHot,hotSources} from '@/lib/hot-now';
import {Card,CardTitle,Dot,Empty,Notice,Segments,Thumb,asPlatform,multiple,number,usePaged,useToast} from './ui';
import {Info} from './info';
import {ClampText} from './clamp-text';
import {ArrowUpRight} from 'lucide-react';
import {api,failureText} from '@/lib/client-api';
import {age,ago as agoAt,compact as views,percent} from '@/lib/format';
import './hot.css';

type HotPayload={now:string;items:HotCard[];blowing:Blowing[];viral:ViralVideo[];viral_min_views:number;
 youtube:{configured:boolean;message:string|null;health:YoutubeHealth|null;units_today:number|null;daily_unit_cap:number;every_hours:number};health:{status:string;run:HotRun|null}|null;fit_cut:number;jev_configured:boolean;error?:string|null};
const WINDOWS:Record<string,number>={'2h':2,'24h':24,'3 days':72,'7 days':168};
const ALL_SOURCES='All sources';
/** Stories shown before "Show more". */
export const STORY_PAGE=24;
const pct=(v:number|null|undefined)=>percent(v);
const sourceColor:Record<string,string>={hn:'var(--cw-orange)',reddit:'var(--cw-magenta)',news:'var(--cw-gold)',github:'var(--cw-green)'};
const kindLabel:Record<ViralVideo['kind'],string>={own:'You',competitor:'Watchlist',discovered:'Discovered',youtube:'YouTube search'};
const ago=(iso:string|undefined,now:string)=>agoAt(iso,now);
/** A row that links out when it has a URL; without one it is plain text, never an `<a>` with no destination. */
function OutRow({url,children}:{url:string|null;children:React.ReactNode}){return url?<a className="cw-hot-blow" href={url} target="_blank" rel="noopener noreferrer">{children}</a>:<div className="cw-hot-blow cw-hot-nolink" title="No link was collected for this video">{children}</div>;}

/** A viral video as a glass card: its picture when there is one (the pastel stands in while it loads and when it is missing); the pill is views per hour, the rate this list is ranked by. */
function ViralCard({v,flat}:{v:ViralVideo;flat:boolean}){
 const body=<><Thumb id={v.id} src={v.thumbnail} platform={v.platform} url={v.url} alt={v.title||v.creator}><span className="cw-vviews">{number(v.per_hour)}/h</span><span className="cw-vdot"><Dot platform={asPlatform(v.platform)}/></span>{v.url&&<span className="cw-qa-hint" aria-hidden="true"><ArrowUpRight size={16} strokeWidth={2}/></span>}</Thumb>
  <div className="cw-vbody"><span className="cw-vmeta cw-ellipsis">{v.creator} · {kindLabel[v.kind]} · {age(v.age_hours)}{v.fit!==null?` · Jev fit ${pct(v.fit)}`:''}{v.theme?` · ${v.theme}`:''}</span><span className="cw-vtitle">{v.title}</span></div>
  <div className="cw-vfoot"><strong>{views(v.views)}</strong><span className="cw-vmeta">views</span></div></>;
 const cls='cw-card cw-vcard cw-hot-vcard'+(flat?' cw-flat':'');
 return v.url?<a className={cls} href={v.url} target="_blank" rel="noopener noreferrer">{body}</a>:<div className={cls+' cw-hot-nolink'} title="No link was collected for this video">{body}</div>;
}

const loadHot=(signal?:AbortSignal)=>api<HotPayload>('/api/hot',{signal},'Loading Hot now');

function HotItemCard({item}:{item:HotCard}){
 // The box is Jev's fit (0 to 100). A story Jev has not scored has none: a dash, never a 0.
 const fit=item.fit!==null?Math.round(item.fit*100):null;
 return <article className="cw-hot-item">
  <span className="cw-hot-score" title={fit===null?'Jev has not scored this yet':'Jev fit: how well this suits a short video in your niche'}>{fit??'—'}</span>
  <div className="cw-hot-body">
  <div className="cw-hot-meta"><Dot color={sourceColor[item.source]}/><span>{item.source==='reddit'?item.channel:SOURCE_NAMES[item.source]}</span><span>·</span><span>{age(item.age_hours)}</span>
   {item.score!==null&&<><span>·</span><span>{number(item.score)} {item.source==='github'?'stars':'pts'}</span></>}
   {item.comments!==null&&<><span>·</span><span>{number(item.comments)} comments</span></>}</div>
  <ClampText><a className="cw-hot-title" href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a></ClampText>
  <p className="cw-hot-why" title={item.why}>{item.why}</p>
  {item.also&&item.also.length>0&&<p className="cw-hot-also">Also on{item.also.map((a,i)=><span key={a.url+i}>{i>0&&', '}<a href={a.discussion_url??a.url} target="_blank" rel="noopener noreferrer">{a.source==='reddit'?a.channel:a.publisher??SOURCE_NAMES[a.source]}</a></span>)}</p>}
  <div className="cw-hot-foot">
   {item.jev?<><span className="cw-pill">Short video {pct(item.jev.short_video)}</span><span className="cw-pill">In niche {pct(item.jev.in_niche)}</span>{item.theme&&<span className="cw-pill">{item.theme}</span>}</>:<span className="cw-pill cw-hot-unscored" title="Ranked by momentum only until Jev scores it.">{item.score_state==='old'?'Waiting to be re-scored':'Not scored yet'}</span>}
   {item.discussion_url&&item.discussion_url!==item.url&&<a className="cw-hot-link" href={item.discussion_url} target="_blank" rel="noopener noreferrer">Discussion ↗</a>}
   <a className="cw-hot-link" href={item.url} target="_blank" rel="noopener noreferrer">Open ↗</a>
  </div>
  </div>
 </article>;
}

export function HotNow({fixture}:{fixture:boolean}){
 const [data,setData]=useState<HotPayload|null>(null),[error,setError]=useState<string|null>(null),[loading,setLoading]=useState(!fixture),[busy,setBusy]=useState(false),[retry,setRetry]=useState(0);
 const toast=useToast();
 const [windowKey,setWindowKey]=useState('24h'),[showAll,setShowAll]=useState(false),[sourceName,setSourceName]=useState(ALL_SOURCES);
 useEffect(()=>{if(fixture)return;const c=new AbortController();loadHot(c.signal).then(d=>{setData(d);setError(null);}).catch(e=>{if(!c.signal.aborted)setError(failureText(e,'Hot now could not be loaded.'));}).finally(()=>setLoading(false));return()=>c.abort();},[fixture,retry]);
 // Only the sources that sent a story are offered. A pick that a refresh no longer returns reads as every source.
 const sources=useMemo(()=>hotSources(data?.items??[]),[data]);
 const source:HotSource|null=sources.find(s=>s.name===sourceName)?.source??null;
 const {inWindow,visible}=useMemo(()=>filterHot(data?.items??[],{maxAgeHours:WINDOWS[windowKey],source,showAll}),[data,windowKey,source,showAll]);
 const viral=useMemo(()=>(data?.viral??[]).filter(v=>v.age_hours<=WINDOWS[windowKey]),[data,windowKey]);
 // Twenty at a time with a way to see the rest; the old list stopped at 20 with no word about what was left out.
 const viralPage=usePaged(viral,20,windowKey);
 // The story list was every story at once: 262 cards and 47,782 px on a phone. The ranking puts the good fits first,
 // so the first page is the part worth reading and the rest is one press away.
 const storyPage=usePaged(visible,STORY_PAGE,windowKey+'|'+sourceName+'|'+showAll);
 async function refresh(){
  if(busy)return;setBusy(true);setError(null);
  try{
   const body=await api<{run?:HotRun|null;youtube?:{status:string;reason:string|null;units_run:number;stored:number}|null}>('/api/hot',{method:'POST'},'The refresh');
   if(!body.run)throw new Error('The refresh finished without a run record, so nothing new is shown. Try again.');
   const run=body.run;const failed=run.results.filter(s=>s.error).length;
   toast(`Fetched ${run.stored} items from ${run.results.length-failed} of ${run.results.length} feeds · Jev scored ${run.scored} new, ${run.cached} already scored, ${run.remaining} waiting · $${run.cost_usd.toFixed(4)}`+(run.jev_error?` · ${plainKeys(run.jev_error)}`:'')+(body.youtube?` · YouTube: ${body.youtube.status==='not_due'?'not due yet':body.youtube.units_run?`${body.youtube.stored} Shorts for ${body.youtube.units_run} units`:plainKeys(body.youtube.reason??body.youtube.status)}`:''));
   setData(await loadHot());
  }catch(e){setError(failureText(e,'The refresh failed.'));}
  finally{setBusy(false);}
 }
 if(fixture)return <Card className="cp-notice"><Dot color="var(--cw-gold)"/>Hot now needs live data; the sample has none.</Card>;
 const run=data?.health?.run??null,broken=run?.results.filter(s=>s.error)??[];
 // Three different things, counted apart: judged a good fit, not judged under the current question yet, judged a poor fit.
 const fits=inWindow.filter(x=>x.shown).length,waiting=inWindow.filter(x=>x.waiting).length,below=inWindow.length-fits-waiting;
 return <>
  <div className="cw-hot-controls">
   <Segments items={Object.keys(WINDOWS)} value={windowKey} onChange={setWindowKey} label="Time window"/>
   {sources.length>1&&<Segments items={[ALL_SOURCES,...sources.map(s=>s.name)]} value={source?sourceName:ALL_SOURCES} onChange={setSourceName} label="Story source"/>}
   <button className="cw-button cw-primary" onClick={refresh} disabled={busy}>{busy?'Refreshing…':'Refresh'}</button>
   {data&&!data.jev_configured&&<span className="cw-pill cw-hot-trouble-pill" title="The AI labeller is not connected here, so new stories are stored but not scored. Settings &amp; sources has the details.">Jev not connected</span>}
   <Info label="About Hot now">Jev, the AI labeller, judges these stories; it does not find them. They come free every hour from Hacker News, Reddit, Google News and new GitHub repos, ranked by how fast each is moving times Jev’s short-video score.</Info>
  </div>
  {error&&<Notice onRetry={data?undefined:()=>{setLoading(true);setRetry(n=>n+1);}} onDismiss={()=>setError(null)}>{error}</Notice>}
  {loading?<Card className="cw-loading" aria-busy="true"><Empty>Loading the stories and videos…</Empty></Card>:data&&<>
   <div className="cw-hot-cols">
    <Card className="cw-hot-stories">
     <div className="cw-listhead"><h2 className="cw-card-title">Stories</h2>{(below>0||showAll)&&<Segments items={['Good fits','All']} value={showAll?'All':'Good fits'} onChange={v=>setShowAll(v==='All')} label="Fit"/>}</div>
   <div className="cw-hot-stats"><span><strong>{fits}</strong> good fits</span><span><strong>{waiting}</strong> waiting for Jev</span><span><strong>{below}</strong> below the cut</span><Info label="About these counts">Fetched {inWindow.length} stories in this window; last refresh {ago(run?.at,data.now)}{run?`. Last run cost $${run.cost_usd.toFixed(4)} for ${run.scored} Jev calls${run.remaining?`, ${run.remaining} still waiting overall`:''}.`:'.'} Stories waiting for Jev are listed after the good fits, ranked by momentum until scored.</Info></div>
   <section className="cw-hot-list" aria-label="Hot stories">{storyPage.shown.map(x=><HotItemCard key={x.id} item={x}/>)}</section>
    {storyPage.more}
   {!visible.length&&<Empty>{inWindow.length?`All ${below} stories are below the fit cut.`:source?`No ${SOURCE_NAMES[source]} stories in this window.`:'No stories in this window yet. Press Refresh.'}</Empty>}
    </Card>
    <section className="cw-hot-right" aria-label="Viral videos">
     <div className="cp-card-heading cw-hot-viralhead"><CardTitle eyebrow={`${views(data.viral_min_views)}+ VIEWS · LAST ${windowKey.toUpperCase()}`} title="Viral videos"/>
      <Info label="About viral videos">Videos at {number(data.viral_min_views)}+ views published in this window, from your posts, your watchlist, discovered posts and YouTube Shorts search, fastest views per hour first. {data.youtube.configured?`YouTube search runs every ${data.youtube.every_hours}h, last ${ago(data.youtube.health?.last_run_at??undefined,data.now)}, ${data.youtube.units_today===null?`units used today unknown (today's counter could not be read), cap ${number(data.youtube.daily_unit_cap)}`:`${number(data.youtube.units_today)} of ${number(data.youtube.daily_unit_cap)} units used today`}.`:plainKeys(data.youtube.message??'')}</Info></div>
    {!data.youtube.configured?<p className="cw-hot-trouble" title={plainKeys(data.youtube.message??'')}>YouTube search is off: {plainKeys(data.youtube.message??'no reason given')}</p>:data.youtube.health?.reason?<p className="cw-hot-trouble" title={data.youtube.health.reason}>YouTube issue: {data.youtube.health.reason}</p>:null}
     {viral.length?<div className="cw-vgrid cw-hot-vgrid">{viralPage.shown.map(v=><ViralCard key={v.id} v={v} flat={viralPage.shown.length>6}/>)}</div>:<Card className="cp-padded"><Empty>{`No video at ${number(data.viral_min_views)}+ views in the last ${windowKey} yet.`}</Empty></Card>}{viralPage.more}
    </section>
   </div>
   <Card className="cp-padded cw-hot-blowing"><div className="cp-card-heading"><CardTitle eyebrow="FROM YOUR WATCHLIST" title="Blowing up in your niche"/>
    <Info label="About this list">Competitor posts from the last 48 hours already in your scrapes, at or above that creator’s usual views and ranked by how far above. The multiple is the one the Competitors page shows.</Info></div>
    {data.blowing.length?data.blowing.map(b=><OutRow key={b.id} url={b.url}>
     <span className="cw-hot-blow-main"><span className="cw-hot-meta"><Dot platform={asPlatform(b.platform)}/>{b.creator} · {age(b.age_hours)} · {number(b.views)} views</span><span className="cw-ellipsis">“{b.hook}”</span></span>
     <span className="cw-hot-blow-num"><b className={b.times!==null&&b.times>=1?'cw-green':''}>{multiple(b.times)}</b><small>{b.times!==null?`their usual ${number(b.usual)} · ${number(b.pace)}/h`:`${number(b.pace)}/h · too few past posts`}</small></span>
    </OutRow>):<Empty>None from the last 48 hours.</Empty>}
   </Card>
   {broken.length>0&&<div className="cw-hot-troubles">{feedTrouble(broken).map(line=><p className="cw-hot-trouble" key={line} title={line}>{line}</p>)}</div>}
  </>}
 </>;
}
