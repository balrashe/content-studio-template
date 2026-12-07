// The stdio MCP and the CLI against the shared tool table (src/agent-tools.json).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import table from '../src/agent-tools.json' with {type: 'json'};
import {TOOLS, cleanArgs} from '../src/tools.mjs';
import {listTools, handleMessage} from '../src/server.mjs';
import {runCli} from '../src/cli.mjs';
import {mockApi, CREDS} from './helpers.mjs';

const capture = () => { const lines = []; const errs = []; return {lines, errs, out: (s) => lines.push(s), err: (s) => errs.push(s)}; };
const call = (name, args, opts) => handleMessage({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: args}}, opts);
const text = (r) => r.result.content[0].text;
const body = (r) => JSON.parse(text(r).split('\n')[1]);

test('the stdio tool list is the table: same tools, same parameters, allowed values and defaults', () => {
 assert.deepEqual(TOOLS.map((t) => t.name), table.tools.map((t) => t.name));
 for (const listed of listTools()) {
  const row = table.tools.find((t) => t.name === listed.name);
  assert.equal(listed.description, row.description);
  assert.deepEqual(Object.keys(listed.inputSchema.properties), Object.keys(row.params));
  for (const [k, spec] of Object.entries(row.params)) {
   const p = listed.inputSchema.properties[k];
   for (const f of ['type', 'enum', 'minimum', 'maximum', 'default', 'maxLength']) assert.deepEqual(p[f], spec[f], `${row.name}.${k}.${f}`);
   assert.ok(!('send' in p) && !('fallback' in p), 'table-only keys never reach a client schema');
  }
  assert.deepEqual(listed.inputSchema.required, row.required);
 }
});

test('every allowed value is accepted and anything else is rejected, per parameter', () => {
 for (const tool of TOOLS) {
  for (const [k, spec] of Object.entries(tool.params)) {
   const base = tool.required?.includes('post_id') ? {post_id: 'p1'} : {};
   const good = spec.enum ?? (spec.type === 'integer' ? [spec.minimum, spec.maximum] : []);
   for (const v of good) assert.equal(cleanArgs(tool, {...base, [k]: v})[k], v);
   const bad = spec.type === 'integer' ? (spec.enum ? [Math.max(...spec.enum) + 1, 0, 1.5, 'abc'] : [spec.minimum - 1, spec.maximum + 1, 1.5, 'abc']) : spec.enum ? ['nope'] : spec.maxLength ? ['x'.repeat(spec.maxLength + 1), '', 5] : [];
   if (spec.type === 'boolean') bad.push('maybe', 3);
   for (const v of bad) assert.throws(() => cleanArgs(tool, {...base, [k]: v}), (e) => /must be|too long/.test(e.message) && (!spec.enum || e.message.includes(spec.enum.join(', '))), `${tool.name}.${k}=${JSON.stringify(v)}`);
  }
  assert.throws(() => cleanArgs(tool, {surprise: 1, ...(tool.required ? {post_id: 'p1'} : {})}), /Unknown argument "surprise"/);
 }
});

test('defaults come from the table, including the decode default of 7 days and add_to_film_list status saved', () => {
 const by = (n) => TOOLS.find((t) => t.name === n);
 assert.deepEqual(cleanArgs(by('what_should_i_record_today'), {}), {days: 14, limit: 4});
 assert.deepEqual(cleanArgs(by('decode'), {}), {days: 7, limit: 12, include_transcripts: false});
 assert.deepEqual(cleanArgs(by('hot_now'), {}), {limit: 10});
 assert.deepEqual(cleanArgs(by('own_posts'), {}), {days: 30, limit: 20});
 assert.deepEqual(cleanArgs(by('account_audit'), {}), {days: 30, scope: 'all'});
 assert.deepEqual(cleanArgs(by('add_to_film_list'), {post_id: ' p1 '}), {post_id: 'p1', status: 'saved'});
 assert.throws(() => cleanArgs(by('add_to_film_list'), {}), /post_id is required/);
 assert.deepEqual(cleanArgs(by('decode'), {days: '14', include_transcripts: 'true'}), {days: 14, limit: 12, include_transcripts: true});
});

