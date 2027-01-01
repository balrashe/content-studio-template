import {syncApify} from './sync';
import {storedSponsorship,transcribeOutliers,type SponsorCheck} from './transcripts';
import {beatsFromSegments} from './beats';
import {sponsorSignal} from './sponsored';
import {dayKey} from './performance';
import {buildWatchlist} from './outside-posts';
import {accounts,retiredCreators} from './model';
import {sourceConfigs} from './source-config';
import {listCompetitors} from './competitors';
import {isPaidFrozen,freezeUntilOf} from './apify-budget';
import {labelAndRecord} from './jev-labels';
import {labelRowsOnce} from './label-rows';
import {saveWeeklyDecodes} from './decode-weekly';
import {decodeOutsideTick,outsideReserve} from './decode-outside';
import {wideSwitchedOn} from './wide-rotation';
import {syncOneUp} from './oneup';
import {syncUgc} from './ugc';
import {refreshAndRecord} from './hot-now';
import {youtubeAndRecord} from './youtube-search';
import {remakeAndRecord} from './jev-remake';
import {cronMayBuy,formatsTick} from './new-formats';
import {readKnownPosts} from './decode-outside';
import {zoneDay,zoneHour,zoneWeekday} from './window';
import {putTaskInput,taskInput} from './apify';
import {claimJob} from './daily-jobs';
import {recheckSponsorship} from './ingest';

type Env=Record<string,string|undefined>;
/** Raw source record first: rows collected before ingest stored a verdict have nothing else. */
const sponsored:SponsorCheck=post=>sponsorSignal(post.raw).reason??storedSponsorship(post);
/**
 * Which saved tasks the daily window rewrite owns, and which window each one gets.
 *
 * Own tasks read the last few days so a new post is re-measured while its views still move.
 * Competitor tasks read one day: the owner only needs to know a post exists and how it opened.
 * The weekly pass (Sunday by default) widens every task to a week, so each post gets a second,
 * older read for a near-final view count, and it is the only run of the `_WEEKLY` tasks, which
 * hold the competitors the owner rarely learns from. The Apify schedules stay daily; this rewrite
 * is what makes a Monday run cheap and a Sunday run wide.
 */
export type Cadence='own'|'competitor'|'weekly';
export const WINDOW_TASKS:{key:string;cadence:Cadence}[]=[
 {key:'APIFY_TASK_IG_OWN',cadence:'own'},{key:'APIFY_TASK_TT_OWN',cadence:'own'},{key:'APIFY_TASK_YT_OWN',cadence:'own'},
 {key:'APIFY_TASK_IG_COMPETITORS',cadence:'competitor'},{key:'APIFY_TASK_TT_COMPETITORS',cadence:'competitor'},
 {key:'APIFY_TASK_IG_COMPETITORS_WEEKLY',cadence:'weekly'},{key:'APIFY_TASK_TT_COMPETITORS_WEEKLY',cadence:'weekly'}
];
const WEEKDAYS=['sun','mon','tue','wed','thu','fri','sat'];
const whole=(raw:string|undefined,fallback:number,min:number,max:number,name:string)=>{
 const n=Number(raw===undefined||raw===''?fallback:raw);
 if(!Number.isInteger(n)||n<min||n>max)throw new Error(`Invalid ${name}: expected a whole number from ${min} to ${max}`);
 return n;
};

export type ScrapePlan={weekly:boolean;today:string;cutoff:Record<Cadence,string>;cap:Record<Cadence,number|null>};
/**
 * The day's windows and per-profile caps, from env. A bad value throws rather than falling back, so
 * the tasks keep yesterday's input and the failure lands in daily_jobs instead of silently widening.
 * Cutoffs are whole studio time dates: a 1-day window starting yesterday covers 24 to 32 hours, so a post
 * published just after one run is never missed by the next.
 */
