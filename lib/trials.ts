/* =============================================================================
   Manual trial reel entry.

   WHY THIS FILE EXISTS AT ALL

   Instagram shows a trial reel only to accounts that do not follow you, and keeps
   it off the public profile grid until the creator chooses to share it. That is
   not an incidental detail, it is the definition of the feature, and it has two
   consequences that shape everything below.

   The first is that a trial reel cannot be scraped. It is absent from the profile
   a profile scraper reads, and the apidojo Instagram actor this project uses
   returns 21 fields, none of which touch trials, audience type, reach or follower
   breakdown. That was checked rather than assumed. So the owner types these in.

   The second is that a trial's view count is not comparable to a normal post's.
   Both are "views", and that is the trap. One is reach into a cold audience that
   has never chosen to hear from this account; the other is reach into a warm one
   that already has. Averaging them would not produce a blurry answer, it would
   produce a confident wrong one. So `trials` is its own table, no trial is ever
   handed to compute() in lib/model.ts, and nothing here returns a Post.

   WHAT THE COMPARISON IS FOR

   The useful question is not "did the trial beat the post". It is "what does a
   cold audience do with this idea, given what a warm audience already did with
   it". coldComparison() answers that and refuses to collapse it into a verdict:
   it returns the two numbers, the count behind the median, and a sentence saying
   in plain words that they are different measurements. warmFloorNote() is the
   same discipline applied to the owner's supplied floors, which were derived from
   warm-audience posts and therefore do not describe a trial at all. It is never
   shown by default.

   NULL IS NOT ZERO

   A trial is checked back on as its numbers climb, so "not entered yet" is the
   normal state of most of its metrics, not an error. Every metric is nullable,
   every null is named in `missing_reason`, and nothing here ever substitutes 0.
   ============================================================================= */
import {floors,median,num,type Platform,type Post} from './model.ts';

/** The five metrics a trial reel can carry. Order is the order they are shown and exported. */
export const TRIAL_METRIC_KEYS=['views','likes','comments','shares','saves'] as const;
export type TrialMetricKey=typeof TRIAL_METRIC_KEYS[number];
export const TRIAL_METRIC_LABELS:Record<TrialMetricKey,string>={views:'Views',likes:'Likes',comments:'Comments',shares:'Shares',saves:'Saves'};
export type TrialMetrics=Record<TrialMetricKey,number|null>;

/** The row as the database holds it. snake_case because that is what D1 hands back. */
export type TrialRow={id:string;platform:string;reel_ref:string|null;reel_url:string|null;published_at:string;views:number|null;likes:number|null;comments:number|null;shares:number|null;saves:number|null;hook:string|null;theme:string|null;format_class:string|null;note:string|null;missing_reason:string|null;linked_post_id:string|null;linked_at:string|null;created_at:string;updated_at:string};

/** The row as the page sees it: the database row plus whatever the linked post reports today. */
export type Trial=TrialRow&{platform:Platform;linked:LinkedPost|null};

/** The published-to-grid copy of a trial, once the owner has explicitly said which post it became. */
export type LinkedPost={id:string;url:string|null;published_at:string;views:number|null;likes:number|null;comments:number|null;saves:number|null;is_outlier:boolean|null};

export const TRIAL_PLATFORMS:Platform[]=['Instagram','TikTok'];

/* --- Reading what the owner typed ------------------------------------------- */

/**
 * Whatever was pasted into the reel field, split into a URL we can link and an identifier we can
 * print. The field is optional and deliberately forgiving: a shortcode, a full URL with tracking
 * junk on it, or a note to self are all acceptable, because refusing a paste would cost the owner
 * the row and gain nothing. Nothing downstream matches on this value.
 */
export function readReelRef(raw:string|null|undefined):{ref:string|null;url:string|null;identifier:string|null}{
 const ref=(raw??'').trim();
 if(!ref)return {ref:null,url:null,identifier:null};
 let url:string|null=null;
 try{const parsed=new URL(ref);if(parsed.protocol==='https:'||parsed.protocol==='http:')url=parsed.origin+parsed.pathname.replace(/\/+$/,'');}catch{url=null;}
 // /reel/<code>/, /reels/<code>/ and /p/<code>/ are the three shapes Instagram uses; a bare paste
 // that is not a URL is treated as the identifier itself.
 const shortcode=url?/\/(?:reels?|p)\/([A-Za-z0-9_-]+)/.exec(url)?.[1]??null:ref;
 return {ref,url,identifier:shortcode};
}

/**
 * A date field gives `YYYY-MM-DD`. Stored as noon UTC rather than midnight, because midnight UTC
 * renders as the previous day in studio time and the owner would see the date move after saving it.
 */
