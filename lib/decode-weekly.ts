import type {Post} from './model.ts';
import {decode,isoWeek,snapshotOf,MIN_LABEL_COVERAGE,SNAPSHOT_WINDOWS,type DecodeInput,type WeeklySnapshot} from './content-workspace/decode.ts';
import {LABEL_VERSION,inputHash,isCurrent} from './jev.ts';
import {inWindow} from './content-workspace/metrics.ts';
import {readLabelRows,type LabelRow} from './label-rows.ts';
import {claimJob} from './daily-jobs.ts';

export {MIN_LABEL_COVERAGE};

/** The original snapshot window. Its rows keep the bare `decode:week:<week>` id; other windows add `:<days>d`. */
export const WEEKLY_WINDOW_DAYS=30;
export const snapshotId=(week:string,days:number)=>'decode:week:'+week+(days===WEEKLY_WINDOW_DAYS?'':`:${days}d`);

/**
 * Only a label asked under the current version about the post's current text counts; a stale one reads as unlabelled.
 * A row from lib/label-rows.ts carries the answer already (`current`), so the cron does not hash a post twice in one tick.
 */
export const currentLabel=<J extends {v:number;hash:string}>(p:Parameters<typeof inputHash>[0]&{jev?:J|null;current?:boolean}):J|null=>
 !p.jev?null:p.current!==undefined?(p.current?p.jev:null):isCurrent(p.jev,LABEL_VERSION,inputHash(p))?p.jev:null;

/** What the snapshot reads of a post: a parsed post, or the projected row the cron already holds. */
type DecodeSource=Pick<Post,'creator'|'own'|'sponsored'|'views'|'views_vs_floor'|'example'|'published_at'>&Parameters<typeof inputHash>[0]&{jev?:LabelRow['jev'];current?:boolean};

export const inputOf=(p:DecodeSource):DecodeInput=>{const j=currentLabel(p);return {creator:p.creator,own:p.own,sponsored:p.sponsored,views:p.views,multiple:p.views_vs_floor,creative:j?.creative??null,creativeConfidence:j?.creative_confidence??null,nicheFit:j?.niche_fit??null};};

/**
 * Save this ISO week's format ranking once. Keyed by week in `daily_jobs` with INSERT OR IGNORE,
 * so the hourly cron can call it every tick and only the first call of the week writes; the
 * ranking is what the page showed at that moment, which is what "since last week" compares to.
 */
/*
 * A snapshot is only worth keeping once Jev has read nearly every competitor video in the window
 * (MIN_LABEL_COVERAGE). Saved earlier, most videos would sit in "doesn't fit a format" and next
 * week's comparison would show every format jumping. Until then each hourly tick simply tries again.
 */

export async function saveWeeklyDecode(db:D1Database,now=new Date(),days=WEEKLY_WINDOW_DAYS,stored?:DecodeSource[]):Promise<{saved:boolean;week:string;days:number;reason?:string}>{
 const week=isoWeek(now);
 const all=stored??await readLabelRows(db);
 // The page's own window test (studio time calendar days), not a rolling number of hours, so both count the same videos.
 const posts=all.filter(p=>!p.example&&inWindow({publishedAt:p.published_at} as Parameters<typeof inWindow>[0],days,now.toISOString()));
 const result=decode(posts.map(inputOf));
 const coverage=result.videos?result.labelled/result.videos:0;
 if(coverage<MIN_LABEL_COVERAGE)return {saved:false,week,days,reason:`Jev has labelled ${Math.round(coverage*100)}% of competitor videos in the last ${days} days; the ${days}-day snapshot waits for ${Math.round(MIN_LABEL_COVERAGE*100)}%.`};
 const snapshot=snapshotOf(result,now,days,LABEL_VERSION);
 const saved=await claimJob(db,{id:snapshotId(week,days),status:'succeeded',startedAt:now.toISOString(),finishedAt:now.toISOString(),detail:JSON.stringify(snapshot)});
 return {saved,week,days};
}

/**
 * One snapshot per window in SNAPSHOT_WINDOWS, each with its own coverage gate, so the 7-day page
 * (the default) has a like-for-like "since last week" instead of always pointing at the 30-day one.
 *
 * The cron calls this every hour from 10:00, and from the first save on every call of the week
 * has nothing to do. So which windows are still missing is asked first, by id, and the posts are
 * only read (once, shared, or handed in by the cron) when one is.
 */
export async function saveWeeklyDecodes(db:D1Database,now=new Date(),options:{rows?:()=>Promise<DecodeSource[]>}={}){
 const week=isoWeek(now);
 const ids=SNAPSHOT_WINDOWS.map(days=>snapshotId(week,days));
 const {results:have}=await db.prepare('SELECT id FROM daily_jobs WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ids)).all<{id:string}>();
 const saved=new Set(have.map(r=>r.id));
 const due=SNAPSHOT_WINDOWS.filter(days=>!saved.has(snapshotId(week,days)));
 if(!due.length)return {saved:false,week,results:[],reason:undefined};
 const stored=await (options.rows??(()=>readLabelRows(db)))();
 const results=[];
 for(const days of due)results.push(await saveWeeklyDecode(db,now,days,stored));
 return {saved:results.some(r=>r.saved),week,results,reason:results.filter(r=>r.reason).map(r=>r.reason).join(' ')||undefined};
}

export async function weeklyDecodes(db:D1Database,limit=24):Promise<WeeklySnapshot[]>{
 const {results}=await db.prepare("SELECT detail FROM daily_jobs WHERE id LIKE 'decode:week:%' ORDER BY id DESC LIMIT ?").bind(limit).all<{detail:string}>();
 return results.flatMap(r=>{try{return [JSON.parse(r.detail) as WeeklySnapshot];}catch{return [];}});
}
