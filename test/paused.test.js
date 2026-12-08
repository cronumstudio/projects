/**
 * Put away in Cronum Work (paused), Projects reads nothing for its live notices: the shell keeps
 * this device's copy up to date meanwhile (fresh.js), and reading here too was each request twice,
 * a phone's data included. What the notices named is noted and read once on resume. What a
 * batch of notices asks to read is the store's (readsFor), checked here;
 * the waiting is main.js's, which needs a page, and is read on its code. No browser runs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const inert = () => ({
  append() {}, remove() {}, setAttribute() {}, addEventListener() {}, appendChild() {},
  style: { setProperty() {} }, dataset: {}, classList: { add() {}, remove() {}, toggle() {} },
});
globalThis.document ??= { querySelector: () => null, createElement: inert, createTextNode: inert, body: inert() };

globalThis.fetch = async (url, { method = 'GET', body } = {}) => {
  const json = (status, data) => ({ ok: status < 400, status, json: async () => data });
  if (method === 'PATCH') return json(200, { id: 11, ...JSON.parse(body) });
  return json(200, { project: { id: 1 }, tasks: [{ id: 11, project_id: 1 }], dependencies: [] });
};

const store = await import('../public/js/store.js');
const sync = await import('../public/js/sync.js');
sync.openSync({});
sync.syncReady();
const { state, readsFor } = store;

const change = (projectId, by = 2) => ({ event: 'change', data: { type: 'change', project_id: projectId, by } });

test('A notice of the project on screen asks for its view; another project\'s, nothing', () => {
  Object.assign(state, { user: { id: 1 }, view: { kind: 'project', id: 1 } });
  assert.deepEqual(readsFor([change(1)]), { view: true, workspace: false, links: [] });
  assert.deepEqual(readsFor([change(7)]), { view: false, workspace: false, links: [] });
  state.view = { kind: 'next' };
  assert.equal(readsFor([change(7)]).view, true, '«Next» shows every project');
});

test('A place offered, accepted or taken away asks for the workspace; a link, for its Linked row', () => {
  Object.assign(state, { user: { id: 1 }, view: { kind: 'project', id: 1 } });
  const member = { event: 'change', data: { type: 'member', project_id: 3 } };
  assert.equal(readsFor([member]).workspace, true);
  const link = { event: 'links', data: { ref: 'projects:task:11' } };
  assert.deepEqual(readsFor([link]), { view: false, workspace: false, links: [link] });
});

test('The echo of a change made here is let go, and asked even when nothing is read now', async () => {
  Object.assign(state, {
    user: { id: 1 }, view: { kind: 'project', id: 1 }, project: { id: 1 },
    tasks: [{ id: 11, project_id: 1, title: 'Part' }], dependencies: [], groups: [],
  });
  await store.updateTask(11, { title: 'Renamed' });
  assert.equal(readsFor([change(1, 1)]).view, false, 'this tab\'s own echo');
  assert.equal(readsFor([change(1, 1)]).view, true, 'the next one is news');
});

/* ------------------------------ on the code ------------------------------ */

const main = readFileSync(new URL('../public/js/main.js', import.meta.url), 'utf8');
/** A function's text, up to the brace that closes it at the start of a line. */
const body = (name) => {
  const at = main.search(new RegExp(`^(?:export )?(?:async )?function ${name}\\(`, 'm'));
  assert.ok(at >= 0, name);
  const rest = main.slice(at);
  return rest.slice(0, rest.search(/^\}$/m));
};

test('Paused, a notice only notes what it named; every read waits behind that', () => {
  const read = body('readAgain');
  const waiting = read.indexOf('if (paused) {');
  assert.ok(waiting >= 0);
  const noted = read.slice(waiting, read.indexOf('return;', waiting));
  assert.doesNotMatch(noted, /loadView|loadWorkspace|retry|refreshLinks/, 'nothing is read while it is put away');
  for (const what of ['view', 'workspace', 'all']) assert.match(noted, new RegExp(`missed\\.${what} \\|\\|= ${what};`));
  for (const reading of ['loadView(', 'loadWorkspace(', 'retry(', 'refreshLinks(']) {
    assert.ok(read.indexOf(reading) > waiting, `${reading} comes after the waiting`);
  }
});

test('Every notice, a channel back after a cut and the signal back go through it', () => {
  const channel = body('connectChannel');
  assert.match(channel, /onChange: \(events\) => readAgain\(readsFor\(events\)\),/);
  assert.match(channel, /onResync: \(\) => readAgain\(\{ all: true \}\),/);
  assert.doesNotMatch(channel, /loadView\(|retry\(/, 'no read of its own');
  assert.match(main, /window\.addEventListener\('online', \(\) => \{\s*checkSignal\(\);\s*if \(state\.user\) readAgain\(\{ all: true \}\);/);
  assert.match(main, /else if \(state\.user\) readAgain\(\{ all: true \}\);/, 'the queue\'s probe finding the signal back');
});

test('resume() reads once what was missed, after drawing what was deferred', () => {
  const resume = main.slice(main.indexOf('resume: () => {'), main.indexOf('open: (route) =>'));
  assert.ok(resume.indexOf('render(zones);') > 0 && resume.indexOf('catchUp();') > resume.indexOf('render(zones);'));
  const catchUp = body('catchUp');
  assert.match(catchUp, /missed\.links\.splice\(0\)/);
  assert.match(catchUp, /Object\.assign\(missed, \{ view: false, workspace: false, all: false \}\);/, 'read once, not on every resume');
  assert.match(catchUp, /readAgain\(was\);/);
});
