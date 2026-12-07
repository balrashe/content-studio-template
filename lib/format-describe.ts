/**
 * Claude Haiku names the repeatable format of a shortlisted New formats video, in words a fifth
 * grader would follow, so a group of videos can be read as "one tool, phone screen recording, claim
 * about hours saved" rather than as a list of titles.
 *
 * Jev answers fixed multiple-choice questions; naming a format nobody listed yet needs free text,
 * which is why this one step is Claude. The owner chose Haiku after a test .
 *
 * What it reads: the title, the description, the length, the channel size and the thumbnail (as an
 * image URL Anthropic fetches). An Instagram Reel gives less: its caption and its length only, because
 * Instagram's image links expire (see describeInputOf in lib/new-formats.ts). There is NO transcript: YouTube's captions API only serves captions
 * of videos the key's owner uploaded, and no other free source exists, so a format is judged from the
 * packaging, never from what is said. The page says so too.
 *
 * Cost: a call is asked once per exact input (hash-cached in outside_labels), capped per sweep in
 * config/new-formats.json, and its spend is computed from the usage Anthropic reports. Unknown usage
 * is null, never $0.
 */
import Anthropic from '@anthropic-ai/sdk';
import {CREATIVE_FORMATS} from './creative-formats.ts';
import {hashOf,JevError} from './jev.ts';
import {HOOK_TYPES,LAYOUTS,STRUCTURES,TRI,type Tri} from './new-formats-rank.ts';

export const HAIKU_MODEL='claude-haiku-5-5';
/**
 * Bump when the prompt, the schema or the inputs change, so every stored description is asked again. 2:
 * the format radar; Claude also answers the gate (talking, skit, AI-generated) and writes "how you'd use it".
 */
export const DESCRIBE_VERSION=2;
/**
 * Anthropic list price for claude-haiku-5-5 for prompts up to 100K tokens: $0.10 per
 * million input tokens and $0.50 per million output tokens. A list price, not a measured bill; a
 * prompt here is about 1-2K tokens including the image, far under the 100K tier.
 */
export const HAIKU_USD_PER_MILLION_IN=0.10,HAIKU_USD_PER_MILLION_OUT=0.50;
/** Per call: a hung request must not hold the sweep, which also runs inside a cron tick. */
export const HAIKU_TIMEOUT_MS=30000;
/** Room for adaptive thinking at low effort plus a small JSON answer; a cut-off answer is a failure, not a guess. */
export const HAIKU_MAX_TOKENS=3000;

export {HOOK_TYPES,STRUCTURES,LAYOUTS};
export const CTAS=['comment_keyword','follow','link_in_bio','none','other'] as const;
export const FITS_KNOWN=[...CREATIVE_FORMATS.map(f=>f.id),'none'] as const;

export type FormatDescription={format:string;hook_type:typeof HOOK_TYPES[number];structure:typeof STRUCTURES[number];layout:typeof LAYOUTS[number];cta:typeof CTAS[number];
 topic:string;summary:string;fits_known:typeof FITS_KNOWN[number];confidence:number;
 /** The format gate, Claude's answer (version 2): a person talking or narrating their own take, an acted skit, an AI-generated video. */
 talking:Tri;skit:Tri;ai_generated:Tri;
 /** One or two plain sentences putting the format into your lane (version 2). */
 how_to_use:string};
/** What is stored. `refused` true means Claude declined: kept so the same video is never billed again. */
export type StoredDescription={v:number;hash:string;model:string;refused:boolean;description:FormatDescription|null;
 input_tokens:number|null;output_tokens:number|null;cost_usd:number|null;described_at:string};

/**
 * `platform` is only ever set for Instagram: absent means a YouTube Short. A Reel also carries the free signals the
 * gate reads (hashtags, its sound, your name); a Short has none of them, so its state keeps its old shape.
 */
export type DescribeInput={title:string;description:string|null;duration_seconds:number|null;subscribers:number|null;thumbnail:string|null;platform?:'Instagram';
 hashtags?:string[];sound?:string|null;owner?:string|null};

/** Exactly what Claude reads, capped so a long description cannot run up the bill. */
export const describeState=(x:DescribeInput)=>({title:x.title.slice(0,300),description:x.description?x.description.slice(0,800):null,duration_seconds:x.duration_seconds,subscribers:x.subscribers,thumbnail:x.thumbnail,
 ...(x.platform==='Instagram'?{platform:'Instagram' as const,hashtags:(x.hashtags??[]).slice(0,15),sound:x.sound??null,owner:x.owner??null}:{})});
export const describeHash=(x:DescribeInput)=>hashOf({v:DESCRIBE_VERSION,state:describeState(x)});

