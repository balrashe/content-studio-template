// The cover chip and the cover filter on the Decode page, by running the shipped components once on a handful of videos
// (tests/fixtures/hook-render.mjs, no DOM). Nothing is fetched and nothing is bought: no handler that spends is called.
import assert from 'node:assert/strict';
import test, {after} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {renderOnce, elements} from './fixtures/hook-render.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({configFile: false, cacheDir: 'node_modules/.vite-test', appType: 'custom', root, logLevel: 'silent', resolve: {alias: {'@': root}}, server: {middlewareMode: true, hmr: false, ws: false}});
after(() => vite.close());
const {DecodeShortlist} = await vite.ssrLoadModule('/components/content-workspace/decode-shortlist.tsx');
const {DecodeInspector, InspectorBody} = await vite.ssrLoadModule('/components/content-workspace/decode-inspector.tsx');
const {NicheMark} = await vite.ssrLoadModule('/components/content-workspace/niche-feedback.tsx');

const NOW = '2026-11-15T12:00:00.000Z';
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? text(node.props.children) : '';
const expand = node => Array.isArray(node) ? node.map(expand)
 : node && typeof node === 'object' && node.props ? (typeof node.type === 'function' && node.type.name === 'Line' ? expand(renderOnce(node.type, node.props).tree) : {...node, props: {...node.props, children: expand(node.props.children)}})
 : node;
const deep = verdict => ({ai_tech: 0.9, english: 0.9, talking_head: 0.8, skit: 0.1, owner_relevance: 0.96, hook_type: 'enemy_kill', hook_confidence: 0.8, dropoff_risk: null, dropoff_confidence: null, screen: {verdict, reasons: []}});
/** An outside video as the page adapts it: its card id is `outside:` plus the video id the cover labels are keyed by. */
const post = (vid, over = {}) => ({id: 'outside:' + vid, creator: 'maker-' + vid, platform: 'Instagram', own: false, publishedAt: '2026-11-14T12:00:00.000Z', hook: 'Caption of ' + vid, format: 'missing', views: 100000, likes: 3000, comments: 10, saves: null,
 sponsored: false, missingReason: null, url: 'https://www.instagram.com/reel/' + vid + '/', thumbnail: null, baseline: null, multiple: null, ageHours: 0, bucket: 'no-baseline', caption: 'Caption of ' + vid, transcript: [], transcriptSource: null, beats: [], why: null,
 themes: [], cta: null, duration: null, reviewed: null, gain: null, outside: {source: 'instagram', foundBy: 'Instagram search: ai tools'}, deep: deep('kept'), creative: null, creativeConfidence: null, firstSeenAt: null, ...over});
const view = (format, p = 0.9) => ({format, format_p: p, has_face: 0.9, has_hook_text: 0.1, clarity: 2, face_box: null});
const tidy = t => t.replace(/\s+/g, ' ').replace(/ ([,.?:)])/g, '$1').trim();
const card = (props = {}, state = {}) => {
 const r = renderOnce(DecodeShortlist, {posts: [], now: NOW, live: true, finder: null, removed: [], deepPending: null, jevConfigured: true, onPick() {}, onOpen() {}, onChanged() {}, ...props}, {state});
 const tree = expand(r.tree);
 const rows = elements(tree).filter(e => e.type === 'article' && e.props.onClick);
 return {tree, sets: r.sets, rows, rowText: rows.map(e => tidy(text(e))), chips: elements(tree).filter(e => String(e.props.className ?? '').split(' ').includes('dc-cover')).map(e => text(e)),
  filter: elements(tree).find(e => e.type === 'div' && e.props['aria-label'] === 'Cover')};
};
const labels = f => elements(f).filter(e => e.type === 'button').map(e => tidy(text(e)));

const posts = [post('talk'), post('screen'), post('face'), post('plain')];
const covers = {talk: view('talking_head'), screen: view('screen_recording'), face: view('faceless_broll')};

test('Each shortlist card with a cover label carries one small format chip; a card with no label has none', () => {
 const c = card({posts, covers});
 assert.equal(c.rows.length, 4);
 assert.deepEqual(c.chips.sort(), ['Faceless', 'Screen', 'Talking head'], 'three labelled cards, three chips, and not a fourth');
 const byRow = Object.fromEntries(c.rows.map((r, i) => [c.rowText[i].match(/Caption of (\w+)/)[1], elements(r).filter(e => String(e.props.className ?? '').split(' ').includes('dc-cover')).map(e => text(e))]));
 assert.deepEqual(byRow, {talk: ['Talking head'], screen: ['Screen'], face: ['Faceless'], plain: []});
 assert.equal(card({posts}).chips.length, 0, 'with no cover labels at all there is no chip');
 assert.equal(card({posts, covers: {}}).chips.length, 0);
 assert.equal(card({posts, covers: {talk: view(null, 0.3)}}).chips.length, 0, 'a pick Jev was not sure of is not shown as a format');
 assert.equal(card({posts: [post('talk', {outside: null})], covers}).chips.length, 0, 'a watchlist video is not an outside video and has no cover label');
});

