/**
 * The config-file readers New formats, its Instagram half and Decode's outside feed share. A missing value and a
 * `null` both mean "use the default": before this change one copy turned `null` into 0 and then clamped it up to the
 * minimum, so a null setting silently meant the smallest allowed value. Each file keeps its own ceilings.
 */
export const rec=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
const given=(v:unknown)=>v!==undefined&&v!==null&&!(typeof v==='string'&&!v.trim());
/** A number clamped to [min,max]; the fallback when the value is missing, null, blank or not a number. */
export const numIn=(v:unknown,fallback:number,min:number,max:number)=>{const n=Number(v);return given(v)&&Number.isFinite(n)?Math.min(max,Math.max(min,n)):fallback;};
/** The same, rounded down to a whole number. */
export const intIn=(v:unknown,fallback:number,min:number,max:number)=>{const n=Number(v);return given(v)&&Number.isFinite(n)?Math.min(max,Math.max(min,Math.floor(n))):fallback;};
