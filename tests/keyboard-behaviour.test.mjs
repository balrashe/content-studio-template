// Keyboard behaviour by pressing keys, not by reading source: the post drawer's tabs and the scrape dialog's modal handlers are
// the shipped functions, called with real key events on stand-in focusables (tests/fixtures/hook-render.mjs; the runner has no DOM).
// They replace the three regex checks that used to sit in tests/keyboard.test.mjs, which broke on any reformat and could not catch
// a handler that did the wrong thing.
import assert from 'node:assert/strict';
import test, {after, afterEach} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {renderOnce, elements, keyEvent, focusable} from './fixtures/hook-render.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({configFile: false, cacheDir: 'node_modules/.vite-test', appType: 'custom', root, logLevel: 'silent', resolve: {alias: {'@': root}}, server: {middlewareMode: true, hmr: false, ws: false}});
after(() => vite.close());
const {handoffData} = await vite.ssrLoadModule('/lib/content-workspace/fixtures.ts');
const {PostDrawer} = await vite.ssrLoadModule('/components/content-workspace/post-drawer.tsx');
const {ScrapeDialog} = await vite.ssrLoadModule('/components/content-workspace/scrape-dialog.tsx');

const realDocument = globalThis.document, realHTMLElement = globalThis.HTMLElement;
afterEach(() => {globalThis.document = realDocument; globalThis.HTMLElement = realHTMLElement;});

// The drawer's body is a private component; it is reached the way React reaches it, through PostDrawer's own output.
const drawerBody = (mode = 'fixture', state = {}) => {
 const post = handoffData.posts.find(p => !p.own) ?? handoffData.posts[0];
 const outer = renderOnce(PostDrawer, {post, mode, onClose() {}}).tree;
 const body = elements(outer).find(e => typeof e.type === 'function' && e.type.name === 'DrawerBody');
 assert.ok(body, 'PostDrawer renders its body');
 return renderOnce(body.type, body.props, {state});
};
const tabsOf = tree => elements(tree).filter(e => e.props.role === 'tab');

test('drawer tabs: one tab stop (roving tabindex), each tab controls the one panel, and the disabled tab is skipped by the keys', () => {
 const {tree} = drawerBody();
 const tabs = tabsOf(tree);
 assert.deepEqual(tabs.map(t => t.props.children), ['Overview', 'Script', 'Research', 'Edit review']);
 assert.deepEqual(tabs.map(t => t.props.tabIndex), [0, -1, -1, -1], 'only the selected tab is in the tab order');
 assert.deepEqual(tabs.map(t => t.props['aria-selected']), [true, false, false, false]);
 assert.equal(tabs[3].props.disabled, true, 'sample data has no live review, so Edit review is disabled');
 const panel = elements(tree).find(e => e.props.role === 'tabpanel');
 for (const t of tabs) assert.equal(t.props['aria-controls'], panel.props.id);
 assert.equal(panel.props['aria-labelledby'], tabs[0].props.id, 'the panel is labelled by the selected tab');
 // Selecting another tab moves the single tab stop with it.
 const second = tabsOf(drawerBody('fixture', {0: 'Script'}).tree);
 assert.deepEqual(second.map(t => t.props.tabIndex), [-1, 0, -1, -1]);
 assert.equal(elements(drawerBody('fixture', {0: 'Script'}).tree).find(e => e.props.role === 'tabpanel').props['aria-labelledby'], second[1].props.id);
});

test('drawer tabs: arrow keys, Home and End move focus and select; they wrap, skip the disabled tab and ignore every other key', () => {
 const {tree, sets} = drawerBody();
 const tablist = elements(tree).find(e => e.props.role === 'tablist');
 assert.equal(typeof tablist.props.onKeyDown, 'function');
 const buttons = tabsOf(tree).map(t => focusable(t.props.children, {textContent: t.props.children, disabled: t.props.disabled}));
 const strip = {querySelectorAll: selector => {assert.match(selector, /role=tab/); assert.match(selector, /not\(\[disabled\]\)/); return buttons.filter(b => !b.disabled);}};
 globalThis.document = {activeElement: null};
 const press = (from, key, extra) => {
  sets.length = 0; buttons.forEach(b => {b.focused = 0;});
  globalThis.document.activeElement = buttons.find(b => b.name === from) ?? null;
  const e = keyEvent(key, {...extra, currentTarget: strip});
  tablist.props.onKeyDown(e);
  const moved = buttons.find(b => b.focused);
  return {moved: moved?.name ?? null, selected: sets.at(-1)?.value ?? null, prevented: e.prevented};
 };
 assert.deepEqual(press('Overview', 'ArrowRight'), {moved: 'Script', selected: 'Script', prevented: 1});
 assert.deepEqual(press('Script', 'ArrowRight'), {moved: 'Research', selected: 'Research', prevented: 1});
 assert.deepEqual(press('Research', 'ArrowRight'), {moved: 'Overview', selected: 'Overview', prevented: 1}, 'wraps past the end and past the disabled tab');
 assert.deepEqual(press('Overview', 'ArrowLeft'), {moved: 'Research', selected: 'Research', prevented: 1}, 'wraps backwards onto the last enabled tab');
 assert.deepEqual(press('Research', 'ArrowLeft'), {moved: 'Script', selected: 'Script', prevented: 1});
 assert.deepEqual(press('Script', 'Home'), {moved: 'Overview', selected: 'Overview', prevented: 1});
 assert.deepEqual(press('Overview', 'End'), {moved: 'Research', selected: 'Research', prevented: 1}, 'End is the last enabled tab, not the disabled one');
 for (const key of ['Tab', 'Enter', ' ', 'ArrowDown', 'ArrowUp', 'a', 'Escape']) assert.deepEqual(press('Script', key), {moved: null, selected: null, prevented: 0}, key + ' is left alone');
 // Focus on something that is not a tab (the panel, a field) is none of the strip's business.
 globalThis.document.activeElement = {name: 'panel'}; sets.length = 0;
 const outside = keyEvent('ArrowRight', {currentTarget: strip});
 tablist.props.onKeyDown(outside);
 assert.equal(outside.prevented, 0); assert.equal(sets.length, 0);
});

