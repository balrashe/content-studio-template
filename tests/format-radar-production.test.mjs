// The format radar's production formats (2026-11-15): "format" means how a video is made, the owner lists the ones the owner does not
// want, and kept reels carry Decode's named formula beside it. The question, its version, its cover and its gate effect are tested
// with fakes: nothing here reaches Jev, Instagram or Apify.
import assert from 'node:assert/strict';
import test, {after} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {renderOnce, elements} from './fixtures/hook-render.mjs';
import {database} from './fixtures/post-world.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({configFile: false, cacheDir: 'node_modules/.vite-test', appType: 'custom', root, logLevel: 'silent', resolve: {alias: {'@': root}}, server: {middlewareMode: true, hmr: false, ws: false}});
after(() => vite.close());
const PF = await vite.ssrLoadModule('/lib/production-formats.ts');
const NP = await vite.ssrLoadModule('/lib/new-formats-production.ts');
const R = await vite.ssrLoadModule('/lib/new-formats-rank.ts');
const N = await vite.ssrLoadModule('/lib/new-formats-novelty.ts');
const S = await vite.ssrLoadModule('/lib/new-formats-store.ts');
const F = await vite.ssrLoadModule('/lib/new-formats.ts');
const RD = await vite.ssrLoadModule('/lib/new-formats-read.ts');
const IG = await vite.ssrLoadModule('/lib/formats-instagram.ts');
const DE = await vite.ssrLoadModule('/lib/decode-outside.ts');
const {NewFormats} = await vite.ssrLoadModule('/components/content-workspace/formats.tsx');

const now = new Date('2026-11-15T12:00:00Z');
const ago = h => new Date(now.getTime() - h * 3600000).toISOString();
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? text(node.props.children) : '';
const OWN = new Set(['ReelRow', 'LeftOutRow', 'CatchingCard', 'FormulaGroup']);
const expand = node => Array.isArray(node) ? node.map(expand)
 : node && typeof node === 'object' && node.props ? (typeof node.type === 'function' && OWN.has(node.type.name) ? expand(renderOnce(node.type, node.props).tree) : {...node, props: {...node.props, children: expand(node.props.children)}})
 : node;
const pick = (choice, confidence = 0.9) => ({choice, confidence});
const answers = (over = {}) => ({talking: 'yes', skit: 'no', ai_generated: 'no', english: 'yes', hook_type: 'bold_claim', structure: 'single_tip', delivery: 'cannot_tell', account_kind: 'creator', decided_by: 'jev-1.14.0', rough: true, ...over});
const reel = (code, owner, over = {}) => ({id: 'ig-' + code, platform: 'Instagram', url: 'https://www.instagram.com/reel/' + code + '/', title: 'Opening line of ' + code, description: 'Opening line of ' + code, channel_id: 'ig:' + owner, channel: owner,
 published_at: ago(24), views: 300000, comments: null, duration: 30, thumbnail: null, query: '#aitools', first_seen_at: ago(20), last_seen_at: ago(20), account: null, language: 'en', hashtags: [], audio: null, owner_name: null, ...over});
const jevRow = (v, over = {}) => ['formats:jev:' + v.id, {v: S.FORMATS_JEV_VERSION, hash: S.jevHash(v), model: 'jev-1.14.0', in_niche: 0.2, talking: pick('yes'), skit: pick('no'), ai_generated: pick('no'), english: pick('yes'),
 hook_type: pick('bold_claim'), structure: pick('single_tip'), delivery: pick('talking_head'), account_kind: pick('creator'), image: false, input_tokens: 100, scored_at: now.toISOString(), ...over}];
