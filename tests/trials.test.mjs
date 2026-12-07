// Trial reels are the one kind of row in this project a human types in, and the one kind whose
// view count is not comparable to anything else stored here. Three claims have to hold or the
// feature is worse than not having it, and they are what most of this file tests:
//
//   1. a trial never appears in `posts`, and nothing in the analytics path can see one;
//   2. a trial never moves a median, a baseline or an outlier verdict;
//   3. a metric that was not entered stays null and never becomes zero, anywhere, including in
//      the CSV the VA opens in a spreadsheet.
//
// The rest covers the comparison the page exists for: that it is computed from your own
// posts only, that it excludes the post a trial was later published as, and that it never
// collapses two different audiences into a single verdict.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

import {compute, floors, median} from '../lib/model.ts';
import {
 COLD_AUDIENCE_CAVEAT, TRIAL_CSV_COLUMNS, TRIAL_METRIC_KEYS, coldComparison, csvCell,
 hasAnyMetric, normalisePublishedAt, rankTrials, readReelRef, toTrial, trialCsv, trialId,
 trialMissingReason, trialSummary, warmFloorNote,
} from '../lib/trials.ts';
import {trialInput, trialUpdateInput} from '../lib/validation.ts';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const day = n => new Date(Date.UTC(2026, 7, 20 - n, 12, 0, 0)).toISOString();

function post(over = {}) {
 return {
  id: over.id ?? 'p' + Math.random().toString(36).slice(2, 8), account_id: 'your_handle-Instagram',
  platform: 'Instagram', creator: 'your_handle', own: true, published_at: day(3),
  url: 'https://www.instagram.com/reel/AAA/', views: 3000, likes: 120, comments: 9, saves: 4,
  hook: 'a hook', hook_source: 'manual', transcript: null, transcript_source: null,
  transcript_segments: [], format_class: 'talking head', cta_type: 'none', cta_keyword: null,
  theme: 'Claude workflows', theme_tags: [], human_reviewed: false, duration: 30, on_screen: null,
  beats: [], beats_source: null, why: null, sponsored: false, sponsored_reason: null,
  missing_reason: null, example: false, baseline: null, baseline_n: 0, views_vs_floor: null,
  is_outlier: null, observed_at: day(0), raw: {}, ...over,
 };
}

function trial(over = {}) {
 return toTrial({
  id: over.id ?? 't' + Math.random().toString(36).slice(2, 8), platform: 'Instagram',
  reel_ref: null, reel_url: null, published_at: day(2), views: 5000, likes: null, comments: null,
  shares: null, saves: null, hook: null, theme: 'Claude workflows', format_class: 'talking head',
  note: null, missing_reason: null, linked_post_id: null, linked_at: null,
  created_at: day(2), updated_at: day(1), ...over,
 }, over.linked ?? null);
}

/* --- 1. A trial never appears in posts ---------------------------------------- */

test('no module in the analytics or collection path can even see the trials table', () => {
 // The separation is structural, not a convention. If any of these ever imports lib/trials or
 // names the table, a trial can reach a median and this test is the thing that says so.
 for (const file of [
  'lib/model.ts', 'lib/ingest.ts', 'lib/sync.ts', 'lib/normalize.ts', 'lib/performance.ts',
  'lib/hooks-analysis.ts', 'lib/underperformers.ts',
  'app/api/data/route.ts', 'app/api/import/route.ts',
  'app/api/sync/route.ts', 'app/api/queue/route.ts', 'app/api/posts/[id]/route.ts',
 ]) {
  // A file that cannot be read fails the test: a renamed or deleted module must be swapped in this list, not silently dropped from the guard.
  const source = read(file);
  assert.doesNotMatch(source, /\btrials\b/, `${file} names the trials table`);
  assert.doesNotMatch(source, /lib\/trials/, `${file} imports the trials module`);
 }
});

// That the trials route writes to `trials` and to nothing else is proved by running it in tests/trials-route.test.mjs.

test('a trial row cannot be mistaken for a post by anything that consumes posts', () => {
 const t = trial();
 for (const key of ['account_id', 'own', 'example', 'creator', 'baseline', 'is_outlier', 'raw']) {
  assert.ok(!(key in t), `a trial carries the post field ${key}, so it could be fed to compute()`);
 }
});

