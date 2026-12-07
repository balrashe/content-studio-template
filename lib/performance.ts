import type {Post,Platform} from './model';
import {zoneDay} from './window.ts';

/** `source` is 'oneup' for a OneUp read and null for a scraped one; the two count views differently. */
export type MetricSnapshot={post_id:string;observed_at:string;views:number|null;source?:string|null};
export type DayPerformance={date:string;views:number|null;platforms:Partial<Record<Platform,number>>;posts:number;baseline_only:number;gaps:number;corrections:number;from:string|null;through:string|null;
 /** Views in `views` that were split evenly out of a multi-day gap, not measured on this day. Only set with averageGaps. */
 averaged?:number;averaged_from?:string;averaged_through?:string;
 /** `averaged` split by platform, so a platform view can say how much of its own figure is an estimate. */
 averaged_platforms?:Partial<Record<Platform,number>>};
/** The studio time calendar day. It lives in lib/window.ts; kept here under its old name because jobs across lib import it from this file. */
export const dayKey=(value:string|Date):string=>zoneDay(value);
export function calendarDays(days:number,now=new Date()){
 const today=dayKey(now),anchor=new Date(today+'T12:00:00Z');
 return Array.from({length:days},(_,i)=>{const d=new Date(anchor);d.setUTCDate(d.getUTCDate()-days+1+i);return d.toISOString().slice(0,10);});
}

/**
 * Attribute each measured counter change to its observation day, never its publication day.
 * Daily scrapes do not reveal midnight totals: these are sampled intervals, not exact calendar
 * attribution. First sightings establish a baseline; gaps over 36 hours and counter corrections
 * are reported separately. No interpolation, lifetime-total-as-gain, or zero-filled missing days.
 *
 * A gain is only ever the difference of two reads from the SAME source. A scraped count and OneUp's
 * are different counters (Facebook plays run about 2x the scraped number), so a read is compared
 * with the last read its own source made of that post, never with the other source's. The first
 * read a second source makes of a post is that source's baseline: it gains nothing and is counted
 * in `corrections`. It used to reset the comparison for both sources, so a post read by Apify in
 * the morning and by OneUp on Refresh lost its gain on every switch, and the automatic sync
 * (Apify only, then) showed a different day than Refresh did.
 *
 * One post never gains twice over the same time: once a pair of reads has been credited, a pair
 * from the other source that starts before the credited one ended is left out. Whichever source
 * keeps reading the post without a break carries its series.
 */
/**
 * With `averageGaps`, a gain that spans days nobody scraped is split evenly across those days
 * instead of dropped. This exists because a collection outage can leave a week of
 * blanks: the total over the gap is measured, only its split per day is not, so each share is
 * flagged in `averaged` and the chart draws it apart from a measured day.
 */
export function dailyPerformance(posts:Post[],snapshots:MetricSnapshot[],days=7,now=new Date(),options:{averageGaps?:boolean}={}):DayPerformance[]{return measure(posts,snapshots,days,now,options);}

/** One post's share of one day: `averaged` is the part of `value` that is an even split, not a measurement. */
export type PostDayGain={date:string;value:number|null;averaged?:number};
/**
 * Your gains, for the page total and for each post, from one pass and one rule (gaps averaged, as the Views gained
 * card shows them). "Your top 3" used to run the unaveraged rule once per post, so every row said "gain unknown" beside a
 * card whose total was made of those same posts; computed together, a day's per-post values add up to that day exactly.
 * Only posts credited with something are in `byPost`; a post absent from it has no known gain, which is not zero.
 */
export function ownGains(posts:Post[],snapshots:MetricSnapshot[],days=30,now=new Date()):{days:DayPerformance[];byPost:Map<string,PostDayGain[]>}{
 const sink:Sink=new Map(),total=measure(posts,snapshots,days,now,{averageGaps:true},sink),byPost=new Map<string,PostDayGain[]>();
 for(const [id,mine] of sink)byPost.set(id,total.map(d=>{const g=mine.get(d.date);return g?{date:d.date,value:g.value,...(g.averaged?{averaged:g.averaged}:{})}:{date:d.date,value:null};}));
 return {days:total,byPost};
}

