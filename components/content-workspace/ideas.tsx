'use client';
import {useEffect,useRef,useState} from 'react';
import type {RemakeResearch,RemakeRun,RunRow} from '@/lib/remake';
import type {ContentPost,QueueStatus,ScreenProps} from '@/lib/content-workspace/model';
import {FILM_STAGES,filmList,ideaCandidates,keepersText,skeletonText,type Candidate} from '@/lib/content-workspace/ideas';
import {Card,Dot,Empty,Hook,Notice,Segments,dateLabel,multiple,usePaged,THEIR_USUAL_HINT} from './ui';
import {BaselineBlock,CopyButton,RetentionMap,ScriptMapBlock,SkeletonBlock,VerdictBlock,VerdictPill,x} from './remake';
import {CreatorLink} from './creator-link';
import {api,failureText} from '@/lib/client-api';
import './remake.css';

type Researched={research:RemakeResearch|null;error:string|null};
/** One post's research from /api/remake?id= (read-only, free). */
async function fetchResearch(id:string,signal?:AbortSignal):Promise<Researched>{
 try{return {research:await api<RemakeResearch>('/api/remake?id='+encodeURIComponent(id),{signal},'The research'),error:null};}
 catch(e){return {research:null,error:failureText(e,'The research is unavailable.')};}
}

/**
 * Ideas: one flow from the spec. The run's keepers first, each expandable to its five parts; then every other candidate with
 * its verdict and reason; then the film list. The window is the page's own control in the header.
 */
export function Ideas({data,days,onOpen,onSave,onQueueStatus,busy}:ScreenProps){
 const fixture=data.mode==='fixture';
 const [run,setRun]=useState<RemakeRun|null>(null),[error,setError]=useState<string|null>(null),[research,setResearch]=useState<Map<string,Researched>>(new Map()),[retry,setRetry]=useState(0);
 // The keepers' research is read as soon as the run arrives (at most four free reads), so a card expands at once and
 // "Copy all keepers" waits on the same promise instead of asking twice.
 const pending=useRef<Promise<Map<string,Researched>>|null>(null);
 useEffect(()=>{
  if(fixture)return;
  // eslint-disable-next-line react-hooks/set-state-in-effect -- a new window drops the old run before the new one is read
  const controller=new AbortController();setRun(null);setError(null);setResearch(new Map());pending.current=null;
  api<RemakeRun>('/api/remake?days='+days,{signal:controller.signal},'Judging the candidates').then(d=>{setRun(d);
   pending.current=Promise.all(d.keepers.map(async k=>[k.id,await fetchResearch(k.id,controller.signal)] as const)).then(list=>{const m=new Map(list);if(!controller.signal.aborted)setResearch(m);return m;});
  }).catch(e=>{if(!controller.signal.aborted)setError(failureText(e,'The run is unavailable.'));});
  return()=>controller.abort();
 },[days,fixture,retry]);
 const {keepers,others}=run?ideaCandidates(run,data.posts):{keepers:[],others:[]};
 const restPage=usePaged(others,10,days);
 const open=(c:Candidate)=>{if(c.post)onOpen(c.post);};
 return <>
  <Card className="cp-notice"><Dot color="var(--cw-gold)"/><span><strong>A candidate</strong> is a competitor post at 3× their usual or more in the last {days} days, judged keep, twist or skip by fixed rules. A video posted on several platforms counts once. At most four keepers a run; a good post past the fourth is marked over the limit. Posts with no spoken script yet are listed below but not counted. Your own review shows on a candidate as extra evidence; it does not make one. The multiple is what the source did against its creator’s usual, a reason to research it, not a view count you will get.</span></Card>
  {fixture?<Card><Empty>Candidates are judged from your live data only. The sample preview shows the film list below.</Empty></Card>:<>
   {error&&<Card className="cp-padded"><p role="alert">{error} <button className="cw-link" onClick={()=>setRetry(n=>n+1)}>Try again</button></p></Card>}
   {!run&&!error&&<Card aria-busy="true"><Empty>Judging the last {days} days…</Empty></Card>}
   {run&&<>
    <div className="cp-table-title rm-title cw-row-between"><span><strong>Keepers · {run.keepers.length} of {run.candidates} candidates</strong><small> · last {run.days} days · best multiple first</small></span>{run.keepers.length>0&&<CopyButton label="Copy all keepers" title="All keepers as plain text, each with its source link, for an AI or a teleprompter" text={async()=>keepersText(run,await (pending.current??Promise.resolve(research)))}/>}</div>
    <div className="rm-keepers">{keepers.map((c,i)=><KeeperCard key={c.row.id} c={c} i={i} r={research.get(c.row.id)} onOpen={()=>open(c)} fixture={fixture} saved={c.row.queued||data.queue.some(q=>q.postId===c.row.id&&q.status!=='Removed')} onSave={c.post?()=>onSave(c.post!):undefined} busy={busy}/>)}</div>
    {!keepers.length&&<Card><Empty>{run.pending.length?'No candidate in this window has a spoken script yet. Open one below and buy its script to get a verdict.':'No keepers in this window. Try a longer window above.'}</Empty></Card>}
    <div className="cp-table-title rm-title"><strong>Other outliers · {others.length}</strong><small>Needs a script first, then over the limit, then skips, each with the reason.</small></div>
    <Card>{restPage.shown.map(c=><div className="rm-line rm-other" key={c.row.id}><VerdictPill verdict={c.row.verdict}/><button className="cw-link cw-ellipsis" onClick={()=>open(c)} disabled={!c.post} title={c.post?'Open the post and its research':'Not in the loaded data; reload the page to open it'}>{c.row.verdict==='pending'&&<small>caption </small>}“{c.row.hook??'No opening line collected'}”</button><span><Dot platform={c.row.platform}/> <CreatorLink creator={c.row.creator} fixture={fixture}/> · {dateLabel(c.row.publishedAt)}{alsoOn(c.row)}</span><span title={THEIR_USUAL_HINT}>{multiple(c.row.multiple)} their usual</span><small>{c.row.why}</small>{c.review&&<small className="rm-review"><strong>Your review:</strong> {c.review.why}</small>}</div>)}{restPage.more}{!others.length&&<Empty>Every candidate in this window is a keeper.</Empty>}</Card>
   </>}
  </>}
  <FilmList data={data} onOpen={onOpen} onQueueStatus={onQueueStatus} busy={busy}/>
 </>;
}

