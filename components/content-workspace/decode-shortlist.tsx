'use client';
import {useMemo,useState,type ReactNode} from 'react';
import {api,failureText} from '@/lib/client-api';
import type {ContentPost,LinkLookup} from '@/lib/content-workspace/model';
import {shortlist,trackedCreators,isFresh,DEFAULT_FRESH_DAYS,FRESH_WINDOWS,MIN_CREATOR_VIDEOS,type ShortlistInput,type ShortlistRow} from '@/lib/content-workspace/shortlist';
import {topicCounts,topicKeyOf,topicName,type DecodeTopic,type TopicKey} from '@/lib/content-workspace/decode';
import {plainKeys} from '@/lib/content-workspace/copy';
import {chipOf,coverMatches,COVER_FILTERS,type CoverFilter,type CoverView} from '@/lib/cover-view';
import {ago,compact,percent,ratio} from '@/lib/format';
import {Card,CardTitle,Dot,Empty,Notice,Thumb,ViewsPill,platformNames,usePaged,useToast} from './ui';
import {NicheMark,type NicheActions,type NicheSubject} from './niche-feedback';
import {Info} from './info';
import {QuickActions} from './quick-actions';
import type {Book} from '@/lib/niche-feedback';

/**
 * The Decode shortlist: the outside videos (and, in the All view, competitor videos) Jev's screen kept, ordered by
 * views, likes and recency, with the deep answers beside each. Buying is your click and nothing else: the Sweep
 * button buys one Instagram keyword sweep after the owner confirms the quoted price, and Transcribe buys one script through
 * the existing link lookup. Nothing on this card spends on load.
 */
/** How far back the shortlist can reach (its widest window). The server returns 31 days (config/decode-outside.json window_days) and the finder keeps reels up to 30 days old (max_age_days). */
export const SHORTLIST_DAYS=30;
/** What a row needs to take the owner's niche answer: the verdicts as the page holds them, the writer, and how a video becomes a subject. */
export type NicheTools={book:Book;actions:NicheActions;subjectOf:(p:ContentPost)=>NicheSubject};
export type FinderStatus={enabled:boolean;switchedOn:boolean;ready:boolean;keywords:string[];reelsPerKeyword:number;everyDays:number;
 estimate:{keywords:number;reels:number;runs:number;total_usd:number;sweeps_per_month:number;month_usd:number;monthly_cap_usd:number};
 month:{reserved_usd:number|null;usage_usd:number|null};
 last:{status:string;at:string;stored:number;refreshed:number;returned:number;reason:string|null;reserved_usd:number;usage_usd:number|null;dropped:{error:number;unreadable:number;too_old:number;paid:number;duplicate:number}|null}|null};
/** What the page can say about wide discovery (app/api/decode/route.ts). `last` is the terms the latest sweep or run of that search used. */
type RotationLast={at:string;terms:{term:string;group:'niche'|'wide'}[]}|null;
type WideSearch={niche:number;wide:number;perSweep:number;share:number;last:RotationLast};
export type WideStatus={on:boolean;paid:{instagram:boolean;tiktok:boolean};instagram:WideSearch;tiktok:WideSearch};
type SweepAnswer={finder:{status:string;reason:string|null;stored:number;refreshed:number;returned:number;reserved_usd:number};labels:{labeled:number;remaining:number}|null};
type Item=ShortlistInput&{post:ContentPost};

export const HOOKS:Record<string,string>={enemy_kill:'Attacks a habit',identity_mirror:'Describes the viewer',tutorial_promise:'Promises a how-to',secret_list:'Secret list',news_drop:'News drop',question:'Opens on a question',story:'Personal story',result_first:'Result first',warning:'Warning',none:'No clear hook'};
export const DROPS:Record<string,string>={hook_0_3s:'Slow first 3 seconds',mid_slump:'Sags in the middle',soft_cta:'Weak ending',none:'No weak point'};
const money=(n:number|null|undefined)=>n===null||n===undefined?'unknown':'$'+n.toFixed(2);
export const transcribable=(p:ContentPost)=>!!p.outside&&!!p.url&&(p.platform==='Instagram'||p.platform==='TikTok');