export function normalisePublishedAt(raw:string|null|undefined):string|null{
 const value=(raw??'').trim();
 if(!value)return null;
 if(/^\d{4}-\d{2}-\d{2}$/.test(value)){const t=Date.parse(value+'T12:00:00.000Z');return Number.isNaN(t)?null:new Date(t).toISOString();}
 const parsed=Date.parse(value);
 return Number.isNaN(parsed)?null:new Date(parsed).toISOString();
}

/** True when at least one metric carries a number. A trial with none of them records nothing. */
export const hasAnyMetric=(m:Partial<TrialMetrics>)=>TRIAL_METRIC_KEYS.some(k=>typeof m[k]==='number');

/**
 * Which metrics are unknown, said in words, so a blank cell can never be read as a zero.
 *
 * Recomputed from the row on every write rather than appended to, so it cannot survive the metric
 * it described: once the owner enters the likes, the sentence that said likes were missing has to
 * go, and an accumulating reason string would keep it forever.
 */
export function trialMissingReason(m:Partial<TrialMetrics>):string|null{
 const absent=TRIAL_METRIC_KEYS.filter(k=>typeof m[k]!=='number');
 if(!absent.length)return null;
 return `Not entered yet: ${absent.map(k=>TRIAL_METRIC_LABELS[k].toLowerCase()).join(', ')}. Unknown, not zero.`;
}

/* --- Ordering ---------------------------------------------------------------- */

/**
 * Ranked by views, highest first. A trial with no view count yet sorts to the bottom rather than
 * to the top or to a zero: it has not been measured, so it has no position in a ranking by
 * measurement, and the page says so beside it.
 */
export function rankTrials(trials:Trial[]):Trial[]{
 return [...trials].sort((a,b)=>{
  if(a.views===null&&b.views===null)return Date.parse(b.published_at)-Date.parse(a.published_at);
  if(a.views===null)return 1;
  if(b.views===null)return -1;
  return b.views-a.views||Date.parse(b.published_at)-Date.parse(a.published_at);
 });
}

/** Headline counts for the panel. Every one of them counts rows, never metric values. */
export function trialSummary(trials:Trial[]){
 return {
  total:trials.length,
  measured:trials.filter(t=>t.views!==null).length,
  awaiting:trials.filter(t=>t.views===null).length,
  linked:trials.filter(t=>t.linked_post_id).length,
  // Deliberately null rather than 0 when nothing has a view count: "no trial has been measured"
  // and "every trial got zero views" are different facts and must not print the same.
  bestViews:trials.some(t=>t.views!==null)?Math.max(...trials.filter(t=>t.views!==null).map(t=>t.views as number)):null
 };
}

/* --- The comparison that is the point of the page ---------------------------- */

export type ComparisonBasis='theme'|'format';

export type ColdComparison={
 basis:ComparisonBasis;
 /** The theme or format being matched on, or null when the trial does not carry one. */
 label:string|null;
 platform:Platform;
 /** How many of your own normal posts matched. The median means nothing without it. */
 matched:number;
 /** Median views of those posts. Null when none of them carry a view count. */
 median:number|null;
 trialViews:number|null;
 /** trialViews / median, or null. A rough sense of scale across two audiences, not a score. */
 ratio:number|null;
 /** Why there is no comparison, when there is none. Null when the comparison stands. */
 unavailable:string|null;
 headline:string|null;
 ratioLabel:string|null;
};

/** The sentence that must appear beside every trial-to-post comparison on the page. */
export const COLD_AUDIENCE_CAVEAT='These two numbers are not the same measurement. A trial reel is shown only to accounts that do not follow you. Your normal posts reach your followers first. A trial on 5,000 views and a normal post on 5,000 views are different results, not equal ones, so read the comparison as a sense of scale and not as a score.';

/** What a trial reel is, in one sentence, for a reader who has never used the feature. */
export const TRIAL_EXPLAINER='A trial reel is shown only to accounts that do not follow you, and stays off your profile grid until you choose to share it. That is why it cannot be collected automatically and is typed in here by hand.';

/**
 * A trial set beside your own normal posts on the same theme or format.
 *
 * Three exclusions matter more than the arithmetic. Sponsored posts are out, because bought reach
 * says nothing about the idea. Example rows are out, because they are synthetic. And the post this
 * trial was later published as is out, because including it would compare the trial against itself
 * and quietly halve the distance between the two.
 */
