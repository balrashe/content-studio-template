/**
 * The production-format question for radar reels.
 * One Jev Choice question, asked on its own so it has its own version and its own rows (`formats:prod:<video id>`): changing
 * it never re-asks the gate (talking, skit, English, who posts it), your Decode labels or the deep labels, and it
 * never re-bills them. docs.typesafe.ai/primitives/choice.md (a Choice returns the pick, a probability for every option and a
 * confidence) and docs.typesafe.ai/images.md (the cover goes in `assets`, referenced from the state, and needs the opt-in header
 * lib/jev.ts askJev already sends) were read for this.
 *
 * What Jev sees: the caption, hashtags, length, sound and account name, plus the reel's cover while its signed link is fresh
 * (only at sweep time, inside TypeSafe's image limits). A reel stored without a cover is asked on the text alone, and an
 * answer under GATE_MIN_CONFIDENCE reads as "cannot tell": the page then says so, never a guess.
 */
import {askJev,badShape,billedTokens,costTotal,errorText,hashOf,isCurrent,pool,readFailures,tokensOf,triage,updateBook,writeFailures,JevError,type JevImage} from './jev.ts';
import {GATE_MIN_CONFIDENCE} from './new-formats-rank.ts';
import {PROD_PREFIX,jevState,noJevPass,upsertLabel,type JevPass} from './new-formats-store.ts';
import {PRODUCTION_FORMATS,PRODUCTION_IDS,type ProductionFormat,type ProductionPick} from './production-formats.ts';
import type {SweepVideo} from './new-formats-rank.ts';

type Env=Record<string,string|undefined>;
type Fetcher=(input:string,init?:RequestInit)=>Promise<Response>;

/** 1: text only (every answer was "cannot tell"). 2: the cover joins the call. Bump only when the question or its options change. Independent of FORMATS_JEV_VERSION, the outside label version and the deep version on purpose. */
export const PROD_VERSION=2;
/** The reference the cover takes in the state (docs.typesafe.ai/images.md): replaced by the image server-side. */
export const PROD_COVER_REF='<<reel_cover>>';
const SIGNALS='Judge from `caption` (or `title` and `description`), `hashtags`, `duration_seconds`, `sound` and `account`, and from `cover` when an image is attached. There is no transcript.';
export const PRODUCTION_QUESTIONS={
 production:{type:'choice',
  instructions:'How is this short video made, as a way of filming and editing rather than what it is about? A cover image split into two parts (a person on one half and other footage on the other) is a split screen; a person in front of an article or post is a green screen. '+SIGNALS,
  criteria:Object.fromEntries(PRODUCTION_FORMATS.map(f=>[f.id,f.meaning]))}
} as const;

/** `format` is the raw pick, `confidence` Jev's own figure for it; `image` says whether the cover went with the call (not part of the hash). */
export type StoredProduction={v:number;hash:string;model:string;format:string;confidence:number;image:boolean;input_tokens:number|null;scored_at:string};
type Input=Pick<SweepVideo,'title'|'description'|'platform'|'duration'|'channel'|'hashtags'|'audio'|'owner_name'>;
export const productionHash=(v:Input)=>hashOf({v:PROD_VERSION,state:jevState(v)});
export const needsProduction=(v:Input,p:StoredProduction|undefined)=>!isCurrent(p,PROD_VERSION,productionHash(v));
/**
 * The answer to read for a video: null when it was never asked (or the text changed), "cannot tell" under the confidence
 * cut or for a format this code does not know, else the format with Jev's probability.
 */
export function productionOf(v:Input,p:StoredProduction|undefined):ProductionPick|null{
 if(!p||needsProduction(v,p))return null;
 const known=PRODUCTION_IDS.includes(p.format)&&p.confidence>=GATE_MIN_CONFIDENCE;
 return {format:(known?p.format:'cannot_tell') as ProductionFormat,confidence:Number.isFinite(p.confidence)?p.confidence:0};
}

