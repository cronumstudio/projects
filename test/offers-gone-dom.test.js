/**
 * A place offered in a project that is gone meanwhile, and offers without signal (a card
 * stayed in the sidebar after its project was deleted, and pressing Accept only said "That
 * invitation is no longer there" (`errors.no_pending_invitation`), the card still there).
 *
 *   A. Accepting or declining one that is gone (404) takes its card off the sidebar at once and says
 *      the kit's sentence; the offers are asked for again.
 *   C. Without signal the cards stay in sight, their buttons greyed out, with one line saying why,
 *      and pressing does nothing; back online the offers are asked for again and the buttons work.
 *
 * Projects is mounted for real in a window of Cronum Work, in the kit's fake DOM (fake-page.mjs);
 * the network is answered here. The texts are their keys.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryLocal } from '../public/suite/local.js';
import { installPage, press, settle, FakeElement } from './fake-page.mjs';

const { navigator } = installPage();

/* ------------------------------- the server ------------------------------ */

const ANA = { id: 1, display_name: 'Ana', prefs: {} };
const OFFER = {
  id: 7, name: 'Casa', icon: '🏠', color: '#3b82f6', role: 'member', offered_at: '2026-11-17 09:00:00',
  from: { id: 2, display_name: 'Bea', avatar_color: '#888' },
};

/** What the server has: the offers it gives, and every request it got. */
const server = { offers: [], asked: [] };

globalThis.fetch = async (url, init = {}) => {
  const path = String(url);
  server.asked.push(`${init.method || 'GET'} ${path}`);
  const json = (status, data) => ({ ok: status < 400, status, json: async () => data });
  if (path === '/api/bootstrap') return json(200, { user: ANA, users: [], projects: [], offers: server.offers });
  if (path.startsWith('/api/next')) return json(200, { groups: [] });
  if (path === '/api/projects?archived=1') return json(200, []);
  if (path === '/api/push/config') return json(200, { enabled: false });
  if (path === '/version') return json(200, { version: 'test' });
  if (path === '/api/project-sharing') {
    return json(200, {
      mine: [],
      with_me: server.offers.map((o) => ({ ...o, owner: { name: 'Bea' }, accepted: false })),
    });
  }
  // The offer is gone: its project deleted, or the offer taken back.
  if (/^\/api\/projects\/7\/(accept|decline)$/.test(path)) return json(404, { error: 'no_pending_invitation' });
  return json(404, { error: 'not_found' });
};

const copy = await import('../public/js/copy.js');
const { state } = await import('../public/js/store.js');
const main = await import('../public/js/main.js');

async function mounted(offers = [OFFER]) {
  copy.useLocal(memoryLocal());
  navigator.onLine = true;
  server.offers = offers;
  Object.assign(state, {
    user: null, users: [], projects: [], archived: [], offers: [], groups: [], project: null, tasks: [], offline: false,
    view: { kind: 'next' }, detailId: null,
  });
  const root = new FakeElement('div');
  const handle = await main.mount(root, {
    embedded: true, module: 'projects', base: '/projects/', signal: new AbortController().signal,
    route: () => '', navigate() {}, onRoute() {}, active: () => true,
    services: { user: () => ANA, language: { current: () => 'es', onChange() {} }, theme: { current: () => 'light', set() {} } },
  });
  for (let i = 0; i < 3; i += 1) await settle();
  return { root, handle };
}

const classed = (node, name) => (node.getAttribute('class') || '').split(/\s+/).includes(name);
// The kit's card (suite invitation.js), first in the sidebar, and its line without signal.
const card = (root) => root.querySelectorAll('article').find((n) => classed(n, 'kit-invite'));
const buttonOf = (node, text) => node.querySelectorAll('button').find((b) => b.textContent === text);
const offlineLine = (root) => root.querySelectorAll('p').find((n) => classed(n, 'kit-invites__offline'));
const toasts = () => document.body.querySelectorAll('div').filter((n) => classed(n, 'kit-toast')).map((n) => n.textContent);
const bootstraps = () => server.asked.filter((r) => r === 'GET /api/bootstrap').length;

/* --------------------------------- tests --------------------------------- */