/**
 * A one-line way into the outside shortlist, shown on the Competitors view, which is where Decode opens. The shortlist
 * lives on Outside and All, so without this the owner lands on a page that never mentions it, and when too few
 * competitor videos are labelled to rank anything that page looks empty. `why` is the plain reason nothing is ranked,
 * or null when competitors do rank and this is only a signpost.
 */
export function ShortlistPointer({kept,unsure,total,why,onOpen}:{kept:number;unsure:number;total:number;why:string|null;onOpen:()=>void}){
 if(!total)return null;
 const found=kept?`${kept} outside ${kept===1?'video':'videos'} kept${unsure?`, ${unsure} unsure`:''}`:`${total} outside ${total===1?'video':'videos'} collected, none kept yet`;
 return <div className="dc-pointer" role="status">
  <span className="dc-pill">{found}</span>
  <button type="button" className="cw-button cw-small cw-primary" onClick={onOpen}>Open Outside</button>
  <Info label="About the Outside shortlist"><p>{why?`Nothing is ranked for competitors here. ${why} `:''}The shortlist of creators you do not follow yet is on the Outside view.</p></Info>
 </div>;
}

/**
 * What the owner can do to one outside video: buy its script through the link lookup, or take its creator out of the feed. The state lives
 * in the page (one `busy`, one `error`), so the Inspector's buttons and the shortlist's sweep button disable each other and a failure is
 * said beside the button that caused it. Nothing here runs on load; each function is one deliberate press.
 */
export type OutsideActions=ReturnType<typeof useOutsideActions>;
export function useOutsideActions({lookup,onOpen,onChanged}:{lookup?:(url:string)=>Promise<LinkLookup>;onOpen:(post:ContentPost)=>void;onChanged:()=>void}){
 const toast=useToast();
 const [busy,setBusy]=useState<string|null>(null),[error,setError]=useState<string|null>(null);
 async function transcribe(p:ContentPost){
  if(!lookup||!p.url||busy)return;
  setBusy('t:'+p.id);setError(null);
  try{
   const r=await lookup(p.url);
   if(r.post){toast(r.source==='bought'?'Script bought and saved. Opening it again is free.':'Already saved, nothing was charged.');onOpen(r.post);}
   else setError(r.reason??'Nothing came back for that video.');
  }catch(e){setError(failureText(e,'The script was not bought.'));}
  finally{setBusy(null);}
 }
 async function creatorAction(action:'remove'|'restore',platform:string,creator:string){
  if(busy)return;
  setBusy(action+':'+creator);setError(null);
  try{await api('/api/decode',{method:'POST',json:{action,platform,creator}},action==='remove'?'Removing the creator':'Restoring the creator');toast(action==='remove'?`${creator} removed from the outside feed. Restore them below any time.`:`${creator} is back in the outside feed.`);onChanged();}
  catch(e){setError(failureText(e,'That did not save.'));}
  finally{setBusy(null);}
 }
 return {busy,setBusy,error,setError,transcribe,creatorAction,canBuy:!!lookup};
}

/** The cover label of a shortlisted video, by the outside video id behind its `outside:` card id. A watchlist video has none, so it shows no chip. */
export const coverOf=(covers:Record<string,CoverView>|undefined,p:{id:string;outside?:unknown})=>p.outside?covers?.[p.id.slice('outside:'.length)]??null:null;

