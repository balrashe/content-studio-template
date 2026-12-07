/**
 * Remake research: what to film next, with intention.
 *
 * The contract is docs/REMAKE-RESEARCH-SPEC.md. For one post this answers the five questions the
 * owner asks before filming: how it did against that creator's own median, where a viewer most
 * likely left, what was actually said (hook, proof, mechanism, CTA, verbatim), whether to keep,
 * twist or skip it for your niche, and a teleprompter skeleton with the slots the owner
 * fills. Across a window it ranks the outliers and returns at most four keepers.
 *
 * Everything here is rule-based and deterministic so it runs in the Worker with no model call and
 * can be read in a test. The rules are deliberately narrow: a line is quoted only when it was
 * spoken, a beat the rules cannot find is `(none)`, and a number that was not measured is null.
 * Jev's niche label is used when it is current; the words-only fallback is lib/theme-fit.ts. When the cron has asked
 * the remake questions (lib/jev-remake.ts, off by default) and a caller passes those labels in, a current, confident
 * answer about the drop-off risk and the hook mechanic sharpens the drop-off line and the verdict's reasoning, and the
 * result says so in `jev`. Without labels the output is exactly the rules'.
 */
import {baselineInput,floorConfig,type Post,type TranscriptSegment} from './model.ts';
import {median,priorBaselines,ratio} from './metrics.ts';
import {sentences} from './beats.ts';
import {themeFit} from './theme-fit.ts';
import {NICHE_FIT_CUT,LABEL_VERSION,MIN_CONFIDENCE,inputHash,isCurrent} from './jev.ts';
import {remakeLabelOf,type DropoffRisk,type HookMechanic,type RemakeLabel} from './jev-remake.ts';
import {ownRetention,type OwnRetention} from './own-retention.ts';
import {isIdeaOnly} from './research-only.ts';
import {groupCrossPosts} from './cross-posts.ts';
// The one caption reader: the import derives the hook with it, the dashboard adapters show it.
import {captionOf} from './heuristics.ts';
import {openingLine} from './hooks-analysis.ts';

export type DropoffLabel='hook_0_3s'|'mid_slump'|'soft_cta';
/** `over` is a keep or a twist the run had no slot for: a good post held back by the four-keeper limit, which is not a skip. */
export type Verdict='keep'|'twist'|'skip'|'pending'|'over';

/** One spoken sentence with the cue timing it came from. `at` is null when only flat text exists. */
export type Line={text:string;at:number|null;seconds:number|null};

export type RemakeBaseline={
 views:number|null;comments:number|null;saves:number|null;
 /** Median of the creator's 12 prior non-sponsored posts on this platform, or null below 12. Own posts use the platform floor. */
 medianViews:number|null;medianComments:number|null;priorPosts:number;
 viewsMultiple:number|null;commentsMultiple:number|null;
 /** Where the numbers came from, stated so the owner never has to guess. */
 source:string;observedAt:string|null;sponsored:boolean;sponsoredReason:string|null
};
export type RemakeDropoff={label:DropoffLabel;line:string;at:number|null;why:string};
/** A device in a line that gives the viewer a reason to stay. Counted by rule, never weighted. */
export type Hold='number'|'free'|'named'|'gate'|'question'|'turn'|'contrast';
export type MapLine={i:number;text:string;at:number|null;end:number|null;beat:keyof ScriptMap|null;risk:DropoffLabel|null;riskWhy:string|null;holds:Hold[]};
/**
 * The retention map: every spoken line on a time axis with its beat, its drop-off risk and the
 * hold signals the rules found in it. It is drawn from the script alone. No platform publishes
 * another creator's watch-time curve, so this is the honest stand-in, and it says so in `note`.
 */
