'use client';
import {useEffect,useId,useRef,useState} from 'react';
import Link from 'next/link';
import type {CreatorHit,PostHit,SearchResult,Field} from '@/lib/search';
import {Dot,Hook,dateLabel,multiple,number,platformNames} from './ui';
import {creatorHref} from './creator-link';
import {api,failureText} from '@/lib/client-api';
import './search.css';

const FIELD_LABEL:Record<Field,string>={creator:'creator',hook:'opening line',label:'theme or format',caption:'caption',transcript:'spoken script'};
type Option={key:string;kind:'creator';hit:CreatorHit}|{key:string;kind:'post';hit:PostHit};
/** Flattened in display order, so the arrow keys move through Creators, Your posts, then Competitor posts. */
export function searchOptions(r:SearchResult|null):Option[]{
 if(!r)return [];
 return [...r.creators.map(hit=>({key:'c:'+hit.creator,kind:'creator' as const,hit})),...r.own.map(hit=>({key:'p:'+hit.id,kind:'post' as const,hit})),...r.competitors.map(hit=>({key:'p:'+hit.id,kind:'post' as const,hit}))];
}
/** True when a key press should not be taken as the "/" shortcut: the owner is typing somewhere. */
const typing=(t:EventTarget|null)=>t instanceof HTMLElement&&(t.isContentEditable||['INPUT','TEXTAREA','SELECT'].includes(t.tagName));

/**
 * One search for the whole workspace: posts (opening line, caption, spoken script, theme and format), creators and your own
 * posts, answered by /api/search. Free and read-only, unlike the link lookup beside it, which fetches a link and can cost
 * money. "/" or Cmd/Ctrl+K focuses it; arrows move, Enter opens, Escape closes.
 */
export function GlobalSearch({onOpenPost,fixture}:{onOpenPost:(id:string)=>boolean;fixture:boolean}){
 const id=useId(),input=useRef<HTMLInputElement>(null),box=useRef<HTMLDivElement>(null);
 const [q,setQ]=useState(''),[open,setOpen]=useState(false),[result,setResult]=useState<SearchResult|null>(null),[loading,setLoading]=useState(false),[error,setError]=useState<string|null>(null),[active,setActive]=useState(0),[retry,setRetry]=useState(0),[missing,setMissing]=useState<string|null>(null);
 const ready=q.trim().length>=2,options=searchOptions(ready?result:null);
 useEffect(()=>{
  const key=(e:KeyboardEvent)=>{if((e.key==='k'||e.key==='K')&&(e.metaKey||e.ctrlKey)||e.key==='/'&&!e.metaKey&&!e.ctrlKey&&!e.altKey&&!typing(e.target)){e.preventDefault();input.current?.focus();input.current?.select();setOpen(true);}};
  window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);
 },[]);
 useEffect(()=>{const away=(e:PointerEvent)=>{if(!box.current?.contains(e.target as Node))setOpen(false);};window.addEventListener('pointerdown',away);return()=>window.removeEventListener('pointerdown',away);},[]);
 // Debounced, and a newer query aborts the older request so a slow answer can never replace a fresh one.
 useEffect(()=>{
  // eslint-disable-next-line react-hooks/set-state-in-effect -- a new query clears the last one's error before its debounce
  setError(null);setMissing(null);
  if(!ready||fixture){setResult(null);setLoading(false);return;}
  const controller=new AbortController();setLoading(true);
  const timer=setTimeout(()=>{api<SearchResult>('/api/search?q='+encodeURIComponent(q.trim()),{signal:controller.signal},'Search').then(body=>{setResult(body);setActive(0);}).catch(e=>{if(!controller.signal.aborted)setError(failureText(e,'Search failed.'));}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});},180);
  return()=>{clearTimeout(timer);controller.abort();};
 },[q,ready,fixture,retry]);
 // A creator opens through its own link, so the navigation is the same client-side one a click on it makes.
 function choose(o:Option,i:number){
  if(o.kind==='creator'){document.getElementById(optionId(i)+'-a')?.click();return;}
  // Focus stays in the box: the drawer remembers what had focus as it opens and returns it on close, and a blurred box left a keyboard user on <body>.
  if(onOpenPost(o.hit.id)){input.current?.focus();setOpen(false);}
  else setMissing(o.hit.id);
 }
 function key(e:React.KeyboardEvent){
  if(e.key==='Escape'){if(open&&q){setOpen(false);}else{setQ('');input.current?.blur();}e.preventDefault();return;}
  if(!options.length)return;
  if(e.key==='ArrowDown'){e.preventDefault();setOpen(true);setActive(i=>(i+1)%options.length);}
  else if(e.key==='ArrowUp'){e.preventDefault();setOpen(true);setActive(i=>(i-1+options.length)%options.length);}
  else if(e.key==='Enter'&&open){e.preventDefault();const o=options[Math.min(active,options.length-1)];if(o)choose(o,Math.min(active,options.length-1));}
 }
 const optionId=(i:number)=>id+'-o'+i,shown=open&&q.trim().length>0;
 let index=-1;
 const row=(o:Option)=>{index++;const i=index,selected=i===active;
  return <li key={o.key} id={optionId(i)} role="option" aria-selected={selected} className={'cw-sr-option'+(selected?' cw-sr-active':'')} onMouseDown={e=>{if(!(e.target as HTMLElement).closest('a'))e.preventDefault();}} onPointerEnter={()=>setActive(i)} onClick={e=>{if(o.kind!=='creator'||!(e.target as HTMLElement).closest('a'))choose(o,i);}}>
   {o.kind==='creator'?<CreatorRow hit={o.hit} id={optionId(i)+'-a'} href={creatorHref(o.hit.creator,o.hit.own,fixture)} onGo={()=>setOpen(false)}/>:<PostRow hit={o.hit} missing={missing===o.hit.id}/>}
  </li>;};
 const group=(label:string,list:Option[],more=false)=>list.length?<li role="presentation" className="cw-sr-group"><div className="cw-sr-group-label" aria-hidden="true">{label}{more?<small> · showing the first {list.length}; type more words to narrow</small>:null}</div><ul role="group" aria-label={label}>{list.map(row)}</ul></li>:null;
 const r=ready?result:null,creators=options.filter(o=>o.kind==='creator'),own=options.filter(o=>o.kind==='post'&&o.hit.own),theirs=options.filter(o=>o.kind==='post'&&!o.hit.own);
 return <div className="cw-sr" ref={box}>
  <label className="cw-search cw-sr-field"><span aria-hidden="true"/><input ref={input} role="combobox" aria-expanded={shown} aria-controls={id+'-list'} aria-autocomplete="list" aria-activedescendant={shown&&options.length?optionId(Math.min(active,options.length-1)):undefined} aria-label="Search posts, creators and transcripts" placeholder={fixture?'Search runs on your live data':'Search posts, creators, scripts'} disabled={fixture} value={q} onChange={e=>{setQ(e.target.value);setOpen(true);}} onFocus={()=>setOpen(true)} onKeyDown={key}/><kbd aria-hidden="true">/</kbd></label>
  {shown&&<div className="cw-sr-panel" role="region" aria-label="Search results">
   <p className="cw-sr-status" role="status">{!ready?'Type two or more letters. Search is free; it only reads what is already collected.':loading&&!r?'Searching…':error?null:r&&!options.length?`Nothing collected matches “${q.trim()}”. Try fewer words.`:r?`${options.length} result${options.length===1?'':'s'}${loading?' · updating…':''} · ↑↓ to move, Enter to open, Esc to close`:''}</p>
   {error&&<p className="cw-sr-error" role="alert">{error} <button className="cw-link" onClick={()=>setRetry(n=>n+1)}>Try again</button></p>}
   {options.length>0&&<ul id={id+'-list'} role="listbox" aria-label="Search results" className="cw-sr-list">{group('Creators',creators)}{group('Your posts',own,r?.more.own)}{group('Competitor posts',theirs,r?.more.competitors)}</ul>}
  </div>}
 </div>;
}

