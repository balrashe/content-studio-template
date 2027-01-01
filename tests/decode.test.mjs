import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {decode, creatorAdvice, isoWeek, snapshotOf, weekDelta, takeaways, incomparable, sinceLastWeek, windowNotice, isNew, MIN_VIDEOS, MIN_CREATIVE_CONFIDENCE, SNAPSHOT_WINDOWS} from '../lib/content-workspace/decode.ts';
import {saveWeeklyDecode, saveWeeklyDecodes, weeklyDecodes, inputOf, snapshotId} from '../lib/decode-weekly.ts';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {LABEL_VERSION, MIN_CONFIDENCE, inputHash} from '../lib/jev.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({configFile: false, cacheDir: 'node_modules/.vite-test', appType: 'custom', root, resolve: {alias: {'@': root}}, server: {middlewareMode: true, hmr: false, ws: false}});
after(() => vite.close());
const {Decode} = await vite.ssrLoadModule('/components/content-workspace/decode.tsx');

let n = 0;
const v = (over = {}) => ({id: 'p' + n++, creator: 'a', own: false, sponsored: false, views: 1000, likes: 50, comments: 1, multiple: 1, creative: 'how_to', nicheFit: 0.9, hook: 'h', platform: 'Instagram', publishedAt: '2026-09-28T12:00:00Z', transcript: [], caption: null, url: null, thumbnail: null, ...over});
const many = (k, over) => Array.from({length: k}, () => v(over));
/** A stored Worker post whose Jev label is current: asked under this version about this exact text. */
const stored = (over = {}) => {
 const p = {id: 's' + n++, creator: 'a', own: false, sponsored: false, example: false, views: 1000, views_vs_floor: 1, published_at: '2026-09-28T12:00:00Z', platform: 'Instagram', raw: {caption: 'five sites'}, theme_tags: [], transcript: null, duration: null, ...over};
 if (p.jev === undefined) p.jev = {v: LABEL_VERSION, hash: inputHash(p), creative: 'how_to', creative_confidence: 0.9, niche_fit: 0.9};
 return p;
};
/**
 * posts and daily_jobs in SQLite, so the snapshot's projected read (lib/label-rows.ts) runs its real
 * SQL against real payloads. `onRun` sees each write's id and detail and returns its change count.
 */
function postsDb(rows) {
 const sql = new DatabaseSync(':memory:');
 sql.exec('CREATE TABLE posts (id text PRIMARY KEY, payload text NOT NULL); CREATE TABLE daily_jobs (id text PRIMARY KEY, status text NOT NULL, started_at text NOT NULL, finished_at text, detail text)');
 for (const p of rows) sql.prepare('INSERT INTO posts (id,payload) VALUES (?,?)').run(p.id, JSON.stringify(p));
 const queries = [];
 const statement = (q, v) => ({bind(...a) {return statement(q, a);}, async all() {return {results: sql.prepare(q).all(...v)};}, async first() {return sql.prepare(q).get(...v) ?? null;}, async run() {const r = sql.prepare(q).run(...v); return {meta: {changes: Number(r.changes)}};}});
 return {sql, queries, prepare: q => {queries.push(q); return statement(q, []);},
  job: id => {const r = sql.prepare('SELECT detail FROM daily_jobs WHERE id=?').get(id); return r ? JSON.parse(r.detail) : undefined;},
  jobCount: () => sql.prepare('SELECT COUNT(*) n FROM daily_jobs').get().n};
}

test('Formats rank by median views against the watchlist median; small ones are listed after', () => {
 const posts = [...many(5, {creative: 'save_these', views: 4000, creator: 'a'}), ...many(5, {creative: 'how_to', views: 1000, creator: 'b'}), v({creative: 'let_me_guess', views: 900000})];
 const d = decode(posts);
 assert.equal(d.rows[0].key, 'save_these');
 assert.equal(d.winner.key, 'save_these');
 assert.equal(d.rows.at(-1).key, 'let_me_guess');
 assert.equal(d.rows.at(-1).call, false);
 assert.ok(MIN_VIDEOS >= 5);
 // 11 videos: five at 1k, five at 4k, one at 900k, so the middle one is 4k.
 assert.equal(d.watchlistMedian, 4000);
 assert.equal(d.rows[0].ratio, 1);
 assert.equal(d.rows[1].ratio, 0.25);
});

test('Own videos are counted beside the ranking and paid partnerships are left out', () => {
 const d = decode([...many(5, {views: 2000}), v({own: true, views: 10}), v({sponsored: true, views: 9e9})]);
 assert.equal(d.videos, 5);
 assert.equal(d.rows[0].mine, 1);
 assert.equal(d.rows[0].median, 2000);
});

test('Scrape advice reads each creator\'s share of in-niche videos, and refuses to judge on too few', () => {
 const posts = [...many(10, {creator: 'core', nicheFit: 0.9}), ...many(10, {creator: 'off', nicheFit: 0.1}), ...many(6, {creator: 'mixed', nicheFit: 0.9}), ...many(4, {creator: 'mixed', nicheFit: 0.1}), ...many(3, {creator: 'new'})];
 const by = Object.fromEntries(creatorAdvice(posts).map(a => [a.creator, a]));
 assert.equal(by.core.verdict, 'keep');
 assert.equal(by.off.verdict, 'drop');
 assert.equal(by.mixed.verdict, 'keep');
 assert.equal(by.new.verdict, 'unknown');
 assert.equal(Math.round(by.off.scrapeShare * 100), 30);
});

