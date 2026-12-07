// The New formats tab as it renders for each setup state (no YouTube key, no Claude key, no labeller key, all set, empty sweep, a
// stored video waiting for a description), by running the shipped NewFormats component on what the real reader returns for a seeded
// database (tests/fixtures/hook-render.mjs, no DOM). This replaces the source-text scan in tests/new-formats.test.mjs that only
// checked the .tsx file never contained an environment variable name. Nothing is fetched: the load effect is never run.
import assert from 'node:assert/strict';
import test, {after} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {renderOnce, elements} from './fixtures/hook-render.mjs';
import {database} from './fixtures/post-world.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({configFile: false, cacheDir: 'node_modules/.vite-test', appType: 'custom', root, logLevel: 'silent', resolve: {alias: {'@': root}}, server: {middlewareMode: true, hmr: false, ws: false}});
after(() => vite.close());
const {NewFormats} = await vite.ssrLoadModule('/components/content-workspace/formats.tsx');
// fix/qa-trends split the read side out of lib/new-formats.ts; the route calls it with the clock and the config.
const {readFormats} = await vite.ssrLoadModule('/lib/new-formats-read.ts');
const {formatsConfig} = await vite.ssrLoadModule('/lib/new-formats.ts');

// Hook order in NewFormats: data 0, error 1, loading 2, busy 3, retry 4, then the filters.
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? text(node.props.children) : '';
const {jevHash, FORMATS_JEV_VERSION} = await vite.ssrLoadModule('/lib/new-formats-store.ts');
const {productionHash, PROD_VERSION} = await vite.ssrLoadModule('/lib/new-formats-production.ts');
const page = async ({keys = {}, videos = [], labels = [], state = {}} = {}) => {
 const env = {YOUTUBE_API_KEY: keys.youtube ? 'k' : '', TYPESAFE_API_KEY: keys.jev ? 'k' : '', ANTHROPIC_API_KEY: keys.claude ? 'k' : ''};
 const d = database();
 for (const v of videos) d.sql.prepare('INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?)').run('formats:video:' + v.id, 'h', JSON.stringify(v), new Date().toISOString());
 for (const [id, label] of labels) d.sql.prepare('INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?)').run(id, label.hash ?? 'h', JSON.stringify(label), new Date().toISOString());
 // How each video is made is part of the confirmation: every seeded video was judged a person talking to camera, unless a test seeds its own answer.
 for (const v of videos) if (!labels.some(([id]) => id === 'formats:prod:' + v.id)) d.sql.prepare('INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?)').run('formats:prod:' + v.id, productionHash(v), JSON.stringify({v: PROD_VERSION, hash: productionHash(v), model: 'jev-1.14.0', format: 'talking_to_camera', confidence: 0.9, image: false, input_tokens: 100, scored_at: new Date().toISOString()}), new Date().toISOString());
 const data = {...await readFormats(d.db, env, new Date(), formatsConfig), error: null};
 const r = renderOnce(NewFormats, {fixture: false}, {state: {0: data, 2: false, ...state}});
 return {...r, tree: expand(r.tree)};
};
/** The page's own row and card components are rendered too (each once, with its own hooks), so their words can be read. */
const OWN = new Set(['ReelRow', 'LeftOutRow', 'CatchingCard']);
const expand = node => Array.isArray(node) ? node.map(expand)
 : node && typeof node === 'object' && node.props ? (typeof node.type === 'function' && OWN.has(node.type.name) ? expand(renderOnce(node.type, node.props).tree) : {...node, props: {...node.props, children: expand(node.props.children)}})
 : node;
/** A current Jev radar answer for a stored video, as the store writes it. */
const jevRow = (v, over = {}) => {const p = (choice) => ({choice, confidence: 0.9});
 return ['formats:jev:' + v.id, {v: FORMATS_JEV_VERSION, hash: jevHash(v), model: 'jev-1.14.0', in_niche: 0.2, talking: p('yes'), skit: p('no'), ai_generated: p('no'), english: p('yes'), hook_type: p('warning'), structure: p('tutorial'), delivery: p('talking_head'), image: false, input_tokens: 100, scored_at: new Date().toISOString(), ...Object.fromEntries(Object.entries(over).map(([k, c]) => [k, p(c)]))}];};
