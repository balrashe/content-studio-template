// The freshness arithmetic. The panel exists because the owner could not tell a working
// schedule from a broken one, so the rules that decide "current" versus "stale" are the part
// that has to be right: a verdict that cries stale at 07:00, before the day's 08:20 scrape has
// even run, would recreate the exact false alarm that cost the budget in the first place.
//
// These tests pin the calendar-day rule, the daylight-saving arithmetic on the next scheduled
// run, the separation of empty from failed from switched-off, and the starvation warning.
import assert from 'node:assert/strict';
import test, {after} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({
 appType: 'custom', configFile: false, cacheDir: 'node_modules/.vite-test', root,
 resolve: {alias: {'@': root}}, server: {middlewareMode: true, hmr: false, ws: false, ws: false},
});
after(async () => {await vite.close();});

const F = await vite.ssrLoadModule('/lib/freshness.ts');
const {freshness, nextCollection, zonedEpoch, zoneParts, dayGap, ago, within, stamp, starvationText, KNOWN_EMPTY} = F;

/** An instant from a studio time wall clock, so the fixtures read the way your day does. */
const atZone = (day, hh = 12, mm = 0) => zonedEpoch(day, hh, mm);

const source = (over = {}) => ({
 id: over.id ?? 'your_handle-Instagram', handle: over.handle ?? 'your_handle',
 platform: over.platform ?? 'Instagram', url: null, enabled: true, source_role: 'own',
 source_type: 'apify', config_enabled: true, last_tested_at: null, last_error: null,
 last_run_at: null, last_run_status: 'succeeded', created_at: '', updated_at: '', ...over,
});
const run = (over = {}) => ({
 id: over.id ?? 'r1', account_id: over.account_id ?? 'your_handle-Instagram',
 status: over.status ?? 'succeeded', reason: over.reason ?? null,
 started_at: over.started_at ?? new Date(atZone('2026-09-10', 8, 30)).toISOString(),
 posts_count: over.posts_count ?? 12, ...over,
});

/* --- studio time clock ---------------------------------------------------------- */

test('a studio time wall clock survives both sides of daylight saving', () => {
 // studio time is UTC-4 in July and UTC-5 in January. 08:20 local is a different instant in each,
 // and a panel that got this wrong would count the hours to the next scrape wrong twice a year.
 assert.equal(new Date(atZone('2026-07-15', 8, 20)).toISOString(), '2026-07-15T12:20:00.000Z');
 assert.equal(new Date(atZone('2026-01-15', 8, 20)).toISOString(), '2026-01-15T13:20:00.000Z');
});

test('the spring-forward morning still resolves to a real instant', () => {
 // 2026-03-08 is the change. 08:20 is after the skipped hour, so it is UTC-4 already.
 assert.equal(new Date(atZone('2026-03-08', 8, 20)).toISOString(), '2026-03-08T12:20:00.000Z');
 assert.equal(new Date(atZone('2026-11-01', 8, 20)).toISOString(), '2026-11-01T13:20:00.000Z');
});

test('the day key is the studio time calendar day, not the UTC one', () => {
 // 03:00 UTC on the 11th is 23:00 studio time on the 10th. Counting in UTC would call it a new day.
 assert.equal(zoneParts(Date.parse('2026-09-11T03:00:00Z')).key, '2026-09-10');
});

test('the gap between two instants is counted in calendar days, not in elapsed hours', () => {
 // 22.7 hours apart, but a different studio time day. The verdict turns on the day, not the hours.
 const scrape = atZone('2026-09-09', 8, 20);
 const look = atZone('2026-09-10', 7, 0);
 assert.equal(dayGap(scrape, look), 1);
 assert.ok((look - scrape) / 3600000 < 24, 'and it is under twenty-four hours');
});

/* --- Phrasing --------------------------------------------------------------- */

