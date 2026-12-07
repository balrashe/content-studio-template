/**
 * Remake questions: the extra Jev judgments docs/REMAKE-RESEARCH-SPEC.md proposes (hook mechanic,
 * drop-off risk, remake fit, founder relevance), built and switched OFF.
 *
 * Today keep/twist/skip and the drop-off line in lib/remake.ts are rules over the transcript. These
 * questions would let that file read a model judgment instead, but they cost money, so:
 *  - They are a separate question set with their own version (REMAKE_LABEL_VERSION) and their own
 *    storage (outside_labels rows with id 'remake:<post id>'), so the post label, its hash and
 *    LABEL_VERSION are untouched and adding or changing these never re-bills the library.
 *  - They are only ever asked about remake candidates as the spec defines them: competitor posts at
 *    or above the outlier multiple, organic, with a transcript on record, inside a recent window.
 *  - At most REMAKE_RUN_LIMIT a run, and nothing at all unless JEV_REMAKE_ENABLED is exactly "1",
 *    like DECODE_TIKTOK_ENABLED. The hourly cron calls remakeAndRecord, which returns at once while it is off.
 *  - estimateRemake() says how many posts would be asked and roughly how many tokens, so the owner
 *    sees the price before turning it on. It makes no request.
 */
import {askJev,badShape,billedTokens,captionOf,costOf,costText,costTotal,errorText,failureState,hashOf,isCurrent,pool,readFailures,tokensOf,triage,updateBook,writeFailures,type CostTotal,type FailureBook} from './jev.ts';
import {floorConfig,type Post} from './model.ts';
import {readLabelRows,type LabelRow} from './label-rows.ts';

type Env=Record<string,string|undefined>;
type Fetcher=(input:string,init?:RequestInit)=>Promise<Response>;

/** Bump only when REMAKE_QUESTIONS change. Independent of the post LABEL_VERSION on purpose. */
export const REMAKE_LABEL_VERSION=1;
/** Remake labels per run. Candidates are a few outliers a week, so this clears a window in a few hours. */
export const REMAKE_RUN_LIMIT=10;
/** Candidates are outliers published in the last this many days, the What to film window and then some. */
export const REMAKE_WINDOW_DAYS=30;
/** Off unless exactly "1". The deploy-time switch, so spending can be stopped without a code change. */
export const remakeSwitchedOn=(env:Env)=>env.JEV_REMAKE_ENABLED==='1';

export const HOOK_MECHANICS=['enemy_kill','identity_mirror','tutorial_promise','secret_list','news_drop','let_me_guess','warning'] as const;
export type HookMechanic=typeof HOOK_MECHANICS[number]|'none';
/** The spec's drop-off labels (lib/remake.ts dropoffOf uses the same three). */
export type DropoffRisk='hook_0_3s'|'mid_slump'|'soft_cta'|'none';

/** Question ids are ours and never reach the model, so each question carries its full meaning. */
export const REMAKE_QUESTIONS={
 hook_mechanic:{type:'choice',
  instructions:'Which mechanic does the opening line of this short-form video use to stop the scroll? Judge from the first spoken sentence of the transcript, then the caption.',
  criteria:{
   enemy_kill:'Names a common habit, tool or belief and attacks it, such as "stop using ChatGPT like this"',
   identity_mirror:'Describes the viewer back to themselves, such as "if you are a developer who still..."',
   tutorial_promise:'Promises to show how to do something, step by step',
   secret_list:'Promises a list of hidden, gatekept or little-known things',
   news_drop:'Opens on fresh news, a launch or something that just happened',
   let_me_guess:'Opens with "let me guess" or guesses the viewer\'s situation',
   warning:'Warns the viewer about a danger, scam or costly mistake',
   none:'None of these'}},
 dropoff_risk:{type:'choice',
  instructions:'Where in this script would a viewer most likely swipe away? Judge only from the spoken transcript.',
  criteria:{
   hook_0_3s:'In the first three seconds: the opening is slow, vague or generic',
   mid_slump:'In the middle: a long stretch with no new payoff, number, name or turn',
   soft_cta:'At the end: the call to action is weak or comes before the payoff',
   none:'No clear weak point'}},
 remake_fit:{type:'noul',
  instructions:'Could a creator who explains AI tools, cybersecurity and vibe coding to a general audience remake this video\'s structure on their own topic and keep what makes it work?',
  criteria:{true:'The structure carries over to an AI, security or vibe-coding topic',false:'It depends on this creator, a passing trend or a topic that does not carry over'}},
 founder_relevance:{type:'noul',
  instructions:'Would founders, indie hackers or people building a business with AI find this video directly useful?',
  criteria:{true:'Useful to someone building or running a business with AI',false:'Entertainment or general interest only'}}
} as const;

