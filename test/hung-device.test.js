/**
 * An IndexedDB that never opens (an upgrade another tab blocks, a browser's bug). Projects gave up
 * on reading its copy after a moment, but the start then waited for good to keep the workspace the
 * server gave (copy.js keepWorkspace), with nothing on screen. The device's store now opens with the
 * kit's patience (local.js deviceLocal): the start goes on as if the device kept nothing, and draws
 * what the server says.
 *
 * Projects is mounted for real in a window of Cronum Work, in the kit's fake DOM (fake-page.mjs);
 * the network is answered here. The texts are their keys.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { installPage, settle, FakeElement } from './fake-page.mjs';

installPage();

const ANA = { id: 1, display_name: 'Ana', prefs: {} };

globalThis.fetch = async (url) => {
  const path = String(url);
  const json = (status, data) => ({ ok: status < 400, status, json: async () => data });
  if (path === '/api/bootstrap') {
    return json(200, {
      user: ANA, users: [], offers: [],
      // Two, so the start opens «Next» (with one it goes straight into it).
      projects: [3, 4].map((id) => ({ id, name: 'SERVERS-PROJECT', status: 'active', my_role: 'owner', is_mine: true, owner_id: 1, members: [] })),
    });
  }
  if (path.startsWith('/api/next')) return json(200, { groups: [] });
  if (path === '/api/projects?archived=1') return json(200, []);
  if (path === '/api/push/config') return json(200, { enabled: false });
  if (path === '/version') return json(200, { version: 'test' });
  return json(404, { error: 'not_found' });
};

// Asked to open, it never answers: no success, no error, no `blocked`.
let opens = 0;
globalThis.indexedDB = { open: () => { opens += 1; return {}; } };

const copy = await import('../public/js/copy.js');
const { state } = await import('../public/js/store.js');
const main = await import('../public/js/main.js');

test.after(() => { delete globalThis.indexedDB; });

test('a device that never opens: the server’s projects are drawn after the kit’s patience, not waited for good', async () => {
  // The store Projects opens itself (copy.js device), as on a page.
  copy.useLocal(null);
  const root = new FakeElement('div');
  const at = Date.now();
  let handle = null;
  // Answered once the start is done: waited for here no longer than the test's patience.
  main.mount(root, {
    embedded: true, module: 'projects', base: '/projects/', signal: new AbortController().signal,
    route: () => '', navigate() {}, onRoute() {}, active: () => true,
    services: { user: () => ANA, language: { current: () => 'es', onChange() {} }, theme: { current: () => 'light', set() {} } },
  }).then((mounted) => { handle = mounted; });
  while (!handle && Date.now() - at < 10000) await settle();
  const took = Date.now() - at;
  try {
    assert.ok(handle, `the start ended (${took} ms)`);
    assert.match(root.textContent, /SERVERS-PROJECT/, 'what the server gives, drawn');
    assert.equal(state.user?.id, ANA.id);
    assert.ok(took < 6000, `in a few seconds (${took} ms)`);
    assert.equal(opens, 1, 'one open asked, still waited for behind the page');
  } finally {
    handle?.unmount();
  }
});
