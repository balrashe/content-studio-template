// `npm run test:logic`: every test file that runs without a build, so the quick gate is the whole
// suite rather than a hand-picked three. A new test file joins it automatically; only a file that
// reads the built output in dist/ belongs in NEEDS_BUILD, and `npm test` (which builds first) still
// runs those.
import {readdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

const NEEDS_BUILD = new Set(['rendered-html.test.mjs']);
const files = readdirSync('tests').filter((f) => f.endsWith('.test.mjs') && !NEEDS_BUILD.has(f)).sort().map((f) => 'tests/' + f);
const run = spawnSync(process.execPath, ['--experimental-strip-types', '--test', ...files], {stdio: 'inherit'});
process.exit(run.status ?? 1);
