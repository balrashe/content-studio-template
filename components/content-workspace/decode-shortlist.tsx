'use client';
import {useMemo,useState} from 'react';
import {api,failureText} from '@/lib/client-api';
import type {ContentPost,LinkLookup} from '@/lib/content-workspace/model';
import {shortlist,trackedCreators,MIN_CREATOR_VIDEOS,type ShortlistInput,type ShortlistRow} from '@/lib/content-workspace/shortlist';
import {plainKeys} from '@/lib/content-workspace/copy';
import {ago,compact,percent,ratio} from '@/lib/format';
import {Card,CardTitle,Dot,Empty,Notice,platformNames,usePaged,useToast} from './ui';
import {NicheMark,type NicheActions,type NicheSubject} from './niche-feedback';
import type {Book} from '@/lib/niche-feedback';

/**
 * The Decode shortlist: the outside videos (and, in the All view, competitor videos) Jev's screen kept, ordered by
 * views, likes and recency, with the deep answers beside each. Buying is your click and nothing else: the Sweep
 * button buys one Instagram keyword sweep after the owner confirms the quoted price, and Transcribe buys one script through
 * the existing link lookup. Nothing on this card spends on load.
 */
/** How far back the shortlist reads. The finder keeps reels up to 60 days old (lib/decode-finder.ts max_age_days), so the card must reach as far. */
export const SHORTLIST_DAYS=60;
/** What a row needs to take your niche answer: the verdicts as the page holds them, the writer, and how a video becomes a subject. */
export type NicheTools={book:Book;actions:NicheActions;subjectOf:(p:ContentPost)=>NicheSubject};
export type FinderStatus={enabled:boolean;switchedOn:boolean;ready:boolean;keywords:string[];reelsPerKeyword:number;everyDays:number;
 estimate:{keywords:number;reels:number;runs:number;total_usd:number;sweeps_per_month:number;month_usd:number;monthly_cap_usd:number};
 month:{reserved_usd:number|null;usage_usd:number|null};
 last:{status:string;at:string;stored:number;refreshed:number;returned:number;reason:string|null;reserved_usd:number;usage_usd:number|null;dropped:{error:number;unreadable:number;too_old:number;paid:number;duplicate:number}|null}|null};
type SweepAnswer={finder:{status:string;reason:string|null;stored:number;refreshed:number;returned:number;reserved_usd:number};labels:{labeled:number;remaining:number}|null};
type Item=ShortlistInput&{post:ContentPost};

const HOOKS:Record<string,string>={enemy_kill:'Attacks a habit',identity_mirror:'Describes the viewer',tutorial_promise:'Promises a how-to',secret_list:'Secret list',news_drop:'News drop',question:'Opens on a question',story:'Personal story',result_first:'Result first',warning:'Warning',none:'No clear hook'};
const DROPS:Record<string,string>={hook_0_3s:'Slow first 3 seconds',mid_slump:'Sags in the middle',soft_cta:'Weak ending',none:'No weak point'};
const money=(n:number|null|undefined)=>n===null||n===undefined?'unknown':'$'+n.toFixed(2);
const transcribable=(p:ContentPost)=>!!p.outside&&!!p.url&&(p.platform==='Instagram'||p.platform==='TikTok');

/**
 * A one-line way into the outside shortlist, shown on the Competitors view, which is where Decode opens. The shortlist
 * lives on Outside and All, so without this the owner lands on a page that never mentions it, and when too few
 * competitor videos are labelled to rank anything that page looks empty. `why` is the plain reason nothing is ranked,
 * or null when competitors do rank and this is only a signpost.
 */
