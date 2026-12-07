import {BASELINE_POSTS,median,priorBaselines,ratio as multipleOf} from './metrics.ts';
import {inZoneWindow} from './window.ts';
import {compact,num as count} from './format.ts';
export {median};
export type Platform = 'Instagram' | 'TikTok' | 'YouTube' | 'Facebook';
export type Account = {id:string; creator:string; handle:string; platform:Platform; tier:number; own:boolean; ideaOnly?:boolean; url:string|null};
const account=(creator:string,handle:string,platform:Platform,tier:number,own=false,url:string|null=null,ideaOnly=false):Account=>({id:`${creator}-${platform}`,creator,handle,platform,tier,own,url,ideaOnly});
export const accounts:Account[]=[
 // YOUR accounts. Replace `your_handle` with your real handle and edit the profile URLs. The saved Apify tasks that
 // collect them are named in config/sources.json (task_env), and the two files must list the same accounts.
 account('your_handle','your_handle','Instagram',0,true,'https://www.instagram.com/your_handle/'),account('your_handle','your_handle','TikTok',0,true,'https://www.tiktok.com/@your_handle'),account('your_handle','your_handle','YouTube',0,true,'https://www.youtube.com/@your_handle'),account('your_handle','your_handle','Facebook',0,true,'https://www.facebook.com/your_handle'),
 // COMPETITORS (the watchlist). These three are FAKE examples: delete them and add real creators. Tier 1 is scraped
 // daily, tier 2 only in the weekly pass (config/sources.json maps each account to its saved task).
 // tests/scrape-window.test.mjs keeps this list and config/sources.json in step.
 account('example_creator_one','example_creator_one','Instagram',1,false,'https://www.instagram.com/example_creator_one/'),account('example_creator_one','example_creator_one','TikTok',1),
 account('example_creator_two','example_creator_two','Instagram',1),account('example_creator_two','example_creator_two','TikTok',2),
 account('example_creator_three','example_creator_three','Instagram',2,false,'https://www.instagram.com/example_creator_three/'),
 // An idea-only source: studied for ideas, never remade (ideaOnly = the last argument).
 account('example_creator_four','example_creator_four','Instagram',1,false,null,true),
];
/**
 * Creators you took off the watchlist, by handle (the same as the creator name). Removing their accounts above stops collection, but their
 * stored posts outlive the accounts (nothing is ever deleted), so every list, ranking and recommendation drops them here too. The one entry is a fake example that tests/retired-creators.test.mjs relies on; replace it with your own retired handles.
 * Reads of one named post or account (the drawer, the film list, ingest) still find them.
 */
export const retiredCreators:readonly string[]=['example_retired_creator'];
const retiredSet=new Set(retiredCreators.map(c=>c.toLowerCase()));
export const isRetired=(creator:string|null|undefined)=>!!creator&&retiredSet.has(creator.toLowerCase());
/**
 * An account added through the dashboard rather than written into the list above.
 *
 * Same shape, same `<creator>-<Platform>` key, so nothing downstream can tell the two apart. The
 * list above stays the reviewed roster; this is what a registry row in D1 becomes at runtime, and
 * it is what makes an added competitor collect on the next sync instead of after a redeploy.
 */
export const competitorAccount=(creator:string,handle:string,platform:Platform,tier:number,url:string|null=null):Account=>account(creator,handle,platform,tier,false,url);
/** The static roster plus any runtime additions, with the reviewed entry winning a collision. */
export function mergeAccounts(extra:Account[]):Account[]{
 const known=new Set(accounts.map(a=>a.id));
 return [...accounts,...extra.filter(a=>!known.has(a.id))];
}
export const xWatch=['example_x_account_one','example_x_account_two','example_x_account_three'];
// One cue of a spoken transcript. `start`/`end` are seconds from the top of the video.
export type TranscriptSegment={start:number;end:number;text:string};
/** Which verified Apify transcript actor produced a script, or `manual` when a human pasted it. */
export type TranscriptSource='apify-instagram'|'apify-tiktok'|'manual';
export type Post={review_version?:number;id:string;account_id:string;platform:Platform;creator:string;own:boolean;published_at:string;url:string|null;views:number|null;likes:number|null;comments:number|null;saves:number|null;hook:string|null;hook_source:'caption'|'manual'|'transcript'|null;transcript:string|null;transcript_source:TranscriptSource|null;transcript_segments:TranscriptSegment[];format_class:string;cta_type:string|null;cta_keyword:string|null;theme:string|null;theme_tags:string[];human_reviewed:boolean;duration:number|null;on_screen:string|null;beats:string[];beats_source:'transcript'|'manual'|null;why:string|null;sponsored:boolean;sponsored_reason:string|null;missing_reason:string|null;example:boolean;baseline:number|null;baseline_n:number;views_vs_floor:number|null;is_outlier:boolean|null;observed_at:string;raw:unknown;jev?:import('./jev.ts').JevLabels|null};
export type QueueItem={post_id:string;status:string};
export type ScrapeRun={id:string;account_id:string;status:string;reason:string|null;started_at:string;posts_count:number};

