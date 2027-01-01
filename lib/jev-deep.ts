/**
 * The deep decode: one Jev question set asked the same way about outside videos and competitor posts, so both are
 * read on one scale (: Decode widens past the watchlist, and Jev does the judging).
 *
 * Two halves, asked together in one request because they read the same state (docs.typesafe.ai/patterns/noul-screen.md:
 * "you pay for the state once", so same-state questions go together and code ignores the answers it does not need):
 *   the screen   four yes/no questions: about AI or tech, for an English-speaking audience, a person talking, a skit.
 *                Code decides what the combination means (screenOf); an outside video that fails never reaches the
 *                shortlist.
 *   the decode   hook type, drop-off risk, remake fit and relevance to the owner. The creative format itself is the
 *                `creative` answer posts and outside videos already carry, so it is not asked twice.
 *
 * Its own version and its own rows (`deep:<video or post id>` in outside_labels), so changing these questions re-asks
 * only deep labels: never the post labels, the outside labels, the remake labels or the Format radar.
 * Jev reads text and still images only; it cannot fetch a link or watch a video, so every answer here is about the
 * caption, the transcript when one is on record, and the cover image when one was attached.
 */
import {askJev,badShape,billedTokens,costTotal,errorText,hashOf,isCurrent,pool,readFailures,stateOf,tokensOf,triage,updateBook,writeFailures,JevError,type CostTotal,type JevImage} from './jev.ts';
import type {LabelRow} from './label-rows.ts';
import {bandOf,needsReask,NICHE_CUT_DEFAULT,ownerOf,OWNER_OUT_REASON,REASK_PER_RUN,withExamples,type NicheExamples,type Owner} from './niche-feedback.ts';
import {readNiche,type NicheState} from './niche-store.ts';
import {WIDE_QUESTIONS} from './jev-wide.ts';

type Env=Record<string,string|undefined>;
type Fetcher=(input:string,init?:RequestInit)=>Promise<Response>;

/** Bump only when DEEP_QUESTIONS change. Independent of every other label version on purpose. */
export const DEEP_VERSION=1;
export const DEEP_PREFIX='deep:';
/** The reference the cover image takes in the state (docs.typesafe.ai/images.md); the image itself travels in `assets`. */
export const DEEP_COVER_REF='<<video_cover>>';

export const DEEP_HOOKS=['enemy_kill','identity_mirror','tutorial_promise','secret_list','news_drop','question','story','result_first','warning'] as const;
export type DeepHook=typeof DEEP_HOOKS[number]|'none';
/** `cannot_tell` is what labels written before the field existed hold for a video with no script; new labels store null instead. */
export type DeepDropoff='hook_0_3s'|'mid_slump'|'soft_cta'|'none'|'cannot_tell';

