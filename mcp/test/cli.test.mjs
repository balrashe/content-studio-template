import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {runCli} from '../src/cli.mjs';
import {mockApi, CREDS} from './helpers.mjs';

const capture = () => { const lines = []; const errs = []; return {lines, errs, out: (s) => lines.push(s), err: (s) => errs.push(s)}; };

test('record --json prints raw JSON', async () => {
 const api = await mockApi();
 try {
  const c = capture();
  const code = await runCli(['record', '--days', '7', '--json'], {env: {...CREDS, STUDIO_URL: api.url}, out: c.out, err: c.err});
  assert.equal(code, 0);
  assert.equal(JSON.parse(c.lines[0]).days, 7);
 } finally { await api.close(); }
});

test('queue add posts and doctor passes without printing secrets', async () => {
 const api = await mockApi();
 try {
  const env = {...CREDS, STUDIO_URL: api.url};
  const c = capture();
  assert.equal(await runCli(['queue', 'add', 'p9', 'saved'], {env, out: c.out, err: c.err}), 0);
  assert.equal(api.seen[0].method, 'POST');
  const d = capture();
  assert.equal(await runCli(['doctor'], {env, out: d.out, err: d.err}), 0);
  const all = d.lines.join('\n');
  assert.match(all, /pass {2}AGENT_API_KEY is set/);
  for (const v of Object.values(CREDS)) assert.ok(!all.includes(v));
 } finally { await api.close(); }
});

test('doctor fails clearly with missing env or 401', async () => {
 const d = capture();
 assert.equal(await runCli(['doctor'], {env: {}, out: d.out, err: d.err}), 1);
 assert.match(d.lines.join('\n'), /FAIL {2}CF_AGENT_CLIENT_ID is not set/);
 const api = await mockApi({status: 401});
 try {
  const e = capture();
  assert.equal(await runCli(['doctor'], {env: {...CREDS, STUDIO_URL: api.url}, out: e.out, err: e.err}), 1);
  assert.match(e.lines.join('\n'), /check the three credentials/);
 } finally { await api.close(); }
});

test('help and unknown command', async () => {
 const c = capture();
 assert.equal(await runCli(['--help'], {out: c.out, err: c.err}), 0);
 assert.match(c.lines[0], /Usage: studio/);
 assert.equal(await runCli(['bogus'], {out: c.out, err: c.err}), 1);
});

test('stdio server speaks newline-delimited JSON-RPC end to end', async () => {
 const bin = fileURLToPath(new URL('../bin/studio-mcp.mjs', import.meta.url));
 const child = spawn(process.execPath, [bin], {env: {PATH: process.env.PATH}, stdio: ['pipe', 'pipe', 'pipe']});
 const lines = [];
 let buf = '';
 child.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
 child.stdin.write(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18'}}) + '\n');
 child.stdin.write(JSON.stringify({jsonrpc: '2.0', method: 'notifications/initialized'}) + '\n');
 child.stdin.write(JSON.stringify({jsonrpc: '2.0', id: 2, method: 'tools/list'}) + '\n');
 child.stdin.write(JSON.stringify({jsonrpc: '2.0', id: 3, method: 'tools/call', params: {name: 'hot_now', arguments: {}}}) + '\n');
 child.stdin.end();
 await new Promise((r) => child.on('close', r));
 assert.deepEqual(lines.map((l) => l.id).sort(), [1, 2, 3]);
 assert.equal(lines.find((l) => l.id === 3).result.isError, true);
});