export function coldComparison(trial:Trial,posts:Post[],basis:ComparisonBasis):ColdComparison{
 const platform=trial.platform;
 const label=basis==='theme'?trial.theme:trial.format_class;
 const base={basis,label,platform,trialViews:trial.views,matched:0,median:null,ratio:null,headline:null,ratioLabel:null};
 if(!label)return {...base,unavailable:basis==='theme'
  ?'No theme was recorded for this trial, so there is nothing to match it against. Add one above and the comparison appears.'
  :'No format was recorded for this trial, so there is nothing to match it against. Add one above and the comparison appears.'};
 const matches=posts.filter(p=>
  p.own&&!p.example&&!p.sponsored&&p.platform===platform&&p.id!==trial.linked_post_id&&
  (basis==='theme'?p.theme===label:p.format_class===label));
 const measured=matches.filter(p=>p.views!==null).map(p=>p.views as number);
 if(!measured.length)return {...base,matched:matches.length,unavailable:matches.length
  ?`Your own ${label} posts on ${platform} carry no view count, so there is no median to set this beside.`
  :`You have no collected ${platform} posts on ${label}, so there is nothing to set this beside yet.`};
 const mid=median(measured);
 const ratio=trial.views!==null&&mid!==null&&mid>0?trial.views/mid:null;
 const noun=basis==='theme'?'posts on this theme':'posts in this format';
 return {
  ...base,
  matched:measured.length,
  median:mid,
  ratio,
  unavailable:trial.views===null?'This trial has no view count entered yet, so only your own side of the comparison can be shown.':null,
  headline:trial.views===null
   ?`Your own ${platform} ${noun}: a median of ${num(mid)} views across ${measured.length} of them.`
   :`${num(trial.views)} views from people who do not follow you, beside a median of ${num(mid)} views across ${measured.length} of your own ${platform} ${noun}.`,
  ratioLabel:ratio===null?null:`${ratio.toFixed(2)}x the median of your own warm-audience ${noun}`
 };
}

/* --- The floors, and why they are the wrong ruler here ----------------------- */

export type WarmFloorNote={floor:number|null;multiple:number|null;sentence:string};

/**
 * Your supplied floor for a platform, and the trial's multiple of it.
 *
 * This is offered only behind an explicit disclosure and never computed into a verdict. The floors
 * in lib/model.ts were supplied from warm-audience posts, so measuring a cold-audience reel
 * against one compares two different populations. The multiple is shown because the owner asked
 * for it, labelled so it cannot be mistaken for the outlier maths the rest of the app runs.
 */
export function warmFloorNote(views:number|null,platform:Platform):WarmFloorNote{
 const floor=floors[platform]??null;
 if(floor===null)return {floor:null,multiple:null,sentence:`No floor was ever supplied for ${platform}, so there is no multiple to show and none is invented.`};
 const multiple=views===null?null:views/floor;
 const preamble=`The ${platform} floor of ${num(floor)} views is a warm-audience number: it was supplied from posts that went to your followers.`;
 if(multiple===null)return {floor,multiple:null,sentence:`${preamble} This trial has no view count entered yet, so there is no multiple to show.`};
 return {floor,multiple,sentence:`${preamble} A trial reel never reaches those followers, so ${multiple.toFixed(2)}x that floor compares two different audiences and overstates how much the two have in common. It is a rough marker, not the outlier test used elsewhere in this workspace.`};
}

/* --- Export ------------------------------------------------------------------ */

/**
 * One cell. A leading `=`, `+`, `-`, `@` or control character is prefixed with an apostrophe, so a
 * hook that opens with a dash cannot be evaluated as a formula when the VA opens the file.
 */
export function csvCell(value:unknown):string{
 let s=value==null?'Missing':String(value);
 if(/^[=+@\-\t\r]/.test(s))s="'"+s;
 return '"'+s.replaceAll('"','""')+'"';
}

export const TRIAL_CSV_COLUMNS=['id','platform','reel_ref','reel_url','published_at','views','likes','comments','shares','saves','hook','theme','format_class','note','missing_reason','linked_post_id','linked_at','created_at','updated_at'] as const;

/**
 * The CSV the VA is handed. A null metric prints `Missing`, matching the posts export, because a
 * blank cell in a spreadsheet invites someone to fill it with a zero. `missing_reason` travels
 * with the row so the reason is in the file rather than only on the screen.
 */
export function trialCsv(trials:Trial[]):string{
 const rows=rankTrials(trials).map(t=>TRIAL_CSV_COLUMNS.map(c=>csvCell((t as unknown as Record<string,unknown>)[c])).join(','));
 return [TRIAL_CSV_COLUMNS.join(','),...rows].join('\r\n');
}

/* --- Row shaping ------------------------------------------------------------- */

/** A D1 row, plus the linked post when the owner has explicitly attached one. */
export function toTrial(row:TrialRow,linked:LinkedPost|null=null):Trial{
 return {...row,platform:(TRIAL_PLATFORMS.includes(row.platform as Platform)?row.platform:'Instagram') as Platform,linked};
}

/** A short, sortable id. Not derived from the reel, so re-entering the same reel is never a merge. */
export const trialId=(now=new Date())=>'trial-'+now.toISOString().replace(/[-:.TZ]/g,'').slice(0,14)+'-'+Math.random().toString(36).slice(2,8);
