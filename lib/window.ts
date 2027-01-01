/**
 * The retention window the Worker sync and the import route share.
 *
 * The Worker sync and the removed local collector used to disagree about how far back a source may
 * reach, so a run could pull posts from a year ago and quietly widen every baseline. The sync now
 * reads SYNC_WINDOW_DAYS and drops anything published before the cutoff.
 *
 * This module imports only plain settings, so plain Node scripts and tests can load it, and plain
 * Node cannot follow the JSON import in lib/source-config.ts. The studio time calendar helpers at the
 * end live here for the same reason: the browser and every lib module can load them.
 */
import {STUDIO_TZ} from './settings.ts';

export const DEFAULT_SYNC_WINDOW_DAYS = 90;

/** SYNC_WINDOW_DAYS from the environment, or the default when it is absent or nonsense. */
export function syncWindowDays(env?: {SYNC_WINDOW_DAYS?: string | number | undefined} | null): number {
 const days = Number(env?.SYNC_WINDOW_DAYS);
 return Number.isFinite(days) && days >= 1 && days <= 3650 ? Math.floor(days) : DEFAULT_SYNC_WINDOW_DAYS;
}

/** True when a post was published inside the window. Unparseable timestamps are outside it. */
export function withinWindow(publishedAt: string, days: number, now = Date.now()): boolean {
 const at = Date.parse(publishedAt);
 return Number.isFinite(at) && at >= now - days * 86400000;
}

/*
 * The studio time calendar. The default zone is America/New_York (US Eastern); change STUDIO_TZ in lib/settings.ts to your own IANA zone and every "today", "the last 7 days" and a daily job's id are studio time days.
 * These were copied into model.ts, posts-read.ts, content-workspace/metrics.ts, performance.ts and youtube-search.ts, one
 * of which built two Intl formatters per call (over half the CPU of the agent audit). One cached formatter each lives here.
 */
export {STUDIO_TZ};
let dayFormat:Intl.DateTimeFormat|undefined,hourFormat:Intl.DateTimeFormat|undefined;
const dayOfHour=new Map<number,string>();
/**
 * The studio time calendar day, YYYY-MM-DD. the studio zone's offset is always a whole number of hours, so the day cannot change inside
 * a UTC hour and is cached per hour. An invalid date throws the RangeError Intl throws, and never reaches the cache.
 */
export function zoneDay(value:string|number|Date):string{
 dayFormat??=new Intl.DateTimeFormat('en-CA',{timeZone:STUDIO_TZ,year:'numeric',month:'2-digit',day:'2-digit'});
 const d=value instanceof Date?value:new Date(value),t=d.getTime();
 if(!Number.isFinite(t))return dayFormat.format(d);
 const hour=Math.floor(t/3600000);let day=dayOfHour.get(hour);
 if(day===undefined){day=dayFormat.format(d);if(dayOfHour.size>20000)dayOfHour.clear();dayOfHour.set(hour,day);}
 return day;
}
/** The studio time weekday, 0 (Sunday) to 6, read off the cached studio time date: noon UTC on that date is the same weekday. */
export function zoneWeekday(value:string|number|Date):number{
 return new Date(zoneDay(value)+'T12:00:00Z').getUTCDay();
}
/** The studio time hour, 0 to 23. */
export function zoneHour(value:string|number|Date):number{
 hourFormat??=new Intl.DateTimeFormat('en-CA',{timeZone:STUDIO_TZ,hour:'2-digit',hourCycle:'h23'});
 return Number(hourFormat.format(value instanceof Date?value:new Date(value)));
}
/** The first studio time day of the `days`-day window that ends on now's studio time day. Noon UTC is the same calendar date in studio time. */
export function windowStartDay(days:number,now:string|number|Date):string{
 const start=new Date(zoneDay(now)+'T12:00:00Z');start.setUTCDate(start.getUTCDate()-days+1);
 return start.toISOString().slice(0,10);
}
/**
 * Published on one of the last `days` studio time calendar days (today counts) and not after now. A missing or unparseable
 * date is outside every window rather than an error.
 */
export function inZoneWindow(publishedAt:string,days:number,now:string|number|Date=Date.now()):boolean{
 const at=Date.parse(publishedAt),end=now instanceof Date?now.getTime():typeof now==='string'?Date.parse(now):now;
 if(!Number.isFinite(at)||!(at<=end))return false;
 return zoneDay(at)>=windowStartDay(days,end);
}