const prodRow = (v, format = 'talking_to_camera', confidence = 0.9, over = {}) => ['formats:prod:' + v.id, {v: NP.PROD_VERSION, hash: NP.productionHash(v), model: 'jev-1.14.0', format, confidence, image: false, input_tokens: 100, scored_at: now.toISOString(), ...over}];
const formulaRow = (v, creative, confidence = 0.9, over = {}) => ['radar:' + v.id, {v: DE.OUTSIDE_LABEL_VERSION, hash: DE.outsideHash(DE.radarVideo(v)), model: 'jev-1.14.0', creative, creative_confidence: confidence, niche_fit: 0.5, comment_gate: 0.1, input_tokens: 100, labeled_at: now.toISOString(), ...over}];
const account = (baseline, multiple) => ({checked_at: ago(1), subscribers: null, handle: 'x', recent: [], baseline, prior_n: 9, prior_cleared: 0, bar: 20000, multiple, consistently_viral: false, spike: multiple >= 3, reason: null});
function seed({videos = [], labels = []}) {
 const d = database();
 for (const v of videos) d.sql.prepare('INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?)').run('formats:video:' + v.id, 'h', JSON.stringify(v), now.toISOString());
 for (const [id, label] of labels) d.sql.prepare('INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?)').run(id, label.hash ?? 'h', JSON.stringify(label), now.toISOString());
 return d;
}
const radarAnswer = (production, conf = 0.9) => new Response(JSON.stringify({model: 'jev-1.14.0', answers: {production: {type: 'choice', choice: production, confidence: conf, probabilities: {}}}, usage: {input_tokens: 500}}), {status: 200, headers: {'Content-Type': 'application/json'}});
const jpeg = (width, height) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9]);

/* ---------------------------------------------------------------- the list and the config */

test('the unwanted list: unknown words are ignored and reported, "cannot tell" can never be listed, and the shipped file starts with split screen and skit', () => {
 assert.deepEqual(PF.excludedFormats(['split_screen', 'skit', 'split_screen', 'sketch', 'cannot_tell', 7]), {ids: ['split_screen', 'skit'], ignored: ['sketch', 'cannot_tell']});
 assert.deepEqual(PF.excludedFormats(undefined), {ids: [], ignored: []});
 assert.deepEqual(F.formatsConfig.excluded_formats, ['split_screen', 'skit']);
 assert.deepEqual(F.readFormatsConfig({queries: ['x'], excluded_formats: ['green_screen']}).excluded_formats, ['green_screen']);
 assert.deepEqual(F.readFormatsConfig({queries: ['x'], excluded_formats: ['nonsense']}).excluded_formats, [], 'a typo never hides every reel');
 for (const f of PF.PRODUCTION_FORMATS) assert.ok(f.label && f.meaning, f.id + ' is described');
 assert.ok(PF.PRODUCTION_IDS.includes('cannot_tell'), 'the question offers "cannot tell"');
});

test('the gate: a confident answer in the unwanted list leaves a reel out; never asked waits; "cannot tell" and "another way" are not confirmed; a caller that does not track it is unaffected', () => {
 const excl = ['split_screen', 'skit'];
 const p = (format, confidence = 0.9) => ({format, confidence});
 assert.deepEqual(R.gateOf(answers({production: p('split_screen')}), excl), {verdict: 'left_out', reason: 'excluded_format'});
 assert.deepEqual(R.gateOf(answers({production: p('skit')}), excl), {verdict: 'left_out', reason: 'excluded_format'}, 'a skit by how it is made, even when the labeller said it is not an acted scene');
 assert.equal(R.gateOf(answers({production: p('split_screen')}), []).verdict, 'kept', 'only the owner\'s list excludes');
 assert.equal(R.gateOf(answers({production: p('talking_to_camera')}), excl).verdict, 'kept');
 assert.equal(R.gateOf(answers({production: p('green_screen')}), excl).verdict, 'kept');
 assert.equal(R.gateOf(answers({production: null}), excl).verdict, 'unconfirmed');
 assert.ok(R.awaitingLabel({gate: R.gateOf(answers({production: null}), excl), answers: answers({production: null})}), 'never asked is waiting, not "asked and could not tell"');
 for (const f of ['cannot_tell', 'other']) {
  const a = answers({production: p(f)});
  assert.equal(R.gateOf(a, excl).verdict, 'unconfirmed', f);
  assert.equal(R.awaitingLabel({gate: R.gateOf(a, excl), answers: a}), false);
  assert.match(R.unconfirmedWhy(a), /how it is made could not be told/);
 }
 assert.match(R.unconfirmedWhy(answers({production: null})), /how it is made not judged yet/);
 assert.equal(R.gateOf(answers(), excl).verdict, 'kept', 'undefined: not tracked');
 // The skit and brand reasons still come first.
 assert.equal(R.gateOf(answers({skit: 'yes', production: p('split_screen')}), excl).reason, 'skit');
 assert.equal(R.leftOutCount('excluded_format', 3), '3 in a format you do not want');
 assert.equal(R.noLeftOut().excluded_format, 0);
});