/** Whether the state carries a script Jev can judge drop-off from. */
export const hasScript=(state:Pick<DeepState,'transcript'>)=>!!state.transcript?.trim();
export const NO_SCRIPT='needs a transcript';
const TEXT='Judge from `transcript` when it is present, otherwise from `caption` and `hashtags`';
/** Question ids are ours and never reach the model, so each question carries its full meaning. */
export const DEEP_QUESTIONS={
 ai_tech:{type:'noul',
  instructions:'Is this short video mainly about artificial intelligence, AI tools, building software or a business with AI (vibe coding, AI agents, automation), coding, or cybersecurity? '+TEXT+'.',
  criteria:{true:'The main subject is AI, AI tools, building with AI, coding or security',false:'The main subject is something else, even if AI or tech is mentioned in passing'}},
 english:{type:'noul',
  instructions:'Is this short video made for an English-speaking audience? Judge from the language of `caption` and `transcript`, not from English hashtags added to text in another language.',
  criteria:{true:'The caption or transcript is written or spoken in English',false:'It is mostly in another language'}},
 talking_head:{type:'noul',
  instructions:'Does a real person talk to the viewer for most of this short video: a talking head, commentary, an explainer, a storytime, a hot take, or tips told by the person, on camera or over their own screen? '+TEXT+', and from `cover` when an image is attached.',
  criteria:{true:'A person speaks to the viewer or narrates their own take',false:'Nobody talks to the viewer: music over clips, a montage, a meme, a dance or a silent demo'}},
 skit:{type:'noul',
  instructions:'Is this short video a skit or acted comedy scene: people playing characters or acting out a situation, often captioned "POV" or "when your boss..."? '+TEXT+', and from `cover` when an image is attached.',
  criteria:{true:'An acted scene or comedy skit',false:'A person speaking as themselves, a demo, or anything else that is not acted'}},
 hook_type:{type:'choice',
  instructions:'Which mechanic does the opening of this short video use to stop the scroll? Judge from the first spoken sentence of `transcript` when it is present, otherwise from the first line of `caption`.',
  criteria:{
   enemy_kill:'Names a common habit, tool or belief and attacks it, such as "stop using ChatGPT like this"',
   identity_mirror:'Describes the viewer back to themselves, such as "if you are a developer who still..."',
   tutorial_promise:'Promises to show how to do something, step by step',
   secret_list:'Promises a list of hidden, gatekept or little-known things, often with a number',
   news_drop:'Opens on fresh news, a launch or something that just happened',
   question:'Opens with a direct question to the viewer',
   story:'Opens on a personal story or result: "I just...", "last week I..."',
   result_first:'Shows or states the end result first, then explains how',
   warning:'Warns the viewer about a danger, scam or costly mistake',
   none:'None of these, or the opening cannot be told'}},
 dropoff_risk:{type:'choice',
  instructions:'Where in this script would a viewer most likely swipe away? Judge only from `transcript`. When `transcript` is null there is no script to judge.',
  criteria:{
   hook_0_3s:'In the first three seconds: the opening is slow, vague or generic',
   mid_slump:'In the middle: a long stretch with no new payoff, number, name or turn',
   soft_cta:'At the end: the call to action is weak or comes before the payoff',
   none:'The transcript shows no clear weak point',
   cannot_tell:'There is no transcript, so the script cannot be judged'}},
 owner_relevance:{type:'noul',
  instructions:'Would the audience of a creator who explains AI tools, cybersecurity and vibe coding, and who works with AI brands, care about the subject of this short video?',
  criteria:{true:'The subject is one that audience follows: an AI tool, a way to build or earn with AI, or a security risk',false:'The subject is outside what that audience follows'}}
} as const;

export type DeepLabel={v:number;hash:string;model:string;
 /** The version of your example set the niche question was asked under (lib/niche-feedback.ts). Absent: asked without examples. */
 niche_ex?:string;
 /** Probabilities of yes. */
 ai_tech:number;english:number;talking_head:number;skit:number;owner_relevance:number;
 /** Stored by labels written before the field existed and kept. It averaged 0.75 on off-topic videos, so it is no longer asked, shown or ranked on. */
 remake_fit?:number;
 hook_type:DeepHook;hook_confidence:number;
 /** Asked only when a transcript is on record. Null (with `dropoff_missing`) when there was none: unknown, not a risk level. */
 dropoff_risk:DeepDropoff|null;dropoff_confidence:number|null;dropoff_missing?:string;
 /** Whether a cover image went with the call. Not in the hash: the answer is keyed by the text, so a fresh link never bills again. */
 image:boolean;
 /** Null when the response carried no usage figure: unknown cost, not zero. */
 input_tokens:number|null;labeled_at:string};
/** What the page reads. `screen` is code's reading of the four yes/no answers. */
export type DeepView=Pick<DeepLabel,'ai_tech'|'english'|'talking_head'|'skit'|'owner_relevance'|'hook_type'|'hook_confidence'|'dropoff_risk'|'dropoff_confidence'|'niche_ex'>&{screen:Screen};

/** The state Jev reads, in the one shape post labels and outside labels already use. */
export type DeepState={platform:string;caption:string;hashtags:string[];transcript:string|null;duration_seconds:number|null};
/** `kind` keeps this hash apart from a post or outside label's even when the state is the same. */
export const deepHash=(state:DeepState)=>hashOf({v:DEEP_VERSION,kind:'deep',state});
export const deepId=(id:string)=>DEEP_PREFIX+id;

/**
 * Yes from 0.7, no up to 0.3, as the TypeSafe docs suggest as a start (docs.typesafe.ai/primitives/noul.md); anything
 * between does not settle the question and gets its own outcome instead of being forced either way. Not yet tuned on
 * videos the owner judged.
 */
