// The paid link lookup's UI, by running the shipped LinkLookup component (tests/fixtures/hook-render.mjs, no DOM): the half-cent
// price is shown before anything is sent, the field and button lock while a lookup runs, a second submit is ignored while busy,
// and a failure or refusal renders as an alert. The lookup function is a fake, so nothing is fetched or spent.
import assert from 'node:assert/strict';
import test, {after} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {renderOnce, elements, keyEvent} from './fixtures/hook-render.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({configFile: false, cacheDir: 'node_modules/.vite-test', appType: 'custom', root, logLevel: 'silent', resolve: {alias: {'@': root}}, server: {middlewareMode: true, hmr: false, ws: false}});
after(() => vite.close());
const {LinkLookup} = await vite.ssrLoadModule('/components/content-workspace/link-lookup.tsx');

// Hook order in LinkLookup: url 0, busy 1, note 2, open 3.
const STATE = {url: 0, busy: 1, note: 2, open: 3};
const text = node => Array.isArray(node) ? node.map(text).join('') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? text(node.props.children) : '';
const render = (state = {}, props = {}) => renderOnce(LinkLookup, {lookup: async () => ({post: null, source: null, reason: null, error: null}), onFound() {}, ...props}, {state});
const form = r => elements(r.tree).find(e => e.type === 'form');
const field = r => elements(r.tree).find(e => e.type === 'input');
const submitButton = r => elements(r.tree).find(e => e.type === 'button' && e.props.type === 'submit');

test('closed, it is one button that names the half-cent price in its title; opening it shows the form', () => {
 const closed = render();
 assert.equal(closed.tree.type, 'button'); assert.equal(text(closed.tree), 'Look up a link');
 assert.equal(closed.tree.props['aria-expanded'], 'false');
 assert.match(closed.tree.props.title, /New links cost about half a cent; saved ones are free/);
 closed.tree.props.onClick();
 assert.deepEqual(closed.sets, [{hook: STATE.open, value: true}]);
 const open = render({[STATE.open]: true});
 assert.equal(open.tree.type, 'form'); assert.equal(form(open).props['aria-label'], 'Look up a video link');
});

test('the price hint shows only once a link is typed, before submit, and the input says the cost to a screen reader', () => {
 const empty = render({[STATE.open]: true});
 assert.doesNotMatch(text(form(empty)), /half a cent/, 'nothing typed, no hint yet');
 assert.equal(submitButton(empty).props.disabled, true, 'nothing to look up yet');
 const typed = render({[STATE.open]: true, [STATE.url]: 'https://www.instagram.com/reel/ABC123/'});
 assert.match(text(form(typed)), /New links cost about half a cent\. Links already saved are free\./);
 assert.equal(submitButton(typed).props.disabled, false);
 assert.match(field(typed).props['aria-label'], /new links cost about half a cent/);
 assert.equal(field(typed).props.type, 'url');
 field(typed).props.onChange({target: {value: 'x'}});
 assert.deepEqual(typed.sets.at(-1), {hook: STATE.url, value: 'x'});
 // Whitespace alone is not a link.
 assert.equal(submitButton(render({[STATE.open]: true, [STATE.url]: '   '})).props.disabled, true);
});

test('while a lookup runs the field and button are locked, the wait is said, and Escape does nothing; a second submit is ignored', async () => {
 const calls = [];
 const busy = render({[STATE.open]: true, [STATE.url]: 'https://www.tiktok.com/@a/video/1', [STATE.busy]: true}, {lookup: async u => {calls.push(u); return {};}});
 assert.equal(field(busy).props.disabled, true); assert.equal(submitButton(busy).props.disabled, true);
 assert.equal(text(submitButton(busy)), 'Looking up…');
 const status = elements(busy.tree).find(e => e.type === 'small');
 assert.equal(status.props.role, 'status'); assert.match(text(status), /about 10 seconds/);
 const esc = keyEvent('Escape'); form(busy).props.onKeyDown(esc);
 assert.equal(esc.prevented, 0); assert.deepEqual(busy.sets, [], 'Escape cannot close the form mid-lookup');
 const e = {prevented: 0, preventDefault() {this.prevented++;}};
 await form(busy).props.onSubmit(e);
 assert.equal(e.prevented, 1); assert.deepEqual(calls, [], 'no second paid call while one is running');
});