test('why a reel was left out for its format: the format named in your words, with Jev\'s probability', () => {
 const why = N.leftOutWhy({verdict: 'left_out', reason: 'excluded_format'}, answers({production: {format: 'split_screen', confidence: 0.83}}), null);
 assert.deepEqual([why.reason, why.by, why.confidence], ['excluded_format', 'jev', 0.83]);
 assert.equal(why.says, 'it is made as split screen, a format on your do-not-want list');
});

/* ---------------------------------------------------------------- the stored answer */

test('a stored production answer is read only for the same text, a doubtful one reads as "cannot tell", and nothing stored is null (not asked), never a format', () => {
 const v = reel('DRread000001', 'a.acct');
 const [, row] = prodRow(v, 'green_screen', 0.8);
 assert.deepEqual(NP.productionOf(v, row), {format: 'green_screen', confidence: 0.8});
 assert.deepEqual(NP.productionOf(v, {...row, confidence: 0.45}), {format: 'cannot_tell', confidence: 0.45}, 'under the 60% cut');
 assert.equal(NP.productionOf(v, {...row, format: 'hologram'}).format, 'cannot_tell', 'a format this code does not know');
 assert.equal(NP.productionOf(v, undefined), null);
 assert.equal(NP.productionOf({...v, description: 'a different caption'}, row), null, 'the text changed, so the answer is stale');
 assert.equal(NP.productionOf(v, {...row, v: NP.PROD_VERSION - 1}), null, 'an older question version is asked again');
});

test('the question: one Choice, every format as an option with its meaning, a "cannot tell" option, and its own version apart from every other label', () => {
 const q = NP.PRODUCTION_QUESTIONS.production;
 assert.equal(q.type, 'choice');
 assert.deepEqual(Object.keys(q.criteria), PF.PRODUCTION_IDS);
 assert.match(q.instructions, /split screen/); assert.match(q.instructions, /cover/);
 assert.ok(Number.isInteger(NP.PROD_VERSION) && NP.PROD_VERSION >= 1);
 assert.equal(S.FORMATS_JEV_VERSION, 3, 'the gate version did not move, so no gate answer is re-billed');
});

test('asking about how it is made: only videos the gate kept in play, one call each with only this question, the cover when there is one, answers stored, then nothing to ask', async () => {
 const talk = reel('DRask0000001', 'talk.acct'), split = reel('DRask0000002', 'split.acct'), skit = reel('DRask0000003', 'skit.acct');
 const d = seed({videos: [talk, split, skit], labels: [jevRow(talk), jevRow(split), jevRow(skit, {skit: pick('yes', 0.9)})]});
 const bodies = [], headers = [];
 const answerFor = {[talk.id]: ['talking_to_camera', 0.95], [split.id]: ['split_screen', 0.8]};
 const fetcher = async (_url, init) => {const b = JSON.parse(init.body); bodies.push(b); headers.push(init.headers); const [f, c] = answerFor[Object.keys(answerFor).find(id => b.state.caption === 'Opening line of ' + id.slice(3))] ?? ['other', 0.5]; return radarAnswer(f, c);};
 const cover = async v => v.id === split.id ? {data_base64: 'AAAA', format: 'jpeg'} : null;
 const run = await F.labelFormats(d.db, {TYPESAFE_API_KEY: 'k'}, {now, jevCap: 0, haikuCap: 0, prodCap: 10, fetcher, cover});
 assert.equal(run.production.asked, 2, 'the skit the gate left out is not asked');
 assert.equal(run.production.scored, 2);assert.equal(run.production.with_image, 1);
 assert.ok(bodies.every(b => Object.keys(b.questions).join() === 'production'), 'only the production question: the gate is not asked again');
 const withImage = bodies.find(b => b.state.cover);
 assert.equal(withImage.state.cover, NP.PROD_COVER_REF);assert.deepEqual(Object.keys(withImage.assets ?? {}), [NP.PROD_COVER_REF]);
 assert.ok(headers.some(h => h['TypeSafe-Danger-Zone-Images'] === 'true'), 'the image opt-in header goes only with an image');
 assert.ok(headers.some(h => !h['TypeSafe-Danger-Zone-Images']));
 assert.ok(run.production.cost_usd > 0 && run.production.unknown_cost_calls === 0, 'the cost is the reported one');
 const stored = await S.readStored(d.db);
 assert.deepEqual([...stored.prod.keys()].sort(), [talk.id, split.id].sort());
 assert.equal(stored.prod.get(split.id).image, true);
 const again = await F.labelFormats(d.db, {TYPESAFE_API_KEY: 'k'}, {now, jevCap: 0, haikuCap: 0, prodCap: 10, fetcher, cover});
 assert.equal(again.production.asked, 0);assert.equal(bodies.length, 2, 'cached by video and text: nothing is billed twice');
});