type Sink=Map<string,Map<string,{value:number;averaged:number}>>;
function measure(posts:Post[],snapshots:MetricSnapshot[],days:number,now:Date,options:{averageGaps?:boolean},sink?:Sink):DayPerformance[]{
 const own=new Map(posts.filter(p=>p.own&&!p.example).map(p=>[p.id,p]));
 const buckets=new Map(calendarDays(days,now).map(date=>[date,{date,views:null,platforms:{},posts:0,baseline_only:0,gaps:0,corrections:0,from:null,through:null} as DayPerformance]));
 const grouped=new Map<string,MetricSnapshot[]>();
 for(const row of snapshots){
  if(!own.has(row.post_id)||!Number.isFinite(Date.parse(row.observed_at))||Date.parse(row.observed_at)>now.getTime())continue;
  const group=grouped.get(row.post_id)??[];group.push(row);grouped.set(row.post_id,group);
 }
 const counted=new Set<string>();
 // Every view credited to a day goes through here, so the day, its platform split and the post's own share cannot drift apart.
 const credit=(bucket:DayPerformance,id:string,platform:Platform,share:number,averaged:boolean)=>{
  bucket.views=(bucket.views??0)+share;bucket.platforms[platform]=(bucket.platforms[platform]??0)+share;
  const key=id+'@'+bucket.date;if(!counted.has(key)){bucket.posts++;counted.add(key);}
  if(sink){let mine=sink.get(id);if(!mine)sink.set(id,mine=new Map());const g=mine.get(bucket.date)??{value:0,averaged:0};g.value+=share;if(averaged)g.averaged+=share;mine.set(bucket.date,g);}
 };
 for(const [id,rows] of grouped){
  const platform=own.get(id)!.platform;
  rows.sort((a,b)=>Date.parse(a.observed_at)-Date.parse(b.observed_at));
  // `last` is the newest read per source; `through` is the end of the newest credited pair, from either source.
  const last=new Map<string|null,MetricSnapshot>();let latest:string|null=null,through=-Infinity;
  for(const row of rows){
   if(row.views===null||!Number.isFinite(row.views)||row.views<0)continue;
   if(latest===row.observed_at)continue;
   const first=latest===null,source=row.source??null,previous=last.get(source)??null,at=Date.parse(row.observed_at);
   latest=row.observed_at;last.set(source,row);
   const bucket=buckets.get(dayKey(row.observed_at));
   // The first read from a second source: a baseline for that source, never a gain against the other one's count.
   if(!previous&&!first){if(bucket)bucket.corrections++;continue;}
   // The other source already carried this post past where this pair starts; adding this pair would count those hours twice.
   if(previous&&Date.parse(previous.observed_at)<through)continue;
   const gap=!!previous&&at-Date.parse(previous.observed_at)>36*3600000;
   // Decided before the window test, so what a pair covers does not depend on how many days the caller asked for.
   if(previous&&row.views>=previous.views!&&(!gap||options.averageGaps))through=at;
   if(!bucket)continue;
   if(!bucket.through||row.observed_at>bucket.through)bucket.through=row.observed_at;
   if(!previous){
    bucket.baseline_only++;
    // A post had zero views before it went up, so its first count is gain since publication. Only
    // for a post first seen within a week of publishing; an old post found late would smear a
    // lifetime of views over days it did not earn them.
    const published=Date.parse(own.get(id)!.published_at);
    const age=at-published;
    if(options.averageGaps&&Number.isFinite(published)&&age>=0&&age<=7*86400000&&row.views>0){
     if(dayKey(own.get(id)!.published_at)===bucket.date)credit(bucket,id,platform,row.views,false);
     else spreadGap(buckets,credit,id,platform,new Date(published-86400000).toISOString(),row.observed_at,row.views);
    }
   }
   else if(gap){
    bucket.gaps++;
    if(options.averageGaps&&row.views>=previous.views!)spreadGap(buckets,credit,id,platform,previous.observed_at,row.observed_at,row.views-previous.views!);
   }
   else if(row.views<previous.views!)bucket.corrections++;
   else{
    credit(bucket,id,platform,row.views-previous.views!,false);
    if(!bucket.from||previous.observed_at<bucket.from)bucket.from=previous.observed_at;
   }
  }
 }
 return [...buckets.values()];
}