/** The same video's other platforms, which the run folded into this row. */
const alsoOn=(row:RunRow)=>row.copies?.length?' · also on '+row.copies.map(c=>`${c.platform} (${multiple(c.multiple)})`).join(', '):'';

/** A keeper: the run's numbers and reason, and in place, on request, all five parts of the research. */
function KeeperCard({c,i,r,onOpen,fixture,saved,onSave,busy}:{c:Candidate;i:number;r?:Researched;onOpen:()=>void;fixture:boolean;saved:boolean;onSave?:()=>Promise<void>|void;busy:boolean}){
 const [open,setOpen]=useState(false),[saveError,setSaveError]=useState<string|null>(null),row=c.row,id='keeper-'+row.id.replace(/[^a-z0-9]/gi,'');
 // A failed save is said beside the button that was pressed; the success is the page's toast.
 const save=()=>{setSaveError(null);Promise.resolve(onSave?.()).catch(e=>setSaveError(failureText(e,'The post was not saved to your film list.')));};
 return <Card className="rm-row rm-keeper"><div className="rm-row-head"><span className="cw-mono">{String(i+1).padStart(2,'0')}</span><VerdictPill verdict={row.verdict}/><span className="cp-lift" title={THEIR_USUAL_HINT}>{multiple(row.multiple)} their usual · comments {x(row.commentsMultiple)}</span><small><Dot platform={row.platform}/><CreatorLink creator={row.creator} fixture={fixture}/> · {dateLabel(row.publishedAt)}{alsoOn(row)}{saved?' · on your film list':''}</small></div>
  <h3>“{row.hook??'No opening line collected'}”</h3><p className="rm-why">{row.why}</p>{row.twist&&<p className="rm-why"><strong>The one change.</strong> {row.twist}</p>}
  {c.review&&<p className="rm-why rm-review"><strong>Your review.</strong> {c.review.why}</p>}
  <div className="cp-evidence-actions"><button className="cw-button cw-primary" aria-expanded={open} aria-controls={id} onClick={()=>setOpen(!open)}>{open?'Hide the research ▴':'Show all five parts ▾'}</button><CopyButton label="Copy skeleton" disabled={!r?.research?.skeleton} title={!r?'Reading the research…':!r.research?r.error??'Research unavailable':!r.research.skeleton?'No skeleton for this verdict':undefined} text={()=>r?.research?skeletonText(r.research):''}/>{c.post?<button className="cw-button" onClick={onOpen}>Open post</button>:null}{!saved&&onSave&&!c.post?.queueBlockedReason&&<button className="cw-button" disabled={busy} onClick={save}>＋ Save to film list</button>}{row.url?<a className="cw-button" href={row.url} target="_blank" rel="noopener noreferrer">Open original ↗</a>:<span className="rm-no-source">No source URL recorded. Find the original before filming.</span>}</div>
  {saveError&&<Notice onDismiss={()=>setSaveError(null)}>{saveError}</Notice>}
  {open&&<div id={id} className="rm-keeper-detail">{!r?<p className="cw-muted" aria-busy="true">Reading the research…</p>:!r.research?<p role="alert">{r.error??'Research unavailable'}</p>:<><VerdictBlock r={r.research}/><BaselineBlock r={r.research}/><section><h4>WHERE PEOPLE LIKELY DROP OFF · ESTIMATE</h4><RetentionMap r={r.research} compact/></section><ScriptMapBlock r={r.research}/><SkeletonBlock r={r.research}/></>}</div>}
 </Card>;
}

