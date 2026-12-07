// POST /api/transcribe must answer JSON on every path, including an unexpected throw. A platform
// error page is HTML and tells the page nothing; a JSON body with a request id and the step that
// failed lets the owner and the logs agree on which request died where.
//
// No network and no spend: the database stub throws before any actor could be reached, and
// `cloudflare:workers` is replaced by an in-memory env.
import assert from 'node:assert/strict';
import test, {after} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {database} from './fixtures/post-world.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({
 appType: 'custom', configFile: false, cacheDir: 'node_modules/.vite-test', root,
 resolve: {alias: {'@': root}}, server: {middlewareMode: true, hmr: false, ws: false},
 plugins: [{name: 'stub-cloudflare-workers', enforce: 'pre', resolveId: id => id === 'cloudflare:workers' ? '\0cfw' : null, load: id => id === '\0cfw' ? 'export const env={};' : null}],
});
after(async () => {await vite.close();});

const {env} = await vite.ssrLoadModule('cloudflare:workers');
const {POST} = await vite.ssrLoadModule('/app/api/transcribe/route.ts');

/** Same-origin dev request, so authorize() admits it without a Cloudflare Access token. */
const call = (body, headers = {}) => POST(new Request('http://localhost/api/transcribe', {method: 'POST', headers: {'content-type': 'application/json', origin: 'http://localhost', ...headers}, body: JSON.stringify(body)}));
const asDev = () => {for (const k of Object.keys(env)) delete env[k]; Object.assign(env, {APP_ENV: 'development', APIFY_TOKEN: 'test-token'});};

test('an unexpected throw is JSON with the request id and the step it died in', async () => {
 asDev();
 env.DB = {prepare() {throw new Error('D1_ERROR: boom');}};
 const response = await call({post_id: 'instagram:1'}, {'cf-ray': '8ray-YYZ'});
 assert.equal(response.status, 500);
 assert.match(response.headers.get('content-type'), /application\/json/);
 assert.equal(response.headers.get('x-request-id'), '8ray-YYZ');
 const body = await response.json();
 assert.equal(body.ran, false);
 assert.equal(body.request_id, '8ray-YYZ');
 assert.equal(body.phase, 'read-post');
 // The database's own text goes to the log only (lib/api.ts serve); the page gets the step and the request id.
 assert.doesNotMatch(body.error, /D1_ERROR|boom/);
 assert.equal(body.code, 'internal');
 assert.match(body.error, /step: read-post/);
 assert.match(body.error, /request 8ray-YYZ/);
});

test('without a ray header a short random id is generated', async () => {
 asDev();
 env.DB = {prepare() {throw new Error('down');}};
 const body = await (await call({post_id: 'instagram:1'})).json();
 assert.match(body.request_id, /^[0-9a-f-]{8}$/);
});

test('a refusal from authorization is passed through as the JSON it already is', async () => {
 asDev();
 env.APP_ENV = 'production';
 delete env.ACCESS_TEAM_DOMAIN;
 const denied = await call({post_id: 'instagram:1'});
 assert.equal(denied.status, 503);
 assert.match((await denied.json()).error, /not configured/);
});

test('a bad body is a 400 with the request id, and the database is never touched', async () => {
 asDev();
 let touched = false;
 env.DB = {prepare() {touched = true; throw new Error('should not run');}};
 const response = await call({limit: -3});
 assert.equal(response.status, 400);
 const body = await response.json();
 assert.match(body.error, /limit/);
 assert.ok(body.request_id);
 assert.equal(touched, false);
});

test('a missing token stays a 503 that spent nothing, with the request id', async () => {
 asDev();
 delete env.APIFY_TOKEN;
 env.DB = {prepare() {throw new Error('should not run');}};
 const response = await call({post_id: 'instagram:1'});
 assert.equal(response.status, 503);
 const body = await response.json();
 assert.match(body.error, /Missing APIFY_TOKEN/);
 assert.ok(body.request_id);
});

/** A database that records whether anything read it; every paid path starts with a read. */
const watched = () => {const db = {touched: false, prepare() {db.touched = true; throw new Error('D1_ERROR: stop here');}}; return db;};

