/**
 * The app's start: language, session, the suite's frame and repainting by
 * zones, mounted where it is drawn (`mount(root, ctx)`).
 *
 * Sign-in, the frame, Settings, the live channel and the notice of a new
 * version are the suite's web kit (suite/); what is drawn inside —the views,
 * the Gantt, the task— is Projects' own (views.js).
 *
 * Where the app is served from is the kit's BASE (suite/base.js): `/` on its
 * own, `/projects/` as a module of a host (suite-core host.js). Projects keeps
 * no route in the path —the view is the app's state, and a notice's target
 * travels in the query (`?project=3&task=41`)—, so the address it cleans or
 * reloads is always the page's own, base included; what it builds goes through
 * at(): the service worker, and the API in api.js.
 *
 * Importing this file does nothing: Projects starts when it is mounted. On its
 * own, boot.js mounts it in the whole page, with its worker and the keyboard
 * fitted; in Cronum Work's one-document shell, the shell mounts it in a
 * window, beside the other modules, and gives it the window's `ctx` (place.js):
 * its route, whether it has the keyboard, the shell's theme and language.
 * unmount() leaves nothing behind, on the page or in the window.
 */
import { API, SessionExpired, Offline, ping } from './api.js';
import {
  state, subscribe, notify, loadWorkspace, loadView, openDetail,
  openNext, openOverview, openProject, restoreCopy, retry, readsFor, search,
  adoptId, changeDropped, changesSent, projectById, taskById, loadArchived, needConfig, onOpenClearSearch,
} from './store.js';
import { readCopy, forgetCopy } from './copy.js';
import { openSync, closeSync, pendingCount, checkSignal, flush } from './sync.js';
import { ask, projectDialog, projectsTrashDialog } from './modals.js';
import { asId, sameId } from './offline-model.js';
import { seedDashboard } from './dashboard.js';
import {
  renderSidebar, renderMain, renderDetail, refreshLinks, forgetViews, markOpenRow, flushDateFields, viewTitle,
} from './views.js';

// A project opened from the sidebar leaves the search, as in every module (the kit's clearSearch).
onOpenClearSearch(() => frame()?.clearSearch?.());
import {
  APP, buildFrame, dropFrame, frame, showBanner, hideBanner, showTaskScreen,
} from './frame.js';
import { el, toast, today } from './util.js';
import { place, placeIn, placeOut, queryOf } from './place.js';
import { offerNotices } from './push-prompt.js';
import {
  t, loadLanguage, savedLanguage, currentLanguage, translateDom, changeLanguage, reportLanguage,
} from '../suite/i18n.js';
import { signIn, signOut, confirmEmailFromLink } from '../suite/signin.js';
import { connectLive } from '../suite/live.js';
import { reportTimeZone } from '../suite/time-zone.js';
import { applyUpdate, tidyAddress } from '../suite/update.js';
import { applyAppTheme, followSystemTheme, savedTheme, watchAppVersion, askedSettings } from '../suite/app-start.js';
import { icon } from '../suite/icons.js';
import { offlineBanner } from '../suite/ui.js';
import { BASE } from '../suite/base.js';

// In Cronum Work, another module's Settings may send the person here, to one of Projects' sections
// (`?settings=`): read off the address at the start, opened once the frame is drawn and Settings
// know the installation (state.authConfig, which says it is Cronum Work).
// Settings (theirs and the kit's, ~140 KB) load only when they open: the kit's settingsAsked only with a `?settings=`.
const asked = askedSettings({
  ready: () => {
    if (!frame()) return false;
    if (state.authConfig) return true;
    // What the installation is, asked now that Settings need it (needConfig): opened once it answers.
    needConfig().then((config) => { if (config) asked.open(); });
    return false;
  },
  open: (start) => settings(start),
});
function readAskedSettings() {
  asked.ask(null);
  if (!place.query.has('settings')) return;
  if (place.embedded) {
    // The window's route, not the page's address: taken off it the same way.
    asked.ask(place.query.get('settings'));
    place.forget(['settings']);
    return;
  }
  asked.fromAddress();
}

/* --------------------------------- theme --------------------------------- */

/**
 * The theme chosen (this browser's, by default), the kit's way (app-start.js): `data-theme` resolved
 * to "light" or "dark" and the choice kept as `projects.theme`, which theme.js reads before the
 * first paint of the next start. Settings → Language and theme saves it in the account too.
 *
 * In Cronum Work the page and its theme are the shell's, one for every window: the choice goes to
 * it, which paints it and keeps it.
 */
const applyTheme = (theme = savedTheme('projects')) => applyAppTheme('projects', theme, place);

/**
 * The account's theme, chosen on this device or another one: on its own it is
 * Projects' to paint. In Cronum Work the shell keeps the one theme of every
 * window, and a window being mounted doesn't change it.
 */
function followAccountTheme(theme) {
  if (theme && !place.embedded) applyTheme(theme);
}

/* -------------------------------- language -------------------------------- */

/**
 * Applies the language the person chose in their settings ('auto' follows the
 * browser). The sign-in screen has already used the one saved in this browser;
 * this one comes from the account, before anything of the app is drawn.
 */
