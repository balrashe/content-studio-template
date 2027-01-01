'use client';
/**
 * The trial reels page.
 *
 * Everything visual lives in components/trials-panel.css, which is namespaced `trial-` and carries
 * its own paper overrides, so this page can be added or removed whole without
 * touching app/globals.css or app/paper-theme.css. Lane
 * U proved the pattern, lane AE extended it, and tests/trials-render.test.mjs enforces it here.
 *
 * The page has one job beyond data entry: to keep the owner from reading a trial's view count as
 * if it were a normal post's. A trial reaches only people who do not follow this account. So every
 * number on this page is labelled with the audience it came from, the comparison against the
 * owner's own posts states in words that the two are different measurements, and the warm-audience
 * floor is behind a disclosure that explains why it is the wrong ruler before it shows the number.
 *
 * The file is split into three exports rather than one. `TrialComparison` and `TrialsTable` take
 * everything they draw as props, so both can be rendered and asserted on without a network; the
 * default export is the only piece that fetches, and it is the only piece the workspace imports.
 * Containers and buttons are the workspace's own `cw-card` and `cw-button`.
 */
import './trials-panel.css';
import {Fragment,useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {useToast} from '@/components/content-workspace/ui';
import {api,failureText} from '@/lib/client-api';
import {ArrowDownToLine,ArrowUpRight,ChevronRight,FlaskConical,Info,Link2,Loader2,Pencil,Plus,Trash2,X} from 'lucide-react';
import {formats,num,type Post} from '@/lib/model';
import {dateTime,dayYear,isoDay} from '@/lib/format';
import type {ContentPost} from '@/lib/content-workspace/model';
import {COLD_AUDIENCE_CAVEAT,TRIAL_EXPLAINER,TRIAL_METRIC_KEYS,TRIAL_METRIC_LABELS,coldComparison,rankTrials,trialCsv,trialSummary,warmFloorNote,type ComparisonBasis,type Trial,type TrialMetricKey} from '@/lib/trials';

/**
 * The workspace holds adapted posts, not stored rows. A comparison and the link picker read only
 * these fields, so this rebuilds just them; the rest of a stored post is never needed here.
 */
export const trialPosts=(posts:ContentPost[]):Post[]=>posts.filter(p=>p.own).map(p=>({id:p.id,account_id:'',platform:p.platform,creator:p.creator,own:p.own,published_at:p.publishedAt,url:p.url,views:p.views,likes:p.likes,comments:p.comments,saves:p.saves,hook:p.review?.hook??p.hook,hook_source:null,transcript:null,transcript_source:null,transcript_segments:[],format_class:p.format,cta_type:null,cta_keyword:null,theme:p.topic??p.review?.theme??null,theme_tags:p.themes,human_reviewed:!!p.reviewed,duration:p.duration,on_screen:null,beats:[],beats_source:null,why:p.why,sponsored:p.sponsored,sponsored_reason:null,missing_reason:p.missingReason,example:false,baseline:null,baseline_n:0,views_vs_floor:null,is_outlier:null,observed_at:p.observedAt??'',raw:null}));

type Draft={reel:string;published_at:string;views:string;likes:string;comments:string;shares:string;saves:string;hook:string;theme:string;format_class:string;note:string};
const EMPTY:Draft={reel:'',published_at:'',views:'',likes:'',comments:'',shares:'',saves:'',hook:'',theme:'',format_class:'',note:''};

const dateLabel=(s:string)=>dayYear(s);
const stamp=(s:string|null)=>dateTime(s);

/** A blank field is unknown and stays unknown. Only a written number becomes a number. */
export function readNumber(raw:string):{value:number|null;bad:boolean}{
 const text=raw.trim();
 if(!text)return {value:null,bad:false};
 if(!/^\d{1,10}$/.test(text.replaceAll(',','')))return {value:null,bad:true};
 return {value:Number(text.replaceAll(',','')),bad:false};
}

const draftOf=(t:Trial):Draft=>({
 reel:t.reel_ref??'',published_at:isoDay(t.published_at)==='—'?'':isoDay(t.published_at),
 views:t.views===null?'':String(t.views),likes:t.likes===null?'':String(t.likes),
 comments:t.comments===null?'':String(t.comments),shares:t.shares===null?'':String(t.shares),
 saves:t.saves===null?'':String(t.saves),hook:t.hook??'',theme:t.theme??'',
 format_class:t.format_class??'',note:t.note??''
});

/**
 * A metric that has not been entered prints the word `unknown`, never a dash and never a blank.
 * A blank cell in a column of numbers is read as a zero by whoever fills in the next one, and most
 * cells on this page are legitimately empty for days while the owner waits for the numbers.
 */
function MetricCell({value,label}:{value:number|null;label:string}){
 return value===null
  ? <span className="trial-unknown" title={`${label} has not been entered yet. Unknown, not zero.`}>unknown</span>
  : <span className="trial-number">{num(value)}</span>;
}

/** Only your own collected posts can be linked to, or compared against. */
export const linkablePosts=(posts:Post[])=>[...posts.filter(p=>p.own&&!p.example)]
 .sort((a,b)=>Date.parse(b.published_at)-Date.parse(a.published_at)).slice(0,80);

/* --- The comparison ----------------------------------------------------------- */

/**
 * One trial set beside your own normal posts, and the controls for linking it to the post
 * it became. Takes everything it draws, so nothing here can reach the network or the clock.
 */
export function TrialComparison({trial,posts,basis,onBasis,onLink,busy=false}:{
 trial:Trial;posts:Post[];basis:ComparisonBasis;
 onBasis:(b:ComparisonBasis)=>void;onLink:(postId:string|null)=>void;busy?:boolean;
}){
 const own=posts.filter(p=>p.own&&!p.example);
 const result=coldComparison(trial,own,basis);
 const floor=warmFloorNote(trial.views,trial.platform);
 const linkable=linkablePosts(posts);
 const linked=trial.linked;
 return <div className="trial-detail">
  <div className="trial-detail-head">
   <h3>Against your own {trial.platform} posts</h3>
   <div className="trial-basis" role="group" aria-label="Compare on">
    {(['theme','format'] as ComparisonBasis[]).map(b=>
     <button type="button" key={b} aria-pressed={basis===b} onClick={()=>onBasis(b)}>{b==='theme'?'Same theme':'Same format'}</button>)}
   </div>
  </div>
  <p className="trial-audience"><Info size={13}/>Cold-audience comparison. The trial number came from non-followers. The usual beside it came from posts your followers saw first.</p>
  {result.unavailable?<p className="trial-unavailable">{result.unavailable}</p>:null}
  {result.headline?<p className="trial-headline">{result.headline}</p>:null}
  {result.ratioLabel?<p className="trial-ratio"><strong>{result.ratioLabel}</strong></p>:null}
  <p className="trial-caveat">{COLD_AUDIENCE_CAVEAT}</p>

  <details className="trial-floor">
   <summary>Show this against the warm-audience floor, and why that is an imperfect ruler</summary>
   <p>{floor.sentence}</p>
  </details>

  <div className="trial-link">
   <h4>If you publish this trial to your grid</h4>
   <p>The scraper collects it as a normal post at that point. Linking the two here keeps them from being read as two separate results and shows the before and after. Nothing is matched automatically: a URL can be reused, and a wrong guess would attach a trial to somebody else&rsquo;s result.</p>
   {linked
    ? <div className="trial-linked">
       <p><strong>Linked to a collected post.</strong> Published {dateLabel(linked.published_at)} · {num(linked.views)} views to your warm audience, against {trial.views===null?'a trial view count not yet entered':num(trial.views)+' to non-followers'}. Both rows are kept, and neither is counted twice: the post is in your collected posts, the trial is only here.</p>
       <div className="trial-link-actions">
        {linked.url?<a className="trial-source" href={linked.url} target="_blank" rel="noreferrer">Open the published post <ArrowUpRight size={12}/></a>:null}
        <button type="button" className="cw-button cw-small" onClick={()=>onLink(null)} disabled={busy}>Remove the link</button>
       </div>
      </div>
    : <div className="trial-link-actions">
       <label className="trial-sr" htmlFor={'trial-link-'+trial.id}>Link this trial to one of your collected posts</label>
       <select id={'trial-link-'+trial.id} defaultValue="" onChange={e=>{if(e.target.value)onLink(e.target.value);}} disabled={busy||!linkable.length}>
        <option value="">Not linked to a post</option>
        {linkable.map(p=><option key={p.id} value={p.id}>{dateLabel(p.published_at)} · {p.platform} · {(p.hook||p.id).slice(0,60)}</option>)}
       </select>
       {!linkable.length?<span className="trial-unknown">No collected posts of your own yet, so there is nothing to link to.</span>:null}
      </div>}
  </div>
 </div>;
}

/* --- The table ---------------------------------------------------------------- */

/** The ranked table and the row controls. Pure: every row it draws comes in as a prop. */
export function TrialsTable({trials,posts,reading=false,busy=false,onEdit,onDelete,onLink}:{
 trials:Trial[];posts:Post[];reading?:boolean;busy?:boolean;
 onEdit:(t:Trial)=>void;onDelete:(t:Trial)=>void;onLink:(t:Trial,postId:string|null)=>void;
}){
 const [open,setOpen]=useState<string|null>(null),[confirming,setConfirming]=useState<string|null>(null),confirmRef=useRef<HTMLButtonElement>(null);
 const [basis,setBasis]=useState<ComparisonBasis>('theme');
 useEffect(()=>{if(confirming)confirmRef.current?.focus();},[confirming]);
 const ranked=rankTrials(trials);
 if(reading)return <p className="trial-empty">Reading the trials you have entered.</p>;
 if(!ranked.length)return <p className="trial-empty">No trial reels entered yet. Add the first one above. Nothing collects them for you, because Instagram does not publish a trial anywhere a scraper can see it.</p>;
 return <div className="trial-scroll">
  <table className="trial-table">
   <thead><tr>
    <th scope="col">Published</th>
    {TRIAL_METRIC_KEYS.map(k=><th scope="col" key={k} className="trial-num-head">{TRIAL_METRIC_LABELS[k]}</th>)}
    <th scope="col">Hook and theme</th>
    <th scope="col">Last updated</th>
    <th scope="col"><span className="trial-sr">Actions</span></th>
   </tr></thead>
   <tbody>
    {ranked.map(t=>{
     const expanded=open===t.id;
     return <Fragment key={t.id}>
      <tr className={expanded?'trial-row is-open':'trial-row'}>
       <td data-label="Published">{dateLabel(t.published_at)}{t.reel_url?<a className="trial-source" href={t.reel_url} target="_blank" rel="noreferrer">Open reel <ArrowUpRight size={12}/></a>:t.reel_ref?<span className="trial-ref">{t.reel_ref}</span>:null}</td>
       {TRIAL_METRIC_KEYS.map(k=><td data-label={TRIAL_METRIC_LABELS[k]} className="trial-num" key={k}><MetricCell value={t[k]} label={TRIAL_METRIC_LABELS[k]}/></td>)}
       <td data-label="Hook and theme">
        <span className="trial-hook">{t.hook||<span className="trial-unknown">no hook recorded</span>}</span>
        <span className="trial-tags">{t.theme?<span className="trial-tag">{t.theme}</span>:null}{t.format_class?<span className="trial-tag">{t.format_class}</span>:null}{t.linked_post_id?<span className="trial-tag is-linked"><Link2 size={11}/>published to the grid</span>:null}</span>
       </td>
       <td data-label="Last updated" className="trial-stamp">{stamp(t.updated_at)}</td>
       <td data-label="Actions">
        <div className="trial-row-actions">
         <button type="button" className="cw-button cw-small" aria-expanded={expanded} onClick={()=>setOpen(expanded?null:t.id)}><ChevronRight size={14} className={expanded?'trial-turned':''}/>Compare</button>
         <button type="button" className="cw-button cw-small" onClick={()=>onEdit(t)}><Pencil size={14}/>Edit</button>
         {confirming===t.id
          // In-page confirmation, replacing the browser's confirm(): it names what is lost and Escape cancels it.
          ?<span className="trial-confirm" role="group" aria-label="Delete this trial?" onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();setConfirming(null);}}}><span>Delete? The typed numbers are the only copy.</span><button type="button" ref={confirmRef} className="cw-button cw-small" disabled={busy} onClick={()=>{setConfirming(null);onDelete(t);}}>Yes, delete</button><button type="button" className="cw-link" onClick={()=>setConfirming(null)}>Cancel</button></span>
          :<button type="button" className="cw-button cw-small" onClick={()=>setConfirming(t.id)} disabled={busy}><Trash2 size={14}/>Delete</button>}
        </div>
       </td>
      </tr>
      {t.missing_reason?<tr className="trial-reason-row"><td colSpan={9} data-label="Not entered yet">{t.missing_reason}</td></tr>:null}
      {expanded?<tr className="trial-detail-row"><td colSpan={9}>
       <TrialComparison trial={t} posts={posts} basis={basis} onBasis={setBasis} busy={busy} onLink={id=>onLink(t,id)}/>
      </td></tr>:null}
     </Fragment>;
    })}
   </tbody>
  </table>
 </div>;
}

