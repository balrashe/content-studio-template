'use client';
import {useCallback,useEffect,useMemo,useState} from 'react';
import Link from 'next/link';
import type {FormatsHealth} from '@/lib/new-formats';
import type {FormatVideo,FormatsView} from '@/lib/new-formats-read';
import {LEFT_OUT,closeToNiche,igSweepLine,leftOutCount,leftOutWord,multipleWords,nextSweepNote,rowUnknowns,setupGaps,splitView,type CatchingOn,type LeftOutReason} from '@/lib/new-formats-rank';
import {plainKeys} from '@/lib/content-workspace/copy';
import {groupFormats,productionLabel} from '@/lib/production-formats';
import {NO_FORMAT_LABEL} from '@/lib/creative-formats';
import {Card,CardTitle,Dot,Empty,Notice,Segments,number,multiple,useToast} from './ui';
import {api,failureText} from '@/lib/client-api';
import {NicheMark,useNicheActions,type NicheActions} from './niche-feedback';
import {bookOf,type Book} from '@/lib/niche-feedback';
import {age,ago,compact,dateTime,percent} from '@/lib/format';
import './formats.css';

type Payload=FormatsView&{error?:string|null};
const load=(signal?:AbortSignal)=>api<Payload>('/api/formats',{signal},'Loading the format radar');
const PLATFORMS=['All platforms','Instagram','YouTube'];
/** How many breakouts show before "Show more": the page used to run past 12,000 px. */
export const FIRST_ROWS=15;
/** The waiting group is a queue, not the point of the page, so it starts shorter. */
export const WAITING_ROWS=6;
const money=(n:number)=>'$'+n.toFixed(2);
/** The words each platform uses for the same things, so a Reel is never called a Short. */
const termsOf=(v:FormatVideo)=>v.platform==='Instagram'?{one:'reel',many:'reels',who:'account',fans:'followers'}:{one:'Short',many:'Shorts',who:'channel',fans:'subscribers'};
/** Each platform is judged by its own thresholds; the stored account check already used them. */
const rulesOf=(v:FormatVideo,data:Payload)=>v.platform==='Instagram'?data.instagram.rules:data.rules;
type Rules=ReturnType<typeof rulesOf>;

/**
 * The reel against its own account, in words: never a bare multiple. "100x+" above 100, the usual and how many reels it
 * rests on beside it, "thin baseline" when that is few or small, and a plain sentence when there is no check.
 */
function usualText(v:FormatVideo):{main:string;sub:string|null}{
 const c=v.check,t=termsOf(v);
 if(c.state==='unchecked')return {main:`not checked against this ${t.who}'s usual yet`,sub:null};
 if(c.state==='no_history')return {main:'usual not known',sub:c.prior_n?`only ${c.prior_n} settled ${c.prior_n===1?t.one:t.many} to measure from`:`no settled ${t.many} were read for this ${t.who}`};
 return {main:`${multipleWords(c.multiple)} their usual`,sub:`their usual ${number(Math.round(c.baseline!))} from ${c.prior_n} ${t.many}`};
}
/** Decode's named formula for the reel, or the plain fact that it has none. `none` is an answer: it copies none of the watchlist's named formulas. */
const formulaText=(v:FormatVideo)=>!v.formula?'formula not labelled yet':v.formula.id==='none'?'no named formula':`formula: ${v.formula.label}`;
/** How it is made, from its own Jev question: "cannot tell" is said, and a reel never asked says so. */
const productionText=(v:FormatVideo)=>v.production?`made as ${productionLabel(v.production.format)}${v.production.format==='cannot_tell'?'':` (${percent(v.production.confidence)} sure)`}`:'how it is made not judged yet';
/** Why a breakout does or does not count, from the stored rule inputs, for the account chart. */
function ruleText(v:FormatVideo,rules:Rules):string{
 const t=termsOf(v),a=v.account;
 if(!a||a.baseline===null)return a?.reason??(v.platform==='Instagram'?'This account has not been checked yet: each sweep checks the accounts of the reels shown here first.':'The channel was not checked in this sweep.');
 const share=`${a.prior_cleared} of their last ${a.prior_n} settled ${t.many} also passed ${compact(a.bar)} views`;
 if(a.consistently_viral)return `${share}, more than ${percent(rules.viral_rule.max_prior_share)}: this ${t.who} goes viral often, so this spike says little about the format.`;
 const run=v.check.others_big?` It also had ${v.check.others_big} other big ${v.check.others_big===1?t.one:t.many} recently, so it may be on a run rather than a one-off.`:'';
 return (a.spike?`${share}: a breakout for them (${multiple(a.multiple)}, bar ${multiple(rules.viral_rule.min_multiple,0)}).`:`${share}, but at ${multiple(a.multiple)} it is under the ${multiple(rules.viral_rule.min_multiple,0)} breakout bar.`)+run;
}

