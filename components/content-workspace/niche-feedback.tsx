'use client';
import {useState} from 'react';
import {api,failureText} from '@/lib/client-api';
import {agreementLine,bestCutLine,ownerPill} from '@/lib/content-workspace/niche-copy';
import {creatorKey,creatorVerdictId,excerpt,videoVerdictId,VERDICT_WORDS,type Book,type NicheSummary,type NicheVerdict,type Owner,type Reviewable} from '@/lib/niche-feedback';
import {Sheet,SheetContent,SheetDescription,SheetHeader,SheetTitle} from '@/components/ui/sheet';
import {Dot,Empty,Notice,RowThumb,usePaged,useToast} from './ui';
import type {Platform} from '@/lib/content-workspace/model';
import './niche.css';

/**
 * The niche feedback loop on the page: "In my niche" and "Not my niche" for a creator or one video, undo, the list of videos
 * Jev is unsure about, and the panel that shows how often Jev agreed. Every write is one owner-only POST to /api/decode;
 * the page then reloads, because the server applies the verdicts to every screen and list (lib/niche-feedback.ts).
 */
export type NicheSubject={platform:string;creator:string;videoId?:string|null;caption?:string|null;
 /** Jev's niche probability for this video and, when known, for this creator (the median over their labelled videos). Null: not asked, never 0. */
 videoProb?:number|null;creatorProb?:number|null;
 /** A creator who posts on several platforms: a creator verdict is written for each of these (default: just `platform`). */
 platforms?:string[]};

export function useNicheActions(onChanged:()=>unknown){
 const toast=useToast(),[busy,setBusy]=useState<string|null>(null),[error,setError]=useState<string|null>(null);
 async function run(key:string,calls:Record<string,unknown>[],done:string){
  if(busy)return;
  setBusy(key);setError(null);
  try{for(const json of calls)await api('/api/decode',{method:'POST',json},'Saving your answer');toast(done);await onChanged();}
  catch(e){setError(failureText(e,'That did not save. Nothing changed.'));}
  finally{setBusy(null);}
 }
 return {busy,error,clearError:()=>setError(null),
  mark:(s:NicheSubject,scope:'creator'|'video',verdict:NicheVerdict)=>run(scope+':'+verdict,
   (scope==='creator'&&s.platforms?.length?s.platforms:[s.platform]).map(platform=>({action:'niche_mark',scope,verdict,platform,creator:s.creator,video_id:scope==='video'?s.videoId:undefined,jev_prob:scope==='video'?s.videoProb??null:s.creatorProb??null,caption:s.caption??undefined})),
   scope==='creator'?`${s.creator} marked ${VERDICT_WORDS[verdict].toLowerCase()}. It applies to all their videos now.`:`That video marked ${VERDICT_WORDS[verdict].toLowerCase()}.`),
  clear:(id:string|string[])=>run('clear:'+id,[id].flat().map(i=>({action:'niche_clear',id:i})),'Undone. Jev decides again.'),
  setCut:(cut:number)=>run('cut',[{action:'niche_cut',cut}],'Cut saved. It applies the next time the page reads.')};
}
export type NicheActions=ReturnType<typeof useNicheActions>;

/**
 * The two answers for one creator or video. A pressed button is your current word; pressing it again undoes it.
 * `menu` folds the buttons behind one "Your call" control so a table row stays one line; `inline` shows them open.
 */
