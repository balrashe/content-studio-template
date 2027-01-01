'use client';
import {useEffect,useMemo,useRef,useState,type FormEvent} from 'react';
import {api,failureText} from '@/lib/client-api';
import type {Platform} from '@/lib/content-workspace/model';
import {isStale,summarize,totalFollowers,withinDays,type UgcAccountView,type UgcClient,type UgcPayload,type UgcPost} from '@/lib/ugc-model';
import {allocatePayments,estimateClient,money,moneyFor,progressLabel,retainerProgress,reportedHeadline,reportedLabel,reportedTotals,termsFor,termsLabel,type PostEstimate,type Reported,type UgcPayment} from '@/lib/ugc-pay';
import {Card,CardTitle,Dot,Empty,Notice,RowThumb,Segments,Skeleton,dateLabel,number,platformNames,usePaged,useToast} from './ui';
import {ago as agoAt,dateTime,isoDay,measuredText,percent as percentOf,UNKNOWN} from '@/lib/format';
import './ugc.css';

/** Engagement rates are small, so under 10% they keep a second decimal. */
const percent=(v:number|null)=>percentOf(v,v!==null&&v<0.1?2:1);
const sourceName=(s:string|null|undefined)=>s==='apify'?'Apify':'OneUp';
const ago=(iso:string|null)=>agoAt(iso);
// OneUp's TikTok and Instagram covers are signed CDN links that expire in about a day; every 8-hour
// read stores a fresh one, and a link that has lapsed anyway falls back to the empty tile, as on Decode.
const https=(u:string|null)=>u&&/^https:\/\//.test(u)?u:null;
const WINDOWS=['7 days','14 days','30 days'];
/** Today's studio time date, YYYY-MM-DD, for the payment form's date field. */
const today=()=>isoDay(Date.now());
const inLastDays=(day:string,days:number)=>Date.now()-Date.parse(day+'T12:00:00Z')<=days*86400000;
const firstLine=(p:UgcPost)=>p.caption?.split('\n').find(l=>l.trim())??'No caption';

async function loadUgc(signal?:AbortSignal):Promise<UgcPayload>{
 const body=await api<UgcPayload>('/api/ugc',{signal},'Loading the UGC accounts');
 return {...body,clients:body.clients??[],payments:body.payments??[]};
}
async function send(method:'POST'|'DELETE',body:unknown){await api('/api/ugc',{method,json:body},'The change');}

/**
 * The UGC view: every client account the owner posts for, read into its own tables, with what each
 * post should earn under the client's terms (config/ugc-pay.json, estimates only) and the payments
 * actually received. Nothing here comes from /api/data and nothing here reaches it.
 */
