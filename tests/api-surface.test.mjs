// The owner API surface (lib/api.ts and lib/auth.ts): every error body is {error, code}; an unexpected throw is a logged
// generic 500 that never carries the database's own text; each request leaves one log line with no body, header or
// token in it; and Access is verified once per request by the Worker, while a route reached any other way still checks.
//
// No network and no spend: fetch is replaced by a stub that only answers the Access key set, the database stubs throw
// before any actor could be reached, and `cloudflare:workers` is an in-memory env.
import assert from 'node:assert/strict';
import test, {after, beforeEach, afterEach} from 'node:test';
import {fileURLToPath} from 'node:url';
import {generateKeyPair, exportJWK, SignJWT} from 'jose';
import {createServer} from 'vite';
import {database, seedDb, world} from './fixtures/post-world.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({
 appType: 'custom', configFile: false, cacheDir: 'node_modules/.vite-test', root, logLevel: 'silent',
 resolve: {alias: {'@': root}}, server: {middlewareMode: true, hmr: false, ws: false},
 plugins: [{name: 'stub-cloudflare-workers', enforce: 'pre', resolveId: id => id === 'cloudflare:workers' ? '\0cfw' : null, load: id => id === '\0cfw' ? 'export const env={};' : null}],
});
after(async () => {await vite.close();});

const load = path => vite.ssrLoadModule(path);
const {env} = await load('cloudflare:workers');
// Loaded through vite so the routes and the test share one lib/auth.ts instance, as the Worker and routes do in a build.
const auth = await load('/lib/auth.ts');
const api = await load('/lib/api.ts');
const modules = new Map();
const route = async path => {if (!modules.has(path)) modules.set(path, await load(`/app/api/${path}/route.ts`)); return modules.get(path);};

const SECRET = 'SENTINEL-SECRET-7f3a9c';
const DB_TEXT = 'D1_ERROR: no rows in secret_column_xyz';
// Like D1: prepare() never throws, the query does when it runs.
const throwingDb = (message = DB_TEXT) => {
 const fail = async () => {throw new Error(message);};
 const statement = {bind() {return statement;}, all: fail, first: fail, run: fail, raw: fail};
 return {prepare() {return statement;}, batch: fail};
};

/** Capture every console line written while `fn` runs, and stub fetch so nothing leaves the process. */
let lines;
const realFetch = globalThis.fetch;
const realConsole = {log: console.log, error: console.error, warn: console.warn};
beforeEach(() => {
 lines = [];
 for (const k of ['log', 'error', 'warn']) console[k] = (...args) => {lines.push({level: k, text: args.map(a => typeof a === 'string' ? a : a instanceof Error ? a.stack : JSON.stringify(a)).join(' ')});};
 globalThis.fetch = async url => {throw new Error('network disabled in tests: ' + new URL(String(url)).host);};
});
afterEach(() => {Object.assign(console, realConsole); globalThis.fetch = realFetch;});
const apiLines = () => lines.map(l => {try {return {...JSON.parse(l.text), level: l.level};} catch {return null;}}).filter(l => l && l.at === 'api');

const asDev = (extra = {}) => {for (const k of Object.keys(env)) delete env[k]; Object.assign(env, {APP_ENV: 'development'}, extra);};
const dev = (path, method = 'GET', body, headers = {}) => new Request('http://localhost' + path, {method, headers: {'content-type': 'application/json', origin: 'http://localhost', authorization: 'Bearer ' + SECRET, cookie: 'session=' + SECRET, ...headers}, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)});

