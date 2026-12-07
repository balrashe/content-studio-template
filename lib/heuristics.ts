// Server-side heuristics applied at import time to posts that have not been human reviewed.
// Every rule here is a guess derived from the caption or the raw source record. A human edit
// (human_reviewed=1) always wins and is never overwritten by a later import.
import {withReason,withoutReason,type Post} from './model.ts';
import {NO_THEME_REASON,themeFromPost} from './themes.ts';
import {beatsFromSegments} from './beats.ts';
import {sponsorSignal} from './sponsored.ts';
export type CtaType='keyword_comment'|'any_comment'|'link_in_bio'|'none';
export type HookSource='caption'|'manual'|null;

/**
 * Text a source puts where a caption would be when there is none. OneUp sends "No description" for a YouTube Short
 * without one, and the title holds the real words; read as a caption it became the opening line on every list.
 */
export const isPlaceholderCaption=(v:unknown)=>typeof v!=='string'||!v.trim()||/^\s*no description\.?\s*$/i.test(v);

/** Pull the caption-like text out of a raw source record. Instagram uses `caption`, TikTok `text`, YouTube `description`, then the title. */
export function captionOf(raw:unknown):string|null{
 if(!raw||typeof raw!=='object')return null;
 const r=raw as Record<string,unknown>;
 for(const key of ['caption','text','description','title'] as const){const v=r[key];if(!isPlaceholderCaption(v))return v as string;}
 return null;
}

/** The stored hook as a list shows it: a hook taken from a placeholder caption (stored before the rule above) is read again from the real caption. */
export const storedHook=(p:Pick<Post,'hook'|'hook_source'|'raw'>):string|null=>p.hook_source==='caption'&&isPlaceholderCaption(p.hook)?hookFromCaption(captionOf(p.raw)):p.hook;

const stripTags=(line:string)=>line.replace(/#[\p{L}\p{N}_]+/gu,' ').replace(/@[A-Za-z0-9._]+/g,' ').replace(/\s+/g,' ').trim();

/** First non-empty caption line, hashtags and @mentions removed, trimmed, capped at 200 characters. */
export function hookFromCaption(caption:string|null):string|null{
 if(!caption)return null;
 for(const line of caption.split(/\r?\n/)){const cleaned=stripTags(line);if(cleaned)return cleaned.slice(0,200);}
 return null;
}

/** Comment-keyword CTA first, then any comment ask, then a link-in-bio ask, otherwise none. */
export function ctaFromCaption(caption:string|null):{cta_type:CtaType;cta_keyword:string|null}{
 if(!caption)return {cta_type:'none',cta_keyword:null};
 const keyword=caption.match(/comment\s+["'‘’“”]?([A-Za-z0-9_-]+)/i);
 if(keyword)return {cta_type:'keyword_comment',cta_keyword:keyword[1]};
 if(/comment/i.test(caption))return {cta_type:'any_comment',cta_keyword:null};
 if(/link\s+in\s+bio/i.test(caption))return {cta_type:'link_in_bio',cta_keyword:null};
 return {cta_type:'none',cta_keyword:null};
}

/** Up to five lowercase hashtags from the caption, in caption order, deduplicated. */
export function themeTagsFromCaption(caption:string|null):string[]{
 if(!caption)return [];
 const tags=caption.match(/#[\p{L}\p{N}_]+/gu)||[];
 return [...new Set(tags.map(t=>t.slice(1).toLowerCase()))].slice(0,5);
}

/** Two or more caption lines opening with a digit read as a numbered list. */
export const hasNumberedList=(caption:string|null)=>!!caption&&caption.split(/\r?\n/).filter(l=>/^\s*\d/.test(l)).length>=2;

/**
 * Format guess. `carousel` and `other` were added to the existing enum so the heuristic has
 * somewhere to land; `missing` is kept for records with no caption at all, because this app
 * reports missing data as missing rather than guessing.
 */
export function formatFromRaw(raw:unknown,caption:string|null,cta:CtaType):string{
 if(raw&&typeof raw==='object'&&(raw as Record<string,unknown>).isCarousel===true)return 'carousel';
 if(hasNumberedList(caption))return 'list';
 if(cta==='keyword_comment'||cta==='any_comment')return 'comment-gate';
 return caption?'other':'missing';
}

export type Heuristics={hook:string|null;hook_source:HookSource;cta_type:CtaType;cta_keyword:string|null;format_class:string;theme_tags:string[]};

/** Everything the import route derives from one raw record. */
export function heuristics(raw:unknown):Heuristics{
 const caption=captionOf(raw);
 const {cta_type,cta_keyword}=ctaFromCaption(caption);
 const hook=hookFromCaption(caption);
 return {hook,hook_source:hook?'caption':null,cta_type,cta_keyword,format_class:formatFromRaw(raw,caption,cta_type),theme_tags:themeTagsFromCaption(caption)};
}

/**
 * Theme, beats and the paid-partnership flag re-derived for one stored post, by the same rules ingest() applies per row.
 * A pure function so the theme and beat rules are tested without a database. A reviewed post keeps its human-chosen
 * theme, and an existing beat list is never replaced by one quoted from the transcript.
 */
export function deriveStored(post:Post):Post{
 const sponsor=sponsorSignal(post.raw);
 const theme=post.human_reviewed===true?post.theme??null:themeFromPost(post.raw,{tags:post.theme_tags,transcript:post.transcript}).label;
 const authored=(post.beats??[]).length&&post.beats_source!=='transcript'?post.beats:[];
 const derived=beatsFromSegments(post.transcript_segments??[]);
 const missing=theme?withoutReason(post.missing_reason??null,NO_THEME_REASON):withReason(post.missing_reason??null,NO_THEME_REASON);
 return {...post,theme,missing_reason:missing,beats:authored.length?authored:derived,beats_source:authored.length?'manual':derived.length?'transcript':null,sponsored:sponsor.sponsored,sponsored_reason:sponsor.reason};
}