/** Split one post's gain evenly over the calendar days after `from` through `through`. */
function spreadGap(buckets:Map<string,DayPerformance>,credit:(bucket:DayPerformance,id:string,platform:Platform,share:number,averaged:boolean)=>void,id:string,platform:Platform,from:string,through:string,delta:number){
 const first=new Date(dayKey(from)+'T12:00:00Z'),last=dayKey(through),span:string[]=[];
 for(const d=new Date(first);span.length<400;){d.setUTCDate(d.getUTCDate()+1);const key=d.toISOString().slice(0,10);span.push(key);if(key>=last)break;}
 const base=Math.floor(delta/span.length);let rest=delta-base*span.length;
 for(let i=span.length-1;i>=0;i--){
  const share=base+(rest>0?1:0);if(rest>0)rest--;
  const bucket=buckets.get(span[i]);if(!bucket)continue;
  credit(bucket,id,platform,share,true);
  bucket.averaged=(bucket.averaged??0)+share;
  bucket.averaged_platforms={...bucket.averaged_platforms,[platform]:(bucket.averaged_platforms?.[platform]??0)+share};
  bucket.averaged_from=bucket.averaged_from&&bucket.averaged_from<span[0]?bucket.averaged_from:span[0];
  bucket.averaged_through=bucket.averaged_through&&bucket.averaged_through>last?bucket.averaged_through:last;
 }
}

export type DayRankRow={post:Post;value:number};
/**
 * `basis` says what `value` is: views gained that day, or the lifetime views a post holds today.
 * `considered` is how many posts had a real number for that day, so an empty `rows` can say whether
 * nobody was measured (considered 0) or everybody measured flat. `unreported` is the published-day
 * basis only: posts published that day whose view count is still unknown.
 */
export type DayRanking={date:string;basis:'gain'|'lifetime';rows:DayRankRow[];considered:number;unreported:number};

/**
 * The videos behind one point on the chart, ranked.
 *
 * The daily and accumulated measures rank by the views each post gained on `date`. That number is
 * not recomputed here: each post is run through dailyPerformance on its own snapshots and its
 * bucket for the day is read back, so the ranking sums to the day's bar by construction and can
 * never disagree with it. Accumulated points are keyed by publish day, which has no gain of its own,
 * so they fall back to the same observation-day gains rather than inventing a third metric.
 *
 * The published measure lists the posts published on `date`, ranked by the lifetime views they hold.
 *
 * Null is not zero in either basis. A post with no comparable snapshot pair that day is left out
 * of `considered` entirely, and a measured gain of exactly zero is counted but not listed, because
 * a list of "top videos" padded with videos that gained nothing says nothing about the day.
 * Pass the same already-filtered own posts the chart was drawn from so both describe one population.
 */
export function topPostsForDay(posts:Post[],snapshots:MetricSnapshot[],date:string,measure:Measure,days=7,now=new Date()):DayRanking{
 const order=(a:DayRankRow,b:DayRankRow)=>b.value-a.value||(Date.parse(b.post.published_at)||0)-(Date.parse(a.post.published_at)||0)||(a.post.id<b.post.id?-1:1);
 if(measure==='published'){
  const onDay=posts.filter(p=>p.own&&!p.example&&Number.isFinite(Date.parse(p.published_at))&&dayKey(p.published_at)===date);
  const known=onDay.filter(p=>typeof p.views==='number'&&Number.isFinite(p.views));
  return {date,basis:'lifetime',rows:known.map(post=>({post,value:post.views as number})).sort(order),considered:onDay.length,unreported:onDay.length-known.length};
 }
 const grouped=new Map<string,MetricSnapshot[]>();
 for(const row of snapshots){const group=grouped.get(row.post_id)??[];group.push(row);grouped.set(row.post_id,group);}
 const rows:DayRankRow[]=[];let considered=0;
 for(const post of posts){
  if(!post.own||post.example)continue;
  const mine=grouped.get(post.id);
  if(!mine)continue;
  const gain=dailyPerformance([post],mine,days,now).find(d=>d.date===date)?.views;
  if(gain===null||gain===undefined)continue;
  considered++;
  if(gain>0)rows.push({post,value:gain});
 }
 return {date,basis:'gain',rows:rows.sort(order),considered,unreported:0};
}

