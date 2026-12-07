/**
 * New formats on Instagram: the config, the price, the field mapping, the caption language test and the
 * sweep. It feeds the same stored rows, shortlist rules, labels and groups as the YouTube sweep
 * (lib/youtube-search.ts), through lib/new-formats-store.ts.
 *
 * Unlike the YouTube sweep this one costs money. Two Apify actors, both pay-per-result:
 *   apify/instagram-hashtag-scraper  reels under a few hashtags: the candidates.
 *   apify/instagram-reel-scraper     the last reels of the most promising accounts: each candidate
 *                                    against its creator's usual.
 * Every run is reserved first through lib/apify-budget.ts, which checks the app-wide freeze, per-run
 * ceiling and cycle budget and this feature's own monthly cap in one statement (scope `formats_ig`), so a
 * refusal leaves nothing reserved anywhere. Only free or near-free work comes before a purchase: the caption
 * language test and Jev's format gate (a fraction of a cent a reel), so no money goes to a skit, an AI-generated
 * video or a reel not made for an English-speaking audience.
 */
import {billingCycle,noteScopeUsage,reservePaidRun,scopeSpent,type Cycle} from './apify-budget.ts';
import {actors,COST_PER_RESULT_USD,normaliseUrl,runSearchActor,termEchoOf} from './outside-posts.ts';
import {get} from './normalize.ts';
import {sponsorSignal} from './sponsored.ts';
import {radarOwner} from './niche-feedback.ts';
import {readNiche} from './niche-store.ts';
import {checkAccount,gateOf,noLeftOut,OWNER_OUT_GATE,onWatchlist,perHour,platformOf,shortlist,type AccountCheck,type FormatsRules,type LeftOutCounts,type RecentShort,type ShortlistDrops,type SweepVideo} from './new-formats-rank.ts';
import {jevGate,prune,readContext,readJev,readProd,readStored,saveCandidates,scoreFit,type JevPass,type Known} from './new-formats-store.ts';
import {productionOf,scoreProduction} from './new-formats-production.ts';
import type {JevImage} from './jev.ts';
import {intIn,numIn,rec} from './config-read.ts';
import type {FormatsConfig} from './new-formats.ts';

type Env=Record<string,string|undefined>;
type Fetcher=(input:string,init?:RequestInit)=>Promise<Response>;
export const IG_HASHTAG_ACTOR=actors.Instagram;
export const IG_REEL_ACTOR='apify~instagram-reel-scraper';
/** Stored ids are `ig-<shortcode>`: 14 characters, so one can never equal an 11-character YouTube id. */
export const IG_PREFIX='ig-';

export const IG_OFF='Instagram is switched off, so no reels were searched and nothing was charged.';
export const IG_OFF_CONFIG='The Instagram part of the sweep is turned off in config/new-formats.json.';
export const NO_APIFY='No Apify key is connected, so Instagram was not searched.';

/* ---------------------------------------------------------------- config */

export type InstagramConfig={enabled:boolean;hashtags:string[];hashtags_per_sweep:number;reels_per_hashtag:number;published_within_days:number;
 /** Send each reel's cover image to Jev with the gate questions, at sweep time while the link is fresh. TypeSafe marks images experimental. */
 jev_cover_image:boolean;
 /** Caption languages a reel may be in (codes from captionLanguage). Empty: no language test. */
 languages:string[];
 shortlist:FormatsRules['shortlist'];
 /** `reuse_days`: an account checked this recently is not bought again; its stored reels are reused for a new reel of it. */
 account_check:{max_accounts:number;reels_per_account:number;min_prior_posts:number;settled_hours:number;reuse_days:number};
 viral_rule:FormatsRules['viral_rule'];
 /** What Apify charges, used only to size a ceiling. `*_start_usd` is the fee per actor start. */
 price:{hashtag_per_result_usd:number;hashtag_start_usd:number;reel_per_result_usd:number;reel_start_usd:number};
 budget:{per_sweep_usd:number;monthly_usd:number}};

/**
 * Validate and clamp. Ceilings the file cannot raise: 5 hashtags and 50 reels each a sweep, 15 accounts
 * and 20 reels each, $1.00 a sweep and $5.00 a month. A price can be corrected but not set under a
 * twentieth of a cent, so a typo cannot make every run look free to the caps.
 */
