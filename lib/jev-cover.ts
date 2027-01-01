/**
 * Cover labels: what a discovered video LOOKS like, read by Jev from its cover picture.
 *
 * Why: the text labels (lib/jev.ts, jev-deep.ts) read a caption, so Decode's outside and wide discovery kept surfacing faceless
 * voiceover reels, screen captures and slideshows the owner cannot remake, and nothing on the page told them apart. The cover is the
 * one picture every outside video carries, so one request about it answers five things at once:
 *   cover_format   Choice: talking head, screen recording, text only, faceless b-roll, product demo, other.
 *   has_face       Noul: a real person's face is clearly visible.
 *   has_hook_text  Noul: large readable on-screen text.
 *   cover_clarity  Score over four ordered, concrete levels.
 *   face_box       Box: where the main face is. A Box always returns a box, so it is kept only when has_face is high (docs: box.md).
 * Probabilities are stored, not only the picks.
 *
 * Images are TypeSafe "dreamer-ready" (docs.typesafe.ai/images.md, read 2026-11-25): every request that carries one must send
 * `TypeSafe-Danger-Zone-Images: true` (askJev does that whenever `assets` is set), PNG or JPEG stills only, each side 280 to 1568 px,
 * 78,400 to 2,458,624 pixels, 16 MiB, and an image outside those limits is rejected, never resized, and fails the whole request. A
 * Worker has no canvas, so a cover outside the limits is not resized here either: it is skipped with a recorded `missing_reason`.
 * Image tokens are billed as ordinary input tokens (Jev 1.14: $0.042 per million). Accuracy on images is lower than on text, which is
 * why the page shows a chip and a filter, never a ranking input.
 *
 * Own label version (COVER_LABEL_VERSION) and own table (`cover_labels`, migration 0020), so changing these questions re-asks covers
 * only and never re-bills a post, outside, deep or wide label. Off unless JEV_COVERS_ENABLED is exactly "1". Free to read.
 */
import {askJev,billedTokens,errorText,JevError,pool,tokensOf,triage,updateBook,badShape,type FailureBook,type JevImage} from './jev.ts';
import {fetchThumb} from './thumb-fetch.ts';
import {imageSize} from './formats-instagram.ts';
import {COVER_FORMATS,FACE_CUT,MIN_FORMAT_P,type CoverFormat,type CoverView} from './cover-view.ts';

type Env=Record<string,string|undefined>;
type Fetcher=(input:string,init?:RequestInit)=>Promise<Response>;

/** Bump only when COVER_QUESTIONS change. Independent of every other label version on purpose. */
export const COVER_LABEL_VERSION=1;
/** Jev 1.14 price on earlier (docs.typesafe.ai/models.md): $42 per billion input tokens. Output is free. Image tokens count as input. */
export const COVER_USD_PER_MILLION_INPUT=0.042;
/** The most covers one hourly tick may send. A hard ceiling: the caller's `cap` is clamped to it. At $0.0001 to $0.0005 a cover that is at most about 1 cent an hour. */
export const COVER_CAP_PER_TICK=20;
/** Covers in flight at once, so a backlog cannot trip the rate limit. */
export const COVER_CONCURRENCY=4;
/** One request, from sending to answer. The cover fetch has its own 8 s timeout (lib/thumb-fetch.ts). */
export const COVER_CALL_TIMEOUT_MS=20000;
/** TypeSafe's image limits (docs.typesafe.ai/images.md): each side, and the total pixel count. */
export const COVER_SIDE_MIN=280,COVER_SIDE_MAX=1568,COVER_PIXELS_MIN=78400,COVER_PIXELS_MAX=2458624;
export const COVER_PREFIX='jev:failures:';
export const COVERS_FAILURE_ID=COVER_PREFIX+'covers';

export const coversSwitchedOn=(env:Env)=>env.JEV_COVERS_ENABLED==='1';