// Sources: one row per collectable account. `enabled` gates the collector, `source_role` gates the UI.
export type SourceRole='own'|'competitor'|'idea_only';
export type SourceType='apify'|'yt-dlp';
export type Source={id:string;handle:string;platform:Platform;url:string|null;enabled:boolean;source_role:SourceRole;source_type:SourceType;config_enabled:boolean;last_tested_at:string|null;last_error:string|null;last_run_at:string|null;last_run_status:string|null;created_at:string;updated_at:string};
export const sourceRole=(a:Account):SourceRole=>a.own?'own':a.ideaOnly?'idea_only':'competitor';
/** Minutes since a timestamp, or null when it never ran. */
export const minutesSince=(iso:string|null|undefined,now=Date.now())=>iso?Math.max(0,Math.round((now-Date.parse(iso))/60000)):null;
/** How stale an automatic sync may get before /api/data kicks off a new one. */
export const SYNC_MAX_AGE_MINUTES=60;
/** True when the newest apify run is missing or older than SYNC_MAX_AGE_MINUTES. */
export function syncIsStale(sources:{source_type:string;enabled:boolean;last_run_at:string|null}[],now=Date.now()){
 const apify=sources.filter(s=>s.source_type==='apify'&&s.enabled);
 if(!apify.length)return false;
 const newest=apify.map(s=>s.last_run_at?Date.parse(s.last_run_at):0).reduce((a,b)=>Math.max(a,b),0);
 return newest===0||(now-newest)/60000>SYNC_MAX_AGE_MINUTES;
}
/** Apify hard-limit detection. Used to show "showing last good data" instead of blaming the source. */
export const cappedPattern=/limit|quota|402|capped|hard limit/i;
export const isCapped=(error:string|null|undefined)=>!!error&&cappedPattern.test(error);

// Performance floors and outlier thresholds. Own floors are supplied by the creator, not derived.
export const floorConfig={own_ig_floor_views:1200,own_tt_floor_plays:400,own_outlier_absolute:50000,outlier_multiple:3,competitor_baseline_posts:BASELINE_POSTS} as const;
export const floors:Partial<Record<Platform,number>>={Instagram:floorConfig.own_ig_floor_views,TikTok:floorConfig.own_tt_floor_plays};
export const formats=['talking head','screen','list','comment-gate','ranking','carousel','other','missing'];
export const ctaTypes=['keyword_comment','any_comment','link_in_bio','none'];
/**
 * Append a reason to whatever reason a row already carries, without repeating it. Reasons
 * accumulate from several passes, and re-running any of them must leave the same string.
 */
export function withReason(existing:string|null,reason:string):string{return !existing?reason:existing.includes(reason)?existing:`${existing}; ${reason}`;}
/** The inverse. A reason that stopped being true is removed rather than left to mislead. */
export function withoutReason(existing:string|null,reason:string):string|null{if(!existing)return null;const kept=existing.split('; ').filter(part=>part!==reason);return kept.length?kept.join('; '):null;}
/** Said on a post whose reach was bought, so the outlier question genuinely has no answer. */
export const sponsoredHold=(reason:string|null)=>`Outlier judgement withheld: reach was bought, so views say nothing about the hook. ${reason??'Paid partnership.'}`;
/** Mean that drops nulls entirely. Returns null when nothing was recorded, so "no data" never reads as 0. */
export function average(values:(number|null|undefined)[]):number|null{const present=values.filter((v):v is number=>typeof v==='number');return present.length?present.reduce((s,v)=>s+v,0)/present.length:null;}
/** Sum that drops nulls and returns null when nothing was recorded. */
export function total(values:(number|null|undefined)[]):number|null{const present=values.filter((v):v is number=>typeof v==='number');return present.length?present.reduce((s,v)=>s+v,0):null;}
const defaults=(p:Post):Post=>({...p,theme_tags:p.theme_tags??[],human_reviewed:p.human_reviewed??false,hook_source:p.hook_source??null,transcript:p.transcript??null,transcript_source:p.transcript_source??null,transcript_segments:p.transcript_segments??[],beats:p.beats??[],beats_source:p.beats_source??null,sponsored:p.sponsored??false,sponsored_reason:p.sponsored_reason??null});
/** What the prior median reads from a stored post. Example rows sit outside every account, so they never feed a real baseline. */
export const baselineInput=(p:{id:string;account_id:string;published_at:string;views:number|null;sponsored?:boolean;example?:boolean})=>({id:p.id,account:p.example?null:p.account_id,ts:Date.parse(p.published_at),views:p.views,sponsored:!!p.sponsored});
/**
 * The verdict baseline: a competitor post against its account's prior median (lib/metrics.ts), an own post against the
 * supplied platform floor (docs/REMAKE-RESEARCH-SPEC.md). The browser's "vs your baseline" trend for own posts is the prior
 * median instead; the two are different questions and are labelled apart.
 */
