// The one normalizer: the Worker sync and POST /api/import import this directly (the CLI re-export in scripts/ was removed with the local collector).
// local collector. No Buffer or Node built-ins, so it runs in the Worker runtime.
/**
 * A dotted path, or several joined by `|` tried in order. Instagram actors disagree on where the play
 * count lives (apidojo: video.playCount, apify/instagram-reel-scraper: videoPlayCount, with
 * videoViewCount and igPlayCount as older names), so one field map has to read all of them.
 */
export const get=(object:unknown,path:string|null|undefined):unknown=>{
 if(!path)return null;
 for(const p of path.split('|')){const v=p.split('.').reduce<unknown>((v,k)=>(v as Record<string,unknown>|null|undefined)?.[k],object);if(v!=null)return v;}
 return null;
};

const HEAVY=['automatic_captions','subtitles','formats','requested_formats','thumbnails','heatmap','chapters','subtitleInformation','carouselMedia','_format_sort_fields','fragments'];
// Keys the ingest path reads to derive hook, CTA, format class and theme tags.
const KEEP=['caption','text','description','title','isCarousel'];
const MAX_RAW_BYTES=131072;
const byteLength=(s:string)=>new TextEncoder().encode(s).length;

// `any` on purpose: the caller reads fields of a source row whose shape is the source's, and checks each one itself.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function slim(raw:unknown):any{
 if(!raw||typeof raw!=='object')return raw;
 const out:Record<string,unknown>={};for(const [k,v] of Object.entries(raw as Record<string,unknown>))if(!HEAVY.includes(k))out[k]=v;
 if(byteLength(JSON.stringify(out))<=MAX_RAW_BYTES)return out;
 // Backstop, so one bulky new key in a source cannot blow the import limit again.
 const small:Record<string,unknown>={raw_truncated:true};for(const k of KEEP)if(out[k]!==undefined)small[k]=out[k];
 return small;
}

const numeric=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:null;

/**
 * Duration in seconds. Instagram and TikTok report a (fractional) number, but
 * streamers/youtube-scraper reports a clock string like "00:00:31", so a plain numeric guard
 * would silently drop every YouTube duration. Accepts "SS", "MM:SS" and "HH:MM:SS".
 */
const seconds=(v:unknown):number|null=>{
 const n=numeric(v);
 if(n!==null)return n;
 if(typeof v!=='string')return null;
 const parts=v.trim().split(':');
 if(parts.length<1||parts.length>3||!parts.every(p=>/^\d+(\.\d+)?$/.test(p)))return null;
 const total=parts.reduce((acc,p)=>acc*60+Number(p),0);
 return Number.isFinite(total)&&total>=0?total:null;
};

export type FieldMap={id:string;url:string;published_at:string;handle:string;views?:string|null;likes?:string|null;comments?:string|null;saves?:string|null;duration?:string|null;is_video?:string|null;caption?:string|null};
export type SourceConfig={account_id:string;handle:string;platform:'Instagram'|'TikTok'|'YouTube'|'Facebook';type:'apify'|'yt-dlp';enabled:boolean;task_env?:string;task_env_legacy?:string;shared_task_env?:string;dataset_env?:string;dataset_env_legacy?:string;url_env?:string;url?:string;require_video?:boolean;note?:string;fallback?:boolean;fallback_for?:string;
 /** OneUp `social_network_id` for an own account. OneUp is read first; this entry's Apify task stays as the fallback. */
 oneup_id?:string;fields:FieldMap};

/**
 * Which account a config entry collects for.
 *
 * A standby entry carries its own `account_id`, so the file has no duplicate keys and nothing
 * downstream has to guess which row it means. What it collects still belongs to the live
 * account, which is what `fallback_for` names. Resolving it here is what makes a flip-back an
 * update of the existing rows rather than a second account nothing else knows about:
 * `lib/model.ts` has no entry for a standby id, so both the post and its run would be rejected.
 */