async function askProduction(v:SweepVideo,key:string,now:Date,o:{fetcher?:Fetcher;signal?:AbortSignal;image?:JevImage|null}):Promise<StoredProduction>{
 const state=jevState(v),ask={fetcher:o.fetcher,signal:o.signal,questions:PRODUCTION_QUESTIONS};
 let body,image=!!o.image;
 try{body=await askJev(image?{...state,cover:PROD_COVER_REF}:state,key,{...ask,assets:image?{[PROD_COVER_REF]:o.image!}:undefined});}
 catch(e){
  // Images are experimental at TypeSafe and an unusual cover can be refused (400): one retry on the text alone, as the gate does.
  if(!image||!(e instanceof JevError)||e.transient)throw e;
  image=false;body=await askJev(state,key,ask);
 }
 const a=body.answers?.production;
 if(a?.type!=='choice'||typeof a.choice!=='string')throw badShape(body);
 return {v:PROD_VERSION,hash:productionHash(v),model:body.model,format:a.choice,confidence:typeof a.confidence==='number'?a.confidence:0,image,input_tokens:tokensOf(body),scored_at:now.toISOString()};
}

/**
 * Ask the production question about at most `cap` of `videos` that have no current answer in `prod`, in the order given,
 * one call each, the way scoreFit does for the gate: answers are written and put into `prod`, a video Jev keeps failing on
 * backs off and is eventually given up (failure memory `jev:failures:formats`, id `prod:<video>`), and with no key nothing
 * is asked. `cover` may supply a video's cover (the Instagram sweep, while the link is fresh), fetched only for videos asked.
 */
export async function scoreProduction(db:D1Database,env:Env,videos:SweepVideo[],prod:Map<string,StoredProduction>,o:{cap:number;now:Date;fetcher?:Fetcher;signal?:AbortSignal;keep?:(id:string)=>boolean;cover?:(v:SweepVideo)=>Promise<JevImage|null>}):Promise<JevPass>{
 const run=noJevPass(),todo=videos.filter(v=>needsProduction(v,prod.get(v.id)));
 if(!todo.length)return run;
 const key=env.TYPESAFE_API_KEY;
 const book=await readFailures(db,'formats');
 const t=triage(todo,book,v=>'prod:'+v.id,productionHash,o.now);
 run.remaining=todo.length-t.given_up;
 if(!key){run.error='No AI labeller key is connected, so no video is checked for how it is made.';return run;}
 const batch=t.ready.slice(0,Math.max(0,o.cap));run.asked=batch.length;
 const outcomes:{id:string;hash:string;error?:unknown}[]=[],writes:D1PreparedStatement[]=[],tokens:(number|null)[]=[];
 const cover=async(v:SweepVideo)=>{try{return await o.cover?.(v)??null;}catch{return null;}};
 if(batch.length)(await pool(batch,5,async v=>askProduction(v,key,o.now,{fetcher:o.fetcher,signal:o.signal,image:await cover(v)}))).forEach((r,i)=>{const v=batch[i];
  if(r.ok){prod.set(v.id,r.value);tokens.push(r.value.input_tokens);if(r.value.image)run.with_image!++;writes.push(upsertLabel(db,PROD_PREFIX+v.id,r.value.hash,r.value,r.value.scored_at));outcomes.push({id:'prod:'+v.id,hash:r.value.hash});run.scored++;}
  else{run.failed++;run.error??=errorText(r.error,key);const b=billedTokens(r.error);if(b!==undefined)tokens.push(b);outcomes.push({id:'prod:'+v.id,hash:productionHash(v),error:r.error});}});
 if(writes.length)await db.batch(writes);
 if(updateBook(book,outcomes,o.now,o.keep))await writeFailures(db,'formats',book,o.now);
 Object.assign(run,costTotal(tokens));run.remaining-=run.scored;
 return run;
}
