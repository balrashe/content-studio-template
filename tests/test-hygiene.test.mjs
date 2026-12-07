// Guards on the tests themselves. `hmr: false` alone does not stop Vite 8 from binding its WebSocket port (24678), so every test that
// starts a Vite server also needs `ws: false`; without it the server collides with your running `npm run dev` or with a
// parallel test file ("WebSocket server error: Port 24678 is already in use") and can take the dev server's socket down with it.
// This is a lint-style scan on purpose: a missing option shows up only as noise or a collision, never as a failing assertion.
import assert from 'node:assert/strict';
import test from 'node:test';
import {readdirSync, readFileSync} from 'node:fs';

const dirs = ['tests', 'tests/fixtures'].map(d => new URL('../' + d + '/', import.meta.url));
const files = dirs.flatMap(dir => readdirSync(dir).filter(f => f.endsWith('.mjs')).map(f => ({name: f, source: readFileSync(new URL(f, dir), 'utf8')})));

test('every Vite server a test starts runs in middleware mode with the HMR socket and the WebSocket server off', () => {
 let checked = 0;
 for (const {name, source} of files) {
  if (name === 'test-hygiene.test.mjs') continue;
  for (const m of source.matchAll(/createServer\(\s*\{/g)) {
   // The options object of this call: up to the next call or the end of the file, whichever comes first.
   const rest = source.slice(m.index);
   const block = rest.slice(0, Math.min(rest.indexOf('createServer(', 20) === -1 ? rest.length : rest.indexOf('createServer(', 20), 900));
   assert.match(block, /middlewareMode:\s*true/, `${name}: starts a Vite server that listens`);
   assert.match(block, /hmr:\s*false/, `${name}: leaves HMR on`);
   assert.match(block, /ws:\s*false/, `${name}: leaves the WebSocket server on (port 24678)`);
   checked++;
  }
 }
 assert.ok(checked >= 25, 'the scan found the servers: ' + checked);
});

// The same collision, on disk: a test server with the default cacheDir rewrites node_modules/.vite/deps, the dependency cache of the
// owner's running `npm run dev`. The dev server then hands the browser a hash that no longer exists, answers 504 "Outdated Optimize
// Dep" for react, and every page stays on its loading skeleton (found 2026-11-15 when Decode looked empty after a test run).
test('every Vite server a test starts keeps its dependency cache out of the dev server\'s node_modules/.vite', () => {
 let checked = 0;
 for (const {name, source} of files) {
  if (name === 'test-hygiene.test.mjs' || !/createServer\(/.test(source)) continue;
  checked++;
  assert.match(source, /cacheDir:\s*'node_modules\/\.vite-test'/, `${name} starts a Vite server without a private cacheDir`);
 }
 assert.ok(checked > 0);
});
