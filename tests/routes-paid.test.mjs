// The paid and bulk-write owner routes, answered the way the dashboard reads them: /api/scrape (400s, the 409 that carries
// `requote`), /api/lookup (503 not configured vs 502 upstream vs a 200 refusal) and /api/import (2 MB and 500-post limits).
//
// No spend: every fetch is a stub in this file. The Apify stub answers run metadata only and fails the test on any POST that
// would start a run; the lookup cases either have no key or hit a fetch that throws.
import assert from 'node:assert/strict';
import test, {after, beforeEach, afterEach} from 'node:test';
import {routeHarness} from './fixtures/route-harness.mjs';
import {database} from './fixtures/post-world.mjs';

const h = await routeHarness();
after(h.close);
const {env, asDev, route} = h;

const realFetch = globalThis.fetch;
const realConsole = {log: console.log, error: console.error, warn: console.warn};
let fetched;
beforeEach(() => {
 fetched = [];
 for (const k of ['log', 'error', 'warn']) console[k] = () => {};
 globalThis.fetch = async (url, init = {}) => {fetched.push({url: String(url), method: init.method ?? 'GET'}); throw new Error('network disabled in tests: ' + new URL(String(url)).host);};
});
afterEach(() => {Object.assign(console, realConsole); globalThis.fetch = realFetch;});

const call = async (module, method, path, body, headers) => {
 const res = await (await route(module))[method](h.dev(path, method, body, headers));
 return {res, body: await res.json()};
};

/** Apify as it answers run metadata: each task's last run and its dataset size. A run start is a test failure. */
const LAST = {fbown: [13, 0.066]};
const apifyStub = () => async (url, init = {}) => {
 const u = new URL(String(url));
 fetched.push({url: String(url), method: init.method ?? 'GET'});
 assert.ok((init.method ?? 'GET') === 'GET', 'a quote or refusal must never start a run: ' + u.pathname);
 const json = data => new Response(JSON.stringify(data), {headers: {'Content-Type': 'application/json'}});
 let m;
 if ((m = u.pathname.match(/actor-tasks\/(\w+)\/runs\/last$/)) && LAST[m[1]]) return json({data: {usageTotalUsd: LAST[m[1]][1], defaultDatasetId: 'ds-' + m[1]}});
 if ((m = u.pathname.match(/datasets\/ds-(\w+)$/)) && LAST[m[1]]) return json({data: {itemCount: LAST[m[1]][0]}});
 return new Response(JSON.stringify({error: {message: 'unexpected ' + u.pathname}}), {status: 404});
};

test('POST /api/scrape: a range outside 3, 5 and 7 and an unconfirmed price are 400s, and nothing is fetched', async () => {
 asDev({APIFY_TOKEN: 't', APIFY_TASK_FB_OWN: 'fbown'}); env.DB = database().db;
 const range = await call('scrape', 'POST', '/api/scrape', {days: 5.5, keys: ['fb-own'], acceptedTotalUsd: 1});
 assert.equal(range.res.status, 400); assert.equal(range.body.code, 'invalid_request'); assert.match(range.body.error, /Range must be one of 3, 5, 7 days/);
 const month = await call('scrape', 'POST', '/api/scrape', {days: 30, keys: ['fb-own'], acceptedTotalUsd: 1});
 assert.equal(month.res.status, 400);
 for (const accepted of [0, -1, 'free', undefined, null]) {
  const r = await call('scrape', 'POST', '/api/scrape', {days: 7, keys: ['fb-own'], acceptedTotalUsd: accepted});
  assert.equal(r.res.status, 400, 'accepted ' + String(accepted)); assert.equal(r.body.error, 'Confirm the quoted price before scraping.');
 }
 const noBody = await call('scrape', 'POST', '/api/scrape', 'not json');
 assert.equal(noBody.res.status, 400);
 const quote = await call('scrape', 'GET', '/api/scrape?days=9');
 assert.equal(quote.res.status, 400); assert.match(quote.body.error, /Range must be one of/);
 assert.deepEqual(fetched, [], 'validation answers before any Apify call');
});

