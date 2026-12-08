/**
 * Where Projects is: the whole page on its own (boot.js), or a window of Cronum Work's
 * one-document shell (mount(root, ctx), suite-core's window manager), with other modules in the
 * same document. Every address read, every listener on the page and every piece Projects hangs
 * goes through here (the kit's createPlace) instead of `location`, `history` and `document.body`,
 * so two modules in one document don't read each other's address, keep each other's listeners or
 * find each other's parts.
 *
 * Projects keeps no route in the path: the view is the app's state. What an address says to it
 * is in its query —a notice's or a link's target (`?project=3&task=41`, server/cards.js) and a
 * section of Settings another module sent the person to (`?settings=`)—, so that is its route:
 * the page's own query on its own, the window's route in Cronum Work.
 *
 * In Cronum Work the window's route is also a step of its history, as in Tasks and Notes: what
 * the person opens (a project, a task, «Next») is a new one, which Back undoes; what Projects
 * does by itself (its start, a route the shell gave it, a task thrown away) is written over the
 * last one (show).
 */
import { createPlace } from '../suite/mount.js';

/** The route last said to the shell: the one it would hand back is no news. */
let shown = null;

/**
 * The person's press, tap or key being answered now inside Projects' window, heard on its way
 * down (capture), before whatever answers it: a view it opens is the person's, a new step of the
 * window's history. Only the browser's own (`isTrusted`), never one made by code.
 */
let press = null;
/** Inside `place.step(fn)`: what fn opens is the person's, though no press of theirs is on its way. */
let stepping = false;
/** What the person does that may open something: a click or a tap, a key, a form sent, a choice. */
const PRESSES = ['click', 'pointerup', 'touchend', 'keydown', 'submit', 'change'];
const heard = (ev) => { if (ev.isTrusted) press = ev; };
/**
 * Whether that press is being answered right now: its event is still on its way. Once the
 * browser is done with it, it says so (`eventPhase` back to Event.NONE, 0), so what comes after
 * —the server's answer, a timer— is never taken for the person's doing.
 */
const pressing = () => press !== null && press.eventPhase !== 0;

/** The query of a route (`?project=3&task=41`, or a whole URL): what comes after `?`, before any `#`. */
export function queryOf(route = '') {
  const text = String(route ?? '');
  const start = text.indexOf('?');
  if (start < 0) return new URLSearchParams();
  const end = text.indexOf('#', start);
  return new URLSearchParams(text.slice(start + 1, end < 0 ? undefined : end));
}

const here = createPlace({
  // A shell that says nothing of the focus, or can't, leaves the keyboard Projects'.
  active: (said) => said ?? true,
  // `fresh`: the page again skipping the cache, the safety net against a blank screen.
  reload: true,
  own: {
    /** One of Projects' own parts (`data-part`), looked up inside its root: ids would be shared with the other modules. */
    part(name) { return here.place.root.querySelector(`[data-part="${name}"]`); },
    /**
     * Whether newer code took over the page in Cronum Work (the shell's `ctx.lateCode()`, which then
     * shows its notice of the new version): a module imported now would come from the new copy and
     * meet the old ones already in memory, so what Projects loads late (Settings) waits for that
     * reload. Never on its own page, nor with a shell from before it.
     */
    get lateCode() { return here.lateCode(); },

    /** What the address says: the page's query on its own, the window's route in Cronum Work. */
    get query() { return queryOf(here.route()); },

    /**
     * Takes these parameters off the address without a new entry in the history, so that
     * reloading (or the shell coming back to the window) doesn't act on them again.
     */
    forget(names) {
      if (here.place.embedded) {
        const query = queryOf(here.route());
        for (const name of names) query.delete(name);
        const rest = String(query);
        const route = rest ? `?${rest}` : '';
        shown = route;
        here.navigate(route, { replace: true });
        return;
      }
      const clean = new URL(window.location.href);
      for (const name of names) clean.searchParams.delete(name);
      history.replaceState(null, '', clean.pathname + clean.search);
    },

    /**
     * The view on screen as a route (`?project=3&task=41`, `?view=next`), so that Cronum Work's
     * shell shows it in its address and comes back to it; null for what no address opens (a
     * search), which leaves the route as it was. What the person opened —the view changed while
     * their press is answered, or inside step()— is a new step of the window's history, so Back
     * returns from it; anything else is written over the last step: the start, a route the shell
     * gave (`step: false`), a task thrown away, a project's new id, what the server's answer brings.
     * On its own the address stays as it is, as it always has: the view is the app's state.
     */
    show(route, { step = true } = {}) {
      if (!here.place.embedded || route == null || route === shown) return;
      shown = route;
      here.navigate(route, { replace: !(step && (stepping || pressing())) });
    },

    /**
     * Runs `fn` as the person's doing: the view it opens is a new step, though no press of theirs
     * is on its way. The kit's Escape and its swipe from the edge close the task without one (the
     * key may come from outside the window, the swipe ends after its slide). → what fn answers.
     */
    step(fn) {
      const was = stepping;
      stepping = true;
      try {
        return fn();
      } finally {
        stepping = was;
      }
    },

    /**
     * Cronum Work's shell has the window at `route` now, having sent it there itself (Back, a link
     * opened from another module, a notice): what Projects shows next is told against that one.
     */
    arrived(route) {
      if (here.place.embedded) shown = route;
    },

    /** Called with the route when Cronum Work's shell changes it (Back, a link opened from elsewhere). */
    watch(fn) {
      here.onRoute((route) => {
        if (route === shown) return;
        shown = route;
        fn(route);
      }, { signal: here.place.signal });
    },
  },
});

/**
 * `place`: the address and the steps above, and the kit's `embedded`, `root`, `mounted`,
 * `services`, `active`, `signal` (aborted by unmount(), and by the shell), `retitle()` and
 * `reload({ fresh })`.
 */
export const { place } = here;

/** Set by mount(): from now on Projects lives in `root`, with the window's `ctx` in Cronum Work. */
export function placeIn(root, context = null) {
  here.placeIn(root, context);
  shown = context ? context.route() : null;
  press = null;
  // Only a window's route is a step of a history: on its own nothing reaches the address.
  if (context) for (const type of PRESSES) root.addEventListener(type, heard, { capture: true, signal: place.signal });
}

/** Set by unmount(): every listener added through `place.signal` goes, and the place with it. */
export function placeOut() {
  here.placeOut();
  shown = null;
  press = null;
  stepping = false;
}