export function scrapePlan(env:Env,now=new Date()):ScrapePlan{
 const competitorDays=whole(env.APIFY_WINDOW_COMPETITOR_DAYS,1,1,90,'APIFY_WINDOW_COMPETITOR_DAYS');
 const ownDays=whole(env.APIFY_WINDOW_OWN_DAYS,3,1,90,'APIFY_WINDOW_OWN_DAYS');
 const weeklyDays=whole(env.APIFY_WINDOW_WEEKLY_DAYS,7,1,90,'APIFY_WINDOW_WEEKLY_DAYS');
 const dailyCap=whole(env.APIFY_CAP_DAILY_PER_PROFILE,10,1,200,'APIFY_CAP_DAILY_PER_PROFILE');
 const weeklyCap=whole(env.APIFY_CAP_WEEKLY_PER_PROFILE,25,1,200,'APIFY_CAP_WEEKLY_PER_PROFILE');
 const dayName=(env.APIFY_WINDOW_WEEKLY_DAY||'sun').trim().toLowerCase().slice(0,3);
 const weeklyDay=/^[0-6]$/.test(dayName)?Number(dayName):WEEKDAYS.indexOf(dayName);
 if(weeklyDay<0)throw new Error('Invalid APIFY_WINDOW_WEEKLY_DAY: expected a weekday name or 0-6 (0 is Sunday)');
 // studio time date and weekday: the schedules fire on studio time, so the window must too.
 const today=zoneDay(now),weekday=zoneWeekday(now);
 const weekly=weekday===weeklyDay;
 const back=(days:number)=>new Date(Date.parse(today+'T00:00:00Z')-days*86400000).toISOString().slice(0,10);
 return {weekly,today,
  cutoff:{own:back(weekly?weeklyDays:ownDays),competitor:back(weekly?weeklyDays:competitorDays),weekly:back(weeklyDays)},
  cap:{own:null,competitor:weekly?weeklyCap:dailyCap,weekly:weeklyCap}};
}

/** The date fields the three actors in use read: apidojo Instagram, clockworks TikTok, streamers YouTube. */
const DATE_FIELDS=['until','oldestPostDateUnified','oldestPostDate'] as const;
/**
 * A saved input with its date bound and, for competitor tasks, its per-profile cap applied. TikTok
 * caps each profile itself (`resultsPerPage`); the Instagram actor only has one shared `maxItems`,
 * so that becomes cap x profiles, which still bounds a run if one account suddenly posts twenty times.
 */
export function windowedInput(input:Record<string,unknown>,cutoff:string,cap:number|null):Record<string,unknown>{
 const fields=DATE_FIELDS.filter(f=>input[f]!==undefined);
 if(!fields.length)throw new Error('Task input has no date field ('+DATE_FIELDS.join(', ')+')');
 const next:Record<string,unknown>={...input};
 for(const f of fields)next[f]=cutoff;
 if(cap!==null){
  if(Array.isArray(input.profiles))next.resultsPerPage=cap;
  else if(Array.isArray(input.startUrls)&&input.startUrls.length)next.maxItems=cap*input.startUrls.length;
 }
 return next;
}

/**
 * Rewrite every configured task's date window (and competitor caps) before the 08:20 schedules.
 * Wider pulls go through lib/collect.ts, which overrides the date per run and never touches the
 * saved input. One task failing does not stop the others; the failures are thrown together after.
 */
export async function refreshWindow(env:Env,now=new Date()){
 const token=env.APIFY_TOKEN;
 const tasks=WINDOW_TASKS.map(t=>({...t,id:(env[t.key]??'').trim()})).filter(t=>t.id);
 if(!token||!tasks.length)throw new Error('Apify task ids or Apify token are missing');
 const plan=scrapePlan(env,now);
 const failed:string[]=[];
 for(const task of tasks){
  try{
   // lib/apify.ts's own read and write of a saved task's input, so a dead key reads the same here as everywhere.
   const {input}=await taskInput(task.id,token,AbortSignal.timeout(30000));
   const next=windowedInput(input,plan.cutoff[task.cadence],plan.cap[task.cadence]);
   if(JSON.stringify(next)===JSON.stringify(input))continue;
   await putTaskInput(task.id,token,next,AbortSignal.timeout(30000));
  }catch(e){failed.push(task.key+': '+(e instanceof Error?e.message:'failed'));}
 }
 if(failed.length)throw new Error('Window update failed for '+failed.join('; '));
 return plan;
}

