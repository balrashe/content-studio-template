/**
 * The format radar (the New formats tab): the pure rules. Which swept Short or Reel makes the shortlist, how
 * an account's usual is measured, when a spike counts as "not consistently viral", the format gate (what the default
 * list shows, what waits behind "not confirmed", what is left out), the format key, how a reel reads against its
 * account (thin baseline, "100x+", other big reels), the breakout order and "Formats catching on". Imports nothing that
 * touches the network or D1, so the Worker, the page and plain Node tests all run the same rules.
 */
import {measured,median,ratio,BASELINE_POSTS} from './metrics.ts';
import type {FormatDescription} from './format-describe.ts';
import type {ProductionPick} from './production-formats.ts';

export type FormatsRules={
 shortlist:{min_views:number;min_views_per_hour:number;max:number};
 account_check:{max_channels:number;recent_uploads:number;min_prior_posts:number;settled_hours:number};
 viral_rule:{min_multiple:number;max_prior_share:number};
 /** The "Formats catching on" rule: a format on this many different accounts inside this many days. */
 badges:{catching_on_channels:number;catching_on_days:number};
};

export type FormatsPlatform='YouTube'|'Instagram';
/**
 * A swept Short or Reel as stored. `views` null is a hidden count, never zero. `platform` is absent on
 * rows stored before Instagram was a source, and absent means YouTube. The Instagram-only fields
 * (lib/formats-instagram.ts): `likes` null is a hidden like count, `paid_partnership` is Instagram's own
 * flag or a disclosure in the caption, `views_field` names the scraper field the view count came from.
 */
export type SweepVideo={id:string;url:string;title:string;description:string|null;channel_id:string;channel:string;published_at:string;
 views:number|null;comments:number|null;duration:number|null;thumbnail:string|null;query:string;first_seen_at:string;last_seen_at:string;account:AccountCheck|null;
 platform?:FormatsPlatform;likes?:number|null;paid_partnership?:boolean;views_field?:string|null;
 /** Instagram's numeric media id when the scraper gave one: the id a collected post of the same reel has. */
 media_id?:string|null;
 /** The caption's language (lib/formats-instagram.ts captionLanguage); null: too short to judge. Absent on YouTube rows. */
 language?:string|null;
 /**
  * Free signals the format gate reads (Instagram only; absent on rows stored before the field existed): the reel's hashtags,
  * its sound (a trending song with no original audio suggests nobody is talking) and your display name.
  */
 hashtags?:string[];audio?:{original:boolean|null;song:string|null;artist:string|null}|null;owner_name?:string|null};
/** `paid` marks a paid partnership: its views say what the sponsor bought, so it never sets a usual. */
export type RecentShort={id:string;published_at:string;views:number|null;paid?:boolean};
export const platformOf=(v:{platform?:FormatsPlatform}):FormatsPlatform=>v.platform??'YouTube';
/**
 * Speed against the platform's own shortlist floor, so a Reel and a Short can be put in one order: 2 means
 * twice the views an hour its platform asks of a candidate. Raw views an hour would always put YouTube
 * first, because its floor is four times Instagram's. Null when the count is hidden.
 */
export const paceOf=(v:SweepVideo,floors:Record<FormatsPlatform,number>,now:Date):number|null=>{const p=perHour(v.views,v.published_at,now);return p===null?null:p/Math.max(1,floors[platformOf(v)]);};
/**
 * The order the capped label calls take videos in: each platform's fastest first, the platforms taking
 * turns, Instagram first. One platform's faster floor then cannot use the whole cap before the other is
 * asked about at all.
 */
export function takeTurns<T extends {platform?:FormatsPlatform}>(sorted:T[]):T[]{
 const ig=sorted.filter(v=>platformOf(v)==='Instagram'),yt=sorted.filter(v=>platformOf(v)==='YouTube');const out:T[]=[];
 for(let i=0;i<Math.max(ig.length,yt.length);i++){if(ig[i])out.push(ig[i]);if(yt[i])out.push(yt[i]);}
 return out;
}
/**
 * The channel's usual and the inputs of the "not consistently viral" rule, kept so the page can say
 * exactly why a spike counts or does not. `baseline` null means not enough history, never a guess.
 */