/** The question ids in the request. They never reach the model. `cover` is the state key the questions point at. */
export const COVER_STATE_KEY='cover';
export const COVER_QUESTIONS={
 cover_format:{type:'choice',
  instructions:'What kind of short video does the picture `cover` come from? Judge only from what is visible. Pick exactly one.',
  criteria:{
   talking_head:'A real person\'s face fills a large part of the picture, as if they are talking straight to the camera',
   screen_recording:'A screenshot or screen recording of an app, website, code, terminal, chat or document',
   text_only:'Mostly large text or a simple graphic on a plain or colored background, with no person and no screen capture',
   faceless_broll:'Footage or a still of scenery, hands, objects, animation, stock clips or a slideshow, with no face looking at the camera',
   product_demo:'A physical product, gadget or device shown or held up close',
   other:'None of these fit, or the picture cannot be read'}},
 has_face:{type:'noul',
  instructions:'Is a real person\'s face clearly visible in `cover`? Drawings, logos, emoji, mascots, and faces that are tiny or only in the background do not count.'},
 has_hook_text:{type:'noul',
  instructions:'Is there large, readable text written over the picture `cover`, big enough to read at thumbnail size? Small captions, watermarks and app buttons do not count.'},
 cover_clarity:{type:'score',
  instructions:'How clearly does the picture `cover` show what the video is about at a glance, at thumbnail size?',
  criteria:[
   'Unreadable: black, blank, very dark or blurry, or only letterbox bars, so nothing can be identified',
   'Weak: low contrast or cluttered, and the main subject is hard to tell apart',
   'Clear: the main subject and layout can be made out, ordinary quality',
   'Strong: sharp, well lit, one obvious subject or headline that reads instantly']},
 face_box:{type:'box',instructions:'the face of the main person in `cover`'}
} as const;

/** What is stored in `cover_labels`. Every answer is null on a row with a `missing_reason`: unknown, never a guess. */
export type CoverRow={post_id:string;label_version:number;src:string|null;format:CoverFormat|null;format_probs:Record<string,number>|null;has_face:number|null;has_hook_text:number|null;
 clarity:number|null;clarity_probs:Record<string,number>|null;face_box:{left:number;top:number;right:number;bottom:number}|null;face_box_confidence:number|null;
 missing_reason:string|null;model:string|null;input_tokens:number|null;cost_usd:number|null;labeled_at:string};

/** The cover link without its query: what a signed link keeps once its signature changes. A missing row is retried only when this changes. */
export const srcOf=(url:string):string=>{try{const u=new URL(url);return u.origin+u.pathname;}catch{return url.split('?')[0];}};
/** Dollars for a token count; null (unknown) when the response carried no usage figure. Never $0 for an unreported call. */
export const costOfTokens=(tokens:number|null):number|null=>tokens===null?null:tokens/1e6*COVER_USD_PER_MILLION_INPUT;

/* ---------------------------------------------------------------- the picture */

const base64=(b:Uint8Array)=>{let s='';for(let i=0;i<b.length;i+=0x8000)s+=String.fromCharCode(...b.subarray(i,i+0x8000));return btoa(s);};

export type CoverPrep={ok:true;image:JevImage;width:number;height:number}|{ok:false;reason:string};
/**
 * Apply TypeSafe's limits from the file's own header, without decoding. The format is read from the bytes (PNG signature or JPEG
 * markers), not trusted from a content type. Anything outside the limits is a recorded reason, not a resize.
 */
export function prepareCover(bytes:Uint8Array):CoverPrep{
 const size=imageSize(bytes);
 if(!size)return {ok:false,reason:'not_png_or_jpeg'};
 const {width,height}=size,px=width*height;
 if(width<COVER_SIDE_MIN||height<COVER_SIDE_MIN||width>COVER_SIDE_MAX||height>COVER_SIDE_MAX||px<COVER_PIXELS_MIN||px>COVER_PIXELS_MAX)
  return {ok:false,reason:`size_out_of_range ${width}x${height} (allowed ${COVER_SIDE_MIN} to ${COVER_SIDE_MAX} px a side)`};
 return {ok:true,image:{data_base64:base64(bytes),format:size.format},width,height};
}

