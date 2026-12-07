// The format radar's two answers to the owner (2026-11-15): "what did you leave out, and why?" and "how is this a new format?".
// The rules are tested as plain functions, then through the real reader on a seeded database, then as the shipped page.
// Nothing is fetched and nothing is bought: the reader only reads D1.
import assert from 'node:assert/strict';
import test, {after} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {renderOnce, elements} from './fixtures/hook-render.mjs';
import {database} from './fixtures/post-world.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({configFile: false, cacheDir: 'node_modules/.vite-test', appType: 'custom', root, logLevel: 'silent', resolve: {alias: {'@': root}}, server: {middlewareMode: true, hmr: false, ws: false}});
after(() => vite.close());
const N = await vite.ssrLoadModule('/lib/new-formats-novelty.ts');
const R = await vite.ssrLoadModule('/lib/new-formats-rank.ts');
const {NewFormats} = await vite.ssrLoadModule('/components/content-workspace/formats.tsx');
const {readFormats} = await vite.ssrLoadModule('/lib/new-formats-read.ts');
const {formatsConfig} = await vite.ssrLoadModule('/lib/new-formats.ts');
const {jevHash, FORMATS_JEV_VERSION} = await vite.ssrLoadModule('/lib/new-formats-store.ts');
const {productionHash, PROD_VERSION} = await vite.ssrLoadModule('/lib/new-formats-production.ts');

const DAY = 86400000;
const now = new Date('2026-11-15T12:00:00Z');
const ago = d => new Date(now.getTime() - d * DAY).toISOString();
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? text(node.props.children) : '';
const OWN = new Set(['ReelRow', 'LeftOutRow', 'CatchingCard']);
const expand = node => Array.isArray(node) ? node.map(expand)
 : node && typeof node === 'object' && node.props ? (typeof node.type === 'function' && OWN.has(node.type.name) ? expand(renderOnce(node.type, node.props).tree) : {...node, props: {...node.props, children: expand(node.props.children)}})
 : node;

const answers = (over = {}) => ({talking: 'yes', skit: 'no', ai_generated: 'no', english: 'yes', hook_type: 'bold_claim', structure: 'single_tip', delivery: 'cannot_tell', account_kind: 'creator', decided_by: 'jev-1.14.0', rough: true, ...over});
const checked = (multiple = 12, thin = false) => ({state: 'checked', multiple, baseline: 5000, prior_n: thin ? 5 : 9, thin, others_big: 0, breakout: true, score: 1});
const unchecked = {state: 'unchecked', multiple: null, baseline: null, prior_n: 0, thin: false, others_big: 0, breakout: false, score: null};
const watch = (list, ranking, single, posts = 100) => ({window_days: 30, posts, labelled: list + ranking + single, builds: {list, ranking, single}});
const ctx = (over = {}) => ({watch: watch(10, 0, 30), pool: [], now, watching_since: ago(40), min_channels: 2, ...over});
const kept = (over = {}, check = checked()) => {const a = answers(over); return {answers: a, check, format_key: R.formatKey(a)};};

/* ---------------------------------------------------------------- left out */

