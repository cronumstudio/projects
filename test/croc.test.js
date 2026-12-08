/**
 * "Do it with Croc" (croc.js, 0.100.0): the way into Croc from the details of a real task in
 * Cronum Work. The row is built here with a page's nodes faked in memory and the host's answer of
 * its modules given by the test; no browser runs. It must only exist for an open task with no
 * parts of its own, in Cronum Work, for whoever uses Croc; it asks the host nothing anywhere else;
 * and pressing it opens Croc on the task the way the kit opens another module's item, in a window
 * of Work's shell or in a frame of its split view.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => readFileSync(path.join(ROOT, ...parts), 'utf8');
const REGISTRY = Symbol.for('cronum.work');

/* ------------------------------- a faked page ------------------------------ */

/** The part of a DOM node the kit's el() and the row touch. */
class FakeNode {
  constructor(tag) {
    this.tag = tag;
    this.attrs = new Map();
    this.children = [];
    this.listeners = new Map();
    this.style = { setProperty() {} };
    this.classList = { add() {}, remove() {}, toggle() {} };
    this.dataset = {};
  }

  setAttribute(name, value) { this.attrs.set(name, String(value)); }

  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }

  /** Like a real element, `hidden` is the attribute. */
  get hidden() { return this.attrs.has('hidden'); }

  set hidden(on) { if (on) this.attrs.set('hidden', ''); else this.attrs.delete('hidden'); }

  append(...kids) { this.children.push(...kids); }

  remove() {}

  addEventListener(type, fn) { this.listeners.set(type, fn); }

  set textContent(text) { this.children = [String(text)]; }

  get textContent() { return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); }

  /** Presses it as a person would; → the event, to see whether the page took it. */
  press(init = {}) {
    const ev = {
      button: 0, defaultPrevented: false, currentTarget: this, ...init,
      preventDefault() { this.defaultPrevented = true; },
    };
    this.listeners.get('click')?.(ev);
    return ev;
  }
}

/** A frame of Work's split view: its parent window hears `kit:open` and may take it. */
const heard = [];
let takes = false;
const parentWindow = {
  location: { origin: 'https://work.example', href: 'https://work.example/', pathname: '/' },
  CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init.detail; } },
  dispatchEvent(ev) { heard.push(ev); if (takes) ev.detail.handled = true; return true; },
};
const frameWindow = {
  top: parentWindow,
  parent: parentWindow,
  location: { origin: 'https://work.example', href: 'https://work.example/projects/', pathname: '/projects/' },
};
frameWindow.self = frameWindow;
// Before the kit loads: it decides whether it is in a frame (base.js FRAMED) when it is imported.
globalThis.window = frameWindow;
globalThis.document = {
  createElement: (tag) => new FakeNode(tag),
  createTextNode: (text) => String(text),
  querySelector: () => null,
  body: new FakeNode('body'),
};

const { crocOf, crocTask, crocAddress, crocRow } = await import('../public/js/croc.js');
const { loadLanguage, t } = await import('../public/suite/i18n.js');

/* ---------------------------------- helpers -------------------------------- */

/** The host's answer of its modules, as host.js gives it (`/api/modules`). */
const answer = ({ croc = 'on', others = true } = {}) => ({
  host: { name: 'Cronum Work' },
  modules: [
    ...(others ? [
      { mount: 'tasks', path: '/tasks/', name: 'Tasks', icon: '/tasks/icons/favicon.svg?v=2', active: true },
      { mount: 'projects', path: '/projects/', name: 'Projects', icon: '/projects/icons/favicon.svg?v=2', active: true },
    ] : []),
    ...(croc === 'none' ? [] : [{
      mount: 'croc', path: '/croc/', name: 'Croc', icon: '/croc/icons/favicon.svg?v=1', active: croc === 'on',
    }]),
  ],
});

/** A `modules` that answers like hostModules() and counts the times it was asked. */
function host(found) {
  const asked = { n: 0 };
  const modules = () => {
    asked.n += 1;
    return found instanceof Error ? Promise.reject(found) : Promise.resolve({ status: 200, answer: found });
  };
  return { modules, asked };
}

const task = (extra = {}) => ({ id: 41, title: 'Write the report', status: 'todo', has_children: false, ...extra });
const IN_WORK = '/projects/';

/* ------------------------------- which tasks ------------------------------- */

