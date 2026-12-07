'use client';
import {useEffect,useState} from 'react';
import type {Hold,MapLine,RemakeResearch,Verdict} from '@/lib/remake';
import type {ContentPost} from '@/lib/content-workspace/model';
import type {Post} from '@/lib/model';
import {DROPOFF_LABEL,VERDICT_LABEL,skeletonText} from '@/lib/content-workspace/ideas';
import {dateLabel,multiple,number,FLOOR_HINT,THEIR_USUAL_HINT,YOUR_USUAL_HINT} from './ui';
import {UNKNOWN,duration,percent,seconds} from '@/lib/format';
import {api,failureText} from '@/lib/client-api';
import './remake.css';

const DROPOFF=DROPOFF_LABEL;
// Plain words for the headline; the rule names above stay as the pill so the two can be matched.
const DROPOFF_PLAIN={hook_0_3s:'People will likely swipe in the first 3 seconds.',mid_slump:'People will likely get bored here: nothing new happens for a while.',soft_cta:'People will likely leave at the ending ask.'} as const;
/** A cue is the second a line starts, so it is floored: a line at 7.9 s is said at 0:07, where a viewer hears it begin. */
const cue=(at:number|null)=>at===null?UNKNOWN:duration(Math.floor(at))!;
export const x=(v:number|null)=>multiple(v);
export {skeletonText};

export function VerdictPill({verdict}:{verdict:Verdict}){return <span className={'rm-verdict rm-verdict-'+verdict}>{VERDICT_LABEL[verdict]}</span>;}

/** One fetch of /api/remake?id= per open post, shared by the Overview strip and the Research tab. `days` is the Ideas window, so the verdict matches that page. */
/**
 * One post's detail (script, cues, beats, review fields) from GET /api/posts/:id, which the listed rows do not carry.
 * Skipped for the sample preview, a video from outside the watchlist (not a stored post) and a row that already holds its
 * detail (a pasted-link lookup, or a row a saved review has replaced).
 */
export function usePostDetail(post:ContentPost,mode:'fixture'|'live'):{post:Post|null;loading:boolean;error:string|null}{
 const skip=mode==='fixture'||!!post.outside||!!post.review;
 const [state,setState]=useState<{id:string;post:Post|null;error:string|null}|null>(null);
 useEffect(()=>{
  if(skip)return;
  const controller=new AbortController();
  api<{post:Post}>('/api/posts/'+encodeURIComponent(post.id),{signal:controller.signal},'The post detail').then(r=>setState({id:post.id,post:r.post,error:null})).catch(e=>{if(!controller.signal.aborted)setState({id:post.id,post:null,error:failureText(e,'The script and review for this post did not load.')});});
  return()=>controller.abort();
 },[post.id,skip]);
 const mine=state?.id===post.id?state:null;
 return {post:skip?null:mine?.post??null,loading:!skip&&!mine,error:skip?null:mine?.error??null};
}

export function useRemake(id:string,mode:'fixture'|'live',version=0,days?:number){
 const [r,setR]=useState<RemakeResearch|null>(null),[error,setError]=useState<string|null>(null);
 useEffect(()=>{
  // eslint-disable-next-line react-hooks/set-state-in-effect -- another post's research must not show while this one loads
  setR(null);setError(null);
  if(mode==='fixture')return;
  const controller=new AbortController();
  api<RemakeResearch>('/api/remake?id='+encodeURIComponent(id)+(days?'&days='+days:''),{signal:controller.signal},'The research').then(setR).catch(e=>{if(!controller.signal.aborted)setError(failureText(e,'The research is unavailable.'));});
  return()=>controller.abort();
 },[id,mode,version,days]);
 return {research:r,error};
}

const HOLD_LABEL:Record<Hold,string>={number:'a number',free:'free / open source',named:'a name to look up',gate:'comment gate',question:'a question',turn:'a turn',contrast:'a contrast'};
const BEAT_COLOR:Record<NonNullable<MapLine['beat']>,string>={hook:'var(--cw-orange)',proof:'var(--cw-green)',mechanism:'var(--cw-magenta)',cta:'var(--cw-gold)'};
const sec=seconds;

/**
 * Your real retention: only the points the platform reported, joined by a solid line; the
 * unreported stretch between the 3-second mark and the end is a dashed gap, labelled, never a
 * guessed curve. A dotted line is your own usual 3-second hold on this platform.
 */
