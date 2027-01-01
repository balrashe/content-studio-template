/**
 * What the Decode page reads of a cover label, as pure functions with no imports, so the browser bundle never pulls in the Jev client
 * (lib/jev-cover.ts, which asks the questions and writes the rows). The chip and the filter are the whole of the cover's surface:
 * a video with no label has no chip and passes only the "All" filter, because unknown is not a format.
 */

export const COVER_FORMATS=['talking_head','screen_recording','text_only','faceless_broll','product_demo','other'] as const;
export type CoverFormat=typeof COVER_FORMATS[number];

/** What `/api/decode` sends for one video with a stored cover label. `format` is null when Jev's pick had less than MIN_FORMAT_P. */
export type CoverView={format:CoverFormat|null;format_p:number|null;has_face:number|null;has_hook_text:number|null;
 /** Position 0 to 3 on the clarity levels; null when unknown. */
 clarity:number|null;
 /** The main face as fractions of the picture, only when has_face was high enough to trust it. */
 face_box:{left:number;top:number;right:number;bottom:number}|null};

/** A pick below this probability is shown as no format: the chip would be a guess. The same 0.5 the yes/no answers use as "more likely than not". */
export const MIN_FORMAT_P=0.5;
/** has_face at or above this means a face is there, and only then is the face box kept. */
export const FACE_CUT=0.5;

export const FORMAT_CHIP:Record<CoverFormat,string>={talking_head:'Talking head',screen_recording:'Screen',text_only:'Text',faceless_broll:'Faceless',product_demo:'Demo',other:'Other'};

export type CoverFilter='all'|'talking_head'|'screen'|'faceless';
export const COVER_FILTERS:{key:CoverFilter;label:string}[]=[{key:'all',label:'All'},{key:'talking_head',label:'Talking head'},{key:'screen',label:'Screen'},{key:'faceless',label:'Faceless'}];
/** Faceless: nobody on screen and not a screen recording, which is what a voiceover over footage or text looks like. */
const FILTER_FORMATS:Record<Exclude<CoverFilter,'all'>,readonly CoverFormat[]>={talking_head:['talking_head'],screen:['screen_recording'],faceless:['faceless_broll','text_only']};

/** The chip text, or null when there is no label or no confident format. */
export const chipOf=(c:CoverView|null|undefined):string|null=>c?.format?FORMAT_CHIP[c.format]:null;
/** "All" hides nothing. Any other filter keeps only a video whose confident format belongs to it; a video with no label is not one. */
export const coverMatches=(filter:CoverFilter,c:CoverView|null|undefined):boolean=>filter==='all'||(!!c?.format&&FILTER_FORMATS[filter].includes(c.format));