/** Why a fetch failure is final for this link (a row is stored and the link is not asked again) or only a retry later (failure memory). */
const FINAL_FETCH:Record<string,string>={not_allowed:'link_not_allowed',expired:'link_expired',not_an_image:'not_png_or_jpeg',too_large:'too_large'};

/* ---------------------------------------------------------------- the request */

/** One request for all five answers about one picture, referenced from the state by a fresh unguessable key (docs: references are plain text matches). */
export function coverRequest(image:JevImage,ref=`cover-image-${crypto.randomUUID()}`){
 return {state:{[COVER_STATE_KEY]:ref},assets:{[ref]:image},questions:COVER_QUESTIONS};
}

type Answer={type?:unknown;choice?:unknown;noul?:unknown;score?:unknown;box?:unknown;confidence?:unknown;probabilities?:unknown};
const finite=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n);
const probsOf=(p:unknown):Record<string,number>|null=>{
 if(!p||typeof p!=='object'||Array.isArray(p))return null;
 const out:Record<string,number>={};for(const [k,v] of Object.entries(p as Record<string,unknown>))if(finite(v))out[k]=v;
 return Object.keys(out).length?out:null;
};
const boxOf=(b:unknown):{left:number;top:number;right:number;bottom:number}|null=>{
 const x=b as Record<string,unknown>|null;
 if(!x||typeof x!=='object')return null;
 const {left,top,right,bottom}=x;
 if(![left,top,right,bottom].every(finite))return null;
 const [l,t,r,u]=[left,top,right,bottom] as number[];
 return l>=0&&t>=0&&r<=1&&u<=1&&l<r&&t<u?{left:l,top:t,right:r,bottom:u}:null;
};

/**
 * Read the five answers of a response. Throws badShape (about this picture, so it counts toward giving up) when the format, the two
 * yes/no answers or the clarity score is missing or malformed. A malformed Box alone is not fatal: it stores no box. The box is kept
 * only when has_face reaches FACE_CUT, because a Box always returns four edges even when nothing is there.
 */
export function readCoverAnswers(body:{model:string;answers?:Record<string,Answer|undefined>;usage?:{input_tokens?:number}},postId:string,src:string,now:Date):CoverRow{
 const a=body.answers??{},f=a.cover_format,face=a.has_face,text=a.has_hook_text,clarity=a.cover_clarity,box=a.face_box;
 if(f?.type!=='choice'||typeof f.choice!=='string'||!(COVER_FORMATS as readonly string[]).includes(f.choice)||face?.type!=='noul'||!finite(face.noul)||text?.type!=='noul'||!finite(text.noul)||clarity?.type!=='score'||!finite(clarity.score))throw badShape(body);
 const probs=probsOf(f.probabilities),pick=f.choice as CoverFormat;
 const tokens=tokensOf(body),keep=face.noul>=FACE_CUT,kept=keep&&box?.type==='box'?boxOf(box.box):null;
 return {post_id:postId,label_version:COVER_LABEL_VERSION,src,
  // The pick is stored whatever its probability; the page decides whether it is sure enough to show (MIN_FORMAT_P in lib/cover-view.ts).
  format:pick,format_probs:probs,has_face:face.noul,has_hook_text:text.noul,
  clarity:clarity.score,clarity_probs:probsOf(clarity.probabilities),face_box:kept,face_box_confidence:kept&&finite(box?.confidence)?box!.confidence as number:null,
  missing_reason:null,model:body.model,input_tokens:tokens,cost_usd:costOfTokens(tokens),labeled_at:now.toISOString()};
}

/** A row that records why a cover was not asked. Every answer is null. */
export const missingRow=(postId:string,src:string|null,reason:string,now:Date):CoverRow=>({post_id:postId,label_version:COVER_LABEL_VERSION,src,format:null,format_probs:null,has_face:null,has_hook_text:null,clarity:null,clarity_probs:null,
 face_box:null,face_box_confidence:null,missing_reason:reason,model:null,input_tokens:null,cost_usd:null,labeled_at:now.toISOString()});