/* --- 2. A trial never moves a median or an outlier verdict -------------------- */

test('computing baselines and outliers gives the same answer whether trials exist or not', () => {
 // Thirteen prior competitor posts, which is one more than the minimum window, so the median and
 // the outlier verdict are both real rather than withheld.
 const competitor = Array.from({length: 13}, (_, i) => post({
  id: 'c' + i, account_id: 'rival-Instagram', creator: 'rival', own: false,
  published_at: day(10 + i), views: 1000 + i * 100,
 }));
 const posts = [
  ...competitor,
  post({id: 'c-new', account_id: 'rival-Instagram', creator: 'rival', own: false, published_at: day(1), views: 9000}),
  post({id: 'own-hit', views: 60000}),
  post({id: 'own-quiet', views: 200}),
  post({id: 'own-unknown', views: null}),
 ];
 const before = JSON.stringify(compute(posts));

 // Trials on the same theme, the same platform and absurd view counts. If any of them leaked into
 // the post population, the competitor median and every verdict below would move.
 const trials = [
  trial({id: 'x1', views: 999999}), trial({id: 'x2', views: 0}), trial({id: 'x3', views: null}),
 ];
 rankTrials(trials);
 trialSummary(trials);
 trialCsv(trials);
 for (const t of trials) for (const basis of ['theme', 'format']) coldComparison(t, posts, basis);

 assert.equal(JSON.stringify(compute(posts)), before, 'a trial changed a baseline or a verdict');

 const computed = compute(posts);
 const rival = computed.find(p => p.id === 'c-new');
 assert.equal(rival.baseline, median(competitor.map(p => p.views).slice(0, 12)));
 assert.equal(rival.baseline_n, 12);
 assert.equal(computed.find(p => p.id === 'own-hit').is_outlier, true);
 assert.equal(computed.find(p => p.id === 'own-quiet').is_outlier, false);
 assert.equal(computed.find(p => p.id === 'own-unknown').is_outlier, null);
});

test('the comparison median is taken from the owner\'s own posts and from nothing else', () => {
 const posts = [
  post({id: 'a', views: 1000}), post({id: 'b', views: 2000}), post({id: 'c', views: 3000}),
  // None of these may reach the median.
  post({id: 'rival', own: false, creator: 'rival', account_id: 'rival-Instagram', views: 900000}),
  post({id: 'paid', views: 800000, sponsored: true, sponsored_reason: 'Paid partnership'}),
  post({id: 'tiktok', platform: 'TikTok', views: 700000}),
  post({id: 'other-theme', theme: 'Something else', views: 600000}),
  post({id: 'fixture', example: true, views: 500000}),
 ];
 const result = coldComparison(trial({views: 5000}), posts, 'theme');
 assert.equal(result.matched, 3);
 assert.equal(result.median, 2000);
 assert.equal(result.ratio, 2.5);
 assert.equal(result.basis, 'theme');
 assert.equal(result.label, 'Claude workflows');
 assert.ok(!('is_outlier' in result), 'the comparison must never produce an outlier verdict');
});

test('the post a trial was published as is left out, so a trial is never compared with itself', () => {
 const posts = [post({id: 'a', views: 1000}), post({id: 'b', views: 3000}), post({id: 'published', views: 100000})];
 const unlinked = coldComparison(trial({views: 5000}), posts, 'theme');
 const linked = coldComparison(trial({views: 5000, linked_post_id: 'published'}), posts, 'theme');
 assert.equal(unlinked.matched, 3);
 assert.equal(unlinked.median, 3000);
 assert.equal(linked.matched, 2);
 assert.equal(linked.median, 2000);
});

test('the comparison says in plain words that the two audiences are different', () => {
 const result = coldComparison(trial({views: 5000}), [post({views: 5000})], 'theme');
 assert.match(result.headline, /views from people who do not follow you/);
 assert.match(result.headline, /median/);
 assert.match(result.ratioLabel, /warm-audience/);
 assert.match(COLD_AUDIENCE_CAVEAT, /not the same measurement/);
 assert.match(COLD_AUDIENCE_CAVEAT, /only to accounts that do not follow you/);
 assert.match(COLD_AUDIENCE_CAVEAT, /different results, not equal ones/);
});

