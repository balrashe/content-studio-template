'use client';
import {useEffect,useLayoutEffect,useRef,useState,type MouseEvent,type ReactNode} from 'react';
import Link from 'next/link';
import {ChartNoAxesCombined,Clapperboard,Users,Trophy,Sparkles,ScanSearch,Handshake,TrendingDown,Lightbulb,Flame,FlaskConical,Settings,Radar,Search,RefreshCw,type LucideIcon} from 'lucide-react';
import {ownPaths,documentTitle,ugcPaths,utilityPaths} from '@/lib/content-workspace/routes';
import type {WorkspaceData} from '@/lib/content-workspace/model';
import {ago,weekdayDate} from '@/lib/format';
import {platformNames,Segments} from './ui';
import './ugc.css';
import './polish.css';
// Two workspaces share one shell. The switch flips the whole sidebar between them; the URL says which
// one is open, so a reload or a shared link lands in the same mode.
const icons:Record<string,LucideIcon>={overview:ChartNoAxesCombined,posts:Clapperboard,hot:Flame,competitors:Users,leaderboard:Trophy,wins:Sparkles,decode:ScanSearch,formats:Radar,underperformers:TrendingDown,ideas:Lightbulb,ugc:Handshake,trials:FlaskConical,sources:Settings};
const withIcons=<R extends readonly (readonly [string,string,string])[]>(rows:R)=>rows.map(([key,label,url])=>[key,label,url,icons[key]] as const);
export const ownRoutes=withIcons(ownPaths);
export const ugcRoutes=withIcons(ugcPaths);
export const routes=[...ownRoutes,...ugcRoutes];
export const utilityRoutes=withIcons(utilityPaths);
export type Mode='own'|'ugc';
export const modeOf=(section:string):Mode=>ugcRoutes.some(r=>r[0]===section)?'ugc':'own';
/** Where each mode was last left, so switching back returns to that page rather than its first one. */
const LAST_PAGE_KEY='cw-last-page-v1';
const firstPage:Record<Mode,string>={own:'/',ugc:'/ugc'};
export function lastPages(stored:unknown):Record<Mode,string>{
 const out={...firstPage};if(!stored||typeof stored!=='object')return out;
 for(const mode of ['own','ugc'] as const){const url=(stored as Record<string,unknown>)[mode];if(typeof url==='string'&&(mode==='ugc'?ugcRoutes:[...ownRoutes,...utilityRoutes]).some(r=>r[2]===url))out[mode]=url;}
 return out;
}
// The capsule is five tabs in this order, no group headings. The other pages still exist at their addresses (routes.ts) and
// still render; they are just not in the nav. Trial reels, Settings and the Studio/UGC switch live in the settings menu.
const ownNav=['overview','hot','competitors','leaderboard','decode'] as const;
const stroke={size:18,strokeWidth:1.8} as const;
/**
 * Moving between the five tabs. The pill is one element that slides to the tab (never one per tab, never a snapshot), and the page pulls back while
 * the new one settles in (polish.css). A plain click moves both at once, before the route has loaded: `go` remembers where the click started, so it is
 * dropped by itself the moment the section changes, and by a timer if the route never does. Nothing here intercepts the navigation.
 */
export type Go={from:string;to:string};
const GO_HOLD=1500;
/** What a click in flight means for the render: the tab the pill is heading for (else the open page's own tab, else none) and whether the open page is pulling back. */
export function tabMotion(section:string,go:Go|null,keys:readonly string[]){
 const live=go&&go.from===section?go:null;
 return {leaving:!!live,active:live?live.to:keys.includes(section)?section:null};
}
type Pill={x:number;y:number;w:number;h:number;mode:Mode};
/** Where the pill last was. The shell can remount between routes, and the new one starts from here so the pill still slides. */
let lastPill:Pill|null=null;
/**
 * Puts the pill under `link` by writing four custom properties on the capsule (no React state). `still` skips the slide: a resize must not leave the pill
 * lagging behind its tab. The first placement, and the one after "no active tab", never slide in from x=0; a remounted shell starts from `lastPill`.
 * The reflow between writing and clearing data-snap is what makes the browser take the written values without a transition.
 */
