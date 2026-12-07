'use client';
import {useEffect,useState} from 'react';

/** This cycle's Apify spend as one line, from the read-only /api/apify-usage. Null while loading, in the fixture, or on failure. */
export function useApifyUsage(fixture:boolean){
 const [line,setLine]=useState<string|null>(null);
 useEffect(()=>{
  if(fixture)return;
  const controller=new AbortController();
  fetch('/api/apify-usage',{signal:controller.signal}).then(r=>r.ok?r.json() as Promise<{line?:string}>:null).then(b=>setLine(b?.line??null)).catch(()=>{});
  return()=>controller.abort();
 },[fixture]);
 return line;
}

/** True when the server's Apify key was rejected, so a purchase is blocked before it is attempted. */
export function useApifyKeyRejected(fixture:boolean){
 const [rejected,setRejected]=useState(false);
 useEffect(()=>{
  if(fixture)return;
  const controller=new AbortController();
  fetch('/api/apify-usage',{signal:controller.signal}).then(r=>r.ok?r.json() as Promise<{keyRejected?:boolean}>:null).then(b=>setRejected(b?.keyRejected===true)).catch(()=>{});
  return()=>controller.abort();
 },[fixture]);
 return rejected;
}