// Every owner route and method, called so that it reaches the database (or its validation) and the database throws.
const degrades = new Set(['GET /api/competitors', 'GET /api/apify-usage', 'GET /api/scrape?days=7']);
const calls = [
 ['competitors', 'GET', '/api/competitors'],
 ['data', 'GET', '/api/data'],
 ['sources', 'GET', '/api/sources'],
 ['sources', 'POST', '/api/sources', {id: 'instagram-x', enabled: true}],
 ['decode', 'GET', '/api/decode'],
 ['decode', 'POST', '/api/decode'],
 ['hot', 'GET', '/api/hot'],
 ['hot', 'POST', '/api/hot'],
 ['formats', 'GET', '/api/formats'],
 ['formats', 'POST', '/api/formats'],
 ['formats', 'POST', '/api/formats', {action: 'dismiss', id: 'abcdef123'}],
 ['formats', 'POST', '/api/formats', {action: 'film', id: 'abcdef123'}],
 ['ugc', 'POST', '/api/ugc', {}],
 ['competitors', 'POST', '/api/competitors', {profile: 'https://www.instagram.com/somecreator/', platform: 'Instagram', tier: 2, add_to_task: false}],
 ['remake', 'GET', '/api/remake?id=instagram:1'],
 ['remake', 'GET', '/api/remake?days=30'],
 ['research', 'GET', '/api/research?id=instagram:1'],
 ['research', 'GET', '/api/research'],
 ['trials', 'GET', '/api/trials'],
 ['trials', 'POST', '/api/trials', {published_at: '2026-11-01', views: 10}],
 ['trials', 'PATCH', '/api/trials', {id: 't1', views: 20}],
 ['trials', 'DELETE', '/api/trials?id=t1'],
 ['ugc', 'GET', '/api/ugc'],
 ['ugc', 'POST', '/api/ugc', {action: 'log_payment', client: 'client_c', paid_on: '2026-11-01', amount_usd: 10}],
 ['ugc', 'DELETE', '/api/ugc', {id: 'p1'}],
 ['queue', 'POST', '/api/queue', {post_id: 'instagram:1', status: 'saved'}],
 ['import', 'POST', '/api/import', '{not json'],
 ['competitors', 'PATCH', '/api/competitors', {account_id: 'instagram-x', enabled: false}],
 ['apify-usage', 'GET', '/api/apify-usage'],
 ['scrape', 'GET', '/api/scrape?days=7'],
 ['scrape', 'POST', '/api/scrape', {days: 7, keys: ['instagram'], acceptedTotalUsd: 1}],
 ['lookup', 'POST', '/api/lookup', {url: 'https://www.instagram.com/reel/ABC123/'}],
 ['transcribe', 'POST', '/api/transcribe', {post_id: 'instagram:1'}],
 ['sync', 'POST', '/api/sync', {}],
 ['posts/[id]', 'PATCH', '/api/posts/instagram:1', {expected_version: 0, hook: 'x'}],
];

// Load every route once, up front: a second ssrLoadModule of an already loaded route from inside a test can stall the
// loader, and one fixed load order keeps --test-name-pattern runs deterministic.
for (const [mod] of calls) await route(mod);
for (const mod of ['agent/hot', 'agent/queue']) await route(mod);

test('every owner route answers a failure with {error, code}, never the database text, and logs one line', async () => {
 for (const [mod, method, path, body] of calls) {
  asDev({APIFY_TOKEN: SECRET, ONEUP_API_KEY: SECRET}); env.DB = throwingDb();
  lines = [];
  const handler = (await route(mod))[method];
  const label = `${method} ${path}`;
  let res;
  try {res = await handler(dev(path, method, body), {params: Promise.resolve({id: 'instagram:1'})});}
  catch (e) {assert.fail(`${label} threw out of the route: ${e.message}`);}
  const text = await res.text();
  assert.match(res.headers.get('content-type') ?? '', /application\/json/, label);
  const json = JSON.parse(text);
  // A few lib readers degrade to an empty answer on a read failure (competitors, Apify usage); the rest must fail.
  if (degrades.has(label)) assert.equal(res.status, 200, label);
  else {
   assert.ok(res.status >= 400, `${label} answered ${res.status}: ${text.slice(0, 200)}`);
   assert.equal(typeof json.error, 'string', label); assert.ok(json.error.length > 0, label);
   assert.equal(typeof json.code, 'string', label);
  }
  assert.doesNotMatch(text, /D1_ERROR|secret_column|SENTINEL/, `${label} leaked internal text`);
  const own = apiLines().filter(l => l.method === method && l.status === res.status);
  assert.ok(own.length >= 1, `${label} left no log line`);
  for (const l of lines) assert.doesNotMatch(l.text, new RegExp(SECRET), `${label} logged a secret`);
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(stray, [], `${label} left a rejected promise behind`);
 }
});
const stray = [];
process.on('unhandledRejection', e => {stray.push(e instanceof Error ? e.message : String(e));});

