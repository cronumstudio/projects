/**
 * Notices on people's devices: what Projects tells whom, and when. Sending
 * them is the suite's (suite/push.js, modules.push); this decides the rest.
 *
 * Three kinds, each one switchable in Settings (prefs.notices):
 *
 *  · assigned  — someone else gave you a task. Grouped for a few seconds: a
 *                plan with twelve tasks for you, dictated to Claude, is one
 *                notice, not twelve.
 *  · unblocked — what your task was waiting for is done: you can start.
 *  · due       — once a day, a summary of what of yours is due today or
 *                tomorrow and what went past its date yesterday. One notice
 *                a day and not one per task: in a project with fifty tasks,
 *                a notice per event is noise. Not in a host
 *                that sends its own daily summary (Cronum Work's, with every
 *                module's things): there that one tells it (hostSummarizes).
 *
 * Never to whoever made the change. A task nobody is assigned to counts as the
 * project owner's: someone has to hear that it is due.
 *
 * Each notice is written in the language of whoever gets it (userLanguage in
 * i18n.js: their choice, else the one their browser last used, else the
 * installation's), with the texts of the catalogs under `notices.*`.
 */
import { all, get, run } from './db.js';
import { suite } from './platform.js';
import { projectTasksMany, isMember, todayStr, addDays } from './store.js';
import { DEFAULT_LANGUAGE, translator, userLanguage } from './i18n.js';
import { zoneOf, dayIn } from './suite/time.js';
import { sharePush } from './suite/share-mail.js';
import { createNoticeGroups } from './suite/notice-groups.js';

/** How long to wait for more changes before sending a grouped notice. */
const DELAY_MS = Number(process.env.NOTICE_DELAY_MS) || 25000;

/** The daily summary goes at the first check from this hour (each person's local time)… */
const SUMMARY_HOUR = Number.isInteger(Number(process.env.DIGEST_HOUR)) && process.env.DIGEST_HOUR !== ''
  ? Number(process.env.DIGEST_HOUR) : 8;
/** …and not after this one: a summary of the day at eleven at night helps nobody. */
const SUMMARY_LAST_HOUR = 21;

export const NOTICE_KINDS = ['assigned', 'unblocked', 'due'];

/* ------------------------------ preferences ------------------------------- */

/** Whether this person wants this kind of notice. Yes unless they said no. */
function wants(userId, kind) {
  const row = get('SELECT prefs FROM users WHERE id = ?', userId);
  if (!row) return false;
  let prefs = {};
  try { prefs = JSON.parse(row.prefs || '{}') || {}; } catch { /* broken prefs: the defaults */ }
  return prefs.notices?.[kind] !== false;
}

/**
 * A person's devices: the suite's subscriptionsOf(), which also gives their
 * phones with Cronum Work's app.
 */
const devicesOf = (userId) => suite.push.subscriptionsOf([userId]);

/** How many accounts are asked about at once (each id is a parameter of one query). */
const PEOPLE_AT_ONCE = 500;

/**
 * Of these people, who has some device to be told on. Through the suite's
 * `push.subscriptionsOf()`, which with native push also gives the phones with
 * Cronum Work's app, so someone who only has the app counts.
 */
export function peopleWithDevices(userIds) {
  const found = new Set();
  for (let i = 0; i < userIds.length; i += PEOPLE_AT_ONCE) {
    for (const device of suite.push.subscriptionsOf(userIds.slice(i, i + PEOPLE_AT_ONCE))) found.add(Number(device.user_id));
  }
  return userIds.filter((id) => found.has(Number(id)));
}

/** The language a person reads their notices in. */
const languageOf = (userId) => userLanguage(get('SELECT * FROM users WHERE id = ?', userId));

/* --------------------------------- texts ---------------------------------- */

/** “A”, “B” and “C”, the way the language joins them. */
export const joinList = (items, lang = DEFAULT_LANGUAGE) =>
  new Intl.ListFormat(lang, { type: 'conjunction' }).format(items);

/** At most three of them, and how many more there are when they don't fit. */
function firstThree(items, t, lang) {
  if (items.length <= 3) return joinList(items, lang);
  return joinList([...items.slice(0, 3), t('notices.more', { n: items.length - 3 })], lang);
}

