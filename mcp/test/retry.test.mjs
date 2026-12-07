import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createClient, AgentError, cloudflareCode} from '../src/client.mjs';
import {runCli} from '../src/cli.mjs';
import {CREDS} from './helpers.mjs';

// Scripted fetch: each call pops the next step. A step is a Response-like spec or an Error to throw.
function script(steps) {
 const calls = [];
 const fetchImpl = async (url, init) => {
  calls.push({url: String(url), method: init.method});
  const step = steps[Math.min(calls.length - 1, steps.length - 1)];
  if (step instanceof Error) throw step;
  const {status = 200, body = '{}', headers = {}} = step;
  return new Response(status === 204 ? null : body, {status, headers});
 };
 return {fetchImpl, calls};
}
const sleeps = [];
const opts = (fetchImpl) => ({env: {...CREDS, STUDIO_URL: 'http://x.test'}, fetchImpl, sleepImpl: async (ms) => { sleeps.push(ms); }});
const netErr = (code) => Object.assign(new TypeError('fetch failed'), {cause: {code}});
const CF1102 = {status: 503, body: 'error code: 1102'};
const OK = {body: '{"ok":true}'};

test('cloudflareCode parses plain-text edge errors only', () => {
 assert.equal(cloudflareCode('error code: 1102'), '1102');
 assert.equal(cloudflareCode('  Error code: 1015\n'), '1015');
 assert.equal(cloudflareCode('{"error":"x"}'), null);
});

test('1102 on a read is retried with backoff and then succeeds', async () => {
 sleeps.length = 0;
 const s = script([CF1102, CF1102, OK]);
 assert.deepEqual(await createClient(opts(s.fetchImpl)).get('hot'), {ok: true});
 assert.equal(s.calls.length, 3);
 assert.deepEqual(sleeps, [500, 1500]);
});

test('persistent 1102 gives a Cloudflare message with the code, not the config message', async () => {
 const s = script([CF1102]);
 await assert.rejects(createClient(opts(s.fetchImpl)).get('hot'), (e) => {
  assert.equal(e.code, 'worker_limit');
  assert.equal(e.cfCode, '1102');
  assert.match(e.message, /1102/);
  assert.match(e.message, /CPU or memory/);
  assert.doesNotMatch(e.message, /not configured/);
  return true;
 });
 assert.equal(s.calls.length, 3); // 1 try + 2 retries
});

test('app JSON 503 keeps the config message and is not retried', async () => {
 const s = script([{status: 503, body: '{"error":"Agent access is not configured."}'}]);
 await assert.rejects(createClient(opts(s.fetchImpl)).get('hot'), (e) => e.code === 'not_configured' && /not configured/.test(e.message));
 assert.equal(s.calls.length, 1);
});

test('502 and 504 retry; plain 500 does not', async () => {
 for (const status of [502, 504]) {
  const s = script([{status, body: '<html>bad gateway</html>'}, OK]);
  assert.deepEqual(await createClient(opts(s.fetchImpl)).get('hot'), {ok: true});
  assert.equal(s.calls.length, 2);
 }
 const s = script([{status: 500, body: '{"error":"boom"}'}]);
 await assert.rejects(createClient(opts(s.fetchImpl)).get('hot'), (e) => /Server error \(500\): boom/.test(e.message));
 assert.equal(s.calls.length, 1);
});

test('other Cloudflare codes are shown and labelled as edge errors', async () => {
 const s = script([{status: 403, body: '{"error":"no"}'}]);
 await assert.rejects(createClient(opts(s.fetchImpl)).get('hot'), (e) => e.code === 'forbidden'); // the app's own 403 stays a 403
 const t = script([{status: 520, body: 'error code: 520'}]);
 await assert.rejects(createClient(opts(t.fetchImpl)).get('hot'), (e) => e.code === 'cloudflare' && /520/.test(e.message));
 assert.equal(t.calls.length, 1);
});

