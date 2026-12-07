import type {Platform} from './model';
import type {SourceConfig} from './normalize';

/**
 * Adding a competitor used to be three hand edits: an `account()` line in lib/model.ts, a source
 * entry in config/sources.json copied from a sibling, and a profile URL PUT into the shared Apify
 * task input. This module is the machine-readable half of that job.
 *
 * It has no D1 and no network in the parsing half deliberately, so the rules a person actually
 * trips over (a share token on a pasted link, a duplicate, a starved shared task) are testable
 * without a database or an Apify account.
 */

export type ParsedProfile={platform:Platform;handle:string;url:string};
export type ParseResult={ok:true;profile:ParsedProfile}|{ok:false;reason:string};

/**
 * Per-profile item allowance on a shared Apify task.
 *
 * A shared task fills its dataset in start-URL order until it hits `maxItems`, so a profile added
 * without raising the ceiling takes its posts out of whoever is last in the list. It has already
 * happened once: the TikTok task capped at 160, example_creator_three took 98, example_creator_one 43 and
 * example_creator_three 19, and example_creator_one was never reached at all.
 */
export const PER_PROFILE_ALLOWANCE=60;

const HOSTS:Record<string,Platform>={'instagram.com':'Instagram','tiktok.com':'TikTok','youtube.com':'YouTube','youtu.be':'YouTube','facebook.com':'Facebook','fb.com':'Facebook'};
// Host prefixes that only ever mean "the mobile or link-shim version of the same site".
const PREFIXES=['www.','m.','mobile.','web.','l.','ln.','en-gb.','de-de.'];
// First path segments that belong to a post, a search or an account screen, never to a profile.
const RESERVED:Record<Platform,string[]>={
 Instagram:['p','reel','reels','tv','stories','explore','accounts','direct','challenge','s','share','locations','directory'],
 TikTok:['video','tag','music','discover','foryou','following','live','search','effect','t','embed'],
 YouTube:['watch','shorts','playlist','results','feed','embed','live','hashtag','post','source','account','gaming'],
 Facebook:['watch','reel','reels','groups','events','marketplace','pages','gaming','story.php','permalink.php','photo.php','sharer','plugins','login','marketplace']
};
const HANDLE:Record<Platform,RegExp>={Instagram:/^[a-z0-9._]{1,30}$/,TikTok:/^[a-z0-9._]{2,24}$/,YouTube:/^[a-z0-9._-]{3,30}$/i,Facebook:/^[a-z0-9.]{5,50}$/};
const CHANNEL_ID=/^UC[A-Za-z0-9_-]{22}$/;
export const PLATFORMS:Platform[]=['Instagram','TikTok','YouTube','Facebook'];

const fail=(reason:string):ParseResult=>({ok:false,reason});
// Only Instagram takes "an". The reason string is read by a person, so it reads like a sentence.
const article=(platform:Platform)=>platform==='Instagram'?'an':'a';

/** The canonical profile address for a handle, in the exact shape the Apify tasks already hold. */
export function profileUrl(platform:Platform,handle:string):string{
 if(platform==='Instagram')return `https://www.instagram.com/${handle}/`;
 if(platform==='TikTok')return `https://www.tiktok.com/@${handle}`;
 if(platform==='Facebook')return `https://www.facebook.com/${handle}`;
 return CHANNEL_ID.test(handle)?`https://www.youtube.com/channel/${handle}`:`https://www.youtube.com/@${handle}`;
}

/** The existing key convention, `<handle>-<Platform>`. It is the primary key of every downstream table. */
export const accountIdFor=(handle:string,platform:Platform)=>`${handle}-${platform}`;

/** Instagram, TikTok and Facebook handles resolve case-insensitively; a YouTube channel id does not. */
const canonical=(platform:Platform,handle:string)=>platform==='YouTube'&&CHANNEL_ID.test(handle)?handle:handle.toLowerCase();

