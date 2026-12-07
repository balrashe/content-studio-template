import {createClient, missingEnv, REQUIRED_ENV, DEFAULT_URL, AgentError} from './client.mjs';
import {TOOLS, cleanArgs, flagName, flagHint} from './tools.mjs';
import {render, QUEUE_STATUSES} from './format.mjs';

// One command per tool, from the table. `queue add` is the write tool; its two arguments are positional.
const READS = TOOLS.filter((t) => !t.write);
const ADD = TOOLS.find((t) => t.write);
const COMMANDS = Object.fromEntries(READS.map((t) => [t.cli.command, t]));
const BOOLEAN_FLAGS = new Set(TOOLS.flatMap((t) => Object.entries(t.params).filter(([, s]) => s.type === 'boolean').map(([k]) => flagName(k))));
const pad = (s, n) => s.padEnd(n);
const optionsOf = (t) => Object.entries(t.params).map(([k, s]) => `[${flagHint(k, s)}]`).join(' ');
const defaultsOf = (t) => Object.entries(t.params).filter(([, s]) => s.default !== undefined && s.default !== false).map(([k, s]) => `${flagName(k)} ${s.default}`).join(', ');

export const HELP = `studio - read the Content Studio agent API

Usage: studio <command> [options]

Commands
${READS.map((t) => `  ${pad(t.cli.command, 12)}${pad(t.cli.summary, 32)}${optionsOf(t)}${defaultsOf(t) ? `  (defaults: ${defaultsOf(t)})` : ''}`.trimEnd()).join('\n')}
  ${pad(ADD.cli.command + ' <post_id> [status]', 44)}Save or move a post (${QUEUE_STATUSES.join(', ')}; default ${ADD.params.status.default})
  doctor                      Check env var names and one GET (no secrets printed)

Values the server would silently replace (for example --days 21) are rejected here with the allowed values.

Options
  --json     Print raw JSON only
  --help     Show this help

Env: ${REQUIRED_ENV.join(', ')}; STUDIO_URL optional (default ${DEFAULT_URL}).
`;

/** `--days 21`, `--days=21` and bare switches like `--include-accounts`. Boolean switches are known from the table so they never swallow the next word. */
export function parseArgs(argv) {
 const flags = {};
 const rest = [];
 for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '-h') flags.help = true;
  else if (a.startsWith('--')) {
   const [name, inline] = a.slice(2).split(/=(.*)/s);
   if (name === 'json' || name === 'help' || BOOLEAN_FLAGS.has(name)) flags[name] = inline === undefined ? true : inline;
   else if (inline !== undefined) flags[name] = inline;
   else if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new Error(`--${name} needs a value.`);
   else flags[name] = argv[++i];
  } else rest.push(a);
 }
 return {flags, rest};
}

export async function runCli(argv, {env = process.env, fetchImpl, clientOpts, out = (s) => process.stdout.write(`${s}\n`), err = (s) => process.stderr.write(`${s}\n`)} = {}) {
 let parsed;
 try { parsed = parseArgs(argv); } catch (e) { err(`Error: ${e.message}`); return 1; }
 const {flags, rest} = parsed;
 const [cmd, ...more] = rest;
 if (flags.help || !cmd || cmd === 'help') { out(HELP); return cmd || flags.help ? 0 : 1; }
 const print = (name, data) => out(flags.json ? JSON.stringify(data) : render(name, data));

 if (cmd === 'doctor') {
  const missing = missingEnv(env);
  let failed = false;
  for (const k of REQUIRED_ENV) { const bad = missing.includes(k); failed ||= bad; out(`${bad ? 'FAIL' : 'pass'}  ${k} ${bad ? 'is not set' : 'is set'}`); }
  out(`info  STUDIO_URL ${env.STUDIO_URL ? 'is set' : `not set, using ${DEFAULT_URL}`}`);
  if (missing.length) { out('FAIL  access check skipped'); return 1; }
  try { await createClient({env, fetchImpl, ...clientOpts}).get('hot'); out('pass  GET /api/agent/hot answered 200'); }
  catch (e) { failed = true; out(`FAIL  ${e instanceof AgentError ? e.message : 'unexpected error'}`); }
  return failed ? 1 : 0;
 }

 if (!COMMANDS[cmd]) { err(`Unknown command: ${cmd}\n`); err(HELP); return 1; }
 try {
  const isAdd = cmd === 'queue' && more[0] === 'add';
  const tool = isAdd ? ADD : COMMANDS[cmd];
  // Check every option against the table before any network call or credential check, so a bad value never leaves the machine.
  const raw = {};
  if (isAdd) Object.assign(raw, {post_id: more[1], status: more[2]});
  else {
   const known = new Set(Object.keys(tool.params).map(flagName));
   for (const k of Object.keys(flags)) if (k !== 'json' && k !== 'help' && !known.has(k)) throw new Error(`Unknown option --${k} for ${cmd}. Options: ${[...known].map((f) => `--${f}`).join(', ') || 'none'}, --json.`);
   for (const k of Object.keys(tool.params)) if (flags[flagName(k)] !== undefined) raw[k] = flags[flagName(k)];
  }
  const args = cleanArgs(tool, raw);
  const client = createClient({env, fetchImpl, ...clientOpts});
  print(tool.name, await tool.call(client, args));
  return 0;
 } catch (e) {
  err(e instanceof AgentError ? e.message : `Error: ${e.message}`);
  return 1;
 }
}
