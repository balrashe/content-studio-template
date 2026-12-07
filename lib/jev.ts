/**
 * Jev labels: format, theme and niche fit read from what a post actually says.
 *
 * The rules in lib/heuristics.ts and lib/themes.ts match words, so they cannot tell a talking head
 * from a screen demo, file a comment ask as a format, and leave a post with no keyword hit
 * unlabelled (519 "other" and 108 unthemed posts ). Jev, TypeSafe's System One model,
 * reads the caption and transcript and picks one option from each fixed list with a probability,
 * so the taxonomy stays ours and only the judgment moves to the model.
 *
 * Labels are stored on the post payload with a hash of exactly what was sent, so a post is asked
 * once and asked again only when its caption or transcript changes or LABEL_VERSION is bumped.
 * The rules stay as the fallback: a post without a label, or with a low-confidence answer, keeps
 * the rule-based value, and a human review always wins over both.
 *
 * Docs: https://docs.typesafe.ai/api.md
 */
import {taxonomy,type ThemeId} from './themes.ts';
import {NO_THEME_REASON} from './themes.ts';
import {withReason,withoutReason,type Post} from './model.ts';
import {CREATIVE_FORMATS,type CreativeFormat} from './creative-formats.ts';
import {captionOf as captionOfRaw} from './heuristics.ts';

export const JEV_ENDPOINT='https://api.typesafe.ai/v1/systemone';
export const JEV_MODEL='jev-latest';
/** Bump when a question's wording or options change, so every stored label is asked again. */
export const LABEL_VERSION=2;
/** Below this a choice is treated as unknown and the rule-based value stands. Not yet tuned on owner-reviewed posts. */
export const MIN_CONFIDENCE=0.6;
/** Noul is a probability of yes; 0.5 means yes and no are equally likely, so it is the honest cut. */
export const NICHE_FIT_CUT=0.5;
/** TypeSafe price : about 4 cents per million input tokens, answers free. */
export const USD_PER_MILLION_INPUT=0.04;

export type JevFormat='talking head'|'screen'|'list'|'ranking';
export type JevVisual='talking head'|'screen'|'other';
export type JevStructure='list'|'ranking'|'single';
export type JevLabels={
 v:number;hash:string;model:string;
 theme_id:ThemeId|null;theme_confidence:number;
 /** What is mostly on screen. Asked apart from structure because a list can be filmed either way. */
 visual:JevVisual;visual_confidence:number;
 structure:JevStructure;structure_confidence:number;
 /** Probability the post is inside your niche: security, AI, or building with AI. */
 niche_fit:number;
 /** Which repeated watchlist formula the video copies (lib/creative-formats.ts), for the decode page. Added in version 2. */
 creative:CreativeFormat;creative_confidence:number;
 /** Probability the creator asks viewers to comment a keyword to get something. */
 comment_gate:number;
 /** Billable input tokens as TypeSafe reported them. Null when the response carried no usage figure: unknown, never $0. */
 input_tokens:number|null;labeled_at:string;
};

/** One line per theme, keyed by id so the compiler refuses a taxonomy entry with no description. */
const THEME_MEANING:Record<ThemeId,string>={
 'security':'Cybersecurity, privacy, scams, hacking, data breaches, or protecting accounts, data or AI systems from attack',
 'agentic-coding':'Building software with AI coding agents: Claude Code, Cursor, Codex, vibe coding, MCP servers, subagents',
 'ai-agents':'AI agents and automations that carry out tasks or workflows: n8n, Zapier, multi-agent setups, no-code automation',
 'ai-tools':'Showing or reviewing consumer AI apps and models: ChatGPT, Gemini, image, video or voice generators, AI news',
 'dev-tooling':'Developer tools, GitHub repos, open source projects, programming languages or deploying apps, without an AI-agent focus',
 'ai-business':'Using AI to make money or run a business: startups, side hustles, marketing, sales, clients, productivity',
 'learning-ai':'Teaching people to learn or prompt AI: beginner tutorials, prompt tips, cheat sheets, students and careers'
};

