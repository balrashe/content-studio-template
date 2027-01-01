'use client';
import {useEffect,useId,useLayoutEffect,useRef,useState,type ReactNode} from 'react';

/** A layout effect where there is a window, so the first paint already knows whether to offer "More"; the server render has no layout to measure. */
const useBeforePaint=typeof window==='undefined'?useEffect:useLayoutEffect;

/**
 * A caption held to a few lines, with a small More button that opens it in place and Less that closes it again. The button exists
 * only when the text really is cut (measured, and re-measured when the width changes), so a short caption shows no control at all.
 * Keep it out of an element that is itself a button or link: the row pattern (cw-prow in polish.css) puts the click target behind the
 * text for that reason.
 */
export function ClampText({children,lines=2,className=''}:{children:ReactNode;lines?:number;className?:string}){
 const box=useRef<HTMLSpanElement>(null),id=useId(),[open,setOpen]=useState(false),[cut,setCut]=useState(false);
 useBeforePaint(()=>{
  const el=box.current;if(!el||open)return;
  const measure=()=>setCut(el.scrollHeight>el.clientHeight+1);
  measure();
  if(typeof ResizeObserver==='undefined')return;
  const watch=new ResizeObserver(measure);watch.observe(el);return()=>watch.disconnect();
 },[open,lines]);
 return <span className={'cw-clamp'+(className?' '+className:'')} data-open={open||undefined}>
  <span ref={box} id={id} className="cw-clamp-text" style={{'--lines':lines} as React.CSSProperties}>{children}</span>
  {(cut||open)&&<button type="button" className="cw-more-btn" aria-expanded={open} aria-controls={id} onClick={()=>setOpen(!open)}>{open?'Less':'More'}</button>}
 </span>;
}
