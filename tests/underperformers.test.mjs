// The underperformers page makes seven claims a reader will act on: that the
// order is the multiple and not the view count, that a platform with no floor
// produces no ranking rather than a bad one, that a paid partnership is out of
// both sides of every comparison, that a caption is never counted as a spoken
// opening, that a property with too little behind it is listed rather than
// ranked, that a share always arrives with the two counts it came from, and that
// the export cannot execute in a spreadsheet. These are the tests for those.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
 FACET_GROUPS, MIN_PATTERN_POSTS, SELECTIONS, UNDER_CSV_COLUMNS, allRows, contrasts,
 durationBand, facetBoard, facetValue, facets, percent, rankable, runtime, thresholds,
 times, underperformers, underperformersCsv,
} from '../lib/underperformers.ts';

const NOW = new Date('2026-09-08T18:00:00.000Z');
const day = n => new Date(NOW.getTime() - n * 86400000).toISOString();

function post(over = {}) {
 return {
  id: over.id ?? Math.random().toString(36).slice(2), account_id: 'your_handle-TikTok',
  platform: 'TikTok', creator: 'your_handle', own: true, published_at: day(1),
  url: 'https://www.tiktok.com/@your_handle/video/1', views: 400, likes: null, comments: null,
  saves: null, hook: 'a hook', hook_source: 'caption', transcript: null,
  transcript_source: null, transcript_segments: [], format_class: 'other', cta_type: 'none',
  cta_keyword: null, theme: 'Agentic coding', theme_tags: [], human_reviewed: false,
  duration: 25, on_screen: null, beats: [], beats_source: null, why: null, sponsored: false,
  sponsored_reason: null, missing_reason: null, example: false, baseline: 400, baseline_n: 0,
  views_vs_floor: 1, is_outlier: false, observed_at: day(0), raw: {}, ...over,
 };
}

/** A post with a spoken opening, so the opening-shape group has something to read. */
const said = (text, over = {}) => post({
 hook_source: 'transcript', hook: text, transcript: text,
 transcript_segments: [{start: 0, end: 3, text}], ...over,
});

/* --- What can be ranked at all --------------------------------------------- */

test('a competitor post never reaches this page: it is about the owner only', () => {
 const {ranked, excluded} = rankable([post({id: 'mine'}), post({id: 'theirs', own: false, creator: 'someone'})]);
 assert.deepEqual(ranked.map(p => p.id), ['mine']);
 assert.deepEqual(excluded, []);
});

test('a platform with no floor produces no multiple, and says which platform it was', () => {
 const {ranked, excluded} = rankable([
  post({id: 'tt'}),
  post({id: 'yt', platform: 'YouTube', views: 90, views_vs_floor: null, baseline: null}),
 ]);
 assert.deepEqual(ranked.map(p => p.id), ['tt']);
 assert.equal(excluded.length, 1);
 assert.match(excluded[0].reason, /No floor is set for YouTube/);
 assert.match(excluded[0].reason, /cannot be placed in an order/);
});

test('an unranked post is never counted as a weak one', () => {
 const posts = [
  post({id: 'weak', views: 210, views_vs_floor: 0.52}),
  post({id: 'fb', platform: 'Facebook', views: 3, views_vs_floor: null, baseline: null}),
 ];
 const {ranked} = rankable(posts);
 const weak = underperformers(ranked, 'floor');
 assert.deepEqual(weak.map(r => r.post.id), ['weak'], 'the post with no floor is absent, not at the bottom');
});

test('a paid partnership is excluded with its own reason, not merged into the others', () => {
 const {ranked, excluded} = rankable([post({id: 'paid', sponsored: true, views_vs_floor: 0.4})]);
 assert.deepEqual(ranked, []);
 assert.match(excluded[0].reason, /Paid partnership/);
 assert.match(excluded[0].reason, /bought reach/i);
});

test('a post with no view count is held rather than ranked as a zero', () => {
 const {ranked, excluded} = rankable([post({id: 'blank', views: null, views_vs_floor: null})]);
 assert.deepEqual(ranked, []);
 assert.match(excluded[0].reason, /No view count/);
});

/* --- The order is the multiple, not the views ------------------------------ */

test('the ranking is by multiple, so a bigger view count can still sit lower', () => {
 // 900 views against the Instagram floor of 1200 is 0.75x. 300 plays against the
 // TikTok floor of 400 is 0.75x too, and 500 plays is 1.25x. Raw views would put
 // the 900 first; the multiple does not.
 const posts = [
  post({id: 'ig-900', platform: 'Instagram', account_id: 'your_handle-Instagram', views: 900, baseline: 1200, views_vs_floor: 0.75}),
  post({id: 'tt-300', views: 300, views_vs_floor: 0.75}),
  post({id: 'tt-500', views: 500, views_vs_floor: 1.25}),
 ];
 const rows = allRows(rankable(posts).ranked);
 assert.deepEqual(rows.map(r => r.multiple), [0.75, 0.75, 1.25], 'weakest multiple first');
 assert.ok(rows[2].views < rows[0].views, 'the strongest row here has fewer views than the weakest');
});