export type RetentionMap={duration:number|null;timed:boolean;lines:MapLine[];firstRisk:number|null;note:string};
export type ScriptMap={hook:Line|null;proof:Line|null;mechanism:Line|null;cta:Line|null};
export type RemakeVerdict={verdict:Verdict;why:string;twist:string|null};
export type Skeleton={textOnScreen:string;verbalHook:string;proof:string;mechanism:string;cta:string;pinned:string;format:string;notes:string[]};
export type RemakeResearch={
 id:string;url:string|null;creator:string;platform:Post['platform'];publishedAt:string;
 baseline:RemakeBaseline;
 /** Null when nothing was spoken on the record; the caption is not a script. */
 dropoff:RemakeDropoff|null;script:ScriptMap;map:RetentionMap;
 /** Your real retention from platform insights; null for competitors and unread posts. */
 own:OwnRetention|null;
 verdict:RemakeVerdict;skeleton:Skeleton|null;
 evidence:{transcript:boolean;transcriptSource:Post['transcript_source'];lines:number;nicheFit:number|null;nicheSource:'jev'|'words'};
 /** Present only when a current, confident remake label changed a statement; absent, every statement is the rules'. */
 jev?:RemakeJev
};
/**
 * Which statements a remake label shaped, so the page can say "Jev" beside them. `dropoff` is 'jev' when Jev picked the
 * risk and the rules only found the line for it, 'rules+jev' when both agree, 'rules' when Jev's answer was 'none' or not
 * confident. The line quoted is always the creator's words, never the model's.
 */
export type RemakeJev={dropoff:'jev'|'rules+jev'|'rules';verdict:'rules+jev'|'rules';dropoff_risk:DropoffRisk|null;dropoff_confidence:number;hook_mechanic:HookMechanic|null;hook_confidence:number;labeled_at:string};

