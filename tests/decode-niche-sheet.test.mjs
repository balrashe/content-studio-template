// "Teach niche" as a sheet, and the plain row buttons that go with it. The panel and the row control are rendered once with the
// hook stand-in (tests/fixtures/hook-render.mjs, no DOM); nothing is fetched and no handler is called.
import assert from 'node:assert/strict';
import test, {after} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {renderOnce, elements} from './fixtures/hook-render.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({configFile: false, cacheDir: 'node_modules/.vite-test', appType: 'custom', root, logLevel: 'silent', resolve: {alias: {'@': root}}, server: {middlewareMode: true, hmr: false, ws: false}});
after(() => vite.close());
const {NichePanel, NicheSheet, NicheMark} = await vite.ssrLoadModule('/components/content-workspace/niche-feedback.tsx');
const N = await vite.ssrLoadModule('/lib/niche-feedback.ts');

const NOW = '2026-11-15T12:00:00.000Z';
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? text(node.props.children) : '';
const words = t => text(t).replace(/\s+/g, ' ').replace(/ ([,.?:)])/g, '$1').trim();

const rows = [{id: 'niche:creator:instagram:someone', scope: 'creator', platform: 'Instagram', handle: 'someone', video_id: null, verdict: 'in', jev_prob: 0.4, caption: 'A caption long enough to be an example', created_at: NOW, updated_at: NOW}];
const niche = N.summarise(rows, 0.5, N.pickExamples(rows));
const book = N.bookOf(rows);
const actions = {busy: null, error: null, clearError() {}, mark() {}, clear() {}, setCut() {}};
const item = (id, aiTech) => ({id, platform: 'Instagram', creator: 'maker-' + id, caption: 'Caption of ' + id, aiTech, where: 'outside your watchlist', subject: {platform: 'Instagram', creator: 'maker-' + id, videoId: id}});

test('The sheet body leads with the unsure queue; agreement, the cut, the examples and the verdicts sit under a collapsed Advanced, one line each', () => {
 const tree = renderOnce(NichePanel, {niche, items: [item('a', 0.55), item('b', 0.45)], passed: [item('c', 0.1)], book, actions, live: true}).tree;
 const els = elements(tree);
 const advanced = els.find(e => e.type === 'details' && words(elements(e).find(x => x.type === 'summary')) === 'Advanced');
 assert.ok(advanced, 'one Advanced section');
 assert.equal(advanced.props.open, undefined, 'closed by default');
 const queue = els.findIndex(e => e.type === 'h3' && /Jev is unsure \( ?2\)/.test(words(e)));
 assert.ok(queue >= 0 && queue < els.indexOf(advanced), 'the unsure queue comes before Advanced');
 // Each row is its own component; render them to read what a person sees.
 const rowsShown = els.filter(e => e.type?.name === 'ReviewRow').map(e => renderOnce(e.type, e.props).tree);
 assert.equal(rowsShown.length, 3);
 assert.match(words(rowsShown[0]), /Caption of a/); assert.match(words(rowsShown[1]), /Caption of b/); assert.match(words(rowsShown[2]), /Caption of c/);
 assert.match(words(tree).replace(words(advanced), ''), /Jev left 1 out as not your niche/, 'a wrong "no" can still be put right, behind its own fold');
 const marks = rowsShown.flatMap(r => elements(r).filter(e => e.type?.name === 'NicheMark').map(e => renderOnce(e.type, e.props).tree));
 const buttons = marks.flatMap(m => elements(m).filter(e => e.type === 'button').map(e => words(e)));
 assert.ok(buttons.filter(b => b === 'In my niche').length >= 3 && buttons.filter(b => b === 'Not my niche').length >= 3, 'both answers on each unsure video');
 const inAdvanced = words(advanced);
 assert.match(inAdvanced, /Jev agreed with you|Not enough verdicts yet/, 'agreement');
 assert.match(inAdvanced, /Cut 50%/);
 assert.ok(elements(advanced).some(e => e.type === 'input' && e.props.type === 'range'), 'the cut slider');
 assert.match(inAdvanced, /What Jev is shown/); assert.match(inAdvanced, /Your verdicts \( ?1\)/); assert.match(inAdvanced, /@someone/);
 for (const p of elements(advanced).filter(e => e.type === 'p')) assert.ok((words(p).match(/[.!?](\s|$)/g) ?? []).length <= 1, 'at most one sentence: ' + words(p));
});

test('Without niche answers from the server the panel says so in one line, and the sheet is the shared one', () => {
 assert.match(words(renderOnce(NichePanel, {niche: null, items: [], passed: [], book, actions, live: true}).tree), /^Niche answers are not available yet\. Reload the page\.$/);
 assert.equal(renderOnce(NichePanel, {niche, items: [], passed: [], book, actions, live: false}).tree, null, 'the sample preview has no niche controls');
 // The sheet is closed until the toolbar opens it, so a closed one draws nothing into the page.
 assert.equal(typeof NicheSheet, 'function');
});

test('A table row gets two plain buttons, In niche and Not my niche, and the pressed one undoes on a second press', () => {
 const calls = [];
 const acts = {...actions, mark: (...a) => calls.push(['mark', ...a.slice(1)]), clear: id => calls.push(['clear', id])};
 const subject = {platform: 'Instagram', creator: 'maker-a', videoId: 'a'};
 const buttons = tree => elements(tree).filter(e => e.type === 'button');
 const fresh = renderOnce(NicheMark, {subject, book, actions: acts, variant: 'compact'}).tree;
 assert.deepEqual(buttons(fresh).map(words), ['In niche', 'Not my niche']);
 assert.deepEqual(buttons(fresh).map(b => b.props['aria-pressed']), [false, false]);
 buttons(fresh)[1].props.onClick();
 assert.deepEqual(calls.pop(), ['mark', 'video', 'out']);
 const decided = N.bookOf([{scope: 'video', platform: 'Instagram', handle: 'maker-a', video_id: 'a', verdict: 'out'}]);
 const after = renderOnce(NicheMark, {subject, book: decided, actions: acts, variant: 'compact'}).tree;
 assert.deepEqual(buttons(after).map(b => b.props['aria-pressed']), [false, true]);
 buttons(after)[1].props.onClick();
 assert.equal(calls.pop()[0], 'clear');
 // Not live: nothing is drawn.
 assert.equal(renderOnce(NicheMark, {subject, book, actions: acts, variant: 'compact', live: false}).tree, null);
});