test('POST /api/scrape: a price that rose since the quote is a 409 whose body still carries the new requote for the dialog', async () => {
 asDev({APIFY_TOKEN: 't', APIFY_TASK_FB_OWN: 'fbown'}); env.DB = database().db;
 globalThis.fetch = apifyStub();
 const {res, body} = await call('scrape', 'POST', '/api/scrape', {days: 7, keys: ['fb-own'], acceptedTotalUsd: 0.01});
 assert.equal(res.status, 409); assert.equal(body.code, 'refused'); assert.match(body.error, /The price changed to \$\d+\.\d\d/);
 assert.deepEqual(body.started, [], 'nothing was started');
 assert.equal(body.requote.days, 7, 'the dialog reads requote to show the new price');
 const fb = body.requote.targets.find(t => t.key === 'fb-own');
 assert.ok(fb.quoteUsd > 0.015, 'the re-quote is above what the owner accepted: ' + fb.quoteUsd);
 assert.equal(res.headers.get('content-type')?.includes('json'), true);
 assert.ok(fetched.every(f => f.method === 'GET'), 'only run metadata was read');
 // Without a key the same refusal is a 409 with a sentence and no requote, still not a 500.
 asDev(); env.DB = database().db;
 const noKey = await call('scrape', 'POST', '/api/scrape', {days: 7, keys: ['fb-own'], acceptedTotalUsd: 1});
 assert.equal(noKey.res.status, 409); assert.equal(noKey.body.requote, null); assert.match(noKey.body.error, /Missing APIFY_TOKEN/);
 // And no platform picked is the dialog's "pick one", not a start.
 asDev({APIFY_TOKEN: 't', APIFY_TASK_FB_OWN: 'fbown'}); env.DB = database().db; globalThis.fetch = apifyStub();
 const none = await call('scrape', 'POST', '/api/scrape', {days: 7, keys: [], acceptedTotalUsd: 1});
 assert.equal(none.res.status, 409); assert.equal(none.body.error, 'Pick at least one platform to scrape.');
});

test('GET /api/scrape?days=7 quotes for free and answers no-store; ?runs= reads progress, not a quote', async () => {
 asDev({APIFY_TOKEN: 't', APIFY_TASK_FB_OWN: 'fbown'}); env.DB = database().db;
 globalThis.fetch = apifyStub();
 const quote = await call('scrape', 'GET', '/api/scrape?days=7');
 assert.equal(quote.res.status, 200); assert.equal(quote.res.headers.get('cache-control'), 'no-store');
 assert.equal(quote.body.days, 7); assert.ok(Array.isArray(quote.body.targets) && quote.body.targets.length === 6);
 assert.ok(fetched.every(f => f.method === 'GET'), 'a quote never starts a run');
 const runs = await call('scrape', 'GET', '/api/scrape?runs=');
 assert.equal(runs.res.status, 200); assert.deepEqual(runs.body, {runs: []});
});

test('POST /api/lookup: no Apify key is 503 not_configured, and the body keeps the {post,source,reason} shape the drawer reads', async () => {
 asDev(); env.DB = database().db;
 const {res, body} = await call('lookup', 'POST', '/api/lookup', {url: 'https://www.instagram.com/reel/ABC123xyz/'});
 assert.equal(res.status, 503); assert.equal(body.code, 'not_configured'); assert.match(body.error, /^Missing APIFY_TOKEN/);
 assert.deepEqual([body.post, body.source, body.reason], [null, null, null]);
 assert.deepEqual(fetched, [], 'nothing was fetched without a key');
});