/** The account's recent Shorts or Reels as bars, oldest to newest, the candidate in orange; a hidden count is a hatched bar. */
function SpikeChart({v}:{v:FormatVideo}){
 const t=termsOf(v);
 const recent=[...(v.account?.recent??[])].sort((a,b)=>Date.parse(a.published_at)-Date.parse(b.published_at)).slice(-20);
 if(!recent.length)return <p className="nf-note">No recent {t.many} were read for this {t.who}.</p>;
 const max=Math.max(1,...recent.map(r=>r.views??0),v.views??0);
 const base=v.account?.baseline??null;
 return <figure className="nf-chart-wrap"><div className="nf-chart" role="img" aria-label={`Views of ${v.channel}'s last ${recent.length} ${t.many}; this one has ${number(v.views)}${base!==null?`, their usual is ${number(base)}`:''}.`}>
  {base!==null&&<span className="nf-chart-base" style={{bottom:`${Math.min(100,base/max*100)}%`}} aria-hidden="true"/>}
  {recent.map(r=><span key={r.id} title={`${dateTime(r.published_at)} · ${r.views===null?'views hidden':number(r.views)+' views'}${r.paid?' · paid partnership, not counted in their usual':''}`} className={'nf-col'+(r.views===null?' nf-col-unknown':'')+(r.id===v.id?' nf-col-this':'')} style={{height:r.views===null?'100%':`${Math.max(2,r.views/max*100)}%`}}/>)}
 </div><figcaption className="nf-note">Last {recent.length} {t.many}, oldest left. Orange is this video{base!==null?'; the line is their usual':''}. Hatched bars hide their count.</figcaption></figure>;
}

/** Your niche controls for a row: the verdicts as the page holds them and the writer. */
type Tools={book:Book;actions:NicheActions;cut:number};
type Act={busy:boolean;onFilm:(v:FormatVideo)=>void;onDismiss:(v:FormatVideo)=>void;niche?:Tools};
/** A reel as a niche subject: the same video id Decode files it under, so a verdict given here shows there. */
const subjectOf=(v:FormatVideo)=>({platform:v.platform,creator:v.channel,videoId:'radar:'+v.id,caption:v.title,videoProb:v.in_niche,creatorProb:v.in_niche});
/** One reel: creator, caption opening, views against their usual, age, format tags, link and the two actions. Facts only. */
function ReelRow({v,rules,busy,onFilm,onDismiss,niche}:{v:FormatVideo;rules:Rules}&Act){
 const [open,setOpen]=useState(false);
 const t=termsOf(v),insta=v.platform==='Instagram',u=usualText(v),c=v.check;
 return <li className="nf-video">
  <div className="nf-video-main">
   <span className="nf-who"><Dot platform={v.platform}/>{insta?'@':''}{v.channel}</span>
   <a href={v.url} target="_blank" rel="noopener noreferrer" className="nf-video-title">{v.title}</a>
   <span className="cw-meta" title={v.answers?'Talking, English and who posts it decided by '+v.answers.decided_by:undefined}>{age(v.age_hours)} old · {formulaText(v)} · {productionText(v)}{rowUnknowns(v).map(x=>' · '+x).join('')}</span>
   <span className="nf-tags">{c.breakout&&<span className="nf-badge nf-badge-hot">BREAKOUT</span>}{c.thin&&<span className="nf-badge nf-badge-common" title="Their usual rests on fewer than 8 reels or under 2,000 views, so the multiple can be far too high.">THIN BASELINE</span>}
    {closeToNiche(v.in_niche,v.niche_owner,niche?.cut)&&<span className="cw-pill">{v.niche_owner?'In your niche (your call)':'Close to your niche'}</span>}{v.paid_partnership&&<span className="cw-pill">Paid partnership</span>}
    {v.novelty&&<span className={'nf-badge '+(v.novelty.shown_new?'nf-badge-new':'nf-badge-common')}>{v.novelty.label}</span>}</span>
   {v.novelty&&<p className="nf-why"><b>Why it is here:</b> {v.novelty.why}</p>}
   {c.others_big>0&&<span className="nf-note">Also had {c.others_big} other big {c.others_big===1?t.one:t.many} recently.</span>}
   {v.format_info?.how_to_use&&<p className="nf-idea">{v.format_info.how_to_use}</p>}
  </div>
  <div className="nf-video-num"><b>{compact(v.views)} views</b><small className={c.breakout?'cw-orange':''}>{u.main}</small>{u.sub&&<small>{u.sub}</small>}</div>
  <div className="nf-video-actions">
   <button type="button" className="cw-button cw-small" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?`Hide ${t.who}`:insta?'Account chart':'Channel chart'}</button>
   <button type="button" className="cw-button cw-small" disabled={busy} onClick={()=>onFilm(v)}>Add to film list</button>
   <button type="button" className="cw-button cw-small" disabled={busy} onClick={()=>onDismiss(v)}>Dismiss</button>
   {niche&&<NicheMark subject={subjectOf(v)} book={niche.book} actions={niche.actions}/>}
  </div>
  {open&&<div className="nf-detail"><p className="nf-note">{ruleText(v,rules)}</p><SpikeChart v={v}/>{v.format_info&&<p className="nf-note">In plain words: {v.format_info.summary}</p>}</div>}
 </li>;
}

