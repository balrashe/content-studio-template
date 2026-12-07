import {test} from 'node:test';
import assert from 'node:assert/strict';
import {handleMessage} from '../src/server.mjs';
import {mockApi, CREDS} from './helpers.mjs';

const rpc = (method, params, id = 1) => ({jsonrpc: '2.0', id, method, params});

test('initialize negotiates version and advertises tools', async () => {
 const r = await handleMessage(rpc('initialize', {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 't', version: '1'}}));
 assert.equal(r.result.protocolVersion, '2025-06-18');
 assert.ok(r.result.capabilities.tools);
 assert.equal(await handleMessage({jsonrpc: '2.0', method: 'notifications/initialized'}), null);
});

test('tools/list exposes the eight tools with read-only hints', async () => {
 const {result} = await handleMessage(rpc('tools/list'));
 assert.deepEqual(result.tools.map((t) => t.name), ['what_should_i_record_today', 'account_audit', 'decode', 'hot_now', 'own_posts', 'competitors', 'film_list', 'add_to_film_list']);
 for (const t of result.tools) assert.equal(t.annotations.readOnlyHint, t.name !== 'add_to_film_list');
 assert.ok(JSON.stringify(result).length < 8000, 'tools/list stays small (the remote MCP holds the same bound)');
});

test('tools/call sends the three headers and returns summary then JSON', async () => {
 const api = await mockApi();
 try {
  const env = {...CREDS, STUDIO_URL: api.url};
  const r = await handleMessage(rpc('tools/call', {name: 'what_should_i_record_today', arguments: {days: 7, limit: 3}}), {env});
  assert.ok(!r.result.isError);
  const [first, second] = r.result.content[0].text.split('\n');
  assert.match(first, /2 candidates/);
  assert.equal(JSON.parse(second).days, 7);
  const h = api.seen[0].headers;
  assert.equal(h['cf-access-client-id'], 'test-id');
  assert.equal(h['cf-access-client-secret'], CREDS.CF_AGENT_CLIENT_SECRET);
  assert.equal(h['x-studio-agent-key'], CREDS.AGENT_API_KEY);
  assert.match(api.seen[0].url, /brief\?days=7&limit=3/);
 } finally { await api.close(); }
});

test('add_to_film_list posts a body and validates status', async () => {
 const api = await mockApi();
 try {
  const env = {...CREDS, STUDIO_URL: api.url};
  const ok = await handleMessage(rpc('tools/call', {name: 'add_to_film_list', arguments: {post_id: 'p1', status: 'filming'}}), {env});
  assert.ok(!ok.result.isError);
  assert.deepEqual(JSON.parse(api.seen[0].body), {post_id: 'p1', status: 'filming'});
  const bad = await handleMessage(rpc('tools/call', {name: 'add_to_film_list', arguments: {post_id: 'p1', status: 'nope'}}), {env});
  assert.equal(bad.result.isError, true);
  assert.equal(api.seen.length, 1);
 } finally { await api.close(); }
});

test('missing env gives a tool error naming variables, not a crash', async () => {
 const r = await handleMessage(rpc('tools/call', {name: 'hot_now', arguments: {}}), {env: {}});
 assert.equal(r.result.isError, true);
 assert.match(r.result.content[0].text, /CF_AGENT_CLIENT_ID, CF_AGENT_CLIENT_SECRET, AGENT_API_KEY/);
});

test('401, 302, 429, 503 map to clear errors without leaking secrets', async () => {
 const cases = [[401, /check the three credentials/], [302, /service token/i], [429, /Retry after 30s/], [503, /not configured/]];
 for (const [status, re] of cases) {
  const api = await mockApi({status});
  try {
   const r = await handleMessage(rpc('tools/call', {name: 'hot_now', arguments: {}}), {env: {...CREDS, STUDIO_URL: api.url}});
   assert.equal(r.result.isError, true, `status ${status}`);
   const text = r.result.content[0].text;
   assert.match(text, re);
   for (const v of Object.values(CREDS)) assert.ok(!text.includes(v));
  } finally { await api.close(); }
 }
});

test('timeout is reported', async () => {
 const api = await mockApi({hang: true});
 try {
  const r = await handleMessage(rpc('tools/call', {name: 'hot_now', arguments: {}}), {env: {...CREDS, STUDIO_URL: api.url}, timeoutMs: 150, clientOpts: {retries: 0}});
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /timed out/);
 } finally { await api.close(); }
});

test('unknown method and unknown tool', async () => {
 assert.equal((await handleMessage(rpc('nope'))).error.code, -32601);
 assert.equal((await handleMessage(rpc('tools/call', {name: 'zzz'}))).result.isError, true);
});