async function applyUserLanguage(user) {
  if (!user) return;
  // In Cronum Work the language is the shell's, the same in every window.
  const shared = place.services?.language?.current?.();
  if (shared) {
    await loadLanguage(shared).catch(() => null);
    return;
  }
  const language = await loadLanguage(user.prefs?.lang ?? 'auto').catch(() => null);
  // With the browser's language in charge ('auto'), the server is told which one
  // it resolved: it is what it writes the notices and the daily summary in,
  // since no browser takes part there. Once per change, and never if they chose
  // a language.
  reportLanguage(user, language, { send: (body) => API.updateProfile(body) });
}

/**
 * A language chosen in Settings (the kit has already saved it in the account):
 * the catalogs are loaded, the frame is built again so its own labels follow,
 * and everything Projects draws is written again. In Cronum Work the language
 * is the whole shell's: the kit tells the shell, which tells every window, this
 * one too (followLanguage).
 */
async function setLanguage(lang) {
  if (place.services?.language) {
    await changeLanguage(lang);
    return;
  }
  await loadLanguage(lang);
  showFrame();
  window.dispatchEvent(new CustomEvent('app:language'));
}

/** Everything Projects wrote, written again in the language now loaded: on its own the whole page, in Cronum Work its window. */
function relabel() {
  translateDom(place.embedded ? place.root : document);
  if (state.user && frame()) notify();
}

/** Cronum Work's shell changed the language of every window: this one's catalogs, frame and views. */
async function followLanguage(lang) {
  await loadLanguage(lang).catch(() => {});
  if (frame()) showFrame();
  relabel();
}

/* ---------------------------------- frame --------------------------------- */

let live = null;
let updates = null;

/** The kit's frame, with Projects' parts in it; built again when the language changes. */
function showFrame() {
  buildFrame({
    onSettings: (start) => settings(start),
    // Always the person's: the head's ←, the kit's ×, Escape and the swipe from the edge. In Cronum
    // Work, closing the task is a step of the window's history, as opening it was (place.js).
    onBack: () => place.step(() => openDetail(null)),
    // Folding the sidebar or opening the task changes the view's width, and the
    // Gantt works out how many days it draws from it: without painting it
    // again, the calendar would keep the length of before.
    onWidth: () => notify('main'),
    // Told by the kit as every module's search (a moment after the last key, at once with Enter).
    search: {
      label: t('search.label'),
      text: state.searchText,
      onSearch: (text) => search(text),
    },
    // «n», the kit's in every module: a new task, in the open project's add bar.
    onNew: () => place.part('main').querySelector('.add-task input')?.focus(),
    // A project is made here, and the deleted ones wait in this trash; what is thrown away inside
    // one, in that project's own (its «…», views.js). Not while the start waits for the server:
    // made then, it would go in the queue of whoever was here before, which goes with their copy.
    foot: state.waiting ? null : {
      create: { label: t('sidebar.newProject'), onClick: () => projectDialog() },
      trash: { onClick: () => projectsTrashDialog() },
    },
  });
  frame().setLive(live?.state || 'closed');
  // The safety net's notice (showBootFailed), shown while a slow start was still on its way: the
  // frame is here now, and the notice sat over it for good.
  place.root.querySelector('.boot-failed')?.remove();
  render(new Set(['sidebar', 'main', 'detail']));
}


/** Settings while open ({ close, show }): unmount() closes them, with their listener on the page. */
let settingsOpen = null;

async function settings(start = null) {
  // The start waits for the server (startWaiting): nobody is known yet whose settings to show.
  if (state.waiting) {
    toast(t('kit.offline.server'));
    return;
  }
  // Newer code took over the page (Cronum Work): Settings would load from it against the old kit in
  // memory and fail without a word. The shell's notice of the new version is on screen instead.
  if (place.lateCode) return;
  // Their code and what the installation is (needConfig, asked the first time), together.
  const [{ openProjectsSettings }] = await Promise.all([import('./settings.js'), needConfig()]);
  // Put away while they loaded (Cronum Work unmounted the window): nowhere to open them.
  if (!frame()) return;
  settingsOpen = openProjectsSettings({
    start, live, updates, applyUpdate, applyTheme, setLanguage,
    onSignOut: () => leave(),
  });
}

/**
 * Signing out: the live channel stops, and on a shared device one person's
 * projects must not stay readable for whoever comes in next: the device's
 * copy goes, and with it who was signed in, once the server has heard (the
 * kit's `before`): without a signal the session still counts there, and so do
 * the copy and the queue. With WorkOS the session over there is closed too (the
 * kit goes to its address). In Cronum Work the way out is the shell's, the same
 * from every module, and it asks counting every module's changes, as in Tasks.
 */
async function leave() {
  // Changes made without a signal and not sent yet would go with the copy: asked first.
  if (!place.embedded && pendingCount() && !await ask(t('sync.signOutPending'), { confirm: t('kit.account.signOut') })) return;
  await signOut({
    ask: place.embedded,
    before: async () => {
      live?.stop();
      await forgetCopy();
    },
  });
}

/* -------------------------------- rendering ------------------------------- */

/**
 * Repainting a zone destroys its fields and creates new ones. If inside there is
 * something half typed or an open date picker, it is lost: the input the
 * calendar hangs from disappears from the page and on the phone the calendar
 * closes by itself, in the same gesture of opening it.
 *
 * So while the focus is inside a zone, its repaint waits. Whatever arrives
 * meanwhile is noted and applied as soon as the focus leaves.
 */
// Only the fields that hold something wait: what is half typed, the selection,
// an open calendar. A button with the focus is no reason to postpone anything;
// if it were, pressing it would not show its result until tapping elsewhere.
const FIELDS_WITH_STATE = 'input, textarea, select, [contenteditable="true"]';

