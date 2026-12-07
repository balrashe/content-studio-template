'use client';
import {zoneDay} from '@/lib/window';
import {STALE_WHY,staleAccounts} from '@/lib/content-workspace/stale';
import {useMemo,useState} from 'react';
import Link from 'next/link';
import type {ContentPost,CreatorAccount} from '@/lib/content-workspace/model';
import {BREAKOUT,creatorView,sortCreatorPosts,type CreatorSort} from '@/lib/content-workspace/creator';
import {Avatar,Card,CardTitle,Dot,Empty,OpenButton,PostIdentity,Segments,THEIR_USUAL_HINT,dateLabel,multiple,number,platformNames,usePaged} from './ui';
import {WinTable} from './wins';
import './creator.css';

const SORTS:[CreatorSort,string][]=[['multiple','Vs their usual'],['views','Views'],['date','Newest']];
/** A row's multiple is against their usual when that post went out, which is not the all-time usual in the header. */
const USUAL_THEN_HINT=THEIR_USUAL_HINT+' That is their usual when the post went out, so it can differ from the all-time usual in the header.';
/** Calendar days in studio time, not 24-hour blocks: a post from yesterday evening read "Nov 13 · today" on Nov 14. */
export const ago=(now:string,at:string)=>{const noon=(v:string)=>Date.parse(zoneDay(v)+'T12:00:00Z'),d=Math.max(0,Math.round((noon(now)-noon(at))/86400000));return d===0?'today':d===1?'yesterday':`${d} days ago`;};
export const IDEA_ONLY_REASON='You study this creator for ideas, not to remake: their posts never become candidates or film-list items.';