test('a relative phrase never rounds a real age down to nothing', () => {
 const now = atZone('2026-09-10', 12, 0);
 assert.equal(ago(now - 30000, now), 'just now');
 assert.equal(ago(now - 60000, now), '1 minute ago');
 assert.equal(ago(now - 2 * 3600000, now), '2 hours ago');
 assert.equal(ago(now - 3 * 86400000, now), '3 days ago');
});

test('a future phrase reads forwards and never says "in 0 hours"', () => {
 const now = atZone('2026-09-10', 12, 0);
 assert.equal(within(now + 9 * 3600000, now), 'in 9 hours');
 assert.equal(within(now + 20000, now), 'any moment now');
 assert.equal(within(now + 60000, now), 'in 1 minute');
});

test('an absolute stamp is a studio time clock time and names the day in words', () => {
 const now = atZone('2026-09-10', 12, 0);
 assert.equal(stamp(atZone('2026-09-10', 8, 34), now), 'today at 08:34');
 assert.equal(stamp(atZone('2026-09-09', 8, 22), now), 'yesterday at 08:22');
 assert.match(stamp(atZone('2026-09-06', 9, 41), now), /^Sep 6 at 09:41$/);
});

/* --- The next automatic run -------------------------------------------------- */

test('before the window the next run is today, after it the next run is tomorrow', () => {
 const early = nextCollection(atZone('2026-09-10', 6, 0));
 assert.equal(early.absolute, 'today 08:20');
 assert.equal(early.relative, 'in 2 hours');
 assert.ok(early.today);

 const late = nextCollection(atZone('2026-09-10', 18, 20));
 assert.equal(late.absolute, 'tomorrow 08:20');
 assert.equal(late.relative, 'in 14 hours');
 assert.equal(late.today, false);
});

test('the next run is computed across the autumn clock change without drifting an hour', () => {
 // 2026-11-01 is the fall-back. Looking at 20:00 on the 31st, tomorrow 08:20 is UTC-5.
 const next = nextCollection(atZone('2026-10-31', 20, 0));
 assert.equal(next.absolute, 'tomorrow 08:20');
 assert.equal(new Date(next.at).toISOString(), '2026-11-01T13:20:00.000Z');
});

/* --- The verdict ------------------------------------------------------------- */

const build = (over = {}) => freshness({
 posts: over.posts ?? [{observed_at: new Date(atZone('2026-09-10', 8, 30)).toISOString()}],
 runs: over.runs ?? [run()],
 sources: over.sources ?? [source()],
 now: over.now ?? atZone('2026-09-10', 12, 0),
});

test('data collected today reads as current and tells the owner to do nothing', () => {
 const f = build();
 assert.equal(f.verdict, 'current');
 assert.equal(f.word, 'Current');
 assert.match(f.line, /you do not need to do anything/);
 assert.equal(f.lastAgo, '4 hours ago');
 assert.equal(f.lastStamp, 'today at 08:30');
});

test('yesterday\'s data before today\'s window is waiting, not stale', () => {
 // The false alarm this panel exists to prevent. At 07:00 the day's scrape has not run yet.
 const f = build({
  posts: [{observed_at: new Date(atZone('2026-09-09', 8, 30)).toISOString()}],
  now: atZone('2026-09-10', 7, 0),
 });
 assert.equal(f.verdict, 'waiting');
 assert.equal(f.word, 'Waiting for today');
 assert.match(f.line, /which is correct at this hour/);
 assert.match(f.line, /08:20 and 08:34 studio time/);
});

test('yesterday\'s data after the window has closed reads as stale', () => {
 const f = build({
  posts: [{observed_at: new Date(atZone('2026-09-09', 8, 30)).toISOString()}],
  now: atZone('2026-09-10', 12, 0),
 });
 assert.equal(f.verdict, 'stale');
 assert.equal(f.word, 'Stale');
});

test('two days or more is named as a problem and counted in days', () => {
 const f = build({
  posts: [{observed_at: new Date(atZone('2026-09-07', 8, 30)).toISOString()}],
  now: atZone('2026-09-10', 12, 0),
 });
 assert.equal(f.verdict, 'behind');
 assert.equal(f.word, 'Out of date');
 assert.match(f.line, /3 days old/);
});