export type AccountCheck={checked_at:string;subscribers:number|null;handle:string|null;recent:RecentShort[];
 baseline:number|null;prior_n:number;prior_cleared:number;bar:number;multiple:number|null;
 /** True when more than max_prior_share of the priors also cleared the bar: this channel goes viral all the time. Null with too little history. */
 consistently_viral:boolean|null;
 /** A breakout: at least min_multiple its usual, from a channel that does not consistently go viral. Null when that cannot be known. */
 spike:boolean|null;reason:string|null};

export const hoursSince=(iso:string,now:Date)=>(now.getTime()-Date.parse(iso))/3600000;
/** Views per hour since posting, with a one-hour floor so a ten-minute-old Short with 5k views does not read as 30k/h. */
export const perHour=(views:number|null|undefined,publishedAt:string,now:Date)=>views===undefined||views===null||!Number.isFinite(Date.parse(publishedAt))?null:views/Math.max(1,hoursSince(publishedAt,now));

/** Lower case letters and digits only, so "@Some.Creator", "some_creator" and "Some Creator" meet. */
export const handleKey=(s:string|null|undefined)=>(s??'').toLowerCase().replace(/[^a-z0-9]/g,'');
/**
 * A channel counts as a watchlist account when its title or its @handle matches a watched handle on
 * any platform: the watchlist is mostly Instagram and TikTok, and creators reuse one handle everywhere.
 * Empty keys never match, so a channel with an emoji-only title is not dropped by accident.
 */
export function onWatchlist(watch:Set<string>,...names:(string|null|undefined)[]):boolean{
 return names.map(handleKey).some(k=>k.length>=3&&watch.has(k));
}

/** `language`: captions in a language the config does not allow, dropped before the shortlist (Instagram only). */
export type ShortlistDrops={no_views:number;below_bar:number;watchlist:number;collected:number;dismissed:number;over_cap:number;language?:number};
/**
 * High views for its age, from a channel that is not on the watchlist, not already collected and not
 * dismissed. A hidden view count cannot pass a view bar, so it is dropped, not guessed. Fastest first,
 * at most `max`.
 */
export function shortlist(videos:SweepVideo[],rules:FormatsRules['shortlist'],ctx:{watch:Set<string>;collected:(v:SweepVideo)=>boolean;dismissed:Set<string>},now:Date):{keep:SweepVideo[];dropped:ShortlistDrops}{
 const dropped:ShortlistDrops={no_views:0,below_bar:0,watchlist:0,collected:0,dismissed:0,over_cap:0};
 const keep:SweepVideo[]=[];
 for(const v of videos){
  if(ctx.dismissed.has(v.id)){dropped.dismissed++;continue;}
  if(onWatchlist(ctx.watch,v.channel,v.account?.handle)){dropped.watchlist++;continue;}
  if(ctx.collected(v)){dropped.collected++;continue;}
  if(v.views===null){dropped.no_views++;continue;}
  if(v.views<rules.min_views||(perHour(v.views,v.published_at,now)??0)<rules.min_views_per_hour){dropped.below_bar++;continue;}
  keep.push(v);
 }
 keep.sort((a,b)=>(perHour(b.views,b.published_at,now)??0)-(perHour(a.views,a.published_at,now)??0));
 dropped.over_cap=Math.max(0,keep.length-rules.max);
 return {keep:keep.slice(0,rules.max),dropped};
}

/**
 * The channel's usual, measured the way the rest of the app measures it (lib/metrics.ts median), on
 * the channel's other Shorts that are at least `settled_hours` old, so a post still climbing does not
 * drag the usual down. The newest BASELINE_POSTS of those count. Fewer than `min_prior_posts` is "not
 * enough history": no baseline, no multiple, no spike verdict.
 *
 * "Not consistently viral": the bar is the same view floor the candidate passed to be shortlisted. If
 * more than `max_prior_share` of the priors also passed it, this channel goes viral routinely and the
 * candidate is not evidence that the format works; it is evidence that the channel does.
 */