const inUse = (name) => {
  const zone = place.part(name);
  const active = document.activeElement;
  return Boolean(zone && active && active !== document.body
    && zone.contains(active) && active.matches(FIELDS_WITH_STATE)
    // The fields that restore themselves on repainting do not count: postponing
    // for them hid the result of the very action that had just been made.
    && !active.hasAttribute('data-keep'));
};

const pending = new Set();

/**
 * While Cronum Work has the window paused (being resized, or out of sight),
 * nothing is drawn: what changed meanwhile is noted, and drawn once on resume().
 * Redrawing the Gantt on every frame of a resize would be throwing work away.
 */
let paused = false;
const deferred = new Set();

/**
 * What the view was drawn for last: its width (the Gantt works out its days from it) and the day
 * (where today's line goes). resume() draws it again only when they changed, or something did
 * meanwhile (deferred): each return to Projects rebuilt the whole Gantt as the window came in.
 */
let drawnFor = null;
const drawingFor = () => `${Math.round(place.embedded ? place.root?.getBoundingClientRect?.().width ?? 0 : window.innerWidth)} ${today()}`;

function render(zones) {
  if (!frame()) return;
  if (paused) {
    for (const zone of zones) deferred.add(zone);
    return;
  }
  if (zones.has('sidebar')) renderSidebar();

  if (zones.has('main')) {
    if (inUse('main')) pending.add('main');
    else {
      renderMain();
      drawnFor = drawingFor();
    }
  }

  if (zones.has('detail')) {
    // Closing the task is never postponed: otherwise it would stay open forever
    // when the focus is right inside it.
    if (state.detailId != null && inUse('detail')) pending.add('detail');
    else renderDetail();
    showTaskScreen(state.detailId != null);
    // Its row in the view beside it, marked in place: the view isn't drawn again for it.
    markOpenRow();
  }

  paintOffline();
  // The view as the window's route in Cronum Work: a step of its history when the person opened
  // it (place.js). While a route the shell gave is being opened, what is drawn on the way isn't.
  if (!routing) place.show(routeOfView());
}

// The postponement is released by two different paths on purpose: if one
// fails, what is pending does not wait forever. The detour through setTimeout
// is because these two events fire before the focus reaches its destination;
// if it ends up in the same zone, the repaint will keep waiting.
function releasePending() {
  if (!pending.size) return;
  setTimeout(() => {
    if (!pending.size) return;
    const zones = new Set(pending);
    pending.clear();
    render(zones);
  }, 0);
}

/* --------------------------------- banners -------------------------------- */

/**
 * Without a network what is shown is the last thing downloaded: the kit's banner says so while it
 * lasts (offlineBanner, the same in every module), from the moment the browser says the signal
 * went, with how many changes made meanwhile wait to be sent and a discreet "Try again". Back
 * online, how many are being sent. While the start waits nothing is shown, and what waits on the
 * device may be someone else's (copy.js): only that the server can't be reached.
 *
 * With a signal, the same banner says how many the server didn't take (in trouble, or busy): drawn
 * as made, they used to wait without a word, and whatever came after them with them. They are
 * tried again by themselves (sync.js); Retry tries now.
 */
let signalBanner = null;
const signalHere = () => !state.offline && navigator.onLine !== false;
const unsentBanner = () => ({
  kind: 'warn', iconName: 'refresh',
  text: t('sync.unsent', { n: state.unsent }),
  action: { label: t('kit.retry'), primary: false, onClick: () => flush({ force: true }).catch(() => {}) },
});
function paintOffline() {
  signalBanner ??= offlineBanner({
    show: (options) => showBanner('offline', options),
    // No banner without a signal: the one of the changes the server didn't take, if any.
    hide: () => (state.unsent ? showBanner('offline', unsentBanner) : hideBanner('offline')),
    // With a signal those the server didn't take have their own words: not «being sent».
    pending: () => (state.waiting || (signalHere() && state.unsent) ? 0 : state.pending || 0),
    offline: () => state.offline,
    empty: () => state.waiting,
    retry: () => (waitingFor ? goOn() : retry()).catch(() => {}),
  });
  signalBanner.paint();
  if (signalHere() && state.unsent) showBanner('offline', unsentBanner);
  else if (signalHere() && !state.pending) hideBanner('offline');
}

/**
 * An installed app has no reload button, so without a notice an old version of
 * the code could be in use for days without anyone knowing. The banner stays
 * until it is acted on or closed, and comes back on the next round.
 */
function watchVersion() {
  updates = watchAppVersion({ app: APP, show: showBanner });
}

/* ------------------------------ interactions ------------------------------ */

/** The repaint after a change of width, waiting for the width to settle. */
let widthRepaint = null;

/**
 * The Gantt works out how many days it draws from the view's width: when the
 * width changes, the view is drawn again. On its own that is the page's width.
 * Only the width matters: on the phone, opening the keyboard changes the height
 * all the time and repainting for that would be throwing work away. In Cronum
 * Work it is the window's, which changes without the page's: a new layout of
 * windows, or the bar between two dragged (the shell pauses Projects meanwhile,
 * and resume() draws it once).
 */