export const SCREEN_YES=0.7,SCREEN_NO=0.3;
export type Screen={verdict:'kept'|'unsure'|'dropped';
 /** Why it was dropped, or which answers are unsettled. Plain words for the page. */
 reasons:string[];
 /** Set when your own word decided the niche part (lib/niche-feedback.ts), so the page can say so. */
 owner?:Owner};
const CHECKS:{key:'ai_tech'|'english'|'talking_head'|'skit';want:boolean;fail:string;unsure:string}[]=[
 {key:'ai_tech',want:true,fail:'not about AI or tech',unsure:'may not be about AI or tech'},
 {key:'english',want:true,fail:'not in English',unsure:'language unclear'},
 {key:'talking_head',want:true,fail:'nobody talking',unsure:'cannot tell if someone talks'},
 {key:'skit',want:false,fail:'a skit',unsure:'may be a skit'}];
/**
 * The screen: kept only when every answer is settled the right way; dropped when any one is settled the wrong way.
 * A caption rarely says what is on screen, so "cannot tell if someone talks" is common and is its own group, not a drop.
 */
export function screenOf(l:Pick<DeepLabel,'ai_tech'|'english'|'talking_head'|'skit'>,cut=NICHE_CUT_DEFAULT):Screen{
 const failed:string[]=[],open:string[]=[];
 // The niche question's thresholds move with your cut (0.7 and 0.3 at the default 0.5); the other questions keep theirs.
 const niche=bandOf(cut);
 // Compared on the answer itself, not on 1 minus it, so 0.7 and 0.3 land exactly on their thresholds.
 for(const c of CHECKS){const v=l[c.key],yes=c.key==='ai_tech'?niche.yes:SCREEN_YES,no=c.key==='ai_tech'?niche.no:SCREEN_NO;
  if(c.want?v<=no:v>=yes)failed.push(c.fail);
  else if(c.want?v<yes:v>no)open.push(c.unsure);}
 return failed.length?{verdict:'dropped',reasons:failed}:open.length?{verdict:'unsure',reasons:open}:{verdict:'kept',reasons:[]};
}
/**
 * The screen with your word applied (lib/niche-feedback.ts). "Not my niche" leaves the video out whatever Jev answered,
 * and works with no Jev answer at all (null labels give a screen only in that case). "In my niche" passes only the niche
 * part: the English, talking and skit answers still decide, and with no answers the video simply stays unchecked (null).
 */
export function ownerScreen(l:Pick<DeepLabel,'ai_tech'|'english'|'talking_head'|'skit'>|null,owner:Owner|null,cut=NICHE_CUT_DEFAULT):Screen|null{
 if(owner?.verdict==='out')return {verdict:'dropped',reasons:[OWNER_OUT_REASON],owner};
 if(!l)return null;
 return owner?{...screenOf({...l,ai_tech:1},cut),owner}:screenOf(l,cut);
}
export const deepView=(l:DeepLabel,o:{cut?:number;owner?:Owner|null}={}):DeepView=>({ai_tech:l.ai_tech,english:l.english,talking_head:l.talking_head,skit:l.skit,owner_relevance:l.owner_relevance,
 hook_type:l.hook_type,hook_confidence:l.hook_confidence,dropoff_risk:l.dropoff_risk,dropoff_confidence:l.dropoff_confidence,...(l.niche_ex?{niche_ex:l.niche_ex}:{}),screen:ownerScreen(l,o.owner??null,o.cut)!});

