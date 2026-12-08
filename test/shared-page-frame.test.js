/**
 * A project's public page (public/js/shared-page.js) as a visitor sees it, in every state, run in
 * the kit's fake DOM with no catalog (each text shows its key): the bar over it with the way to
 * start one's own, the foot with Cronum's brand, the page that isn't there, the card of a frame its
 * owner's plan doesn't allow, and the page embedded, without the bar and the foot, its links
 * opening outside the frame. What it asks the server, and what each answer draws.
 *
 *   node --import ./server/suite/tools/web-resolve.mjs --test test/shared-page-frame.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { installPublicPage } from '../server/suite/test/public-page-dom.js';

const SCRIPT = new URL('../public/js/shared-page.js', import.meta.url);
const page = installPublicPage({ path: '/projects/shared.html', title: 'Projects' });
const open = (options) => page.open(SCRIPT, options);

const WORK = 'https://cronumstudio.com/work';
const BAR = '<header class="sp-bar">'
  + `<a aria-label="shared.bar.brand" class="sp-bar__brand" href="${WORK}" rel="noopener">`
  + '<img alt="" height="22" src="icons/favicon.svg?v=2" width="22"></img><span class="sp-bar__name">shared.bar.brand</span></a>'
  + '<span class="sp-bar__pitch">shared.bar.pitch</span>'
  + `<a class="sp-bar__cta" href="${WORK}" rel="noopener">kit.public.startFree</a></header>`;
const FOOT = '<footer class="sp-foot">'
  + '<span class="sp-foot__made"><img alt="" height="18" src="icons/favicon.svg?v=2" width="18"></img>shared.made</span>'
  + `<a class="sp-foot__link" href="${WORK}" rel="noopener">shared.makeYours</a></footer>`;
const GONE = '<div class="sp-gone"><span aria-hidden="true" class="sp-hero__dot"></span>'
  + '<h1>kit.public.goneTitle</h1><p>errors.public_not_found</p></div>';
const REFUSED = '<div class="sp-refused"><img alt="" height="28" src="icons/favicon.svg?v=2" width="28"></img>'
  + '<p>kit.public.cantEmbed</p>'
  + '<a class="sp-foot__link" href="https://work.example/projects/shared.html?p=a-page-link" rel="noopener" target="_blank">kit.public.openPage</a></div>';

const task = (id, title, more = {}) => ({
  id, parent_id: null, depth: 0, title, done: false, start_date: '2026-11-02', end_date: '2026-11-06',
  duration: 5, progress: 40, milestone: false, phase: false, state: 'in_progress', ...more,
});
const PROJECT = {
  project: {
    name: 'Launch', icon: '🚀', color: '#C2389E', status: 'active', owner: 'Ana', start_date: '2026-11-02',
    end_date: '2026-11-30', actual_start: '2026-11-02', actual_end: null, slip: 0, progress: 40, total: 2,
    done_count: 1, overdue_count: 0, finished_at: null, updated_at: '2026-11-10T10:00:00.000Z',
  },
  tasks: [task(1, 'Write the plan'), task(2, 'Ship it', { start_date: null, end_date: '2026-11-30', milestone: true })],
  today: '2026-11-10',
};
const ok = (body) => ({ status: 200, body });
const opensOutside = (shown) => shown.htmlClass === 'sp-embedded' && shown.head === '<head><base target="_blank"></base></head>';

test('it asks the project by the token of its address, without cookies or a cache', async () => {
  const shown = await open({ answer: ok(PROJECT), token: 'the token' });
  assert.deepEqual(shown.asked.map((a) => [a.url, a.options]), [
    ['https://work.example/projects/api/public/the%20token', { credentials: 'omit', cache: 'no-store' }],
  ]);
  assert.equal(shown.busy, false, 'no longer loading');
});

test('there: the bar, the roadmap, the foot; the tab says the project, in its colour', async () => {
  const shown = await open({ answer: ok(PROJECT) });
  assert.equal(shown.parts.length, 5);
  assert.equal(shown.parts[0], BAR);
  assert.match(shown.parts[1], /^<header class="sp-hero">/);
  assert.match(shown.parts[2], /^<section aria-labelledby="sp-tl" class="sp-section sp-tl">/);
  assert.match(shown.parts[3], /^<section aria-labelledby="sp-phases" class="sp-section sp-phases">/);
  assert.equal(shown.parts[4], FOOT);
  assert.equal(shown.title, '🚀 Launch');
  assert.equal(shown.page.style.getPropertyValue('--project'), '#C2389E');
  assert.equal(shown.htmlClass, '');
  assert.equal(shown.head, '<head></head>');
});

test('a project without an icon, a colour of its own or dates: its name alone, no timeline', async () => {
  const bare = { ...PROJECT, project: { ...PROJECT.project, icon: null, color: 'olive' }, tasks: [task(1, 'Loose', { start_date: null, end_date: null })] };
  const shown = await open({ answer: ok(bare) });
  assert.equal(shown.title, 'Launch');
  assert.equal(shown.page.style.getPropertyValue('--project'), '', 'only a #rrggbb colour is the project’s');
  assert.equal(shown.parts.length, 4, 'nothing with dates: no timeline');
});

test('embedded (`embed=1`, or framed without it): the roadmap alone, asked with embed=1, its links outside the frame', async () => {
  for (const how of [{ embed: true }, { framed: true }]) {
    const shown = await open({ answer: ok(PROJECT), ...how });
    assert.equal(shown.asked[0].url, 'https://work.example/projects/api/public/a-page-link?embed=1');
    assert.equal(shown.parts.length, 3);
    assert.match(shown.parts[0], /^<header class="sp-hero">/);
    assert.ok(!shown.html.includes('sp-bar') && !shown.html.includes('sp-foot'), 'no bar, no foot');
    assert.ok(opensOutside(shown));
  }
});

test('not there (404, another 403, no network, a 5xx, an answer that isn’t the project): said as a page that isn’t there', async () => {
  const answers = [
    { status: 404, body: { error: 'public_not_found' } },
    { status: 403, body: { error: 'forbidden' } },
    'offline',
    { status: 503, body: { error: 'unavailable' } },
    { status: 429, body: { error: 'rate_limited' } },
    { status: 200, text: 'not json' },
    ok({ nothing: true }),
  ];
  for (const answer of answers) {
    const shown = await open({ answer });
    assert.deepEqual(shown.parts, [BAR, GONE, FOOT], JSON.stringify(answer));
    assert.equal(shown.title, 'kit.public.goneTitle');
    assert.equal(shown.busy, false);
  }
  const framed = await open({ embed: true });
  assert.deepEqual(framed.parts, [GONE], 'embedded: no bar, no foot');
});

test('framed where the owner’s plan doesn’t embed: the card with the way to the page itself, and the foot', async () => {
  const shown = await open({ embed: true, answer: { status: 403, body: { error: 'embed_not_allowed' } } });
  assert.deepEqual(shown.parts, [REFUSED, FOOT]);
  assert.equal(shown.title, 'Projects', 'the tab keeps its title');
  assert.ok(opensOutside(shown), 'the link to the page opens in a tab of its own');
});
