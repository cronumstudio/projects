/**
 * One way to each thing: what was written twice is written once —
 * the day a server's stamp falls on, for the trash and the public page (labels.js dayOfStamp), and
 * the tree's arithmetic, for the drag and the task's «Where it goes» (tree-model.js)—, and the API
 * client lists only routes something calls: the changes that may wait for the signal name their
 * routes as the queue sends them (store.js), and a second list of the same routes could only part
 * ways with it. Read on the modules and their code; no browser runs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const JS = new URL('../public/js/', import.meta.url);
const read = (file) => readFileSync(new URL(file, JS), 'utf8');

const { dayOfStamp } = await import('../public/js/labels.js');

/** A day this year, as the person's device writes it. */
const thisYear = new Date().getFullYear();

test('A server\'s stamp is the day it was where the person is, as the trash and the public page say it', () => {
  const local = (y, m, d, h) => new Date(Date.UTC(y, m - 1, d, h));
  // SQLite's own format is in UTC: its day is the local one, whatever the device's zone.
  const at = local(thisYear, 3, 14, 12);
  const sqlite = `${thisYear}-03-14 12:00:00`;
  assert.equal(dayOfStamp(sqlite), dayOfStamp(at.toISOString()), 'SQLite\'s and ISO\'s are the same moment');
  assert.match(dayOfStamp(sqlite), /14/);
  assert.doesNotMatch(dayOfStamp(sqlite), new RegExp(String(thisYear)), 'no year when it is this one');
  assert.match(dayOfStamp('2019-03-14 12:00:00'), /2019/, 'the year when it isn\'t');
  assert.equal(dayOfStamp(null), '');
  assert.equal(dayOfStamp('not a date'), '');
});

test('The trash and the public page take it from labels.js; neither has its own', () => {
  const modals = read('modals.js');
  const page = read('shared-page.js');
  assert.match(modals, /import \{ dayOfStamp \} from '\.\/labels\.js';/);
  assert.match(page, /import \{ dayOfStamp \} from '\.\/labels\.js';/);
  assert.doesNotMatch(modals, /function thrownOn|replace\(' ', 'T'\)/);
  assert.doesNotMatch(page, /function dayOfStamp|replace\(' ', 'T'\)/);
  // The public page needs nothing of the app: labels.js reaches only the kit's catalogs.
  assert.deepEqual([...read('labels.js').matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]), ['../suite/i18n.js']);
});

test('«Where it goes» in a task\'s panel counts the tree as the drag does', () => {
  const views = read('views.js');
  assert.match(views, /import \{ depthBelow, descendantsOf \} from '\.\/tree-model\.js';/);
  assert.doesNotMatch(views, /function (depthBelow|descendantsOf)\(/);
  assert.match(views, /descendantsOf\(state\.tasks, task\.id\)/);
  assert.match(views, /depthBelow\(state\.tasks, task\.id\)/);
});

test('Every route the API client lists is called from somewhere', async () => {
  const { API } = await import('../public/js/api.js');
  // The app's modules, and those of the import from other apps (public/js/import/).
  const code = [
    ...readdirSync(JS).filter((f) => f.endsWith('.js') && f !== 'api.js'),
    ...readdirSync(new URL('import/', JS)).filter((f) => f.endsWith('.js')).map((f) => `import/${f}`),
  ].map(read).join('\n');
  const unused = Object.keys(API).filter((name) => !new RegExp(`\\bAPI\\.${name}\\b`).test(code));
  assert.deepEqual(unused, []);
  // The project dialog gives createProject only what it sends: each change's key is the queue's.
  assert.match(read('modals.js'), /else await createProject\(data\);/);
});
