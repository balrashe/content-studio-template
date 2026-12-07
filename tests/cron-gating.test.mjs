// The hourly cron's gating, with the real lib/automation.ts loaded as a module (not a type-stripped copy run in a vm with a
// hand-written list of stubbed globals): its imports of the paid and slow steps are swapped for counting stand-ins by a resolve hook,
// everything free it owns (the studio time clock, daily_jobs, the frozen note) is real, and the database is the real migrations in memory.
// A new dependency of scheduledCollection needs no edit here; only a new paid step needs a stand-in, and the test fails loudly if
// one is missing because the module will not import.
//
// What this pins: at 09:45 studio time the sync runs and, only with TRANSCRIPTS_ENABLED exactly "1" and no freeze, one transcript run
// is started; before 08:00 none is; a frozen account makes no reservation attempt and notes the day once; an Apify failure does not
// stop the free steps before it, nor the failure from being thrown; and no provider is ever fetched from this module's own code.
import assert from 'node:assert/strict';
import test from 'node:test';
import {existsSync, readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';
import {database} from './fixtures/post-world.mjs';

// Every import of lib/automation.ts that reaches a paid, slow or model-backed step, and the names it takes from it.
const STUBBED = {
 './sync': ['syncApify'], './transcripts': ['storedSponsorship', 'transcribeOutliers'], './beats': ['beatsFromSegments'], './sponsored': ['sponsorSignal'],
 './outside-posts': ['buildWatchlist'], './model': ['accounts', 'retiredCreators'], './source-config': ['sourceConfigs'], './competitors': ['listCompetitors'],
 './apify-budget': ['isPaidFrozen', 'freezeUntilOf'], './jev-labels': ['labelAndRecord'], './label-rows': ['labelRowsOnce'], './decode-weekly': ['saveWeeklyDecodes'],
 './decode-outside': ['decodeOutsideTick', 'outsideReserve', 'readKnownPosts'], './oneup': ['syncOneUp'], './ugc': ['syncUgc'], './hot-now': ['refreshAndRecord'],
 './youtube-search': ['youtubeAndRecord'], './jev-remake': ['remakeAndRecord'], './new-formats': ['formatsTick', 'cronMayBuy'],
};
const VALUES = new Set(['accounts', 'retiredCreators', 'sourceConfigs']);
const stubUrl = names => 'data:text/javascript,' + encodeURIComponent(names.map(n => VALUES.has(n) ? `export const ${n}=globalThis.__cron.${n};` : `export const ${n}=(...a)=>globalThis.__cron.${n}(...a);`).join('\n'));

registerHooks({
 resolve(specifier, context, next) {
  if (context.parentURL?.endsWith('/lib/automation.ts') && STUBBED[specifier]) return {url: stubUrl(STUBBED[specifier]), shortCircuit: true};
  if (specifier.startsWith('.') && context.parentURL) {const url = new URL(specifier, context.parentURL); if (existsSync(fileURLToPath(url) + '.ts')) return next(url.href + '.ts', context);}
  return next(specifier, context);
 },
 load(url, context, next) {
  if (url.endsWith('.json') && url.includes('/config/')) return {format: 'module', source: 'export default ' + readFileSync(new URL(url), 'utf8'), shortCircuit: true};
  return next(url, context);
 },
});

// One mutable table of stand-ins: each scenario resets it, so counts never leak between tests.
let calls, frozen, apifyResult;
const names = [...new Set(Object.values(STUBBED).flat())];
globalThis.__cron = new Proxy({}, {get: (_t, name) => name === 'accounts' || name === 'retiredCreators' || name === 'sourceConfigs' ? [] : (...args) => handlers[name](...args)});
const handlers = {};
const count = name => (...args) => {calls[name] = (calls[name] ?? 0) + 1; calls.last[name] = args; calls.order.push(name); return undefined;};
for (const n of names) handlers[n] = count(n);
const reset = ({isFrozen = false, apify = {imported: 7}} = {}) => {
 calls = {last: {}, order: []}; frozen = isFrozen; apifyResult = apify;
 for (const n of names) handlers[n] = count(n);
 handlers.syncApify = async (...args) => {count('syncApify')(...args); if (apifyResult instanceof Error) throw apifyResult; return apifyResult;};
 handlers.isPaidFrozen = () => frozen;
 handlers.freezeUntilOf = () => '2026-10-06T00:00:00Z';
 handlers.labelRowsOnce = () => async () => [];
 handlers.saveWeeklyDecodes = async (...args) => {count('saveWeeklyDecodes')(...args); return {saved: false, results: []};};
 handlers.listCompetitors = async () => [];
 handlers.buildWatchlist = () => new Set();
 handlers.beatsFromSegments = () => [];
 handlers.sponsorSignal = () => ({});
 handlers.storedSponsorship = () => null;
 // The real rule (lib/new-formats.ts cronMayBuy, pinned in tests/formats-instagram.test.mjs): only the deployed Worker buys.
 handlers.cronMayBuy = env => env.APP_ENV === 'production';
};
reset();
// The real module, loaded after the hooks and the stand-in table exist.
const {scheduledCollection} = await import('../lib/automation.ts');

const realFetch = globalThis.fetch;
const realConsole = {log: console.log, error: console.error};
let fetched;
// The deployed Worker unless a test says otherwise: lib/automation.ts buys transcripts only there (cronMayBuy).
const run = async (utc, vars, {expectThrow = false} = {}) => {
 const env = {APP_ENV: 'production', ...vars};
 const d = database();
 fetched = [];
 globalThis.fetch = async url => {fetched.push(String(url)); throw new Error('Unexpected provider request: ' + url);};
 console.log = console.error = () => {};
 try {
  let result, error = null;
  try {result = await scheduledCollection(d.db, env, new Date(utc));} catch (e) {error = e;}
  if (!expectThrow) assert.equal(error, null, 'the tick should not throw: ' + error?.message);
  return {result, error, calls, d};
 } finally {globalThis.fetch = realFetch; Object.assign(console, realConsole);}
};
const jobs = d => d.sql.prepare('SELECT id,status FROM daily_jobs ORDER BY id').all().map(r => ({...r}));

// 2026-09-11 13:45Z is 09:45 in studio time (EDT); 12:45Z is 08:45; 10:45Z is 06:45.
test('09:45 studio time with TRANSCRIPTS_ENABLED "1": the sync runs, one transcript run starts for the recent window, and no provider is fetched by the scheduler itself', async () => {
 reset();
 const {result, calls: c} = await run('2026-09-11T13:45:00Z', {TRANSCRIPTS_ENABLED: '1'});
 assert.equal(result.imported, 7);
 assert.equal(c.syncApify, 1); assert.equal(c.transcribeOutliers, 1);
 const [, , options] = c.last.transcribeOutliers;
 assert.equal(options.claimedFirst, true, 'the cron asks for the day\'s claim before reading any post');
 assert.equal(options.recentDays, 7);
 assert.equal(c.listCompetitors ?? 0, 0, 'the watchlist is read lazily, only by the steps that need it');
 for (const free of ['labelAndRecord', 'refreshAndRecord', 'youtubeAndRecord', 'decodeOutsideTick', 'remakeAndRecord', 'formatsTick']) assert.equal(c[free], 1, free + ' runs every tick');
 assert.equal(c.saveWeeklyDecodes ?? 0, 0, 'the weekly Decode snapshot waits for 10:00');
 assert.deepEqual(fetched, []);
});

test('TRANSCRIPTS_ENABLED other than exactly "1" starts no transcript run, and neither does an old DISCOVERY_ENABLED binding', async () => {
 for (const env of [{}, {TRANSCRIPTS_ENABLED: '0'}, {TRANSCRIPTS_ENABLED: 'true'}, {TRANSCRIPTS_ENABLED: ' 1'}, {DISCOVERY_ENABLED: '1'}]) {
  reset();
  const {calls: c} = await run('2026-09-11T13:45:00Z', env);
  assert.equal(c.syncApify, 1, JSON.stringify(env)); assert.equal(c.transcribeOutliers ?? 0, 0, JSON.stringify(env));
 }
});

test('TRANSCRIPTS_ENABLED "1" buys a transcript run only on the deployed Worker: a local, unset or unknown APP_ENV buys none, and every free step still runs', async () => {
 for (const APP_ENV of ['development', undefined, 'staging', 'Production', '']) {
  reset();
  const {calls: c} = await run('2026-09-11T13:45:00Z', {TRANSCRIPTS_ENABLED: '1', APP_ENV});
  assert.equal(c.transcribeOutliers ?? 0, 0, 'APP_ENV ' + JSON.stringify(APP_ENV));
  assert.equal(c.syncApify, 1); for (const free of ['labelAndRecord', 'refreshAndRecord', 'youtubeAndRecord', 'decodeOutsideTick', 'remakeAndRecord', 'formatsTick']) assert.equal(c[free], 1, free);
 }
 reset();
 assert.equal((await run('2026-09-11T13:45:00Z', {TRANSCRIPTS_ENABLED: '1', APP_ENV: 'production'})).calls.transcribeOutliers, 1);
});

test('the transcript run waits for 08:00 studio time: 06:45 starts none, 08:45 starts one', async () => {
 reset();
 assert.equal((await run('2026-09-11T10:45:00Z', {TRANSCRIPTS_ENABLED: '1'})).calls.transcribeOutliers ?? 0, 0);
 reset();
 assert.equal((await run('2026-09-11T12:45:00Z', {TRANSCRIPTS_ENABLED: '1'})).calls.transcribeOutliers, 1);
 // The same clock in winter: 13:45Z is 08:45 in studio time (EST), still inside the window, and 12:45Z is 07:45, outside it.
 reset();
 assert.equal((await run('2026-12-11T13:45:00Z', {TRANSCRIPTS_ENABLED: '1'})).calls.transcribeOutliers, 1);
 reset();
 assert.equal((await run('2026-12-11T12:45:00Z', {TRANSCRIPTS_ENABLED: '1'})).calls.transcribeOutliers ?? 0, 0);
});

test('a frozen account makes no transcript attempt, the free sync still runs, and the day is noted exactly once', async () => {
 reset({isFrozen: true});
 const first = await run('2026-09-11T13:45:00Z', {TRANSCRIPTS_ENABLED: '1'});
 assert.equal(first.result.imported, 7, 'the free sync runs while frozen');
 assert.equal(first.calls.transcribeOutliers ?? 0, 0);
 assert.deepEqual(jobs(first.d).filter(j => j.id.startsWith('apify:frozen:')).map(j => j.status), ['skipped']);
 // Another tick the same day, on the same database, adds nothing.
 const again = await scheduledCollection(first.d.db, {TRANSCRIPTS_ENABLED: '1'}, new Date('2026-09-11T14:45:00Z'));
 assert.equal(again.imported, 7);
 assert.equal(jobs(first.d).filter(j => j.id.startsWith('apify:frozen:')).length, 1, 'one note a day, not one per hour');
 assert.equal(calls.transcribeOutliers ?? 0, 0);
});

test('an Apify failure still lets every free step run, still throws afterwards, and starts no transcript run', async () => {
 reset({apify: new Error('Apify rejected the key')});
 const {error, calls: c} = await run('2026-09-11T13:45:00Z', {TRANSCRIPTS_ENABLED: '1'}, {expectThrow: true});
 assert.equal(error?.message, 'Apify rejected the key');
 for (const free of ['labelAndRecord', 'refreshAndRecord', 'youtubeAndRecord', 'decodeOutsideTick', 'remakeAndRecord', 'formatsTick']) assert.equal(c[free], 1, free + ' ran before the failure was raised');
 assert.equal(c.transcribeOutliers ?? 0, 0);
 reset({apify: {imported: 0, error: 'Missing APIFY_TOKEN'}});
 const soft = await run('2026-09-11T13:45:00Z', {TRANSCRIPTS_ENABLED: '1'}, {expectThrow: true});
 assert.equal(soft.error?.message, 'Missing APIFY_TOKEN', 'a returned error is thrown too');
 assert.equal(soft.calls.transcribeOutliers ?? 0, 0);
});

test('the steps run in the order their comments promise, and share one set of rows and one budget', async () => {
 reset();
 const {calls: c} = await run('2026-09-11T13:45:00Z', {TRANSCRIPTS_ENABLED: '1'});
 const at = name => c.order.indexOf(name);
 const sequence = ['syncApify', 'labelAndRecord', 'refreshAndRecord', 'youtubeAndRecord', 'decodeOutsideTick', 'remakeAndRecord', 'formatsTick', 'transcribeOutliers'];
 assert.deepEqual(c.order.filter(n => sequence.includes(n)), sequence, 'sync first, free steps in turn, the paid transcript run last');
 assert.ok(at('syncApify') < at('labelAndRecord'), 'labels read what the sync just wrote');
 // The labeller and the remake pass read the same rows, loaded at most once for the tick; the outside pass and the remake pass share one time budget.
 assert.equal(c.last.labelAndRecord[3].rows, c.last.remakeAndRecord[3].rows);
 assert.equal(c.last.decodeOutsideTick[3].signal, c.last.remakeAndRecord[3].signal);
 assert.ok(c.last.decodeOutsideTick[3].signal instanceof AbortSignal);
});

test('the weekly Decode snapshot is tried from 10:00 studio time, once per tick, and never before', async () => {
 reset();
 assert.equal((await run('2026-09-11T14:45:00Z', {})).calls.saveWeeklyDecodes, 1, '10:45 studio time');
 reset();
 assert.equal((await run('2026-09-11T13:45:00Z', {})).calls.saveWeeklyDecodes ?? 0, 0, '09:45 studio time');
});

test('OneUp is read only with a key, once per eight-hour slot, and its failure never stops the tick', async () => {
 reset();
 handlers.syncOneUp = async () => {count('syncOneUp')(); return {error: null, imported: 3, runs: [{account_id: 'a', status: 'succeeded', reason: null, posts_count: 3}]};};
 handlers.syncUgc = async () => {count('syncUgc')(); return {error: null, accounts: []};};
 const noKey = await run('2026-09-11T13:45:00Z', {});
 assert.equal((noKey.calls.syncOneUp ?? 0) + (noKey.calls.syncUgc ?? 0), 0, 'no OneUp key, no read');
 const withKey = await run('2026-09-11T13:45:00Z', {ONEUP_API_KEY: 'k'});
 assert.equal(withKey.calls.syncOneUp, 1); assert.equal(withKey.calls.syncUgc, 1);
 const slot = jobs(withKey.d).filter(j => /^(oneup|ugc):/.test(j.id));
 assert.deepEqual(slot.map(j => j.status), ['succeeded', 'succeeded']);
 // The same slot again on the same database reads nothing; a failure is recorded, not thrown.
 await scheduledCollection(withKey.d.db, {ONEUP_API_KEY: 'k'}, new Date('2026-09-11T14:45:00Z'));
 assert.equal(calls.syncOneUp, 1, 'the slot is already done');
 handlers.syncOneUp = async () => {throw new Error('OneUp is down');};
 console.error = () => {};
 try {await scheduledCollection(withKey.d.db, {ONEUP_API_KEY: 'k'}, new Date('2026-09-11T22:45:00Z'));} finally {console.error = realConsole.error;}
 assert.ok(jobs(withKey.d).some(j => j.status === 'failed' && j.id.startsWith('oneup:')), 'the outage is a failed row, not a thrown error');
});
