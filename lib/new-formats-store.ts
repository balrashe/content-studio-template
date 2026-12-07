/**
 * New formats (the format radar): what both sweeps store and the Jev gate answer stored beside it. The YouTube sweep
 * (lib/youtube-search.ts), the Instagram sweep (lib/formats-instagram.ts), the label pass
 * (lib/new-formats.ts) and the page read (lib/new-formats-read.ts) all go through these, so a stored row
 * has one shape and one writer.
 *
 * Storage needs no migration. Candidates are `formats:video:<video id>` rows in outside_labels rather
 * than discovered_posts: Hot now reads discovered_posts at 100k+ views into its viral list, so storing
 * candidates there would change Hot now. Jev answers are `formats:jev:<id>`, Claude descriptions
 * `formats:desc:<id>`, dismissals `formats:dismissed:<id>` in daily_jobs.
 */
import {askJev,badShape,billedTokens,costTotal,errorText,hashOf,isCurrent,pool,readFailures,tokensOf,triage,updateBook,writeFailures,JevError,type JevImage} from './jev.ts';
import {radarOwner} from './niche-feedback.ts';
import {readNiche} from './niche-store.ts';
import {jevAnswers,platformOf,handleKey,type GateAnswers,type JevPick,type SweepVideo} from './new-formats-rank.ts';
import type {StoredDescription} from './format-describe.ts';
import type {StoredProduction} from './new-formats-production.ts';

type Env=Record<string,string|undefined>;
type Fetcher=(input:string,init?:RequestInit)=>Promise<Response>;

export const VIDEO_PREFIX='formats:video:',JEV_PREFIX='formats:jev:',DESC_PREFIX='formats:desc:',DISMISS_PREFIX='formats:dismissed:',PROD_PREFIX='formats:prod:';
export const parse=<T>(s:string|null|undefined):T|null=>{try{return s?JSON.parse(s) as T:null;}catch{return null;}};
export const upsertLabel=(db:D1Database,id:string,hash:string,label:unknown,at:string)=>db.prepare('INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET hash=excluded.hash,label=excluded.label,labeled_at=excluded.labeled_at').bind(id,hash,JSON.stringify(label),at);

/** What a sweep compares against before it stores (or buys) anything: posts already collected, by id and by link. */
export type Known={ids:Set<string>;urls:Set<string>};
/**
 * The watchlist as bare handle keys. lib/automation.ts watchlistOf returns `<platform>|<handle>` keys (the
 * shape Decode's dedupe wants), and onWatchlist compares letters and digits only, so without this step no
 * watched account ever matched. The platform is dropped on purpose: creators reuse one handle everywhere.
 */
export const watchHandles=(watch:Set<string>):Set<string>=>new Set([...watch].map(k=>handleKey(k.slice(k.lastIndexOf('|')+1))).filter(Boolean));
/** The watchlist, the collected posts and the dismissals in one read; a sweep stops, free, when this fails. */
export async function readContext(db:D1Database,o:{watchlist?:()=>Promise<Set<string>>;collected?:()=>Promise<Known>}){
 const [w,collected,dismissed]=await Promise.all([o.watchlist?.()??Promise.resolve(new Set<string>()),o.collected?.()??Promise.resolve({ids:new Set<string>(),urls:new Set<string>()}),readDismissed(db)]);
 return {watch:watchHandles(w),collected,dismissed};
}