test('an unexpected throw is a logged generic 500; a missing table is the migration sentence, as readFailure classified it', async () => {
 asDev(); env.DB = throwingDb('D1_ERROR: disk I/O error');
 const {GET} = await route('sources');
 const res = await GET(dev('/api/sources'));
 assert.equal(res.status, 500);
 const body = await res.json();
 assert.equal(body.code, 'internal'); assert.deepEqual(body.sources, []);
 assert.doesNotMatch(body.error, /not initialized|disk/);
 const [line] = apiLines();
 assert.equal(line.level, 'error'); assert.equal(line.route, '/api/sources'); assert.equal(line.outcome, 'error');
 assert.equal(line.error_class, 'Error'); assert.match(line.error, /disk I\/O error/); assert.equal(typeof line.ms, 'number');

 lines = []; env.DB = throwingDb('D1_ERROR: no such table: sources: SQLITE_ERROR');
 const missing = await GET(dev('/api/sources'));
 assert.equal(missing.status, 503);
 const m = await missing.json();
 assert.equal(m.code, 'db_missing'); assert.match(m.error, /not initialized/);
});

test('a database failure on a write is a 500, a bad body is still a 400, and deliberate refusals keep their sentence', async () => {
 asDev(); env.DB = throwingDb();
 const {POST} = await route('sources');
 assert.equal((await POST(dev('/api/sources', 'POST', {id: 'x', enabled: true}))).status, 500);
 const bad = await POST(dev('/api/sources', 'POST', '{nope'));
 assert.equal(bad.status, 400); assert.equal((await bad.json()).code, 'invalid_json');
 const invalid = await POST(dev('/api/sources', 'POST', {id: 'x'}));
 assert.equal(invalid.status, 400); assert.equal((await invalid.json()).code, 'invalid_request');

 // serve(): ApiError and opted-in lib errors are the caller's to read; anything else is generic.
 const req = new Request('http://localhost/x');
 const refused = await api.serve('/x', req, async () => {throw new api.ApiError(409, 'refused', 'Over budget.', {requote: 1});});
 assert.equal(refused.status, 409); assert.deepEqual(await refused.json(), {requote: 1, error: 'Over budget.', code: 'refused'});
 const exposed = await api.serve('/x', req, async () => {throw new Error('Unknown account: x');}, {expose: e => /^Unknown account/.test(e.message) ? {status: 400, code: 'invalid_import'} : null});
 assert.deepEqual(await exposed.json(), {error: 'Unknown account: x', code: 'invalid_import'});
 const hidden = await api.serve('/x', req, async () => {throw new Error('SELECT * FROM posts failed');}, {expose: () => null, extra: {posts: []}});
 const h = await hidden.json();
 assert.equal(hidden.status, 500); assert.deepEqual(h.posts, []); assert.doesNotMatch(h.error, /SELECT/);
 // extra can never replace the stable core
 const core = api.apiError(400, 'invalid_request', 'Real.', {error: 'spoof', code: 'spoof'});
 assert.deepEqual(await core.json(), {error: 'Real.', code: 'invalid_request'});
 // Apify's own refusals are opted in by the routes that show them; a missing key is configuration.
 assert.deepEqual(api.apifyExposed(new Error('Missing APIFY_TOKEN in the Worker environment.')), {status: 503, code: 'not_configured'});
 assert.deepEqual(api.apifyExposed(new Error('Apify task t1 returned HTTP 401')), {status: 502, code: 'upstream'});
 assert.equal(api.apifyExposed(new Error('D1_ERROR: x')), null);
});

test('the queue and transcribe refusals and the lookup contract keep their shapes and statuses', async () => {
 asDev(); env.DB = throwingDb();
 const tr = await (await route('transcribe')).POST(dev('/api/transcribe', 'POST', {limit: 3}));
 assert.equal(tr.status, 403);
 const t = await tr.json();
 assert.equal(t.ran, false); assert.equal(t.code, 'disabled'); assert.equal(t.phase, 'disabled'); assert.ok(t.request_id);
 const lk = await (await route('lookup')).POST(dev('/api/lookup', 'POST', {}));
 assert.equal(lk.status, 400); assert.equal((await lk.json()).code, 'invalid_request');
 const q = await (await route('queue')).POST(dev('/api/queue', 'POST', 'nope'));
 assert.equal(q.status, 400); assert.deepEqual(await q.json(), {error: 'Invalid queue request', code: 'invalid_request'});
});

