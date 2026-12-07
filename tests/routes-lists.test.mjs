// Success paths of the list routes the pages read: /api/formats (GET, dismiss, film, bad action, a sweep with no key), /api/hot (GET),
// /api/competitors (add, duplicate, wrong platform, patch) and /api/decode (the weekly snapshot, twice).
// Each is called as a real route on a seeded in-memory D1. No network and no spend: fetch throws and is counted, so
// "a sweep with no key" and "add_to_task:false" are proved to start nothing.
import assert from 'node:assert/strict';
import test, {after, beforeEach, afterEach, mock} from 'node:test';
import {routeHarness} from './fixtures/route-harness.mjs';
import {database, seedDb, world, now as worldNow} from './fixtures/post-world.mjs';

const h = await routeHarness();
after(h.close);
const {env, asDev, route} = h;
const jev = await h.load('/lib/jev.ts');

const realFetch = globalThis.fetch;
const realConsole = {log: console.log, error: console.error, warn: console.warn};
let fetched;
beforeEach(() => {
 fetched = [];
 for (const k of ['log', 'error', 'warn']) console[k] = () => {};
 globalThis.fetch = async url => {fetched.push(String(url)); throw new Error('network disabled in tests: ' + new URL(String(url)).host);};
});
afterEach(() => {Object.assign(console, realConsole); globalThis.fetch = realFetch; mock.timers.reset();});

const call = async (module, method, path, body) => {const res = await (await route(module))[method](h.dev(path, method, body)); return {res, body: await res.json()};};
const hoursAgo = n => new Date(Date.now() - n * 3600000).toISOString();

/* ------------------------------------------------------------------ New formats */

const sweptVideo = (id, over = {}) => ({id, url: 'https://www.youtube.com/shorts/' + id, title: 'Title ' + id, description: null, channel_id: 'UC' + id, channel: 'Channel ' + id, published_at: hoursAgo(24), views: 200000, comments: null, duration: 40, thumbnail: null, query: 'ai tools', first_seen_at: hoursAgo(1), last_seen_at: hoursAgo(1), account: null, ...over});
const storeVideo = (d, v) => d.sql.prepare('INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?)').run('formats:video:' + v.id, 'h', JSON.stringify(v), new Date().toISOString());

test('POST /api/formats: dismiss takes a video off the list, film saves it through the film-list rules, and unknown or malformed requests are 400 or 404', async () => {
 asDev(); const d = database(); env.DB = d.db;
 storeVideo(d, sweptVideo('bigvid01')); storeVideo(d, sweptVideo('bigvid02'));
 const ids = async () => (await call('formats', 'GET', '/api/formats')).body.videos.map(v => v.id).sort();
 assert.deepEqual(await ids(), ['bigvid01', 'bigvid02']);
 const dismissed = await call('formats', 'POST', '/api/formats', {action: 'dismiss', id: 'bigvid01'});
 assert.equal(dismissed.res.status, 200); assert.equal(dismissed.body.ok, true);
 assert.deepEqual(await ids(), ['bigvid02'], 'the dismissed video is gone from the next GET');
 const film = await call('formats', 'POST', '/api/formats', {action: 'film', id: 'bigvid02'});
 assert.equal(film.res.status, 200); assert.equal(film.body.post_id, 'youtube:bigvid02');
 assert.deepEqual(d.sql.prepare('SELECT post_id,status FROM remake_queue').all().map(r => ({...r})), [{post_id: 'youtube:bigvid02', status: 'saved'}]);
 assert.equal(d.sql.prepare("SELECT status FROM link_lookups WHERE id='yt:bigvid02'").get().status, 'done', 'stored as a finished lookup, free: nothing was bought');
 const gone = await call('formats', 'POST', '/api/formats', {action: 'film', id: 'neverseen1'});
 assert.equal(gone.res.status, 404); assert.equal(gone.body.code, 'not_found');
 for (const body of [{action: 'dismiss'}, {action: 'film', id: 'a b'}, {action: 'dismiss', id: 7}]) {
  const bad = await call('formats', 'POST', '/api/formats', body);
  assert.equal(bad.res.status, 400, JSON.stringify(body)); assert.equal(bad.body.code, 'invalid_request');
 }
 const unknown = await call('formats', 'POST', '/api/formats', {action: 'nope'});
 assert.equal(unknown.res.status, 400); assert.equal(unknown.body.error, 'Unknown action.');
 assert.deepEqual(fetched, []);
});

