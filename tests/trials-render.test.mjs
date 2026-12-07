// The trial reels page is only worth building if its argument survives into the DOM. These tests
// render the real components and assert on the markup a reader would see: that the page says what
// a trial reel is before it shows a number, that it says the rows are kept out of every other
// calculation, that an unentered metric reads as the word `unknown` rather than as a blank a VA
// will fill with a zero, and that the comparison never implies a trial view and a normal post view
// are the same measurement.
//
// The last four check that the stylesheet defines every class the markup uses, keeps nothing below
// 12px, lines its numbers up, and never reaches outside this page into the four shared theme
// sheets another lane owns.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test, {after} from 'node:test';
import {fileURLToPath} from 'node:url';

import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({
 appType: 'custom', configFile: false, cacheDir: 'node_modules/.vite-test', root,
 resolve: {alias: {'@': root}}, server: {middlewareMode: true, hmr: false, ws: false},
});
after(async () => {await vite.close();});

const mod = await vite.ssrLoadModule('/components/trials-panel.tsx');
const {default: TrialsPanel, TrialsTable, TrialComparison} = mod;

const day = n => new Date(Date.UTC(2026, 7, 20 - n, 12, 0, 0)).toISOString();

const trial = (over = {}) => ({
 id: over.id ?? 'trial-1', platform: 'Instagram', reel_ref: null, reel_url: null,
 published_at: day(2), views: 5000, likes: null, comments: null, shares: null, saves: null,
 hook: 'The first line I said', theme: 'Claude workflows', format_class: 'talking head',
 note: null, missing_reason: null, linked_post_id: null, linked_at: null,
 created_at: day(2), updated_at: day(1), linked: null, ...over,
});

const post = (over = {}) => ({
 id: over.id ?? 'post-1', account_id: 'your_handle-Instagram', platform: 'Instagram',
 creator: 'your_handle', own: true, published_at: day(5), url: 'https://www.instagram.com/reel/AAA/',
 views: 2000, likes: 80, comments: 4, saves: 2, hook: 'A collected hook', hook_source: 'manual',
 transcript: null, transcript_source: null, transcript_segments: [], format_class: 'talking head',
 cta_type: 'none', cta_keyword: null, theme: 'Claude workflows', theme_tags: [],
 human_reviewed: false, duration: 30, on_screen: null, beats: [], beats_source: null, why: null,
 sponsored: false, sponsored_reason: null, missing_reason: null, example: false, baseline: null,
 baseline_n: 0, views_vs_floor: null, is_outlier: null, observed_at: day(0), raw: {}, ...over,
});

const page = (over = {}) => renderToStaticMarkup(React.createElement(TrialsPanel, {
 posts: over.posts ?? [post()], loading: over.loading ?? false,
}));
const table = (over = {}) => renderToStaticMarkup(React.createElement(TrialsTable, {
 trials: over.trials ?? [trial()], posts: over.posts ?? [post()],
 reading: over.reading ?? false, busy: false,
 onEdit: () => {}, onDelete: () => {}, onLink: () => {},
}));
const compare = (over = {}) => renderToStaticMarkup(React.createElement(TrialComparison, {
 trial: over.trial ?? trial(), posts: over.posts ?? [post()],
 basis: over.basis ?? 'theme', onBasis: () => {}, onLink: () => {},
}));

/* --- What the page has to say before it shows a number ------------------------- */

test('the page explains what a trial reel is before it shows any number', () => {
 const html = page();
 assert.match(html, /shown only to accounts that do not follow you/);
 assert.match(html, /stays off your profile grid/);
 assert.match(html, /cannot be collected automatically/);
});

test('the page states that these rows are absent from every other calculation', () => {
 const html = page();
 assert.match(html, /kept in their own table/);
 assert.match(html, /do not enter a median, a baseline, the leaderboard, the outlier test/);
 assert.match(html, /confident wrong number/);
});

test('no sentence anywhere implies a trial number and a post number are the same thing', () => {
 for (const html of [page(), compare(), compare({basis: 'format'}), table()]) {
  for (const forbidden of [
   /beat(s)? your (own )?post/i, /outperform/i, /better than your/i,
   /\bis an outlier\b/i, /vs\.? your floor/i,
  ]) {
   assert.doesNotMatch(html, forbidden, `a like-for-like claim reached the page: ${forbidden}`);
  }
 }
});