test('a new question version asks only the production question again; a cap of 0 or no key asks nothing and says so', async () => {
 const v = reel('DRver0000001', 'v.acct');
 const d = seed({videos: [v], labels: [jevRow(v), prodRow(v, 'talking_to_camera', 0.9, {v: NP.PROD_VERSION - 1, hash: 'old'})]});
 let asked = 0;
 const none = await F.labelFormats(d.db, {TYPESAFE_API_KEY: 'k'}, {now, jevCap: 5, haikuCap: 0, prodCap: 0, fetcher: async () => {asked++; return radarAnswer('talking_to_camera');}});
 assert.equal(none.production.asked, 0);assert.equal(none.production.remaining, 1);assert.equal(asked, 0, 'the gate answer is current, so nothing at all was asked');
 const keyless = await F.labelFormats(d.db, {}, {now, jevCap: 5, haikuCap: 0, prodCap: 5, fetcher: async () => {asked++; return radarAnswer('talking_to_camera');}});
 assert.match(keyless.production.error, /No AI labeller key/);assert.equal(asked, 0);
 const run = await F.labelFormats(d.db, {TYPESAFE_API_KEY: 'k'}, {now, jevCap: 5, haikuCap: 0, prodCap: 5, fetcher: async (_u, init) => {asked++; assert.deepEqual(Object.keys(JSON.parse(init.body).questions), ['production']); return radarAnswer('talking_to_camera');}});
 assert.equal(run.production.scored, 1);assert.equal(asked, 1, 'one production call and not a single gate call');
});

test('one failing call does not stop the rest, and a bad answer shape is counted as a failure, never stored', async () => {
 const a = reel('DRfail000001', 'a.acct'), b = reel('DRfail000002', 'b.acct');
 const d = seed({videos: [a, b], labels: [jevRow(a), jevRow(b)]});
 let n = 0;
 const fetcher = async () => ++n === 1 ? new Response(JSON.stringify({model: 'm', answers: {}, usage: {input_tokens: 400}}), {status: 200}) : radarAnswer('green_screen', 0.7);
 const run = await F.labelFormats(d.db, {TYPESAFE_API_KEY: 'k'}, {now, jevCap: 0, haikuCap: 0, prodCap: 5, fetcher});
 assert.deepEqual([run.production.asked, run.production.scored, run.production.failed], [2, 1, 1]);
 assert.equal((await S.readStored(d.db)).prod.size, 1);
});

/* ---------------------------------------------------------------- the cover from the reel's page */