/** Up to three names, or how many there are when they don't fit. */
function someNames(names, t, lang) {
  if (names.length <= 3) return joinList(names, lang);
  return t('notices.task_list', { n: names.length, list: firstThree(names, t, lang) });
}

/** What a grouped notice says, in `lang`. Exported to test it. */
export function noticeText({ kind, tasks, after = [] }, { actor, project, lang = DEFAULT_LANGUAGE }) {
  const t = translator(lang);
  const quoted = (title) => t('notices.quoted', { title });
  const names = tasks.map((task) => quoted(task.title));
  const body = kind === 'assigned'
    ? t('notices.assigned', { actor, tasks: someNames(names, t, lang) })
    : t('notices.unblocked', {
      actor,
      done: joinList(after.map(quoted), lang),
      tasks: names.length <= 3 ? joinList(names, lang) : t('kit.usage.counted.tasks', { n: names.length }),
    });
  return {
    title: `${project.icon || '📁'} ${project.name}`,
    body,
    // The notices of a project replace each other instead of piling up.
    tag: `${kind}-${project.id}`,
    url: `/?project=${project.id}${tasks.length === 1 ? `&task=${tasks[0].id}` : ''}`,
  };
}

/** What the daily summary says, in `lang`, from { project, task, bucket } items. Exported to test it. */
export function summaryText(items, { lang = DEFAULT_LANGUAGE } = {}) {
  const t = translator(lang);
  const quoted = (title) => t('notices.quoted', { title });
  const projects = new Map(items.map((i) => [i.project.id, i.project]));
  const only = projects.size === 1 ? [...projects.values()][0] : null;
  const label = (i) => (only ? quoted(i.task.title)
    : t('notices.summary.task_in_project', { task: quoted(i.task.title), project: i.project.name }));
  const line = (bucket, key) => {
    const these = items.filter((i) => i.bucket === bucket).map(label);
    if (!these.length) return null;
    return t(key, { tasks: firstThree(these, t, lang) });
  };
  return {
    title: only
      ? t('notices.summary.title_project', { icon: only.icon || '📁', name: only.name })
      : t('notices.summary.title'),
    body: [
      line('yesterday', 'notices.summary.yesterday'),
      line('today', 'notices.summary.today'),
      line('tomorrow', 'notices.summary.tomorrow'),
    ].filter(Boolean).join('\n'),
    tag: 'summary',
    // "Next" is where the dates of every project are together.
    url: only ? `/?project=${only.id}` : '/',
  };
}

/* ---------------------------- grouped notices ----------------------------- */

/**
 * What waits, by kind, person, project and whoever made the change (suite-core notice-groups.js);
 * a group that fails to go is logged there as «[notices] …».
 */
const grouped = createNoticeGroups({ send, delayMs: DELAY_MS });

function note(kind, { userId, projectId, actorId, task, after = null }) {
  if (!suite.push || !userId || userId === actorId) return;
  if (!wants(userId, kind) || !devicesOf(userId).length) return;

  grouped.add(`${kind}:${userId}:${projectId}:${actorId}`, (entry = { kind, userId, projectId, actorId, tasks: [], after: [] }) => {
    if (!entry.tasks.some((t) => t.id === task.id)) entry.tasks.push({ id: task.id, title: task.title });
    if (after && !entry.after.includes(after)) entry.after.push(after);
    return entry;
  });
}

/** Open predecessors of a task: while there is one, it cannot start (the same rule the page shows). */
const openPredecessors = (taskId) => get(
  `SELECT COUNT(*) AS n FROM dependencies d JOIN projects_tasks p ON p.id = d.predecessor_id
   WHERE d.successor_id = ? AND p.status != 'done' AND d.deleted_at IS NULL AND p.deleted_at IS NULL`,
  taskId,
).n;

/** The notice of what piled up in a group, once it closes. */
async function send(entry) {
  const project = get('SELECT id, name, icon FROM projects_projects WHERE id = ? AND deleted_at IS NULL', entry.projectId);
  if (!project || !isMember(project.id, entry.userId)) return;
  // A few seconds went by: only what is still true. A task given to someone
  // and moved to somebody else at once, or finished already, says nothing.
  const tasks = entry.tasks.filter((t) => {
    const row = get('SELECT assignee_id, status FROM projects_tasks WHERE id = ? AND deleted_at IS NULL', t.id);
    if (!row || row.status === 'done') return false;
    return entry.kind === 'assigned' ? row.assignee_id === entry.userId : openPredecessors(t.id) === 0;
  });
  const devices = devicesOf(entry.userId);
  if (!tasks.length || !devices.length) return;
  const lang = languageOf(entry.userId);
  const actor = get('SELECT display_name FROM users WHERE id = ?', entry.actorId)?.display_name
    || translator(lang)('notices.someone');
  await suite.push.deliver(devices, noticeText({ ...entry, tasks }, { actor, project, lang }));
}

