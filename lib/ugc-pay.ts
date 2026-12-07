import payConfig from '../config/ugc-pay.json';
import overrideConfig from '../config/ugc-post-overrides.json';
import type {UgcPost} from './ugc-model';
import {compact,usd} from './format.ts';
import {videoKey} from './cross-posts.ts';
/** Where a stored caption is cut, and the rule that says two captions are one video, live with the cross-post grouping that shares them. */
export {CAPTION_LIMIT} from './cross-posts.ts';

/**
 * What each UGC post should earn under its client's terms (config/ugc-pay.json), and what has been
 * received. Pure, so the page and the tests share it. Every number here is an estimate from the
 * views the dashboard can see; the page labels it "est." and never presents it as an invoice.
 *
 * One rule holds for every client: a video below its minimum earns $0 and does not qualify. Only a
 * video at or over the minimum earns base + CPM + bonus. Unknown views stay null, never 0. A rate counts
 * only from a signed contract: a client without one has no numbers here,
 * reads "No written rate yet" and earns nothing.
 *
 * Two amounts come out of every estimate. `est` is projected: what the current views would earn.
 * `payable` is the part this dashboard can actually verify: the post is still inside its paid view
 * window (so its current views are in-window views), it cannot be an unpaid Instagram Trial Reel, and
 * the agreement is signed. Everything else stays projected, never presented as owed.
 */
export type Tier={views:number;usd:number};
export type PayTerms={
 /** "best platform": one video cross-posted is paid once, on its best platform's views. */
 measure?:'per platform post'|'best platform';
 min_views?:number|null;
 /** The minimum exists but its number is not known yet: nothing is estimated until it is. */
 min_tbd?:boolean;
 /** Every listed platform of the same video must reach its number. Keys are platform names. */
 platform_minimums?:Record<string,number>|null;
 base_usd?:number|null;
 /** The base for a video is the step reached by the client's best earlier video. */
 base_steps?:{after_views:number;base_usd:number}[]|null;
 usd_per_1k?:number|null;
 /** A CPM is agreed but its rate is not known: shown, never counted. */
 cpm_tbd?:boolean;
 /** The single highest tier reached is added on top of base; tiers do not stack. */
 bonus_tiers?:Tier[]|null;
 /** usd per full extra million views past `views`, up to `until` views when the contract stops it. */
 extra_per_million_after?:{views:number;usd:number;until?:number}|null;
 /**
  * A fixed amount per delivery cycle instead of per video: every platform post in a crosspost
  * group that clears the minimum earns retainer / (target x platforms) until its platform reaches the
  * target, so extra posts on one platform never fill another. Cycles count posts from `start`.
  */
 retainer_cycle?:{retainer_usd:number;per_platform_target:number;platforms:string[];start:string}|null;
 /** The pay is the single tier reached, with no base. */
 tiers_replace?:Tier[]|null;
 view_window_days?:number|null;
 /** Views past this count for nothing. */
 views_cap?:number|null;
 /** One video never earns more than this, base included, across all its platforms. */
 max_usd_per_video?:number|null;
 /** A lower tier for videos without talking. Used only for posts marked in the overrides; unmarked posts show the range. */
 low_effort_tiers?:Tier[]|null;
 /** Instagram Trial Reels pay $0 under this contract; the dashboard cannot tell one apart, so an IG post stays projected unless marked. */
 trial_reels_unpaid?:boolean;
 /** Set while the agreement is not signed by both sides (a preview agreement): shown as a chip, and nothing counts as payable. */
 agreement_unsigned?:string;
 pending?:string[];
 /** Replaces the generated line when the written terms are too partial to model (Client D's contract title). */
 label?:string;
 status?:'Active'|'Trial'|'Held';
 reported?:Reported;
 confirmed:boolean;source:string};
/**
 * What the client's own tracker (the platform) says it has calculated, copied by hand from the app. The
 * real figure, where ours is only an estimate, but not money received: never a payment, never in Received.
 */