/** Ask Jev the five questions about one prepared image. The images header is added by askJev because `assets` is set. */
export async function askCover(image:JevImage,key:string,postId:string,src:string,now:Date,o:{fetcher?:Fetcher;signal?:AbortSignal;timeoutMs?:number}={}):Promise<CoverRow>{
 const req=coverRequest(image);
 const body=await askJev(req.state,key,{fetcher:o.fetcher,signal:o.signal,timeoutMs:o.timeoutMs??COVER_CALL_TIMEOUT_MS,questions:req.questions,assets:req.assets,retries:1});
 return readCoverAnswers(body,postId,src,now);
}

/* ---------------------------------------------------------------- stored rows and failure memory */

const parse=<T,>(s:string|null|undefined):T|null=>{try{return s?JSON.parse(s) as T:null;}catch{return null;}};
type DbRow={post_id:string;label_version:number;src:string|null;format:string|null;format_probs:string|null;has_face:number|null;has_hook_text:number|null;clarity:number|null;clarity_probs:string|null;face_box:string|null;face_box_confidence:number|null;missing_reason:string|null;model:string|null;input_tokens:number|null;cost_usd:number|null;labeled_at:string};
const toRow=(r:DbRow):CoverRow=>({...r,format:(COVER_FORMATS as readonly string[]).includes(r.format??'')?r.format as CoverFormat:null,format_probs:parse(r.format_probs),clarity_probs:parse(r.clarity_probs),face_box:boxOf(parse(r.face_box))});
const SELECT='SELECT post_id,label_version,src,format,format_probs,has_face,has_hook_text,clarity,clarity_probs,face_box,face_box_confidence,missing_reason,model,input_tokens,cost_usd,labeled_at FROM cover_labels WHERE label_version=?';

/** Every stored row of the current version. A missing table throws: the caller says so and asks nothing, rather than asking every hour for nothing. */
export async function readCoverRows(db:D1Database,version=COVER_LABEL_VERSION):Promise<Map<string,CoverRow>>{
 const {results}=await db.prepare(SELECT).bind(version).all<DbRow>();
 return new Map(results.map(r=>[r.post_id,toRow(r)]));
}
/** What `/api/decode` sends: only videos with real answers, by outside video id. A failed or missing read is empty: the chip is an extra, never the page. */
export async function readCoverViews(db:D1Database):Promise<Record<string,CoverView>>{
 try{
  const out:Record<string,CoverView>={};
  for(const [id,r] of await readCoverRows(db)){if(r.missing_reason||r.format===null)continue;out[id]=coverViewOf(r);}
  return out;
 }catch{return {};}
}
export function coverViewOf(r:CoverRow):CoverView{
 const p=r.format?r.format_probs?.[r.format]??null:null;
 return {format:r.format&&p!==null&&p>=MIN_FORMAT_P?r.format:null,format_p:p,has_face:r.has_face,has_hook_text:r.has_hook_text,clarity:r.clarity,face_box:r.face_box};
}
const writeRow=(db:D1Database,r:CoverRow)=>db.prepare('INSERT INTO cover_labels (post_id,label_version,src,format,format_probs,has_face,has_hook_text,clarity,clarity_probs,face_box,face_box_confidence,missing_reason,model,input_tokens,cost_usd,labeled_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(label_version,post_id) DO UPDATE SET src=excluded.src,format=excluded.format,format_probs=excluded.format_probs,has_face=excluded.has_face,has_hook_text=excluded.has_hook_text,clarity=excluded.clarity,clarity_probs=excluded.clarity_probs,face_box=excluded.face_box,face_box_confidence=excluded.face_box_confidence,missing_reason=excluded.missing_reason,model=excluded.model,input_tokens=excluded.input_tokens,cost_usd=excluded.cost_usd,labeled_at=excluded.labeled_at')
 .bind(r.post_id,r.label_version,r.src,r.format,r.format_probs?JSON.stringify(r.format_probs):null,r.has_face,r.has_hook_text,r.clarity,r.clarity_probs?JSON.stringify(r.clarity_probs):null,r.face_box?JSON.stringify(r.face_box):null,r.face_box_confidence,r.missing_reason,r.model,r.input_tokens,r.cost_usd,r.labeled_at);