test('Weeks are ISO weeks, and the weekly delta compares like for like', () => {
 assert.equal(isoWeek(new Date('2026-10-01T12:00:00Z')), '2026-W40');
 assert.equal(isoWeek(new Date('2026-01-01T12:00:00Z')), '2026-W01');
 const before = snapshotOf(decode(many(5, {creative: 'save_these', views: 1000})), new Date('2026-09-24T12:00:00Z'), 30, LABEL_VERSION);
 const now = decode([...many(5, {creative: 'save_these', views: 3000}), ...many(5, {creative: 'how_to', views: 1000})]);
 const delta = weekDelta(now, before);
 // Last week 1k against a 1k median (1x); now 3k against a 2k median (1.5x).
 assert.equal(delta.get('save_these'), 0.5);
 assert.equal(delta.get('how_to'), null);
});

test('The weekly snapshot waits until Jev has labelled nearly every competitor video', async () => {
 const post = (over) => stored({id: 'y' + n++, ...over});
 const db = postsDb([post(), post({jev: null}), post({jev: null})]);
 const r = await saveWeeklyDecode(db, new Date('2026-10-01T15:00:00Z'));
 assert.equal(r.saved, false);
 assert.match(r.reason, /33%/);
 assert.equal(db.jobCount(), 0);
});

test('The weekly snapshot is written once per week and read back newest first', async () => {
 const post = (over) => stored({id: 'x' + n++, ...over});
 const db = postsDb([post(), post(), post({creator: 'b'})]);
 const first = await saveWeeklyDecode(db, new Date('2026-10-01T15:00:00Z'));
 const again = await saveWeeklyDecode(db, new Date('2026-10-02T15:00:00Z'));
 assert.deepEqual([first.saved, again.saved, first.week], [true, false, '2026-W40']);
 const weeks = await weeklyDecodes(db);
 assert.equal(weeks.length, 1);
 assert.equal(weeks[0].videos, 3);
});

test('Takeaways: do more of a broad winner, stop what loses on both sides, move on from what your audience is past', () => {
 const posts = [
  // Competitors: save_these wins across two creators; news_drop and how_to run under the watchlist median.
  ...many(4, {creative: 'save_these', views: 9000, creator: 'a'}), ...many(4, {creative: 'save_these', views: 9000, creator: 'b'}),
  ...many(6, {creative: 'news_drop', views: 1000, creator: 'a'}), ...many(5, {creative: 'how_to', views: 1100, creator: 'b'}),
  // A middle tier so the watchlist median (3k) sits between the winners and the losers.
  ...many(7, {creative: 'warning', views: 3000, creator: 'c'}),
  // Owner: lots of news_drop under their own median, how_to above it but under their own usual.
  ...many(6, {own: true, creative: 'news_drop', views: 300, multiple: 0.5}),
  ...many(4, {own: true, creative: 'how_to', views: 3000, multiple: 0.6}),
  ...many(3, {own: true, creative: 'hot_take', views: 5000, multiple: 1.4})
 ];
 const t = takeaways(decode(posts));
 assert.equal(t.more.key, 'save_these');
 assert.equal(t.stop.key, 'news_drop');
 assert.deepEqual([t.moveOn.row.key, t.moveOn.reason], ['how_to', 'flat']);
 assert.equal(t.best.key, 'hot_take');
 assert.equal(t.most.key, 'news_drop');
});

test('A format that wins for competitors is never one to move on from, however yours do', () => {
 const posts = [...many(5, {creative: 'save_these', views: 9000, creator: 'a'}), ...many(5, {creative: 'save_these', views: 9000, creator: 'b'}), ...many(5, {creative: 'how_to', views: 1000, creator: 'c'}), ...many(4, {own: true, creative: 'save_these', views: 800, multiple: 0.5})];
 assert.equal(takeaways(decode(posts)).moveOn, null);
});

test('Move on prefers a format cooling for competitors since last week', () => {
 const posts = [...many(5, {creative: 'warning', views: 1000, creator: 'a'}), ...many(5, {creative: 'how_to', views: 1000, creator: 'b'}), ...many(3, {own: true, creative: 'warning', views: 900, multiple: 1.2})];
 const d = decode(posts);
 const t = takeaways(d, new Map([['warning', -0.6], ['how_to', 0]]));
 assert.deepEqual([t.moveOn.row.key, t.moveOn.reason, t.moveOn.drop], ['warning', 'fading', -0.6]);
});