export function UgcAccounts({fixture}:{fixture:boolean}){
 const [data,setData]=useState<UgcPayload|null>(null),[error,setError]=useState<string|null>(null),[loading,setLoading]=useState(!fixture),[refreshing,setRefreshing]=useState(false),[retry,setRetry]=useState(0);
 const [client,setClient]=useState('All clients'),[platform,setPlatform]=useState('All platforms'),[windowLabel,setWindowLabel]=useState('30 days');
 const toast=useToast();
 useEffect(()=>{if(fixture)return;const controller=new AbortController();loadUgc(controller.signal).then(d=>{setData(d);setError(null);}).catch(e=>{if(!controller.signal.aborted)setError(failureText(e,'The UGC accounts could not be loaded.'));}).finally(()=>setLoading(false));return()=>controller.abort();},[fixture,retry]);
 async function refresh(){
  setRefreshing(true);setError(null);
  try{const body=await api<{accounts?:{status:string}[]}>('/api/ugc',{method:'POST'},'The refresh');
   const failed=(body.accounts??[]).filter(a=>a.status==='failed').length;setData(await loadUgc());toast(failed?`Refreshed from OneUp; ${failed} account${failed===1?'':'s'} failed, shown below.`:'Refreshed from OneUp. Nothing was charged.');}
  catch(e){setError(failureText(e,'The refresh failed.'));}finally{setRefreshing(false);}
 }
 // A write's failure is thrown back to the form or row that made it; its success is a toast.
 async function mutate(method:'POST'|'DELETE',body:unknown,done:string){await send(method,body);setData(await loadUgc());toast(done);}
 const days=parseInt(windowLabel);
 const clients:UgcClient[]=data?.clients??[];
 const platforms=useMemo(()=>[...new Set((data?.accounts??[]).map(a=>a.platform).filter((p):p is Platform=>!!p))],[data]);
 const accounts=(data?.accounts??[]).filter(a=>(client==='All clients'||a.clientName===client)&&(platform==='All platforms'||a.platform===platform));
 const scoped=accounts.map(a=>({account:a,posts:withinDays(a.posts,days)}));
 const all=summarize(scoped.flatMap(s=>s.posts)),followers=totalFollowers(accounts),reporting=accounts.filter(a=>a.state?.followers!=null).length;
 const lastRun=accounts.map(a=>a.state?.last_run_at).filter((v):v is string=>!!v).sort().at(-1)??null;
 // Reads that stopped long ago leave every recent window empty, which is not the same as no posts.
 const stale=isStale(lastRun);
 // Entitlements come from each client's full history on every platform, before any filter: what a
 // crossposted video earns depends on all its copies. The filters then only choose which posts' share is shown.
 const history=(id:string)=>(data?.accounts??[]).filter(a=>a.client===id).flatMap(a=>a.posts);
 const estimates=useMemo(()=>{const m=new Map<string,PostEstimate>();for(const c of (data?.clients??[]).filter(c=>!c.free))for(const [id,e] of estimateClient((data?.accounts??[]).filter(a=>a.client===c.id).flatMap(a=>a.posts),termsFor(c.id)))m.set(id,e);return m;},[data]);
 const shown=(p:UgcPost)=>({...estimates.get(p.id)??{est:null,qualifies:null,note:null},id:p.id});
 const payments=(data?.payments??[]).filter(p=>inLastDays(p.paid_on,days)&&(client==='All clients'||clients.find(c=>c.id===p.client)?.name===client));
 const paidIds=new Set((data?.payments??[]).flatMap(p=>p.post_ids));
 // Every logged payment is split across the videos it lists, whatever the window, so Owed nets per video.
 const allocation=allocatePayments(data?.payments??[],estimates),allocated=allocation.byPost;
 const total=moneyFor(scoped.flatMap(s=>s.posts.map(shown)),payments,allocated);
 const shownClients=clients.filter(c=>(client==='All clients'||c.name===client)&&(accounts.some(a=>a.client===c.id)||platform==='All platforms'));

 if(fixture)return <Card className="cp-notice"><Dot color="var(--cw-gold)"/>UGC accounts read your live OneUp data, so the sample preview has nothing to show here.</Card>;
 if(loading)return <Skeleton/>;
 if(data&&!data.clients.length&&!data.accounts.length)return <><Empty>No UGC clients yet. This page is for videos you make for other brands: add each client and account to config/ugc-accounts.json, and its pay terms to config/ugc-pay.json.</Empty></>;
 return <>
  {error&&<Notice onRetry={data?undefined:()=>{setLoading(true);setRetry(n=>n+1);}} onDismiss={()=>setError(null)}>{error}</Notice>}
  {stale&&<Notice kind="info">These accounts were last read {ago(lastRun)} ({dateTime(lastRun!)}). Windows count back from today, so posts since then are missing and an empty window is unknown, not zero. Refresh now re-reads the finished reads for free.</Notice>}
  <div className="cw-ugc-filters">
   <Segments items={['All clients',...clients.map(c=>c.name)]} value={client} onChange={setClient} label="Client"/>
   <select className="cw-button" aria-label="Platform" value={platform} onChange={e=>setPlatform(e.target.value)}><option>All platforms</option>{platforms.map(p=><option key={p} value={p}>{platformNames[p]}</option>)}</select>
   <Segments items={WINDOWS} value={windowLabel} onChange={setWindowLabel} label="Time window"/>
  </div>
  <div className="cw-four-col">
   <Card className="cp-metric"><div className="cw-eyebrow"><i style={{background:'var(--text-1)'}}/>FOLLOWERS</div><strong>{number(followers)}</strong><small>{reporting} of {accounts.length} accounts report followers or subscribers</small></Card>
   <Card className="cp-metric"><div className="cw-eyebrow"><i style={{background:'var(--cw-orange)'}}/>POSTS · {days} DAYS</div><strong>{stale&&all.posts===0?UNKNOWN:number(all.posts)}</strong><small>{stale?`last read ${ago(lastRun)}, so a window with none may only mean nothing was collected since`:`across ${accounts.filter(a=>a.connected).length} connected accounts`}</small></Card>
   <Card className="cp-metric"><div className="cw-eyebrow"><i style={{background:'var(--cw-green)'}}/>VIEWS · {days} DAYS</div><strong>{number(all.views)}</strong><small>{measuredText({total:all.views,measured:all.measured,of:all.posts})}</small></Card>
   <Card className="cp-metric"><div className="cw-eyebrow"><i style={{background:'var(--cw-magenta)'}}/>ENGAGEMENT</div><strong>{percent(all.engagement)}</strong><small>likes and comments per view · {measuredText({total:all.engagement,measured:all.engaged,of:all.posts})}; shares left out, Instagram and YouTube do not report them</small></Card>
  </div>
  <div className="cw-four-col cw-ugc-money">
   <Card className="cp-metric"><div className="cw-eyebrow"><i style={{background:'var(--cw-green)'}}/>PROJECTED (EST.) · {days} DAYS</div><strong>{money(total.earned)}{total.high!=null&&total.high!==total.earned?<span className="cw-muted"> to {money(total.high)}</span>:null}</strong><small>verified payable <b>{money(total.payable)}</b>; the rest is past its paid view window, a possible Trial Reel or an unsigned agreement. Not an invoice</small></Card>
   <Card className="cp-metric"><div className="cw-eyebrow"><i style={{background:'var(--text-1)'}}/>RECEIVED · {days} DAYS</div><strong>{money(total.received)}</strong><small>{payments.length} payment{payments.length===1?'':'s'} logged here, by date received</small></Card>
   <Card className="cp-metric"><div className="cw-eyebrow"><i style={{background:'var(--cw-gold)'}}/>OWED (EST.)</div><strong>{money(total.owed)}</strong><small>verified payable less what logged payments allocated to each video{total.unlinked?`; ${total.unlinked} payment${total.unlinked===1?'':'s'} logged without videos not netted`:''}{allocation.unresolved?`; ${money(allocation.unresolved)} of payments is linked to videos no longer loaded and not netted`:''}</small></Card>
   <Card className="cp-metric"><div className="cw-eyebrow"><i style={{background:'var(--cw-green)'}}/>QUALIFYING VIDEOS</div><strong>{number(total.qualifying)}</strong><small>meet their client&apos;s view bar today; Paid means a logged payment</small></Card>
  </div>
  {reportedTotals(shownClients.filter(c=>!c.free).map(c=>({name:c.name,reported:termsFor(c.id).reported}))).map(t=><div key={t.source} className="cw-ugc-reported" title="Copied by hand from the app. Not money received, so not in Received or Owed.">{reportedHeadline(t)} · copied by hand from the app, last 30 days</div>)}
  <div className="cp-source-line"><Dot color={accounts.some(a=>a.state?.last_status==='failed')||!lastRun||stale?'var(--cw-gold)':'var(--cw-green)'}/>Read from {[...new Set(accounts.filter(a=>a.state).map(a=>sourceName(a.state!.source)))].join(' and ')||'OneUp'} · last refreshed {ago(lastRun)} · kept apart from your own numbers<button className="cw-button cw-small" onClick={refresh} disabled={refreshing}>{refreshing?'Refreshing…':'Refresh now (free)'}</button></div>
  {shownClients.map(c=>{
   const mine=scoped.filter(s=>s.account.client===c.id),posts=mine.flatMap(s=>s.posts),sum=summarize(posts),terms=termsFor(c.id);
   const own=(data?.payments??[]).filter(p=>p.client===c.id),m=moneyFor(posts.map(shown),own.filter(p=>inLastDays(p.paid_on,days)),allocated);
   return <section key={c.id} className="cw-ugc-client" aria-label={c.name}>
    <header className="cw-ugc-client-head"><h2>{c.name}{!c.free&&terms.status&&<span className={'cw-ugc-status cw-ugc-status-'+terms.status.toLowerCase()}>{terms.status}</span>}</h2><span>{mine.length} account{mine.length===1?'':'s'} · {number(mine.some(s=>s.account.state)?sum.posts:null)} posts · {number(sum.views)} views{sum.posts?` (${sum.measured} of ${sum.posts} measured)`:''} · {percent(sum.engagement)} engagement</span></header>
    {c.free?<div className="cw-ugc-pay"><div className="cw-ugc-pay-line"><span className="cw-ugc-terms">Free own accounts</span><span>counted in followers, posts and views, never in earnings</span></div></div>:<ClientMoney client={c} terms={termsLabel(terms)} confirmed={terms.confirmed} agreement={terms.agreement_unsigned??null} termsSource={terms.source} pending={terms.pending??[]} reported={terms.reported} progress={(()=>{const cycle=retainerProgress(history(c.id),terms);return cycle?progressLabel(cycle)+deliveryGaps(c.id,terms.retainer_cycle!.platforms,data?.accounts??[]):null;})()} money={m} payments={own} candidates={posts.filter(p=>{const e=estimates.get(p.id);return (e?.est??0)>0||(e?.payable??0)>0;})} paidIds={paidIds} onMutate={mutate}/>}
    {mine.length?<div className="cw-ugc-grid">{mine.map(s=><AccountCard key={s.account.id} account={s.account} posts={s.posts} days={days} estimates={estimates} paidIds={paidIds}/>)}</div>:<Empty>{c.note??'No accounts listed for this client yet.'}</Empty>}
   </section>;
  })}
  {!shownClients.length&&<Empty>No UGC accounts match these filters.</Empty>}
 </>;
}

