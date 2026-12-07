'use client';
import {useEffect,useRef,useState} from 'react';
import type {ContentPost,LinkLookup as Result} from '@/lib/content-workspace/model';
import {failureText} from '@/lib/client-api';
import './link-lookup.css';

/**
 * Paste a video link, press Enter, and the post drawer opens with its script and numbers. A new link
 * costs about half a cent, which the hint says before anything is sent; a link already collected or
 * looked up before opens for free.
 */
export function LinkLookup({lookup,onFound}:{lookup:(url:string)=>Promise<Result>;onFound:(post:ContentPost)=>void}){
 const [url,setUrl]=useState(''),[busy,setBusy]=useState(false),[note,setNote]=useState<{text:string;error:boolean}|null>(null),[open,setOpen]=useState(false),field=useRef<HTMLInputElement>(null),opener=useRef<HTMLButtonElement>(null),escaped=useRef(false);
 useEffect(()=>{if(open)field.current?.focus();},[open]);
 // Escape swaps the form for the button it came from, so focus goes back to that button instead of the page top.
 useEffect(()=>{if(!open&&escaped.current){escaped.current=false;opener.current?.focus();}},[open,note,busy]);
 async function submit(e:React.FormEvent){
  e.preventDefault();
  if(busy||!url.trim())return;
  setBusy(true);setNote(null);
  try{
   const result=await lookup(url.trim());
   if(result.post){onFound(result.post);setUrl('');setNote(result.reason?{text:result.reason,error:false}:{text:result.source==='bought'?'Looked up and saved. Pasting it again is free.':'Already saved, nothing was charged.',error:false});}
   else setNote({text:result.reason??'Nothing came back for that link.',error:true});
  }catch(err){setNote({text:failureText(err,'The lookup failed.'),error:true});}
  finally{setBusy(false);}
 }
 // Tucked behind one button so the header is a single row with search first; it opens in place, focused, and stays open
 // while a lookup runs or has something to say.
 if(!open&&!busy&&!note)return <button ref={opener} type="button" className="cw-button cw-lookup-open" aria-expanded="false" onClick={()=>setOpen(true)} title="Paste an Instagram or TikTok link. New links cost about half a cent; saved ones are free.">Look up a link</button>;
 return <form className="cw-lookup" onSubmit={submit} aria-label="Look up a video link" onKeyDown={e=>{if(e.key==='Escape'&&!busy){e.preventDefault();escaped.current=true;setOpen(false);setNote(null);}}}>
  <input ref={field} type="url" inputMode="url" placeholder="Paste an Instagram or TikTok link" value={url} onChange={e=>setUrl(e.target.value)} disabled={busy} aria-label="Instagram or TikTok video link (new links cost about half a cent)"/>
  <button className="cw-button" type="submit" disabled={busy||!url.trim()}>{busy?'Looking up…':'Look up'}</button>
  {note?<small className={note.error?'cw-lookup-error':undefined} role={note.error?'alert':'status'}>{note.text}</small>:busy?<small role="status">Fetching the script and numbers, about 10 seconds.</small>:url.trim()?<small>New links cost about half a cent. Links already saved are free.</small>:null}
 </form>;
}
