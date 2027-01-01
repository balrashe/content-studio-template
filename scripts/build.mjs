// The bounded build, in Node so it runs the same on Windows, macOS and Linux. `--production` builds for deploy.
import {spawnSync} from 'node:child_process';

const env = {...process.env, ...(process.argv.includes('--production') ? {STUDIO_DEPLOY: '1'} : {})};
const seconds = (value) => { const m = /^(\d+)([smh]?)$/.exec(value); return m ? Number(m[1]) * ({m: 60, h: 3600}[m[2]] ?? 1) : 180; };
console.log('Running bounded vinext build...');
const run = spawnSync(process.execPath, ['node_modules/vinext/dist/cli.js', 'build'], {stdio: 'inherit', env, timeout: seconds(process.env.BUILD_TIMEOUT || '3m') * 1000});
if (run.error) console.error(run.error.code === 'ETIMEDOUT' ? 'The build took too long. Set BUILD_TIMEOUT (for example 10m) to allow more.' : run.error.message);
process.exit(run.status ?? 1);
