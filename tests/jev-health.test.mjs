// Jev must keep labelling when a scrape fails, and say so durably when it cannot. Before this, the
// hourly job reached Jev only after Apify succeeded, a missing key skipped it silently, and every
// failure was a console line nobody reads; the dashboard showed scrape freshness and nothing else.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';
import {LABEL_VERSION, applyJev, inputHash} from '../lib/jev.ts';
import {JEV_HEALTH_ID, labelAndRecord, labelBacklog, nextHealth} from '../lib/jev-labels.ts';
// lib/automation.ts reads the studio time clock from lib/window.ts; the stripped source gets the real one, which reaches no provider.
import * as Win from '../lib/window.ts';
import * as Jobs from '../lib/daily-jobs.ts';
import * as Api from '../lib/apify.ts';

const post = (over = {}) => ({
 id: 'instagram:1', account_id: 'x-Instagram', creator: 'someone', platform: 'Instagram', own: false, example: false,
 published_at: '2026-10-08T12:00:00.000Z', url: null, views: 1000, likes: 10, comments: 1, saves: null,
 hook: null, hook_source: null, transcript: null, transcript_source: null, transcript_segments: [], format_class: 'comment-gate',
 cta_type: null, cta_keyword: null, theme: 'AI tools', theme_tags: [], human_reviewed: false, duration: 30,
 on_screen: null, beats: [], beats_source: null, why: null, sponsored: false, sponsored_reason: null, missing_reason: null,
 baseline: null, baseline_n: 0, views_vs_floor: null, is_outlier: null, observed_at: '2026-10-08T12:00:00.000Z',
 raw: {caption: '5 tools that feel almost illegal to own'}, ...over,
});
const label = (p, over = {}) => ({v: LABEL_VERSION, hash: inputHash(p), model: 'jev-1.13.0', theme_id: 'ai-tools', theme_confidence: 0.9, visual: 'screen', visual_confidence: 0.9, structure: 'list', structure_confidence: 0.9, niche_fit: 0.9, creative: 'save_these', creative_confidence: 0.9, comment_gate: 0.1, input_tokens: 10, labeled_at: '2026-10-08T13:00:00.000Z', ...over});

test('A label asked about older text is stale: ingest cannot re-apply it after the caption changes', () => {
 const p = post();
 const labelled = {...p, jev: label(p)};
 assert.equal(applyJev(labelled).format_class, 'list');
 const edited = {...labelled, raw: {caption: 'my morning routine'}};
 assert.equal(applyJev(edited).format_class, 'comment-gate', 'the old label no longer describes this text');
 assert.equal(applyJev(edited).theme, 'AI tools');
});

/**
 * A D1 stand-in holding posts and daily_jobs rows in SQLite, enough for labelBacklog and the health
 * record. Real SQL, because the labeller reads a json_extract projection (lib/label-rows.ts), not payloads.
 */
function memoryDb(posts) {
 const sql = new DatabaseSync(':memory:');
 sql.exec('CREATE TABLE posts (id text PRIMARY KEY, format_class text, theme text, payload text NOT NULL); CREATE TABLE daily_jobs (id text PRIMARY KEY, status text NOT NULL, started_at text NOT NULL, finished_at text, detail text)');
 for (const p of posts) sql.prepare('INSERT INTO posts (id,payload) VALUES (?,?)').run(p.id, JSON.stringify(p));
 const statement = (q, v) => ({bind(...a) {return statement(q, a);}, async all() {return {results: sql.prepare(q).all(...v)};}, async first() {return sql.prepare(q).get(...v) ?? null;},
  async run() {return this.runSync();}, runSync() {const r = sql.prepare(q).run(...v); return {meta: {changes: Number(r.changes)}};}});
 return {sql, jobs: {get: id => sql.prepare('SELECT status,detail FROM daily_jobs WHERE id=?').get(id)}, prepare: q => statement(q, []), async batch(list) {return list.map(s => s.runSync());}};
}