test('the log line carries no body, header, token, cookie or email, and scrub() strips them from error text', async () => {
 asDev(); env.DB = throwingDb(`D1_ERROR: failed for owner@example.com with Bearer ${SECRET} and ?token=${SECRET} eyJhbGciOi.eyJzdWIi.c2lnbmF0dXJl`);
 await (await route('queue')).POST(dev('/api/queue', 'POST', {post_id: 'caption ' + SECRET, status: 'saved', transcript: SECRET}, {'cf-access-jwt-assertion': SECRET, 'x-studio-agent-key': SECRET}));
 assert.ok(lines.length >= 1);
 for (const l of lines) {
  assert.doesNotMatch(l.text, new RegExp(SECRET));
  assert.doesNotMatch(l.text, /owner@example\.com|eyJhbGciOi/);
 }
 const [line] = apiLines();
 assert.deepEqual(Object.keys(line).filter(k => !['at', 'route', 'method', 'status', 'ms', 'outcome', 'code', 'error_class', 'error', 'auth_checks', 'level'].includes(k)), []);
 assert.equal(api.scrub('x'.repeat(1000)).length, 300);
});

// Access, signed the way Cloudflare signs it, with the key set served from a stub.
const {privateKey, publicKey} = await generateKeyPair('RS256');
const jwk = {...await exportJWK(publicKey), kid: 'k1', alg: 'RS256', use: 'sig'};
const access = {APP_ENV: 'production', ACCESS_TEAM_DOMAIN: 'https://studio-test.cloudflareaccess.com', ACCESS_AUD: 'studio', OWNER_EMAIL: 'owner@example.com', AGENT_ACCESS_AUD: 'agents', AGENT_CLIENT_ID: 'client-1.access', AGENT_API_KEY: 'agent-key-' + SECRET};
const sign = (claims, aud) => new SignJWT(claims).setProtectedHeader({alg: 'RS256', kid: 'k1'}).setIssuer(access.ACCESS_TEAM_DOMAIN).setAudience(aud).setSubject('s').setIssuedAt().setExpirationTime('5m').sign(privateKey);
const ownerJwt = await sign({email: access.OWNER_EMAIL}, access.ACCESS_AUD);
const agentJwt = await sign({common_name: access.AGENT_CLIENT_ID}, access.AGENT_ACCESS_AUD);
const keySet = () => {globalThis.fetch = async url => {if (String(url) === access.ACCESS_TEAM_DOMAIN + '/cdn-cgi/access/certs') return Response.json({keys: [jwk]}); throw new Error('network disabled');};};
const hosted = (path, headers = {}, method = 'GET') => new Request('https://studio.example.com' + path, {method, headers});

test('the Worker verifies once and the route reuses it: one full check per request, logged as auth_checks 1', async () => {
 keySet(); asDev(access); env.DB = throwingDb();
 const {GET} = await route('research');
 const req = hosted('/api/research', {'cf-access-jwt-assertion': ownerJwt});
 const res = await auth.authorizeOnce(req, env, () => GET(req));
 assert.equal(res.status, 400, 'admitted, then refused by the route for the missing id: ' + JSON.stringify(lines));
 const [line] = apiLines();
 assert.equal(line.auth_checks, 1, 'the route did not verify the JWT again');
 // Outside the Worker there is no verified context, so nothing is counted and nothing is skipped.
 assert.equal(auth.authChecks(), null);
});

test('a request that bypasses the Worker is still refused by the route itself', async () => {
 keySet(); asDev(access); env.DB = throwingDb();
 const {GET} = await route('research');
 assert.equal((await GET(hosted('/api/research?id=x'))).status, 401);
 assert.equal((await GET(hosted('/api/research?id=x', {'cf-access-jwt-assertion': 'forged'}))).status, 401);
 // Headers a client might try in place of a token change nothing: the verified context is memory, not a header.
 const spoof = await GET(hosted('/api/research?id=x', {'x-verified': '1', 'x-your_handle-verified': 'owner', 'cf-access-authenticated-user-email': access.OWNER_EMAIL}));
 assert.equal(spoof.status, 401);
 const body = await spoof.json();
 assert.equal(body.code, 'unauthorized');
});