/** The film list: what the owner chose to make, through Saved, Filming and Published. Removed items stay listed, last. */
function FilmList({data,onOpen,onQueueStatus,busy}:Pick<ScreenProps,'data'|'onOpen'|'onQueueStatus'|'busy'>){
 const [stage,setStage]=useState<'All'|QueueStatus>('All'),[rowError,setRowError]=useState<{id:string;text:string}|null>(null);
 // A failed status change is said on its own row, where the select was changed.
 const change=(id:string,status:QueueStatus)=>{setRowError(null);Promise.resolve(onQueueStatus(id,status)).catch(e=>setRowError({id,text:failureText(e,'The film-list status was not changed.')}));};
 const items=filmList(data.queue,stage),labels=['All',...FILM_STAGES,'Removed'].map(s=>s+' · '+filmList(data.queue,s as 'All').filter(q=>s!=='All'||q.status!=='Removed').length);
 const find=(id:string|null):ContentPost|undefined=>data.posts.find(p=>p.id===id)??data.lookups?.find(p=>p.id===id);
 return <Card><div className="cp-table-title cw-row-between"><span><strong>Film list</strong><small> · Saved → Filming → Published. Removed items stay listed under their own tab.</small></span><Segments compact label="Film list stage" items={labels} value={labels.find(l=>l.startsWith(stage+' '))??labels[0]} onChange={v=>setStage(v.split(' · ')[0] as 'All'|QueueStatus)}/></div>
  {items.map(q=>{const post=find(q.postId);return <div className={'cp-queue-row'+(q.status==='Removed'?' cp-removed':'')} key={q.id}>{post?<button className="cw-link cw-ellipsis cp-queue-open" onClick={()=>onOpen(post)} title="Open the post, its script and the original"><Hook post={{hook:q.hook,hookIsCaption:post.hookIsCaption}}/></button>:<span className="cw-ellipsis">“{q.hook}”</span>}<span>from {q.creator}</span><span title={THEIR_USUAL_HINT}>{multiple(q.lift)} their usual</span><select className={'cp-status cp-status-'+q.status.toLowerCase()} disabled={busy} aria-label={'Status for '+q.hook} value={q.status} onChange={e=>change(q.id,e.target.value as QueueStatus)}>{['Saved','Filming','Published','Removed'].map(s=><option key={s}>{s}</option>)}</select>{rowError?.id===q.id&&<Notice onDismiss={()=>setRowError(null)}>{rowError.text}</Notice>}</div>;})}
  {!items.length&&<Empty>{stage==='All'?'Nothing on your film list yet. Save a keeper from its post to start one.':`Nothing is ${stage.toLowerCase()} right now.`}</Empty>}
 </Card>;
}