test('an empty library says so rather than reporting a freshness it does not have', () => {
 const f = build({posts: []});
 assert.equal(f.verdict, 'none');
 assert.equal(f.last, null);
 assert.equal(f.lastAgo, null);
 assert.match(f.line, /No post has ever been observed/);
});

test('no sentence anywhere tells the owner to start a collection', () => {
 for (const now of [atZone('2026-09-10', 7, 0), atZone('2026-09-10', 12, 0)]) {
  for (const day of ['2026-09-10', '2026-09-09', '2026-09-06']) {
   const f = build({posts: [{observed_at: new Date(atZone(day, 8, 30)).toISOString()}], now});
   const text = f.line + ' ' + f.word;
   for (const forbidden of [/run a scrape/i, /start a (scrape|collection|run)/i, /trigger/i, /manually/i, /re-?run it/i]) {
    assert.doesNotMatch(text, forbidden, `the verdict told the owner to collect: ${forbidden}`);
   }
  }
 }
});

/* --- What ran ---------------------------------------------------------------- */

test('the newest sweep is the batch, and an older sweep does not dilute its counts', () => {
 const old = new Date(atZone('2026-09-09', 8, 30)).toISOString();
 const now = new Date(atZone('2026-09-10', 8, 30)).toISOString();
 const f = build({
  sources: [source({id: 'a-Instagram', handle: 'a'}), source({id: 'b-TikTok', handle: 'b', platform: 'TikTok'})],
  runs: [
   run({id: '1', account_id: 'a-Instagram', started_at: old, status: 'missing', posts_count: 0}),
   run({id: '2', account_id: 'b-TikTok', started_at: old, status: 'missing', posts_count: 0}),
   run({id: '3', account_id: 'a-Instagram', started_at: now, posts_count: 4}),
   run({id: '4', account_id: 'b-TikTok', started_at: now, posts_count: 9}),
  ],
 });
 assert.equal(f.batch.ok, 2);
 assert.equal(f.batch.empty, 0);
 assert.equal(f.batch.total, 2);
 assert.equal(f.batch.stamp, 'today at 08:30');
});

test('a source that returned nothing is not counted as a source that failed', () => {
 const f = build({
  sources: [source({id: 'x-Instagram', handle: 'x'})],
  runs: [run({account_id: 'x-Instagram', status: 'missing', posts_count: 0, reason: 'No matching rows for @x in the latest run of task T'})],
 });
 assert.equal(f.batch.failed, 0);
 assert.equal(f.batch.empty, 1);
 assert.equal(f.outcomes[0].state, 'empty');
 assert.equal(f.outcomes[0].word, 'Nothing returned');
});

test('a source with a recorded reason is named as known empty, with that reason', () => {
 // Nothing is recorded in the shipped map today, so the test records one for a made-up creator and takes it out again.
 assert.deepEqual(Object.keys(KNOWN_EMPTY), [], 'the shipped map is empty: no creator is kept on the list while silent');
 KNOWN_EMPTY['demo.quiet-Instagram'] = 'Recorded as known empty: this creator stopped posting to Instagram. Nothing to collect is the right answer here, not a failure.';
 try {
  const f = build({
   sources: [source({id: 'demo.quiet-Instagram', handle: 'demo.quiet'})],
   runs: [run({account_id: 'demo.quiet-Instagram', status: 'missing', posts_count: 0, reason: 'No matching rows for @demo.quiet in the latest run of task 12exampleTaskIdAb'})],
  });
  assert.equal(f.outcomes[0].state, 'empty');
  assert.equal(f.outcomes[0].word, 'Known empty');
  assert.match(f.outcomes[0].note, /stopped posting to Instagram/);
  assert.match(f.outcomes[0].note, /not a failure/);
  assert.equal(f.batch.failed, 0);
 } finally { delete KNOWN_EMPTY['demo.quiet-Instagram']; }
});