test('CLI: --days 21 is rejected with the allowed values and nothing is sent', async () => {
 const api = await mockApi();
 try {
  const env = {...CREDS, STUDIO_URL: api.url};
  for (const [argv, re] of [
   [['record', '--days', '21'], /days must be one of: 7, 14, 30, 90\./],
   [['record', '--limit', '5'], /limit must be an integer from 1 to 4/],
   [['audit', '--days', '45'], /days must be one of: 7, 14, 30, 60, 90/],
   [['decode', '--days', '60'], /days must be one of: 7, 14, 30/],
   [['own', '--days=365'], /days must be one of: 7, 14, 30, 90/],
   [['hot', '--limit', '31'], /limit must be an integer from 1 to 30/],
   [['audit', '--scope', 'x'], /scope must be one of: own, competitors, all/],
   [['queue', '--status', 'x'], /status must be one of: saved, filming, published, removed/],
   [['queue', 'add', 'p1', 'x'], /status must be one of/],
   [['hot', '--include-accounts'], /Unknown option --include-accounts for hot/],
   [['record', '--days'], /--days needs a value/],
  ]) {
   const c = capture();
   assert.equal(await runCli(argv, {env, out: c.out, err: c.err}), 1, argv.join(' '));
   assert.match(c.errs.join('\n'), re, argv.join(' '));
  }
  assert.equal(api.seen.length, 0, 'a rejected value never reaches the server');
  const c = capture();
  assert.equal(await runCli(['record', '--days', '21'], {env: {}, out: c.out, err: c.err}), 1);
  assert.match(c.errs[0], /days must be one of/, 'validation runs before the credential check');
 } finally { await api.close(); }
});

test('CLI: allowed values reach the server, defaults are explicit, and the help lists the table', async () => {
 const api = await mockApi();
 try {
  const env = {...CREDS, STUDIO_URL: api.url};
  assert.equal(await runCli(['record', '--json'], {env, ...capture()}), 0);
  assert.match(api.seen[0].url, /brief\?days=14&limit=4$/);
  assert.equal(await runCli(['audit', '--days', '60', '--scope', 'own', '--json'], {env, ...capture()}), 0);
  assert.match(api.seen[1].url, /audit\?days=60&scope=own$/);
  assert.equal(await runCli(['decode', '--json'], {env, ...capture()}), 0);
  assert.match(api.seen[2].url, /decode\?days=7$/, 'decode defaults to 7 days, as the route does');
  assert.equal(await runCli(['hot', '--limit', '3', '--json'], {env, ...capture()}), 0);
  assert.equal(api.seen[3].url, '/api/agent/hot?limit=3', 'hot limit is sent, so the server reads and sends only that many stories');
  assert.equal(await runCli(['queue', 'add', 'p9'], {env, ...capture()}), 0);
  assert.deepEqual(JSON.parse(api.seen[4].body), {post_id: 'p9', status: 'saved'});
  const h = capture();
  await runCli(['--help'], {out: h.out, err: h.err});
  for (const frag of ['--days 7|14|30|90', '--limit 1-4', '--days 7|14|30|60|90', '--limit 1-40', '--include-transcripts', '--include-accounts', '--status saved|filming|published|removed']) assert.ok(h.lines[0].includes(frag), frag);
 } finally { await api.close(); }
});

