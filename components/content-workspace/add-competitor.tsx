'use client';
import {useCallback,useEffect,useState} from 'react';
import {PER_PROFILE_ALLOWANCE,PLATFORMS,parseProfile} from '@/lib/competitors';
import type {Platform} from '@/lib/model';
import {plainTasks,taskLabel} from '@/lib/content-workspace/copy';
import {Card,CardTitle,dateLabel,useToast} from './ui';
import {api,failureText} from '@/lib/client-api';

/**
 * The add-a-competitor form on Settings & sources.
 *
 * Its own file so the form state stays out of the sources page. Styled with the workspace's `cw-`
 * pieces plus the `sr-` rules in sources.css; nothing here reaches app/globals.css.
 */

type Added={account_id:string;creator:string;handle:string;platform:Platform;tier:number;url:string|null;shared_task_env:string|null;inherited_from:string|null;enabled:boolean;in_task:boolean;task_max_items:number|null;created_at:string;promote:{source_entry:string;account_line:string}};
type TaskSummary={profiles:number;max_items:number|null;per_profile:number|null;note:string|null};
type Suggestion={id:string;handle:string;platform:Platform;task_env:string|null;posts_count:number;last_seen_at:string;profile_url:string};
type Listing={competitors:Added[];tasks:Record<string,TaskSummary>;unrecognised:Suggestion[];per_profile_allowance:number;error:string|null};
type AddResult={account_id:string;handle:string;platform:Platform;url:string;tier:number;inherited_from:string|null;task:{env_key:string|null;in_task:boolean;changed:boolean;profiles:number;max_items_before:number|null;max_items_after:number|null;per_profile_allowance:number;note:string|null};promote:{source_entry:string;account_line:string};note:string};

const TIERS=['Tier 1','Tier 2'];
const cap=(n:number|null|undefined)=>typeof n==='number'?String(n):'not set';