export function checkAccount(candidate:{id:string;views:number|null},recent:RecentShort[],rules:FormatsRules,meta:{subscribers:number|null;handle:string|null},now:Date,noun='Short'):AccountCheck{
 const bar=rules.shortlist.min_views,a=rules.account_check;
 const priors=recent.filter(p=>p.id!==candidate.id&&!p.paid&&measured(p.views)&&hoursSince(p.published_at,now)>=a.settled_hours)
  .sort((x,y)=>Date.parse(y.published_at)-Date.parse(x.published_at)).slice(0,BASELINE_POSTS);
 const base={checked_at:now.toISOString(),subscribers:meta.subscribers,handle:meta.handle,recent,prior_n:priors.length,bar};
 if(priors.length<a.min_prior_posts)return {...base,baseline:null,prior_cleared:priors.filter(p=>p.views!>=bar).length,multiple:null,consistently_viral:null,spike:null,
  reason:`Not enough history: ${priors.length} settled ${noun}${priors.length===1?'':'s'}, ${a.min_prior_posts} needed.`};
 const baseline=median(priors.map(p=>p.views));
 const multiple=ratio(candidate.views,baseline);
 const cleared=priors.filter(p=>p.views!>=bar).length;
 const consistently_viral=cleared/priors.length>rules.viral_rule.max_prior_share;
 return {...base,baseline,prior_cleared:cleared,multiple,consistently_viral,spike:multiple===null?null:multiple>=rules.viral_rule.min_multiple&&!consistently_viral,reason:null};
}

/* ---------------------------------------------------------------- the format gate */

/** The closed lists both labellers answer in. Kept here, not in lib/format-describe.ts, so the page reads them without the Anthropic SDK. */
export const HOOK_TYPES=['question','bold_claim','warning','how_to','list_count','reaction','story','demo_first','other'] as const;
export const STRUCTURES=['single_tip','list','tutorial','comparison','story','news','reaction','skit','other'] as const;
export const LAYOUTS=['talking_head','screen_recording','split_screen','text_on_broll','green_screen','phone_screen','skit','unknown'] as const;
/** How the format is delivered: the third part of the format key. Jev answers it directly; Claude's layout maps onto it. */
export const DELIVERIES=['talking_head','green_screen','voiceover','other','cannot_tell'] as const;
/** Who posts it (FORMATS_JEV_VERSION 3): a person to learn from, or a page that is not one. Absent on older answers: cannot_tell. */
export const ACCOUNT_KINDS=['creator','brand','news','aggregator','cannot_tell'] as const;
export type HookType=typeof HOOK_TYPES[number];export type Structure=typeof STRUCTURES[number];export type Layout=typeof LAYOUTS[number];export type Delivery=typeof DELIVERIES[number];export type AccountKind=typeof ACCOUNT_KINDS[number];
export const TRI=['yes','no','cannot_tell'] as const;
export type Tri=typeof TRI[number];

/** One Jev choice as stored: the pick and its confidence, so a threshold can change without asking again. */
export type JevPick={choice:string;confidence:number};
/** Below this a Jev pick counts as "cannot tell": the cut lib/jev.ts uses for post labels, not yet tuned on radar rows. */
export const GATE_MIN_CONFIDENCE=0.6;
export const triOf=(p:JevPick|null|undefined):Tri=>!p||!(p.confidence>=GATE_MIN_CONFIDENCE)||!(TRI as readonly string[]).includes(p.choice)?'cannot_tell':p.choice as Tri;
const pickOf=<T extends readonly string[]>(list:T,p:JevPick|null|undefined,fallback:T[number]):T[number]=>p&&p.confidence>=GATE_MIN_CONFIDENCE&&(list as readonly string[]).includes(p.choice)?p.choice as T[number]:fallback;

