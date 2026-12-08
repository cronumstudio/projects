/**
 * place.js: where Projects is. On its own, the page's own query and nothing it didn't do before
 * (the view never reaches the address); in a window of Cronum Work, the window's route, given and
 * taken through the shell's `ctx` —a new step of its history when the person opened what it
 * says, written over the last one otherwise—, and a signal that
 * unmount() aborts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

/** A page with what place.js touches of it: the address, the history and the body. */
function page(href = 'https://projects.example/?project=3&task=41&fresh=1') {
  const calls = [];
  const url = new URL(href);
  globalThis.window = {
    location: {
      get href() { return url.href; },
      get search() { return url.search; },
      get pathname() { return url.pathname; },
      reload: () => calls.push(['reload']),
      replace: (to) => calls.push(['replace', to]),
    },
  };
  globalThis.history = { replaceState: (state, title, to) => calls.push(['replaceState', to]) };
  globalThis.document = { body: { name: 'body', querySelector: (selector) => ({ selector, in: 'body' }) } };
  return calls;
}

/** The window's `ctx`, as Cronum Work's shell gives it, keeping what Projects told it. */
function windowCtx(route = '?project=3&task=41') {
  const said = [];
  const listeners = new Set();
  const shell = new AbortController();
  let focused = true;
  const ctx = {
    embedded: true,
    module: 'projects',
    base: '/projects/',
    signal: shell.signal,
    route: () => route,
    navigate: (to, { replace = false } = {}) => { said.push([to, replace]); route = to; },
    onRoute: (fn, { signal } = {}) => {
      listeners.add(fn);
      signal?.addEventListener('abort', () => listeners.delete(fn));
    },
    active: () => focused,
    services: { theme: { current: () => 'dark', set: () => {} } },
  };
  return {
    ctx,
    said,
    listeners,
    shell,
    /** The shell moves the window somewhere (Back, a link from another module). */
    go: (to) => { route = to; for (const fn of [...listeners]) fn(to); },
    blur: () => { focused = false; },
  };
}

/**
 * A window's body, as the shell gives it to mount(): what place.js listens to on it is kept, so a
 * test presses as the browser does —the event handed down through the window (capture), then
 * whatever answers it while it is on its way, then over (`eventPhase` back to 0)—.
 */
function windowBody() {
  const listeners = new Map();
  return {
    listeners,
    querySelector: (selector) => ({ selector, in: 'window' }),
    addEventListener: (type, fn, { capture = false, signal } = {}) => {
      listeners.set(type, { fn, capture });
      signal?.addEventListener('abort', () => listeners.delete(type));
    },
    press(type, answer, { isTrusted = true } = {}) {
      const event = { type, isTrusted, eventPhase: 1 };
      listeners.get(type)?.fn(event);
      event.eventPhase = 2;
      try { answer(); } finally { event.eventPhase = 0; }
    },
  };
}

const { place, placeIn, placeOut, queryOf } = await import('../public/js/place.js');

test('A route\'s query, whatever comes around it', () => {
  assert.equal(String(queryOf('?project=3&task=41')), 'project=3&task=41');
  assert.equal(queryOf('/projects/?project=3#top').get('project'), '3');
  assert.equal(queryOf('https://x.example/?task=9&project=2').get('task'), '9');
  assert.equal(String(queryOf('')), '');
  assert.equal(String(queryOf('list/12')), '');
  assert.equal(String(queryOf(null)), '');
});

test('On its own: the page\'s query and body, the keyboard always, and the view never in the address', () => {
  const calls = page();
  placeIn(document.body, null);
  try {
    assert.equal(place.embedded, false);
    assert.equal(place.root, document.body);
    assert.equal(place.active, true);
    assert.equal(place.services, null, 'no shell, no services (every reader asks with ?.)');
    assert.equal(place.query.get('project'), '3');
    assert.equal(place.part('main').selector, '[data-part="main"]');
    // The view on screen stays the app's state, as it always was.
    place.show('?project=5');
    assert.deepEqual(calls, []);
    // The notice's target taken off the address, without a new entry, the rest kept.
    place.forget(['project', 'task']);
    assert.deepEqual(calls, [['replaceState', '/?fresh=1']]);
    place.reload({ fresh: true });
    assert.match(calls.at(-1)[1], /^\/\?fresh=\d+$/);
    place.reload();
    assert.deepEqual(calls.at(-1), ['reload']);
  } finally { placeOut(); }
});