test('A missing key is recorded as skipped with its reason and the backlog, not silently ignored', async () => {
 const db = memoryDb([post({id: 'a'}), post({id: 'b', raw: {}})]);
 const health = await labelAndRecord(db, {}, new Date('2026-10-09T13:45:00Z'));
 assert.equal(health.last_status, 'skipped');
 assert.match(health.last_error, /TYPESAFE_API_KEY/);
 assert.deepEqual([health.eligible, health.current, health.backlog], [1, 0, 1], 'a post with no text is not eligible');
 assert.equal(db.jobs.get(JEV_HEALTH_ID).status, 'skipped');
});

test('A failure keeps the last success beside it, and a recovery keeps the last error', async () => {
 const db = memoryDb([post()]);
 const ok = {ran: true, labeled: 1, failed: 0, remaining: 0, input_tokens: 10, cost_usd: 0, failures: [], error: null, eligible: 1, current: 0, model: 'jev-1.13.0'};
 const first = nextHealth(null, ok, new Date('2026-10-09T12:45:00Z'));
 assert.deepEqual([first.last_status, first.last_success_at, first.current, first.backlog, first.model], ['succeeded', '2026-10-09T12:45:00.000Z', 1, 0, 'jev-1.13.0']);
 const down = nextHealth(first, {...ok, labeled: 0, failed: 3, remaining: 3, failures: [{id: 'x', error: 'Jev HTTP 401: bad key'}], model: null}, new Date('2026-10-09T13:45:00Z'));
 assert.equal(down.last_status, 'failed');
 assert.match(down.last_error, /3 of 3 posts failed: Jev HTTP 401/);
 assert.equal(down.last_success_at, '2026-10-09T12:45:00.000Z');
 assert.equal(down.model, 'jev-1.13.0');
 const thrown = nextHealth(down, {error: 'D1 read failed'}, new Date('2026-10-09T14:45:00Z'));
 assert.equal(thrown.last_status, 'failed');
 assert.equal(thrown.backlog, 3, 'an unknown run keeps the last known backlog');
 const back = nextHealth(thrown, ok, new Date('2026-10-09T15:45:00Z'));
 assert.equal(back.last_status, 'succeeded');
 assert.equal(back.last_error, 'D1 read failed');
 assert.equal(back.last_error_at, '2026-10-09T14:45:00.000Z');
 // The record round-trips through the database row the dashboard reads.
 await labelAndRecord(db, {TYPESAFE_API_KEY: 'k'}, new Date('2026-10-09T16:45:00Z'), {fetcher: async () => new Response('{"detail":"no"}', {status: 401})});
 const stored = JSON.parse(db.jobs.get(JEV_HEALTH_ID).detail);
 assert.equal(stored.last_status, 'failed');
 assert.match(stored.last_error, /401/);
 assert.ok(!stored.last_error.includes('Bearer'), 'the key never enters the record');
});

test('labelBacklog reports coverage even when it has nothing to do', async () => {
 const p = post();
 const r = await labelBacklog(memoryDb([{...p, jev: label(p)}]), {TYPESAFE_API_KEY: 'k'}, {fetcher: () => {throw new Error('must not call Jev');}});
 assert.deepEqual([r.ran, r.eligible, r.current, r.remaining], [true, 1, 1, 0]);
});