/** What the gate and the format key read, from whichever labeller decided. */
export type GateAnswers={talking:Tri;skit:Tri;ai_generated:Tri;english:Tri;hook_type:HookType;structure:Structure;delivery:Delivery;account_kind:AccountKind;
 /** The model that decided: Claude's model id when a current description exists, else Jev's. */
 decided_by:string;
 /** True when only Jev answered. Jev was consistent on categoricals but weaker than Haiku on hook type in a test, so its key is rough. */
 rough:boolean;
 /**
  * True when Jev's answers are from an older question set and the reel waits to be asked again (lib/new-formats-store.ts
  * STILL_READ). Such a row can still be left out for what the old answers do show, but it is never listed as confirmed:
  * the question it was never asked (who posts it) is exactly what keeps a news or brand page out.
  */
 stale?:boolean;
 /**
  * How the video is made (lib/production-formats.ts), asked in its own question with its own version. Undefined: the caller
  * does not track it. Null: not asked yet, so nothing is left out for it. A confident answer in your do-not-want list leaves the reel out.
  */
 production?:ProductionPick|null};
/** `account_kind` is absent on answers asked before question version 3: it reads as cannot_tell, never as "creator". */
export type JevRadarPicks={model:string;talking:JevPick;skit:JevPick;ai_generated:JevPick;english:JevPick;hook_type:JevPick;structure:JevPick;delivery:JevPick;account_kind?:JevPick};
export function jevAnswers(j:JevRadarPicks):GateAnswers{
 return {talking:triOf(j.talking),skit:triOf(j.skit),ai_generated:triOf(j.ai_generated),english:triOf(j.english),
  hook_type:pickOf(HOOK_TYPES,j.hook_type,'other'),structure:pickOf(STRUCTURES,j.structure,'other'),delivery:pickOf(DELIVERIES,j.delivery,'cannot_tell'),
  account_kind:pickOf(ACCOUNT_KINDS,j.account_kind,'cannot_tell'),decided_by:j.model,rough:true};
}
/** A split screen shows the person beside the screen, so it counts with green screen; a screen or b-roll with a voice is a voiceover, which the gate leaves out. */
export const deliveryOfLayout=(l:Layout):Delivery=>l==='talking_head'?'talking_head':l==='green_screen'||l==='split_screen'?'green_screen':l==='screen_recording'||l==='phone_screen'||l==='text_on_broll'?'voiceover':l==='skit'?'other':'cannot_tell';
/**
 * Claude, when it has described the video, confirms or corrects Jev: its talking, skit and AI-generated answers and
 * its hook, structure and layout win. Claude is not asked who the audience is or who posts it, so Jev's English and
 * account answers stand.
 */
export function claudeAnswers(d:Pick<FormatDescription,'talking'|'skit'|'ai_generated'|'hook_type'|'structure'|'layout'>,model:string,jev:GateAnswers|null):GateAnswers{
 return {talking:d.talking,skit:d.skit,ai_generated:d.ai_generated,english:jev?.english??'cannot_tell',hook_type:d.hook_type,structure:d.structure,delivery:deliveryOfLayout(d.layout),
  account_kind:jev?.account_kind??'cannot_tell',decided_by:model,rough:false,...(jev?.stale?{stale:true}:{})};
}

export type LeftOutReason='skit'|'ai_generated'|'not_english'|'not_creator'|'not_talking'|'voiceover'|'excluded_format'|'owner_niche';
export const LEFT_OUT:LeftOutReason[]=['skit','ai_generated','not_english','not_creator','not_talking','voiceover','excluded_format','owner_niche'];
/**
 * kept: shown by default. A person talking to the camera or narrating their own take (talking yes) for an English-speaking
 * audience (English yes), and nothing below applies. unconfirmed: not left out, but talking or English is "cannot tell" or
 * the row was never asked; listed only behind the "not confirmed" toggle, never mixed into the default list. left_out: a
 * skit, AI-generated, not in English, a brand, news or meme/aggregator page, confirmed not talking, or a voice over
 * footage with nobody on camera (the owner wants a person talking to camera); stored, never paid for, shown when asked.
 * Order matters: a skit is a skit even when someone talks in it.
 */
