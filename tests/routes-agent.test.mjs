// The agent API through the real route files in app/api/agent/*: brief, audit, own, competitors, decode, hot, queue and mcp.
// tests/agent-access.test.mjs checks the door on a made-up path; this file sends signed requests to the routes themselves and
// reads what an outside agent would: the status, the no-store header, the shape, the `?days=` fallback, the rate limit and
// the write switch. No network (fetch serves only the Access key set) and no spend.
import assert from 'node:assert/strict';
import test, {after, beforeEach, afterEach, mock} from 'node:test';
import {generateKeyPair, exportJWK, SignJWT} from 'jose';
import {routeHarness} from './fixtures/route-harness.mjs';
import {seedDb, world} from './fixtures/post-world.mjs';

const h = await routeHarness();
after(h.close);
const {env, asDev, route} = h;

const {privateKey, publicKey} = await generateKeyPair('RS256');
const jwk = {...await exportJWK(publicKey), kid: 'k1', alg: 'RS256', use: 'sig'};
const access = {APP_ENV: 'production', ACCESS_TEAM_DOMAIN: 'https://studio-test.cloudflareaccess.com', ACCESS_AUD: 'studio', OWNER_EMAIL: 'owner@example.com', AGENT_ACCESS_AUD: 'agents', AGENT_CLIENT_ID: 'client-1.access', AGENT_API_KEY: 'agent-key-for-tests'};
const sign = (claims, aud) => new SignJWT(claims).setProtectedHeader({alg: 'RS256', kid: 'k1'}).setIssuer(access.ACCESS_TEAM_DOMAIN).setAudience(aud).setSubject('s').setIssuedAt().setExpirationTime('5m').sign(privateKey);
const agentJwt = await sign({common_name: access.AGENT_CLIENT_ID}, access.AGENT_ACCESS_AUD);
const ownerJwt = await sign({email: access.OWNER_EMAIL}, access.ACCESS_AUD);
const agent = {'cf-access-jwt-assertion': agentJwt, 'x-studio-agent-key': access.AGENT_API_KEY};

const realFetch = globalThis.fetch;
const realConsole = {log: console.log, error: console.error, warn: console.warn};
beforeEach(() => {
 for (const k of ['log', 'error', 'warn']) console[k] = () => {};
 globalThis.fetch = async url => {if (String(url) === access.ACCESS_TEAM_DOMAIN + '/cdn-cgi/access/certs') return Response.json({keys: [jwk]}); throw new Error('network disabled in tests: ' + new URL(String(url)).host);};
});
afterEach(() => {Object.assign(console, realConsole); globalThis.fetch = realFetch;});

const allow = {limit: async () => ({success: true})};
const setup = (extra = {}) => {asDev({...access, AGENT_RL: allow, ...extra}); const d = seedDb(world()); env.DB = d.db; return d;};
const url = path => 'https://studio.example.com' + path;
const get = async (name, path, headers = agent) => {const res = await (await route('agent/' + name)).GET(new Request(url(path), {headers})); const text = await res.text(); let body = null; try {body = JSON.parse(text);} catch {} return {res, body};};

const READ_ROUTES = [
 ['brief', '/api/agent/brief', ['now', 'days', 'limit', 'candidates', 'keepers', 'pending', 'skipped', 'own_last_14d', 'avoid']],
 ['audit', '/api/agent/audit', ['now', 'days', 'scope', 'own', 'competitors']],
 ['own', '/api/agent/own', ['now', 'days', 'summary', 'posts', 'error']],
 ['competitors', '/api/agent/competitors', ['watchlist', 'accounts', 'creators', 'error']],
 ['decode', '/api/agent/decode', ['now', 'days', 'summary', 'formats', 'videos', 'weeks', 'outside']],
 ['hot', '/api/agent/hot', ['now', 'items', 'blowing', 'viral', 'error']],
 ['queue', '/api/agent/queue', ['queue', 'error']],
];