// The real scheduler with inert dependencies, as in tests/release-safety.test.mjs.
const source = stripTypeScriptTypes(readFileSync(new URL('../lib/automation.ts', import.meta.url), 'utf8')).replace(/^import .*;$/gm, '').replace(/export /g, '');
function scheduler(syncApify) {
 const calls = [];
 const db = {prepare() {return {bind() {return {async run() {}, async first() {return null;}};}};}};
 const context = {Intl, Date, Number, Error, JSON, AbortSignal, console,zoneDay:Win.zoneDay,zoneHour:Win.zoneHour,zoneWeekday:Win.zoneWeekday,remakeAndRecord:async()=>null,formatsTick:async()=>null,claimJob:Jobs.claimJob,taskInput:Api.taskInput,putTaskInput:Api.putTaskInput,
  syncApify: async () => {calls.push('apify'); return syncApify();},
  labelAndRecord: async () => {calls.push('jev'); return null;}, labelRowsOnce: () => async () => [], recheckSponsorship: async () => null,
  refreshAndRecord: async () => null,
  youtubeAndRecord: async () => null,
  transcribeOutliers: async () => {calls.push('transcripts');}, runDiscovery: async () => ({}), listCompetitors: async () => [],
  buildWatchlist: () => new Set(), accounts: [], sourceConfigs: [], storedSponsorship: () => null, sponsorSignal: () => ({}),
  beatsFromSegments: () => [], dayKey: () => '2026-10-09', isPaidFrozen: () => false, freezeUntilOf: () => null,
  saveWeeklyDecode: async () => ({saved: false}), decodeOutsideTick: async () => null, saveWeeklyDecodes: async () => ({saved: false, results: []}), fetch: () => {throw new Error('Unexpected provider request');},
  // lib/new-formats.ts cronMayBuy: only the deployed Worker buys.
  cronMayBuy: env => env.APP_ENV === 'production'};
 vm.createContext(context); vm.runInContext(source, context);
 return {calls, run: () => context.scheduledCollection(db, {TRANSCRIPTS_ENABLED: '1', APP_ENV: 'production'}, new Date('2026-10-09T13:45:00Z'))};
}

test('An Apify failure, returned or thrown, still lets Jev label the stored posts before the error surfaces', async () => {
 const returned = scheduler(() => ({error: 'Apify token rejected'}));
 await assert.rejects(returned.run(), /Apify token rejected/);
 assert.deepEqual(returned.calls, ['apify', 'jev']);
 const thrown = scheduler(() => {throw new Error('network down');});
 await assert.rejects(thrown.run(), /network down/);
 assert.deepEqual(thrown.calls, ['apify', 'jev']);
 const fine = scheduler(() => ({imported: 3}));
 assert.equal((await fine.run()).imported, 3);
 assert.deepEqual(fine.calls, ['apify', 'jev', 'transcripts'], 'labels still come before a transcript is bought');
});

test('The secrets script pushes TYPESAFE_API_KEY when present and only warns when it is absent', () => {
 const script = readFileSync(new URL('../scripts/deploy-secrets.mjs', import.meta.url), 'utf8');
 // OPTIONAL also lists AGENT_API_KEY since the agent Access setup (82382f7); the point here is that Jev's key is in it.
 assert.match(script, /const OPTIONAL = \[[^\]]*'TYPESAFE_API_KEY'[^\]]*\]/);
 assert.match(script, /\.\.\.OPTIONAL\]/);
 assert.match(script, /!OPTIONAL\.includes\(n\)/);
});

