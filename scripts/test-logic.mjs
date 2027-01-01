// `npm run test:logic`: every test file that runs without a build.
// The tests check the app against a frozen example setup (tests/fixtures/example), not against your handles, clients,
// time zone or wrangler.jsonc: the project is copied to a temporary folder, the example files are laid over the copy
// and the tests run there. `npm run check:roster` checks your own files.
import {cpSync,mkdtempSync,readdirSync,rmSync,symlinkSync,unlinkSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join,resolve,relative,sep} from 'node:path';

const NEEDS_BUILD = new Set(['rendered-html.test.mjs']);
const SKIP = new Set(['node_modules', '.git', '.wrangler', 'dist', '.next', 'outputs']);
const root = resolve('.');
const work = mkdtempSync(join(tmpdir(), 'studio-test-'));
let status = 1;
try {
  cpSync(root, work, {recursive: true, filter: (from) => {
    const parts = relative(root, from).split(sep);
    return !SKIP.has(parts[0]) && !/^(\.env|\.dev\.vars$)/.test(parts[0]);
  }});
  cpSync(join(work, 'tests', 'fixtures', 'example'), work, {recursive: true, force: true});
  symlinkSync(join(root, 'node_modules'), join(work, 'node_modules'), 'junction');
  const files = readdirSync(join(work, 'tests')).filter((f) => f.endsWith('.test.mjs') && !NEEDS_BUILD.has(f)).sort().map((f) => 'tests/' + f);
  status = spawnSync(process.execPath, ['--experimental-strip-types', '--test', ...files], {stdio: 'inherit', cwd: work}).status ?? 1;
} finally {
  // Remove the link first, so the cleanup can never follow it into the real node_modules.
  try { unlinkSync(join(work, 'node_modules')); } catch {}
  try { rmSync(work, {recursive: true, force: true, maxRetries: 5, retryDelay: 200}); } catch {}
}
process.exit(status);
