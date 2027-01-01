// The Decode shortlist in "Any topic" as it renders (no DOM, nothing fetched, nothing bought): the topic filter pills, each card's topic
// and remake fit, and the honest line when wide collection is off. Shares its harness with decode-shortlist-render.test.mjs.
import assert from 'node:assert/strict';
import test, {after} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {renderOnce, elements} from './fixtures/hook-render.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({configFile: false, cacheDir: 'node_modules/.vite-test', appType: 'custom', root, logLevel: 'silent', resolve: {alias: {'@': root}}, server: {middlewareMode: true, hmr: false, ws: false}});
after(() => vite.close());
const {DecodeShortlist} = await vite.ssrLoadModule('/components/content-workspace/decode-shortlist.tsx');

const NOW = '2026-11-24T12:00:00.000Z';
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? text(node.props.children) : '';
const expand = node => Array.isArray(node) ? node.map(expand)
 : node && typeof node === 'object' && node.props ? (typeof node.type === 'function' && node.type.name === 'Line' ? expand(renderOnce(node.type, node.props).tree) : {...node, props: {...node.props, children: expand(node.props.children)}})
 : node;
const deep = (over = {}) => ({ai_tech: 0.05, english: 0.9, talking_head: 0.8, skit: 0.1, owner_relevance: 0.3, hook_type: 'story', hook_confidence: 0.8, dropoff_risk: null, dropoff_confidence: null, screen: {verdict: 'kept', reasons: []}, ...over});
const post = (id, over = {}) => ({id, creator: 'maker-' + id, platform: 'Instagram', own: false, publishedAt: '2026-11-22T12:00:00.000Z', hook: 'Caption of ' + id, format: 'missing', views: 100000, likes: 3000, comments: 10, saves: null,
 sponsored: false, missingReason: null, url: 'https://www.instagram.com/reel/' + id + '/', thumbnail: null, baseline: null, multiple: null, ageHours: 0, bucket: 'no-baseline', caption: 'Caption of ' + id, transcript: [], transcriptSource: null, beats: [], why: null,
 themes: [], cta: null, duration: null, reviewed: null, gain: null, outside: {source: 'instagram', foundBy: 'Instagram search: storytime'}, deep: deep(), wide: null, ...over});
const wide = (over = {}) => ({on: true, paid: {instagram: true, tiktok: false}, instagram: {niche: 8, wide: 12, perSweep: 8, share: 0.5, last: {at: NOW, terms: [{term: 'storytime', group: 'wide'}, {term: 'ai tools', group: 'niche'}]}}, tiktok: {niche: 3, wide: 6, perSweep: 3, share: 0.5, last: null}, ...over});
const tidy = t => t.replace(/\s+/g, ' ').replace(/ ([,.?:)])/g, '$1').trim();
const card = (props = {}, state = {}) => {
 const r = renderOnce(DecodeShortlist, {posts: [], now: NOW, live: true, finder: null, removed: [], deepPending: null, jevConfigured: true, topic: 'any', wide: wide(), onPick() {}, onOpen() {}, onChanged() {}, ...props}, {state});
 const tree = expand(r.tree);
 const pills = elements(tree).filter(e => e.type === 'span' && /dc-pill/.test(e.props.className ?? '')).map(e => tidy(text(e)));
 const rows = elements(tree).filter(e => e.type === 'article' && e.props.onClick).map(e => tidy(text(e)));
 const topics = elements(tree).filter(e => e.type === 'div' && e.props['aria-label'] === 'Topic').flatMap(e => elements(e.props.children)).filter(e => e.type === 'button').map(e => tidy(text(e)));
 return {tree, words: tidy(text(tree)), pills, rows, topics};
};
const ENV_NAMES = /WIDE_DISCOVERY_ENABLED|DECODE_FINDER_ENABLED|DECODE_TIKTOK_ENABLED|APIFY_TOKEN|TYPESAFE_API_KEY|APP_ENV/;
const posts = () => [
 post('money', {views: 300000, wide: {topic: 'money_business', remake_fit: 0.82}}),
 post('money2', {views: 200000, wide: {topic: 'money_business', remake_fit: 0.31}}),
 post('fit', {views: 150000, wide: {topic: 'health_fitness', remake_fit: 0.6}}),
 post('old', {views: 120000, wide: null}),
];