test('inside a verified request, a request object with other credentials is checked in full, never waved through', async () => {
 keySet(); asDev(access);
 const ok = hosted('/api/data', {'cf-access-jwt-assertion': ownerJwt});
 const outcomes = await auth.authorizeOnce(ok, env, async () => {
  const same = await auth.authorize(new Request(ok.url, {headers: ok.headers}), env);
  const forged = await auth.authorize(hosted('/api/data', {'cf-access-jwt-assertion': 'forged'}), env);
  const crossSite = await auth.authorize(hosted('/api/queue', {'cf-access-jwt-assertion': ownerJwt, origin: 'https://attacker.example'}, 'POST'), env);
  return Response.json({same, forged: forged?.status, crossSite: crossSite?.status, checks: auth.authChecks()});
 });
 const r = await outcomes.json();
 assert.equal(r.same, null); assert.equal(r.forged, 401); assert.equal(r.crossSite, 403);
 assert.equal(r.checks, 3, 'the two mismatched requests each ran the full check');
 // A refused request never runs the app.
 let ran = false;
 const denied = await auth.authorizeOnce(hosted('/api/data'), env, async () => {ran = true; return new Response('x');});
 assert.equal(denied.status, 401); assert.equal(ran, false);
});

test('New formats: a bearer token cannot start a sweep, dismiss or film; only the owner can, and the route itself refuses too', async () => {
 keySet(); asDev({...access, INGEST_TOKEN: 'ingest-' + SECRET}); env.DB = throwingDb();
 const {POST} = await route('formats');
 const bearer = {authorization: 'Bearer ingest-' + SECRET, origin: 'https://studio.example.com', 'content-type': 'application/json'};
 // The fourth body is the paid one: a sweep carrying a confirmed Instagram price. A bearer token must not get it started.
 for (const body of [undefined, {action: 'sweep'}, {action: 'dismiss', id: 'abcdef123'}, {action: 'sweep', instagram_max_usd: 0.429}]) {
  const req = new Request('https://studio.example.com/api/formats', {method: 'POST', headers: bearer, body: body === undefined ? undefined : JSON.stringify(body)});
  let reached = false;
  const door = await auth.authorizeOnce(req, env, async () => {reached = true; return new Response('ran');});
  assert.equal(door.status, 401, 'the Worker door refuses the bearer'); assert.equal(reached, false);
  assert.equal((await POST(req.clone())).status, 401, 'and so does the route on its own');
 }
 // The same bearer still works where it is meant to, so the refusal above is about the path, not a broken token.
 const sync = await auth.authorize(new Request('https://studio.example.com/api/sync', {method: 'POST', headers: bearer}), env);
 assert.equal(sync, null);
 // The owner is admitted: the throwing database then fails the sweep with the generic sentence, never its text.
 const owner = await auth.authorizeOnce(hosted('/api/formats', {'cf-access-jwt-assertion': ownerJwt, origin: 'https://studio.example.com'}, 'POST'), env, () => POST(hosted('/api/formats', {'cf-access-jwt-assertion': ownerJwt, origin: 'https://studio.example.com'}, 'POST')));
 assert.equal(owner.status, 500); assert.doesNotMatch(await owner.text(), /D1_ERROR/);
});

test('Decode: a bearer token cannot buy a sweep or remove a creator; the door and the route both refuse it', async () => {
 keySet(); asDev({...access, INGEST_TOKEN: 'ingest-' + SECRET, DECODE_FINDER_ENABLED: '1', APIFY_TOKEN: 'apify-' + SECRET}); env.DB = throwingDb();
 const {POST} = await route('decode');
 const bearer = {authorization: 'Bearer ingest-' + SECRET, origin: 'https://studio.example.com', 'content-type': 'application/json'};
 // The second body is the paid one: a sweep carrying the confirmed price, with the switch on and a key present.
 for (const body of [undefined, {action: 'sweep', max_usd: 0.552}, {action: 'remove', platform: 'Instagram', creator: 'someone'}]) {
  const req = new Request('https://studio.example.com/api/decode', {method: 'POST', headers: bearer, body: body === undefined ? undefined : JSON.stringify(body)});
  let reached = false;
  const door = await auth.authorizeOnce(req, env, async () => {reached = true; return new Response('ran');});
  assert.equal(door.status, 401, 'the Worker door refuses the bearer'); assert.equal(reached, false);
  assert.equal((await POST(req.clone())).status, 401, 'and so does the route on its own');
 }
});