test('submitting sends the trimmed link once, then reports a bought, a saved or a refused result in its own words', async () => {
 const found = [];
 const run = async (result, url = '  https://www.instagram.com/reel/ABC123/  ') => {
  const calls = [];
  const r = render({[STATE.open]: true, [STATE.url]: url}, {lookup: async u => {calls.push(u); return result;}, onFound: p => found.push(p.id)});
  await form(r).props.onSubmit({preventDefault() {}});
  return {calls, notes: r.sets.filter(s => s.hook === STATE.note).map(s => s.value), sets: r.sets};
 };
 const bought = await run({post: {id: 'p1'}, source: 'bought', reason: null, error: null});
 assert.deepEqual(bought.calls, ['https://www.instagram.com/reel/ABC123/'], 'trimmed, once');
 assert.deepEqual(bought.notes.at(-1), {text: 'Looked up and saved. Pasting it again is free.', error: false});
 assert.deepEqual(bought.sets.filter(s => s.hook === STATE.busy).map(s => s.value), [true, false], 'busy on, then always off');
 assert.deepEqual(bought.sets.find(s => s.hook === STATE.url), {hook: STATE.url, value: ''}, 'the field clears after a find');
 const saved = await run({post: {id: 'p2'}, source: 'library', reason: null, error: null});
 assert.equal(saved.notes.at(-1).text, 'Already saved, nothing was charged.');
 const refusedWithPost = await run({post: {id: 'p3'}, source: 'library', reason: 'Today\'s on-demand transcript budget is spent (25 videos). Try again tomorrow.', error: null});
 assert.equal(refusedWithPost.notes.at(-1).error, false); assert.match(refusedWithPost.notes.at(-1).text, /budget is spent/);
 assert.deepEqual(found, ['p1', 'p2', 'p3']);
 const refused = await run({post: null, source: null, reason: 'Paste a full Instagram reel or post link (instagram.com/reel/…)', error: null});
 assert.deepEqual(refused.notes.at(-1), {text: 'Paste a full Instagram reel or post link (instagram.com/reel/…)', error: true});
 assert.equal(found.length, 3, 'a refusal opens no drawer');
 const nothing = await run({post: null, source: null, reason: null, error: null});
 assert.equal(nothing.notes.at(-1).text, 'Nothing came back for that link.');
 // A thrown lookup is an alert, never an unhandled rejection, and busy is released.
 const r = render({[STATE.open]: true, [STATE.url]: 'https://www.instagram.com/reel/ABC123/'}, {lookup: async () => {throw new TypeError('Failed to fetch');}});
 await form(r).props.onSubmit({preventDefault() {}});
 const note = r.sets.filter(s => s.hook === STATE.note).at(-1).value;
 assert.equal(note.error, true); assert.ok(note.text.length > 5);
 assert.equal(r.sets.filter(s => s.hook === STATE.busy).at(-1).value, false);
});

test('a note renders as an alert when it is an error and a status when it is not', () => {
 const bad = render({[STATE.open]: true, [STATE.note]: {text: 'Instagram returned nothing for this link.', error: true}});
 const alert = elements(bad.tree).find(e => e.type === 'small');
 assert.equal(alert.props.role, 'alert'); assert.equal(alert.props.className, 'cw-lookup-error'); assert.equal(text(alert), 'Instagram returned nothing for this link.');
 const good = render({[STATE.open]: true, [STATE.note]: {text: 'Already saved, nothing was charged.', error: false}});
 const status = elements(good.tree).find(e => e.type === 'small');
 assert.equal(status.props.role, 'status'); assert.equal(status.props.className, undefined);
 // A note keeps the form open even if `open` was never set, so the message is not lost.
 assert.equal(render({[STATE.note]: {text: 'x', error: false}}).tree.type, 'form');
 // Escape closes an idle form and clears the note.
 const esc = keyEvent('Escape'); form(good).props.onKeyDown(esc);
 assert.equal(esc.prevented, 1);
 assert.deepEqual(good.sets, [{hook: STATE.open, value: false}, {hook: STATE.note, value: null}]);
});