for (const [answer, label] of [['accept', 'kit.invite.accept'], ['decline', 'kit.invite.decline']]) {
  test(`A. ${answer === 'accept' ? 'Accepting' : 'Declining'} an offer that is gone takes its card off at once, saying so`, async () => {
    const { root, handle } = await mounted();
    try {
      assert.ok(card(root), 'the offer, in the sidebar');
      // Meanwhile its owner deleted the project: the server has no offer any more.
      server.offers = [];
      const before = bootstraps();
      press(root, buttonOf(card(root), label));
      await settle();
      assert.ok(server.asked.includes(`POST /api/projects/7/${answer}`), 'the answer went to the server');
      assert.equal(card(root), undefined, 'the card is gone, not left to be pressed again');
      assert.ok(!state.offers.some((o) => o.id === 7));
      assert.ok(toasts().includes('errors.no_pending_invitation'), 'the kit\'s sentence for an invitation that is gone');
      assert.ok(bootstraps() > before, 'and the offers are asked for again');
    } finally {
      handle.unmount();
    }
  });
}

test('A. In Settings › Sharing too: an offer that is gone says the kit\'s sentence, and leaves the page and the sidebar', async () => {
  const { root, handle } = await mounted();
  const { sharingSection } = await import('../public/js/settings.js');
  try {
    const page = sharingSection().render({ close() {} });
    await settle();
    const item = () => page.querySelectorAll('article').find((n) => classed(n, 'kit-shared__item') && n.textContent.includes('Casa'));
    assert.ok(item(), 'the offer, waiting in the page');
    server.offers = [];
    const shown = toasts().length;
    press(page, buttonOf(item(), 'kit.shared.accept'));
    for (let i = 0; i < 3; i += 1) await settle();
    assert.ok(toasts().slice(shown).includes('errors.no_pending_invitation'), 'the kit\'s sentence');
    assert.equal(item(), undefined, 'the page, read again, has it no more');
    assert.equal(card(root), undefined, 'nor does the sidebar');
  } finally {
    handle.unmount();
  }
});

test('B. The notice an invitee gets when the project or the offer goes (a `project` one) reads the offers again', async () => {
  const { readsFor } = await import('../public/js/store.js');
  const notice = (type) => ({ event: 'change', data: { type, project_id: null, by: 2, ts: Date.now() } });
  assert.equal(readsFor([notice('project')]).workspace, true, 'deleted, or the offer taken back (offers-gone.test.js)');
  assert.equal(readsFor([notice('offer')]).workspace, true, 'an offer made or changed');
  assert.equal(readsFor([{ event: 'change', data: { type: 'change', project_id: 9 } }]).workspace, false, 'a task changed: not the offers');
});

test('C. Without signal the offers stay in sight with their buttons greyed out; back online they are asked for again', async () => {
  const { root, handle } = await mounted();
  try {
    assert.equal(offlineLine(root), undefined, 'with signal, no line');
    assert.equal(buttonOf(card(root), 'kit.invite.accept').disabled, false);

    navigator.onLine = false;
    window.dispatch('offline');
    await settle();
    assert.ok(card(root), 'the card stays');
    assert.equal(offlineLine(root)?.textContent, 'kit.offline.actions', 'one line says why');
    for (const label of ['kit.invite.accept', 'kit.invite.decline']) {
      assert.equal(buttonOf(card(root), label).disabled, true, `${label}, greyed out`);
    }
    const asked = server.asked.length;
    press(root, buttonOf(card(root), 'kit.invite.accept'));
    await settle();
    assert.ok(!server.asked.slice(asked).some((r) => r.includes('/accept')), 'pressing sends nothing');
    assert.ok(card(root), 'and the card is still there');

    const before = bootstraps();
    navigator.onLine = true;
    window.dispatch('online');
    for (let i = 0; i < 3; i += 1) await settle();
    assert.ok(bootstraps() > before, 'back online, the offers are asked for again');
    assert.equal(offlineLine(root), undefined, 'the line goes');
    assert.equal(buttonOf(card(root), 'kit.invite.accept').disabled, false, 'and the buttons work again');
  } finally {
    handle.unmount();
  }
});

test('D. With no offer the sidebar has no card, nor the word «null» where the cards go', async () => {
  const { root, handle } = await mounted([]);
  try {
    assert.equal(card(root), undefined);
    assert.ok(!/null/.test(root.textContent), 'nothing appended for no cards');
  } finally {
    handle.unmount();
  }
});