const VISUAL_MEANING:Record<JevVisual,string>={
 'talking head':'The creator is on camera talking to the viewer for most of the video',
 'screen':'Mostly a screen recording or live demo of an app, website, code or tool, with a voiceover',
 'other':'A skit, meme, b-roll montage or interview, or the text gives no clue what is on screen'
};

const STRUCTURE_MEANING:Record<JevStructure,string>={
 'list':'Walks through several separate items one after another, such as "5 tools", "3 websites" or numbered tips',
 'ranking':'Ranks or compares options against each other: tier lists, best to worst, X versus Y',
 'single':'One idea, story, opinion, news item, tip or demo, not a sequence of separate items'
};

/** Question ids are ours and never reach the model, so each question carries its full meaning. */
export const QUESTIONS={
 theme:{
  type:'choice',
  instructions:'Which one topic is this short-form video mainly about? Use the transcript when present, otherwise the caption and hashtags. Pick none if it is not about AI, technology, coding or security.',
  criteria:{...Object.fromEntries(taxonomy.map(t=>[t.id,THEME_MEANING[t.id]])),none:'Not about AI, technology, coding or security'}
 },
 visual:{
  type:'choice',
  instructions:'What is mostly on screen in this short-form video? Judge from what the transcript and caption say, such as "as you can see here", "on my screen", or the creator talking straight to the viewer.',
  criteria:VISUAL_MEANING
 },
 structure:{
  type:'choice',
  instructions:'How is this short-form video structured?',
  criteria:STRUCTURE_MEANING
 },
 creative:{
  type:'choice',
  instructions:'Which repeated short-form formula does this video copy? Judge mainly from the opening line, then the caption and transcript. Pick none if nothing fits.',
  criteria:{...Object.fromEntries(CREATIVE_FORMATS.map(f=>[f.id,f.meaning])),none:'Does not match any format above'}
 },
 comment_gate:{
  type:'noul',
  instructions:'Does the creator ask viewers to comment a keyword to receive something, such as a link, guide or prompts?'
 },
 niche_fit:{
  type:'noul',
  instructions:'Is this video about cybersecurity, artificial intelligence, or building software with AI (vibe coding)?',
  criteria:{true:'The main subject is security, AI, or building with AI',false:'The main subject is something else, even if AI is mentioned in passing'}
 }
} as const;

/** The caption the actor recorded, across the four field names the platforms use. */
export function captionOf(p:Pick<Post,'raw'>):string{
 // The one caption rule (lib/heuristics.ts), so a placeholder like "No description" is not what Jev is asked about.
 return captionOfRaw(p.raw)??'';
}

/**
 * Exactly what Jev reads. The creator's name is left out on purpose so a label is earned by the
 * content, not by who posted it. Text is capped because the opening carries the format and topic
 * and every extra token is paid for.
 */
export function stateOf(p:Pick<Post,'platform'|'raw'|'theme_tags'|'transcript'|'duration'>){
 return {
  platform:p.platform,
  caption:captionOf(p).slice(0,1500),
  hashtags:(p.theme_tags??[]).slice(0,10),
  transcript:p.transcript?p.transcript.slice(0,3000):null,
  duration_seconds:p.duration??null
 };
}

/** FNV-1a: synchronous and identical in the Worker and in Node, which is all a cache key needs. */
export function hashOf(value:unknown):string{
 const text=JSON.stringify(value);let h=0x811c9dc5;
 for(let i=0;i<text.length;i++){h^=text.charCodeAt(i);h=Math.imul(h,0x01000193);}
 return (h>>>0).toString(16).padStart(8,'0');
}

export const inputHash=(p:Parameters<typeof stateOf>[0])=>hashOf({v:LABEL_VERSION,state:stateOf(p)});