export function NicheMark({subject,book,actions,variant='menu',creatorOnly=false,live=true}:{subject:NicheSubject;book:Book;actions:NicheActions;variant?:'menu'|'inline'|'compact';creatorOnly?:boolean;live?:boolean}){
 const platforms=subject.platforms?.length?subject.platforms:[subject.platform];
 const cids=platforms.map(p=>creatorVerdictId(p,subject.creator)),vid=subject.videoId?videoVerdictId(subject.videoId):null;
 const creator=platforms.map(p=>book.creators.get(creatorKey(p,subject.creator))).find(Boolean)??null,video=!creatorOnly&&subject.videoId?book.videos.get(subject.videoId)??null:null;
 if(!live)return null;
 // Two plain buttons for one table row: they speak for this video (or the creator when there is no video id). A creator-wide word lives in the creators table.
 if(variant==='compact'){
  const scope=!creatorOnly&&subject.videoId?'video':'creator',own=scope==='video'?video:null,effective=own??creator,ids=scope==='video'?[vid!]:cids;
  return <span className="nm-compact" role="group" aria-label={`Your call on ${subject.creator}`}>{(['in','out'] as NicheVerdict[]).map(v=><button key={v} type="button" className={'cw-button cw-small nm-btn nm-'+v} aria-pressed={effective===v} disabled={!!actions.busy}
   title={effective===v?'Press again to undo':undefined} onClick={()=>own===v||(scope==='creator'&&creator===v)?void actions.clear(ids):void actions.mark(subject,scope,v)}>{v==='in'?'In niche':'Not my niche'}</button>)}</span>;
 }
 const group=(scope:'creator'|'video',label:string,current:NicheVerdict|null,ids:string[])=><div className="nm-group" role="group" aria-label={label} key={scope}>
  <span className="nm-scope">{label}</span>
  {(['in','out'] as NicheVerdict[]).map(v=><button key={v} type="button" className={'cw-button cw-small nm-btn nm-'+v} aria-pressed={current===v} disabled={!!actions.busy}
   title={current===v?'Press again to undo':undefined} onClick={()=>current===v?void actions.clear(ids):void actions.mark(subject,scope,v)}>{VERDICT_WORDS[v]}</button>)}
 </div>;
 const body=<>{!creatorOnly&&vid&&group('video','This video',video,[vid])}{group('creator',creatorOnly?'This creator':`All of ${subject.creator}`,creator,cids)}</>;
 const state:Owner|null=video?{verdict:video,scope:'video'}:creator?{verdict:creator,scope:'creator'}:null;
 if(variant==='inline')return <div className="nm-inline">{body}</div>;
 return <details className="nm-menu"><summary className="cw-button cw-small" aria-label={`Your call on ${subject.creator}${state?': '+ownerPill(state):''}`}>{state?ownerPill(state):'Your call'}</summary><div className="nm-pop">{body}</div></details>;
}

/** What Jev said, in words: the percentage, or the plain fact that it was not asked. */
const jevSaid=(p:number|null)=>p===null?'Jev had not been asked':`Jev said ${Math.round(p*100)}% in your niche`;

/** `postId`, `thumbnail` and `url` let the row show the video itself: a caption alone is not enough to judge a niche. */
export type ReviewItem=Reviewable&{subject:NicheSubject;where:string;postId?:string;thumbnail?:string|null;url?:string|null};

type PanelProps={niche:NicheSummary|null;items:ReviewItem[];
 /** Videos Jev left out only because it judged them not about the niche, closest to the line first, so a wrong "no" can be put right. */
 passed:ReviewItem[];book:Book;actions:NicheActions;live:boolean};

/** One video or creator awaiting the owner's word: its picture (a link to the video), who, a caption excerpt, what Jev said, and the two buttons. */
function ReviewRow({i,book,actions}:{i:ReviewItem;book:Book;actions:NicheActions}){
 const thumb=<RowThumb id={i.postId??i.id} src={i.thumbnail} platform={i.platform} url={i.url} alt={i.creator}/>;
 return <li className="nm-row">
  <div className="nm-video">{i.url?<a className="nm-thumb" href={i.url} target="_blank" rel="noreferrer" aria-label={`Watch ${i.creator}'s video in a new tab`}>{thumb}</a>:<span className="nm-thumb">{thumb}</span>}
   <div className="nm-who"><span><Dot platform={i.platform as Platform}/> <b>{i.creator}</b></span><small>{i.where}</small><span className="nm-caption">{excerpt(i.caption,140)||'No caption collected'}</span><small>{jevSaid(i.aiTech)}</small>
    {i.url&&<a className="nm-watch" href={i.url} target="_blank" rel="noreferrer">Watch video ↗</a>}</div></div>
  <NicheMark subject={i.subject} book={book} actions={actions} variant="inline"/></li>;
}

/**
 * The body of the "Teach niche" sheet. The unsure queue comes first because one answer there teaches Jev the most; agreement, the cut,
 * the examples Jev is shown and the verdict list sit under a collapsed Advanced, each with at most one line of words.
 */