/* Fixed platform hues, mirrored from the --platform-* tokens in globals.css. The
   chart needs them as literals because SVG fills cannot read a CSS variable
   through recharts' props. On --surface-1 they measure 8.92:1 (Instagram),
   11.68:1 (TikTok), 8.83:1 (YouTube) and 8.30:1 (Facebook), all past the 3:1 a
   graphical element needs. ACCENT is the single-series warm token, 7.06:1. */
export const PLATFORMS=['Instagram','TikTok','YouTube','Facebook'] as const;
export const ACCENT='#f97316';

const MONTHS=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
/** Axis label for either bucket shape. Keys are already studio-local, so this never re-parses a date. */
export function bucketLabel(key:string){
 const [year,month,day]=key.split('-');
 const name=MONTHS[Number(month)-1]??month;
 return day?`${name} ${Number(day)}`:`${name} ’${year.slice(2)}`;
}

/** Per-platform totals across any set of buckets, measured or published. Absent
 *  stays absent: a platform with no entry was never counted, which is different
 *  from one that totalled zero. Facebook genuinely measures zero and must not
 *  vanish. */
export function platformTotals(days:{platforms:Partial<Record<Platform,number>>}[]):Partial<Record<Platform,number>>{
 const totals:Partial<Record<Platform,number>>={};
 for(const day of days)for(const [platform,value] of Object.entries(day.platforms)){
  if(typeof value!=='number')continue;
  const key=platform as Platform;
  totals[key]=(totals[key]??0)+value;
 }
 return totals;
}

export type PublishBucket={key:string;label:string;views:number|null;posts:number;platforms:Partial<Record<Platform,number>>};

/**
 * Views grouped by the date each post was published, which is the only view
 * that reaches back past the start of snapshot collection.
 *
 * Pass `windowDays` and the series is confined to that window and always bucketed
 * by day: thirty publishing days is exactly the shape the owner asks for when they
 * ask how the last thirty days went. Pass nothing and it covers the whole library,
 * switching to months once that spans more than ten weeks, because a year of daily
 * ticks is unreadable at 375px.
 *
 * A bucket with no posts is omitted rather than plotted at zero. At day
 * granularity that means "you published nothing"; across the whole library it
 * means "not collected", since intake is a rolling window. Neither is a measured
 * zero, so neither is drawn as one.
 */
export function publishedPerformance(posts:Post[],windowDays?:number|null,now=new Date()):{buckets:PublishBucket[];granularity:'day'|'month'}{
 const windowed=typeof windowDays==='number'&&Number.isFinite(windowDays)&&windowDays>=1;
 const from=windowed?calendarDays(Math.floor(windowDays),now)[0]:null,today=dayKey(now);
 const eligible=posts.filter(p=>{
  if(p.example||!Number.isFinite(Date.parse(p.published_at)))return false;
  if(!from)return true;
  const key=dayKey(p.published_at);
  return key>=from&&key<=today;
 });
 if(!eligible.length)return {buckets:[],granularity:'day'};
 const dayKeys=eligible.map(p=>dayKey(p.published_at));
 const first=dayKeys.reduce((a,b)=>a<b?a:b),last=dayKeys.reduce((a,b)=>a>b?a:b);
 const span=(Date.parse(last+'T12:00:00Z')-Date.parse(first+'T12:00:00Z'))/86400000;
 const granularity:'day'|'month'=windowed?'day':span>70?'month':'day';
 const buckets=new Map<string,PublishBucket>();
 eligible.forEach((post,i)=>{
  const key=granularity==='month'?dayKeys[i].slice(0,7):dayKeys[i];
  // views stays null until a real count lands, so a bucket of posts whose
  // metrics are all missing reports unknown rather than a total of zero.
  const bucket=buckets.get(key)??{key,label:bucketLabel(key),views:null,posts:0,platforms:{}};
  bucket.posts++;
  if(typeof post.views==='number'&&Number.isFinite(post.views)){
   bucket.views=(bucket.views??0)+post.views;
   bucket.platforms[post.platform]=(bucket.platforms[post.platform]??0)+post.views;
  }
  buckets.set(key,bucket);
 });
 return {buckets:[...buckets.values()].sort((a,b)=>a.key<b.key?-1:1),granularity};
}

