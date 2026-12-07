// lib/hooks-analysis.ts outlived the Hooks page (removed 2026-10-08): the opening line, the
// sentence-shape patterns and the CSV escaper still feed the underperformers page, the
// competitor ranking and the workspace drawer. These are the tests for what is left.
import test from 'node:test';
import assert from 'node:assert/strict';
import {PATTERNS, csvCell, derivePattern, openingLine} from '../lib/hooks-analysis.ts';

const NOW = new Date('2026-09-08T18:00:00.000Z');
const day = n => new Date(NOW.getTime() - n * 86400000).toISOString();

function post(over = {}) {
 return {
  id: over.id ?? Math.random().toString(36).slice(2), account_id: 'a', platform: 'Instagram',
  creator: 'someone', own: false, published_at: day(1), url: 'https://example.com/p/1',
  views: 1000, likes: null, comments: null, saves: null, hook: 'a hook',
  hook_source: 'transcript', transcript: 'A spoken line. And another.',
  transcript_source: 'apify-instagram',
  transcript_segments: [{start: 0, end: 2, text: 'A spoken line.'}, {start: 2, end: 4, text: 'And another.'}],
  format_class: 'screen', cta_type: null, cta_keyword: null, theme: null, theme_tags: [],
  human_reviewed: false, duration: null, on_screen: null, beats: [], beats_source: null,
  why: null, sponsored: false, sponsored_reason: null, missing_reason: null, example: false,
  baseline: 500, baseline_n: 12, views_vs_floor: 2, is_outlier: false, observed_at: day(0),
  raw: {}, ...over,
 };
}

/* --- Every line shown was actually spoken --------------------------------- */

test('the opening line is the first spoken cue, not the stored hook field', () => {
 const p = post({
  hook: 'A caption someone wrote later',
  transcript_segments: [{start: 0, end: 2, text: 'What I actually said out loud.'}],
 });
 assert.equal(openingLine(p), 'What I actually said out loud.');
});

test('a transcript with no segments falls back to its first sentence, still never the caption', () => {
 const p = post({
  hook: 'A caption someone wrote later',
  transcript_segments: [],
  transcript: 'First sentence here. Second sentence here.',
 });
 assert.equal(openingLine(p), 'First sentence here.');
});

test('an empty leading cue is skipped rather than shown as an empty opening', () => {
 const p = post({transcript_segments: [{start: 0, end: 1, text: '   '}, {start: 1, end: 3, text: 'The real opening.'}]});
 assert.equal(openingLine(p), 'The real opening.');
});

test('a transcript stored as one unbroken paragraph is capped, not dumped whole', () => {
 const long = 'word '.repeat(200).trim();
 const out = openingLine(post({transcript_segments: [], transcript: long}));
 assert.ok(out.length <= 241, `expected a capped opening, got ${out.length} characters`);
 assert.ok(out.endsWith('…'), 'a truncated opening is marked as truncated');
});

/* --- A post with no transcript is absent, never blank --------------------- */

/* --- The patterns are derived from the words, mechanically ---------------- */

test('each pattern is derived from the opening words alone', () => {
 const cases = [
  ['What happens when you water tomatoes at noon?', 'question'],
  ['How do you actually hang a shelf', 'question'],
  ['Here are five knots every sailor needs.', 'number'],
  ['3 tools that replaced my whole toolbox', 'number'],
  ['Stop pruning roses until you read this.', 'warning'],
  ['Nobody is talking about this fence rule.', 'warning'],
  ['I built a raised bed that feeds my whole street.', 'result'],
  ['The new valve just killed my leak.', 'result'],
  ['Your garden shed is about to feel too small', 'direct'],
  ['If you own a bike, your tire pressure is wrong', 'direct'],
  ['Check this out.', 'command'],
  ['Watch what happens next', 'command'],
  ['There is one single hinge with a lifetime guarantee.', 'statement'],
  ['The brewery did it again.', 'statement'],
 ];
 for (const [opening, expected] of cases) {
  assert.equal(derivePattern(opening), expected, `${JSON.stringify(opening)} should derive to ${expected}`);
 }
});

test('derivation is deterministic and total: every opening lands in exactly one pattern', () => {
 const openings = ['', '   ', '???', 'Damn, bro,', '$40,000 in one month', 'Imagine if you had a tool shed'];
 for (const o of openings) {
  const first = derivePattern(o);
  assert.equal(derivePattern(o), first, 'the same text derives the same pattern every time');
  assert.ok(PATTERNS.some(p => p.key === first), 'and that pattern is one of the declared seven');
 }
});

test('a version number is not a count, and "one" is not a list', () => {
 assert.equal(derivePattern('everybody says route 7.2 is shorter now'), 'statement');
 assert.equal(derivePattern('There is one wrench that does all of this.'), 'statement');
});

test('every declared pattern carries a rule a reader can check the machine against', () => {
 for (const p of PATTERNS) {
  assert.ok(p.rule.length > 20, `${p.key} needs a stated rule`);
  assert.ok(p.label.length > 0);
 }
});

/* --- The export cannot execute in a spreadsheet --------------------------- */

test('a value beginning with a formula character is defused', () => {
 for (const dangerous of ['=SUM(A1)', '+1+1', '-2+3', '@import', '\ttabbed']) {
  assert.ok(csvCell(dangerous).startsWith('"\''), `${JSON.stringify(dangerous)} must be quoted with a leading apostrophe`);
 }
});

test('a null exports as Missing, never as a blank cell a reader would total as zero', () => {
 assert.equal(csvCell(null), '"Missing"');
 assert.equal(csvCell(undefined), '"Missing"');
 assert.equal(csvCell(0), '"0"', 'a real zero is still a real zero');
});

test('quotes inside a hook are doubled so one row stays one row', () => {
 assert.equal(csvCell('The owner said "no"'), '"The owner said ""no"""');
});
