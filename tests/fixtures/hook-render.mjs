// Runs a real function component once, with a stand-in hooks dispatcher, so a test can read the element tree it returns and call
// its real event handlers with real key events. There is no DOM in the test runner (and no jsdom to install), so this is the
// closest a test gets to pressing a key without a browser: the handler under test is the shipped one, and everything it touches
// (the focusable list, document.activeElement, the setters) is observable.
//
// State setters are recorded, not applied: a test that needs a different render passes `state` (hook index -> value) and calls
// renderOnce again. Effects are collected and only run when the test asks, so nothing fires on its own.
import React from 'react';

const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

export function renderOnce(component, props, {state = {}} = {}) {
 const sets = [], effects = [];
 let slot = 0, id = 0;
 const refs = [];
 const dispatcher = {
  useState(initial) {
   const at = slot++;
   const value = at in state ? state[at] : typeof initial === 'function' ? initial() : initial;
   return [value, next => {sets.push({hook: at, value: typeof next === 'function' ? next(value) : next});}];
  },
  useReducer(_reducer, initial, init) {slot++; return [init ? init(initial) : initial, () => {}];},
  useRef(initial) {const ref = {current: initial ?? null}; refs.push(ref); return ref;},
  useEffect(fn, deps) {effects.push({fn, deps});},
  useLayoutEffect(fn, deps) {effects.push({fn, deps});},
  useInsertionEffect() {},
  useImperativeHandle() {},
  useMemo: fn => fn(),
  useCallback: fn => fn,
  useId: () => ':t' + id++ + ':',
  useContext: context => context._currentValue,
  useDebugValue() {},
  useTransition: () => [false, fn => fn()],
  useDeferredValue: value => value,
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  use: value => value,
 };
 const previous = internals.H;
 internals.H = dispatcher;
 let tree;
 try {tree = component(props);} finally {internals.H = previous;}
 return {
  tree, sets, refs,
  /** Run every collected effect the way the first commit would; the returned cleanups run when `cleanup()` is called. */
  mount() {const cleanups = effects.map(e => e.fn()).filter(c => typeof c === 'function'); return () => cleanups.forEach(c => c());},
 };
}

/** Every element in a returned tree, descending through children of components too (their own output is not expanded). */
export function elements(node, found = []) {
 if (Array.isArray(node)) {node.forEach(n => elements(n, found)); return found;}
 if (!node || typeof node !== 'object' || !node.props) return found;
 found.push(node);
 elements(node.props.children, found);
 return found;
}

/** A key press as React hands it to a handler: the fields the handlers read, and recorders for what they do. */
export function keyEvent(key, {shiftKey = false, currentTarget = null} = {}) {
 const event = {key, shiftKey, currentTarget, prevented: 0, preventDefault() {event.prevented++;}, stopPropagation() {}};
 return event;
}

/** A focusable stand-in that remembers when it was focused and moves document.activeElement, as a real one would. */
export function focusable(name, extra = {}) {
 const el = {name, focused: 0, focus() {el.focused++; globalThis.document.activeElement = el;}, ...extra};
 return el;
}