test('a trial with no matching posts says so instead of inventing a comparison', () => {
 const none = coldComparison(trial({theme: 'Nothing like this'}), [post()], 'theme');
 assert.equal(none.median, null);
 assert.equal(none.ratio, null);
 assert.match(none.unavailable, /nothing to set this beside/);

 const untagged = coldComparison(trial({theme: null}), [post()], 'theme');
 assert.match(untagged.unavailable, /No theme was recorded/);

 const unmeasured = coldComparison(trial({views: 5000}), [post({views: null})], 'theme');
 assert.equal(unmeasured.median, null);
 assert.match(unmeasured.unavailable, /carry no view count/);
});

/* --- The floors, which describe a different audience -------------------------- */

test('the warm floor is never applied silently: it arrives with the reason it is imperfect', () => {
 const note = warmFloorNote(6000, 'Instagram');
 assert.equal(note.floor, floors.Instagram);
 assert.equal(note.multiple, 6000 / floors.Instagram);
 assert.match(note.sentence, /warm-audience number/);
 assert.match(note.sentence, /never reaches those followers/);
 assert.match(note.sentence, /not the outlier test/);

 // A platform with no supplied floor produces no multiple rather than a fabricated one.
 const youtube = warmFloorNote(6000, 'YouTube');
 assert.equal(youtube.floor, null);
 assert.equal(youtube.multiple, null);
 assert.match(youtube.sentence, /none is invented/);
});

/* --- 3. A null metric stays null ---------------------------------------------- */

test('an unentered metric is null, is named as unknown, and is never zero', () => {
 const t = trial({views: 5000, likes: null, comments: null, shares: null, saves: null});
 for (const key of ['likes', 'comments', 'shares', 'saves']) assert.equal(t[key], null);
 const reason = trialMissingReason(t);
 assert.match(reason, /Not entered yet: likes, comments, shares, saves\./);
 assert.match(reason, /Unknown, not zero\./);
 assert.equal(trialMissingReason({views: 1, likes: 2, comments: 3, shares: 4, saves: 5}), null);
});

test('zero is a measurement and unknown is not, and the two never print the same', () => {
 const measured = trial({id: 'zero', views: 0});
 const unmeasured = trial({id: 'none', views: null});
 assert.equal(hasAnyMetric(measured), true, 'a recorded zero is a recorded metric');
 assert.equal(hasAnyMetric({views: null, likes: null, comments: null, shares: null, saves: null}), false);

 // Ranked: a measured zero is ranked, an unmeasured trial is not.
 const order = rankTrials([unmeasured, measured]).map(t => t.id);
 assert.deepEqual(order, ['zero', 'none']);

 // Counted: bestViews is null when nothing has been measured, and 0 when a zero has been.
 assert.equal(trialSummary([unmeasured]).bestViews, null);
 assert.equal(trialSummary([measured]).bestViews, 0);
 assert.equal(trialSummary([unmeasured]).measured, 0);
 assert.equal(trialSummary([unmeasured]).awaiting, 1);
});

test('the CSV prints Missing for an unknown metric and 0 only for a measured zero', () => {
 const lines = trialCsv([trial({id: 'row', views: 0, likes: null})]).split('\r\n');
 assert.equal(lines[0], TRIAL_CSV_COLUMNS.join(','));
 const cells = lines[1].split(',');
 assert.equal(cells[TRIAL_CSV_COLUMNS.indexOf('views')], '"0"');
 assert.equal(cells[TRIAL_CSV_COLUMNS.indexOf('likes')], '"Missing"');
 assert.ok(TRIAL_CSV_COLUMNS.includes('missing_reason'), 'the reason travels in the file, not only on screen');
});

test('a hook that opens like a formula cannot execute when the VA opens the export', () => {
 assert.equal(csvCell('=SUM(A1:A9)'), '"\'=SUM(A1:A9)"');
 assert.equal(csvCell('-1 way to do this'), '"\'-1 way to do this"');
 assert.equal(csvCell('The owner said "no"'), '"The owner said ""no"""');
 assert.equal(csvCell(null), '"Missing"');
});