export type Reported={source:string;as_of:string;earned_usd:number|null;pending_usd:number|null;views:number|null};
const asOf=(d:string)=>new Date(d+'T12:00:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
/** "the platform: $55 earned · pending not reported (Oct 8)": a figure the app did not show stays unknown, never $0. */
export function reportedLabel(r:Reported):string{
 const part=(v:number|null,what:string)=>v!=null?`${money(v)} ${what}`:`${what} not reported`;
 return `${r.source}: ${part(r.earned_usd,'earned')} · ${part(r.pending_usd,'pending')} (${asOf(r.as_of)})`;
}
export type ReportedTotal={source:string;earned:number;pending:number;as_of:string;clients:number;earned_missing:string[];pending_missing:string[]};
/** Headline sum per tracker over the clients shown, naming every client whose figure was not reported. */
export function reportedTotals(list:{name:string;reported?:Reported}[]):ReportedTotal[]{
 const by=new Map<string,ReportedTotal>();
 for(const {name,reported:r} of list){if(!r)continue;const t=by.get(r.source)??{source:r.source,earned:0,pending:0,as_of:r.as_of,clients:0,earned_missing:[],pending_missing:[]};
  t.clients++;
  if(r.earned_usd==null)t.earned_missing.push(name);else t.earned=cents(t.earned+r.earned_usd);
  if(r.pending_usd==null)t.pending_missing.push(name);else t.pending=cents(t.pending+r.pending_usd);
  if(r.as_of<t.as_of)t.as_of=r.as_of;by.set(r.source,t);}
 return [...by.values()];
}
/** Sums only what was reported, and says which clients' figures are missing rather than counting them as $0. */
export function reportedHeadline(t:ReportedTotal):string{
 const part=(v:number,missing:string[],what:string)=>missing.length===t.clients?`${what} not reported`:`${money(v)} ${what}${missing.length?` (not reported for ${missing.join(', ')})`:''}`;
 return `${t.source} reported ${part(t.earned,t.earned_missing,'earned')} + ${part(t.pending,t.pending_missing,'pending')} on ${asOf(t.as_of)}, not a live feed`;
}
export const payTermsByClient=(payConfig as unknown as {clients:Record<string,PayTerms>}).clients;
const NO_RATE='No written rate yet';
const UNSET:PayTerms={confirmed:false,source:NO_RATE};
export const termsFor=(client:string):PayTerms=>payTermsByClient[client]??UNSET;
const isSet=(t:PayTerms)=>t.base_usd!=null||t.usd_per_1k!=null||!!t.tiers_replace?.length||!!t.retainer_cycle;

/** $150 and $4.50; unknown is a dash. The app's one money formatter (lib/format.ts). */
export const money=(n:number|null)=>usd(n);
/** 1500 -> "1.5k", 5000000 -> "5M": view counts as people say them. */
const short=(n:number)=>compact(n);
const PLATFORM_SHORT:Record<string,string>={instagram:'IG',tiktok:'TikTok',youtube:'YT',facebook:'FB'};
const PLATFORM_NAME:Record<string,string>={instagram:'Instagram',tiktok:'TikTok',youtube:'YouTube',facebook:'Facebook'};
const sorted=(tiers:Tier[]|null|undefined)=>[...(tiers??[])].sort((a,b)=>a.views-b.views);

/** The terms in one short line, for the client header. Open questions live in `pending`, not here. */
export function termsLabel(t:PayTerms):string{
 if(t.label)return t.label;
 if(!isSet(t))return NO_RATE;
 const day=t.view_window_days!=null?` (day ${t.view_window_days})`:'';
 const rc=t.retainer_cycle;
 if(rc){
  const first=sorted(t.bonus_tiers)[0];
  return `${usd(rc.retainer_usd)} per ${rc.per_platform_target*rc.platforms.length} posts (${rc.per_platform_target} per platform)${t.min_views?` at ${short(t.min_views)}+ views`:''}${first?`, bonuses from ${usd(first.usd)} at ${short(first.views)}`:''}`;
 }
 if(t.tiers_replace?.length){
  const paid=sorted(t.tiers_replace).filter(x=>x.usd>0),first=paid[0],last=paid.at(-1)!;
  return `${usd(first.usd)} at ${short(first.views)} views, up to ${usd(last.usd)} at ${short(last.views)}${day}`;
 }
 const cpm=t.cpm_tbd?' + CPM':t.usd_per_1k!=null?` + ${usd(t.usd_per_1k)} CPM`:'';
 const kind=cpm||(t.bonus_tiers?.length||t.base_steps?.length?' base':' per video');
 const plats=Object.entries(t.platform_minimums??{});
 const min=t.min_tbd?', minimum TBD':plats.length?` at ${plats.map(([p,n])=>`${short(n)} ${PLATFORM_SHORT[p.toLowerCase()]??p}`).join(' + ')} views`:t.min_views?` at ${short(t.min_views)}+ views`:'';
 const steps=t.base_steps?.length?` (rises to ${usd(Math.max(...t.base_steps.map(s=>s.base_usd)))})`:'';
 const bonus=t.bonus_tiers?.length?`, bonuses from ${short(sorted(t.bonus_tiers)[0].views)}`:'';
 const max=t.max_usd_per_video!=null?`, max ${usd(t.max_usd_per_video)}`:'';
 return `${usd(t.base_usd??0)}${kind}${min}${steps}${bonus}${max}${day}`;
}

/**
 * est: projected USD, null when the views are unknown (never 0 for "we cannot tell"). qualifies: meets the
 * bar on current views. payable: the verified part of est (see the top of this file), with `unverified`
 * saying why the rest is only projected. high: the top of a range when the rate depends on something not
 * recorded (talking vs no-talking); est is then the low end.
 */
export type PostEstimate={est:number|null;qualifies:boolean|null;note:string|null;payable?:number|null;unverified?:string|null;high?:number|null;
 /** Which video the post belongs to: every copy of one crossposted video shares it, so a payment can be matched to the video. */
 group?:string};
/** Facts recorded by hand about posts the scrape cannot see (config/ugc-post-overrides.json). */
export type PostOverrides={groups?:string[][];talking?:Record<string,boolean>;trial_reel?:Record<string,boolean>};
export const postOverrides=overrideConfig as unknown as PostOverrides;
const cents=(n:number)=>Math.round(n*100)/100;
type PayPost=Pick<UgcPost,'id'|'views'|'published_at'|'caption'>&{account_id?:string;views_observed_at?:string|null};

/** One post on its own, as if it were the client's only post. */
export function estimatePost(post:Pick<UgcPost,'views'|'published_at'>&Partial<PayPost>,t:PayTerms,now=new Date(),overrides:PostOverrides={}):PostEstimate{
 return estimateClient([{caption:null,...post,id:post.id??'post'}],t,now,overrides).get(post.id??'post')!;
}

/** Account ids are "<platform>-<handle>", so the platform is the prefix. */
const platformOf=(p:PayPost)=>(p.account_id??'').split('-')[0].toLowerCase();
const highest=(tiers:Tier[]|null|undefined,v:number)=>sorted(tiers).filter(x=>v>=x.views).at(-1)?.usd??0;
const extraMillions=(t:PayTerms,v:number)=>{const x=t.extra_per_million_after;return x&&v>=x.views?Math.floor((Math.min(v,x.until??Infinity)-x.views)/1e6)*x.usd:0;};

/**
 * One video's posts, for "best platform" terms. A group recorded by hand in the overrides always wins.
 * Otherwise a post joins a group only with the same full caption, within two days, and on a platform the
 * group does not have yet: two posts on one platform are always two videos. A captionless post stays alone.
 */
function groupVideos(posts:PayPost[],t:PayTerms,overrides:PostOverrides):PayPost[][]{
 if(t.measure!=='best platform')return posts.map(p=>[p]);
 const byId=new Map(posts.map(p=>[p.id,p])),manual=new Set<string>(),groups:PayPost[][]=[];
 for(const ids of overrides.groups??[]){const g=ids.map(id=>byId.get(id)).filter((p):p is PayPost=>!!p&&!manual.has(p.id));for(const p of g)manual.add(p.id);if(g.length)groups.push(g);}
 const auto:PayPost[][]=[];
 for(const p of [...posts].sort((a,b)=>Date.parse(a.published_at)-Date.parse(b.published_at))){
  if(manual.has(p.id))continue;
  const key=videoKey(p);if(!key){auto.push([p]);continue;}
  const g=auto.find(g=>videoKey(g[0])===key&&!g.some(o=>platformOf(o)===platformOf(p))&&Math.abs(Date.parse(g[0].published_at)-Date.parse(p.published_at))<=2*86400000);
  if(g)g.push(p);else auto.push([p]);
 }
 return [...groups,...auto];
}

/**
 * Days from posting to the read the stored views came from. A count read inside the paid window is a
 * verified lower bound on the in-window views even when the post is past its deadline today.
 */
const readDay=(p:PayPost,now:Date)=>(Date.parse(p.views_observed_at??now.toISOString())-Date.parse(p.published_at))/86400000;
const pastWindow=(p:PayPost,t:PayTerms,now:Date)=>t.view_window_days!=null&&readDay(p,now)>t.view_window_days;
const best=(g:PayPost[])=>g.filter(p=>p.views!==null).reduce<PayPost|null>((b,p)=>!b||p.views!>b.views!?p:b,null);
const start=(g:PayPost[])=>Math.min(...g.map(p=>Date.parse(p.published_at)));
/** Why a paid post's amount is only projected, or null when the dashboard can verify it. */
function unverifiedReason(top:PayPost,t:PayTerms,now:Date,overrides:PostOverrides):string|null{
 if(t.agreement_unsigned)return t.agreement_unsigned;
 if(pastWindow(top,t,now))return `Past day ${t.view_window_days}: the views at the deadline are not stored, only a later total`;
 if(t.trial_reels_unpaid&&platformOf(top)==='instagram'&&overrides.trial_reel?.[top.id]!==false)return 'Could be an Instagram Trial Reel, which pays $0';
 return null;
}
const verify=(e:PostEstimate,top:PayPost,t:PayTerms,now:Date,overrides:PostOverrides):PostEstimate=>{
 if(e.est===null)return {...e,payable:null,unverified:null};
 if(!e.est)return {...e,payable:0,unverified:null};
 const why=unverifiedReason(top,t,now,overrides);
 return {...e,payable:why?0:e.est,unverified:why};
};
const windowNoteFor=(p:PayPost,t:PayTerms,now:Date)=>pastWindow(p,t,now)?`Includes views after day ${t.view_window_days}; only the first ${t.view_window_days} days are paid`:null;
const say=(...n:(string|null)[])=>n.filter(Boolean).join('; ')||null;

export type CycleProgress={cycle:number;counts:Record<string,number>;target:number;retainer_usd:number;earned:number;bonuses:number};
/**
 * Walks a retainer client's crosspost groups oldest first, crediting each platform post toward the
 * current cycle until its platform hits the target. A cycle closes once every platform is full, and
 * credit restarts at 0 for the next one. Bonuses are per group, on its best platform, single tier.
 */
function retainerRun(posts:PayPost[],t:PayTerms,now:Date,overrides:PostOverrides):{estimates:Map<string,PostEstimate>;progress:CycleProgress}{
 const rc=t.retainer_cycle!,share=rc.retainer_usd/(rc.per_platform_target*rc.platforms.length),from=Date.parse(rc.start);
 const fresh=()=>Object.fromEntries(rc.platforms.map(p=>[p,0])) as Record<string,number>;
 const out=new Map<string,PostEstimate>();let cycle=1,counts=fresh(),bonuses=0;
 for(const g of groupVideos(posts,t,overrides).sort((a,b)=>start(a)-start(b))){
  if(start(g)<from){for(const p of g)out.set(p.id,{est:0,qualifies:false,note:`Before the contract term (${asOf(rc.start)})`});continue;}
  const top=best(g);
  if(!top){for(const p of g)out.set(p.id,{est:null,qualifies:null,note:'No view count, so no estimate'});continue;}
  const windowNote=windowNoteFor(top,t,now);
  if(t.min_views!=null&&top.views!<t.min_views){for(const p of g)out.set(p.id,{est:0,qualifies:false,note:say(`Group below the ${short(t.min_views)}-view minimum, so it does not count toward delivery`,windowNote)});continue;}
  const bonus=highest(t.bonus_tiers,top.views!);bonuses+=bonus;
  for(const p of [...g].sort((a,b)=>Date.parse(a.published_at)-Date.parse(b.published_at))){
   const plat=platformOf(p);let part=0,note:string|null=null;
   if(!rc.platforms.includes(plat))note='Platform not part of the cycle';
   else if(counts[plat]>=rc.per_platform_target)note=`${PLATFORM_NAME[plat]??plat} target of ${rc.per_platform_target} already met in cycle ${cycle}`;
   else{counts[plat]++;part=share;}
   const extra=p===top?bonus:0,est=cents(part+extra);
   out.set(p.id,verify({est,qualifies:est>0,note:say(note,extra?`Includes the group's ${usd(extra)} view bonus`:null,p===top?windowNote:null)},top,t,now,overrides));
  }
  if(rc.platforms.every(p=>counts[p]>=rc.per_platform_target)){cycle++;counts=fresh();}
 }
 return {estimates:out,progress:{cycle,counts,target:rc.per_platform_target,retainer_usd:rc.retainer_usd,earned:cents(rc.platforms.reduce((n,p)=>n+counts[p],0)*share),bonuses}};
}
/**
 * Current cycle for a retainer client, or null for any other terms. Pass the client's whole delivery
 * history since the contract start, never a filtered view: a cycle completed earlier changes which
 * cycle the newest posts belong to.
 */
export const retainerProgress=(posts:PayPost[],t:PayTerms,now=new Date(),overrides:PostOverrides=postOverrides):CycleProgress|null=>t.retainer_cycle&&isSet(t)?retainerRun(posts,t,now,overrides).progress:null;
/** "Cycle 1: IG 3/30 · TT 3/30 · FB 0/30 · YT 0/30, $3.00 of $60 earned". */
export function progressLabel(c:CycleProgress):string{
 const parts=Object.entries(c.counts).map(([p,n])=>`${p==='tiktok'?'TT':PLATFORM_SHORT[p]??p} ${n}/${c.target}`).join(' · ');
 return `Cycle ${c.cycle}: ${parts}, $${c.earned.toFixed(2)} of ${usd(c.retainer_usd)} earned${c.bonuses?` + ${money(c.bonuses)} in view bonuses`:''}`;
}

/**
 * Estimates for every post of one client. Give it the client's full history on every platform: what a
 * crossposted video earns depends on all its copies, so a platform or date filter is applied to the
 * result, never to this input. With measure "best platform" a video is paid once on its best copy;
 * the other copies estimate 0 and say why.
 */
const stampGroups=(out:Map<string,PostEstimate>,groups:PayPost[][])=>{
 for(const g of groups){const key=g.map(p=>p.id).sort()[0];for(const p of g){const e=out.get(p.id);if(e)out.set(p.id,{...e,group:key});}}
 return out;
};

export function estimateClient(posts:PayPost[],t:PayTerms,now=new Date(),overrides:PostOverrides=postOverrides):Map<string,PostEstimate>{
 const out=new Map<string,PostEstimate>();
 if(!isSet(t)){for(const p of posts)out.set(p.id,{est:null,qualifies:null,note:NO_RATE});return out;}
 if(t.min_tbd){for(const p of posts)out.set(p.id,{est:null,qualifies:null,note:'Minimum views not set yet'});return out;}
 if(t.retainer_cycle)return stampGroups(retainerRun(posts,t,now,overrides).estimates,groupVideos(posts,t,overrides));
 const groups=groupVideos(posts,t,overrides);
 for(const g of groups){
  // A copy marked as a Trial Reel pays $0 for certain, so it never stands in as the video's best copy.
  const trial=(p:PayPost)=>!!t.trial_reels_unpaid&&overrides.trial_reel?.[p.id]===true;
  for(const p of g)if(trial(p))out.set(p.id,{est:0,qualifies:false,note:'Instagram Trial Reel: pays $0',payable:0,unverified:null});
  const copies=g.filter(p=>!trial(p)),top=best(copies);
  if(!top){for(const p of copies)out.set(p.id,{est:null,qualifies:null,note:'No view count, so no estimate'});continue;}
  for(const p of copies)if(p!==top)out.set(p.id,{est:0,qualifies:false,note:'Paid once, on the platform where this video did best',payable:0,unverified:null});
  const earlier=()=>{
   // Only earlier videos raise the base, and only the ones in view here, so a step reached before the window is missed.
   const before=groups.filter(o=>o!==g&&start(o)<start(g)).map(o=>best(o)?.views??0);
   return before.length?Math.max(...before):0;
  };
  const projected=verify(estimateVideo(copies,top,t,now,overrides,earlier),top,t,now,overrides);
  out.set(top.id,projected);
  // Projected follows the best copy overall; payable follows the best copy this dashboard can verify.
  // When the best copy is unverifiable (a possible Trial Reel, a late read), a verifiable copy still pays.
  const sure=projected.unverified?best(copies.filter(p=>p!==top&&!unverifiedReason(p,t,now,overrides))):null;
  if(sure){
   const e=estimateVideo(copies,sure,t,now,overrides,earlier),name=PLATFORM_NAME[platformOf(sure)]??'other';
   if(e.est){
    out.set(sure.id,{...out.get(sure.id)!,payable:e.est,note:`Verified payable from this ${name} copy; the projected amount is counted on the best copy`});
    out.set(top.id,{...projected,unverified:`${projected.unverified}; the ${name} copy's ${usd(e.est)} is counted as verified payable instead`});
   }
  }
 }
 return stampGroups(out,groups);
}

function estimateVideo(g:PayPost[],top:PayPost,t:PayTerms,now:Date,overrides:PostOverrides,bestEarlier:()=>number):PostEstimate{
 const v=Math.min(top.views!,t.views_cap??Infinity);
 const capped=(n:number)=>Math.min(n,t.max_usd_per_video??Infinity);
 // Only the latest read is stored, so views after the paid window cannot be taken out; say so.
 const windowNote=windowNoteFor(top,t,now);
 const say=(...n:(string|null)[])=>n.filter(Boolean).join('; ')||null;
 if(t.tiers_replace?.length){
  const pay=(tiers:Tier[])=>capped(highest(tiers,v)+(highest(tiers,v)>0?extraMillions(t,v):0));
  const est=pay(t.tiers_replace);
  const below=est>0?null:`Below ${short(sorted(t.tiers_replace).find(x=>x.usd>0)!.views)} views`;
  if(t.low_effort_tiers?.length&&est>0){
   // The lower tier pays videos without talking. Unrecorded means unknown, so show the range, not the higher rate.
   const talking=overrides.talking?.[top.id],low=pay(t.low_effort_tiers);
   if(talking===false)return {est:low,qualifies:low>0,note:say('No-talking video: low tier',windowNote)};
   if(talking===undefined)return {est:low,high:est,qualifies:true,note:say(`Talking or not is not recorded: ${usd(low)} without talking, ${usd(est)} with`,windowNote)};
  }
  return {est,qualifies:est>0,note:say(below,windowNote)};
 }
 if(t.min_views!=null&&v<t.min_views)return {est:0,qualifies:false,note:say(`Below the ${short(t.min_views)}-view minimum`,windowNote)};
 for(const [platform,need] of Object.entries(t.platform_minimums??{})){
  const on=g.filter(p=>platformOf(p)===platform.toLowerCase()),name=PLATFORM_NAME[platform.toLowerCase()]??platform;
  if(on.length&&on.every(p=>p.views===null))return {est:null,qualifies:null,note:`No ${name} view count, so no estimate`};
  if(!on.some(p=>p.views!==null&&p.views>=need))return {est:0,qualifies:false,note:say(`Needs ${short(need)} ${name} views too`,windowNote)};
 }
 let base=t.base_usd??0;
 if(t.base_steps?.length){const earlier=bestEarlier();for(const s of t.base_steps)if(earlier>=s.after_views&&s.base_usd>base)base=s.base_usd;}
 const cpm=t.cpm_tbd?0:v/1000*(t.usd_per_1k??0);
 const bonus=highest(t.bonus_tiers,v)+extraMillions(t,v);
 return {est:cents(capped(base+cpm+bonus)),qualifies:true,note:say(t.cpm_tbd?'CPM not counted until its rate is known':null,windowNote)};
}

export type UgcPayment={id:string;client:string;paid_on:string;amount_usd:number;amount_cad:number|null;note:string|null;post_ids:string[];created_at:string};
export type Money={earned:number|null;high:number|null;payable:number|null;received:number;owed:number|null;qualifying:number;unlinked:number};
export type Allocation={byPost:Map<string,number>;unresolved:number};
/**
 * How much of the logged payments went to each video. A payment covers videos, not posts: the ids it
 * lists are mapped to their crosspost groups, each group takes a share in proportion to what it was
 * projected to earn (evenly when none was), and inside a group the share pays off the copies that
 * carry verified payable first, then the best copy. So $58 linked to an unverifiable IG copy and its
 * verified TikTok copy clears the TikTok copy's $58.
 *
 * A listed id with no estimate here (a post outside what was loaded), or a loaded video whose estimate
 * is unknown (est null), cannot be valued. It still takes
 * an average share, which stays `unresolved` instead of landing on the videos that are known, so a
 * payment split across a missing video never makes the visible one look fully paid.
 */
export function allocatePayments(payments:Pick<UgcPayment,'amount_usd'|'post_ids'>[],estimates:Map<string,PostEstimate>):Allocation{
 const byPost=new Map<string,number>();let unresolved=0;
 const members=new Map<string,string[]>();
 for(const [id,e] of estimates){const k=e.group??id;members.set(k,[...(members.get(k)??[]),id]);}
 for(const p of payments){
  const ids=[...new Set(p.post_ids??[])];if(!ids.length)continue;
  // A loaded video whose value is unknown (no view count, no rate) cannot be weighed either, so it is
  // treated like a missing one: its share stays unresolved instead of moving onto the valued videos.
  const linked=[...new Set(ids.filter(id=>estimates.has(id)).map(id=>estimates.get(id)!.group??id))];
  const valued=(k:string)=>(members.get(k)??[k]).some(id=>estimates.get(id)?.est!=null);
  const keys=linked.filter(valued),missing=ids.filter(id=>!estimates.has(id)).length+linked.length-keys.length;
  const value=(k:string)=>{const ms=members.get(k)??[k];return Math.max(ms.reduce((s,id)=>s+Math.max(0,estimates.get(id)?.est??0),0),ms.reduce((s,id)=>s+Math.max(0,estimates.get(id)?.payable??0),0));};
  const w=keys.map(value),known=w.reduce((a,b)=>a+b,0);
  const each=known?known/keys.length:1,weights=known?w:keys.map(()=>1),total=weights.reduce((a,b)=>a+b,0)+missing*each;
  unresolved+=total?p.amount_usd*missing*each/total:0;
  keys.forEach((k,i)=>{
   let left=total?p.amount_usd*weights[i]/total:0;
   const ms=members.get(k)??[k];
   for(const id of ms){const e=estimates.get(id)!,room=Math.max(0,(e.payable??0)-(byPost.get(id)??0));const take=Math.min(room,left);if(take>0){byPost.set(id,(byPost.get(id)??0)+take);left-=take;}}
   if(left>0){const top=ms.reduce((b,id)=>(estimates.get(id)?.est??0)>(estimates.get(b)?.est??0)?id:b,ms[0]);byPost.set(top,(byPost.get(top)??0)+left);}
  });
 }
 return {byPost,unresolved:cents(unresolved)};
}
/**
 * Projected (`earned`) and verified payable over the given posts, received over the given payments,
 * and what looks owed. Owed is matched by video, not by date: each video's verified payable less what
 * logged payments allocated to it, never below zero for that video. A payment logged without videos
 * cannot be matched to anything, so it is counted in `unlinked` and never netted.
 */
export function moneyFor(estimates:(PostEstimate&{id?:string})[],payments:Pick<UgcPayment,'amount_usd'|'post_ids'>[],allocated:Map<string,number>=allocatePayments(payments,new Map(estimates.filter(e=>e.id).map(e=>[e.id!,e]))).byPost):Money{
 const known=estimates.filter(e=>e.est!==null);
 const sum=(f:(e:PostEstimate&{id?:string})=>number)=>known.length?cents(known.reduce((s,e)=>s+f(e),0)):null;
 const earned=sum(e=>e.est!),payable=sum(e=>e.payable??0);
 const high=known.some(e=>e.high!=null)?sum(e=>e.high??e.est!):null;
 const received=cents(payments.reduce((s,p)=>s+p.amount_usd,0));
 const owed=sum(e=>Math.max(0,(e.payable??0)-(e.id?allocated.get(e.id)??0:0)));
 return {earned,high,payable,received,owed,qualifying:estimates.filter(e=>e.qualifies).length,unlinked:payments.filter(p=>!p.post_ids?.length).length};
}