function Highlight({hit}:{hit:PostHit}){const s=hit.snippet;return <span className="cw-sr-snippet">{s.before}{s.match&&<mark>{s.match}</mark>}{s.after}</span>;}
export function PostRow({hit,missing}:{hit:PostHit;missing:boolean}){
 return <><span className="cw-sr-line"><strong className="cw-ellipsis">{hit.hook===null?'No opening line collected':<Hook post={{hook:hit.hook,hookIsCaption:hit.hookIsCaption}}/>}</strong></span>
  <span className="cw-sr-meta"><Dot platform={hit.platform}/>{platformNames[hit.platform]} · {hit.own?'you':hit.creator} · {dateLabel(hit.publishedAt)} · {number(hit.views)} views · {hit.multiple===null?'usual unknown':multiple(hit.multiple)+(hit.own?' your usual':' their usual')}</span>
  {hit.field!=='hook'&&<span className="cw-sr-where">in the {FIELD_LABEL[hit.field]}: <Highlight hit={hit}/></span>}
  {missing&&<span className="cw-sr-where" role="alert">This post is not in the loaded data. Reload the page to open it.</span>}</>;
}
function CreatorRow({hit,id,href,onGo}:{hit:CreatorHit;id:string;href:string;onGo:()=>void}){
 return <><span className="cw-sr-line"><Link id={id} href={href} tabIndex={-1} onClick={onGo}><strong>{hit.creator}</strong></Link>{hit.own&&<span className="cw-pill">You</span>}{hit.ideaOnly&&<span className="cw-pill">Research only</span>}</span>
  <span className="cw-sr-meta">{hit.platforms.map(p=><Dot key={p} platform={p}/>)}{hit.handles.map(h=>'@'+h.handle).filter((v,i,a)=>a.indexOf(v)===i).join(', ')} · {number(hit.posts)} posts tracked</span></>;
}
