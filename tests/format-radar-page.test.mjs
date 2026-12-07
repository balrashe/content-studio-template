// The format radar page, round 2 (2026-11-14), rendered by running the shipped NewFormats component on what the real
// reader returns for a seeded database (no DOM, nothing fetched; see tests/formats-render.test.mjs for the harness).
import assert from 'node:assert/strict';
import test, {after} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {renderOnce, elements} from './fixtures/hook-render.mjs';
import {database} from './fixtures/post-world.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({configFile: false, cacheDir: 'node_modules/.vite-test', appType: 'custom', root, logLevel: 'silent', resolve: {alias: {'@': root}}, server: {middlewareMode: true, hmr: false, ws: false}});
after(() => vite.close());
const {NewFormats, FIRST_ROWS} = await vite.ssrLoadModule('/components/content-workspace/formats.tsx');
const {readFormats} = await vite.ssrLoadModule('/lib/new-formats-read.ts');
const {formatsConfig} = await vite.ssrLoadModule('/lib/new-formats.ts');
const {jevHash, FORMATS_JEV_VERSION} = await vite.ssrLoadModule('/lib/new-formats-store.ts');
const {productionHash, PROD_VERSION} = await vite.ssrLoadModule('/lib/new-formats-production.ts');
const {describeHash} = await vite.ssrLoadModule('/lib/format-describe.ts');
const {describeInputOf} = await vite.ssrLoadModule('/lib/new-formats-read.ts');

const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? text(node.props.children) : '';
const OWN = new Set(['ReelRow', 'LeftOutRow', 'CatchingCard']);
const expand = node => Array.isArray(node) ? node.map(expand)
 : node && typeof node === 'object' && node.props ? (typeof node.type === 'function' && OWN.has(node.type.name) ? expand(renderOnce(node.type, node.props).tree) : {...node, props: {...node.props, children: expand(node.props.children)}})
 : node;
const p = choice => ({choice, confidence: 0.9});
const ago = h => new Date(Date.now() - h * 3600000).toISOString();
const reel = (code, owner, over = {}) => ({id: 'ig-' + code, platform: 'Instagram', url: 'https://www.instagram.com/reel/' + code + '/', title: 'Caption ' + code, description: 'Caption ' + code, channel_id: 'ig:' + owner, channel: owner,
 published_at: ago(30), views: 200000, comments: null, duration: 30, thumbnail: null, query: '#aitools', first_seen_at: ago(29), last_seen_at: ago(29), account: null, language: 'en', hashtags: [], audio: null, owner_name: null, ...over});
const jevRow = (v, over = {}) => ['formats:jev:' + v.id, {v: FORMATS_JEV_VERSION, hash: jevHash(v), model: 'jev-1.14.0', in_niche: 0.2, talking: p('yes'), skit: p('no'), ai_generated: p('no'), english: p('yes'),
 hook_type: p('warning'), structure: p('tutorial'), delivery: p('talking_head'), account_kind: p('creator'), image: false, input_tokens: 100, scored_at: new Date().toISOString(), ...over}];
const account = (baseline, prior_n, multiple, recent = []) => ({checked_at: ago(1), subscribers: null, handle: 'x', recent, baseline, prior_n, prior_cleared: 0, bar: 20000, multiple, consistently_viral: false, spike: multiple >= 3, reason: null});
const page = async ({keys = {jev: true}, videos = [], labels = [], state = {}} = {}) => {
 const env = {YOUTUBE_API_KEY: '', TYPESAFE_API_KEY: keys.jev ? 'k' : '', ANTHROPIC_API_KEY: keys.claude ? 'k' : ''};
 const d = database();
 for (const v of videos) d.sql.prepare('INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?)').run('formats:video:' + v.id, 'h', JSON.stringify(v), new Date().toISOString());
 for (const [id, label] of labels) d.sql.prepare('INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?)').run(id, label.hash ?? 'h', JSON.stringify(label), new Date().toISOString());
 // How each video is made is part of the confirmation: every seeded video was judged a person talking to camera, unless a test seeds its own answer.
 for (const v of videos) if (!labels.some(([id]) => id === 'formats:prod:' + v.id)) d.sql.prepare('INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?)').run('formats:prod:' + v.id, productionHash(v), JSON.stringify({v: PROD_VERSION, hash: productionHash(v), model: 'jev-1.14.0', format: 'talking_to_camera', confidence: 0.9, image: false, input_tokens: 100, scored_at: new Date().toISOString()}), new Date().toISOString());
 const data = {...await readFormats(d.db, env, new Date(), formatsConfig), error: null};
 const r = renderOnce(NewFormats, {fixture: false}, {state: {0: data, 2: false, ...state}});
 return {data, tree: expand(r.tree)};
};
const breakouts = r => text(elements(r.tree).find(e => e.props.className === 'cp-padded nf-breakouts'));

test('the default list stops at 15 with "Show N more", and shows every reel when opened', async () => {
 // Measured against their account: only those are breakouts.
 const videos = Array.from({length: 18}, (_, i) => reel('DRmany' + String(i).padStart(5, '0'), 'acct' + i, {views: 100000 + i * 1000, account: account(5000, 8, 20 + i)}));
 const labels = videos.map(v => jevRow(v));
 const r = await page({videos, labels});
 assert.equal(FIRST_ROWS, 15);
 const list = elements(r.tree).find(e => e.props.className === 'cp-padded nf-breakouts');
 assert.equal(elements(list).filter(e => e.type === 'li' && e.props.className === 'nf-video').length, 15);
 assert.match(text(list), /Show 3 more/);
 // Hook order: showAll is state 10.
 const all = await page({videos, labels, state: {10: true}});
 assert.equal(elements(elements(all.tree).find(e => e.props.className === 'cp-padded nf-breakouts')).filter(e => e.type === 'li' && e.props.className === 'nf-video').length, 18);
 assert.match(breakouts(all), /Show the top 15/);
});

