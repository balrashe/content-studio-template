'use client';
import {useCallback,useEffect,useState} from 'react';
import {plainKeys,plainTasks} from '@/lib/content-workspace/copy';
import {xWatch,type Source} from '@/lib/model';
import type {ContentPost} from '@/lib/content-workspace/model';
import {arrivedLabel} from '@/lib/freshness';
import {Card,CardTitle,Dot,Empty,Skeleton,platformNames,useToast} from './ui';
import {api,failureText} from '@/lib/client-api';
import {AddCompetitor} from './add-competitor';
import './sources.css';

/**
 * Settings & sources: where collection is checked and changed. Nothing on this page spends money.
 * Sync only re-reads finished scrapes, adding a competitor edits a task input, and an import merges
 * through the same ingest path the sync uses, so human review fields survive it.
 *
 * The source list comes from /api/sources rather than the workspace's /api/data load: it is the only
 * list that includes turned-off sources, and it is small enough to read on its own.
 */
const roleLabel:Record<string,string>={own:'Your account',competitor:'Competitor',idea_only:'Ideas only'};
const ran=(at:string|null)=>at&&Number.isFinite(Date.parse(at))?arrivedLabel(Date.parse(at),Date.now()):'never';

/** Spreadsheet-safe cell: a leading = + @ - would run as a formula in Excel or Sheets. Null reads "Missing", never 0. */
export function csvCell(value:unknown){let s=Array.isArray(value)?value.join(' | '):value==null?'Missing':String(value);if(/^[=+@\-\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';}
const csvColumns=['id','creator','platform','own','publishedAt','url','views','likes','comments','saves','hook','format','cta','themes','topic','why','reviewed','baseline','multiple','sponsored','missingReason','observedAt'] as const;
export function postsCsv(posts:ContentPost[]){return [csvColumns.join(','),...posts.map(p=>csvColumns.map(c=>csvCell(p[c])).join(','))].join('\r\n');}

export function Sources({posts,onChanged,loading}:{posts:ContentPost[];onChanged:()=>void;loading:boolean}){
 const [sources,setSources]=useState<Source[]|null>(null),[error,setError]=useState<string|null>(null),[pending,setPending]=useState<string|null>(null),[rowError,setRowError]=useState<{id:string;text:string}|null>(null),[exported,setExported]=useState<string|null>(null);
 const toast=useToast();
 const load=useCallback(async()=>{try{const d=await api<{sources?:Source[]}>('/api/sources',{},'Reading the sources');setError(null);setSources(d.sources??[]);}catch(e){setError(failureText(e,'Sources could not be read.'));}},[]);
 // eslint-disable-next-line react-hooks/set-state-in-effect -- the one read on mount; its state is set when the request answers
 useEffect(()=>{void load();},[load]);
 // Turning a source off stops the sync reading its scrape. It never deletes a collected post.
 async function toggle(s:Source){setPending(s.id);setRowError(null);try{const d=await api<{source?:Source}>('/api/sources',{method:'POST',json:{id:s.id,enabled:!s.enabled}},'The change');if(!d.source)throw new Error('The source was not changed.');const next=d.source;setSources(cur=>cur?.map(x=>x.id===next.id?next:x)??cur);toast(`@${s.handle} on ${s.platform} turned ${next.enabled?'on':'off'}.`);onChanged();}catch(e){setRowError({id:s.id,text:failureText(e,'The source was not changed.')});}finally{setPending(null);}}
 function exportCsv(){const url=URL.createObjectURL(new Blob(['﻿'+postsCsv(posts)],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='studio-posts.csv';a.click();URL.revokeObjectURL(url);setExported(`${posts.length} rows exported. Missing values are written as “Missing”, never 0.`);}
 const on=sources?.filter(s=>s.enabled).length??0,attention=sources?.filter(s=>s.enabled&&s.last_error).length??0;
 return <>
  <Card className="sr-card">
   <div className="sr-card-head"><CardTitle eyebrow="COLLECTION" title="Data sources"/>{sources&&<span className="cw-pill">{on} on · {sources.length-on} off{attention?` · ${attention} need attention`:''}</span>}</div>
   <p className="sr-note">Your saved Apify tasks scrape on the schedule you set in Apify, and Apify bills those runs. Refresh only re-reads the last finished scrape; it never starts one. Scrape now on Overview does start paid runs, after showing you the price. Turning a source off stops it being read. It never deletes a post.</p>
   {error?<div className="cw-error" role="alert">{error}<button className="cw-link" onClick={()=>void load()}>Try again</button></div>
   :!sources?<Skeleton/>
   :!sources.length?<Empty>No sources are configured yet. Add a competitor below, or check config/sources.json.</Empty>
   :<div className="cw-table-scroll"><div className="sr-table" role="table" aria-label="Data sources">
    <div className="cw-table-head sr-row" role="row"><span role="columnheader">Account</span><span role="columnheader">Role</span><span role="columnheader">Last checked</span><span role="columnheader">Status</span><span role="columnheader"><span className="sr-hidden">Collection</span></span></div>
    {sources.map(s=><div className="sr-row cw-data-row" role="row" key={s.id}>
     <span role="cell" className="sr-account"><Dot platform={s.platform}/><span>{s.url?<a href={s.url} target="_blank" rel="noreferrer">@{s.handle} ↗</a>:'@'+s.handle}<small>{platformNames[s.platform]}</small></span></span>
     <span role="cell" className="cw-muted">{roleLabel[s.source_role]??s.source_role}</span>
     <span role="cell" className="cw-table-date">{ran(s.last_run_at)}</span>
     <span role="cell" className="sr-status"><Dot color={!s.enabled?'var(--mark-muted)':s.last_error?'var(--cw-gold)':s.last_run_status==='succeeded'?'var(--cw-green)':'var(--mark-muted)'}/><span>{!s.enabled?'Off':s.last_error?plainTasks(plainKeys(s.last_error)):s.last_run_status??'No run recorded yet'}{rowError?.id===s.id&&<small role="alert" className="sr-row-error">{rowError.text}</small>}</span></span>
     <span role="cell" className="sr-row-actions"><button className="cw-button cw-small" disabled={pending===s.id} aria-label={(s.enabled?'Turn off ':'Turn on ')+s.handle+' on '+s.platform} onClick={()=>void toggle(s)}>{pending===s.id?'Saving…':s.enabled?'Turn off':'Turn on'}</button></span>
    </div>)}
   </div></div>}
   <div className="cw-footer-strip">Last checked is when this dashboard last read the source&rsquo;s finished scrape. It is not when Apify scraped it, and it can be later than the newest post.</div>
  </Card>
  <div className="cw-two-col">
   <Card className="sr-card"><CardTitle eyebrow="HOW COLLECTION WORKS" title="Collection model"/><dl className="sr-facts sr-facts-list"><div><dt>Scope</dt><dd>Your 4 accounts + watchlist</dd></div><div><dt>Window</dt><dd>Rolling 90-day intake</dd></div><div><dt>History for their usual</dt><dd>12 prior posts per competitor</dd></div><div><dt>Cadence</dt><dd>Apify daily · 08:20–08:34 studio time</dd></div></dl></Card>
   <Card className="sr-card"><CardTitle eyebrow="RESEARCH ONLY" title="Wider signal watchlist"/><p className="sr-note">Kept out of every post metric. X handles you supplied; no collection is configured for them.</p><div className="sr-handles">{xWatch.map(h=><span className="cw-chip" key={h}>@{h}</span>)}</div><p className="sr-note">GitHub (Python, TypeScript, Rust): two star snapshots 48 hours apart are needed before a 500+ star gain is flagged. Not collected yet.</p></Card>
  </div>
  <TechnicalDetails/>
  <AddCompetitor onChanged={onChanged}/>
  <div className="cw-two-col">
   <ImportData onImported={onChanged}/>
   <Card className="sr-card"><CardTitle eyebrow="EXPORT" title="Download every post as CSV"/><p className="sr-note">All collected posts, yours and the watchlist&rsquo;s, with their usual (the CSV column baseline) and the multiple this workspace computed. Missing metrics are written as “Missing”.</p><div className="sr-actions"><button className="cw-button" onClick={exportCsv} disabled={loading||!posts.length}>{loading?'Loading posts…':`Export ${posts.length} posts`}</button></div>{exported&&<p className="sr-ok" role="status">{exported}</p>}</Card>
  </div>
 </>;
}

/** Paste or load a normalized JSON export. The server merges it through ingest, which never overwrites a human review. */
function ImportData({onImported}:{onImported:()=>void}){
 const [text,setText]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null),[done,setDone]=useState<string|null>(null);
 async function run(){setBusy(true);setError(null);setDone(null);try{let body:unknown;try{body=JSON.parse(text);}catch{throw new Error('That is not valid JSON. Nothing was sent.');}const d=await api<{imported?:number}>('/api/import',{method:'POST',json:body},'The import');setDone(typeof d.imported==='number'?`${d.imported} verified posts imported.`:'Imported. The server did not report how many posts.');setText('');onImported();}catch(e){setError(failureText(e,'The import failed.'));}finally{setBusy(false);}}
 return <Card className="sr-card"><CardTitle eyebrow="IMPORT" title="Import verified post data"/><p className="sr-note">Normalized JSON, at most 500 posts and 2 MB. A null metric needs a missing reason. Fields you reviewed by hand are never overwritten.</p>
  <label className="sr-field"><span>Choose a JSON file</span><input type="file" accept=".json,application/json" onChange={async e=>{const f=e.target.files?.[0];if(!f)return;if(f.size>2_000_000){setError('That file is over 2 MB.');return;}setError(null);setText(await f.text());}}/></label>
  <label className="sr-field"><span>Or paste it</span><textarea rows={5} value={text} spellCheck={false} placeholder={'{"posts": [], "runs": []}'} onChange={e=>setText(e.target.value)}/></label>
  <div className="sr-actions"><button className="cw-button cw-primary" disabled={busy||!text.trim()} onClick={()=>void run()}>{busy?'Importing…':'Import data'}</button></div>
  {error&&<p className="sr-alert" role="alert">{error}</p>}{done&&<p className="sr-ok" role="status">{done}</p>}
 </Card>;
}

/**
 * The only place the page names environment variables: what each connected service is, what it powers, and the setting a
 * deploy needs. Elsewhere the workspace says "the AI labeller" or "the YouTube key" in plain words.
 */
const KEYS:[string,string,string][]=[['TYPESAFE_API_KEY','Jev, the AI labeller (TypeSafe)','Reads captions and transcripts to label format, topic and niche fit, scores Hot now stories, and scores New formats videos for niche fit.'],['YOUTUBE_API_KEY','YouTube Data API','Finds outside YouTube Shorts for Hot now, Decode and the New formats sweep (free quota, one shared daily cap).'],['ANTHROPIC_API_KEY','Claude (Anthropic)','Describes each New formats video\u2019s format with Claude Haiku, a capped number per sweep; without it videos are stored but not described.'],['APIFY_TOKEN','Apify','Runs the saved scrapes; a sync only reads finished runs and costs nothing.'],['ONEUP_API_KEY','OneUp','Reads your own posts\u2019 retention and the UGC client accounts.'],['TRANSCRIPTS_ENABLED','Transcript purchases','Set to 1 to allow buying a transcript from the post drawer.']];
export function TechnicalDetails(){
 return <Card className="sr-card"><details className="sr-details"><summary className="cw-sort">Technical details: connected services and their settings</summary><p className="sr-note">For whoever deploys the app. Each is set as a Worker secret or in .dev.vars locally; values are never shown here.</p><dl className="sr-facts sr-facts-list">{KEYS.map(([name,what,why])=><div key={name}><dt>{what}</dt><dd><code>{name}</code> · {why}</dd></div>)}</dl></details></Card>;
}
