import type {RemakeResearch,RemakeRun,RunRow,Verdict} from '../remake.ts';
import type {ContentPost,QueueEntry,QueueStatus} from './model';
import {duration,multiple,num} from '../format.ts';

/*
 * The Ideas page has one definition of a candidate, the spec's (docs/REMAKE-RESEARCH-SPEC.md): a competitor post at 3x its
 * creator's own usual or better in the run's window, judged keep, twist, skip or needs-script by lib/remake.ts, with at
 * most four keepers. Your own review (the drawer's Edit review) is shown on a candidate as extra evidence; it never
 * makes or removes one. The old "reviewed and has a why" list and the window-blind "eligible" filter are gone.
 */

/** The look-back choices the run accepts (GET /api/remake?days=). */
export const IDEA_WINDOWS=[7,14,30,90] as const;
export const VERDICT_LABEL:Record<Verdict,string>={keep:'KEEP',twist:'TWIST',skip:'SKIP',pending:'NEEDS SCRIPT',over:'OVER THE LIMIT'};
export const DROPOFF_LABEL={hook_0_3s:'0 to 3 s hook risk',mid_slump:'mid slump',soft_cta:'soft CTA'} as const;

export type Candidate={row:RunRow;post:ContentPost|null;
 /** Your saved review of this post, when there is one: evidence beside the rules, not a second verdict. */
 review:{why:string;beats:string[]}|null};
/** The run's keepers first, then every other candidate (needs a script, then skips) with its verdict and reason. */
export function ideaCandidates(run:RemakeRun,posts:ContentPost[]):{keepers:Candidate[];others:Candidate[]}{
 const byId=new Map(posts.map(p=>[p.id,p]));
 const one=(row:RunRow):Candidate=>{const post=byId.get(row.id)??null;return {row,post,review:post?.reviewed&&post.why?{why:post.why,beats:post.beats.map(b=>b.text)}:null};};
 return {keepers:run.keepers.map(one),others:[...run.pending,...run.skipped].map(one)};
}

/** The film list in its working order, Removed last; `status` narrows it to one stage. */
export const FILM_STAGES=['Saved','Filming','Published'] as const;
export function filmList(queue:QueueEntry[],status:QueueStatus|'All'='All'):QueueEntry[]{
 const order:Record<QueueStatus,number>={Filming:0,Saved:1,Published:2,Removed:3};
 return queue.filter(q=>status==='All'||q.status===status).sort((a,b)=>order[a.status]-order[b.status]);
}

const x=(v:number|null)=>multiple(v);
const n=(v:number|null)=>num(v);
const cue=(at:number|null)=>at===null?'':duration(Math.floor(at))+' ';
/**
 * The source line every keep must carry. A post saved without a URL says so in words, so nobody films from it believing a
 * link was there.
 */
export const sourceLine=(url:string|null)=>url?`SOURCE: ${url}`:'SOURCE: no URL recorded for this post. Find the original before filming; every keep needs a cited source.';

/** The skeleton slots alone, as the owner pastes them into a teleprompter: labelled, nothing invented. */
export function skeletonBody(r:RemakeResearch):string[]{
 const s=r.skeleton;if(!s)return [];
 return [`TEXT ON SCREEN: ${s.textOnScreen}`,`VERBAL HOOK: ${s.verbalHook}`,`PROOF: ${s.proof}`,`MECHANISM: ${s.mechanism}`,`CTA: ${s.cta}`,`PINNED COMMENT: ${s.pinned}`,`FORMAT: ${s.format}`,...(s.notes.length?['',...s.notes.map(n=>'- '+n)]:[])];
}
/** One keeper's skeleton with its source, for the per-card "Copy skeleton". */
export function skeletonText(r:RemakeResearch):string{
 if(!r.skeleton)return '';
 return [...skeletonBody(r),'',`${sourceLine(r.url)} · ${r.creator} · ${x(r.baseline.viewsMultiple)} views vs their usual`].join('\n');
}

/** All five parts of one keeper as plain text. Without research it still carries the run's numbers and says what is missing. */
export function keeperText(row:RunRow,i:number,r:RemakeResearch|null,error:string|null=null):string{
 const out=[`${i+1}. ${VERDICT_LABEL[row.verdict]} · ${row.creator} · ${row.platform} · ${row.publishedAt.slice(0,10)}`,sourceLine(row.url??r?.url??null)];
 if(!r){out.push(`BASELINE: ${x(row.multiple)} views and ${x(row.commentsMultiple)} comments vs their usual.`,`WHY: ${row.why}`,...(row.twist?[`THE ONE CHANGE: ${row.twist}`]:[]),`The rest of the research could not be loaded${error?`: ${error}`:''}. Open it in the dashboard before filming.`);return out.join('\n');}
 const b=r.baseline,s=r.script;
 out.push(`BASELINE: ${n(b.views)} views, ${x(b.viewsMultiple)} their usual of ${n(b.medianViews===null?null:Math.round(b.medianViews))} (median of ${b.priorPosts} prior posts). Comments ${x(b.commentsMultiple)} their usual. ${b.saves===null?'Saves not collected, so unknown.':`Saves ${n(b.saves)}.`}`);
 out.push(r.dropoff?`LIKELY DROP-OFF (estimated from the script, not measured): ${DROPOFF_LABEL[r.dropoff.label]} at ${cue(r.dropoff.at)||'an untimed line '}"${r.dropoff.line}". ${r.dropoff.why}`:r.evidence.transcript?'LIKELY DROP-OFF (estimated from the script, not measured): no rule tripped. That does not mean nobody leaves.':'LIKELY DROP-OFF: no spoken script on record, so none can be estimated.');
 out.push('SCRIPT MAP (verbatim):',...(['hook','proof','mechanism','cta'] as const).map(k=>`  ${k.toUpperCase()}: ${s[k]?`${cue(s[k]!.at)}"${s[k]!.text}"`:'(none)'}`));
 out.push(`VERDICT: ${VERDICT_LABEL[r.verdict.verdict]}. ${r.verdict.why}`,...(r.verdict.twist?[`THE ONE CHANGE: ${r.verdict.twist}`]:[]));
 const body=skeletonBody(r);
 out.push(...(body.length?['TELEPROMPTER SKELETON:',...body]:['TELEPROMPTER SKELETON: none (only keep and twist get one).']));
 return out.join('\n');
}

/** Every keeper of the run, ready for an AI or a teleprompter. Research is looked up by post id; a missing one is said. */
export function keepersText(run:Pick<RemakeRun,'days'|'candidates'|'keepers'|'generatedAt'>,research:Map<string,{research:RemakeResearch|null;error:string|null}>):string{
 const head=[`WHAT TO FILM · ${run.keepers.length} keeper${run.keepers.length===1?'':'s'} from ${run.candidates} candidate${run.candidates===1?'':'s'} · last ${run.days} days · ${run.generatedAt.slice(0,10)}`,
  "Multiples are views against the creator's own usual (median of their 12 prior posts). Drop-off lines are estimated from the spoken script; no platform shares another creator's retention."];
 if(!run.keepers.length)return [...head,'','No keepers in this window.'].join('\n');
 return [...head,...run.keepers.flatMap((row,i)=>{const r=research.get(row.id);return ['','---',keeperText(row,i,r?.research??null,r?.error??null)];})].join('\n');
}
