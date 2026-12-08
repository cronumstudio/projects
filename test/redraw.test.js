/**
 * Projects draws the view again only when it may look different: an
 * answer that says what is drawn (the page back into sight, a live notice, the server after the
 * device's copy at the start) draws nothing, and coming back to its window (resume) draws the view
 * again only with something deferred, or its width or the day changed. The Gantt was rebuilt whole
 * each time. The store with the API answered here; main.js needs a page, so it is read on the code.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { memoryLocal } from '../public/suite/local.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const inert = () => ({
  append() {}, remove() {}, setAttribute() {}, addEventListener() {}, appendChild() {},
  style: { setProperty() {} }, dataset: {}, classList: { add() {}, remove() {}, toggle() {} },
});
globalThis.document = { querySelector: () => null, createElement: inert, createTextNode: inert, body: inert() };

const copy = await import('../public/js/copy.js');
copy.useLocal(memoryLocal());

let tasks = [{ id: 1, project_id: 7, name: 'One', start_date: '2026-11-02', end_date: '2026-11-06' }];
globalThis.fetch = async (url) => {
  const json = (status, data) => ({ ok: status < 400, status, json: async () => data });
  if (String(url) === '/api/projects/7/tasks') {
    return json(200, { project: { id: 7, name: 'Seven' }, tasks: tasks.map((t) => ({ ...t })), dependencies: [] });
  }
  return json(404, { error: 'not_found' });
};

const store = await import('../public/js/store.js');
const { state } = store;
const zones = [];
store.subscribe((dirty) => zones.push([...dirty].sort().join(',')));

test('an answer that says what is drawn draws nothing; one that says something else, or a load after a change made here, draws', async () => {
  state.view = { kind: 'project', id: 7 };
  await store.loadView({ quiet: true });
  assert.deepEqual(zones, ['detail,main']);

  zones.length = 0;
  await store.loadView({ quiet: true, ifChanged: true });
  assert.deepEqual(zones, [], 'the same answer: nothing drawn');

  tasks = [...tasks, { id: 2, project_id: 7, name: 'Two', start_date: '2026-11-09', end_date: '2026-11-10' }];
  await store.loadView({ quiet: true, ifChanged: true });
  assert.deepEqual(zones, ['detail,main'], 'another answer: drawn');
  assert.equal(state.tasks.length, 2);

  zones.length = 0;
  await store.loadView({ quiet: true });
  assert.deepEqual(zones, ['detail,main'], 'without ifChanged (after a change made here): drawn, as always');

  // Not quiet, the view showed it loading: it is drawn again.
  zones.length = 0;
  await store.loadView({ ifChanged: true });
  assert.deepEqual(zones, ['main', 'detail,main']);
});

test('the page back into sight, a live notice and the start after the copy ask with ifChanged; resume draws the view only when it may look different', () => {
  const main = readFileSync(path.join(ROOT, 'public', 'js', 'main.js'), 'utf8');
  assert.equal(main.match(/loadView\(\{ quiet: true, ifChanged: true \}\)/g)?.length, 3);
  const resume = main.slice(main.indexOf('resume: () => {'), main.indexOf('open: (route) => openRoute(route)'));
  assert.ok(!/'main'\]\)/.test(resume), 'main is not always among the zones');
  assert.match(resume, /if \(drawnFor !== drawingFor\(\)\) zones\.add\('main'\)/);
  assert.match(main, /renderMain\(\);\n\s+drawnFor = drawingFor\(\);/, 'what it was drawn for is noted when it is drawn');
  assert.match(main, /const drawingFor = \(\) => .*getBoundingClientRect.*innerWidth.*today\(\)/, 'its width and the day');
});