/**
 * The one "is this stored answer still about this input" test, for post labels, Hot now scores,
 * outside labels and remake labels alike: asked under this version, about exactly this text.
 */
export const isCurrent=(stored:{v?:unknown;hash?:unknown}|null|undefined,version:number,hash:string)=>!!stored&&stored.v===version&&stored.hash===hash;

/** Nothing to read means nothing to ask: a post with neither caption nor transcript is skipped, not guessed. */
export const hasText=(p:Parameters<typeof stateOf>[0])=>!!(captionOf(p).trim()||p.transcript?.trim());

/** True when a post has no current label: never asked, asked under an older version, or its text changed since. */
export function needsLabel(p:Post):boolean{
 if(p.example||!hasText(p))return false;
 return !isCurrent(p.jev,LABEL_VERSION,inputHash(p));
}

type Fetcher=(input:string,init?:RequestInit)=>Promise<Response>;
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));

/**
 * Per request, apart from the run budgets (60s cron, 90s Hot now refresh): without it one hung
 * request held its worker until the whole run's signal fired, and every item behind it waited.
 */
export const JEV_CALL_TIMEOUT_MS=20000;

/**
 * Why a call failed. A transient failure (rate limit, server error, timeout, network, a refused key)
 * says nothing about the item asked, so it never counts toward giving up on that item; a bad answer
 * shape or a 400/422 about this input does.
 */
export class JevError extends Error{
 readonly transient:boolean;
 /** Set only when Jev answered (and so billed) but the answer was unusable: its tokens, or null when unreported. */
 readonly input_tokens?:number|null;
 /** 401/403: the key is wrong or revoked. A configuration problem, so the run stops at the first one (see pool). */
 readonly auth:boolean;
 /** Set on the items a run never asked because the key was refused first; updateBook leaves them unmarked. */
 readonly notAsked:boolean;
 constructor(message:string,transient:boolean,billed?:{input_tokens:number|null},auth=false,notAsked=false){super(message);this.name='JevError';this.transient=transient;this.auth=auth;this.notAsked=notAsked;if(billed)this.input_tokens=billed.input_tokens;}
}
export const isAuthFailure=(e:unknown)=>e instanceof JevError&&e.auth;
/** The one sentence a refused key produces. TypeSafe's own body is left out: it is not ours to show, and it says no more. */
export const JEV_KEY_REFUSED=(status:number)=>`Jev refused the API key (HTTP ${status}). Check TYPESAFE_API_KEY; the run stopped at the first refusal.`;
/** What a failed call was billed: undefined when no answer came back (an HTTP error or timeout), so it adds nothing to a total. */
export const billedTokens=(e:unknown):number|null|undefined=>e instanceof JevError?e.input_tokens:undefined;
/** Anything that is not a JevError (a thrown fetch, a parse failure) is treated as transient: it was not the item's fault. */
export const isTransient=(e:unknown)=>e instanceof JevError?e.transient:true;
/** 401/403 mean the key, 408/429/5xx the service; none of them is about the item. */
const transientStatus=(status:number)=>status===401||status===403||status===408||status===429||status>=500;

function callSignal(run:AbortSignal|undefined,ms:number):AbortSignal{
 const own=AbortSignal.timeout(ms);
 return run&&typeof AbortSignal.any==='function'?AbortSignal.any([run,own]):run??own;
}

/** An image sent beside the state, keyed by the reference string the state uses (docs.typesafe.ai/images.md): base64, png or jpeg only. */
export type JevImage={data_base64:string;format:'png'|'jpeg'|'jpg'};
/**
 * One evaluation. 429, 529 and 5xx are retried with backoff as the docs ask; the key never enters an error. `questions` defaults to the post labels; the Hot now tab asks its own.
 * `assets` attaches images; TypeSafe marks images experimental and requires its opt-in header on every request that carries one.
 */