export type RemakeLabel={v:number;hash:string;model:string;
 hook_mechanic:HookMechanic;hook_confidence:number;dropoff_risk:DropoffRisk;dropoff_confidence:number;
 /** Probabilities of yes. */
 remake_fit:number;founder_relevance:number;
 /** Null when the response carried no usage figure: unknown cost, not zero. */
 input_tokens:number|null;labeled_at:string};

type Input=Pick<Post,'platform'|'raw'|'transcript'|'duration'>;
/** Exactly what Jev reads. The creator's name stays out, as for post labels; the transcript is the point, so it is required. */
export const remakeState=(p:Input)=>({platform:p.platform,caption:captionOf(p).slice(0,1500),transcript:(p.transcript??'').slice(0,3000),duration_seconds:p.duration??null});
/** `kind` keeps this hash apart from a post label's even if the two states ever matched. */
export const remakeHash=(p:Input)=>hashOf({v:REMAKE_LABEL_VERSION,kind:'remake',state:remakeState(p)});
export const remakeLabelId=(postId:string)=>'remake:'+postId;

type CandidateInput=Input&Pick<Post,'id'|'own'|'example'|'sponsored'|'views_vs_floor'|'published_at'>;
/** The spec's remake candidate: a competitor outlier (3x its creator's median), organic, with something spoken on record, inside the window. */
export function isRemakeCandidate(p:CandidateInput,now:Date,days=REMAKE_WINDOW_DAYS):boolean{
 const at=Date.parse(p.published_at);
 return !p.own&&!p.example&&!p.sponsored&&(p.views_vs_floor??0)>=floorConfig.outlier_multiple&&!!p.transcript?.trim()
  &&Number.isFinite(at)&&at<=now.getTime()&&at>=now.getTime()-days*86400000;
}

/* ---------------------------------------------------------------- reading */