test('Any topic shows one compact row of topic pills with counts, and an unlabelled pill for videos without the new labels', () => {
 const c = card({posts: posts()});
 assert.deepEqual(c.topics, ['All 4', 'Money and business 2', 'Health and fitness 1', 'Unlabelled 1']);
 assert.equal(card({posts: posts(), topic: 'niche'}).topics.length, 0, 'My niche has no topic row');
 assert.equal(card({posts: [post('a')]}).topics.join('|'), 'All 1|Unlabelled 1', 'a video with no topic label is counted as unlabelled, never as a guessed topic');
});

test('Each card says its topic and remake fit, and a card without the labels says so instead of showing a number', () => {
 const c = card({posts: posts()});
 const money = c.rows.find(r => /Caption of money\b/.test(r)), old = c.rows.find(r => /Caption of old/.test(r));
 assert.match(money, /Money and business/); assert.match(money, /remake fit 82%/);
 assert.match(old, /no topic label yet/); assert.match(old, /remake fit unknown/); assert.doesNotMatch(old, /remake fit \d/);
 assert.doesNotMatch(card({posts: posts(), topic: 'niche'}).words, /remake fit/, 'My niche cards are as they were');
});

test('Pressing a topic pill leaves only that topic, and remake fit moves a video up the list', () => {
 const picked = card({posts: posts()}, {3: 'money_business'});
 assert.equal(picked.rows.length, 2); assert.ok(picked.rows.every(r => /Money and business/.test(r)));
 assert.equal(card({posts: posts()}, {3: 'none'}).rows.length, 1);
 // Same views and likes: the better remake fit comes first.
 const tied = card({posts: [post('a-low', {wide: {topic: 'lifestyle', remake_fit: 0.1}}), post('b-high', {wide: {topic: 'lifestyle', remake_fit: 0.9}})]});
 assert.match(tied.rows[0], /Caption of b-high/); assert.match(tied.rows[1], /Caption of a-low/);
 // In My niche the same two videos tie and fall back to their ids, so the order is the one it always was.
 const niche = card({posts: [post('a-low', {wide: {topic: 'lifestyle', remake_fit: 0.1}}), post('b-high', {wide: {topic: 'lifestyle', remake_fit: 0.9}})], topic: 'niche'});
 assert.match(niche.rows[0], /Caption of a-low/);
});

test('When wide collection is off Any topic says so in one short pill with no setting name; on, it does not', () => {
 const off = card({posts: posts(), wide: wide({on: false})});
 assert.ok(off.pills.includes('Wide collection is off'));
 assert.doesNotMatch(off.words, ENV_NAMES);
 assert.match(off.words, /Wide collection is off, so every search still uses only the niche terms/);
 assert.ok(!card({posts: posts()}).pills.some(p => /Wide collection/.test(p)), 'on with a paid search switched on: no warning pill');
 assert.ok(card({posts: posts(), wide: wide({paid: {instagram: false, tiktok: false}})}).pills.includes('Wide collection: free searches only'));
 assert.ok(!card({posts: posts(), wide: wide({on: false}), topic: 'niche'}).pills.some(p => /Wide collection/.test(p)), 'My niche never shows it');
 assert.ok(!card({posts: posts(), wide: null}).pills.some(p => /Wide collection/.test(p)), 'an older server that does not say shows nothing');
 // The detail is behind the "i", and it names the terms the last sweep used.
 assert.ok(elements(card({posts: posts()}).tree).some(e => e.type?.name === 'Info'));
 const finder = {enabled: true, switchedOn: true, ready: true, keywords: ['ai tools'], reelsPerKeyword: 30, everyDays: 3, estimate: {keywords: 8, reels: 240, runs: 3, total_usd: 0.552, sweeps_per_month: 11, month_usd: 6, monthly_cap_usd: 6}, month: {reserved_usd: 0, usage_usd: null}, last: null};
 assert.match(card({posts: posts(), finder}).words, /taken in turn from 8 niche and 12 wide terms, about 50% wide \(the last sweep used storytime, ai tools\)/);
});