export function readInstagramConfig(raw:unknown):InstagramConfig{
 const r=rec(raw),s=rec(r.shortlist),a=rec(r.account_check),v=rec(r.viral_rule),p=rec(r.price),b=rec(r.budget);
 const hashtags=[...new Set((Array.isArray(r.hashtags)?r.hashtags:[]).filter((h):h is string=>typeof h==='string').map(h=>h.replace(/^#/,'').trim().toLowerCase()).filter(h=>/^[\p{L}\p{N}_]{2,60}$/u.test(h)))];
 const languages=Array.isArray(r.languages)?[...new Set(r.languages.filter((l):l is string=>typeof l==='string').map(l=>l.trim().toLowerCase()).filter(l=>/^[a-z]{2}$/.test(l)))]:['en'];
 return {
  enabled:r.enabled!==false&&hashtags.length>0,hashtags,languages,jev_cover_image:r.jev_cover_image!==false,
  hashtags_per_sweep:intIn(r.hashtags_per_sweep,3,1,5),reels_per_hashtag:intIn(r.reels_per_hashtag,30,1,50),published_within_days:intIn(r.published_within_days,14,1,30),
  shortlist:{min_views:intIn(s.min_views,20000,0,1e9),min_views_per_hour:numIn(s.min_views_per_hour,100,0,1e9),max:intIn(s.max,30,1,100)},
  account_check:{max_accounts:intIn(a.max_accounts,8,0,15),reels_per_account:intIn(a.reels_per_account,12,1,20),min_prior_posts:intIn(a.min_prior_posts,6,1,20),settled_hours:intIn(a.settled_hours,48,0,720),reuse_days:intIn(a.reuse_days,14,0,60)},
  viral_rule:{min_multiple:numIn(v.min_multiple,3,1,1000),max_prior_share:numIn(v.max_prior_share,0.25,0,1)},
  price:{hashtag_per_result_usd:numIn(p.hashtag_per_result_usd,COST_PER_RESULT_USD.Instagram,0.0005,0.05),hashtag_start_usd:numIn(p.hashtag_start_usd,0,0,0.05),
   reel_per_result_usd:numIn(p.reel_per_result_usd,0.0023,0.0005,0.05),reel_start_usd:numIn(p.reel_start_usd,0.001,0,0.05)},
  budget:{per_sweep_usd:numIn(b.per_sweep_usd,0.50,0,1),monthly_usd:numIn(b.monthly_usd,4.50,0,5)}
 };
}

/** The Instagram rules in the shape the shared shortlist and account check take. Badges are not per platform. */
export const instagramRules=(c:InstagramConfig,badges:FormatsRules['badges']):FormatsRules=>({shortlist:c.shortlist,
 account_check:{max_channels:c.account_check.max_accounts,recent_uploads:c.account_check.reels_per_account,min_prior_posts:c.account_check.min_prior_posts,settled_hours:c.account_check.settled_hours},
 viral_rule:c.viral_rule,badges});

/**
 * The deploy-time switch, off unless it is exactly "1", like DECODE_TIKTOK_ENABLED. The config file says
 * what a sweep would buy; this says whether anything may be bought at all.
 */
export const instagramSwitchedOn=(env:Env)=>env.FORMATS_INSTAGRAM_ENABLED==='1';
/** Whether a sweep may try the Instagram half at all: config on, switch on, key present. The caps are checked per run. */
export const instagramReady=(c:InstagramConfig,env:Env)=>c.enabled&&instagramSwitchedOn(env)&&!!env.APIFY_TOKEN?.trim();

/* ---------------------------------------------------------------- price */

/** Up to the next tenth of a cent, which is also the precision of the ceiling handed to Apify. */
const upToMill=(usd:number)=>Math.ceil(usd*1000-1e-9)/1000;
/**
 * Worst case for one run: every result asked for is returned and charged, plus the start fee. This exact
 * figure is what the caps are checked against, what is reserved, and the run's own charge ceiling, so the
 * three can never disagree.
 */
export const hashtagRunCost=(c:InstagramConfig,hashtags:number)=>hashtags>0?upToMill(hashtags*c.reels_per_hashtag*c.price.hashtag_per_result_usd+c.price.hashtag_start_usd):0;
export const accountRunCost=(c:InstagramConfig,accounts:number)=>accounts>0?upToMill(accounts*c.account_check.reels_per_account*c.price.reel_per_result_usd+c.price.reel_start_usd):0;

export type InstagramEstimate={hashtags:number;reels:number;accounts:number;account_reels:number;hashtag_usd:number;account_usd:number;total_usd:number;
 /** Sweeps the schedule runs in a 31-day month, and what they cost at worst before the monthly cap stops them. */
 sweeps_per_month:number;month_usd:number};
/** What one default sweep costs at worst, and a 31-day month of scheduled sweeps. Arithmetic only. */
export function instagramEstimate(c:InstagramConfig,everyDays:number):InstagramEstimate{
 const hashtags=Math.min(c.hashtags_per_sweep,c.hashtags.length),accounts=c.account_check.max_accounts;
 const hashtag_usd=hashtagRunCost(c,hashtags),account_usd=accountRunCost(c,accounts);
 const total_usd=Math.round((hashtag_usd+account_usd)*1000)/1000,sweeps=Math.ceil(31/Math.max(1,everyDays));
 return {hashtags,reels:hashtags*c.reels_per_hashtag,accounts,account_reels:accounts*c.account_check.reels_per_account,hashtag_usd,account_usd,total_usd,sweeps_per_month:sweeps,month_usd:Math.round(total_usd*sweeps*1000)/1000};
}

/** The price the owner confirmed against the price a sweep costs now, to the tenth of a cent both are quoted in. */
export const quoteMatches=(confirmed:unknown,now:number)=>typeof confirmed==='number'&&Number.isFinite(confirmed)&&Math.abs(confirmed-now)<0.0005;

/** The hashtags of one sweep, rotating from `offset` so every hashtag gets its turn across sweeps. */
export function planHashtags(c:InstagramConfig,offset:number):{hashtags:string[];next:number}{
 const n=Math.min(c.hashtags_per_sweep,c.hashtags.length);
 if(!n)return {hashtags:[],next:0};
 const start=((offset%c.hashtags.length)+c.hashtags.length)%c.hashtags.length;
 return {hashtags:Array.from({length:n},(_,i)=>c.hashtags[(start+i)%c.hashtags.length]),next:(start+n)%c.hashtags.length};
}

/* ---------------------------------------------------------------- field mapping */

/**
 * The one field map for both actors: scraper field names, tried in order, first usable value wins. Paths are
 * read with lib/normalize.ts `get`, the same reader the watchlist ingest uses. The map itself cannot live in
 * config/sources.json: that file maps one watched account's task to a Post, while these rows are outside
 * candidates from two search actors, and "usable" differs per field (a -1 count means hidden and must fall
 * through to the next name; an empty string is no caption), which a plain first-non-null read would get wrong.
 *
 * Both actors' output was checked against this map on a real sweep: the names matched. The reel scraper returned no follower count, so `followers` stays null and the
 * page says "followers not read". Views: `igPlayCount` first (plays on Instagram only), then `videoPlayCount`
 * (which can include plays of the same reel on Facebook); candidates and the creator's usual read the same list.
 */
export const IG_FIELDS={
 id:'id|pk',code:'shortCode|shortcode|code',url:'url|postUrl',caption:'caption|text',
 views:'igPlayCount|videoPlayCount|videoViewCount|video.playCount|playCount',likes:'likesCount|likeCount',comments:'commentsCount|commentCount',
 published_at:'timestamp|takenAtTimestamp|createdAt|takenAt',username:'ownerUsername|owner.username|username',full_name:'ownerFullName|owner.fullName',
 duration:'videoDuration|video.duration|duration',pinned:'isPinned',type:'type',followers:'ownerFollowersCount|owner.followersCount|followersCount',
 // Free signals for the format gate. The cover link is signed and expires, so it is used at sweep time and never stored.
 hashtags:'hashtags',cover:'displayUrl|thumbnailUrl',original_audio:'musicInfo.uses_original_audio',song:'musicInfo.song_name',artist:'musicInfo.artist_name'
} as const;

const first=<T>(row:unknown,paths:string,read:(v:unknown,path:string)=>T|null):T|null=>{for(const p of paths.split('|')){const x=read(get(row,p),p);if(x!==null)return x;}return null;};
const str=(row:unknown,paths:string)=>first(row,paths,v=>typeof v==='string'&&v.trim()?v.trim():typeof v==='number'&&Number.isFinite(v)?String(v):null);
/** The first field holding a real count, and which field it was. A negative number is hidden (likesCount -1), so it is skipped: unknown, never -1 or 0. */
const countOf=(row:unknown,paths:string)=>first(row,paths,(v,field)=>{const n=typeof v==='number'?v:typeof v==='string'&&v.trim()!==''?Number(v):NaN;return Number.isFinite(n)&&n>=0?{value:Math.round(n),field}:null;})??{value:null,field:null};
/** An ISO string, or a Unix time in seconds or milliseconds. Anything else is no date, not a guessed one. */
const dateOf=(row:unknown,paths:string)=>first(row,paths,v=>{const ms=typeof v==='number'&&Number.isFinite(v)&&v>0?(v<1e12?v*1000:v):typeof v==='string'&&v.trim()?Date.parse(v):NaN;return Number.isFinite(ms)?new Date(ms).toISOString():null;});
const codeFromUrl=(url:string|null)=>url?.match(/instagram\.com\/(?:[\w.]+\/)?(?:reels?|p|tv)\/([\w-]{5,40})/i)?.[1]??null;

export type IgReel={code:string;media_id:string|null;url:string;caption:string|null;views:number|null;views_field:string|null;likes:number|null;comments:number|null;published_at:string;
 username:string;full_name:string|null;duration:number|null;paid:boolean;paid_reason:string|null;pinned:boolean;followers:number|null;
 hashtags:string[];cover:string|null;audio:{original:boolean|null;song:string|null;artist:string|null}|null};

/**
 * One scraper row as a reel, or null when it is not one we can use: an error row, a photo or carousel, or
 * a row with no shortcode, no owner or no date. A missing metric is null; nothing is filled in.
 */
export function readReel(row:unknown):IgReel|null{
 if(!row||typeof row!=='object'||Array.isArray(row))return null;
 const type=str(row,IG_FIELDS.type);
 if(type&&/^(image|sidecar|photo|carousel)/i.test(type))return null;
 const link=str(row,IG_FIELDS.url),code=str(row,IG_FIELDS.code)??codeFromUrl(link);
 const username=str(row,IG_FIELDS.username)?.replace(/^@/,'')??null,published_at=dateOf(row,IG_FIELDS.published_at);
 if(!code||!/^[\w-]{5,40}$/.test(code)||!username||!published_at)return null;
 const views=countOf(row,IG_FIELDS.views),paid=sponsorSignal(row),id=str(row,IG_FIELDS.id);
 return {code,media_id:id&&/^\d+$/.test(id)?id:null,
  // The scraper's own link when it is an Instagram one, so the source is exactly what was scraped; otherwise the canonical reel link.
  url:link&&/^https:\/\/(www\.)?instagram\.com\//i.test(link)?link:`https://www.instagram.com/reel/${code}/`,
  caption:str(row,IG_FIELDS.caption),views:views.value,views_field:views.field,likes:countOf(row,IG_FIELDS.likes).value,comments:countOf(row,IG_FIELDS.comments).value,published_at,
  username,full_name:str(row,IG_FIELDS.full_name),duration:countOf(row,IG_FIELDS.duration).value,paid:paid.sponsored,paid_reason:paid.reason,pinned:get(row,IG_FIELDS.pinned)===true,followers:countOf(row,IG_FIELDS.followers).value,
  hashtags:hashtagsOf(get(row,IG_FIELDS.hashtags)),cover:(c=>c&&/^https:\/\//.test(c)?c:null)(str(row,IG_FIELDS.cover)),audio:audioOf(row)};
}
/** Hashtags as the scraper lists them, lower case, without "#", at most 20. Anything else is no hashtags, not a guess. */
const hashtagsOf=(v:unknown)=>Array.isArray(v)?[...new Set(v.filter((h):h is string=>typeof h==='string').map(h=>h.replace(/^#/,'').trim().toLowerCase()).filter(Boolean))].slice(0,20):[];
/** The reel's sound. `original` null: not reported. No musicInfo at all: null, unknown. */
function audioOf(row:unknown):IgReel['audio']{
 const o=get(row,IG_FIELDS.original_audio),song=str(row,IG_FIELDS.song),artist=str(row,IG_FIELDS.artist);
 if(o===undefined&&!song&&!artist)return null;
 return {original:typeof o==='boolean'?o:null,song,artist};
}

/** The account key: Instagram usernames are case-insensitive, and the account check is asked by username. */
export const accountKey=(username:string)=>'ig:'+username.toLowerCase();

/**
 * A reel as a stored candidate. There is no title on Instagram, so the first line of the caption stands
 * in for one and the whole caption is the description; a caption is what was typed, never what was said.
 * No thumbnail is kept: Instagram's image links are signed and expire within days, so a stored one would
 * break, and it would change the description hash on every sweep and buy the same description again.
 */
export function reelToVideo(r:IgReel,query:string,seenAt:string):SweepVideo{
 const line=r.caption?.split('\n').map(l=>l.trim()).find(Boolean)??null;
 return {id:IG_PREFIX+r.code,platform:'Instagram',url:r.url,title:line?line.slice(0,140):'Reel with no caption',description:r.caption?r.caption.slice(0,1000):null,
  channel_id:accountKey(r.username),channel:r.username,published_at:r.published_at,views:r.views,views_field:r.views_field,likes:r.likes,comments:r.comments,duration:r.duration,thumbnail:null,
  paid_partnership:r.paid,media_id:r.media_id,query,first_seen_at:seenAt,last_seen_at:seenAt,account:null,language:captionLanguage(r.caption),
  hashtags:r.hashtags,audio:r.audio,owner_name:r.full_name};
}

export type HashtagRead={videos:SweepVideo[];rows:number;unreadable:number;duplicates:number;too_old:number;
 /** The full name by video id, for the watchlist test (it is also stored as `owner_name`). */
 names:Map<string,string|null>;
 /** The cover image link by video id. Kept beside the videos, never stored: it is signed and expires within days. */
 covers:Map<string,string>};
/**
 * The hashtag run as candidates. The same reel comes back under two hashtags, and sometimes twice under
 * one, so it is kept once (by shortcode) under the first hashtag that found it. Reels older than
 * `withinDays` are dropped: an old reel's views an hour say nothing about what works now.
 */
export function readHashtagRows(rows:unknown[],hashtags:string[],now:Date,withinDays:number):HashtagRead{
 const out:HashtagRead={videos:[],rows:rows.length,unreadable:0,duplicates:0,too_old:0,names:new Map(),covers:new Map()};
 const seen=new Set<string>(),cutoff=now.getTime()-withinDays*86400000,stamp=now.toISOString();
 for(const row of rows){
  const r=readReel(row);
  if(!r){out.unreadable++;continue;}
  if(seen.has(r.code)){out.duplicates++;continue;}
  seen.add(r.code);
  if(Date.parse(r.published_at)<cutoff){out.too_old++;continue;}
  const echo=termEchoOf('Instagram',row),tag=hashtags.find(t=>t===echo)??null;
  out.videos.push(reelToVideo(r,tag?'#'+tag:hashtags.map(t=>'#'+t).join(' ')||'hashtag search',stamp));
  out.names.set(IG_PREFIX+r.code,r.full_name);
  if(r.cover)out.covers.set(IG_PREFIX+r.code,r.cover);
 }
 return out;
}

export type AccountRead={recent:RecentShort[];followers:number|null};
/**
 * The account run, grouped by account. Pinned reels are left out (the input asks the actor to skip them;
 * this is the second lock): a pinned reel is the creator's chosen best, not their usual. Paid partnerships
 * stay in the list, marked, so the chart shows them and the baseline skips them.
 */
export function readAccountRows(rows:unknown[]):Map<string,AccountRead>{
 const out=new Map<string,AccountRead>(),seen=new Set<string>();
 for(const row of rows){
  const r=readReel(row);
  if(!r||r.pinned||seen.has(r.code))continue;
  seen.add(r.code);
  const key=accountKey(r.username),a=out.get(key)??{recent:[],followers:null};
  a.recent.push({id:IG_PREFIX+r.code,published_at:r.published_at,views:r.views,...(r.paid?{paid:true}:{})});
  a.followers??=r.followers;
  out.set(key,a);
 }
 return out;
}

/* ---------------------------------------------------------------- caption language */

/** Scripts other than Latin, by the language a caption mostly in that script is taken to be in. */
const SCRIPTS:[RegExp,string][]=[[/\p{Script=Arabic}/u,'ar'],[/\p{Script=Thai}/u,'th'],[/\p{Script=Han}/u,'zh'],[/[\p{Script=Hiragana}\p{Script=Katakana}]/u,'ja'],
 [/\p{Script=Hangul}/u,'ko'],[/\p{Script=Cyrillic}/u,'ru'],[/\p{Script=Devanagari}/u,'hi'],[/\p{Script=Bengali}/u,'bn'],[/\p{Script=Hebrew}/u,'the owner'],[/\p{Script=Greek}/u,'el']];
/**
 * Common short words per language, for captions in Latin letters. Words two languages share ("a", "no", "do",
 * "se", "comment", "die") are left out of both, and so are loanwords every caption uses ("link", "DM", "bio").
 * `hi` here is Hindi written in Latin letters (Hinglish), the way most Indian creators caption.
 */
const WORDS:Record<string,Set<string>>=Object.fromEntries(Object.entries({
 en:'the and or but to of in on for with this that these those is are was were be been it its you your i my we our they their he she what how why when who which does did not can will just get got make from at by about all if so than then now before after here there more most every want need use using free best new first next have has had would should could know stop start save follow try learn build built works',
 es:'el la los las del que y en con por para pero es está están un una todo todos casi nadie te tu como cómo mi más muy lo al sin este esta esto hay cuando donde porque qué cuenta',
 pt:'os as da dos das em com para mas um uma não você isso isto mais muito seu sua são tudo aqui',
 fr:'le les des du une et est pour avec dans sur pas qui vous je ce cette mais plus tout',
 de:'der das und ist nicht mit für auf ein eine ich wir zu den dem auch wie mehr noch kann sind',
 id:'dan yang aku kamu ini itu di dari untuk dengan ada tidak bisa mau lagi juga saja sudah kirim lewat komen nya gratis cara buat pakai banget gak nggak kalau atau',
 hi:'hai hain nahi nahin koi baat mein ka ki ke ko kya kaise aur bhi tum aap yeh ye woh karo kar karna sab ek abhi sirf bas matlab yaar bhai apne apna liye'
}).map(([code,words])=>[code,new Set(words.split(' '))]));
/** Fewer letters than this, once hashtags, mentions and links are taken out, is too short to judge. */
const MIN_LETTERS=12;

/**
 * The language a caption is written in, by a cheap test that costs nothing: mostly a non-Latin script names
 * that script's language; Latin text is judged by which language's common words it uses most. Null when the
 * caption is only hashtags, too short, or no language clearly leads: unknown, which is kept and marked, never
 * dropped as foreign. A caption is what was typed, not what is said in the reel.
 */
export function captionLanguage(caption:string|null|undefined):string|null{
 const body=(caption??'').replace(/https?:\/\/\S+/g,' ').replace(/[#@][\p{L}\p{N}_.]+/gu,' ');
 const letters=body.match(/\p{L}/gu)??[];
 if(letters.length<MIN_LETTERS)return null;
 const latin=letters.filter(l=>/\p{Script=Latin}/u.test(l)).length;
 if(latin*2<letters.length){
  const counts=SCRIPTS.map(([re,code])=>[code,letters.filter(l=>re.test(l)).length] as const).sort((a,b)=>b[1]-a[1]);
  return counts[0][1]?counts[0][0]:null;
 }
 const words=body.toLowerCase().match(/[\p{L}']+/gu)??[];
 const hits=Object.entries(WORDS).map(([code,set])=>[code,words.filter(w=>set.has(w)).length] as const).sort((a,b)=>b[1]-a[1]);
 return hits[0][1]&&hits[0][1]>hits[1][1]?hits[0][0]:null;
}
/** Whether a caption may go on: no language test configured, an allowed language, or unknown (kept and marked). */
export const languageAllowed=(languages:string[],language:string|null|undefined)=>!languages.length||!language||languages.includes(language);

/* ---------------------------------------------------------------- the cover image for Jev */

/** TypeSafe's image limits (docs.typesafe.ai/images.md): each side 280 to 1568 px, 78,400 to 2,458,624 pixels, png or jpeg. */
const SIDE_MIN=280,SIDE_MAX=1568,PIXELS_MIN=78400,PIXELS_MAX=2458624,COVER_MAX_BYTES=3_000_000,COVER_TIMEOUT_MS=8000;
/** Width and height from a JPEG's frame header or a PNG's IHDR, or null. Enough to apply TypeSafe's limits without decoding. */
export function imageSize(b:Uint8Array):{format:'jpeg'|'png';width:number;height:number}|null{
 if(b.length>24&&b[0]===0x89&&b[1]===0x50&&b[2]===0x4e&&b[3]===0x47){const v=new DataView(b.buffer,b.byteOffset,b.byteLength);return {format:'png',width:v.getUint32(16),height:v.getUint32(20)};}
 if(b.length<4||b[0]!==0xff||b[1]!==0xd8)return null;
 for(let i=2;i+8<b.length;){
  if(b[i]!==0xff){i++;continue;}
  const m=b[i+1];
  if(m===0xff){i++;continue;}
  if(m===0xd8||m===0x01||(m>=0xd0&&m<=0xd7)){i+=2;continue;}
  if(m>=0xc0&&m<=0xcf&&m!==0xc4&&m!==0xc8&&m!==0xcc)return {format:'jpeg',height:(b[i+5]<<8)|b[i+6],width:(b[i+7]<<8)|b[i+8]};
  i+=2+((b[i+2]<<8)|b[i+3]);
 }
 return null;
}
const base64=(b:Uint8Array)=>{let s='';for(let i=0;i<b.length;i+=0x8000)s+=String.fromCharCode(...b.subarray(i,i+0x8000));return btoa(s);};
/**
 * A reel's cover as a Jev image, or null when it cannot be used: no link, a failed or slow fetch, too large, not a
 * png or jpeg, or outside TypeSafe's size limits (it rejects such images rather than resizing them, and this app has
 * no image library to resize with). Null means the gate is asked on the text alone, never that it is skipped.
 */
export async function coverImage(url:string|null|undefined,o:{fetcher?:Fetcher;signal?:AbortSignal}={}):Promise<JevImage|null>{
 if(!url||!/^https:\/\//.test(url))return null;
 try{
  const own=AbortSignal.timeout(COVER_TIMEOUT_MS),signal=o.signal&&typeof AbortSignal.any==='function'?AbortSignal.any([o.signal,own]):own;
  const r=await (o.fetcher??fetch)(url,{signal});
  if(!r.ok||Number(r.headers.get('content-length')??0)>COVER_MAX_BYTES)return null;
  const b=new Uint8Array(await r.arrayBuffer());
  if(b.length>COVER_MAX_BYTES)return null;
  const size=imageSize(b);
  if(!size||size.width<SIDE_MIN||size.height<SIDE_MIN||size.width>SIDE_MAX||size.height>SIDE_MAX||size.width*size.height<PIXELS_MIN||size.width*size.height>PIXELS_MAX)return null;
  return {data_base64:base64(b),format:size.format};
 }catch{return null;}
}

/**
 * The cover of a reel that was stored without one, read from the reel's own public page (its `og:image`, the picture a link
 * preview shows). No login, no Apify and no charge: one ordinary page request per reel, and only for the production-format
 * question, whose answer a caption alone cannot give. Best effort: Instagram may serve a login page instead (the deployed Worker's
 * address is more likely to get one than your machine), and then this is null and the question is asked on the text alone.
 * Switch it off with `production_cover_from_page` in config/new-formats.json.
 */
export async function reelPageCover(url:string|null|undefined,o:{fetcher?:Fetcher;signal?:AbortSignal}={}):Promise<JevImage|null>{
 if(!url||!/^https:\/\/www\.instagram\.com\//.test(url))return null;
 try{
  const own=AbortSignal.timeout(10000),signal=o.signal&&typeof AbortSignal.any==='function'?AbortSignal.any([o.signal,own]):own;
  const r=await (o.fetcher??fetch)(url,{signal,headers:{'User-Agent':'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'}});
  if(!r.ok)return null;
  const html=(await r.text()).slice(0,400000);
  const m=/<meta property="og:image" content="([^"]+)"/.exec(html);
  return m?await coverImage(m[1].replaceAll('&amp;','&'),o):null;
 }catch{return null;}
}

/* ---------------------------------------------------------------- spend */

/** This feature's sub-budget on the app's cycle row in lib/apify-budget.ts. */
export const IG_SCOPE='formats_ig';
/**
 * Earlier versions kept the Instagram total on its own row, `formats:ig:spend:<cycle start>`. Its total seeds
 * the cycle row's `formats_ig_usd` for the cycle that row belongs to, so moving to one ledger forgets nothing.
 * Delete this read once the billing cycle that started under the old row has ended. Null: the old row exists but is unreadable.
 */
async function legacy(db:D1Database,now:Date):Promise<{reserved_usd:number;usage_usd:number|null}|null>{
 const row=await db.prepare('SELECT detail FROM daily_jobs WHERE id=?').bind('formats:ig:spend:'+billingCycle(now).start.toISOString().slice(0,10)).first<{detail:string|null}>();
 if(!row)return {reserved_usd:0,usage_usd:null};
 try{const d=JSON.parse(row.detail||'{}') as {reserved_usd?:unknown;usage_usd?:unknown};
  if(typeof d.reserved_usd!=='number'||!Number.isFinite(d.reserved_usd)||d.reserved_usd<0)return null;
  return {reserved_usd:d.reserved_usd,usage_usd:typeof d.usage_usd==='number'&&Number.isFinite(d.usage_usd)?d.usage_usd:null};}catch{return null;}
}

export type InstagramMonth={reserved_usd:number|null;usage_usd:number|null;cycle:Cycle;reason:string|null};
/** This cycle's Instagram reservations. No row is a known $0; a failed read or an unreadable total is unknown, never $0. */
export async function instagramMonth(db:D1Database,now:Date=new Date()):Promise<InstagramMonth>{
 const cycle=billingCycle(now);
 try{
  const [row,old]=await Promise.all([db.prepare('SELECT detail FROM daily_jobs WHERE id=?').bind(cycle.key).first<{detail:string|null}>(),legacy(db,now)]);
  // NaN: the cycle row has no Instagram total yet, so the old row's total (if readable) is this cycle's.
  const field=scopeSpent(row?.detail,IG_SCOPE,NaN),reserved=Number.isNaN(field)?old?.reserved_usd??null:field;
  if(reserved===null)return {reserved_usd:null,usage_usd:null,cycle,reason:'the Instagram spend record is unreadable'};
  const usage=scopeSpent(row?.detail,IG_SCOPE+'_usage',NaN);
  return {reserved_usd:reserved,usage_usd:usage!==null&&!Number.isNaN(usage)?usage:old?.usage_usd??null,cycle,reason:null};
 }catch{return {reserved_usd:null,usage_usd:null,cycle,reason:'the Instagram spend record could not be read'};}
}

/* ---------------------------------------------------------------- the sweep */

export type IgSweepRun={at:string;status:'succeeded'|'partial'|'failed'|'skipped'|'refused';reason:string|null;hashtags:string[];
 /** Reels asked for, rows returned, and what became of them. */
 requested:number;returned:number;swept:number;duplicates:number;unreadable:number;too_old:number;
 /** Captions in a language the config does not allow, dropped before the shortlist; `unknown_language` were kept, too short to judge. */
 other_language:number;unknown_language:number;shortlisted:number;
 /** Shortlisted reels the format gate left out, by reason: stored (shown only when asked for), never sent to the paid account check. */
 left_out:LeftOutCounts;accounts_asked:number;accounts_checked:number;
 /** Accounts not bought because a check of them from the last `reuse_days` was reused, and how many of the accounts asked came from reels of earlier sweeps carried forward. Absent on older records. */
 accounts_reused?:number;carried?:number;dropped:ShortlistDrops|null;
 /** Jev's gate pass on the shortlist, before the account check. */
 jev:JevPass|null;
 /** The production-format pass on the same shortlist, with the cover while its link is fresh. Absent on records written before the field existed. */
 production?:JevPass|null;
 /** Worst case reserved before the runs; `usage_usd` is what Apify reported after, null when it reported nothing. */
 reserved_usd:number;usage_usd:number|null;run_ids:string[];errors:string[];next_offset:number};
export type ActorRunner=typeof runSearchActor;
const mills=(n:number)=>Math.round(n*1000)/1000;
const usd=(n:number)=>'$'+n.toFixed(2);

/**
 * One Instagram sweep: a hashtag search, the language test, the shortlist, Jev's format gate, then one account
 * run for the most promising accounts the gate kept, then store. Two actor starts at most. Each is reserved first: the
 * per-sweep cap here, then lib/apify-budget.ts (freeze, per-run ceiling, cycle budget and this feature's monthly
 * cap, in one statement). The figure reserved is the worst case and is also the run's own charge ceiling.
 *
 * `owner` is true only for the Sweep now button after the owner confirmed the quoted price: it lifts the
 * freeze the way POST /api/scrape does and nothing else. A missing switch, key or budget is an answer,
 * not an error, and costs nothing.
 */
export async function sweepInstagram(db:D1Database,env:Env,options:{cfg:FormatsConfig;now?:Date;offset?:number;signal?:AbortSignal;owner?:boolean;runActor?:ActorRunner;
 jevCap?:number;prodCap?:number;fetcher?:Fetcher;watchlist?:()=>Promise<Set<string>>;collected?:()=>Promise<Known>}):Promise<IgSweepRun>{
 const now=options.now??new Date(),cfg=options.cfg,ig=cfg.instagram,at=now.toISOString(),offset=options.offset??0;
 const out:IgSweepRun={at,status:'skipped',reason:null,hashtags:[],requested:0,returned:0,swept:0,duplicates:0,unreadable:0,too_old:0,other_language:0,unknown_language:0,shortlisted:0,left_out:noLeftOut(),
  accounts_asked:0,accounts_checked:0,accounts_reused:0,carried:0,dropped:null,jev:null,production:null,reserved_usd:0,usage_usd:null,run_ids:[],errors:[],next_offset:offset};
 if(!ig.enabled)return {...out,reason:IG_OFF_CONFIG};
 if(!instagramSwitchedOn(env))return {...out,reason:IG_OFF};
 const token=env.APIFY_TOKEN?.trim();
 if(!token)return {...out,reason:NO_APIFY};
 const plan=planHashtags(ig,offset);out.hashtags=plan.hashtags;out.requested=plan.hashtags.length*ig.reels_per_hashtag;
 // Read what the shortlist compares against before anything is bought: without it a watched account or a
 // collected post would be paid for and stored as new, so a failed read stops here, free.
 let ctx;
 try{ctx=await readContext(db,options);}
 catch{return {...out,status:'failed',reason:'Could not read the watchlist and the collected posts to compare against, so Instagram was not searched and nothing was charged.'};}
 const {watch,collected,dismissed}=ctx;
 const runActor=options.runActor??runSearchActor;
 const plain=(e:unknown,fallback:string)=>(e instanceof Error?e.message:fallback).replaceAll(token,'[redacted]').slice(0,300);
 /** Null when the run may start; otherwise the reason it may not, with nothing reserved for it anywhere. */
 const buy=async(cost:number,what:string):Promise<string|null>=>{
  if(out.reserved_usd+cost>ig.budget.per_sweep_usd+1e-9)return `${what} could cost up to ${usd(cost)}, which with the ${usd(out.reserved_usd)} already reserved passes the ${usd(ig.budget.per_sweep_usd)} limit for one sweep. It was not started and nothing was charged.`;
  let old;try{old=await legacy(db,now);}catch{old=null;}
  if(!old)return `This month's Instagram spend could not be read, so ${what.toLowerCase()} was not started. Nothing was charged.`;
  const r=await reservePaidRun(db,env,{actor:what.toLowerCase(),maxChargeUsd:cost,now,ownerConfirmed:options.owner===true,scope:{key:IG_SCOPE,capUsd:ig.budget.monthly_usd,label:'New formats Instagram',seedUsd:old.reserved_usd}});
  if(!r.ok)return r.reason;
  out.reserved_usd=mills(out.reserved_usd+cost);
  return null;
 };
 const used=async(usage:unknown)=>{if(typeof usage==='number'&&Number.isFinite(usage)&&usage>=0){out.usage_usd=(out.usage_usd??0)+usage;await noteScopeUsage(db,now,IG_SCOPE,usage);}};
 const tuning={signal:options.signal,waits:1,timeoutMs:100000};

 const hashtagUsd=hashtagRunCost(ig,plan.hashtags.length);
 const refused=await buy(hashtagUsd,'The Instagram hashtag search');
 if(refused)return {...out,status:'refused',reason:refused};
 let read;
 try{
  // resultsType reels and nothing else: no add-on of this actor is switched on.
  const {rows,run}=await runActor(IG_HASHTAG_ACTOR,{hashtags:plan.hashtags,resultsType:'reels',resultsLimit:ig.reels_per_hashtag},token,{...tuning,maxChargeUsd:hashtagUsd,items:out.requested},async started=>{out.run_ids.push(started.id);});
  await used(run.usageTotalUsd);
  out.returned=rows.length;
  read=readHashtagRows(rows.slice(0,out.requested),plan.hashtags,now,ig.published_within_days);
 }catch(e){const reason=plain(e,'The Instagram hashtag search failed');return {...out,status:'failed',reason,errors:['hashtag search: '+reason]};}
 out.swept=read.videos.length;out.duplicates=read.duplicates;out.unreadable=read.unreadable;out.too_old=read.too_old;out.next_offset=plan.next;

 // Free tests first. A caption in a language the owner cannot learn from is dropped before the shortlist, so it can
 // never reach the paid account check; an unknown one (hashtags only, too short) stays and is marked.
 const readable=read.videos.filter(v=>languageAllowed(ig.languages,v.language));
 out.other_language=read.videos.length-readable.length;out.unknown_language=readable.filter(v=>!v.language).length;
 const rules=instagramRules(ig,cfg.badges);
 const code=(v:SweepVideo)=>v.id.slice(IG_PREFIX.length);
 const isCollected=(v:SweepVideo)=>(!!v.media_id&&collected.ids.has('instagram:'+v.media_id))||[v.url,`https://www.instagram.com/reel/${code(v)}`,`https://www.instagram.com/p/${code(v)}`,`https://www.instagram.com/reels/${code(v)}`].some(u=>collected.urls.has(normaliseUrl(u)));
 // The full name is not stored, so its watchlist test runs here; the username test runs inside the shortlist.
 const named=readable.filter(v=>!onWatchlist(watch,read.names.get(v.id)));
 const {keep,dropped}=shortlist(named,rules.shortlist,{watch,collected:isCollected,dismissed},now);
 out.dropped={...dropped,watchlist:dropped.watchlist+readable.length-named.length,language:out.other_language};

 // Jev's format gate next (a fraction of a cent a call), with the cover image while its link is fresh, so the paid
 // account check goes to talking formats: confirmed talking first, then not confirmed (cannot tell, no key, or past
 // the cap), fastest first within each. A reel the gate left out is stored and counted by reason, never paid for.
 // Niche plays no part here any more: a format from another niche is still a format.
 const jev=await readJev(db,keep.map(v=>v.id));
 const cover=ig.jev_cover_image?(v:SweepVideo)=>coverImage(read.covers.get(v.id),{fetcher:options.fetcher,signal:options.signal}):undefined;
 out.jev=await scoreFit(db,env,keep,jev,{cap:options.jevCap??0,now,fetcher:options.fetcher,signal:options.signal,cover});
 // How each reel is made comes next, in its own question and with the same cover, so a split screen or a skit the owner does not
 // want is known before the paid account check and never gets one. Asked only about reels the gate kept in play.
 const prod=await readProd(db,keep.map(v=>v.id));
 // A reel the owner said is not your niche is left out before anything is asked or bought for it (lib/niche-feedback.ts).
 const niche=await readNiche(db),ownerOut=(v:SweepVideo)=>radarOwner(niche.book,{id:v.id,channel:v.channel,platform:'Instagram'})?.verdict==='out';
 out.production=await scoreProduction(db,env,keep.filter(v=>!ownerOut(v)&&gateOf(jevGate(v,jev.get(v.id))).verdict!=='left_out'),prod,{cap:options.prodCap??0,now,fetcher:options.fetcher,signal:options.signal,cover});
 // A reel never asked how it is made is not held back here (the label pass asks it soon): only an answer in your do-not-want list, or
 // "cannot tell", moves it. The page is stricter and lists a reel as confirmed only once the question has been answered.
 const withProd=(v:SweepVideo,a:ReturnType<typeof jevGate>,from=prod)=>a?{...a,production:productionOf(v,from.get(v.id))??undefined}:a;
 const gate=(v:SweepVideo)=>ownerOut(v)?OWNER_OUT_GATE:gateOf(withProd(v,jevGate(v,jev.get(v.id))),cfg.excluded_formats);
 for(const v of keep){const g=gate(v);if(g.reason)out.left_out[g.reason]++;}
 // Spend the account checks where they count. Reels the default list will show (gate kept)
 // first: those carried forward from earlier sweeps that never got a check, then this sweep's, then this sweep's not
 // confirmed ones if a slot is left. An account checked in the last `reuse_days` is not bought again: its stored reels
 // are reused. Same caps and price as before: at most `max_accounts` in one run.
 const earlier=await readStored(db);
 const fresh=new Set(keep.map(v=>v.id)),reuseFrom=now.getTime()-ig.account_check.reuse_days*86400000;
 const recentCheck=new Map<string,AccountCheck>();
 for(const v of earlier.videos){const a=v.account;if(!a||platformOf(v)!=='Instagram'||!(Date.parse(a.checked_at)>=reuseFrom))continue;
  const b=recentCheck.get(v.channel_id);if(!b||Date.parse(a.checked_at)>Date.parse(b.checked_at))recentCheck.set(v.channel_id,a);}
 const fastest=(a:SweepVideo,b:SweepVideo)=>(perHour(b.views,b.published_at,now)??0)-(perHour(a.views,a.published_at,now)??0);
 // Gate by Jev's stored answer: the sweep does not read Claude's descriptions (the page does).
 const carried=earlier.videos.filter(v=>platformOf(v)==='Instagram'&&!fresh.has(v.id)&&!v.account&&!dismissed.has(v.id)&&!ownerOut(v)&&gateOf(withProd(v,jevGate(v,earlier.jev.get(v.id)),earlier.prod),cfg.excluded_formats).verdict==='kept').sort(fastest);
 const order=[...carried,...keep.filter(v=>gate(v).verdict==='kept'),...keep.filter(v=>gate(v).verdict==='unconfirmed')];
 out.accounts_reused=new Set(order.filter(v=>recentCheck.has(v.channel_id)).map(v=>v.channel_id)).size;
 const accounts=[...new Map(order.filter(v=>!recentCheck.has(v.channel_id)).map(v=>[v.channel_id,v.channel])).entries()].slice(0,ig.account_check.max_accounts);
 const carriedIds=new Set(carried.map(v=>v.channel_id));out.carried=accounts.filter(([id])=>carriedIds.has(id)).length;
 let checked=new Map<string,AccountRead>();
 if(accounts.length){
  out.accounts_asked=accounts.length;
  const accountUsd=accountRunCost(ig,accounts.length);
  const no=await buy(accountUsd,'The Instagram account check');
  if(no)out.errors.push('account check: '+no);
  else try{
   // Every paid add-on of this actor is left out, which leaves it off: no transcript, no downloaded video, no share counts.
   const {rows,run}=await runActor(IG_REEL_ACTOR,{username:accounts.map(([,name])=>name),resultsLimit:ig.account_check.reels_per_account,skipPinnedPosts:true},token,
    {...tuning,maxChargeUsd:accountUsd,items:accounts.length*ig.account_check.reels_per_account},async started=>{out.run_ids.push(started.id);});
   await used(run.usageTotalUsd);
   checked=readAccountRows(rows);
  }catch(e){out.errors.push('account check: '+plain(e,'The Instagram account check failed'));}
 }
 out.accounts_checked=accounts.filter(([id])=>checked.has(id)).length;

 /**
  * The account block a reel is stored with: this sweep's read of its account; else a check of the same account from the
  * last `reuse_days`; else the reel's own earlier check. A reused or earlier check is re-judged on today's view count with
  * the history and the clock it was read with, so the usual does not move and the multiple always matches the views
  * shown beside it (an earlier version let a re-seen reel keep its old multiple under new views).
  */
 const checkOf=(v:SweepVideo,old:SweepVideo|null):AccountCheck|null=>{
  const a=checked.get(v.channel_id);
  if(a)return checkAccount(v,a.recent,rules,{subscribers:a.followers,handle:v.channel},now,'reel');
  const prior=recentCheck.get(v.channel_id)??old?.account??null;
  return prior?checkAccount(v,prior.recent,rules,{subscribers:prior.subscribers,handle:prior.handle??v.channel},new Date(prior.checked_at),'reel'):null;
 };
 const stored=await saveCandidates(db,keep,at,(v,old)=>({...v,account:checkOf(v,old)}));
 // A carried reel whose account was read now gets its check, and its own fresh view count when the read included it.
 const carriedNow=carried.filter(v=>checked.has(v.channel_id));
 if(carriedNow.length)await saveCandidates(db,carriedNow,at,v=>{const seen=checked.get(v.channel_id)!.recent.find(r=>r.id===v.id);
  const w=seen&&seen.views!==null?{...v,views:seen.views,last_seen_at:at}:v;return {...w,account:checkOf(w,null)};});
 out.shortlisted=stored.length;
 await prune(db,now,cfg.keep_days);
 out.status=out.errors.length?'partial':'succeeded';out.reason=out.errors[0]??null;
 return out;
}