const dialog = (props = {}) => {
 const closed = [];
 const r = renderOnce(ScrapeDialog, {open: true, onClose: () => closed.push('close'), onFinished() {}, send: () => new Promise(() => {}), ...props});
 const section = elements(r.tree).find(e => e.props.role === 'dialog');
 return {...r, closed, section};
};

test('scrape dialog: it is a labelled modal whose title can take focus', () => {
 const {tree, section} = dialog();
 assert.equal(section.props['aria-modal'], 'true');
 const title = elements(tree).find(e => e.props.id === section.props['aria-labelledby']);
 assert.equal(title.type, 'h2'); assert.equal(title.props.tabIndex, -1);
 assert.equal(renderOnce(ScrapeDialog, {open: false, onClose() {}, onFinished() {}}).tree, null, 'closed it renders nothing');
});

test('scrape dialog: Escape closes it, Tab and Shift+Tab wrap inside it, and a Tab in the middle is left to the browser', () => {
 const {section, closed} = dialog();
 const [first, middle, last] = ['first', 'middle', 'last'].map(n => focusable(n));
 const inside = [first, middle, last];
 const box = {querySelectorAll: () => inside, contains: el => inside.includes(el), querySelector: () => null};
 section.props.ref.current = box;
 globalThis.document = {activeElement: null};
 const press = (at, key, shiftKey = false) => {inside.forEach(b => {b.focused = 0;}); globalThis.document.activeElement = at; const e = keyEvent(key, {shiftKey}); section.props.onKeyDown(e); return {e, focused: inside.find(b => b.focused)?.name ?? null};};

 const esc = press(middle, 'Escape');
 assert.equal(esc.e.prevented, 1); assert.deepEqual(closed, ['close'], 'Escape closes the dialog once');
 let r = press(last, 'Tab');
 assert.equal(r.focused, 'first'); assert.equal(r.e.prevented, 1, 'Tab on the last control wraps to the first');
 r = press(first, 'Tab', true);
 assert.equal(r.focused, 'last'); assert.equal(r.e.prevented, 1, 'Shift+Tab on the first control wraps to the last');
 r = press({name: 'page behind the dialog'}, 'Tab', true);
 assert.equal(r.focused, 'last'); assert.equal(r.e.prevented, 1, 'focus that escaped the dialog is pulled back in');
 r = press(middle, 'Tab');
 assert.equal(r.focused, null); assert.equal(r.e.prevented, 0, 'a Tab between two controls is the browser\'s');
 r = press(first, 'Tab');
 assert.equal(r.e.prevented, 0); assert.equal(r.focused, null);
 r = press(middle, 'ArrowDown');
 assert.equal(r.e.prevented, 0);
 assert.deepEqual(closed, ['close'], 'no other key closed it');
 // With nothing focusable inside, Tab does nothing instead of throwing.
 box.querySelectorAll = () => [];
 assert.doesNotThrow(() => press(middle, 'Tab'));
});

test('scrape dialog: opening moves focus to the title, and closing returns it to the button that opened it', () => {
 globalThis.HTMLElement = class {};
 const opener = Object.assign(new globalThis.HTMLElement(), {focused: 0, focus() {this.focused++;}});
 globalThis.document = {activeElement: opener};
 const {section, mount} = dialog();
 const title = focusable('title');
 section.props.ref.current = {querySelector: selector => {assert.equal(selector, 'h2'); return title;}, querySelectorAll: () => [], contains: () => true};
 const cleanup = mount();
 assert.equal(title.focused, 1, 'the title takes focus when the dialog opens');
 assert.equal(opener.focused, 0, 'the opener keeps focus until the dialog closes');
 cleanup();
 assert.equal(opener.focused, 1, 'closing hands focus back to the opener');
});
