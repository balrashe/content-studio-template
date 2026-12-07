// Who set a post's format is shown as a small tag: Jev only for a current, confident answer; the owner for a review;
// the keyword rule otherwise. Nothing is tagged for a carousel or a missing format. No Jev call is made.
import assert from 'node:assert/strict';
import test, {after} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {renderOnce, elements} from './fixtures/hook-render.mjs';
import {world} from './fixtures/post-world.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({configFile: false, cacheDir: 'node_modules/.vite-test', appType: 'custom', root, logLevel: 'silent', resolve: {alias: {'@': root}}, server: {middlewareMode: true, hmr: false, ws: false}});
after(() => vite.close());
const J = await vite.ssrLoadModule('/lib/jev.ts');
const R = await vite.ssrLoadModule('/lib/posts-read.ts');
const {adaptListPost} = await vite.ssrLoadModule('/lib/content-workspace/provider.ts');
const {PostIdentity} = await vite.ssrLoadModule('/components/content-workspace/ui.tsx');

const base = world().find(p => !p.own && p.raw);
const labelled = (over = {}, label = {}) => {
 const p = {...base, format_class: 'list', human_reviewed: false, ...over};
 return {...p, jev: {v: J.LABEL_VERSION, hash: J.inputHash(p), model: 'jev-test', labeled_at: '2026-11-15T00:00:00Z', theme_id: null, theme_confidence: 0.2, visual: 'other', visual_confidence: 0.2, structure: 'list', structure_confidence: 0.9, creative: 'listicle', creative_confidence: 0.8, comment_gate: 0.1, niche_fit: 0.8, input_tokens: 10, ...label}};
};
const text = n => Array.isArray(n) ? n.map(text).join(' ') : typeof n === 'string' || typeof n === 'number' ? String(n) : n?.props ? text(n.props.children) : '';

test('formatByOf says Jev only when a current confident label is the stored format', () => {
 assert.equal(J.formatByOf(labelled()), 'jev');
 assert.equal(J.formatByOf({...base, format_class: 'list', human_reviewed: false, jev: null}), 'rules', 'never labelled');
 assert.equal(J.formatByOf(labelled({}, {structure_confidence: 0.3})), 'rules', 'an unconfident answer leaves the rule\'s value in place');
 assert.equal(J.formatByOf(labelled({format_class: 'screen'})), 'rules', 'Jev would have said list, the stored format is the rule\'s');
 const stale = labelled(); stale.jev = {...stale.jev, hash: 'old-text'};
 assert.equal(J.formatByOf(stale), 'rules', 'a label about older text says nothing');
 assert.equal(J.formatByOf(labelled({human_reviewed: true})), 'review');
 assert.equal(J.formatByOf(labelled({format_class: 'carousel'})), null);
 assert.equal(J.formatByOf(labelled({format_class: 'missing'})), null);
});

test('The list row carries the source only when it is not the keyword rule, and the page post turns it into a tag source', () => {
 const jev = R.listPost(labelled()), rule = R.listPost({...base, format_class: 'list', human_reviewed: false, jev: null}), own = R.listPost(labelled({human_reviewed: true}));
 assert.equal(jev.format_by, 'jev'); assert.equal(own.format_by, 'review');
 assert.ok(!('format_by' in rule), 'the common case adds nothing to the wire');
 assert.deepEqual([adaptListPost(jev).formatSource, adaptListPost(rule).formatSource, adaptListPost(own).formatSource], ['jev', 'rules', 'review']);
 assert.equal(adaptListPost(R.listPost(labelled({format_class: 'carousel'}))).formatSource, null);
 const packed = R.packList([jev, rule]);
 assert.deepEqual(R.unpackList(packed.posts, packed.reasons).map(p => p.format_by), ['jev', undefined]);
});

test('A post row shows a small tag for who chose the format, and no tag when there is none', () => {
 const row = src => text(renderOnce(PostIdentity, {post: {...adaptListPost(R.listPost(labelled())), format: 'list', formatSource: src}}).tree);
 assert.match(row('jev'), /list\s+Jev/);
 assert.match(row('rules'), /keyword rule/);
 assert.match(row('review'), /you set it/);
 assert.doesNotMatch(row(null), /Jev|keyword rule|you set it/);
 const tag = elements(renderOnce(PostIdentity, {post: {...adaptListPost(R.listPost(labelled())), format: 'list', formatSource: 'rules'}}).tree).find(e => e.props?.className === 'cw-format-source');
 assert.match(tag.props.title, /not by Jev/, 'the tag explains itself on hover');
});
