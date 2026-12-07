'use client';
import {useState} from 'react';
import type {ScreenProps} from '@/lib/content-workspace/model';
import {labelCoverage,winsBy,MIN_POSTS,type WinRow} from '@/lib/content-workspace/wins';
import Link from 'next/link';
import {Bar,Card,CardTitle,Dot,Empty,Hook,multiple,number} from './ui';
import './wins.css';

const countOf=(n:number,noun:string)=>`${n} ${noun}${n===1?'':'s'}`;
const titleCase=(key:string)=>key.charAt(0).toUpperCase()+key.slice(1);
const round=(v:number|null)=>v===null?null:Math.round(v);

/** `you` adds your own count per group; the creator page leaves it out, since every post there is theirs. */
export function WinTable({title,eyebrow,rows,onOpen,you=true}:{title:string;eyebrow:string;rows:WinRow[];onOpen:ScreenProps['onOpen'];you?:boolean}){
 const [open,setOpen]=useState<string|null>(null);
 const max=Math.max(1,...rows.filter(r=>r.call).map(r=>r.theirLift??0));
 return <Card className={'cp-padded cw-wins-card'+(you?'':' cw-wins-theirs')}><CardTitle eyebrow={eyebrow} title={title}/>
  <div className="cw-wins-head"><span>Group</span><span>Vs their usual</span><span>Usual views</span>{you&&<span>You</span>}</div>
  {rows.map(r=><div key={r.key} className={'cw-wins-row'+(r.call?'':' cw-wins-small')}>
   <button className="cw-wins-main" aria-expanded={open===r.key} onClick={()=>setOpen(open===r.key?null:r.key)}>
    <span className="cw-wins-name"><strong>{titleCase(r.key)}</strong><small>{countOf(r.theirs,'competitor post')}{r.call?'':` · too few to call (under ${MIN_POSTS})`}</small></span>
    <span className="cw-wins-lift">{r.call?<><Bar value={r.theirLift} max={max} color={(r.theirLift??0)>=1?'var(--cw-green)':'var(--cw-magenta)'} label={`${r.key}: median ${multiple(r.theirLift)} their usual over ${r.theirs} posts`} focusable={false}/><b className={(r.theirLift??0)>=1?'cw-green':'cw-magenta'}>{multiple(r.theirLift)}</b></>:<span className="cw-muted">—</span>}</span>
    <span className="cw-mono">{number(round(r.theirViews))}</span>
    {you&&<span className="cw-wins-you">{r.yours?<>{countOf(r.yours,'post')}<small>{multiple(r.yourLift)}</small></>:<span className="cw-muted">none yet</span>}</span>}
   </button>
   {open===r.key&&<div className="cw-wins-top">{r.top.length?r.top.map(p=><button key={p.id} className="cw-wins-post" onClick={()=>onOpen(p)}><Dot platform={p.platform}/><Hook post={p} className="cw-ellipsis"/><small>{p.creator} · {multiple(p.multiple)}</small></button>):<Empty>No measured competitor posts in this group.</Empty>}</div>}
  </div>)}
  {!rows.length&&<Empty/>}
 </Card>;
}

/**
 * The page's order: groups with competitor posts only, and the catch-all group ("other", "No topic") last, since
 * crowning "Other" as the winning format tells the owner nothing.
 */
const pageRows=(rows:WinRow[])=>{const real=rows.filter(r=>r.theirs>0);const rest=(r:WinRow)=>r.key==='other'||r.key==='No topic';return [...real.filter(r=>!rest(r)),...real.filter(rest)];};

export function Wins({data,posts,onOpen}:ScreenProps){
 const coverage=labelCoverage(posts),formats=pageRows(winsBy(posts,'format')),topics=pageRows(winsBy(posts,'topic'));
 return <>
  <div className="cp-summary"><strong>{coverage.posts}</strong> competitor posts in this window · <strong>{coverage.labelled}</strong> read by Jev · <strong>{coverage.inNiche}</strong> inside your niche · vs their usual is a post’s views against that creator’s usual, median per group</div>
  <p className="cw-page-lede">What wins ranks broad formats and topics by how far each post beat its own creator’s usual; <Link className="cw-link" href={data.mode==='fixture'?'/decode?fixture=handoff':'/decode'}>Decode</Link> ranks specific creative formulas by raw views against the whole watchlist.</p>
  <Card className="cp-notice"><Dot color="var(--cw-gold)"/>{coverage.labelled?`Format and topic come from Jev, the AI labeller, reading each caption and transcript (${coverage.labelled} of ${coverage.posts} posts here). What is on screen is judged from the words alone, so a post Jev has not read or was unsure about keeps its old keyword label.`:'Jev, the AI labeller, has not read any competitor post in this window yet, so every format and topic below is the old keyword rule’s label, not Jev’s.'} “Other” and “No topic” are listed last: they are what no rule matched, not a format. Tap a row for its three strongest posts.</Card>
  <div className="cw-two-col cw-wins-grid">
   <WinTable eyebrow="FORMATS" title="Which formats win" rows={formats} onOpen={onOpen}/>
   <WinTable eyebrow="TOPICS" title="Which topics win" rows={topics} onOpen={onOpen}/>
  </div>
 </>;
}
