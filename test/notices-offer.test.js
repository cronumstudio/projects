/**
 * Projects offers to turn its notices on. They only reach a
 * device that turned them on, and a new account has none: on entering, a banner says what Projects
 * tells and turns them on with one tap, through the kit's subscribePush, asking the browser
 * straight from that tap. Only where the tap can do it —the server has push keys, the browser can
 * be asked, this device has no subscription (in Cronum Work the host's worker has one for every
 * module)—, never inside the suite's app on a phone, not to whoever turned every kind off, and
 * closed it waits a month.
 *
 * The rule alone (push-prompt.js offerWanted), and Projects mounted for real in a window of Cronum
 * Work over the kit's fake DOM, with a browser that can be asked and a service worker in memory.
 * The texts are their keys.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryLocal } from '../public/suite/local.js';
import { installPage, settle, FakeElement } from './fake-page.mjs';

const { stored, navigator } = installPage();

/* ------------------------------- the rule -------------------------------- */

const { offerWanted, POSTPONED_KEY } = await import('../public/js/push-prompt.js');

test('Offered only where one tap turns them on, and not again for a month once closed', () => {
  const now = Date.UTC(2026, 10, 13);
  const ready = { push: { enabled: true }, support: 'prompt', subscribed: false, notices: {}, postponed: 0, now };
  assert.equal(offerWanted(ready), true);
  assert.equal(offerWanted({ ...ready, push: { enabled: false } }), false, 'the server has no push keys');
  assert.equal(offerWanted({ ...ready, push: null }), false, 'nor said anything yet');
  for (const support of ['granted', 'denied', 'install', 'unsupported']) {
    assert.equal(offerWanted({ ...ready, support }), false, `the browser says ${support}`);
  }
  assert.equal(offerWanted({ ...ready, subscribed: true }), false, 'this device has them already');
  assert.equal(offerWanted({ ...ready, subscribed: null }), false, 'it can\'t tell: nothing is asked');
  assert.equal(offerWanted({ ...ready, notices: { assigned: false, unblocked: false, due: false } }), false, 'every kind turned off');
  assert.equal(offerWanted({ ...ready, notices: { assigned: false, unblocked: false } }), true, 'one still on');
  assert.equal(offerWanted({ ...ready, postponed: now - 29 * 24 * 3600e3 }), false, 'closed 29 days ago');
  assert.equal(offerWanted({ ...ready, postponed: now - 31 * 24 * 3600e3 }), true, 'closed a month ago');
  assert.match(POSTPONED_KEY, /^proyectos\./, 'the browser\'s key starts with the app\'s id');
});

/* ------------------------------- the page -------------------------------- */

