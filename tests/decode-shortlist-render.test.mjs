// The Decode shortlist card as it renders, by running the shipped component once on a handful of videos
// (tests/fixtures/hook-render.mjs, no DOM). Nothing is fetched and nothing is bought: no handler is called.
import assert from 'node:assert/strict';
import test, {after} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {renderOnce, elements} from './fixtures/hook-render.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({configFile: false, cacheDir: 'node_modules/.vite-test', appType: 'custom', root, logLevel: 'silent', resolve: {alias: {'@': root}}, server: {middlewareMode: true, hmr: false, ws: false}});
after(() => vite.close());
const {DecodeShortlist, ShortlistPointer, SHORTLIST_DAYS} = await vite.ssrLoadModule('/components/content-workspace/decode-shortlist.tsx');
const {DecodeInspector, InspectorBody} = await vite.ssrLoadModule('/components/content-workspace/decode-inspector.tsx');
const {NicheMark} = await vite.ssrLoadModule('/components/content-workspace/niche-feedback.tsx');
const {defaultSource} = await vite.ssrLoadModule('/lib/content-workspace/shortlist.ts');
const {readFinderConfig} = await vite.ssrLoadModule('/lib/decode-finder.ts');

const NOW = '2026-11-15T12:00:00.000Z';
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? text(node.props.children) : '';
/** The row component is rendered too, so its words and buttons can be read. */
const expand = node => Array.isArray(node) ? node.map(expand)
 : node && typeof node === 'object' && node.props ? (typeof node.type === 'function' && node.type.name === 'Line' ? expand(renderOnce(node.type, node.props).tree) : {...node, props: {...node.props, children: expand(node.props.children)}})
 : node;
const deep = (verdict, reasons = [], over = {}) => ({ai_tech: 0.9, english: 0.9, talking_head: 0.8, skit: 0.1, owner_relevance: 0.96, hook_type: 'enemy_kill', hook_confidence: 0.8, dropoff_risk: null, dropoff_confidence: null, screen: {verdict, reasons}, ...over});
const post = (id, over = {}) => ({id, creator: 'maker-' + id, platform: 'Instagram', own: false, publishedAt: '2026-11-14T12:00:00.000Z', hook: 'Caption of ' + id, format: 'missing', views: 100000, likes: 3000, comments: 10, saves: null,
 sponsored: false, missingReason: null, url: 'https://www.instagram.com/reel/' + id + '/', thumbnail: null, baseline: null, multiple: null, ageHours: 0, bucket: 'no-baseline', caption: 'Caption of ' + id, transcript: [], transcriptSource: null, beats: [], why: null,
 themes: [], cta: null, duration: null, reviewed: null, gain: null, outside: {source: 'instagram', foundBy: 'Instagram search: ai tools'}, deep: deep('kept'), ...over});
const finder = (over = {}) => ({enabled: true, switchedOn: true, ready: true, keywords: ['ai tools', 'vibe coding'], reelsPerKeyword: 30, everyDays: 3,
 estimate: {keywords: 8, reels: 240, runs: 3, total_usd: 0.552, sweeps_per_month: 11, month_usd: 6, monthly_cap_usd: 6}, month: {reserved_usd: 1.104, usage_usd: 0.4}, last: null, ...over});
const card = (props = {}, state = {}) => {
 const r = renderOnce(DecodeShortlist, {posts: [], now: NOW, live: true, finder: finder(), removed: [], deepPending: null, jevConfigured: true, lookup: async () => ({post: null, source: null, reason: null}), onPick() {}, onOpen() {}, onChanged() {}, ...props}, {state});
 const tree = expand(r.tree);
 // Adjacent text nodes are joined with a space, so runs of spaces are collapsed and a space before punctuation is dropped.
 const tidy = t => t.replace(/\s+/g, ' ').replace(/ ([,.?:)])/g, '$1').trim();
 return {tree, words: tidy(text(tree)), buttons: elements(tree).filter(e => e.type === 'button').map(e => tidy(text(e)))};
};
const ENV_NAMES = /DECODE_FINDER_ENABLED|APIFY_TOKEN|TYPESAFE_API_KEY|APP_ENV/;

