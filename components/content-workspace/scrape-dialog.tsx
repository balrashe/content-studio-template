'use client';
import {useEffect,useRef,useState} from 'react';
import {sumMeasured,usdCents} from '@/lib/format';
import {failureText,readApi} from '@/lib/client-api';
import './scrape-dialog.css';

/**
 * The paid "Scrape now" flow. Three deliberate steps, so money is never one click away:
 * pick a range and platforms (each priced live), read the total on a confirm step, then watch the
 * runs finish and get synced. Every number shown is the server's quote, and the server starts each
 * run with that quote as Apify's hard charge ceiling, so the total here is a maximum, not a guess.
 */
type TargetQuote={key:string;label:string;platform:string;scope:'own'|'competitors';expectedPosts:number;perPostUsd:number;quoteUsd:number;windowed:boolean;blocked:string|null};
type Quote={days:number;targets:TargetQuote[];runMaxUsd:number;cycleBudgetUsd:number;cycleSpentUsd:number|null;cycleLeftUsd:number;cycleSpentReason?:string|null};
type Started={key:string;label:string;runId:string|null;quoteUsd:number;error:string|null};
type RunState={id:string;status:string;usd:number|null;items:number|null};
type Step='pick'|'confirm'|'running'|'done';

export const RANGES=[3,5,7];
const DEFAULT_KEYS=['ig-own','tt-own','yt-own','fb-own'];
const TERMINAL=['SUCCEEDED','FAILED','ABORTED','TIMED-OUT','TIMED_OUT'];
/** Dollar amounts here keep their cents, so a quote and a budget line up. One formatter for the whole app (lib/format.ts). */
export const usd=usdCents;
/**
 * fetch rejects with a TypeError only when no response arrived: offline, an expired Access sign-in
 * redirecting to its login page, or a content blocker. The route is /api/scrape, not /api/collect,
 * because tracker lists block POSTs to /api/collect as an analytics beacon.
 */
export const OFFLINE='The request did not reach the server, so nothing was started or charged. Reload the page and sign in again; if it keeps happening, turn off the ad or tracker blocker for this site.';
/** Sum of the selected, unblocked quotes. The confirm step and the POST both use this one number. */
export const selectedTotal=(q:Quote|null,keys:string[])=>q?q.targets.filter(t=>keys.includes(t.key)&&!t.blocked).reduce((a,t)=>a+t.quoteUsd,0):0;