export function AddCompetitor({onChanged}:{onChanged:()=>void}){
 const toast=useToast();
 const [profile,setProfile]=useState('');
 const [platform,setPlatform]=useState<Platform>('Instagram');
 const [tier,setTier]=useState('Tier 2');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState<string|null>(null);
 const [result,setResult]=useState<AddResult|null>(null);
 const [listing,setListing]=useState<Listing|null>(null);
 const [pending,setPending]=useState<string|null>(null);
 const [loadError,setLoadError]=useState<string|null>(null);

 const load=useCallback(async()=>{
  try{setListing(await api<Listing>('/api/competitors',{},'Reading the watchlist'));setLoadError(null);}
  catch(e){setListing(null);setLoadError(failureText(e,'The watchlist could not be read.')+' Adding still works; reload to see what was added before.');}
 },[]);
 // eslint-disable-next-line react-hooks/set-state-in-effect -- the one read on mount; its state is set when the request answers
 useEffect(()=>{void load();},[load]);

 // The same parser the route runs, so a bad paste is refused with its reason before a request is
 // made rather than after one. The server still re-parses: this is a courtesy, not the check.
 const read=profile.trim()?parseProfile(profile,platform):null;
 const preview=read?.ok?read.profile:null;
 const objection=read&&!read.ok?read.reason:null;

 async function submit(){
  setBusy(true);setError(null);setResult(null);
  try{
   const body=await api<AddResult>('/api/competitors',{method:'POST',json:{profile:profile.trim(),platform,tier:Number(tier.slice(-1))}},'Adding that competitor');
   setResult(body);setProfile('');toast('Competitor added to the watchlist.');
   await load();onChanged();
  }catch(e){setError(failureText(e,'That competitor was not added.'));}
  finally{setBusy(false);}
 }

 async function update(account_id:string,patch:{enabled?:boolean;in_task?:boolean}){
  setPending(account_id);setError(null);
  try{
   await api('/api/competitors',{method:'PATCH',json:{account_id,...patch}},'Updating that competitor');
   toast('Watchlist updated.');
   await load();onChanged();
  }catch(e){setError(failureText(e,'That competitor was not updated.'));}
  finally{setPending(null);}
 }

 const taskFor=(key:string|null)=>key?listing?.tasks?.[key]??null:null;
 const added=listing?.competitors??[];
 const suggestions=listing?.unrecognised??[];

 return <Card className="sr-card">
  <div className="sr-card-head"><CardTitle eyebrow="WATCHLIST" title="Add a competitor"/><span className="cw-pill">{PER_PROFILE_ALLOWANCE} items per profile</span></div>
  <p className="sr-note">Paste a profile link or a handle. A share token, a trailing slash, an <code>@</code> prefix and a mobile host are all fine; the handle is taken out of whatever you paste. Adding a profile costs nothing: it changes the shared Apify task input, and that task collects on its own schedule.</p>
  <form className="sr-form" onSubmit={e=>{e.preventDefault();if(preview&&!busy)void submit();}}>
   <label className="sr-field sr-grow"><span>Profile URL or handle</span>
    <input value={profile} spellCheck={false} autoComplete="off" placeholder="https://www.instagram.com/example_creator_three/?stkn=..." onChange={e=>setProfile(e.target.value)}/>
   </label>
   <label className="sr-field"><span>Platform</span>
    <select className="cw-button" value={platform} onChange={e=>setPlatform(e.target.value as Platform)}>{PLATFORMS.map(p=><option key={p} value={p}>{p}</option>)}</select>
   </label>
   <label className="sr-field"><span>Tier</span>
    <select className="cw-button" value={tier} onChange={e=>setTier(e.target.value)}>{TIERS.map(t=><option key={t} value={t}>{t}</option>)}</select>
   </label>
   <button type="submit" className="cw-button cw-primary" disabled={busy||!preview}>{busy?'Adding…':'＋ Add competitor'}</button>
  </form>

  {preview&&<p className="sr-note">Reads as <strong>@{preview.handle}</strong> on {preview.platform}. It will be filed as <strong>{preview.handle}-{preview.platform}</strong> and its profile recorded as {preview.url}</p>}
  {objection&&<p className="sr-alert" role="alert">{objection}</p>}
  {error&&<p className="sr-alert" role="alert">{error}</p>}
  {(loadError??listing?.error)&&<p className="sr-alert" role="alert">{loadError??listing?.error}</p>}

  {result&&<div className="sr-report" role="status">
   <dl className="sr-facts">
    <div><dt>Handle</dt><dd>{result.handle}</dd></div>
    <div><dt>Platform</dt><dd>{result.platform}</dd></div>
    <div><dt>New task cap</dt><dd>{cap(result.task.max_items_after)}</dd></div>
    <div><dt>Profiles on task</dt><dd>{result.task.profiles||'—'}</dd></div>
   </dl>
   <p className="sr-note">
    Filed as <strong>{result.account_id}</strong>, field mapping inherited from {result.inherited_from||'no sibling'}.
    {result.task.changed
     ? ` The shared task cap went from ${cap(result.task.max_items_before)} to ${cap(result.task.max_items_after)}, ${result.task.per_profile_allowance} more items so this profile does not take its posts from the ones already in the list.`
     : ' The shared task cap was not changed.'}
   </p>
   {result.task.note&&<p className="sr-note">{result.task.note}</p>}
   <p className="sr-note">{result.note}</p>
   <details className="sr-details"><summary>Promote this into the repository</summary>
    <p className="sr-note">It already collects. These are the two edits that move it from the runtime registry into the reviewed files, so it also appears in the tier filter and the creator watchlist.</p>
    <ul className="sr-list">
     <li><span>config/sources.json</span><code>{result.promote.source_entry}</code></li>
     <li><span>lib/model.ts</span><code>{result.promote.account_line}</code></li>
    </ul>
   </details>
  </div>}

  {suggestions.length>0&&<>
   <h3 className="sr-subhead">Already being collected, not watched <span className="cw-pill">{suggestions.length}</span></h3>
   <p className="sr-note">These handles came back in a shared Apify task&rsquo;s results but match no account here, so their posts were rejected and dropped. Someone is already paying to scrape them. Add one to keep its posts.</p>
   <ul className="sr-list">
    {suggestions.map(u=><li key={u.id}>
     <span><a href={u.profile_url} target="_blank" rel="noreferrer">@{u.handle} ↗</a> · {u.platform}</span>
     <span className="cw-muted">{u.posts_count===1?'1 post':`${u.posts_count} posts`} in the last scrape of {taskLabel(u.task_env)}, last seen {dateLabel(u.last_seen_at)}.</span>
     <button type="button" className="cw-button cw-small" onClick={()=>{setPlatform(u.platform);setProfile(u.profile_url);setResult(null);setError(null);}}>Put in the form</button>
    </li>)}
   </ul>
  </>}

  {added.length>0&&<>
   <h3 className="sr-subhead">Added through this form <span className="cw-pill">{added.length}</span></h3>
   <p className="sr-note">These collect on the next sync. Disabling one stops collection; removing one from the shared task stops new posts arriving. Neither ever deletes a post already collected.</p>
   <ul className="sr-list">
    {added.map(a=>{const t=taskFor(a.shared_task_env);return <li key={a.account_id}>
     <span>{a.url?<a href={a.url} target="_blank" rel="noreferrer">@{a.handle} ↗</a>:'@'+a.handle} · {a.platform} · Tier {a.tier}</span>
     <span className="cw-muted">{a.enabled?'Enabled':'Disabled'}{a.in_task?', in the shared task':', not in the shared task'}{t?`. Task holds ${t.profiles} profiles${t.max_items===null?' with no item cap set':` at a ${t.max_items} item cap${t.per_profile?`, about ${t.per_profile} each`:''}`}.`:''}</span>
     <span className="sr-row-actions">
      <button type="button" className="cw-button cw-small" disabled={pending===a.account_id} onClick={()=>void update(a.account_id,{enabled:!a.enabled})}>{pending===a.account_id?'Saving…':a.enabled?'Disable':'Enable'}</button>
      {a.shared_task_env&&<button type="button" className="cw-button cw-small" disabled={pending===a.account_id} onClick={()=>void update(a.account_id,{in_task:!a.in_task})}>{a.in_task?'Remove from task':'Add back to task'}</button>}
     </span>
    </li>;})}
   </ul>
  </>}

  {listing&&Object.keys(listing.tasks??{}).length>0&&<>
   <h3 className="sr-subhead">Shared task budgets</h3>
   <ul className="sr-list">
    {Object.entries(listing.tasks).map(([key,t])=><li key={key}>
     <span>{taskLabel(key)}</span>
     <span className="cw-muted">{t.note?plainTasks(t.note):(t.max_items===null?`${t.profiles} profiles share this task and it has no item ceiling set, so how many posts each gets is not known.`:`${t.profiles} profiles share a ${t.max_items} item ceiling, about ${t.per_profile} posts each. A run that returns exactly ${t.max_items} rows stopped at the ceiling, so the profiles at the end of the list were starved rather than quiet.`)}</span>
    </li>)}
   </ul>
  </>}
 </Card>;
}