export type GateVerdict={verdict:'kept'|'unconfirmed'|'left_out';reason:LeftOutReason|null};
export function gateOf(a:GateAnswers|null,excluded:readonly string[]=[]):GateVerdict{
 if(!a)return {verdict:'unconfirmed',reason:null};
 if(a.skit==='yes')return {verdict:'left_out',reason:'skit'};
 if(a.ai_generated==='yes')return {verdict:'left_out',reason:'ai_generated'};
 if(a.english==='no')return {verdict:'left_out',reason:'not_english'};
 if(a.account_kind==='brand'||a.account_kind==='news'||a.account_kind==='aggregator')return {verdict:'left_out',reason:'not_creator'};
 if(a.talking==='no')return {verdict:'left_out',reason:'not_talking'};
 if(a.delivery==='voiceover')return {verdict:'left_out',reason:'voiceover'};
 // Your own list of production formats the owner does not want (config `excluded_formats`), judged by its own question.
 if(a.production&&excluded.includes(a.production.format))return {verdict:'left_out',reason:'excluded_format'};
 // Asked under an older question set: not confirmed until the current questions have been answered.
 if(a.stale)return {verdict:'unconfirmed',reason:null};
 // How it is made is part of the confirmation: never asked waits, and "cannot tell" or "some other way" is not a format the owner accepts yet.
 if(a.production===null||(a.production&&(a.production.format==='cannot_tell'||a.production.format==='other')))return {verdict:'unconfirmed',reason:null};
 return a.talking==='yes'&&a.english==='yes'?{verdict:'kept',reason:null}:{verdict:'unconfirmed',reason:null};
}
/** What a not-confirmed row is missing, in your words. */
export const unconfirmedWhy=(a:GateAnswers|null)=>!a?'not checked yet':a.stale?'not checked under the current questions yet':[a.talking!=='yes'?'talking to camera not confirmed':null,a.english!=='yes'?'English not confirmed':null,
 a.production===null?'how it is made not judged yet':a.production&&(a.production.format==='cannot_tell'||a.production.format==='other')?'how it is made could not be told':null].filter(Boolean).join(', ');
export type LeftOutCounts=Record<LeftOutReason,number>;
export const noLeftOut=():LeftOutCounts=>({skit:0,ai_generated:0,not_english:0,not_creator:0,not_talking:0,voiceover:0,excluded_format:0,owner_niche:0});
/** The owner said this creator or reel is not your niche: left out whatever the labeller answered, and never asked about or paid for. */
export const OWNER_OUT_GATE:GateVerdict={verdict:'left_out',reason:'owner_niche'};
const LEFT_OUT_WORDS:Record<LeftOutReason,[string,string]>={skit:['skit','skits'],ai_generated:['AI-generated','AI-generated'],not_english:['not in English','not in English'],
 not_creator:['brand, news or meme page','brand, news or meme pages'],not_talking:['not a talking video','not talking videos'],voiceover:['voice over footage, nobody on camera','voice over footage, nobody on camera'],excluded_format:['in a format you do not want','in a format you do not want'],owner_niche:['you said not your niche','you said not your niche']};
export const leftOutWord=(r:LeftOutReason)=>LEFT_OUT_WORDS[r][0];
/** "4 AI-generated", "1 skit": one group's count in the words the page prints, so the line and its buttons agree. */
export const leftOutCount=(r:LeftOutReason,n:number)=>`${n} ${LEFT_OUT_WORDS[r][n===1?0:1]}`;
/** "12 skits, 9 AI-generated, 31 not in English". Zero counts are left out; null when nothing was. */
export function leftOutLine(c:Partial<LeftOutCounts>):string|null{
 const parts=LEFT_OUT.filter(r=>(c[r]??0)>0).map(r=>leftOutCount(r,c[r]!));
 return parts.length?parts.join(', '):null;
}

/* ---------------------------------------------------------------- the format key and its words */

/**
 * The FORMAT, never the topic: how it opens, how it is built and how it is delivered. Jev-only and Claude answers
 * share the key, so a rough row and a described row of the same format land in one group.
 */