test('POST /api/lookup: a failed upstream call is 502 upstream, leaves no pending lock behind, and a link that is not a video is a free 200 refusal', async () => {
 asDev({APIFY_TOKEN: 't'}); const d = database(); env.DB = d.db;
 const up = await call('lookup', 'POST', '/api/lookup', {url: 'https://www.instagram.com/reel/ABC123xyz/'});
 assert.equal(up.res.status, 502); assert.equal(up.body.code, 'upstream'); assert.match(up.body.error, /network disabled/);
 assert.deepEqual([up.body.post, up.body.source, up.body.reason], [null, null, null]);
 assert.ok(fetched.length >= 1, 'the actor call was attempted and failed');
 assert.equal(d.sql.prepare("SELECT COUNT(*) n FROM link_lookups WHERE status='pending'").get().n, 0, 'the failed call released its lock, so a retry is not refused as "already being looked up"');
 // A refusal is an answer, not a fault: HTTP 200 with the reason verbatim, and no fetch was made for it.
 fetched.length = 0;
 const refused = await call('lookup', 'POST', '/api/lookup', {url: 'https://example.com/not-a-video'});
 assert.equal(refused.res.status, 200); assert.equal(refused.body.post, null); assert.equal(refused.body.error, null);
 assert.match(refused.body.reason, /Paste a full Instagram reel or post link/);
 assert.deepEqual(fetched, []);
 const empty = await call('lookup', 'POST', '/api/lookup', {url: '   '});
 assert.equal(empty.res.status, 400); assert.equal(empty.body.error, 'Paste a video link first.');
});

const request = (body, headers = {}) => new Request('http://localhost/api/import', {method: 'POST', headers: {'content-type': 'application/json', origin: 'http://localhost', ...headers}, body});
const importPost = async (body, headers) => {const res = await (await route('import')).POST(request(body, headers)); return {res, body: await res.json()};};
const postRow = i => ({id: 'p' + i, account_id: 'nobody', published_at: '2026-11-01T00:00:00.000Z', observed_at: '2026-11-02T00:00:00.000Z', url: 'https://www.instagram.com/p/x' + i + '/', views: null, likes: null, comments: null, saves: null, hook: null, format_class: 'other', cta_type: null, cta_keyword: null, theme: null, duration: null, on_screen: null, beats: [], why: null, missing_reason: 'not measured', raw: {}});

test('POST /api/import: over 2 MB is a 413 by the declared length and by the real length, before anything is parsed or written', async () => {
 asDev(); const d = database(); env.DB = d.db;
 const declared = await importPost('{"posts":[]}', {'content-length': '2000001'});
 assert.equal(declared.res.status, 413); assert.equal(declared.body.code, 'too_large'); assert.equal(declared.body.error, 'Import limit is 2 MB.');
 const real = await importPost(' '.repeat(2_000_001));
 assert.equal(real.res.status, 413); assert.equal(real.body.code, 'too_large');
 const exactly = await importPost(JSON.stringify({posts: [], runs: []}).padEnd(2_000_000, ' '));
 assert.equal(exactly.res.status, 200, 'exactly 2,000,000 characters is allowed: ' + JSON.stringify(exactly.body));
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM posts').get().n, 0);
 const bad = await importPost('{not json');
 assert.equal(bad.res.status, 400); assert.equal(bad.body.code, 'invalid_json');
});

test('POST /api/import: 501 posts is a 400 and writes nothing; 500 passes the cap and each unknown-account row comes back in `rejected`', async () => {
 asDev(); const d = database(); env.DB = d.db;
 const over = await importPost(JSON.stringify({posts: Array.from({length: 501}, (_, i) => postRow(i))}));
 assert.equal(over.res.status, 400); assert.equal(over.body.code, 'invalid_request'); assert.match(over.body.error, /posts/);
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM posts').get().n, 0);
 const atCap = await importPost(JSON.stringify({posts: Array.from({length: 500}, (_, i) => postRow(i))}));
 assert.equal(atCap.res.status, 200, 'the cap let 500 through to ingest, which judges each row');
 assert.equal(atCap.body.imported, 0);
 assert.equal(atCap.body.rejected.length, 500);
 assert.match(atCap.body.rejected[0].reason, /^Unknown account: nobody/);
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM posts').get().n, 0, 'rejected rows are not stored');
});