/** A task that has just been assigned (created with someone, or given to someone else). */
export function noteAssignment({ task, actorId }) {
  if (!task?.assignee_id) return;
  note('assigned', { userId: task.assignee_id, projectId: task.project_id, actorId, task });
}

/**
 * A task that has just been finished: what was waiting only for it can start.
 * Whoever each of those is assigned to hears it (or the owner, when nobody is).
 */
export function noteCompletion({ task, actorId }) {
  if (!suite.push) return;
  const successors = all(
    `SELECT DISTINCT t.id, t.title, t.status, t.assignee_id, t.project_id
     FROM dependencies d JOIN projects_tasks t ON t.id = d.successor_id
     WHERE d.predecessor_id = ? AND d.deleted_at IS NULL AND t.deleted_at IS NULL`,
    task.id,
  );
  if (!successors.length) return;
  const owner = get('SELECT owner_id FROM projects_projects WHERE id = ?', task.project_id)?.owner_id;
  for (const next of successors) {
    if (next.status === 'done' || openPredecessors(next.id) > 0) continue;
    note('unblocked', {
      userId: next.assignee_id ?? owner, projectId: task.project_id, actorId, task: next, after: task.title,
    });
  }
}

/**
 * A finished or archived project its owner's plan will delete in a week
 * (store.js, sweep): to the owner, whatever their settings say, since it is
 * about losing work. On their devices and by email, which reaches whoever has
 * no device signed up; the project shows it too.
 */
export function noteDeletion({ project, on }) {
  const owner = get('SELECT * FROM users WHERE id = ?', project.owner_id);
  const lang = languageOf(project.owner_id);
  const t = translator(lang);
  const days = suite.entitlements.limit(owner, 'retention.days');
  const date = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'long' }).format(on);
  const body = t('notices.deleting', { date, days });
  const failed = (err) => console.error(`[notices] deletion: ${err.message}`);
  suite.push?.deliver(devicesOf(project.owner_id), {
    title: `${project.icon || '📁'} ${project.name}`,
    body,
    tag: `deleting-${project.id}`,
    url: `/?project=${project.id}`,
  }).catch(failed);
  // Optional: this module may run on a suite-core from before suite.shareMail.notice (0.239.0).
  suite.shareMail?.notice?.({
    to: owner,
    subject: t('mail.deleting.subject', { name: project.name, date }),
    eyebrow: t('mail.deleting.eyebrow'),
    heading: t('mail.deleting.heading', { date }),
    lead: body,
    name: project.name,
    icon: project.icon || null,
    button: t('mail.deleting.button'),
    path: `?project=${project.id}`,
    footer: t('mail.deleting.footer'),
  }).catch(failed);
}

/** How long one person's offers keep quiet towards another after one rang. */
export const OFFER_NOTICE_HOURS = 24;

/**
 * Whether the notice of an offer from `actorId` may go to `targetId` now, counted as gone when it
 * may: at most one a day from the same person to the same person, whatever happens between
 * (notice_log keeps when it went last, so a restart doesn't forget it). The notice half of the
 * brake on invitations (team.js; suite-core share-brake.js has the same two methods).
 */
export function claimOfferNotice(actorId, targetId) {
  const kind = `offer:${actorId}`;
  const recent = get(`SELECT 1 AS x FROM notice_log WHERE user_id = ? AND kind = ?
    AND sent_at > datetime('now', ?)`, targetId, kind, `-${OFFER_NOTICE_HOURS} hours`);
  if (recent) return false;
  run('INSERT OR REPLACE INTO notice_log (user_id, kind, day) VALUES (?, ?, ?)', targetId, kind, todayStr());
  return true;
}

