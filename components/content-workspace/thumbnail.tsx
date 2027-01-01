'use client';
import {useState,type ReactNode} from 'react';
import {thumbSources} from '@/lib/thumb-url';

/** The pastel stand-in for a picture that is missing, still loading or failed: one of six, picked from the id so a video keeps its colour. */
export const pastelOf=(id:string)=>1+[...id].reduce((a,c)=>(a*31+c.charCodeAt(0))>>>0,7)%6;

/** Width and height are the 9:16 frame, set on the <img> so the browser reserves the shape; the CSS (glass.css) pins it to the box. */
const FRAME={card:{box:'cw-vthumb',width:270,height:480},row:{box:'cw-rowthumb',width:40,height:71}} as const;
export type ThumbnailVariant=keyof typeof FRAME;
export type ThumbnailProps={
 /** The video's id as the page knows it: the key the picture route looks the stored link up by. */
 id:string;
 /** The picture link the data carries (null or absent: none was collected, so only the placeholder shows and nothing is requested). */
 src?:string|null;
 platform?:string|null;url?:string|null;
 /** The video's title or the creator's handle. */
 alt?:string;
 variant?:ThumbnailVariant;className?:string;
 /** With `onClick` the box is a button: the card's way to open the post. */
 onClick?:()=>void;label?:string;children?:ReactNode;
};

/**
 * The one video picture every card and row uses. A 9:16 box that crops with object-fit: cover, lazy, with its shape reserved
 * before the picture arrives. The pastel is the box's own background, so it shows while the picture loads. If a picture fails,
 * the next address is tried (YouTube has two) and after the last one the <img> is removed, so the pastel stays and the
 * browser's broken-image icon never appears.
 */
export function Thumbnail({id,src,platform,url,alt='',variant='card',className='',onClick,label,children}:ThumbnailProps){
 // The addresses that failed, not a position: a row reused for another video starts clean because its addresses differ.
 const [failed,setFailed]=useState<string[]>([]);
 const frame=FRAME[variant],shown=thumbSources({id,src,platform,url}).find(s=>!failed.includes(s));
 const cls=frame.box+' cw-ph-'+pastelOf(id)+(className?' '+className:'');
 const img=shown?<img key={shown} className="cw-thumb-img" src={shown} alt={alt.trim().slice(0,120)} width={frame.width} height={frame.height} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={()=>setFailed([...failed,shown!])}/>:null;
 if(variant==='row')return <span className={cls}>{img}{children}</span>;
 return onClick?<button type="button" className={cls} onClick={onClick} aria-label={label}>{img}{children}</button>:<div className={cls}>{img}{children}</div>;
}
