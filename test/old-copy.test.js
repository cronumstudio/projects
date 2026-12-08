/**
 * What a device may still keep of Projects' first versions: the one record of before 0.82
 * (`project`, the last project opened) beside the copy, and the copy of before 0.36 in
 * localStorage (`projects.snapshot`). Neither is drawn, and both go when the person signs out,
 * or only their session goes: a person's projects never stay behind them (copy.js).
 */
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { memoryLocal } from '../public/suite/local.js';

const copy = await import('../public/js/copy.js');

const ANA = { id: 1, display_name: 'Ana' };
const HOUSE = { owner: 1, id: 7, project: { id: 7, name: 'House' }, tasks: [{ id: 41, title: 'Roof' }], dependencies: [] };

/** A device with Ana's copy and the record of before 0.82 beside it. */
async function deviceOfBefore() {
  const device = memoryLocal();
  copy.useLocal(device);
  await device.put(copy.STORE, 'workspace', { owner: 1, user: ANA, users: [ANA], projects: [{ id: 7, name: 'House' }] });
  await device.put(copy.STORE, 'project', HOUSE);
  return device;
}

/** A localStorage with the copy of before 0.36 and a setting of the person's. */
function storageOfBefore() {
  const kept = new Map([['projects.snapshot', JSON.stringify({ ts: 1, user: ANA, projects: [{ id: 7 }] })], ['projects.lang', 'es']]);
  globalThis.localStorage = {
    getItem: (key) => (kept.has(key) ? kept.get(key) : null),
    setItem: (key, value) => { kept.set(key, String(value)); },
    removeItem: (key) => { kept.delete(key); },
  };
  return kept;
}

afterEach(() => { delete globalThis.localStorage; });

test('the record of before 0.82 is not drawn: not at the start, nor when its project opens', async () => {
  await deviceOfBefore();
  const kept = await copy.readCopy();
  assert.equal(kept.user.id, ANA.id, 'the copy is there');
  assert.equal(kept.project, null);
  assert.equal(await copy.readView({ kind: 'project', id: 7 }), null);
});

test('signing out forgets it, and the copy of before 0.36 in localStorage; the person\'s settings stay', async () => {
  const device = await deviceOfBefore();
  const storage = storageOfBefore();
  await copy.forgetCopy();
  assert.equal(await device.get(copy.STORE, 'project'), undefined);
  assert.equal(await device.get(copy.STORE, 'workspace'), undefined);
  assert.equal(storage.has('projects.snapshot'), false);
  assert.equal(storage.get('projects.lang'), 'es');
});

test('a session gone forgets them too, with the changes left unsent still the person\'s', async () => {
  const device = await deviceOfBefore();
  const storage = storageOfBefore();
  await device.put('outbox', 'a-change', { id: 'a-change', method: 'PATCH', path: '/api/tasks/41', body: { title: 'Roof' } });
  await copy.forgetCopy({ keepQueue: true });
  assert.equal(await device.get(copy.STORE, 'project'), undefined);
  assert.equal(storage.has('projects.snapshot'), false);
  assert.equal(await device.count('outbox'), 1, 'the change waits for them');
});