export const formatKey=(a:Pick<GateAnswers,'hook_type'|'structure'|'delivery'>)=>`${a.hook_type}|${a.structure}|${a.delivery}`;
const HOOK_WORDS:Record<HookType,string>={question:'a question',bold_claim:'a bold claim',warning:'a warning',how_to:'a "how to" promise',list_count:'a number up front',reaction:'a reaction',story:'a short story',demo_first:'the result shown first',other:'an opening line'};
const STRUCTURE_WORDS:Record<Structure,string>={single_tip:'one tip',list:'a list',tutorial:'steps',comparison:'a side-by-side',story:'a story',news:'a news update',reaction:'a reaction',skit:'a scene',other:'one main point'};
const DELIVERY_WORDS:Record<Delivery,string>={talking_head:'talking to camera',green_screen:'talking in front of a screenshot or clip',voiceover:'voice over the screen',other:'delivery not clear',cannot_tell:'delivery not confirmed'};
/** "A bold claim + steps, talking to camera": the plain description of a format key. */
export const formatLine=(a:Pick<GateAnswers,'hook_type'|'structure'|'delivery'>)=>{const s=`${HOOK_WORDS[a.hook_type]} + ${STRUCTURE_WORDS[a.structure]}, ${DELIVERY_WORDS[a.delivery]}`;return s[0].toUpperCase()+s.slice(1);};
export const words=(s:string)=>s.replace(/_/g,' ');

/* ---------------------------------------------------------------- one reel against its account, and the rank */

/**
 * A usual from fewer settled reels than this, or below THIN_BASE_VIEWS, is a thin baseline: one quiet stretch of a small
 * account makes any normal reel look like 1,000x. Thin is said beside the number and caps how far the reel can rank.
 */
export const THIN_PRIOR_REELS=8,THIN_BASE_VIEWS=2000;
/** Above this the exact multiple says more about the usual than the reel, so it is shown as "100x+" and ranked as 100. */
export const MULTIPLE_SHOWN_MAX=100;
/** A thin baseline ranks as if it were at most this many times the usual. */
export const THIN_RANK_MAX=10;
/** The multiple as the page prints it: "100x+" above 100, else one decimal under 10 and whole numbers above. Null: unknown. */
export const multipleWords=(m:number|null|undefined)=>m===null||m===undefined||!Number.isFinite(m)?null:m>MULTIPLE_SHOWN_MAX?`${MULTIPLE_SHOWN_MAX}×+`:m<10?`${m.toFixed(1)}×`:`${Math.round(m)}×`;

/**
 * What the page says about a reel against its own account. `unchecked`: the account was never read, so nothing is
 * claimed. `no_history`: read, but too few settled reels for a usual. `checked`: a usual exists. `others_big` counts the
 * account's OTHER reels in the same read (any age, paid left out) at `min_multiple` or more of the usual: an account on a
 * run, so the reel is not a one-off. `breakout`: the stored spike rule (min_multiple or more, account not always viral).
 */
export type ReelCheck={state:'unchecked'|'no_history'|'checked';multiple:number|null;baseline:number|null;prior_n:number;thin:boolean;others_big:number;breakout:boolean;
 /** The rank key: log of the multiple, capped at MULTIPLE_SHOWN_MAX, or THIN_RANK_MAX on a thin baseline. Null when unchecked. */
 score:number|null};
export function reelCheck(v:Pick<SweepVideo,'id'|'account'>,minMultiple:number):ReelCheck{
 const a=v.account;
 if(!a)return {state:'unchecked',multiple:null,baseline:null,prior_n:0,thin:false,others_big:0,breakout:false,score:null};
 if(a.baseline===null||a.multiple===null)return {state:'no_history',multiple:null,baseline:null,prior_n:a.prior_n,thin:false,others_big:0,breakout:false,score:null};
 const thin=a.prior_n<THIN_PRIOR_REELS||a.baseline<THIN_BASE_VIEWS;
 const others_big=a.recent.filter(r=>r.id!==v.id&&!r.paid&&r.views!==null&&r.views>=minMultiple*a.baseline!).length;
 const capped=Math.min(a.multiple,thin?THIN_RANK_MAX:MULTIPLE_SHOWN_MAX);
 return {state:'checked',multiple:a.multiple,baseline:a.baseline,prior_n:a.prior_n,thin,others_big,breakout:a.spike===true,score:Math.log10(1+Math.max(0,capped))};
}
/**
 * The breakout order: reels checked against their account's usual first, by `score`, then views; then everything not
 * checked (no account read, or too little history) by pace. So one thin baseline cannot own the top, and an unchecked
 * reel never outranks a measured one.
 */