/**
 * Someone was offered a place in a project (store.js, offerMember): they get
 * the suite's email (suite-core share-mail.js, 0.212.0: the same for every
 * module, in Cronum Work's clothes, as Tasks and Notes do), and hear it on
 * their devices as well if they have one that takes a push, so they know to
 * answer it. At most one such notice a day from the same person
 * to the same person, whatever happens between: offering, taking it back and
 * offering again must not ring someone's phone, or fill their inbox, as often
 * as anyone likes. `gate(actorId, targetId)` says whether it may go, and counts
 * it (the brake's `notice`, team.js); asked only when there is somewhere for it
 * to go, so an offer nobody could hear of doesn't use up the day's.
 * → whether it went.
 */
export async function noteOffer({ projectId, actorId, targetId, role, gate = claimOfferNotice }) {
  if (!targetId || targetId === actorId) return false;
  const devices = suite.push ? devicesOf(targetId) : [];
  const target = suite.shareMail ? get('SELECT * FROM users WHERE id = ?', targetId) : null;
  if (!devices.length && !target?.email) return false;
  // Claimed before sending, with nothing awaited in between: two offers at once can't both ring.
  if (!gate(actorId, targetId)) return false;
  const project = get('SELECT id, name, icon FROM projects_projects WHERE id = ?', projectId);
  if (!project) return false;
  const lang = languageOf(targetId);
  const t = translator(lang);
  const actor = get('SELECT display_name FROM users WHERE id = ?', actorId)?.display_name || t('notices.someone');
  // Each on its own: an email that fails leaves the push, and the other way round.
  const sends = [];
  if (target?.email) {
    sends.push(suite.shareMail({ to: target, actor, kind: 'project', name: project.name, icon: project.icon || null, role: t(`project.role.${role}`) }));
  }
  if (devices.length) {
    // In the kit's words for every module of Cronum Work (suite-core sharePush: «Shared with you», who
    // shared which project, with the role, and that it waits for an answer), one notice per project.
    sends.push(suite.push.deliver(devices, {
      ...sharePush({ t, kind: 'project', actor, name: project.name, role: t(`project.role.${role}`) }),
      tag: `share-projects-${project.id}`,
      // Not the project: it can't be opened until accepted. The app's start shows the offer.
      url: '/',
    }));
  }
  const went = await Promise.allSettled(sends);
  went.filter((r) => r.status === 'rejected').forEach((r) => console.error(`[notices] offer: ${r.reason?.message}`));
  return went.some((r) => r.status === 'fulfilled' && r.value !== false);
}

/** Sends what is waiting now, without waiting for the group to close: for the tests and for shutting down. */
export const flushNotices = () => grouped.flushAll();

/* ----------------------------- daily summary ------------------------------ */

/**
 * What is due of each person, by user id: open tasks without parts whose date
 * is today or tomorrow, or was yesterday. Tasks floating on today (only a
 * duration and nothing before them) move every day, so their date says nothing.
 * `projects`: the active ones with their tasks (activeProjects), read once for
 * the days of everyone a check sends to.
 */
export function dueByPerson(today = todayStr(), projects = activeProjects()) {
  const tomorrow = addDays(today, 1);
  const yesterday = addDays(today, -1);
  const byPerson = new Map();
  for (const { project, tasks } of projects) {
    for (const task of tasks) {
      if (task.has_children || task.status === 'done' || task.pinned_to_today || !task.end_date) continue;
      const bucket = task.end_date === today ? 'today'
        : task.end_date === tomorrow ? 'tomorrow'
          : task.end_date === yesterday ? 'yesterday' : null;
      if (!bucket) continue;
      const userId = task.assignee_id ?? project.owner_id;
      if (!byPerson.has(userId)) byPerson.set(userId, []);
      byPerson.get(userId).push({
        project: { id: project.id, name: project.name, icon: project.icon },
        task: { id: task.id, title: task.title },
        bucket,
      });
    }
  }
  return byPerson;
}

/**
 * Every active project with its tasks, read at once. One whose schedule can't
 * be read is left out: it must not cost the rest of the install its summary.
 */
function activeProjects() {
  const projects = all("SELECT id, name, icon, owner_id, settings FROM projects_projects WHERE status = 'active' AND deleted_at IS NULL");
  const derived = projectTasksMany(projects, { files: false, schedule: false });
  return projects.flatMap((project) => {
    const tasks = derived.get(project.id);
    if (!(tasks instanceof Error)) return [{ project, tasks }];
    console.error(`[notices] project ${project.id} left out of the summary: ${tasks.message}`);
    return [];
  });
}

