import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {winsBy, labelCoverage, MIN_POSTS} from '../lib/content-workspace/wins.ts';
import {LABEL_VERSION, inputHash} from '../lib/jev.ts';

// The provider and the page import through the '@' alias, so they load through Vite like the other workspace tests.
const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({configFile: false, cacheDir: 'node_modules/.vite-test', appType: 'custom', root, resolve: {alias: {'@': root}}, server: {middlewareMode: true, hmr: false, ws: false}});
after(() => vite.close());
const {adaptPost} = await vite.ssrLoadModule('/lib/content-workspace/provider.ts');
const {Wins} = await vite.ssrLoadModule('/components/content-workspace/wins.tsx');

let n = 0;
const post = (over = {}) => ({id: 'p' + n++, own: false, sponsored: false, format: 'list', topic: 'Security', multiple: 1, views: 1000, hook: 'h', creator: 'c', platform: 'Instagram', labelled: true, nicheFit: 0.9, ...over});

test('Groups rank by median lift, and small groups are listed after the ranked ones', () => {
 const posts = [
  ...Array.from({length: 5}, () => post({format: 'list', multiple: 2})),
  ...Array.from({length: 5}, () => post({format: 'screen', multiple: 0.5})),
  post({format: 'ranking', multiple: 9})
 ];
 const rows = winsBy(posts, 'format');
 assert.deepEqual(rows.map(r => r.key), ['list', 'screen', 'ranking']);
 assert.equal(rows[0].theirLift, 2);
 assert.equal(rows[2].call, false);
 assert.ok(MIN_POSTS > 1);
});

test('Own posts are counted beside the ranking, never inside it, and ads are left out', () => {
 const posts = [...Array.from({length: 5}, () => post({multiple: 3})), post({own: true, multiple: 0.4}), post({sponsored: true, multiple: 50})];
 const [row] = winsBy(posts, 'format');
 assert.equal(row.theirs, 5);
 assert.equal(row.theirLift, 3);
 assert.equal(row.yours, 1);
 assert.equal(row.yourLift, 0.4);
});

test('A post with no topic is grouped honestly, and a missing format is not a group', () => {
 const rows = winsBy([post({topic: null}), post({format: 'missing'})], 'topic');
 assert.ok(rows.some(r => r.key === 'No topic'));
 assert.ok(!winsBy([post({format: 'missing'})], 'format').length);
});

test('Coverage counts competitor posts read by Jev and inside the niche', () => {
 const c = labelCoverage([post(), post({labelled: false, nicheFit: null}), post({nicheFit: 0.2}), post({own: true})]);
 assert.deepEqual(c, {posts: 3, labelled: 2, inNiche: 1});
});

test('The provider carries the stored theme and Jev niche fit to the workspace', () => {
 const base = {id: 'instagram:1', creator: 'c', platform: 'Instagram', own: false, published_at: '2026-09-30T12:00:00Z', views: 1, likes: 0, comments: 0, saves: null, sponsored: false, missing_reason: null, url: null, raw: {}, transcript: null, transcript_segments: [], transcript_source: null, beats: [], why: null, theme_tags: [], cta_keyword: null, cta_type: null, duration: null, human_reviewed: false, format_class: 'list', hook: 'h', hook_source: 'caption'};
 const jev = {v: LABEL_VERSION, hash: inputHash(base), niche_fit: 0.8, creative: 'save_these', creative_confidence: 0.4};
 const adapted = adaptPost({...base, theme: 'Security', jev});
 assert.equal(adapted.topic, 'Security');
 assert.equal(adapted.nicheFit, 0.8);
 assert.equal(adapted.labelled, true);
 assert.equal(adapted.creativeConfidence, 0.4, 'confidence travels with the format so the decode page can set it aside');
 assert.equal(adaptPost({...base, theme: null}).labelled, false);
 // A label about older text, or from an older version, is not a current label anywhere on the page.
 for (const stale of [{...base, raw: {caption: 'edited'}, jev}, {...base, jev: {...jev, v: LABEL_VERSION - 1}}]) {
  const a = adaptPost(stale);
  assert.deepEqual([a.labelled, a.creative, a.nicheFit], [false, null, null]);
 }
});

test('The page names the ranked groups, their lift, and says when a group is too small to call', () => {
 const posts = [...Array.from({length: 5}, () => post({format: 'list', multiple: 2, topic: 'Security'})), post({format: 'ranking', multiple: 4, topic: 'Learning AI'})];
 const html = renderToStaticMarkup(React.createElement(Wins, {posts, onOpen: () => {}, data: {}, days: 30, platform: 'All platforms', onPlatform() {}, onSave() {}, onQueueStatus() {}, onSync() {}, busy: false}));
 assert.match(html, /Which formats win/);
 assert.match(html, /Which topics win/);
 assert.match(html, /2\.0×/);
 assert.match(html, /5 competitor posts/);
 assert.match(html, /too few to call/);
 assert.match(html, /6<\/strong> competitor posts in this window/);
 // One plain sentence says how this page differs from Decode, and links to it.
 assert.match(html, /What wins ranks broad formats and topics by how far each post beat its own creator’s usual; <a[^>]*href="\/decode"[^>]*>Decode<\/a> ranks specific creative formulas/);
});
test('"Other" never wins: it is listed last, and the notice says when Jev has read nothing in the window', () => {
 const render = (posts) => renderToStaticMarkup(React.createElement(Wins, {posts, onOpen: () => {}, data: {}, days: 7, platform: 'All platforms', onPlatform() {}, onSave() {}, onQueueStatus() {}, onSync() {}, busy: false}));
 const unread = [...Array.from({length: 8}, () => post({format: 'other', multiple: 1.8, labelled: false})), ...Array.from({length: 5}, () => post({format: 'list', multiple: 1.1, labelled: false})), post({format: 'ranking', own: true, labelled: false})];
 const html = render(unread);
 const formats = html.slice(html.indexOf('Which formats win'), html.indexOf('Which topics win'));
 assert.ok(formats.indexOf('>List<') < formats.indexOf('>Other<'), 'a real format is listed before the catch-all even with a lower lift');
 assert.doesNotMatch(formats, />Ranking</, 'a group with only the owner\'s posts is not a competitor row');
 assert.match(html, /has not read any competitor post in this window yet, so every format and topic below is the old keyword rule/);
 assert.match(render(unread.map(p => ({...p, labelled: true}))), /reading each caption and transcript \(13 of 13 posts here\)/);
});

test('Decode states the same difference in one sentence and links back to What wins', async () => {
 const src = await import('node:fs/promises').then(fs => fs.readFile(new URL('../components/content-workspace/decode.tsx', import.meta.url), 'utf8'));
 assert.match(src, /Decode ranks specific creative formulas[^<]*<Link className="cw-link" href=\{data\.mode==='fixture'\?'\/wins\?fixture=handoff':'\/wins'\}>What wins<\/Link> ranks broad formats/);
 assert.doesNotMatch(src, /so the two pages can name different winners/, 'the long paragraph is gone');
});