test('The shortlist lists what Jev kept in rank order, hides what it was unsure about behind a count, and counts the rest', () => {
 const posts = [
  post('plain'),
  post('big', {views: 900000, likes: 27000}),
  post('unsure', {views: 5000000, deep: deep('unsure', ['cannot tell if someone talks'])}),
  post('skit', {views: 9000000, deep: deep('dropped', ['a skit'])}),
  post('waiting', {views: 7000000, deep: null}),
  post('mine', {own: true, outside: null}),
 ];
 const c = card({posts, deepPending: 1});
 const rows = elements(c.tree).filter(e => e.type === 'article' && e.props.onClick).map(text);
 assert.equal(rows.length, 2); assert.match(rows[0], /Caption of big/); assert.match(rows[1], /Caption of plain/);
 assert.doesNotMatch(c.words, /Caption of (unsure|skit|waiting|mine)/, 'unsure, dropped, unchecked and own videos are not listed');
 assert.match(c.words, /2\s+kept/); assert.ok(c.buttons.some(b => /Show\s+1\s+unsure/.test(b)));
 assert.match(c.words, /1\s+left out/); assert.match(c.words, /1\s+not checked yet/);
 // The detail behind the card's "i" (the only place the explanation lives): what was left out and what still waits for the hourly job.
 assert.match(c.words, /1 left out by the checks\. 1 not checked yet \(1 waiting for the hourly job\)/);
 assert.ok(elements(c.tree).some(e => e.type?.name === 'Info'), 'the card explains itself behind an "i", not in visible paragraphs');
 assert.equal(elements(c.tree).filter(e => e.type === 'p' && e.props.className === 'dc-note').length, 0, 'no standing note paragraph is left on the card');
 // With the toggle on (hook 0), the unsure one follows the kept ones and says what was unsettled.
 const open = card({posts}, {0: true});
 const all = elements(open.tree).filter(e => e.type === 'article' && e.props.onClick).map(text);
 assert.equal(all.length, 3); assert.match(all[2], /Caption of unsure/); assert.match(all[2], /not sure: cannot tell if someone talks/);
});

test('Unknown stays unknown on a row: hidden likes, no usual yet and an unchecked hook are said in words, never as 0', () => {
 const c = card({posts: [post('a', {likes: null})]});
 const row = elements(c.tree).filter(e => e.type === 'article' && e.props.onClick).map(text)[0];
 assert.match(row, /likes unknown/); assert.match(row, /no usual yet/); assert.doesNotMatch(row, /\b0%/);
 assert.match(row, /Attacks a habit/); assert.match(row, /96%/);
 assert.doesNotMatch(row, /Sags|Slow first|Weak ending/, 'no drop-off level without a transcript to judge');
 assert.match(row, /needs a transcript/, 'the page says what is missing instead of a risk level');
 assert.doesNotMatch(c.words, /Remake fit/, 'remake fit is no longer shown');
 // A label written before 2026-11-15 holds cannot_tell for a video with no script: the same words, and its old remake fit is not shown.
 const old = card({posts: [post('b', {deep: deep('kept', [], {dropoff_risk: 'cannot_tell', dropoff_confidence: 0.9, remake_fit: 0.88})})]});
 const oldRow = elements(old.tree).filter(e => e.type === 'article' && e.props.onClick).map(text)[0];
 assert.match(oldRow, /needs a transcript/); assert.doesNotMatch(oldRow, /88%/);
 // With a transcript the level reads as before.
 const told = card({posts: [post('c', {deep: deep('kept', [], {dropoff_risk: 'mid_slump', dropoff_confidence: 0.8})})]});
 assert.match(elements(told.tree).filter(e => e.type === 'article' && e.props.onClick).map(text)[0], /Sags in the middle/);
});

/** The Inspector, rendered once with its body expanded, so its words and buttons can be read. */
const inspect = (post, over = {}, acts = {}) => {
 const props = {post, now: NOW, fixture: false, live: true, topic: 'niche', open: true, onClose() {}, onOpen() {}, acts: {busy: null, setBusy() {}, error: null, setError() {}, transcribe() {}, creatorAction() {}, canBuy: true, ...acts}, ...over};
 const r = renderOnce(DecodeInspector, props);
 const body = node => Array.isArray(node) ? node.map(body) : node && typeof node === 'object' && node.props ? (node.type === InspectorBody || node.type === NicheMark ? body(renderOnce(node.type, node.props).tree) : {...node, props: {...node.props, children: body(node.props.children)}}) : node;
 const tree = body(r.tree), tidy = t => t.replace(/\s+/g, ' ').replace(/ ([,.?:)])/g, '$1').trim();
 return {tree, words: tidy(text(tree)), buttons: elements(tree).filter(e => e.type === 'button').map(e => tidy(text(e))), links: elements(tree).filter(e => e.type === 'a').map(e => tidy(text(e)))};
};