test('Only an open task with no parts of its own is one to finish with Croc', () => {
  assert.equal(crocTask(task()), true);
  assert.equal(crocTask(task({ status: 'doing' })), true);
  assert.equal(crocTask(task({ status: 'waiting' })), true);
  assert.equal(crocTask(task({ is_milestone: true })), true);
  assert.equal(crocTask(task({ status: 'done' })), false);
  assert.equal(crocTask(task({ has_children: true })), false, 'a phase is not something you sit down and finish');
  assert.equal(crocTask(task({ id: 'tmp-3f9' })), false, 'made without a signal: the server has no id to give Croc yet');
  assert.equal(crocTask(null), false);
});

test('Croc is there only when the host lists it and this person has it on', () => {
  assert.deepEqual(crocOf(answer()), { path: '/croc/', icon: '/croc/icons/favicon.svg?v=1' });
  assert.equal(crocOf(answer({ croc: 'off' })), null);
  assert.equal(crocOf(answer({ croc: 'none' })), null);
  assert.equal(crocOf({ modules: [] }), null);
  assert.equal(crocOf(null), null, 'the host did not answer');
  assert.deepEqual(crocOf({ modules: [{ mount: 'croc', active: true }] }), { path: '/croc/', icon: '/croc/icons/favicon.svg' });
});

test('The address is Croc on the task, by its real id', () => {
  assert.equal(crocAddress({ path: '/croc/' }, task({ id: 41 })), '/croc/?task=projects:41');
  assert.equal(crocAddress({ path: '/croc/' }, task({ id: 7 })), '/croc/?task=projects:7');
});

/* ---------------------------------- the row -------------------------------- */

test('In Cronum Work, for whoever uses Croc, the row has Croc\'s icon and goes to the task', async () => {
  const { modules, asked } = host(answer());
  const row = crocRow(task(), { base: IN_WORK, modules });
  assert.ok(row.element.hidden, 'hidden until the host has said');
  await row.ready;
  assert.equal(asked.n, 1);
  assert.equal(row.element.tag, 'a');
  assert.ok(!row.element.hidden);
  assert.equal(row.element.getAttribute('href'), '/croc/?task=projects:41');
  assert.match(row.element.getAttribute('class'), /\bkit-btn kit-btn--quiet\b/, 'a quiet button of the kit, like the ones around it');
  const [icon, label] = row.element.children;
  assert.equal(icon.tag, 'img');
  assert.equal(icon.getAttribute('src'), '/croc/icons/favicon.svg?v=1');
  assert.equal(icon.getAttribute('alt'), '', 'the label says it; the icon is decoration');
  assert.equal(icon.getAttribute('width'), '18');
  assert.equal(icon.getAttribute('height'), '18');
  assert.equal(label, t('detail.doWithCroc'));
});

test('With Croc off for them, or no Croc in the host, nothing shows', async () => {
  for (const found of [answer({ croc: 'off' }), answer({ croc: 'none' }), answer({ croc: 'none', others: false }), null]) {
    const row = crocRow(task(), { base: IN_WORK, modules: host(found).modules });
    await row.ready;
    assert.ok(row.element.hidden, JSON.stringify(found));
    assert.equal(row.element.getAttribute('href'), null);
    assert.equal(row.element.children[0].getAttribute('src'), null, 'its icon is never asked for');
  }
});

test('Without the host\'s answer (no signal), nothing shows and nothing breaks', async () => {
  const row = crocRow(task(), { base: IN_WORK, modules: host(new TypeError('Failed to fetch')).modules });
  await row.ready;
  assert.ok(row.element.hidden);
});

test('An app on its own never shows it and never asks the host anything', () => {
  const { modules, asked } = host(answer());
  assert.equal(crocRow(task(), { base: '/', modules }), null);
  assert.equal(asked.n, 0);
});

test('A task that is not one to finish makes no row and asks nothing', () => {
  const { modules, asked } = host(answer());
  for (const t of [task({ status: 'done' }), task({ has_children: true }), task({ id: 'tmp-1' }), null]) {
    assert.equal(crocRow(t, { base: IN_WORK, modules }), null);
  }
  assert.equal(asked.n, 0);
});