/** The covers' failure book: one `daily_jobs` row like the other labellers' (lib/jev.ts), under its own id. Losing it only means a cover is tried sooner. */
async function readBook(db:D1Database):Promise<FailureBook>{
 try{const row=await db.prepare('SELECT detail FROM daily_jobs WHERE id=?').bind(COVERS_FAILURE_ID).first<{detail:string|null}>();const v=row?.detail?JSON.parse(row.detail):null;return v&&typeof v==='object'&&!Array.isArray(v)?v as FailureBook:{};}catch{return {};}
}
async function writeBook(db:D1Database,book:FailureBook,now:Date){
 try{await db.prepare("INSERT INTO daily_jobs (id,status,started_at,finished_at,detail) VALUES (?,'succeeded',?,?,?) ON CONFLICT(id) DO UPDATE SET finished_at=excluded.finished_at,detail=excluded.detail").bind(COVERS_FAILURE_ID,now.toISOString(),now.toISOString(),JSON.stringify(book)).run();}
 catch(e){console.error('[jev-cover] failure memory not recorded: '+(e instanceof Error?e.message:'unknown error'));}
}

/* ---------------------------------------------------------------- the hourly pass */

export type CoverVideo={id:string;thumbnail:string|null};
/**
 * `asked` is the requests sent to Jev (a cover skipped for its size costs none). `unknown_cost_calls` counts answers with no usage
 * figure, so `cost_usd` is then a lower bound. `error` is the first failure's text, with the key removed.
 */
export type CoverRun={ran:boolean;enabled:boolean;cap:number;candidates:number;asked:number;labeled:number;skipped:number;failed:number;remaining:number;given_up:number;waiting:number;
 input_tokens:number;cost_usd:number;unknown_cost_calls:number;error:string|null};
/** The run's spend at the cover price (lib/jev.ts costTotal uses the text price, which is a little lower), and how many answers reported no usage, so a total is never a guess. */
const totalOf=(tokens:(number|null)[])=>{const known=tokens.filter((t):t is number=>t!==null).reduce((a,t)=>a+t,0);return {input_tokens:known,cost_usd:costOfTokens(known)!,unknown_cost_calls:tokens.filter(t=>t===null).length};};
const idle=(over:Partial<CoverRun>={}):CoverRun=>({ran:false,enabled:false,cap:0,candidates:0,asked:0,labeled:0,skipped:0,failed:0,remaining:0,given_up:0,waiting:0,input_tokens:0,cost_usd:0,unknown_cost_calls:0,error:null,...over});

/**
 * Label covers, newest first, at most `cap` (never above COVER_CAP_PER_TICK) requests. `videos` must already be the ones worth asking
 * about, newest first, and is only read once the switch is on. Never throws. With the switch off nothing is read, fetched or asked.
 *
 * Per video: a stored label (or a stored skip for the same cover link) ends it; otherwise the cover is fetched through the guarded
 * thumbnail fetch, checked against TypeSafe's limits from its header, and asked about. A final problem with the picture (wrong format,
 * size outside the limits, expired or disallowed link) is stored as a missing_reason row and is not asked again for that link. A
 * transient problem (network, Jev down, a bad answer) backs off in the failure book and a bad answer is eventually given up on.
 */