export function DecodeShortlist({posts,now,live,seen,finder,removed,deepPending,jevConfigured,lookup,niche,info,topic='niche',wide=null,covers,acts:given,selectedId=null,onPick,onOpen,onChanged}:{
 /** What each outside video's cover looks like (lib/jev-cover.ts), by video id. Absent or empty: no chips and no filter. */
 covers?:Record<string,CoverView>;
 /** The page's buy and remove actions, shared with the Inspector. Absent: the card keeps its own. */
 acts?:OutsideActions;
 /** Ids of the videos this viewer already opened. Inside an age band they go after the ones he has not (lib/content-workspace/shortlist.ts). */
 seen?:ReadonlySet<string>;
 /** The video the Inspector is showing, marked on its card. */
 selectedId?:string|null;
 /** "any" shows the topic filter, each card's topic and remake fit, and ranks by remake fit too; "niche" is the shortlist as it always was. */
 topic?:DecodeTopic;
 /** Whether wide collection is on; null when the server does not say (an older one). */
 wide?:WideStatus|null;
 /** The owner's niche controls; absent in the sample preview. */
 niche?:NicheTools;
 /** The outside and competitor videos of the current view and window, already adapted to the page's post shape. */
 posts:ContentPost[];now:string;live:boolean;finder:FinderStatus|null;removed:{platform:string;creator:string}[];
 /** Outside videos still waiting for Jev, as the server counted them; null when not known. */
 deepPending:number|null;jevConfigured:boolean;lookup?:(url:string)=>Promise<LinkLookup>;
 /** More explanation for the card's "i": what the page's counts rest on, supplied by the page. */
 info?:ReactNode;
 onPick:(post:ContentPost)=>void;onOpen:(post:ContentPost)=>void;onChanged:()=>void}){
 const toast=useToast();
 const all=useMemo<Item[]>(()=>posts.filter(p=>!p.own&&!p.sponsored).map(p=>({id:p.id,creator:p.creator,platform:p.platform,views:p.views,likes:p.likes,publishedAt:p.publishedAt,screen:p.deep?.screen.verdict??(p.nicheOwner?.verdict==='out'?'dropped':null),remakeFit:topic==='any'?p.wide?.remake_fit??null:null,post:p})),[posts,topic]);
 // A sweep's failure is said here, by the sweep button; a failed buy or removal is said in the Inspector, by its button.
 const [showUnsure,setShowUnsure]=useState(false),[confirming,setConfirming]=useState(false),[error,setError]=useState<string|null>(null),[topicPick,setTopicPick]=useState<TopicKey|null>(null);
 const own=useOutsideActions({lookup,onOpen,onChanged}),acts=given??own,{busy,setBusy}=acts;
 // Videos posted in the last `freshDays` days, newest bands first: the owner asked to be shown new videos, not the biggest old ones.
 const [freshDays,setFreshDays]=useState<number>(DEFAULT_FRESH_DAYS);
 const items=useMemo(()=>all.filter(i=>isFresh(i.publishedAt,now,freshDays)),[all,now,freshDays]);
 const list=useMemo(()=>shortlist(all,now,{fresh:true,seen,within:v=>isFresh(v.publishedAt,now,freshDays)}),[all,now,freshDays,seen]);
 // Creators and their usual rest on every stored video, whatever its age: a creator found two weeks ago is still tracked.
 const creators=useMemo(()=>trackedCreators(all.filter(i=>i.post.outside)),[all]);
 const ownerOut=items.filter(i=>i.post.nicheOwner?.verdict==='out').length;
 const shown=showUnsure?[...list.kept,...list.unsure]:list.kept;
 // The topic pills (Any topic only) count what is shown, so a pill's number is what pressing it leaves.
 const pills=useMemo(()=>topic==='any'?topicCounts(shown.map(r=>r.video.post)):[],[topic,shown]);
 const pick=topic==='any'&&topicPick&&pills.some(x=>x.key===topicPick)?topicPick:null;
 const topicRows=pick?shown.filter(r=>topicKeyOf(r.video.post)===pick):shown;
 // The cover filter keeps "All" as the default, which hides nothing; it appears only once some shown video has a cover label.
 const [coverPick,setCoverPick]=useState<CoverFilter>('all');
 const labelled=useMemo(()=>topicRows.some(r=>chipOf(coverOf(covers,r.video.post))),[topicRows,covers]);
 const rows=coverPick==='all'?topicRows:topicRows.filter(r=>coverMatches(coverPick,coverOf(covers,r.video.post)));
 const page=usePaged(rows,12,showUnsure+':'+pick+':'+coverPick),creatorPage=usePaged(creators,10);

 async function sweep(){
  if(!finder||busy)return;
  setBusy('sweep');setError(null);
  try{
   const r=await api<SweepAnswer>('/api/decode',{method:'POST',json:{action:'sweep',max_usd:finder.estimate.total_usd}},'Sweeping Instagram');
   const f=r.finder;
   toast(f.status==='succeeded'||f.status==='partial'?`Sweep done: ${f.stored} new ${f.stored===1?'reel':'reels'}, ${f.refreshed} refreshed, up to ${money(f.reserved_usd)} reserved.${r.labels?` Jev checked ${r.labels.labeled}; ${r.labels.remaining} wait for the hourly job.`:''}${f.reason?' '+plainKeys(f.reason):''}`:plainKeys(f.reason??'Nothing was swept or charged.'));
   onChanged();
  }catch(e){setError(failureText(e,'The sweep did not run. Nothing was charged.'));}
  finally{setBusy(null);setConfirming(false);}
 }
 const e=finder?.estimate;
 const sweepLine=!finder?null:!finder.enabled?'The Instagram keyword sweep is turned off in the app settings file.'
  :!finder.ready?`The Instagram keyword sweep is switched off, so no new reels are searched. Turned on, a sweep is ${e!.reels} reels across ${e!.keywords} searches for up to ${money(e!.total_usd)}, every ${finder.everyDays} days: at most ${money(e!.month_usd)} a month.`
  :`A sweep searches ${e!.keywords} keywords ${wide?.on?`taken in turn from ${wide.instagram.niche} niche and ${wide.instagram.wide} wide terms, about ${Math.round(wide.instagram.share*100)}% wide${wide.instagram.last?` (the last sweep used ${wide.instagram.last.terms.map(t=>t.term).join(', ')}`+')':''}`:`(${finder.keywords.join(', ')})`}, ${finder.reelsPerKeyword} reels each, for up to ${money(e!.total_usd)}. It also runs by itself every ${finder.everyDays} days. This month: ${money(finder.month.reserved_usd)} reserved of ${money(e!.monthly_cap_usd)}.`;
 const last=finder?.last;
 return <Card className="dc-section dc-shortlist cw-bare">
  <div className="dc-head"><div className="dc-title"><CardTitle title="Shortlist"/><Info label="About the shortlist">
   <p>Only videos posted in the last 7, 14 or 30 days are listed (14 by default; the 7d, 14d and 30d buttons change it, the page window above does not). They are ordered newest first in bands of 3, 7 and 14 days, and inside a band by views, how many viewers liked it, and how recent it is; one you already opened goes after the unopened ones of its band. A video with no posting date is never listed as new. Jev read each caption{' '}(and the cover image when one was fresh) and kept only videos about AI or tech, in English, with a person talking, that are not skits. Jev cannot watch a video or hear it: “Transcribe” buys the real script for one video, about half a cent, only when you press it.</p>
   {sweepLine&&<p>{sweepLine}{last?` Last sweep ${ago(last.at,now)}: ${last.status}, ${last.returned} returned, ${last.stored} new${last.dropped?`, ${last.dropped.too_old} too old, ${last.dropped.paid} paid, ${last.dropped.error+last.dropped.unreadable} unreadable`:''}${last.usage_usd!==null?`, Apify reported ${money(last.usage_usd)}`:''}.`:''}</p>}
   {topic==='any'&&<p>Any topic: Jev also names each video’s topic and how well its format and hook could be remade as a video about AI tools, building with AI or security by one person talking to the camera (remake fit, a probability from the caption, never from watching the video). Videos are ranked by views, likes and recency, nudged up or down by remake fit. A video without these answers is shown as unlabelled, not guessed. {wide?.on?`Wide collection is on: searches rotate between your niche terms and wide ones, the same number of terms and the same price as before${wide.paid.instagram||wide.paid.tiktok?'':', and no paid search is switched on yet, so only the free YouTube searches bring wide videos'}${wide.tiktok.last?`. The last TikTok run used ${wide.tiktok.last.terms.map(t=>'#'+t.term).join(', ')}`:''}.`:'Wide collection is off, so every search still uses only the niche terms and nothing new is asked of Jev.'}</p>}
   {!jevConfigured&&<p>Jev, the AI labeller, is not connected here, so new videos are not being checked and stay under “not checked yet”. Settings &amp; sources has the details.</p>}
   <p>{list.dropped} left out by the checks{ownerOut?` (${ownerOut} you said not your niche)`:''}. {list.unchecked} not checked yet{deepPending?` (${deepPending} waiting for the hourly job)`:''}.</p>
   {(creators.length>0||removed.length>0)&&<p>Creators are picked up automatically as their videos are swept; nothing extra is bought for them. A creator’s usual appears once {MIN_CREATOR_VIDEOS+1} of their videos are stored. Remove one and their videos leave this page and are not stored again.</p>}
   {info}
  </Info></div>
   {live&&finder?.ready&&<div className="dc-tools">{confirming
    ?<><span className="dc-confirm">Buy up to {e!.reels} reels for up to {money(e!.total_usd)}?</span><button className="cw-button cw-small cw-primary" onClick={()=>void sweep()} disabled={!!busy}>{busy==='sweep'?'Sweeping, about a minute…':'Confirm sweep'}</button><button className="cw-button cw-small" onClick={()=>setConfirming(false)} disabled={!!busy}>Cancel</button></>
    :<button className="cw-button cw-small" onClick={()=>setConfirming(true)} disabled={!!busy}>Sweep Instagram now · up to {money(e!.total_usd)}</button>}</div>}
  </div>
  {error&&<Notice onDismiss={()=>setError(null)}>{plainKeys(error)}</Notice>}
  <div className="dc-tools dc-counts">
   <div className="cw-segments" role="group" aria-label="Posted within">{FRESH_WINDOWS.map(d=><button key={d} aria-pressed={freshDays===d} onClick={()=>setFreshDays(d)}>{d}d</button>)}</div>
   <span className="dc-count"><b>{list.kept.length}</b> kept</span>
   <button className="cw-button cw-small" aria-pressed={showUnsure} onClick={()=>setShowUnsure(!showUnsure)} disabled={!list.unsure.length} title="Jev could not settle one of the checks from the caption alone, most often whether a person is talking">{showUnsure?'Hide':'Show'} {list.unsure.length} unsure</button>
   <span className="dc-count"><b>{list.dropped}</b> left out</span>
   <span className="dc-count"><b>{list.unchecked}</b> not checked yet</span>
   {!jevConfigured&&<span className="dc-pill dc-pill-watch">Jev not connected</span>}
   {topic==='any'&&wide&&!wide.on&&<span className="dc-pill dc-pill-watch">Wide collection is off</span>}
   {topic==='any'&&wide?.on&&!wide.paid.instagram&&!wide.paid.tiktok&&<span className="dc-pill">Wide collection: free searches only</span>}
  </div>
  {pills.length>0&&<div className="cw-segments" role="group" aria-label="Topic">
   <button aria-pressed={pick===null} onClick={()=>setTopicPick(null)}>All<small>{shown.length}</small></button>
   {pills.map(x=><button key={x.key} aria-pressed={pick===x.key} onClick={()=>setTopicPick(pick===x.key?null:x.key)}>{x.label}<small>{x.count}</small></button>)}
  </div>}
  {(labelled||coverPick!=='all')&&<div className="cw-segments" role="group" aria-label="Cover">{COVER_FILTERS.map(f=><button key={f.key} aria-pressed={coverPick===f.key} onClick={()=>setCoverPick(f.key)}>{f.label}</button>)}</div>}
  {page.shown.length?<><div className="cw-vgrid dc-vgrid">{page.shown.map(r=><Line key={r.video.id} row={r} now={now} flat={page.shown.length>8} any={topic==='any'} selected={selectedId===r.video.post.id} cover={chipOf(coverOf(covers,r.video.post))} onPick={onPick}/>)}</div>{page.more}</>
   :<Empty>{items.length?'Nothing has passed the checks yet.':all.length?`No outside video was posted in the last ${freshDays} days. ${all.length} older ${all.length===1?'video is':'videos are'} in the last ${SHORTLIST_DAYS} days.`:`No outside video from the last ${SHORTLIST_DAYS} days yet.`}</Empty>}
  {(creators.length>0||removed.length>0)&&<details className="dc-creators"><summary>{creators.length} outside {creators.length===1?'creator':'creators'} found{removed.length?`, ${removed.length} removed`:''}</summary>
   {creators.length>0&&<div className="dc-table"><table><thead><tr><th>Creator</th><th className="r">Videos</th><th className="r">Passed</th><th className="r">Best views</th><th className="r">Usual</th><th><span className="sr-only">Actions</span></th></tr></thead>
    <tbody>{creatorPage.shown.map(c=><tr key={c.platform+c.creator}><td><Dot platform={c.platform as ContentPost['platform']}/> {c.creator}</td><td className="r">{c.videos}</td><td className="r">{c.kept}</td><td className="r">{compact(c.top)}</td><td className="r">{c.usual===null?<small>not enough videos yet</small>:compact(c.usual)}</td><td><span className="dc-tools">{niche&&<NicheMark subject={{platform:c.platform,creator:c.creator}} book={niche.book} actions={niche.actions} creatorOnly live={live}/>}{live&&<button className="cw-button cw-small" disabled={!!busy} onClick={()=>void acts.creatorAction('remove',c.platform,c.creator)}>Remove</button>}</span></td></tr>)}</tbody></table></div>}
   {creatorPage.more}
   {removed.length>0&&<p className="dc-removed">Removed: {removed.map(c=><span key={c.platform+c.creator}>{c.creator} ({platformNames[c.platform as ContentPost['platform']]??c.platform}) {live&&<button className="cw-button cw-small" disabled={!!busy} onClick={()=>void acts.creatorAction('restore',c.platform,c.creator)}>Restore</button>} </span>)}</p>}
  </details>}
 </Card>;
}