test('the exact answer that left a video out: Jev with its stored probability, Claude without one, English and who posts it always Jev', () => {
 const j = {skit: {choice: 'yes', confidence: 0.91}, ai_generated: {choice: 'yes', confidence: 0.79}, english: {choice: 'no', confidence: 1}, account_kind: {choice: 'news', confidence: 0.66}, talking: {choice: 'no', confidence: 0.8}, delivery: {choice: 'voiceover', confidence: 0.7}};
 const why = (gate, a, jev = j) => N.leftOutWhy(gate, a, jev);
 const skit = why({verdict: 'left_out', reason: 'skit'}, answers({skit: 'yes'}));
 assert.deepEqual([skit.by, skit.confidence, skit.cut], ['jev', 0.91, 0.6]);
 assert.match(skit.says, /acted scene/);
 assert.equal(why({verdict: 'left_out', reason: 'not_creator'}, answers({account_kind: 'news'})).says, 'it is a news outlet or media publisher', 'the kind of page is named, not "brand, news or meme"');
 assert.equal(why({verdict: 'left_out', reason: 'not_english'}, answers({english: 'no'})).confidence, 1);
 // Claude has described the video (rough false): its skit answer wins and it gives no probability; English stays Jev's.
 const byClaude = why({verdict: 'left_out', reason: 'skit'}, answers({skit: 'yes', rough: false, decided_by: 'claude-haiku'}));
 assert.deepEqual([byClaude.by, byClaude.confidence], ['claude', null]);
 assert.equal(why({verdict: 'left_out', reason: 'not_english'}, answers({english: 'no', rough: false})).by, 'jev');
 assert.equal(why({verdict: 'left_out', reason: 'voiceover'}, answers({delivery: 'voiceover'})).confidence, 0.7);
 assert.equal(why({verdict: 'kept', reason: null}, answers()), null, 'a kept video has no left-out reason');
 assert.equal(why({verdict: 'left_out', reason: 'skit'}, answers({skit: 'yes'}), null).confidence, null, 'no stored answer is unknown, never 0%');
});

/* ---------------------------------------------------------------- the bridge and the watchlist */

test('only three pairs of words bridge the radar and the watchlist; the rest are not compared', () => {
 assert.deepEqual(['list', 'comparison', 'single_tip', 'story', 'news'].map(N.buildOf), ['list', 'ranking', 'single', 'single', 'single']);
 for (const s of ['tutorial', 'reaction', 'skit', 'other']) assert.equal(N.buildOf(s), null, s + ' fits no watchlist label');
});

test('the watchlist tally counts competitor videos, leaves out own and example rows and low-confidence labels, and an unlabelled video is not a "single"', () => {
 const t = N.tallyWatchlist([[0, null, 'list', 0.9], [0, null, 'single', 0.7], [0, null, 'ranking', 0.59], [0, null, null, null], [1, null, 'list', 0.99], [0, 1, 'list', 0.99], [0, null, 'other', 0.99]]);
 assert.deepEqual(t, {window_days: 30, posts: 5, labelled: 2, builds: {list: 1, ranking: 0, single: 1}, creatives: {labelled: 0, counts: {}}});
});

/* ---------------------------------------------------------------- the radar's own pool */

test('accounts on a format: distinct accounts, this week against the stretch before, an always-viral account does not count', () => {
 const p = (id, ch, d, key = 'a|b|c', viral = false) => ({id, channel_id: ch, published_at: ago(d), format_key: key, consistently_viral: viral});
 const pool = [p(1, 'x', 1), p(2, 'x', 2), p(3, 'y', 3), p(4, 'z', 3, 'a|b|c', true), p(5, 'w', 10), p(6, 'v', 20), p(7, 'u', 40), p(8, 't', 2, 'other|key|c')];
 assert.deepEqual(N.accountsOnFormat(pool, 'a|b|c', now), {this_week: 2, before: 2});
 assert.equal(N.beforeSpanDays(ago(40), now), 23, 'the radar keeps 30 days, so the stretch before the last week is 23 days at most');
 assert.equal(N.beforeSpanDays(ago(10), now), 3);
 assert.equal(N.beforeSpanDays(ago(2), now), 0);
 assert.equal(N.beforeSpanDays(null, now), 0, 'no history is zero days of history, not a guess');
});

/* ---------------------------------------------------------------- how is this a new format? */

