/**
 * Changes that must not be lost: kept on the device first, sent when they can be.
 *
 * Every change Projects can make without a signal (a project's or a task's: creating, editing,
 * moving, linking, deleting) goes through the kit's outbox (suite/outbox.js), in the same
 * database as the device's copy (copy.js, `proyectos-local`). With a signal it leaves at once and
 * the caller gets the server's answer as before (`{ answer }`), drawn as it always was. Without
 * one it waits on the device (`{ queued: true }`): the caller draws it itself (offline-model.js),
 * and it is sent, in order and once, when the signal is back —each change carries its own
 * Idempotency-Key, so one sent again after a lost answer is done once—.
 *
 * Something created offline has a provisional id (`tmp-…`); what is done to it afterwards points
 * at that id, and the kit points it at the real one when the creation goes through (onCreated).
 * The server's ids are numbers: the queue swaps a provisional id with a string of digits, and
 * `numericIds` gives the fields that name something their number back.
 *
 * A change the server refuses when the queue sends it (the task was deleted meanwhile, a link
 * would close a cycle) can't be fixed by sending it again: it is dropped and said (onDropped).
 * Two people changing the same thing: the last change wins, as between two tabs.
 *
 * A server in trouble (a 5xx) or busy (429) doesn't refuse a change: the kit's queue keeps it, and
 * what comes after it, as it does without a signal. With the signal there that used to pass
 * without a word —the change drawn as made, the count of what waits shown only with the offline
 * banner— and one the server always failed held everything behind it unseen. Now what waits so
 * is counted apart (onUnsent), for the app to say it with a way to try
 * again, and is tried again by itself, less often each time, while Projects is on the page.
 *
 * Offline is known by a request that found no signal, or the browser saying so. Then nothing
 * waits for the server: changes go straight to the queue, and a light question now and then
 * (`/version`) finds out when it is back. The team (members, offers) and rescheduling are not
 * queued: they need the server's answer to mean anything.
 *
 * Made on mount and stopped on unmount (Cronum Work mounts and unmounts its modules in one page):
 * a change made as Projects goes stays in the queue. Cronum Work's shell mounts only the module on
 * screen, so a queue that waited for the next mount waited days for ticks made on a phone:
 * while Projects is off the page, fresh.js sends what goes cleanly (sendAway),
 * and the rest waits for the next mount, which settles it with the person in front.
 */
import { createOutbox, sendWhileAway, waits, tempId, isTempId } from '../suite/outbox.js';
import { watchSignal } from '../suite/signal.js';
import { Offline, SessionExpired, sendKeyed, ping } from './api.js';
import { deviceStore } from './copy.js';
import { numericIds } from './offline-model.js';

export { tempId, isTempId };

/** One sender at a time of the same queue: this tab's, another tab's, and fresh.js's. */
const LOCK = 'proyectos-outbox';

/** A change as it goes: its id as its Idempotency-Key, and the ids that name something as numbers. */
const sendOp = (op) => sendKeyed(op.method, op.path, numericIds(op.body), op.id);

/** A creation's answer names it: a project or a task (`id`), a link (`dependency.id`). */
const createdId = (answer) => answer?.id ?? answer?.dependency?.id;

/** Offline, the server is asked whether it is back: first after a moment, then less often. */
const PROBE_FIRST_MS = 3000;
const PROBE_MAX_MS = 30000;

/** What a server in trouble didn't take is sent again by itself: after half a minute, then less often. */
const AGAIN_FIRST_MS = 30000;
const AGAIN_MAX_MS = 300000;

let outbox = null;
let onPage = false;
/**
 * Whether the server has said who is signed in, and the device's copy (and so the queue) is theirs
 * (copy.js keepWorkspace): until then nothing is sent. A queue left by someone else on this device
 * must be wiped, never sent with this person's session.
 */
let ready = false;
let offline = false;
/** How many changes wait to be sent. */
let waiting = 0;
/** Callers waiting for their change's answer, by the change's id. */
const waiters = new Map();
/** Creations whose caller got the answer as they went: none of them needs its id adopted. */
const answeredNow = new Set();
/** Changes made without a signal that went in the send under way (onSent). */
let sentLater = 0;
/**
 * Whether the last answer to a change was the server in trouble or busy (a 5xx, a 429…), which the
 * kit's queue waits on: what is left after a send then is waiting for the server, not the signal.
 */
let troubled = false;
/** How many changes wait for a server in trouble while there is a signal (onUnsent): 0 when none, or offline. */
let unsent = 0;
/** Their next try, while Projects is on the page. */
const again = { timer: null, wait: AGAIN_FIRST_MS };