export type Measure='daily'|'cumulative'|'published';
export type ChartPoint={key:string;label:string;value:number|null;posts:number;platforms:Partial<Record<Platform,number>>;from:string|null;through:string|null};
const plural=(n:number,word:string)=>`${n} ${word}${n===1?'':'s'}`;

/**
 * The day a tooltip is describing, named in full.
 *
 * A bar labelled "Sep 8" is not enough to act on when the reader is deciding
 * whether that was a weekend. Keys are already studio-local calendar dates, so
 * this fixes the clock at midday UTC and formats in UTC rather than re-parsing
 * the key in the viewer's zone, which would slide a date across a boundary.
 * A month key has no day to name and falls back to the axis label.
 */
export function longDate(key:string){
 const [year,month,day]=key.split('-');
 if(!day)return bucketLabel(key);
 const at=new Date(Date.UTC(Number(year),Number(month)-1,Number(day),12));
 if(!Number.isFinite(at.getTime()))return bucketLabel(key);
 return at.toLocaleDateString('en-CA',{timeZone:'UTC',weekday:'short',month:'short',day:'numeric'});
}

/* 1, 2, 2.5 and 5 are the multipliers that read as whole quantities at a glance.
   3 and 7 are arithmetically fine and unreadable on an axis. The integer set
   drops 2.5 and admits 3, because views are counted things: an axis that offers
   half a view is describing a quantity that cannot exist. */
const STEPS=[1,2,2.5,5,10];
const WHOLE_STEPS=[1,2,3,5,10];

/**
 * The numbers printed up the left edge of the plot.
 *
 * Left to itself the chart library chose ticks off the data and produced a scale
 * reading "0, 9,000, 18K, 27K": three notations across four labels. These are
 * chosen instead, rounded up to a 1, 2, 2.5 or 5 step, and handed to the axis
 * together with an explicit domain so the labels and the bar heights cannot
 * disagree about where the top of the plot is.
 *
 * Nothing measured returns no ticks at all. An axis of invented numbers over an
 * empty plot would assert a scale nobody observed.
 */
export function axisTicks(values:(number|null|undefined)[],count=4):number[]{
 const known=values.filter((v):v is number=>typeof v==='number'&&Number.isFinite(v));
 if(!known.length)return [];
 const max=Math.max(...known);
 if(max<=0)return [0];
 const slots=Math.max(1,Math.floor(count)-1);
 const raw=max/slots;
 const magnitude=10**Math.floor(Math.log10(raw));
 const whole=known.every(v=>Number.isInteger(v));
 const set=whole&&magnitude<10?WHOLE_STEPS:STEPS;
 const step=Math.max(whole?1:0,(set.find(m=>m*magnitude>=raw)??10)*magnitude);
 return Array.from({length:slots+1},(_,i)=>Math.round(step*i*1e6)/1e6);
}

/**
 * One unit for the whole axis, chosen from its top tick.
 *
 * Deciding compactness per label is what let 9,000 and 18K share a scale. The
 * top tick decides for every label below it, so the column reads as one ruler.
 * Zero is always the bare digit: "0K" is noise.
 */
export function axisLabel(value:number,top:number):string{
 if(value===0)return '0';
 const unit=top>=1000000?{divisor:1000000,suffix:'M'}:top>=10000?{divisor:1000,suffix:'K'}:{divisor:1,suffix:''};
 const scaled=value/unit.divisor;
 return scaled.toLocaleString('en-CA',{maximumFractionDigits:Number.isInteger(scaled)?0:1})+unit.suffix;
}

