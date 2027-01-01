'use client';
import {useEffect,useId,useRef,useState} from 'react';
import Link from 'next/link';
import {Sheet,SheetContent,SheetTitle,SheetDescription} from '@/components/ui/sheet';
import type {ContentPost,QueueStatus} from '@/lib/content-workspace/model';
import type {Post} from '@/lib/model';
import {withDetail} from '@/lib/content-workspace/provider';
import {Dot,Hook,RowThumb,number,multiple,dateLabel,THEIR_USUAL_HINT,YOUR_USUAL_HINT} from './ui';
import {CreatorLink} from './creator-link';
import './post-drawer.css';
import './film-button.css';
import {OwnRetentionChart,RemakeTab,RetentionMap,VerdictPill,usePostDetail,useRemake} from './remake';
import ResearchPanel from '@/components/research-panel';
import {useApifyKeyRejected} from './apify-usage';
import {APIFY_KEY_REJECTED} from '@/lib/apify-key';
import {ReviewForm} from './review-form';
import {duration,usdCents} from '@/lib/format';

/**
 * What one transcript costs, quoted before the click.
 *
 * Roughly a tenth of a cent per video on the current actors. It is an estimate and is labelled as
 * one: the actual charge lands on the Apify balance, not here, and the plan hard-caps at $19 a
 * month. The server owns the real limit; this number exists so the owner is never surprised by a
 * spend they did not see coming.
 */
export const TRANSCRIPT_UNIT_COST=0.001;
/** Sub-cent amounts need three places or the quote reads as free, which it is not. */
export const money=(v:number)=>usdCents(v);
export const durationLabel=(seconds:number|null)=>duration(seconds);
/** A labelled handoff fixture may carry its own quoted price; live posts use the unit cost. */
export const estimatedCost=(post:ContentPost,mode:'fixture'|'live')=>mode==='fixture'&&post.fixtureTranscriptCost!==undefined?post.fixtureTranscriptCost:TRANSCRIPT_UNIT_COST;

/**
 * The refusals this page can answer without asking the server, worded as the server words them.
 *
 * Only the three that are knowable from the row itself. Everything else — the daily spend cap, an
 * actor that returns no speech, a concurrent review — stays server-side and comes back as a
 * sentence, because a second limit implemented here could disagree with the authoritative one.
 */
export function transcribeBlock(post:ContentPost):string|null{
 if(post.sponsored)return 'This post is a paid partnership, so we do not pay to transcribe an ad.';
 if(!post.url)return 'No source URL was recorded for this post, so there is nothing to send to a transcript actor.';
 if(post.platform!=='Instagram'&&post.platform!=='TikTok')return `No transcript actor is wired up for ${post.platform} yet, so this post cannot be transcribed.`;
 return null;
}

export type PurchaseOutcome={kind:'bought';post:Post}|{kind:'refused';reason:string;post:Post|null}|{kind:'failed';message:string};
export type PurchaseState={phase:'idle'}|{phase:'confirm'}|{phase:'working'}|{phase:'refused';reason:string}|{phase:'failed';message:string};
export type PurchaseAction={type:'ask'}|{type:'cancel'}|{type:'confirm'}|{type:'settle';outcome:PurchaseOutcome};

/**
 * Read POST /api/transcribe.
 *
 * `{ran:false,reason}` arrives with HTTP 200 and is not a fault: the route declines to pay to
 * transcribe an ad, to fetch a post with no URL, to re-buy a script it already holds, or to run an
 * actor that does not exist for the platform. Each of those is an answer, and the sentence is shown
 * as written rather than translated into a crash. `error` is the only field that means the request
 * itself went wrong.
 */
export function readTranscribe(body:unknown):PurchaseOutcome{
 if(typeof body!=='object'||body===null)return {kind:'failed',message:'The transcript service returned an answer this page could not read.'};
 const value=body as {ran?:unknown;post?:unknown;reason?:unknown;error?:unknown};
 if(typeof value.error==='string'&&value.error)return {kind:'failed',message:value.error};
 const post=typeof value.post==='object'&&value.post!==null?value.post as Post:null;
 if(value.ran===true)return post?{kind:'bought',post}:{kind:'failed',message:'The transcript service reported a purchase but returned no post, so nothing could be shown.'};
 if(value.ran===false)return {kind:'refused',reason:typeof value.reason==='string'&&value.reason?value.reason:'The transcript service declined this post without giving a reason.',post};
 return {kind:'failed',message:'The transcript service returned an answer this page could not read.'};
}

