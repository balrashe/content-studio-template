'use client';
import {useId,useRef,useState} from 'react';
import type {KeyboardEvent} from 'react';
import type {ContentPost,Snapshot} from '@/lib/content-workspace/model';
import {day} from '@/lib/content-workspace/metrics';
import {dateLabel,number} from './ui';
import {isoDay} from '@/lib/format';
import './chart.css';

type ChartPoint={date:string;value:number|null;kind:Snapshot['kind'];metric:string;detail:string;averaged?:boolean};

export function dailyChartPoints(snapshots:Snapshot[],posts:ContentPost[],mode:string):ChartPoint[]{
 let accumulated=0,measuredDays=0,averagedDays=0,missingDays=0;
 return snapshots.map(snapshot=>{
  if(mode==='By publish day'){
   const published=posts.filter(p=>p.own&&Number.isFinite(Date.parse(p.publishedAt))&&day(p.publishedAt)===isoDay(snapshot.date)),measured=published.filter(p=>p.views!==null);
   return {date:snapshot.date,value:measured.length?measured.reduce((total,p)=>total+p.views!,0):null,kind:'gain',metric:'lifetime views on posts published this day',detail:published.length?`${measured.length} of ${published.length} published posts have a view count.`:'No posts published in the selected window on this day.'};
  }
  if(mode==='Accumulated'){
   if(snapshot.kind==='gain'&&snapshot.value!==null){accumulated+=snapshot.value;if(snapshot.averaged)averagedDays++;else measuredDays++;}else missingDays++;
   const plural=(n:number)=>n===1?'':'s';
   // A day with an averaged share is an estimate, so the running total says how many of its days are not measurements.
   return {date:snapshot.date,value:snapshot.kind==='gain'&&snapshot.value!==null?accumulated:null,kind:'gain',metric:averagedDays?'views gained so far, including averaged days':'measured views gained so far',detail:`${measuredDays} measured day${plural(measuredDays)}${averagedDays?` and ${averagedDays} day${plural(averagedDays)} with averaged views (an estimate)`:''} through this date${missingDays?`; ${missingDays} missing comparison day${plural(missingDays)} excluded`:''}.`};
  }
  const averaged=!!snapshot.averaged&&snapshot.value!==null;
  const gap=averaged?`${dateLabel(snapshot.averagedFrom??snapshot.date)}–${dateLabel(snapshot.averagedThrough??snapshot.date)}`:'';
  return {date:snapshot.date,value:snapshot.value,kind:snapshot.kind,averaged,metric:averaged?'views gained, estimated':'views gained',detail:snapshot.kind==='reference-height'?'Reference height only. The sample does not supply a measured view count.':snapshot.value===null?'No comparison snapshot. Unknown, not zero.':averaged?`Estimate. One or more of your posts went without a read of its own, so the views it gained over ${gap} are split evenly across those days. The total is real; which day it arrived on is not measured${snapshot.averaged!==snapshot.value?` (${number(snapshot.averaged!)} of this day's ${number(snapshot.value!)} is estimated)`:''}.`:'Measured from daily snapshots.'};
 });
}

export function dailyChartLabel(point:ChartPoint){
 const value=point.kind==='reference-height'&&point.value!==null?'Reference height only':point.value===null?'Views unavailable':`${number(point.value)} ${point.metric}`;
 return `${dateLabel(point.date)}: ${value}. ${point.detail}`;
}

export function DailyViewsChart({snapshots,posts,mode}:{snapshots:Snapshot[];posts:ContentPost[];mode:string}){
 const points=dailyChartPoints(snapshots,posts,mode),scope=points.map(p=>`${p.date}:${p.kind}:${p.value}`).join('|')+mode;
 // Changing filters or modes discards the old selection instead of relabelling a different day.
 return <DailyChartInteraction key={scope} points={points} mode={mode}/>;
}

function DailyChartInteraction({points,mode}:{points:ChartPoint[];mode:string}){
 const [hovered,setHovered]=useState<number|null>(null),[focused,setFocused]=useState<number|null>(null),[selected,setSelected]=useState<number|null>(null),[cursor,setCursor]=useState(0);
 const buttons=useRef<(HTMLButtonElement|null)[]>([]),id=useId(),active=hovered??focused??selected,point=active===null?null:points[active],max=Math.max(1,...points.filter(p=>p.kind==='gain').map(p=>p.value??0));
 const onKey=(event:KeyboardEvent<HTMLButtonElement>,index:number)=>{
  if(event.key==='Escape'){event.preventDefault();setHovered(null);setFocused(null);setSelected(null);return;}
  const next=event.key==='ArrowRight'?Math.min(points.length-1,index+1):event.key==='ArrowLeft'?Math.max(0,index-1):event.key==='Home'?0:event.key==='End'?points.length-1:null;
  if(next!==null){event.preventDefault();setHovered(null);setCursor(next);setFocused(next);buttons.current[next]?.focus();}
 };
 return <div className="cw-daily-chart" role="group" aria-label={`${mode} chart`} aria-describedby={`${id}-help`}>
  <div className="cw-daily-plot">{points.map((p,index)=><button key={p.date} ref={node=>{buttons.current[index]=node;}} type="button" className={'cw-daily-day'+(active===index?' cw-daily-active':'')} data-date={p.date} aria-label={dailyChartLabel(p)} aria-pressed={selected===index} tabIndex={cursor===index?0:-1} onPointerEnter={event=>{if(event.pointerType!=='touch')setHovered(index);}} onPointerLeave={()=>setHovered(null)} onFocus={()=>setFocused(index)} onBlur={()=>setFocused(null)} onClick={()=>{setCursor(index);setSelected(selected===index?null:index);if(selected===index){setHovered(null);setFocused(null);}}} onKeyDown={event=>onKey(event,index)}>
   {p.value===null?<span className="cw-daily-missing" aria-hidden="true">—</span>:<span className={'cw-daily-fill'+(p.value===0?' cw-daily-zero':'')+(p.averaged?' cw-daily-averaged':'')} aria-hidden="true" style={{height:Math.max(0,Math.min(100,p.kind==='reference-height'?p.value:p.value/max*100))+'%'}}/>}
  </button>)}{!points.length&&<span className="cw-daily-empty">No daily snapshots in this window.</span>}</div>
  <div className="cw-daily-axis" aria-hidden="true">{points.length>0&&[points[0],points[Math.floor((points.length-1)/2)],points[points.length-1]].map((p,i)=><span key={i}>{dateLabel(p.date)}</span>)}</div>
  <div id={`${id}-help`} className="cw-daily-readout" role="status" aria-live="polite" aria-atomic="true">
   {point?<><div><span className="cw-daily-date">{dateLabel(point.date)}</span><strong>{point.kind==='reference-height'&&point.value!==null?'Reference height only':point.value===null?'Views unavailable':number(point.value)}</strong>{point.value!==null&&point.kind!=='reference-height'&&<span>{point.metric}</span>}</div><small>{point.detail}</small></>:<span>Hover, focus or tap a day to see its views. Use arrow keys to move; Escape or a second tap clears the selection.</span>}
  </div>
 </div>;
}