/* --- The form ------------------------------------------------------------------- */

test('only the publish date is marked required, and everything else is marked optional', () => {
 const html = page();
 assert.match(html, /Publish date <span class="trial-required">required<\/span>/);
 assert.equal([...html.matchAll(/class="trial-required"/g)].length, 1, 'exactly one field is required');
 assert.ok([...html.matchAll(/class="trial-optional"/g)].length >= 8, 'the rest say so');
 assert.match(html, /Only the publish date and one metric are required/);
 assert.match(html, /stays unknown and is never saved as zero/);
});

test('every metric box is empty by default and labelled unknown, never prefilled with a zero', () => {
 const html = page();
 for (const label of ['Views', 'Likes', 'Comments', 'Shares', 'Saves']) {
  assert.match(html, new RegExp(`>${label} <`), `${label} is on the form`);
 }
 for (const id of ['views', 'likes', 'comments', 'shares', 'saves']) {
  const field = new RegExp(`id="trial-${id}"[^>]*value=""`);
  assert.match(html, field, `the ${id} box starts empty rather than at 0`);
 }
 assert.equal([...html.matchAll(/placeholder="unknown"/g)].length, 5);
 assert.doesNotMatch(html, /id="trial-(views|likes|comments|shares|saves)"[^>]*value="0"/);
});

test('every input carries a label a screen reader can reach, and messages are announced', () => {
 const html = page();
 for (const id of ['trial-reel', 'trial-date', 'trial-views', 'trial-hook', 'trial-theme', 'trial-format', 'trial-note']) {
  assert.match(html, new RegExp(`for="${id}"`), `${id} has a label`);
  assert.match(html, new RegExp(`id="${id}"`), `${id} exists`);
 }
 assert.match(html, /role="status"/);
 assert.match(html, /aria-live="polite"/);
 assert.match(html, /aria-busy="(true|false)"/);
});

/* --- The table -------------------------------------------------------------------- */

test('an unentered metric prints the word unknown, never a blank and never a zero', () => {
 const html = table({trials: [trial({views: 5000, likes: null, comments: 0})]});
 assert.equal([...html.matchAll(/class="trial-unknown"[^>]*>unknown</g)].length, 3,
  'each of the three unentered metrics says so in words');
 assert.match(html, /has not been entered yet\. Unknown, not zero\./);
 // A recorded zero is a measurement and prints as one.
 assert.match(html, /class="trial-number">0</);
});

test('the reason a metric is missing travels with the row', () => {
 const html = table({trials: [trial({missing_reason: 'Not entered yet: likes. Unknown, not zero.'})]});
 assert.match(html, /trial-reason-row/);
 assert.match(html, /Not entered yet: likes\. Unknown, not zero\./);
});

test('the table ranks by views and puts an unmeasured trial last, not at zero', () => {
 const html = table({trials: [
  trial({id: 'none', views: null, hook: 'no numbers yet'}),
  trial({id: 'big', views: 9000, hook: 'the big one'}),
  trial({id: 'small', views: 100, hook: 'the small one'}),
 ]});
 const order = ['the big one', 'the small one', 'no numbers yet'].map(h => html.indexOf(h));
 assert.deepEqual([...order].sort((a, b) => a - b), order, 'rows are in view order with nulls last');
});