function watchWidth(signal) {
  const later = () => {
    clearTimeout(widthRepaint);
    widthRepaint = setTimeout(() => notify('main'), 180);
  };
  if (!place.embedded) {
    let previousWidth = window.innerWidth;
    window.addEventListener('resize', () => {
      if (window.innerWidth === previousWidth) return;
      previousWidth = window.innerWidth;
      later();
    }, { signal });
    return;
  }
  let previousWidth = null;
  const watcher = new ResizeObserver(([entry]) => {
    const width = Math.round(entry.contentRect.width);
    if (width === previousWidth) return;
    const first = previousWidth === null;
    previousWidth = width;
    if (!first) later();
  });
  watcher.observe(place.root);
  signal.addEventListener('abort', () => watcher.disconnect(), { once: true });
}

/**
 * Everything Projects listens to on the page, with the mount's signal: unmount()
 * takes it all away at once.
 */
function connectInterface() {
  const { signal } = place;
  watchWidth(signal);

  // Going to the background, a day picked in the open task and not saved yet is saved (views.js).
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushDateFields();
  }, { signal });

  // On coming back to the app, what is seen may have been sitting there for
  // hours. The live channel drops when the phone sleeps, so this is not spare.
  // Put away in Cronum Work (paused), the shell keeps its copy and resume() draws it.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || paused) return;
    if (waitingFor) {
      goOn().catch(() => {});
    } else if (state.user) {
      loadWorkspace().catch(() => {});
      loadView({ quiet: true, ifChanged: true });
    }
  }, { signal });

  // The browser says the network is back before it shows: what was made without it goes first.
  // Put away in Cronum Work, the shell sends it and keeps the copy (fresh.js): read on resume().
  window.addEventListener('online', () => {
    checkSignal();
    if (state.user) readAgain({ all: true });
    live?.reconnect?.();
  }, { signal });
  window.addEventListener('offline', () => {
    state.offline = true;
    paintOffline();
    // The sidebar too: an offer's buttons are greyed out without signal (views.js offerCard).
    if (state.offers?.length) notify('sidebar');
  }, { signal });

  // A repaint waiting for the focus to leave a field (render, above).
  document.addEventListener('focusout', releasePending, { signal });
  document.addEventListener('pointerdown', releasePending, { capture: true, signal });

  if (place.embedded) {
    // The shell's language, the same in every window, changed.
    place.services?.language?.onChange?.((lang) => followLanguage(lang), { signal });
    return;
  }
  // With "the system's" on, follow the system also while the app is open:
  // switching the phone's mode at nightfall must show at once.
  followSystemTheme('projects', { signal });
  window.addEventListener('app:language', relabel, { signal });
  // A notice tapped with the app already open: the service worker (the suite's)
  // brings it to the front and sends 'notification' with what the server sent.
  // In Cronum Work the notices are the shell's, which opens them in their window.
  navigator.serviceWorker?.addEventListener('message', (ev) => {
    if (state.user && ev.data?.type === 'notification') openTarget(ev.data.data?.url || '/');
  }, { signal });
  // Opened again from the start menu, the taskbar or a link with the app already open: the manifest's
  // `launch_handler` brings this window to the front instead of opening another one, as in Tasks, and
  // what it was opened on comes here. The first launch is the start's, which reads the address.
  window.launchQueue?.setConsumer((params) => {
    if (state.user && params?.targetURL) openTarget(params.targetURL);
  });
}

/* -------------------------------- session --------------------------------- */

/**
 * The account as it is now, after it changed elsewhere (the live channel's
 * `account`: an email confirmed in another tab, a new password): Settings
 * repaints itself on `projects:user`.
 */
async function refreshUser() {
  try {
    await loadWorkspace();
    followAccountTheme(state.user?.theme);   // chosen on another device
    window.dispatchEvent(new CustomEvent('projects:user'));
  } catch { /* offline: next time */ }
}

/**
 * The session ended while the app was open (it expired, or signed out
 * everywhere), or the server no longer takes the one the device's copy was
 * drawn for: what is drawn goes, the copy too, and it starts again, which asks
 * to sign in. That next start draws nothing from the device even if the copy
 * could not be forgotten (FRESH_START), so it can never go round in circles.
 * In Cronum Work the session is the whole page's: it starts again whole.
 */
const FRESH_START = 'proyectos.fresh-start';
let restarting = false;
function watchSession() {
  window.addEventListener('projects:unauthorized', async () => {
    if (!frame() || restarting) return;
    restarting = true;
    live?.stop();
    try { sessionStorage.setItem(FRESH_START, '1'); } catch { /* private mode */ }
    // What was made without a signal and not sent stays, still this person's (copy.js): signing
    // in again sends it, someone else signing in wipes it.
    await forgetCopy({ keepQueue: true });
    place.reload();
  }, { signal: place.signal });
}

/** Whether this start must not draw from the device (the session had just gone). Once. */
function takeFreshStart() {
  try {
    const fresh = sessionStorage.getItem(FRESH_START) === '1';
    sessionStorage.removeItem(FRESH_START);
    return fresh;
  } catch { return false; }
}

/* ---------------------------- from a notice ---------------------------- */

/**
 * Where a tapped notice leads: `/?project=3&task=41` → { project, task }, or
 * null. Only the query counts, so the same address works at the app's base
 * wherever it is (the kit's service worker puts a server's `/?…` under it).
 */
function targetOf(url) {
  const query = queryOf(url);
  const project = asId(query.get('project'));
  const task = asId(query.get('task'));
  return project ? { project, task } : null;
}

