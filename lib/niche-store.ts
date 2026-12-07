/**
 * The niche feedback loop, stored part: your verdicts (`niche_verdicts`) and your cut (one `daily_jobs` row).
 *
 * Only your action on POST /api/decode calls the writers here. Nothing in the sync, an import, a sweep or a label run
 * touches this table (tests/niche-feedback.test.mjs greps for it), which is how "your verdict is never overwritten" holds.
 * Every read is failure-tolerant: a database that has not had migration 0018 yet reads as "no verdicts", so the pages and the
 * hourly job keep working before the migration is applied.
 */
import {bookOf,clampCut,creatorVerdictId,excerpt,NICHE_CUT_DEFAULT,pickExamples,videoVerdictId,type Book,type NicheExamples,type NicheScope,type NicheVerdict,type VerdictRow} from './niche-feedback.ts';

export const CUT_ID='niche:settings';
/** A single-user list; the cap only bounds a runaway, it is never reached by hand. */
const MAX_ROWS=2000;

export type NicheState={rows:VerdictRow[];book:Book;cut:number;examples:NicheExamples};
export const stateOf=(rows:VerdictRow[],cut:number):NicheState=>({rows,book:bookOf(rows),cut,examples:pickExamples(rows)});

const parse=(s:string|null|undefined)=>{try{return s?JSON.parse(s):null;}catch{return null;}};

export async function readVerdicts(db:D1Database):Promise<VerdictRow[]>{
 try{
  const {results}=await db.prepare('SELECT id,scope,platform,handle,video_id,verdict,jev_prob,caption,created_at,updated_at FROM niche_verdicts ORDER BY updated_at DESC LIMIT ?').bind(MAX_ROWS).all<VerdictRow>();
  return results.filter(r=>(r.scope==='creator'||r.scope==='video')&&(r.verdict==='in'||r.verdict==='out'));
 }catch{return [];}
}
export async function readCut(db:D1Database):Promise<number>{
 try{const row=await db.prepare('SELECT detail FROM daily_jobs WHERE id=?').bind(CUT_ID).first<{detail:string|null}>();return clampCut(parse(row?.detail)?.cut??NICHE_CUT_DEFAULT);}
 catch{return NICHE_CUT_DEFAULT;}
}
export async function writeCut(db:D1Database,cut:number,now=new Date()):Promise<number>{
 const c=clampCut(cut);
 await db.prepare("INSERT INTO daily_jobs (id,status,started_at,finished_at,detail) VALUES (?,'succeeded',?,?,?) ON CONFLICT(id) DO UPDATE SET finished_at=excluded.finished_at,detail=excluded.detail")
  .bind(CUT_ID,now.toISOString(),now.toISOString(),JSON.stringify({cut:c})).run();
 return c;
}
/** Everything the pages and the labellers need, in two small reads. */
export async function readNiche(db:D1Database):Promise<NicheState>{
 const [rows,cut]=await Promise.all([readVerdicts(db),readCut(db)]);
 return stateOf(rows,cut);
}

export type MarkInput={scope:NicheScope;platform?:string|null;handle?:string|null;video_id?:string|null;verdict:NicheVerdict;jev_prob?:number|null;caption?:string|null};
/**
 * Save or change one verdict. The id says what it is for, so a second click on the same creator or video changes the answer
 * rather than adding a row. `jev_prob` keeps its first stored value when a later call carries none, so flipping a verdict
 * never erases what Jev said before the owner decided. Returns the stored id.
 */
export async function setVerdict(db:D1Database,m:MarkInput,now=new Date()):Promise<string>{
 const video=m.scope==='video';
 const id=video?videoVerdictId(m.video_id!):creatorVerdictId(m.platform!,m.handle!);
 const at=now.toISOString(),prob=typeof m.jev_prob==='number'&&Number.isFinite(m.jev_prob)?Math.min(1,Math.max(0,m.jev_prob)):null;
 await db.prepare("INSERT INTO niche_verdicts (id,scope,platform,handle,video_id,verdict,jev_prob,caption,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?) "+
  "ON CONFLICT(id) DO UPDATE SET verdict=excluded.verdict,jev_prob=COALESCE(niche_verdicts.jev_prob,excluded.jev_prob),caption=COALESCE(excluded.caption,niche_verdicts.caption),updated_at=excluded.updated_at")
  .bind(id,m.scope,m.platform??null,m.handle?m.handle.replace(/^@/,'').trim().toLowerCase():null,video?m.video_id!:null,m.verdict,prob,m.caption?excerpt(m.caption,200):null,at,at).run();
 return id;
}
/** Undo: remove the verdict and the item goes back to what Jev says. */
export async function clearVerdict(db:D1Database,id:string):Promise<boolean>{
 const r=await db.prepare('DELETE FROM niche_verdicts WHERE id=?').bind(id).run();
 return !!r.meta.changes;
}