test('the agent door: Hot now through /api/agent/hot verifies once, and the MCP derived GET still checks in full', async () => {
 keySet(); asDev({...access, AGENT_RL: {limit: async () => ({success: true})}}); env.DB = throwingDb();
 const headers = {'cf-access-jwt-assertion': agentJwt, 'x-studio-agent-key': access.AGENT_API_KEY};
 const req = hosted('/api/agent/hot', headers);
 const {GET} = await route('agent/hot');
 const res = await auth.authorizeOnce(req, env, async () => {const r = await GET(req); return Response.json({status: r.status, body: await r.json(), checks: auth.authChecks()});});
 const seen = await res.json();
 assert.equal(seen.status, 500); assert.deepEqual(seen.body, {error: 'Hot now is unavailable.', code: 'unavailable'});
 assert.equal(seen.checks, 1, 'the agent route reads Hot now itself now, so the Worker check is the only one');
 // A throw inside an agent handler is the shared generic 500, code included, with no internal text.
 const {agentRoute} = await load('/lib/agent-api.ts');
 const thrown = await auth.authorizeOnce(req, env, () => agentRoute(req, '/api/agent/hot', env, async () => {throw new Error(DB_TEXT);}));
 assert.equal(thrown.status, 500); assert.deepEqual(await thrown.json(), {error: 'Agent request failed.', code: 'internal'});
 const post = hosted('/api/agent/mcp', headers, 'POST');
 const derived = await auth.authorizeOnce(post, env, async () => {
  const same = await auth.authorize(new Request(post.url, {method: 'GET', headers}), env);
  const wrongKey = await auth.authorize(new Request(post.url, {method: 'GET', headers: {...headers, 'x-studio-agent-key': 'wrong'}}), env);
  return Response.json({same, wrongKey: wrongKey?.status, checks: auth.authChecks()});
 });
 assert.deepEqual(await derived.json(), {same: null, wrongKey: 401, checks: 2});
});

test('agent queue: a refusal is 400 refused, a database fault is a generic 500, writes off is 403', async () => {
 keySet(); asDev({...access, AGENT_RL: {limit: async () => ({success: true})}, AGENT_WRITE_ENABLED: '1'}); env.DB = throwingDb();
 const headers = {'cf-access-jwt-assertion': agentJwt, 'x-studio-agent-key': access.AGENT_API_KEY, 'content-type': 'application/json'};
 const {POST} = await route('agent/queue');
 const call = body => {const r = hosted('/api/agent/queue', headers, 'POST'); return auth.authorizeOnce(r, env, () => POST(new Request(r.url, {method: 'POST', headers, body: JSON.stringify(body)})));};
 const refused = await call({post_id: 1, status: 'nope'});
 assert.equal(refused.status, 400); assert.deepEqual(await refused.json(), {error: 'Invalid queue request', code: 'refused'});
 const fault = await call({post_id: 'instagram:1', status: 'saved'});
 assert.equal(fault.status, 500); assert.deepEqual(await fault.json(), {error: 'Save failed.', code: 'internal'});
 env.AGENT_WRITE_ENABLED = '0';
 const off = await call({post_id: 'instagram:1', status: 'saved'});
 assert.equal(off.status, 403); assert.equal((await off.json()).code, 'writes_disabled');
});

test('auth refusals carry a code', async () => {
 asDev(access);
 const cases = [[hosted('/api/data'), 401, 'unauthorized'], [hosted('/api/%E0%A4%A'), 400, 'bad_path'], [hosted('/api/agentx'), 403, 'forbidden']];
 for (const [req, status, code] of cases) {const r = await auth.authorize(req, env); assert.equal(r.status, status); assert.equal((await r.json()).code, code);}
 const r = await auth.authorize(hosted('/api/data'), {APP_ENV: 'production'});
 assert.equal(r.status, 503); assert.equal((await r.json()).code, 'not_configured');
 const local = await auth.authorize(new Request('http://localhost/api/queue', {method: 'POST'}), {APP_ENV: 'development'});
 assert.equal(local.status, 403); assert.equal((await local.json()).code, 'cross_origin');
});