test('every agent read route answers 200 with a signed agent request, no-store, with its documented keys', async () => {
 setup();
 for (const [name, path, keys] of READ_ROUTES) {
  const {res, body} = await get(name, path);
  assert.equal(res.status, 200, path + ' ' + JSON.stringify(body)?.slice(0, 200));
  assert.equal(res.headers.get('cache-control'), 'no-store', path);
  for (const k of keys) assert.ok(k in body, `${path} has ${k}`);
 }
});

test('every agent route, GET and POST, refuses a request with no credentials, an owner token or a missing key, before it reads anything', async () => {
 setup(); env.DB = {prepare() {throw new Error('the route touched the database before authorizing');}, batch() {throw new Error('db');}};
 const bad = [['no credentials', {}], ['owner JWT only', {'cf-access-jwt-assertion': ownerJwt}], ['agent JWT without the key', {'cf-access-jwt-assertion': agentJwt}], ['key without a JWT', {'x-studio-agent-key': access.AGENT_API_KEY}], ['wrong key', {...agent, 'x-studio-agent-key': 'wrong'}]];
 for (const name of ['brief', 'audit', 'own', 'competitors', 'decode', 'hot', 'queue', 'mcp']) {
  const mod = await route('agent/' + name);
  for (const [why, headers] of bad) {
   for (const method of ['GET', 'POST'].filter(m => typeof mod[m] === 'function')) {
    const res = await mod[method](new Request(url('/api/agent/' + name), {method, headers: {...headers, 'content-type': 'application/json', origin: 'https://studio.example.com'}, body: method === 'POST' ? '{}' : undefined}));
    assert.ok([401, 403].includes(res.status), `${method} /api/agent/${name} with ${why} answered ${res.status}`);
    assert.equal((await res.json()).code === undefined, false, 'a refusal carries a code');
   }
  }
 }
});

test('?days= outside each route\'s allow-list is a 400, never silently replaced; absent is the default', async () => {
 setup();
 for (const [name, allowed] of [['brief', '7, 14, 30, 90'], ['audit', '7, 14, 30, 60, 90'], ['own', '7, 14, 30, 90'], ['decode', '7, 14, 30']]) {
  for (const bad of ['21', 'abc', '', '-5']) {
   const r = await get(name, `/api/agent/${name}?days=${bad}`);
   assert.equal(r.res.status, 400, `${name} days=${bad}`);
   assert.deepEqual(r.body, {error: `days must be one of ${allowed}.`, code: 'invalid_request'});
  }
 }
 assert.equal((await get('brief', '/api/agent/brief')).body.days, 14, 'brief defaults to 14');
 assert.equal((await get('brief', '/api/agent/brief?days=30')).body.days, 30);
 assert.equal((await get('audit', '/api/agent/audit')).body.days, 30, 'audit defaults to 30');
 assert.equal((await get('audit', '/api/agent/audit?days=60')).body.days, 60);
 assert.equal((await get('own', '/api/agent/own')).body.days, 30, 'own defaults to 30');
 assert.equal((await get('decode', '/api/agent/decode')).body.days, 7, 'decode defaults to the page\'s 7');
 assert.equal((await get('decode', '/api/agent/decode?days=14')).body.days, 14);
});

test('brief ?limit= takes 1..4 keepers and refuses anything else with a 400; audit rejects an unknown scope with a 400', async () => {
 setup();
 // The shared fixture world is dated 2026-11-07, so the brief's 14-day window only holds it while the clock is near that day. Freeze the clock there.
 mock.timers.enable({apis: ['Date'], now: Date.UTC(2026, 10, 7, 16)});
 try {
 const keepers = async q => (await get('brief', '/api/agent/brief' + q)).body.keepers.length;
 assert.equal(await keepers(''), 4);
 for (const bad of ['abc', '99', '0']) {
  const r = await get('brief', '/api/agent/brief?limit=' + bad);
  assert.equal(r.res.status, 400); assert.deepEqual(r.body, {error: 'limit must be one of 1, 2, 3, 4.', code: 'invalid_request'});
 }
 assert.equal(await keepers('?limit=2'), 2);
 assert.equal(await keepers('?limit=1'), 1);
 const scope = await get('audit', '/api/agent/audit?scope=everything');
 assert.equal(scope.res.status, 400); assert.equal(scope.body.code, 'invalid_request');
 } finally { mock.timers.reset(); }
 assert.equal((await get('audit', '/api/agent/audit?scope=own')).body.scope, 'own');
});