test('Buying is one deliberate press: the sweep button quotes its price on the shortlist, and the Inspector offers Transcribe only where a script can be bought, with its price on the button', () => {
 const posts = [post('ig'), post('yt', {platform: 'YouTube', url: 'https://www.youtube.com/shorts/abc', outside: {source: 'youtube', foundBy: 'YouTube search'}}), post('comp', {outside: null, multiple: 3.2})];
 const c = card({posts});
 assert.ok(c.buttons.some(b => /Sweep Instagram now · up to \$0\.55/.test(b)));
 const inCards = elements(c.tree).filter(e => e.type === 'article' && e.props.onClick).flatMap(r => elements(r)).filter(e => e.type === 'button').map(e => text(e) + ' ' + (e.props['aria-label'] ?? ''));
 assert.ok(inCards.length > 0 && inCards.every(b => !/Transcribe|Remove|Open|Watch/.test(b)), 'the cards carry no buying, removing or watching button: those are the Inspector\'s');
 assert.match(c.words, /\$1\.10 reserved of \$6\.00/);
 // The first press asks; the price is confirmed on a second button (hook 1 is the confirming flag).
 const asking = card({posts}, {1: true});
 assert.ok(asking.buttons.includes('Confirm sweep')); assert.match(asking.words, /Buy up to 240 reels for up to \$0\.55\?/);
 assert.ok(!asking.buttons.some(b => /Sweep Instagram now/.test(b)));
 // The Inspector: Instagram outside video has Transcribe (priced), Watch and Remove; the YouTube one cannot be transcribed; a competitor video opens its drawer.
 const ig = inspect(posts[0]);
 assert.equal(ig.buttons.filter(b => /Transcribe/.test(b)).length, 1);
 assert.ok(ig.buttons.some(b => /^Transcribe · about ½¢$/.test(b)), 'the price is on the button that spends it');
 assert.ok(ig.buttons.includes('Remove')); assert.ok(ig.links.some(l => /^Watch/.test(l)));
 const yt = inspect(posts[1]);
 assert.equal(yt.buttons.filter(b => /Transcribe/.test(b)).length, 0, 'a YouTube video has no link lookup to buy'); assert.ok(yt.buttons.includes('Remove'));
 const comp = inspect(posts[2]);
 assert.ok(comp.buttons.includes('Open full details')); assert.equal(comp.buttons.filter(b => /Transcribe|Remove/.test(b)).length, 0, 'a competitor video has neither');
 // While a script is being bought the button says so and every action is disabled.
 const buying = inspect(posts[0], {}, {busy: 't:ig'});
 assert.ok(buying.buttons.includes('Buying…'));
 assert.ok(elements(buying.tree).filter(e => e.type === 'button' && /Buying|Remove/.test(text(e))).every(e => e.props.disabled));
 // No lookup available (fixtures, or a page without one): nothing can be bought or removed.
 const none = inspect(posts[0], {}, {canBuy: false});
 assert.equal(none.buttons.filter(b => /Transcribe|Remove/.test(b)).length, 0);
 assert.equal(inspect(posts[0], {live: false}).buttons.filter(b => /Transcribe|Remove/.test(b)).length, 0, 'the sample preview buys nothing');
 // A failed buy is said beside the buttons, in plain words.
 assert.match(inspect(posts[0], {}, {error: 'The script was not bought.'}).words, /The script was not bought\./);
});

