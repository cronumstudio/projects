/**
 * Imports one browser module with the page's globals replaced by spies, and prints every call,
 * construction and assignment made through them while it loaded (mount-rules.test.js): a module
 * Cronum Work's shell imports must do nothing until it is mounted. Reading is allowed (the kit
 * reads the user agent, for instance); listening, waiting, fetching or writing is not.
 *
 *   node --import ./server/suite/tools/web-resolve.mjs test/import-probe.mjs public/js/main.js
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const seen = [];
const spy = (name) => new Proxy(function page() {}, {
  get(_, key) {
    if (key === Symbol.toPrimitive) return () => '';
    if (typeof key !== 'string') return undefined;
    return spy(`${name}.${key}`);
  },
  set(_, key) {
    seen.push(`${name}.${String(key)} =`);
    return true;
  },
  apply() {
    seen.push(`${name}()`);
    return spy(`${name}()`);
  },
  construct() {
    seen.push(`new ${name}`);
    return spy(`new ${name}`);
  },
});
const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

for (const name of ['window', 'document', 'navigator', 'location', 'history', 'localStorage', 'sessionStorage',
  'matchMedia', 'EventSource', 'ResizeObserver', 'MutationObserver', 'IntersectionObserver', 'indexedDB', 'caches']) {
  define(name, spy(name));
}
for (const name of ['setTimeout', 'setInterval', 'requestAnimationFrame', 'requestIdleCallback',
  'fetch', 'addEventListener', 'dispatchEvent']) {
  define(name, () => { seen.push(`${name}()`); });
}

await import(pathToFileURL(path.resolve(process.argv[2])).href);
console.log(JSON.stringify(seen));
