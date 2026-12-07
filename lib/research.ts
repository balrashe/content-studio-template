import type {Post} from './model';
import {themeFit} from './theme-fit.ts';
import {sponsorSignal} from './sponsored.ts';

export type BrainDocument={id:string;title:string;content:string;origin:string;reference_at:string};
const stop=new Set('this that with from your have what just about into they their them will would could should there these those then than here some more make video videos content using tool tools like only when where been much'.split(' '));
const terms=(text:string)=>new Set((text.toLowerCase().match(/[a-z][a-z0-9-]{3,}/g)??[]).filter(t=>!stop.has(t)));
const postText=(p:Post)=>[p.theme,...(p.theme_tags??[]),p.hook,p.transcript].filter(Boolean).join(' ');
export function researchBrief(post:Post,posts:Post[],documents:BrainDocument[]){
 const query=terms(postText(post));
 const score=(text:string)=>{const words=terms(text);return [...query].reduce((n,t)=>n+(words.has(t)?1:0),0);};
 const matched=documents.map(d=>({d,score:score(d.title+' '+d.content)})).filter(x=>x.score>0&&!x.d.origin.startsWith('02_VOICE/')).sort((a,b)=>b.score-a.score).slice(0,4);
 const own=posts.filter(p=>p.own&&!p.example&&p.views!==null).map(p=>({p,score:score(postText(p))})).filter(x=>x.score>0);
 const summarize=(p:Post)=>({id:p.id,hook:p.hook,url:p.url,platform:p.platform,views:p.views,ratio:p.views_vs_floor,observed_at:p.observed_at});
 return {
  fit:themeFit(post),sponsorship:sponsorSignal(post.raw),
  evidence:{views:post.views,ratio:post.views_vs_floor,baseline_n:post.baseline_n,observed_at:post.observed_at,transcript:!!post.transcript},
  references:matched.map(({d,score})=>({id:d.id,title:d.title,origin:d.origin,reference_at:d.reference_at,score,excerpt:d.content.slice(0,900)})),
  voice:documents.filter(d=>d.origin.startsWith('02_VOICE/')).map(d=>({title:d.title,reference_at:d.reference_at})),
  stronger:own.filter(x=>x.p.views_vs_floor!==null).sort((a,b)=>(b.p.views_vs_floor??0)-(a.p.views_vs_floor??0)).slice(0,3).map(x=>summarize(x.p)),
  weaker:own.filter(x=>x.p.views_vs_floor!==null&&x.p.views_vs_floor<1).sort((a,b)=>(a.p.views_vs_floor??0)-(b.p.views_vs_floor??0)).slice(0,3).map(x=>summarize(x.p)),
  generation:{enabled:false,reason:'AI provider not connected. These are recorded evidence and keyword-matched references, not AI-written proposals. Review the full source before adapting it.'},
  caveat:'Performance is observed, not a causal explanation of virality. Vault documents are historical references, not current analytics. Shared words do not establish a voice match.'
 };
}
export type ResearchBrief=ReturnType<typeof researchBrief>;