export async function scheduledCollection(db:D1Database,env:Env,now=new Date()){
 const hour=zoneHour(now);
 // Prepare the cutoffs BEFORE the 08:20 paid tasks, regardless of studio time daylight saving.
 if(hour===7){
  const id='window:'+dayKey(now);
  try{await refreshWindow(env,now);await db.prepare("INSERT INTO daily_jobs (id,status,started_at,finished_at) VALUES (?,'succeeded',?,?) ON CONFLICT(id) DO UPDATE SET status='succeeded',finished_at=excluded.finished_at,detail=NULL").bind(id,now.toISOString(),new Date().toISOString()).run();}
  catch(e){await db.prepare("INSERT INTO daily_jobs (id,status,started_at,detail) VALUES (?,'failed',?,?) ON CONFLICT(id) DO UPDATE SET status='failed',detail=excluded.detail").bind(id,now.toISOString(),e instanceof Error?e.message:'Window update failed').run();}
 }
 // Once a day, in a quiet hour well clear of the 07:00 window rewrite and the 08:20 scrapes.
 if(hour===PRUNE_HOUR)await pruneJobs(db,now);
 const result=await syncApify(db,env,{signal:AbortSignal.timeout(90000)}).catch((e:unknown)=>e instanceof Error?e:new Error('Apify sync failed'));
 // OneUp after Apify, so its newer read is what the own posts keep, and before the Apify error is
 // thrown, so a broken Apify token cannot also stop the free source.
 await oneupSlot(db,env,now);
 // A changed paid-partnership rule reaches every stored post once (lib/ingest.ts), before anything below reads the flag.
 // One small read a tick while the version is current. Never throws: an unfinished pass is retried next hour.
 await recheckSponsorship(db,now).then(r=>{if(r)console.log(`[sponsor] checked ${r.checked} posts, changed ${r.changed}`);},(e:unknown)=>console.error('[sponsor] recheck failed: '+(e instanceof Error?e.message:'unknown error')));
 // The posts as the label and decode steps see them, read at most once this tick and only by the
 // first step that needs them. Made after the sync and OneUp, the two steps that rewrite posts, so
 // it is current; the labeller keeps it current for the labels it writes.
 const rows=labelRowsOnce(db);
 // Jev labels run before transcripts so a new post's niche fit is known before a script is bought,
 // and before the Apify error is thrown, so a failed scrape never stops labelling the posts already
 // stored. Costs fractions of a cent, so the Apify freeze does not gate it. It never throws, and
 // records its outcome (or a missing key) in daily_jobs as jev:health for the dashboard.
 // While outside videos, or competitor posts waiting for a deep label, need Jev the post labeller leaves them a share of its cap
 // (outsideReserve), so a post backlog cannot starve them. The tick's Jev calls stay inside the same cap: slots move, none are added.
 const jev=await labelAndRecord(db,env,now,{signal:AbortSignal.timeout(60000),rows,reserve:()=>outsideReserve(db,now,{rows,wide:wideSwitchedOn(env)})});
 // Hot now reads free sources and scores new items with Jev, so it runs every hour whatever Apify
 // did and before its error is thrown. Never throws; its outcome is the hot:health row.
 await refreshAndRecord(db,env,now,{signal:AbortSignal.timeout(60000)});
 // The free YouTube Shorts search gates itself to every few hours and a daily unit cap, so calling
 // it hourly costs nothing between runs. Never throws; its outcome is the youtube:health row.
 await youtubeAndRecord(db,env,now,{signal:AbortSignal.timeout(60000)});
 // Decode's outside videos: Jev labels the YouTube and TikTok results inside what the post labeller
 // left of its per-run cap, then the paid TikTok hashtag search runs when it is due (every other day,
 // one claimed run, reserved against the Apify cycle budget, which also enforces the freeze). Never throws.
 // One budget for the outside pass and the remake questions after it, so wiring the second in added no time to a tick.
 // The outside pass also runs the Decode finder's paid Instagram keyword sweep when it is due (lib/decode-finder.ts: off
 // unless DECODE_FINDER_ENABLED is "1", deployed cron only, every third day), which is up to three actor runs side by
 // side, so the budget is longer while that switch is on. The same pass asks the deep questions about competitor posts
 // on the tick's shared rows, from what is left of the tick's Jev allowance.
 const outsideBudget=AbortSignal.timeout(env.DECODE_FINDER_ENABLED==='1'?170000:120000);
 await decodeOutsideTick(db,env,now,{jev,watchlist:()=>watchlistOf(db),signal:outsideBudget,rows});
 // Jev's remake questions about the competitor outliers (lib/jev-remake.ts), on the tick's shared rows. Off unless
 // JEV_REMAKE_ENABLED is "1"; while off it returns before reading, asking or writing anything. Never throws; jev:remake:health.
 await remakeAndRecord(db,env,now,{rows,signal:outsideBudget});
 // New formats (lib/new-formats.ts): a free YouTube sweep every few days at its studio time hour, inside the unit cap it
 // shares with the Shorts search above, then a few Jev and Claude calls a tick until the per-sweep caps are used.
 // Off-hours with nothing left to label it reads one health row and stops. Never throws.
 // The paid Instagram half (off unless FORMATS_INSTAGRAM_ENABLED is "1") is two actor runs, so it gets a longer budget.
 await formatsTick(db,env,now,{signal:AbortSignal.timeout(env.FORMATS_INSTAGRAM_ENABLED==='1'?170000:90000),watchlist:()=>watchlistOf(db),collected:()=>readKnownPosts(db)});
 if(result instanceof Error)throw result;
 if(result.error)throw new Error(result.error);
 // The freeze in lib/apify-budget.ts is checked here too, not only inside transcribeOutliers and
 // decodeOutsideTick, so a frozen hour makes no reservation attempt at all: the cron does not even call
 // them. A frozen day is noted at most once, so the dashboard can see collection was skipped
 // without a log line on every hourly tick.
 const frozen=isPaidFrozen(env,now);
 if(frozen)await noteFrozenOnce(db,env,now);
 // The decode page's weekly ranking. First tick from 10:00 studio time in a new ISO week writes it, every
 // later tick is a no-op, so this needs no schedule of its own. Free: it reads stored posts only,
 // and only when a window of this week is still unsaved.
 if(hour>=10){try{const week=await saveWeeklyDecodes(db,now,{rows});if(week.saved)console.log('[decode] saved '+week.week+' ('+week.results.filter(r=>r.saved).map(r=>r.days+'d').join(', ')+')');}catch(e){console.error('[decode] weekly snapshot failed: '+(e instanceof Error?e.message:'unknown error'));}}
 // The durable daily claim also covers retries and the manual API. No extra paid scrapes.
 // The same live checks the manual route injects: lib/transcripts.ts refuses to guess at
 // either, so the cron path cannot quietly transcribe an ad or buy a script with no beats.
 // Transcribes every new post in the scrape window (TRANSCRIPT_WINDOW_DAYS, default 7), own posts
 // included, not only competitor outliers. The daily claim inside keeps it to one run a day.
 // Bought only by the deployed Worker, like the Instagram sweeps (cronMayBuy): a local `.dev.vars` that turns the switch on and a
 // hand-made call to the scheduled handler must not spend. Your Transcribe buttons do not read this.
 const wantsTranscripts=hour>=8&&env.TRANSCRIPTS_ENABLED==='1'&&!frozen;
 if(wantsTranscripts&&!cronMayBuy(env))console.log('[transcripts] not bought: this is not the deployed app, and only the deployed cron buys transcripts. The Transcribe buttons still work here.');
 if(wantsTranscripts&&cronMayBuy(env))await transcribeOutliers(db,env,{sponsored,beats:beatsFromSegments,recentDays:transcriptWindow(env),claimedFirst:true});
 return result;
}

