import {median,type Post} from './model.ts';

/**
 * Your real retention, read from the platform's own insights that the OneUp sync already
 * stores on every own post under `raw.oneup` (lib/oneup.ts). Nothing is fetched here and nothing is
 * estimated: each platform reports a different handful of numbers, so each becomes only the points
 * it actually supports. TikTok: share still watching at 1, 2 and 3 seconds, plus completion.
 * Instagram: the share that skipped within 3 seconds, plus average watch time. YouTube: engaged
 * view rate, average view duration and average percentage watched. A point the platform did not
 * report is absent, never interpolated; the chart draws the gap as a gap.
 */
export type RetentionPoint={t:number;pct:number;label:string};
export type OwnRetention={
 platform:Post['platform'];
 /** Real points on the video's own time axis, 0 s = 100 %. */
 points:RetentionPoint[];
 /** Share of viewers who watched to the end; TikTok only. */
 completion:number|null;
 avgWatchSeconds:number|null;
 /** Average watch time over length. YouTube can pass 100 % because Shorts loop. */
 avgPercent:number|null;
 durationSeconds:number|null;
 /** Instagram: skipped in the first 3 s. */
 skipRate:number|null;
 /** YouTube: views that went past the first seconds. */
 engagedRate:number|null;
 /** Median of the same numbers over your other posts on this platform, for "is this good". */
 typical:{hold3s:number|null;avgPercent:number|null;completion:number|null;posts:number};
 source:string;
};

type Row=Record<string,unknown>;
const num=(v:unknown):number|null=>typeof v==='number'&&Number.isFinite(v)?v:null;
/** OneUp sends Instagram watch time as "11.21s". */
const secondsText=(v:unknown):number|null=>{if(typeof v!=='string')return num(v);const m=/^\s*([\d.]+)\s*s\s*$/.exec(v);return m?Number(m[1]):null;};
const round=(v:number|null,d=1)=>v===null?null:Math.round(v*10**d)/10**d;

function oneupRow(post:Pick<Post,'raw'>):Row|null{
 const raw=post.raw as Row|null;const o=raw&&typeof raw==='object'?raw.oneup:null;
 return o&&typeof o==='object'?o as Row:null;
}

/** One post's real numbers, or null when OneUp never read it (scraped-only posts, other accounts). */
export function ownRetentionPoints(post:Pick<Post,'platform'|'raw'|'duration'>):Omit<OwnRetention,'typical'>|null{
 const o=oneupRow(post);if(!o)return null;
 const s=(o.stats&&typeof o.stats==='object'?o.stats:o) as Row;
 if(post.platform==='TikTok'){
  // OneUp reports TikTok durations in minutes.
  const dur=num(s.video_duration),avg=num(s.average_time_watched);
  const points:RetentionPoint[]=[{t:0,pct:100,label:'start'}];
  for(const t of [1,2,3]){const v=num(s[`retention_${t}s`]);if(v!==null)points.push({t,pct:round(v)!,label:`${t} s`});}
  const durationSeconds=dur!==null?round(dur*60):post.duration,completion=num(s.full_video_watched_rate);
  if(completion!==null&&durationSeconds)points.push({t:durationSeconds,pct:round(completion)!,label:'end'});
  if(points.length<2)return null;
  return {platform:post.platform,points,completion:round(completion),avgWatchSeconds:avg!==null?round(avg*60):null,avgPercent:round(num(s.average_percentage_watched)),durationSeconds,skipRate:null,engagedRate:null,source:'TikTok insights via OneUp: viewers still watching at 1, 2 and 3 seconds, and the share who watched to the end.'};
 }
 if(post.platform==='Instagram'){
  const skip=num(s.reels_skip_rate),avg=secondsText(s.ig_reels_avg_watch_time);
  if(skip===null&&avg===null)return null;
  const points:RetentionPoint[]=[{t:0,pct:100,label:'start'}];
  if(skip!==null)points.push({t:3,pct:round(100-skip)!,label:'3 s'});
  const d=post.duration??null;
  return {platform:post.platform,points,completion:null,avgWatchSeconds:avg,avgPercent:avg!==null&&d?round(avg/d*100):null,durationSeconds:d,skipRate:skip,engagedRate:null,source:'Instagram insights via OneUp: the share that skipped in the first 3 seconds, and average watch time. Instagram does not report a full curve.'};
 }
 if(post.platform==='YouTube'){
  const avg=num(o.average_view_duration),pct=num(o.average_view_percentage),engaged=num(o.engaged_view_rate);
  if(!num(o.views)||(avg===null&&pct===null))return null;
  // Length is not in the OneUp row; average duration over average share gives it back.
  const durationSeconds=post.duration??(avg&&pct?round(avg/(pct/100)):null);
  return {platform:post.platform,points:[{t:0,pct:100,label:'start'}],completion:null,avgWatchSeconds:avg,avgPercent:round(pct),durationSeconds,skipRate:null,engagedRate:round(engaged),source:'YouTube Analytics via OneUp: engaged views, average view duration and average percentage watched. The second-by-second curve needs a direct YouTube Analytics connection.'};
 }
 return null;
}

const hold3=(r:Omit<OwnRetention,'typical'>)=>r.points.find(p=>p.t===3)?.pct??null;

export function ownRetention(post:Post,posts:Post[]):OwnRetention|null{
 if(!post.own)return null;
 const r=ownRetentionPoints(post);if(!r)return null;
 const others=posts.filter(p=>p.own&&p.id!==post.id&&p.platform===post.platform).map(ownRetentionPoints).filter((x):x is Omit<OwnRetention,'typical'>=>!!x);
 const med=(xs:(number|null)[])=>{const v=xs.filter((x):x is number=>x!==null);return v.length?round(median(v)):null;};
 return {...r,typical:{hold3s:med(others.map(hold3)),avgPercent:med(others.map(x=>x.avgPercent)),completion:med(others.map(x=>x.completion)),posts:others.length}};
}