export function movePill(box:HTMLElement,link:HTMLElement|null,mode:Mode,still:boolean){
 if(!link){box.dataset.pill='off';lastPill=null;return;}
 const next:Pill={x:link.offsetLeft,y:link.offsetTop,w:link.offsetWidth,h:link.offsetHeight,mode};
 const put=(p:Pill,snap:boolean)=>{
  if(snap)box.dataset.snap='';
  const s=box.style;s.setProperty('--pill-x',p.x+'px');s.setProperty('--pill-y',p.y+'px');s.setProperty('--pill-w',p.w+'px');s.setProperty('--pill-h',p.h+'px');box.dataset.pill='on';
  if(snap){void box.offsetWidth;delete box.dataset.snap;}
 };
 if(box.dataset.pill!=='on'){
  const start=box.dataset.pill===undefined&&lastPill&&lastPill.mode===mode?lastPill:next;
  put(start,true);
  if(start!==next)put(next,still);
 }else if(!lastPill||lastPill.x!==next.x||lastPill.y!==next.y||lastPill.w!==next.w||lastPill.h!==next.h)put(next,still);
 lastPill=next;
}
/** On unmount: keep where the pill is drawn right now, not where it is heading, so a shell that remounts mid-slide carries on from there instead of jumping to the end. */
function recordPill(box:HTMLElement){
 const pill=box.querySelector('.cw-tab-pill');if(!pill||box.dataset.pill!=='on'||!lastPill)return;
 const a=pill.getBoundingClientRect(),b=box.getBoundingClientRect();
 lastPill={...lastPill,x:a.left-b.left-box.clientLeft+box.scrollLeft,w:a.width};
}
const plainClick=(e:MouseEvent)=>e.button===0&&!e.metaKey&&!e.ctrlKey&&!e.shiftKey&&!e.altKey;
/** The top bar: brand, the capsule, and three icon buttons (search, refresh, settings). The spotlight and the settings menu are its two popovers. */
export function Shell({section,data,children,controls,fixture,topbar,title:pageTitle,onSync,syncing=false}:{section:string;data:WorkspaceData;/** Ignored: the channel filter moved into each page's own platform control. Kept so existing callers still type-check. */platform?:string;onPlatform?:(p:string)=>void;channelsOn?:boolean;children:ReactNode;controls:ReactNode;fixture:boolean;/** Rendered inside the spotlight (search and the paid link lookup). A function receives `close`, for a result that opens something. */topbar?:ReactNode|((close:()=>void)=>ReactNode);title?:string;/** The free refresh of finished scrapes, from the nav's refresh button. */onSync?:()=>void;syncing?:boolean;/** Ignored: a page header is the title and the controls only. Kept so existing callers still type-check. */heading?:[string,string]}){
 const known=[...routes,...utilityRoutes].find(r=>r[0]===section),route=known??routes[0],title=pageTitle??(known?route[1]:'Page not found'),mode=modeOf(section),nav=mode==='ugc'?ugcRoutes:ownRoutes,suffix=fixture?'?fixture=handoff':'';
 const [last,setLast]=useState(firstPage),[spot,setSpot]=useState(false),[menu,setMenu]=useState(false),[go,setGo]=useState<Go|null>(null),capsule=useRef<HTMLElement>(null),searchBtn=useRef<HTMLButtonElement>(null),menuBox=useRef<HTMLDivElement>(null);
 // The tab, the history and a screen reader name the page, not just the product.
 useEffect(()=>{document.title=documentTitle(title);},[title]);
 // On a narrow screen the capsule scrolls inside itself; the open page is brought into view.
 useEffect(()=>{document.querySelector('.cw-capsule [aria-current="page"]')?.scrollIntoView?.({inline:'center',block:'nearest'});},[section]);
 // Remember this page for its mode, then offer the other mode's last page on the switch. localStorage exists only after mount.
 // eslint-disable-next-line react-hooks/set-state-in-effect -- a read of browser storage, which the server render cannot make
 useEffect(()=>{let saved:unknown=null;try{saved=JSON.parse(localStorage.getItem(LAST_PAGE_KEY)||'null');}catch{}const next=known?{...lastPages(saved),[mode]:route[2]}:lastPages(saved);setLast(next);if(known)try{localStorage.setItem(LAST_PAGE_KEY,JSON.stringify(next));}catch{}},[mode,route,known]);
 // Cmd/Ctrl+K and "/" open the spotlight; Escape closes it and the menu. A page change closes both.
 const hasSearch=!!topbar;
 useEffect(()=>{
  const key=(e:KeyboardEvent)=>{
   const typing=e.target instanceof HTMLElement&&(e.target.isContentEditable||['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName));
   if(hasSearch&&((e.key==='k'||e.key==='K')&&(e.metaKey||e.ctrlKey)||e.key==='/'&&!e.metaKey&&!e.ctrlKey&&!e.altKey&&!typing)){e.preventDefault();setSpot(true);}
   else if(e.key==='Escape'){setSpot(false);setMenu(false);}
  };
  const away=(e:PointerEvent)=>{if(!menuBox.current?.contains(e.target as Node))setMenu(false);};
  window.addEventListener('keydown',key);window.addEventListener('pointerdown',away);return()=>{window.removeEventListener('keydown',key);window.removeEventListener('pointerdown',away);};
 },[hasSearch]);
 const [seen,setSeen]=useState(section);
 if(seen!==section){setSeen(section);setSpot(false);setMenu(false);setGo(null);}
 // The box takes focus when the spotlight opens, and the search button gets it back when it closes.
 const wasOpen=useRef(false);
 useEffect(()=>{if(spot)document.querySelector<HTMLInputElement>('.cw-spot input[role=combobox]')?.focus();else if(wasOpen.current)searchBtn.current?.focus();wasOpen.current=spot;},[spot]);
 const arrival=data.freshness.lastArrival,stale=!!(data.freshness.attention||data.syncError);
 const tabs=mode==='own'?ownNav.map(k=>nav.find(r=>r[0]===k)).filter((r):r is NonNullable<typeof r>=>!!r):nav;
 const inSettings=utilityRoutes.some(r=>r[0]===section);
 const {leaving,active}=tabMotion(section,go,tabs.map(t=>t[0]));
 // A route that never commits must not leave the page invisible or the pill on a tab that did not open.
 useEffect(()=>{if(!go)return;const t=window.setTimeout(()=>setGo(null),GO_HOLD);return()=>window.clearTimeout(t);},[go]);
 // The pill follows the active tab (the clicked one at once); a resize, a font that arrives late or a tab that changes width re-places it without a slide.
 const tabNow=useRef<string|null>(null);
 useLayoutEffect(()=>{tabNow.current=active;const box=capsule.current;if(box)movePill(box,active?box.querySelector<HTMLElement>('a[data-key="'+active+'"]'):null,mode,false);},[active,mode]);
 useLayoutEffect(()=>{const box=capsule.current;return()=>{if(box)recordPill(box);};},[]);
 useEffect(()=>{
  const box=capsule.current;if(!box)return;let live=true;
  const settle=()=>{const key=tabNow.current;movePill(box,key?box.querySelector<HTMLElement>('a[data-key="'+key+'"]'):null,mode,true);};
  const watch=typeof ResizeObserver==='undefined'?null:new ResizeObserver(settle);
  watch?.observe(box);box.querySelectorAll('a').forEach(a=>watch?.observe(a));
  window.addEventListener('resize',settle);document.fonts?.ready.then(()=>{if(live)settle();});
  return()=>{live=false;watch?.disconnect();window.removeEventListener('resize',settle);};
 },[mode]);
 return <div className={'cw-workspace cw-route-'+section}><a className="cw-skip" href="#workspace-main">Skip to content</a>
  <header className="cw-nav"><Link className="cw-brandmark" href={'/'+suffix}>content.<small>STUDIO</small></Link>
   <nav className="cw-capsule" ref={capsule} aria-label="Workspace" data-mode={mode} data-moving={leaving||undefined}><span className="cw-tab-pill" aria-hidden="true"/>{tabs.map(([key,lbl,url])=><Link key={key} href={url+suffix} data-key={key} data-on={key===active||undefined} aria-current={section===key?'page':undefined} onClick={e=>{if(section!==key&&plainClick(e))setGo({from:section,to:key});}}>{lbl}</Link>)}</nav>
   <div className="cw-utils">
    {hasSearch&&<button ref={searchBtn} type="button" className="cw-glassbtn" aria-label="Search posts, creators or paste a link" title="Search (Ctrl K)" aria-haspopup="dialog" aria-expanded={spot} onClick={()=>setSpot(true)}><Search {...stroke}/></button>}
    {onSync&&<button type="button" className="cw-glassbtn" aria-label="Refresh finished scrapes (free)" title="Refresh finished scrapes (free)" disabled={syncing} onClick={onSync}><RefreshCw {...stroke}/></button>}
    <div className="cw-settings" ref={menuBox}><button type="button" className="cw-glassbtn" aria-label="Settings" title="Sources, Trial reels & UGC" aria-haspopup="menu" aria-expanded={menu} data-active={inSettings||undefined} onClick={()=>setMenu(!menu)}><Settings {...stroke}/></button>
     <div className="cw-menu" role="group" aria-label="Settings and mode" hidden={!menu}>
      <div className="cw-view-switch" role="group" aria-label="Workspace mode"><Link href={(mode==='own'?route[2]:last.own)+suffix} aria-current={mode==='own'?'true':undefined}>Studio</Link><Link href={(mode==='ugc'?route[2]:last.ugc)+suffix} aria-current={mode==='ugc'?'true':undefined}>UGC</Link></div>
      {mode==='own'&&<nav aria-label="Settings" className="cw-utility-nav">{utilityRoutes.map(([key,label,url,Icon])=><Link key={key} href={url+suffix} aria-current={section===key?'page':undefined}><Icon size={16} strokeWidth={1.8}/>{label}</Link>)}</nav>}
      {mode==='own'&&arrival&&<span className="cw-menu-status" data-state={stale?'stale':'ok'}><span className="cw-dot" aria-hidden="true" style={{background:stale?'var(--cw-gold)':'var(--cw-green)'}}/>Updated {ago(arrival,data.now)}</span>}
     </div></div>
   </div></header>
  {hasSearch&&<div className="cw-spot" hidden={!spot} role="presentation" onPointerDown={e=>{if(e.target===e.currentTarget)setSpot(false);}}><div className="cw-spot-panel" role="dialog" aria-label="Search">{spot&&<div className="cw-topbar">{typeof topbar==='function'?topbar(()=>setSpot(false)):topbar}</div>}</div></div>}
  <main id="workspace-main" className="cw-main"><div className="cw-page-view" key={section} data-leaving={leaving||undefined}><header className="cw-page-header"><div className="cw-page-title"><h1>{title}</h1><p className="cw-subline" data-state={stale?'stale':'ok'}>{arrival&&<><span className="cw-dot" aria-hidden="true"/><span>Updated {ago(arrival,data.now)}</span><span aria-hidden="true">·</span></>}<span className="cw-date">{weekdayDate(data.now)}</span></p></div><div className="cw-header-controls">{controls}</div></header>{children}</div></main></div>;
}
/** The page's look-back. Ideas passes its own choices, the ones the remake run accepts. */
/** `pending`: the saved window has not been read yet, so no button is pressed rather than the default that may be about to change. */
export function WindowControl({days,onChange,options=[1,7,14,30],pending=false}:{days:number;onChange:(d:number)=>void;options?:readonly number[];pending?:boolean}){const name=(d:number)=>d===1?'Today':d+' days';return <Segments items={options.map(name)} value={pending?'':name(days)} onChange={v=>onChange(v==='Today'?1:parseInt(v))} label="Time window"/>;}
export function PlatformControl({value,onChange}:{value:string;onChange:(p:string)=>void}){return <select className="cw-button" aria-label="Platform" value={value} onChange={e=>onChange(e.target.value)}><option>All platforms</option>{Object.entries(platformNames).map(([key,name])=><option key={key} value={key}>{name}</option>)}</select>;}
