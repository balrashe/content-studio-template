/**
 * Wide discovery: how a sweep picks its search terms from two groups without costing more.
 *
 * Design note: Decode, the format radar and Hot now must look past the AI niche and the watchlist. Every
 * paid search reads a fixed list of terms, so the lists were all AI terms. Each of those config blocks now has a second
 * group, "wide" (topic-neutral and adjacent topics that carry strong talking formats), beside the niche group.
 *
 * A sweep takes the SAME number of terms as before (`take`, itself clamped by the caller to the budget),
 * so the price of a sweep and the monthly caps in lib/apify-budget.ts do not move. What changes is which terms they are:
 * the terms come off one endless stream in which a fixed share of the slots are wide. Slot `i` is wide when
 * floor((i+1)*share) > floor(i*share), so with share 0.5 the stream runs niche, wide, niche, wide. The k-th niche slot reads
 * niche[k mod n] and the k-th wide slot wide[k mod m], so successive sweeps (which take successive slots) cover every term of
 * both lists. It is pure arithmetic on the slot number: the same slot always gives the same terms.
 *
 * `WIDE_DISCOVERY_ENABLED` is the one deploy switch (ships "0"). Off, every caller uses its niche terms exactly as it did
 * before this module existed, and asks Jev nothing new. The switch does not itself buy anything: the paid sweeps keep
 * their own switches (DECODE_FINDER_ENABLED, DECODE_TIKTOK_ENABLED, FORMATS_INSTAGRAM_ENABLED).
 */
type Env=Record<string,string|undefined>;

export const wideSwitchedOn=(env:Env)=>env.WIDE_DISCOVERY_ENABLED==='1';

export type Group='niche'|'wide';
export type Term={term:string;group:Group};
export type Rotation={terms:Term[];start:number;next:number};

/** A float-safe `floor(x)`: 0.5*3 style products land exactly on an integer and must not fall under it. */
const fl=(x:number)=>Math.floor(x+1e-9);
/** Whether slot `i` of the stream is a wide slot, for a wide share between 0 and 1. */
export const isWideSlot=(i:number,share:number)=>fl((i+1)*share)>fl(i*share);

/**
 * The next `take` terms of the stream starting at slot `start`. An empty group gives its slots to the other, so a config with
 * no wide terms is a niche-only config. A term that would appear twice in one sweep is searched once, so a short list never
 * makes a sweep cost more than `take` terms (it can only make it cost less).
 */
export function rotate(niche:string[],wide:string[],take:number,share:number,start:number):Rotation{
 const s=!wide.length?0:!niche.length?1:Math.min(1,Math.max(0,Number.isFinite(share)?share:0));
 const n=Math.max(0,Math.min(Math.floor(take),niche.length+wide.length)),begin=Math.max(0,Math.floor(start));
 const out:Term[]=[],seen=new Set<string>();
 for(let i=begin;i<begin+n;i++){
  const w=isWideSlot(i,s),k=w?fl(i*s):i-fl(i*s),list=w?wide:niche;
  const term=list[k%list.length];
  if(!seen.has(term)){seen.add(term);out.push({term,group:w?'wide':'niche'});}
 }
 return {terms:out,start:begin,next:begin+n};
}

/**
 * Which terms a sweep uses. With the switch off: the first `take` niche terms, as before wide discovery existed (no cursor is
 * read and none is written). With it on: the stream from the stored cursor, or from the sweep number derived from the date
 * when no cursor is stored yet, so a missing row still gives a deterministic answer.
 */
export function chooseTerms(o:{on:boolean;niche:string[];wide:string[];take:number;share:number;cursor:number|null;fallbackSlot:number}):Rotation{
 if(!o.on)return rotate(o.niche,[],o.take,0,0);
 return rotate(o.niche,o.wide,o.take,o.share,o.cursor??o.fallbackSlot);
}

/* ---------------------------------------------------------------- the cursor and the record of what each sweep used */

/** One `daily_jobs` row per rotation, kept apart from the claim and health rows. Never pruned (lib/automation.ts prunes by prefix). */
export const rotationId=(name:string)=>'wide-rotation:'+name;
export const HISTORY_KEPT=12;
export type RotationRecord={next:number;history:{at:string;terms:Term[]}[]};

export async function readRotation(db:D1Database,name:string):Promise<RotationRecord|null>{
 try{
  const row=await db.prepare('SELECT detail FROM daily_jobs WHERE id=?').bind(rotationId(name)).first<{detail:string|null}>();
  const r=row?.detail?JSON.parse(row.detail) as Partial<RotationRecord>:null;
  return r&&typeof r.next==='number'&&Number.isFinite(r.next)&&r.next>=0?{next:Math.floor(r.next),history:Array.isArray(r.history)?r.history.slice(0,HISTORY_KEPT):[]}:null;
 }catch{return null;}
}
/**
 * Record that a sweep took `rot`'s slots and which terms it used (newest first, the last HISTORY_KEPT). Called only once money is
 * committed to the sweep, so a refused or skipped sweep leaves the cursor where it was and its terms come up next time.
 * Never throws: a failed write is logged, and the next sweep then repeats these terms, which costs nothing extra.
 */
export async function writeRotation(db:D1Database,name:string,rot:Rotation,at:string,previous:RotationRecord|null):Promise<void>{
 try{
  const rec:RotationRecord={next:rot.next,history:[{at,terms:rot.terms},...(previous?.history??[])].slice(0,HISTORY_KEPT)};
  await db.prepare("INSERT INTO daily_jobs (id,status,started_at,finished_at,detail) VALUES (?,'succeeded',?,?,?) ON CONFLICT(id) DO UPDATE SET started_at=excluded.started_at,finished_at=excluded.finished_at,detail=excluded.detail")
   .bind(rotationId(name),at,at,JSON.stringify(rec)).run();
 }catch(e){console.error('[wide-rotation] cursor not saved: '+(e instanceof Error?e.message:'failed'));}
}

/** A list of search terms from a config value: strings only, trimmed, lowercased, de-duplicated, each passing `ok`, at most `max`. */
export function termList(raw:unknown,ok:(t:string)=>boolean,max:number,clean:(t:string)=>string=t=>t.trim().toLowerCase()):string[]{
 return [...new Set((Array.isArray(raw)?raw:[]).filter((t):t is string=>typeof t==='string').map(clean).filter(t=>t&&ok(t)))].slice(0,max);
}