test('each row says how far above its usual in honest words: "100x+", the usual and its reel count, thin baseline, other big reels, or not checked', async () => {
 const thin = reel('DRthin00001', 'thin.acct', {views: 2400000, account: account(1800, 6, 1333.3, [{id: 'ig-DRthin00001', published_at: ago(40), views: 2400000}, {id: 'o1', published_at: ago(20), views: 80000}, {id: 'o2', published_at: ago(25), views: 25000}])});
 const solid = reel('DRsolid0001', 'solid.acct', {views: 133646, account: account(5265.5, 8, 25.38)});
 const none = reel('DRnone00001', 'none.acct', {views: 900000});
 const r = await page({videos: [thin, solid, none], labels: [jevRow(thin), jevRow(solid), jevRow(none)]});
 const words = breakouts(r);
 assert.match(words, /100×\+ their usual/); assert.doesNotMatch(words, /1333/, 'never the raw 1333x');
 assert.match(words, /their usual 1,800 from 6 reels/); assert.match(words, /THIN BASELINE/); assert.match(words, /Also had\s+2\s+other big\s+reels\s+recently/);
 assert.match(words, /25× their usual/); assert.match(words, /their usual 5,266 from 8 reels/);
 // A reel whose account was never measured is not a breakout: it sits in its own named group, and says so.
 assert.doesNotMatch(words, /none\.acct/, 'never under Breakouts');
 const waiting = elements(r.tree).find(e => e.props.className === 'cp-padded nf-waiting');
 assert.ok(elements(waiting).some(e => e.props.eyebrow === 'NOT CHECKED YET' && e.props.title === '1 reel still waiting for a check'));
 assert.match(text(waiting), /none\.acct/); assert.match(text(waiting), /not checked against this account's usual yet/);
 // The order on screen: the solid 25x outranks the thin 1333x.
 assert.ok(words.indexOf('solid.acct') < words.indexOf('thin.acct'));
 assert.doesNotMatch(words, /162|median/, 'no averaged headline number');
});

test('Formats catching on appears only for a format on two accounts inside a week, and lists its reels', async () => {
 const a = reel('DRcatchA001', 'alpha.acct', {published_at: ago(20)}), b = reel('DRcatchB001', 'beta.acct', {published_at: ago(60)});
 const one = await page({videos: [a], labels: [jevRow(a)]});
 assert.equal(elements(one.tree).some(e => e.props.eyebrow === 'FORMATS CATCHING ON'), false, 'one account is not catching on');
 const two = await page({videos: [a, b], labels: [jevRow(a), jevRow(b)]});
 const card = elements(two.tree).find(e => e.props.eyebrow === 'FORMATS CATCHING ON');
 assert.equal(card.props.title, '1 format on two or more accounts this week');
 const words = text(two.tree);
 assert.match(words, /A warning \+ steps, talking to camera/); assert.match(words, /2\s+accounts inside a week/); assert.match(words, /@\s*alpha\.acct\s*:\s+Caption DRcatchA001/);
});

test('with the Claude key, Claude\'s own idea rides on its reel and the "ideas appear" note is gone; without it, the note shows once and no row carries a template', async () => {
 const v = reel('DRideas0001', 'ideas.acct');
 const d = {format: 'talking head, one warning', hook_type: 'warning', structure: 'tutorial', layout: 'talking_head', cta: 'none', topic: 'AI', summary: 'A person warns about one setting.', fits_known: 'none', confidence: 0.8,
  talking: 'yes', skit: 'no', ai_generated: 'no', how_to_use: 'Same format: warn about one tap setting that wastes water, then show the fix in three steps.'};
 const desc = ['formats:desc:' + v.id, {v: 2, hash: describeHash(describeInputOf(v)), model: 'claude-haiku-5-5', refused: false, description: d, input_tokens: 1, output_tokens: 1, cost_usd: 0, described_at: new Date().toISOString()}];
 const withKey = text((await page({keys: {jev: true, claude: true}, videos: [v], labels: [jevRow(v), desc]})).tree);
 assert.match(withKey, /Same format: warn about one tap setting/); assert.doesNotMatch(withKey, /Ideas for your own version appear/);
 const without = text((await page({keys: {jev: true}, videos: [v], labels: [jevRow(v)]})).tree);
 assert.equal(without.match(/Ideas for your own version appear once the Claude key is added/g).length, 1);
 assert.doesNotMatch(without, /Your version:|template/);
});

test('the waiting group starts short with "Show N more", so a long queue does not push the page down', async () => {
 const videos = Array.from({length: 9}, (_, i) => reel('DRwait' + String(i).padStart(5, '0'), 'wait' + i, {views: 50000 + i}));
 const r = await page({videos, labels: videos.map(v => jevRow(v))});
 const waiting = elements(r.tree).find(e => e.props.className === 'cp-padded nf-waiting');
 assert.equal(elements(waiting).filter(e => e.type === 'li' && e.props.className === 'nf-video').length, 6);
 assert.match(text(waiting), /Show 3 more/);
 assert.match(text(r.tree), /Shown 0 of\s+9\s+kept in the last 30 days\s*, 9 not checked yet/);
 // Hook order: showAllWaiting is state 11.
 const all = await page({videos, labels: videos.map(v => jevRow(v)), state: {11: true}});
 assert.equal(elements(elements(all.tree).find(e => e.props.className === 'cp-padded nf-waiting')).filter(e => e.type === 'li' && e.props.className === 'nf-video').length, 9);
});
