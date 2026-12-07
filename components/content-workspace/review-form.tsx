'use client';
import {useState} from 'react';
import {ctaTypes,formats,type Post} from '@/lib/model';
import type {ContentPost} from '@/lib/content-workspace/model';
import './review-form.css';

/**
 * The drawer's Edit review tab: the manual review the old dashboard sheet had.
 *
 * It saves through PATCH /api/posts/:id with the review version it was opened on, so a second tab
 * that saved first gets the server's 409 sentence instead of being silently overwritten. Saving
 * marks the post human reviewed, and the server keeps those fields through every later import;
 * nothing here can weaken that, because the merge rule lives in lib/ingest.ts.
 */
type Review=NonNullable<ContentPost['review']>;
type Draft={hook:string;format:string;ctaType:string;ctaKeyword:string;themeTags:string;theme:string;beats:string;why:string;onScreen:string};
const ctaLabels:Record<string,string>={keyword_comment:'Comment a keyword',any_comment:'Any comment',link_in_bio:'Link in bio',none:'None'};
export const draftOf=(r:Review):Draft=>({hook:r.hook??'',format:r.format,ctaType:r.ctaType??'none',ctaKeyword:r.ctaKeyword??'',themeTags:r.themeTags.join(', '),theme:r.theme??'',beats:r.beats.join('\n'),why:r.why??'',onScreen:r.onScreen??''});

/** The PATCH body. An untouched hook is left out so a spoken hook keeps its transcript provenance. */
export function reviewBody(d:Draft,r:Review){
 const text=(v:string)=>v.trim()||null;
 return {expected_version:r.version,...(d.hook!==(r.hook??'')?{hook:text(d.hook)}:{}),format_class:d.format,cta_type:d.ctaType,cta_keyword:text(d.ctaKeyword),theme_tags:d.themeTags.split(',').map(t=>t.trim()).filter(Boolean),theme:text(d.theme),beats:d.beats.split('\n').map(b=>b.trim()).filter(Boolean),why:text(d.why),on_screen:text(d.onScreen)};
}

export async function saveReview(id:string,body:unknown,send:typeof fetch=fetch):Promise<Post>{
 let r:Response;
 try{r=await send('/api/posts/'+encodeURIComponent(id),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});}
 catch{throw new Error('The server could not be reached. Nothing was saved.');}
 const d=await r.json().catch(()=>({})) as {post?:Post;error?:string};
 if(!r.ok||!d.post)throw new Error(d.error||`The review was not saved (HTTP ${r.status}).`);
 return d.post;
}

export function ReviewForm({post,onSaved}:{post:ContentPost;onSaved:(saved:Post)=>void}){
 const review=post.review!;
 const [draft,setDraft]=useState<Draft>(()=>draftOf(review)),[busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null),[saved,setSaved]=useState(false);
 const set=(key:keyof Draft)=>(e:{target:{value:string}})=>{setDraft(d=>({...d,[key]:e.target.value}));setSaved(false);};
 async function submit(){setBusy(true);setError(null);setSaved(false);try{const next=await saveReview(post.id,reviewBody(draft,review));onSaved(next);setSaved(true);}catch(e){setError(e instanceof Error?e.message:'The review was not saved.');}finally{setBusy(false);}}
 const id=(k:string)=>'review-'+k;
 return <form className="cw-review" onSubmit={e=>{e.preventDefault();if(!busy)void submit();}}>
  <div className="cw-review-head"><h4>MANUAL REVIEW</h4><span className="cw-chip">{post.reviewed?'Reviewed by you':'Not reviewed yet'}</span></div>
  <p className="cw-muted">What you write here is a hypothesis, not proof. Saving marks the post reviewed, puts it on the Ideas candidates list when it is a competitor post with a reason, and later imports never overwrite these fields.</p>
  <label htmlFor={id('hook')}>Hook</label><textarea id={id('hook')} rows={3} maxLength={1500} value={draft.hook} onChange={set('hook')} placeholder="Verbatim spoken or on-screen hook"/>
  <div className="cw-review-pair">
   <div><label htmlFor={id('format')}>Format</label><select id={id('format')} className="cw-button" value={draft.format} onChange={set('format')}>{formats.map(f=><option key={f} value={f}>{f}</option>)}</select></div>
   <div><label htmlFor={id('cta')}>Call to action</label><select id={id('cta')} className="cw-button" value={draft.ctaType} onChange={set('ctaType')}>{ctaTypes.map(c=><option key={c} value={c}>{ctaLabels[c]??c}</option>)}</select></div>
  </div>
  <label htmlFor={id('keyword')}>CTA keyword</label><input id={id('keyword')} maxLength={100} value={draft.ctaKeyword} onChange={set('ctaKeyword')} placeholder="Leave blank for none"/>
  <label htmlFor={id('tags')}>Theme tags</label><input id={id('tags')} value={draft.themeTags} onChange={set('themeTags')} placeholder="comma, separated, tags"/>
  <label htmlFor={id('theme')}>Theme</label><input id={id('theme')} maxLength={150} value={draft.theme} onChange={set('theme')}/>
  <label htmlFor={id('beats')}>Beats · one per line</label><textarea id={id('beats')} rows={4} value={draft.beats} onChange={set('beats')}/>
  <label htmlFor={id('why')}>Why it may have worked</label><textarea id={id('why')} rows={3} maxLength={2000} value={draft.why} onChange={set('why')}/>
  <label htmlFor={id('screen')}>On-screen elements</label><textarea id={id('screen')} rows={2} maxLength={2000} value={draft.onScreen} onChange={set('onScreen')}/>
  <div className="cw-review-actions"><button type="submit" className="cw-button cw-primary" disabled={busy}>{busy?'Saving…':'Save review'}</button><small className="cw-muted">Version {review.version}</small></div>
  {saved&&<p className="cw-review-ok" role="status">Saved. Imports will not overwrite these fields.</p>}
  {error&&<p className="cw-review-error" role="alert">{error}</p>}
 </form>;
}