test('every cell carries its column name, so the table is readable stacked on a phone', () => {
 const html = table();
 const cells = [...html.matchAll(/<td([^>]*)>/g)].map(m => m[1]);
 const unlabelled = cells.filter(a => !/data-label="/.test(a) && !/colSpan|colspan/i.test(a));
 assert.deepEqual(unlabelled, [], 'a cell would have no heading once the table stacks');
 for (const label of ['Published', 'Views', 'Saves', 'Hook and theme', 'Last updated', 'Actions']) {
  assert.match(html, new RegExp(`data-label="${label}"`));
 }
});

test('an empty table says why nothing is there rather than looking broken', () => {
 assert.match(table({trials: []}), /No trial reels entered yet/);
 assert.match(table({trials: []}), /Instagram does not publish a trial anywhere a scraper can see it/);
 assert.match(table({reading: true}), /Reading the trials you have entered/);
});

/* --- The comparison ----------------------------------------------------------------- */

test('the comparison is labelled a cold-audience comparison on the face of it', () => {
 const html = compare();
 assert.match(html, /Cold-audience comparison/);
 assert.match(html, /came from non-followers/);
 assert.match(html, /posts your followers saw first/);
});

test('the caveat that the two are different measurements is on the page, not in a comment', () => {
 const html = compare();
 assert.match(html, /not the same measurement/);
 assert.match(html, /different results, not equal ones/);
 assert.match(html, /sense of scale and not as a score/);
});

test('the multiple is named as a warm-audience median rather than printed bare', () => {
 const html = compare({trial: trial({views: 5000}), posts: [post({views: 1000})]});
 assert.match(html, /5\.00x the median of your own warm-audience posts on this theme/);
 assert.doesNotMatch(html, />5\.00x</, 'the number never appears without the label attached');
});

test('the warm floor is behind a closed disclosure that explains why it is the wrong ruler', () => {
 const html = compare({trial: trial({views: 6000})});
 assert.match(html, /<details class="trial-floor">/);
 assert.doesNotMatch(html, /<details class="trial-floor"[^>]*\sopen/, 'it starts closed');
 assert.match(html, /why that is an imperfect ruler/);
 assert.match(html, /warm-audience number/);
 assert.match(html, /never reaches those followers/);
 assert.match(html, /not the outlier test used elsewhere/);
});

test('a trial with no theme is told why there is no comparison instead of being given one', () => {
 const html = compare({trial: trial({theme: null})});
 assert.match(html, /No theme was recorded for this trial/);
 assert.doesNotMatch(html, /x the median/);
});

test('both comparison bases are offered and the active one is announced, not only coloured', () => {
 const html = compare({basis: 'format'});
 assert.match(html, /Same theme/);
 assert.match(html, /Same format/);
 assert.match(html, /aria-pressed="true"/);
 assert.match(html, /role="group"/);
});

/* --- Linking to the published post ---------------------------------------------------- */

test('linking is offered as a deliberate choice and says why it is never automatic', () => {
 const html = compare();
 assert.match(html, /If you publish this trial to your grid/);
 assert.match(html, /Nothing is matched automatically/);
 assert.match(html, /a URL can be reused/);
 assert.match(html, /<select id="trial-link-trial-1"/);
 assert.match(html, /Not linked to a post/);
});

test('a linked trial shows the before and the after and says neither is counted twice', () => {
 const html = compare({trial: trial({
  views: 5000, linked_post_id: 'post-1',
  linked: {id: 'post-1', url: 'https://www.instagram.com/reel/BBB/', published_at: day(1), views: 12000, likes: 300, comments: 20, saves: 9, is_outlier: true},
 })});
 assert.match(html, /Linked to a collected post/);
 assert.match(html, /12k views to your warm audience/);
 assert.match(html, /5,000 to non-followers/);
 assert.match(html, /neither is counted twice/);
 assert.match(html, /Remove the link/);
});

test('with no collected posts of your own there is nothing to link to, and it says so', () => {
 const html = compare({posts: []});
 assert.match(html, /nothing to link to/);
 assert.match(html, /disabled=""/);
});

/* --- The stylesheet --------------------------------------------------------------------- */

const cssFile = new URL('../components/trials-panel.css', import.meta.url);

test('the stylesheet defines every class the markup uses', async () => {
 const css = await readFile(cssFile, 'utf8');
 const html = page() + table({trials: [
  trial({id: 'a', views: 5000, missing_reason: 'Not entered yet: likes.', reel_url: 'https://www.instagram.com/reel/AAA'}),
  trial({id: 'b', views: null, reel_ref: 'a note to self', linked_post_id: 'post-1'}),
 ]}) + compare() + compare({trial: trial({
  linked: {id: 'post-1', url: null, published_at: day(1), views: 12000, likes: 1, comments: 1, saves: 1, is_outlier: null},
 })});
 const used = new Set();
 for (const m of html.matchAll(/class="([^"]+)"/g)) {
  for (const c of m[1].split(/\s+/)) if (/^trial-/.test(c) || /^is-/.test(c)) used.add(c);
 }
 assert.ok(used.size > 15, `expected the page to use its own classes, found ${used.size}`);
 const missing = [...used].filter(c => !css.includes('.' + c));
 assert.deepEqual(missing, [], `these classes are used but never styled: ${missing.join(', ')}`);
});

