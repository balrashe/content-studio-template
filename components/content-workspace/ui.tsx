'use client';
import {createContext,useCallback,useContext,useEffect,useId,useRef,useState,type CSSProperties,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import './bar.css';
import './glass.css';
import type {ContentPost,Platform} from '@/lib/content-workspace/model';
import {num,multiple as times,day} from '@/lib/format';
import {Thumbnail,type ThumbnailProps} from './thumbnail';

/**
 * The one feedback pattern. A failure is a Notice next to the control that caused it and stays until dismissed or
 * retried. A finished write is confirmed in the toast region, which is fixed on screen (so a confirmation is never
 * scrolled away) and clears itself after a few seconds.
 */
const ToastContext=createContext<(text:string)=>void>(()=>{});
export const useToast=()=>useContext(ToastContext);
export function ToastRegion({children}:{children:ReactNode}){
 const [items,setItems]=useState<{id:number;text:string}[]>([]),next=useRef(0);
 const push=useCallback((text:string)=>{const id=++next.current;setItems(list=>[...list.slice(-2),{id,text}]);window.setTimeout(()=>setItems(list=>list.filter(t=>t.id!==id)),5000);},[]);
 return <ToastContext.Provider value={push}>{children}<div className="cw-toasts" role="status" aria-live="polite">{items.map(t=><div className="cw-toast" key={t.id}><span aria-hidden="true">✓</span>{t.text}</div>)}</div></ToastContext.Provider>;
}
export function Notice({kind='error',children,onDismiss,onRetry}:{kind?:'error'|'info';children:ReactNode;onDismiss?:()=>void;onRetry?:()=>void}){
 return <div className={'cw-notice cw-notice-'+kind} role={kind==='error'?'alert':'status'}><span>{children}</span>{onRetry&&<button type="button" className="cw-link" onClick={onRetry}>Try again</button>}{onDismiss&&<button type="button" className="cw-link" onClick={onDismiss}>Dismiss</button>}</div>;
}
/** The one platform map: display name and colour token (app/paper-theme.css). Nothing else defines a platform colour. */
export const platformNames:Record<Platform,string>={Instagram:'Instagram',TikTok:'TikTok',YouTube:'YouTube Shorts',Facebook:'Facebook'};
export const platformColors:Record<Platform,string>={Instagram:'var(--platform-instagram)',TikTok:'var(--platform-tiktok)',YouTube:'var(--platform-youtube)',Facebook:'var(--platform-facebook)'};
/**
 * A platform string from outside the union (Hot now rows, discovered posts, OneUp) checked rather than cast: case does not
 * matter, and anything else is null, which draws a neutral dot instead of an undefined colour.
 */
export function asPlatform(value:string|null|undefined):Platform|null{const v=value?.toLowerCase();return (Object.keys(platformNames) as Platform[]).find(p=>p.toLowerCase()===v)??null;}
/**
 * The two different numbers a post is measured against, and the one-line explanations shown beside or behind them. A
 * competitor post and your trend are against the account's own usual; the Research tab judges your own posts against
 * the platform floor the owner set, which is a different number (a 2,226-view post can be 1.85x the floor and 0.62x your usual).
 */
export const THEIR_USUAL_HINT="Their usual is the median views of that creator's 12 prior measured, unpaid posts on that account.";
export const YOUR_USUAL_HINT='Your usual is the median views of your own 12 prior measured posts on that platform.';
export const FLOOR_HINT='The floor is the minimum views you set per platform for a post of yours to count as working; it is not your usual.';
/** The workspace's names for the shared formatters in lib/format.ts; no component formats a number or a date itself. */
export const number=num,multiple=times,dateLabel=day;
/** A platform dot names its platform to screen readers (role="img"); a plain colour dot is decoration and is hidden. */
export function Dot({platform,color}:{platform?:Platform|null;color?:string}){return platform?<span className="cw-dot" role="img" style={{background:platformColors[platform]}} aria-label={platformNames[platform]}/>:<span className="cw-dot" style={{background:color??'var(--text-3)'}} aria-hidden="true"/>;}
/** The video picture is one component (thumbnail.tsx); Thumb is its card, RowThumb its 40 x 56 list-row form. */
/** A video card's picture; with `onClick` it is a button: the card's way to open the post. The placeholder, the retries and the alt text live in Thumbnail. */
export function Thumb(props:Omit<ThumbnailProps,'variant'>){return <Thumbnail {...props} variant="card"/>;}
/** The 40 x 56 thumbnail in a list row. */
export function RowThumb(props:Omit<ThumbnailProps,'variant'|'onClick'|'label'|'children'>){return <Thumbnail {...props} variant="row"/>;}
/** The white pill on a video card: a play mark and the views. */
export function ViewsPill({children}:{children:ReactNode}){return <span className="cw-vviews"><svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>{children}</span>;}
export function Avatar({creator,own=false}:{creator:string;own?:boolean}){return <span className={'cw-avatar'+(own?' cw-you-avatar':'')} aria-hidden="true">{creator.slice(0,2).toUpperCase()}</span>;}
/**
 * A comparison bar. An unknown value is drawn as an empty hatched track (cw-bar-unknown), never as a zero-width fill,
 * because a zero bar and a missing count are different facts. Not a tab stop by default: the number it illustrates is
 * printed beside it and its label is read by screen readers, so tabbing through every bar on a table only adds stops.
 */
export function Bar({value,max=100,color,label,focusable=false}:{value:number|null;max?:number;color?:string;label:string;focusable?:boolean}){
 const ref=useRef<HTMLSpanElement>(null),id=useId(),[tip,setTip]=useState<{left:number;top:number;above:boolean}|null>(null);
 useEffect(()=>{const activate=(event:Event)=>{if((event as CustomEvent<string>).detail!==id)setTip(null);};window.addEventListener('cw-bar-activate',activate);return()=>window.removeEventListener('cw-bar-activate',activate);},[id]);
 const show=()=>{window.dispatchEvent(new CustomEvent('cw-bar-activate',{detail:id}));const r=ref.current?.getBoundingClientRect();if(r)setTip({left:Math.max(12,Math.min(r.left,window.innerWidth-Math.min(280,window.innerWidth-24)-12)),top:r.top>160?r.top-10:r.bottom+10,above:r.top>160});};
 useEffect(()=>{if(!tip)return;const hide=()=>setTip(null),key=(e:KeyboardEvent)=>{if(e.key==='Escape')hide();},outside=(e:PointerEvent)=>{if(!ref.current?.contains(e.target as Node))hide();};window.addEventListener('scroll',hide,true);window.addEventListener('resize',hide);window.addEventListener('keydown',key);window.addEventListener('pointerdown',outside);return()=>{window.removeEventListener('scroll',hide,true);window.removeEventListener('resize',hide);window.removeEventListener('keydown',key);window.removeEventListener('pointerdown',outside);};},[tip]);
 return <><span ref={ref} className={'cw-bar cw-bar-interactive'+(value===null?' cw-bar-unknown':'')+(tip?' cw-bar-active':'')} role="img" aria-label={label} aria-describedby={tip?id:undefined} tabIndex={focusable?0:undefined} onPointerEnter={e=>{if(e.pointerType!=='touch')show();}} onPointerLeave={e=>{if(e.pointerType!=='touch'&&document.activeElement!==ref.current)setTip(null);}} onFocus={show} onBlur={()=>setTip(null)} onClick={show}>{value!==null&&<span style={{width:Math.max(0,Math.min(100,max>0?value/max*100:0))+'%',background:color}}/>}</span>{tip&&createPortal(<span id={id} role="tooltip" className="cw-bar-tooltip" style={{left:tip.left,top:tip.top,transform:tip.above?'translateY(-100%)':undefined}}>{label}</span>,document.body)}</>;
}
export function Segments({items,value,onChange,compact=false,label='View'}:{items:string[];value:string;onChange:(value:string)=>void;compact?:boolean;label?:string}){return <div className={'cw-segments'+(compact?' cw-compact':'')} role="group" aria-label={label}>{items.map(item=><button type="button" key={item} aria-pressed={value===item} onClick={()=>onChange(item)}>{item}</button>)}</div>;}
export function Card({children,className='',style}:{children:ReactNode;className?:string;style?:CSSProperties}){return <section className={'cw-card '+className} style={style}>{children}</section>;}
export function CardTitle({eyebrow,title}:{eyebrow?:string;title:string}){return <div>{eyebrow&&<div className="cw-eyebrow">{eyebrow}</div>}<h2 className="cw-card-title">{title}</h2></div>;}
export function OpenButton({post,onOpen}:{post:ContentPost;onOpen:(p:ContentPost)=>void}){return <button className="cw-button cw-small" onClick={()=>onOpen(post)} aria-label={'Open '+post.hook}>Open ↗</button>;}
/**
 * An opening line in quotes. When no transcript is stored the line is the caption's first line, and a small muted tag
 * says so outside the quoted sentence: a caption is not a spoken hook, and the tag is not part of what was written.
 */
export function Hook({post,className}:{post:Pick<ContentPost,'hook'|'hookIsCaption'>;className?:string}){return <span className={className}>{post.hookIsCaption&&<span className="cw-caption-tag" title="No transcript yet, so this is the caption's first line, not words spoken in the video.">Caption</span>}“{post.hook}”</span>;}
/** The small tag after a post's format: who chose it. Jev reads text only, so the keyword rule is the common case and is said plainly. */
const FORMAT_SOURCE_TEXT={jev:'Jev',rules:'keyword rule',review:'you set it'} as const;
const FORMAT_SOURCE_HELP={jev:'Jev read the caption and script and was sure of this format.',rules:'Chosen by a keyword rule on the caption and script, not by Jev: Jev was unsure or has not labelled this post yet.',review:'You set this format by hand.'} as const;
export function PostIdentity({post}:{post:ContentPost}){return <div className="cw-post-identity"><RowThumb id={post.id} src={post.thumbnail} platform={post.platform} url={post.url} alt={post.hook||post.creator}/><span className="cw-post-copy"><Hook post={post} className="cw-ellipsis"/><span className="cw-meta"><Dot platform={post.platform}/>{platformNames[post.platform]} · {post.format}{post.formatSource&&<span className="cw-format-source" title={FORMAT_SOURCE_HELP[post.formatSource]}>{FORMAT_SOURCE_TEXT[post.formatSource]}</span>}{post.sponsored&&<span className="cw-pill">Paid partnership · set aside</span>}</span></span></div>;}
/** An own post against his usual (YOUR_USUAL_HINT); the only list that uses it is My content. */
export function Baseline({post}:{post:ContentPost}){let text='No usual yet',color='var(--text-2)';if(post.bucket==='set-aside')text='Set aside, not compared';else if(post.bucket==='no-count')text='No view count yet';else if(post.bucket==='too-early')text='Too early · under 48h';else if(post.multiple!==null){text=(post.multiple>=1?'+':'−')+Math.abs(Math.round((post.multiple-1)*100))+'% · '+multiple(post.multiple)+' your usual';color=post.multiple>=2?'var(--cw-orange)':post.multiple>=1?'var(--cw-green)':'var(--cw-magenta)';}return <span className="cw-baseline" style={{color}} title={YOUR_USUAL_HINT}><Dot color={post.bucket==='no-count'?'var(--cw-gold)':post.multiple===null||post.bucket==='too-early'||post.sponsored?'var(--mark-muted)':color}/>{text}</span>;}
export function Empty({children='No posts in this window. Try a longer window; missing data is not zero.'}:{children?:ReactNode}){return <div className="cw-empty">{children}</div>;}
/**
 * A long list shown a page at a time, so a 1,600-row table does not render every row on each filter change. The count
 * resets when `reset` changes (a new filter or sort), so a narrowed list starts at its top.
 */
export function usePaged<T>(rows:T[],step=25,reset:unknown=null){
 const [n,setN]=useState(step);
 // A new filter or sort restarts at the top, set while rendering (React's pattern for state that follows a prop).
 const [seen,setSeen]=useState<unknown>(reset);
 if(seen!==reset){setSeen(reset);setN(step);}
 return {shown:rows.slice(0,n),more:rows.length>n?<div className="cw-more"><button type="button" className="cw-button cw-small" onClick={()=>setN(n+step)}>Show {Math.min(step,rows.length-n)} more</button><small>{n} of {rows.length} shown</small></div>:null};
}
export function Skeleton(){return <section className="cw-card cw-loading" aria-label="Loading content" aria-busy="true">{Array.from({length:6},(_,i)=><div className="cw-loading-row" key={i}><span/><span/><span/><span/></div>)}</section>;}
