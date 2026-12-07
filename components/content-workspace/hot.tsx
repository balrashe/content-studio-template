'use client';
import {useEffect,useMemo,useState} from 'react';
import {plainKeys} from '@/lib/content-workspace/copy';
import type {Blowing,HotCard,HotRun,HotSource,ViralVideo} from '@/lib/hot-now';
import type {YoutubeHealth} from '@/lib/youtube-search';
import {SOURCE_NAMES,feedTrouble,filterHot,hotSources} from '@/lib/hot-now';
import {Card,CardTitle,Dot,Empty,Notice,Segments,asPlatform,multiple,number,usePaged,useToast} from './ui';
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

const loadHot=(signal?:AbortSignal)=>api<HotPayload>('/api/hot',{signal},'Loading Hot now');

function HotItemCard({item}:{item:HotCard}){
 return <article className="cw-hot-item">
  <div className="cw-hot-meta"><Dot color={sourceColor[item.source]}/><span>{item.source==='reddit'?item.channel:SOURCE_NAMES[item.source]}</span><span>·</span><span>{age(item.age_hours)}</span>
   {item.score!==null&&<><span>·</span><span>{number(item.score)} {item.source==='github'?'stars':'pts'}</span></>}
   {item.comments!==null&&<><span>·</span><span>{number(item.comments)} comments</span></>}</div>
  <a className="cw-hot-title" href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a>
  <p className="cw-hot-why">{item.why}</p>
  {item.also&&item.also.length>0&&<p className="cw-hot-also">Also on {item.also.map((a,i)=><span key={a.url+i}>{i>0&&', '}<a href={a.discussion_url??a.url} target="_blank" rel="noopener noreferrer">{a.source==='reddit'?a.channel:a.publisher??SOURCE_NAMES[a.source]}</a></span>)}</p>}
  <div className="cw-hot-foot">
   {item.jev?<><span className="cw-pill">Short video {pct(item.jev.short_video)}</span><span className="cw-pill">In niche {pct(item.jev.in_niche)}</span>{item.theme&&<span className="cw-pill">{item.theme}</span>}</>:<span className="cw-pill cw-hot-unscored">{item.score_state==='old'?'Scored under the old question, waiting to be re-scored':'Not scored by Jev yet'} · ranked by momentum only</span>}
   {item.discussion_url&&item.discussion_url!==item.url&&<a className="cw-hot-link" href={item.discussion_url} target="_blank" rel="noopener noreferrer">Discussion ↗</a>}
   <a className="cw-hot-link" href={item.url} target="_blank" rel="noopener noreferrer">Open ↗</a>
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
 if(fixture)return <Card className="cp-notice"><Dot color="var(--cw-gold)"/>Hot now reads live feeds, so the sample preview has nothing to show here.</Card>;
 const run=data?.health?.run??null,broken=run?.results.filter(s=>s.error)??[];
 // Three different things, counted apart: judged a good fit, not judged under the current question yet, judged a poor fit.
 const fits=inWindow.filter(x=>x.shown).length,waiting=inWindow.filter(x=>x.waiting).length,below=inWindow.length-fits-waiting;
 return <>
  <div className="cw-hot-controls">
   <Segments items={Object.keys(WINDOWS)} value={windowKey} onChange={setWindowKey} label="Time window"/>
   {sources.length>1&&<Segments items={[ALL_SOURCES,...sources.map(s=>s.name)]} value={source?sourceName:ALL_SOURCES} onChange={setSourceName} label="Story source"/>}
   {(below>0||showAll)&&<button className="cw-button" aria-pressed={showAll} onClick={()=>setShowAll(!showAll)}>{showAll?'Hide poor fits':`Show ${below} below the fit cut`}</button>}
   <button className="cw-button cw-primary" onClick={refresh} disabled={busy}>{busy?'Refreshing…':'Refresh'}</button>
  </div>
  <Card className="cp-notice cw-hot-notice"><Dot color="var(--cw-gold)"/><span>Jev, the AI labeller, judges these stories; it does not find them. Every hour the dashboard reads Hacker News, Reddit, Google News and new GitHub repos for free. Jev reads only each headline and snippet and scores whether it is in your niche and would make a good short video, once per story. Sorted by how fast each story is moving against its own source, times Jev’s short-video score. {data&&!data.jev_configured?'The AI labeller is not connected here (no key), so new stories are stored but not scored. Settings & sources has the details.':''}</span></Card>
  {error&&<Notice onRetry={data?undefined:()=>{setLoading(true);setRetry(n=>n+1);}} onDismiss={()=>setError(null)}>{error}</Notice>}
  {loading?<Card className="cw-loading" aria-busy="true"><Empty>Loading the stories and videos…</Empty></Card>:data&&<>
   <Card className="cp-padded cw-hot-viral"><CardTitle eyebrow={`${views(data.viral_min_views)}+ VIEWS · LAST ${windowKey.toUpperCase()}`} title="Viral videos"/>
    <p className="cw-hot-sub">Every video at {number(data.viral_min_views)}+ views published in this window, from your posts, your watchlist, discovered posts and the YouTube Shorts search, fastest views per hour first.{' '}
     {data.youtube.configured?`YouTube search runs every ${data.youtube.every_hours}h, last ${ago(data.youtube.health?.last_run_at??undefined,data.now)}, ${data.youtube.units_today===null?`units used today unknown (today's counter could not be read), cap ${number(data.youtube.daily_unit_cap)}`:`${number(data.youtube.units_today)} of ${number(data.youtube.daily_unit_cap)} units used today`}.`:<strong>{plainKeys(data.youtube.message??'')}</strong>}
     {data.youtube.configured&&data.youtube.health?.reason?` Last YouTube issue: ${data.youtube.health.reason}`:''}</p>
    {viral.length?viralPage.shown.map(v=><OutRow key={v.id} url={v.url}>
     <span className="cw-hot-blow-main"><span className="cw-hot-meta"><Dot platform={asPlatform(v.platform)}/>{v.creator} · {kindLabel[v.kind]} · {age(v.age_hours)}{v.fit!==null?` · Jev fit ${pct(v.fit)}`:''}{v.theme?` · ${v.theme}`:''}</span><span className="cw-ellipsis">{v.title}</span></span>
     <span className="cw-hot-blow-num"><b>{views(v.views)}</b><small>{number(v.per_hour)} views/h</small></span>
    </OutRow>):<Empty>{`No video at ${number(data.viral_min_views)}+ views in the last ${windowKey} yet.`}</Empty>}{viralPage.more}
   </Card>
   <div className="cp-summary"><strong>{fits}</strong> good fits{source?` from ${SOURCE_NAMES[source]}`:''} in the last {windowKey}{waiting?<> · <strong>{waiting}</strong> waiting for Jev, listed after the good fits and ranked by momentum until scored</>:null} · <strong>{below}</strong> below the fit cut · <strong>{inWindow.length}</strong> fetched · last refresh {ago(run?.at,data.now)}{run?` · last run cost $${run.cost_usd.toFixed(4)} for ${run.scored} Jev calls${run.remaining?`, ${run.remaining} still waiting overall`:''}`:''}</div>
   <section className="cw-hot-list" aria-label="Hot stories">{storyPage.shown.map(x=><HotItemCard key={x.id} item={x}/>)}</section>
   {storyPage.more}
   {!visible.length&&<Card className="cp-padded"><Empty>{inWindow.length?`Every story in this window was scored below Jev’s fit cut. Show ${below} below the fit cut to see them.`:source?`No ${SOURCE_NAMES[source]} stories in this window. Pick ${ALL_SOURCES} to see the rest.`:'No stories in this window yet. Press Refresh to fetch the feeds now.'}</Empty></Card>}
   <Card className="cp-padded cw-hot-blowing"><CardTitle eyebrow="FROM YOUR WATCHLIST" title="Blowing up in your niche"/>
    <p className="cw-hot-sub">Competitor posts from the last 48 hours already in your scrapes that are at or above that creator’s usual views, ranked by how far above. The multiple is the one the Competitors page shows. No new scraping.</p>
    {data.blowing.length?data.blowing.map(b=><OutRow key={b.id} url={b.url}>
     <span className="cw-hot-blow-main"><span className="cw-hot-meta"><Dot platform={asPlatform(b.platform)}/>{b.creator} · {age(b.age_hours)} · {number(b.views)} views</span><span className="cw-ellipsis">“{b.hook}”</span></span>
     <span className="cw-hot-blow-num"><b className={b.times!==null&&b.times>=1?'cw-green':''}>{multiple(b.times)}</b><small>{b.times!==null?`their usual ${number(b.usual)} · ${number(b.pace)}/h`:`${number(b.pace)}/h · too few past posts`}</small></span>
    </OutRow>):<Empty>No competitor posts from the last 48 hours in your stored scrapes.</Empty>}
   </Card>
   {broken.length>0&&<p className="cw-hot-sub">{feedTrouble(broken).join(' ')}</p>}
  </>}
 </>;
}