/** What put a video in its left-out group, in the words of whoever decided: the labeller, its probability, and the cut it had to reach. */
function leftOutText(v:FormatVideo):string{
 if(v.niche_owner?.verdict==='out')return `You said ${v.niche_owner.scope==='video'?'this video':v.channel} is not your niche. Jev was not asked and nothing was bought for it. Press Not my niche again on the row to undo.`;
 const w=v.left_out_why;
 if(!w)return 'The stored answer that left it out is not available.';
 if(w.by==='claude')return `Claude's description says ${w.says}. Claude gives no probability.`;
 return w.confidence===null?`Jev says ${w.says}, with no stored probability.`:`Jev is ${percent(w.confidence)} sure ${w.says}. The radar leaves a video out when Jev is at least ${percent(w.cut)} sure.`;
}
/** A left-out video: who, the opening line, views, date, the link out and the exact reason with its probability. */
function LeftOutRow({v,busy,onFilm,onDismiss,niche}:{v:FormatVideo}&Act){
 return <li className="nf-video nf-left-row">
  <div className="nf-video-main">
   <span className="nf-who"><Dot platform={v.platform}/>{v.platform==='Instagram'?'@':''}{v.channel}{v.paid_partnership&&<span className="cw-pill">Paid partnership</span>}</span>
   <a href={v.url} target="_blank" rel="noopener noreferrer" className="nf-video-title">{v.title}</a>
   <span className="cw-meta">Posted {dateTime(v.published_at)} · {age(v.age_hours)} old</span>
   <p className="nf-why"><b>Left out:</b> {leftOutText(v)}</p>
  </div>
  <div className="nf-video-num"><b>{compact(v.views)} views</b></div>
  <div className="nf-video-actions"><a className="cw-button cw-small" href={v.url} target="_blank" rel="noopener noreferrer">Open on {v.platform}</a>
   <button type="button" className="cw-button cw-small" disabled={busy} onClick={()=>onFilm(v)}>Add to film list</button><button type="button" className="cw-button cw-small" disabled={busy} onClick={()=>onDismiss(v)}>Dismiss</button>{niche&&<NicheMark subject={subjectOf(v)} book={niche.book} actions={niche.actions}/>}</div></li>;
}

/** One Decode formula among the kept reels: how many reels and accounts, how they are made, and the reels themselves. */
function FormulaGroup({g}:{g:ReturnType<typeof groupFormats<FormatVideo>>['formulas'][number]}){
 return <li className="nf-catching"><b>{g.label}</b><span className="nf-note">{g.reels.length} {g.reels.length===1?'reel':'reels'} from {g.accounts} {g.accounts===1?'account':'accounts'} · made as {g.production.map(p=>`${p.label} ${p.count}`).join(', ')}</span>
  <ul>{g.reels.map(v=><li key={v.id}><a href={v.url} target="_blank" rel="noopener noreferrer">@{v.channel}: {v.title}</a> <small>{compact(v.views)} views</small></li>)}</ul></li>;
}

