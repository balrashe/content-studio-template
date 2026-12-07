// The write path for niche verdicts: POST /api/decode niche_mark / niche_clear / niche_cut, called through the real route file on a
// migrated in-memory D1. Owner only: a bearer ingest token and a request from another origin write nothing. No network, no spend.
import assert from 'node:assert/strict';
import test, {after, beforeEach, afterEach} from 'node:test';
import {routeHarness} from './fixtures/route-harness.mjs';
import {database} from './fixtures/post-world.mjs';

const h = await routeHarness();
after(h.close);
const {env, asDev, route, dev} = h;
const realFetch = globalThis.fetch;
const realConsole = {log: console.log, error: console.error, warn: console.warn};
beforeEach(() => {
 for (const k of ['log', 'error', 'warn']) console[k] = () => {};
 globalThis.fetch = async url => {throw new Error('network disabled in tests: ' + new URL(String(url)).host);};
});
afterEach(() => {Object.assign(console, realConsole); globalThis.fetch = realFetch;});

const post = async (body, headers) => {
 const res = await (await route('decode')).POST(dev('/api/decode', 'POST', body, headers));
 return {res, body: await res.json().catch(() => null)};
};
const count = d => d.sql.prepare('SELECT COUNT(*) n FROM niche_verdicts').get().n;
const mark = (over = {}) => ({action: 'niche_mark', scope: 'creator', verdict: 'in', platform: 'Instagram', creator: '@Rival', jev_prob: 0.55, caption: 'Oven tips for beginners', ...over});

test('The owner marks a creator and a video, changes your mind, undoes it, and GET /api/decode reports each step', async () => {
 asDev(); const d = database(); env.DB = d.db;
 let r = await post(mark());
 assert.equal(r.res.status, 200); assert.equal(r.body.id, 'c:Instagram|rival');
 r = await post(mark({scope: 'video', video_id: 'radar:ig-abc', verdict: 'out', caption: null}));
 assert.equal(r.res.status, 200); assert.equal(r.body.id, 'v:radar:ig-abc');
 assert.equal(count(d), 2);
 r = await post(mark({verdict: 'out'}));
 assert.equal(count(d), 2, 'the same creator again changes the answer, it adds no row');
 const get = async () => (await (await route('decode')).GET(dev('/api/decode'))).json();
 let niche = (await get()).outsideStatus.niche;
 assert.deepEqual(niche.verdicts.map(v => [v.id, v.verdict]).sort(), [['c:Instagram|rival', 'out'], ['v:radar:ig-abc', 'out']]);
 assert.equal(niche.cut, 0.5);
 assert.equal(niche.agreement.enough, false, 'two verdicts: no percentage');
 assert.equal(niche.examples.sent, 0, 'no yes and no pair yet: Jev is sent no examples');
 r = await post({action: 'niche_clear', id: 'c:Instagram|rival'});
 assert.equal(r.res.status, 200);
 assert.equal(count(d), 1);
 r = await post({action: 'niche_cut', cut: 0.9});
 assert.equal(r.body.cut, 0.65, 'the cut is held inside its bounds');
 niche = (await get()).outsideStatus.niche;
 assert.equal(niche.cut, 0.65);
});

test('Bad requests are 400s that write nothing: no scope, no creator, a platform nobody collects, a bad cut or id', async () => {
 asDev(); const d = database(); env.DB = d.db;
 for (const bad of [mark({scope: 'team'}), mark({verdict: 'maybe'}), mark({platform: 'MySpace'}), mark({creator: ''}), mark({creator: 'x'.repeat(200)}), mark({scope: 'video'}), {action: 'niche_clear', id: 'drop table'}, {action: 'niche_cut', cut: 'high'}, {action: 'niche_cut'}]) {
  const r = await post(bad);
  assert.equal(r.res.status, 400, JSON.stringify(bad)); assert.equal(r.body.code, 'invalid_request');
 }
 assert.equal(count(d), 0);
 assert.equal(d.sql.prepare("SELECT COUNT(*) n FROM daily_jobs WHERE id='niche:settings'").get().n, 0);
});

test('Writes are owner only: a bearer ingest token, a missing sign-in and another origin write nothing', async () => {
 const access = {APP_ENV: 'production', ACCESS_TEAM_DOMAIN: 'https://studio-test.cloudflareaccess.com', ACCESS_AUD: 'studio', OWNER_EMAIL: 'owner@example.com', INGEST_TOKEN: 'ingest-token-1234567890'};
 asDev(access); const d = database(); env.DB = d.db;
 for (const action of [mark(), {action: 'niche_clear', id: 'c:Instagram|rival'}, {action: 'niche_cut', cut: 0.4}]) {
  for (const headers of [{authorization: 'Bearer ' + access.INGEST_TOKEN}, {}, {origin: 'https://evil.example'}]) {
   const r = await post(action, headers);
   assert.ok(r.res.status === 401 || r.res.status === 403, `${action.action} with ${Object.keys(headers)}: ${r.res.status}`);
  }
 }
 assert.equal(count(d), 0);
 assert.equal(d.sql.prepare("SELECT COUNT(*) n FROM daily_jobs WHERE id='niche:settings'").get().n, 0);
});