test('with TRANSCRIPTS_ENABLED off, the batch and backlog modes refuse before reading anything', async () => {
 for (const flag of [undefined, '0', 'true']) {
  for (const body of [{}, {limit: 5}, {mode: 'backlog'}, {mode: 'backlog', post_id: 'instagram:1'}]) {
   asDev();
   if (flag !== undefined) env.TRANSCRIPTS_ENABLED = flag;
   env.DB = watched();
   const response = await call(body);
   assert.equal(response.status, 403, JSON.stringify({flag, body}));
   const out = await response.json();
   assert.equal(out.ran, false);
   assert.equal(out.phase, 'disabled');
   assert.match(out.error, /TRANSCRIPTS_ENABLED/);
   assert.equal(env.DB.touched, false, 'nothing read, so nothing bought');
  }
 }
});

test('the owner buying one post is not gated by TRANSCRIPTS_ENABLED', async () => {
 asDev();
 env.TRANSCRIPTS_ENABLED = '0';
 env.DB = watched();
 const response = await call({post_id: 'instagram:1'});
 assert.equal(env.DB.touched, true, 'the single-post purchase went on to read the post');
 assert.equal((await response.json()).phase, 'read-post');
});

test('with TRANSCRIPTS_ENABLED=1 the batch modes run: no Apify token is a 503 that fetches nothing and claims nothing; a token over an empty library buys nothing', async () => {
 const realFetch = globalThis.fetch;
 const fetched = [];
 globalThis.fetch = async url => {fetched.push(String(url)); throw new Error('network disabled in tests');};
 const quiet = {log: console.log, error: console.error}; console.log = console.error = () => {};
 try {
  for (const body of [{}, {mode: 'backlog'}]) {
   asDev(); env.TRANSCRIPTS_ENABLED = '1'; delete env.APIFY_TOKEN;
   const d = database(); env.DB = d.db;
   const response = await call(body);
   const json = await response.json();
   assert.equal(response.status, 503, JSON.stringify(body)); assert.equal(json.code, 'unavailable'); assert.equal(json.ran, false);
   assert.match(json.error, /Missing APIFY_TOKEN/);
   assert.equal(json.transcribed, 0);
   assert.equal(d.sql.prepare("SELECT COUNT(*) n FROM daily_jobs WHERE id LIKE 'transcripts:%'").get().n, 0, 'a refused run leaves no daily claim behind');
  }
  for (const body of [{}, {mode: 'backlog'}]) {
   asDev(); env.TRANSCRIPTS_ENABLED = '1';
   const d = database(); env.DB = d.db;
   const response = await call(body);
   assert.equal(response.status, 200, JSON.stringify(body));
   const json = await response.json();
   assert.equal(json.transcribed, 0, 'nothing to buy in an empty library');
   assert.equal(json.error ?? null, null);
  }
  assert.deepEqual(fetched, [], 'no provider was reached on any of these paths');
 } finally {globalThis.fetch = realFetch; Object.assign(console, quiet);}
});

test('the ingest bearer token cannot start any transcript mode', async () => {
 for (const body of [{}, {limit: 1}, {mode: 'backlog'}, {post_id: 'instagram:1'}]) {
  for (const k of Object.keys(env)) delete env[k];
  Object.assign(env, {APP_ENV: 'production', ACCESS_TEAM_DOMAIN: 'https://studio-test.cloudflareaccess.com', ACCESS_AUD: 'studio', OWNER_EMAIL: 'owner@example.com', INGEST_TOKEN: 'test-only-machine-secret', APIFY_TOKEN: 'test-token', TRANSCRIPTS_ENABLED: '1'});
  env.DB = watched();
  const response = await POST(new Request('https://studio.example.com/api/transcribe', {method: 'POST', headers: {'content-type': 'application/json', authorization: 'Bearer test-only-machine-secret'}, body: JSON.stringify(body)}));
  assert.equal(response.status, 401, JSON.stringify(body));
  assert.equal(env.DB.touched, false);
 }
});