const ANA = { id: 1, display_name: 'Ana', prefs: {} };
/** What the server got: subscriptions posted. */
const posted = [];
globalThis.fetch = async (url, init = {}) => {
  const path = String(url);
  const json = (status, data) => ({ ok: status < 400, status, json: async () => data });
  if (path === '/api/bootstrap') {
    return json(200, {
      user: ANA, users: [], offers: [],
      projects: [3, 5].map((id) => ({ id, name: `P${id}`, status: 'active', my_role: 'owner', is_mine: true, owner_id: 1, members: [] })),
    });
  }
  if (path.startsWith('/api/next')) return json(200, { groups: [] });
  if (path === '/api/projects?archived=1') return json(200, []);
  if (path === '/api/push/config') return json(200, { enabled: true, public_key: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U' });
  if (path === '/api/push/subscribe') {
    posted.push(JSON.parse(init.body || '{}'));
    return json(201, { user_id: ANA.id });
  }
  if (path === '/version') return json(200, { version: 'test' });
  return json(404, { error: 'not_found' });
};

/**
 * The browser: notices it may ask for (`permission`), and the worker that shows them, with this
 * device's subscription when there is one. `asked` says whether each question came during the tap.
 */
const browser = { permission: 'default', subscription: null, asked: [], tapping: false };
globalThis.PushManager = class PushManager {};
globalThis.Notification = {
  get permission() { return browser.permission; },
  requestPermission: async () => {
    browser.asked.push(browser.tapping);
    browser.permission = 'granted';
    return 'granted';
  },
};
const registration = {
  active: {},
  pushManager: {
    getSubscription: async () => browser.subscription,
    subscribe: async () => {
      browser.subscription = { endpoint: 'https://push.example/ana', toJSON: () => ({ endpoint: 'https://push.example/ana', keys: { p256dh: 'p', auth: 'a' } }) };
      return browser.subscription;
    },
  },
};
navigator.serviceWorker = {
  ready: Promise.resolve(registration),
  getRegistration: async () => registration,
  register: async () => registration,
  addEventListener() {},
};

const copy = await import('../public/js/copy.js');
const { state } = await import('../public/js/store.js');
const main = await import('../public/js/main.js');

/** Projects in a window of Cronum Work, Ana signed in. */
async function mounted() {
  copy.useLocal(memoryLocal());
  Object.assign(state, { user: null, users: [], projects: [], archived: [], groups: [], project: null, tasks: [], offline: false, view: { kind: 'next' }, push: null });
  const root = new FakeElement('div');
  const handle = await main.mount(root, {
    embedded: true, module: 'projects', base: '/projects/', signal: new AbortController().signal,
    route: () => '', navigate() {}, onRoute() {}, active: () => true,
    services: { user: () => ANA, language: { current: () => 'es', onChange() {} }, theme: { current: () => 'light', set() {} } },
  });
  // The kit's Settings load before the banner shows: a moment more than a start.
  for (let i = 0; i < 10; i += 1) await settle();
  const banner = () => root.querySelectorAll('div').find((n) => (n.getAttribute('class') || '').includes('kit-banner')
    && n.textContent.includes('push.offer.text'));
  return { root, handle, banner };
}

const buttonIn = (node, test) => node.querySelectorAll('button').find(test);

test('On entering, a banner says what Projects tells, and one tap turns them on here: the browser asked straight from it', async () => {
  stored.clear();
  Object.assign(browser, { permission: 'default', subscription: null, asked: [] });
  posted.length = 0;
  const { root, handle, banner } = await mounted();
  try {
    assert.ok(banner(), 'the offer, under the header');
    const enable = buttonIn(banner(), (b) => b.textContent === 'push.offer.enable');
    browser.tapping = true;
    enable.dispatch('click');
    browser.tapping = false;
    for (let i = 0; i < 5; i += 1) await settle();
    assert.deepEqual(browser.asked, [true], 'the browser\'s question came during the tap, with nothing awaited before it');
    assert.equal(posted.length, 1, 'the server has this device');
    assert.equal(posted[0].endpoint, 'https://push.example/ana');
    assert.equal(banner(), undefined, 'the banner goes');
    assert.match(document.body.textContent + root.textContent, /kit\.notifications\.enabled/);
  } finally {
    handle.unmount();
  }

  // Next time in, this device has them: nothing is offered.
  const again = await mounted();
  try {
    assert.equal(again.banner(), undefined);
  } finally {
    again.handle.unmount();
  }
});

test('Not offered where a tap can\'t do it, nor where another module turned them on already', async () => {
  // Tasks turned them on in this browser: the host's worker has the one subscription.
  stored.clear();
  Object.assign(browser, { permission: 'default', subscription: { endpoint: 'https://push.example/tasks' }, asked: [] });
  let page = await mounted();
  assert.equal(page.banner(), undefined, 'a subscription here already');
  page.handle.unmount();

  // Refused before: only the browser's settings undo it.
  Object.assign(browser, { permission: 'denied', subscription: null });
  page = await mounted();
  assert.equal(page.banner(), undefined, 'refused');
  page.handle.unmount();

  // Inside Cronum Work's app on a phone, whose notices are the app's own.
  Object.assign(browser, { permission: 'default', subscription: null });
  navigator.userAgent = 'Mozilla/5.0 CronumWorkApp/1.4.0';
  page = await mounted();
  assert.equal(page.banner(), undefined, 'in the app');
  page.handle.unmount();
  navigator.userAgent = 'Mozilla/5.0';
  assert.deepEqual(browser.asked, [], 'and nothing was ever asked');
});

test('Closed, it waits a month: the device remembers when, under Projects\' own key', async () => {
  stored.clear();
  Object.assign(browser, { permission: 'default', subscription: null, asked: [] });
  const { handle, banner } = await mounted();
  try {
    const close = buttonIn(banner(), (b) => b.getAttribute('aria-label') === 'kit.close');
    close.dispatch('click');
    assert.equal(banner(), undefined);
    assert.ok(Number(stored.get(POSTPONED_KEY)) > Date.now() - 60000, 'when it was closed');
  } finally {
    handle.unmount();
  }
  const again = await mounted();
  try {
    assert.equal(again.banner(), undefined, 'not the next time in');
  } finally {
    again.handle.unmount();
  }
  assert.deepEqual(browser.asked, []);
});