const section = (r, className) => elements(r.tree).find(e => e.props.className === className);
const ENV_NAME = /\b[A-Z]{2,}(?:_[A-Z0-9]+)+\b/;
const video = (id, over = {}) => ({id, url: 'https://www.youtube.com/shorts/' + id, title: 'Title ' + id, description: null, channel_id: 'UC' + id, channel: 'Channel ' + id, published_at: new Date(Date.now() - 24 * 3600000).toISOString(), views: 200000, comments: null, duration: 40, thumbnail: null, query: 'ai tools', first_seen_at: new Date().toISOString(), last_seen_at: new Date().toISOString(), account: null, ...over});

test('with no key connected the notice comes first, names each missing step in plain words, and says which ones block the page', async () => {
 const r = await page();
 const setup = section(r, 'nf-setup');
 assert.ok(setup, 'a setup notice is shown');
 assert.equal(setup.props.role, 'status');
 const words = text(setup);
 assert.match(words, /Setup is not finished/);
 assert.match(words, /YouTube search key not added yet/); assert.match(words, /nothing will appear here until it is added/);
 assert.match(words, /Claude key not added yet/); assert.match(words, /no formats will appear until it is added/); assert.match(words, /marked rough/);
 assert.match(words, /AI labeller key not added yet/);
 assert.doesNotMatch(words, ENV_NAME, 'plain words, never a variable name');
 const order = elements(r.tree).map(e => e.props.className);
 assert.ok(order.indexOf('nf-setup') > 0 && order.indexOf('nf-setup') < order.indexOf('nf-strip'), 'the notice sits above the counters');
 // The page still renders its empty state, and the Sweep button cannot be pressed with nothing to sweep.
 const sweep = elements(r.tree).find(e => e.type === 'button' && /Sweep now/.test(text(e)));
 assert.equal(sweep.props.disabled, true);
 assert.match(text(r.tree), /none can until the YouTube search key is added/);
});

test('each key shown missing names only its own step; connecting all three removes the notice and enables Sweep now', async () => {
 const onlyClaude = text(section(await page({keys: {youtube: true, jev: true}}), 'nf-setup'));
 assert.match(onlyClaude, /Claude key not added yet/); assert.doesNotMatch(onlyClaude, /YouTube search key|AI labeller key/);
 const onlyJev = text(section(await page({keys: {youtube: true, claude: true}}), 'nf-setup'));
 assert.match(onlyJev, /AI labeller key not added yet/); assert.doesNotMatch(onlyJev, /YouTube search key|Claude key/);
 const onlyYoutube = text(section(await page({keys: {jev: true, claude: true}}), 'nf-setup'));
 assert.match(onlyYoutube, /YouTube search key not added yet/);
 for (const words of [onlyClaude, onlyJev, onlyYoutube]) assert.doesNotMatch(words, ENV_NAME);
 const all = await page({keys: {youtube: true, jev: true, claude: true}});
 assert.equal(section(all, 'nf-setup'), undefined, 'nothing missing, no notice');
 const sweep = elements(all.tree).find(e => e.type === 'button' && /Sweep now/.test(text(e)));
 assert.equal(sweep.props.disabled, false); assert.match(text(sweep), /Sweep now · free/, 'Instagram is off, so the button says it costs nothing');
 assert.match(text(all.tree), /No sweep has run yet\. Press Sweep now/, 'empty, but a sweep is possible');
});