test('stdio MCP: a bad value is a tool error and nothing is sent', async () => {
 const api = await mockApi();
 try {
  const opts = {env: {...CREDS, STUDIO_URL: api.url}};
  for (const [name, args, re] of [
   ['what_should_i_record_today', {days: 21}, /days must be one of: 7, 14, 30, 90/],
   ['what_should_i_record_today', {limit: 5}, /limit must be an integer from 1 to 4/],
   ['account_audit', {days: 21}, /7, 14, 30, 60, 90/],
   ['decode', {days: 90}, /7, 14, 30/],
   ['own_posts', {limit: 61}, /1 to 60/],
   ['hot_now', {limit: 0}, /1 to 30/],
   ['competitors', {include_accounts: 'maybe'}, /true or false/],
   ['hot_now', {surprise: 1}, /Unknown argument/],
  ]) {
   const r = await call(name, args, opts);
   assert.equal(r.result.isError, true, name);
   assert.match(text(r), re);
   assert.match(text(r), /^Invalid arguments: /);
  }
  assert.equal(api.seen.length, 0);
 } finally { await api.close(); }
});

test('stdio MCP: limit, include_transcripts, include_accounts and the film-list status filter behave like the remote MCP', async () => {
 const respond = {
  '/api/agent/decode': {days: 7, videos: Array.from({length: 30}, (_, i) => ({id: `v${i}`, transcript: 'words', views: i})), outside: []},
  '/api/agent/hot': {items: Array.from({length: 25}, (_, i) => ({title: `s${i}`})), blowing: [], viral: []},
  '/api/agent/own': {days: 30, posts: Array.from({length: 50}, (_, i) => ({id: `p${i}`}))},
  '/api/agent/competitors': {watchlist: {}, creators: [{c: 1}], accounts: [{a: 1}]},
  '/api/agent/queue': {queue: [{post_id: 'a', status: 'saved'}, {post_id: 'b', status: 'filming'}, {post_id: 'c', status: 'saved'}]},
 };
 const api = await mockApi({respond});
 try {
  const opts = {env: {...CREDS, STUDIO_URL: api.url}};
  const d = body(await call('decode', {}, opts));
  assert.deepEqual([d.videos.length, d.videos_total, 'transcript' in d.videos[0]], [12, 30, false]);
  const dt = body(await call('decode', {limit: 2, include_transcripts: true}, opts));
  assert.deepEqual([dt.videos.length, dt.videos[0].transcript], [2, 'words']);
  assert.equal(body(await call('hot_now', {}, opts)).items.length, 10);
  assert.equal(body(await call('hot_now', {limit: 30}, opts)).items.length, 25);
  const o = body(await call('own_posts', {limit: 5}, opts));
  assert.deepEqual([o.posts.length, o.total_posts], [5, 50]);
  assert.equal('accounts' in body(await call('competitors', {}, opts)), false);
  assert.equal('accounts' in body(await call('competitors', {include_accounts: true}, opts)), true);
  assert.deepEqual(body(await call('film_list', {status: 'saved'}, opts)).queue.map((r) => r.post_id), ['a', 'c']);
  assert.equal(body(await call('film_list', {}, opts)).queue.length, 3);
  const add = await call('add_to_film_list', {post_id: 'p1'}, opts);
  assert.ok(!add.result.isError);
  assert.deepEqual(JSON.parse(api.seen.at(-1).body), {post_id: 'p1', status: 'saved'}, 'status defaults to saved');
  assert.ok(api.seen.every((s) => !/include_|status=/.test(s.url) && (!/limit=/.test(s.url) || /\/hot\?limit=/.test(s.url))), 'client-side parameters are not sent as a query; only the hot limit is, because the server cuts by it');
 } finally { await api.close(); }
});

test('the Python package carries an up-to-date copy of the table', () => {
 const copy = fileURLToPath(new URL('../../sdk/python/content_studio/tools.json', import.meta.url));
 if (!existsSync(copy)) return; // mcp installed standalone, no sibling sdk
 assert.equal(readFileSync(copy, 'utf8'), readFileSync(new URL('../src/agent-tools.json', import.meta.url), 'utf8'));
 const r = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/sync-agent-tools.mjs', import.meta.url)), '--check'], {encoding: 'utf8'});
 assert.equal(r.status, 0, r.stderr);
});