/**
 * Opens a notice's project (and task), archived too: the notice that a plan
 * will delete one has to lead to it. → true if it opened something. A project
 * this person no longer sees opens nothing: the app starts as always.
 */
function openTarget(url) {
  const target = targetOf(url);
  if (!target || !projectById(target.project)) return false;
  openProject(target.project);
  // The task opens once the project's tasks arrive (loadView repaints it).
  if (target.task) state.detailId = target.task;
  return true;
}

/**
 * The notice this page was opened from, read once at the start: the address
 * is cleaned right away so that reloading doesn't open it again. In Cronum Work,
 * what the window was opened on (a link from another module, the shell's
 * address): the same query, as its route.
 */
const NOTICE_PARAMS = ['project', 'task'];
function takeNoticeTarget() {
  const query = place.query;
  if (!query.has('project')) return null;
  const target = targetOf(`?${query}`);
  place.forget(NOTICE_PARAMS);
  return target;
}

/**
 * The view on screen as a route, named as a notice or a link names it
 * (`?project=3&task=41`): Cronum Work's shell shows it in its address and comes
 * back to it, and Back walks through them. «Next» and every project at once are
 * named too (`?view=next`, `?view=overview`), as Tasks names its views: '' is
 * the start, which with one project is that project. A search is no place an
 * address opens (null): the route stays the view it was started from, where
 * emptying it comes back to.
 */
function routeOfView() {
  const { view, detailId } = state;
  if (view.kind === 'project') return `?project=${view.id}${detailId != null ? `&task=${detailId}` : ''}`;
  if (view.kind === 'search') return null;
  return `?view=${view.kind === 'overview' ? 'overview' : 'next'}`;
}

/*
 * While a route the shell gave is being opened (openRoute), what is drawn on the way —the
 * project, then its task once its tasks come— is not the window's route: only where it lands,
 * once, in place of the route given. Told as it came, a Back to `?project=3&task=41` wrote
 * `?project=3` over its step for a moment.
 */
let routing = false;

/**
 * A route Cronum Work's shell gives the window (Back and Forward, a link opened
 * from another module): the project and the task it names, as a notice's, a
 * view, the start, or a section of Settings. The project already open is not
 * loaded again: only its task changes. What it opens is Projects' own doing,
 * never a new step: the shell already has one for it. → true if it opened
 * something.
 */
function openRoute(route) {
  // The shell has the window there now (a link from another module comes through mount's open,
  // not through watch): what Projects shows is told against it.
  place.arrived(route);
  let opened = true;
  if (queryOf(route).has('settings')) {
    asked.ask(queryOf(route).get('settings'));
    asked.open();
  } else {
    routing = true;
    try {
      opened = followRoute(route);
    } finally {
      routing = false;
    }
  }
  // What did open, in place of the route given: a project this person no longer sees leaves the
  // view as it was, and the window's route says so; a section of Settings opens over the view,
  // and its step goes back to saying the view, so Back to it doesn't open Settings again.
  place.show(routeOfView(), { step: false });
  return opened;
}

function followRoute(route) {
  const view = queryOf(route).get('view');
  if (view === 'next' || view === 'overview') {
    if (state.view.kind !== view) (view === 'next' ? openNext : openOverview)();
    return true;
  }
  const target = targetOf(route);
  if (!target) {
    // No project named ('', the start): the start's view, or its task closed if it is that one.
    const home = startingView(null);
    if (sameView(home.view, state.view)) openDetail(null);
    else openStart(home);
    return true;
  }
  if (!projectById(target.project)) return false;
  if (state.view.kind === 'project' && sameId(state.view.id, target.project)) {
    // A step of a task thrown away since (here or by someone else) opens its project, not an empty
    // task: with the project's tasks here, the task not among them is gone.
    const here = !state.loading && sameId(state.project?.id, target.project);
    openDetail(target.task && here && !taskById(target.task) ? null : target.task);
    return true;
  }
  return openTarget(route);
}

/**
 * Where the start goes: the notice's project (and task) if this person sees
 * it; with only one project, straight into it, which saves a click; else
 * «Next». → { view, task }
 */
function startingView(target) {
  if (target && projectById(target.project)) {
    return { view: { kind: 'project', id: target.project }, task: target.task };
  }
  if (state.projects.length === 1) return { view: { kind: 'project', id: state.projects[0].id }, task: null };
  return { view: { kind: 'next' }, task: null };
}

function openStart({ view, task }) {
  if (view.kind === 'project') openProject(view.id);
  else openNext();
  if (task) state.detailId = task;
}

const sameView = (a, b) => a.kind === b.kind && (a.id ?? null) === (b.id ?? null);

/**
 * The archived projects, read behind the start; waited for only when what the start opens may be
 * one of them: a notice or a link naming a project that isn't among those in use.
 */
async function readArchived(target) {
  const read = loadArchived();
  if (target && !projectById(target.project)) await read;
}

/* ---------------------------------- start --------------------------------- */

/**
 * What Settings needs to know about this device. Projects' notices only reach a device that turned
 * them on: with the server's word on them, they are offered here, on entering, where a tap can turn
 * them on (push-prompt.js). What the installation is comes when Settings or a file need it
 * (store.js needConfig).
 */
function loadConfig() {
  API.noticesConfig().then((config) => {
    state.push = config;
    offerNotices().catch(() => {});
  }).catch(() => {});
}

/**
 * Once the server said who it is: the account's language and theme, and what
 * Settings needs to know about this installation and this device.
 */