export function rankReels<T extends {views:number|null;pace:number|null;check:ReelCheck}>(rows:T[]):T[]{
 return [...rows].sort((a,b)=>(b.check.score===null?0:1)-(a.check.score===null?0:1)||(b.check.score??0)-(a.check.score??0)||(b.pace??0)-(a.pace??0)||(b.views??0)-(a.views??0));
}

/**
 * The "not a one-off" rule: at least `channels` different accounts inside one `days`-long stretch. One creator
 * posting it twice is still one creator.
 */
export function catchingOn(spikes:{channel_id:string;published_at:string}[],channels:number,days:number):boolean{
 const s=[...spikes].filter(x=>Number.isFinite(Date.parse(x.published_at))).sort((a,b)=>Date.parse(a.published_at)-Date.parse(b.published_at));
 for(let i=0;i<s.length;i++){
  const end=Date.parse(s[i].published_at)+days*86400000;const seen=new Set<string>();
  for(let j=i;j<s.length&&Date.parse(s[j].published_at)<=end;j++)seen.add(s[j].channel_id);
  if(seen.size>=channels)return true;
 }
 return false;
}
export type CatchingOn={key:string;plain:string;rough:boolean;accounts:number;video_ids:string[]};
/**
 * "Formats catching on": a format key seen on `channels` or more different accounts inside `days`, among the reels shown by
 * default only (confirmed talking, English, nothing left out). An account known to go viral all the time does not count:
 * its reels say more about the account than the format. A key whose hook or structure is "other" says nothing a creator
 * could copy, so it never forms one. No headline number: the reels are listed, each with its own figures.
 */
export function catchingOnFormats(rows:{video:SweepVideo;answers:GateAnswers}[],rules:FormatsRules['badges']):CatchingOn[]{
 const buckets=new Map<string,typeof rows>();
 for(const r of rows){if(r.answers.hook_type==='other'||r.answers.structure==='other'||r.video.account?.consistently_viral===true)continue;const k=formatKey(r.answers);buckets.set(k,[...(buckets.get(k)??[]),r]);}
 const out:CatchingOn[]=[];
 for(const [key,list] of buckets){
  if(!catchingOn(list.map(r=>r.video),rules.catching_on_channels,rules.catching_on_days))continue;
  out.push({key,plain:formatLine(list[0].answers),rough:list.every(r=>r.answers.rough),accounts:new Set(list.map(r=>r.video.channel_id)).size,video_ids:list.map(r=>r.video.id)});
 }
 return out.sort((a,b)=>b.accounts-a.accounts||b.video_ids.length-a.video_ids.length);
}

/** Which outside services are connected, as booleans only: a key's value never leaves the server. */
export type FormatsKeys={youtube:boolean;jev:boolean;claude:boolean};
/**
 * The setup steps still missing, in the words the page shows at its top. Plain names only, never an env var name:
 * the owner reads this. `blocks` marks a step without which no format can ever appear. Claude is optional: Jev alone
 * runs the gate and gives a rough format; without either, nothing can be judged.
 */
export function setupGaps(keys:FormatsKeys,instagramReady=false):{id:keyof FormatsKeys;title:string;effect:string;blocks:boolean}[]{
 const gaps:{id:keyof FormatsKeys;title:string;effect:string;blocks:boolean}[]=[];
 // YouTube is optional once Instagram can sweep: its missing key then costs a source, not the page.
 if(!keys.youtube)gaps.push(instagramReady?{id:'youtube',title:'YouTube search key not added yet',effect:'YouTube Shorts are not searched. Instagram Reels still are.',blocks:false}
  :{id:'youtube',title:'YouTube search key not added yet',effect:'No sweep can run without it, so nothing will appear here until it is added.',blocks:true});
 if(!keys.jev)gaps.push({id:'jev',title:'AI labeller key not added yet',effect:keys.claude?'Skits and AI-generated videos are only caught once Claude has described a video, so more of them reach the account check.'
  :'Nothing can be checked for skits, AI-generated video or talking to camera, so no formats will appear until it is added.',blocks:!keys.claude});
 if(!keys.claude)gaps.push({id:'claude',title:'Claude key not added yet',effect:'Formats come from the AI labeller alone and are marked rough, and ideas for your own version appear once it is added.',blocks:false});
 return gaps;
}
/** Jev's niche answer at or above this marks a video "close to your niche". It never hides a video any more. */
export const NICHE_CUT=0.5;
/** Close to your niche: your own word when the owner gave one, else Jev's answer at the cut. Null Jev answer and no word: not known, so not close. */
export const closeToNiche=(inNiche:number|null,owner:{verdict:'in'|'out'}|null|undefined,cut=NICHE_CUT)=>owner?owner.verdict==='in':inNiche!==null&&inNiche>=cut;