export function OwnRetentionChart({r}:{r:RemakeResearch}){
 const o=r.own;
 if(!o)return null;
 const W=720,H=240,L=44,R=12,T=10,B=24,pw=W-L-R,ph=H-T-B;
 const span=Math.max(o.durationSeconds??0,...o.points.map(p=>p.t),3);
 // The first 3 seconds are where TikTok and Instagram report anything, so they get half the axis;
 // the rest of the video shares the other half. The break is drawn so nobody reads it as linear.
 const HEAD=3,split=span>HEAD*2?.45:1;
 const X=(t:number)=>split===1?L+t/span*pw:t<=HEAD?L+t/HEAD*pw*split:L+pw*split+(t-HEAD)/(span-HEAD)*pw*(1-split);
 const Y=(pct:number)=>T+(1-Math.min(pct,100)/100)*ph;
 const early=o.points.filter(p=>p.label!=='end'),end=o.points.find(p=>p.label==='end'),last=early.at(-1)!;
 const path=early.map((p,i)=>(i?'L':'M')+X(p.t)+','+Y(p.pct)).join(' ');
 const vs=(v:number|null,t:number|null,unit='%')=>v===null?UNKNOWN:`${v}${unit}`+(t!==null?` · your usual ${t}${unit}`:'');
 const hold3=o.points.find(p=>p.t===3)?.pct??null;
 const tiles:[string,string][]=[
  ...(hold3!==null?[['Still watching at 3 s',vs(hold3,o.typical.hold3s)] as [string,string]]:[]),
  ['Average watched',o.avgWatchSeconds!==null?`${o.avgWatchSeconds}s${o.avgPercent!==null?` (${o.avgPercent}%)`:''}`+(o.typical.avgPercent!==null?` · usual ${o.typical.avgPercent}%`:''):UNKNOWN],
  ...(o.completion!==null?[['Watched to the end',vs(o.completion,o.typical.completion)] as [string,string]]:[]),
  ...(o.skipRate!==null?[['Skipped in first 3 s',o.skipRate+'%'] as [string,string]]:[]),
  ...(o.engagedRate!==null?[['Engaged views',o.engagedRate+'% kept watching past the first seconds'] as [string,string]]:[])
 ];
 const beats=r.map.timed?r.map.lines.filter(l=>l.beat&&l.at!==null):[];
 return <div className="rm-own">
  {o.points.length>1&&<svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Your real retention: ${o.points.map(p=>`${p.pct}% at ${p.label}`).join(', ')}`}>
   {[100,50,0].map(g=><g key={g}><line x1={L} x2={W-R} y1={Y(g)} y2={Y(g)} className="rm-own-grid"/><text x={L-6} y={Y(g)+4} textAnchor="end" className="rm-map-tick">{g}%</text></g>)}
   {o.typical.hold3s!==null&&<g><line x1={L} x2={W-R} y1={Y(o.typical.hold3s)} y2={Y(o.typical.hold3s)} className="rm-own-typical"/><text x={L+6} y={Y(o.typical.hold3s)+16} className="rm-map-tick">your usual 3 s hold {o.typical.hold3s}%</text></g>}
   <path d={path+` L${X(last.t)},${Y(0)} L${X(0)},${Y(0)} Z`} className="rm-own-area"/>
   <path d={path} className="rm-own-line"/>
   {end&&<><line x1={X(last.t)} y1={Y(last.pct)} x2={X(end.t)} y2={Y(end.pct)} className="rm-own-gap"/><text x={(X(last.t)+X(end.t))/2} y={Math.min(Y(last.pct),Y(end.pct))-14} textAnchor="middle" className="rm-map-tick">not reported until the end</text></>}
   {o.points.map(p=><g key={p.label}><circle cx={X(p.t)} cy={Y(p.pct)} r="4.5" className="rm-own-dot"/>{p.t>0&&<text x={X(p.t)+(p.label==='end'?-8:8)} y={Y(p.pct)-8} textAnchor={p.label==='end'?'end':'start'} className="rm-own-val">{p.pct}%</text>}</g>)}
   {beats.map(l=><rect key={l.i} x={X(l.at!)} y={H-B+6} width={Math.max(X(l.end??l.at!)-X(l.at!)-2,2)} height="5" rx="1.5" fill={BEAT_COLOR[l.beat!]}><title>{l.beat}: “{l.text}”</title></rect>)}
   <text x={L} y={H-1} className="rm-map-tick">0s</text>
   {[1,2,3].filter(t=>t<=span).map(t=><text key={t} x={X(t)} y={H-1} textAnchor="middle" className="rm-map-tick">{t}s</text>)}
   {split<1&&<g className="rm-own-break"><line x1={X(HEAD)} x2={X(HEAD)} y1={T} y2={H-B}/><text x={X(HEAD)+6} y={T+14} className="rm-map-tick">compressed after 3 s</text></g>}
   <text x={W-R} y={H-1} textAnchor="end" className="rm-map-tick">{sec(span)}</text>
  </svg>}
  <div className="rm-baseline">{tiles.map(([k,v])=><div key={k}><span>{k}</span><strong>{v.split(' · ')[0]}</strong>{v.includes(' · ')&&<small>{v.split(' · ').slice(1).join(' · ')}</small>}</div>)}</div>
  <p className="cw-muted rm-map-note">{o.source} Usual is the median of your other {o.typical.posts} {o.platform} posts with insights.{beats.length?' The coloured ticks under the axis are your hook, proof, mechanism and CTA lines.':''}</p>
 </div>;
}

/**
 * The retention map. Top strip: the beats on the time axis. Columns: hold signals the rules found
 * in each line, outlined where a drop-off rule tripped. A marker sits on the first drop-off. It is
 * drawn from the script only; the note under it says so, every time, because a reader will
 * otherwise take it for watch data.
 */
export function RetentionMap({r,compact,onScript}:{r:RemakeResearch;compact?:boolean;onScript?:()=>void}){
 const m=r.map,W=720,TOP=0,STRIP=14,BASE=84,RULER=100,H=118;
 if(!m.lines.length)return <div className="rm-map rm-map-empty"><svg viewBox={`0 0 ${W} 40`} preserveAspectRatio="none" aria-hidden="true"><rect x="0" y="12" width={W} height="14" rx="3" className="rm-map-void"/></svg><p>No spoken script on record, so there is nothing to place on the axis. A caption is not a hook.{onScript&&<> <button className="cw-link" onClick={onScript}>Buy the transcript</button> to map it.</>}</p></div>;
 const span=m.timed?Math.max(m.duration??0,...m.lines.map(l=>l.end??l.at??0),1):m.lines.length;
 const x0=(l:MapLine)=>m.timed?(l.at??0)/span*W:l.i/span*W;
 const x1=(l:MapLine)=>m.timed?(l.end??l.at??0)/span*W:(l.i+1)/span*W;
 const maxHolds=Math.max(3,...m.lines.map(l=>l.holds.length));
 const colH=(n:number)=>n/maxHolds*(BASE-STRIP-24);
 const first=m.firstRisk!==null?m.lines[m.firstRisk]:null,risks=m.lines.filter(l=>l.risk).length;
 return <div className={'rm-map'+(compact?' rm-map-compact':'')}>
  <div className="rm-plain">{first?<><b>Likely drop-off: {first.at===null?'line '+(first.i+1):cue(first.at)}</b><p>{DROPOFF_PLAIN[first.risk as keyof typeof DROPOFF_PLAIN]}{risks>1?` ${risks-1} more weak spot${risks>2?'s':''} marked below.`:''}</p></>:<><b>No obvious drop-off in the script</b><p>Nothing tripped a rule. That does not mean nobody leaves.</p></>}<small>{r.own?'A guess from the script. Your real numbers are in the green chart above.':m.note.includes('another creator')?`A guess from the script, not real watch data. ${r.platform[0].toUpperCase()+r.platform.slice(1)} does not share another creator's retention.`:'A guess from the script, not real watch data.'}</small></div>
  <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Retention map, ${m.lines.length} lines${first?`, first drop-off risk at line ${first.i+1}`:''}`}>
   {m.lines.map(l=>{const a=x0(l),b=Math.max(x1(l),a+2);return <g key={l.i}>
    <title>{`${sec(l.at)||'line '+(l.i+1)} · ${l.beat??'line'} · ${l.holds.length?l.holds.map(h=>HOLD_LABEL[h]).join(', '):'no hold signal'}${l.risk?' · RISK: '+l.riskWhy:''}
“${l.text}”`}</title>
    <rect x={a} y={TOP} width={b-a-1.5} height={STRIP} rx="2" fill={l.beat?BEAT_COLOR[l.beat]:'var(--line-control)'} opacity={l.beat?1:.7}/>
    <rect x={a+1} y={BASE-colH(l.holds.length)} width={Math.max(b-a-3.5,1)} height={colH(l.holds.length)} rx="2" className={'rm-map-col'+(l.risk?' rm-map-col-risk':'')}/>
    {l.risk&&<rect x={a+1} y={STRIP+8} width={Math.max(b-a-3.5,1)} height={BASE-STRIP-8} rx="2" className="rm-map-risk-box"/>}
   </g>;})}
   <line x1="0" x2={W} y1={BASE+.5} y2={BASE+.5} className="rm-map-axis"/>
   {first&&<g className="rm-map-marker"><line x1={x0(first)+1} x2={x0(first)+1} y1={STRIP+4} y2={BASE+10}/><polygon points={`${x0(first)-5},${BASE+10} ${x0(first)+7},${BASE+10} ${x0(first)+1},${BASE+18}`}/></g>}
   <text x="0" y={RULER+14} className="rm-map-tick">0s</text>
   {m.timed&&<text x={W/2} y={RULER+14} textAnchor="middle" className="rm-map-tick">{sec(span/2)}</text>}
   <text x={W} y={RULER+14} textAnchor="end" className="rm-map-tick">{m.timed?sec(span):m.lines.length+' lines, no cue timing'}</text>
  </svg>
  <div className="rm-map-legend">{(['hook','proof','mechanism','cta'] as const).map(k=><span key={k}><i style={{background:BEAT_COLOR[k]}}/>{k}</span>)}<span><i className="rm-map-legend-col"/>reasons to keep watching</span><span><i className="rm-map-legend-risk"/>likely drop-off</span></div>
  {first?<div className="rm-dropoff"><span className="cw-pill">{DROPOFF[first.risk as keyof typeof DROPOFF]}</span><time>{first.at===null?'—':cue(first.at)}</time><p>“{first.text}”</p><small>{first.riskWhy}</small></div>:null}
  {!compact&&<ol className="rm-map-lines">{m.lines.map(l=><li key={l.i} className={l.risk?'rm-map-line-risk':''}><time>{l.at===null?String(l.i+1).padStart(2,'0'):cue(l.at)}</time><div><span>“{l.text}”</span><small>{l.beat&&<b style={{color:BEAT_COLOR[l.beat]}}>{l.beat}</b>}{l.holds.length?'Keeps them: '+l.holds.map(h=>HOLD_LABEL[h]).join(', ')+'.':'No hold signal in this line.'}{l.risk&&<> <strong>{DROPOFF[l.risk]}.</strong> {l.riskWhy}</>}</small></div></li>)}</ol>}
  <p className="cw-muted rm-map-note">{m.note}</p>
 </div>;
}

/** The five parts as blocks, so the drawer's Research tab and an expanded keeper card draw the same thing from one place. */
export function VerdictBlock({r}:{r:RemakeResearch}){return <section className="rm-head"><div><h4>REMAKE VERDICT</h4><VerdictPill verdict={r.verdict.verdict}/></div><p>{r.verdict.why}</p>{r.verdict.twist&&<p><strong>The one change.</strong> {r.verdict.twist}</p>}</section>;}
/**
 * Baseline: a competitor post against their usual; one of your own posts against the platform floor the owner set. The two
 * are different numbers (the drawer's strip compares your posts with your usual), so this block names which one it is.
 */
export function BaselineBlock({r,own=false}:{r:RemakeResearch;own?:boolean}){
 // Only your views are judged against the floor; your comments, like a competitor's, are against the usual of your prior posts.
 const b=r.baseline,vs=own?'vs floor':'vs their usual',usual=own?'vs your usual':'vs their usual',round=(v:number|null)=>v===null?null:Math.round(v);
 const rows:[string,string,string,number|null,string][]=[['Views',number(b.views),x(b.viewsMultiple),round(b.medianViews),vs],['Comments',number(b.comments),x(b.commentsMultiple),round(b.medianComments),usual]];
 return <section><h4>BASELINE · {own?'VIEWS VS FLOOR':'VS THEIR USUAL'}</h4><div className="rm-baseline">{rows.map(([label,value,mult,med,against])=><div key={label}><span>{label}</span><strong>{value}</strong><small title={against==='vs floor'?FLOOR_HINT:against==='vs your usual'?YOUR_USUAL_HINT:THEIR_USUAL_HINT}>{mult} {against}{med!==null?` (${against==='vs floor'?'floor':'usual'} ${number(med)})`:''}</small></div>)}<div><span>Saves</span><strong>{number(b.saves)}</strong><small>not compared</small></div></div><p className="cw-muted">{own?FLOOR_HINT+' ':''}{b.source}{b.observedAt?` Read ${dateLabel(b.observedAt)}.`:''}{b.saves===null?` ${r.platform} did not report saves for this post, so they show a dash, never an estimate.`:''}{b.sponsored?' Sponsored: not organic-remake evidence.':''}</p></section>;
}
export function ScriptMapBlock({r}:{r:RemakeResearch}){
 const s=r.script,beat=(label:string,line:{text:string;at:number|null}|null)=><div className="rm-beat" key={label}><span className="rm-beat-label">{label}</span>{line?<><time>{cue(line.at)}</time><span>“{line.text}”</span></>:<span className="cw-muted">(none)</span>}</div>;
 return <section><h4>SCRIPT MAP</h4><p className="cw-muted">Verbatim beats only. A beat the rules could not find reads (none).</p>{beat('hook',s.hook)}{beat('proof',s.proof)}{beat('mechanism',s.mechanism)}{beat('CTA',s.cta)}</section>;
}
/** Copy to the clipboard, with a visible fallback: a refused clipboard (no permission, not a secure page) shows the text to select. */
export function CopyButton({text,label,disabled,title}:{text:()=>string|Promise<string>;label:string;disabled?:boolean;title?:string}){
 const [state,setState]=useState<'idle'|'busy'|'copied'|'failed'>('idle'),[shown,setShown]=useState<string|null>(null);
 async function copy(){setState('busy');let value='';try{value=await text();await navigator.clipboard.writeText(value);setState('copied');setShown(null);setTimeout(()=>setState('idle'),2000);}catch{setState('failed');setShown(value||null);}}
 return <><button type="button" className="cw-button cw-small" disabled={disabled||state==='busy'} title={title} onClick={()=>void copy()}>{state==='copied'?'Copied':state==='busy'?'Preparing…':label}</button>{state==='failed'&&<span className="rm-copy-failed" role="alert">The clipboard was refused.{shown?' Select the text below and copy it.':''}</span>}{shown&&<textarea className="rm-copy-text" readOnly value={shown} rows={8} aria-label={label+': text to copy'} onFocus={e=>e.currentTarget.select()}/>}</>;
}
export function SkeletonBlock({r}:{r:RemakeResearch}){
 if(!r.skeleton)return <section><h4>TELEPROMPTER SKELETON</h4><p className="cw-muted">Only a keep or a twist gets a skeleton.</p></section>;
 return <section><div className="rm-skeleton-head"><h4>TELEPROMPTER SKELETON</h4><CopyButton label="Copy skeleton" text={()=>skeletonText(r)}/></div><pre className="rm-skeleton">{skeletonText(r)}</pre></section>;
}

/** One post's research, the five parts in the spec's order. Reads /api/remake?id=; live data only. */
export function RemakeTab({research:r,error,mode,onScript,own=false}:{research:RemakeResearch|null;error:string|null;mode:'fixture'|'live';onScript?:()=>void;own?:boolean}){
 if(mode==='fixture')return <section><h4>REMAKE RESEARCH</h4><p className="cw-muted">Runs on your live data only. The sample preview has no transcripts to judge.</p></section>;
 if(error)return <section><h4>REMAKE RESEARCH</h4><p role="alert">{error}</p></section>;
 if(!r)return <section><h4>REMAKE RESEARCH</h4><p className="cw-muted">Judging this post…</p></section>;
 return <>
  <VerdictBlock r={r}/>
  <BaselineBlock r={r} own={own}/>
  {r.own&&<section><h4>YOUR RETENTION · REAL</h4><OwnRetentionChart r={r}/></section>}
  <section><h4>{r.own?'SCRIPT CHECK · ESTIMATE':'WHERE PEOPLE LIKELY DROP OFF · ESTIMATE'}</h4><RetentionMap r={r} onScript={onScript}/></section>
  <ScriptMapBlock r={r}/>
  {r.skeleton&&<SkeletonBlock r={r}/>}
  <p className="cw-muted rm-evidence">Niche fit from {r.evidence.nicheSource==='jev'?`the AI labeller, Jev (${percent(r.evidence.nicheFit)})`:'word rules (no current AI label)'}. {r.evidence.transcript?`${r.evidence.lines} spoken sentences on record.`:'No transcript.'} Fixed rules, not a model.</p>
 </>;
}