test('a comparison on a trial with no view count shows only the side it actually has', () => {
 const result = coldComparison(trial({views: null}), [post({views: 1000}), post({views: 3000})], 'theme');
 assert.equal(result.trialViews, null);
 assert.equal(result.ratio, null);
 assert.equal(result.ratioLabel, null);
 assert.equal(result.median, 2000);
 assert.match(result.headline, /Your own Instagram posts on this theme/);
 assert.match(result.unavailable, /no view count entered yet/);
 assert.equal(warmFloorNote(null, 'Instagram').multiple, null);
});

/* --- The schemas --------------------------------------------------------------- */

test('an omitted metric validates to null, never to zero', () => {
 const parsed = trialInput.parse({published_at: '2026-09-01', views: 4200});
 assert.equal(parsed.views, 4200);
 for (const key of ['likes', 'comments', 'shares', 'saves']) assert.equal(parsed[key], null, `${key} was coerced`);
 assert.equal(parsed.hook, null);
 assert.equal(parsed.theme, null);
 assert.equal(parsed.format_class, null);
 assert.equal(parsed.platform, 'Instagram');
});

test('a trial with no metric at all is refused, and a trial with only a zero is accepted', () => {
 const empty = trialInput.safeParse({published_at: '2026-09-01'});
 assert.equal(empty.success, false);
 assert.match(empty.error.issues.map(i => i.message).join(' '), /at least one metric/);
 assert.match(empty.error.issues.map(i => i.message).join(' '), /rather than saved as zero/);
 assert.equal(trialInput.safeParse({published_at: '2026-09-01', views: 0}).success, true);
 assert.equal(trialInput.safeParse({published_at: '2026-09-01', views: -4}).success, false);
 assert.equal(trialInput.safeParse({views: 10}).success, false, 'the publish date is required');
});

test('an update sends only what changed, and an explicit null clears a metric', () => {
 const bare = trialUpdateInput.safeParse({id: 'trial-1'});
 assert.equal(bare.success, false, 'an update with nothing to change is refused');
 const patch = trialUpdateInput.parse({id: 'trial-1', views: 9000});
 assert.equal(patch.views, 9000);
 assert.equal('likes' in patch, false, 'an untouched field must not be sent as null and overwrite');
 assert.equal(trialUpdateInput.parse({id: 'trial-1', likes: null}).likes, null);
 // Linking is an explicit field, and explicit null is how a link is removed.
 assert.equal(trialUpdateInput.parse({id: 'trial-1', linked_post_id: 'post-9'}).linked_post_id, 'post-9');
 assert.equal(trialUpdateInput.parse({id: 'trial-1', linked_post_id: null}).linked_post_id, null);
});

/* --- What the owner typed ------------------------------------------------------ */

test('a pasted reel is kept as typed, linked when it is a URL, and never matched on', () => {
 const full = readReelRef('https://www.instagram.com/reel/C9xYz-1/?igsh=abc');
 assert.equal(full.url, 'https://www.instagram.com/reel/C9xYz-1');
 assert.equal(full.identifier, 'C9xYz-1');
 const bare = readReelRef('C9xYz-1');
 assert.equal(bare.url, null);
 assert.equal(bare.identifier, 'C9xYz-1');
 assert.deepEqual(readReelRef('  '), {ref: null, url: null, identifier: null});
 assert.equal(readReelRef('the one about hooks').url, null, 'a note to self is still accepted');
});

test('a publish date keeps the day the owner picked when it is read back in studio time', () => {
 const stored = normalisePublishedAt('2026-09-01');
 assert.equal(new Date(stored).toLocaleDateString('en-CA', {timeZone: 'America/New_York'}), '2026-09-01');
 assert.equal(normalisePublishedAt(''), null);
 assert.equal(normalisePublishedAt('not a date'), null);
});

test('two trials entered from the same reel stay two rows rather than silently merging', () => {
 assert.notEqual(trialId(), trialId());
 assert.match(trialId(new Date('2026-09-01T10:00:00Z')), /^trial-20260901100000-[a-z0-9]{1,6}$/);
});

test('every metric key is exported once and in the order the page shows them', () => {
 assert.deepEqual([...TRIAL_METRIC_KEYS], ['views', 'likes', 'comments', 'shares', 'saves']);
});
