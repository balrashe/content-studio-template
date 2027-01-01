/**
 * The wide questions: two extra judgments Jev gives about an outside video so Decode can look past the owner's AI niche.
 *
 * Wide discovery: The deep screen (lib/jev-deep.ts) kept only
 * videos about AI, tech, coding or security, so anything else was thrown away before the owner could see it. The "Any topic"
 * view already keeps a video that passes the English, talking and not-a-skit checks whatever it is about; these two answers make
 * that view useful:
 *   topic        which of a fixed list of subjects the video is about, so wide videos can be grouped and filtered.
 *   remake_fit   how likely the video's format and hook could be remade as a video about AI tools, building with AI or security,
 *                by one creator talking to camera, so a wide video is ranked by what the owner can use, not only by its views.
 *
 * They are asked in the SAME request as the deep questions whenever a video has not been asked yet (same state, paid for once:
 * docs.typesafe.ai/patterns/noul-screen.md), and alone, as a small backfill, for a video that already has its deep label. They
 * have their own version and their own rows (`wide:<video id>` in outside_labels), so changing them re-asks only wide labels and
 * never bills the niche labels, the deep labels, the post labels or the Format radar again. They are asked only while the deploy
 * switch WIDE_DISCOVERY_ENABLED is "1" (lib/wide-rotation.ts), so with it off a request is exactly what it was before.
 * Jev reads text only here; it cannot watch a video, so both answers are about the caption and, when one is on record, the transcript.
 */
import {askJev,badShape,hashOf,isCurrent,tokensOf} from './jev.ts';
import type {DeepState} from './jev-deep.ts';

type Fetcher=(input:string,init?:RequestInit)=>Promise<Response>;

/** Bump only when WIDE_QUESTIONS change. Independent of every other label version on purpose. */
export const WIDE_VERSION=1;
export const WIDE_PREFIX='wide:';
/** The question ids in the request. They never reach the model; the stored label uses the short names. */
export const WIDE_TOPIC_KEY='wide_topic',WIDE_REMAKE_KEY='wide_remake_fit';

export const WIDE_TOPICS=['ai_tech','money_business','productivity_self','health_fitness','education_facts','entertainment_story','lifestyle','other'] as const;
export type WideTopic=typeof WIDE_TOPICS[number];
/** What the page calls each topic. */
export const TOPIC_LABELS:Record<WideTopic,string>={ai_tech:'AI and tech',money_business:'Money and business',productivity_self:'Productivity and self improvement',health_fitness:'Health and fitness',education_facts:'Education and facts',entertainment_story:'Entertainment and story',lifestyle:'Lifestyle',other:'Other'};
/** A topic Jev named with less confidence than this is shown as no topic yet, not as a guess (the same cut the creative format uses). */
export const MIN_TOPIC_CONFIDENCE=0.6;

const TEXT='Judge from `transcript` when it is present, otherwise from `caption` and `hashtags`';
export const WIDE_QUESTIONS={
 [WIDE_TOPIC_KEY]:{type:'choice',
  instructions:'What is the main subject of this short video, the one thing it spends most of its time on? Pick exactly one. '+TEXT+'.',
  criteria:{
   ai_tech:'Artificial intelligence, AI tools, coding, software, apps, gadgets, cybersecurity or tech news',
   money_business:'Earning, saving or investing money, side hustles, starting or running a business, marketing, sales, jobs and careers',
   productivity_self:'Habits, routines, time management, focus, study methods, mindset, confidence or other self improvement',
   health_fitness:'Exercise, diet, sleep, mental health, or the body and how to look after it',
   education_facts:'Teaching a fact, a how-it-works explanation, history, science, psychology or a language lesson',
   entertainment_story:'A story, a rant, a joke, celebrity or pop culture, a challenge, or commentary on the news or the internet',
   lifestyle:'Food, travel, fashion, home, parenting, relationships or everyday life',
   other:'None of these fit, or the subject cannot be told from the text'}},
 [WIDE_REMAKE_KEY]:{type:'noul',
  instructions:'Could the format and the hook of this short video be remade as a video about AI tools, building with AI (vibe coding, agents, automation) or cybersecurity, by one creator talking to the camera with only a phone? Judge only the mechanics, the opening line and the structure, not the subject. '+TEXT+'.',
  criteria:{
   true:'The opening mechanic and the structure (a warning, a numbered list, a result shown first, a hot take, a story with a turn, a step by step) work without the original subject, props, places or other people, so putting an AI, building or security topic in its place keeps it working',
   false:'It works only because of its subject, its footage, other people, a product, a stunt or a trend, or it has no clear hook or structure to copy'}}
} as const;