async function enterApp() {
  await applyUserLanguage(state.user);
  // The browser's time zone, told once per change (the kit's): "today" on the server is the person's.
  reportTimeZone(state.user, { send: (body) => API.updateProfile(body) });
  // The theme saved in the account, the person's on every device (Settings saves it there). This
  // device's copy only paints the first moment: written as "system" before anyone signed in, it
  // kept a new device off the account's choice.
  followAccountTheme(state.user.theme);
  loadConfig();
}

/** Someone else's changes, or this same person's from the phone, show up without having to reload. */
function connectChannel() {
  live?.stop();
  live = connectLive({
    // What the notices ask to read again (store.js readsFor): the view, the workspace, a Linked row.
    onChange: (events) => readAgain(readsFor(events)),
    // The channel back after a cut: what it missed is not known, so everything is read again.
    onResync: () => readAgain({ all: true }),
    onAccount: refreshUser,
    onState: (s) => frame()?.setLive(s),
  }, { events: ['links'] });
}

/**
 * What the server said while Cronum Work had the window put away (paused), read once on resume():
 * the shell keeps this device's copy up to date meanwhile (fresh.js), and reading here on every
 * notice as well was each request twice, a phone's data too.
 * `all`: the channel came back after a cut, or the signal did, and everything is read again.
 */
const missed = { view: false, workspace: false, all: false, links: [] };

/** What a notice, or the signal back, asks to read: now, or, put away, once the window is back. */
function readAgain({ view = false, workspace = false, all = false, links = [] }) {
  if (paused) {
    missed.view ||= view;
    missed.workspace ||= workspace;
    missed.all ||= all;
    missed.links.push(...links);
    return;
  }
  // A link of a task changed (Cronum Work): only the detail's Linked row reads again.
  if (links.length) refreshLinks(links);
  if (all) {
    retry().catch(() => {});
    return;
  }
  // What a notice says is often what is drawn already: then nothing is drawn again.
  if (view) loadView({ quiet: true, ifChanged: true });
  if (workspace) {
    loadWorkspace().catch(() => {});
    loadArchived();
  }
}

/** Back on screen: what the window missed while it was put away, read once. */
function catchUp() {
  const was = { ...missed, links: missed.links.splice(0) };
  Object.assign(missed, { view: false, workspace: false, all: false });
  if (was.view || was.workspace || was.all || was.links.length) readAgain(was);
}

/** With the workspace loaded from the server: the frame, the live channel, and where to start. */
async function startApp(target) {
  await enterApp();
  showFrame();
  connectChannel();
  await readArchived(target);
  openStart(startingView(target));
  asked.open();
}

/**
 * The start with this device's copy of the person last signed in (copy.js):
 * the frame and the view are drawn from it before the server answers anything,
 * so the first paint is already the whole page; then the server is asked, and
 * what it says is drawn in place —the same view, the same scroll, the task
 * open—. If the session is gone, projects:unauthorized forgets the copy and starts
 * again, which asks to sign in; if it is someone else's, nothing of the copy
 * stays and the app starts as it would without one; without a network, what
 * was kept is what can be consulted, with the banner that says so.
 */
async function startFromCopy(copy, target) {
  state.projects = copy.projects;
  const start = startingView(target);
  restoreCopy(copy, start.view);
  state.detailId = start.task;
  if (start.view.kind === 'project' && copy.stats?.id === start.view.id) seedDashboard(copy.stats);
  const language = currentLanguage();
  showFrame();

  try {
    await loadWorkspace();
  } catch (err) {
    // The session is gone: projects:unauthorized is already starting again.
    if (err instanceof SessionExpired) return;
    state.offline = true;
    if (!(err instanceof Offline)) toast(err.message, { error: true });
    // What was kept is what is consulted; the banner retries, and so does the network coming back.
    await enterApp();
    connectChannel();
    // A start view the copy didn't draw (a notice's project, not the last one opened) is looked
    // for among what the device keeps, or says it isn't on this device: «Loading…» waited for good.
    if (state.loading) loadView({ quiet: true });
    notify();
    return;
  }

  if (state.user?.id !== copy.user.id) {
    // Another person's session (signed in elsewhere on this device): what was
    // drawn goes, and keepWorkspace has already let go of the copy.
    Object.assign(state, { archived: [], groups: [], project: null, tasks: [], dependencies: [], detailId: null });
    await startApp(target);
    return;
  }

  await enterApp();
  // The account's language changed elsewhere since the copy: the frame speaks the new one.
  if (currentLanguage() !== language) {
    showFrame();
    relabel();
  }
  connectChannel();
  await readArchived(target);
  // With the server's projects the start may go elsewhere (the project went,
  // or now there is only one): only then does the view change.
  const now = startingView(target);
  if (!sameView(now.view, state.view)) openStart(now);
  else loadView({ quiet: true, ifChanged: true });
}

/**
 * The start that waits for Projects' server, in Cronum Work with someone signed in to the shell and
 * no copy of theirs to draw (none on this device, or someone else's): the frame, empty, saying it
 * needs the connection, not Projects' own sign-in form inside its window —the person is signed in,
 * the server just can't be reached—. Nothing of anyone is drawn nor can be changed until the server
 * says who is in; then the start goes on as always (goOn): when the signal is back, on the banner's
 * Retry, or on coming back to the page.
 */
let waitingFor = null;