test('a switched-off source is neither collected nor failed, and leaves the total alone', () => {
 const f = build({
  sources: [source({id: 'a-Instagram', handle: 'a'}), source({id: 'b-TikTok', handle: 'b', platform: 'TikTok', enabled: false})],
  runs: [run({account_id: 'a-Instagram', posts_count: 3})],
 });
 assert.equal(f.batch.total, 1, 'a source you turned off is not a source that was due to run');
 assert.equal(f.batch.ok, 1);
 assert.equal(f.batch.off, 1);
 assert.equal(f.outcomes.find(o => o.id === 'b-TikTok').word, 'Turned off');
});

test('a run that genuinely errored is the only thing counted as a failure', () => {
 const f = build({
  sources: [source({id: 'a-Instagram', handle: 'a'})],
  runs: [run({account_id: 'a-Instagram', status: 'failed', posts_count: 0, reason: 'Actor run 402'})],
 });
 assert.equal(f.batch.failed, 1);
 assert.equal(f.outcomes[0].state, 'failed');
 assert.equal(f.outcomes[0].note, 'Actor run 402');
});

test('every source carries the studio time words for when it last ran', () => {
 const f = build({
  sources: [source({id: 'a-Instagram', handle: 'a', last_run_at: new Date(atZone('2026-09-10', 8, 26)).toISOString()})],
  runs: [run({account_id: 'a-Instagram'})],
 });
 assert.equal(f.outcomes[0].atLabel, 'today at 08:26');
});

/* --- The ceiling warning ------------------------------------------------------ */

const STARVED = 'Starved: the run returned exactly maxItems (300), so the actor stopped at the ceiling instead of finishing. This task collects 5 profiles in start-URL order, so the ones at the end are empty because they were never reached, not because they posted nothing. Raise maxItems by about 60 per profile.; 17 rows published before the 90-day window';

test('a starved run is surfaced as data loss rather than left in the run row', () => {
 const f = build({
  sources: [source({id: 'a-TikTok', handle: 'a', platform: 'TikTok'})],
  runs: [run({account_id: 'a-TikTok', reason: STARVED, posts_count: 60})],
 });
 assert.equal(f.starved.length, 1);
 assert.equal(f.starvedCount, 1);
 assert.deepEqual(f.starved[0].sources.map(s => s.handle), ['a']);
 assert.match(f.starved[0].text, /stopped at the ceiling/);
 assert.match(f.starved[0].text, /Raise maxItems/);
 assert.doesNotMatch(f.starved[0].text, /90-day window/, 'the window bookkeeping is not the warning');
});

test('a starved run still counts as collected, because rows did arrive', () => {
 const f = build({
  sources: [source({id: 'a-TikTok', handle: 'a', platform: 'TikTok'})],
  runs: [run({account_id: 'a-TikTok', reason: STARVED, posts_count: 60})],
 });
 assert.equal(f.batch.ok, 1);
 assert.equal(f.batch.failed, 0);
 assert.match(f.outcomes[0].note, /stopped at its ceiling/);
});

test('an empty profile on a starved shared task is unreached, and the note says so', () => {
 const f = build({
  sources: [source({id: 'z-TikTok', handle: 'z', platform: 'TikTok'})],
  runs: [run({account_id: 'z-TikTok', reason: STARVED, status: 'succeeded', posts_count: 0})],
 });
 assert.equal(f.outcomes[0].state, 'empty');
 assert.match(f.outcomes[0].note, /never reached/);
 assert.doesNotMatch(f.outcomes[0].note, /^The task ran and returned no rows/);
});

test('the starvation text keeps the actionable half and drops the rest', () => {
 assert.match(starvationText(STARVED), /maxItems/);
 assert.doesNotMatch(starvationText(STARVED), /90-day/);
 assert.equal(starvationText('nothing to trim'), 'nothing to trim');
});