test('The Inspector shows the picked video: hook, four stats, Jev format, topic and remake fit only when present, and one line when nothing is picked', () => {
 const empty = inspect(null);
 assert.match(empty.words, /^INSPECTOR\s*Close\s*Pick a video to see it here\.$/);
 const rich = inspect(post('rich', {wide: {topic: 'money_business', remake_fit: 0.62}, creative: 'save_these', creativeConfidence: 0.9, likes: null}));
 assert.match(rich.words, /VIEWS\s*100k/); assert.match(rich.words, /LIKES\s*—/, 'a missing like count is a dash, never 0');
 assert.match(rich.words, /VS USUAL\s*no usual/); assert.match(rich.words, /FORMAT\s*"?Save these N sites/);
 assert.match(rich.words, /Money and business/); assert.match(rich.words, /remake fit 62%/);
 // In My niche a video without Jev's wide answers shows no topic; in Any topic it says they are unknown.
 assert.doesNotMatch(inspect(post('plain')).words, /remake fit|topic/i);
 assert.match(inspect(post('plain'), {topic: 'any'}).words, /no topic label yet.*remake fit unknown/);
 assert.match(inspect(post('plain', {creative: null})).words, /FORMAT\s*not labelled/);
 // The niche question is two buttons on the Inspector when the page offers them.
 const niche = {book: {creators: new Map(), videos: new Map()}, actions: {busy: null, mark() {}, clear() {}}, subjectOf: p => ({platform: p.platform, creator: p.creator, videoId: p.id})};
 const marked = inspect(post('n'), {niche});
 assert.ok(marked.buttons.includes('In niche') && marked.buttons.includes('Not my niche'));
});

test('With the sweep switched off there is no buy button, the card says what turning it on costs, and no setting name is shown', () => {
 const c = card({posts: [post('a')], finder: finder({switchedOn: false, ready: false, month: {reserved_usd: 0, usage_usd: null}})});
 assert.ok(!c.buttons.some(b => /Sweep|Confirm/.test(b)));
 assert.match(c.words, /switched off, so no new reels are searched/); assert.match(c.words, /240 reels across 8 searches for up to \$0\.55, every 3 days: at most \$6\.00 a month/);
 assert.doesNotMatch(c.words, ENV_NAMES);
 // No labeller key: the card says why new videos stay unchecked.
 const noJev = card({posts: [post('a', {deep: null})], jevConfigured: false});
 assert.match(noJev.words, /Jev, the AI labeller, is not connected here/); assert.doesNotMatch(noJev.words, ENV_NAMES);
 // An unknown month total is said, never shown as $0.
 assert.match(card({posts: [], finder: finder({month: {reserved_usd: null, usage_usd: null}})}).words, /unknown reserved of \$6\.00/);
});

test('The last sweep line reports what was returned, kept and dropped, and removed creators can be restored', () => {
 const last = {status: 'succeeded', at: '2026-11-15T06:00:00.000Z', stored: 24, refreshed: 0, returned: 100, reason: null, reserved_usd: 0.552, usage_usd: 0.23, dropped: {error: 4, unreadable: 0, too_old: 72, paid: 0, duplicate: 0}};
 const c = card({posts: [post('a')], finder: finder({last}), removed: [{platform: 'Instagram', creator: 'gone.creator'}]});
 assert.match(c.words, /Last sweep .*: succeeded, 100 returned, 24 new, 72 too old, 0 paid, 4 unreadable, Apify reported \$0\.23/);
 assert.match(c.words, /1\s+outside\s+creator\s+found, 1 removed/); assert.match(c.words, /gone\.creator/);
 assert.ok(c.buttons.includes('Restore'));
});

test('The Competitors view, where Decode opens, points at the outside shortlist and says plainly why nothing ranks', () => {
 const pointer = props => {
  const r = renderOnce(ShortlistPointer, {kept: 10, unsure: 23, total: 101, why: null, onOpen() {}, ...props});
  const tidy = t => t.replace(/\s+/g, ' ').replace(/ ([,.?:)])/g, '$1').trim();
  return {tree: r.tree, words: r.tree ? tidy(text(r.tree)) : '', buttons: r.tree ? elements(r.tree).filter(e => e.type === 'button').map(e => tidy(text(e))) : []};
 };
 // Competitors do not rank: the reason is stated, and the way to the shortlist is one button.
 const empty = pointer({why: 'Only 3 of 40 competitor videos are confidently labelled, and a format needs 5 before it is ranked.'});
 assert.match(empty.words, /Nothing is ranked for competitors here/); assert.match(empty.words, /Only 3 of 40 competitor videos are confidently labelled/);
 assert.match(empty.words, /10 outside videos kept, 23 unsure/); assert.match(empty.words, /shortlist of creators you do not follow yet is on the Outside view/);
 assert.deepEqual(empty.buttons, ['Open Outside']);
 // The page shows one short pill; the reason sits behind the pill's "i", so it is one pill and one button on screen.
 assert.equal(elements(empty.tree).filter(e => e.type === 'span' && e.props.className === 'dc-pill').length, 1);
 assert.ok(elements(empty.tree).some(e => e.type?.name === 'Info'));
 // Competitors rank: only a signpost, with no reason to give.
 const ranked = pointer({}); assert.match(ranked.words, /creators you do not follow yet/); assert.doesNotMatch(ranked.words, /Nothing is ranked/);
 // Nothing kept yet is said as such, and no outside videos at all draws nothing.
 assert.match(pointer({kept: 0, unsure: 0, total: 5}).words, /5 outside videos collected, none kept yet/);
 assert.equal(pointer({total: 0}).tree, null);
 // The button is the only way in and it calls the handler it was given.
 let opened = 0; const press = renderOnce(ShortlistPointer, {kept: 1, unsure: 0, total: 1, why: null, onOpen() { opened++; }});
 elements(press.tree).find(e => e.type === 'button').props.onClick(); assert.equal(opened, 1);
});

