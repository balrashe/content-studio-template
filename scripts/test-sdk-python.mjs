// The Python SDK's offline tests (sdk/python/README.md). A machine without Python skips loudly instead of failing.
import {spawnSync} from 'node:child_process';

const python = [['python3'], ['python'], ['py', '-3']].find(([cmd, ...args]) => spawnSync(cmd, [...args, '--version'], {stdio: 'ignore'}).status === 0);
if (!python) {
  console.error('SKIPPED: sdk/python tests not run because Python 3 is not installed.');
  process.exit(0);
}
const [cmd, ...args] = python;
process.exit(spawnSync(cmd, [...args, '-B', '-m', 'unittest', 'discover', '-s', 'tests'], {stdio: 'inherit', cwd: 'sdk/python'}).status ?? 1);