/**
 * The state machine, and the only place a spend is authorised.
 *
 * `spend` is true for exactly one transition — confirm, from the confirming state — so a click on
 * Buy can never reach the network on its own. A test enumerates every state and action to hold
 * that property in place, because this is the button that charges a balance the plan caps at $19.
 */
export function nextPurchase(state:PurchaseState,action:PurchaseAction):{state:PurchaseState;spend:boolean}{
 // A request already in flight has been paid for. Neither button may restart or abandon it.
 if(state.phase==='working'&&action.type!=='settle')return {state,spend:false};
 if(action.type==='ask')return {state:{phase:'confirm'},spend:false};
 if(action.type==='cancel')return {state:{phase:'idle'},spend:false};
 if(action.type==='confirm')return state.phase==='confirm'?{state:{phase:'working'},spend:true}:{state,spend:false};
 const outcome=action.outcome;
 if(outcome.kind==='bought')return {state:{phase:'idle'},spend:false};
 if(outcome.kind==='refused')return {state:{phase:'refused',reason:outcome.reason},spend:false};
 return {state:{phase:'failed',message:outcome.message},spend:false};
}

/** Buy one transcript. Exported so a test can drive it against a mocked endpoint. */
export async function requestTranscript(id:string,send:typeof fetch=fetch):Promise<PurchaseOutcome>{
 let response:Response;
 try{response=await send('/api/transcribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({post_id:id})});}
 catch(e){return {kind:'failed',message:(e instanceof Error?e.message:'The request did not reach the transcript service.')+' The purchase may or may not have started.'};}
 // Text first, then parse: a platform error page is HTML, and reading it as JSON throws the status away.
 const text=await response.text().catch(()=>'');
 let body:unknown=null;
 try{body=JSON.parse(text);}catch{body=null;}
 if(body===null)return {kind:'failed',message:unreadableAnswer(response.status,response.headers?.get?.('cf-ray')??null)};
 return readTranscribe(body);
}

/**
 * What to tell the owner when the endpoint answered with something that is not JSON.
 *
 * Our own route always answers JSON, so an HTML body means the platform replied before or instead of
 * it: Cloudflare returns a bare 502/503/504/524 page when a Worker runs out of CPU or subrequests or
 * outlives its connection. The honest facts are that nothing here knows whether the actor started,
 * that the server's daily ledger is the authority on spend, and that one retry is reasonable.
 * The ray id is the one string that lets the request be found in Cloudflare's logs.
 */
export function unreadableAnswer(status:number,ray:string|null):string{
 const tail=ray?` Cloudflare ray ${ray}.`:'';
 if([502,503,504,524].includes(status))return `The server did not answer in time or hit a limit (HTTP ${status}). Nothing is charged unless today's ledger says so. Retry once; if it fails again, send this error.${tail}`;
 return `The transcript service answered ${status} with nothing this page could read. Nothing is charged unless today's ledger says so.${tail}`;
}

type FilmList={status:QueueStatus|null;onSet:(post:ContentPost,status:QueueStatus)=>Promise<void>};
/** `remakeDays` is the Ideas window: the Research verdict is placed in that run, so the drawer says what the Ideas page says. */
export function PostDrawer({post,mode,onClose,film,onReviewed,remakeDays}:{post:ContentPost|null;mode:'fixture'|'live';onClose:()=>void;film?:FilmList;onReviewed?:(post:ContentPost)=>void;remakeDays?:number}){
 // The sheet has no trigger element (a row's Open button only calls setDetail), so the dialog has nowhere to return focus
 // and a keyboard user would restart from the top of the page. Remember what had focus as it opens, start focus on the
 // drawer itself rather than its first button (which is a write), and give focus back to the opener on close.
 const opener=useRef<HTMLElement|null>(null);
 return <Sheet open={!!post} onOpenChange={next=>{if(!next)onClose();}}><SheetContent className="cw-drawer" onOpenAutoFocus={e=>{const at=document.activeElement;opener.current=at instanceof HTMLElement&&at!==document.body?at:null;e.preventDefault();(e.currentTarget as HTMLElement).focus();}} onCloseAutoFocus={e=>{const back=opener.current;opener.current=null;if(back?.isConnected){e.preventDefault();back.focus();}}}>{post&&<DrawerBody key={post.id} post={post} mode={mode} film={film} onReviewed={onReviewed} remakeDays={remakeDays}/>}</SheetContent></Sheet>;
}

/**
 * One click from "that worked for them" to "I should make that": saves the post to the film list
 * on the Ideas page, then tracks it through Filming and Published. Free, reversible, no review step.
 */
export function FilmButton({post,film}:{post:ContentPost;film:FilmList}){
 const [busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null);
 const status=film.status&&film.status!=='Removed'?film.status:null;
 async function set(next:QueueStatus){setBusy(true);setError(null);try{await film.onSet(post,next);}catch(e){setError(e instanceof Error?e.message:'Could not update your film list.');}finally{setBusy(false);}}
 if(post.queueBlockedReason)return <div className="cw-film"><button className="cw-button" disabled title={post.queueBlockedReason}>Save to film list</button><small>{post.queueBlockedReason}</small></div>;
 return <div className="cw-film">{status
  ?<><span className="cw-film-saved">✓ On your film list</span><select className="cw-button" aria-label="Film list status" value={status} disabled={busy} onChange={e=>void set(e.target.value as QueueStatus)}>{(['Saved','Filming','Published'] as const).map(s=><option key={s}>{s}</option>)}</select><button className="cw-link" disabled={busy} onClick={()=>void set('Removed')}>Remove</button><Link className="cw-link" href="/ideas">See list</Link></>
  :<button className="cw-button" disabled={busy} onClick={()=>void set('Saved')}>{busy?'Saving…':'＋ Save to film list'}</button>}
  {error&&<small className="cw-film-error" role="alert">{error}</small>}</div>;
}

function DrawerBody({post,mode,film,onReviewed,remakeDays}:{post:ContentPost;mode:'fixture'|'live';film?:FilmList;onReviewed?:(post:ContentPost)=>void;remakeDays?:number}){
 const [tab,setTab]=useState('Overview');
 // Tabs follow the ARIA tabs pattern: one tab stop, arrow keys (and Home/End) move between enabled tabs and select them.
 const base=useId(),tabId=(t:string)=>base+'-tab-'+t.replace(/\W/g,''),panelId=base+'-panel';
 function tabKeys(e:React.KeyboardEvent<HTMLDivElement>){
  const tabs=[...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=tab]:not([disabled])')],at=tabs.indexOf(document.activeElement as HTMLButtonElement);
  if(at<0)return;
  const next=e.key==='ArrowRight'?(at+1)%tabs.length:e.key==='ArrowLeft'?(at-1+tabs.length)%tabs.length:e.key==='Home'?0:e.key==='End'?tabs.length-1:null;
  if(next===null)return;e.preventDefault();tabs[next].focus();setTab(tabs[next].textContent??'Overview');
 }
 // A purchase answers with the updated row, so the script appears without a reload. It is kept as the
 // stored row and laid over the current prop, so a review saved afterwards (which replaces the prop)
 // does not hide the script, and the script does not hide the review.
 const [bought,setBought]=useState<Post|null>(null);
 const [notice,setNotice]=useState<string|null>(null);
 // A listed row has no script, beats or review fields; they are read for this one post when the drawer opens.
 const detail=usePostDetail(post,mode);
 const row=detail.post?withDetail(post,detail.post):post,p=bought?withDetail(row,bought):row;
 // Manual review needs the live row's stored fields and version; the handoff fixture has neither.
 const canReview=mode==='live'&&!!onReviewed&&!!row.review;
 // A bought transcript changes the map, so the fetch keys on the purchase as well as the id.
 const remake=useRemake(p.id,mode,bought?.transcript?.length??0,p.own?undefined:remakeDays);
 function resolve(outcome:PurchaseOutcome){
  // A refusal can still carry a post: "already transcribed" hands back what exists rather than
  // spending again, and that script is worth showing.
  if(outcome.kind==='bought'){setBought(outcome.post);setNotice('Transcript bought and saved with this post.');}
  else if(outcome.kind==='refused'&&outcome.post){setBought(outcome.post);setNotice(outcome.reason);}
 }
 return <><header className="cw-drawer-head"><SheetDescription>POST INTELLIGENCE · METRICS, SCRIPT AND RESEARCH</SheetDescription><div className="cw-drawer-meta"><Dot platform={p.platform}/>{p.platform}<span className="cw-chip">{p.own?'You':'Competitor'}</span><span>{p.outside?p.creator:<CreatorLink creator={p.creator} own={p.own} fixture={mode==='fixture'}/>} · {dateLabel(p.publishedAt)}</span></div><div className="cw-drawer-titlerow"><RowThumb id={p.id} src={p.thumbnail} platform={p.platform} url={p.url} alt={p.hook||p.creator} className="cw-drawer-thumb"/><SheetTitle><Hook post={p}/></SheetTitle></div></header><div className="cw-drawer-metrics">{[['Views',number(p.views)],['Comments',number(p.comments)],['Likes',number(p.likes)],['Saves',number(p.saves)],[p.own?'vs your usual':'vs their usual',multiple(p.multiple)]].map(([label,value])=><div key={label} title={label.startsWith('vs')?(p.own?YOUR_USUAL_HINT+' The Research tab judges your posts against your floor instead, a different number.':THEIR_USUAL_HINT):undefined}><span>{label}</span><strong>{value}</strong></div>)}</div><div className="cw-drawer-original">{p.url?<a className="cw-button cw-primary" href={p.url} target="_blank" rel="noopener noreferrer">Open the original on {p.platform} ↗</a>:<button className="cw-button cw-primary" disabled title="No original URL was supplied">Open the original on {p.platform} ↗</button>}{film&&!p.own&&<FilmButton post={p} film={film}/>}</div><div className="cw-drawer-tabs" role="tablist" aria-label="Post details" onKeyDown={tabKeys}>{['Overview','Script','Research','Edit review'].map(t=><button key={t} id={tabId(t)} role="tab" aria-selected={tab===t} aria-controls={panelId} tabIndex={tab===t?0:-1} disabled={t==='Edit review'&&!canReview} title={t==='Edit review'&&!canReview?'Review editing needs your live data.':undefined} onClick={()=>setTab(t)}>{t}</button>)}</div><div className="cw-drawer-body" role="tabpanel" id={panelId} aria-labelledby={tabId(tab)} tabIndex={0}>{tab==='Overview'?<>{p.own&&mode==='live'&&<section className="rm-overview"><h4>YOUR RETENTION · REAL</h4>{remake.research?remake.research.own?<OwnRetentionChart r={remake.research}/>:<p className="cw-muted">No platform insights for this post yet. OneUp reads your own posts each sync; YouTube lags 1 to 3 days, and Facebook reports no retention.</p>:remake.error?<p role="alert">{remake.error}</p>:<p className="cw-muted">Reading your insights…</p>}</section>}<section className="rm-overview"><div className="rm-head"><div><h4>{p.own?'SCRIPT CHECK · ESTIMATE':'WHERE PEOPLE LIKELY DROP OFF · ESTIMATE'}</h4>{remake.research&&!p.own&&<VerdictPill verdict={remake.research.verdict.verdict}/>}</div></div>{mode==='fixture'?<p className="cw-muted">Drawn from live transcripts only; the sample preview has none.</p>:remake.error?<p role="alert">{remake.error}</p>:remake.research?<><RetentionMap r={remake.research} compact onScript={()=>setTab('Script')}/><button className="cw-link" onClick={()=>setTab('Research')}>Full map, script and verdict on the Research tab</button></>:<p className="cw-muted">Mapping the script…</p>}</section><section><h4>WHY IT MAY HAVE WORKED</h4><p>{p.drawerWhy??p.why??'No review yet. An observation is not a proven cause.'}</p></section><section><h4>STRUCTURE</h4>{p.beats.length?p.beats.map((b,i)=><div className="cw-beat" key={i}><time>{b.t}</time><span>{b.text}</span></div>):<p>No structure reviewed yet.</p>}</section><div className="cw-drawer-pair"><section><h4>CTA</h4><p>{p.cta??'Not collected'}</p></section><section><h4>THEMES</h4>{p.themes.length?p.themes.map(t=><span className="cw-chip" key={t}>{t}</span>):<p>Not reviewed</p>}</section></div><section className="cw-measure"><h4>HOW THIS IS MEASURED</h4><p>{p.baseline===null?'Not enough prior measured posts to know the usual yet.':p.own?`${multiple(p.multiple)} your usual: your usual is the median of your 12 prior measured posts on ${p.platform}, ${number(p.baseline)} views. The Research tab judges your posts against the floor you set instead (vs floor), a different number.`:`${multiple(p.multiple)} their usual: ${p.creator}'s usual is the median of their 12 prior measured posts, ${number(p.baseline)} views.`} Views are lifetime counts. {p.sponsored?'Sponsored · set aside.':''}{mode==='fixture'?' Sample data; prior-post aggregates are supplied separately.':''}</p></section></>:tab==='Edit review'&&canReview?<ReviewForm post={p} onSaved={saved=>onReviewed!(withDetail(post,saved))}/>:tab==='Research'?<><RemakeTab research={remake.research} error={remake.error} mode={mode} own={p.own} onScript={()=>setTab('Script')}/>{mode==='live'&&<ResearchPanel id={p.id}/>}</>:<ScriptTab post={p} mode={mode} notice={notice} detail={bought?null:detail} onDismiss={()=>setTab('Overview')} onResolved={resolve}/>}</div></>;
}

/**
 * The Script tab: what was said, or the offer to buy it.
 *
 * Split out of the drawer body so every one of its states can be rendered and read in a test
 * without driving a tab control first.
 */
export function ScriptTab({post:p,mode,notice,onDismiss,onResolved,detail}:{post:ContentPost;mode:'fixture'|'live';notice:string|null;onDismiss:()=>void;onResolved:(outcome:PurchaseOutcome)=>void;detail?:{loading:boolean;error:string|null}|null}){
 // Until this post's script has been read, the row cannot say there is none, so nothing is offered for sale yet.
 if(!p.transcript.length&&detail?.loading)return <section><h4>SCRIPT</h4><p className="cw-muted" role="status">Reading the script…</p></section>;
 if(!p.transcript.length&&detail?.error)return <section><h4>SCRIPT</h4><p role="alert">{detail.error}</p><p className="cw-muted">Close and reopen this post to try again. Nothing is offered for sale until the stored script has been read.</p></section>;
 return <>{notice&&<p className="cw-buy-notice" role="status">{notice}</p>}<section><h4>{p.transcript.length?'SPOKEN SCRIPT':'CAPTION · FREE'}</h4>{p.transcript.length?p.transcript.map((b,i)=><div className="cw-beat" key={i}><time>{b.t}</time><span>{b.text}</span></div>):<><p className="cw-muted">{p.caption?(mode==='fixture'?'No captions on source · Only the caption text below was collected.':'No spoken script collected. The caption below is what the creator wrote, not words said in the video.'):'No spoken script collected. Source caption availability is unknown.'}</p><p>{p.caption??(p.hookIsCaption?`${p.hook} (the first line; the full caption was not stored)`:'No caption collected.')}</p></>}</section>{!p.transcript.length&&<BuyTranscript post={p} mode={mode} onDismiss={onDismiss} onResolved={onResolved}/>}{!p.transcript.length&&!transcribeBlock(p)&&<section><h4>WHAT YOU GET</h4>{['80%','95%','60%'].map((width,i)=><div className="cw-beat" key={width}><span className="cw-mono">{['0:00','0:07','0:19'][i]}</span><span className="cw-buy-sample" style={{width}}/></div>)}<p className="cw-muted">Timestamped spoken segments, stored with the post. Bought once, kept forever.</p></section>}</>;
}

/**
 * The one control on this page that spends money.
 *
 * Offered only when the post has no script yet — the caller decides that — and enabled unless the
 * row itself makes a purchase impossible. Clicking it opens a confirmation; nothing reaches the
 * network until that confirmation is accepted. All this wrapper does is hold the phase and run the
 * request the reducer authorises, so the view below can be read in any phase without a browser.
 */
export function BuyTranscript({post,mode,onDismiss,onResolved}:{post:ContentPost;mode:'fixture'|'live';onDismiss:()=>void;onResolved:(outcome:PurchaseOutcome)=>void}){
 const [state,setState]=useState<PurchaseState>({phase:'idle'});
 const mounted=useRef(true);
 const keyRejected=useApifyKeyRejected(mode==='fixture');
 useEffect(()=>()=>{mounted.current=false;},[]);
 async function act(action:PurchaseAction){
  const step=nextPurchase(state,action);
  setState(step.state);
  if(!step.spend)return;
  const outcome=await requestTranscript(post.id);
  // The charge, if any, has already happened on the server. A closed drawer only means there is no
  // longer anywhere to report it.
  if(!mounted.current)return;
  setState(nextPurchase({phase:'working'},{type:'settle',outcome}).state);
  onResolved(outcome);
 }
 return <PurchaseView post={post} mode={mode} state={state} onAsk={()=>act({type:'ask'})} onConfirm={()=>act({type:'confirm'})} onCancel={()=>act({type:'cancel'})} onDismiss={onDismiss} keyRejected={keyRejected}/>;
}

/** Every phase of the purchase, as markup. Stateless on purpose: see BuyTranscript. */
export function PurchaseView({post,mode,state,onAsk,onConfirm,onCancel,onDismiss,keyRejected=false}:{post:ContentPost;mode:'fixture'|'live';state:PurchaseState;onAsk:()=>void;onConfirm:()=>void;onCancel:()=>void;onDismiss:()=>void;keyRejected?:boolean}){
 const confirmRef=useRef<HTMLButtonElement>(null);
 // The Buy button is replaced by the confirmation, so keyboard focus has to follow it or it falls
 // to the document and the step reads as nothing having happened.
 useEffect(()=>{if(state.phase==='confirm')confirmRef.current?.focus();},[state.phase]);
 // A post that can never be bought gets only the reason: a price, a disabled button and a spend warning for something that cannot happen are noise.
 const cannot=transcribeBlock(post);
 if(cannot)return <section className="cw-spend"><div className="cw-buy-note" role="note"><h4>CANNOT BE TRANSCRIBED</h4><p>{cannot}</p></div></section>;
 const block=keyRejected?APIFY_KEY_REJECTED:null,preview=mode==='fixture',working=state.phase==='working';
 const cost=money(estimatedCost(post,mode)),length=durationLabel(post.duration);
 return <section className="cw-spend" aria-busy={working||undefined}>
  <h3>Get the spoken script <small>Spends money</small></h3>
  <p>Sends the video to a transcription service. Charged to your Apify balance. Not reversible.</p>
  <dl className="cw-buy-facts">
   <div><dt>Estimated cost</dt><dd>{cost}</dd></div>
   <div><dt>Video length</dt><dd>{length??'Unknown'}</dd></div>
  </dl>
  {state.phase==='confirm'
   ?<div className="cw-buy-confirm"><p>Confirm this purchase. One transcript for this {post.platform} video{length?` of ${length}`:''}, about <span className="cw-buy-cost">{cost}</span>, charged to your Apify balance now. It cannot be undone.</p><button ref={confirmRef} className="cw-button cw-primary" onClick={onConfirm}>Yes, buy it for {cost}</button><button className="cw-button" onClick={onCancel}>Cancel</button></div>
   :<><button className="cw-button cw-primary" disabled={working||preview||!!block} title={preview?'Purchases are disabled in the sample preview.':block??undefined} onClick={onAsk}>{working?'Buying…':'Buy transcript · '+cost}</button><button className="cw-button" disabled={working} onClick={onDismiss}>Not now</button></>}
  {working&&<p className="cw-buy-working" role="status">Buying the transcript. This takes a few seconds. Leave this open.</p>}
  {state.phase==='refused'&&<div className="cw-buy-note" role="status"><h4>NOT PURCHASED</h4><p>{state.reason}</p><button className="cw-button" onClick={onCancel}>Back</button></div>}
  {state.phase==='failed'&&<div className="cw-buy-failed" role="alert"><h4>THE REQUEST DID NOT COMPLETE</h4><p>{state.message}</p><button className="cw-button" onClick={onCancel}>Back</button></div>}
  {block&&<div className="cw-buy-note" role="note"><h4>{block===APIFY_KEY_REJECTED?"APIFY KEY NEEDS SWAPPING":"CANNOT BE TRANSCRIBED"}</h4><p>{block}</p></div>}
  <p className="cw-muted">{preview?'Purchases are disabled in the sample preview.':'A daily spend limit is enforced on the server. If today\u2019s is spent, this says so instead of charging you.'}</p>
 </section>;
}