test('The shortlist lists new videos first: a 14 day window by default with a 7d / 14d / 30d control, a stale hit does not lead, and an empty window says so', () => {
 assert.ok(SHORTLIST_DAYS >= readFinderConfig({}).max_age_days, 'a reel the finder stores must not be older than the shortlist reads');
 const day = n => new Date(Date.parse(NOW) - n * 86400000).toISOString();
 const posts = [
  post('huge-old', {views: 9000000, likes: 270000, publishedAt: day(25)}),
  post('big-week', {views: 600000, likes: 18000, publishedAt: day(6)}),
  post('small-new', {views: 30000, likes: 900, publishedAt: day(1)}),
  post('undated', {views: 9000000, publishedAt: 'not a date'}),
 ];
 const c = card({posts});
 const names = elements(c.tree).filter(e => e.type === 'article' && e.props.onClick).map(text);
 assert.equal(names.length, 2, 'the 25 day old hit and the video with no date are outside the default 14 days');
 assert.match(names[0], /Caption of small-new/); assert.match(names[1], /Caption of big-week/);
 const control = elements(c.tree).find(e => e.type === 'div' && e.props['aria-label'] === 'Posted within');
 assert.deepEqual(elements(control).filter(e => e.type === 'button').map(e => [text(e).replace(/\s/g, ''), e.props['aria-pressed']]), [['7d', false], ['14d', true], ['30d', false]]);
 // The 30 day button brings the old hit back, behind the newer bands; the undated video is never listed.
 const wide = card({posts}, {6: 30});
 const all = elements(wide.tree).filter(e => e.type === 'article' && e.props.onClick).map(text);
 assert.deepEqual(all.map(t => /Caption of ([a-z-]+)/.exec(t)[1]), ['small-new', 'big-week', 'huge-old']);
 // Nothing in the window: an honest sentence, not an empty list that reads as a broken page.
 const stale = card({posts: [posts[0]]});
 assert.match(stale.words, /No outside video was posted in the last 14 days\. 1 older video is in the last 30 days\./);
 assert.match(card({posts: []}).words, /No outside video from the last 30 days yet\./);
 assert.match(c.words, /Only videos posted in the last 7, 14 or 30 days are listed/);
});

test('A video already opened goes after the unopened ones of its age band, never ahead of a newer band', () => {
 const day = n => new Date(Date.parse(NOW) - n * 86400000).toISOString();
 const posts = [post('opened', {views: 800000, likes: 24000, publishedAt: day(5)}), post('unopened', {views: 20000, likes: 600, publishedAt: day(5)}), post('newer-opened', {views: 1000, likes: 30, publishedAt: day(1)})];
 const order = seen => elements(card({posts, seen}).tree).filter(e => e.type === 'article' && e.props.onClick).map(t => /Caption of ([a-z-]+)/.exec(text(t))[1]);
 assert.deepEqual(order(new Set()), ['newer-opened', 'opened', 'unopened']);
 assert.deepEqual(order(new Set(['opened', 'newer-opened'])), ['newer-opened', 'unopened', 'opened']);
});