export async function labelCovers(db:D1Database,env:Env,videos:CoverVideo[],options:{now?:Date;cap?:number;fetcher?:typeof fetch;jevFetcher?:Fetcher;signal?:AbortSignal;timeoutMs?:number}={}):Promise<CoverRun>{
 if(!coversSwitchedOn(env))return idle();
 const now=options.now??new Date(),cap=Math.max(0,Math.min(options.cap??COVER_CAP_PER_TICK,COVER_CAP_PER_TICK));
 try{
  const have=await readCoverRows(db);
  const todo=videos.filter(v=>{
   if(!v.thumbnail)return false;
   const r=have.get(v.id);
   return !r||(!!r.missing_reason&&r.src!==srcOf(v.thumbnail));
  });
  const run=idle({ran:true,enabled:true,cap,candidates:todo.length,remaining:todo.length});
  if(!todo.length||cap<1)return run;
  const key=env.TYPESAFE_API_KEY;
  if(!key)return {...run,error:'Missing TYPESAFE_API_KEY, so covers are not labelled.'};
  const book=await readBook(db);
  const hashOf=(v:CoverVideo)=>`cv${COVER_LABEL_VERSION}:${srcOf(v.thumbnail!)}`;
  const {ready,given_up,waiting}=triage(todo,book,v=>v.id,hashOf,now);
  const batch=ready.slice(0,cap);
  type Job={row:CoverRow;asked:boolean};
  // Errors thrown after a request left for Jev, as opposed to a failed cover fetch: only the first kind counts as a call.
  const sent=new WeakSet<object>();
  const results=await pool(batch,COVER_CONCURRENCY,async(v):Promise<Job>=>{
   const url=v.thumbnail!,src=srcOf(url);
   const got=await fetchThumb(url,options.fetcher??fetch,now.getTime());
   if(!got.ok){
    const final=FINAL_FETCH[got.code];
    if(final)return {row:missingRow(v.id,src,final,now),asked:false};
    throw new JevError('The cover could not be fetched ('+got.code+')',true);
   }
   const prep=prepareCover(got.bytes);
   if(!prep.ok)return {row:missingRow(v.id,src,prep.reason,now),asked:false};
   try{return {row:await askCover(prep.image,key,v.id,src,now,{fetcher:options.jevFetcher,signal:options.signal,timeoutMs:options.timeoutMs}),asked:true};}
   catch(e){if(e&&typeof e==='object')sent.add(e);throw e;}
  });
  const writes:D1PreparedStatement[]=[],tokens:(number|null)[]=[],errors:string[]=[],outcomes:{id:string;hash:string;error?:unknown}[]=[];
  let labeled=0,skipped=0,asked=0;
  results.forEach((r,i)=>{
   const v=batch[i],hash=hashOf(v);
   if(r.ok){
    writes.push(writeRow(db,r.value.row));outcomes.push({id:v.id,hash});
    if(r.value.asked){asked++;labeled++;tokens.push(r.value.row.input_tokens);}else skipped++;
    return;
   }
   errors.push(errorText(r.error,key));outcomes.push({id:v.id,hash,error:r.error});
   // A request that failed without an answer (timeout, HTTP error) was sent but carries no usage figure, so it adds no tokens; an answer Jev billed but we could not read does.
   if(r.error&&typeof r.error==='object'&&sent.has(r.error))asked++;
   const billed=billedTokens(r.error);if(billed!==undefined)tokens.push(billed);
  });
  // One batch for every row, so a failed batch loses this hour's covers, which are asked again next hour.
  if(writes.length)await db.batch(writes);
  const live=new Set(todo.map(v=>v.id));
  if(updateBook(book,outcomes,now,id=>live.has(id)))await writeBook(db,book,now);
  const gaveUp=given_up+outcomes.filter(o=>o.error!==undefined&&book[o.id]?.next_at===null).length;
  return {...run,asked,labeled,skipped,failed:errors.length,given_up:gaveUp,waiting,remaining:todo.length-labeled-skipped-gaveUp,...totalOf(tokens),error:errors[0]??null};
 }catch(e){
  return idle({ran:false,enabled:true,cap,error:e instanceof Error?errorText(e,env.TYPESAFE_API_KEY):'cover labelling failed'});
 }
}

