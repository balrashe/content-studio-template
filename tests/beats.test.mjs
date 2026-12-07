import test from 'node:test';
import assert from 'node:assert/strict';
import {beatSpans, beatsFromSegments} from '../lib/beats.ts';
import {deriveStored as derive} from '../lib/heuristics.ts';

/** Verbatim cues from the Instagram transcript actor, the shape lib/transcripts.ts stores. */
const instagram = [
 {start: 0, end: 4.34, text: "This is synthetic cue number 1 of the example transcript, written only so the tests have enough words to split into beats."},
 {start: 4.34, end: 8.08, text: "This is synthetic cue number 2 of the example transcript, written only so the tests have enough words to split into beats."},
 {start: 8.08, end: 11.18, text: "This is synthetic cue number 3 of the example transcript, written only so the tests have enough words to split into beats."},
 {start: 11.18, end: 15.08, text: "This is synthetic cue number 4 of the example transcript, written only so the tests have enough words to split into beats."},
 {start: 15.08, end: 19.06, text: "This is synthetic cue number 5 of the example transcript, written only so the tests have enough words to split into beats."},
 {start: 19.06, end: 23.18, text: "This is synthetic cue number 6 of the example transcript, written only so the tests have enough words to split into beats."},
 {start: 23.18, end: 28.02, text: "This is synthetic cue number 7 of the example transcript, written only so the tests have enough words to split into beats."},
 {start: 28.02, end: 32.82, text: "This is synthetic cue number 8 of the example transcript, written only so the tests have enough words to split into beats."},
 {start: 32.82, end: 37.02, text: "This is synthetic cue number 9 of the example transcript, written only so the tests have enough words to split into beats."},
 {start: 37.02, end: 41.7, text: "This is synthetic cue number 10 of the example transcript, written only so the tests have enough words to split into beats."}
];

const cues = n => Array.from({length: n}, (_, i) => ({start: i, end: i + 1, text: `cue ${i}.`}));

const post = (over = {}) => ({
 id: 'test', theme: null, theme_tags: [], transcript: null, transcript_segments: [], beats: [],
 beats_source: null, human_reviewed: false, missing_reason: null, raw: {}, ...over
});

test('A post with no transcript gets no beats, which is what keeps it out of the remake queue', () => {
 for (const empty of [[], null, undefined, 'not an array', [{start: 0, end: 1, text: '   '}]]) {
  assert.deepEqual(beatsFromSegments(empty), []);
 }
 const out = derive(post());
 assert.deepEqual(out.beats, []);
 assert.equal(out.beats_source, null);
});

test('Beats are quoted verbatim: every word comes from the cues, in order, exactly once', () => {
 const spans = beatSpans(instagram);
 const spoken = instagram.map(c => c.text).join(' ');
 assert.equal(spans.map(b => b.text).join(' '), spoken);
 for (const beat of spans) assert.ok(spoken.includes(beat.text), beat.text);
});

test('A real transcript yields a small ordered set of beats with real timings', () => {
 const spans = beatSpans(instagram);
 assert.ok(spans.length >= 3 && spans.length <= 6, `got ${spans.length} beats`);
 assert.equal(spans[0].start, 0);
 assert.equal(spans[spans.length - 1].end, 41.7);
 // Timings are cue-granular, so two beats that split one cue share it. Starts still only move
 // forward, and no beat ends before it starts.
 for (let i = 0; i < spans.length; i++) {
  assert.ok(spans[i].end >= spans[i].start);
  if (i) assert.ok(spans[i].start >= spans[i - 1].start);
 }
});

test('Beat count stays in range across transcript lengths, and never exceeds the cue count', () => {
 for (const n of [1, 2, 3, 5, 10, 21, 40, 120]) {
  const beats = beatsFromSegments(cues(n));
  assert.ok(beats.length <= n, `${n} cues gave ${beats.length} beats`);
  if (n >= 3) assert.ok(beats.length >= 3 && beats.length <= 6, `${n} cues gave ${beats.length} beats`);
  else assert.equal(beats.length, n);
 }
});

test('Beats break at sentence ends where one is in reach', () => {
 // Every cue in this fixture opens and closes mid-clause, so a cue-boundary split would leave
 // beats hanging on "you wanted to". Sentence boundaries are what beats are cut on.
 const spans = beatSpans(instagram);
 const ends = spans.slice(0, -1).map(b => /[.!?]$/.test(b.text));
 assert.deepEqual(ends, ends.map(() => true));
});

test('Derivation is deterministic and unaffected by the order the cues arrive in', () => {
 const first = beatsFromSegments(instagram);
 const shuffled = [instagram[4], instagram[0], ...instagram.slice(5), instagram[1], instagram[2], instagram[3]];
 assert.deepEqual(beatsFromSegments(shuffled), first);
 for (let i = 0; i < 20; i++) assert.deepEqual(beatsFromSegments(instagram), first);
});

test('A very long beat is capped and marked, never silently clipped', () => {
 const long = Array.from({length: 6}, (_, i) => ({start: i, end: i + 1, text: 'word '.repeat(60).trim()}));
 for (const beat of beatsFromSegments(long)) {
  assert.ok(beat.length <= 500, `beat is ${beat.length} characters`);
  if (beat.length === 500 || beat.endsWith('…')) assert.ok(beat.endsWith('…'));
 }
});

test('Derived beats are marked as derived and never claim a human review', () => {
 const out = derive(post({transcript_segments: instagram, transcript: instagram.map(c => c.text).join(' ')}));
 assert.equal(out.beats_source, 'transcript');
 assert.ok(out.beats.length >= 3);
 assert.equal(out.human_reviewed, false);
});

test('An authored beat list outranks a derived one and is never overwritten', () => {
 const authored = ['Show the result', 'Explain the steps', 'Ask for a comment'];
 const out = derive(post({beats: authored, beats_source: 'manual', transcript_segments: instagram}));
 assert.deepEqual(out.beats, authored);
 assert.equal(out.beats_source, 'manual');
 // A reviewed post keeps its list too, whatever the transcript says.
 const reviewed = derive(post({human_reviewed: true, beats: authored, transcript_segments: instagram}));
 assert.deepEqual(reviewed.beats, authored);
});

test('Re-deriving a post that already has transcript beats leaves them unchanged', () => {
 const once = derive(post({transcript_segments: instagram}));
 const twice = derive(once);
 assert.deepEqual(twice.beats, once.beats);
 assert.equal(twice.beats_source, 'transcript');
});