test('The cover filter is All, Talking head, Screen and Faceless in the segmented-control style, defaults to All, and shows only once a shown video has a label', () => {
 const c = card({posts, covers});
 assert.ok(c.filter, 'the filter is there');
 assert.equal(c.filter.props.className, 'cw-segments');
 assert.deepEqual(labels(c.filter), ['All', 'Talking head', 'Screen', 'Faceless']);
 assert.deepEqual(elements(c.filter).filter(e => e.type === 'button').map(e => e.props['aria-pressed']), [true, false, false, false], 'All is pressed by default');
 assert.equal(c.rows.length, 4, 'the default hides nothing: the unlabelled video is listed too');
 assert.equal(card({posts}).filter, undefined, 'no labels, nothing to filter by, no control');
});

test('Pressing a filter keeps only the videos whose cover matches it; unlabelled videos only show under All', () => {
 const press = (name) => {
  const c = card({posts, covers});
  const button = elements(c.filter).find(e => e.type === 'button' && tidy(text(e)) === name);
  button.props.onClick();
  return c.sets.find(s => typeof s.value === 'string' && s.value !== 'niche' && !/^\d/.test(s.value) && ['all', 'talking_head', 'screen', 'faceless'].includes(s.value));
 };
 const picks = {};
 for (const [name, key] of [['Talking head', 'talking_head'], ['Screen', 'screen'], ['Faceless', 'faceless']]) {
  const set = press(name); assert.ok(set, name + ' sets the filter'); assert.equal(set.value, key);
  picks[key] = set.hook;
 }
 assert.equal(new Set(Object.values(picks)).size, 1, 'one piece of state');
 const hook = Object.values(picks)[0];
 const only = key => card({posts, covers}, {[hook]: key}).rowText.map(t => t.match(/Caption of (\w+)/)[1]);
 assert.deepEqual(only('talking_head'), ['talk']);
 assert.deepEqual(only('screen'), ['screen']);
 assert.deepEqual(only('faceless'), ['face']);
 assert.deepEqual(only('all').sort(), ['face', 'plain', 'screen', 'talk']);
 // A filter that matches nothing keeps its control, so it can be undone.
 const none = card({posts: [post('plain')], covers: {}}, {[hook]: 'screen'});
 assert.ok(none.filter, 'the control stays while a filter is on');
 assert.equal(none.rows.length, 0);
});

test('The Inspector shows the same chip for the video it holds, and none for a video without a label', () => {
 const inspect = (p, c) => {
  const props = {post: p, now: NOW, fixture: false, live: true, topic: 'niche', open: true, covers: c, onClose() {}, onOpen() {}, acts: {busy: null, setBusy() {}, error: null, setError() {}, transcribe() {}, creatorAction() {}, canBuy: true}};
  const r = renderOnce(DecodeInspector, props);
  const body = node => Array.isArray(node) ? node.map(body) : node && typeof node === 'object' && node.props ? (node.type === InspectorBody || node.type === NicheMark ? body(renderOnce(node.type, node.props).tree) : {...node, props: {...node.props, children: body(node.props.children)}}) : node;
  const tree = body(r.tree);
  return elements(tree).filter(e => String(e.props.className ?? '').split(' ').includes('dc-cover-pill')).map(e => text(e));
 };
 assert.deepEqual(inspect(post('talk'), covers), ['Talking head']);
 assert.deepEqual(inspect(post('screen'), covers), ['Screen']);
 assert.deepEqual(inspect(post('plain'), covers), []);
 assert.deepEqual(inspect(post('talk'), undefined), []);
});

test('The chip and the filter add no explanatory words to the card: only the four filter labels and the three chips', () => {
 const bag = c => tidy(text(c.tree)).split(' ');
 const left = bag(card({posts, covers}));
 for (const w of bag(card({posts}))) {const at = left.indexOf(w); assert.ok(at >= 0, 'a word was lost: ' + w); left.splice(at, 1);}
 assert.deepEqual(left.sort(), ['All', 'Faceless', 'Faceless', 'Screen', 'Screen', 'Talking', 'Talking', 'head', 'head'], 'what was added, word by word');
});