test('"new to your watchlist" only when enough watchlist videos are labelled and none is built this way', () => {
 const n = N.noveltyOf(kept({structure: 'comparison'}), ctx({watch: watch(10, 0, 30)}));
 assert.deepEqual([n.tag, n.label, n.shown_new], ['new_to_watchlist', 'New to your watchlist', true]);
 assert.match(n.why, /0 of the 40 labelled watchlist videos from the last 30 days \(of 100\) are a ranking or comparison/);
 // Too few labelled: "none of them" proves nothing, so it is not claimed.
 const few = N.noveltyOf(kept({structure: 'comparison'}), ctx({watch: watch(3, 0, 5)}));
 assert.deepEqual([few.tag, few.shown_new], ['cannot_show', false]);
 assert.match(few.why, /Only 8 of your 100 watchlist videos .* have a structure label, too few/);
 assert.equal(N.noveltyOf(kept({structure: 'comparison'}), ctx({watch: null})).tag, 'cannot_show');
});

test('a big video in a build the watchlist already makes is a known format, not a new one; rare is said as rare', () => {
 const big = N.noveltyOf(kept({structure: 'single_tip'}, checked(40, true)), ctx());
 assert.deepEqual([big.tag, big.label, big.shown_new], ['known_format', 'A big video in a known format', false]);
 assert.match(big.why, /^40× their usual \(thin baseline, from 5 reels\)\. It matches none of your watchlist's named formulas, so it is compared by how it is built: 30 of the 40 labelled watchlist videos/);
 const unmeasured = N.noveltyOf(kept({structure: 'single_tip'}, unchecked), ctx());
 assert.deepEqual([unmeasured.tag, unmeasured.label], ['already_common', 'Already common, not new']);
 assert.match(unmeasured.why, /^Their account's usual is not measured yet\./, 'an unmeasured reel is never called big');
 const rare = N.noveltyOf(kept({structure: 'comparison'}), ctx({watch: watch(20, 2, 40, 80)}));
 assert.deepEqual([rare.tag, rare.shown_new], ['rare_on_watchlist', false]);
 assert.match(rare.label, /^Rare on your watchlist: 2 of 62$/);
});

test('a format the labeller could not name is never called new, and the line says why', () => {
 for (const structure of ['other', 'tutorial', 'reaction']) {
  const n = N.noveltyOf(kept({structure}), ctx());
  assert.deepEqual([n.tag, n.shown_new], ['cannot_show', false], structure);
 }
 assert.match(N.noveltyOf(kept({structure: 'other'}), ctx()).why, /could not name how it is built/);
 assert.match(N.noveltyOf(kept({structure: 'tutorial'}), ctx()).why, /a tutorial has no matching structure label there/);
});

test('"rising" needs a full earlier week the radar actually watched; without it the line says so and never prints 0 before', () => {
 const key = R.formatKey(answers({hook_type: 'warning', structure: 'single_tip'}));
 const p = (id, ch, d) => ({id, channel_id: ch, published_at: ago(d), format_key: key, consistently_viral: false});
 const pool = [p(1, 'a', 1), p(2, 'b', 3), p(3, 'c', 5)];
 const v = kept({hook_type: 'warning', structure: 'single_tip'});
 // The radar began 2 days ago: there is no earlier week.
 const young = N.noveltyOf(v, ctx({pool, watching_since: ago(2)}));
 assert.equal(young.tag, 'known_format');
 assert.match(young.why, /3 accounts this week, and no earlier week to compare because the radar first saw reels on Nov 13/);
 assert.doesNotMatch(young.why, /0 in the stretch before/);
 // Watched for 40 days: 3 accounts this week against 1 before is rising.
 const old = N.noveltyOf(v, ctx({pool: [...pool, p(4, 'd', 12)], watching_since: ago(40)}));
 assert.deepEqual([old.tag, old.label, old.shown_new], ['rising', 'Rising: 3 accounts this week, 1 before', true]);
 // Watched for 40 days but not more accounts than before: not rising.
 const flat = N.noveltyOf(v, ctx({pool: [...pool, p(4, 'd', 12), p(5, 'e', 14), p(6, 'f', 16)], watching_since: ago(40)}));
 assert.equal(flat.tag, 'known_format');
 assert.match(flat.why, /3 accounts this week, 3 in the stretch before/);
});

/* ---------------------------------------------------------------- through the real reader and the page */

const reel = (code, owner, over = {}) => ({id: 'ig-' + code, platform: 'Instagram', url: 'https://www.instagram.com/reel/' + code + '/', title: 'Opening line of ' + code, description: 'Opening line of ' + code, channel_id: 'ig:' + owner, channel: owner,
 published_at: ago(1), views: 300000, comments: null, duration: 30, thumbnail: null, query: '#aitools', first_seen_at: ago(1), last_seen_at: ago(1), account: null, language: 'en', hashtags: [], audio: null, owner_name: null, ...over});
const pick = (choice, confidence = 0.9) => ({choice, confidence});
const jevRow = (v, over = {}) => ['formats:jev:' + v.id, {v: FORMATS_JEV_VERSION, hash: jevHash(v), model: 'jev-1.14.0', in_niche: 0.2, talking: pick('yes'), skit: pick('no'), ai_generated: pick('no'), english: pick('yes'),
 hook_type: pick('bold_claim'), structure: pick('single_tip'), delivery: pick('talking_head'), account_kind: pick('creator'), image: false, input_tokens: 100, scored_at: now.toISOString(), ...over}];
const account = (baseline, multiple) => ({checked_at: ago(1), subscribers: null, handle: 'x', recent: [], baseline, prior_n: 9, prior_cleared: 0, bar: 20000, multiple, consistently_viral: false, spike: multiple >= 3, reason: null});

/** The answer to how a video is made, as the label pass stores it. */
const prodRow = (v, format = 'talking_to_camera', confidence = 0.9, over = {}) => ['formats:prod:' + v.id, {v: PROD_VERSION, hash: productionHash(v), model: 'jev-1.14.0', format, confidence, image: false, input_tokens: 100, scored_at: now.toISOString(), ...over}];
function seeded({posts = [], videos = [], labels = []}) {
 const d = database();
 const ins = d.sql.prepare('INSERT INTO posts (id,account_id,published_at,url,format_class,sponsored,payload) VALUES (?,?,?,?,?,?,?)');
 posts.forEach((p, i) => ins.run('p' + i, 'a' + i, p.published_at, 'https://x/' + i, 'other', 0, JSON.stringify({own: false, example: false, ...p})));
 for (const v of videos) d.sql.prepare('INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?)').run('formats:video:' + v.id, 'h', JSON.stringify(v), now.toISOString());
 for (const [id, label] of labels) d.sql.prepare('INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?)').run(id, label.hash ?? 'h', JSON.stringify(label), now.toISOString());
 // Every seeded video was judged a person talking to camera unless a test seeds its own answer: how it is made is part of being confirmed.
 for (const v of videos) if (!labels.some(([id]) => id === 'formats:prod:' + v.id)) { const [id, label] = prodRow(v); d.sql.prepare('INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?)').run(id, label.hash, JSON.stringify(label), now.toISOString()); }
 return d;
}
/** 30 labelled watchlist videos: 10 lists, 20 single. No ranking or comparison among them. */
const watchPosts = [...Array.from({length: 10}, (_, i) => ({published_at: ago(2 + i), jev: {structure: 'list', structure_confidence: 0.9}})), ...Array.from({length: 20}, (_, i) => ({published_at: ago(1 + i), jev: {structure: 'single', structure_confidence: 0.8}})),
 {published_at: ago(3)}, {published_at: ago(60), jev: {structure: 'ranking', structure_confidence: 0.99}}, {own: true, published_at: ago(4), jev: {structure: 'ranking', structure_confidence: 0.99}}];

test('the reader gives every kept reel a verdict and every left-out video its exact reason, from stored rows only', async () => {
 const versus = reel('DRversus001', 'versus.acct', {account: account(5000, 60)});
 const tip = reel('DRtip0000001', 'tip.acct', {account: account(5000, 20)});
 const skit = reel('DRskit000001', 'skit.acct');
 const d = seeded({posts: watchPosts, videos: [versus, tip, skit], labels: [jevRow(versus, {structure: pick('comparison')}), jevRow(tip), jevRow(skit, {skit: pick('yes', 0.87)})]});
 const data = await readFormats(d.db, {TYPESAFE_API_KEY: 'k'}, now, formatsConfig);
 const by = id => data.videos.find(v => v.id === id);
 assert.deepEqual(data.watchlist_builds, {window_days: 30, posts: 31, labelled: 30, builds: {list: 10, ranking: 0, single: 20}, creatives: {labelled: 0, counts: {}}}, 'the 60 day old, own and unlabelled rows are not counted as labelled');
 assert.equal(by(versus.id).novelty.tag, 'new_to_watchlist');
 assert.equal(by(tip.id).novelty.tag, 'known_format');
 assert.equal(by(skit.id).novelty, null, 'a left-out video is not judged');
 assert.equal(by(versus.id).left_out_why, null);
 assert.deepEqual([by(skit.id).left_out_why.reason, by(skit.id).left_out_why.confidence], ['skit', 0.87]);
});

test('the page shows the tag and the "why it is here" line on each reel, and opens a left-out group with creator, opening line, link and the exact probability', async () => {
 const versus = reel('DRversus001', 'versus.acct', {account: account(5000, 60)});
 const brand = reel('DRbrand00001', 'shop.page', {title: 'Buy our course now', views: 123456});
 const d = seeded({posts: watchPosts, videos: [versus, brand], labels: [jevRow(versus, {structure: pick('comparison')}), jevRow(brand, {account_kind: pick('brand', 0.81)})]});
 const data = {...await readFormats(d.db, {TYPESAFE_API_KEY: 'k'}, now, formatsConfig), error: null};
 const closed = renderOnce(NewFormats, {fixture: false}, {state: {0: data, 2: false}});
 const words = text(expand(closed.tree));
 assert.match(words, /New to your watchlist/);
 assert.match(words, /Why it is here:\s+60× their usual/);
 assert.match(words, /0 of the 30 labelled watchlist videos from the last 30 days \(of 31\) are a ranking or comparison/);
 assert.match(words, /Left out of the radar:\s+1 brand, news or meme page\s+Open a group/);
 assert.doesNotMatch(words, /Buy our course now/, 'a left-out group stays closed until asked');
 assert.ok(elements(closed.tree).some(e => e.type === 'button' && e.props['aria-pressed'] === false && /1 brand, news or meme page/.test(text(e))), 'each count is a button');
 // Hook order: openReason is state 8.
 const open = renderOnce(NewFormats, {fixture: false}, {state: {0: data, 2: false, 8: 'not_creator'}});
 const tree = expand(open.tree), opened = text(tree);
 assert.ok(elements(tree).some(e => /^1 brand, news or meme page video the radar left out$/.test(e.props.title ?? '')), 'the group is titled by its count');
 assert.match(opened, /@\s*shop\.page/); assert.match(opened, /Buy our course now/); assert.match(opened, /123k\s+views/);
 assert.match(opened, /Jev is 81% sure it is a brand, company or shop page\. The radar leaves a video out when Jev is at least 60% sure\./);
 const links = elements(tree).filter(e => e.type === 'a' && e.props.href === brand.url);
 assert.ok(links.length >= 2 && links.every(a => a.props.target === '_blank' && /noopener/.test(a.props.rel)), 'the title and the Open button link out safely');
 // Read-only: the only buttons in the group are the two actions that already existed, so nothing changes a filter or buys anything.
 const rows = elements(tree).filter(e => e.type === 'li' && e.props.className === 'nf-video nf-left-row');
 assert.equal(rows.length, 1);
 assert.deepEqual(elements(rows[0]).filter(e => e.type === 'button').map(b => text(b)), ['Add to film list', 'Dismiss']);
});