/** A format on two or more accounts inside a week, with its reels: no averaged headline number. */
function CatchingCard({f,byId}:{f:CatchingOn;byId:Map<string,FormatVideo>}){
 const reels=f.video_ids.map(id=>byId.get(id)).filter((v):v is FormatVideo=>!!v);
 return <li className="nf-catching"><b>{f.plain}</b><span className="nf-note">{f.accounts} accounts inside a week{f.rough?' · format from the AI labeller, rough':''}</span>
  <ul>{reels.map(v=><li key={v.id}><a href={v.url} target="_blank" rel="noopener noreferrer">@{v.channel}: {v.title}</a> <small>{compact(v.views)} views{v.check.state==='checked'?` · ${multipleWords(v.check.multiple)} their usual`:''}</small></li>)}</ul></li>;
}

/** The newer of the two platforms' last sweeps. */
function lastSweepText(h:FormatsHealth|null,now:string){
 const s=[h?.last_sweep,h?.instagram?.last_sweep].filter((x):x is NonNullable<typeof x>=>!!x).sort((a,b)=>Date.parse(b.at)-Date.parse(a.at))[0];if(!s)return 'never';
 return `${ago(s.at,now)} (${s.status})`;
}
/** Why the Instagram half will not run, in plain words, or null when it will. Never a setting's name. */
function instagramOffText(i:Payload['instagram']):string|null{
 if(!i.configured)return 'Instagram is turned off in the New formats settings file, so sweeps search YouTube only.';
 if(!i.switched_on)return 'Instagram is switched off, so sweeps search YouTube only and cost nothing.';
 if(!i.apify)return 'Instagram needs the Apify key, which is not connected, so sweeps search YouTube only.';
 return null;
}