const NOULS=['ai_tech','english','talking_head','skit','owner_relevance'] as const;
/** Read the deep answers out of a response that may carry other questions' answers too. Throws badShape when any is missing. */
type Answer={type?:unknown;noul?:unknown;choice?:unknown;confidence?:unknown};
export function readDeepAnswers(body:{model:string;answers?:Record<string,Answer|undefined>;usage?:{input_tokens?:number}},state:DeepState,image:boolean,now:Date,niche?:NicheExamples|null):DeepLabel{
 const a=body.answers??{};
 const noul=(k:typeof NOULS[number])=>{const x=a[k];return x?.type==='noul'&&typeof x.noul==='number'?x.noul:null;};
 const pick=(k:'hook_type'|'dropoff_risk')=>{const x=a[k];return x?.type==='choice'&&typeof x.choice==='string'?{choice:x.choice,confidence:typeof x.confidence==='number'?x.confidence:0}:null;};
 const n=Object.fromEntries(NOULS.map(k=>[k,noul(k)])) as Record<typeof NOULS[number],number|null>,hook=pick('hook_type');
 // Drop-off is judged from the script, so it is asked, and required back, only when a transcript is on record.
 const scripted=hasScript(state),drop=scripted?pick('dropoff_risk'):null;
 if(NOULS.some(k=>n[k]===null)||!hook||(scripted&&!drop))throw badShape(body);
 return {v:DEEP_VERSION,hash:deepHash(state),model:body.model,ai_tech:n.ai_tech!,english:n.english!,talking_head:n.talking_head!,skit:n.skit!,owner_relevance:n.owner_relevance!,
  hook_type:hook.choice as DeepHook,hook_confidence:hook.confidence,...(drop?{dropoff_risk:drop.choice as DeepDropoff,dropoff_confidence:drop.confidence}:{dropoff_risk:null,dropoff_confidence:null,dropoff_missing:NO_SCRIPT}),
  ...(niche&&niche.version!=='none'?{niche_ex:niche.version}:{}),image,input_tokens:tokensOf(body),labeled_at:now.toISOString()};
}

/**
 * One request: the deep questions, plus whatever `extra` questions the caller wants about the same state. With a cover
 * image the state names it and the image goes in `assets`; TypeSafe marks images experimental, so a refused image
 * (a 400 about this input) is retried once on the text alone and any other failure stands.
 */
/** The deep questions, with the owner's niche examples in the niche question when he has given both a yes and a no. */
export const deepQuestions=(niche?:NicheExamples|null,o:{transcript?:boolean;wide?:boolean}={})=>{
 const {dropoff_risk,...rest}=DEEP_QUESTIONS;
 // Without a script there is nothing to judge, so the question is not asked: it only ever answered "cannot tell" and still cost tokens.
 // `wide` adds the two wide questions (lib/jev-wide.ts) to the same request, since they read the same state. Left out, the request is what it was before they existed.
 return {...rest,ai_tech:withExamples(DEEP_QUESTIONS.ai_tech,niche),...(o.transcript===false?{}:{dropoff_risk}),...(o.wide?WIDE_QUESTIONS:{})};
};
export async function askDeep(state:DeepState,key:string,o:{extra?:Record<string,unknown>;image?:JevImage|null;niche?:NicheExamples|null;wide?:boolean;fetcher?:Fetcher;signal?:AbortSignal;timeoutMs?:number}={}){
 const ask={fetcher:o.fetcher,signal:o.signal,timeoutMs:o.timeoutMs,questions:{...o.extra,...deepQuestions(o.niche,{transcript:hasScript(state),wide:o.wide})}};
 let image=!!o.image,body;
 try{body=await askJev(image?{...state,cover:DEEP_COVER_REF}:state,key,{...ask,assets:image?{[DEEP_COVER_REF]:o.image!}:undefined});}
 catch(e){
  if(!image||!(e instanceof JevError)||e.transient)throw e;
  image=false;body=await askJev(state,key,ask);
 }
 return {body,image};
}

/* ---------------------------------------------------------------- reading */

