/**
 * Reading what the transcript actors return: WEBVTT cues, the per-row error, the script and its verbatim opening, and the
 * keys a returned row is matched to its post by. Pure, so it is tested without a network, and split out of
 * lib/transcripts.ts, which re-exports every name here.
 */
import type {TranscriptSegment,TranscriptSource} from './model';

export type TranscribablePlatform='Instagram'|'TikTok';
export type Candidate={id:string;url:string;platform:TranscribablePlatform};
export type TranscriptRow={segments:TranscriptSegment[];text:string;source:TranscriptSource};
/** A post worth transcribing that a run deliberately refuses, and why. */
export type TranscriptSkip={id:string;platform:string;reason:string};

/** Long enough for any real opening line; the hook column stops at 1500. */
const HOOK_MAX=500;

/** Seconds from a WEBVTT timestamp (HH:MM:SS.mmm or MM:SS.mmm). Null when it is not one. */
export function vttSeconds(stamp:string):number|null{
 const m=stamp.trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/);
 if(!m)return null;
 return (m[1]?Number(m[1])*3600:0)+Number(m[2])*60+Number(m[3])+(m[4]?Number(m[4].padEnd(3,'0'))/1000:0);
}

/**
 * WEBVTT cues to segments. The header, NOTE blocks and cue ids carry no timing, so blocks
 * without an arrow are dropped rather than guessed at.
 */
export function parseWebVtt(vtt:string):TranscriptSegment[]{
 const out:TranscriptSegment[]=[];
 if(typeof vtt!=='string'||!vtt.trim())return out;
 for(const block of vtt.replace(/\r\n?/g,'\n').split(/\n{2,}/)){
  const lines=block.split('\n').map(l=>l.trim()).filter(Boolean);
  const at=lines.findIndex(l=>l.includes('-->'));
  if(at<0)continue;
  const [from,rest]=lines[at].split('-->');
  const start=vttSeconds(from);
  // Cue settings (align, line, position) trail the end stamp on the same line.
  const end=vttSeconds((rest||'').trim().split(/\s+/)[0]||'');
  const text=lines.slice(at+1).join(' ').trim();
  if(start===null||!text)continue;
  out.push({start,end:end===null||end<start?start:end,text});
 }
 return out;
}

/** Verbatim cue text joined into one readable script. */
export const transcriptText=(segments:TranscriptSegment[])=>segments.map(s=>s.text.trim()).filter(Boolean).join(' ');

/**
 * The verbatim opening line. This is the spoken hook, so it outranks the caption heuristic:
 * a caption is what the creator wrote about the video, the first cue is what they actually said.
 */
export function hookFromSegments(segments:TranscriptSegment[]):string|null{
 const first=segments.find(s=>s.text.trim());
 return first?first.text.trim().slice(0,HOOK_MAX):null;
}

/** `mm:ss` for the detail sheet, so a script reads as a timeline rather than a wall of text. */
export const timecode=(seconds:number)=>{const s=Math.max(0,Math.floor(seconds));return `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`;};

const asRecord=(row:unknown)=>row&&typeof row==='object'?row as Record<string,unknown>:null;

/** The actor's own error text for a row it could not transcribe. */
export function rowError(row:unknown):string|null{
 const r=asRecord(row);if(!r)return null;
 for(const key of ['errMsg','error','message'] as const){const v=r[key];if(typeof v==='string'&&v.trim())return v.trim().slice(0,300);}
 return null;
}

/** Read one actor result row into segments plus a plain script, or null when it holds no speech. */
export function readTranscript(platform:TranscribablePlatform,row:unknown):TranscriptRow|null{
 const r=asRecord(row);
 if(!r)return null;
 if(platform==='TikTok'){
  const segments=parseWebVtt(typeof r.transcript==='string'?r.transcript:'');
  return segments.length?{segments,text:transcriptText(segments),source:'apify-tiktok'}:null;
 }
 const raw=Array.isArray(r.segments)?r.segments:[];
 const segments=raw.map(s=>{
  const seg=asRecord(s);
  const start=Number(seg?.start);const end=Number(seg?.end);
  return {start:Number.isFinite(start)?start:0,end:Number.isFinite(end)?end:0,text:String(seg?.text??'').trim()};
 }).filter(s=>s.text);
 const text=typeof r.text==='string'&&r.text.trim()?r.text.trim():transcriptText(segments);
 if(!text)return null;
 // The actor occasionally returns the full script with no segment list. The script is kept and
 // is still useful; the segment list stays empty because there is no timing to report. Standing
 // in a zero-length cue would hand hookFromSegments the whole script as a verbatim opening line,
 // which is exactly the invented data the hook rules exist to prevent.
 return {segments,text,source:'apify-instagram'};
}

/**
 * Match key for a source URL: host without `www.`, path without a trailing slash, no query.
 * The host is lowercased, the path is not — Instagram shortcodes are case sensitive, and two
 * different reels must never collapse onto the same key and swap transcripts.
 */
export function urlKey(url:string):string|null{
 try{const u=new URL(url);return u.hostname.toLowerCase().replace(/^www\./,'')+u.pathname.replace(/\/+$/,'');}catch{return null;}
}

/** Instagram shortcode or TikTok video id, so a row echoing a rewritten URL still matches. */
export function postKey(url:string):string|null{
 const ig=url.match(/instagram\.com\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i);
 if(ig)return 'ig:'+ig[1];
 const tt=url.match(/tiktok\.com\/@[^/]+\/(?:video|photo)\/(\d+)/i);
 return tt?'tt:'+tt[1]:null;
}

/** Every key a candidate URL can be recognised by, deduplicated. */
export const keysOfUrl=(url:string)=>[...new Set([urlKey(url),postKey(url)].filter((k):k is string=>!!k))];

/** Every key an actor result row offers. The actors echo the URL, plus `code` (IG) or `id` (TT). */
export function keysOfRow(platform:TranscribablePlatform,row:unknown):string[]{
 const r=asRecord(row);if(!r)return [];
 const keys:string[]=[];
 if(typeof r.url==='string')keys.push(...keysOfUrl(r.url));
 const code=r.code??r.shortCode;
 if(platform==='Instagram'&&typeof code==='string'&&code)keys.push('ig:'+code);
 if(platform==='TikTok'&&(typeof r.id==='string'||typeof r.id==='number')&&/^\d+$/.test(String(r.id)))keys.push('tt:'+r.id);
 return [...new Set(keys)];
}
