/**
 * The two ways a job takes its place in `daily_jobs`, written once.
 *
 * A claim is a row inserted only if its id is new: the first caller wins and every later one in the same window (a day,
 * an ISO week) learns it lost without a second statement. The paid paths depend on that to buy at most once a day, so it
 * lived in four files as the same INSERT OR IGNORE. A counter is a claim that can be taken in parts up to a ceiling, for
 * the on-demand transcript ledger. Neither ever gives anything back: a request that timed out may still have charged
 * Apify credit, and a refund would be a licence to retry a failing run all day.
 *
 * This module imports nothing, so the scripts and tests that load lib files directly under node can follow it.
 */

/** Insert the row unless its id exists. True when this caller won the claim. */
export async function claimJob(db:D1Database,row:{id:string;status:string;startedAt:string;finishedAt?:string;detail?:string}):Promise<boolean>{
 const cols=['id','status','started_at',...(row.finishedAt!==undefined?['finished_at']:[]),...(row.detail!==undefined?['detail']:[])];
 const values=[row.id,row.status,row.startedAt,...(row.finishedAt!==undefined?[row.finishedAt]:[]),...(row.detail!==undefined?[row.detail]:[])];
 const r=await db.prepare(`INSERT OR IGNORE INTO daily_jobs (${cols.join(',')}) VALUES (${cols.map(()=>'?').join(',')})`).bind(...values).run();
 return !!r.meta.changes;
}

/**
 * Take up to `want` units of the counter `id` without passing `limit`, and report how many were won.
 *
 * The increment is one statement, so two callers racing cannot both read the same count and both spend: the conflicting
 * insert only applies while the stored count leaves room for the whole request, and `changes` reports who won.
 * All-or-nothing per attempt, so a chunk is never half funded; when a race narrows what is left, the caller is told the
 * smaller number and can shrink its chunk to match rather than fail.
 */
export async function claimCounter(db:D1Database,id:string,limit:number,want:number,now=new Date()):Promise<number>{
 if(!Number.isFinite(limit)||limit<1||!Number.isFinite(want)||want<1)return 0;
 const ceiling=Math.floor(limit);
 const claimOf=(units:number)=>db.prepare(
  "INSERT INTO daily_jobs (id,status,started_at,detail) VALUES (?,'running',?,json_object('spent',?)) "+
  "ON CONFLICT(id) DO UPDATE SET status='running',finished_at=NULL,detail=json_set(daily_jobs.detail,'$.spent',json_extract(daily_jobs.detail,'$.spent')+?) "+
  "WHERE json_extract(daily_jobs.detail,'$.spent')+?<=?"
 ).bind(id,now.toISOString(),units,units,units,ceiling).run();
 // Try the whole request first, blind. The WHERE clause is the real guard, so a claim that does
 // not fit simply changes nothing, and the common case costs one D1 round trip instead of two. A
 // Worker on the free plan gets 50 subrequests per invocation and every D1 call counts as one.
 const whole=Math.min(Math.floor(want),ceiling);
 if((await claimOf(whole)).meta.changes)return whole;
 // It did not fit. Read what is left and take that much, which is what makes a narrowed claim
 // possible; the retry loop covers the race where another caller took the remainder first.
 for(let attempt=0;attempt<3;attempt++){
  const row=await db.prepare('SELECT detail FROM daily_jobs WHERE id=?').bind(id).first<{detail:string|null}>();
  const spent=row?Number(JSON.parse(row.detail||'{}').spent)||0:0;
  const units=Math.min(Math.floor(want),ceiling-spent);
  if(units<1)return 0;
  if((await claimOf(units)).meta.changes)return units;
 }
 return 0;
}
