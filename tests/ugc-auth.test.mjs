// /api/ugc behind the owner door, proved with real requests instead of a regex of the route source (the old check in
// tests/ugc-pay.test.mjs broke on any reformat and never sent an unauthenticated request), plus the payment endpoints'
// validation and the promise that client accounts never ride along in /api/data.
// No network and no spend: fetch serves only the Access key set; the sync that POST would run is never reached.
import assert from 'node:assert/strict';
import test, {after, beforeEach, afterEach} from 'node:test';
import {generateKeyPair, exportJWK, SignJWT} from 'jose';
import {routeHarness} from './fixtures/route-harness.mjs';
import {database} from './fixtures/post-world.mjs';

const h = await routeHarness();
after(h.close);
const {env, asDev, route} = h;

const {privateKey, publicKey} = await generateKeyPair('RS256');
const jwk = {...await exportJWK(publicKey), kid: 'k1', alg: 'RS256', use: 'sig'};
const access = {APP_ENV: 'production', ACCESS_TEAM_DOMAIN: 'https://studio-test.cloudflareaccess.com', ACCESS_AUD: 'studio', OWNER_EMAIL: 'owner@example.com', AGENT_ACCESS_AUD: 'agents', AGENT_CLIENT_ID: 'client-1.access', AGENT_API_KEY: 'agent-key-for-tests', INGEST_TOKEN: 'ingest-token-for-tests'};
const sign = (claims, aud) => new SignJWT(claims).setProtectedHeader({alg: 'RS256', kid: 'k1'}).setIssuer(access.ACCESS_TEAM_DOMAIN).setAudience(aud).setSubject('s').setIssuedAt().setExpirationTime('5m').sign(privateKey);
const ownerJwt = await sign({email: access.OWNER_EMAIL}, access.ACCESS_AUD);
const agentJwt = await sign({common_name: access.AGENT_CLIENT_ID}, access.AGENT_ACCESS_AUD);

const realFetch = globalThis.fetch;
const realConsole = {log: console.log, error: console.error, warn: console.warn};
beforeEach(() => {
 for (const k of ['log', 'error', 'warn']) console[k] = () => {};
 globalThis.fetch = async url => {if (String(url) === access.ACCESS_TEAM_DOMAIN + '/cdn-cgi/access/certs') return Response.json({keys: [jwk]}); throw new Error('network disabled in tests: ' + new URL(String(url)).host);};
});
afterEach(() => {Object.assign(console, realConsole); globalThis.fetch = realFetch;});

const hosted = (method, body, headers = {}) => new Request('https://studio.example.com/api/ugc', {method, headers: {'content-type': 'application/json', origin: 'https://studio.example.com', ...headers}, body: body === undefined ? undefined : JSON.stringify(body)});
const owner = {'cf-access-jwt-assertion': ownerJwt};
const untouchable = {prepare() {throw new Error('the route read the database before authorizing');}, batch() {throw new Error('db');}};

test('hosted /api/ugc refuses GET, POST and DELETE with no credentials, a bearer, an agent token or a forged JWT, and never reads the database', async () => {
 asDev(access); env.DB = untouchable;
 const mod = await route('ugc');
 const credentials = {
  none: {},
  'ingest bearer': {authorization: 'Bearer ' + access.INGEST_TOKEN},
  'agent JWT and key': {'cf-access-jwt-assertion': agentJwt, 'x-studio-agent-key': access.AGENT_API_KEY},
  'forged JWT': {'cf-access-jwt-assertion': 'forged.jwt.value'},
 };
 for (const [who, headers] of Object.entries(credentials)) {
  for (const [method, body] of [['GET'], ['POST', {action: 'log_payment', client: 'client_c', paid_on: '2026-11-01', amount_usd: 10}], ['DELETE', {id: 'p1'}]]) {
   const res = await mod[method](hosted(method, body, headers));
   assert.equal(res.status, 401, `${method} with ${who}`);
   assert.equal((await res.json()).code, 'unauthorized', `${method} with ${who}`);
  }
 }
});

test('the signed-in owner reaches /api/ugc: an empty page reads, a payment validates and saves, reads back, and deletes', async () => {
 asDev(access); const d = database(); env.DB = d.db;
 const mod = await route('ugc');
 const send = async (method, body) => {const res = await mod[method](hosted(method, body, owner)); return {res, body: await res.json()};};
 const page = await send('GET');
 assert.equal(page.res.status, 200); assert.equal(page.res.headers.get('cache-control'), 'no-store');
 assert.deepEqual(page.body.payments, []); assert.ok(page.body.clients.some(c => c.name === 'Client C'));
 // Validation answers 400 with the field named, and writes nothing.
 for (const [why, patch] of [['a negative amount', {amount_usd: -5}], ['a zero amount', {amount_usd: 0}], ['a US-style date', {paid_on: '11/01/2026'}], ['an impossible type', {amount_usd: 'ten'}], ['no client', {client: ''}]]) {
  const r = await send('POST', {action: 'log_payment', client: 'client_c', paid_on: '2026-11-01', amount_usd: 10, ...patch});
  assert.equal(r.res.status, 400, why); assert.equal(r.body.code, 'invalid_request', why);
 }
 const unknown = await send('POST', {action: 'log_payment', client: 'nobody', paid_on: '2026-11-01', amount_usd: 10});
 assert.equal(unknown.res.status, 400); assert.match(unknown.body.error, /^Unknown client: nobody/);
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM ugc_payments').get().n, 0, 'no refused payment was stored');
 const saved = await send('POST', {action: 'log_payment', client: 'client_c', paid_on: '2026-11-01', amount_usd: 120.456, note: ' October '});
 assert.equal(saved.res.status, 200); assert.equal(saved.body.payment.amount_usd, 120.46); assert.equal(saved.body.payment.note, 'October');
 assert.equal((await send('GET')).body.payments.length, 1);
 assert.equal((await send('DELETE', {})).res.status, 400);
 const missing = await send('DELETE', {id: 'no-such-payment'});
 assert.equal(missing.res.status, 404); assert.equal(missing.body.deleted, false);
 const gone = await send('DELETE', {id: saved.body.payment.id});
 assert.equal(gone.res.status, 200); assert.equal(gone.body.deleted, true);
 assert.equal((await send('GET')).body.payments.length, 0);
});

test('UGC accounts and payments never travel through /api/data', async () => {
 asDev(); const d = database(); env.DB = d.db;
 d.sql.prepare("INSERT INTO ugc_posts (id,account_id,published_at,url,observed_at) VALUES ('tiktok:1','tiktok-example_ugc_04','2026-10-06T00:00:00Z','https://www.tiktok.com/@example_ugc_04/video/1','2026-10-08T00:00:00Z')").run();
 const ugc = await route('ugc');
 const paid = await ugc.POST(h.dev('/api/ugc', 'POST', {action: 'log_payment', client: 'client_c', paid_on: '2026-11-01', amount_usd: 777.77, note: 'UGC-ONLY-MARKER'}));
 assert.equal(paid.status, 200);
 const res = await (await route('data')).GET(h.dev('/api/data'));
 assert.equal(res.status, 200);
 const text = JSON.stringify(await res.json());
 assert.doesNotMatch(text, /example_ugc_04|UGC-ONLY-MARKER|777\.77|ugc_posts|payments/i);
});