test('hot ?limit= takes 1..30 stories, defaults to 10 and refuses anything else; the answer carries only what the agent is shown', async () => {
 const d = setup();
 const insert = d.sql.prepare('INSERT INTO hot_items (id,source,published_at,first_seen_at,fetched_at,velocity,payload,jev) VALUES (?,?,?,?,?,NULL,?,NULL)');
 for (let i = 0; i < 45; i++) {
  const at = new Date(Date.now() - (i + 1) * 1800000).toISOString();
  insert.run('hn:' + i, 'hn', at, at, at, JSON.stringify({id: 'hn:' + i, source: 'hn', channel: 'Hacker News front page', title: 'alpha' + i + ' bravo' + i + ' ex3' + i + ' delta' + i + ' echo' + i, url: 'https://example.com/s' + i, discussion_url: null, publisher: null, snippet: null, published_at: at, score: 100 + i, comments: 5, rank: i + 1, of: 45}));
 }
 const count = async q => (await get('hot', '/api/agent/hot' + q)).body.items.length;
 assert.equal(await count(''), 10, 'the default is the tool table\'s 10');
 assert.equal(await count('?limit=3'), 3);
 assert.equal(await count('?limit=30'), 30);
 for (const bad of ['0', '31', 'abc', '']) {
  const r = await get('hot', '/api/agent/hot?limit=' + bad);
  assert.equal(r.res.status, 400, 'limit=' + bad); assert.equal(r.body.code, 'invalid_request');
 }
 const {res, body} = await get('hot', '/api/agent/hot?limit=5');
 assert.equal(res.status, 200);
 assert.deepEqual(Object.keys(body).sort(), ['blowing', 'error', 'items', 'now', 'viral']);
 assert.ok(JSON.stringify(body).length < 20000, 'five stories are a few KB, not the whole week');
 assert.ok(!('health' in body) && !('youtube' in body), 'run health and quota state are not read, let alone sent');
});

test('the rate limiter runs on a real route: a refused call is 429 with Retry-After, a missing binding or a limiter error is 503', async () => {
 setup({AGENT_RL: {limit: async () => ({success: false})}});
 const limited = await get('own', '/api/agent/own');
 assert.equal(limited.res.status, 429); assert.equal(limited.body.code, 'rate_limited'); assert.equal(limited.res.headers.get('retry-after'), '60');
 assert.equal(limited.res.headers.get('cache-control'), 'no-store');
 setup({AGENT_RL: undefined});
 const missing = await get('own', '/api/agent/own');
 assert.equal(missing.res.status, 503); assert.equal(missing.body.code, 'rate_limiter_unavailable');
 setup({AGENT_RL: {limit: async () => {throw new Error('limiter down');}}});
 assert.equal((await get('own', '/api/agent/own')).res.status, 503, 'a limiter error fails closed');
 // The limit is keyed by client, and a refused request never reaches the reader.
 const keys = [];
 setup({AGENT_RL: {limit: async ({key}) => {keys.push(key); return {success: false};}}});
 env.DB = {prepare() {throw new Error('read after a refusal');}};
 assert.equal((await get('brief', '/api/agent/brief')).res.status, 429);
 assert.deepEqual(keys, [access.AGENT_CLIENT_ID]);
});