/**
 * daily_jobs holds five kinds of row: spend ledgers, claims on paid runs, weekly decode snapshots,
 * single health rows rewritten in place, and per-day or per-slot records of free work. Only the last
 * kind grows without anyone reading it back once the day is over, so only it is pruned:
 *   window:<day>        the 07:00 task-window rewrite outcome (read by nothing after the day)
 *   apify:frozen:<day>  the once-a-day frozen note (read by nothing)
 *   oneup:<day>:<slot>, ugc:<day>:<slot>  OneUp slot records; only the current slot is ever read
 * Never pruned: apify:cycle:* (the budget check reads it), transcripts:*, discovery:* (spend ledgers of the removed viral-discovery run, no longer written), youtube:units:*,
 * decode-outside:tiktok:*, collect:* (ledgers and claims on paid runs), decode:week:* (the weekly
 * snapshots), sync:run:* (what the sync already ingested), and the *:health rows (one row each).
 */
export const PRUNABLE_JOB_PREFIXES=['window:','apify:frozen:','oneup:','ugc:'] as const;
export const JOB_RETENTION_DAYS=30;
export const PRUNE_HOUR=4;
/**
 * Scrape run records (one row per account per sync) are only read as the newest 100, so 90 days is far
 * more history than any page shows. Deliberately longer than the job records: they are the account-level audit trail.
 */
export const SCRAPE_RUN_RETENTION_DAYS=90;
/** Never throws: a failed prune only leaves old rows for tomorrow's. Returns how many rows went, both tables together. */
export async function pruneJobs(db:D1Database,now:Date):Promise<number>{
 let removed=0;
 try{
  const cutoff=new Date(now.getTime()-JOB_RETENTION_DAYS*86400000).toISOString();
  const r=await db.prepare(`DELETE FROM daily_jobs WHERE started_at<? AND (${PRUNABLE_JOB_PREFIXES.map(()=>'id LIKE ?').join(' OR ')})`).bind(cutoff,...PRUNABLE_JOB_PREFIXES.map(p=>p+'%')).run();
  removed+=r.meta.changes??0;
 }catch(e){console.error('[prune] '+(e instanceof Error?e.message:'failed'));}
 // Its own try: a failure above must not keep this table growing, nor this one hide the other's.
 try{
  const cutoff=new Date(now.getTime()-SCRAPE_RUN_RETENTION_DAYS*86400000).toISOString();
  const r=await db.prepare('DELETE FROM scrape_runs WHERE started_at<?').bind(cutoff).run();
  removed+=r.meta.changes??0;
 }catch(e){console.error('[prune] scrape runs: '+(e instanceof Error?e.message:'failed'));}
 return removed;
}

