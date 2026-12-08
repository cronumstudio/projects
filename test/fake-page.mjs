/**
 * A page for mounting Projects for real under node:test: the kit's fake DOM with the few pieces
 * of a page Projects' frame and views use beyond it (as someone-else.test.js has them), a
 * navigator a test may change, a localStorage in memory, and the person's press as the browser
 * gives it. Installed once per test file, before main.js is imported.
 */
import assert from 'node:assert/strict';
import { installFakeDom, FakeElement, FakeEventTarget } from '../server/suite/test/fake-dom.js';

export { FakeElement };

/** → { document, stored, navigator }: `navigator` is the object the page reads, to change at will. */
export function installPage() {
  const document = installFakeDom();
  document.visibilityState = 'visible';
  Object.defineProperty(FakeElement.prototype, 'classList', {
    get() {
      const names = () => (this.getAttribute('class') || '').split(/\s+/).filter(Boolean);
      const set = (list) => this.setAttribute('class', [...new Set(list)].join(' '));
      return {
        add: (...more) => set([...names(), ...more]),
        remove: (...less) => set(names().filter((name) => !less.includes(name))),
        toggle: (name, force) => {
          const on = force ?? !names().includes(name);
          set(on ? [...names(), name] : names().filter((other) => other !== name));
          return on;
        },
        contains: (name) => names().includes(name),
      };
    },
  });
  // A project's colour is a custom property (`--project-color`), set as a browser's style sets it.
  Object.defineProperty(FakeElement.prototype, 'style', {
    get() {
      return (this._style ||= { setProperty(name, value) { this[name] = value; }, removeProperty(name) { delete this[name]; } });
    },
    set(value) { this._style = value; },
  });
  FakeElement.prototype.before = function before(...nodes) {
    for (const node of nodes) {
      this.parentNode.append(node);
      const siblings = this.parentNode.childNodes;
      siblings.splice(siblings.indexOf(this), 0, siblings.pop());
    }
  };
  // Selectors of more than one step: `:scope > a`, `a b`, and lists of them.
  const findAll = FakeElement.prototype.querySelectorAll;
  const isA = (node, simple) => findAll.call({ all: () => [node] }, simple).length > 0;
  FakeElement.prototype.querySelectorAll = function querySelectorAll(selector) {
    if (selector.includes(',')) {
      const found = new Set(selector.split(',').flatMap((part) => this.querySelectorAll(part.trim())));
      return this.all().filter((node) => found.has(node));
    }
    const scoped = /^:scope > (.+)$/.exec(selector.trim());
    if (scoped) return this.children.filter((child) => isA(child, scoped[1]));
    const [first, ...rest] = selector.trim().split(/\s+/);
    let nodes = findAll.call(this, first);
    for (const step of rest) nodes = [...new Set(nodes.flatMap((node) => node.all().filter((below) => isA(below, step))))];
    return nodes;
  };
  globalThis.window = new FakeEventTarget();
  globalThis.CustomEvent = class CustomEvent { constructor(type, options) { this.type = type; this.detail = options?.detail; } };
  globalThis.ResizeObserver = class ResizeObserver { observe() {} unobserve() {} disconnect() {} };
  globalThis.getComputedStyle = () => ({ display: 'block', overflowY: 'visible', getPropertyValue: () => '' });
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
  const navigator = { onLine: true, userAgent: 'Mozilla/5.0' };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, get: () => navigator });
  const stored = new Map();
  globalThis.localStorage = {
    getItem: (key) => (stored.has(key) ? stored.get(key) : null),
    setItem: (key, value) => stored.set(key, String(value)),
    removeItem: (key) => stored.delete(key),
  };
  return { document, stored, navigator };
}

/**
 * The person presses `node`, inside `root` (Projects' window): the event is handed down through
 * the window (capture), reaches `node`, and is over (`eventPhase` back to 0), as a browser does it.
 */
export function press(root, node, type = 'click') {
  assert.ok(node, 'something to press');
  const event = { type, isTrusted: true, eventPhase: 1, target: node };
  for (const fn of [...(root.listeners[type] || [])]) fn(event);
  event.eventPhase = 2;
  try {
    node.dispatch(type, { target: node, stopPropagation() {}, preventDefault() {} });
  } finally {
    event.eventPhase = 0;
  }
}

/** Long enough for what a start or a press sets going (the network answered here) to land. */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
