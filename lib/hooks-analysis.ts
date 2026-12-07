/**
 * What was said in the opening seconds of every collected script, and which
 * sentence shape it has. Written for the Hooks page, which has since been removed
 * ("What wins" replaced it); the opening line, the shapes and the CSV
 * escaper live on in the underperformers page, the competitor ranking and the
 * workspace drawer.
 *
 * The page existed because transcripts were collected and nothing read them.
 * The owner was pasting them to a VA by hand. So the job here is to surface the
 * spoken openings and group them, and to be extremely careful about the
 * difference between what was measured and what was inferred, because a hook is
 * exactly the kind of thing a dashboard is tempted to explain.
 *
 * Four rules constrain everything below. They are the product invariants in
 * ARCHITECTURE.md section 5, applied to this page.
 *
 *  - A post with no transcript has no opening line, so it is absent from this
 *    page entirely. It is never rendered as an empty hook, because an empty hook
 *    reads as a post that opened with silence.
 *  - A caption is not a spoken hook. Caption-derived text is carried as a guess,
 *    marked, and kept out of every pattern median. Only `hook_source==='transcript'`
 *    counts as something that was actually said.
 *  - A sponsored post is excluded from every pattern statistic. Bought reach
 *    makes the view count unreadable, so its multiple is not evidence about the
 *    opening line.
 *  - A median needs a floor of posts under it. Below MIN_PATTERN_POSTS a pattern
 *    is listed with the reason and left unranked, never placed at the bottom.
 *
 * The patterns themselves are derived mechanically from the words, by the
 * regular expressions in PATTERNS. They are a description of the sentence shape
 * and nothing more. This file cannot and does not say why anything travelled.
 */
import type {Post} from './model.ts';

/** Fewer posts than this behind a median makes it a coin toss, not a rate. */
export const MIN_PATTERN_POSTS=5;

/* -----------------------------------------------------------------------------
   The opening line
   -------------------------------------------------------------------------- */

/**
 * The verbatim first spoken cue of a post, or null when nothing was said on the
 * record.
 *
 * The first timestamped cue is preferred because it is literally the opening of
 * the script as the transcriber segmented it. A transcript with no segments
 * falls back to the first sentence of the flat text. The stored `hook` field is
 * deliberately never consulted here: it may have come from a caption, and this
 * function's entire contract is that its result was spoken aloud.
 */
export function openingLine(post:Post):string|null{
 const cue=post.transcript_segments?.find(s=>typeof s?.text==='string'&&s.text.trim().length>0);
 if(cue)return cue.text.trim();
 const flat=post.transcript?.trim();
 if(!flat)return null;
 // First sentence, capped, so a transcript stored as one unbroken paragraph does
 // not render the whole script into a table cell.
 const stop=flat.search(/[.!?](\s|$)/);
 const first=stop>=0?flat.slice(0,stop+1):flat;
 return (first.length>240?first.slice(0,240).trimEnd()+'…':first).trim();
}

/* -----------------------------------------------------------------------------
   Deriving the pattern
   -------------------------------------------------------------------------- */

export type PatternKey='question'|'number'|'warning'|'result'|'direct'|'command'|'statement';

export type Pattern={
 key:PatternKey;
 /** What the reader sees. Names a sentence shape, never an effect. */
 label:string;
 /** The rule, stated so a reader can check the machine's work against the text. */
 rule:string;
 test:(opening:string)=>boolean;
};