/**
 * The platforms that contributed to one bucket, largest first.
 *
 * A platform with no entry is left out rather than printed at zero: it was never
 * counted on that day, which is a different fact from measuring nothing.
 */
export function platformSplit(platforms:Partial<Record<Platform,number>>):[Platform,number][]{
 return (Object.entries(platforms) as [Platform,number][])
  .filter(([,value])=>typeof value==='number'&&Number.isFinite(value))
  .sort((a,b)=>b[1]-a[1]);
}

/** Publish-day totals read as discrete quantities; a gain and a running total read as trends. */
export const defaultShape=(measure:Measure)=>measure==='published'?'bar':'line';

/**
 * The points the chart actually draws.
 *
 * `daily` plots only days that were measured. An unmeasured day is left off the
 * axis rather than drawn at zero, so three real observations read as three
 * deliberate points instead of three specks pinned to the right edge of a
 * thirty-slot grid. How much of the window that leaves out is stated in words
 * by coverageNote, never implied by a shape.
 *
 * `published` and `cumulative` both come from the publish-date buckets, so both
 * reach back before snapshot collection began. `cumulative` is the running total
 * of the views those posts hold today, in publish order: the last point is what
 * everything published in the window has collected between them. It is not a sum
 * of daily gains, and it is not a timeline of when those views arrived.
 *
 * A bucket whose posts all lack a view count carries a null, and a running total
 * through an unknown quantity is itself unknown, so that point is null too and
 * the total resumes from what is known. Nothing is carried forward as if the
 * missing day had added nothing.
 */
export function chartSeries(measure:Measure,measured:DayPerformance[],published:PublishBucket[]):ChartPoint[]{
 if(measure==='daily')return measured.map(d=>({key:d.date,label:bucketLabel(d.date),value:d.views,posts:d.posts,platforms:d.platforms,from:d.from,through:d.through}));
 const points=published.map(b=>({key:b.key,label:b.label,value:b.views,posts:b.posts,platforms:b.platforms,from:null,through:null}));
 if(measure==='published')return points;
 let running:number|null=null;
 return points.map(point=>{
  if(point.value===null)return point;
  running=(running??0)+point.value;
  return {...point,value:running};
 });
}

/** The one quiet line under the chart. It says what was measured and what was not. */
export function coverageNote(measure:Measure,windowDays:number,measured:DayPerformance[],published:{buckets:PublishBucket[];granularity:'day'|'month'}):string{
 // Both publish-date series are described by the same sentence, because both are
 // drawn from the same buckets. Only the measured-gains series has a different
 // gap to explain.
 if(measure!=='daily'){
  if(!published.buckets.length)return windowDays===1
   ?'Nothing published today yet, so there is nothing to group.'
   :`Nothing was published in the last ${windowDays} days, so there is nothing to group.`;
  const first=published.buckets[0].label,last=published.buckets[published.buckets.length-1].label;
  if(published.granularity==='month')
   return `${plural(published.buckets.length,'month')} with tracked posts, ${first} to ${last}. A month with no collected posts is left out, never drawn at zero.`;
  const count=published.buckets.reduce((sum,b)=>sum+b.posts,0);
  if(windowDays===1)return `${plural(count,'post')} published today, holding the views shown.`;
  return `${plural(count,'post')} on ${published.buckets.length} of the last ${windowDays} days, ${first} to ${last}. A day you published nothing is left out, never drawn at zero.`;
 }
 if(!measured.length)return windowDays===1
  ?'No snapshot has been recorded today yet. The morning collection adds one.'
  :`No day in the last ${windowDays} has two comparable snapshots yet, so there is nothing to plot.`;
 const head=measured.length<7
  ?`${plural(measured.length,'observation day')} recorded, one added each morning.`
  :`${plural(measured.length,'observation day')} in this window.`;
 const missing=windowDays-measured.length;
 return missing>0?`${head} The other ${plural(missing,'day')} of the ${windowDays}-day window were not measured, so they are absent rather than zero.`:head;
}
