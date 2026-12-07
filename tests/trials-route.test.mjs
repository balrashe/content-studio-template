// /api/trials as the page calls it: every method on a seeded database, and the claim the whole feature rests on, proved by
// running the route instead of regexing its source: a trial writes to `trials` and to nothing else, so no post, snapshot,
// baseline or film-list row moves, and /api/data answers the same before and after. No network, no spend.
import assert from 'node:assert/strict';
import test, {after, beforeEach, afterEach} from 'node:test';
import {createHash} from 'node:crypto';
import {routeHarness} from './fixtures/route-harness.mjs';
import {seedDb, world} from './fixtures/post-world.mjs';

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

const send = async (method, path, body) => {const res = await (await route('trials'))[method](h.dev(path, method, body)); return {res, body: await res.json()};};
const setup = () => {asDev(); const d = seedDb(world()); env.DB = d.db; return d;};
// Everything a trial must never touch, as one fingerprint: a change to any row or count shows.
const fingerprint = d => {
 const hash = createHash('sha256');
 for (const table of ['posts', 'metric_snapshots', 'remake_queue', 'scrape_runs', 'sources', 'link_lookups', 'daily_jobs']) {
  hash.update(table + ':' + JSON.stringify(d.sql.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()));
 }
 return hash.digest('hex');
};

test('POST /api/trials keeps an unentered metric null (never 0), derives missing_reason, and refuses a row with no number', async () => {
 const d = setup();
 const {res, body} = await send('POST', '/api/trials', {platform: 'Instagram', published_at: '2026-11-10', views: 1200, theme: 'Claude workflows'});
 assert.equal(res.status, 200); assert.equal(body.error, null);
 const t = body.trial;
 assert.equal(t.views, 1200);
 for (const k of ['likes', 'comments', 'shares', 'saves']) assert.equal(t[k], null, k + ' stays unknown');
 assert.ok(t.missing_reason, 'the unentered metrics are named, not hidden');
 const row = d.sql.prepare('SELECT views,likes,comments,shares,saves FROM trials WHERE id=?').get(t.id);
 assert.deepEqual({...row}, {views: 1200, likes: null, comments: null, shares: null, saves: null}, 'null in the table, not 0');
 const none = await send('POST', '/api/trials', {published_at: '2026-11-10'});
 assert.equal(none.res.status, 400); assert.match(none.body.error, /at least one metric/i);
 const date = await send('POST', '/api/trials', {published_at: 'next tuesday', views: 5});
 assert.equal(date.res.status, 400); assert.match(date.body.error, /publish date could not be read/);
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM trials').get().n, 1, 'refused rows were not stored');
});

test('PATCH /api/trials: an absent field is left alone, null makes it unknown again, the last metric cannot be cleared, and links need one of the owner\'s own posts', async () => {
 const d = setup();
 const made = (await send('POST', '/api/trials', {published_at: '2026-11-10', views: 100, likes: 7, hook: 'first hook'})).body.trial;
 const edit = await send('PATCH', '/api/trials', {id: made.id, views: 450});
 assert.equal(edit.res.status, 200); assert.equal(edit.body.trial.views, 450); assert.equal(edit.body.trial.likes, 7, 'likes were not sent, so they stay');
 assert.equal(edit.body.trial.hook, 'first hook');
 const cleared = await send('PATCH', '/api/trials', {id: made.id, likes: null, hook: null});
 assert.equal(cleared.body.trial.likes, null); assert.equal(cleared.body.trial.hook, null);
 const last = await send('PATCH', '/api/trials', {id: made.id, views: null});
 assert.equal(last.res.status, 400); assert.match(last.body.error, /at least one metric/);
 assert.equal(d.sql.prepare('SELECT views FROM trials WHERE id=?').get(made.id).views, 450, 'the refused change was not saved');
 const missing = await send('PATCH', '/api/trials', {id: 'no-such-trial', views: 1});
 assert.equal(missing.res.status, 404); assert.equal(missing.body.code, 'not_found');
 const rival = await send('PATCH', '/api/trials', {id: made.id, linked_post_id: 'creator1-TikTok-p1'});
 assert.equal(rival.res.status, 400); assert.match(rival.body.error, /belongs to a competitor/);
 const ghost = await send('PATCH', '/api/trials', {id: made.id, linked_post_id: 'nope'});
 assert.equal(ghost.res.status, 400); assert.match(ghost.body.error, /No collected post has the id nope/);
 const linked = await send('PATCH', '/api/trials', {id: made.id, linked_post_id: 'own3'});
 assert.equal(linked.res.status, 200); assert.equal(linked.body.trial.linked_post_id, 'own3');
 assert.ok(linked.body.trial.linked_at);
 const list = await send('GET', '/api/trials');
 assert.equal(list.res.status, 200); assert.deepEqual(list.body.trials.map(t => t.id), [made.id]);
});

test('DELETE /api/trials removes only the typed row; an unknown id is a 404 and a missing id a 400', async () => {
 const d = setup();
 const made = (await send('POST', '/api/trials', {published_at: '2026-11-10', views: 100})).body.trial;
 await send('PATCH', '/api/trials', {id: made.id, linked_post_id: 'own3'});
 const before = fingerprint(d);
 assert.equal((await send('DELETE', '/api/trials')).res.status, 400);
 assert.equal((await send('DELETE', '/api/trials?id=ghost')).res.status, 404);
 const gone = await send('DELETE', '/api/trials?id=' + made.id);
 assert.equal(gone.res.status, 200); assert.equal(gone.body.deleted, made.id);
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM trials').get().n, 0);
 assert.equal(fingerprint(d), before, 'deleting a trial left the linked post and every other table as it was');
 assert.ok(d.sql.prepare("SELECT 1 FROM posts WHERE id='own3'").get(), 'the post the trial was linked to is still there');
});

test('a trial never reaches posts, snapshots, the film list or /api/data: the whole database outside `trials` is byte for byte the same after every method', async () => {
 const d = setup();
 const dataBefore = await (await (await route('data')).GET(h.dev('/api/data'))).json();
 const before = fingerprint(d);
 const made = (await send('POST', '/api/trials', {published_at: '2026-11-10', views: 999999, likes: 1, theme: 'Claude workflows', format_class: 'talking head'})).body.trial;
 await send('PATCH', '/api/trials', {id: made.id, views: 5000000, linked_post_id: 'own3'});
 await send('GET', '/api/trials');
 assert.equal(fingerprint(d), before, 'create, edit, link and read changed nothing outside trials');
 const dataAfter = await (await (await route('data')).GET(h.dev('/api/data'))).json();
 assert.equal(dataAfter.posts.length, dataBefore.posts.length, 'the post count is unchanged');
 const strip = o => JSON.stringify(o, (k, v) => ['now', 'generated_at'].includes(k) ? undefined : v);
 assert.equal(strip(dataAfter.posts), strip(dataBefore.posts), 'no baseline, outlier flag or multiple moved');
 assert.doesNotMatch(JSON.stringify(dataAfter), /999999|5000000/, 'the trial numbers appear nowhere in the dashboard data');
});
