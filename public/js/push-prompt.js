/**
 * The offer to turn notices on, under the header on entering Projects.
 *
 * Projects' notices —a task given to the person, one they can start now that waited on another,
 * the morning summary of what is due— only reach a device that turned them on (server/notices.js
 * sends by push alone), and a new account has none: until someone found Settings › Notices ›
 * «Turn on for this device», «What you hear about» showed its switches on and nothing came.
 * Tasks has had this offer for its own notices; this one says what
 * Projects tells, and turns them on with the kit's own subscribePush, as Settings does.
 *
 * It shows only where one tap turns them on: the server has push keys, the browser can still be
 * asked (not refused already, not an iPhone tab that must be installed first, never inside Cronum
 * Work's app on a phone, whose notices are its own) and this device has no subscription yet. In
 * Cronum Work one subscription of the host's worker serves every module: if Tasks turned them on
 * here, Projects asks nothing. Nor does it offer them to whoever turned every kind off. Closed, it
 * doesn't come back for a month.
 *
 * The browser asks for the permission only straight from the tap (Safari is strict about it), so
 * the kit's Settings, which subscribe, are loaded before the banner shows: the tap calls them with
 * nothing awaited on the way.
 */
import { t } from '../suite/i18n.js';
import { pushSupport } from '../suite/push.js';
import { workerRegistration } from '../suite/worker.js';
import { state } from './store.js';
import { APP, frame, showBanner, hideBanner } from './frame.js';
import { errorMessage } from './api.js';
import { toast } from './util.js';
import { place } from './place.js';

/** When the offer was closed last (Projects' own: the app's id first, as every key of its in the browser). */
export const POSTPONED_KEY = 'proyectos.notices.postponed';
const ONE_MONTH = 30 * 24 * 60 * 60 * 1000;
/** How long to wait for the worker that keeps the subscription before giving up asking. */
const WORKER_WAIT_MS = 5000;
/** The kinds of notice there are (server/notices.js), each one a switch in Settings. */
const KINDS = ['assigned', 'unblocked', 'due'];

const postponedAt = () => {
  try { return Number(localStorage.getItem(POSTPONED_KEY)) || 0; } catch { return 0; }
};
const postpone = () => {
  try { localStorage.setItem(POSTPONED_KEY, String(Date.now())); } catch { /* private mode: it may come back */ }
};

/**
 * Whether to offer them, from what decides it: the server's push config, what the browser says
 * (the kit's pushSupport), whether this device has a subscription (null: it couldn't tell, so
 * nothing is offered), the person's notice preferences and when the offer was last closed.
 */
export function offerWanted({ push, support, subscribed, notices = {}, postponed = 0, now = Date.now() }) {
  if (!push?.enabled || support !== 'prompt' || subscribed !== false) return false;
  if (KINDS.every((kind) => notices[kind] === false)) return false;
  return now - postponed >= ONE_MONTH;
}

/** Whether the worker that shows the notices has a subscription on this device; null when it can't tell. */
async function subscribedHere() {
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), WORKER_WAIT_MS); });
  try {
    const registration = await Promise.race([workerRegistration(), late]);
    if (!registration?.pushManager) return null;
    return Boolean(await registration.pushManager.getSubscription());
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Shows the offer if it can be acted on (main.js, once the server said who is in). Silent otherwise. */
export async function offerNotices() {
  const ask = { push: state.push, support: pushSupport(), notices: state.user?.prefs?.notices, postponed: postponedAt() };
  // What costs nothing first: most starts end here.
  if (!offerWanted({ ...ask, subscribed: false })) return;
  if (!offerWanted({ ...ask, subscribed: await subscribedHere() })) return;
  // Newer code took over the page in Cronum Work: the kit's Settings, imported now, would not fit the
  // old kit in memory (place.js lateCode). The offer waits for the reload.
  if (place.lateCode) return;
  const { subscribePush } = await import('../suite/settings.js');
  // Put away meanwhile (Cronum Work unmounted the window): nowhere to show it.
  if (!frame()) return;
  showBanner('push', () => ({
    kind: 'accent',
    iconName: 'bell',
    text: t('push.offer.text', { app: APP.name }),
    action: {
      // A word, as Tasks' offer has it: the kit's «Turn on for this device» left the sentence a
      // column of single words in a narrow window of Cronum Work.
      label: t('push.offer.enable'),
      // Straight from the tap: the browser's question comes first thing in subscribePush.
      onClick: () => {
        subscribePush().then(() => {
          hideBanner('push');
          toast(t('kit.notifications.enabled'));
        }, (err) => {
          // Refused (or the question dismissed): not offered again for a month. Anything else is
          // said, and the banner stays to try again.
          if (err?.message === 'not_allowed') {
            hideBanner('push');
            postpone();
            toast(t('kit.notifications.notAllowed'), { error: true });
          } else {
            toast(errorMessage(err), { error: true });
          }
        });
      },
    },
    onClose: postpone,
  }));
}