/** Why a retainer's delivery count can read low: accounts not connected, and platforms with no account at all. */
function deliveryGaps(client:string,platforms:string[],accounts:UgcAccountView[]):string{
 const mine=accounts.filter(a=>a.client===client),label=(p:string)=>({instagram:'IG',tiktok:'TT',facebook:'FB',youtube:'YT'} as Record<string,string>)[p]??p;
 const unmapped=platforms.filter(p=>!mine.some(a=>a.platform?.toLowerCase()===p)).map(label);
 const unconnected=mine.filter(a=>!a.connected&&a.platform).map(a=>label(a.platform!.toLowerCase())+' @'+a.handle);
 return [unconnected.length?` · not connected: ${unconnected.join(', ')}`:'',unmapped.length?` · no ${unmapped.join(' or ')} account mapped`:''].join('')+' · counted from the contract start, not the window';
}

function ClientMoney({client,terms,confirmed,agreement,termsSource,pending,reported,progress,money:m,payments,candidates,paidIds,onMutate}:{client:UgcClient;terms:string;confirmed:boolean;agreement:string|null;termsSource:string;pending:string[];reported?:Reported;progress:string|null;money:ReturnType<typeof moneyFor>;payments:UgcPayment[];candidates:UgcPost[];paidIds:Set<string>;onMutate:(method:'POST'|'DELETE',body:unknown,done:string)=>Promise<void>}){
 const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[formError,setFormError]=useState(''),[confirming,setConfirming]=useState<string|null>(null),confirmRef=useRef<HTMLButtonElement>(null);
 // The confirmation replaces the Delete link, so focus moves onto it or it would fall back to the page.
 useEffect(()=>{if(confirming)confirmRef.current?.focus();},[confirming]);
 const [paidOn,setPaidOn]=useState(today()),[usd,setUsd]=useState(''),[cad,setCad]=useState(''),[note,setNote]=useState(''),[posts,setPosts]=useState<string[]>([]);
 async function submit(e:FormEvent){
  e.preventDefault();setFormError('');const amount=Number(usd);
  if(!(amount>0)){setFormError('Enter the amount received in USD.');return;}
  setBusy(true);
  try{await onMutate('POST',{action:'log_payment',client:client.id,paid_on:paidOn,amount_usd:amount,amount_cad:cad?Number(cad):null,note:note||null,post_ids:posts},`Logged ${money(amount)} from ${client.name}.`);setOpen(false);setUsd('');setCad('');setNote('');setPosts([]);}
  catch(err){setFormError(failureText(err,'The payment was not logged.'));}finally{setBusy(false);}
 }
 return <div className="cw-ugc-pay">
  <div className="cw-ugc-pay-line">
   <span className="cw-ugc-terms" title={[termsSource,...pending].join('\n')}>{terms}{agreement?<span className="cw-ugc-unconfirmed">{agreement}</span>:!confirmed&&<span className="cw-ugc-unconfirmed">unconfirmed</span>}</span>
   <span>Projected (est.) <b>{money(m.earned)}{m.high!=null&&m.high!==m.earned?`–${money(m.high)}`:''}</b></span><span>Payable <b>{money(m.payable)}</b></span><span>Received <b>{money(m.received)}</b></span><span>Owed (est.) <b>{money(m.owed)}</b></span>
   <button className="cw-button cw-small" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?'Close':'Log payment'}</button>
  </div>
  {progress&&<div className="cw-ugc-reported">{progress}</div>}
  {reported&&<div className="cw-ugc-reported" title="Copied by hand from the app. Not money received, so not in Received or Owed.">{reportedLabel(reported)}{reported.views!=null?` · ${number(reported.views)} views`:''} · reported by {reported.source} on that date, not a live feed</div>}
  {pending.length>0&&<small className="cw-muted">{pending.join(' · ')}</small>}
  {open&&<form className="cw-ugc-pay-form" onSubmit={submit} aria-label={'Log a payment from '+client.name}>
   <label>Date<input type="date" value={paidOn} max={today()} onChange={e=>setPaidOn(e.target.value)} required/></label>
   <label>USD<input type="number" min="0.01" step="0.01" inputMode="decimal" value={usd} onChange={e=>setUsd(e.target.value)} placeholder="0.00" required/></label>
   <label>CAD (optional)<input type="number" min="0.01" step="0.01" inputMode="decimal" value={cad} onChange={e=>setCad(e.target.value)} placeholder="0.00"/></label>
   <label className="cw-ugc-pay-note">Note<input type="text" maxLength={500} value={note} onChange={e=>setNote(e.target.value)} placeholder="e.g. September batch"/></label>
   {candidates.length>0&&<fieldset><legend>Videos this covers (optional)</legend>{candidates.map(p=><label key={p.id} className="cw-ugc-pay-post"><input type="checkbox" checked={posts.includes(p.id)} onChange={e=>setPosts(e.target.checked?[...posts,p.id]:posts.filter(x=>x!==p.id))}/><span className="cw-ellipsis">{dateLabel(p.published_at)} · {firstLine(p)}</span>{paidIds.has(p.id)&&<small>already paid</small>}</label>)}</fieldset>}
   {formError&&<div className="cw-ugc-warn" role="alert">{formError}</div>}
   <button className="cw-button cw-primary cw-small" type="submit" disabled={busy}>{busy?'Saving…':'Save payment'}</button>
  </form>}
  {!open&&formError&&<div className="cw-ugc-warn" role="alert">{formError}</div>}
  {payments.length>0&&<ul className="cw-ugc-payments" aria-label={'Payments from '+client.name}>{payments.slice(0,open?payments.length:3).map(p=><li key={p.id}><span>{dateLabel(p.paid_on)}</span><b>{money(p.amount_usd)}</b><span className="cw-muted">{p.amount_cad!=null?'CA'+money(p.amount_cad):''}</span><span className="cw-ellipsis cw-muted">{p.note??''}{p.post_ids.length?` · ${p.post_ids.length} video${p.post_ids.length===1?'':'s'}`:''}</span>{confirming===p.id
     // An in-page confirmation instead of the browser's confirm(): it says what goes, keeps focus in the row and can be cancelled with Escape.
     ?<span className="cw-ugc-confirm" role="group" aria-label={`Delete the ${money(p.amount_usd)} payment?`} onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();setConfirming(null);}}}><span>Delete this {money(p.amount_usd)} payment?</span><button ref={confirmRef} className="cw-button cw-small" disabled={busy} onClick={()=>{setBusy(true);setFormError('');void onMutate('DELETE',{id:p.id},`Deleted the ${money(p.amount_usd)} payment from ${dateLabel(p.paid_on)}.`).catch(e=>setFormError(failureText(e,'The payment was not deleted.'))).finally(()=>{setBusy(false);setConfirming(null);});}}>{busy?'Deleting…':'Yes, delete'}</button><button className="cw-link" onClick={()=>setConfirming(null)}>Cancel</button></span>
     :<button className="cw-link" aria-label={`Delete the ${money(p.amount_usd)} payment from ${dateLabel(p.paid_on)}`} onClick={()=>setConfirming(p.id)}>Delete</button>}</li>)}</ul>}
 </div>;
}