test('The page shows the stats strip, the ranked formats, the scrape advice and the chart', () => {
 const posts = [...many(5, {creative: 'save_these', views: 4000, creator: 'a'}), ...many(5, {creative: 'how_to', views: 1000, creator: 'b'}), ...many(10, {creator: 'off', nicheFit: 0.05})];
 const html = renderToStaticMarkup(React.createElement(Decode, {posts, days: 30, data: {mode: 'fixture', now: '2026-10-01T12:00:00Z', posts}, onOpen() {}, platform: 'All platforms', onPlatform() {}, onSave() {}, onQueueStatus() {}, onSync() {}, busy: false}));
 assert.match(html, /Videos decoded/); assert.match(html, /Winning format/);
 // The editorial split: the list on the left, the Inspector beside it, showing the winner's biggest video until one is picked.
 assert.match(html, /<div class="dc-split"><div class="dc-main">/); assert.match(html, /<aside class="dc-inspector" aria-label="Inspector"/);
 assert.match(html, /OPENING HOOK/);
 assert.match(html, /Every format, ranked by usual views/);
 assert.doesNotMatch(html, /[Mm]edian views|watchlist median/, "the page says usual, as every other page does");
 assert.match(html, /Save these N sites/);
 assert.match(html, /Consider dropping/);
 assert.match(html, /STOP DOING/);
 assert.match(html, /MOVE ON FROM/);
 assert.match(html, /<svg[^>]*role="img"/);
 assert.ok(!html.includes('Save this week'), 'fixture mode must not show the live save control');
});

test('Uncertain formats are counted but kept out of the ranking and the winner', () => {
 assert.equal(MIN_CREATIVE_CONFIDENCE, MIN_CONFIDENCE, 'the decode page uses the same confidence cut as the labeller');
 // Five videos Jev was only 10% sure of used to make a winning formula on their own.
 const posts = [...many(5, {creative: 'save_these', creativeConfidence: 0.1, views: 9000}), ...many(5, {creative: 'how_to', creativeConfidence: 0.9, views: 1000, creator: 'b'})];
 const d = decode(posts);
 assert.equal(d.uncertain, 5);
 assert.equal(d.labelled, 10);
 assert.equal(d.rows.find(r => r.key === 'save_these'), undefined);
 assert.equal(d.winner.key, 'how_to');
 const html = renderToStaticMarkup(React.createElement(Decode, {data: {mode: 'fixture', now: '2026-10-09T12:00:00Z', posts}, posts, days: 30, platform: 'All platforms', onOpen() {}}));
 assert.match(html, /5 uncertain/);
});

test('A stale or old-version label is unlabelled for the decode, so it can never be winner evidence', () => {
 const current = stored();
 assert.equal(inputOf(current).creative, 'how_to');
 assert.equal(inputOf(current).creativeConfidence, 0.9);
 // The caption changed after labelling: the stored hash no longer matches what Jev read.
 assert.equal(inputOf({...current, raw: {caption: 'a different video'}}).creative, null);
 assert.equal(inputOf({...current, jev: {...current.jev, v: LABEL_VERSION - 1}}).creative, null);
});

test('A new snapshot records coverage, label rules and scope; an incomplete or legacy one is never compared', () => {
 const saved = snapshotOf(decode([...many(5, {creative: 'save_these', creativeConfidence: 0.9}), ...many(2, {creative: 'how_to', creativeConfidence: 0.2})]), new Date('2026-10-12T15:00:00Z'), 30, LABEL_VERSION);
 assert.deepEqual([saved.labelled, saved.uncertain, saved.label_version, saved.min_confidence, saved.platform], [7, 2, LABEL_VERSION, MIN_CREATIVE_CONFIDENCE, 'All platforms']);
 const page = {days: 30, platform: 'All platforms', labelVersion: LABEL_VERSION};
 assert.equal(incomparable(saved, page), null);
 // The real W40 row: 323 videos saved before coverage was recorded, 22 of them in a format.
 const w40 = {week: '2026-W40', saved_at: '2026-10-01T19:45:17.000Z', window_days: 30, watchlist_median: 15000, videos: 323, formats: [{key: 'save_these', videos: 22, median: 30000, ratio: 2}, {key: 'none', videos: 301, median: 15000, ratio: 1}]};
 assert.match(incomparable(w40, page), /W40 was saved before label coverage was recorded/);
 assert.match(incomparable({...saved, labelled: 22, videos: 323}, page), /only 7% of videos labelled/);
 assert.match(incomparable({...saved, label_version: LABEL_VERSION - 1}, page), /older Jev label rules/);
 assert.match(incomparable(saved, {...page, days: 7}), /covers 30 days on all platforms/);
 assert.match(incomparable(saved, {...page, platform: 'TikTok'}), /Set the page to match/);
});

test('"Since last week" picks the latest earlier snapshot and gives a reason instead of a change when it does not match', () => {
 const posts = [...many(5, {creative: 'save_these', creativeConfidence: 0.9, views: 4000}), ...many(5, {creative: 'how_to', creativeConfidence: 0.9, views: 1000, creator: 'b'})];
 const page = {days: 30, platform: 'All platforms', labelVersion: LABEL_VERSION};
 const w40 = {week: '2026-W40', saved_at: '2026-10-01T19:45:17.000Z', window_days: 30, watchlist_median: 2500, videos: 10, formats: [{key: 'save_these', videos: 1, median: 4000, ratio: 0.5}]};
 const w41 = snapshotOf(decode(posts), new Date('2026-10-05T15:00:00Z'), 30, LABEL_VERSION);
 // This week's own snapshot is never "last week".
 const thisWeek = {...w41, week: '2026-W42'};
 const legacy = sinceLastWeek([w40], '2026-W41', page);
 assert.equal(legacy.previous, null);
 assert.match(legacy.reason, /W40 was saved before label coverage was recorded/);
 assert.equal(weekDelta(decode(posts), legacy.previous).get('save_these'), null, 'no change is shown against a quarantined week');
 const ok = sinceLastWeek([thisWeek, w41, w40], '2026-W42', page);
 assert.equal(ok.previous.week, '2026-W41');
 assert.equal(ok.reason, null);
 const filtered = sinceLastWeek([thisWeek, w41, w40], '2026-W42', {...page, platform: 'TikTok'});
 assert.equal(filtered.previous, null);
 assert.match(filtered.reason, /Set the page to match/);
 assert.deepEqual(sinceLastWeek([], '2026-W42', page), {previous: null, reason: null});
});