export const collectsFor=(source:SourceConfig):string=>source.fallback_for??source.account_id;

/** True when a raw row belongs to this source. Shared Apify tasks mix several profiles. */
export function handleMatches(raw:unknown,source:SourceConfig):boolean{
 const actual=get(raw,source.fields.handle);
 return !!actual&&String(actual).replace(/^@/,'').toLowerCase()===source.handle.toLowerCase();
}

/** Returns a normalized post, or null when the row is filtered out (non-video on a video-only source). */
export function normalize(raw:unknown,source:SourceConfig,observedAt:string){
 const m=source.fields;const id=get(raw,m.id),url=get(raw,m.url),published=get(raw,m.published_at);
 if(!handleMatches(raw,source))throw new Error('Source account mismatch or missing owner handle');
 if(id==null||!url||!published)throw new Error('Missing source ID, URL, or publish timestamp');
 const timestamp=typeof published==='number'?new Date(published<1e12?published*1000:published):new Date(String(published));
 if(!Number.isFinite(timestamp.getTime()))throw new Error('Invalid publish timestamp');
 if(source.require_video&&get(raw,m.is_video)!==true)return null;
 const views=numeric(get(raw,m.views)),likes=numeric(get(raw,m.likes)),comments=numeric(get(raw,m.comments)),saves=numeric(get(raw,m.saves));
 const missing=['Hook, format, CTA, theme, on-screen notes and beat order require source review'];
 for(const [k,v] of Object.entries({views,likes,comments,saves}))if(v===null)missing.push(k+' unavailable in source');
 const body=slim(raw);
 // Publish the post text at the stable `text` key when the actor hides it behind its own name.
 const caption=m.caption?get(raw,m.caption):null;
 if(caption!=null&&body.caption===undefined&&body.text===undefined)body.text=String(caption);
 return {id:source.platform.toLowerCase()+':'+id,account_id:collectsFor(source),published_at:timestamp.toISOString(),observed_at:observedAt,url:String(url),views,likes,comments,saves,hook:null,hook_source:null,format_class:'missing' as const,cta_type:null,cta_keyword:null,theme:null,theme_tags:[],human_reviewed:false,duration:seconds(get(raw,m.duration)),on_screen:null,beats:[],why:null,missing_reason:missing.join('; '),raw:body};
}

/**
 * One entry per account, with standby entries removed.
 *
 * `account_id` is the primary key of the `sources` table and of every post, so anything
 * downstream needs exactly one row per account. Two things could break that. A standby entry
 * for a source being migrated between collectors is handled by `fallback`, dropped below.
 * A genuine duplicate key is forbidden outright, and tests/config.test.mjs fails the build on
 * one; this function's collapse is the runtime backstop for a file edited outside that check.
 *
 * The enabled row wins. If several are enabled, the first wins, so the file's order stays meaningful.
 */
export function dedupeByAccount(rows:SourceConfig[]):SourceConfig[]{
 // A `fallback` row is a documented standby, never a collecting source, so it can never win the
 // account. Dropping these first is what makes this function agree with the `!s.fallback` filter
 // in lib/sync.ts instead of overlapping with it: ranking on `enabled` alone could elect a row
 // that sync then discards, and the account would disappear from the sync entirely. That is
 // reachable on a flip-back, because switching collectors takes two edits here and forgetting
 // the `fallback` one leaves the standby row as the only enabled row for the account.
 const collecting=rows.filter(r=>!r.fallback);
 const byId=new Map<string,SourceConfig>();
 for(const row of collecting){
  const current=byId.get(row.account_id);
  if(!current||(!current.enabled&&row.enabled))byId.set(row.account_id,row);
 }
 // An account whose every row is a fallback is absent by design: nothing is collecting it. It
 // still gets a `sources` row, because seeding walks the account list in lib/model.ts, not this one.
 return [...byId.values()];
}