/** Every field required and closed, so the answer is either the whole shape or a refusal we can detect. */
export const SCHEMA={type:'object',additionalProperties:false,
 required:['format','hook_type','structure','layout','cta','topic','summary','fits_known','confidence','talking','skit','ai_generated','how_to_use'],
 properties:{
  format:{type:'string',description:'The repeatable format in under 15 words, e.g. "phone screen recording, one tool, claim about hours saved"'},
  hook_type:{type:'string',enum:[...HOOK_TYPES]},
  structure:{type:'string',enum:[...STRUCTURES]},
  layout:{type:'string',enum:[...LAYOUTS],description:'unknown when the thumbnail and text do not show what is on screen'},
  cta:{type:'string',enum:[...CTAS]},
  topic:{type:'string',description:'The subject in under 8 words'},
  summary:{type:'string',description:'One sentence a fifth grader would understand'},
  fits_known:{type:'string',enum:[...FITS_KNOWN]},
  confidence:{type:'number',description:'0 to 1: how sure you are about the format'},
  talking:{type:'string',enum:[...TRI],description:'yes when a real person talks to the camera or narrates their own take (talking head, commentary, green-screen commentary, storytime, explainer, hot take, list, reaction with speech)'},
  skit:{type:'string',enum:[...TRI],description:'yes when it is an acted comedy scene or skit with characters'},
  ai_generated:{type:'string',enum:[...TRI],description:'yes when the video itself is AI-generated, or an AI art, cartoon or avatar showcase rather than a real person'},
  how_to_use:{type:'string',description:'One or two short sentences, words a fifth grader knows, no jargon: how a creator who covers AI tools, building with AI and cybersecurity would use this same format. Start with "Same format:"'}
 }};

const KNOWN='fits_known is one of these known formats, or none when it does not clearly match one:\n'+CREATIVE_FORMATS.map(f=>`- ${f.id}: ${f.meaning}`).join('\n');
/** Shared by both prompts: who the owner is, so "how you'd use it" lands in your lane, and when to answer cannot_tell. */
const LANE=' The creator who will copy it makes short videos about AI tools, building with AI and cybersecurity, from a practitioner\'s view, mostly talking to camera. Answer talking, skit and ai_generated with cannot_tell when the inputs do not show it; a trending song with no original audio suggests nobody talks. ';
const SYSTEM='You describe the repeatable FORMAT of a YouTube Short so a creator can copy the format, not the content. You only see the title, the description, the length, the channel size and the thumbnail; there is no transcript, so never claim to know what is said. Use "unknown" for the layout when you cannot tell.'+LANE+KNOWN;
/** A Reel is judged from less, and the prompt says so, so Claude answers "unknown" for what a caption cannot show. */
const SYSTEM_INSTAGRAM='You describe the repeatable FORMAT of an Instagram Reel so a creator can copy the format, not the content. You only see the caption, its hashtags, the length, the sound and the account name; there is no transcript and no picture, so never claim to know what is said or shown. Use "unknown" for the layout unless the caption itself says how the reel is made.'+LANE+KNOWN;
export const systemFor=(x:DescribeInput)=>x.platform==='Instagram'?SYSTEM_INSTAGRAM:SYSTEM;

/** The user turn: the thumbnail first when there is one, then the facts as JSON. */
export function describeContent(x:DescribeInput):Anthropic.ContentBlockParam[]{
 const s=describeState(x);
 if(x.platform==='Instagram')return [{type:'text',text:'Describe the format of this Reel.\n'+JSON.stringify({caption:s.description,hashtags:s.hashtags,length_seconds:s.duration_seconds,sound:s.sound,account:s.owner})}];
 const text={type:'text' as const,text:'Describe the format of this Short.\n'+JSON.stringify({title:s.title,description:s.description,length_seconds:s.duration_seconds,channel_subscribers:s.subscribers})};
 return s.thumbnail&&/^https:\/\//.test(s.thumbnail)?[{type:'image',source:{type:'url',url:s.thumbnail}},text]:[text];
}

const known=(n:unknown)=>typeof n==='number'&&Number.isFinite(n)&&n>=0?n:null;
/** Usage as reported, null per field when absent. The cost is null unless both are known: half a bill is not a bill. */
export function usageOf(usage:unknown):{input_tokens:number|null;output_tokens:number|null;cost_usd:number|null}{
 const u=usage&&typeof usage==='object'?usage as Record<string,unknown>:{};
 const input_tokens=known(u.input_tokens),output_tokens=known(u.output_tokens);
 return {input_tokens,output_tokens,cost_usd:input_tokens!==null&&output_tokens!==null?input_tokens/1e6*HAIKU_USD_PER_MILLION_IN+output_tokens/1e6*HAIKU_USD_PER_MILLION_OUT:null};
}

/**
 * Why a call failed, in Jev's failure-memory terms (lib/jev.ts nextFailure): a transient failure
 * (key, rate limit, server, network, timeout) never counts toward giving up on a video; a bad answer
 * does. It extends JevError so the shared failure book reads it without a second code path.
 */