export function compute(posts:Post[]):Post[]{
 const priors=priorBaselines(posts,baselineInput);
 return posts.map((raw,i)=>{const p=defaults(raw);
 const prior=p.own||p.example?[]:priors[i].priors;
 // Own accounts measure against the supplied floor. Competitors need a full window of 12 prior posts before a median means anything.
 const baseline=p.own?floors[p.platform]??null:p.example?p.baseline:priors[i].median;
 const ratio=multipleOf(p.views,baseline);
 // A paid partnership is measured but not judged. false would claim we checked and it under-performed;
 // null is the truth, because bought reach makes the view count unreadable as a signal.
 const is_outlier=p.sponsored?null
  :p.views===null?null
  :p.own?(p.views>=floorConfig.own_outlier_absolute||(baseline!==null&&p.views>=baseline*floorConfig.outlier_multiple)?true:baseline===null?null:false)
  :ratio===null?null:ratio>=floorConfig.outlier_multiple;
 const missing_reason=p.sponsored?withReason(p.missing_reason,sponsoredHold(p.sponsored_reason)):p.missing_reason;
 return {...p,baseline,baseline_n:p.own?0:p.example?p.baseline_n:prior.length,views_vs_floor:ratio,is_outlier,missing_reason};
});}
/** Test fixture only. The dashboard never renders example data. */
export function examples():Post[]{const date=(days:number)=>new Date(Date.now()-days*86400000).toISOString();const common={platform:'Instagram' as Platform,url:null,format_class:'screen',theme:'Claude workflows',theme_tags:['claude','workflows'],human_reviewed:false,hook_source:'manual' as const,beats_source:'manual' as const,sponsored:false,sponsored_reason:null,cta_type:'keyword_comment',cta_keyword:'WORKFLOW',saves:null,missing_reason:'EXAMPLE DATA. Synthetic metrics and hook. No real source URL.',example:true,transcript:null,transcript_source:null,transcript_segments:[],observed_at:date(0),raw:{example:true},baseline:null,baseline_n:0,views_vs_floor:null,is_outlier:null};return compute([
 {...common,id:'example-own',account_id:'your_handle-Instagram',creator:'your_handle',own:true,published_at:date(2),views:4800,likes:240,comments:18,saves:85,hook:'Three steps to organize a project with Claude.',duration:38,on_screen:'Workflow steps, then the finished result',beats:['Introduce the workflow','Show three steps','Reveal the result','Ask for a comment'],why:'Example analysis: the steps are clear, but the result arrives late.'},
 {...common,id:'example-competitor',account_id:'example-creator-Instagram',creator:'Example creator',own:false,published_at:date(1),views:18600,likes:930,comments:164,hook:'This Claude workflow organizes a project in three steps.',duration:24,on_screen:'Finished result first, then three numbered steps',beats:['Show the finished result','Introduce the workflow','Show three steps','Ask for WORKFLOW'],why:'Example hypothesis: an immediate result and a specific comment keyword give viewers a reason to stay and respond.',baseline:5000,baseline_n:12}
]);}
/** Published in the last `days` studio time calendar days and not in the future (lib/window.ts). */
export const inWindow=(p:{published_at:string},days:number,now:Date=new Date())=>inZoneWindow(p.published_at,days,now);
/** Null renders as an em dash everywhere. A missing metric is never shown as 0. */
export const num=(n:number|null|undefined)=>typeof n==='number'&&Math.abs(n)>=10000?compact(n):count(n);