test('the two selection modes cut differently, and floor mode is literally 1x', () => {
 assert.deepEqual(SELECTIONS.map(s => s.key), ['quartile', 'floor']);
 const posts = Array.from({length: 8}, (_, i) => post({id: 't' + i, views_vs_floor: 0.5 + i * 0.5}));
 const {ranked} = rankable(posts);
 assert.deepEqual([...thresholds(ranked, 'floor').values()], [1]);
 const strict = underperformers(ranked, 'floor');
 assert.deepEqual(strict.map(r => r.multiple), [0.5], 'only what came in under the floor');
 const quarter = underperformers(ranked, 'quartile');
 assert.equal(quarter.length, 2, 'the lower quartile of eight posts is two of them');
});

test('the quartile cut is taken per platform, so one platform cannot own the list', () => {
 const posts = [
  // Instagram sits high against its floor throughout; TikTok sits low throughout.
  ...Array.from({length: 4}, (_, i) => post({id: 'ig' + i, platform: 'Instagram', account_id: 'your_handle-Instagram', baseline: 1200, views_vs_floor: 3 + i})),
  ...Array.from({length: 4}, (_, i) => post({id: 'tt' + i, views_vs_floor: 0.6 + i * 0.2})),
 ];
 const weak = underperformers(rankable(posts).ranked, 'quartile');
 assert.deepEqual([...new Set(weak.map(r => r.post.platform))].sort(), ['Instagram', 'TikTok'],
  'each platform is cut against its own distribution, so both are represented');
});

/* --- A caption is not a spoken opening ------------------------------------- */

test('a caption-derived hook is carried but never becomes a spoken opening', () => {
 const [row] = allRows(rankable([post({hook: 'Comment CODE and I will send the link'})]).ranked);
 assert.equal(row.spoken, false);
 assert.equal(row.opening, null, 'there is no spoken opening to report');
 assert.equal(row.shape, null, 'and so no shape is derived from a guess');
 assert.equal(row.hook, 'Comment CODE and I will send the link', 'the guess is still carried, so it can be shown and badged');
});

test('a collected transcript produces a spoken opening and a derived shape', () => {
 const [row] = allRows(rankable([said('What if a map could find trails for you?')]).ranked);
 assert.equal(row.spoken, true);
 assert.equal(row.opening, 'What if a map could find trails for you?');
 assert.equal(row.shape, 'question');
});

test('the opening-shape group measures only the posts that can answer it', () => {
 const weak = allRows(rankable([
  said('What if this works?', {id: 's1'}),
  post({id: 'c1'}), post({id: 'c2'}), post({id: 'c3'}),
 ]).ranked);
 const shape = facets(weak, weak, 'shape');
 assert.equal(shape.length, 1);
 assert.equal(shape[0].setTotal, 1, 'the base is the one post with a transcript, not all four');
 assert.equal(shape[0].shareInSet, 1);
 assert.equal(facetValue(weak.find(r => r.post.id === 'c1'), 'shape'), null);
});

/* --- Counts behind every share --------------------------------------------- */

test('every facet carries both counts as well as both shares', () => {
 const weak = Array.from({length: 6}, (_, i) => post({id: 'w' + i, format_class: 'comment-gate', views_vs_floor: 0.5}));
 const library = [...weak, ...Array.from({length: 6}, (_, i) => post({id: 'l' + i, format_class: 'other'}))];
 const [top] = facets(allRows(rankable(weak).ranked), allRows(rankable(library).ranked), 'format');
 assert.equal(top.value, 'comment-gate');
 assert.equal(top.inSet, 6);
 assert.equal(top.setTotal, 6);
 assert.equal(top.inLibrary, 6);
 assert.equal(top.libraryTotal, 12);
 assert.equal(Math.round(top.gap), 50, 'over-represented by fifty percentage points');
 assert.equal(top.rankable, true);
});

test('a property with fewer than the minimum weak posts is held, never ranked', () => {
 const weak = [
  ...Array.from({length: 5}, (_, i) => post({id: 'a' + i, theme: 'Agentic coding'})),
  ...Array.from({length: 4}, (_, i) => post({id: 'b' + i, theme: 'Security'})),
 ];
 const rows = allRows(rankable(weak).ranked);
 const board = facetBoard(rows, rows).find(b => b.group === 'theme');
 assert.deepEqual(board.ranked.map(f => f.value), ['Agentic coding']);
 assert.deepEqual(board.held.map(f => f.value), ['Security']);
 assert.equal(board.held[0].inSet, 4);
 assert.ok(MIN_PATTERN_POSTS === 5, 'the floor under a comparison is five posts');
});