let handlers = {
  onOffline: () => {},
  onCount: () => {},
  onUnsent: () => {},
  onCreated: () => {},
  onDropped: () => {},
  onSent: () => {},
};

/** Whether the signal is known to be gone: the browser says so, or the last request found none. */
export const isOffline = () => offline || globalThis.navigator?.onLine === false;
export const pendingCount = () => waiting;
/** How many changes the server didn't take while there is a signal (a 5xx, busy): they wait, and are tried again. */
export const unsentCount = () => unsent;

function setOffline(value) {
  if (value) watchForSignal();
  if (offline === value) return;
  offline = value;
  handlers.onOffline(value);
}

/* --------------------------------- probe ---------------------------------- */

/**
 * The question is the kit's (signal.js), as every module asks it: Projects' `/version` through
 * its client (ping), where an error the server answered is a server that can be reached; asked
 * only while Projects is on the page (closeSync stops it). Once back, what waits goes.
 */
const probe = watchSignal({
  ask: () => ping(),
  answered: (err) => !(err instanceof Offline),
  onBack: () => {
    setOffline(false);
    flush({ force: true });
  },
  active: () => onPage,
  firstMs: PROBE_FIRST_MS,
  maxMs: PROBE_MAX_MS,
});

function watchForSignal() {
  probe.lost();
}

/** Whether the signal is back, asked now (the browser says it is, the person asked to retry). */
export function checkSignal() {
  if (offline) probe.check();
}

/** A request somewhere else found no signal (a read): the app is offline until the probe says otherwise. */
export function sawNoSignal() {
  setOffline(true);
}

/** A request somewhere else got an answer: the signal is there. */
export function sawSignal() {
  if (offline) {
    setOffline(false);
    flush({ force: true });
  }
}

/* --------------------------------- outbox --------------------------------- */

const settleWaiter = (op, how, value) => {
  const waiter = waiters.get(op.id);
  if (!waiter) return false;
  waiters.delete(op.id);
  waiter[how](value);
  return true;
};

function makeOutbox() {
  return createOutbox({
    local: deviceStore(),
    lockName: LOCK,
    // Not ready: the kit's queue waits, as for a server in trouble (its own `online` listener too).
    send: (op) => (!ready ? Promise.reject(Object.assign(new Error('not_ready'), { status: 503 }))
      : sendOp(op)).then((answer) => {
      setOffline(false);
      troubled = false;
      // Nobody waiting: it was made without a signal, and goes now.
      if (!settleWaiter(op, 'resolve', { answer })) sentLater += 1;
      else if (op.tempId) answeredNow.add(op.id);
      return answer;
    }, (err) => {
      if (err instanceof Offline) setOffline(true);
      // The server in trouble or busy: the kit keeps the change and what comes after it. Not before
      // the queue is ready (that wait is this tab's), nor a session gone (that starts again).
      else if (ready && waits(err) && !(err instanceof SessionExpired)) troubled = true;
      throw err;
    }),
    idOf: createdId,
    onCount: (n) => {
      waiting = n;
      handlers.onCount(n);
      if (!n) noteUnsent(0);
    },
    // Gone at once, with its caller waiting: its provisional id was never drawn nor kept, so there
    // is nothing to point at the real one (and the whole copy is not read again for it).
    onCreated: (event) => {
      if (!answeredNow.delete(event.op.id)) return handlers.onCreated(event);
      return undefined;
    },
    // Refused (or a 409, which nothing here sends): the caller waiting hears it; queued from
    // earlier, the app says so and reads the server's version.
    onDropped: ({ op, error }) => {
      if (!settleWaiter(op, 'reject', error)) handlers.onDropped({ op, error });
    },
    onConflict: ({ op, error }) => {
      if (!settleWaiter(op, 'reject', error)) handlers.onDropped({ op, error });
    },
  });
}

/** Projects put on the page: the queue listens and sends from now on. */
export function openSync(next) {
  handlers = { ...handlers, ...next };
  if (onPage) return;
  outbox = makeOutbox();
  onPage = true;
  outbox.count().catch(() => {});
}

/**
 * The server said who is signed in and the device's copy is theirs: what waits may go now. → the
 * send that starts then (what flush answers), or null when it was ready already: the store waits
 * for it before reading a view, so what was made without a signal is in what it reads.
 */
export function syncReady() {
  if (ready || !onPage) return null;
  ready = true;
  return flush({ force: true });
}

