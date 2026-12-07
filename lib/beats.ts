/**
 * Beat breakdowns derived from a spoken transcript.
 *
 * A beat here is a span of the script, quoted verbatim. It is not a summary, not a narrative arc
 * and not marketing copy. The same rule that governs hooks governs this: a caption is not a
 * spoken hook, and a paraphrase is not what the creator said. Everything the dashboard shows as
 * a beat can be found word for word in the cues it came from.
 *
 * A post with no transcript gets no beats, which keeps it out of the remake queue. That is the
 * correct answer, not a gap to paper over: we do not know how a video was structured until we
 * have heard it.
 */
import type {TranscriptSegment} from './model';

export type BeatSpan = {start: number; end: number; text: string};

/** Longest beat text we store. `beats` entries are capped at 500 characters by the import schema. */
const MAX_BEAT_CHARS = 500;

/**
 * Three to six beats is what the detail sheet can show without becoming a second transcript.
 * Cue count stands in for duration here: both verified actors emit cues of near-uniform length,
 * so a longer script gets more beats without needing the timings.
 */
const targetBeats = (cues: number) => (cues <= 2 ? cues : Math.min(6, Math.max(3, Math.round(cues / 4))));

const clean = (text: string) => text.replace(/\s+/g, ' ').trim();

function cap(text: string): string {
 if (text.length <= MAX_BEAT_CHARS) return text;
 // Truncation is marked rather than silent, so a clipped beat cannot read as the whole beat.
 return `${text.slice(0, MAX_BEAT_CHARS - 1).replace(/\s+\S*$/, '')}…`;
}

/** Usable cues only, in playback order. A cue with no text carries no beat. */
function usable(segments: readonly TranscriptSegment[] | null | undefined): TranscriptSegment[] {
 if (!Array.isArray(segments)) return [];
 return segments
  .filter(s => s && typeof s.start === 'number' && typeof s.text === 'string' && clean(s.text).length > 0)
  .map(s => ({start: s.start, end: typeof s.end === 'number' ? s.end : s.start, text: clean(s.text)}))
  .sort((a, b) => a.start - b.start || a.end - b.end);
}

/**
 * Sentence ranges over a script.
 *
 * Beats cannot be cut on cue boundaries: both actors slice the audio on a timer, so cues open and
 * close mid-clause and a beat built from them starts in the middle of a sentence. Splitting the
 * joined script on its own punctuation keeps every word verbatim while giving beats that read as
 * whole thoughts. A terminator only counts when whitespace or the end of the script follows it,
 * so "gpt 5.6-cyber" stays one sentence.
 */
export function sentences(script: string): [number, number][] {
 const terminator = /[.!?…]+["'”’)\]]*(?=\s|$)/g;
 const ranges: [number, number][] = [];
 let start = 0;
 for (let match = terminator.exec(script); match; match = terminator.exec(script)) {
  const end = match.index + match[0].length;
  if (end > start) ranges.push([start, end]);
  start = end;
  while (start < script.length && /\s/.test(script[start])) start++;
  terminator.lastIndex = start;
 }
 if (start < script.length) ranges.push([start, script.length]);
 return ranges;
}

/** Beats with their timings, for the detail sheet. Empty when there is no transcript. */
export function beatSpans(segments: readonly TranscriptSegment[] | null | undefined): BeatSpan[] {
 const cues = usable(segments);
 if (!cues.length) return [];
 const script = cues.map(c => c.text).join(' ');
 // Where each cue begins in the joined script, so a sentence can be traced back to its timing.
 const offsets: number[] = [];
 for (let i = 0, at = 0; i < cues.length; i++) {offsets.push(at); at += cues[i].text.length + 1;}
 // A beat is timed to the cue that holds its first and last character. A sentence boundary can
 // sit inside a cue, so two beats can report the same cue's span rather than a made-up split.
 const cueAt = (index: number) => {
  let found = 0;
  for (let i = 0; i < offsets.length && offsets[i] <= index; i++) found = i;
  return found;
 };
 const parts = sentences(script);
 if (!parts.length) return [];
 const k = Math.min(targetBeats(cues.length), parts.length);
 const spans: BeatSpan[] = [];
 for (let i = 0; i < k; i++) {
  const from = parts[Math.round((i * parts.length) / k)][0];
  const to = parts[Math.round(((i + 1) * parts.length) / k) - 1][1];
  spans.push({start: cues[cueAt(from)].start, end: cues[cueAt(to - 1)].end, text: cap(clean(script.slice(from, to)))});
 }
 return spans;
}

/** The stored `beats` shape: ordered verbatim spans of the script. */
export const beatsFromSegments = (segments: readonly TranscriptSegment[] | null | undefined): string[] =>
 beatSpans(segments).map(b => b.text);