/** Stored remake labels by post id, whatever their currency; remakeLabelOf decides that. A missing table reads empty. */
export async function readRemakeLabels(db:D1Database,postIds?:string[]):Promise<Map<string,RemakeLabel>>{
 const q=postIds?db.prepare('SELECT id,label FROM outside_labels WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(postIds.map(remakeLabelId)))
  :db.prepare("SELECT id,label FROM outside_labels WHERE id LIKE 'remake:%'");
 const {results}=await q.all<{id:string;label:string}>().catch(()=>({results:[] as {id:string;label:string}[]}));
 const out=new Map<string,RemakeLabel>();
 for(const r of results){try{out.set(r.id.slice('remake:'.length),JSON.parse(r.label) as RemakeLabel);}catch{/* an unreadable row reads as unlabelled */}}
 return out;
}

/**
 * The typed accessor lib/remake.ts can read: the label only when it was asked under this version about
 * this post's current caption and transcript, else null (unknown, and the rules stand).
 */
export function remakeLabelOf(p:Input&{id:string},labels:Map<string,RemakeLabel>):RemakeLabel|null{
 const l=labels.get(p.id);
 return isCurrent(l,REMAKE_LABEL_VERSION,remakeHash(p))?l!:null;
}

/* ---------------------------------------------------------------- price before turning it on */

/** Characters per input token for English prose and JSON; the usual rule of thumb, not a measurement of Jev's tokenizer. */
export const CHARS_PER_TOKEN=4;
const QUESTION_CHARS=JSON.stringify(REMAKE_QUESTIONS).length;
/** Rough input tokens for one call: what is sent (state plus the questions' wording) over CHARS_PER_TOKEN. */
export const estimateTokens=(p:Input)=>Math.ceil((JSON.stringify(remakeState(p)).length+QUESTION_CHARS)/CHARS_PER_TOKEN);

export type RemakeEstimate={enabled:boolean;window_days:number;
 /** Remake candidates in the window. */
 candidates:number;
 /** Already carrying a current remake label, so free. */
 current:number;given_up:number;
 /** Would be asked if switched on now, over as many runs as it takes. */
 would_ask:number;per_run_cap:number;runs_to_clear:number;
 est_input_tokens:number;est_usd:number;
 /** Spread of the per-call estimate, for a sense of how much the transcripts vary. */
 tokens_per_call:{min:number;max:number}|null;
 method:string};

/** Pure: how many candidates would be asked and roughly what it costs. Makes no request and reads nothing. */
export function remakeEstimateOf(rows:CandidateInput[],labels:Map<string,RemakeLabel>,book:FailureBook,now:Date,options:{enabled?:boolean;days?:number;limit?:number}={}):RemakeEstimate{
 const days=options.days??REMAKE_WINDOW_DAYS,cap=options.limit??REMAKE_RUN_LIMIT;
 const candidates=rows.filter(r=>isRemakeCandidate(r,now,days));
 const stale=candidates.filter(r=>!remakeLabelOf(r,labels));
 // Waiting ones count: they are asked once their backoff ends. Given-up ones are not asked again.
 const ask=stale.filter(r=>failureState(book[r.id],remakeHash(r),now)!=='given_up'),given_up=stale.length-ask.length;
 const per=ask.map(estimateTokens);const tokens=per.reduce((a,t)=>a+t,0);
 return {enabled:!!options.enabled,window_days:days,candidates:candidates.length,current:candidates.length-stale.length,given_up,would_ask:ask.length,per_run_cap:cap,
  runs_to_clear:cap>0?Math.ceil(ask.length/cap):0,est_input_tokens:tokens,est_usd:Math.round(costOf(tokens)*1e6)/1e6,
  tokens_per_call:per.length?{min:Math.min(...per),max:Math.max(...per)}:null,
  method:`Characters sent (state plus question wording) / ${CHARS_PER_TOKEN} per token, at the post-label price in lib/jev.ts. An estimate: the real figure is the usage TypeSafe reports per call.`};
}

/** The same estimate from the database: one projected posts read, the remake labels and the failure book. Free. */
export async function estimateRemake(db:D1Database,env:Env,now=new Date(),options:{rows?:()=>Promise<LabelRow[]>;days?:number;limit?:number}={}):Promise<RemakeEstimate>{
 const [rows,labels,book]=await Promise.all([(options.rows??(()=>readLabelRows(db)))(),readRemakeLabels(db),readFailures(db,'remake')]);
 return remakeEstimateOf(rows,labels,book,now,{...options,enabled:remakeSwitchedOn(env)});
}

/* ---------------------------------------------------------------- asking */

export async function askRemake(p:Input,key:string,now:Date,options:{fetcher?:Fetcher;signal?:AbortSignal;timeoutMs?:number}={}):Promise<RemakeLabel>{
 const body=await askJev(remakeState(p),key,{...options,questions:REMAKE_QUESTIONS});
 const a=body.answers??{};
 if(a.hook_mechanic?.type!=='choice'||a.dropoff_risk?.type!=='choice'||a.remake_fit?.type!=='noul'||a.founder_relevance?.type!=='noul')throw badShape(body);
 return {v:REMAKE_LABEL_VERSION,hash:remakeHash(p),model:body.model,hook_mechanic:a.hook_mechanic.choice,hook_confidence:a.hook_mechanic.confidence,dropoff_risk:a.dropoff_risk.choice,dropoff_confidence:a.dropoff_risk.confidence,
  remake_fit:a.remake_fit.noul,founder_relevance:a.founder_relevance.noul,input_tokens:tokensOf(body),labeled_at:now.toISOString()};
}

export type RemakeRun={ran:boolean;enabled:boolean;reason:string|null;candidates:number;labeled:number;failed:number;remaining:number;given_up:number;waiting:number;error:string|null}&CostTotal;

/**
 * Ask the remake questions about candidates without a current remake label, highest multiple first,
 * at most `limit`. Switched off, it returns before reading anything. Failures use the same memory
 * and backoff as every other Jev run (`jev:failures:remake`).
 */
export async function labelRemakeCandidates(db:D1Database,env:Env,options:{now?:Date;rows?:()=>Promise<LabelRow[]>;limit?:number;days?:number;fetcher?:Fetcher;signal?:AbortSignal;timeoutMs?:number}={}):Promise<RemakeRun>{
 const base:RemakeRun={ran:false,enabled:remakeSwitchedOn(env),reason:null,candidates:0,labeled:0,failed:0,remaining:0,given_up:0,waiting:0,error:null,input_tokens:0,cost_usd:0,unknown_cost_calls:0};
 if(!base.enabled)return {...base,reason:'The remake questions are off: JEV_REMAKE_ENABLED is not 1. Nothing was asked or charged.'};
 const key=env.TYPESAFE_API_KEY;
 if(!key)return {...base,reason:'Missing TYPESAFE_API_KEY, so no remake questions are asked.'};
 const now=options.now??new Date();
 const rows=await (options.rows??(()=>readLabelRows(db)))();
 const candidates=rows.filter(r=>isRemakeCandidate(r,now,options.days)).sort((a,b)=>(b.views_vs_floor??0)-(a.views_vs_floor??0));
 if(!candidates.length)return {...base,ran:true};
 const labels=await readRemakeLabels(db,candidates.map(r=>r.id));
 const stale=candidates.filter(r=>!remakeLabelOf(r,labels));
 const book=stale.length?await readFailures(db,'remake'):{};
 const {ready,given_up,waiting}=triage(stale,book,r=>r.id,remakeHash,now);
 const run:RemakeRun={...base,ran:true,candidates:candidates.length,remaining:stale.length-given_up,given_up,waiting};
 const batch=ready.slice(0,Math.max(0,options.limit??REMAKE_RUN_LIMIT));
 if(!batch.length)return run;
 const results=await pool(batch,4,p=>askRemake(p,key,now,{fetcher:options.fetcher,signal:options.signal,timeoutMs:options.timeoutMs}));
 const writes:D1PreparedStatement[]=[];const tokens:(number|null)[]=[];const errors:string[]=[];
 const outcomes=results.map((r,i)=>{const p=batch[i],hash=remakeHash(p);
  if(r.ok){tokens.push(r.value.input_tokens);writes.push(db.prepare('INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET hash=excluded.hash,label=excluded.label,labeled_at=excluded.labeled_at').bind(remakeLabelId(p.id),r.value.hash,JSON.stringify(r.value),r.value.labeled_at));return {id:p.id,hash};}
  errors.push(errorText(r.error,key));const billed=billedTokens(r.error);if(billed!==undefined)tokens.push(billed);return {id:p.id,hash,error:r.error};});
 if(writes.length)await db.batch(writes);
 const live=new Set(stale.map(r=>r.id));
 if(updateBook(book,outcomes,now,id=>live.has(id)&&!outcomes.some(o=>o.id===id&&o.error===undefined)))await writeFailures(db,'remake',book,now);
 run.labeled=writes.length;run.failed=errors.length;
 run.given_up=given_up+outcomes.filter(o=>o.error!==undefined&&book[o.id]?.next_at===null).length;
 run.remaining=stale.length-run.labeled-run.given_up;
 return {...run,...costTotal(tokens),error:errors[0]??null};
}

/* ---------------------------------------------------------------- the hourly tick */

export const REMAKE_HEALTH_ID='jev:remake:health';
export type RemakeHealth={at:string;status:'succeeded'|'partial'|'failed';run:RemakeRun|null;error:string|null};

/**
 * The cron's remake pass. Switched off it returns before reading the rows, the labels or the health row and writes
 * nothing, so shipping it off costs not one D1 read per tick. Switched on it never throws, like the other Jev steps, and
 * writes jev:remake:health only when something was asked or went wrong, so a quiet hour costs no write.
 */
export async function remakeAndRecord(db:D1Database,env:Env,now=new Date(),options:{rows?:()=>Promise<LabelRow[]>;signal?:AbortSignal;fetcher?:Fetcher}={}):Promise<RemakeHealth|null>{
 if(!remakeSwitchedOn(env))return null;
 let run:RemakeRun|null=null,error:string|null=null;
 try{run=await labelRemakeCandidates(db,env,{now,rows:options.rows,signal:options.signal,fetcher:options.fetcher});error=run.error;}
 catch(e){error=(e instanceof Error?e.message:'remake labelling failed').slice(0,300);}
 if(run&&!run.labeled&&!run.failed&&!run.error)return {at:now.toISOString(),status:'succeeded',run,error:null};
 if(run&&(run.labeled||run.failed))console.log(`[jev-remake] labelled ${run.labeled}, failed ${run.failed}, remaining ${run.remaining}, given up ${run.given_up}, ${costText(run)}`);
 if(error)console.error('[jev-remake] '+error);
 const health:RemakeHealth={at:now.toISOString(),status:!run||(run.failed&&!run.labeled)?'failed':run.failed?'partial':'succeeded',run,error};
 try{await db.prepare("INSERT INTO daily_jobs (id,status,started_at,finished_at,detail) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,finished_at=excluded.finished_at,detail=excluded.detail").bind(REMAKE_HEALTH_ID,health.status,now.toISOString(),new Date().toISOString(),JSON.stringify(health)).run();}
 catch(e){console.error('[jev-remake] health not recorded: '+(e instanceof Error?e.message:'unknown error'));}
 return health;
}