test('POST /api/formats: a sweep with no YouTube key is a 200 that says why and fetches nothing; a wrong Instagram quote is a 409 before anything is bought', async () => {
 asDev({APIFY_TOKEN: 'test-token'}); env.DB = database().db;
 const sweep = await call('formats', 'POST', '/api/formats', {action: 'sweep'});
 assert.equal(sweep.res.status, 200); assert.equal(sweep.body.error, null);
 assert.equal(sweep.body.health.last_attempt.status, 'skipped');
 assert.equal(sweep.body.health.last_attempt.reason, 'No YouTube key is connected, so nothing was swept. Settings & sources has the details.');
 assert.doesNotMatch(sweep.body.health.last_attempt.reason, /YOUTUBE_API_KEY/, 'plain words, not a variable name');
 assert.deepEqual(fetched, [], 'no key, no request to any provider');
 const bare = await call('formats', 'POST', '/api/formats');
 assert.equal(bare.res.status, 200, 'no body at all is the default sweep');
 const quote = await call('formats', 'POST', '/api/formats', {action: 'sweep', instagram_max_usd: 0.000001});
 assert.equal(quote.res.status, 409); assert.equal(quote.body.code, 'quote_changed'); assert.match(quote.body.error, /Nothing was swept or charged/);
 assert.deepEqual(fetched, []);
});

/* ------------------------------------------------------------------ Hot now */

const hotItem = (id, source, over = {}) => ({id, source, channel: source === 'hn' ? 'Hacker News front page' : 'r/netsec', title: 'Story ' + id, url: 'https://example.com/' + id, discussion_url: null, publisher: null, snippet: null, published_at: hoursAgo(3), score: 120, comments: 14, rank: 1, of: 30, ...over});