/* ---------------------------------------------------------------- page wording (pure, so the page and the tests share it) */

type Listed={gate:GateVerdict;answers:GateAnswers|null;platform?:FormatsPlatform;language?:string|null;check?:Pick<ReelCheck,'state'>};
/** Waiting for the labeller: never asked, or asked under an older question set. Different from "asked and it could not tell". */
export const awaitingLabel=(v:Pick<Listed,'gate'|'answers'>)=>v.gate.verdict==='unconfirmed'&&(!v.answers||v.answers.stale===true||v.answers.production===null);
/**
 * The page's lists. By the gate verdict: `shown` (confirmed), `unconfirmed` (not left out, not confirmed; rows never asked
 * are here too) and `left_out` with counts. The page then prints three groups cut from those, so a heading never claims
 * more than was checked:
 *   `breakouts`    confirmed under the current questions AND measured against the account's own usual
 *   `not_checked`  confirmed but the account was never measured (or has too little history), then rows still waiting for
 *                  the labeller under the current questions; each row says which
 *   `unsure`       asked under the current questions and the labeller could not tell (behind the "not confirmed" toggle)
 */
export function splitView<T extends Listed>(videos:T[]):{shown:T[];unconfirmed:T[];left_out:T[];counts:LeftOutCounts;breakouts:T[];not_checked:T[];unsure:T[]}{
 const left_out=videos.filter(v=>v.gate.verdict==='left_out'),counts=noLeftOut();
 for(const v of left_out)counts[v.gate.reason!]++;
 const shown=videos.filter(v=>v.gate.verdict==='kept'),unconfirmed=videos.filter(v=>v.gate.verdict==='unconfirmed');
 return {shown,unconfirmed,left_out,counts,breakouts:shown.filter(v=>v.check?.state==='checked'),
  not_checked:[...shown.filter(v=>v.check?.state!=='checked'),...unconfirmed.filter(awaitingLabel)],unsure:unconfirmed.filter(v=>!awaitingLabel(v))};
}
/** What a row does not know yet, said on the row. */
export const rowUnknowns=(v:Listed):string[]=>[v.gate.verdict==='unconfirmed'?unconfirmedWhy(v.answers):null,platformOf(v)==='Instagram'&&v.language===null?'caption language not judged':null].filter((x):x is string=>!!x);
/** One line on what the last Instagram sweep kept and why the rest went, so a short list is explained. Older sweep records carry `off_niche` instead of `left_out`. */
export function igSweepLine(r:{swept:number;other_language?:number;shortlisted:number;left_out?:Partial<LeftOutCounts>|null;accounts_asked:number;accounts_checked:number;accounts_reused?:number;carried?:number},languages:string[]):string{
 const other=languages.length===1&&languages[0]==='en'?'not in English by caption':'not in an allowed language by caption';
 const gate=r.left_out?leftOutLine(r.left_out):null;
 return [`${r.swept} reels read`,r.other_language!==undefined?`${r.other_language} ${other}`:null,`${r.shortlisted} shortlisted`,
  gate?`left out before the account check: ${gate}`:null,r.accounts_asked?`${r.accounts_checked} of ${r.accounts_asked} accounts checked`+(r.carried?` (${r.carried} from earlier sweeps)`:''):null,
  r.accounts_reused?`${r.accounts_reused} reused from an earlier check`:null].filter(Boolean).join(' · ')+'.';
}
/** When the next sweep is, unless no source can sweep: then a date would read as a promise. */
export const nextSweepNote=(canSweep:boolean,next:string|null,format:(iso:string)=>string)=>!canSweep?'none can run until setup is finished':`next ${next?format(next):'not scheduled'}`;