/**
 * Whether the host this runs in sends a daily summary of its own every morning (Cronum Work's,
 * with every module's things: suite-core, the host's `day`; day.js is Projects' part of it). There
 * it replaces this one, which would only say part of it again. On its own, never: nothing changes.
 */
export const hostSummarizes = () => suite.daySummary === true;

const hours = new Map();
/** The hour (0–23) an instant falls on in `zone`. */
function hourIn(zone, instant) {
  if (!hours.has(zone)) hours.set(zone, new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }));
  return Number(hours.get(zone).format(instant));
}

/**
 * The daily summary: once a day for each person with a device (a browser
 * subscribed or a phone with the app), at the first
 * check from SUMMARY_HOUR where they are (their `prefs.tz`, else the server's
 * zone: suite-core time.js), about their today. Whoever had nothing due gets
 * nothing, and the day counts as done for them either way — a task added in the
 * afternoon is in tomorrow's summary, not in a second one today. `today` and
 * `hour` say them for everyone (the tests). In a host that sends its own daily
 * summary (hostSummarizes), none: the check only keeps the log of notices
 * trimmed (the offers' are there too). → how many were sent.
 */
export async function sendDailySummaries({ now = new Date(), today = null, hour = null } = {}) {
  if (!suite.push) return 0;
  if (hostSummarizes()) {
    run('DELETE FROM notice_log WHERE day < ?', addDays(today ?? dayIn('UTC', now), -60));
    return 0;
  }
  // Whose morning it is, each in their zone, and which day that is for them.
  const dayOf = new Map();
  for (const row of all('SELECT id, prefs FROM users ORDER BY id')) {
    const zone = zoneOf(row);
    const at = hour ?? hourIn(zone, now);
    if (at >= SUMMARY_HOUR && at < SUMMARY_LAST_HOUR) dayOf.set(row.id, today ?? dayIn(zone, now));
  }
  const done = new Set(all("SELECT user_id, day FROM notice_log WHERE kind = 'summary' AND day >= ?",
    addDays(today ?? dayIn('UTC', now), -1)).map((r) => `${r.user_id}:${r.day}`));
  // Everyone with a device, a phone with the app included, whose day isn't done yet.
  const people = peopleWithDevices([...dayOf.keys()].filter((id) => !done.has(`${id}:${dayOf.get(id)}`)));
  if (!people.length) return 0;

  // The projects are read once; what is due, once for each day among those people (two at most).
  const projects = activeProjects();
  const dueOn = new Map();
  let sent = 0;
  for (const userId of people) {
    const day = dayOf.get(userId);
    // Claimed before sending: two checks at once can't both send it.
    const claimed = run("INSERT OR IGNORE INTO notice_log (user_id, kind, day) VALUES (?, 'summary', ?)", userId, day);
    if (claimed.changes !== 1 || !wants(userId, 'due')) continue;
    if (!dueOn.has(day)) dueOn.set(day, dueByPerson(day, projects));
    const items = (dueOn.get(day).get(userId) || []).filter((i) => isMember(i.project.id, userId));
    if (!items.length) continue;
    await suite.push.deliver(devicesOf(userId), summaryText(items, { lang: languageOf(userId) }));
    sent += 1;
  }
  run('DELETE FROM notice_log WHERE day < ?', addDays(today ?? dayIn('UTC', now), -60));
  return sent;
}

/**
 * Checks every few minutes whether the summary is due. The timer never keeps
 * the process alive. → a function that stops it (a host that closes calls it).
 */
export function startNotices({ failed = null } = {}) {
  if (!suite.push) return () => {};
  // A failure goes to the host's `failed` (module.js reporterOf: logged and told to the alerts),
  // else only to the log, as before.
  const fail = (err) => {
    try {
      if (failed) { failed('daily summary')(err); return; }
    } catch (again) {
      console.error(`[notices] reporting: ${again?.message}`);
    }
    console.error(`[notices] summary: ${err?.message}`);
  };
  const check = () => {
    try {
      sendDailySummaries().catch(fail);
    } catch (err) {
      fail(err);
    }
  };
  check();
  const timer = setInterval(check, 10 * 60 * 1000);
  timer.unref();
  return () => clearInterval(timer);
}