function readHost(hostname:string):{platform:Platform;short:boolean}|null{
 let host=hostname.toLowerCase().replace(/\.$/,'');
 // A TikTok share shim resolves server-side only, so the handle genuinely is not in the link.
 if(/^(vm|vt)\.tiktok\.com$/.test(host))return {platform:'TikTok',short:true};
 if(host==='fb.watch')return {platform:'Facebook',short:true};
 for(const prefix of PREFIXES)if(host.startsWith(prefix)){host=host.slice(prefix.length);break;}
 const platform=HOSTS[host];
 return platform?{platform,short:host==='youtu.be'}:null;
}

/**
 * Turn whatever a person pasted into a bare handle.
 *
 * Accepts a full URL, a mobile or www host, an `@` prefix, a trailing slash, a post or video URL
 * that still names its creator, and any query string at all: a share token such as `?stkn=...`,
 * `?igsh=...` or a UTM tail is dropped with the rest of the query, which is the single messiest
 * form of paste and the one that used to produce a handle nothing could ever match.
 *
 * `expected` is the platform the form has selected. A mismatch is reported rather than silently
 * accepted, because filing an Instagram profile under TikTok produces an account that can never
 * collect and whose rows every later sync rejects on the handle check.
 */
export function parseProfile(input:string,expected?:Platform|null):ParseResult{
 const raw=String(input??'').trim().replace(/^[<"'\s]+/,'').replace(/[>"'\s]+$/,'');
 if(!raw)return fail('Paste a profile URL or a handle.');
 // A handle legitimately contains dots (example_creator_three, example_creator_three, example_creator_two), so "it has a dot"
 // cannot be the test for a hostname or every one of those reads as a domain. A paste is a URL
 // when it carries a scheme, when it starts with a host this app supports, or when it has a path
 // or query at all.
 const bare=raw.replace(/\/+$/,'');
 const looksLikeUrl=/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)||/^(?:[a-z0-9-]+\.)*(instagram\.com|tiktok\.com|youtube\.com|youtu\.be|facebook\.com|fb\.com|fb\.watch)(?:[/?#]|$)/i.test(raw)||bare.includes('/')||bare.includes('?');
 let platform:Platform|null=null;
 let handle:string|null=null;

 if(looksLikeUrl){
  let url:URL;
  try{url=new URL(/^[a-z]+:\/\//i.test(raw)?raw:'https://'+raw);}
  catch{return fail('That does not parse as a web address. Paste the profile link from the browser bar, or just the handle.');}
  if(url.protocol!=='http:'&&url.protocol!=='https:')return fail('Only http and https profile links are accepted.');
  const host=readHost(url.hostname);
  if(!host)return fail(`${url.hostname} is not Instagram, TikTok, YouTube or Facebook. Paste a profile on one of those four.`);
  if(host.short)return fail('That is a share shortlink and the handle is not in it. Open it, then paste the address of the profile it lands on.');
  platform=host.platform;
  // Dropping search and hash here is what removes ?stkn=, ?igsh= and every UTM tail at once.
  const segments=url.pathname.split('/').map(s=>{try{return decodeURIComponent(s);}catch{return s;}}).filter(Boolean);
  if(!segments.length)return fail(`That is the ${platform} home page, not a profile.`);
  const first=segments[0];
  const lower=first.toLowerCase();
  if(platform==='YouTube'){
   if(lower==='channel'||lower==='c'||lower==='user'){
    if(!segments[1])return fail('That YouTube link names no channel. Open the channel and paste its address.');
    handle=segments[1];
   }else if(first.startsWith('@'))handle=first.slice(1);
   else if(RESERVED.YouTube.includes(lower))return fail('That is a YouTube video or listing URL, not a channel. Open the channel and paste that address.');
   else handle=first;
  }else if(platform==='TikTok'){
   if(first.startsWith('@'))handle=first.slice(1);
   else if(RESERVED.TikTok.includes(lower))return fail('That is a TikTok video or tag URL with no creator in it. Open the creator and paste that address.');
   else handle=first;
  }else if(platform==='Facebook'){
   if(lower==='profile.php'||lower==='people')return fail('Facebook numeric profile links cannot be collected. Paste the page or vanity URL instead.');
   if(RESERVED.Facebook.includes(lower))return fail('That is a Facebook post or listing URL, not a profile. Open the profile and paste that address.');
   handle=first;
  }else{
   if(RESERVED.Instagram.includes(lower))return fail('That is an Instagram post or reel URL with no creator in it. Open the creator and paste that address.');
   handle=first;
  }
 }else{
  // A bare handle carries no platform, so the form's selection is the only thing that can supply one.
  if(!expected)return fail('A bare handle does not say which platform it is on. Pick a platform, or paste the full profile URL.');
  platform=expected;
  handle=bare.replace(/^@+/,'');
 }

 if(!handle)return fail('No handle in that link. Open the profile and paste the address it shows.');
 handle=handle.replace(/^@+/,'').replace(/\/+$/,'');
 handle=canonical(platform,handle);
 const valid=platform==='YouTube'?CHANNEL_ID.test(handle)||HANDLE.YouTube.test(handle):HANDLE[platform].test(handle);
 if(!valid)return fail(`"${handle}" is not a valid ${platform} handle.`);
 if(/^\.+$/.test(handle))return fail('A handle cannot be only dots.');
 if(expected&&expected!==platform)return fail(`That is ${article(platform)} ${platform} profile, but ${expected} is selected. Change the platform or paste ${article(expected)} ${expected} profile.`);
 return {ok:true,profile:{platform,handle,url:profileUrl(platform,handle)}};
}

export type KnownAccount={account_id:string;handle:string;platform:Platform;origin:'roster'|'config'|'registry';created_at?:string};

/**
 * Why this handle cannot be added again, or null when it is genuinely new.
 *
 * A second entry for the same creator would split their posts across two account ids, and every
 * per-account baseline in lib/model.ts is the median of that account's own earlier posts. Half a
 * history produces a median that is quietly wrong rather than obviously missing, so a duplicate is
 * refused with the id it collides with instead of being created.
 *
 * The handle is checked as well as the derived key, because an account whose creator name differs
 * from its handle (example_creator_two collects for example_creator_two) would otherwise slip past the key check.
 */
export function duplicateReason(handle:string,platform:Platform,known:KnownAccount[]):string|null{
 const id=accountIdFor(handle,platform);
 const hit=known.find(k=>k.account_id===id||(k.platform===platform&&k.handle.toLowerCase()===handle.toLowerCase()));
 if(!hit)return null;
 // Said in your words: where the account is recorded in the code is not your to look up.
 const where=hit.origin==='roster'?'is already on your watchlist'
  :hit.origin==='config'?'is already one of your collected sources'
  :`was already added through this form${hit.created_at?' on '+hit.created_at.slice(0,10):''}`;
 return `@${handle} ${where} as ${hit.account_id}. Enable or re-enable it on this page instead of adding it a second time.`;
}

/**
 * The existing config entry a new competitor inherits its field mapping from.
 *
 * config/sources.json is the only field-mapping source of truth, so a new source copies a
 * sibling's `fields` map rather than restating it. Hand-writing that map is how a source ends up
 * reading `views` from a key its actor does not publish and reporting an empty account as a fact.
 */
export function siblingFor(platform:Platform,configs:SourceConfig[]):SourceConfig|null{
 const onPlatform=configs.filter(s=>s.platform===platform&&s.type==='apify'&&!s.fallback);
 // Prefer a live competitor on the same shared task: it is the closest thing to the row being added.
 return onPlatform.find(s=>s.enabled&&s.shared_task_env)??onPlatform.find(s=>s.shared_task_env)??onPlatform.find(s=>s.enabled)??onPlatform[0]??null;
}

/**
 * The new ceiling for a shared task that just gained a profile.
 *
 * Always upward. A task with no ceiling recorded gets one sized for the list it now holds, so the
 * first add to an uncapped task does not read as a reduction.
 */
export function raisedCap(current:number|null|undefined,profileCount:number,added=1):number{
 const floor=Math.max(1,profileCount)*PER_PROFILE_ALLOWANCE;
 if(typeof current!=='number'||!Number.isFinite(current)||current<=0)return floor;
 return current+PER_PROFILE_ALLOWANCE*Math.max(1,added);
}

/**
 * The new ceiling for a shared task that just lost a profile.
 *
 * Symmetric with `raisedCap`, so removing a profile and putting it back leaves the budget where it
 * started instead of ratcheting upward every cycle. It can only ever go down, and never below what
 * the remaining profiles already had: the floor is one allowance each, but capped at the current
 * value so a task that was always tight (thirteen Instagram profiles sharing two hundred items)
 * cannot be pushed UP by a removal.
 */
export function loweredCap(current:number|null|undefined,profileCount:number):number|null{
 if(typeof current!=='number'||!Number.isFinite(current)||current<=0)return typeof current==='number'?current:null;
 const floor=Math.min(current,Math.max(0,profileCount)*PER_PROFILE_ALLOWANCE);
 return Math.max(floor,current-PER_PROFILE_ALLOWANCE);
}

export type Starvation={starved:boolean;reason:string|null};

/**
 * The signature of a shared task that ran out of budget rather than out of posts.
 *
 * A run that returns exactly `maxItems` did not finish the list; it stopped at the ceiling. Every
 * profile after the point the budget ran out reports zero posts, and zero posts is indistinguishable
 * from a genuinely quiet creator unless this is said out loud. So it is said out loud.
 */
export function starvationSignature(rowCount:number,maxItems:number|null|undefined,profiles:number):Starvation{
 if(typeof maxItems!=='number'||!Number.isFinite(maxItems)||maxItems<=0)return {starved:false,reason:null};
 if(rowCount<maxItems)return {starved:false,reason:null};
 // A single-profile task truncates that one account's own history; a shared task truncates the
 // list. Both are the same bug, but only one of them can be described as later profiles going
 // unreached, and saying that about a task with one profile would be false.
 const shared=profiles>1;
 return {starved:true,reason:`Starved: the run returned exactly maxItems (${maxItems}), so the actor stopped at the ceiling instead of finishing. ${shared?`This task collects ${profiles} profiles in start-URL order, so the ones at the end are empty because they were never reached, not because they posted nothing.`:'This account has more posts than the run was allowed to collect, so the oldest of them are missing rather than absent.'} Raise maxItems by about ${PER_PROFILE_ALLOWANCE} per profile.`};
}

// The registry of competitors added through the dashboard.
//
// The Worker has no filesystem, so a route cannot append to config/sources.json or lib/model.ts:
// both are baked into the deployed bundle and a file edit would need a redeploy to take effect.
// This table is the runtime half of those two files. Its `field_map` is COPIED from the sibling
// config entry rather than written by hand, so config/sources.json stays the authority on shape,
// and lib/sources.ts projects these rows into the same `sources` table the static accounts use.
export type CompetitorRow={account_id:string;creator:string;handle:string;platform:Platform;tier:number;url:string|null;source_type:'apify'|'yt-dlp';shared_task_env:string|null;require_video:number;field_map:string;inherited_from:string|null;enabled:number;in_task:number;task_max_items:number|null;created_at:string;updated_at:string};

/**
 * Every registered competitor.
 *
 * A database that has not run migration 0006 answers with an empty list rather than throwing:
 * this is read on the sync path and on every source listing, and a missing table must not be able
 * to take collection down for the twenty-four accounts that do not need it.
 */
export async function listCompetitors(db:D1Database):Promise<CompetitorRow[]>{
 try{
  const {results}=await db.prepare('SELECT * FROM competitors ORDER BY created_at').all<CompetitorRow>();
  return results??[];
 }catch{return [];}
}

// A handle that appeared in a shared task's dataset and matches no account we watch.
//
// A shared task scrapes whatever its start-URL list holds, and that list can be edited in Apify by
// a person who never touched this app. Those rows fail the owner-handle check in lib/normalize.ts
// and are dropped, correctly, because nothing here knows whose posts they are. Dropping them
// silently is the part that is wrong: the handle is evidence that someone is already paying to
// scrape a creator the dashboard cannot show, and it is exactly the input the add form wants.
export type UnrecognisedHandle={id:string;handle:string;platform:Platform;task_env:string|null;posts_count:number;first_seen_at:string;last_seen_at:string};

export const unrecognisedId=(platform:Platform,handle:string)=>`${platform}:${handle.toLowerCase()}`;

/** Unrecognised handles, most posts first. Absent table answers empty, as the registry does. */
export async function listUnrecognised(db:D1Database):Promise<UnrecognisedHandle[]>{
 try{
  const {results}=await db.prepare('SELECT * FROM unrecognised_handles ORDER BY posts_count DESC, handle').all<UnrecognisedHandle>();
  return results??[];
 }catch{return [];}
}

/** The handles nothing watches now. A row outlives the moment its account is added to the registry or the config, and the form must not offer a watched account as a find. */
export const stillUnrecognised=(rows:UnrecognisedHandle[],watched:readonly {platform:string;handle:string}[])=>rows.filter(u=>!watched.some(a=>a.platform===u.platform&&a.handle.toLowerCase()===u.handle.toLowerCase()));

/**
 * Record what a run saw. `posts_count` is overwritten rather than accumulated: it is the count in
 * the most recent run, not a running total, and a total would keep growing across syncs that read
 * the same dataset twice and imply activity that never happened.
 */
export async function recordUnrecognised(db:D1Database,seen:{handle:string;platform:Platform;task_env:string|null;posts:number}[],now:string):Promise<void>{
 if(!seen.length)return;
 try{
  await db.batch(seen.map(s=>db.prepare('INSERT INTO unrecognised_handles (id,handle,platform,task_env,posts_count,first_seen_at,last_seen_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET posts_count=excluded.posts_count,task_env=excluded.task_env,last_seen_at=excluded.last_seen_at')
   .bind(unrecognisedId(s.platform,s.handle),s.handle.toLowerCase(),s.platform,s.task_env,s.posts,now,now)));
 }catch{/* the table lands with a migration; a Worker running ahead of it must still sync */}
}

/** Forget a handle once it is watched, so the add form stops offering it. */
export async function clearUnrecognised(db:D1Database,platform:Platform,handle:string):Promise<void>{
 try{await db.prepare('DELETE FROM unrecognised_handles WHERE id=?').bind(unrecognisedId(platform,handle)).run();}
 catch{/* nothing to forget on a database without the table */}
}

/** The `fields` map stored with a row, or null when it was written by something that is not this route. */
export function fieldMapOf(row:CompetitorRow):SourceConfig['fields']|null{
 try{const parsed=JSON.parse(row.field_map);return parsed&&typeof parsed==='object'?parsed as SourceConfig['fields']:null;}
 catch{return null;}
}

/** A registry row read back as the config entry the collector understands. */
export function toSourceConfig(row:CompetitorRow):SourceConfig|null{
 const fields=fieldMapOf(row);
 if(!fields)return null;
 return {account_id:row.account_id,handle:row.handle,platform:row.platform,type:row.source_type,enabled:row.enabled===1,shared_task_env:row.shared_task_env??undefined,require_video:row.require_video===1,fields};
}

/**
 * The config/sources.json entry and the lib/model.ts line this row stands in for.
 *
 * Returned to the caller so an addition made at runtime can be promoted into the repo when
 * convenient, without anyone having to reconstruct it from the database by hand.
 */
export function repoSnippets(row:CompetitorRow):{source_entry:string;account_line:string}{
 const fields=fieldMapOf(row)??{};
 const entry:Record<string,unknown>={account_id:row.account_id,handle:row.handle,platform:row.platform,type:row.source_type,enabled:row.enabled===1};
 if(row.shared_task_env)entry.shared_task_env=row.shared_task_env;
 entry.require_video=row.require_video===1;
 entry.fields=fields;
 const url=row.url?`'${row.url}'`:'null';
 return {source_entry:JSON.stringify(entry,null,1),account_line:`account('${row.creator}','${row.handle}','${row.platform}',${row.tier},false,${url})`};
}
