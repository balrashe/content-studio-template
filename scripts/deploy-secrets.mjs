// Pushes Worker secrets from .env.local in one `wrangler secret bulk` call.
//
// This exists because the secret list was previously copied by hand into a deploy plan, and the
// Facebook and YouTube task IDs were left out of that copy. A missing task ID does not fail the
// deploy; it silently drops that platform from every sync, which looks like "the account had no
// posts". Deriving the list from config/sources.json instead of a prose list makes that class of
// omission impossible: adding a source to the config adds it here.
//
// Values are streamed to wrangler over stdin and never written to disk, logged, or printed.
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

const ALWAYS_REQUIRED = ['APIFY_TOKEN', 'INGEST_TOKEN'];
// Pushed when .env.local has them. Jev labelling is optional, so a missing key warns instead of
// failing, but it was once left out of this list, which made the setup and recovery flow incomplete.
// The YouTube key (Hot now, Decode, New formats) and the Claude key (New formats descriptions) are optional the same way.
const OPTIONAL = ['TYPESAFE_API_KEY', 'AGENT_API_KEY', 'YOUTUBE_API_KEY', 'ANTHROPIC_API_KEY'];

/** Every task/dataset env name config/sources.json can read, so a new source cannot be forgotten. */
function namesFromSources() {
  const found = new Set();
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      if (!key.includes('env')) {walk(value); continue;}
      for (const name of [value].flat()) if (typeof name === 'string') found.add(name);
    }
  };
  walk(JSON.parse(readFileSync('config/sources.json', 'utf8')));
  // Legacy aliases stay readable at runtime but are never pushed; the current names supersede them.
  return [...found].filter((n) => n.startsWith('APIFY_') && !n.startsWith('STUDIO_'));
}

function parseEnvFile(path) {
  const values = new Map();
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const value = match[2].trim().replace(/^["']|["']$/g, '');
    if (value) values.set(match[1], value);
  }
  return values;
}

const local = parseEnvFile('.env.local');
const candidates = [...new Set([...ALWAYS_REQUIRED, ...namesFromSources(), ...OPTIONAL])].sort();

// A task ID is required; its dataset counterpart is an optional fallback for a task with no run.
const required = candidates.filter((n) => !n.includes('_DATASET_') && !OPTIONAL.includes(n));
const missing = required.filter((n) => !local.has(n));
if (missing.length) {
  throw new Error(`.env.local is missing required secrets: ${missing.join(', ')}. Fill them in before deploying.`);
}

for (const name of OPTIONAL) if (!local.has(name)) console.warn(`${name} is not in .env.local, so it is not pushed; the Worker keeps whatever value it already has.`);

const payload = {};
for (const name of candidates) if (local.has(name)) payload[name] = local.get(name);

console.log(`Pushing ${Object.keys(payload).length} secrets: ${Object.keys(payload).join(', ')}`);
if (process.argv.includes('--dry-run')) {
  console.log('Dry run: names resolved and .env.local checked, nothing sent.');
  process.exit(0);
}
const result = spawnSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'secret', 'bulk', '--config', 'wrangler.jsonc'], {
  input: JSON.stringify(payload),
  stdio: ['pipe', 'inherit', 'inherit'],
  env: process.env,
});
if (result.error) throw result.error;
if (result.status !== 0) throw new Error(`wrangler secret bulk exited ${result.status}`);
console.log('Secrets stored. Names are listed above; no value was printed or written to disk.');