test('A live Decode opens on Outside, the creators the owner does not watch; a fixture has no outside videos and opens on the watchlist', () => {
 assert.equal(defaultSource(true), 'outside'); assert.equal(defaultSource(false), 'competitors');
});

test('A creator the watchlist already has posts from never appears among the outside videos, however they were stored', async () => {
 const {withoutWatchlist} = await vite.ssrLoadModule('/lib/content-workspace/decode.ts');
 const watched = [{own: false, platform: 'Instagram', creator: 'Example_Creator_One'}, {own: false, platform: 'TikTok', creator: 'example_creator_ten'}, {own: true, platform: 'Instagram', creator: 'your_handle'}];
 const out = [{platform: 'Instagram', creator: '@example_creator_one'}, {platform: 'Instagram', creator: 'outside.creator'}, {platform: 'Instagram', creator: 'example_creator_ten'}, {platform: 'Instagram', creator: 'your_handle'}];
 assert.deepEqual(withoutWatchlist(out, watched).map(v => v.creator), ['outside.creator', 'example_creator_ten', 'your_handle'], 'matched by platform and creator, ignoring case and a leading @; the owner\'s own account is not the watchlist');
 assert.equal(withoutWatchlist(out, []).length, 4, 'with no watchlist posts nothing is removed');
});

test('Each shortlist card wraps its buttons in a footer row, so Watch is not clipped at the card edge at 1440 or 1280 px', async () => {
 const {readFileSync} = await import('node:fs');
 const css = readFileSync(new URL('../components/content-workspace/decode.css', import.meta.url), 'utf8');
 const glass = readFileSync(new URL('../components/content-workspace/glass.css', import.meta.url), 'utf8');
 assert.match(glass, /\.cw-vfoot\{display:flex;align-items:center;gap:6px;padding:0 4px 4px;flex-wrap:wrap\}/, 'the footer items wrap in the card footer, not one long row');
 assert.match(css, /\.dc-vgrid\{gap:16px\}/);
 assert.doesNotMatch(css, /backdrop-filter/, 'cards, tables and the chart stay opaque');
 assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b(?![^()]*\))/, 'no bare hex colour outside a var() fallback');
 assert.match(css, /\.dc-shortlist \.dc-table table\{min-width:(\d+)px\}/); assert.ok(Number(css.match(/\.dc-shortlist \.dc-table table\{min-width:(\d+)px\}/)[1]) <= 880, 'the table fits a 1280 px card (926 px wide) without a sideways scroll');
});