export async function askJev(state:unknown,key:string,options:{fetcher?:Fetcher;retries?:number;signal?:AbortSignal;questions?:Record<string,unknown>;timeoutMs?:number;assets?:Record<string,JevImage>}={}){
 const fetcher=options.fetcher??fetch;const retries=options.retries??3;const ms=options.timeoutMs??JEV_CALL_TIMEOUT_MS;
 const images=options.assets&&Object.keys(options.assets).length?options.assets:null;
 for(let attempt=0;;attempt++){
  if(options.signal?.aborted)throw new JevError('Jev run budget ran out before this call',true);
  const signal=callSignal(options.signal,ms);let response:Response;
  try{response=await fetcher(JEV_ENDPOINT,{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json',...(images?{'TypeSafe-Danger-Zone-Images':'true'}:{})},body:JSON.stringify({model:JEV_MODEL,state,questions:options.questions??QUESTIONS,...(images?{assets:images}:{})}),signal});}
  catch(e){throw new JevError(options.signal?.aborted?'Jev run budget ran out during this call':signal.aborted?`Jev call timed out after ${Math.round(ms/1000)}s`:'Jev request failed: '+(e instanceof Error?e.message:'network error').slice(0,160),true);}
  if((response.status===429||response.status>=500)&&attempt<retries){await sleep(400*2**attempt);continue;}
  if(response.status===401||response.status===403)throw new JevError(JEV_KEY_REFUSED(response.status),true,undefined,true);
  if(!response.ok)throw new JevError(`Jev HTTP ${response.status}: ${(await response.text().catch(()=>'')).slice(0,200)}`,transientStatus(response.status));
  // Jev's typed answers differ per question; callers narrow them, so any is deliberate here.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  try{return await response.json() as {model:string;answers:Record<string,any>;usage?:{input_tokens?:number}};}
  catch{throw new JevError(signal.aborted?`Jev call timed out after ${Math.round(ms/1000)}s`:'Jev returned a body that is not JSON',true);}
 }
}

/** The billable input tokens, or null when the response carried no usage figure. Null is unknown cost, never free. */
export const tokensOf=(body:{usage?:{input_tokens?:unknown}}|null|undefined):number|null=>{const n=body?.usage?.input_tokens;return typeof n==='number'&&Number.isFinite(n)&&n>=0?n:null;};
/** A bad answer is about this input, so it counts toward giving up on the item. It was still billed, so its tokens travel with it. */
export const badShape=(body?:{usage?:{input_tokens?:unknown}}|null)=>new JevError('Jev returned an unexpected answer shape',false,{input_tokens:tokensOf(body)});

/** A run's spend: the known part, and how many calls reported no usage, so a total is never a guess. */
export type CostTotal={input_tokens:number;cost_usd:number;unknown_cost_calls:number};
export function costTotal(tokens:(number|null)[]):CostTotal{
 const known=tokens.filter((t):t is number=>t!==null).reduce((a,t)=>a+t,0);
 return {input_tokens:known,cost_usd:costOf(known),unknown_cost_calls:tokens.filter(t=>t===null).length};
}
/** "$0.00123", or "at least $0.00123, 2 calls with unknown cost" when some calls reported no usage. */
export function costText(c:{cost_usd:number;unknown_cost_calls?:number|null},digits=5):string{
 const n=c.unknown_cost_calls??0;
 return n?`at least $${c.cost_usd.toFixed(digits)}, ${n} call${n===1?'':'s'} with unknown cost`:`$${c.cost_usd.toFixed(digits)}`;
}

/**
 * A fixed number of calls in flight, so a backlog cannot trip the rate limit. Each item's outcome
 * is kept on its own: one failure never stops the rest, except a refused key, which would refuse
 * every call after it, so nothing more is started and the items not asked carry that error, marked notAsked.
 * Shared by the post, Hot now, outside and remake runs so there is one pool to reason about.
 */
export async function pool<T,R>(items:readonly T[],concurrency:number,fn:(item:T,index:number)=>Promise<R>):Promise<({ok:true;value:R}|{ok:false;error:unknown})[]>{
 const out:({ok:true;value:R}|{ok:false;error:unknown})[]=new Array(items.length);let next=0,refused:unknown=null;
 const worker=async()=>{while(next<items.length){const i=next++;if(refused){out[i]={ok:false,error:refused};continue;}try{out[i]={ok:true,value:await fn(items[i],i)};}catch(error){out[i]={ok:false,error};if(isAuthFailure(error))refused??=new JevError((error as Error).message,true,undefined,true,true);}}};
 await Promise.all(Array.from({length:Math.max(0,Math.min(concurrency,items.length))},worker));
 return out;
}
export const errorText=(e:unknown,key?:string)=>{const m=e instanceof Error?e.message:'Jev request failed';return (key?m.replaceAll(key,'[key]'):m).slice(0,300);};

/* ---------------------------------------------------------------- failure memory */

/**
 * What is remembered about an item Jev could not answer, keyed by the input hash that was sent, so
 * a changed caption, transcript or version gets a fresh try. `attempts` counts only failures about
 * the item (bad answer shape, 400/422); `transient` counts the rest, which back off but never give up.
 * `next_at` null means given up: the item is not asked again until its input changes.
 */
export type JevFailure={hash:string;attempts:number;transient:number;last_error:string;last_at:string;next_at:string|null};
/** Answer failures before an item is given up on. */
export const JEV_MAX_ATTEMPTS=3;
/** Hours to wait after the first and second answer failure; the third gives up. */
export const JEV_RETRY_AFTER_HOURS=[6,24] as const;
/** Transient failures wait 1, 2, 4 hours and then 6 at most, so an outage delays the backlog by hours, not days. */
export const JEV_TRANSIENT_MAX_HOURS=6;

export function nextFailure(previous:JevFailure|null|undefined,hash:string,error:unknown,now:Date):JevFailure{
 const same=previous&&previous.hash===hash?previous:null;const transient=isTransient(error);
 const attempts=(same?.attempts??0)+(transient?0:1),flaky=(same?.transient??0)+(transient?1:0);
 const hours=transient?Math.min(JEV_TRANSIENT_MAX_HOURS,2**(flaky-1)):JEV_RETRY_AFTER_HOURS[Math.min(attempts,JEV_RETRY_AFTER_HOURS.length)-1];
 return {hash,attempts,transient:flaky,last_error:errorText(error).slice(0,200),last_at:now.toISOString(),
  next_at:attempts>=JEV_MAX_ATTEMPTS?null:new Date(now.getTime()+hours*3600000).toISOString()};
}
export type FailureState='ready'|'waiting'|'given_up';
/** A record about other input is ignored, so an edited item is asked at once. */
export function failureState(f:JevFailure|null|undefined,hash:string,now:Date):FailureState{
 if(!f||f.hash!==hash)return 'ready';
 if(f.next_at===null)return 'given_up';
 return Date.parse(f.next_at)<=now.getTime()?'ready':'waiting';
}

/**
 * One `daily_jobs` row per kind holds its failure book (id to JevFailure), so no migration is needed
 * and a post resync, which keeps only the payload's `jev`, cannot wipe it. Read once and written at
 * most once per run. The `jev:` prefix is not in the cron's prunable list.
 */
export type FailureKind='posts'|'hot'|'outside'|'remake'|'formats'|'deep';
export type FailureBook=Record<string,JevFailure>;
export const failuresId=(kind:FailureKind)=>'jev:failures:'+kind;
/** A missing or unreadable book is empty: the worst case is the old behaviour, asking again. */
export async function readFailures(db:D1Database,kind:FailureKind):Promise<FailureBook>{
 try{const row=await db.prepare('SELECT detail FROM daily_jobs WHERE id=?').bind(failuresId(kind)).first<{detail:string|null}>();const v=row?.detail?JSON.parse(row.detail):null;return v&&typeof v==='object'&&!Array.isArray(v)?v as FailureBook:{};}
 catch{return {};}
}
/** Never throws: losing the book only means an item is asked again sooner. */
export async function writeFailures(db:D1Database,kind:FailureKind,book:FailureBook,now:Date):Promise<void>{
 try{await db.prepare("INSERT INTO daily_jobs (id,status,started_at,finished_at,detail) VALUES (?,'succeeded',?,?,?) ON CONFLICT(id) DO UPDATE SET finished_at=excluded.finished_at,detail=excluded.detail").bind(failuresId(kind),now.toISOString(),now.toISOString(),JSON.stringify(book)).run();}
 catch(e){console.error(`[jev] ${kind} failure memory not recorded: `+(e instanceof Error?e.message:'unknown error'));}
}
/**
 * Fold one run's outcomes into the book: a success drops the item's record, a failure advances it,
 * and records about ids no longer waiting (labelled elsewhere, or gone) are dropped by `keep`.
 * Returns whether anything changed, so an idle hour costs no write.
 */
export function updateBook(book:FailureBook,outcomes:{id:string;hash:string;error?:unknown}[],now:Date,keep?:(id:string)=>boolean):boolean{
 let changed=false;
 for(const o of outcomes){
  if(o.error===undefined){if(book[o.id]){delete book[o.id];changed=true;}continue;}
  // An item never asked (the key was refused first) has no failure to remember; marking it would back the whole
  // backlog off for hours after the key is fixed. The few calls that were refused back off as transient failures.
  if(o.error instanceof JevError&&o.error.notAsked)continue;
  book[o.id]=nextFailure(book[o.id],o.hash,o.error,now);changed=true;
 }
 if(keep)for(const id of Object.keys(book))if(!keep(id)){delete book[id];changed=true;}
 return changed;
}
/** Split a todo list by failure memory: what may be asked now, and how many are given up or still waiting. */
export function triage<T>(todo:T[],book:FailureBook,idOf:(x:T)=>string,hashOf:(x:T)=>string,now:Date):{ready:T[];given_up:number;waiting:number}{
 const ready:T[]=[];let given_up=0,waiting=0;
 for(const x of todo){const s=failureState(book[idOf(x)],hashOf(x),now);if(s==='ready')ready.push(x);else if(s==='given_up')given_up++;else waiting++;}
 return {ready,given_up,waiting};
}

/** Ask Jev about one post and return the label to store on it. */
export async function labelPost(p:Post,key:string,options:{fetcher?:Fetcher;now?:Date;signal?:AbortSignal;timeoutMs?:number}={}):Promise<JevLabels>{
 const state=stateOf(p);
 const body=await askJev(state,key,options);
 const theme=body.answers?.theme,visual=body.answers?.visual,structure=body.answers?.structure,fit=body.answers?.niche_fit,creative=body.answers?.creative,gate=body.answers?.comment_gate;
 if(theme?.type!=='choice'||visual?.type!=='choice'||structure?.type!=='choice'||fit?.type!=='noul'||creative?.type!=='choice'||gate?.type!=='noul')throw badShape(body);
 return {
  v:LABEL_VERSION,hash:hashOf({v:LABEL_VERSION,state}),model:body.model,
  theme_id:theme.choice==='none'?null:theme.choice as ThemeId,theme_confidence:theme.confidence,
  visual:visual.choice as JevVisual,visual_confidence:visual.confidence,
  structure:structure.choice as JevStructure,structure_confidence:structure.confidence,
  creative:creative.choice as CreativeFormat,creative_confidence:creative.confidence,comment_gate:gate.noul,
  niche_fit:fit.noul,input_tokens:tokensOf(body),labeled_at:(options.now??new Date()).toISOString()
 };
}

/** `cause` is the thrown error, kept so failure memory can tell a bad answer from a transient one. */
export type LabelOutcome={id:string;labels:JevLabels}|{id:string;error:string;cause?:unknown};

/** Label many posts with a small fixed number in flight, so a backlog cannot trip the rate limit. */
export async function labelMany(posts:Post[],key:string,options:{fetcher?:Fetcher;concurrency?:number;now?:Date;signal?:AbortSignal;timeoutMs?:number}={}):Promise<LabelOutcome[]>{
 const results=await pool(posts,options.concurrency??6,p=>labelPost(p,key,options));
 return results.map((r,i)=>r.ok?{id:posts[i].id,labels:r.value}:{id:posts[i].id,error:errorText(r.error,key),cause:r.error});
}

const themeLabel=(id:ThemeId)=>taxonomy.find(t=>t.id===id)?.label??null;

/**
 * The single format the dashboard stores. Structure names the format when it is a list or a
 * ranking, because that is what a viewer and a remake copy; otherwise what is on screen does.
 * Null when neither answer is confident enough, so the rule-based value stands.
 */
export function formatOf(j:JevLabels):{format:JevFormat;confidence:number}|null{
 if(j.structure!=='single'&&j.structure_confidence>=MIN_CONFIDENCE)return {format:j.structure,confidence:j.structure_confidence};
 if(j.visual!=='other'&&j.visual_confidence>=MIN_CONFIDENCE)return {format:j.visual,confidence:j.visual_confidence};
 return null;
}

/**
 * Apply a stored label to the editorial fields. A human review wins, a carousel is a fact from the
 * source record rather than a judgment, and a low-confidence answer leaves the rule-based value in
 * place. A confident "none" clears a theme the keyword rules found by coincidence. A label asked
 * about different text (the caption or transcript changed since) is stale and applies nothing
 * until the post is labelled again.
 */
export function applyJev(p:Post):Post{
 const j=p.jev;
 if(!j||!isCurrent(j,LABEL_VERSION,inputHash(p))||p.human_reviewed)return p;
 const next={...p};
 const format=formatOf(j);
 if(format&&p.format_class!=='carousel')next.format_class=format.format;
 if(j.theme_confidence>=MIN_CONFIDENCE){
  next.theme=j.theme_id?themeLabel(j.theme_id):null;
  next.missing_reason=next.theme?withoutReason(next.missing_reason,NO_THEME_REASON):withReason(next.missing_reason,NO_THEME_REASON);
 }
 return next;
}

/**
 * Who set the format a post shows, for the small tag next to it. 'jev': a current label's confident answer is the stored
 * format. 'review': the owner set it. Null: nothing to tag (a carousel is a fact from the source, and a missing format has
 * no author). Everything else is the keyword rule's (or an unconfident Jev answer, which leaves the rule's value in place).
 * Read from the stored post rather than kept as a field, so posts labelled before this existed are tagged correctly too.
 */
export function formatByOf(p:Post):'jev'|'review'|'rules'|null{
 if(p.format_class==='carousel'||p.format_class==='missing')return null;
 if(p.human_reviewed)return 'review';
 const j=p.jev,f=j&&isCurrent(j,LABEL_VERSION,inputHash(p))?formatOf(j):null;
 return f&&f.format===p.format_class?'jev':'rules';
}

/** The transcript screen's answer when a label exists; null sends the caller back to the keyword screen. */
export function jevFit(p:Post):{fits:boolean;reason:string}|null{
 const j=p.jev;
 // A label about older text says nothing about this text, so the keyword screen decides until Jev asks again.
 if(!j||!isCurrent(j,LABEL_VERSION,inputHash(p)))return null;
 const pct=Math.round(j.niche_fit*100)+'%';
 return j.niche_fit>=NICHE_FIT_CUT
  ?{fits:true,reason:`Jev: inside the niche (${pct})`}
  :{fits:false,reason:`Jev: outside the niche (${pct} fit), so no transcript is bought`};
}

export const costOf=(inputTokens:number)=>inputTokens/1e6*USD_PER_MILLION_INPUT;