/** One creator: who they are, what a normal post of theirs gets, their breakouts, what wins for them, and every post. */
export function CreatorPage({creator,posts,accounts,days,now,fixture,onOpen}:{creator:string;posts:ContentPost[];accounts?:CreatorAccount[];days:number;now:string;fixture:boolean;onOpen:(p:ContentPost)=>void}){
 const [sort,setSort]=useState<CreatorSort>('multiple');
 const view=useMemo(()=>creatorView(posts,accounts,creator,days,now),[posts,accounts,creator,days,now]);
 const sorted=useMemo(()=>view?sortCreatorPosts(view.posts,sort):[],[view,sort]);
 const paged=usePaged(sorted,25,sort+creator);
 if(!view)return null;
 const stale=fixture?[]:staleAccounts({accounts,posts,now}).filter(s=>s.creator===view.creator);
 const latest=view.posts.reduce<string|null>((best,p)=>Number.isFinite(Date.parse(p.publishedAt))&&(best===null||p.publishedAt>best)?p.publishedAt:best,null);
 const back=<Link className="cw-link" href={fixture?'/competitors?fixture=handoff':'/competitors'}>← Every competitor</Link>;
 return <>
  {back}
  <Card className="cw-creator-head">
   <div className="cw-creator-who"><Avatar creator={view.creator}/><div><h2>{view.creator}</h2><p className="cw-creator-handles">{view.handles.map(h=><span key={h.platform+h.handle}><Dot platform={h.platform}/>{h.url?<a href={h.url} target="_blank" rel="noopener noreferrer">@{h.handle} on {platformNames[h.platform]} ↗</a>:<>@{h.handle} on {platformNames[h.platform]} · no profile link recorded</>}</span>)}</p></div></div>
   <div className="cw-creator-pills">{view.tier!==null?<span className="cw-pill" title="Tier 1 is collected daily, tier 2 in the weekly pass">Tier {view.tier} · {view.tier===1?'collected daily':'collected weekly'}</span>:<span className="cw-pill">Tier not recorded</span>}{view.ideaOnly&&<span className="cw-pill cw-pill-research">Research only</span>}</div>
   {view.ideaOnly&&<p className="cw-creator-note" role="note"><strong>Research only.</strong> {IDEA_ONLY_REASON}</p>}
   <div className="cw-creator-stats"><div><span className="cw-eyebrow">POSTS TRACKED</span><strong>{number(view.tracked)}</strong><small>all time</small></div>{view.typical.map(t=><div key={t.platform}><span className="cw-eyebrow"><Dot platform={t.platform}/>USUAL VIEWS · {platformNames[t.platform].toUpperCase()} · ALL TIME</span><strong>{number(t.median===null?null:Math.round(t.median))}</strong><small>{t.median===null?'no measured posts yet, so unknown':`median of ${t.measured} measured post${t.measured===1?'':'s'}, paid left out`}</small></div>)}{latest&&<div><span className="cw-eyebrow">LATEST POST</span><strong>{dateLabel(latest)}</strong><small>{ago(now,latest)}</small></div>}</div>
   <p className="cw-creator-note cw-creator-usual-note">Usual views above is the median over all their tracked posts on that platform. Each post below is compared with their usual on the day it went out (the median of the 12 posts before it), so a post at exactly the usual above can still read below or above 1.0x.</p>
  </Card>
  {stale.length>0&&<div className="cw-stale-notice" role="note"><strong>Nothing new from {view.creator} for {stale.map(s=>`${s.days} days on ${platformNames[s.platform]}`).join(', ')}.</strong> {STALE_WHY}</div>}
  <Card className="cp-padded"><CardTitle eyebrow={`BREAKOUTS · ${days===1?'TODAY':`LAST ${days} DAYS`}`} title={`Posts at ${BREAKOUT}× their usual or more`}/>
   {view.breakouts.map(p=><CreatorRow key={p.id} post={p} onOpen={onOpen}/>)}
   {!view.breakouts.length&&<Empty>No breakouts in this window. {view.tracked?(days>=30?'30 days is the longest window.':'Try a longer window above.'):'No posts have been collected for them yet.'}</Empty>}
  </Card>
  <div className="cw-two-col cw-wins-grid">
   <WinTable eyebrow="WHAT WINS FOR THEM · FORMATS · ALL TIME" title="Their formats" rows={view.formats} onOpen={onOpen} you={false}/>
   <WinTable eyebrow="WHAT WINS FOR THEM · TOPICS · ALL TIME" title="Their topics" rows={view.topics} onOpen={onOpen} you={false}/>
  </div>
  <Card><div className="cp-table-title cw-row-between"><strong>Every tracked post · {view.posts.length}</strong><Segments compact label="Sort posts" items={SORTS.map(s=>s[1])} value={SORTS.find(s=>s[0]===sort)![1]} onChange={v=>setSort(SORTS.find(s=>s[1]===v)![0])}/></div>
   {paged.shown.map(p=><CreatorRow key={p.id} post={p} onOpen={onOpen}/>)}
   {paged.more}
   {!view.posts.length&&<Empty>No posts collected for {view.creator} yet. A new source fills in after its next scheduled scrape.</Empty>}
   <div className="cw-footer-strip">Their usual is the median of the 12 measured, unpaid posts on that account before the post, so it is the usual at the time. Posts with no view count or too little history are listed last, as unknown, not zero.</div>
  </Card>
 </>;
}

function CreatorRow({post:p,onOpen}:{post:ContentPost;onOpen:(p:ContentPost)=>void}){
 return <div className="cw-creator-row"><PostIdentity post={p}/><span className="cw-table-date">{dateLabel(p.publishedAt)}</span><span className={'cw-number-right'+(p.views===null?' cw-unknown':'')}>{number(p.views)}<small> views</small></span><span className="cw-creator-multiple" title={USUAL_THEN_HINT}>{p.sponsored?'paid, set aside':p.multiple===null?'usual unknown':<><strong>{multiple(p.multiple)}</strong> their usual {number(p.baseline)}</>}</span><OpenButton post={p} onOpen={onOpen}/></div>;
}