export function ShortlistPointer({kept,unsure,total,why,onOpen}:{kept:number;unsure:number;total:number;why:string|null;onOpen:()=>void}){
 if(!total)return null;
 const found=kept?`${kept} outside ${kept===1?'video':'videos'} Jev kept${unsure?`, ${unsure} more it was not sure about`:''}`:`${total} outside ${total===1?'video':'videos'} collected, none kept by Jev yet`;
 return <div className="dc-notice dc-notice-info dc-pointer" role="status">
  <b>{why?'Nothing is ranked for competitors here':'What is working for creators you do not follow yet'}</b>
  {why&&<span>{why}</span>}
  <span>{found}. The shortlist is on the Outside view.</span>
  <button type="button" className="cw-button cw-small cw-primary" onClick={onOpen}>Open the outside shortlist</button>
 </div>;
}

export function DecodeShortlist({posts,now,live,finder,removed,deepPending,jevConfigured,lookup,niche,onPick,onOpen,onChanged}:{
 /** Your niche controls; absent in the sample preview. */
 niche?:NicheTools;
 /** The outside and competitor videos of the current view and window, already adapted to the page's post shape. */
 posts:ContentPost[];now:string;live:boolean;finder:FinderStatus|null;removed:{platform:string;creator:string}[];
 /** Outside videos still waiting for Jev, as the server counted them; null when not known. */
 deepPending:number|null;jevConfigured:boolean;lookup?:(url:string)=>Promise<LinkLookup>;
 onPick:(post:ContentPost)=>void;onOpen:(post:ContentPost)=>void;onChanged:()=>void}){
 const toast=useToast();
 const items=useMemo<Item[]>(()=>posts.filter(p=>!p.own&&!p.sponsored).map(p=>({id:p.id,creator:p.creator,platform:p.platform,views:p.views,likes:p.likes,publishedAt:p.publishedAt,screen:p.deep?.screen.verdict??(p.nicheOwner?.verdict==='out'?'dropped':null),post:p})),[posts]);
 const list=useMemo(()=>shortlist(items,now),[items,now]);
 const creators=useMemo(()=>trackedCreators(items.filter(i=>i.post.outside)),[items]);
 const [showUnsure,setShowUnsure]=useState(false),[confirming,setConfirming]=useState(false),[busy,setBusy]=useState<string|null>(null),[error,setError]=useState<string|null>(null);
 const ownerOut=items.filter(i=>i.post.nicheOwner?.verdict==='out').length;
 const rows=showUnsure?[...list.kept,...list.unsure]:list.kept;
 const page=usePaged(rows,12,showUnsure),creatorPage=usePaged(creators,10);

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

 const e=finder?.estimate;
 const sweepLine=!finder?null:!finder.enabled?'The Instagram keyword sweep is turned off in the app settings file.'
  :!finder.ready?`The Instagram keyword sweep is switched off, so no new reels are searched. Turned on, a sweep is ${e!.reels} reels across ${e!.keywords} searches for up to ${money(e!.total_usd)}, every ${finder.everyDays} days: at most ${money(e!.month_usd)} a month.`
  :`A sweep searches ${e!.keywords} keywords (${finder.keywords.join(', ')}), ${finder.reelsPerKeyword} reels each, for up to ${money(e!.total_usd)}. It also runs by itself every ${finder.everyDays} days. This month: ${money(finder.month.reserved_usd)} reserved of ${money(e!.monthly_cap_usd)}.`;
 const last=finder?.last;
 return <Card className="dc-section dc-shortlist">
  <div className="dc-head"><CardTitle eyebrow="THE SHORTLIST · OUTSIDE YOUR WATCHLIST" title="What is working for creators you do not follow yet"/>
   {live&&finder?.ready&&<div className="dc-tools">{confirming
    ?<><span className="dc-confirm">Buy up to {e!.reels} reels for up to {money(e!.total_usd)}?</span><button className="cw-button cw-small cw-primary" onClick={()=>void sweep()} disabled={!!busy}>{busy==='sweep'?'Sweeping, about a minute…':'Confirm sweep'}</button><button className="cw-button cw-small" onClick={()=>setConfirming(false)} disabled={!!busy}>Cancel</button></>
    :<button className="cw-button cw-small" onClick={()=>setConfirming(true)} disabled={!!busy}>Sweep Instagram now · up to {money(e!.total_usd)}</button>}</div>}
  </div>
  <p className="dc-note">Ranked by views, how many viewers liked it, and how recent it is. It reads the last 60 days, whatever window is picked above. Jev read each caption{' '}(and the cover image when one was fresh) and kept only videos about AI or tech, in English, with a person talking, that are not skits. Jev cannot watch a video or hear it: “Transcribe” buys the real script for one video, about half a cent, only when you press it.</p>
  {sweepLine&&<p className="dc-note">{sweepLine}{last?` Last sweep ${ago(last.at,now)}: ${last.status}, ${last.returned} returned, ${last.stored} new${last.dropped?`, ${last.dropped.too_old} too old, ${last.dropped.paid} paid, ${last.dropped.error+last.dropped.unreadable} unreadable`:''}${last.usage_usd!==null?`, Apify reported ${money(last.usage_usd)}`:''}.`:''}</p>}
  {error&&<Notice onDismiss={()=>setError(null)}>{plainKeys(error)}</Notice>}
  {!jevConfigured&&<p className="dc-note">Jev, the AI labeller, is not connected here, so new videos are not being checked and stay under “not checked yet”. Settings &amp; sources has the details.</p>}
  <div className="dc-tools">
   <span className="dc-count"><b>{list.kept.length}</b> kept</span>
   <button className="cw-button cw-small" aria-pressed={showUnsure} onClick={()=>setShowUnsure(!showUnsure)} disabled={!list.unsure.length} title="Jev could not settle one of the checks from the caption alone, most often whether a person is talking">{showUnsure?'Hide':'Show'} {list.unsure.length} Jev was not sure about</button>
   <span className="dc-count">{list.dropped} left out by the checks{ownerOut?` (${ownerOut} you said not your niche)`:''}</span>
   <span className="dc-count">{list.unchecked} not checked yet{deepPending?` (${deepPending} waiting for the hourly job)`:''}</span>
  </div>
  {page.shown.length?<><p className="dc-scroll-hint">Swipe the table sideways for more columns.</p><div className="dc-table"><table><thead><tr><th>#</th><th>Video</th><th className="r dc-med">Views</th><th className="r">Liked it</th><th className="r">Posted</th><th className="r">Vs their usual</th><th>Hook</th><th className="r">For your audience</th><th>Actions</th></tr></thead>
   <tbody>{page.shown.map((r,i)=><Line key={r.video.id} row={r} n={i+1} now={now} busy={busy} niche={niche} canBuy={live&&!!lookup} onPick={onPick} onOpen={onOpen} onTranscribe={transcribe} onRemove={p=>void creatorAction('remove',p.platform,p.creator)}/>)}</tbody></table></div>{page.more}</>
   :<Empty>{items.length?'No video in this view has passed the checks yet. Videos wait here until Jev has read them.':'No outside video from the last 60 days yet. A sweep, the Format radar and the Hot now search fill this list.'}</Empty>}
  {(creators.length>0||removed.length>0)&&<details className="dc-creators"><summary>{creators.length} outside {creators.length===1?'creator':'creators'} found{removed.length?`, ${removed.length} removed`:''}</summary>
   <p className="dc-note">Creators are picked up automatically as their videos are swept; nothing extra is bought for them. A creator’s usual appears once {MIN_CREATOR_VIDEOS+1} of their videos are stored. Remove one and their videos leave this page and are not stored again.</p>
   {creators.length>0&&<div className="dc-table"><table><thead><tr><th>Creator</th><th className="r">Videos stored</th><th className="r">Passed the checks</th><th className="r">Best views</th><th className="r">Usual views</th><th>Actions</th></tr></thead>
    <tbody>{creatorPage.shown.map(c=><tr key={c.platform+c.creator}><td><Dot platform={c.platform as ContentPost['platform']}/> {c.creator}</td><td className="r">{c.videos}</td><td className="r">{c.kept}</td><td className="r">{compact(c.top)}</td><td className="r">{c.usual===null?<small>not enough videos yet</small>:compact(c.usual)}</td><td><span className="dc-tools">{niche&&<NicheMark subject={{platform:c.platform,creator:c.creator}} book={niche.book} actions={niche.actions} creatorOnly live={live}/>}{live&&<button className="cw-button cw-small" disabled={!!busy} onClick={()=>void creatorAction('remove',c.platform,c.creator)}>Remove</button>}</span></td></tr>)}</tbody></table></div>}
   {creatorPage.more}
   {removed.length>0&&<p className="dc-removed">Removed: {removed.map(c=><span key={c.platform+c.creator}>{c.creator} ({platformNames[c.platform as ContentPost['platform']]??c.platform}) {live&&<button className="cw-button cw-small" disabled={!!busy} onClick={()=>void creatorAction('restore',c.platform,c.creator)}>Restore</button>} </span>)}</p>}
  </details>}
 </Card>;
}