/* --- The page ------------------------------------------------------------------ */

export default function TrialsPanel({posts,loading}:{posts:Post[];loading:boolean}){
 const [trials,setTrials]=useState<Trial[]>([]);
 const [reading,setReading]=useState(true);
 const [error,setError]=useState<string|null>(null);
 const toast=useToast();
 const [draft,setDraft]=useState<Draft>(EMPTY);
 const [editing,setEditing]=useState<string|null>(null);
 const [busy,setBusy]=useState(false);

 const load=useCallback(async()=>{
  setReading(true);
  try{
   const body=await api<{trials?:Trial[]}>('/api/trials',{},'Reading the trials');
   setTrials(body.trials||[]);setError(null);
  }catch(e){setError(failureText(e,'Trials could not be read.'));}
  finally{setReading(false);}
 },[]);
 // eslint-disable-next-line react-hooks/set-state-in-effect -- the one read on mount; its state is set when the request answers
 useEffect(()=>{void load();},[load]);

 const summary=useMemo(()=>trialSummary(trials),[trials]);
 const ownThemes=useMemo(()=>[...new Set(posts.filter(p=>p.own&&!p.example).map(p=>p.theme).filter((t):t is string=>!!t))].sort(),[posts]);

 function set(key:keyof Draft,value:string){setDraft(d=>({...d,[key]:value}));}
 function cancel(){setEditing(null);setDraft(EMPTY);setError(null);}

 async function submit(){
  setBusy(true);setError(null);
  try{
   if(!draft.published_at.trim())throw new Error('Enter the publish date. It is the one field a trial cannot do without.');
   const metrics:Partial<Record<TrialMetricKey,number|null>>={};
   const unreadable:string[]=[];
   for(const key of TRIAL_METRIC_KEYS){
    const read=readNumber(draft[key]);
    if(read.bad)unreadable.push(TRIAL_METRIC_LABELS[key].toLowerCase());
    metrics[key]=read.value;
   }
   if(unreadable.length)throw new Error(`These need to be whole numbers, or left empty: ${unreadable.join(', ')}. An empty field stays unknown and is never saved as zero.`);
   if(!TRIAL_METRIC_KEYS.some(k=>typeof metrics[k]==='number'))throw new Error('Enter at least one metric. A trial with no numbers records nothing, and an empty field is kept unknown rather than saved as zero.');
   const body={
    reel:draft.reel.trim()||null,published_at:draft.published_at.trim(),...metrics,
    hook:draft.hook.trim()||null,theme:draft.theme.trim()||null,
    format_class:draft.format_class||null,note:draft.note.trim()||null
   };
   await api('/api/trials',{method:editing?'PATCH':'POST',json:editing?{id:editing,...body}:body},'Saving the trial');
   toast(editing?'Trial updated.':'Trial added.');
   cancel();await load();
  }catch(e){setError(failureText(e,'The trial could not be saved.'));}
  finally{setBusy(false);}
 }

 async function remove(t:Trial){
  // Confirmed in the row (TrialsTable): the typed numbers are the only copy, since a trial reel cannot be collected again.
  setBusy(true);setError(null);
  try{
   await api('/api/trials?id='+encodeURIComponent(t.id),{method:'DELETE'},'Deleting the trial');
   toast('Trial deleted.');if(editing===t.id)cancel();await load();
  }catch(e){setError(failureText(e,'The trial could not be deleted.'));}
  finally{setBusy(false);}
 }

 async function link(t:Trial,postId:string|null){
  setBusy(true);setError(null);
  try{
   await api('/api/trials',{method:'PATCH',json:{id:t.id,linked_post_id:postId}},'Saving the link');
   toast(postId?'Linked to the published post.':'Link removed.');
   await load();
  }catch(e){setError(failureText(e,'The link could not be saved.'));}
  finally{setBusy(false);}
 }

 function exportCsv(){
  const url=URL.createObjectURL(new Blob(['﻿'+trialCsv(trials)],{type:'text/csv;charset=utf-8'}));
  const a=document.createElement('a');a.href=url;a.download='studio-trial-reels.csv';a.click();URL.revokeObjectURL(url);
  toast(`${trials.length} trial rows exported.`);
 }

 return <>
  <section className="cw-card trial-intro">
   <div className="trial-head">
    <h2><FlaskConical size={17}/>What a trial is</h2>
    <span className="trial-count">{summary.total} entered · {summary.measured} with a view count</span>
   </div>
   <p className="trial-lede">{TRIAL_EXPLAINER}</p>
   <p className="trial-lede">These rows are kept in their own table and are absent from every other page in this workspace. They do not enter a median, a baseline, the leaderboard, the outlier test or the What wins numbers, and they never will. A trial reaches a cold audience that has not chosen to follow you, so a trial view and a normal post view answer different questions, and averaging them would produce a confident wrong number rather than a blurry one.</p>
  </section>

  <section className="cw-card trial-form-panel">
   <div className="trial-head">
    <h2>{editing?'Edit this trial':'Add a trial reel'}</h2>
    {editing?<button type="button" className="cw-button cw-small trial-cancel" onClick={cancel}><X size={14}/>Cancel edit</button>:null}
   </div>
   <p className="trial-form-note">Only the publish date and one metric are required. Leave anything you do not know empty: an empty field stays unknown and is never saved as zero.</p>
   <form className="trial-form" onSubmit={e=>{e.preventDefault();void submit();}}>
    <div className="trial-field trial-wide">
     <label htmlFor="trial-reel">Reel URL or identifier <span className="trial-optional">optional</span></label>
     <input id="trial-reel" value={draft.reel} onChange={e=>set('reel',e.target.value)} placeholder="https://www.instagram.com/reel/…" autoComplete="off"/>
    </div>
    <div className="trial-field">
     <label htmlFor="trial-date">Publish date <span className="trial-required">required</span></label>
     <input id="trial-date" type="date" value={draft.published_at} onChange={e=>set('published_at',e.target.value)} required/>
    </div>
    {TRIAL_METRIC_KEYS.map(key=>
     <div className="trial-field trial-narrow" key={key}>
      <label htmlFor={'trial-'+key}>{TRIAL_METRIC_LABELS[key]} <span className="trial-optional">{key==='views'?'one metric required':'optional'}</span></label>
      <input id={'trial-'+key} inputMode="numeric" value={draft[key]} onChange={e=>set(key,e.target.value)} placeholder="unknown" autoComplete="off"/>
     </div>)}
    <div className="trial-field trial-wide">
     <label htmlFor="trial-hook">Spoken hook <span className="trial-optional">optional</span></label>
     <input id="trial-hook" value={draft.hook} onChange={e=>set('hook',e.target.value)} placeholder="The first line you actually said" autoComplete="off"/>
    </div>
    <div className="trial-field">
     <label htmlFor="trial-theme">Theme <span className="trial-optional">optional</span></label>
     <input id="trial-theme" list="trial-themes" value={draft.theme} onChange={e=>set('theme',e.target.value)} autoComplete="off"/>
     <datalist id="trial-themes">{ownThemes.map(t=><option key={t} value={t}/>)}</datalist>
     <small>Matching one of your own themes lets a trial&rsquo;s views be read beside your own posts on that theme in the list below.</small>
    </div>
    <div className="trial-field">
     <label htmlFor="trial-format">Format <span className="trial-optional">optional</span></label>
     <select id="trial-format" value={draft.format_class} onChange={e=>set('format_class',e.target.value)}>
      <option value="">Not recorded</option>
      {formats.filter(f=>f!=='missing').map(f=><option key={f} value={f}>{f}</option>)}
     </select>
    </div>
    <div className="trial-field trial-wide">
     <label htmlFor="trial-note">Note <span className="trial-optional">optional</span></label>
     <textarea id="trial-note" rows={2} value={draft.note} onChange={e=>set('note',e.target.value)} placeholder="Anything you want to remember about this one"/>
    </div>
    <div className="trial-actions">
     <button type="submit" className="cw-button cw-primary" disabled={busy}>{busy?<Loader2 size={15} className="trial-spin"/>:editing?<Pencil size={15}/>:<Plus size={15}/>}{editing?'Save changes':'Add trial'}</button>
    </div>
   </form>
   <div className="trial-messages" role="status" aria-live="polite">
    {error?<p className="trial-error">{error}</p>:null}
   </div>
  </section>

  <section className="cw-card trial-list-panel" aria-busy={reading||loading?'true':'false'}>
   <div className="trial-head">
    <h2>Ranked by views</h2>
    <button type="button" className="cw-button cw-small" onClick={exportCsv} disabled={!trials.length}><ArrowDownToLine size={14}/>Export CSV</button>
   </div>
   <p className="trial-form-note">Every view on this table came from people who do not follow you. A trial with no view count yet sits at the bottom because it has not been measured, not because it did badly.</p>
   <TrialsTable trials={trials} posts={posts} reading={reading} busy={busy}
    onEdit={t=>{setEditing(t.id);setDraft(draftOf(t));setError(null);}}
    onDelete={t=>void remove(t)} onLink={(t,id)=>void link(t,id)}/>
   <p className="trial-footer">A trial that is never published to your grid is never collected by the scraper, so this table is the only record of it. Export before you hand anything to an assistant.</p>
  </section>
 </>;
}