/** What is stored under `wide:<video id>`. `input_tokens` is null when the response carried no usage figure: unknown cost, never zero. */
export type WideLabel={v:number;hash:string;model:string;topic:WideTopic;topic_confidence:number;
 /** Probability of yes. */
 remake_fit:number;input_tokens:number|null;labeled_at:string};
/** What the page reads. `topic` is null when Jev was not sure of it: shown as no topic yet. */
export type WideView={topic:WideTopic|null;remake_fit:number};

export const wideId=(id:string)=>WIDE_PREFIX+id;
/** `kind` keeps this hash apart from every other label's even when the state is the same. */
export const wideHash=(state:DeepState)=>hashOf({v:WIDE_VERSION,kind:'wide',state});
export const wideView=(l:WideLabel):WideView=>({topic:l.topic_confidence>=MIN_TOPIC_CONFIDENCE?l.topic:null,remake_fit:l.remake_fit});
/** A page's topic key, or null when the topic is not known. */
export const isTopic=(v:unknown):v is WideTopic=>typeof v==='string'&&(WIDE_TOPICS as readonly string[]).includes(v);

/** Read the wide answers out of a response that may carry other questions' answers too. Throws badShape when either is missing or the topic is not on the list. */
type Answer={type?:unknown;noul?:unknown;choice?:unknown;confidence?:unknown};
export function readWideAnswers(body:{model:string;answers?:Record<string,Answer|undefined>;usage?:{input_tokens?:number}},state:DeepState,now:Date):WideLabel{
 const a=body.answers??{},t=a[WIDE_TOPIC_KEY],r=a[WIDE_REMAKE_KEY];
 if(t?.type!=='choice'||!isTopic(t.choice)||r?.type!=='noul'||typeof r.noul!=='number'||!Number.isFinite(r.noul))throw badShape(body);
 return {v:WIDE_VERSION,hash:wideHash(state),model:body.model,topic:t.choice,topic_confidence:typeof t.confidence==='number'?t.confidence:0,remake_fit:r.noul,input_tokens:tokensOf(body),labeled_at:now.toISOString()};
}

/** The wide questions alone, for a video that already has its deep label. Text only: a cover link may have expired and no question here needs the picture. */
export async function askWide(state:DeepState,key:string,o:{fetcher?:Fetcher;signal?:AbortSignal;timeoutMs?:number}={}){
 return askJev(state,key,{fetcher:o.fetcher,signal:o.signal,timeoutMs:o.timeoutMs,questions:WIDE_QUESTIONS});
}

/** Stored wide labels by bare id, whatever their currency; currentWide decides that. A missing table reads empty. */
export async function readWideLabels(db:D1Database,ids?:string[]):Promise<Map<string,WideLabel>>{
 const q=ids?db.prepare('SELECT id,label FROM outside_labels WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ids.map(wideId)))
  :db.prepare("SELECT id,label FROM outside_labels WHERE id LIKE 'wide:%'");
 const {results}=await q.all<{id:string;label:string}>().catch(()=>({results:[] as {id:string;label:string}[]}));
 const out=new Map<string,WideLabel>();
 for(const r of results){try{out.set(r.id.slice(WIDE_PREFIX.length),JSON.parse(r.label) as WideLabel);}catch{/* an unreadable row reads as unlabelled */}}
 return out;
}
/** The label only when it was asked under this version about exactly this state, else null: unknown, never a guess. */
export const currentWide=(l:WideLabel|undefined,state:DeepState):WideLabel|null=>isCurrent(l,WIDE_VERSION,wideHash(state))?l!:null;
export const wideWrite=(db:D1Database,id:string,l:WideLabel)=>db.prepare('INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET hash=excluded.hash,label=excluded.label,labeled_at=excluded.labeled_at').bind(wideId(id),l.hash,JSON.stringify(l),l.labeled_at);
