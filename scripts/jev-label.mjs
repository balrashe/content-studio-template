#!/usr/bin/env node
/**
 * Label every post in the local D1 database with Jev, once, and report what changed.
 *
 * The cron in lib/automation.ts labels new posts 40 at a time; this is the one-off catch-up for
 * the library already on disk, and the place to see the before and after side by side. Posts that
 * already carry a current label are skipped, so a second run costs nothing.
 *
 * Needs TYPESAFE_API_KEY in the environment. Never prints it.
 *
 * Usage: node --experimental-strip-types scripts/jev-label.mjs [--dry] [--limit N] [--concurrency N] [--report out.json] [path/to.sqlite]
 */
import {DatabaseSync} from 'node:sqlite';
import {readdirSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join, resolve} from 'node:path';
import {applyJev, billedTokens, captionOf, costText, costTotal, formatOf, jevFit, labelMany, needsLabel} from '../lib/jev.ts';
import {themeFit} from '../lib/theme-fit.ts';

const D1_DIR = fileURLToPath(new URL('../.wrangler/state/v3/d1/miniflare-D1DatabaseObject/', import.meta.url));
const args = process.argv.slice(2);
const flag = name => {const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined;};
const dry = args.includes('--dry');
const limit = Number(flag('--limit') ?? Infinity);
const concurrency = Number(flag('--concurrency') ?? 8);
const reportPath = flag('--report');
const valued = new Set(['--limit', '--concurrency', '--report']);

function locate() {
 const given = args.find((a, i) => !a.startsWith('--') && !valued.has(args[i - 1]));
 if (given) return given;
 const files = readdirSync(D1_DIR).filter(f => f.endsWith('.sqlite') && f !== 'metadata.sqlite');
 if (files.length !== 1) throw new Error(`Expected one local D1 database in ${D1_DIR}, found ${files.length}`);
 return join(D1_DIR, files[0]);
}

const count = (posts, key) => Object.fromEntries(Object.entries(posts.reduce((m, p) => {const k = key(p) ?? '(none)'; m[k] = (m[k] ?? 0) + 1; return m;}, {})).sort((a, b) => b[1] - a[1]));

async function main() {
 const key = process.env.TYPESAFE_API_KEY;
 if (!key) throw new Error('Set TYPESAFE_API_KEY first.');
 const path = locate();
 const db = new DatabaseSync(path);
 const rows = db.prepare('SELECT payload FROM posts').all().map(r => ({payload: r.payload, post: JSON.parse(r.payload)}));
 const todo = rows.filter(r => needsLabel(r.post)).sort((a, b) => Date.parse(b.post.published_at) - Date.parse(a.post.published_at)).slice(0, limit);
 console.log(`${rows.length} posts, ${todo.length} to label${dry ? ' (dry run, nothing written)' : ''}`);

 const started = Date.now();
 const outcomes = await labelMany(todo.map(r => r.post), key, {concurrency});
 const seconds = (Date.now() - started) / 1000;
 const failures = outcomes.filter(o => 'error' in o);
 // A label's tokens can be null (no usage figure) and a call Jev answered unusably was still billed, so the total is
 // costTotal's: the known part plus a count of calls with unknown cost, never a sum that reads null as zero.
 const cost = costTotal(outcomes.flatMap(o => 'labels' in o ? [o.labels.input_tokens] : billedTokens(o.cause) === undefined ? [] : [billedTokens(o.cause)]));

 const labelled = new Map(outcomes.filter(o => 'labels' in o).map(o => [o.id, o.labels]));
 const before = rows.map(r => r.post);
 const after = before.map(p => labelled.has(p.id) ? applyJev({...p, jev: labelled.get(p.id)}) : applyJev(p));

 // The transcript screen, old rule against Jev, over the posts it would actually be asked about:
 // competitor posts with no script yet.
 const screened = after.filter(p => !p.own && !p.example && !p.transcript && p.jev);
 const ruleYes = screened.filter(p => themeFit(p).fits).length;
 const jevYes = screened.filter(p => jevFit(p)?.fits).length;

 const changed = after.filter((p, i) => p.format_class !== before[i].format_class || p.theme !== before[i].theme);
 const report = {
  database: path, dry, posts: rows.length, asked: todo.length, labelled: labelled.size, failed: failures.length,
  seconds: Math.round(seconds), input_tokens: cost.input_tokens, cost_usd: Number(cost.cost_usd.toFixed(5)), unknown_cost_calls: cost.unknown_cost_calls, cost: costText(cost),
  format: {before: count(before, p => p.format_class), after: count(after, p => p.format_class)},
  theme: {before: count(before, p => p.theme), after: count(after, p => p.theme)},
  niche_fit: count(after.filter(p => p.jev), p => p.jev.niche_fit >= 0.5 ? 'inside' : 'outside'),
  transcript_screen: {competitor_posts_without_script: screened.length, keyword_rule_would_buy: ruleYes, jev_would_buy: jevYes},
  low_confidence: {format: after.filter(p => p.jev && !formatOf(p.jev)).length, theme: after.filter(p => p.jev && p.jev.theme_confidence < 0.6).length},
  changed_posts: changed.length,
  samples: changed.slice(0, 15).map(p => {
   const was = before.find(b => b.id === p.id);
   return {creator: p.creator, caption: captionOf(p).replace(/\s+/g, ' ').slice(0, 90), format: `${was.format_class} -> ${p.format_class} (${formatOf(p.jev)?.confidence.toFixed(2) ?? 'low'})`, theme: `${was.theme ?? '(none)'} -> ${p.theme ?? '(none)'} (${p.jev.theme_confidence.toFixed(2)})`, niche_fit: p.jev.niche_fit.toFixed(2), visual: `${p.jev.visual} ${p.jev.visual_confidence.toFixed(2)}`, structure: `${p.jev.structure} ${p.jev.structure_confidence.toFixed(2)}`};
  }),
  failures: failures.slice(0, 10)
 };
 console.log(JSON.stringify(report, null, 1));
 if (reportPath) writeFileSync(reportPath, JSON.stringify(report, null, 1));

 if (!dry && labelled.size) {
  const update = db.prepare('UPDATE posts SET format_class=?,theme=?,payload=? WHERE id=? AND payload=?');
  db.exec('BEGIN');
  try {
   let written = 0;
   for (const r of todo) {
    const labels = labelled.get(r.post.id);
    if (!labels) continue;
    const next = applyJev({...r.post, jev: labels});
    written += Number(update.run(next.format_class, next.theme, JSON.stringify(next), next.id, r.payload).changes);
   }
   db.exec('COMMIT');
   console.log(`\nwrote ${written} posts to ${path}`);
  } catch (error) {
   db.exec('ROLLBACK');
   throw error;
  }
 }
 db.close();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(e => {console.error(e.message); process.exit(1);});