test('/api/data answers 304 with no body to the tag it gave, and the full body once the answer changes', async () => {
 asDev();
 env.DB = seedDb(world()).db;
 const {GET} = await route('data');
 const first = await GET(dev('/api/data'));
 const tag = first.headers.get('etag');
 assert.equal(first.status, 200);
 assert.match(tag, /^"[0-9a-f]{32}"$/);
 assert.equal(first.headers.get('cache-control'), 'private, no-cache');
 assert.ok((await first.json()).posts.length > 0);
 // A compressing proxy marks the tag weak, and a browser may send several.
 for (const sent of [tag, 'W/' + tag, '"other", ' + tag]) {
  const again = await GET(dev('/api/data', 'GET', undefined, {'if-none-match': sent}));
  assert.equal(again.status, 304, sent);
  assert.equal(again.headers.get('etag'), tag);
  assert.equal(await again.text(), '');
 }
 assert.equal((await GET(dev('/api/data', 'GET', undefined, {'if-none-match': '"0123456789abcdef0123456789abcdef"'}))).status, 200);
 // A changed answer is a new tag, so the browser's copy is replaced rather than reused.
 await env.DB.prepare("INSERT INTO remake_queue (post_id,status,updated_at) VALUES ('x-new','saved','2026-11-14T00:00:00.000Z')").run();
 const changed = await GET(dev('/api/data', 'GET', undefined, {'if-none-match': tag}));
 assert.equal(changed.status, 200);
 assert.notEqual(changed.headers.get('etag'), tag);
 assert.ok((await changed.json()).queue.some(q => q.post_id === 'x-new'));
});

test('/api/data counts posts Jev gave up on apart from the waiting backlog', async () => {
 asDev();
 const d = seedDb(world());
 env.DB = d.db;
 const R = await load('/lib/posts-read.ts');
 const J = await load('/lib/jev.ts');
 const stored = await R.readListPosts(d.db);
 const stale = stored.filter(p => !p.example && J.hasText(p) && J.needsLabel(p));
 assert.ok(stale.length > 3);
 const now = new Date(), later = new Date(now.getTime() + 86400000).toISOString();
 const entry = (p, next_at) => ({hash: J.inputHash(p), attempts: 3, transient: 0, last_error: 'bad shape', last_at: now.toISOString(), next_at});
 // Two given up, one only backing off, one given up about older text (a changed hash is asked again, so it waits).
 const book = {[stale[0].id]: entry(stale[0], null), [stale[1].id]: entry(stale[1], null), [stale[2].id]: entry(stale[2], later), [stale[3].id]: {...entry(stale[3], null), hash: 'old'}};
 await J.writeFailures(d.db, 'posts', book, now);
 const res = await (await route('data')).GET(dev('/api/data'));
 assert.equal(res.status, 200);
 const {jev} = await res.json();
 assert.equal(jev.givenUp, 2);
 assert.equal(jev.backlog, stale.length - 2);
 assert.equal(jev.current, jev.eligible - stale.length, 'current is unchanged: given-up posts are still not labelled');
});

test('the empty database fixture still answers /api/sources through serve without an error', async () => {
 asDev(); env.DB = database().db;
 const res = await (await route('sources')).GET(dev('/api/sources'));
 assert.equal(res.status, 200);
 assert.equal((await res.json()).error, null);
 assert.equal(apiLines()[0].outcome, 'ok');
});

test('the cron stores a sentence in sources.last_error, never raw database or upstream text', async () => {
 assert.equal(api.storedError(new Error(DB_TEXT)), 'The scheduled sync failed. The Worker log (wrangler tail) has the details; the next hourly run will try again.');
 assert.equal(api.storedError('not an error'), api.storedError(new Error(DB_TEXT)));
 // An Apify refusal is your to act on, so it keeps its words, scrubbed of any token.
 assert.equal(api.storedError(new Error('Apify rejected the key: Bearer abc123')), 'Apify rejected the key: Bearer [redacted]');
 const worker = await import('node:fs').then(fs => fs.readFileSync(new URL('../worker/index.ts', import.meta.url), 'utf8'));
 assert.match(worker, /\.bind\(storedError\(error\), new Date\(\)\.toISOString\(\)\)/);
});