function startWaiting(target, err) {
  waitingFor = { target };
  Object.assign(state, { waiting: true, offline: true, loading: false });
  if (!(err instanceof Offline)) toast(err.message, { error: true });
  showFrame();
}

/** The server asked again, for the start that waited: answered, it goes on as always. */
async function goOn() {
  const waiting = waitingFor;
  if (!waiting || waiting.asking) return;
  waiting.asking = true;
  try {
    await loadWorkspace();
  } catch (err) {
    waiting.asking = false;
    // Still no signal (the queue's probe asks again), or the session gone (projects:unauthorized
    // starts again): it keeps waiting, with its banner's Retry. A server in trouble says so.
    if (!(err instanceof Offline) && !(err instanceof SessionExpired)) toast(err.message, { error: true });
    state.offline = true;
    paintOffline();
    return;
  }
  // Put away meanwhile (unmount): nothing to go on with.
  if (waitingFor !== waiting) return;
  waitingFor = null;
  state.waiting = false;
  await startApp(waiting.target);
}

const signInApp = () => ({ ...APP, tagline: t('about.tagline') });

async function start() {
  // The page's address and theme are Projects' on its own; in Cronum Work, the shell's.
  if (!place.embedded) {
    tidyAddress();
    applyTheme();
  }
  const target = takeNoticeTarget();
  // Right after a session that went, nothing is drawn from the device.
  const fresh = takeFreshStart();
  if (fresh) forgetCopy({ keepQueue: true });
  // In Cronum Work the shell already knows who is signed in: a copy of someone else is not drawn
  // for them, not even for the moment the server takes (copy.js readCopy).
  const host = place.services?.user?.() ?? null;
  const copy = fresh ? null : await readCopy({ whose: host?.id ?? null });
  // The language of the person whose copy it is; without one, the sign-in
  // screen speaks the one saved in this browser (the browser's own the first
  // time), and the account's own comes right after signing in. In Cronum Work,
  // the shell's, the same in every window.
  const shared = place.services?.language?.current?.();
  await loadLanguage(shared || (copy ? copy.user.prefs?.lang ?? 'auto' : savedLanguage())).catch(() => {});
  if (place.embedded) translateDom(place.root);
  connectInterface();
  if (!place.embedded) {
    watchVersion();
    // The link of a confirmation mail (/?verify=…): confirmed on opening the app.
    confirmEmailFromLink();
  }

  if (copy) {
    await startFromCopy(copy, target);
    return;
  }

  try {
    await loadWorkspace();
  } catch (err) {
    // Someone is signed in to the shell and the server can't be reached: the frame waits.
    if (!(err instanceof SessionExpired) && host?.id != null) {
      startWaiting(target, err);
      return;
    }
    // The session is no longer valid: the local copy must not stay around either.
    if (err instanceof SessionExpired) await forgetCopy({ keepQueue: true });
    else toast(err instanceof Offline ? t('errors.offline') : err.message, { error: true });
    // The suite's sign-in: the provider's page, or the form with its second
    // step, a forgotten password and the links of an invitation.
    await signIn({ app: signInApp(), config: await API.config().catch(() => null), root: place.root });
    await loadWorkspace();
  }
  await startApp(target);
}

/*
 * Safety net against the blank screen.
 *
 * Any exception on the way to the frame or the sign-in screen leaves the screen
 * empty and unexplained, which is the worst possible failure: it looks as if
 * the app were broken for good. If neither is there after a few seconds, a
 * notice is shown with a button to reload skipping the cache.
 */
/** How long the safety net waits for the server before taking it for no signal. */
const REACH_MS = 5000;

/** Whether the server answers now, within a few seconds: any answer, even an error, is a server there (sync.js's probe). */
function reachable() {
  return Promise.race([
    ping().then(() => true, (err) => !(err instanceof Offline)),
    new Promise((resolve) => { setTimeout(resolve, REACH_MS, false); }),
  ]);
}

function showBootFailed() {
  if (place.root.querySelector('.kit-app, .kit-signin')) return;
  const reload = el('button', { class: 'kit-btn kit-btn--primary', type: 'button', text: t('app.bootFailed.reload') });
  reload.addEventListener('click', async () => {
    try {
      // Only with signal: without it the copies are all there is to start from, and throwing them
      // away would leave nothing to open.
      if (await reachable()) {
        // Projects' own worker and caches, and in a host (Cronum Work) the host's one worker at /,
        // which keeps every module's code, Projects' too, in its caches (`work-…`): without it the
        // page came back from the same copy, with the same failure. Never the other modules' own
        // copies under their paths. The kit names a module's caches after its path
        // (`/projects/projects-v9`); an app's at /, a host's too, without a slash.
        const scopes = new Set([BASE, '/']);
        const registrations = await navigator.serviceWorker?.getRegistrations?.() || [];
        await Promise.all(registrations.filter((r) => scopes.has(new URL(r.scope).pathname)).map((r) => r.unregister()));
        const ours = (key) => !key.startsWith('/') || (BASE !== '/' && key.startsWith(BASE));
        const keys = await caches?.keys?.() || [];
        await Promise.all(keys.filter(ours).map((k) => caches.delete(k)));
      }
    } catch { /* it does not matter: what counts is reloading */ }
    place.reload({ fresh: true });
  });
  place.root.append(el('div', { class: 'boot-failed', role: 'alert' },
    el('div', { class: 'kit-blank' },
      el('span', { class: 'kit-blank__icon' }, icon('refresh')),
      el('strong', { text: t('app.bootFailed.title') }),
      el('p', { text: t('app.bootFailed.text') }),
      reload)));
}