function Line({row,n,now,busy,canBuy,niche,onPick,onOpen,onTranscribe,onRemove}:{row:ShortlistRow<Item>;n:number;now:string;busy:string|null;canBuy:boolean;niche?:NicheTools;onPick:(p:ContentPost)=>void;onOpen:(p:ContentPost)=>void;onTranscribe:(p:ContentPost)=>void;onRemove:(p:ContentPost)=>void}){
 const p=row.video.post,d=p.deep,unsure=d?.screen.verdict==='unsure';
 const stop=(fn:()=>void)=>(e:React.MouseEvent)=>{e.stopPropagation();fn();};
 return <tr onClick={()=>onPick(p)}>
  <td className="r">{n}</td>
  <td><button type="button" className="dc-row-pick" onClick={stop(()=>onPick(p))} aria-label={`Show ${p.creator}'s video in the panel`}>{p.hook.slice(0,90)||'No caption collected'}</button><small><Dot platform={p.platform}/> {p.creator}{p.outside?' · '+p.outside.foundBy:' · on your watchlist'}{unsure?' · not sure: '+d!.screen.reasons.join(', '):''}</small></td>
  <td className="r dc-med">{compact(p.views)}</td>
  <td className="r">{row.rank.likeRate===null?<small>likes unknown</small>:percent(row.rank.likeRate,1)}</td>
  <td className="r">{ago(p.publishedAt,now)}</td>
  <td className="r">{row.usual.multiple===null?<small title={`A usual needs ${MIN_CREATOR_VIDEOS} other stored videos from this creator; ${row.usual.others} so far.`}>{p.outside?'no usual yet':ratio(p.multiple)}</small>:ratio(row.usual.multiple)}</td>
  <td>{d?<>{HOOKS[d.hook_type]??d.hook_type}<small>{d.dropoff_risk&&d.dropoff_risk!=='cannot_tell'?DROPS[d.dropoff_risk]??d.dropoff_risk:'Drop-off: needs a transcript'}</small></>:<small>not checked</small>}</td>
  <td className="r">{d?percent(d.owner_relevance):'—'}</td>
  <td><span className="dc-tools">{p.outside
   ?<>{canBuy&&transcribable(p)&&<button className="cw-button cw-small" disabled={!!busy} onClick={stop(()=>onTranscribe(p))} title="Buys this video's script through the link lookup, about half a cent. A video already looked up is free.">{busy==='t:'+p.id?'Buying…':'Transcribe · about ½¢'}</button>}{canBuy&&<button className="cw-button cw-small" disabled={!!busy} onClick={stop(()=>onRemove(p))} title="Take this creator out of the outside feed">Remove creator</button>}</>
   :<button className="cw-button cw-small" onClick={stop(()=>onOpen(p))}>Open</button>}
   {niche&&<span onClick={e=>e.stopPropagation()}><NicheMark subject={niche.subjectOf(p)} book={niche.book} actions={niche.actions}/></span>}
   {p.url&&<a className="cw-button cw-small" href={p.url} target="_blank" rel="noopener noreferrer" onClick={e=>e.stopPropagation()}>Watch ↗</a>}</span></td>
 </tr>;
}
