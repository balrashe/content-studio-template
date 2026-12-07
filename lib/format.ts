/**
 * The one set of display formatters for every page, the drawer and the agent text. One convention, so a number reads the
 * same wherever it appears: unknown (null, undefined, NaN, an unparseable date) is always an em dash, never 0, "n/a" or an
 * empty string; counts are en-US with grouping; compact counts use lower-case k and upper-case M; dates and day
 * boundaries are the studio zone's, because that is the product's clock (lib/window.ts), never UTC's. A file under components/
 * that defines its own formatter fails tests/format.test.mjs.
 */
import {STUDIO_TZ,zoneDay} from './window.ts';

export const UNKNOWN='—';
const known=(v:number|null|undefined):v is number=>typeof v==='number'&&Number.isFinite(v);
const time=(v:string|number|Date|null|undefined)=>v==null||v===''?NaN:v instanceof Date?v.getTime():typeof v==='number'?v:Date.parse(v.length===10?v+'T12:00:00Z':v);

/** 12,345. Whole numbers: a count or a median is never shown with a fraction. */
export const num=(v:number|null|undefined)=>known(v)?Math.round(v).toLocaleString('en-US'):UNKNOWN;
/** 950, 1.2k, 12k, 1.5M, 12M: view counts as people say them. */
export function compact(v:number|null|undefined):string{
 if(!known(v))return UNKNOWN;
 const a=Math.abs(v),s=v<0?'-':'',trim=(x:number,places:number)=>x.toFixed(places).replace(/\.0$/,'');
 // 999,999 rounds to 1000k; it is said as 1M.
 return a>=999500?s+trim(a/1e6,a>=1e7?0:1)+'M':a>=999.5?s+trim(a/1e3,a>=1e4?0:1)+'k':s+String(Math.round(a));
}
/** 1.8× against a usual or a median. */
export const multiple=(v:number|null|undefined,places=1)=>known(v)?v.toFixed(places)+'×':UNKNOWN;
/** 1.8×, but 12× once the decimal stops meaning anything. */
export const ratio=(v:number|null|undefined)=>known(v)?(v>=10?v.toFixed(0):v.toFixed(1))+'×':UNKNOWN;
/** A fraction as a percent: 0.42 is 42%. */
export const percent=(v:number|null|undefined,places=0)=>known(v)?(v*100).toFixed(places)+'%':UNKNOWN;
/** $1,500, $4.50, and three places under a cent so a real charge never reads as $0.00. */
export function usd(v:number|null|undefined):string{
 if(!known(v))return UNKNOWN;
 const a=Math.abs(v),s=v<0?'-$':'$';
 if(a>0&&a<0.01)return s+a.toFixed(3);
 const cents=Math.round(a*100)/100;
 return s+(Number.isInteger(cents)?cents.toLocaleString('en-US'):cents.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}));
}
/** $4.50 and $4.00: a budget line keeps its cents so two amounts side by side line up. */
export const usdCents=(v:number|null|undefined)=>known(v)?(v<0?'-$':'$')+Math.abs(v).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:Math.abs(v)>0&&Math.abs(v)<0.01?3:2}):UNKNOWN;

let dayFmt:Intl.DateTimeFormat|undefined,yearFmt:Intl.DateTimeFormat|undefined,stampFmt:Intl.DateTimeFormat|undefined,longFmt:Intl.DateTimeFormat|undefined;
/** Sep 6, the studio time calendar day. A bare YYYY-MM-DD is that calendar day as written. */
export function day(v:string|number|Date|null|undefined):string{
 const t=time(v);if(!Number.isFinite(t))return UNKNOWN;
 dayFmt??=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',timeZone:STUDIO_TZ});
 return dayFmt.format(t);
}
/** Sep 6, 2026. */
export function dayYear(v:string|number|Date|null|undefined):string{
 const t=time(v);if(!Number.isFinite(t))return UNKNOWN;
 yearFmt??=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:STUDIO_TZ});
 return yearFmt.format(t);
}
/** Sep 6, 3:04 PM, studio time. */
export function dateTime(v:string|number|Date|null|undefined):string{
 const t=time(v);if(!Number.isFinite(t))return UNKNOWN;
 stampFmt??=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZone:STUDIO_TZ});
 return stampFmt.format(t);
}
/** THURSDAY, SEP 11 style input: the weekday and date, studio time. Callers upper-case it where the design does. */
export function weekdayDate(v:string|number|Date|null|undefined):string{
 const t=time(v);if(!Number.isFinite(t))return UNKNOWN;
 longFmt??=new Intl.DateTimeFormat('en-US',{weekday:'long',month:'short',day:'numeric',timeZone:STUDIO_TZ});
 return longFmt.format(t);
}
/** 2026-09-06, the studio time calendar day (not the UTC one `iso.slice(0,10)` gives after 8pm in studio time). */
export const isoDay=(v:string|number|Date|null|undefined)=>Number.isFinite(time(v))?zoneDay(time(v)):UNKNOWN;
/** 45m, 12h, 3d: how long ago, from hours. Under a minute reads 1m so a fresh item never says 0m. */
export function age(hours:number|null|undefined):string{
 if(!known(hours))return UNKNOWN;
 const h=Math.max(0,hours);
 return h<1?Math.max(1,Math.round(h*60))+'m':h<48?Math.round(h)+'h':Math.round(h/24)+'d';
}
/** 3h ago, from two instants; `never` names a thing that has not happened, which is different from unknown. */
export function ago(at:string|number|Date|null|undefined,now:string|number|Date=Date.now(),never='never'):string{
 if(at==null||at==='')return never;
 const a=time(at),n=time(now);
 return Number.isFinite(a)&&Number.isFinite(n)?age((n-a)/3600000)+' ago':UNKNOWN;
}
/** 1:23 from seconds; null when unknown so a caller can say "Unknown" in its own words. */
export function duration(seconds:number|null|undefined):string|null{
 if(!known(seconds)||seconds<0)return null;
 // Round the whole length first, so 59.6 s reads 1:00 and never 0:60.
 const s=Math.round(seconds);return Math.floor(s/60)+':'+String(s%60).padStart(2,'0');
}
/** 45s under a minute, 1:23 from there: a time on a video's axis. Unknown is an empty string, since it labels a tick. */
export const seconds=(v:number|null|undefined)=>!known(v)?'':v<60?Math.round(v)+'s':duration(v)!;

/** "1 post", "3 posts": the count with its noun in the right number. */
export const plural=(n:number,noun:string,many=noun+'s')=>`${n} ${n===1?noun:many}`;

/** A total over values that may be missing, with how many were measured: unknown values are left out, never added as 0. */
export type Measured={total:number|null;measured:number;of:number};
export function sumMeasured(values:readonly (number|null|undefined)[]):Measured{
 let total=0,measured=0;
 for(const v of values)if(known(v)){total+=v;measured++;}
 return {total:measured?total:null,measured,of:values.length};
}
/**
 * The line under a total: "38 of 41 posts measured", "every post measured", or, when nothing was measured, why the total
 * is a dash. Zero items is its own sentence, because an empty window is not a missing count.
 */
export function measuredText(m:Measured,noun='post',plural=noun+'s'):string{
 const word=(n:number)=>n===1?noun:plural;
 if(!m.of)return `no ${plural} in this window`;
 if(!m.measured)return `none of ${m.of} ${word(m.of)} measured yet, so unknown, not zero`;
 return m.measured===m.of?`every ${noun} measured`:`${m.measured} of ${m.of} ${word(m.of)} measured`;
}