/** `jev` holds whatever is stored; a row asked under an older question set lacks the gate fields and is never current (needsJev), so it is never read as an answer. */
export type Stored={videos:SweepVideo[];jev:Map<string,FormatsJev>;desc:Map<string,StoredDescription>;/** How each video is made, from its own question (lib/new-formats-production.ts). */prod:Map<string,StoredProduction>};
/** Every New formats row in one read. Bounded: rows older than keep_days are pruned after each sweep. */
export async function readStored(db:D1Database):Promise<Stored>{
 const {results}=await db.prepare("SELECT id,label FROM outside_labels WHERE id LIKE 'formats:%'").all<{id:string;label:string}>();
 const out:Stored={videos:[],jev:new Map(),desc:new Map(),prod:new Map()};
 for(const r of results){
  if(r.id.startsWith(VIDEO_PREFIX)){const v=parse<SweepVideo>(r.label);if(v)out.videos.push(v);}
  else if(r.id.startsWith(JEV_PREFIX)){const j=parse<FormatsJev>(r.label);if(j)out.jev.set(r.id.slice(JEV_PREFIX.length),j);}
  else if(r.id.startsWith(DESC_PREFIX)){const d=parse<StoredDescription>(r.label);if(d)out.desc.set(r.id.slice(DESC_PREFIX.length),d);}
  else if(r.id.startsWith(PROD_PREFIX)){const d=parse<StoredProduction>(r.label);if(d)out.prod.set(r.id.slice(PROD_PREFIX.length),d);}
 }
 return out;
}
export async function readDismissed(db:D1Database):Promise<Set<string>>{
 const {results}=await db.prepare("SELECT id FROM daily_jobs WHERE id LIKE 'formats:dismissed:%'").all<{id:string}>();
 return new Set(results.map(r=>r.id.slice(DISMISS_PREFIX.length)));
}
/** Stored rows of these prefixed ids, by bare id. */
async function readByIds<T>(db:D1Database,prefix:string,ids:string[]):Promise<Map<string,T>>{
 const {results}=await db.prepare('SELECT id,label FROM outside_labels WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ids.map(id=>prefix+id))).all<{id:string;label:string}>();
 return new Map(results.flatMap(r=>{const v=parse<T>(r.label);return v?[[r.id.slice(prefix.length),v] as const]:[];}));
}
export const readJev=(db:D1Database,ids:string[])=>readByIds<FormatsJev>(db,JEV_PREFIX,ids);
export const readProd=(db:D1Database,ids:string[])=>readByIds<StoredProduction>(db,PROD_PREFIX,ids);

/**
 * Store a sweep's shortlist. `merge` sees the earlier stored row (or null) and returns the row to keep; the first
 * sighting is provenance, so a later sweep refreshes the counts and the account check, never the date it was found.
 */
export async function saveCandidates(db:D1Database,videos:SweepVideo[],at:string,merge:(v:SweepVideo,old:SweepVideo|null)=>SweepVideo=v=>v):Promise<SweepVideo[]>{
 const existing=await readByIds<SweepVideo>(db,VIDEO_PREFIX,videos.map(v=>v.id));
 const stored=videos.map(v=>{const old=existing.get(v.id)??null;return {...merge(v,old),first_seen_at:old?.first_seen_at??v.first_seen_at};});
 if(stored.length)await db.batch(stored.map(v=>upsertLabel(db,VIDEO_PREFIX+v.id,'sweep:'+at,v,at)));
 return stored;
}

/** Drop videos published more than keepDays ago, with their labels, so the one read of these rows stays small. */
export async function prune(db:D1Database,now:Date,keepDays:number){
 const {results}=await db.prepare("SELECT id,label FROM outside_labels WHERE id LIKE 'formats:video:%'").all<{id:string;label:string}>();
 const cutoff=now.getTime()-keepDays*86400000;
 const old=results.filter(r=>{const v=parse<SweepVideo>(r.label);return !v||Date.parse(v.published_at)<cutoff;}).map(r=>r.id.slice(VIDEO_PREFIX.length));
 if(old.length)await db.prepare('DELETE FROM outside_labels WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(old.flatMap(id=>[VIDEO_PREFIX+id,JEV_PREFIX+id,DESC_PREFIX+id,PROD_PREFIX+id]))).run();
}

/* ---------------------------------------------------------------- Jev: the format gate */

export const NO_JEV='No AI labeller key is connected, so swept videos are stored but not checked for skits, AI-generated video or talking to camera.';
/**
 * Its own version: changing these questions re-asks only New formats videos, never posts or Hot now items.
 * 1: niche fit only. 2: the gate (talking, skit, AI-generated, English audience),
 * the format (hook, structure, delivery) and niche fit as a marker, all in one call per video. 3: adds who posts it (an individual creator, or a brand, news or meme/aggregator page), in the same call.
 */
export const FORMATS_JEV_VERSION=3;
/**
 * Older question sets whose answers still count until the reel is re-asked: version 2 asked every gate question but
 * who posts it, so what they do show still leaves a skit or an AI video out, and `account_kind` reads as "cannot tell".
 * Such a row is marked stale (jevGate), which keeps it out of the confirmed list and under "not checked yet" until the
 * label pass has re-asked it (needsJev; lib/new-formats.ts re-asks after a version change without waiting for a sweep).
 */
const STILL_READ=[2];
const tri=(yes:string,no:string,unsure='The caption, title and sound do not show it')=>({yes,no,cannot_tell:unsure});
const SIGNALS='Judge from `caption` (or `title` and `description`), `hashtags`, `duration_seconds`, `sound` and `account`, and from `cover` when an image is attached. There is no transcript.';
/**
 * The radar questions, asked together about one video so a reel costs one call. Question ids are ours and never reach
 * the model, so each carries its full meaning. The free signals are named in the instructions because a trending song
 * with no original audio is the strongest text-only hint that nobody is talking.
 */
export const FORMATS_QUESTIONS={
 talking:{type:'choice',
  instructions:'Is this short video a real person talking to the camera or narrating their own take? That includes a talking head, commentary or a "yap" video, green-screen commentary, storytime, an explainer, a hot take, tips or a list told by the person, or a reaction where the person speaks. A trending song with `sound.original_audio` false suggests nobody talks; original audio supports talking. '+SIGNALS,
  criteria:tri('A person talks to the viewer or narrates their own take for most of the video','Nobody talks to the viewer: music over clips, a montage, a meme, a silent screen demo, a dance, or an acted scene')},
 skit:{type:'choice',
  instructions:'Is this short video a skit or acted comedy scene: people playing characters or acting out a situation, often captioned "POV" or "when your boss..."? '+SIGNALS,
  criteria:tri('An acted scene or comedy skit','Not acted: a person speaking as themselves, a demo, a montage or anything else')},
 ai_generated:{type:'choice',
  instructions:'Is the video itself AI-generated, or an AI art, AI cartoon, AI animation or AI avatar showcase, rather than a real person on camera? A real person talking ABOUT AI tools is not AI-generated. '+SIGNALS,
  criteria:tri('The video is made by AI or shows off AI-made images, cartoons, animation or avatars','A real person or real footage, even when the subject is AI')},
 english:{type:'choice',
  instructions:'Does the creator address an English-speaking audience? Judge from the language of `caption` or `title`, not from English hashtags added to text in another language.',
  criteria:tri('Written in English for English speakers','Written mostly in another language, or English hashtags on text in another language','Too little text to tell')},
 in_niche:{type:'noul',
  instructions:'Is this short video about artificial intelligence, AI tools, building software or businesses with AI (vibe coding, AI agents, automation), or cybersecurity and hacking explained by someone who works in it?',
  criteria:{true:'The main subject is AI, building with AI, or security and hacking',false:'The main subject is something else, such as gaming, finance, lifestyle or general news, even if AI is mentioned in passing'}},
 hook_type:{type:'choice',
  instructions:'How does this short video most likely open, judging from the first line of `caption` or the `title`?',
  criteria:{question:'A question to the viewer',bold_claim:'A bold or surprising claim',warning:'A warning, or "stop doing this"',how_to:'A promise to show how to do something',
   list_count:'A number up front: "3 tools", "5 mistakes"',reaction:'A reaction to a clip, post or piece of news',story:'A personal story: "I just...", "last week my..."',demo_first:'The end result shown first',other:'None of these, or cannot tell'}},
 structure:{type:'choice',
  instructions:'How is this short video built, judging from `caption` or `title` and `description`?',
  criteria:{single_tip:'One tip or one idea',list:'Several separate items one after another',tutorial:'Step by step how to do something',comparison:'Compares two or more things',
   story:'Tells a story',news:'Explains a piece of news',reaction:'Reacts to something someone else made or said',skit:'An acted scene',other:'None of these, or cannot tell'}},
 account_kind:{type:'choice',
  instructions:'Who posts this short video? Judge from `account` (username and display name), `caption` and `hashtags`. A person who posts as themselves, even with a business, is a creator.',
  criteria:{creator:'An individual creator speaking or posting as themselves',brand:'A brand, company, product or shop page',news:'A news outlet, newspaper, TV channel or media publisher',
   aggregator:'A meme, repost, fan or aggregator page that posts other people\'s clips',cannot_tell:'The inputs do not show who posts it'}},
 delivery:{type:'choice',
  instructions:'How is this short video delivered? '+SIGNALS,
  criteria:{talking_head:'A person talks straight to the camera',green_screen:'A person talks in front of a screenshot, article, clip or website shown behind them',
   voiceover:'A voice narrates over a screen recording, slides or b-roll while the person is off camera',other:'Music, text on screen, a montage or an acted scene with no narration',cannot_tell:'The inputs do not show how it is delivered'}}
} as const;
/** The reference string the cover image takes in the state (docs.typesafe.ai/images.md): replaced by the image server-side. */
export const COVER_REF='<<reel_cover>>';

export type FormatsJev={v:number;hash:string;model:string;in_niche:number;
 talking:JevPick;skit:JevPick;ai_generated:JevPick;english:JevPick;hook_type:JevPick;structure:JevPick;delivery:JevPick;
 /** Version 3 on: who posts it. Absent on version 2 answers. */
 account_kind?:JevPick;
 /** Whether the cover image went with the call. It is not in the hash: the cached answer is keyed by the video and its text, so a fresh image link never bills again. */
 image:boolean;input_tokens:number|null;scored_at:string};
type JevInput=Pick<SweepVideo,'title'|'description'|'platform'|'duration'|'channel'|'hashtags'|'audio'|'owner_name'>;
/** What Jev reads: every free signal, never the image link (it expires, and it would change the hash). */
export function jevState(v:JevInput){
 if(platformOf(v)==='Instagram')return {platform:'Instagram',caption:v.description?v.description.slice(0,500):null,hashtags:(v.hashtags??[]).slice(0,15),duration_seconds:v.duration,
  sound:v.audio?{original_audio:v.audio.original,song:v.audio.song,artist:v.audio.artist}:null,account:{username:v.channel,name:v.owner_name??null}};
 return {platform:'YouTube',title:v.title.slice(0,300),description:v.description?v.description.slice(0,400):null,duration_seconds:v.duration,account:{name:v.channel}};
}
export const jevHash=(v:JevInput,version=FORMATS_JEV_VERSION)=>hashOf({v:version,state:jevState(v)});
/** Asked again by the next pass: no answer, an older question set, or the text changed. */
export const needsJev=(v:SweepVideo,j:FormatsJev|undefined)=>!isCurrent(j,FORMATS_JEV_VERSION,jevHash(v));
/**
 * Jev's answer to read for a video: the current question set, or one of STILL_READ, about this exact text; null when it
 * has none (never asked, the niche-only version 1, or the text changed).
 */
export const currentJev=(v:SweepVideo,j:FormatsJev|undefined)=>j&&(!needsJev(v,j)||(typeof j.v==='number'&&STILL_READ.includes(j.v)&&isCurrent(j,j.v,jevHash(v,j.v))))?j:null;
/** Jev's current niche answer, or null. A marker only. */
export const nicheOf=(v:SweepVideo,j:FormatsJev|undefined)=>currentJev(v,j)?.in_niche??null;
const PICKS=['talking','skit','ai_generated','english','hook_type','structure','delivery','account_kind'] as const;

async function scoreRadar(v:SweepVideo,key:string,now:Date,options:{fetcher?:Fetcher;signal?:AbortSignal;image?:JevImage|null}):Promise<FormatsJev>{
 const state=jevState(v),ask={fetcher:options.fetcher,signal:options.signal,questions:FORMATS_QUESTIONS};
 let body,image=!!options.image;
 try{body=await askJev(image?{...state,cover:COVER_REF}:state,key,{...ask,assets:image?{[COVER_REF]:options.image!}:undefined});}
 catch(e){
  // Images are experimental at TypeSafe and an unusual cover can be refused (400). One retry on the text alone; any other failure stands.
  if(!image||!(e instanceof JevError)||e.transient)throw e;
  image=false;body=await askJev(state,key,ask);
 }
 const a=body.answers??{},niche=a.in_niche;
 if(niche?.type!=='noul'||PICKS.some(k=>a[k]?.type!=='choice'||typeof a[k].choice!=='string'))throw badShape(body);
 const pick=(k:typeof PICKS[number])=>({choice:String(a[k].choice),confidence:typeof a[k].confidence==='number'?a[k].confidence:0});
 return {v:FORMATS_JEV_VERSION,hash:jevHash(v),model:body.model,in_niche:niche.noul,talking:pick('talking'),skit:pick('skit'),ai_generated:pick('ai_generated'),english:pick('english'),
  hook_type:pick('hook_type'),structure:pick('structure'),delivery:pick('delivery'),account_kind:pick('account_kind'),image,input_tokens:tokensOf(body),scored_at:now.toISOString()};
}

export type JevPass={asked:number;scored:number;failed:number;remaining:number;input_tokens:number;cost_usd:number;unknown_cost_calls:number;error:string|null;
 /** Calls that carried the cover image (Instagram, at sweep time). Absent on older records. */
 with_image?:number};
export const noJevPass=():JevPass=>({asked:0,scored:0,failed:0,remaining:0,input_tokens:0,cost_usd:0,unknown_cost_calls:0,error:null,with_image:0});
/**
 * Ask Jev the radar questions about at most `cap` of `videos` that have no current answer in `jev`, in the order given,
 * one call each. Answers are written and put into `jev`; a video Jev keeps failing on backs off and is eventually given
 * up (failure memory `jev:failures:formats`, id `jev:<video>`). `keep` prunes failure records of videos no longer stored;
 * the sweep, which sees only its own shortlist, passes none. `cover` may supply a video's cover image (the Instagram
 * sweep, while the link is fresh); it is fetched only for the videos actually asked. No key: nothing is asked.
 */
export async function scoreFit(db:D1Database,env:Env,videos:SweepVideo[],jev:Map<string,FormatsJev>,o:{cap:number;now:Date;fetcher?:Fetcher;signal?:AbortSignal;keep?:(id:string)=>boolean;cover?:(v:SweepVideo)=>Promise<JevImage|null>}):Promise<JevPass>{
 // A reel the owner said is not your niche is decided: it is never asked about, which is what saves the call.
 const nicheBook=(await readNiche(db)).book;
 const run=noJevPass(),todo=videos.filter(v=>needsJev(v,jev.get(v.id))&&radarOwner(nicheBook,{id:v.id,channel:v.channel,platform:platformOf(v)})?.verdict!=='out');
 if(!todo.length)return run;
 const key=env.TYPESAFE_API_KEY;
 const book=await readFailures(db,'formats');
 const t=triage(todo,book,v=>'jev:'+v.id,jevHash,o.now);
 run.remaining=todo.length-t.given_up;
 if(!key){run.error=NO_JEV;return run;}
 const batch=t.ready.slice(0,Math.max(0,o.cap));run.asked=batch.length;
 const outcomes:{id:string;hash:string;error?:unknown}[]=[],writes:D1PreparedStatement[]=[],tokens:(number|null)[]=[];
 const cover=async(v:SweepVideo)=>{try{return await o.cover?.(v)??null;}catch{return null;}};
 if(batch.length)(await pool(batch,5,async v=>scoreRadar(v,key,o.now,{fetcher:o.fetcher,signal:o.signal,image:await cover(v)}))).forEach((r,i)=>{const v=batch[i];
  if(r.ok){jev.set(v.id,r.value);tokens.push(r.value.input_tokens);if(r.value.image)run.with_image!++;writes.push(upsertLabel(db,JEV_PREFIX+v.id,r.value.hash,r.value,r.value.scored_at));outcomes.push({id:'jev:'+v.id,hash:r.value.hash});run.scored++;}
  else{run.failed++;run.error??=errorText(r.error,key);const b=billedTokens(r.error);if(b!==undefined)tokens.push(b);outcomes.push({id:'jev:'+v.id,hash:jevHash(v),error:r.error});}});
 if(writes.length)await db.batch(writes);
 if(updateBook(book,outcomes,o.now,o.keep))await writeFailures(db,'formats',book,o.now);
 Object.assign(run,costTotal(tokens));run.remaining-=run.scored;
 return run;
}

/** Gate answers from Jev's stored record, or null when it has none current. Pure apart from the hash check. */
export const jevGate=(v:SweepVideo,j:FormatsJev|undefined):GateAnswers|null=>{const c=currentJev(v,j);return c?needsJev(v,c)?{...jevAnswers(c),stale:true}:jevAnswers(c):null;};