/** Verticals the owner refuses outright. Matched on caption, tags and transcript; no analysis follows a hit. */
export const BANNED_VERTICALS:{name:string;pattern:RegExp}[]=[
 {name:'gambling',pattern:/\b(gambl\w*|casino\w*|sportsbook|betting|parlay\w*|slots?|stake\.com|roulette|blackjack)\b/i},
 {name:'peptides',pattern:/\b(peptides?|bpc[- ]?157|tb[- ]?500|retatrutide|tirzepatide|semaglutide|ozempic|sarms?)\b/i},
 {name:'music',pattern:/\b(my (new )?(single|song|album|ep|track)|out now on spotify|presave|pre-save|producer tag|type beat|soundcloud\.com)\b/i}
];
/** The one opener the house rule forbids. Flagged on a source, never written into a skeleton. */
export const MOST_PEOPLE=/^\s*(most|a lot of|majority of) (people|creators|developers|devs|founders)\b/i;
const GREETING=/^\s*(what'?s up|hey|hi|hello|yo)\b[^.!?]{0,20}[.!?,]?\s*/i;
/** A comment keyword ask, the gate this watchlist runs on. */
const COMMENT_GATE=/\bcomment\b[^.!?]{0,40}/i;
const SOFT_CTA=/\b(follow (me|us|for more|along)|like and follow|hit (the )?follow|subscribe|follow for (daily|more))\b/i;
/** Something checkable: a count, a price, a name, a claim of free or open source. */
const PROOF=/(\d|\bfree\b|\bopen[- ]?source\b|\bcalled\b|\bstars?\b|\$|%|\bmillion\b|\bthousand\b|\bbillion\b)/i;
const HOOK_WORDS=12;
const SLUMP_SECONDS=6;
/** A "sentence" longer than this is an unpunctuated transcript, not a sentence. */
const UNPUNCTUATED_WORDS=30;
const FLAT_CHUNK_WORDS=15;

const words=(s:string)=>s.trim().split(/\s+/).filter(Boolean);
const clean=(s:string)=>s.replace(/\s+/g,' ').trim();

/**
 * The spoken script as timed sentences.
 *
 * Cue boundaries fall mid-clause on both actors, so sentences are cut on the script's own
 * punctuation (the same splitter beats use) and each one is timed to the cue holding its first
 * character. A flat transcript with no cues still yields sentences, with no timing.
 */
export function lines(post:Pick<Post,'transcript'|'transcript_segments'>):Line[]{
 const cues=(Array.isArray(post.transcript_segments)?post.transcript_segments:[]).filter((s):s is TranscriptSegment=>!!s&&typeof s.start==='number'&&typeof s.text==='string'&&clean(s.text).length>0).map(s=>({start:s.start,end:typeof s.end==='number'?s.end:s.start,text:clean(s.text)})).sort((a,b)=>a.start-b.start);
 const script=cues.length?cues.map(c=>c.text).join(' '):clean(post.transcript??'');
 if(!script)return [];
 const offsets:number[]=[];for(let i=0,at=0;i<cues.length;i++){offsets.push(at);at+=cues[i].text.length+1;}
 const cueAt=(index:number)=>{let found=0;for(let i=0;i<offsets.length&&offsets[i]<=index;i++)found=i;return found;};
 const timed=(from:number,to:number):Line=>{
  if(!cues.length)return {text:script.slice(from,to),at:null,seconds:null};
  const a=cues[cueAt(from)],b=cues[cueAt(to-1)];
  return {text:script.slice(from,to),at:a.start,seconds:Math.max(0,b.end-a.start)};
 };
 const out:Line[]=[];
 for(const [from,to] of sentences(script)){
  if(words(script.slice(from,to)).length<=UNPUNCTUATED_WORDS){out.push(timed(from,to));continue;}
  // Some actor output carries no punctuation at all, so one "sentence" is the whole script. The
  // cues are then the only honest boundaries: each is still the creator's words in order.
  if(cues.length){for(let i=cueAt(from);i<cues.length&&offsets[i]<to;i++){const a=Math.max(offsets[i],from),b=Math.min(offsets[i]+cues[i].text.length,to);if(b>a)out.push(timed(a,b));}continue;}
  const w=words(script.slice(from,to));for(let i=0;i<w.length;i+=FLAT_CHUNK_WORDS)out.push({text:w.slice(i,i+FLAT_CHUNK_WORDS).join(' '),at:null,seconds:null});
 }
 return out;
}

/**
 * Every post's prior posts, built once per list. A run asks for one candidate after another over the same list, and each
 * used to filter and sort the whole table again. The list is never changed while a run reads it; a different length means
 * a different list.
 */
const priorIndex=new WeakMap<Post[],{length:number;of:Map<Post,Post[]>}>();
/** Prior posts the baseline is built on: same account, measured, not an ad, published earlier, newest 12 (lib/metrics.ts). */
function prior(post:Post,posts:Post[]):Post[]{
 let index=priorIndex.get(posts);
 if(!index||index.length!==posts.length){const b=priorBaselines(posts,baselineInput);index={length:posts.length,of:new Map(posts.map((p,i)=>[p,b[i].priors.map(j=>posts[j])]))};priorIndex.set(posts,index);}
 const hit=index.of.get(post);if(hit)return hit;
 // A post handed in beside the list rather than from it is measured against the list on its own.
 const all=[...posts,post];return priorBaselines(all,baselineInput)[posts.length].priors.map(j=>all[j]);
}

export function baselineOf(post:Post,posts:Post[]):RemakeBaseline{
 const before=prior(post,posts),full=before.length>=floorConfig.competitor_baseline_posts;
 // compute() already holds the views median (or the platform floor for own posts); comments get the same window.
 const medianViews=post.baseline??null;
 // A missing comment count is unknown, not zero (AGENTS.md rule 7): the median is over the priors that have one.
 const medianComments=full?median(before.map(x=>x.comments)):null;
 return {
  views:post.views,comments:post.comments,saves:post.saves,
  medianViews,medianComments,priorPosts:post.own?0:before.length,
  viewsMultiple:post.views_vs_floor??ratio(post.views,medianViews),commentsMultiple:ratio(post.comments,medianComments),
  source:post.own?'Your post against the platform floor, from the collected payload.':full?`Median of ${post.creator}'s ${before.length} prior non-sponsored ${post.platform} posts, from collected payloads.`:`Only ${before.length} prior measured posts; a median needs ${floorConfig.competitor_baseline_posts}.`,
  observedAt:post.observed_at??null,sponsored:post.sponsored,sponsoredReason:post.sponsored_reason??null
 };
}

/** The opening-line rules. `weak` adds the length rule that only applies when nothing later tripped. */
function hookRisk(first:Line,weak:boolean):RemakeDropoff|null{
 if(MOST_PEOPLE.test(first.text))return {label:'hook_0_3s',line:first.text,at:first.at,why:'Opens with "most people", the one opener the house rule forbids.'};
 if(GREETING.test(first.text)&&words(first.text.replace(GREETING,'')).length<4)return {label:'hook_0_3s',line:first.text,at:first.at,why:'A greeting spends the first seconds before the subject is named.'};
 if(words(first.text).length>HOOK_WORDS*2)return {label:'hook_0_3s',line:first.text,at:first.at,why:`${words(first.text).length} words before the first full stop; the subject lands late.`};
 if(weak&&words(first.text).length>HOOK_WORDS)return {label:'hook_0_3s',line:first.text,at:first.at,why:`${words(first.text).length} words in the opening sentence; over ${HOOK_WORDS} is a hook risk on mute.`};
 return null;
}
/** The body rules for line i (never the first): a long empty sentence, a bare follow ask, an early comment gate. */
function bodyRisk(l:Line,i:number,gateAt:number,total:number):RemakeDropoff|null{
 if(l.seconds!==null&&l.seconds>SLUMP_SECONDS&&!PROOF.test(l.text))return {label:'mid_slump',line:l.text,at:l.at,why:`${Math.round(l.seconds)} seconds on one sentence with no number, name or checkable claim.`};
 if(SOFT_CTA.test(l.text)&&!COMMENT_GATE.test(l.text))return {label:'soft_cta',line:l.text,at:l.at,why:'Asks for a follow with nothing in return.'};
 if(i===gateAt&&i<Math.floor(total*0.6))return {label:'soft_cta',line:l.text,at:l.at,why:'The comment ask arrives before the payoff, so the rest of the script is the ad for it.'};
 return null;
}
/**
 * The first line a viewer most likely leaves on. One rule per label, checked in playback order,
 * earliest hit wins. No hit returns null: the rules did not find a weak line, which is not the
 * same as the script having none.
 */
export function dropoffOf(spoken:Line[]):RemakeDropoff|null{
 if(!spoken.length)return null;
 const first=spoken[0],strong=hookRisk(first,false);
 if(strong)return strong;
 const gateAt=spoken.findIndex(l=>COMMENT_GATE.test(l.text));
 for(let i=1;i<spoken.length;i++){const r=bodyRisk(spoken[i],i,gateAt,spoken.length);if(r)return r;}
 return hookRisk(first,true);
}

const HOLDS:[Hold,RegExp][]=[
 ['number',/\d/],
 ['free',/\b(free|open[- ]?source)\b/i],
 // A proper noun after the first word: a tool, a model, a company the viewer can look up.
 ['named',/(?:\bcalled\b|\s[A-Z][a-zA-Z0-9]+(?:\.[a-z]{2,4})?\b)/],
 ['gate',COMMENT_GATE],
 ['question',/\?\s*$/],
 ['turn',/^\s*(but|here'?s|so|now|the (catch|problem|trick|best part)|and the|which means|that means)\b/i],
 ['contrast',/\b(instead|without|never|stop|don'?t|versus|vs\.?)\b/i]
];
export const holdsOf=(text:string):Hold[]=>HOLDS.filter(([,re])=>re.test(text)).map(([h])=>h);

/**
 * Every line placed on the time axis with its beat, risk and holds. Timing comes from the actor
 * cues; a line's end is the next line's start so the strip has no invented gaps. When only flat
 * text exists the lines are equal slots and `timed` is false, which the chart draws differently.
 */
export function retentionMapOf(post:Pick<Post,'duration'|'platform'|'own'>,spoken:Line[],script:ScriptMap,dropoff:RemakeDropoff|null):RetentionMap{
 const timed=spoken.length>0&&spoken.every(l=>l.at!==null);
 const gateAt=spoken.findIndex(l=>COMMENT_GATE.test(l.text));
 const beatOf=(l:Line):keyof ScriptMap|null=>(['hook','proof','mechanism','cta'] as const).find(k=>script[k]===l)??null;
 const lastEnd=timed?Math.max(...spoken.map(l=>(l.at??0)+(l.seconds??0))):null;
 const duration=post.duration??lastEnd;
 const lines=spoken.map((l,i):MapLine=>{
  const risk=i===0?hookRisk(l,false)??hookRisk(l,true):bodyRisk(l,i,gateAt,spoken.length);
  const next=spoken[i+1];
  const end=!timed?null:next?.at!==null&&next?.at!==undefined&&next.at>(l.at??0)?next.at:(l.seconds?(l.at??0)+l.seconds:duration);
  return {i,text:l.text,at:l.at,end,beat:beatOf(l),risk:risk?.label??null,riskWhy:risk?.why??null,holds:holdsOf(l.text)};
 });
 const firstRisk=dropoff?lines.findIndex(l=>l.text===dropoff.line):-1;
 const note=`Estimated from the spoken script by rule, not from watch data. ${post.platform} does not publish ${post.own?'this curve through the API you have connected':"another creator's watch-time curve or audience"}.`;
 return {duration,timed,lines,firstRisk:firstRisk>=0?firstRisk:null,note};
}

/**
 * hook → proof → mechanism → CTA, each a sentence the creator said.
 *
 * hook is the first sentence. CTA is the last sentence that asks for something. proof is the
 * first sentence in between with a checkable claim. mechanism is the longest remaining sentence
 * between hook and CTA, which on this watchlist is where "here is how it works" lives; it is a
 * guess at position, never at wording.
 */
export function scriptMapOf(spoken:Line[]):ScriptMap{
 if(!spoken.length)return {hook:null,proof:null,mechanism:null,cta:null};
 const hook=spoken[0];
 let ctaIndex=-1;for(let i=spoken.length-1;i>0;i--)if(COMMENT_GATE.test(spoken[i].text)||SOFT_CTA.test(spoken[i].text)||/\b(link|dm me|send (you|it)|save this|share this)\b/i.test(spoken[i].text)){ctaIndex=i;break;}
 const cta=ctaIndex>0?spoken[ctaIndex]:null;
 const middle=spoken.slice(1,ctaIndex>0?ctaIndex:spoken.length);
 const proof=middle.find(l=>PROOF.test(l.text))??null;
 const rest=middle.filter(l=>l!==proof);
 const mechanism=rest.length?rest.reduce((a,b)=>b.text.length>a.text.length?b:a):null;
 return {hook,proof,mechanism,cta};
}

const nicheOf=(post:Post):{fit:number|null;source:'jev'|'words'}=>{
 const j=post.jev;
 if(isCurrent(j,LABEL_VERSION,inputHash(post))&&typeof j!.niche_fit==='number')return {fit:j!.niche_fit,source:'jev'};
 return {fit:null,source:'words'};
};

function bannedVertical(post:Post):string|null{
 const raw=post.raw&&typeof post.raw==='object'?post.raw as Record<string,unknown>:{};
 const text=[post.theme,...(post.theme_tags??[]),post.hook,post.transcript,raw.caption,raw.text,raw.description,raw.title].filter((x):x is string=>typeof x==='string').join(' ');
 return BANNED_VERTICALS.find(v=>v.pattern.test(text))?.name??null;
}

export const IDEA_ONLY_SKIP='Idea-only source: research material, not a remake to film.';

/**
 * The rules' verdict for one post, the only one: the Ideas run and the post drawer both read it, so a post cannot be a keep in
 * one and a skip in the other. An idea-only source is studied, never filmed (lib/research-only.ts), so it is a skip that says
 * why rather than dropped; the owner can still see the outlier, and the film list would refuse it anyway. The four-keeper
 * limit belongs to a run, not a post, and is applied by remakeRun (and handed to a single post through its `run`).
 */
export function verdictOf(post:Post,baseline:RemakeBaseline,spoken:Line[],script:ScriptMap):RemakeVerdict{
 if(isIdeaOnly(post.account_id))return {verdict:'skip',why:IDEA_ONLY_SKIP,twist:null};
 const banned=bannedVertical(post);
 if(banned)return {verdict:'skip',why:`${banned[0].toUpperCase()+banned.slice(1)} vertical. Refused outright, no analysis.`,twist:null};
 if(post.own)return {verdict:'skip',why:'Your own post. It is the floor the watchlist is measured against, not a remake.',twist:null};
 if(baseline.sponsored)return {verdict:'skip',why:`Paid partnership, not organic-remake evidence.${baseline.sponsoredReason?' '+baseline.sponsoredReason:''}`,twist:null};
 if(baseline.viewsMultiple===null)return {verdict:'skip',why:baseline.source,twist:null};
 if(baseline.viewsMultiple<floorConfig.outlier_multiple)return {verdict:'skip',why:`${baseline.viewsMultiple.toFixed(1)}x their usual. Outliers (${floorConfig.outlier_multiple}x) come first; a mid performer needs a stated reason.`,twist:null};
 if(!spoken.length)return {verdict:'pending',why:'Organic, but nothing spoken is on record. Open the post and buy the transcript to map the script; a caption is not a hook.',twist:null};
 const niche=nicheOf(post),fit=niche.source==='jev'?(niche.fit??0)>=NICHE_FIT_CUT:themeFit(post).fits;
 const twists:string[]=[];
 if(!fit)twists.push('Reframe for the niche: the same shape about AI tools, brand deals or UGC money.');
 if(script.hook&&MOST_PEOPLE.test(script.hook.text))twists.push('Replace the "most people" opener; name the enemy or the viewer instead.');
 if(script.cta&&SOFT_CTA.test(script.cta.text)&&!COMMENT_GATE.test(script.cta.text))twists.push('Give the CTA a deliverable: a keyword that sends something.');
 if(!script.proof)twists.push('Add one dated, checkable fact; the source asserts without proof.');
 const multiple=`${baseline.viewsMultiple.toFixed(1)}x views${baseline.commentsMultiple!==null?`, ${baseline.commentsMultiple.toFixed(1)}x comments`:''} against their usual`;
 if(twists.length)return {verdict:'twist',why:`${multiple}; ${fit?'in niche':'outside the niche'} with one change needed.`,twist:twists[0]};
 const has=['a spoken hook',script.proof?'proof':null,script.cta&&COMMENT_GATE.test(script.cta.text)?'a comment-gate CTA':script.cta?'a CTA':null].filter(Boolean);
 return {verdict:'keep',why:`${multiple}, in niche, with ${has.join(', ')} to copy the shape of.`,twist:null};
}

const firstWords=(s:string,n:number)=>{const w=words(s);return w.length<=n?s:w.slice(0,n).join(' ')+'…';};
/** Every spoken quote carries its source: a skeleton line is either the creator's words marked as such or a slot the owner fills. */
const quote=(l:Line|null,slot:string)=>l?`"${l.text}" (source, verbatim)`:slot;

export function skeletonOf(post:Post,script:ScriptMap,verdict:RemakeVerdict,baseline:RemakeBaseline):Skeleton|null{
 if(verdict.verdict!=='keep'&&verdict.verdict!=='twist')return null;
 const hook=script.hook,mostPeople=!!hook&&MOST_PEOPLE.test(hook.text);
 const gate=script.cta?script.cta.text.match(COMMENT_GATE):null;
 // Only a label about this post's current text: a stale one describes a caption or transcript that has since changed.
 const visual=isCurrent(post.jev,LABEL_VERSION,inputHash(post))?post.jev!.visual:null;
 const length=post.duration!==null&&Number.isFinite(post.duration)?`${Math.round(post.duration)} s`:'length unknown';
 const notes=['Foundations only. Facts pass the verification gate before filming: every number, name, price and date web-checked and dated, or marked needs check.','Hook harvested from this post: '+(hook?`"${firstWords(hook.text,HOOK_WORDS)}" at ${baseline.viewsMultiple?.toFixed(1)??'?'}x`:'none spoken.'),'Style rules (edit these for your own voice): avoid a generic opener, keep sentences short, stay under about 100 words.'];
 if(verdict.twist)notes.unshift('The one change: '+verdict.twist);
 return {
  textOnScreen:hook?`${firstWords(hook.text,HOOK_WORDS)} [rewrite to pass the mute test; name the subject in 12 words or fewer]`:'[12 words or fewer, names the subject, works on mute]',
  verbalHook:mostPeople?`[replace: the source opens with "most people"; name the enemy or the viewer] source: ${quote(hook,'')}`:quote(hook,'[0 to 3 s, closes or deepens the loop]'),
  proof:script.proof?`${quote(script.proof,'')} [re-verify with a dated primary source, or mark needs check]`:'[one verified, dated fact or a real result; the source has none spoken: needs check]',
  mechanism:quote(script.mechanism,'[how it works, one sentence per point, one analogy at most; nothing spoken in the source]'),
  cta:gate?`${quote(script.cta,'')} [new keyword, check it is not burned; the deliverable must exist]`:'comment [KEYWORD] and i\'ll send [the deliverable] [comment gate only if there is a deliverable]',
  pinned:'[what the keyword sends, one line]',
  format:`${visual==='screen'?'screen recording with voiceover':visual==='talking head'?'talking head':'talking head or screen-rec (source visual not labelled)'} · source ${length} · YOUR FORMAT`,
  notes
 };
}

const RISK_TEXT:Record<DropoffLabel,string>={hook_0_3s:'the first three seconds',mid_slump:'a slump in the middle',soft_cta:'a weak call to action at the end'};
const MECHANIC_TEXT:Record<Exclude<HookMechanic,'none'>,string>={enemy_kill:'an enemy kill',identity_mirror:'an identity mirror',tutorial_promise:'a tutorial promise',secret_list:'a secret list',news_drop:'a news drop',let_me_guess:'a "let me guess"',warning:'a warning'};
const sure=(c:number)=>`${Math.round(c*100)}% sure`;
/** The confident parts of a current remake label, or null when nothing in it clears MIN_CONFIDENCE. */
function confidentRemake(post:Post,labels:Map<string,RemakeLabel>|undefined){
 const l=labels?remakeLabelOf(post,labels):null;if(!l)return null;
 const risk=l.dropoff_confidence>=MIN_CONFIDENCE?l.dropoff_risk:null,hook=l.hook_confidence>=MIN_CONFIDENCE&&l.hook_mechanic!=='none'?l.hook_mechanic:null;
 return risk||hook?{l,risk,hook}:null;
}
/**
 * Jev names where a viewer leaves; the line quoted stays a spoken one the rules pick for that place: the first line whose
 * own rule trips that label, else the opening (hook), the CTA (soft_cta) or the longest middle line (mid_slump). With no
 * such line the rules' answer stands.
 */
function jevDropoff(risk:DropoffLabel,confidence:number,spoken:Line[],script:ScriptMap,rules:RemakeDropoff|null):{dropoff:RemakeDropoff;source:'jev'|'rules+jev'}|null{
 if(rules?.label===risk)return {dropoff:{...rules,why:`${rules.why} Jev also reads ${RISK_TEXT[risk]} as the weak point (${sure(confidence)}).`},source:'rules+jev'};
 const gateAt=spoken.findIndex(l=>COMMENT_GATE.test(l.text));
 const tripped=spoken.find((l,i)=>(i===0?hookRisk(l,false)??hookRisk(l,true):bodyRisk(l,i,gateAt,spoken.length))?.label===risk);
 const line=tripped??(risk==='hook_0_3s'?spoken[0]:risk==='soft_cta'?script.cta:script.mechanism)??null;
 if(!line)return null;
 return {dropoff:{label:risk,line:line.text,at:line.at,why:`Jev reads ${RISK_TEXT[risk]} as the weak point (${sure(confidence)}); this is the spoken line the rules place there.`},source:'jev'};
}

/**
 * `remakeLabels` are the stored remake labels (lib/jev-remake.ts readRemakeLabels). Only a current label with an answer at
 * or above MIN_CONFIDENCE changes anything; without one, or without the map, the result is the rules' alone.
 * `run` is the window's run when the caller has one: a post it held back for the four-keeper limit reads as that here too,
 * so the drawer says what the Ideas page says. The skeleton stays, because the post would still be filmed were there room.
 */
export function remakeResearch(post:Post,posts:Post[],remakeLabels?:Map<string,RemakeLabel>,run?:RemakeRun):RemakeResearch{
 const baseline=baselineOf(post,posts),spoken=lines(post),script=scriptMapOf(spoken),niche=nicheOf(post);
 let dropoff=dropoffOf(spoken),verdict=verdictOf(post,baseline,spoken,script),jev:RemakeJev|undefined;
 const remake=confidentRemake(post,remakeLabels);
 if(remake){
  const {l,risk,hook}=remake;
  const picked=risk&&risk!=='none'?jevDropoff(risk,l.dropoff_confidence,spoken,script,dropoff):null;
  if(picked)dropoff=picked.dropoff;
  // The mechanic explains a script worth copying, so it joins the reasoning of a keep or a twist and nothing else.
  const told=!!hook&&(verdict.verdict==='keep'||verdict.verdict==='twist');
  if(told)verdict={...verdict,why:`${verdict.why} Jev reads the hook as ${MECHANIC_TEXT[hook]} (${sure(l.hook_confidence)}).`};
  jev={dropoff:picked?.source??'rules',verdict:told?'rules+jev':'rules',dropoff_risk:risk,dropoff_confidence:l.dropoff_confidence,hook_mechanic:hook,hook_confidence:l.hook_confidence,labeled_at:l.labeled_at};
 }
 return {
  id:post.id,url:post.url,creator:post.creator,platform:post.platform,publishedAt:post.published_at,
  baseline,dropoff,script,map:retentionMapOf(post,spoken,script,dropoff),own:ownRetention(post,posts),verdict:held(verdict,run,post.id),skeleton:skeletonOf(post,script,verdict,baseline),
  evidence:{transcript:spoken.length>0,transcriptSource:post.transcript_source,lines:spoken.length,nicheFit:niche.fit,nicheSource:niche.source},
  ...(jev?{jev}:{})
 };
}

export const MAX_KEEPERS=4;
/** The same video on another platform, folded into the row that stands for it. */
export type RunCopy={id:string;platform:Post['platform'];url:string|null;multiple:number|null};
export type RunRow={id:string;url:string|null;creator:string;platform:Post['platform'];publishedAt:string;hook:string|null;views:number|null;multiple:number|null;commentsMultiple:number|null;verdict:Verdict;why:string;twist:string|null;queued:boolean;
 /** The other platforms this video went to. Present only when there are any; they are not candidates of their own and take no keeper slot. */
 copies?:RunCopy[]};
export type RemakeRun={days:number;candidates:number;keepers:RunRow[];pending:RunRow[];skipped:RunRow[];generatedAt:string};

/** The row of a run that stands for this post: its own, or the one for the video it is a copy of. */
const rowFor=(run:RemakeRun,id:string)=>[...run.keepers,...run.pending,...run.skipped].find(r=>r.id===id||r.copies?.some(c=>c.id===id));
/** A post's verdict as its run placed it: only "over the limit" changes what the post's own rules said. */
function held(verdict:RemakeVerdict,run:RemakeRun|undefined,id:string):RemakeVerdict{
 const row=run?rowFor(run,id):undefined;
 return row?.verdict==='over'?{verdict:'over',why:row.why,twist:row.twist}:verdict;
}

/** What a post is called for grouping: its opening line and caption are what say two posts are one video. */
const video=(post:Post)=>({id:post.id,platform:post.platform,publishedAt:post.published_at,hook:openingLine(post)??post.hook??'',caption:captionOf(post.raw),views:post.views,post});

/**
 * The run: every competitor post in the window at or above the outlier multiple, judged, ranked by multiple, one row per
 * video (a cut posted to Instagram and TikTok is one candidate, shown on its better copy, not two keeper slots). At most four
 * keepers; the rest of the keep/twist pile is "over the limit" and says so, because a fifth keeper is the start of a backlog,
 * not a plan. Pending rows are outliers with no script yet; they are listed, not counted, so the owner can see what a
 * transcript would unlock.
 */
export function remakeRun(posts:Post[],options:{now?:Date;days?:number;max?:number;queued?:Set<string>;remakeLabels?:Map<string,RemakeLabel>}={}):RemakeRun{
 const now=options.now??new Date(),days=options.days??30,max=options.max??MAX_KEEPERS,queued=options.queued??new Set<string>();
 const since=now.getTime()-days*86400000;
 const candidates=posts.filter(p=>!p.own&&!p.example&&p.views!==null&&(p.views_vs_floor??0)>=floorConfig.outlier_multiple&&Date.parse(p.published_at)>=since&&Date.parse(p.published_at)<=now.getTime()).sort((a,b)=>(b.views_vs_floor??0)-(a.views_vs_floor??0));
 const rank=new Map(candidates.map((p,i)=>[p.id,i]));
 const groupOf=new Map<string,Post[]>();
 for(const g of groupCrossPosts(candidates.map(video))){const members=g.posts.map(v=>v.post).sort((a,b)=>rank.get(a.id)!-rank.get(b.id)!);for(const m of members)groupOf.set(m.id,members);}
 const rows:RunRow[]=[];
 for(const p of candidates){
  const members=groupOf.get(p.id)!;if(members[0]!==p)continue;
  // The best copy by multiple stands for the video, unless it has nothing spoken and a copy does: then the copy that can be judged.
  const judged=members.map(m=>({post:m,r:remakeResearch(m,posts,options.remakeLabels)}));
  const lead=judged.find(j=>j.r.verdict.verdict!=='pending')??judged[0],{post:l,r}=lead;
  const copies=judged.filter(j=>j!==lead).map(j=>({id:j.post.id,platform:j.post.platform,url:j.post.url,multiple:j.r.baseline.viewsMultiple}));
  rows.push({id:l.id,url:l.url,creator:l.creator,platform:l.platform,publishedAt:l.published_at,hook:r.script.hook?.text??l.hook,views:l.views,multiple:r.baseline.viewsMultiple,commentsMultiple:r.baseline.commentsMultiple,verdict:r.verdict.verdict,why:r.verdict.why,twist:r.verdict.twist,queued:queued.has(l.id),...(copies.length?{copies}:{})});
 }
 rows.sort((a,b)=>(b.multiple??0)-(a.multiple??0));
 const keepers:RunRow[]=[],pending:RunRow[]=[],skipped:RunRow[]=[];
 for(const row of rows){
  if(row.verdict==='pending')pending.push(row);
  else if(row.verdict==='skip')skipped.push(row);
  else if(keepers.length<max)keepers.push(row);
  else skipped.push({...row,verdict:'over',why:`Would ${row.verdict==='twist'?'twist':'keep'}, over the limit of ${max} keepers. ${row.why}`});
 }
 return {days,candidates:rows.length-pending.length,keepers,pending,skipped,generatedAt:now.toISOString()};
}