function AccountCard({account,posts,days,estimates,paidIds}:{account:UgcAccountView;posts:UgcPost[];days:number;estimates:Map<string,PostEstimate>;paidIds:Set<string>}){
 const [view,setView]=useState('All');
 const state=account.state,read=!!state&&state.last_status==='succeeded'||!!state?.posts_count;
 // An account OneUp has never answered for has unknown counts, not zero posts.
 const s=summarize(posts),known=(v:number|null)=>read?v:null;
 const status=!account.connected?account.note??'Not connected to OneUp':!state?'Not read yet':state.last_status==='failed'?'Last read failed: '+(state.last_error??'unknown error'):'Read from '+sourceName(state.source)+' '+ago(state.last_run_at);
 // "Qualifying" means meeting the client's view bar today; "Paid" is reserved for a logged payment.
 const qualifying=posts.filter(p=>estimates.get(p.id)?.qualifies).sort((a,b)=>(estimates.get(b.id)!.est??0)-(estimates.get(a.id)!.est??0));
 const list=view==='Qualifying'?qualifying:posts;
 const earned=moneyFor(posts.map(p=>estimates.get(p.id)??{est:null,qualifies:null,note:null}),[]).earned;
 const platformLabel=account.platform?platformNames[account.platform].toUpperCase():'PLATFORM UNKNOWN';
 const qualifyingLabel=`Qualifying · ${qualifying.length}`;
 return <Card className="cw-ugc-account">
  <div className="cw-ugc-account-head">{account.platform?<Dot platform={account.platform}/>:<Dot color="var(--text-3)"/>}<div><CardTitle eyebrow={platformLabel} title={'@'+account.handle}/></div>{account.url&&<a className="cw-button cw-small" href={account.url} target="_blank" rel="noreferrer">Profile ↗</a>}</div>
  <dl className="cw-ugc-stats">
   <div><dt>{account.platform==='YouTube'?'Subscribers':'Followers'}</dt><dd>{number(state?.followers??null)}</dd></div>
   <div><dt>Posts · {days}d</dt><dd>{number(known(s.posts))}</dd></div>
   <div><dt>Views</dt><dd>{number(s.views)}{s.measured<s.posts&&<small className="cw-measured">{s.measured} of {s.posts} measured</small>}</dd></div>
   <div><dt>Engagement</dt><dd>{percent(s.engagement)}</dd></div>
   <div><dt>Usual views</dt><dd>{number(s.medianViews===null?null:Math.round(s.medianViews))}</dd></div>
   <div><dt>Projected (est.)</dt><dd>{money(earned)}</dd></div>
  </dl>
  <div className={'cw-ugc-status'+(state?.last_status==='failed'||!account.connected?' cw-ugc-warn':'')}>{status}</div>
  {posts.length>0&&<Segments compact items={['All',qualifyingLabel]} value={view==='Qualifying'?qualifyingLabel:'All'} onChange={v=>setView(v.startsWith('Qualifying')?'Qualifying':'All')} label={'Videos shown for @'+account.handle}/>}
  <div className="cw-ugc-posts">{list.slice(0,3).map(p=><PostRow key={p.id} post={p} estimate={estimates.get(p.id)} paid={paidIds.has(p.id)}/>)}
   {!list.length&&<Empty>{!account.connected?'No stats until it is connected in OneUp.':!read?'Not read from OneUp yet. Refresh to read it.':view==='Qualifying'?'No video here meets the view bar in this window.':isStale(state?.last_run_at)?`No posts in this window, but it was last read ${ago(state!.last_run_at)}, so newer posts may not be collected yet.`:'No posts in this window.'}</Empty>}</div>
  {list.length>3&&<details className="cw-ugc-all"><summary>Show all {list.length} {view==='Qualifying'?'qualifying ':''}videos</summary><AllVideos list={list} estimates={estimates} paidIds={paidIds} reset={view}/></details>}
 </Card>;
}