test('GET /api/hot sends every stored source, keeps an unscored item at score null (not 0), and carries no key value', async () => {
 const secrets = {TYPESAFE_API_KEY: 'SECRET-JEV-KEY', YOUTUBE_API_KEY: 'SECRET-YT-KEY', APIFY_TOKEN: 'SECRET-APIFY-TOKEN', ANTHROPIC_API_KEY: 'SECRET-CLAUDE-KEY'};
 asDev(secrets); const d = seedDb(world()); env.DB = d.db;
 const put = (item, jevJson = null) => d.sql.prepare("INSERT INTO hot_items (id,source,published_at,first_seen_at,fetched_at,velocity,payload,jev) VALUES (?,?,?,?,?,NULL,?,?)").run(item.id, item.source, item.published_at, hoursAgo(3), hoursAgo(1), JSON.stringify(item), jevJson);
 put(hotItem('hn:1', 'hn', {score: 300}));
 put(hotItem('rd:1', 'reddit', {score: null, comments: null}));
 put(hotItem('hn:old', 'hn', {published_at: hoursAgo(24 * 20)}));
 const {res, body} = await call('hot', 'GET', '/api/hot');
 assert.equal(res.status, 200); assert.equal(res.headers.get('cache-control'), 'no-store'); assert.equal(body.error, null);
 const byId = Object.fromEntries(body.items.map(i => [i.id, i]));
 assert.deepEqual(Object.keys(byId).sort(), ['hn:1', 'rd:1'], 'both sources are sent; the 20-day-old story is outside the 7-day window');
 assert.equal(byId['rd:1'].score, null, 'an unscored item is unknown, not zero');
 assert.equal(byId['rd:1'].comments, null);
 assert.equal(byId['rd:1'].fit, null, 'an item Jev has not scored has no fit, not a fit of 0');
 assert.equal(byId['hn:1'].score, 300);
 assert.match(byId['rd:1'].why, /^#1 of 30 on r\/netsec's hot list at the last refresh/, 'with no points the sentence uses the feed position, not a zero');
 assert.equal(body.jev_configured, true); assert.equal(body.youtube.configured, true);
 assert.ok(Array.isArray(body.blowing) && Array.isArray(body.viral));
 for (const value of Object.values(secrets)) assert.ok(!JSON.stringify(body).includes(value), 'a key value reached the browser');
 assert.deepEqual(fetched, [], 'reading Hot now never fetches');
 // With nothing configured the page says the key is missing and where to fix it, in words rather than the variable name, and still no value.
 asDev(); env.DB = d.db;
 const bare = await call('hot', 'GET', '/api/hot');
 assert.equal(bare.body.jev_configured, false); assert.equal(bare.body.youtube.configured, false);
 assert.match(bare.body.youtube.message, /YouTube key.*Settings & sources/); assert.doesNotMatch(bare.body.youtube.message, /YOUTUBE_API_KEY/);
});

/* ------------------------------------------------------------------ Competitors */

test('POST /api/competitors with add_to_task false: a new handle is stored and listed, the same handle again is a 409 with the reason, a wrong-platform link is a 400, and nothing is fetched', async () => {
 asDev(); const d = database(); env.DB = d.db;
 const add = await call('competitors', 'POST', '/api/competitors', {profile: 'https://www.instagram.com/somecreator/', platform: 'Instagram', tier: 2, add_to_task: false});
 assert.equal(add.res.status, 201); assert.equal(add.body.ok, true);
 assert.equal(add.body.account_id, 'somecreator-Instagram'); assert.equal(add.body.handle, 'somecreator');
 assert.equal(add.body.task.in_task, false); assert.match(add.body.task.note, /Not added to the shared Apify task/);
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM competitors').get().n, 1);
 assert.match(d.sql.prepare("SELECT reason FROM scrape_runs WHERE account_id='somecreator-Instagram'").get().reason, /Not yet collected/);
 const list = await call('competitors', 'GET', '/api/competitors');
 assert.ok(list.body.competitors.some(c => c.account_id === 'somecreator-Instagram' && c.enabled === true));
 const again = await call('competitors', 'POST', '/api/competitors', {profile: '@SomeCreator', platform: 'Instagram', add_to_task: false});
 assert.equal(again.res.status, 409); assert.equal(again.body.code, 'duplicate'); assert.ok(again.body.error.length > 10, 'a readable reason: ' + again.body.error);
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM competitors').get().n, 1, 'the duplicate was not stored');
 const wrong = await call('competitors', 'POST', '/api/competitors', {profile: 'https://www.tiktok.com/@other', platform: 'Instagram', add_to_task: false});
 assert.equal(wrong.res.status, 400); assert.equal(wrong.body.code, 'invalid_request');
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM competitors').get().n, 1);
 const patch = await call('competitors', 'PATCH', '/api/competitors', {account_id: 'somecreator-Instagram', enabled: false});
 assert.equal(patch.res.status, 200);
 assert.equal(d.sql.prepare("SELECT enabled FROM competitors WHERE account_id='somecreator-Instagram'").get().enabled, 0);
 const unknown = await call('competitors', 'PATCH', '/api/competitors', {account_id: 'nobody-Instagram', enabled: false});
 assert.equal(unknown.res.status, 404); assert.equal(unknown.body.code, 'not_found');
 const empty = await call('competitors', 'PATCH', '/api/competitors', {account_id: 'somecreator-Instagram'});
 assert.equal(empty.res.status, 400);
 assert.deepEqual(fetched, [], 'add_to_task false and a toggle never touch Apify');
});

/* ------------------------------------------------------------------ Decode */

const labelled = () => world().map(p => p.own || p.example ? p : {...p, jev: {v: jev.LABEL_VERSION, hash: jev.inputHash(p), creative: 'how_to', creative_confidence: 0.9, niche_fit: 0.9}});

test('POST /api/decode saves the week once: the second call in the same week is a no-op with the same snapshot, and GET lists it', async () => {
 mock.timers.enable({apis: ['Date'], now: new Date(worldNow.getTime())});
 asDev(); const d = seedDb(labelled()); env.DB = d.db;
 const first = await call('decode', 'POST', '/api/decode');
 assert.equal(first.res.status, 200); assert.equal(first.body.saved, true, JSON.stringify(first.body).slice(0, 300));
 assert.equal(first.body.error, null);
 const rows = () => d.sql.prepare("SELECT id,detail FROM daily_jobs WHERE id LIKE 'decode:week:%' ORDER BY id").all().map(r => ({...r}));
 const saved = rows();
 assert.deepEqual(saved.map(r => r.id).sort(), ['decode:week:2026-W45', 'decode:week:2026-W45:7d']);
 mock.timers.setTime(worldNow.getTime() + 2 * 3600000);
 const second = await call('decode', 'POST', '/api/decode');
 assert.equal(second.res.status, 200); assert.equal(second.body.saved, false, 'nothing new to save in the same week');
 assert.deepEqual(rows(), saved, 'the stored snapshots are byte for byte the first ones');
 const get = await call('decode', 'GET', '/api/decode');
 assert.equal(get.res.status, 200); assert.equal(get.body.error, null);
 assert.equal(get.body.weeks.length, 2, 'both windows come back');
 assert.deepEqual(get.body.weeks.map(w => w.window_days).sort(), [30, 7]);
 assert.ok(get.body.outsideStatus.youtube && get.body.outsideStatus.tiktok, 'the outside-video status the page shows');
});

test('POST /api/decode on an unlabelled library saves nothing and says why, and GET still answers', async () => {
 mock.timers.enable({apis: ['Date'], now: new Date(worldNow.getTime())});
 asDev(); const d = seedDb(world()); env.DB = d.db;
 const {res, body} = await call('decode', 'POST', '/api/decode');
 assert.equal(res.status, 200); assert.equal(body.saved, false);
 assert.match(body.reason, /Jev has labelled 0% of competitor videos/);
 assert.equal(d.sql.prepare("SELECT COUNT(*) n FROM daily_jobs WHERE id LIKE 'decode:week:%'").get().n, 0);
 const get = await call('decode', 'GET', '/api/decode');
 assert.equal(get.res.status, 200); assert.deepEqual(get.body.weeks, []);
});

test('POST /api/decode sweep: no confirmed price is a 409, the right price with the switch off or no key is a skip, and nothing reaches the network or the ledger', async () => {
 asDev(); const d = seedDb(world()); env.DB = d.db;
 const get = await call('decode', 'GET', '/api/decode');
 const f = get.body.outsideStatus.finder;
 assert.deepEqual([f.enabled, f.switchedOn, f.ready], [true, false, false], 'the page is told the sweep is off');
 assert.deepEqual([f.estimate.keywords, f.estimate.reels, f.estimate.runs, f.estimate.total_usd, f.estimate.monthly_cap_usd], [8, 240, 3, 0.552, 6], 'and what it would cost, quoted either way');
 assert.deepEqual(f.month, {reserved_usd: 0, usage_usd: null}); assert.equal(f.last, null);
 assert.deepEqual(get.body.outsideStatus.removed, []); assert.deepEqual(get.body.postDeep, {});
 for (const body of [{action: 'sweep'}, {action: 'sweep', max_usd: 0.5}, {action: 'sweep', max_usd: '0.552'}]) {
  const refused = await call('decode', 'POST', '/api/decode', body);
  assert.equal(refused.res.status, 409, JSON.stringify(body)); assert.equal(refused.body.code, 'quote_changed');
 }
 const off = await call('decode', 'POST', '/api/decode', {action: 'sweep', max_usd: 0.552});
 assert.equal(off.res.status, 200); assert.equal(off.body.finder.status, 'skipped');
 assert.match(off.body.finder.reason, /Nothing was searched or charged/); assert.equal(off.body.labels, null);
 // The switch on but no Apify key: still a skip with its reason.
 asDev({DECODE_FINDER_ENABLED: '1'}); env.DB = d.db;
 const noKey = await call('decode', 'POST', '/api/decode', {action: 'sweep', max_usd: 0.552});
 assert.equal(noKey.body.finder.status, 'skipped'); assert.match(noKey.body.finder.reason, /Missing APIFY_TOKEN/);
 assert.deepEqual(fetched, [], 'no request left the Worker');
 assert.equal(d.sql.prepare("SELECT COUNT(*) n FROM daily_jobs WHERE id LIKE 'apify:cycle:%'").get().n, 0, 'nothing was reserved');
 assert.equal(d.sql.prepare("SELECT status FROM daily_jobs WHERE id='decode-finder:lock'").get().status, 'released', 'the lock is given back after a skip');
 const unknown = await call('decode', 'POST', '/api/decode', {action: 'buy-everything'});
 assert.equal(unknown.res.status, 400); assert.equal(unknown.body.code, 'invalid_request');
});

test('POST /api/decode remove and restore: a removed creator is listed until restored, and a bad platform or empty name is a 400', async () => {
 asDev(); const d = seedDb(world()); env.DB = d.db;
 for (const body of [{action: 'remove'}, {action: 'remove', platform: 'Myspace', creator: 'x'}, {action: 'remove', platform: 'Instagram', creator: '  '}]) {
  const bad = await call('decode', 'POST', '/api/decode', body);
  assert.equal(bad.res.status, 400, JSON.stringify(body)); assert.equal(bad.body.code, 'invalid_request');
 }
 const removed = await call('decode', 'POST', '/api/decode', {action: 'remove', platform: 'Instagram', creator: '@Some.Creator'});
 assert.equal(removed.res.status, 200); assert.equal(removed.body.ok, true);
 await call('decode', 'POST', '/api/decode', {action: 'remove', platform: 'Instagram', creator: 'some.creator'});
 assert.deepEqual((await call('decode', 'GET', '/api/decode')).body.outsideStatus.removed, [{platform: 'Instagram', creator: 'some.creator'}], 'stored once, lower case, without the @');
 await call('decode', 'POST', '/api/decode', {action: 'restore', platform: 'Instagram', creator: 'Some.Creator'});
 assert.deepEqual((await call('decode', 'GET', '/api/decode')).body.outsideStatus.removed, []);
 assert.deepEqual(fetched, []);
});