export function ScrapeDialog({open,onClose,onFinished,send=fetch}:{open:boolean;onClose:()=>void;onFinished:()=>Promise<void>|void;send?:typeof fetch}){
 const [days,setDays]=useState(7),[keys,setKeys]=useState<string[]>(DEFAULT_KEYS),[quote,setQuote]=useState<Quote|null>(null),[loading,setLoading]=useState(false);
 const [step,setStep]=useState<Step>('pick'),[error,setError]=useState<string|null>(null),[started,setStarted]=useState<Started[]>([]),[states,setStates]=useState<RunState[]>([]),[syncNote,setSyncNote]=useState('');
 const poll=useRef<ReturnType<typeof setInterval>|null>(null),inFlight=useRef(false);

 useEffect(()=>{if(!open||step!=='pick')return;let live=true;
  // eslint-disable-next-line react-hooks/set-state-in-effect -- the price shown must be marked as loading before the new range is quoted
  setLoading(true);setError(null);
  send('/api/scrape?days='+days).then(r=>readApi<Quote>(r,'Pricing the scrape')).then(d=>{if(live)setQuote(d);})
   .catch(e=>{if(live)setError(e instanceof TypeError?OFFLINE:failureText(e,'Could not price the scrape.'));}).finally(()=>{if(live)setLoading(false);});
  return()=>{live=false;};},[open,days,step,send]);
 useEffect(()=>()=>{if(poll.current)clearInterval(poll.current);},[]);
 // A real modal: focus moves into it on open, Tab and Shift+Tab stay inside it, Escape closes it, and focus returns to
 // the button that opened it. Closing while runs are going is the same as "Close and keep running".
 const box=useRef<HTMLElement>(null);
 useEffect(()=>{
  if(!open)return;
  const opener=document.activeElement instanceof HTMLElement?document.activeElement:null;
  box.current?.querySelector<HTMLElement>('h2')?.focus();
  return()=>{opener?.focus();};
 },[open]);
 function trap(e:React.KeyboardEvent){
  if(e.key==='Escape'){e.preventDefault();close();return;}
  if(e.key!=='Tab'||!box.current)return;
  const items=[...box.current.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),a[href],[tabindex="0"]')];
  if(!items.length)return;
  const first=items[0],last=items[items.length-1],at=document.activeElement;
  if(e.shiftKey&&(at===first||!box.current.contains(at))){e.preventDefault();last.focus();}
  else if(!e.shiftKey&&at===last){e.preventDefault();first.focus();}
 }

 if(!open)return null;
 const total=selectedTotal(quote,keys);
 const chosen=quote?.targets.filter(t=>keys.includes(t.key))??[];
 const overBudget=!!quote&&total>quote.cycleLeftUsd+1e-9;
 const toggle=(k:string)=>setKeys(cur=>cur.includes(k)?cur.filter(x=>x!==k):[...cur,k]);
 function close(){if(poll.current)clearInterval(poll.current);poll.current=null;setStep('pick');setStarted([]);setStates([]);setError(null);setSyncNote('');onClose();}

 async function start(){
  setError(null);setStep('running');
  try{
   const r=await send('/api/scrape',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({days,keys:chosen.filter(t=>!t.blocked).map(t=>t.key),acceptedTotalUsd:Number(total.toFixed(2))})});
   const d=await r.json() as {started?:Started[];requote?:Quote|null;error?:string|null};
   if(d.requote){setQuote(d.requote);setStep('confirm');setError(d.error||'The price changed. Check it and confirm again.');return;}
   if(!r.ok||d.error)throw new Error(d.error||'The scrape did not start.');
   const runs=d.started??[];setStarted(runs);
   const ids=runs.map(s=>s.runId).filter((x):x is string=>!!x);
   if(!ids.length){setStep('done');setError('Nothing started. See each platform below.');return;}
   poll.current=setInterval(()=>void check(ids),5000);void check(ids);
  }catch(e){setStep('confirm');setError(e instanceof TypeError?OFFLINE:e instanceof Error?e.message:'The scrape did not start.');}
 }

 async function check(ids:string[]){
  // A slow status read must not overlap the next tick, or two ticks could both see "finished" and sync twice.
  if(inFlight.current)return;inFlight.current=true;
  try{
   const r=await send('/api/scrape?runs='+ids.join(','));const d=await r.json() as {runs?:RunState[];error?:string};
   if(!r.ok||d.error)throw new Error(d.error||'Could not read progress.');
   const runs=d.runs??[];setStates(runs);
   if(runs.length===ids.length&&runs.every(s=>TERMINAL.includes(s.status))){
    if(poll.current)clearInterval(poll.current);poll.current=null;
    // Sync is free: it re-reads the runs that just finished and merges them into your posts.
    setSyncNote('Importing the new posts…');
    const s=await send('/api/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});const sd=await s.json() as {imported?:number;error?:string|null};
    setSyncNote(s.ok&&!sd.error?(typeof sd.imported==='number'?`Imported ${sd.imported} posts.`:'Imported the new posts; the import did not report a count.'):`Scrape finished, but the import failed: ${sd.error||'HTTP '+s.status}. The hourly sync will retry.`);
    await onFinished();setStep('done');
   }
  }catch(e){setError(e instanceof Error?e.message:'Could not read progress.');}
  finally{inFlight.current=false;}
 }

 // A run Apify has not priced yet is unknown, so the total says how many runs it covers rather than adding it as $0.
 const spent=sumMeasured(states.map(s=>s.usd));
 return <div className="cw-scrape-backdrop" role="presentation" onClick={e=>{if(e.target===e.currentTarget&&step!=='running')close();}}>
  <section ref={box} className="cw-scrape" role="dialog" aria-modal="true" aria-labelledby="cw-scrape-title" onKeyDown={trap}>
   <header><h2 id="cw-scrape-title" tabIndex={-1}>Scrape new data</h2>{step!=='running'&&<button className="cw-link" onClick={close} aria-label="Close">Close</button>}</header>

   {step==='pick'&&<>
    <p className="cw-scrape-warn"><strong>This costs money.</strong> Scraping starts paid Apify runs and uses your Apify credit. Your saved Apify tasks also run on the schedule you set in Apify (the setup guide suggests 8:20am studio time), and Apify bills those runs too. The deployed app sets their window each morning: your accounts’ last 3 days, competitors’ last day (up to 10 posts each), and every account’s last 7 days on Sundays. Use this only to refresh sooner or reach further back.</p>
    <div className="cw-scrape-range" role="radiogroup" aria-label="How far back">{RANGES.map(n=><button key={n} role="radio" aria-checked={days===n} className={'cw-button cw-small'+(days===n?' cw-primary':'')} onClick={()=>setDays(n)}>Last {n} days</button>)}</div>
    {loading&&!quote?<p className="cw-muted">Pricing each platform…</p>:quote&&<ul className="cw-scrape-list">{quote.targets.map(t=><li key={t.key} className={t.blocked?'cw-scrape-blocked':''}>
     <label><input type="checkbox" checked={keys.includes(t.key)} disabled={!!t.blocked} onChange={()=>toggle(t.key)}/><span><strong>{t.label}</strong><small>{t.blocked??(t.windowed?`~${t.expectedPosts} posts`:`~${t.expectedPosts} posts · this scraper cannot filter by date, it always pulls the whole profile`)}</small></span></label>
     <span className="cw-scrape-price">{t.blocked?'—':'up to '+usd(t.quoteUsd)}</span></li>)}</ul>}
    {quote&&<p className="cw-muted cw-scrape-budget">This app’s budget for runs it starts, this billing cycle: {quote.cycleSpentUsd===null?<>spend unknown ({quote.cycleSpentReason??'the ledger could not be read'}) of {usd(quote.cycleBudgetUsd)}</>:<>{usd(quote.cycleSpentUsd)} of {usd(quote.cycleBudgetUsd)} reserved · {usd(quote.cycleLeftUsd)} left</>}. Apify’s account-wide usage on Overview counts every run on the account.</p>}
    <footer><span className="cw-scrape-total">Total: <strong>up to {usd(total)}</strong></span><button className="cw-button cw-primary" disabled={loading||!total||overBudget} onClick={()=>{setError(null);setStep('confirm');}}>Review cost</button></footer>
    {overBudget&&<p className="cw-scrape-error" role="alert">{quote!.cycleSpentUsd===null?'This cycle’s spend could not be read, so nothing can be started until it can. Nothing was charged.':`That is more than the ${usd(quote!.cycleLeftUsd)} left this cycle. Untick a platform or pick a shorter range.`}</p>}
   </>}

   {step==='confirm'&&<>
    <div className="cw-scrape-confirm"><p>If you click <strong>Scrape and charge</strong>, Apify will charge your account <strong>up to {usd(total)}</strong> for the last {days} days of:</p>
     <ul>{chosen.filter(t=>!t.blocked).map(t=><li key={t.key}>{t.label} · up to {usd(t.quoteUsd)}</li>)}</ul>
     <p className="cw-muted">Each run stops at its price, so the charge cannot go over this total. It usually comes in under it.</p></div>
    <footer><button className="cw-button" onClick={()=>setStep('pick')}>Back</button><button className="cw-button cw-primary cw-scrape-go" onClick={()=>void start()}>Scrape and charge up to {usd(total)}</button></footer>
   </>}

   {(step==='running'||step==='done')&&<>
    <ul className="cw-scrape-list">{started.map(s=>{const st=states.find(x=>x.id===s.runId);return <li key={s.key}><span><strong>{s.label}</strong><small>{s.error?s.error:st?`${st.status.toLowerCase()}${st.items!=null?' · '+st.items+' posts':''}`:'starting…'}</small></span><span className="cw-scrape-price">{st?.usd!=null?usd(st.usd):'—'}</span></li>;})}</ul>
    {step==='running'&&<p className="cw-muted">Runs usually take one to three minutes. You can close this; the hourly sync will import them anyway.</p>}
    {syncNote&&<p role="status">{syncNote}</p>}
    {step==='done'&&<footer><span className="cw-scrape-total">Charged so far: <strong>{usd(spent.total)}</strong>{spent.measured<started.length&&<small> · {spent.measured} of {started.length} runs priced by Apify so far</small>}</span><button className="cw-button cw-primary" onClick={close}>Done</button></footer>}
    {step==='running'&&<footer><button className="cw-button" onClick={close}>Close and keep running</button></footer>}
   </>}
   {error&&<p className="cw-scrape-error" role="alert">{error}</p>}
  </section>
 </div>;
}
