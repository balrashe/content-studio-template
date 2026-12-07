'use client';
import {useState} from 'react';
import {api,failureText} from '@/lib/client-api';
import {agreementLine,bestCutLine,ownerPill} from '@/lib/content-workspace/niche-copy';
import {bandOf,creatorKey,creatorVerdictId,excerpt,videoVerdictId,VERDICT_WORDS,type Book,type NicheSummary,type NicheVerdict,type Owner,type Reviewable} from '@/lib/niche-feedback';
import {Card,CardTitle,Dot,Empty,Notice,usePaged,useToast} from './ui';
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
export function NicheMark({subject,book,actions,variant='menu',creatorOnly=false,live=true}:{subject:NicheSubject;book:Book;actions:NicheActions;variant?:'menu'|'inline';creatorOnly?:boolean;live?:boolean}){
 const platforms=subject.platforms?.length?subject.platforms:[subject.platform];
 const cids=platforms.map(p=>creatorVerdictId(p,subject.creator)),vid=subject.videoId?videoVerdictId(subject.videoId):null;
 const creator=platforms.map(p=>book.creators.get(creatorKey(p,subject.creator))).find(Boolean)??null,video=!creatorOnly&&subject.videoId?book.videos.get(subject.videoId)??null:null;
 if(!live)return null;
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

export type ReviewItem=Reviewable&{subject:NicheSubject;where:string};

/** The panel: videos Jev is unsure about, the verdicts so far with undo, how often Jev agreed, and the cut. */
export function NichePanel({niche,items,passed,book,actions,live}:{niche:NicheSummary|null;items:ReviewItem[];
 /** Videos Jev left out only because it judged them not about the niche, closest to the line first, so a wrong "no" can be put right. */
 passed:ReviewItem[];book:Book;actions:NicheActions;live:boolean}){
 const [draft,setDraft]=useState<number|null>(null);
 const queue=usePaged(items,6),list=usePaged(niche?.verdicts??[],8),missed=usePaged(passed,6);
 if(!live)return null;
 if(!niche)return <Card className="nm-panel"><CardTitle eyebrow="NICHE FEEDBACK" title="Teach Jev your niche"/><Empty>The niche answers are not available yet. Reload the page; if this stays, the database needs its latest update.</Empty></Card>;
 const cut=draft??niche.cut,band=bandOf(cut),a=niche.agreement,ex=niche.examples,pct=(x:number)=>Math.round(x*100)+'%';
 const verdictRows=list.shown;
 return <Card className="nm-panel">
  <div className="dc-head"><CardTitle eyebrow="NICHE FEEDBACK" title="Teach Jev your niche"/></div>
  <p className="nm-note">Say “In my niche” or “Not my niche” on a creator or a single video, anywhere you see one. Your answer wins over Jev straight away and costs nothing: a creator you reject is left out and Jev is not asked about them again. Your recent answers are also shown to Jev as examples, so its unsure answers improve.</p>
  {actions.error&&<Notice onDismiss={actions.clearError}>{actions.error}</Notice>}
  <section aria-labelledby="nm-unsure"><h3 id="nm-unsure" className="nm-h">Jev is unsure ({items.length})</h3>
   {items.length?<><p className="nm-note">Closest to the cut first: one answer here teaches Jev the most. Jev put each between {pct(band.no)} and {pct(band.yes)} in your niche.</p>
    <ul className="nm-list">{queue.shown.map(i=><li key={i.id} className="nm-row">
     <div className="nm-who"><Dot platform={i.platform as Platform}/> <b>{i.creator}</b> <small>{i.where}</small><span className="nm-caption">{excerpt(i.caption,140)||'No caption collected'}</span><small>{jevSaid(i.aiTech)}</small></div>
     <NicheMark subject={i.subject} book={book} actions={actions} variant="inline"/></li>)}</ul>{queue.more}</>
    :<p className="nm-note">Nothing is waiting. Videos show up here when Jev puts one close to the line and you have not decided it.</p>}
   {passed.length>0&&<details className="nm-missed"><summary>Jev left {passed.length} out as not your niche. Check its &quot;no&quot; answers.</summary>
    <p className="nm-note">These passed every other check (English, a person talking, not a skit) and failed only on the niche question, highest first. If Jev got one wrong, say so.</p>
    <ul className="nm-list">{missed.shown.map(i=><li key={i.id} className="nm-row">
     <div className="nm-who"><Dot platform={i.platform as Platform}/> <b>{i.creator}</b> <small>{i.where}</small><span className="nm-caption">{excerpt(i.caption,140)||'No caption collected'}</span><small>{jevSaid(i.aiTech)}</small></div>
     <NicheMark subject={i.subject} book={book} actions={actions} variant="inline"/></li>)}</ul>{missed.more}</details>}
  </section>
  <section aria-labelledby="nm-agree"><h3 id="nm-agree" className="nm-h">How often Jev agreed with you</h3>
   <p className={'nm-big'+(a.enough?'':' nm-muted')}>{agreementLine(niche)}</p>
   {a.unasked>0&&<p className="nm-note">{a.unasked} of your {a.total} verdicts came before Jev had been asked, so they are not counted either way.</p>}
  </section>
  <section aria-labelledby="nm-cut"><h3 id="nm-cut" className="nm-h">The cut</h3>
   <p className="nm-note">Jev counts a video as in your niche from {pct(cut)}. Between {pct(band.no)} and {pct(band.yes)} it is shown as unsure. You can move the cut between {pct(niche.bounds.min)} and {pct(niche.bounds.max)}.</p>
   <div className="nm-cut"><label htmlFor="nm-cut-input">Cut {pct(cut)}</label><input id="nm-cut-input" type="range" min={niche.bounds.min} max={niche.bounds.max} step={niche.bounds.step} value={cut} onChange={e=>setDraft(Number(e.target.value))} disabled={!!actions.busy}/>
    <button type="button" className="cw-button cw-small cw-primary" disabled={!!actions.busy||draft===null||draft===niche.cut} onClick={()=>void actions.setCut(draft!).then(()=>setDraft(null))}>Use this cut</button>
    {niche.cut!==niche.default_cut&&<button type="button" className="cw-button cw-small" disabled={!!actions.busy} onClick={()=>void actions.setCut(niche.default_cut).then(()=>setDraft(null))}>Back to {pct(niche.default_cut)}</button>}</div>
   <p className="nm-note">{bestCutLine(niche)}</p>
   {niche.suggestion&&<button type="button" className="cw-button cw-small" disabled={!!actions.busy||niche.suggestion.cut===niche.cut} onClick={()=>void actions.setCut(niche.suggestion!.cut)}>Use {pct(niche.suggestion.cut)}</button>}
  </section>
  <section aria-labelledby="nm-ex"><h3 id="nm-ex" className="nm-h">What Jev is shown</h3>
   <p className="nm-note">{ex.sent?`Jev's niche question carries ${ex.sent} of your verdicts as examples (${ex.sent/2} in, ${ex.sent/2} not), at most ${ex.max}, newest first. When they change, only answers Jev was unsure about are asked again, a few at a time each hour.`
    :`Jev is shown no examples yet. It needs at least one “In my niche” and one “Not my niche” verdict that has a caption; you have ${ex.yes} and ${ex.no}.`}</p>
  </section>
  <section aria-labelledby="nm-verdicts"><h3 id="nm-verdicts" className="nm-h">Your verdicts ({niche.verdicts.length})</h3>
   {verdictRows.length?<><ul className="nm-list">{verdictRows.map(v=><li key={v.id} className="nm-row">
    <div className="nm-who"><span className={'nm-pill nm-pill-'+v.verdict}>{VERDICT_WORDS[v.verdict]}</span> <b>{v.handle?'@'+v.handle:'unknown'}</b> <small>{v.platform} · {v.scope==='creator'?'all their videos':'one video'}</small>
     {v.scope==='video'&&v.caption&&<span className="nm-caption">{excerpt(v.caption,120)}</span>}<small>{jevSaid(v.jev_prob)} when you decided</small></div>
    <button type="button" className="cw-button cw-small" disabled={!!actions.busy} onClick={()=>void actions.clear(v.id)} aria-label={`Undo your verdict on ${v.handle??'this video'}`}>Undo</button></li>)}</ul>{list.more}</>
    :<p className="nm-note">No verdicts yet. Your first one is one click on any creator or video.</p>}
  </section>
 </Card>;
}
