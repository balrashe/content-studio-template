// The shared video picture (components/content-workspace/thumbnail.tsx), by running the shipped component once with no DOM
// (tests/fixtures/hook-render.mjs): what it renders, and what its onError does. No network: nothing is loaded.
import assert from 'node:assert/strict';
import test, {after} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {renderOnce, elements} from './fixtures/hook-render.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({configFile: false, cacheDir: 'node_modules/.vite-test', appType: 'custom', root, logLevel: 'silent', resolve: {alias: {'@': root}}, server: {middlewareMode: true, hmr: false, ws: false}});
after(() => vite.close());
const {Thumbnail, pastelOf} = await vite.ssrLoadModule('/components/content-workspace/thumbnail.tsx');
const {Thumb, RowThumb} = await vite.ssrLoadModule('/components/content-workspace/ui.tsx');

const STORED = 'https://scontent.cdninstagram.com/v/x.jpg?oe=6AFB883A';
const render = (props, state) => renderOnce(Thumbnail, {id: 'instagram:3979', alt: 'How I cut my edit time in half', ...props}, {state});
const imgs = r => elements(r.tree).filter(e => e.type === 'img');
const root0 = r => r.tree;

test('with a stored picture it renders one lazy 9:16 image from the same-origin route, never the stored link, with alt text and a reserved shape', () => {
 const r = render({src: STORED, platform: 'Instagram'});
 const [img] = imgs(r);
 assert.equal(imgs(r).length, 1);
 assert.equal(img.props.src, '/api/thumb?id=instagram%3A3979');
 assert.equal(img.props.alt, 'How I cut my edit time in half');
 assert.equal(img.props.loading, 'lazy'); assert.equal(img.props.decoding, 'async'); assert.equal(img.props.referrerPolicy, 'no-referrer');
 assert.equal(img.props.width / img.props.height, 270 / 480, 'the 9:16 frame is declared on the element');
 assert.match(root0(r).props.className, /cw-vthumb cw-ph-[1-6]/, 'the pastel box is the element, so it shows while the picture loads');
 assert.doesNotMatch(JSON.stringify(r.tree), /cdninstagram/);
});

test('no stored picture: the pastel box only, no image element and no request', () => {
 for (const src of [null, undefined, '']) {
  const r = render({src, platform: 'Instagram'});
  assert.equal(imgs(r).length, 0);
  assert.match(root0(r).props.className, new RegExp('cw-ph-' + pastelOf('instagram:3979')));
 }
});

test('when the picture fails the image is removed and the pastel stays: a broken-image icon is never drawn', () => {
 const first = render({src: STORED, platform: 'Instagram'});
 const [img] = imgs(first);
 first.sets.length = 0;
 img.props.onError();
 assert.deepEqual(first.sets, [{hook: 0, value: ['/api/thumb?id=instagram%3A3979']}], 'onError records the address that failed');
 const after = render({src: STORED, platform: 'Instagram'}, {0: ['/api/thumb?id=instagram%3A3979']});
 assert.equal(imgs(after).length, 0, 'no <img> is left to show a broken icon');
 assert.match(root0(after).props.className, /cw-vthumb cw-ph-[1-6]/);
});

test('YouTube needs no stored link: the vertical frame first, then the 720p one, then the standard one that every video has, then the pastel', () => {
 const props = {id: 'youtube:aaaaBBBB111', platform: 'YouTube', src: null};
 const ids = ['oar2', 'maxresdefault', 'hqdefault'].map(n => `https://i.ytimg.com/vi/aaaaBBBB111/${n}.jpg`);
 const failed = [];
 for (const want of ids) {
  const r = render(props, {0: [...failed]});
  assert.equal(imgs(r)[0].props.src, want);
  failed.push(want);
 }
 assert.equal(imgs(render(props, {0: failed})).length, 0, 'after the last address the <img> is gone and the pastel stays');
});

test('a row reused for another video starts clean: the failure is remembered per address, not per slot', () => {
 const failedOne = ['/api/thumb?id=instagram%3A3979'];
 const other = render({id: 'instagram:4000', src: STORED, platform: 'Instagram'}, {0: failedOne});
 assert.equal(imgs(other)[0].props.src, '/api/thumb?id=instagram%3A4000');
});

test('the card is a button when it opens something, a plain box when it does not, and a row is a span at 40 x 56', () => {
 const card = render({src: STORED, onClick() {}, label: 'Open it'});
 assert.equal(root0(card).type, 'button'); assert.equal(root0(card).props['aria-label'], 'Open it');
 assert.equal(render({src: STORED}).tree.type, 'div');
 const row = renderOnce(Thumbnail, {id: 'instagram:3979', src: STORED, variant: 'row', alt: 'x'});
 assert.equal(row.tree.type, 'span'); assert.match(row.tree.props.className, /cw-rowthumb/);
 assert.ok(imgs(row)[0].props.height > imgs(row)[0].props.width, 'taller than wide');
});

test('Thumb and RowThumb are the same component, so every card and row falls back the same way', () => {
 const card = renderOnce(Thumb, {id: 'instagram:3979', src: STORED, alt: 'x'});
 const row = renderOnce(RowThumb, {id: 'instagram:3979', src: STORED, alt: 'x'});
 assert.equal(card.tree.type, Thumbnail); assert.equal(card.tree.props.variant, 'card');
 assert.equal(row.tree.type, Thumbnail); assert.equal(row.tree.props.variant, 'row');
});

test('long titles are cut for the alt text and the same video keeps the same pastel', () => {
 const r = render({src: STORED, alt: 'a'.repeat(400)});
 assert.equal(imgs(r)[0].props.alt.length, 120);
 assert.equal(pastelOf('instagram:3979'), pastelOf('instagram:3979'));
 for (const id of ['a', 'instagram:3979', 'youtube:aaaaBBBB111', '']) assert.ok([1, 2, 3, 4, 5, 6].includes(pastelOf(id)), id);
});