/** Stored deep labels by bare id, whatever their currency; currentDeep decides that. A missing table reads empty. */
export async function readDeepLabels(db:D1Database,ids?:string[]):Promise<Map<string,DeepLabel>>{
 const q=ids?db.prepare('SELECT id,label FROM outside_labels WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ids.map(deepId)))
  :db.prepare("SELECT id,label FROM outside_labels WHERE id LIKE 'deep:%'");
 const {results}=await q.all<{id:string;label:string}>().catch(()=>({results:[] as {id:string;label:string}[]}));
 const out=new Map<string,DeepLabel>();
 for(const r of results){try{out.set(r.id.slice(DEEP_PREFIX.length),JSON.parse(r.label) as DeepLabel);}catch{/* an unreadable row reads as unlabelled */}}
 return out;
}
/** The label only when it was asked under this version about exactly this state, else null: unknown, never a guess. */
export const currentDeep=(l:DeepLabel|undefined,state:DeepState):DeepLabel|null=>isCurrent(l,DEEP_VERSION,deepHash(state))?l!:null;
export const deepWrite=(db:D1Database,id:string,l:DeepLabel)=>db.prepare('INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET hash=excluded.hash,label=excluded.label,labeled_at=excluded.labeled_at').bind(deepId(id),l.hash,JSON.stringify(l),l.labeled_at);

/* ---------------------------------------------------------------- competitor posts */

/** A post's deep state is the state its post label reads (lib/jev.ts stateOf), so both labels are about the same text. */
export const postDeepState=(r:Pick<LabelRow,'platform'|'raw'|'theme_tags'|'transcript'|'duration'>):DeepState=>stateOf(r);
/**
 * Which stored posts get a deep label: competitor posts Jev can read, organic, published inside the window Decode
 * shows. Own posts are left out (the owner knows your own hooks) and so are paid partnerships (their reach was bought).
 */
export function isDeepCandidate(r:Pick<LabelRow,'own'|'example'|'sponsored'|'readable'|'published_at'>,now:Date,days:number):boolean{
 const at=Date.parse(r.published_at);
 return !r.own&&!r.example&&!r.sponsored&&r.readable&&Number.isFinite(at)&&at<=now.getTime()&&at>=now.getTime()-days*86400000;
}

export type DeepPostsRun={ran:boolean;cap:number;candidates:number;labeled:number;failed:number;remaining:number;given_up:number;waiting:number;error:string|null;
 /** Posts left out of this pass because the owner said their creator is not your niche (no call is made for them). Absent on rows written before the niche feedback. */
 owner_skipped?:number;
 /** Of `labeled`, the calls that re-asked an unsure answer under your current example set. */
 reasked?:number}&CostTotal;
const noRun=(cap:number):DeepPostsRun=>({ran:false,cap,candidates:0,labeled:0,failed:0,remaining:0,given_up:0,waiting:0,error:null,input_tokens:0,cost_usd:0,unknown_cost_calls:0,owner_skipped:0,reasked:0});

/**
 * How many competitor posts could be asked for a deep label right now: recent, not your "not my niche", without a
 * current deep label and not backed off or given up. The cron reads it to hold slots for them (lib/decode-outside.ts
 * deepPostsReserve). Never throws: a failed read counts as none waiting.
 */
export async function deepPostsWaiting(db:D1Database,o:{now?:Date;days:number;rows:()=>Promise<LabelRow[]>;niche?:NicheState}):Promise<number>{
 try{
  const now=o.now??new Date(),n=o.niche??await readNiche(db);
  const candidates=(await o.rows()).filter(r=>isDeepCandidate(r,now,o.days)&&ownerOf(n.book,{id:r.id,platform:r.platform,creator:r.creator})?.verdict!=='out');
  if(!candidates.length)return 0;
  const labels=await readDeepLabels(db,candidates.map(r=>r.id));
  const stale=candidates.filter(r=>!currentDeep(labels.get(r.id),postDeepState(r)));
  if(!stale.length)return 0;
  return triage(stale,await readFailures(db,'deep'),r=>'post:'+r.id,r=>deepHash(postDeepState(r)),now).ready.length;
 }catch(e){console.error('[jev-deep] waiting posts not read: '+(e instanceof Error?e.message:'failed'));return 0;}
}

/**
 * Ask the deep questions about competitor posts that have no current deep label, most viewed first, at most `cap`.
 * `cap` is whatever the tick's shared Jev allowance has left (the caller sizes it), so this adds no calls to a tick.
 * Failures use the same memory and backoff as every other Jev run (`jev:failures:deep`, ids `post:<id>`).
 *
 * Your niche verdicts (lib/niche-feedback.ts) shape it two ways. A post whose creator (or the post itself) the owner marked
 * "not my niche" is not asked at all, which is what saves the call. After the unlabelled posts, the cap's leftover slots re-ask
 * answers that are unsure about the niche and were asked under a different example set than the current one, nearest the cut
 * first and at most REASK_PER_RUN, under failure-memory ids `niche:post:<id>`. A confident answer is never asked again.
 */
export async function labelDeepPosts(db:D1Database,env:Env,o:{now?:Date;cap:number;days:number;rows:()=>Promise<LabelRow[]>;niche?:NicheState;fetcher?:Fetcher;signal?:AbortSignal;timeoutMs?:number}):Promise<DeepPostsRun>{
 const now=o.now??new Date(),run=noRun(o.cap);
 if(o.cap<1)return run;
 const all=(await o.rows()).filter(r=>isDeepCandidate(r,now,o.days));
 const n=o.niche??await readNiche(db);
 const ownerOfRow=(r:LabelRow)=>ownerOf(n.book,{id:r.id,platform:r.platform,creator:r.creator});
 const candidates=all.filter(r=>ownerOfRow(r)?.verdict!=='out');
 run.owner_skipped=all.length-candidates.length;
 run.candidates=candidates.length;
 if(!candidates.length)return {...run,ran:true};
 const labels=await readDeepLabels(db,candidates.map(r=>r.id));
 const stale=candidates.filter(r=>!currentDeep(labels.get(r.id),postDeepState(r))).sort((a,b)=>(b.views??-1)-(a.views??-1));
 const version=n.examples.version;
 const reask=candidates.filter(r=>{const l=currentDeep(labels.get(r.id),postDeepState(r));return !!l&&needsReask(l,{cut:n.cut,version,owner:ownerOfRow(r)});})
  .sort((a,b)=>Math.abs(labels.get(a.id)!.ai_tech-n.cut)-Math.abs(labels.get(b.id)!.ai_tech-n.cut)||a.id.localeCompare(b.id));
 const book=stale.length||reask.length?await readFailures(db,'deep'):{};
 const fid=(r:LabelRow)=>'post:'+r.id,hash=(r:LabelRow)=>deepHash(postDeepState(r));
 const rid=(r:LabelRow)=>'niche:post:'+r.id,rhash=(r:LabelRow)=>hash(r)+'|ex:'+version;
 const {ready,given_up,waiting}=triage(stale,book,fid,hash,now);
 const again=triage(reask,book,rid,rhash,now);
 Object.assign(run,{ran:true,remaining:stale.length-given_up,given_up,waiting});
 const key=env.TYPESAFE_API_KEY;
 if(!ready.length&&!again.ready.length)return run;
 if(!key)return {...run,error:'Missing TYPESAFE_API_KEY, so competitor videos are not decoded.'};
 const batch=ready.slice(0,o.cap);
 const second=again.ready.slice(0,Math.min(Math.max(0,o.cap-batch.length),REASK_PER_RUN));
 const jobs=[...batch.map(r=>({r,again:false})),...second.map(r=>({r,again:true}))];
 const results=await pool(jobs,5,async j=>{const state=postDeepState(j.r);return readDeepAnswers((await askDeep(state,key,{niche:n.examples,fetcher:o.fetcher,signal:o.signal,timeoutMs:o.timeoutMs})).body,state,false,now,n.examples);});
 const writes:D1PreparedStatement[]=[],tokens:(number|null)[]=[],errors:string[]=[];
 const outcomes=results.map((res,i)=>{const {r,again:isAgain}=jobs[i],id=isAgain?rid(r):fid(r),h=isAgain?rhash(r):hash(r);
  if(res.ok){tokens.push(res.value.input_tokens);writes.push(deepWrite(db,r.id,res.value));if(isAgain)run.reasked!++;return {id,hash:h};}
  errors.push(errorText(res.error,key));const billed=billedTokens(res.error);if(billed!==undefined)tokens.push(billed);return {id,hash:h,error:res.error};});
 if(writes.length)await db.batch(writes);
 // Only this pass's own records are pruned: outside videos keep theirs in the same book under other ids.
 const live=new Set([...stale.map(fid),...reask.map(rid)]);
 if(updateBook(book,outcomes,now,id=>!(id.startsWith('post:')||id.startsWith('niche:post:'))||live.has(id)))await writeFailures(db,'deep',book,now);
 run.labeled=writes.length;run.failed=errors.length;
 run.given_up=given_up+outcomes.filter(x=>x.error!==undefined&&!x.id.startsWith('niche:')&&book[x.id]?.next_at===null).length;
 run.remaining=stale.length-outcomes.filter((x,i)=>!jobs[i].again&&x.error===undefined).length-run.given_up;
 return {...run,...costTotal(tokens),error:errors[0]??null};
}