export class DescribeError extends JevError{constructor(message:string,transient:boolean,billed?:{input_tokens:number|null}){super(message,transient,billed);this.name='DescribeError';}}

const oneOf=<T extends readonly string[]>(list:T,v:unknown):T[number]|null=>typeof v==='string'&&(list as readonly string[]).includes(v)?v as T[number]:null;
const words=(v:unknown,max:number)=>typeof v==='string'&&v.trim()?v.trim().slice(0,max):null;

/** The answer text as a FormatDescription, or null when any field is missing or outside its list. */
export function parseDescription(text:string):FormatDescription|null{
 let raw:unknown;try{raw=JSON.parse(text);}catch{return null;}
 const r=raw&&typeof raw==='object'&&!Array.isArray(raw)?raw as Record<string,unknown>:null;if(!r)return null;
 const out={format:words(r.format,160),hook_type:oneOf(HOOK_TYPES,r.hook_type),structure:oneOf(STRUCTURES,r.structure),layout:oneOf(LAYOUTS,r.layout),cta:oneOf(CTAS,r.cta),
  topic:words(r.topic,80),summary:words(r.summary,240),fits_known:oneOf(FITS_KNOWN,r.fits_known),confidence:typeof r.confidence==='number'&&Number.isFinite(r.confidence)?Math.min(1,Math.max(0,r.confidence)):null,
  talking:oneOf(TRI,r.talking),skit:oneOf(TRI,r.skit),ai_generated:oneOf(TRI,r.ai_generated),how_to_use:words(r.how_to_use,320)};
 return Object.values(out).some(v=>v===null)?null:out as FormatDescription;
}

/** The part of the SDK client this module uses, so tests pass a fake and never reach the network. */
export type MessagesClient={messages:{create(body:Anthropic.MessageCreateParamsNonStreaming,options?:{timeout?:number;signal?:AbortSignal;maxRetries?:number}):Promise<Anthropic.Message>}};
export const haikuClient=(apiKey:string):MessagesClient=>new Anthropic({apiKey,maxRetries:1});

/**
 * One call. A refusal is returned as stored (refused, no description) so it is never asked twice;
 * a cut-off or malformed answer throws a non-transient DescribeError carrying its billed tokens; an
 * HTTP or network failure throws a transient one unless it is a 400 about this input.
 */
export async function describeVideo(x:DescribeInput,client:MessagesClient,options:{now?:Date;signal?:AbortSignal;timeoutMs?:number}={}):Promise<StoredDescription>{
 const at=(options.now??new Date()).toISOString(),hash=describeHash(x);
 let message:Anthropic.Message;
 try{
  message=await client.messages.create({model:HAIKU_MODEL,max_tokens:HAIKU_MAX_TOKENS,system:systemFor(x),
   // Low effort: a format label is a quick judgement, and effort is the spend lever on this model (default medium).
   output_config:{effort:'low',format:{type:'json_schema',schema:SCHEMA}},
   messages:[{role:'user',content:describeContent(x)}]},{timeout:options.timeoutMs??HAIKU_TIMEOUT_MS,signal:options.signal});
 }catch(e){
  if(e instanceof Anthropic.BadRequestError||e instanceof Anthropic.NotFoundError||e instanceof Anthropic.UnprocessableEntityError)throw new DescribeError(`Claude HTTP ${e.status}: request refused`,false);
  if(e instanceof Anthropic.AuthenticationError||e instanceof Anthropic.PermissionDeniedError)throw new DescribeError(`Claude HTTP ${e.status}: the Claude key was refused`,true);
  if(e instanceof Anthropic.RateLimitError)throw new DescribeError('Claude HTTP 429: rate limited',true);
  if(e instanceof Anthropic.APIConnectionTimeoutError)throw new DescribeError(`Claude call timed out after ${Math.round((options.timeoutMs??HAIKU_TIMEOUT_MS)/1000)}s`,true);
  if(e instanceof Anthropic.APIConnectionError)throw new DescribeError('Claude request did not reach the API',true);
  if(e instanceof Anthropic.APIError)throw new DescribeError(`Claude HTTP ${e.status??'error'}`,true);
  throw new DescribeError('Claude call failed: '+(e instanceof Error?e.message:'unknown error').slice(0,160),true);
 }
 const usage=usageOf(message.usage);
 const base={v:DESCRIBE_VERSION,hash,model:message.model??HAIKU_MODEL,described_at:at,...usage};
 if(message.stop_reason==='refusal')return {...base,refused:true,description:null};
 if(message.stop_reason==='max_tokens')throw new DescribeError('Claude ran out of room before finishing the answer',false,{input_tokens:usage.input_tokens});
 const text=message.content.filter((b):b is Anthropic.TextBlock=>b.type==='text').map(b=>b.text).join('');
 const description=parseDescription(text);
 if(!description)throw new DescribeError('Claude returned an answer that does not match the format schema',false,{input_tokens:usage.input_tokens});
 return {...base,refused:false,description};
}