test('a stored reel\'s cover comes from its public page: the og:image link, then the same size limits as any cover; a login page or a bad image is null, never an error', async () => {
 const url = 'https://www.instagram.com/p/DB-Cwf5vxKi/';
 const page = link => `<html><head><meta property="og:title" content="x"/><meta property="og:image" content="${link}"/></head></html>`;
 const calls = [];
 const fetcher = async (u, init) => {calls.push([String(u), init?.headers?.['User-Agent']]);
  if (String(u).startsWith('https://www.instagram.com/')) return new Response(page('https://cdn.example/media/1?x=1&amp;y=2'), {status: 200});
  return new Response(jpeg(640, 640), {status: 200, headers: {'content-length': '41'}});};
 const img = await IG.reelPageCover(url, {fetcher});
 assert.deepEqual([img.format, typeof img.data_base64], ['jpeg', 'string']);
 assert.equal(calls[1][0], 'https://cdn.example/media/1?x=1&y=2', 'the entity in the link is decoded');
 assert.match(calls[0][1], /Mozilla/);
 assert.equal(await IG.reelPageCover(url, {fetcher: async () => new Response('<html>Log in to Instagram</html>', {status: 200})}), null, 'a login page has no cover');
 assert.equal(await IG.reelPageCover(url, {fetcher: async () => new Response('no', {status: 429})}), null);
 assert.equal(await IG.reelPageCover(url, {fetcher: async () => {throw new Error('offline');}}), null);
 const small = async u => String(u).startsWith('https://www.instagram.com/') ? new Response(page('https://cdn.example/media/3'), {status: 200}) : new Response(jpeg(100, 100), {status: 200});
 assert.equal(await IG.reelPageCover(url, {fetcher: small}), null, 'outside the 280 to 1568 px limits: asked on the text alone');
 for (const bad of ['https://example.com/p/x/', null, undefined, 'http://www.instagram.com/p/x/']) assert.equal(await IG.reelPageCover(bad, {fetcher}), null, String(bad));
});

test('a test (or any caller) that injects its own fetcher never sends page requests to Instagram', async () => {
 const v = reel('DRnopage0001', 'n.acct');
 const d = seed({videos: [v], labels: [jevRow(v)]});
 const urls = [];
 await F.sweepNow(d.db, {TYPESAFE_API_KEY: 'k'}, now, {cfg: F.readFormatsConfig({queries: ['x'], instagram: {hashtags: ['a']}}), fetcher: async u => {urls.push(String(u)); return radarAnswer('talking_to_camera');}});
 assert.ok(urls.length > 0 && urls.every(u => u.startsWith('https://api.typesafe.ai/')), 'only Jev was called: ' + urls.join());
});

/* ---------------------------------------------------------------- the page */

const world = () => {
 const split = reel('DRsplit00001', 'split.acct', {title: 'Me and a game side by side'});
 const talk = reel('DRtalk000001', 'talk.acct', {title: 'Three shortcut keys for the editor', account: account(5000, 50)});
 const green = reel('DRgreen00001', 'green.acct', {title: 'This post changes everything', account: account(5000, 20)});
 const unsure = reel('DRunsure0001', 'unsure.acct', {title: 'What is this'});
 const fresh = reel('DRfresh00001', 'fresh.acct', {title: 'Never asked how it is made'});
 const labels = [jevRow(split), jevRow(talk), jevRow(green), jevRow(unsure), jevRow(fresh),
  prodRow(split, 'split_screen', 0.84), prodRow(talk, 'talking_to_camera', 0.95), prodRow(green, 'green_screen', 0.7), prodRow(unsure, 'cannot_tell', 0.8),
  formulaRow(talk, 'secret_codes', 0.95), formulaRow(green, 'none', 0.8)];
 return {videos: [split, talk, green, unsure, fresh], labels, split, talk, green, unsure, fresh};
};

test('the reader: split screen is left out for your list with its probability, confirmed reels carry Decode\'s formula and their production format, and the rest wait or are unconfirmed', async () => {
 const w = world(), d = seed(w);
 const view = await RD.readFormats(d.db, {TYPESAFE_API_KEY: 'k'}, now, F.formatsConfig);
 const by = id => view.videos.find(v => v.id === id);
 assert.deepEqual(view.excluded_formats, {ids: ['split_screen', 'skit'], labels: ['split screen', 'skit or acted scene'], ignored: []});
 assert.deepEqual([by(w.split.id).gate.verdict, by(w.split.id).gate.reason], ['left_out', 'excluded_format']);
 assert.deepEqual([by(w.split.id).left_out_why.confidence, by(w.split.id).left_out_why.reason], [0.84, 'excluded_format']);
 for (const id of [w.talk.id, w.green.id]) assert.equal(by(id).gate.verdict, 'kept', id);
 assert.deepEqual(by(w.talk.id).formula, {id: 'secret_codes', label: '"N secret codes for ChatGPT"', confidence: 0.95});
 assert.equal(by(w.green.id).formula.id, 'none', 'none is an answer: it matches no named formula');
 assert.deepEqual(by(w.talk.id).production, {format: 'talking_to_camera', confidence: 0.95});
 assert.equal(by(w.unsure.id).gate.verdict, 'unconfirmed');assert.equal(R.awaitingLabel(by(w.unsure.id)), false, 'asked, and it could not tell');
 assert.equal(by(w.fresh.id).production, null);assert.equal(R.awaitingLabel(by(w.fresh.id)), true, 'never asked how it is made: waiting');
 assert.equal(by(w.fresh.id).formula, null, 'no Decode label yet: null, never "none"');
 const split = R.splitView(view.videos);
 assert.equal(split.counts.excluded_format, 1);assert.deepEqual(split.shown.map(v => v.id).sort(), [w.talk.id, w.green.id].sort());
});