test('a facet nothing in the weak set takes is not listed as a held finding', () => {
 const weak = Array.from({length: 5}, (_, i) => post({id: 'a' + i, theme: 'Agentic coding'}));
 const library = [...weak, post({id: 'z', theme: 'Security'})];
 const board = facetBoard(allRows(rankable(weak).ranked), allRows(rankable(library).ranked)).find(b => b.group === 'theme');
 assert.deepEqual(board.held, [], 'a theme with no weak posts is absent, not held at zero');
});

test('every group in the taxonomy is reported, so an absent property reads as absent', () => {
 const rows = allRows(rankable([post()]).ranked);
 assert.deepEqual(facetBoard(rows, rows).map(b => b.group), FACET_GROUPS.map(g => g.key));
});

/* --- Null is never zero ---------------------------------------------------- */

test('a post with no recorded duration is Unknown, never a short video', () => {
 assert.equal(durationBand(null), 'Unknown');
 assert.equal(durationBand(19), 'Under 20s');
 assert.equal(durationBand(20), '20 to 35s');
 assert.equal(durationBand(61), '60s and over');
 assert.equal(runtime(null), '—');
 assert.equal(runtime(25), '25s');
});

test('a multiple under one keeps two decimals, so two weak posts stay different numbers', () => {
 assert.equal(times(0.517), '0.52×');
 assert.equal(times(0.63), '0.63×');
 assert.equal(times(2.8), '2.8×');
 assert.equal(times(6951), '6951×');
 assert.equal(times(null), '—');
 assert.equal(percent(0.5833), '58%');
});

/* --- Contrast, not explanation --------------------------------------------- */

test('a weak post is put beside the owner\'s own strongest sharing its theme', () => {
 const posts = [
  post({id: 'weak', views_vs_floor: 0.5, theme: 'Security'}),
  post({id: 'mid', views_vs_floor: 3, theme: 'Security'}),
  post({id: 'best', views_vs_floor: 40, theme: 'Security'}),
  post({id: 'other', views_vs_floor: 90, theme: 'AI tools'}),
 ];
 const {ranked} = rankable(posts);
 const [row] = underperformers(ranked, 'floor');
 const [theme] = contrasts(row, ranked);
 assert.equal(theme.kind, 'theme');
 assert.equal(theme.basis, 'Security');
 assert.deepEqual(theme.best.map(r => r.post.id), ['best', 'mid'], 'strongest first, and never the row itself');
 assert.equal(theme.pool, 2, 'the count behind the two rows shown is stated');
 assert.equal(theme.poolMedian, 21.5);
});

test('a post with no theme and no transcript has nothing to be held against, and says so by returning nothing', () => {
 const {ranked} = rankable([post({id: 'alone', theme: null, views_vs_floor: 0.4})]);
 assert.deepEqual(contrasts(allRows(ranked)[0], ranked), []);
});

/* --- The export ------------------------------------------------------------ */

test('the export carries every column the VA was promised', () => {
 for (const column of ['url', 'published_at', 'platform', 'views', 'multiple_vs_platform_floor',
  'hook', 'hook_source', 'theme', 'format_class', 'cta_type', 'duration_seconds']) {
  assert.ok(UNDER_CSV_COLUMNS.includes(column), `${column} is missing from the export`);
 }
});

test('a value that would execute in a spreadsheet is defused', () => {
 const csv = underperformersCsv(allRows(rankable([
  post({id: 'x', hook: '=cmd|calc', theme: '+1 trick', cta_keyword: '@here', format_class: '-lead'}),
 ]).ranked));
 for (const dangerous of ['"=cmd', '"+1 trick"', '"@here"', '"-lead"']) {
  assert.ok(!csv.includes(dangerous), `an unescaped ${dangerous} reached the export`);
 }
 assert.ok(csv.includes(`"'=cmd|calc"`), 'the leading apostrophe is the standard defusal');
 assert.ok(csv.includes(`"'+1 trick"`));
 assert.ok(csv.includes(`"'@here"`));
});

test('a missing value is written as Missing, never as a blank a reader would total as zero', () => {
 const csv = underperformersCsv(allRows(rankable([post({id: 'x', theme: null, cta_keyword: null, duration: null})]).ranked));
 assert.ok(csv.includes('"Missing"'));
 assert.ok(csv.includes('"Unknown"'), 'and the duration band says Unknown rather than a bucket');
 assert.ok(!csv.includes(',,'), 'no empty cell is emitted');
});

test('the export rows match the rows on screen, in the same order', () => {
 const posts = [
  post({id: 'a', views_vs_floor: 0.9, url: 'https://example.com/a'}),
  post({id: 'b', views_vs_floor: 0.4, url: 'https://example.com/b'}),
 ];
 const weak = underperformers(rankable(posts).ranked, 'floor');
 const lines = underperformersCsv(weak).split('\r\n');
 assert.equal(lines.length, 3, 'a header and one line per row');
 assert.ok(lines[1].includes('example.com/b'), 'weakest first, exactly as the table shows it');
 assert.ok(lines[2].includes('example.com/a'));
});