test('one shared task starves five profiles under a single warning, not five', () => {
 // The TikTok task collects five profiles in start-URL order, so all five carry the identical
 // sentence. Printing it five times would bury the one fact it carries.
 const handles = ['a', 'b', 'c', 'd', 'e'];
 const f = build({
  sources: handles.map(h => source({id: h + '-TikTok', handle: h, platform: 'TikTok'})),
  runs: handles.map((h, i) => run({id: 'r' + i, account_id: h + '-TikTok', reason: STARVED, posts_count: 60})),
 });
 assert.equal(f.starved.length, 1, 'one warning');
 assert.equal(f.starvedCount, 5, 'covering five sources');
 assert.deepEqual(f.starved[0].sources.map(s => s.handle), handles);
});

test('two different ceilings stay two different warnings', () => {
 const other = 'Starved: the run returned exactly maxItems (200), so the actor stopped at the ceiling instead of finishing. This account has more posts than the run was allowed to collect. Raise maxItems by about 60 per profile.';
 const f = build({
  sources: [source({id: 'a-TikTok', handle: 'a', platform: 'TikTok'}), source({id: 'b-Instagram', handle: 'b'})],
  runs: [
   run({id: '1', account_id: 'a-TikTok', reason: STARVED, posts_count: 60}),
   run({id: '2', account_id: 'b-Instagram', reason: other, posts_count: 80}),
  ],
 });
 assert.equal(f.starved.length, 2);
 assert.equal(f.starvedCount, 2);
});

test('no starvation warning appears when no run hit its ceiling', () => {
 assert.deepEqual(build().starved, []);
 assert.equal(build().starvedCount, 0);
});

// ------------------------------------------------------------------ arrivedLabel

test('arrivedLabel always carries the date, and says today in words when it is today', () => {
 const at = atZone('2026-10-08', 8, 32);
 assert.equal(F.arrivedLabel(at, atZone('2026-10-08', 15, 0)), 'today, 8:32 AM studio time (Thu Oct 8)');
 assert.equal(F.arrivedLabel(at, atZone('2026-10-09', 7, 0)), 'Thu Oct 8, 8:32 AM studio time');
 assert.equal(F.arrivedLabel(at, atZone('2026-10-20', 7, 0)), 'Thu Oct 8, 8:32 AM studio time');
});

test('arrivedLabel uses the studio time day, not the UTC day, for a late-evening arrival', () => {
 const at = atZone('2026-10-08', 22, 15); // 02:15 UTC on Oct 9
 assert.equal(F.arrivedLabel(at, atZone('2026-10-08', 23, 0)), 'today, 10:15 PM studio time (Thu Oct 8)');
 assert.equal(F.arrivedLabel(at, atZone('2026-10-09', 9, 0)), 'Thu Oct 8, 10:15 PM studio time');
});

/* --- per-metric coverage ----------------------------------------------------- */

test('coverage counts how many metrics were read today, so a fresh maximum cannot hide old counts', () => {
 const now = atZone('2026-10-09', 15);
 const at = (day, hh = 8) => new Date(atZone(day, hh, 32)).toISOString();
 const posts = [
  {own: true, observedAt: at('2026-10-09')}, {own: true, observedAt: at('2026-10-07')},
  {own: false, observedAt: at('2026-10-09')}, {own: false, observedAt: at('2026-09-21')},
  {own: false, observedAt: at('2026-10-06')}, {own: false, observedAt: null},
  {own: false, sponsored: true, observedAt: at('2026-09-01')},
 ];
 const c = F.observationCoverage(posts, now);
 assert.deepEqual([c.own.total, c.own.today, c.own.older], [2, 1, 1]);
 assert.deepEqual([c.competitors.total, c.competitors.today, c.competitors.older, c.competitors.unknown], [4, 1, 2, 1], 'sponsored posts are left out, as everywhere else on Overview');
 assert.equal(F.observedText(c.competitors, now), '1 of 4 read today, oldest Sep 21, 1 never read');
 assert.equal(F.observedText(c.own, now), '1 of 2 read today, oldest Oct 7');
 assert.equal(F.observedText({total: 0, today: 0, older: 0, unknown: 0, oldest: null}, now), 'none in this window');
});