test('Decode\'s formula label counts only for the same text under the current outside question set', async () => {
 const v = reel('DRstale00001', 's.acct');
 const stale = seed({videos: [v], labels: [jevRow(v), prodRow(v), formulaRow(v, 'how_to', 0.9, {hash: 'someone-elses-text'}), ['radar:ignored-extra', {creative: 'how_to'}]]});
 assert.equal((await RD.readFormats(stale.db, {}, now, F.formatsConfig)).videos[0].formula, null);
 const old = seed({videos: [v], labels: [jevRow(v), prodRow(v), formulaRow(v, 'how_to', 0.9, {v: DE.OUTSIDE_LABEL_VERSION - 1})]});
 assert.equal((await RD.readFormats(old.db, {}, now, F.formatsConfig)).videos[0].formula, null);
});

test('the watchlist is compared in Decode\'s own vocabulary when the reel has a named formula: "none of the formula" is new, a common one is known; "none" falls back to structure', () => {
 const watch = {window_days: 30, posts: 60, labelled: 40, builds: {list: 10, ranking: 0, single: 30}, creatives: {labelled: 40, counts: {how_to: 20, secret_codes: 8, hot_take: 12}}};
 const ctx = {watch, pool: [], now, watching_since: ago(24 * 40), min_channels: 2};
 const check = {state: 'checked', multiple: 12, baseline: 5000, prior_n: 9, thin: false, others_big: 0, breakout: true, score: 1};
 const base = {answers: answers(), check, format_key: 'x'};
 const common = N.noveltyOf({...base, formula: {id: 'how_to', label: 'Step-by-step tool demo', confidence: 0.9}}, ctx);
 assert.deepEqual([common.tag, common.shown_new], ['known_format', false]);
 assert.match(common.why, /20 of the 40 labelled watchlist videos from the last 30 days \(of 60\) use the formula "Step-by-step tool demo"/);
 const fresh = N.noveltyOf({...base, formula: {id: 'warning', label: 'x', confidence: 0.9}}, ctx);
 assert.deepEqual([fresh.tag, fresh.label, fresh.shown_new], ['new_to_watchlist', 'New to your watchlist', true]);
 assert.ok(fresh.why.includes('use the formula ""Stop using X until…" warning".'.replace('""', '"')) || fresh.why.includes('0 of the 40 labelled watchlist videos'), fresh.why);
 assert.ok(fresh.why.includes('0 of the 40 labelled watchlist videos from the last 30 days (of 60) use the formula'), fresh.why);
 const none = N.noveltyOf({...base, formula: {id: 'none', label: 'none', confidence: 0.9}}, ctx);
 assert.match(none.why, /matches none of your watchlist's named formulas, so it is compared by how it is built/);
 const unsure = N.noveltyOf({...base, formula: {id: 'warning', label: 'x', confidence: 0.4}}, ctx);
 assert.match(unsure.why, /compared by how it is built/, 'a doubtful formula is not used');
 const few = N.noveltyOf({...base, formula: {id: 'warning', label: 'x', confidence: 0.9}}, {...ctx, watch: {...watch, creatives: {labelled: 5, counts: {}}}});
 assert.equal(few.tag, 'cannot_show');assert.match(few.why, /Only 5 of your 60 watchlist videos .* have a formula label/);
});

test('formats grouped as Decode names them: by formula, accounts counted, then how each group is made; "none" and unlabelled last, in their own words', () => {
 const r = (id, ch, formula, production) => ({id, channel_id: ch, formula, production: production && {format: production}});
 const f = (id, label) => ({id, label});
 const g = PF.groupFormats([r(1, 'a', f('how_to', 'Step-by-step tool demo'), 'talking_to_camera'), r(2, 'b', f('how_to', 'Step-by-step tool demo'), 'green_screen'), r(3, 'b', f('none', 'x'), 'talking_to_camera'),
  r(4, 'c', null, null), r(5, 'd', f('warning', 'Stop using X until'), 'talking_to_camera'), r(6, 'e', f('none', 'x'), 'cannot_tell')], "Doesn't fit a format", 'Not labelled yet');
 assert.deepEqual(g.formulas.map(x => [x.label, x.reels.length, x.accounts]), [['Step-by-step tool demo', 2, 2], ['Stop using X until', 1, 1], ["Doesn't fit a format", 2, 2], ['Not labelled yet', 1, 1]]);
 assert.deepEqual(g.production.map(x => [x.label, x.count]), [['talking to camera', 3], ['cannot tell', 1], ['green screen over a post', 1], ['not judged yet', 1]]);
 assert.deepEqual(g.formulas[0].production.map(x => x.id), ['green_screen', 'talking_to_camera'], 'equal counts keep alphabetical order');
});

test('the page: the unwanted list is on screen with how to change it, each reel shows formula and how it is made, the formula groups are named, and the excluded group opens with its probability', async () => {
 const w = world(), d = seed(w);
 const data = {...await RD.readFormats(d.db, {TYPESAFE_API_KEY: 'k'}, now, F.formatsConfig), error: null};
 const closed = renderOnce(NewFormats, {fixture: false}, {state: {0: data, 2: false}});
 const words = text(expand(closed.tree));
 assert.match(words, /Formats you do not want: split screen, skit or acted scene\./);
 assert.match(words, /edit excluded_formats in the New formats settings file \(config\/new-formats\.json\)/);
 assert.match(words, /Left out of the radar:\s+1 in a format you do not want/);
 assert.match(words, /formula: "N secret codes for ChatGPT"\s+·\s+made as talking to camera \(95% sure\)/);
 assert.match(words, /no named formula\s+·\s+made as green screen over a post \(70% sure\)/);
 assert.match(words, /how it is made not judged yet/, 'the reel never asked says so');
 assert.ok(elements(closed.tree).some(e => /^2 reels listed, in 2 groups by formula$/.test(e.props.title ?? '')), 'the card is titled by its count');
 assert.match(words, /"N secret codes for ChatGPT"\s+1\s+reel\s+from\s+1\s+account\s+·\s+made as\s+talking to camera 1/);
 assert.match(words, /Doesn't fit a format\s+1\s+reel\s+from\s+1\s+account\s+·\s+made as\s+green screen over a post 1/);
 assert.doesNotMatch(words, /Me and a game side by side/, 'the split screen reel is hidden until its group is opened');
 const opened = text(expand(renderOnce(NewFormats, {fixture: false}, {state: {0: data, 2: false, 8: 'excluded_format'}}).tree));
 assert.match(opened, /Me and a game side by side/);
 assert.match(opened, /Jev is 84% sure it is made as split screen, a format on your do-not-want list\./);
});

test('an unknown word in the unwanted list is ignored and the page says so; an empty list says nothing is excluded', async () => {
 const w = world();
 const render = async cfg => {const d = seed(w);const data = {...await RD.readFormats(d.db, {TYPESAFE_API_KEY: 'k'}, now, cfg), error: null};return text(expand(renderOnce(NewFormats, {fixture: false}, {state: {0: data, 2: false}}).tree));};
 assert.match(await render({...F.formatsConfig, excluded_formats: ['split_screen'], excluded_ignored: []}), /Formats you do not want: split screen\. /);
 const typo = F.readFormatsConfig({queries: ['x'], excluded_formats: ['split_scren']});
 assert.deepEqual(typo.excluded_ignored, ['split_scren']);
 const none = await render({...F.formatsConfig, excluded_formats: []});
 assert.match(none, /No format is excluded\./);
 assert.doesNotMatch(none, /in a format you do not want/);
});