export function NewFormats({fixture}:{fixture:boolean}){
 const [data,setData]=useState<Payload|null>(null),[error,setError]=useState<string|null>(null),[loading,setLoading]=useState(!fixture),[busy,setBusy]=useState(false),[retry,setRetry]=useState(0);
 const [platform,setPlatform]=useState('All platforms'),[nicheOnly,setNicheOnly]=useState(false),[withInstagram,setWithInstagram]=useState(true),[openReason,setOpenReason]=useState<LeftOutReason|null>(null),[showUnconfirmed,setShowUnconfirmed]=useState(false),[showAll,setShowAll]=useState(false),[showAllWaiting,setShowAllWaiting]=useState(false);
 const toast=useToast();
 useEffect(()=>{if(fixture)return;const c=new AbortController();load(c.signal).then(d=>{setData(d);setError(null);}).catch(e=>{if(!c.signal.aborted)setError(failureText(e,'The format radar could not be loaded.'));}).finally(()=>setLoading(false));return()=>c.abort();},[fixture,retry]);
 const reload=useCallback(async()=>setData(await load()),[]);
 // Your niche answers: your word beats Jev's, and the server applies it before this page reads (lib/niche-feedback.ts).
 const nicheCut=data?.niche.cut,book=useMemo(()=>bookOf(data?.niche.verdicts??[]),[data]),actions=useNicheActions(reload);
 const passes=useCallback((v:FormatVideo)=>(platform==='All platforms'||v.platform===platform)&&(!nicheOnly||closeToNiche(v.in_niche,v.niche_owner,nicheCut)),[platform,nicheOnly,nicheCut]);
 const byId=useMemo(()=>new Map((data?.videos??[]).map(v=>[v.id,v])),[data]);
 const view=useMemo(()=>splitView(data?.videos??[]),[data]);
 // Breakouts are only reels confirmed under the current questions AND measured against their account; everything still waiting for either check is its own group.
 const shown=view.breakouts.filter(passes),waiting=view.not_checked.filter(passes),unconfirmed=view.unsure.filter(passes),leftOut=view.left_out.filter(v=>platform==='All platforms'||v.platform===platform),openGroup=openReason?leftOut.filter(v=>v.gate.reason===openReason):[],leftReasons=LEFT_OUT.filter(r=>view.counts[r]>0);
 async function act(action:'sweep'|'film'|'dismiss',v?:FormatVideo){
  if(busy)return;setBusy(true);setError(null);
  try{
   if(action==='sweep'){
    // The quoted worst-case price goes back with the request: the server buys Instagram only for exactly that figure.
    const buy=!!data?.instagram.ready&&withInstagram;
    const body=await api<{health:FormatsHealth|null}>('/api/formats',{method:'POST',json:buy?{action:'sweep',instagram_max_usd:data!.instagram.estimate.total_usd}:{action:'sweep'}},'The sweep');
    const s=body.health?.last_attempt,l=body.health?.last_labels,ig=buy?body.health?.instagram?.last_attempt:null;
    const parts:string[]=[];
    if(s?.units_run)parts.push(`YouTube: ${s.swept} Shorts for ${s.units_run} free units, ${s.shortlisted} shortlisted`);
    if(ig)parts.push(ig.reserved_usd>0?`Instagram: ${ig.swept} reels, ${ig.shortlisted} shortlisted, ${ig.accounts_checked} account${ig.accounts_checked===1?'':'s'} checked, up to ${money(ig.reserved_usd)} reserved${ig.reason?' ('+plainKeys(ig.reason)+')':''}`:`Instagram: ${plainKeys(ig.reason??'nothing was searched.')}`);
    if(!parts.length)parts.push(s?plainKeys(s.reason??'Nothing was swept.'):'The sweep finished without a record.');
    else parts.push(`AI labeller checked ${(l?.jev.scored??0)+(ig?.jev?.scored??0)}, Claude described ${l?.haiku.described??0}`);
    toast(parts.join(' · '));
   }else if(action==='film'){await api('/api/formats',{method:'POST',json:{action:'film',id:v!.id}},'Adding to the film list');toast('Saved to your film list.');}
   else{await api('/api/formats',{method:'POST',json:{action:'dismiss',id:v!.id}},'Dismissing');toast('Dismissed. It will not come back in later sweeps.');}
   await reload();
  }catch(e){setError(failureText(e,'That did not work.'));}
  finally{setBusy(false);}
 }
 if(fixture)return <Card className="cp-notice"><Dot color="var(--cw-gold)"/>The format radar reads live Instagram and YouTube sweeps, so the sample preview has nothing to show here.</Card>;
 const h=data?.health??null,last=h?.last_sweep??null,labels=h?.last_labels??null;
 const ig=data?.instagram??null,igLast=h?.instagram?.last_sweep??null,igAttempt=h?.instagram?.last_attempt??null,igOff=ig?instagramOffText(ig):null;
 const canSweep=!!data&&(data.keys.youtube||!!ig?.ready),buying=!!ig?.ready&&withInstagram;
 // A missing key is said first, above everything: without it the page below is only empty boxes.
 const gaps=data?.keys?setupGaps(data.keys,!!ig?.ready):[];
 const acts:Act={busy,onFilm:(v:FormatVideo)=>act('film',v),onDismiss:(v:FormatVideo)=>act('dismiss',v),niche:data?{book,actions,cut:nicheCut??0.5}:undefined};
 const groups=groupFormats(view.shown.filter(passes),NO_FORMAT_LABEL,'Not labelled yet');
 const catching=(data?.catching_on??[]).filter(f=>f.video_ids.some(id=>{const v=byId.get(id);return !!v&&passes(v);}));
 const rows=showAll?shown:shown.slice(0,FIRST_ROWS),waitingRows=showAllWaiting?waiting:waiting.slice(0,WAITING_ROWS);
 return <div className="nf-page">
  {gaps.length>0&&<section className="nf-setup" role="status" aria-label="Setup not finished"><strong>Setup is not finished</strong><ul>{gaps.map(g=><li key={g.id}><b>{g.title}.</b> {g.effect}</li>)}</ul><p className="nf-note">How to add it: <Link href="/sources">Settings &amp; sources</Link> lists each connection under Technical details. Restart the app after adding a key, then press Sweep now.</p></section>}
  {error&&<Notice onRetry={data?undefined:()=>{setLoading(true);setRetry(n=>n+1);}} onDismiss={()=>setError(null)}>{error}</Notice>}
  {loading?<Card className="cw-loading" aria-busy="true"><Empty>Loading the last sweep…</Empty></Card>:data&&<>
   <Card className="nf-strip">
    <div><span className="cw-eyebrow">Swept</span><b>{last||igLast?number((last?.swept??0)+(igLast?.swept??0)):'—'}</b><small>{igLast?`${number(igLast.swept)} reels, ${number(last?.swept??0)} Shorts`:'Shorts last sweep'}</small></div>
    <div><span className="cw-eyebrow">Shown</span><b>{number(view.breakouts.length)}</b><small>of {number(data.videos.length)} kept in the last 30 days{view.not_checked.length?`, ${number(view.not_checked.length)} not checked yet`:''}</small></div>
    <div><span className="cw-eyebrow">Last sweep</span><b className="nf-small">{lastSweepText(h,data.now)}</b><small>{nextSweepNote(canSweep,data.schedule.next_sweep,dateTime)}</small></div>
    <div><span className="cw-eyebrow">YouTube units today</span><b className="nf-small">{data.units_today===null?'unknown':number(data.units_today)} / {number(data.daily_unit_cap)}</b><small>shared with Hot now</small></div>
    <div><span className="cw-eyebrow">Instagram this month</span><b className="nf-small">{ig!.month.reserved_usd===null?'unknown':money(ig!.month.reserved_usd)} / {money(ig!.budget.monthly_usd)}</b><small>{ig!.month.reserved_usd===null?ig!.month.reason:`reserved at worst case, resets ${dateTime(ig!.month.cycle.end)}`}</small></div>
    <div className="nf-sweep">
     <button type="button" className="cw-button cw-primary" onClick={()=>act('sweep')} disabled={busy||!canSweep} aria-busy={busy} title={canSweep?undefined:'No source can sweep yet: add the YouTube search key or switch Instagram on (see the top of this page).'}>{busy?'Working…':buying?`Sweep now · up to ${money(ig!.estimate.total_usd)}`:'Sweep now · free'}</button>
     {ig!.ready&&<label className="nf-check"><input type="checkbox" checked={withInstagram} disabled={busy} onChange={e=>setWithInstagram(e.target.checked)}/> Include Instagram</label>}
    </div>
   </Card>
   {ig!.ready?<p className="nf-note">{buying?`Pressing Sweep now can spend up to ${money(ig!.estimate.total_usd)} on Instagram: ${ig!.estimate.reels} reels under ${ig!.estimate.hashtags} hashtags (up to ${money(ig!.estimate.hashtag_usd)}), then the last ${ig!.rules.account_check.recent_uploads} reels of up to ${ig!.estimate.accounts} accounts (up to ${money(ig!.estimate.account_usd)}). Only what Instagram returns is charged. One sweep can never pass ${money(ig!.budget.per_sweep_usd)}, or the month ${money(ig!.budget.monthly_usd)}.`:'Instagram is left out of this sweep, so it searches YouTube only and costs nothing.'}{ig!.month.usage_usd!==null&&` Apify has reported ${money(ig!.month.usage_usd)} actually used this month.`}</p>
    :<p className="nf-note">{igOff}</p>}
   {igLast&&<p className="nf-note">Last Instagram sweep: {igSweepLine(igLast,ig!.languages)}</p>}
   {igAttempt&&igAttempt.reason&&ig!.ready&&<p className="nf-note">Last Instagram sweep note: {plainKeys(igAttempt.reason)}</p>}
   {labels&&(labels.jev.error||labels.haiku.error)&&data.keys.claude&&data.keys.jev&&<Notice kind="info">Last labelling issue: {plainKeys(labels.haiku.error??labels.jev.error??'')}</Notice>}
   {last?.reason&&<p className="nf-note">Last sweep note: {plainKeys(last.reason)}</p>}
   {!data.keys.claude&&data.videos.length>0&&<p className="nf-note nf-idea-note">Ideas for your own version appear once the Claude key is added.</p>}
   <div className="nf-controls">
    <Segments items={PLATFORMS} value={platform} onChange={setPlatform} label="Platform" compact/>
    <label className="nf-check"><input type="checkbox" checked={nicheOnly} onChange={e=>setNicheOnly(e.target.checked)}/> Close to my niche</label>
   </div>
   <p className="nf-note">Say “In my niche” or “Not my niche” on any reel or account under Your call. Your word beats Jev on this page and on Decode, a not-my-niche account is left out and not asked about again, and nothing is bought for it. Your verdicts, Jev&apos;s unsure list and the cut are on <Link href="/decode">Decode</Link>.</p>
   {actions.error&&<Notice onDismiss={actions.clearError}>{actions.error}</Notice>}
   <p className="nf-note nf-excluded">{data.excluded_formats.ids.length?`Formats you do not want: ${data.excluded_formats.labels.join(', ')}. A reel Jev is at least ${percent(0.6)} sure is made that way is left out of the list and counted below. To change this list, edit excluded_formats in the New formats settings file (config/new-formats.json); reload the page after.`:'No format is excluded. To leave some out, list them under excluded_formats in the New formats settings file (config/new-formats.json).'}{data.excluded_formats.ignored.length>0&&` Not recognised and ignored: ${data.excluded_formats.ignored.join(', ')}.`}</p>
   {leftReasons.length>0&&<div className="nf-note nf-left-out" role="group" aria-label="Left out of the radar">Left out of the radar:
    {leftReasons.map(r=><button key={r} type="button" className="cw-button cw-small nf-chip" aria-pressed={openReason===r} onClick={()=>setOpenReason(openReason===r?null:r)}>{leftOutCount(r,view.counts[r])}</button>)}
    <span>Open a group to see its videos and why each is there.</span></div>}
   {openReason&&<Card className="cp-padded"><CardTitle eyebrow="LEFT OUT" title={`${openGroup.length} ${leftOutWord(openReason)} ${openGroup.length===1?'video':'videos'} the radar left out`}/>
    <p className="nf-note">Stored, never paid for, and read-only: this is what the radar decided and the exact answer behind it, so you can judge whether the filter is right. Open the link to watch one. Dismiss stops it showing again; add it to the film list if the check got it wrong.</p>
    {openGroup.length?<ul className="nf-videos">{openGroup.map(v=><LeftOutRow key={v.id} v={v} {...acts}/>)}</ul>:<Empty>No video in this group matches the platform filter.</Empty>}
   </Card>}
   {groups.formulas.length>0&&<Card className="cp-padded"><CardTitle eyebrow="FORMATS IN THIS LIST" title={`${view.shown.filter(passes).length} ${view.shown.filter(passes).length===1?'reel':'reels'} listed, in ${groups.formulas.length} ${groups.formulas.length===1?'group':'groups'} by formula`}/>
    <p className="nf-note">Of the {number(data.videos.length)} reels kept in the last 30 days, {number(view.shown.length)} pass every check: in English, a person talking, from a creator rather than a brand, news or meme page, and not made in a format you excluded. The formula is the named script Decode uses for your watchlist; &quot;no named formula&quot; means it copies none of them. How it is made: {groups.production.map(p=>`${p.label} ${p.count}`).join(', ')}.</p>
    <ul className="nf-catching-list">{groups.formulas.map(g=><FormulaGroup key={g.key} g={g}/>)}</ul></Card>}
   {!last&&!igLast&&!data.videos.length?<Card className="cp-padded"><Empty>{canSweep?'No sweep has run yet. Press Sweep now, or wait for the next scheduled sweep.':'No sweep has run yet, and none can until the YouTube search key is added or Instagram is switched on (see the top of this page).'}</Empty></Card>
   :!data.videos.length?<Card className="cp-padded"><Empty>{`The last sweep read ${number(igLast?.swept??0)} reels and ${number(last?.swept??0)} Shorts, and none passed its bar from a creator outside your watchlist: ${compact(ig!.rules.shortlist.min_views)} views and ${number(ig!.rules.shortlist.min_views_per_hour)} an hour for a reel, ${compact(data.rules.shortlist.min_views)} and ${number(data.rules.shortlist.min_views_per_hour)} an hour for a Short.`}</Empty></Card>
   :<Card className="cp-padded nf-breakouts"><CardTitle eyebrow="BREAKOUTS" title={`${shown.length} talking ${shown.length===1?'reel':'reels'}, measured against each account's usual`}/>
    <p className="nf-note">Only reels the AI labeller confirmed, under its current questions, as a person talking to camera, in English, from a creator rather than a brand, news or meme page, made in a way Jev could tell and not in a format you excluded, and that were measured against their own account&apos;s usual. A thin baseline ranks lower. Reels still waiting for either check are listed under Not checked yet.</p>
    <p className="nf-note">{data.watchlist_builds?`Each reel says why it is here and whether it is a new format. "New to your watchlist" compares how the reel is built (a list, a ranking or comparison, or one idea) with the ${number(data.watchlist_builds.labelled)} of your ${number(data.watchlist_builds.posts)} watchlist videos from the last ${data.watchlist_builds.window_days} days that Jev has labelled; the radar's own hook and delivery labels have no counterpart there, so they are never compared. "Rising" needs a week of earlier radar history.`:'Your watchlist could not be read, so no reel is compared with it.'}</p>
    {shown.length?<ul className="nf-videos">{rows.map(v=><ReelRow key={v.id} v={v} rules={rulesOf(v,data)} {...acts}/>)}</ul>
     :<Empty>{view.breakouts.length?'No reel matches these filters.':'No reel is both confirmed as talking to camera in English and measured against its account yet.'+(view.not_checked.length?' The ones still waiting are listed under Not checked yet.':view.unsure.length?' The ones the labeller could not confirm are behind the button below.':'')}</Empty>}
    {shown.length>FIRST_ROWS&&<button type="button" className="cw-button cw-small" aria-expanded={showAll} onClick={()=>setShowAll(!showAll)}>{showAll?`Show the top ${FIRST_ROWS}`:`Show ${shown.length-FIRST_ROWS} more`}</button>}
   </Card>}
   {waiting.length>0&&<Card className="cp-padded nf-waiting"><CardTitle eyebrow="NOT CHECKED YET" title={`${waiting.length} ${waiting.length===1?'reel':'reels'} still waiting for a check`}/>
    <p className="nf-note">Not breakouts until they are checked. Some are confirmed as talking to camera but their account&apos;s usual has not been measured, which each sweep does for a few accounts. The rest wait for the AI labeller under its current questions, which asks a few each hour. Each row says which.</p>
    <ul className="nf-videos">{waitingRows.map(v=><ReelRow key={v.id} v={v} rules={rulesOf(v,data)} {...acts}/>)}</ul>
    {waiting.length>WAITING_ROWS&&<button type="button" className="cw-button cw-small" aria-expanded={showAllWaiting} onClick={()=>setShowAllWaiting(!showAllWaiting)}>{showAllWaiting?`Show the first ${WAITING_ROWS}`:`Show ${waiting.length-WAITING_ROWS} more`}</button>}
   </Card>}
   {catching.length>0&&<Card className="cp-padded"><CardTitle eyebrow="FORMATS CATCHING ON" title={`${catching.length} ${catching.length===1?'format':'formats'} on two or more accounts this week`}/>
    <ul className="nf-catching-list">{catching.map(f=><CatchingCard key={f.key} f={f} byId={byId}/>)}</ul></Card>}
   {view.unsure.length>0&&<p className="nf-note nf-left-out">Not confirmed as talking to camera in English: {view.unsure.length}. <button type="button" className="cw-button cw-small" aria-pressed={showUnconfirmed} onClick={()=>setShowUnconfirmed(!showUnconfirmed)}>{showUnconfirmed?'Hide them':`Show ${view.unsure.length} not confirmed`}</button></p>}
   {showUnconfirmed&&unconfirmed.length>0&&<Card className="cp-padded"><CardTitle eyebrow="NOT CONFIRMED" title={`${unconfirmed.length} ${unconfirmed.length===1?'reel':'reels'} the labeller could not confirm`}/>
    <p className="nf-note">Kept, not left out, but not shown above: the labeller was asked and could not tell whether a person talks to camera, or whether it is in English. It reads the caption, hashtags, sound and cover, never what is said.</p>
    <ul className="nf-videos">{unconfirmed.map(v=><ReelRow key={v.id} v={v} rules={rulesOf(v,data)} {...acts}/>)}</ul></Card>}
   {h&&<p className="nf-note">Since the last sweep: {h.used.jev} AI labeller and {h.used.haiku} Claude calls, ${(h.spend.jev_usd+h.spend.haiku_usd).toFixed(4)}{h.spend.unknown_cost_calls?` plus ${h.spend.unknown_cost_calls} call${h.spend.unknown_cost_calls===1?'':'s'} with unknown cost`:''}.</p>}
  </>}
 </div>;
}