/** Lowercased words of the opening, punctuation stripped from the edges. */
const words=(opening:string)=>opening.toLowerCase().replace(/[‘’']/g,"'").split(/[^a-z0-9$'.,]+/).filter(Boolean);

const startsWith=(list:string[])=>(w:string[])=>w.length>0&&list.includes(w[0].replace(/[.,]+$/,''));
const withinFirst=(n:number,list:string[])=>(w:string[])=>w.slice(0,n).some(x=>list.includes(x.replace(/[.,]+$/,'')));

const QUESTION_OPENERS=['what',"what's",'whats','why','how',"how's",'when','where','who',"who's",'whose','which','is','are','was','were','do','does','did','can','could','should','would','will','have','has','am',"aren't","isn't","don't","didn't","can't"];
// "one" is deliberately absent. In English it is more often an article than a
// count ("there is one file"), and counting it turned plain statements into list
// openers when this was checked against the collected scripts.
const NUMBER_WORDS=['two','three','four','five','six','seven','eight','nine','ten','eleven','twelve','fifteen','twenty','thirty','forty','fifty','hundred','thousand','million'];
const WARNING_WORDS=['stop','stopped',"don't",'dont','never','avoid','warning','careful','beware','mistake','mistakes','wrong','worst','nobody','quit','delete','scam','fake'];
const RESULT_VERBS=['built','made','created','launched','grew','hit','got','generated','earned','replaced','automated','scaled','shipped','tried','turned','used','spent'];
// Irregular past tenses. Regular ones are caught by the -ed test in `isPastTense`,
// so this list only has to carry the verbs English refuses to inflect regularly.
const IRREGULAR_PAST=['killed','made','broke','got','gave','took','put','sent','went','came','hit','built','cut','let','set','said','told','won','lost','found','left','brought','bought','taught','caught','began','became','ran','wrote','read','beat','shut','quit','sold','paid','met','held','kept','felt','knew','grew','threw','drew','blew','shot','spent'];
const isPastTense=(w:string)=>/ed$/.test(w)||IRREGULAR_PAST.includes(w);
const DIRECT_OPENERS=['you',"you're",'youre','your','yours','yourself'];
const COMMAND_VERBS=['watch','look','listen','check','try','imagine','meet','take','use','open','go','start','forget','remember','say','tell','give','grab','steal','copy','save','read','add','build','make','pay','write','think'];

/**
 * A whole number, with thousands separators and a trailing k, m or % allowed.
 *
 * A decimal is deliberately rejected. Decimals in these scripts are almost
 * always version numbers, and "fable 5.1 is cheaper" is not a post that opens on
 * a count.
 */
const isNumeric=(token:string)=>/^\$?\d[\d,]*[km%]?$/.test(token);

/**
 * The seven shapes, tested in this order. First match wins, so the order is part
 * of the definition: a warning that is phrased as a question is counted as a
 * question, and a command that opens with "stop" is counted as a warning, because
 * the negation is the more distinctive half of the sentence.
 *
 * Every rule reads only the opening words. None of them looks at views, at the
 * creator, or at anything the post did, so a pattern label can never be a
 * conclusion smuggled back in from the outcome.
 */
export const PATTERNS:Pattern[]=[
 {key:'question',label:'Asks a question',
  rule:'The cue contains a question mark, or its first word is a question word or an auxiliary verb.',
  test:o=>o.includes('?')||startsWith(QUESTION_OPENERS)(words(o))},
 {key:'number',label:'Opens on a number',
  rule:'A digit, or a number word from two upward, appears in the first five words. "One" is not counted, because it is usually an article rather than a count.',
  test:o=>{const w=words(o).slice(0,5);return w.some(x=>isNumeric(x))||w.some(x=>NUMBER_WORDS.includes(x.replace(/[.,]+$/,'')));}},
 {key:'warning',label:'Negation or warning',
  rule:'A negation or warning word appears in the first six words: stop, never, avoid, mistake, wrong, nobody and the like.',
  test:o=>withinFirst(6,WARNING_WORDS)(words(o))},
 {key:'result',label:'Claims a result',
  rule:'The opening names an outcome: a first-person achievement verb, "just" followed by a past-tense verb, or a money amount in the first eight words.',
  test:o=>{const w=words(o).slice(0,8);
   if(w.some(x=>/^\$\d/.test(x)))return true;
   for(let i=0;i<w.length-1;i++){
    const a=w[i].replace(/[.,]+$/,''),b=w[i+1].replace(/[.,]+$/,'');
    if((a==='i'||a==='we')&&RESULT_VERBS.includes(b))return true;
    if(a==='just'&&isPastTense(b))return true;
   }
   return false;}},
 {key:'direct',label:'Speaks to you',
  rule:'The first word is "you", "your" or a form of it, or the cue opens with "if you".',
  test:o=>{const w=words(o);return startsWith(DIRECT_OPENERS)(w)||(w[0]==='if'&&DIRECT_OPENERS.includes((w[1]??'').replace(/[.,]+$/,'')));}},
 {key:'command',label:'Gives an instruction',
  rule:'The first word is a bare imperative verb such as watch, check, try or look.',
  test:o=>startsWith(COMMAND_VERBS)(words(o))},
 {key:'statement',label:'Plain statement',
  rule:'Everything the six rules above did not match. This is the residue, not a shape in its own right.',
  test:()=>true},
];

const BY_KEY=new Map(PATTERNS.map(p=>[p.key,p]));
export const patternLabel=(key:PatternKey)=>BY_KEY.get(key)?.label??key;

/** The first pattern whose rule the opening satisfies. Total, because `statement` matches everything. */
export function derivePattern(opening:string):PatternKey{
 const text=opening.trim();
 if(!text)return 'statement';
 return (PATTERNS.find(p=>p.test(text))??PATTERNS[PATTERNS.length-1]).key;
}

/* -----------------------------------------------------------------------------
   Export
   -------------------------------------------------------------------------- */

/**
 * Quote a value for a spreadsheet.
 *
 * A leading =, +, @, -, tab or carriage return makes Excel and Sheets treat the
 * cell as a formula, which is how a pasted export becomes a code execution
 * surface. The leading apostrophe is the standard defusal and is preserved in
 * the sheet as text. A null is written as the word Missing, never as an empty
 * cell that a reader would total as zero.
 */
export function csvCell(value:unknown):string{
 let s=Array.isArray(value)?value.join(' → '):value===null||value===undefined?'Missing':String(value);
 if(/^[=+@\-\t\r]/.test(s))s="'"+s;
 return '"'+s.replaceAll('"','""')+'"';
}
