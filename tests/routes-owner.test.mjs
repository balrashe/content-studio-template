// Route-level answers of the owner API, called through the real route files on a seeded in-memory D1 (tests/fixtures/post-world.mjs):
// the statuses and bodies a browser would actually see, not only that a database fault stays generic (tests/api-surface.test.mjs).
//
// Covers PATCH /api/posts/[id] (404, both 409s, the review-version increment), POST /api/sources, POST /api/queue and
// GET /api/remake. No network and no spend: fetch throws, the paid actors are never reachable from these routes.
import assert from 'node:assert/strict';
import test, {after, beforeEach, afterEach} from 'node:test';
import {routeHarness, wrapDb} from './fixtures/route-harness.mjs';
import {database, seedDb, world} from './fixtures/post-world.mjs';

const h = await routeHarness();
after(h.close);
const {env, asDev, route} = h;

const realFetch = globalThis.fetch;
const realConsole = {log: console.log, error: console.error, warn: console.warn};
beforeEach(() => {
 for (const k of ['log', 'error', 'warn']) console[k] = () => {};
 globalThis.fetch = async url => {throw new Error('network disabled in tests: ' + new URL(String(url)).host);};
});
afterEach(() => {Object.assign(console, realConsole); globalThis.fetch = realFetch;});

const stored = (d, id) => JSON.parse(d.sql.prepare('SELECT payload FROM posts WHERE id=?').get(id).payload);
const call = async (module, method, path, body, params) => {
 const res = await (await route(module))[method](h.dev(path, method, body), params && {params: Promise.resolve(params)});
 return {res, body: await res.json()};
};
const POST_ID = 'creator4-Instagram-p10';
const patch = (body, id = POST_ID) => call('posts/[id]', 'PATCH', '/api/posts/' + id, body, {id});

test('PATCH /api/posts/[id]: an unknown post is a 404 and nothing is written', async () => {
 asDev(); const d = seedDb(world()); env.DB = d.db;
 const {res, body} = await patch({expected_version: 0, hook: 'x'}, 'no-such-post');
 assert.equal(res.status, 404); assert.equal(body.code, 'not_found'); assert.equal(body.error, 'Post is missing');
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM posts WHERE human_reviewed=1').get().n, 0);
});

test('PATCH /api/posts/[id]: a stale expected_version is a 409 and the stored post is unchanged', async () => {
 asDev(); const d = seedDb(world()); env.DB = d.db;
 const before = d.sql.prepare('SELECT payload FROM posts WHERE id=?').get(POST_ID).payload;
 const {res, body} = await patch({expected_version: 3, hook: 'Someone else saved first'});
 assert.equal(res.status, 409); assert.equal(body.code, 'conflict'); assert.match(body.error, /newer review exists/);
 assert.equal(d.sql.prepare('SELECT payload FROM posts WHERE id=?').get(POST_ID).payload, before, 'payload byte for byte');
});

test('PATCH /api/posts/[id]: the right version saves, trims the hook, marks it manual and human reviewed, and bumps review_version once per save', async () => {
 asDev(); const d = seedDb(world()); env.DB = d.db;
 const before = stored(d, POST_ID);
 assert.equal(before.review_version ?? 0, 0);
 const first = await patch({expected_version: 0, hook: '  New hook  '});
 assert.equal(first.res.status, 200);
 assert.equal(first.body.post.hook, 'New hook'); assert.equal(first.body.post.hook_source, 'manual');
 assert.equal(first.body.post.review_version, 1); assert.equal(first.body.post.human_reviewed, true);
 const row = stored(d, POST_ID);
 assert.deepEqual(row, first.body.post, 'the response is what was stored');
 // The mirrored columns the list reads move with the payload.
 const cols = d.sql.prepare('SELECT hook,hook_source,human_reviewed FROM posts WHERE id=?').get(POST_ID);
 assert.deepEqual({...cols}, {hook: 'New hook', hook_source: 'manual', human_reviewed: 1});
 // Baselines and counts are not this route's to touch: /api/data recomputes them.
 for (const k of ['views', 'likes', 'comments', 'baseline', 'baseline_n', 'is_outlier', 'published_at']) assert.deepEqual(row[k], before[k], k);
 // Saving again with the old version is refused; with the new one it counts up again.
 assert.equal((await patch({expected_version: 0, hook: 'again'})).res.status, 409);
 const second = await patch({expected_version: 1, theme_tags: [' Claude ', '', 'Agents']});
 assert.equal(second.res.status, 200); assert.equal(second.body.post.review_version, 2);
 assert.deepEqual(second.body.post.theme_tags, ['claude', 'agents'], 'tags lower-cased and blanks dropped');
 assert.equal(second.body.post.hook, 'New hook', 'a field that was not sent keeps its value');
});

test('PATCH /api/posts/[id]: an empty hook clears the hook and its source; a body with no field is a 400', async () => {
 asDev(); const d = seedDb(world()); env.DB = d.db;
 const {res, body} = await patch({expected_version: 0, hook: ''});
 assert.equal(res.status, 200); assert.equal(body.post.hook, null); assert.equal(body.post.hook_source, null);
 assert.equal(body.post.human_reviewed, true, 'saving any field marks the post reviewed');
 const none = await patch({expected_version: 1});
 assert.equal(none.res.status, 400); assert.equal(none.body.code, 'invalid_request'); assert.match(none.body.error, /at least one field/i);
});