test('A thinly labelled current window is not compared with a fully labelled snapshot', () => {
 const page = {days: 30, platform: 'All platforms', labelVersion: LABEL_VERSION};
 const full = snapshotOf(decode([...many(10, {creative: 'save_these', creativeConfidence: 0.9, views: 9000}), ...many(10, {creative: 'how_to', creativeConfidence: 0.9})]), new Date('2026-10-05T15:00:00Z'), 30, LABEL_VERSION);
 const thin = decode([...many(5, {creative: 'save_these', creativeConfidence: 0.9}), ...many(95, {creative: null})]);
 const r = sinceLastWeek([full], '2026-W42', {...page, videos: thin.videos, labelled: thin.labelled});
 assert.equal(r.previous, null);
 assert.match(r.reason, /only 5% of this window's videos/);
 // With no change to compare, nothing can be flagged as cooling.
 assert.equal(takeaways(thin, weekDelta(thin, r.previous)).moveOn?.reason === 'fading', false);
 const ready = decode([...many(10, {creative: 'save_these', creativeConfidence: 0.9}), ...many(10, {creative: 'how_to', creativeConfidence: 0.9})]);
 assert.equal(sinceLastWeek([full], '2026-W42', {...page, videos: ready.videos, labelled: ready.labelled}).previous.week, full.week);
});

test('The weekly snapshot counts the same 30 studio time calendar days as the page, not a rolling 720 hours', async () => {
 const rows = [stored({published_at: '2026-09-09T13:17:39.000Z'}), stored({published_at: '2026-09-10T04:30:00.000Z'}), stored({published_at: '2026-10-09T11:00:00.000Z'})];
 const db = postsDb(rows);
 // Oct 9 12:00Z: the rolling window reached back to Sep 9 12:00Z; the page starts at Sep 10, studio time.
 await saveWeeklyDecode(db, new Date('2026-10-09T12:00:00Z'));
 assert.equal(db.job(snapshotId('2026-W41', 30)).videos, 2);
});

// ---- Lane BI: "today" and "7 days" looked broken. Reproduced on local D1 2026-10-12 15:00 studio time:
// today had 0 collected videos (the newest was posted the evening before; competitors are scraped in
// the morning), and 7 days had 81 competitor videos of which 54 had a view count and only 5 a current Jev
// label, so no format reached 5 labelled videos and the page showed a blank ranking with no reason.
const facts = (over) => ({days: 7, now: '2026-10-12T19:00:00Z', source: 'competitors', inWindow: 0, unmeasured: 0, result: decode([]), newest: null, jev: null, ...over});

test('Today with nothing collected says why instead of a generic empty page', () => {
 const n = windowNotice(facts({days: 1, newest: '2026-10-11T22:04:20Z'}));
 assert.equal(n.tone, 'empty');
 assert.match(n.title, /No competitor video posted today \(studio time\) has been collected yet/);
 assert.match(n.lines.join(' '), /newest competitor video collected was posted Sun, Oct 11, 6:04/);
 assert.match(n.lines.join(' '), /on your Apify schedule/);
});

test('A window with videos but too few Jev labels explains the coverage instead of showing a blank ranking', () => {
 // The real 7-day window: 54 measured, 5 labelled, 22 without a view count, Jev not configured locally.
 const result = decode([...many(5, {creative: 'how_to', creator: 'b'}), ...many(49, {creative: null})]);
 const n = windowNotice(facts({inWindow: 76, unmeasured: 22, result, jev: {configured: false, newestLabelAt: '2026-10-08T13:54:00Z'}}));
 assert.equal(result.winner.key, 'how_to', 'five labelled videos in one format do rank it');
 assert.equal(n.tone, 'info');
 assert.match(n.title, /Ranked on 5 of 54 videos \(9% labelled by Jev\)/);
 const thin = decode([...many(4, {creative: 'how_to'}), v({creative: 'save_these'}), ...many(49, {creative: null})]);
 const t = windowNotice(facts({inWindow: 76, unmeasured: 22, result: thin, jev: {configured: false, newestLabelAt: null}}));
 assert.equal(t.tone, 'thin');
 assert.match(t.title, /Jev has confidently labelled 5 of 54 competitor videos in the last 7 days \(9%\), so no format can be ranked yet/);
 assert.match(t.lines.join(' '), /not connected here \(no key\)/);
 assert.doesNotMatch(t.lines.join(' '), /TYPESAFE_API_KEY/);
 assert.match(t.lines.join(' '), /22 more videos have no view count yet/);
 assert.doesNotMatch(t.lines.join(' '), /Pick 30 days/, 'not offered when 30 days has no more labelled videos');
 assert.match(windowNotice(facts({inWindow: 76, result: thin, longerSure: 40})).lines.join(' '), /Pick 30 days: it has 40 confidently labelled videos/);
});

test('Decode says what the labeller has really done, scoped to the videos being decoded', () => {
 // 2026-11-13: 33 competitor videos in 7 days, none labelled, the hourly job never ran here, 416 waiting,
 // and the newest competitor label was on a video posted Oct 8 (the newest label overall was on an own post).
 const result = decode(many(33, {creative: null}));
 const n = windowNotice(facts({inWindow: 33, result, jev: {configured: true, lastRunAt: null, backlog: 416, lastError: null}, newestLabelled: '2026-10-08T15:00:00Z', longerSure: 0}));
 const text = n.lines.join(' ');
 assert.match(text, /no recorded run on this database, so 416 videos are waiting for a label/);
 assert.match(text, /newest competitor video Jev has labelled was posted Thu, Oct 8/);
 assert.doesNotMatch(text, /as they arrive|Pick 30 days/);
 assert.match(windowNotice(facts({inWindow: 33, result, jev: {configured: true, lastRunAt: '2026-10-12T17:45:00Z', backlog: 2}})).lines.join(' '), /last ran Mon, Oct 12, 1:45 p\.m\. studio time, so 2 videos are waiting/);
});

test('A fully labelled window with every format under five says so, and a clean ranking needs no notice', () => {
 const small = decode([...many(4, {creative: 'how_to'}), ...many(4, {creative: 'save_these'})]);
 assert.match(windowNotice(facts({inWindow: 8, result: small})).title, /No format has 5 videos in the last 7 days yet/);
 const full = decode([...many(5, {creative: 'how_to'}), ...many(5, {creative: 'save_these', views: 3000})]);
 assert.equal(windowNotice(facts({inWindow: 10, result: full})), null);
 assert.match(windowNotice(facts({inWindow: 3, unmeasured: 3})).title, /3 competitor videos in the last 7 days, none with a view count yet/);
 assert.match(windowNotice(facts({source: 'outside'})).lines[0], /Hot now YouTube search/);
});

test('"New since yesterday" means first collected within the last 24 hours', () => {
 const now = '2026-10-12T19:00:00Z';
 assert.equal(isNew('2026-10-12T08:30:00Z', now), true);
 assert.equal(isNew('2026-10-11T18:59:00Z', now), false);
 assert.equal(isNew(null, now), false);
 assert.equal(isNew('2026-10-13T00:00:00Z', now), false, 'a future time is not new, it is wrong');
});

test('"Since last week" compares the page window with the snapshot of the same window', () => {
 const posts = [...many(5, {creative: 'save_these', views: 4000}), ...many(5, {creative: 'how_to', views: 1000, creator: 'b'})];
 const d = decode(posts);
 const w41w7 = snapshotOf(d, new Date('2026-10-05T15:00:00Z'), 7, LABEL_VERSION);
 const w41w30 = snapshotOf(d, new Date('2026-10-05T15:00:00Z'), 30, LABEL_VERSION);
 assert.deepEqual([...SNAPSHOT_WINDOWS], [7, 30]);
 const page = {platform: 'All platforms', labelVersion: LABEL_VERSION, videos: d.videos, labelled: d.labelled};
 assert.equal(sinceLastWeek([w41w30, w41w7], '2026-W42', {...page, days: 7}).previous.window_days, 7);
 assert.equal(sinceLastWeek([w41w7, w41w30], '2026-W42', {...page, days: 30}).previous.window_days, 30);
 // Today has no snapshot window of its own, so it gets the reason rather than a borrowed change.
 assert.match(sinceLastWeek([w41w30, w41w7], '2026-W42', {...page, days: 1}).reason, /Set the page to match/);
});

test('Each weekly snapshot window is saved under its own id with its own coverage gate', async () => {
 const rows = [stored({published_at: '2026-10-08T12:00:00Z'}), stored({published_at: '2026-10-07T12:00:00Z'}), stored({published_at: '2026-09-20T12:00:00Z', jev: null})];
 const db = postsDb(rows);
 const r = await saveWeeklyDecodes(db, new Date('2026-10-09T15:00:00Z'));
 // 7 days: both videos labelled, saved. 30 days: one of three unlabelled (67%), held back.
 assert.deepEqual(r.results.map(x => [x.days, x.saved]), [[7, true], [30, false]]);
 assert.match(r.reason, /67% of competitor videos in the last 30 days/);
 assert.equal(db.job(snapshotId('2026-W41', 7)).window_days, 7);
 assert.equal(snapshotId('2026-W41', 30), 'decode:week:2026-W41', 'the 30-day id is unchanged, so saved weeks keep comparing');
 // The next tick only tries the window still missing; the saved 7-day one is not computed again.
 const later = await saveWeeklyDecodes(db, new Date('2026-10-09T16:00:00Z'));
 assert.deepEqual(later.results.map(x => x.days), [30]);
});

test('Once every window of the week is saved, an hourly call reads no posts at all', async () => {
 const db = postsDb([stored({published_at: '2026-10-08T12:00:00Z'}), stored({published_at: '2026-10-07T12:00:00Z'})]);
 for (const days of SNAPSHOT_WINDOWS) db.sql.prepare("INSERT INTO daily_jobs (id,status,started_at,detail) VALUES (?,'succeeded','2026-10-05T14:00:00Z','{}')").run(snapshotId('2026-W41', days));
 db.queries.length = 0;
 let read = 0;
 const r = await saveWeeklyDecodes(db, new Date('2026-10-09T15:00:00Z'), {rows: async () => {read++; return [];}});
 assert.deepEqual([r.saved, r.results.length, r.reason, read], [false, 0, undefined, 0]);
 assert.equal(db.queries.filter(q => /FROM posts/.test(q)).length, 0, 'no posts query of any shape');
 assert.equal(db.queries.length, 1, 'one indexed lookup of the week\'s snapshot ids');
});

test('The projected rows hash a post exactly as inputHash does on the parsed post, so no label goes stale', async () => {
 const {readLabelRows} = await import('../lib/label-rows.ts');
 const {needsLabel} = await import('../lib/jev.ts');
 // Every caption key, non-text values that captionOf skips, unicode, tags, a transcript and a fractional duration.
 const shapes = [
  {raw: {caption: 'five sites \u{1F525} café', text: 'x'}, theme_tags: ['ai', 'tools'], transcript: 'spoken \u{1F680} words', duration: 5.1},
  {raw: {caption: {nested: true}, text: '', description: 'from the description', title: 't'}, theme_tags: [], transcript: null, duration: 30},
  {raw: {title: 'only a title'}, theme_tags: Array.from({length: 12}, (_, i) => 'tag' + i), transcript: '', duration: null},
  {raw: [], theme_tags: [], transcript: null, duration: null},
 ];
 const posts = shapes.flatMap(s => {const p = stored({...s, jev: null}); return [{...p, jev: {v: LABEL_VERSION, hash: inputHash(p), creative: 'how_to', creative_confidence: 0.9, niche_fit: 0.9}}, {...p, id: p.id + 'stale', jev: {v: LABEL_VERSION, hash: 'deadbeef', creative: 'how_to', creative_confidence: 0.9, niche_fit: 0.9}}, {...p, id: p.id + 'none'}];});
 const rows = await readLabelRows(postsDb(posts));
 const byId = new Map(posts.map(p => [p.id, p]));
 assert.equal(rows.length, posts.length);
 for (const r of rows) {
  const p = byId.get(r.id);
  assert.equal(r.readable && !r.current, needsLabel(p), r.id);
  assert.equal(inputHash(r), inputHash(p), r.id);
  assert.deepEqual(inputOf(r), inputOf(p), r.id);
 }
});

const page = (over) => renderToStaticMarkup(React.createElement(Decode, {data: {mode: 'fixture', now: '2026-10-12T19:00:00Z', posts: over.all ?? over.posts}, posts: over.posts, days: over.days, platform: 'All platforms', onOpen() {}}));

test('The page shows the explanation, the source switch and the new filter on an empty or thin window', () => {
 const today = page({posts: [], all: [v({publishedAt: '2026-10-11T22:04:20Z'})], days: 1});
 assert.match(today, /No competitor video posted today \(studio time\) has been collected yet/);
 assert.match(today, /aria-label="Video source"/);
 assert.match(today, /Outside.*Watchlist.*Both/s, 'Outside comes first and the watchlist is named as such');
 assert.match(today, /role="switch" aria-checked="false"/, 'the new-since-yesterday filter is a small switch');
 assert.ok(!/aria-label="Topic"/.test(today), 'the topic only matters for outside videos, so the Watchlist view has no topic segments');
 // The window notice is one short pill; its detail is behind an "i", not in a paragraph.
 assert.match(today, /<span class="dc-pill">No competitor video posted today \(studio time\) has been collected yet<\/span><details class="cw-info">/);
 assert.ok(!/class="dc-notice/.test(today) && !/class="cw-page-lede"/.test(today), 'no lede and no stacked notice');
 assert.match(today, /Collected since yesterday/);
 assert.ok(!today.includes('No posts in this window'), 'the generic empty text is replaced by the reason');
 const fresh = [...many(4, {creative: 'how_to', firstSeenAt: '2026-10-12T12:40:00Z'}), ...many(30, {creative: null})];
 const week = page({posts: fresh, days: 7});
 assert.match(week, /Jev has confidently labelled 4 of 34 competitor videos in the last 7 days/);
 assert.match(week, /Collected since yesterday <span class="dc-new">4<\/span>/);
 assert.match(week, /last 7 days/);
 assert.match(week, /Both<small>34<\/small>/, 'Both counts competitor and outside videos, not outside alone');
});

test('The format table lists competitor formats only, never a row of zeros for a format only the owner makes', () => {
 const mixed = [...many(5, {creative: 'how_to'}), ...many(5, {creative: 'save_these', views: 3000}), ...many(3, {creative: 'news_drop', own: true, creator: 'me'})];
 const html = page({posts: mixed, days: 30});
 const table = html.slice(html.indexOf('THE PROOF'), html.indexOf('How much of each creator is in your niche'));
 assert.match(table, /Save these/);
 assert.doesNotMatch(table, /just dropped/, 'an own-only format is not a ranked row');
});

test('Decode opens on 30 days by default, so the Outside picture is never empty on first load (a window the owner picks still sticks)', () => {
 assert.match(readFileSync(new URL('../components/content-workspace/index.tsx', import.meta.url), 'utf8'), /decode:30,/);
});

/* ------------------------------------------------------------------ Any topic */

const O = await import('../lib/content-workspace/decode.ts');
const {ownerScreen} = await import('../lib/jev-deep.ts');
/** An outside video as /api/decode returns it, with Jev's four answers and the screen the server computed from them, the owner's word applied. */
const outsideVideo = (id, answers = {}, over = {}) => {
 const a = {ai_tech: 0.9, english: 0.95, talking_head: 0.9, skit: 0.05, ...answers};
 return {id, source: 'instagram', platform: 'Instagram', creator: 'maker-' + id, title: 't', text: 't', url: null, views: 1000, likes: 50, comments: 1, published_at: '2026-11-14T12:00:00Z', first_seen_at: '2026-11-14T12:00:00Z', thumbnail: null, found_by: 'x', label: null,
  language: 'en', duration: 40, music: false, deep: {...a, owner_relevance: 0.5, hook_type: 'none', hook_confidence: 0.5, dropoff_risk: null, dropoff_confidence: null, screen: ownerScreen(a, over.owner_niche ?? null)}, ...over};
};
const FIXTURE = {
 kept: outsideVideo('kept'),
 // Jev's only objection is that it is not about AI: the video the owner has never seen because the niche screen dropped it.
 aiOnly: outsideVideo('aiOnly', {ai_tech: 0.05}),
 aiUnsure: outsideVideo('aiUnsure', {ai_tech: 0.5}),
 nonEnglish: outsideVideo('nonEnglish', {ai_tech: 0.05, english: 0.04}),
 nobodyTalking: outsideVideo('nobodyTalking', {ai_tech: 0.05, talking_head: 0.1}),
 talkingUnsure: outsideVideo('talkingUnsure', {ai_tech: 0.05, talking_head: 0.5}),
 skit: outsideVideo('skit', {ai_tech: 0.05, skit: 0.9}),
 captionNotEnglish: outsideVideo('captionNotEnglish', {ai_tech: 0.05}, {language: 'es'}),
 tooShort: outsideVideo('tooShort', {ai_tech: 0.05}, {duration: 10}),
 licensedMusic: outsideVideo('licensedMusic', {ai_tech: 0.05}, {music: true}),
 ownerOut: outsideVideo('ownerOut', {ai_tech: 0.05}, {owner_niche: {verdict: 'out', scope: 'video'}}),
 ownerIn: outsideVideo('ownerIn', {ai_tech: 0.05}, {owner_niche: {verdict: 'in', scope: 'video'}}),
 unchecked: outsideVideo('unchecked', {}, {deep: null}),
 unreadable: (() => {const v = outsideVideo('unreadable', {ai_tech: 0.05}); return {...v, deep: {...v.deep, english: null}};})(),
};
const ALL = Object.values(FIXTURE);

test('Niche mode is exactly what it was: the default, the explicit "niche" and a stray argument all read the same, and no count is added', () => {
 for (const v of ALL) {
  assert.equal(O.outsideKept(v, 'niche'), O.outsideKept(v), v.id);
  assert.equal(O.screenVerdict(v, 'niche'), O.screenVerdict(v), v.id);
 }
 // `list.filter(outsideKept)` hands the index in as a second argument; it must not switch the topic on.
 assert.deepEqual(ALL.filter(O.outsideKept).map(v => v.id), ['kept', 'ownerIn']);
 assert.deepEqual(O.outsideCounts(ALL), O.outsideCounts(ALL, 'niche'));
 assert.equal('unreadable' in O.outsideCounts(ALL), false, 'the extra count exists only in "any"');
 assert.deepEqual(O.outsideCounts(ALL), {kept: 2, unsure: 1, dropped: 6, unchecked: 1, language: 1, short: 1, music: 1, owner_out: 1}, 'niche mode counts: the unreadable label and every non-niche drop are plain Jev drops, as before');
 assert.match(O.leftOutLine(O.outsideCounts(ALL), 'today'), /^Outside videos today: 2 kept by Jev and ranked below\. Left out:/);
 assert.equal(O.leftOutLine(O.outsideCounts(ALL), 'today'), O.leftOutLine(O.outsideCounts(ALL), 'today', 'niche'));
});

test('Any topic keeps a video dropped only for failing the niche question, and still drops non-English, nobody talking, skits and the free cuts', () => {
 const kept = id => O.outsideKept(FIXTURE[id], 'any');
 assert.equal(kept('kept'), true);
 assert.equal(kept('aiOnly'), true, 'dropped only for "not about AI or tech": now drawn');
 assert.equal(kept('aiUnsure'), true, 'unsure only about the niche: now drawn');
 assert.equal(kept('nonEnglish'), false, 'a stored English answer of "no" still drops it');
 assert.equal(kept('captionNotEnglish'), false, 'the free language cut still applies');
 assert.equal(kept('nobodyTalking'), false);
 assert.equal(kept('talkingUnsure'), false, 'unsure about someone talking is not kept, as in niche mode');
 assert.equal(kept('skit'), false);
 assert.equal(kept('tooShort'), false);
 assert.equal(kept('licensedMusic'), false);
 assert.equal(kept('ownerOut'), false, 'his own "not my niche" still leaves a video out');
 assert.equal(kept('ownerIn'), true);
 assert.equal(kept('unchecked'), false, 'a video Jev has not been asked about is never guessed');
 assert.equal(kept('unreadable'), false, 'a label with an unreadable answer is left out, not assumed to pass');
 assert.deepEqual(ALL.filter(v => O.outsideKept(v, 'any')).map(v => v.id), ['kept', 'aiOnly', 'aiUnsure', 'ownerIn']);
 // The niche mode drew none of the extra ones.
 assert.deepEqual(ALL.filter(v => O.outsideKept(v, 'niche')).map(v => v.id), ['kept', 'ownerIn']);
});

test('Any topic counts what it leaves out, including the rows it cannot read, and the line says the topic was not checked', () => {
 const c = O.outsideCounts(ALL, 'any');
 assert.deepEqual(c, {kept: 4, unsure: 1, dropped: 3, unchecked: 1, language: 1, short: 1, music: 1, owner_out: 1, unreadable: 1});
 const line = O.leftOutLine(c, 'in the last 7 days', 'any');
 assert.match(line, /^Outside videos in the last 7 days, any topic: 4 kept by every check except the topic and ranked below\./);
 assert.match(line, /1 whose stored answers could not be read/); assert.match(line, /1 you said not your niche/); assert.match(line, /3 dropped by Jev's screen/);
 // A topic is read from the stored answers alone: the topic reading of a deep label never mutates the label it was given.
 const before = JSON.stringify(FIXTURE.aiOnly.deep);
 const under = O.topicDeep(FIXTURE.aiOnly.deep, 'any');
 assert.equal(under.screen.verdict, 'kept'); assert.equal(under.ai_tech, 0.05, "Jev's own number is shown as it was");
 assert.equal(JSON.stringify(FIXTURE.aiOnly.deep), before);
 assert.equal(O.topicDeep(FIXTURE.aiOnly.deep, 'niche'), FIXTURE.aiOnly.deep);
 assert.equal(O.topicDeep({...FIXTURE.aiOnly.deep, skit: undefined}, 'any'), null);
});

test('The page has a toolbar of source, topic, a switch and Teach niche, a closed More, and almost no standing prose', () => {
 const live = renderToStaticMarkup(React.createElement(Decode, {data: {mode: 'live', now: '2026-10-12T19:00:00Z', posts: [v({publishedAt: '2026-10-11T22:04:20Z'})]}, posts: [], days: 7, platform: 'All platforms', onOpen() {}}));
 assert.match(live, /aria-label="Topic"[^>]*><button aria-pressed="true">My niche<\/button><button aria-pressed="false">Any topic<\/button>/, 'My niche is the default topic');
 assert.match(live, /<button type="button" class="cw-button cw-primary dc-teach">(<svg[^>]*>.*?<\/svg>)?Teach niche/, 'Teach niche is the primary button');
 assert.ok(!/class="cw-page-lede"|class="dc-thesis"|dc-scroll-hint|class="dc-note/.test(live), 'the lede, the thesis, the sideways hint and the standing notes are gone');
 // What is left outside the "i" and the "More" fold is labels, numbers and buttons: no run of explanatory sentences.
 const shown = live.replace(/<details class="cw-info">.*?<\/details>/gs, '').replace(/<[^>]+>/g, ' ');
 assert.ok((shown.match(/[a-z)][.!?](\s|$)/g) ?? []).length <= 2, 'visible sentences: ' + shown.replace(/\s+/g, ' ').trim());
 const posts = [...many(5, {creative: 'save_these', views: 4000}), ...many(5, {creative: 'how_to', views: 1000, creator: 'b'})];
 const html = page({posts, days: 30});
 assert.match(html, /<details class="dc-more"><summary>More<\/summary>/, 'More is closed by default (no open attribute)');
 for (const word of ['THE PROOF', 'STOP DOING', 'MOVE ON FROM', 'SINCE LAST WEEK', 'How much of each creator is in your niche']) assert.ok(html.indexOf('<summary>More</summary>') < html.indexOf(word), word + ' is inside More');
 assert.ok(html.indexOf('Videos decoded') > 0 && html.indexOf('Videos decoded') < html.indexOf('<summary>More</summary>'), 'the four numbers sit above More');
 assert.match(html, /<details class="cw-info"><summary aria-label="About the picture"/);
 // The formats that win are bars on the page itself, not in More: a label, a multiple and a bar each, called formats only.
 assert.ok(html.indexOf('Formats that win') > 0 && html.indexOf('Formats that win') < html.indexOf('<summary>More</summary>'), 'the bars sit above More');
 assert.match(html, /class="dc-fbar"/);
});
