'use client';
import {useEffect,useState,type ReactNode} from 'react';
import Link from 'next/link';
import {ChartNoAxesCombined,Clapperboard,Users,Trophy,Sparkles,ScanSearch,Handshake,TrendingDown,Lightbulb,Flame,FlaskConical,Settings,Radar,type LucideIcon} from 'lucide-react';
import {ownPaths,documentTitle,ugcPaths,utilityPaths} from '@/lib/content-workspace/routes';
import type {WorkspaceData} from '@/lib/content-workspace/model';
import {Dot,platformNames,Segments} from './ui';
import {weekdayDate} from '@/lib/format';
import './ugc.css';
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
const copy:Record<string,[string,string]>={overview:['WORKSPACE','Your daily performance. Your next informed move.'],posts:['ALL FOUR SOCIALS','Every cut. Every platform. The full picture.'],competitors:['THE WATCHLIST',"Each post is measured against that creator's own usual views, so a small account with a breakout ranks above a big account having a normal week."],leaderboard:['THE RANKING',"Each creator's usual views per post, and how many measured posts stand behind that number. The usual is a median, not an average, so one viral cut can't carry a rank."],decode:['THE DECODE','Winning videos from creators you do not watch yet, sorted by Jev, the AI labeller, into the formulas they keep repeating. Your own watchlist is one toggle away.'],wins:['WHAT WINS',"Which formats and topics beat each creator's own usual. Jev, the AI labeller, labels each video from what it says; a post Jev has not read yet keeps its keyword label, and the notice below says how many that is."],ugc:['UGC VIEW','Every client account you post for. Kept apart from the own-account numbers.'],underperformers:['BELOW YOUR LINE','Posts that landed under your usual on their platform. Not a verdict on the idea; a prompt to look at the cut.'],ideas:['WHAT TO FILM','Candidates judged by the remake rules, then your film list. Research the evidence; adapt it in your voice.'],formats:['FORMAT RADAR','Talking formats popping across niches, from English-speaking creators, and how you would use each one. Swept from Instagram Reels and YouTube Shorts every few days.'],hot:['TRENDING NOW','What AI, security and tech are talking about this hour, from free feeds, with Jev, the AI labeller, judging which would make a good short.'],sources:['SETTINGS','Where your data comes from, the watchlist, and imports. Nothing on this page spends money.'],trials:['COLD AUDIENCE','Reels shown only to people who do not follow you. Entered by hand and kept out of every other page.'],'not-found':['NOT FOUND','There is no page at this address.']};
const ownGroups=[
 {label:'DECIDE',keys:['overview','ideas','wins','decode']},
 {label:'WATCH',keys:['hot','competitors','leaderboard','formats']},
 {label:'MINE',keys:['posts','underperformers']},
];
export function Shell({section,data,platform,onPlatform,channelsOn=true,children,controls,fixture,topbar,title:pageTitle,heading:headingOverride}:{section:string;data:WorkspaceData;platform:string;onPlatform:(p:string)=>void;/** False on pages the channel buttons do not filter: they are shown switched off, not pressed to no effect. */channelsOn?:boolean;children:ReactNode;controls:ReactNode;fixture:boolean;topbar?:ReactNode;title?:string;heading?:[string,string]}){
 const known=[...routes,...utilityRoutes].find(r=>r[0]===section),route=known??routes[0],title=pageTitle??(known?route[1]:'Page not found'),heading=headingOverride??copy[section]??copy.overview,mode=modeOf(section),nav=mode==='ugc'?ugcRoutes:ownRoutes,suffix=fixture?'?fixture=handoff':'';
 const [last,setLast]=useState(firstPage);
 // The tab, the history and a screen reader name the page, not just the product.
 useEffect(()=>{document.title=documentTitle(title);},[title]);
 // On a narrow screen the sidebar is a strip that scrolls sideways; the open page is brought into it.
 useEffect(()=>{document.querySelector('.cw-sidebar nav[aria-label="Workspace"] [aria-current="page"]')?.scrollIntoView?.({inline:'center',block:'nearest'});},[section]);
 // Remember this page for its mode, then offer the other mode's last page on the switch. localStorage exists only after mount.
 // eslint-disable-next-line react-hooks/set-state-in-effect -- a read of browser storage, which the server render cannot make
 useEffect(()=>{let saved:unknown=null;try{saved=JSON.parse(localStorage.getItem(LAST_PAGE_KEY)||'null');}catch{}const next=known?{...lastPages(saved),[mode]:route[2]}:lastPages(saved);setLast(next);if(known)try{localStorage.setItem(LAST_PAGE_KEY,JSON.stringify(next));}catch{}},[mode,route,known]);
 return <div className={'cw-workspace cw-route-'+section}><a className="cw-skip" href="#workspace-main">Skip to content</a><aside className="cw-sidebar"><div className="cw-brand"><span className="cw-brand-mark"/><strong>content<span>.</span></strong><small>STUDIO</small></div><div className="cw-view-switch" role="group" aria-label="Workspace mode"><Link href={(mode==='own'?route[2]:last.own)+suffix} aria-current={mode==='own'?'true':undefined}>Studio</Link><Link href={(mode==='ugc'?route[2]:last.ugc)+suffix} aria-current={mode==='ugc'?'true':undefined}>UGC</Link></div><nav aria-label="Workspace" data-mode={mode}>{mode==='own'?ownGroups.map(({label,keys})=>{const rows=nav.filter(([k])=>keys.includes(k));if(!rows.length)return null;return <div key={label} className="cw-nav-section"><div className="cw-nav-group">{label}</div>{rows.map(([key,lbl,url,Icon])=><Link key={key} href={url+suffix} aria-current={section===key?'page':undefined}><Icon size={14} strokeWidth={1.5}/>{lbl}</Link>)}</div>;}):nav.map(([key,lbl,url,Icon])=><Link key={key} href={url+suffix} aria-current={section===key?'page':undefined}><Icon size={14} strokeWidth={1.5}/>{lbl}</Link>)}</nav>{mode==='own'&&<><div className="cw-channels" role="group" aria-label="Your channels"><div className="cw-channel-label" aria-hidden="true">YOUR CHANNELS</div>{data.channels.map(c=><button className="cw-channel" key={c.platform} aria-pressed={channelsOn&&platform===c.platform} disabled={!channelsOn} title={channelsOn?undefined:'This page is not filtered by channel'} onClick={()=>onPlatform(platform===c.platform?'All platforms':c.platform)}><span><Dot platform={c.platform}/>{platformNames[c.platform]}</span><small>{c.count}</small></button>)}</div><nav aria-label="Settings" className="cw-utility-nav">{utilityRoutes.map(([key,label,url,Icon])=><Link key={key} href={url+(fixture?'?fixture=handoff':'')} aria-current={section===key?'page':undefined}><Icon size={14} strokeWidth={1.5}/>{label}</Link>)}</nav></>}<div className="cw-account"><span>c.</span><div><strong>your_handle</strong><small>STUDIO TIMEZONE · CREATOR</small></div></div></aside><main id="workspace-main" className="cw-main">{topbar&&<div className="cw-topbar">{topbar}</div>}<header className="cw-page-header"><div><div className="cw-eyebrow">{heading[0]}{section==='overview'?' · '+weekdayDate(data.now).toUpperCase():''}</div><h1>{title}</h1><p>{heading[1]}</p></div><div className="cw-header-controls">{controls}</div></header>{children}</main></div>;
}
/** The page's look-back. Ideas passes its own choices, the ones the remake run accepts. */
/** `pending`: the saved window has not been read yet, so no button is pressed rather than the default that may be about to change. */
export function WindowControl({days,onChange,options=[1,7,14,30],pending=false}:{days:number;onChange:(d:number)=>void;options?:readonly number[];pending?:boolean}){const name=(d:number)=>d===1?'Today':d+' days';return <Segments items={options.map(name)} value={pending?'':name(days)} onChange={v=>onChange(v==='Today'?1:parseInt(v))} label="Time window"/>;}
export function PlatformControl({value,onChange}:{value:string;onChange:(p:string)=>void}){return <select className="cw-button" aria-label="Platform" value={value} onChange={e=>onChange(e.target.value)}><option>All platforms</option>{Object.entries(platformNames).map(([key,name])=><option key={key} value={key}>{name}</option>)}</select>;}