test('a database failure inside an agent route is a generic 500 that carries no internal text', async () => {
 setup(); const fail = async () => {throw new Error('D1_ERROR: no such table: secret_table_xyz');};
 const statement = {bind() {return statement;}, all: fail, first: fail, run: fail, raw: fail};
 env.DB = {prepare() {return statement;}, batch: fail};
 for (const [name, path] of READ_ROUTES) {
  const {res, body} = await get(name, path);
  assert.equal(res.status, 500, path); assert.doesNotMatch(JSON.stringify(body), /D1_ERROR|secret_table/, path);
  assert.equal(typeof body.code, 'string', path);
 }
});

test('the film list over the agent API: reads, a write is 403 until AGENT_WRITE_ENABLED is exactly "1", then it is the owner rules', async () => {
 const d = setup();
 const post = (body, headers = agent) => route('agent/queue').then(m => m.POST(new Request(url('/api/agent/queue'), {method: 'POST', headers: {...headers, 'content-type': 'application/json'}, body: JSON.stringify(body)})));
 const off = await post({post_id: 'creator4-Instagram-p10', status: 'saved'});
 assert.equal(off.status, 403); assert.equal((await off.json()).code, 'writes_disabled');
 setup({AGENT_WRITE_ENABLED: 'true'});
 assert.equal((await post({post_id: 'creator4-Instagram-p10', status: 'saved'})).status, 403, 'only the exact string "1" turns writes on');
 const on = setup({AGENT_WRITE_ENABLED: '1'});
 const own = await post({post_id: 'own3', status: 'saved'});
 assert.equal(own.status, 400); assert.equal((await own.json()).code, 'refused');
 const ok = await post({post_id: 'creator4-Instagram-p10', status: 'saved'});
 assert.equal(ok.status, 200); assert.deepEqual(await ok.json(), {ok: true});
 const read = await get('queue', '/api/agent/queue');
 assert.deepEqual(read.body.queue.map(q => q.post?.id ?? q.post_id ?? q.id), ['creator4-Instagram-p10']);
 assert.equal(on.sql.prepare('SELECT COUNT(*) n FROM remake_queue').get().n, 1);
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM remake_queue').get().n, 0, 'the earlier refused writes left nothing in the first database');
 const notJson = await route('agent/queue').then(m => m.POST(new Request(url('/api/agent/queue'), {method: 'POST', headers: {...agent, 'content-type': 'application/json'}, body: 'nope'})));
 assert.equal(notJson.status, 400);
});

test('/api/agent/mcp: GET and DELETE are 405 once authorized, and a signed POST speaks JSON-RPC through the same readers', async () => {
 setup();
 const mod = await route('agent/mcp');
 for (const method of ['GET', 'DELETE']) {
  const res = await mod[method](new Request(url('/api/agent/mcp'), {method, headers: agent}));
  assert.equal(res.status, 405, method);
  assert.equal((await mod[method](new Request(url('/api/agent/mcp'), {method}))).status, 401, method + ' without credentials');
 }
 const rpc = async (method, params, id = 1) => {
  const res = await mod.POST(new Request(url('/api/agent/mcp'), {method: 'POST', headers: {...agent, 'content-type': 'application/json'}, body: JSON.stringify({jsonrpc: '2.0', id, method, params})}));
  return {res, body: await res.json()};
 };
 const init = await rpc('initialize', {protocolVersion: '2025-03-26', capabilities: {}, clientInfo: {name: 't', version: '1'}});
 assert.equal(init.res.status, 200); assert.equal(init.body.result.protocolVersion, '2025-03-26');
 const list = await rpc('tools/list', {}, 2);
 const names = list.body.result.tools.map(t => t.name);
 for (const n of ['what_should_i_record_today', 'hot_now', 'film_list']) assert.ok(names.includes(n), n + ' in ' + names.join(','));
 const call = await rpc('tools/call', {name: 'competitors', arguments: {}}, 3);
 assert.equal(call.res.status, 200); assert.ok(!call.body.result.isError, JSON.stringify(call.body).slice(0, 300));
 const hot = await rpc('tools/call', {name: 'hot_now', arguments: {}}, 4);
 assert.ok(!hot.body.result.isError, 'Hot now through MCP reuses the agent door: ' + JSON.stringify(hot.body).slice(0, 300));
});