test('Each language says it its own way', async () => {
  const texts = {
    en: 'Do it with Croc', es: 'Hacer con Croc', fr: 'Faire avec Croc', de: 'Mit Croc erledigen', it: 'Fallo con Croc',
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const lang = /\/i18n\/(\w+)\.json/.exec(url)[1];
    return { ok: true, status: 200, json: async () => JSON.parse(read('public', 'i18n', `${lang}.json`)) };
  };
  try {
    for (const [lang, text] of Object.entries(texts)) {
      await loadLanguage(lang, { remember: false });
      const row = crocRow(task(), { base: IN_WORK, modules: host(answer()).modules });
      assert.equal(row.element.children[1], text, lang);
      assert.equal(JSON.parse(read('public', 'i18n', `${lang}.json`))['detail.doWithCroc'], text, lang);
    }
  } finally {
    globalThis.fetch = realFetch;
    await loadLanguage('en', { remember: false }).catch(() => {});
  }
});

/* --------------------------------- pressing it ------------------------------- */

async function shown() {
  const row = crocRow(task({ id: 41 }), { base: IN_WORK, modules: host(answer()).modules });
  await row.ready;
  return row.element;
}

test('In a window of Work\'s shell it opens Croc there, from Projects, and the page stays', async () => {
  const opened = [];
  document[REGISTRY] = { open: (url, options) => { opened.push([url, options]); return true; } };
  heard.length = 0;
  try {
    const ev = (await shown()).press();
    assert.deepEqual(opened, [['/croc/?task=projects:41', { from: 'projects' }]]);
    assert.ok(ev.defaultPrevented, 'the shell took it: the browser does not follow the link');
    assert.equal(heard.length, 0);
  } finally {
    delete document[REGISTRY];
  }
});

test('A window the shell cannot open goes to Croc as a page', async () => {
  const gone = [];
  window.location.assign = (url) => gone.push(url);
  document[REGISTRY] = { open: () => false };
  try {
    (await shown()).press();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(gone, ['/croc/?task=projects:41']);
  } finally {
    delete document[REGISTRY];
    delete window.location.assign;
  }
});

test('In a frame of the split view it asks the view to open Croc in its section', async () => {
  heard.length = 0;
  takes = true;
  const ev = (await shown()).press();
  assert.equal(heard.length, 1);
  assert.equal(heard[0].type, 'kit:open');
  assert.equal(heard[0].detail.url, '/croc/?task=projects:41');
  assert.equal(heard[0].detail.mount, 'croc');
  assert.ok(ev.defaultPrevented, 'the view took it');
});

test('If no section takes it, or a key is held, it is a link like any other', async () => {
  heard.length = 0;
  takes = false;
  assert.equal((await shown()).press().defaultPrevented, false);
  assert.equal(heard.length, 1);
  heard.length = 0;
  takes = true;
  for (const held of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) {
    assert.equal((await shown()).press(held).defaultPrevented, false, JSON.stringify(held));
  }
  assert.equal(heard.length, 0, 'the browser\'s own gesture: the view is not asked');
});

/* --------------------------------- in the code ------------------------------- */

test('The details draw it at the foot, the last thing of their body, and no row of a list ever has it', () => {
  const views = read('public', 'js', 'views.js');
  const detail = views.slice(views.indexOf('export function renderDetail()'), views.indexOf('/* ---------------------------------- when'));
  const [deps, croc, head] = ['dependenciesBlock(task, editable)', 'crocRow(task)', 'frame()?.head({'].map((s) => detail.indexOf(s));
  assert.ok(deps > 0 && croc > deps && head > croc, `${deps} < ${croc} < ${head}`);
  // Since 0.105.0 Delete is in the head's «…» (rule 5 of the kit's web-kit.md): nothing follows Croc in the body.
  assert.doesNotMatch(detail.slice(croc, head), /body\.append|detail\.deleteTask/);
  assert.match(detail.slice(head), /actions: mayEditTask\(task\) \? detailMenu\(task\) : \[\],/);
  assert.equal(views.split('crocRow(').length - 1, 1, 'only the details');
  for (const file of ['gantt.js', 'dashboard.js', 'overview.js', 'tree-model.js']) {
    assert.doesNotMatch(read('public', 'js', file), /croc/i, file);
  }
});

test('Projects writes no path of Croc: the host says where it is and what its icon is', () => {
  const code = read('public', 'js', 'croc.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /['"`]\/croc/);
  assert.match(code, /hostModules/);
});

test('The worker keeps the new file in its shell and its version went up', () => {
  const worker = read('public', 'sw.js');
  assert.match(worker, /'js\/croc\.js'/);
  assert.match(worker, /version: 'projects-v(\d+)'/);
  assert.ok(Number(/version: 'projects-v(\d+)'/.exec(worker)[1]) >= 20);
});