test('The Outside picture is built from kept videos only, and the line under the shortlist counts what each check left out', async () => {
 const {outsideKept, outsideCounts, leftOutLine, MIN_OUTSIDE_SECONDS} = await vite.ssrLoadModule('/lib/content-workspace/decode.ts');
 const v = (id, verdict, over = {}) => ({id, deep: verdict ? {screen: {verdict}} : null, language: 'en', duration: 40, music: false, ...over});
 assert.equal(MIN_OUTSIDE_SECONDS, 25);
 assert.equal(outsideKept(v('a', 'kept')), true);
 assert.equal(outsideKept(v('b', 'unsure')), false, 'not sure is one click away, not ranked');
 assert.equal(outsideKept(v('c', null)), false, 'not checked yet is not a keep');
 assert.equal(outsideKept(v('d', 'kept', {language: 'ru'})), false, 'a kept video in another language is out');
 assert.equal(outsideKept(v('e', 'kept', {duration: 24.9})), false); assert.equal(outsideKept(v('f', 'kept', {duration: 25})), true, '25 seconds is the line');
 assert.equal(outsideKept(v('g', 'kept', {music: true})), false);
 assert.equal(outsideKept(v('h', 'kept', {language: null, duration: null, music: null})), true, 'unknown skips nothing');
 const counts = outsideCounts([v('a', 'kept'), v('b', 'unsure'), v('c', null), v('d', 'dropped'), v('e', 'dropped', {language: 'ru'}), v('f', 'kept', {duration: 10}), v('g', 'kept', {music: true})]);
 assert.deepEqual(counts, {kept: 1, unsure: 1, dropped: 1, unchecked: 1, language: 1, short: 1, music: 1, owner_out: 0}, 'each video once, a free check before the screen');
 const line = leftOutLine(counts, 'in the last 7 days');
 assert.match(line, /^Outside videos in the last 7 days: 1 kept by Jev and ranked below\. Left out: 1 dropped by Jev's screen, 1 with a caption not in English, 1 under 25 seconds, 1 on a licensed music track, 1 Jev was not sure about \(in the shortlist, not ranked\), 1 not checked yet\.$/);
 assert.equal(leftOutLine({kept: 3, unsure: 0, dropped: 0, unchecked: 0, language: 0, short: 0, music: 0}, 'today'), 'Outside videos today: 3 kept by Jev and ranked below.', 'a zero is not listed');
});

test('The niche table is recomputed from current labels with the labelled count, the last post and a silence flag, worst fit first, and dropped creators stay out', async () => {
 const {creatorAdvice, SILENT_DAYS, MIN_LABELLED} = await vite.ssrLoadModule('/lib/content-workspace/decode.ts');
 const {droppedCreators} = await vite.ssrLoadModule('/lib/content-workspace/provider.ts');
 const mk = (creator, n, niche, last) => Array.from({length: n}, (_, i) => ({creator, own: false, sponsored: false, views: 1000, multiple: null, nicheFit: i < niche ? 0.9 : 0.1, publishedAt: i === 0 ? last : '2026-01-01T00:00:00Z'}));
 const rows = creatorAdvice([...mk('on-topic', 12, 11, '2026-11-14T12:00:00Z'), ...mk('off-topic', 12, 1, '2026-09-23T12:00:00Z'), ...mk('thin', 4, 0, '2026-11-14T12:00:00Z')], '2026-11-15T12:00:00Z');
 assert.deepEqual(rows.map(r => r.creator), ['off-topic', 'on-topic', 'thin'], 'worst fit first, a creator with too few labelled videos last (unknown, not zero)');
 const off = rows[0];
 assert.deepEqual([off.labelled, off.inNiche, Math.round(off.share * 100), off.verdict], [12, 1, 8, 'drop']);
 assert.deepEqual([off.last, off.silentDays], ['2026-09-23T12:00:00Z', 53], 'last post and days of silence from the stored dates');
 assert.ok(off.silentDays >= SILENT_DAYS && rows[1].silentDays < SILENT_DAYS);
 assert.equal(rows[2].verdict, 'unknown'); assert.ok(rows[2].labelled < MIN_LABELLED); assert.equal(rows[2].share, 0);
 assert.equal(creatorAdvice(mk('x', 3, 1, 'not a date')).at(0).last, '2026-01-01T00:00:00Z', 'an unreadable date is ignored');
 assert.equal(creatorAdvice(mk('x', 3, 1, '2026-11-01T00:00:00Z')).at(0).silentDays, null, 'no "now" means unknown, not zero');
 // A creator is dropped when every one of their watched sources is disabled; a single live source keeps them, the owner's own accounts never count.
 const src = (id, enabled, role = 'competitor') => ({id, enabled, source_role: role});
 assert.deepEqual(droppedCreators([src('demo.creator-Instagram', false), src('demo.creator-TikTok', false), src('example_creator_two-Instagram', true), src('example_creator_two-TikTok', false), src('your_handle-Facebook', false, 'own')]), ['demo.creator']);
});

test('An Outside window with nothing kept says what was left out instead of "none collected"', async () => {
 const {windowNotice, decode} = await vite.ssrLoadModule('/lib/content-workspace/decode.ts');
 const facts = over => ({days: 7, now: NOW, source: 'outside', inWindow: 0, unmeasured: 0, result: decode([]), newest: null, jev: null, ...over});
 const n = windowNotice(facts({outsideLeft: 31, keptLonger: 8}));
 assert.equal(n.title, 'No outside video kept by Jev in the last 7 days'); assert.match(n.lines.join(' '), /31 outside videos were collected in this window and left out/); assert.match(n.lines.join(' '), /Pick 30 days: it has 8 kept/);
 assert.match(windowNotice(facts({})).title, /No outside video posted in the last 7 days has been collected yet/, 'nothing collected at all keeps its old words');
});