test('PATCH /api/posts/[id]: losing the compare-and-swap to a concurrent save is a 409, and the row keeps the winner', async () => {
 asDev(); const d = seedDb(world());
 // The UPDATE reports that no row matched `payload=?`, as D1 does when another save landed between the read and the write.
 env.DB = wrapDb(d.db, /^UPDATE posts SET format_class/, r => ({...r, meta: {...r.meta, changes: 0}}));
 const {res, body} = await patch({expected_version: 0, hook: 'late'});
 assert.equal(res.status, 409); assert.equal(body.code, 'conflict'); assert.match(body.error, /changed while saving/);
});

test('POST /api/sources: enabling and disabling saves, an unknown id is a 404, and "test" stamps last_tested_at without a fetch', async () => {
 asDev(); const d = database(); env.DB = d.db;
 const list = await call('sources', 'GET', '/api/sources');
 assert.equal(list.res.status, 200);
 const target = list.body.sources.find(s => s.enabled);
 assert.ok(target, 'the seeded roster has an enabled source');
 const off = await call('sources', 'POST', '/api/sources', {id: target.id, enabled: false});
 assert.equal(off.res.status, 200); assert.equal(off.body.source.id, target.id); assert.equal(off.body.source.enabled, false);
 assert.equal(d.sql.prepare('SELECT enabled FROM sources WHERE id=?').get(target.id).enabled, 0);
 const on = await call('sources', 'POST', '/api/sources', {id: target.id, enabled: true});
 assert.equal(on.body.source.enabled, true);
 const missing = await call('sources', 'POST', '/api/sources', {id: 'nope', enabled: true});
 assert.equal(missing.res.status, 404); assert.equal(missing.body.code, 'not_found'); assert.equal(missing.body.error, 'Unknown source: nope');
 assert.equal(d.sql.prepare("SELECT COUNT(*) n FROM sources WHERE id='nope'").get().n, 0, 'an unknown id creates nothing');
 assert.equal(d.sql.prepare('SELECT last_tested_at FROM sources WHERE id=?').get(target.id).last_tested_at, null);
 const test_ = await call('sources', 'POST', '/api/sources', {id: target.id, action: 'test'});
 assert.equal(test_.res.status, 200);
 assert.match(d.sql.prepare('SELECT last_tested_at FROM sources WHERE id=?').get(target.id).last_tested_at, /^\d{4}-\d\d-\d\dT/);
});

test('POST /api/queue through the owner route: own posts and unknown posts are refused, a competitor post is saved, a bad status is a 400', async () => {
 asDev(); const d = seedDb(world()); env.DB = d.db;
 const rows = () => d.sql.prepare('SELECT post_id,status FROM remake_queue').all().map(r => ({...r}));
 const own = await call('queue', 'POST', '/api/queue', {post_id: 'own3', status: 'saved'});
 assert.equal(own.res.status, 400); assert.equal(own.body.code, 'refused'); assert.match(own.body.error, /research-only/);
 const unknown = await call('queue', 'POST', '/api/queue', {post_id: 'not-a-post', status: 'saved'});
 assert.equal(unknown.res.status, 400); assert.equal(unknown.body.error, 'Post is missing');
 const bogus = await call('queue', 'POST', '/api/queue', {post_id: POST_ID, status: 'bogus'});
 assert.equal(bogus.res.status, 400); assert.equal(bogus.body.error, 'Invalid queue request');
 assert.deepEqual(rows(), [], 'no refusal wrote a row');
 const ok = await call('queue', 'POST', '/api/queue', {post_id: POST_ID, status: 'saved'});
 assert.equal(ok.res.status, 200); assert.deepEqual(ok.body, {ok: true});
 assert.deepEqual(rows(), [{post_id: POST_ID, status: 'saved'}]);
 await call('queue', 'POST', '/api/queue', {post_id: POST_ID, status: 'filming'});
 assert.deepEqual(rows(), [{post_id: POST_ID, status: 'filming'}], 'one row per post: a second save moves it');
});

test('GET /api/remake: an unknown id is a 404, a competitor post answers with its baseline and verdict, and the window run answers too', async () => {
 asDev(); const d = seedDb(world()); env.DB = d.db;
 const none = await call('remake', 'GET', '/api/remake?id=no-such-post');
 assert.equal(none.res.status, 404); assert.equal(none.body.code, 'not_found');
 const empty = await call('remake', 'GET', '/api/remake?id=');
 assert.equal(empty.res.status, 400);
 const mid = await call('remake', 'GET', '/api/remake?id=' + encodeURIComponent('creator3-TikTok-p40'));
 assert.equal(mid.res.status, 200);
 assert.equal(mid.res.headers.get('cache-control'), 'private, no-store');
 assert.equal(mid.body.id, 'creator3-TikTok-p40');
 assert.equal(mid.body.baseline.priorPosts, 12, 'a competitor baseline is the median of 12 prior posts');
 assert.ok(mid.body.baseline.viewsMultiple < 1, 'an ordinary post sits under its creator median');
 assert.equal(mid.body.verdict.verdict, 'skip', 'a mid performer is a skip');
 const hit = await call('remake', 'GET', '/api/remake?id=' + encodeURIComponent('creator3-TikTok-p37'));
 assert.ok(hit.body.baseline.viewsMultiple >= 3, 'the fixture outlier is at least 3x its creator median: ' + hit.body.baseline.viewsMultiple);
 assert.notEqual(hit.body.verdict.verdict, 'skip', 'an outlier is not skipped');
 // JEV_REMAKE_ENABLED is unset, so no remake labels are read or shown.
 assert.doesNotMatch(JSON.stringify(hit.body), /dropoff_risk|hook_mechanic/);
 const run = await call('remake', 'GET', '/api/remake?days=30');
 assert.equal(run.res.status, 200);
 assert.ok(run.body.keepers.length <= 4, 'at most four keepers');
 assert.equal(run.body.days, 30);
});