function PostRow({post:p,estimate,paid}:{post:UgcPost;estimate:PostEstimate|undefined;paid:boolean}){
 const qualifies=!!estimate?.qualifies;
 const kept=p.views!==null&&p.views_observed_at&&p.views_observed_at<p.observed_at?`Views kept from the ${p.views_source??'earlier'} read at ${dateTime(p.views_observed_at)}; the latest read had no count`:null;
 const title=[p.missing_reason,estimate?.note,estimate?.unverified?'Projected only: '+estimate.unverified:null,kept].filter(Boolean).join('; ')||undefined;
 const amount=estimate?.high!=null?`${money(estimate.est)}–${money(estimate.high)}`:money(estimate?.est??null);
 return <a className={'cw-ugc-post'+(qualifies?' cw-ugc-qualifies':'')} href={p.url} target="_blank" rel="noreferrer" title={title}>
  <RowThumb id={p.id} src={https(p.thumbnail)} url={p.url} alt={firstLine(p)}/>
  <span className="cw-ugc-post-copy"><span className="cw-ellipsis">{firstLine(p)}</span><small>{dateLabel(p.published_at)} · {number(p.likes)} likes · {number(p.comments)} comments</small>
   {qualifies&&<span className="cw-ugc-chips">{paid?<span className="cw-ugc-chip cw-ugc-paid">Paid</span>:<span className="cw-ugc-chip">Qualifies</span>}<span className="cw-ugc-est">{amount} est.</span>{estimate?.unverified&&<span className="cw-ugc-chip cw-ugc-projected">Projected</span>}</span>}</span>
  <strong>{p.views===null?<span className="cw-muted" title={p.missing_reason??'No view count'}>—</span>:number(p.views)}</strong>
 </a>;
}

/** Every video behind "Show all", a page at a time: a busy client account can have hundreds in a 30-day window. */
function AllVideos({list,estimates,paidIds,reset}:{list:UgcPost[];estimates:Map<string,PostEstimate>;paidIds:Set<string>;reset:string}){
 const paged=usePaged(list,30,reset);
 return <div className="cw-ugc-posts cw-ugc-scroll">{paged.shown.map(p=><PostRow key={p.id} post={p} estimate={estimates.get(p.id)} paid={paidIds.has(p.id)}/>)}{paged.more}</div>;
}