test('In a window of Cronum Work: the window\'s route, told and taken through the shell', () => {
  const calls = page('https://work.example/w/?w=projects');
  const root = { name: 'window', querySelector: (selector) => ({ selector, in: 'window' }), addEventListener() {} };
  const w = windowCtx('?project=3&task=41&settings=notices');
  placeIn(root, w.ctx);
  try {
    assert.equal(place.embedded, true);
    assert.equal(place.root, root);
    assert.equal(place.part('detail').in, 'window');
    assert.equal(place.services.theme.current(), 'dark');
    assert.equal(place.query.get('settings'), 'notices');

    // Taken off the window's route, never the page's address.
    place.forget(['settings']);
    assert.deepEqual(w.said, [['?project=3&task=41', true]]);
    place.forget(['project', 'task']);
    assert.deepEqual(w.said.at(-1), ['', true]);

    // The view on screen, told once and without a new entry in the history.
    place.show('?project=7');
    place.show('?project=7');
    assert.deepEqual(w.said.slice(2), [['?project=7', true]]);

    // The shell moving the window reaches Projects; the echo of what it said itself doesn't.
    const heard = [];
    place.watch((route) => heard.push(route));
    w.go('?project=7');
    w.go('?project=8&task=2');
    assert.deepEqual(heard, ['?project=8&task=2']);

    // The keyboard is Projects' only while its window has the focus.
    assert.equal(place.active, true);
    w.blur();
    assert.equal(place.active, false);

    // Loading again is the whole page's: the shell's address stays as it is.
    place.reload({ fresh: true });
    assert.deepEqual(calls, [['reload']]);
  } finally { placeOut(); }
  assert.equal(w.listeners.size, 0, 'unmount() takes the route\'s listener away');
});

test('In Cronum Work, what the person opens is a step of the window\'s history; the rest is written over the last one', () => {
  page('https://work.example/');
  const body = windowBody();
  const w = windowCtx('');
  placeIn(body, w.ctx);
  try {
    assert.deepEqual([...body.listeners.keys()].sort(), ['change', 'click', 'keydown', 'pointerup', 'submit', 'touchend']);
    assert.ok([...body.listeners.values()].every((l) => l.capture), 'heard on the way down, before whatever answers it');

    // The start draws its view: written over the route the window had, not a step.
    place.show('?view=next');
    // The person opens a project, a task in it (a bar of the Gantt, tapped) and, by a key, another project.
    body.press('click', () => place.show('?project=3'));
    body.press('pointerup', () => place.show('?project=3&task=41'));
    body.press('keydown', () => place.show('?project=5'));
    // What the server's answer brings once the press is over (the task a notice named, its tasks come).
    place.show('?project=5&task=8');
    assert.deepEqual(w.said, [
      ['?view=next', true], ['?project=3', false], ['?project=3&task=41', false], ['?project=5', false], ['?project=5&task=8', true],
    ]);

    w.said.length = 0;
    // A press made by code is not the person's; nor what is told as Projects' own while one is answered.
    body.press('click', () => place.show('?project=6'), { isTrusted: false });
    body.press('click', () => place.show('?project=7', { step: false }));
    // step(): the person's, though no press is on its way (the kit's Escape, its swipe from the edge).
    assert.equal(place.step(() => { place.show('?project=7&task=2'); return 'answered'; }), 'answered');
    place.show('?project=7&task=3');
    // A search is no place an address opens: nothing is told, the route stays.
    body.press('click', () => place.show(null));
    assert.deepEqual(w.said, [['?project=6', true], ['?project=7', true], ['?project=7&task=2', false], ['?project=7&task=3', true]]);

    // The shell sent the window somewhere itself (a link from another module): told against that one.
    place.arrived('?project=9');
    place.show('?project=9');
    assert.equal(w.said.length, 4, 'already where the shell has it: nothing to tell');
  } finally { placeOut(); }
  assert.equal(body.listeners.size, 0, 'unmount() takes the presses\' listeners away');
});

test('unmount() aborts every listener given the mount\'s signal, and so does the shell', () => {
  page();
  const w = windowCtx();
  placeIn({ querySelector: () => null, addEventListener() {} }, w.ctx);
  const first = place.signal;
  assert.equal(first.aborted, false);
  placeOut();
  assert.equal(first.aborted, true);
  assert.equal(place.signal, undefined);
  assert.equal(place.embedded, false);

  // Mounted again: a new signal. The shell aborting its own one (belt and braces) aborts it too.
  const again = windowCtx();
  placeIn({ querySelector: () => null, addEventListener() {} }, again.ctx);
  const second = place.signal;
  assert.notEqual(second, first);
  again.shell.abort();
  assert.equal(second.aborted, true);
  placeOut();
});

test('Newer code took over the page: Projects asks the shell before importing late', () => {
  page();
  // On its own page there is no shell to ask: never late.
  placeIn({ querySelector: () => null, addEventListener() {} }, null);
  assert.equal(place.lateCode, false);
  placeOut();

  // A shell from before lateCode(): not late either.
  const old = windowCtx();
  placeIn({ querySelector: () => null, addEventListener() {} }, old.ctx);
  assert.equal(place.lateCode, false);
  placeOut();

  // The shell says what it knows, each time it is asked.
  let late = false;
  const w = windowCtx();
  w.ctx.lateCode = () => late;
  placeIn({ querySelector: () => null, addEventListener() {} }, w.ctx);
  try {
    assert.equal(place.lateCode, false);
    late = true;
    assert.equal(place.lateCode, true);
  } finally { placeOut(); }
  assert.equal(place.lateCode, false, 'unmounted: no shell to ask');
});