test('the stylesheet keeps nothing below 12px, lines numbers up and honours reduced motion', async () => {
 const css = await readFile(cssFile, 'utf8');
 assert.ok(css.length > 2000, 'the stylesheet is present');
 for (const m of css.matchAll(/font-size:\s*(\d+)px/g)) {
  assert.ok(Number(m[1]) >= 12, `found a ${m[1]}px font size`);
 }
 assert.match(css, /prefers-reduced-motion/);
 assert.match(css, /font-variant-numeric:tabular-nums/, 'numbers line up under one another');
 assert.match(css, /@media \(max-width:700px\)/, 'the table stacks rather than shrinks on a phone');
 assert.match(css, /content:attr\(data-label\)/, 'and each stacked cell keeps its column name');
});

test('every colour goes through a theme token, so no raw hex bypasses the four themes', async () => {
 const css = (await readFile(cssFile, 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '');
 const strays = [...css.matchAll(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g)].map(m => m[0]);
 assert.deepEqual(strays, [], `these raw colours bypass the theme tokens: ${strays.join(', ')}`);
 const panel = await readFile(new URL('../components/trials-panel.tsx', import.meta.url), 'utf8');
 assert.doesNotMatch(panel, /#[0-9a-fA-F]{6}/, 'and no colour is written into the markup');
});

test('the stylesheet is self-contained and never edits a shared theme sheet', async () => {
 for (const shared of ['../app/globals.css', '../app/paper-theme.css']) {
  const text = await readFile(new URL(shared, import.meta.url), 'utf8');
  assert.ok(!/\btrial-/.test(text), `a trials selector reached ${shared}, which another lane owns`);
 }
 const own = await readFile(cssFile, 'utf8');
 // Every top-level class selector is namespaced, so the file cannot restyle anything else.
 const stray = [...own.matchAll(/^\.([A-Za-z-]+)/gm)].map(m => m[1]).filter(s => !/^trial-/.test(s));
 assert.deepEqual(stray, [], `these selectors are not namespaced to this page: ${stray.join(', ')}`);
 // Paper is the only theme the root element carries. Its override reaches only this page's
 // classes, so the page is readable without the shared sheets being edited.
 for (const theme of ['paper']) {
  const rules = [...own.matchAll(new RegExp('^html\\.' + theme + ' ([^{]+)\\{', 'gm'))].map(m => m[1].trim());
  assert.ok(rules.length >= 3, `the page carries its own ${theme}-theme overrides`);
  for (const rule of rules) assert.ok(/\.trial-/.test(rule), `a ${theme} override reaches outside this page: ${rule}`);
 }
 assert.equal([...own.matchAll(/^\.(light|glass|paper|dark)\b/gm)].length, 0,
  'no unprefixed theme rule, which would be the shared sheet\'s job');
});

/* --- Wiring ------------------------------------------------------------------------------- */

test('the page is a workspace route with its own nav entry and nowhere near a shared stylesheet', async () => {
 const index = await readFile(new URL('../components/content-workspace/index.tsx', import.meta.url), 'utf8');
 const routes = await readFile(new URL('../lib/content-workspace/routes.ts', import.meta.url), 'utf8');
 assert.match(index, /import TrialsPanel,\{trialPosts\} from '@\/components\/trials-panel'/);
 assert.match(index, /section==='trials'\?<TrialsPanel /, 'a route branch');
 assert.match(routes, /\['trials','Trial reels','\/trials'\]/, 'and a nav entry');
 // The panel is one import and one branch: trial rows never reach another screen.
 assert.equal([...index.matchAll(/TrialsPanel/g)].length, 2);
});

test('trial page renders in the workspace shell without the time window or platform filter', async () => {
 const {WorkspaceRoute} = await vite.ssrLoadModule('/components/content-workspace/index.tsx');
 const render = path => renderToStaticMarkup(React.createElement(WorkspaceRoute, {path, fixture: false}));
 const trials = render('/trials');
 assert.match(trials, /Add a trial reel/);
 assert.match(trials, /<h1>Trial reels<\/h1>/);
 assert.match(trials, /aria-current="page" href="\/trials"/);
 assert.doesNotMatch(trials, /aria-label="Time window"|aria-label="Platform"/);
 assert.match(render('/competitors'), /aria-label="Time window"/);
});
