'use client';
import {useState} from 'react';
import type {ResearchBrief} from '@/lib/research';
import {num} from '@/lib/model';
import {api,failureText} from '@/lib/client-api';
import './research-panel.css';

export default function ResearchPanel({id}:{id:string}){
 const [brief,setBrief]=useState<ResearchBrief|null>(null),[loading,setLoading]=useState(false),[error,setError]=useState<string|null>(null);
 async function load(){setLoading(true);setError(null);try{setBrief(await api<ResearchBrief>('/api/research?id='+encodeURIComponent(id),{},'Looking up your notes'));}catch(e){setError(failureText(e,'Your notes and past posts could not be read.'));}finally{setLoading(false);}}
 return <section className="cw-research"><h4>YOUR NOTES AND PAST POSTS</h4><p>Pulls your saved notes and your own posts on the same topic, so you can see what already worked for you before you copy this.</p><button className="cw-button cw-small" disabled={loading} onClick={()=>void load()}>{loading?'Looking…':brief?'Look again':'Show related notes and past posts'}</button>{error&&<p role="alert">{error}</p>}{brief&&<>
  <p>{brief.fit.reason}. {brief.sponsorship.sponsored?'Sponsorship disclosed; not an organic-remake recommendation.':''}</p>
  <p>{brief.voice.length} voice reference documents available. {brief.evidence.transcript?'Spoken transcript available.':'No spoken transcript yet; caption evidence only.'}</p>
  <h4>YOUR SAVED NOTES ON THIS TOPIC</h4>{brief.references.length?brief.references.map(d=><details key={d.id}><summary>{d.title}</summary><small>{d.origin} · historical reference</small><p className="cw-research-excerpt">{d.excerpt}</p></details>):<p>No saved notes on this topic.</p>}
  <h4>YOUR POSTS ON THIS TOPIC THAT DID BEST</h4>{brief.stronger.length?brief.stronger.map(p=><p key={p.id}>{p.url?<a href={p.url} target="_blank" rel="noreferrer">{p.hook||'View your post'}</a>:p.hook} · {num(p.views)} views · {p.ratio?.toFixed(1)}× your usual · {p.platform}</p>):<p>You have not posted on this topic yet.</p>}
  {brief.weaker.length>0&&<><h4>YOUR POSTS ON THIS TOPIC THAT FLOPPED</h4>{brief.weaker.map(p=><p key={p.id}>{p.url?<a href={p.url} target="_blank" rel="noreferrer">{p.hook||'View your post'}</a>:p.hook} · {num(p.views)} views · {p.ratio?.toFixed(1)}× your usual</p>)}</>}
  <p className="cw-research-note">Matched by shared topic words, not AI. Check the full note before using it.</p>
 </>}</section>;
}
