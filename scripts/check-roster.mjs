// Checks that your roster (lib/roster.ts) and config/sources.json list the same accounts.
import {readFileSync} from 'node:fs';
import {accounts} from '../lib/roster.ts';
const sources = JSON.parse(readFileSync('config/sources.json', 'utf8')).sources;
const roster = new Set(accounts.map((a) => a.id));
const config = new Set(sources.map((s) => s.account_id));
const problems = [
  ...[...roster].filter((id) => !config.has(id)).map((id) => id + ' is in lib/roster.ts but not in config/sources.json'),
  ...[...config].filter((id) => !roster.has(id)).map((id) => id + ' is in config/sources.json but not in lib/roster.ts'),
  ...sources.filter((s) => s.account_id !== s.handle + '-' + s.platform && !roster.has(s.account_id)).map((s) => s.account_id + ': account_id should be <name>-<Platform>'),
];
console.log(problems.length ? problems.join('\n') : 'Roster and sources agree: ' + roster.size + ' accounts.');
process.exit(problems.length ? 1 : 0);
