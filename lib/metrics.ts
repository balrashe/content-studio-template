/**
 * The one median and the one "creator's usual" baseline, shared by the Worker and the browser.
 *
 * Before this module the baseline was written four times (model.ts compute(), posts-read.ts priorsOf(), remake.ts prior(),
 * content-workspace priorBaseline()) and the median four times, each with its own null and negative handling, so one post
 * could show two multiples on two tabs. Every caller now asks this file, and it imports nothing so the browser bundle and
 * plain Node tests can load it.
 *
 * Two baselines exist on purpose, and both are built here or on top of this:
 *  - the prior median (priorBaselines): the median views of the account's 12 newest earlier measured, unpaid posts. A
 *    competitor post is judged against it everywhere. In the browser your own posts get it too, as their trend
 *    ("vs your baseline", median of your own prior 12 posts on that platform).
 *  - the verdict baseline (model.ts compute()): for competitors the prior median above; for your posts the supplied
 *    platform floor (docs/REMAKE-RESEARCH-SPEC.md), which drives is_outlier, views_vs_floor and the Research tab.
 */

/** How many earlier posts a prior median needs. Fewer is "no baseline yet", never a smaller median. */
export const BASELINE_POSTS=12;

/**
 * Median of the known values. Null, undefined and non-finite entries are unknown and dropped; zero is a real count and kept;
 * a negative is kept as given (deciding what is valid is the caller's job, see measured()). Null when nothing is left.
 */
export function median(values:readonly (number|null|undefined)[]):number|null{
 const s=values.filter((v):v is number=>typeof v==='number'&&Number.isFinite(v)).sort((a,b)=>a-b);
 if(!s.length)return null;const m=s.length>>1;return s.length%2?s[m]:(s[m-1]+s[m])/2;
}
/** A view count that can enter a baseline: a real, non-negative number. Null is unknown, not zero. */
export const measured=(views:number|null|undefined):views is number=>typeof views==='number'&&Number.isFinite(views)&&views>=0;
/** value over base, or null when either is unknown or the base is not positive, so nothing ever divides by zero. */
export function ratio(value:number|null|undefined,base:number|null|undefined):number|null{
 return measured(value)&&typeof base==='number'&&Number.isFinite(base)&&base>0?value/base:null;
}

/** What the baseline reads from a row. `account` null keeps a row out of every group (example rows, unknown accounts). */
export type BaselineInput={id:string;account:string|null;ts:number;views:number|null|undefined;sponsored:boolean};
/** A row's prior median (null below BASELINE_POSTS) and the rows it was built from, as indices into the input, newest first. */
export type PriorBaseline={median:number|null;priors:number[]};

/**
 * Every row's prior median in one pass.
 *
 * Each account is sorted once, newest first. JavaScript's sort is stable, so posts published at the same instant keep input
 * order, and that is the order the 12 are taken in, exactly as the four copies this replaces took them. A row's priors start
 * at the first post strictly older than it (a tie is not "earlier"), skip unmeasured and paid posts, and stop at 12.
 * A row with an unparseable time has no baseline and is no one's prior.
 */
export function priorBaselines<T>(rows:readonly T[],read:(row:T)=>BaselineInput):PriorBaseline[]{
 const inputs=rows.map(read);
 const out:PriorBaseline[]=inputs.map(()=>({median:null,priors:[]}));
 const groups=new Map<string,number[]>();
 inputs.forEach((r,i)=>{if(r.account===null||!Number.isFinite(r.ts))return;const g=groups.get(r.account);if(g)g.push(i);else groups.set(r.account,[i]);});
 for(const g of groups.values()){
  g.sort((a,b)=>inputs[b].ts-inputs[a].ts);
  // usable[u] is the position in g of the u-th post that may be a prior; firstUsable[k] is the first u at or after position k.
  const usable:number[]=[],firstUsable=new Int32Array(g.length+1);
  g.forEach((i,k)=>{if(measured(inputs[i].views)&&!inputs[i].sponsored)usable.push(k);});
  for(let k=g.length,u=usable.length;k>=0;k--){while(u>0&&usable[u-1]>=k)u--;firstUsable[k]=u;}
  let boundary=0;
  for(let k=0;k<g.length;k++){
   const row=inputs[g[k]];
   while(boundary<g.length&&inputs[g[boundary]].ts>=row.ts)boundary++;
   const priors:number[]=[];
   for(let u=firstUsable[boundary];u<usable.length&&priors.length<BASELINE_POSTS;u++){const i=g[usable[u]];if(inputs[i].id!==row.id)priors.push(i);}
   out[g[k]]={median:priors.length===BASELINE_POSTS?median(priors.map(i=>inputs[i].views)):null,priors};
  }
 }
 return out;
}