test('a stored video not checked yet (or stored by the old pipeline) is listed under "Not checked yet", never as a breakout, with its two actions', async () => {
 // wait0002 carries a version 1 niche-only answer from before the radar: it must read as not checked, not break the page.
 const stored = {keys: {youtube: true, jev: true, claude: true}, videos: [video('wait0001'), video('wait0002')], labels: [['formats:jev:wait0002', {v: 1, hash: '00000000', model: 'jev-1', in_niche: 0.1, input_tokens: 80, scored_at: new Date().toISOString()}]]};
 const r = await page(stored);
 const words = text(r.tree);
 assert.match(words, /Shown 0 of\s+2/); assert.match(words, /No reel is both confirmed as talking to camera in English and measured against its account yet/);
 assert.doesNotMatch(words, /Show 2 not confirmed/, 'never asked is not the same as "could not confirm"');
 assert.doesNotMatch(text(elements(r.tree).find(e => e.props.className === 'cp-padded nf-breakouts')), /Title wait0001/, 'never under Breakouts');
 const waiting = elements(r.tree).find(e => e.props.className === 'cp-padded nf-waiting');
 assert.ok(elements(waiting).some(e => e.props.title === '2 reels still waiting for a check' && e.props.eyebrow === 'NOT CHECKED YET'));
 const w = text(waiting);
 assert.match(w, /Title wait0001/); assert.match(w, /Title wait0002/); assert.match(w, /not checked yet/);
 assert.equal(elements(waiting).filter(e => e.type === 'button' && /Add to film list|Dismiss/.test(text(e))).length, 4, 'one pair per reel');
 assert.doesNotMatch(words, ENV_NAME);
});

test('the radar lists a confirmed talking reel against its usual, no template line without the Claude key, and the left-out count with a way to reveal them', async () => {
 const talk = video('talk0001', {platform: 'Instagram', url: 'https://www.instagram.com/reel/talk0001/', channel_id: 'ig:talker', channel: 'talker', account: {checked_at: new Date().toISOString(), subscribers: null, handle: 'talker', recent: [], baseline: 20000, prior_n: 8, prior_cleared: 0, bar: 20000, multiple: 10, consistently_viral: false, spike: true, reason: null}});
 const skit = video('skit0001', {title: 'The goats finally took our lawn #viral #funny #aitools'});
 const r = await page({keys: {youtube: true, jev: true, claude: false}, videos: [talk, skit], labels: [jevRow(talk), jevRow(skit, {skit: 'yes'})]});
 const words = text(r.tree);
 const list = text(section(r, 'cp-padded nf-breakouts'));
 assert.match(list, /@\s*talker/); assert.match(list, /formula not labelled yet/); assert.match(list, /made as talking to camera \(90% sure\)/, 'the production format, with its probability');
 assert.match(list, /10× their usual/); assert.match(list, /their usual 20,000 from 8 reels/); assert.match(list, /BREAKOUT/);
 assert.doesNotMatch(words, /Your version:|How you'd use it/, 'no per-reel template without the Claude key');
 assert.match(words, /Ideas for your own version appear once the Claude key is added/);
 assert.doesNotMatch(list, /The goats finally took our lawn/, 'the skit is not listed');
 assert.match(words, /Left out of the radar:\s+1 skit\s+Open a group/);
 assert.doesNotMatch(words, /Jev is \d+% sure/, 'the group stays closed until asked');
 // Hook order: openReason is state 8, the group the owner opened.
 const openPage = await page({keys: {youtube: true, jev: true, claude: false}, videos: [talk, skit], labels: [jevRow(talk), jevRow(skit, {skit: 'yes'})], state: {8: 'skit'}});
 const open = openPage.tree;
 assert.ok(elements(open).some(e => /^1 skit video the radar left out$/.test(e.props.title ?? '')), 'the group is titled by its count');
 assert.match(text(open), /Jev is 90% sure it is an acted scene or comedy skit/);
 assert.match(words, /Close to my niche/);
 assert.doesNotMatch(words, ENV_NAME);
});


test('the sample preview renders a plain notice and no controls', () => {
 const r = renderOnce(NewFormats, {fixture: true});
 assert.match(text(r.tree), /sample preview has nothing to show here/);
 assert.equal(elements(r.tree).filter(e => e.type === 'button').length, 0);
});