export function NichePanel({niche,items,passed,book,actions,live}:PanelProps){
 const [draft,setDraft]=useState<number|null>(null);
 const queue=usePaged(items,6),list=usePaged(niche?.verdicts??[],8),missed=usePaged(passed,6);
 if(!live)return null;
 if(!niche)return <div className="nm-panel"><Empty>Niche answers are not available yet. Reload the page.</Empty></div>;
 const cut=draft??niche.cut,a=niche.agreement,ex=niche.examples,pct=(x:number)=>Math.round(x*100)+'%';
 return <div className="nm-panel">
  {actions.error&&<Notice onDismiss={actions.clearError}>{actions.error}</Notice>}
  <section aria-labelledby="nm-unsure"><h3 id="nm-unsure" className="nm-h">Jev is unsure ({items.length})</h3>
   {items.length?<><ul className="nm-list">{queue.shown.map(i=><ReviewRow key={i.id} i={i} book={book} actions={actions}/>)}</ul>{queue.more}</>
    :<p className="nm-note">Nothing is waiting.</p>}
   {passed.length>0&&<details className="nm-missed"><summary>Jev left {passed.length} out as not your niche</summary>
    <ul className="nm-list">{missed.shown.map(i=><ReviewRow key={i.id} i={i} book={book} actions={actions}/>)}</ul>{missed.more}</details>}
  </section>
  <details className="nm-adv"><summary>Advanced</summary>
   <section aria-labelledby="nm-agree"><h3 id="nm-agree" className="nm-h">Agreement</h3>
    <p className={'nm-big'+(a.enough?'':' nm-muted')} title={a.unasked>0?`${a.unasked} of your ${a.total} verdicts came before Jev was asked and are not counted.`:undefined}>{agreementLine(niche)}</p>
   </section>
   <section aria-labelledby="nm-cut"><h3 id="nm-cut" className="nm-h">Cut</h3>
    <div className="nm-cut"><label htmlFor="nm-cut-input">Cut {pct(cut)}</label><input id="nm-cut-input" type="range" min={niche.bounds.min} max={niche.bounds.max} step={niche.bounds.step} value={cut} onChange={e=>setDraft(Number(e.target.value))} disabled={!!actions.busy}/>
     <button type="button" className="cw-button cw-small cw-primary" disabled={!!actions.busy||draft===null||draft===niche.cut} onClick={()=>void actions.setCut(draft!).then(()=>setDraft(null))}>Use this cut</button>
     {niche.cut!==niche.default_cut&&<button type="button" className="cw-button cw-small" disabled={!!actions.busy} onClick={()=>void actions.setCut(niche.default_cut).then(()=>setDraft(null))}>Back to {pct(niche.default_cut)}</button>}</div>
    <p className="nm-note">{bestCutLine(niche)}</p>
    {niche.suggestion&&<button type="button" className="cw-button cw-small" disabled={!!actions.busy||niche.suggestion.cut===niche.cut} onClick={()=>void actions.setCut(niche.suggestion!.cut)}>Use {pct(niche.suggestion.cut)}</button>}
   </section>
   <section aria-labelledby="nm-ex"><h3 id="nm-ex" className="nm-h">What Jev is shown</h3>
    <p className="nm-note">{ex.sent?`${ex.sent} of your verdicts as examples (${ex.sent/2} in, ${ex.sent/2} not), at most ${ex.max}.`:`No examples yet: needs one in and one not with a caption (you have ${ex.yes} and ${ex.no}).`}</p>
   </section>
   <section aria-labelledby="nm-verdicts"><h3 id="nm-verdicts" className="nm-h">Your verdicts ({niche.verdicts.length})</h3>
    {list.shown.length?<><ul className="nm-list">{list.shown.map(v=><li key={v.id} className="nm-row">
     <div className="nm-who"><span className={'nm-pill nm-pill-'+v.verdict}>{VERDICT_WORDS[v.verdict]}</span> <b>{v.handle?'@'+v.handle:'unknown'}</b> <small>{v.platform} · {v.scope==='creator'?'all their videos':'one video'}</small>
      {v.scope==='video'&&v.caption&&<span className="nm-caption">{excerpt(v.caption,120)}</span>}<small>{jevSaid(v.jev_prob)} when you decided</small></div>
     <button type="button" className="cw-button cw-small" disabled={!!actions.busy} onClick={()=>void actions.clear(v.id)} aria-label={`Undo your verdict on ${v.handle??'this video'}`}>Undo</button></li>)}</ul>{list.more}</>
     :<p className="nm-note">No verdicts yet.</p>}
   </section>
  </details>
 </div>;
}

/**
 * "Teach niche" as a side sheet, opened from the toolbar. The sheet is the shared one (components/ui/sheet.tsx); the title is
 * its accessible name and the description is read by screen readers only, so the visible sheet is the queue and nothing else.
 */
export function NicheSheet({open,onOpenChange,...panel}:PanelProps&{open:boolean;onOpenChange:(open:boolean)=>void}){
 return <Sheet open={open} onOpenChange={onOpenChange}><SheetContent className="nm-sheet w-full sm:max-w-xl">
  <SheetHeader className="nm-sheet-head"><SheetTitle>Teach niche</SheetTitle><SheetDescription className="sr-only">Say whether a creator or video is in your niche.</SheetDescription></SheetHeader>
  <div className="nm-sheet-body">{open&&<NichePanel {...panel}/>}</div>
 </SheetContent></Sheet>;
}