/* ---------------------------------- mount --------------------------------- */

/** Unsubscribes render from the store's changes. */
let unsubscribe = null;
/** The safety net's timer (showBootFailed). */
let bootCheck = null;

/**
 * Projects' own parts, which frame.js moves into the kit's frame: the views
 * and the projects into the sidebar, the open view into the main pane, the
 * open task into the detail pane; and where its dialogs go (modals.js). They
 * wait hidden until the frame takes them, and are found by `data-part` inside
 * Projects' root, never by id: in Cronum Work Tasks has parts of the same name.
 *
 * The parts' `hidden` attribute only works through the browser stylesheet's
 * `[hidden] { display: none }` rule, which loses against any rule of our own
 * that declares display: styles.css makes it win (the smoke test checks both).
 */
function buildParts(root) {
  root.append(
    el('div', { 'data-part': 'parts', hidden: true },
      el('div', { 'data-part': 'nav', class: 'projects-nav' },
        el('div', { 'data-part': 'project-list', class: 'projects-nav__list' })),
      el('main', { 'data-part': 'main', class: 'main' }),
      el('aside', { 'data-part': 'detail', class: 'detail', 'data-i18n-attr': 'aria-label:nav.taskDetail' })),
    el('div', { 'data-part': 'modals' }));
}

/**
 * Projects drawn into `root`: the whole page on its own (boot.js, `ctx` null),
 * or a window of Cronum Work's one-document shell, whose `ctx` gives the
 * window's route, whether it has the keyboard, and the shell's theme and
 * language (place.js). Answers what the shell needs to put it away, pause it
 * and send it somewhere.
 *
 * @param {HTMLElement} root
 * @param {object|null} [ctx]
 * @returns {Promise<{ unmount: Function, pause: Function, resume: Function, open: Function, title: Function }>}
 */
export async function mount(root, ctx = null) {
  placeIn(root, ctx);
  restarting = false;
  paused = false;
  Object.assign(missed, { view: false, workspace: false, all: false, links: [] });
  waitingFor = null;
  state.waiting = false;
  deferred.clear();
  pending.clear();
  drawnFor = null;
  buildParts(root);
  unsubscribe = subscribe(render);
  watchSession();
  readAskedSettings();
  // The queue of changes made without a signal (sync.js): it sends once the server says who is in.
  openSync({
    onOffline: (offline) => {
      state.offline = offline;
      paintOffline();
      // An offer's buttons are greyed out without signal, and back with it (views.js offerCard).
      if (state.offers?.length) notify('sidebar');
      // Back: what is shown may be old, and what was made meanwhile has gone (or goes now); a
      // start that waited goes on.
      if (offline) return;
      if (waitingFor) goOn().catch(() => {});
      else if (state.user) readAgain({ all: true });
    },
    onCount: (n) => {
      state.pending = n;
      paintOffline();
    },
    // What the server, in trouble, didn't take while there is a signal: the banner says it.
    onUnsent: (n) => {
      state.unsent = n;
      paintOffline();
    },
    onCreated: adoptId,
    onDropped: changeDropped,
    onSent: changesSent,
  });
  place.watch((route) => openRoute(route));
  // If neither the frame nor the sign-in screen is there after a few seconds, the net above.
  bootCheck = setTimeout(showBootFailed, 4000);

  try {
    await start();
  } catch (err) {
    toast(err.message, { error: true });
  }

  return {
    title: () => viewTitle(),
    /**
     * Nothing drawn until resume(), nor the repaint of a width still changing (`resizing`). A day
     * picked in the open task and not saved yet is saved, as when the app goes to the background:
     * what that changes on screen is drawn on resume().
     */
    pause: () => {
      paused = true;
      clearTimeout(widthRepaint);
      flushDateFields();
    },
    /**
     * What changed meanwhile, drawn once; the view too when its width or the day changed. And what
     * the live channel said while it was put away, read once now (catchUp).
     */
    resume: () => {
      if (!paused) return;
      paused = false;
      const zones = new Set(deferred);
      deferred.clear();
      if (drawnFor !== drawingFor()) zones.add('main');
      render(zones);
      catchUp();
    },
    open: (route) => openRoute(route),
    unmount: () => {
      // A day picked a moment ago in the open task is the person's: saved before Projects goes (the
      // change waits in the queue, and fresh.js sends it while Projects is off the page).
      flushDateFields();
      clearTimeout(bootCheck);
      waitingFor = null;
      clearTimeout(widthRepaint);
      live?.stop();
      live = null;
      // The banner without a signal listens to the page's offline and online: made again on mounting.
      signalBanner?.stop();
      signalBanner = null;
      updates?.stop?.();
      updates = null;
      unsubscribe?.();
      unsubscribe = null;
      // Settings open: closed, so their listener on the page goes too.
      settingsOpen?.close?.();
      settingsOpen = null;
      pending.clear();
      deferred.clear();
      closeSync();
      dropFrame();
      forgetViews();
      placeOut();
      root.replaceChildren();
    },
  };
}

/**
 * This device's copy brought up to date while Projects is not on screen (fresh.js): Cronum Work's
 * shell calls it for a module it isn't showing, mounted or not. Nothing is drawn.
 */
export { refreshDevice } from './fresh.js';