/** Projects taken off the page: nothing is sent nor asked, and what waits stays for the next mount. */
export function closeSync() {
  outbox?.stop();
  onPage = false;
  ready = false;
  probe.stop();
  stopTrying();
  troubled = false;
  unsent = 0;
}

/* ------------------------- a server in trouble ---------------------------- */

/**
 * After a send: how many changes the server in trouble left waiting, while there is a signal. Said
 * (onUnsent) when it changes, and tried again by itself while it lasts; without a signal it is the
 * offline banner's, and the probe's, to say and to try.
 */
function noteUnsent(left) {
  const n = left && troubled && ready && !isOffline() ? left : 0;
  if (n) tryAgainLater();
  else stopTrying();
  if (n === unsent) return;
  unsent = n;
  handlers.onUnsent(n);
}

function tryAgainLater() {
  if (again.timer || !onPage) return;
  again.timer = setTimeout(() => {
    again.timer = null;
    again.wait = Math.min(again.wait * 2, AGAIN_MAX_MS);
    flush().catch(() => {});
  }, again.wait);
  // A page closes whenever it likes; a test isn't kept open by it.
  again.timer.unref?.();
}

function stopTrying() {
  clearTimeout(again.timer);
  Object.assign(again, { timer: null, wait: AGAIN_FIRST_MS });
}

/**
 * Sends what waits. Offline it tries nothing and asks whether the signal is back; `force` sends
 * anyway (the signal is back). → how many are left. When something made without a signal went,
 * onSent({ sent, left }): the app reads the server's version of what it drew itself.
 */
export async function flush({ force = false } = {}) {
  if (!onPage || !outbox) return waiting;
  const box = outbox;
  if (!force && isOffline()) {
    setOffline(true);
    checkSignal();
    return box.count();
  }
  try {
    // A send already under way is joined (the kit answers null then), and it may have stopped
    // before this one's reason to send came (the queue not ready yet, at the start): once more.
    if ((await box.flush()) === null && ready) await box.flush();
  } catch { /* it waits for the next try */ }
  const left = await box.count();
  noteUnsent(left);
  if (sentLater) {
    const sent = sentLater;
    sentLater = 0;
    handlers.onSent({ sent, left });
  }
  return left;
}

/**
 * A change. → `{ answer }` with the server's answer when it went now, `{ queued: true }` when it
 * waits on the device for the signal. A refusal of the server throws, as the API's calls do.
 * `tempId`: the provisional id of what this change creates.
 */
export async function write({ method, path, body = null, tempId: provisional = null }) {
  if (!outbox) throw new Offline();
  const op = await outbox.add({ method, path, body, tempId: provisional });
  const answered = new Promise((resolve, reject) => waiters.set(op.id, { resolve, reject }));
  answered.catch(() => {});
  if (!isOffline()) {
    await flush();
    // A send that had just finished when this was added doesn't take it: once more.
    if (waiters.has(op.id) && !isOffline()) await flush();
  } else {
    checkSignal();
  }
  if (waiters.has(op.id)) {
    // It waits for the signal: whoever sends it later finds nobody waiting, and that's right.
    waiters.delete(op.id);
    return { queued: true };
  }
  return answered;
}

/** Whether Projects is on the page (mounted, on screen or put away): its own queue sends then. */
export const onThePage = () => onPage;

/** The change the server refused while Projects was away: not sent again until Projects' own queue settles it. */
let refusedAway = null;

/**
 * What Projects left queued, sent while it isn't on the page (fresh.js): the kit's sendWhileAway,
 * with this queue's lock and send rules. `owner` is whoever the server says is signed in, whose the
 * queue is (fresh.js makes sure; the changes carry no owner of their own). Only what the server
 * takes cleanly goes: a conflict, a refusal, no signal or a server in trouble stops it, and that
 * change and the rest wait for the next mount, whose queue says so to the person. A refused change
 * is not sent again from here: every notice of a project the person is in calls fresh.js, and the
 * same refusal on each of them would only load the server. `onCreated` hears a provisional id
 * that became a real one, as the outbox's does. → the kit's report, or null when Projects is on
 * the page (its own queue sends).
 */
export async function sendAway({ owner, onCreated = () => {} }) {
  if (onPage) return null;
  let last = null;
  const report = await sendWhileAway({
    local: deviceStore(), owner, lockName: LOCK, idOf: createdId, onCreated,
    send: (op) => {
      last = op;
      return sendOp(op);
    },
    skip: (op) => op.id === refusedAway,
  });
  if (report.stopped instanceof Error && !waits(report.stopped)) refusedAway = last?.id ?? null;
  return report;
}