test('429 honors a small Retry-After and gives up on a large one', async () => {
 sleeps.length = 0;
 const s = script([{status: 429, headers: {'retry-after': '2'}}, OK]);
 await createClient(opts(s.fetchImpl)).get('hot');
 assert.deepEqual(sleeps, [2000]);
 const big = script([{status: 429, headers: {'retry-after': '30'}}]);
 await assert.rejects(createClient(opts(big.fetchImpl)).get('hot'), (e) => e.code === 'rate_limited' && /Retry after 30s/.test(e.message));
 assert.equal(big.calls.length, 1);
});

test('network errors on reads retry', async () => {
 const s = script([netErr('ECONNRESET'), OK]);
 await createClient(opts(s.fetchImpl)).get('hot');
 assert.equal(s.calls.length, 2);
});

test('401, 403 and 400 are never retried', async () => {
 for (const [status, body] of [[401, '{}'], [403, '{}'], [400, '{"error":"bad"}']]) {
  const s = script([{status, body}]);
  await assert.rejects(createClient(opts(s.fetchImpl)).get('hot'));
  assert.equal(s.calls.length, 1, `status ${status}`);
 }
});

test('writes are not retried on 1102, 502, 429 or timeout', async () => {
 for (const step of [CF1102, {status: 502, body: 'x'}, {status: 429, headers: {'retry-after': '1'}}, Object.assign(new Error('t'), {name: 'TimeoutError'}), netErr('ECONNRESET')]) {
  const s = script([step]);
  await assert.rejects(createClient(opts(s.fetchImpl)).post('queue', {post_id: 'p', status: 'saved'}));
  assert.equal(s.calls.length, 1);
 }
});

test('writes retry only on connection errors before the request is sent', async () => {
 const s = script([netErr('ECONNREFUSED'), OK]);
 assert.deepEqual(await createClient(opts(s.fetchImpl)).post('queue', {post_id: 'p', status: 'saved'}), {ok: true});
 assert.equal(s.calls.length, 2);
});

test('error messages never contain credentials', async () => {
 const s = script([CF1102]);
 try { await createClient(opts(s.fetchImpl)).get('hot'); assert.fail('should throw'); } catch (e) {
  assert.ok(e instanceof AgentError);
  for (const v of Object.values(CREDS)) assert.ok(!e.message.includes(v));
 }
});

test('CLI doctor surfaces the 1102 message', async () => {
 const lines = [];
 const s = script([CF1102]);
 const code = await runCli(['doctor'], {env: {...CREDS, STUDIO_URL: 'http://x.test'}, fetchImpl: s.fetchImpl, clientOpts: {sleepImpl: async () => {}}, out: (l) => lines.push(l), err: () => {}});
 assert.equal(code, 1);
 assert.match(lines.join('\n'), /1102/);
});

// Real production shape: with Accept: application/json Cloudflare answers with a JSON problem document.
const CF_JSON_1102 = {status: 503, body: JSON.stringify({title: 'Error 1102: Worker exceeded resource limits', status: 503, error_code: 1102, cloudflare_error: true, retryable: false})};

test('Cloudflare JSON problem body (1102) is recognised and retried', async () => {
 const s = script([CF_JSON_1102, OK]);
 assert.deepEqual(await createClient(opts(s.fetchImpl)).get('hot'), {ok: true});
 assert.equal(s.calls.length, 2);
 const t = script([CF_JSON_1102]);
 await assert.rejects(createClient(opts(t.fetchImpl)).get('hot'), (e) => e.code === 'worker_limit' && e.cfCode === '1102' && !/not configured/.test(e.message));
});

test('Cloudflare 403 (error 1010) is not reported as an app refusal and is not retried', async () => {
 const s = script([{status: 403, body: JSON.stringify({error_code: 1010, cloudflare_error: true})}]);
 await assert.rejects(createClient(opts(s.fetchImpl)).get('hot'), (e) => e.code === 'cloudflare' && /1010/.test(e.message) && !/AGENT_WRITE_ENABLED/.test(e.message));
 assert.equal(s.calls.length, 1);
});