/**
 * One shortlisted video as a card: picture, views, how it did against its creator's usual, and a few quiet lines. A missing like count, a
 * missing usual and an unchecked hook are said in words, never as 0. Pressing the card shows the video in the Inspector, which holds the
 * buttons (Transcribe with its price, Watch, Remove, In niche or not).
 */
function Line({row,now,flat,any,selected,cover=null,onPick}:{row:ShortlistRow<Item>;now:string;flat:boolean;any:boolean;selected:boolean;
 /** The cover chip text, or null: a video with no label shows no chip. */
 cover?:string|null;onPick:(p:ContentPost)=>void}){
 const p=row.video.post,d=p.deep,unsure=d?.screen.verdict==='unsure',usual=row.usual.multiple??(p.outside?null:p.multiple);
 return <article className={'cw-card cw-vcard dc-vcard'+(flat?' cw-flat':'')+(selected?' dc-selected':'')} data-selected={selected||undefined} onClick={()=>onPick(p)}>
  <div className="cw-vmedia"><Thumb id={p.id} src={p.thumbnail} platform={p.platform} url={p.url} alt={p.hook||p.creator}><ViewsPill>{compact(p.views)}</ViewsPill>{usual!==null&&<span className="cw-vtop cw-mult" data-tone={usual>=3?undefined:'neutral'}>{ratio(usual)}</span>}<span className="cw-vdot"><Dot platform={p.platform}/></span>{cover&&<span className="dc-cover">{cover}</span>}</Thumb><QuickActions url={p.url} label={p.hook||p.creator} onDetails={()=>onPick(p)}/></div>
  <div className="cw-vbody">
   <span className="cw-vmeta"><span className="cw-ellipsis">{p.creator}{p.outside?' · '+p.outside.foundBy:' · on your watchlist'}</span><span>{ago(p.publishedAt,now)}</span></span>
   <button type="button" className="cw-vtitle dc-row-pick" aria-pressed={selected} onClick={e=>{e.stopPropagation();onPick(p);}} aria-label={`Show ${p.creator}'s video in the inspector`}>{p.hook.slice(0,90)||'No caption collected'}</button>
   <span className="cw-vmeta">{row.rank.likeRate===null?<small>likes unknown</small>:<span>{`${percent(row.rank.likeRate,1)} liked`}</span>}{usual===null&&<small title={`A usual needs ${MIN_CREATOR_VIDEOS} other stored videos from this creator; ${row.usual.others} so far.`}>no usual yet</small>}{d&&<span>{`audience ${percent(d.owner_relevance)}`}</span>}</span>
   {any&&<span className="cw-vmeta"><span>{p.wide?topicName(topicKeyOf(p)):<small>no topic label yet</small>}</span>{p.wide?<span title="How well this video's format and hook could be remade as a video about AI tools, building with AI or security by one person talking to the camera. Jev's guess from the caption.">{`remake fit ${percent(p.wide.remake_fit)}`}</span>:<small>remake fit unknown</small>}</span>}
   <span className="cw-vmeta">{d?<>{HOOKS[d.hook_type]??d.hook_type} · {d.dropoff_risk&&d.dropoff_risk!=='cannot_tell'?DROPS[d.dropoff_risk]??d.dropoff_risk:'Drop-off: needs a transcript'}</>:<small>not checked</small>}{unsure&&<small>{`not sure: ${d!.screen.reasons.join(', ')}`}</small>}</span>
  </div>
 </article>;
}