test('Overview words a failed, a skipped, an unrecorded and a healthy Jev differently', async () => {
 const {createServer} = await import('vite');
 const {fileURLToPath} = await import('node:url');
 const root = fileURLToPath(new URL('..', import.meta.url));
 const vite = await createServer({appType: 'custom', configFile: false, cacheDir: 'node_modules/.vite-test', root, resolve: {alias: {'@': root}}, server: {middlewareMode: true, hmr: false, ws: false}});
 try {
  const {jevLine} = await vite.ssrLoadModule('/components/content-workspace/panels.tsx');
  const now = Date.parse('2026-10-09T19:00:00Z');
  const base = {configured: true, eligible: 1292, current: 1273, backlog: 19, newestLabelAt: '2026-10-08T10:15:00.000Z', labelVersion: LABEL_VERSION, lastRunAt: null, lastStatus: null, lastSuccessAt: null, lastError: null, lastErrorAt: null, model: 'jev-1.13.0'};
  assert.match(jevLine(base, now), /1,273 of 1,292 posts current, 19 waiting · newest label Thu Oct 8, 6:15 AM studio time \(jev-1\.13\.0\) · no hourly run recorded yet/);
  assert.match(jevLine({...base, configured: false}, now), /not connected here \(no AI labeller key\)/);
  assert.doesNotMatch(jevLine({...base, configured: false}, now), /TYPESAFE_API_KEY/, 'no environment variable name on screen');
  assert.match(jevLine({...base, lastRunAt: '2026-10-09T17:45:00Z', lastStatus: 'failed', lastError: 'Jev HTTP 401', lastSuccessAt: '2026-10-08T13:45:00Z'}, now), /failed: Jev HTTP 401; last success Thu Oct 8/);
  assert.match(jevLine({...base, lastRunAt: '2026-10-09T17:45:00Z', lastStatus: 'skipped', lastError: 'Missing TYPESAFE_API_KEY'}, now), /skipped: Missing the AI labeller key/);
  // Given up shows only as a known positive count: absent, null and zero say nothing rather than claim a zero.
  assert.match(jevLine({...base, givenUp: 3}, now), /^AI labels \(Jev\): 1,273 of 1,292 posts current, 19 waiting, 3 given up after repeated bad answers · newest/);
  for (const givenUp of [undefined, null, 0]) assert.doesNotMatch(jevLine({...base, givenUp}, now), /given up/);
  assert.match(jevLine({...base, lastRunAt: '2026-10-09T17:45:00Z', lastStatus: 'succeeded'}, now), /last hourly run today, 1:45 PM studio time \(Fri Oct 9\) succeeded/);
 } finally {await vite.close();}
});

test('One success among 39 failures is partial: it keeps the last full success and shows its error and counts', async () => {
 const ok = {ran: true, labeled: 40, failed: 0, remaining: 0, input_tokens: 10, cost_usd: 0, failures: [], error: null, eligible: 40, current: 0, model: 'jev-1.13.0'};
 const clean = nextHealth(null, ok, new Date('2026-10-09T11:45:00Z'));
 const partial = nextHealth(clean, {...ok, labeled: 1, failed: 39, remaining: 39, failures: [{id: 'x', error: 'Jev HTTP 500: busy'}]}, new Date('2026-10-09T12:45:00Z'));
 assert.equal(partial.last_status, 'partial');
 assert.equal(partial.last_success_at, '2026-10-09T11:45:00.000Z', 'a partial run does not advance the last full success');
 assert.match(partial.last_error, /39 of 40 posts failed: Jev HTTP 500/);
 assert.deepEqual([partial.labeled_last_run, partial.failed_last_run], [1, 39]);
 const {createServer} = await import('vite');
 const {fileURLToPath} = await import('node:url');
 const root = fileURLToPath(new URL('..', import.meta.url));
 const vite = await createServer({appType: 'custom', configFile: false, cacheDir: 'node_modules/.vite-test', root, resolve: {alias: {'@': root}}, server: {middlewareMode: true, hmr: false, ws: false}});
 try {
  const {jevLine} = await vite.ssrLoadModule('/components/content-workspace/panels.tsx');
  const line = jevLine({configured: true, eligible: 40, current: 1, backlog: 39, newestLabelAt: '2026-10-09T12:45:00Z', labelVersion: LABEL_VERSION, lastRunAt: '2026-10-09T12:45:00Z', lastStatus: 'partial', lastSuccessAt: partial.last_success_at, lastError: partial.last_error, lastErrorAt: '2026-10-09T12:45:00Z', model: 'jev-1.13.0', labeledLastRun: 1, failedLastRun: 39}, Date.parse('2026-10-09T13:00:00Z'));
  assert.match(line, /partly failed: 1 labelled, 39 failed \(39 of 40 posts failed: Jev HTTP 500: busy\); last full success today, 7:45 AM/);
 } finally {await vite.close();}
});