/** Hours between OneUp reads. Every read appends a snapshot per own post, so hourly would bloat D1 for nothing. */
export const ONEUP_EVERY_HOURS=8;
/** Which OneUp slot `now` falls in; one read of own accounts and one of UGC accounts per slot. */
export function oneupSlotId(kind:'oneup'|'ugc',now:Date){const hour=zoneHour(now);return `${kind}:${dayKey(now)}:${Math.floor(hour/ONEUP_EVERY_HOURS)}`;}
/**
 * Free OneUp reads for the own accounts and the UGC accounts, at most once per slot each, recorded
 * in daily_jobs. Never throws: a OneUp outage leaves Apify as the source of the own numbers.
 */
async function oneupSlot(db:D1Database,env:Env,now:Date){
 if(!env.ONEUP_API_KEY)return;
 for(const kind of ['oneup','ugc'] as const){
  const id=oneupSlotId(kind,now);
  try{
   const done=await db.prepare("SELECT status FROM daily_jobs WHERE id=?").bind(id).first<{status:string}>();
   if(done?.status==='succeeded')continue;
   const detail=kind==='oneup'
    ?await syncOneUp(db,env,{now}).then(r=>{if(r.error)throw new Error(r.error);const failed=r.runs.filter(x=>x.status!=='succeeded');if(failed.length===r.runs.length&&r.runs.length)throw new Error(failed.map(x=>x.account_id+': '+x.reason).join('; '));return `imported ${r.imported}; `+r.runs.map(x=>x.account_id+' '+x.status).join(', ');})
    :await syncUgc(db,env,{now}).then(r=>{if(r.error)throw new Error(r.error);return r.accounts.map(x=>x.account_id+' '+x.status+(x.reason?' ('+x.reason+')':'')).join(', ');});
   await db.prepare("INSERT INTO daily_jobs (id,status,started_at,finished_at,detail) VALUES (?,'succeeded',?,?,?) ON CONFLICT(id) DO UPDATE SET status='succeeded',finished_at=excluded.finished_at,detail=excluded.detail").bind(id,now.toISOString(),new Date().toISOString(),detail.slice(0,2000)).run();
  }catch(e){
   const reason=e instanceof Error?e.message:'OneUp read failed';
   console.error(`[${kind}] ${reason}`);
   await db.prepare("INSERT INTO daily_jobs (id,status,started_at,detail) VALUES (?,'failed',?,?) ON CONFLICT(id) DO UPDATE SET status='failed',detail=excluded.detail").bind(id,now.toISOString(),reason.slice(0,2000)).run().catch(()=>{});
  }
 }
}

/** Days back the daily transcript run reaches. Matches the 7-day scrape window unless overridden. */
export function transcriptWindow(env:Env):number{
 const days=Number(env.TRANSCRIPT_WINDOW_DAYS||7);
 return Number.isInteger(days)&&days>=1&&days<=30?days:7;
}

/** Records a frozen day once, `INSERT OR IGNORE` making every later hourly tick a no-op. */
async function noteFrozenOnce(db:D1Database,env:Env,now:Date){
 try{
  await claimJob(db,{id:'apify:frozen:'+dayKey(now),status:'skipped',startedAt:now.toISOString(),detail:JSON.stringify({until:freezeUntilOf(env)})});
 }catch{/* best-effort note only; the freeze itself still holds */}
}

/** Every account this app already watches: the reviewed roster, the config file, the registry. */
export async function watchlistOf(db:D1Database){
 const registry=await listCompetitors(db);
 return buildWatchlist([
  ...accounts.map(a=>({platform:a.platform,handle:a.handle})),
  ...sourceConfigs.map(s=>({platform:s.platform,handle:s.handle})),
  ...registry.map(r=>({platform:r.platform,handle:r.handle})),
  // A creator taken off the watchlist is still known, so a sweep does not offer them back as an outside find.
  ...retiredCreators.flatMap(handle=>['Instagram','TikTok'].map(platform=>({platform,handle})))
 ]);
}
