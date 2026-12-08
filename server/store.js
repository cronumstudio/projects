/**
 * Domain logic, shared by the REST API and by the MCP server.
 *
 * Everything that isn't HTTP lives here: who can see what, how the dates and
 * the progress of a phase are derived from its children, and what state each
 * task is in. Having it in a single place is what keeps Claude and the web
 * from answering different things about the same project.
 */
import { all, get, run, tx, normalizeProjectSettings, personId, rowsByAccount, inChunks } from './db.js';
import { notFound, forbidden, badRequest, conflict, HttpError } from './http-utils.js';
import { mayDelete } from './suite/ownership.js';
import { publicPageUrl } from './suite/public-page.js';
import { directoryClosed, createAddressOffers } from './suite/sharing.js';
import {
  todayStr, daysBetween, addDays, durationDays, resolveSpan, isCalendarDate, MIN_YEAR, MAX_YEAR,
} from './dates.js';
import {
  computeSchedule, proposeReschedule, cycleIfAdded, placeFloating, DEPENDENCY_TYPES,
} from './schedule.js';
import { publish, recipients } from './events.js';
// Who hears about a task given to them or one they can start now (notices.js),
// and the files that go with a deleted task (attachments.js).
import { noteAssignment, noteCompletion, noteDeletion } from './notices.js';
import {
  filesByProject, removeFilesOfTask, removeFilesOfProject, fileCountOf, filesOfMany, serializeFile, purgeFiles,
} from './attachments.js';
import { suite } from './platform.js';

const { entitlements } = suite;

export { todayStr, daysBetween, addDays, durationDays };

/**
 * Where a project's public page is (public-page.js): Projects' address, which in a host is
 * already its mount (…/projects), so the same link works on its own and in Cronum Work.
 */
export const publicUrl = (token) => publicPageUrl(suite.config.install.baseUrl, token);

/* ------------------------------ access control ---------------------------- */

const PERMISSIONS = { owner: 3, manager: 3, member: 2, viewer: 1 };

/**
 * Returns the project if this person can see it, along with their role.
 * Whoever isn't a member gets a 404, not a 403: they have no reason to learn
 * that the project exists. In the trash it doesn't exist for anyone but the trash itself.
 */
export function projectAccess(projectId, userId, { requireEdit = false, requireManage = false } = {}) {
  const project = get('SELECT * FROM projects_projects WHERE id = ? AND deleted_at IS NULL', projectId);
  if (!project) throw notFound('project_not_found');
  let role = null;
  if (project.owner_id === userId) role = 'owner';
  else {
    // An offer not answered yet is not a place (offers below): the project is
    // as invisible to the person as to anyone else.
    const row = get('SELECT role FROM project_members WHERE project_id = ? AND user_id = ?',
      projectId, userId);
    if (row) role = row.role;
  }
  if (!role) throw notFound('project_not_found');
  if (requireManage && PERMISSIONS[role] < 3) {
    throw forbidden('manager_only');
  }
  if (requireEdit && PERMISSIONS[role] < 2) {
    throw forbidden('read_only');
  }
  return { project, role };
}

/**
 * What someone shares stays theirs (the rule of every module of Cronum Work; suite-core
 * ownership.js): whoever edits a project may throw away only what they
 * made themselves —a task they created, a file they uploaded—, never the owner's or a third
 * person's. The kit's answer names whom to ask: 403 `not_yours` with `owner` and `owner_id`.
 * Removing a dependency between two tasks is an edit, not a deletion:
 * it throws away nothing anyone made, only how two tasks are tied, as moving a date
 * does, so whoever edits the project may do it (DELETE /api/projects/:id/dependencies/:depId,
 * projects_remove_dependency), and it keeps no author.
 * The suite's (suite.ownership), in Projects' words (the `texts` platform.js gives the suite): a
 * notice of something deleted takes the suite's push and email as they are when it goes (a
 * test's too), and its one brake, so it goes once a day per sender and person in every module alike.
 */
export const { ownership } = suite;

/** The refusal of something of this project that isn't the person's. */
export const notYours = (project) => ownership.notYours(project.owner_id);

/**
 * Whether `userId` may throw these away: the project's owner anything, anyone else only what
 * they made, every one of them (`makers`: who made each, a phase and its parts). Nobody (the
 * server's own jobs) may too.
 */
export const mayDiscard = (project, userId, makers) => userId == null
  || makers.every((maker) => mayDelete(userId, { ownerId: project.owner_id, authorId: maker }));

/** Does this person take part in the project? (the owner counts too) */
export const isMember = (projectId, userId) => Boolean(
  get('SELECT 1 AS x FROM projects_projects WHERE id = ? AND owner_id = ?', projectId, userId)
  || get('SELECT 1 AS x FROM project_members WHERE project_id = ? AND user_id = ?',
    projectId, userId),
);

/**
 * A task's assignee has to take part in the project: otherwise the task would
 * show as theirs without them being able to even see it.
 */
export function validateAssignee(projectId, assigneeId) {
  if (assigneeId == null) return null;
  const id = Number(assigneeId);
  if (!isMember(projectId, id)) throw badRequest('assignee_not_member');
  return id;
}

const ownerOf = (projectId) => get(
  'SELECT u.* FROM users u JOIN projects_projects p ON p.owner_id = u.id WHERE p.id = ?', projectId);

/**
 * Giving a task to someone else is the owner's plan's (assign). Taking it
 * oneself, or leaving it with whoever has it, is always possible: who was
 * assigned stays assigned when the owner drops to a smaller plan.
 */
function checkAssign(projectId, actorId, assigneeId, current = null) {
  if (assigneeId == null || assigneeId === actorId || assigneeId === current) return;
  entitlements.require(ownerOf(projectId), 'assign');
}

export function taskAccess(taskId, userId, options = {}) {
  // What is in the trash isn't there for anything but the trash (trash below).
  const task = get('SELECT * FROM projects_tasks WHERE id = ? AND deleted_at IS NULL', taskId);
  if (!task) throw notFound('task_not_found');
  const { project, role } = projectAccess(task.project_id, userId, options);
  return { task, project, role };
}

/** IDs of every project this person can see, the trash left out. */
export const visibleProjectIds = (userId) => all(
  `SELECT id FROM projects_projects WHERE owner_id = ? AND deleted_at IS NULL
   UNION
   SELECT m.project_id AS id FROM project_members m JOIN projects_projects p ON p.id = m.project_id
   WHERE m.user_id = ? AND p.deleted_at IS NULL`,
  userId, userId,
).map((r) => r.id);

/* --------------------------------- people --------------------------------- */

/**
 * Closed directory: in a host (Cronum Work), with an identity provider or with
 * sign-up open to others, whoever has an account is a stranger to most of the
 * rest. Each person sees only themselves and the people they share a project
 * with —its owner and its members— and someone new is offered a place by
 * their exact email. Tasks does the same with its lists. An offer not yet
 * accepted makes nobody known to anybody: neither the team to the person
 * invited, nor that person to whoever invited them.
 *
 * With local accounts the administrator makes, it is one team: everybody knows
 * each other and the full list is what makes building a project's team easy.
 * The rule is the suite's (sharing.js directoryClosed).
 */
export const DIRECTORY_CLOSED = directoryClosed(suite);

/**
 * Someone's username as others are shown it: with WorkOS nobody's, they know each other by name and
 * a username there is the start of an email; with local accounts, theirs, as everyone picks people
 * by it. The same rule as Tasks'.
 */
const WORKOS = suite.config.install.authProvider === 'workos';
export const handleOf = (username) => (WORKOS ? null : username ?? null);

/** The accounts this person may see (rows of `users`), by name. */
export function visiblePeople(userId) {
  if (!DIRECTORY_CLOSED) return all('SELECT * FROM users ORDER BY display_name');
  return all(
    `WITH mine AS (
       SELECT id FROM projects_projects WHERE owner_id = :me
       UNION SELECT project_id FROM project_members WHERE user_id = :me)
     SELECT * FROM users WHERE id = :me
       OR id IN (SELECT owner_id FROM projects_projects WHERE id IN (SELECT id FROM mine))
       OR id IN (SELECT user_id FROM project_members WHERE project_id IN (SELECT id FROM mine))
     ORDER BY display_name`,
    { me: userId },
  );
}

/** Whether this person may see that account: an id they don't know answers as if it didn't exist. */
export const knowsPerson = (userId, otherId) => visiblePeople(userId).some((u) => u.id === otherId);

/* --------------------------------- offers --------------------------------- */

/*
 * Adding someone to a project's team is offering them a place in it, as Tasks
 * offers a list and Notes a notebook: a row of projects_offers, which
 * accepting moves into project_members. Until they accept, the project is not
 * theirs —no list, no
 * view, no card, no notice of its work, no MCP tool shows it— and they are not
 * part of its team either. The only thing they see is the offer itself: the
 * project's name and icon, who offers it and with what role, to say yes or no.
 * Otherwise anyone who knew an address could put a project, and words of
 * their own, in front of a stranger and their assistant.
 */

/**
 * Of a place offered to an account (`o`, a row of projects_offers), whether it waits behind an
 * offer by address: typed (by_id 0) to the email of its account, under which an offer waits in the
 * same project. Whoever manages the team sees that offer's row in its place (team.js), never this
 * one: by the account, they would learn that the address they typed has one, and whose.
 */
const BEHIND_ADDRESS = `(o.by_id = 0 AND EXISTS (SELECT 1 FROM projects_address_offers a JOIN users u ON u.id = o.user_id
  WHERE a.project_id = o.project_id AND a.email = u.email COLLATE NOCASE))`;

/**
 * The offers of a project not yet answered that `viewerId`, who manages it,
 * may see: only those to people they already know (visiblePeople), or every
 * one for the administrator or with the directory open. An offer typed to the
 * address of someone's account doesn't show until it is accepted: otherwise its
 * row would tell whether that address has an account, which the answer of
 * adding them doesn't tell either; what shows is the address's row, the same
 * with an account or without (team.js). One picked by name shows, as its
 * person was. Without a name: the browser takes it from the people it already has.
 */
export function pendingOffersSeenBy(projectId, viewerId) {
  return offersSeenBy(viewerId)(all(
    `SELECT o.user_id, o.role, o.created_at AS offered_at FROM projects_offers o
     WHERE o.project_id = ? AND NOT ${BEHIND_ADDRESS} ORDER BY o.created_at, o.user_id`,
    projectId,
  ));
}

/**
 * The filter of pendingOffersSeenBy for one viewer, for the offers of as many projects as
 * needed: whether they see every offer, and whom they know, is read the first time it is
 * needed, and once.
 */
function offersSeenBy(viewerId) {
  let filter = null;
  return (rows) => {
    if (!rows.length) return [];
    if (!filter) {
      if (seesEveryOffer(viewerId)) filter = (list) => list;
      else {
        const known = new Set(visiblePeople(viewerId).map((u) => u.id));
        filter = (list) => list.filter((r) => known.has(r.user_id));
      }
    }
    return filter(rows);
  };
}

/** Whoever sees every offer of the projects they manage: the administrator, or anyone with the directory open. */
const seesEveryOffer = (viewerId) => !DIRECTORY_CLOSED
  || get('SELECT role FROM users WHERE id = ?', viewerId)?.role === 'admin';

/**
 * Offers `target` a place in the project with `role`; for someone already in
 * it (or already offered one) it only changes the role, and what they accepted
 * stays accepted. `picked`: offered by picking the person (by id), not by
 * typing their address (by_id, migration 17); once picked it stays so. Picked
 * after a place typed to their address, it is a new offer to them by name,
 * dated now and told as one: its date next to the address's would tell whose
 * the address is. → { invited } true when the offer is new: the notice goes
 * then and only then; { accepted } whether they are in the team already.
 */
export function offerMember(projectId, actorId, targetId, role, { picked = false } = {}) {
  return tx(() => {
    if (run('UPDATE project_members SET role = ? WHERE project_id = ? AND user_id = ?', role, projectId, targetId).changes) {
      return { invited: false, accepted: true };
    }
    const waiting = get('SELECT by_id FROM projects_offers WHERE project_id = ? AND user_id = ?', projectId, targetId);
    if (waiting) {
      const repicked = picked && !waiting.by_id;
      run(`UPDATE projects_offers SET role = ?, by_id = MAX(by_id, ?)${repicked ? ", created_at = datetime('now')" : ''}
        WHERE project_id = ? AND user_id = ?`, role, picked ? 1 : 0, projectId, targetId);
      return { invited: repicked, accepted: false };
    }
    run('INSERT INTO projects_offers (project_id, user_id, role, invited_by, by_id) VALUES (?, ?, ?, ?, ?)',
      projectId, targetId, role, actorId, picked ? 1 : 0);
    return { invited: true, accepted: false };
  });
}

/**
 * The places offered by address (projects_address_offers, team.js): suite-core's offers by
 * address (sharing.js createAddressOffers) over Projects' table, whose offers give a role. Offered
 * again, only the role changes: it stays whoever typed it first's, dated by the column.
 */
export const PLACE_OFFERS = createAddressOffers({
  db: { get, all, run }, table: 'projects_address_offers', permission: 'role', retype: false, stamp: false,
  kinds: { project: { key: 'project_id' } },
});

/**
 * Offers a place in the project to an address: it waits under the address, whether an account
 * has it or not, for whoever signs up with it and for whoever offered it to see, by the address,
 * until it is accepted, declined or taken back (team.js). → { invited } true when the offer is new.
 */
export const offerAddress = (projectId, actorId, email, role) => PLACE_OFFERS.keep('project', projectId, actorId, email, role);

/**
 * The places offered to someone's address before they had an account become their offers, to
 * accept or decline (projects_offers), the first time they ask for them. Only with their email
 * confirmed, so that signing up with someone else's address doesn't bring what was offered to
 * them; never a project they own or are in already. The address's rows stay: whoever offered
 * them sees the same pending row until it is answered, so merely looking tells them nothing.
 * Every start of the app asks (/api/bootstrap): it looks first and writes only when something
 * waits, since a write, even one that inserts nothing, takes the database's only writer's turn.
 */
export function claimAddressOffers(userId) {
  const user = get('SELECT email, email_verified_at FROM users WHERE id = ?', userId);
  if (!user?.email || !user.email_verified_at) return;
  if (!get('SELECT 1 AS x FROM projects_address_offers WHERE email = ? LIMIT 1', user.email)) return;
  run(
    `INSERT OR IGNORE INTO projects_offers (project_id, user_id, role, invited_by, created_at)
     SELECT o.project_id, ?, o.role, o.invited_by, o.created_at FROM projects_address_offers o
     JOIN projects_projects p ON p.id = o.project_id
     WHERE o.email = ? AND p.owner_id <> ?
       AND NOT EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = o.project_id AND m.user_id = ?)`,
    userId, user.email, userId, userId,
  );
}

/**
 * The offer waiting under someone's address goes once they answered the place typed to it: only when
 * they confirmed that address. One they only typed into their profile isn't theirs to answer for:
 * the offer under it waits for whoever confirms it, as claimAddressOffers hands it over.
 */
function dropAnswered(projectId, userId) {
  if (get('SELECT 1 AS x FROM users WHERE id = ? AND email_verified_at IS NOT NULL', userId)) {
    PLACE_OFFERS.dropOf('project', projectId, userId);
  }
}

/**
 * The offers someone has not answered yet, newest first: of each project only
 * what is needed to decide —its name, icon and colour, who offers it and the
 * role—, never its content. `from` is whoever made the offer (its owner when
 * that account is gone).
 */
export function offersFor(userId) {
  return all(
    `SELECT p.id, p.name, p.icon, p.color, m.role, m.created_at AS offered_at,
            COALESCE(m.invited_by, p.owner_id) AS from_id
     FROM projects_offers m JOIN projects_projects p ON p.id = m.project_id
     WHERE m.user_id = ? AND p.deleted_at IS NULL
     ORDER BY m.created_at DESC, p.id DESC`,
    userId,
  ).map(({ from_id: fromId, ...offer }) => {
    const from = get('SELECT id, display_name, avatar_color FROM users WHERE id = ?', fromId)
      || get('SELECT u.id, u.display_name, u.avatar_color FROM users u JOIN projects_projects p ON p.owner_id = u.id WHERE p.id = ?', offer.id);
    return { ...offer, from: from || null };
  });
}

/**
 * Takes up an offer: it becomes a place in the team, with the role offered, and
 * the project shows up with the rest. A 404 when there is none to take. Typed to
 * their address, the address it went to waits no more: from now on it shows by
 * name. Picked by name, an address typed for them waits on as it was: gone then,
 * it would tell whose it is.
 */
export function acceptOffer(projectId, userId) {
  tx(() => {
    const offer = get(`SELECT o.role, o.by_id FROM projects_offers o JOIN projects_projects p ON p.id = o.project_id
      WHERE o.project_id = ? AND o.user_id = ? AND p.deleted_at IS NULL`, projectId, userId);
    if (!offer) throw notFound('no_pending_invitation');
    run('DELETE FROM projects_offers WHERE project_id = ? AND user_id = ?', projectId, userId);
    run('INSERT OR IGNORE INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)', projectId, userId, offer.role);
    if (!offer.by_id) dropAnswered(projectId, userId);
  });
  publish({ type: 'member', projectId, by: userId });
}

/**
 * Takes someone out of a project's team: a manager taking out anyone but the
 * owner, or withdrawing an offer; someone leaving on their own, or declining
 * an offer. Their tasks are left without an assignee —better than having them
 * vanish— and they are told apart, since they are no longer in its audience.
 * Declined or withdrawn, the offer waiting under their address goes with theirs
 * when theirs was typed to it (team.js); one picked by name, and someone in the
 * team who leaves or is taken out, leave it as it was, as any other address's:
 * gone with them, it would tell whose it is.
 *
 * An offer someone declines is news only to whoever could see it
 * (pendingOffersSeenBy): told to the whole team, the one who offered a place
 * to an email would learn, when a notice came, that it has an account. Their
 * address's row leaves that one's list all the same, for the next time it is
 * read: an offer answered waits no more.
 */
export function removeMember(projectId, targetId, byId) {
  const offer = get('SELECT by_id FROM projects_offers WHERE project_id = ? AND user_id = ?', projectId, targetId);
  run('DELETE FROM projects_offers WHERE project_id = ? AND user_id = ?', projectId, targetId);
  run('DELETE FROM project_members WHERE project_id = ? AND user_id = ?', projectId, targetId);
  run('UPDATE projects_tasks SET assignee_id = NULL WHERE project_id = ? AND assignee_id = ?', projectId, targetId);
  if (offer && !offer.by_id) dropAnswered(projectId, targetId);
  const team = recipients(projectId);
  const told = offer && byId === targetId
    ? team.filter((id) => seesEveryOffer(id) || knowsPerson(id, targetId)) : team;
  publish({ type: 'member', projectId, userIds: told, by: byId });
  publish({ type: 'project', userIds: [targetId], by: byId });
}

/* ----------------------------- deriving a task ---------------------------- */

export const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'];
export const PRIORITY_WEIGHT = { urgent: 4, high: 3, medium: 2, low: 1, none: 0 };
export const STATUSES = ['todo', 'doing', 'waiting', 'done'];

/**
 * Completes each task with what isn't in the database because it is deduced:
 * the dates and the progress of a phase come from its children, and the state
 * comes from the dates, from the progress and from whether some predecessor
 * is still open.
 *
 * It is a pure function over arrays: it doesn't touch the database, so it can
 * be tested alone and reused as it is from the MCP.
 *
 * @param {object[]} rows          the project's tasks, as they come out of SQL
 * @param {object[]} dependencies  the project's dependencies
 * @param {object}   options       { today, riskMargin }
 * @returns {object[]} the tasks in tree order, with `depth` and what is derived
 */
export function deriveTasks(rows, dependencies = [], options = {}) {
  const today = options.today || todayStr();
  const riskMargin = options.riskMargin ?? 30;

  const byId = new Map(rows.map((t) => [t.id, { ...t }]));
  const children = new Map();
  for (const t of byId.values()) {
    const key = t.parent_id || 0;
    if (!children.has(key)) children.set(key, []);
    children.get(key).push(t);
  }
  for (const group of children.values()) {
    group.sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
  }

  // Open predecessors: it is all that is needed from the dependencies to know
  // whether a task is blocked. The full computation (slack and critical path)
  // comes in its own phase.
  const incoming = new Map();
  const outgoing = new Map();
  for (const dep of dependencies) {
    if (!incoming.has(dep.successor_id)) incoming.set(dep.successor_id, []);
    incoming.get(dep.successor_id).push(dep);
    if (!outgoing.has(dep.predecessor_id)) outgoing.set(dep.predecessor_id, []);
    outgoing.get(dep.predecessor_id).push(dep);
  }

  /** Post-order walk: a phase can't be resolved before its children. */
  const visited = new Set();
  function resolve(task) {
    if (visited.has(task.id)) return task;   // an impossible cycle, but just in case
    visited.add(task.id);

    const myChildren = (children.get(task.id) || []).map(resolve);
    task.has_children = myChildren.length > 0;

    // Of start, end and duration only two are stored: here the third is
    // completed. A task with only a duration stays floating and the scheduler,
    // which is the one that knows about dependencies, places it.
    if (!myChildren.length) {
      const span = resolveSpan(task);
      task.start_date = span.start_date;
      task.end_date = span.end_date;
      task.floating = span.floating;
      task.requested_duration = span.floating ? span.duration : null;
    } else {
      task.floating = false;
      task.requested_duration = null;
    }

    if (myChildren.length && !task.dates_locked) {
      // A phase's dates come from its children as long as they aren't set by hand.
      const starts = myChildren.map((h) => h.start_date).filter(Boolean).sort();
      const ends = myChildren.map((h) => h.end_date).filter(Boolean).sort();
      task.start_date = starts[0] || null;
      task.end_date = ends[ends.length - 1] || null;
      task.inherited_dates = true;
    } else {
      task.inherited_dates = false;
    }

    if (myChildren.length) {
      // Progress weighted by duration: a finished two-week phase weighs more
      // than a one-day errand. Whatever has no dates weighs one day.
      let weight = 0;
      let done = 0;
      for (const h of myChildren) {
        const w = Math.max(1, h.duration || 1);
        weight += w;
        done += w * h.progress;
      }
      task.progress = weight ? Math.round(done / weight) : 0;
      // A phase is done when all its parts are, and only then: marking it by
      // hand can't cover up the work still left underneath.
      const allDone = myChildren.every((h) => h.status === 'done');
      if (allDone) task.status = 'done';
      else if (task.status === 'done') task.status = 'doing';
    } else if (task.status === 'done') {
      task.progress = 100;
    }

    task.duration = durationDays(task.start_date, task.end_date);

    /* --- state --- */
    const open = (incoming.get(task.id) || [])
      .map((d) => byId.get(d.predecessor_id))
      .filter((p) => p && p.status !== 'done');
    task.blocked = open.length > 0 && task.status !== 'done';
    task.blocked_by = open.map((p) => ({ id: p.id, title: p.title }));

    // The progress there should be by now, by the share of the duration that
    // has already gone by. It serves to say "you are 40 points behind", which
    // is a warning people understand, instead of a traffic light without an
    // explanation.
    task.expected = null;
    if (task.start_date && task.end_date && task.duration) {
      const elapsed = daysBetween(task.start_date, today) + 1;
      task.expected = Math.max(0, Math.min(100,
        Math.round((elapsed / task.duration) * 100)));
    }

    task.state = classifyState(task, { today, riskMargin });
    return task;
  }

  for (const root of children.get(0) || []) resolve(root);
  // A task whose parent no longer exists must not vanish from the view.
  for (const t of byId.values()) if (!visited.has(t.id)) resolve(t);

  /* --- flattened in tree order, with the depth --- */
  const out = [];
  const placed = new Set();
  const walk = (list, depth) => {
    for (const t of list) {
      if (placed.has(t.id)) continue;
      placed.add(t.id);
      t.depth = depth;
      t.incoming = incoming.get(t.id) || [];
      t.outgoing = outgoing.get(t.id) || [];
      out.push(t);
      walk(children.get(t.id) || [], depth + 1);
    }
  };
  walk(children.get(0) || [], 0);
  // A task whose parent no longer exists must not vanish from the view.
  for (const t of byId.values()) {
    if (placed.has(t.id)) continue;
    placed.add(t.id);
    t.depth = 0;
    t.incoming = incoming.get(t.id) || [];
    t.outgoing = outgoing.get(t.id) || [];
    out.push(t);
  }
  return out;
}

/**
 * What state a task is in. The order of the checks matters: what is already
 * past its date rules over everything else, because it is what has to be
 * looked at first.
 */
export function classifyState(task, { today = todayStr(), riskMargin = 30 } = {}) {
  if (task.status === 'done') return 'done';
  if (!task.start_date && !task.end_date) return 'undated';
  if (task.end_date && task.end_date < today) return 'overdue';
  if (task.blocked) return 'blocked';
  if (task.start_date && task.start_date > today) return 'upcoming';
  if (task.expected != null && task.expected - task.progress >= riskMargin) return 'at_risk';
  return 'in_progress';
}

/* ------------------------------ serialization ----------------------------- */

/** Rows by one of their columns, each group in the order the rows came. */
function groupBy(rows, column) {
  const groups = new Map();
  for (const row of rows) {
    const key = row[column];
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
}

/**
 * The people some tasks are assigned to, by id: one query for the whole list, and only
 * those accounts. Reading every account once per task was what made a project of 300
 * tasks read the whole `users` table 300 times (in Cronum Work, every account of the
 * install).
 */
export function usersOf(tasks) {
  const ids = [...new Set(tasks.map((t) => t.assignee_id).filter((id) => id != null))];
  if (!ids.length) return new Map();
  return new Map(inChunks(ids, (marks, chunk) => all(
    `SELECT id, username, display_name, avatar_color FROM users WHERE id IN (${marks})`, ...chunk,
  )).map((u) => [u.id, { ...u, username: handleOf(u.username) }]));
}

/** Several tasks as the browser and the MCP see them, their people read once. */
export function serializeTasks(tasks) {
  const users = usersOf(tasks);
  return tasks.map((t) => serializeTask(t, users));
}

export function serializeTask(task, users = usersOf([task])) {
  return {
    id: task.id,
    project_id: task.project_id,
    parent_id: task.parent_id,
    depth: task.depth ?? 0,
    title: task.title,
    notes: task.notes,
    status: task.status,
    start_date: task.start_date,
    end_date: task.end_date,
    duration: task.duration ?? null,
    progress: task.progress,
    expected: task.expected ?? null,
    priority: task.priority,
    assignee_id: task.assignee_id,
    assignee: task.assignee_id ? users.get(task.assignee_id) || null : null,
    is_milestone: Boolean(task.is_milestone),
    dates_locked: Boolean(task.dates_locked),
    // Which two parameters are stored, so that the interface knows which one
    // is computed without having to guess it.
    duration_days: task.duration_days ?? null,
    anchor: task.anchor || 'dates',
    // The program placed it because it only had a duration; and if it also
    // had no predecessor, it floats on today until it is given a date.
    auto_scheduled: Boolean(task.auto_scheduled),
    pinned_to_today: Boolean(task.pinned_to_today),
    inherited_dates: Boolean(task.inherited_dates),
    has_children: Boolean(task.has_children),
    state: task.state,
    blocked: Boolean(task.blocked),
    blocked_by: task.blocked_by || [],
    // Scheduling: days it can slip before pushing the end date, whether it is
    // on the critical path, and which dependencies its dates don't respect.
    slack: task.slack ?? null,
    critical: Boolean(task.critical),
    conflicts: task.conflicts || [],
    sort_order: task.sort_order,
    // Who made it: whoever isn't the project's owner may throw away only their own (notYours).
    created_by: task.created_by ?? null,
    // Who changed it last: its detail says it, as every module's.
    updated_by: task.updated_by ?? null,
    completed_at: task.completed_at,
    created_at: task.created_at,
    updated_at: task.updated_at,
    // Photos and PDFs (attachments.js), when whoever loaded the task brought them.
    files: task.files || [],
  };
}

/**
 * A row as a plain object of its own, what `{ ...row }` gives: the rows of node:sqlite are
 * dictionaries without a prototype, slow to spread and to read and write over and over, as
 * placing and deriving a project do. Copied once like this, deriving takes half the time.
 */
function copyOf(row) {
  const copy = {};
  for (const key of Object.keys(row)) copy[key] = row[key];
  return copy;
}

/**
 * What deriving some projects needs, read for all of them at once: their tasks, their
 * dependencies and (`files`) their tasks' files, by project id. A fixed number of
 * queries however many projects there are.
 */
function loadProjects(projectIds, { files = true } = {}) {
  const ids = [...new Set(projectIds)];
  return {
    rows: groupBy(inChunks(ids, (marks, chunk) => all(
      `SELECT * FROM projects_tasks WHERE project_id IN (${marks}) AND deleted_at IS NULL
       ORDER BY project_id, sort_order, id`, ...chunk,
    // Plain objects from the start: placing and deriving read and write them many times.
    ).map(copyOf)), 'project_id'),
    // By id, as listDependencies gives them: the order the derivation meets them in.
    deps: groupBy(inChunks(ids, (marks, chunk) => all(
      `SELECT * FROM dependencies WHERE project_id IN (${marks}) AND deleted_at IS NULL ORDER BY id`, ...chunk,
    )), 'project_id'),
    files: files ? filesByProject(ids) : null,
  };
}

/**
 * One project's tasks from its rows: durations placed, phases derived and (`schedule`)
 * slack, critical path and conflicts. It mutates the rows it gets.
 */
function deriveProject(rows, deps, settings, files, { schedule = true } = {}) {
  // Before deriving: tasks that only have a duration need dates so that their
  // phases can inherit them, and for that their dependencies must be looked at.
  placeFloating(rows, deps);
  const tasks = deriveTasks(rows, deps, { riskMargin: settings.risk_margin });
  if (schedule) applySchedule(tasks, deps);
  // The files travel with their task.
  if (files) for (const t of tasks) t.files = files.get(t.id) || [];
  return tasks;
}

/** A project's tasks, already derived, scheduled and in tree order. */
export function getProjectTasks(projectId, { settings = null } = {}) {
  const projectSettings = settings || normalizeProjectSettings(
    get('SELECT settings FROM projects_projects WHERE id = ?', projectId)?.settings,
  );
  const { rows, deps, files } = loadProjects([projectId]);
  return deriveProject(rows.get(projectId) || [], deps.get(projectId) || [], projectSettings,
    files.get(projectId) || new Map());
}

/**
 * The tasks of several projects (their rows of projects_projects), as getProjectTasks gives
 * each one, with the reading done once for all of them: id → tasks, or the Error that
 * project's schedule threw, so that one bad project doesn't take the others down.
 * `files: false` leaves the files out and `schedule: false` the slack, critical path and
 * conflicts, for whoever doesn't show them.
 */
export function projectTasksMany(projects, { files = true, schedule = true } = {}) {
  const loaded = loadProjects(projects.map((p) => p.id), { files });
  const out = new Map();
  for (const p of projects) {
    try {
      out.set(p.id, deriveProject(loaded.rows.get(p.id) || [], loaded.deps.get(p.id) || [],
        normalizeProjectSettings(p.settings), files ? loaded.files.get(p.id) || new Map() : null, { schedule }));
    } catch (err) {
      out.set(p.id, err instanceof Error ? err : new Error(String(err)));
    }
  }
  return out;
}

/**
 * Hangs on each task its slack, whether it is on the critical path and which
 * dependencies it breaks.
 *
 * Only tasks without a breakdown enter the computation, since they are the
 * only ones that can have dependencies. A phase isn't scheduled: it inherits
 * from its parts, because its dates are already their wrapping. Its slack is
 * the smallest of the ones inside —the one that pinches first— and it is on
 * the critical path if one of its parts is.
 */
function applySchedule(tasks, deps) {
  const { byTask } = computeSchedule(tasks.filter((t) => !t.has_children), deps);

  for (const t of tasks) {
    const p = byTask.get(t.id);
    t.slack = p ? p.slack : null;
    t.critical = p ? p.critical : false;
    t.conflicts = p ? p.conflicts : [];
  }

  // Bottom up: since the list comes in tree order, walking it from the end to
  // the start guarantees seeing the children before the parent.
  const gathered = new Map();
  for (let i = tasks.length - 1; i >= 0; i--) {
    const t = tasks[i];
    if (t.has_children) {
      const mine = gathered.get(t.id);
      if (mine) {
        t.slack = mine.slack;
        t.critical = mine.critical;
        t.conflicts = mine.conflicts;
      }
    }
    if (t.parent_id == null) continue;
    const parent = gathered.get(t.parent_id)
      || { slack: null, critical: false, conflicts: [] };
    if (t.slack != null) {
      parent.slack = parent.slack == null ? t.slack : Math.min(parent.slack, t.slack);
    }
    parent.critical = parent.critical || Boolean(t.critical);
    if (t.conflicts?.length) parent.conflicts = parent.conflicts.concat(t.conflicts);
    gathered.set(t.parent_id, parent);
  }
}

/**
 * A project as the browser and the MCP see it, with its progress and alerts.
 * `tasks`: its tasks already derived (getProjectTasks), for whoever has them, so they aren't
 * derived twice; `members` and `invitationsOf` come from serializeProjects, which reads them
 * for several projects at once.
 */
export function serializeProject(project, userId, {
  withTasks = false, tasks: derived = null, members: team = null, invitationsOf = null,
} = {}) {
  const settings = normalizeProjectSettings(project.settings);
  const tasks = derived || getProjectTasks(project.id, { settings });
  const leaves = tasks.filter((t) => !t.has_children);
  const roots = tasks.filter((t) => t.depth === 0);

  // The project's progress is weighted by duration, the same as a phase's.
  let weight = 0;
  let done = 0;
  for (const t of roots) {
    const w = Math.max(1, t.duration || 1);
    weight += w;
    done += w * t.progress;
  }

  const members = team || membersOf([project.id]).get(project.id) || [];
  const myRole = project.owner_id === userId
    ? 'owner'
    : (members.find((m) => m.user_id === userId)?.role || null);

  const starts = roots.map((t) => t.start_date).filter(Boolean).sort();
  const ends = roots.map((t) => t.end_date).filter(Boolean).sort();

  const out = {
    id: project.id,
    owner_id: project.owner_id,
    name: project.name,
    description: project.description,
    color: project.color,
    icon: project.icon,
    status: project.status,
    // A finished project the owner's plan will delete: the day, from the week's notice (sweep).
    deletes_on: project.warned_at && FINISHED.includes(project.status)
      ? new Date(Date.parse(project.warned_at) + NOTICE_DAYS * DAY_MS).toISOString().slice(0, 10) : null,
    start_date: project.start_date,
    end_date: project.end_date,
    sort_order: project.sort_order,
    settings,
    created_at: project.created_at,
    updated_at: project.updated_at,
    // computed
    is_mine: project.owner_id === userId,
    my_role: myRole,
    members,
    // Offers not answered yet, only to whoever manages the team (pendingOffersSeenBy).
    invitations: PERMISSIONS[myRole] >= 3
      ? (invitationsOf ? invitationsOf(project.id) : pendingOffersSeenBy(project.id, userId)) : [],
    progress: weight ? Math.round(done / weight) : 0,
    total: leaves.length,
    done_count: leaves.filter((t) => t.status === 'done').length,
    overdue_count: leaves.filter((t) => t.state === 'overdue').length,
    at_risk_count: leaves.filter((t) => t.state === 'at_risk').length,
    critical_count: leaves.filter((t) => t.critical).length,
    // Distinct dependencies are counted, not tasks: a successor with two
    // broken predecessors is one problem per link, not two.
    conflict_count: new Set(leaves.flatMap((t) => (t.conflicts || [])
      .map((c) => c.dependency_id))).size,
    actual_start: starts[0] || null,
    actual_end: ends[ends.length - 1] || null,
  };
  // Its public page's link while it is on (public-page.js), only to its owner: whoever it is
  // shared with doesn't get it, as they can't turn it on or off.
  if (project.owner_id === userId) out.public_url = publicUrl(project.public_token);
  // Slip against the target date: in days, positive if it goes past it.
  out.slip = (project.end_date && out.actual_end)
    ? daysBetween(project.end_date, out.actual_end) : null;
  if (withTasks) out.tasks = serializeTasks(tasks);
  return out;
}

/** The accepted teams of some projects, by project id, each by name (one query). */
function membersOf(projectIds) {
  const rows = inChunks([...new Set(projectIds)], (marks, chunk) => all(
    `SELECT m.project_id, m.user_id, m.role, u.username, u.display_name, u.avatar_color
     FROM project_members m JOIN users u ON u.id = m.user_id
     WHERE m.project_id IN (${marks}) ORDER BY m.project_id, u.display_name, m.user_id`,
    ...chunk,
  ));
  const out = new Map();
  for (const { project_id: projectId, ...member } of rows) {
    if (!out.has(projectId)) out.set(projectId, []);
    out.get(projectId).push({ ...member, username: handleOf(member.username) });
  }
  return out;
}

/**
 * Several projects (rows of projects_projects) serialized for `userId`, with what they need
 * read once for all of them: their tasks, teams and offers. → [{ project, tasks }] in the
 * order given, `project` as serializeProject gives it and `tasks` derived (with their files
 * when `files`). One project with a row the schedule can't read is left out (and logged),
 * not the whole list for everyone who is in it.
 */
export function serializeProjects(rows, userId, { files = false } = {}) {
  if (!rows.length) return [];
  const ids = rows.map((p) => p.id);
  const derived = projectTasksMany(rows, { files });
  const members = membersOf(ids);
  const offers = groupBy(inChunks(ids, (marks, chunk) => all(
    `SELECT o.project_id, o.user_id, o.role, o.created_at AS offered_at FROM projects_offers o
     WHERE o.project_id IN (${marks}) AND NOT ${BEHIND_ADDRESS} ORDER BY o.project_id, o.created_at, o.user_id`, ...chunk,
  )), 'project_id');
  const seeOffers = offersSeenBy(userId);
  const invitationsOf = (projectId) => seeOffers((offers.get(projectId) || [])
    .map(({ project_id: _, ...offer }) => offer));
  return rows.flatMap((p) => {
    try {
      const tasks = derived.get(p.id);
      if (tasks instanceof Error) throw tasks;
      return [{
        project: serializeProject(p, userId, { tasks, members: members.get(p.id) || [], invitationsOf }),
        tasks,
      }];
    } catch (err) {
      console.error(`[projects] project ${p.id} left out of the list: ${err?.message || err}`);
      return [];
    }
  });
}

/**
 * The rows of the projects someone can see, in the sidebar's order (archived ones only if asked):
 * the one this person gave them by dragging (orderProjects), and after those the ones not put in
 * order yet, by `sort_order` as before.
 */
export function visibleProjects(userId, { includeArchived = false } = {}) {
  const ids = visibleProjectIds(userId);
  if (!ids.length) return [];
  // The person's place for each, read with the rows (one statement, as before).
  const rows = inChunks(ids, (marks, chunk) => all(
    `SELECT p.*, o.position AS sidebar_position FROM projects_projects p
     LEFT JOIN projects_sidebar_order o ON o.project_id = p.id AND o.user_id = ?
     WHERE p.id IN (${marks})
     ${includeArchived ? '' : "AND p.status != 'archived'"}`,
    userId, ...chunk,
  ));
  const place = (row) => row.sidebar_position ?? Number.MAX_SAFE_INTEGER;
  return rows.sort((a, b) => place(a) - place(b) || a.sort_order - b.sort_order || a.id - b.id)
    .map(({ sidebar_position: _, ...row }) => row);
}

/** The most projects one order takes: more than anyone's sidebar holds. */
const MAX_ORDERED = 2000;

/**
 * The sidebar's projects in the order this person dropped them (POST /api/projects/order), theirs
 * alone: a shared project stays where its owner and everyone else put it. `ids` are the projects in
 * sight, in their new order; one this person can't see is left out, and the ones not named keep
 * their place after them. → the ids put in order.
 */
export function orderProjects(userId, ids) {
  if (!Array.isArray(ids)) throw badRequest('field_required', { field: 'ids' });
  // Sets, as a task's reorder: a repeated or unknown id costs nothing, and the writes are at most
  // the projects this person sees.
  const visible = new Set(visibleProjectIds(userId));
  const order = [...new Set(ids.slice(0, MAX_ORDERED).map(Number))].filter((id) => visible.has(id));
  tx(() => {
    run('DELETE FROM projects_sidebar_order WHERE user_id = ?', userId);
    order.forEach((id, position) => run(
      'INSERT INTO projects_sidebar_order (user_id, project_id, position) VALUES (?, ?, ?)', userId, id, position,
    ));
  });
  return order;
}

export const listProjects = (userId, { includeArchived = false } = {}) =>
  serializeProjects(visibleProjects(userId, { includeArchived }), userId).map((x) => x.project);

/**
 * Every project someone can see with its tasks and dependencies, for the overview
 * (GET /api/overview): everything read once, the people of all their tasks too.
 */
export function projectsOverview(userId) {
  const listed = serializeProjects(visibleProjects(userId), userId, { files: true });
  const users = usersOf(listed.flatMap((x) => x.tasks));
  const deps = groupBy(inChunks(listed.map((x) => x.project.id), (marks, chunk) => all(
    `SELECT * FROM dependencies WHERE project_id IN (${marks}) AND deleted_at IS NULL ORDER BY id`, ...chunk,
  )), 'project_id');
  return listed.map(({ project, tasks }) => ({
    ...project,
    tasks: tasks.map((t) => serializeTask(t, users)),
    dependencies: deps.get(project.id) || [],
  }));
}

/**
 * The teams of the projects someone can see that aren't archived, for list_people:
 * [{ id, name, members: Set of user ids }] in the sidebar's order. Only who is in them,
 * without deriving any of their tasks.
 */
export function teamsOf(userId) {
  const projects = visibleProjects(userId);
  const members = membersOf(projects.map((p) => p.id));
  return projects.map((p) => ({
    id: p.id,
    name: p.name,
    members: new Set((members.get(p.id) || []).map((m) => m.user_id)),
  }));
}

/* -------------------------------- projects -------------------------------- */

/** Finished and archived projects: they don't count for the plan's cap, and a plan may sweep them. */
export const FINISHED = ['done', 'archived'];

/** A project that counts against the plan's projects.max, in SQL: an active or paused one out of the trash. One rule for the barrier and the admin's counts. */
const COUNTS_FOR_CAP = `deleted_at IS NULL AND status NOT IN (${FINISHED.map((status) => `'${status}'`).join(', ')})`;

/** One's own active and paused projects: what the plan's projects.max counts. */
export const activeProjectsOf = (userId) => Number(get(
  `SELECT COUNT(*) AS n FROM projects_projects WHERE owner_id = ? AND ${COUNTS_FOR_CAP}`, userId,
).n);

/**
 * The most tasks one project can hold, and all of an account's projects, those in the trash
 * included: every read of a project weighs its tasks in the one process everyone shares. Per
 * account too, or the same rows cut into many projects would weigh the same. Every way of adding
 * tasks keeps to them: creating them (createTasks: the API, the MCP tools, "Add to Projects") and
 * both imports, a copy of an account (portable.js) and a Microsoft Project file (import.js).
 */
export const MAX_TASKS_PER_PROJECT = 5000;
export const MAX_TASKS_PER_ACCOUNT = 20000;

/** Every task of the projects `userId` owns, those in the trash included. */
export const tasksOwnedBy = (userId) => Number(get(
  'SELECT COUNT(*) AS n FROM projects_tasks t JOIN projects_projects p ON p.id = t.project_id WHERE p.owner_id = ?', userId,
).n);

/** The refusal of an import that would pass those ceilings. */
export const tooManyTasks = () => badRequest('import_too_many_tasks',
  { project: MAX_TASKS_PER_PROJECT, account: MAX_TASKS_PER_ACCOUNT });

/**
 * Refuses `adding` new tasks that would take the project, or the account of its owner (whose
 * projects they weigh on, whoever adds them to a shared one), past those ceilings: `too_many_tasks`.
 */
function requireTaskRoom(projectId, adding) {
  const row = get(
    `SELECT p.owner_id, (SELECT COUNT(*) FROM projects_tasks WHERE project_id = p.id) AS n
     FROM projects_projects p WHERE p.id = ?`, projectId,
  );
  if (!row) return;
  if (Number(row.n) + adding > MAX_TASKS_PER_PROJECT
    || tasksOwnedBy(row.owner_id) + adding > MAX_TASKS_PER_ACCOUNT) {
    throw badRequest('too_many_tasks', { project: MAX_TASKS_PER_PROJECT, account: MAX_TASKS_PER_ACCOUNT });
  }
}

/** Room for one more active project in the owner's plan (no limit unless PLANS sets one). */
export function requireProjectRoom(ownerId) {
  entitlements.require(get('SELECT * FROM users WHERE id = ?', ownerId), 'projects.max', {
    current: activeProjectsOf(ownerId),
  });
}

/**
 * What someone has in Projects, for the Usage of the instance's /admin in a host
 * (suite-core host.js, createModule().usage): counts in the suite's words, and
 * the plan cap one of them meets.
 *
 * - projects: activeProjectsOf, the very count requireProjectRoom checks, so the
 *   admin's count against the limit is the barrier's own.
 * - tasks: every row of every project they own, phases and every level of their
 *   breakdown, whatever its status or the project's. A finished or archived
 *   project is still theirs (it is in their copy of their data, its files count
 *   against their storage) until the plan's sweep deletes it. What is in a
 *   project's trash is not counted: it is on its way out (its files still count,
 *   they stay on disk until it is purged). What they work on in someone else's
 *   project is that owner's.
 * - files: the files storageOf adds up in bytes, those whose room is theirs (attachments.js PAYER).
 *
 * `active_at` is the last time they did something here that the rows remember:
 * a task they created or last changed, a file they uploaded, a project of theirs
 * made. A project's own updated_at is left out: it moves with anyone's change of
 * its tasks (touchProject) and on a hand-over, so it doesn't say they did
 * anything — a rename of theirs alone goes unseen, knowingly.
 *
 * COUNT and MAX only, no throwing: an id nobody has gets zeros and null. With `{ activity: false }`
 * (suite-core 0.275.0: Settings › Plan and the admin's list, which show no dates) active_at is null
 * and its MAXes, over columns with no index, are not run.
 */
export function usageOf(userId, options) {
  const id = personId(userId);
  const tasks = Number(get(
    `SELECT COUNT(*) AS n FROM projects_tasks
     WHERE project_id IN (SELECT id FROM projects_projects WHERE owner_id = ?) AND deleted_at IS NULL`, id,
  ).n);
  const { at } = options?.activity === false ? { at: null } : get(`SELECT MAX(at) AS at FROM (${
    ACTIVITY.map(([table, who, when]) => `SELECT MAX(${when}) AS at FROM ${table} WHERE ${who} = ?`).join(' UNION ALL ')})`,
  ...ACTIVITY.map(() => id));
  return usageAnswer({ projects: activeProjectsOf(id), tasks, files: fileCountOf(id), at });
}

/**
 * usageOf of many people at once (createModule().usageAll), for the list of every account in a
 * host's /admin › Users: each id as it was given → what usageOf(id) answers. The same rules, grouped
 * by the person: four queries for every 500 people, however many there are and whatever they have
 * (three with `{ activity: false }`, as usageOf's).
 */
export function usageAll(userIds, options) {
  const ids = [...userIds];
  const projects = rowsByAccount(ids, (marks, chunk) => all(
    `SELECT owner_id AS id, COUNT(CASE WHEN ${COUNTS_FOR_CAP} THEN 1 END) AS n
       FROM projects_projects WHERE owner_id IN (${marks}) GROUP BY owner_id`, ...chunk,
  ));
  const tasks = rowsByAccount(ids, (marks, chunk) => all(
    `SELECT p.owner_id AS id, COUNT(*) AS n FROM projects_tasks t JOIN projects_projects p ON p.id = t.project_id
      WHERE p.owner_id IN (${marks}) AND t.deleted_at IS NULL GROUP BY p.owner_id`, ...chunk,
  ));
  const activity = options?.activity === false ? new Map() : rowsByAccount(ids, (marks, chunk) => all(
    `SELECT id, MAX(at) AS at FROM (${ACTIVITY.map(([table, who, when]) =>
      `SELECT ${who} AS id, MAX(${when}) AS at FROM ${table} WHERE ${who} IN (${marks}) GROUP BY ${who}`).join(' UNION ALL ')})
      GROUP BY id`, ...ACTIVITY.flatMap(() => chunk),
  ));
  const files = filesOfMany(ids);
  return new Map(ids.map((userId) => {
    const id = personId(userId);
    return [userId, usageAnswer({
      projects: projects.get(id)?.n ?? 0,
      tasks: tasks.get(id)?.n ?? 0,
      files: files.get(userId).files,
      at: activity.get(id)?.at ?? null,
    })];
  }));
}

/**
 * Where someone's last doing here is remembered (usageOf's `active_at`): [table, whose, when].
 * All of these are written by SQLite's datetime('now'): UTC, 'YYYY-MM-DD HH:MM:SS', so the latest
 * is the greatest string, and it only needs a T and a Z to be ISO.
 */
const ACTIVITY = [
  ['projects_tasks', 'updated_by', 'updated_at'],
  ['projects_tasks', 'created_by', 'created_at'],
  ['projects_task_files', 'user_id', 'created_at'],
  ['projects_projects', 'owner_id', 'created_at'],
];

/** What usageOf and usageAll answer of one person, from their counts and their latest moment. */
function usageAnswer({ projects, tasks, files, at }) {
  const when = at ? new Date(at.includes('T') ? at : `${at.replace(' ', 'T')}Z`) : null;
  return {
    counts: [
      { id: 'projects', count: Number(projects), feature: 'projects.max' },
      { id: 'tasks', count: Number(tasks) },
      { id: 'files', count: Number(files) },
    ],
    active_at: when && !Number.isNaN(when.getTime()) ? when.toISOString() : null,
  };
}

/**
 * What changing a project's status writes besides it: finishing or archiving
 * one keeps when; bringing one back needs room and forgets the notice.
 */
export function statusColumns(project, status) {
  if (status === project.status) return {};
  const finishing = FINISHED.includes(status);
  if (!finishing && FINISHED.includes(project.status)) requireProjectRoom(project.owner_id);
  if (finishing && FINISHED.includes(project.status)) return {};
  return { finished_at: finishing ? new Date().toISOString() : null, warned_at: null };
}

/**
 * A new project of `userId`'s, with them in its team as its owner. An active or paused one needs
 * room in their plan, unless `capped` is false: Cronum Work's example (sample-data.js), which fits
 * any account and goes again with one button. → its row.
 */
export function createProject(userId, data, { capped = true } = {}) {
  const finished = FINISHED.includes(data.status);
  if (capped && !finished) requireProjectRoom(userId);
  return tx(() => {
    const order = get('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM projects_projects WHERE owner_id = ?',
      userId).n;
    const { lastInsertRowid } = run(
      `INSERT INTO projects_projects (owner_id, name, description, color, icon, status,
                             start_date, end_date, sort_order, settings)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      userId, data.name, data.description ?? null, data.color, data.icon,
      data.status || 'active', data.start_date ?? null, data.end_date ?? null,
      order, JSON.stringify(normalizeProjectSettings(data.settings)),
    );
    if (finished) run('UPDATE projects_projects SET finished_at = ? WHERE id = ?', new Date().toISOString(), lastInsertRowid);
    // The owner is a member too: that way a single query answers "who is in".
    run('INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)',
      lastInsertRowid, userId, 'owner');
    publish({ type: 'project', userIds: [userId], by: userId });
    return get('SELECT * FROM projects_projects WHERE id = ?', lastInsertRowid);
  });
}

/**
 * Changes a project's name, description, icon, start or target date, only
 * those given (columns of projects_projects: name, description, icon,
 * start_date, end_date), as the app's PATCH /api/projects/:id does. Whoever
 * calls it has already checked the person may manage the project and the
 * values. → the stored row.
 */
export function updateProject(projectId, userId, changes) {
  const columns = ['name', 'description', 'icon', 'start_date', 'end_date']
    .filter((column) => changes[column] !== undefined);
  if (columns.length) {
    run(`UPDATE projects_projects SET ${columns.map((c) => `${c} = ?`).join(', ')}, updated_at = datetime('now')
         WHERE id = ?`, ...columns.map((c) => changes[c]), projectId);
    // In Cronum Work, what it is linked with shows its new name or target date (suite-core links.js).
    suite.links?.changed('project', projectId);
    publish({ type: 'project', projectId, by: userId });
  }
  return get('SELECT * FROM projects_projects WHERE id = ?', projectId);
}

/**
 * Who hears that a project went or came back: its members, and whoever was only
 * offered a place, as the offer leaves their list or returns to it.
 */
const audienceOfProject = (projectId) => all(`SELECT user_id FROM project_members WHERE project_id = ?
  UNION SELECT user_id FROM projects_offers WHERE project_id = ?`, projectId, projectId).map((m) => m.user_id);

/**
 * Deletes a project for good, with its tasks, dependencies and files, and
 * returns who took part in it, for the caller to tell them. In Cronum Work,
 * what it and its tasks are linked with shows them as gone (suite-core
 * links.js): their ids are read before, like its members.
 */
export function removeProject(projectId) {
  const audience = audienceOfProject(projectId);
  const taskIds = suite.links
    ? all('SELECT id FROM projects_tasks WHERE project_id = ?', projectId).map((r) => r.id) : [];
  // Its files leave the disk before the rows that say which ones they are.
  removeFilesOfProject(projectId);
  run('DELETE FROM projects_projects WHERE id = ?', projectId);
  for (const id of taskIds) suite.links?.changed('task', id);
  suite.links?.changed('project', projectId);
  return audience;
}

/**
 * Marks the project as touched and tells whoever is looking at it.
 *
 * The notice is fired here and not in each mutation because all of them pass
 * through here: that way a new operation can't forget to notify, which is how
 * these things break down over time.
 */
function touchProject(id, by = null) {
  run("UPDATE projects_projects SET updated_at = datetime('now') WHERE id = ?", id);
  publish({ type: 'change', projectId: id, by });
}

/* ----------------------------- links (Cronum Work) ------------------------ */

/** A task's phases, from its parent up. */
function phasesOf(taskId) {
  const out = [];
  let row = get('SELECT parent_id FROM projects_tasks WHERE id = ?', taskId);
  while (row?.parent_id != null && !out.includes(row.parent_id)) {
    out.push(row.parent_id);
    row = get('SELECT parent_id FROM projects_tasks WHERE id = ?', row.parent_id);
  }
  return out;
}

/** Whether each task of a project is done, as deriveTasks says: a phase when all its parts are. */
const doneStates = (projectId) => new Map(
  deriveTasks(all('SELECT * FROM projects_tasks WHERE project_id = ? AND deleted_at IS NULL', projectId))
    .map((t) => [t.id, t.status === 'done']),
);

/**
 * Runs a change of a project's tasks together with what it means for their
 * links with the other modules of Cronum Work (suite-core links.js), in one
 * transaction. A task that becomes done or open —by hand, or a phase whose
 * last part was just finished or one reopened— completes or reopens the other
 * side of its links "done together", with the permissions of whoever made the
 * change; the links of the rest it touched (`ids()`, read before the change,
 * and their phases, whose dates and state follow) repaint, a deleted one as
 * gone. On its own Projects has no links, and the change runs as it always did.
 */
function withLinks(projectId, userId, ids, change) {
  if (!suite.links) return change();
  return tx(() => {
    const touched = ids();
    const shown = new Set(touched.flatMap((id) => [id, ...phasesOf(id)]));
    const before = doneStates(projectId);
    const result = change();
    for (const id of touched) for (const phase of phasesOf(id)) shown.add(phase);
    const user = userId ? suite.accounts.byId(userId) : null;
    for (const [id, done] of doneStates(projectId)) {
      if (!before.has(id) || before.get(id) === done) continue;
      suite.links.done('task', id, done, { user });
      shown.delete(id);
    }
    for (const id of shown) suite.links.changed('task', id);
    return result;
  });
}

/**
 * A task and everything hanging from it that isn't in the trash: a part thrown away
 * before is an entry of the trash of its own, and stays one. UNION and not UNION ALL: each
 * task once, so a loop of parents ends instead of filling the memory. What deleteTask takes
 * (the MCP's delete_task counts it).
 */
export const subtreeOf = (taskId) => all(
  `WITH RECURSIVE subtree(id) AS (
     SELECT ? UNION SELECT t.id FROM projects_tasks t JOIN subtree s ON t.parent_id = s.id
     WHERE t.deleted_at IS NULL)
   SELECT id FROM subtree`, taskId,
).map((r) => r.id);

/* ---------------------------------- tasks --------------------------------- */

/** How many levels there are over a task, going up: a loop of parents ends when it comes back. */
function levelsAbove(task) {
  const seen = new Set();
  let levels = 0;
  for (let p = task; p?.parent_id && !seen.has(p.id); p = get('SELECT * FROM projects_tasks WHERE id = ?', p.parent_id)) {
    seen.add(p.id);
    levels++;
  }
  return levels;
}

/** How many levels hang from a task among `rows` ({ id, parent_id }): each one counts once, so a loop ends too. */
function levelsBelow(rows, id, seen = new Set()) {
  seen.add(id);
  const kids = rows.filter((t) => t.parent_id === id && !seen.has(t.id));
  return kids.length ? 1 + Math.max(...kids.map((k) => levelsBelow(rows, k.id, seen))) : 0;
}

/**
 * Whether a task, with the levels hanging from it among `rows` ({ id, parent_id }), fits under
 * `parent`: three levels at most, counted both ways. Creating, moving and dragging a task
 * (checkPlacement) and bringing one back from the trash (homeOf) ask the same.
 */
const fitsUnder = (parent, rows, taskId) => levelsAbove(parent) + 1 + levelsBelow(rows, taskId) <= 2;

/** Whether a task has links of its own, which a phase can't have: nothing goes inside it then. */
const hasLinks = (taskId) => Boolean(get(
  'SELECT 1 AS x FROM dependencies WHERE (predecessor_id = ? OR successor_id = ?) AND deleted_at IS NULL LIMIT 1',
  taskId, taskId,
));

/** Checks that the parent exists, is in the same project and doesn't nest too deep. */
function validateParent(projectId, parentId, { exclude = null } = {}) {
  if (parentId == null) return null;
  const parent = get('SELECT * FROM projects_tasks WHERE id = ? AND deleted_at IS NULL', parentId);
  if (!parent || parent.project_id !== projectId) throw badRequest('parent_not_found');
  if (exclude != null) {
    // Nobody can be a descendant of themselves.
    let current = parent;
    const seen = new Set();
    while (current) {
      if (current.id === exclude) throw badRequest('parent_is_descendant');
      if (seen.has(current.id)) break;
      seen.add(current.id);
      current = current.parent_id ? get('SELECT * FROM projects_tasks WHERE id = ?', current.parent_id) : null;
    }
  }
  let depth = 1;
  let current = parent;
  const seen = new Set();
  while (current?.parent_id && !seen.has(current.id)) {
    seen.add(current.id);
    depth++;
    current = get('SELECT * FROM projects_tasks WHERE id = ?', current.parent_id);
  }
  if (depth >= 3) throw badRequest('too_deep', { levels: 3 });
  return parent;
}

/**
 * Checks that a task fits under the parent it is going to, which
 * validateParent can't see from above.
 *
 * validateParent looks upwards (that the phase doesn't nest too deep), but
 * not downwards: a task with a breakdown of its own takes its levels along,
 * so the gap has to fit both ways. Creating, changing `parent_id` and
 * dragging all go through here, so none of them can make what the others
 * refuse. `task` is the row that moves, or `{ title }` for a new one.
 */
function checkPlacement(parent, task) {
  if (!parent) return;
  if (task.id != null) {
    const rows = all('SELECT id, parent_id FROM projects_tasks WHERE project_id = ? AND deleted_at IS NULL', parent.project_id);
    if (!fitsUnder(parent, rows, task.id)) {
      throw badRequest('too_deep_with_children', { title: task.title, levels: 3 });
    }
  }
  // Putting something inside turns the target into a phase, and a phase
  // can't have dependencies: its dates aren't its own, but the wrapping of
  // what is inside. Before breaking that rule silently, it says so.
  if (hasLinks(parent.id)) {
    throw badRequest('parent_has_dependencies', { title: parent.title });
  }
}

/** Writes one new task after the checks every way of creating one goes through; its id. */
function insertTask(projectId, userId, data) {
  checkPlacement(validateParent(projectId, data.parent_id ?? null), { title: data.title });
  checkAssign(projectId, userId, data.assignee_id ?? null);
  const order = get(
    `SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM projects_tasks
     WHERE project_id = ? AND parent_id IS ?`,
    projectId, data.parent_id ?? null,
  ).n;
  const span = storedSpan({
    start_date: data.start_date ?? null,
    end_date: data.end_date ?? null,
    duration_days: data.duration_days ?? null,
  }, data.anchor);
  const status = data.status || 'todo';
  // Born done (something already finished, written down): done now, as when it is completed.
  return run(
    `INSERT INTO projects_tasks (project_id, parent_id, title, notes, status, start_date, end_date,
                        duration_days, progress, priority, assignee_id, is_milestone,
                        sort_order, created_by, updated_by, completed_at, completed_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 'done' THEN datetime('now') END,
             CASE WHEN ? = 'done' THEN ? END)`,
    projectId, data.parent_id ?? null, data.title, data.notes ?? null,
    status, span.start_date, span.end_date, span.duration_days,
    data.progress ?? 0, data.priority || 'none', data.assignee_id ?? null,
    data.is_milestone ? 1 : 0, order, userId, userId, status, status, userId,
  ).lastInsertRowid;
}

export function createTask(projectId, userId, data) {
  return createTasks(projectId, userId, [data])[0];
}

/**
 * Several new tasks of one project, in order (the MCP's add_tasks), all or
 * none: one transaction, one look at their links and one notice for the lot.
 * In Cronum Work each change of tasks weighs the whole project before and after
 * (withLinks), so a batch made one task at a time cost the square of its size.
 */
export function createTasks(projectId, userId, list) {
  // A new part reopens a finished phase: in Cronum Work, what that is linked with follows.
  const phases = [...new Set(list.map((data) => data.parent_id).filter((id) => id != null))];
  const ids = tx(() => {
    requireTaskRoom(projectId, list.length);
    return withLinks(projectId, userId, () => phases,
      () => list.map((data) => insertTask(projectId, userId, data)));
  });
  touchProject(projectId);
  const created = ids.map((id) => get('SELECT * FROM projects_tasks WHERE id = ?', id));
  // Born with someone else in charge: that person hears it (notices.js).
  for (const task of created) noteAssignment({ task, actorId: userId });
  return created;
}

const DIRECT_FIELDS = ['title', 'notes', 'priority',
  'assignee_id', 'is_milestone', 'dates_locked'];

export const ANCHORS = ['dates', 'start_duration', 'end_duration', 'duration'];

/**
 * Keeps stored only the two time parameters that rule.
 *
 * Storing all three is asking for them to contradict each other: as soon as
 * someone moves a date, the stored duration stops adding up and there is no
 * way to know which of the two was telling the truth. So the pair is chosen
 * and the third is left NULL, to be always deduced.
 *
 * Without an `anchor`, the dates rule: it is what the application did from the
 * start and what whoever doesn't know this exists expects.
 */
export function storedSpan(values, anchor) {
  const dur = Number.isInteger(values.duration_days) && values.duration_days > 0
    ? values.duration_days : null;

  if (anchor === 'start_duration') {
    return { start_date: values.start_date, end_date: null, duration_days: dur };
  }
  if (anchor === 'end_duration') {
    return { start_date: null, end_date: values.end_date, duration_days: dur };
  }
  if (anchor === 'dates') {
    return { start_date: values.start_date, end_date: values.end_date, duration_days: null };
  }
  // Duration only: both dates are let go on purpose so that the scheduler
  // places it, after its predecessor or floating on today.
  if (anchor === 'duration') {
    return { start_date: null, end_date: null, duration_days: dur };
  }
  // Nothing chosen: if all three end up set, the duration is the one too many.
  if (values.start_date && values.end_date) {
    return { start_date: values.start_date, end_date: values.end_date, duration_days: null };
  }
  return { start_date: values.start_date, end_date: values.end_date, duration_days: dur };
}

export function updateTask(taskId, userId, changes) {
  const task = get('SELECT * FROM projects_tasks WHERE id = ? AND deleted_at IS NULL', taskId);
  if (!task) throw notFound('task_not_found');
  if ('assignee_id' in changes) checkAssign(task.project_id, userId, changes.assignee_id, task.assignee_id);

  const sets = [];
  const values = [];
  for (const field of DIRECT_FIELDS) {
    if (!(field in changes)) continue;
    sets.push(`${field} = ?`);
    values.push(typeof changes[field] === 'boolean' ? (changes[field] ? 1 : 0) : changes[field]);
  }
  // The three time parameters are handled together: changing one may force
  // letting go of another, so they can't take the path of the loose fields.
  if ('start_date' in changes || 'end_date' in changes
    || 'duration_days' in changes || 'anchor' in changes) {
    const span = storedSpan({
      start_date: 'start_date' in changes ? changes.start_date : task.start_date,
      end_date: 'end_date' in changes ? changes.end_date : task.end_date,
      duration_days: 'duration_days' in changes ? changes.duration_days : task.duration_days,
    }, changes.anchor);
    sets.push('start_date = ?', 'end_date = ?', 'duration_days = ?');
    values.push(span.start_date, span.end_date, span.duration_days);
  }

  if ('progress' in changes) {
    sets.push('progress = ?');
    values.push(Math.max(0, Math.min(100, Number(changes.progress) || 0)));
  }
  // Only a new parent is checked: a client that sends back the one it has changes nothing.
  if ('parent_id' in changes && (changes.parent_id ?? null) !== task.parent_id) {
    checkPlacement(validateParent(task.project_id, changes.parent_id, { exclude: taskId }), task);
    // It lands last among its new siblings, as a new task does, not at the place it had in the old phase.
    const order = get(
      `SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM projects_tasks
       WHERE project_id = ? AND parent_id IS ?`,
      task.project_id, changes.parent_id ?? null,
    ).n;
    sets.push('parent_id = ?', 'sort_order = ?');
    values.push(changes.parent_id ?? null, order);
  }
  if ('status' in changes) {
    const status = changes.status;
    sets.push('status = ?');
    values.push(status);
    if (status === 'done') {
      // When it became done, not when it was last said to be: a done task sent as done again (the
      // whole form, a change sent twice) keeps its time, or it would count as done today in the
      // daily summary (day.js) and move in the burndown (stats.js).
      // And by whom (completed_by): «Done today» credits who finished it, not who touched it after.
      if (task.status !== 'done') {
        sets.push("completed_at = datetime('now')", 'completed_by = ?');
        values.push(userId);
      }
      sets.push('progress = 100');
    } else if (task.status === 'done') {
      sets.push('completed_at = NULL', 'completed_by = NULL');
      // On reopening, 100 % would be a lie; it is left halfway so it gets adjusted.
      if (!('progress' in changes)) sets.push('progress = 90');
    }
  }
  if (!sets.length) return task;

  sets.push('updated_by = ?', "updated_at = datetime('now')");
  values.push(userId, taskId);
  // In Cronum Work, what it is linked with shows the change, and the other side of a link
  // "done together" is completed or reopened with it (or with its phase), in this transaction.
  withLinks(task.project_id, userId, () => [taskId],
    () => run(`UPDATE projects_tasks SET ${sets.join(', ')} WHERE id = ?`, ...values));
  touchProject(task.project_id);
  const updated = get('SELECT * FROM projects_tasks WHERE id = ?', taskId);
  // Given to someone new, or just finished: whoever that concerns hears it
  // (notices.js decides who, and never tells whoever made the change).
  if (updated.assignee_id && updated.assignee_id !== task.assignee_id) {
    noteAssignment({ task: updated, actorId: userId });
  }
  if (updated.status === 'done' && task.status !== 'done') noteCompletion({ task: updated, actorId: userId });
  return updated;
}

/**
 * Throws a task into its project's trash, with everything hanging from it (trash below).
 * Whoever isn't the owner may only throw away what is all theirs: the task and every part
 * of it they created (notYours). → the task's row.
 */
export function deleteTask(taskId, userId = null) {
  const task = get('SELECT * FROM projects_tasks WHERE id = ? AND deleted_at IS NULL', taskId);
  if (!task) throw notFound('task_not_found');
  const project = get('SELECT * FROM projects_projects WHERE id = ?', task.project_id);
  const family = subtreeOf(taskId);
  const makers = inChunks(family, (marks, chunk) => all(
    `SELECT created_by FROM projects_tasks WHERE id IN (${marks})`, ...chunk,
  )).map((row) => row.created_by);
  if (!mayDiscard(project, userId, makers)) throw notYours(project);
  // In Cronum Work their links show them as gone, and a phase left with only finished
  // parts is done, with what it is linked with.
  withLinks(task.project_id, userId, () => family, () => tx(() => {
    const at = sqlNow();
    inChunks(family, (marks, chunk) => {
      run(`UPDATE projects_tasks SET deleted_at = ?, deleted_by = ?, trash_root = ? WHERE id IN (${marks})`,
        at, userId, taskId, ...chunk);
      // Its links wait hidden with it, to come back with it if they still fit (restoreTask).
      run(`UPDATE dependencies SET deleted_at = ? WHERE deleted_at IS NULL
           AND (predecessor_id IN (${marks}) OR successor_id IN (${marks}))`, at, ...chunk, ...chunk);
    });
  }));
  touchProject(task.project_id, userId);
  return task;
}

/* ---------------------------------- trash --------------------------------- */

/*
 * A project's trash, as Tasks' and Notes' are: deleting a task, a phase or a file only sets
 * it aside, and it can be brought back. Every read leaves out what has `deleted_at`. A phase
 * takes its parts with it (`trash_root`, the task whose deletion took them) and brings them
 * back with it; a part thrown away before the phase is an entry of its own. A dependency of
 * something thrown away waits hidden too, and comes back when both its ends are back, if it
 * still fits. Bringing back is for whoever can edit; destroying for good is the owner's only,
 * by hand or by the owner's plan (retention.days, sweep below), and only then do the files
 * leave the disk.
 */

/** SQLite's datetime('now') as text: what deleted_at holds, and what retention compares. */
const sqlNow = () => get("SELECT datetime('now') AS at").at;

/** The people named in some rows' `deleted_by`, by id: who threw each thing away. */
function deleters(rows) {
  const ids = [...new Set(rows.map((r) => r.deleted_by).filter((id) => id != null))];
  if (!ids.length) return new Map();
  return new Map(inChunks(ids, (marks, chunk) => all(
    `SELECT id, display_name, avatar_color FROM users WHERE id IN (${marks})`, ...chunk,
  )).map((u) => [u.id, u]));
}

/**
 * What is in a project's trash, newest first: the tasks thrown away (each with how many
 * parts went with it and how many files) and the files thrown away from tasks still there.
 * `days`: how long the owner's plan keeps it (null: until it is emptied by hand), and
 * `can_purge`: whether `userId` may destroy it for good (only the owner).
 */
export function trashOf(project, userId) {
  const tasks = all(
    `SELECT t.*, (SELECT COUNT(*) FROM projects_tasks c WHERE c.trash_root = t.id AND c.id <> t.id) AS parts,
            (SELECT COUNT(*) FROM projects_task_files f JOIN projects_tasks c ON c.id = f.task_id
              WHERE c.trash_root = t.id) AS file_count,
            ph.title AS phase_title
     FROM projects_tasks t LEFT JOIN projects_tasks ph ON ph.id = t.parent_id
     WHERE t.project_id = ? AND t.deleted_at IS NOT NULL AND t.trash_root = t.id
     ORDER BY t.deleted_at DESC, t.id DESC`, project.id,
  );
  const files = all(
    `SELECT f.*, t.title AS task_title FROM projects_task_files f JOIN projects_tasks t ON t.id = f.task_id
     WHERE t.project_id = ? AND f.deleted_at IS NOT NULL AND t.deleted_at IS NULL
     ORDER BY f.deleted_at DESC, f.id DESC`, project.id,
  );
  const who = deleters([...tasks, ...files]);
  const by = (row) => (row.deleted_by != null ? who.get(row.deleted_by) || null : null);
  const owner = get('SELECT * FROM users WHERE id = ?', project.owner_id);
  return {
    days: owner ? entitlements.limit(owner, 'retention.days') ?? null : null,
    can_purge: project.owner_id === userId,
    tasks: tasks.map((t) => ({
      id: t.id,
      title: t.title,
      phase: t.phase_title || null,
      parts: Number(t.parts),
      file_count: Number(t.file_count),
      created_by: t.created_by,
      deleted_at: t.deleted_at,
      deleted_by: t.deleted_by,
      deleted_by_user: by(t),
    })),
    files: files.map((f) => ({
      ...serializeFile(f),
      task_title: f.task_title,
      deleted_at: f.deleted_at,
      deleted_by: f.deleted_by,
      deleted_by_user: by(f),
    })),
  };
}

/** A task thrown away on its own (an entry of the trash, not a part of one), or a 404 (api.js reads it too). */
export function trashedTask(taskId) {
  const task = get('SELECT * FROM projects_tasks WHERE id = ? AND deleted_at IS NOT NULL AND trash_root = id', taskId);
  if (!task) throw notFound('not_in_trash');
  return task;
}

/**
 * Where a task coming back from the trash goes: under its phase if that is still there
 * and still takes it (not in the trash, without links of its own, not too deep now); at
 * the top of the project if not, which always fits.
 */
function homeOf(task) {
  if (task.parent_id == null) return null;
  let parent;
  try {
    parent = validateParent(task.project_id, task.parent_id);
  } catch (err) {
    if (err instanceof HttpError) return null;
    throw err;
  }
  // checkPlacement's rule, with the levels of what comes back with it (still in the trash
  // now, so checkPlacement wouldn't see them).
  const rows = all('SELECT id, parent_id FROM projects_tasks WHERE trash_root = ?', task.id);
  return fitsUnder(parent, rows, task.id) && !hasLinks(parent.id) ? parent.id : null;
}

/**
 * Brings a task back from the trash, with what went with it. Its links come back when
 * both their ends are back and they still fit (not on a phase, no loop with the links
 * made meanwhile); one that no longer fits goes for good. Whoever can edit the project
 * may do it. → { task, dropped }: the row back, and how many links didn't fit.
 */
export function restoreTask(taskId, userId) {
  const task = trashedTask(taskId);
  const back = all('SELECT id FROM projects_tasks WHERE trash_root = ? AND deleted_at IS NOT NULL', taskId)
    .map((r) => r.id);
  let dropped = 0;
  withLinks(task.project_id, userId, () => back, () => tx(() => {
    const home = homeOf(task);
    if (home !== task.parent_id) {
      const order = get(`SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM projects_tasks
                         WHERE project_id = ? AND parent_id IS ?`, task.project_id, home).n;
      run('UPDATE projects_tasks SET parent_id = ?, sort_order = ? WHERE id = ?', home, order, taskId);
    }
    run(`UPDATE projects_tasks SET deleted_at = NULL, deleted_by = NULL, trash_root = NULL
         WHERE trash_root = ? AND deleted_at IS NOT NULL`, taskId);
    // Its links whose two ends are back now, one by one against the ones in force.
    const waiting = inChunks(back, (marks, chunk) => all(
      `SELECT d.* FROM dependencies d
       JOIN projects_tasks p ON p.id = d.predecessor_id AND p.deleted_at IS NULL
       JOIN projects_tasks s ON s.id = d.successor_id AND s.deleted_at IS NULL
       WHERE d.deleted_at IS NOT NULL AND (d.predecessor_id IN (${marks}) OR d.successor_id IN (${marks}))
       ORDER BY d.id`,
      ...chunk, ...chunk,
    ));
    const seen = new Set();
    for (const dep of waiting) {
      if (seen.has(dep.id)) continue;
      seen.add(dep.id);
      const fits = !hasBreakdown(dep.predecessor_id) && !hasBreakdown(dep.successor_id)
        && !cycleIfAdded(dep.predecessor_id, dep.successor_id, listDependencies(task.project_id));
      if (fits) run('UPDATE dependencies SET deleted_at = NULL WHERE id = ?', dep.id);
      else {
        run('DELETE FROM dependencies WHERE id = ?', dep.id);
        dropped += 1;
      }
    }
  }));
  touchProject(task.project_id, userId);
  return { task: get('SELECT * FROM projects_tasks WHERE id = ?', taskId), dropped };
}

/**
 * Destroys a task of the trash for good, with its parts, their links and their files,
 * which only now leave the disk. Only the project's owner. → { id, title, files }.
 */
export function purgeTask(taskId, userId) {
  const task = trashedTask(taskId);
  const project = get('SELECT * FROM projects_projects WHERE id = ?', task.project_id);
  if (userId != null && project.owner_id !== userId) throw notYours(project);
  return { id: task.id, title: task.title, files: destroyTasks(task.project_id, [taskId]) };
}

/**
 * Destroys some entries of a project's trash, with what went with them: their files leave
 * the disk while the rows still say which, then the rows go and take their parts, links and
 * files' rows with them (ON DELETE CASCADE). A part thrown away before its phase is an entry
 * of its own, which stays in the trash: it is let go of first (no parent: it comes back at
 * the top, as it would with its phase gone), so neither the cascade nor the files take it.
 * → how many files went.
 */
function destroyTasks(projectId, ids) {
  if (!ids.length) return 0;
  let files = 0;
  for (const id of ids) files += removeFilesOfTask(id);
  inChunks(ids, (marks, chunk) => {
    run(`UPDATE projects_tasks SET parent_id = NULL
         WHERE deleted_at IS NOT NULL AND trash_root = id AND trash_root NOT IN (${marks})
           AND parent_id IN (SELECT c.id FROM projects_tasks c WHERE c.trash_root IN (${marks}))`, ...chunk, ...chunk);
  });
  inChunks(ids, (marks, chunk) => {
    run(`DELETE FROM projects_tasks WHERE id IN (${marks}) AND deleted_at IS NOT NULL`, ...chunk);
  });
  // In Cronum Work, what they were linked with shows them as gone.
  for (const id of ids) suite.links?.changed('task', id);
  publish({ type: 'change', projectId, by: null });
  return files;
}

/** Empties a project's trash: everything in it, for good. Only the owner. → { purged, files }. */
export function emptyTrash(project, userId) {
  if (project.owner_id !== userId) throw notYours(project);
  const ids = all('SELECT id FROM projects_tasks WHERE project_id = ? AND deleted_at IS NOT NULL AND trash_root = id',
    project.id).map((r) => r.id);
  const loose = all(`SELECT f.* FROM projects_task_files f JOIN projects_tasks t ON t.id = f.task_id
                     WHERE t.project_id = ? AND f.deleted_at IS NOT NULL AND t.deleted_at IS NULL`, project.id);
  const files = destroyTasks(project.id, ids) + purgeFiles(loose);
  if (loose.length && !ids.length) publish({ type: 'change', projectId: project.id, by: userId });
  return { purged: ids.length + loose.length, files };
}

/* -------------------------------- a project in the trash ------------------------------- */

/*
 * A project goes to the trash as a notebook does in Notes, with what is in it and one date for
 * all: its live tasks take its `deleted_at` with no `trash_root`, so they aren't entries of its
 * own trash (which stays as it was, inside it) and restoring it brings back exactly those. Its
 * files stay on the disk, counted against its owner's storage, until it goes for good. Only its
 * owner sees it there; the team has it again when it comes back. Reads ask for `deleted_at`
 * through projectAccess and visibleProjectIds.
 */

/** How many files a project holds, in whichever state. */
const fileCountOfProject = (projectId) => get(
  'SELECT COUNT(*) AS n FROM projects_task_files f JOIN projects_tasks t ON t.id = f.task_id WHERE t.project_id = ?', projectId,
).n;

/** To the trash, with its live tasks. → who took part in it, for the caller to tell them. */
export function trashProject(project, userId) {
  const at = sqlNow();
  const taken = suite.links
    ? all('SELECT id FROM projects_tasks WHERE project_id = ? AND deleted_at IS NULL', project.id).map((r) => r.id) : [];
  tx(() => {
    run('UPDATE projects_tasks SET deleted_at = ?, deleted_by = ? WHERE project_id = ? AND deleted_at IS NULL', at, userId, project.id);
    run("UPDATE projects_projects SET deleted_at = ?, deleted_by = ?, updated_at = datetime('now') WHERE id = ?", at, userId, project.id);
  });
  // In Cronum Work, what they are linked with shows them as gone (suite-core links.js).
  for (const id of taken) suite.links?.changed('task', id);
  suite.links?.changed('project', project.id);
  return audienceOfProject(project.id);
}

/** A project of the person's own in the trash, or a 404: for anyone else it isn't there. */
function trashedProject(projectId, userId) {
  const project = get('SELECT * FROM projects_projects WHERE id = ? AND owner_id = ? AND deleted_at IS NOT NULL', projectId, userId);
  if (!project) throw notFound('not_in_trash');
  return project;
}

/** The person's own projects in the trash, newest first, with what each took, and how long their plan keeps them. */
export function trashedProjects(user) {
  const rows = all(
    `SELECT p.id, p.name, p.icon, p.color, p.deleted_at,
            (SELECT COUNT(*) FROM projects_tasks t
              WHERE t.project_id = p.id AND t.deleted_at = p.deleted_at AND t.trash_root IS NULL) AS task_count,
            (SELECT COUNT(*) FROM projects_task_files f JOIN projects_tasks t ON t.id = f.task_id
              WHERE t.project_id = p.id AND t.deleted_at = p.deleted_at AND t.trash_root IS NULL AND f.deleted_at IS NULL) AS file_count
     FROM projects_projects p WHERE p.owner_id = ? AND p.deleted_at IS NOT NULL
     ORDER BY p.deleted_at DESC, p.id DESC`, user.id,
  );
  return { projects: rows, days: entitlements.limit(user, 'retention.days') ?? null };
}

/** Brings a project back, with its tasks and team. An active or paused one asks for its place in the plan again. → its row. */
export function restoreProject(projectId, userId) {
  const project = trashedProject(projectId, userId);
  if (!FINISHED.includes(project.status)) requireProjectRoom(project.owner_id);
  const back = suite.links ? all('SELECT id FROM projects_tasks WHERE project_id = ? AND deleted_at = ? AND trash_root IS NULL',
    project.id, project.deleted_at).map((r) => r.id) : [];
  tx(() => {
    run('UPDATE projects_tasks SET deleted_at = NULL, deleted_by = NULL WHERE project_id = ? AND deleted_at = ? AND trash_root IS NULL',
      project.id, project.deleted_at);
    // warned_at goes too, as when one is reopened: a notice given before it left no longer holds.
    run("UPDATE projects_projects SET deleted_at = NULL, deleted_by = NULL, warned_at = NULL, updated_at = datetime('now') WHERE id = ?", project.id);
  });
  for (const id of back) suite.links?.changed('task', id);
  suite.links?.changed('project', project.id);
  publish({ type: 'project', userIds: [userId, ...audienceOfProject(project.id)], by: userId });
  return get('SELECT * FROM projects_projects WHERE id = ?', project.id);
}

/** Destroys a project of the trash for good, with all it holds: its owner only. */
export function purgeProject(projectId, userId) {
  const project = trashedProject(projectId, userId);
  const files = fileCountOfProject(project.id);
  publish({ type: 'project', userIds: [userId, ...removeProject(project.id)], by: userId });
  return { purged: true, id: project.id, name: project.name, files };
}

/** Empties the person's projects from the trash, for good. → { purged, files }. */
export function emptyProjectsTrash(userId) {
  const rows = all('SELECT id FROM projects_projects WHERE owner_id = ? AND deleted_at IS NOT NULL', userId);
  let files = 0;
  for (const { id } of rows) files += purgeProject(id, userId).files;
  return { purged: rows.length, files };
}

/** Reorders the siblings of one parent following the list of ids. */
export function reorderTasks(projectId, parentId, orderedIds) {
  const siblings = new Map(all(
    'SELECT id, sort_order FROM projects_tasks WHERE project_id = ? AND parent_id IS ? AND deleted_at IS NULL',
    projectId, parentId ?? null,
  ).map((r) => [r.id, r.sort_order]));
  // Sets, not one write per id: a repeated or unknown id costs nothing, however many the
  // request brings, and the writes are at most the siblings there are.
  const wanted = [...new Set(orderedIds.map(Number))].filter((id) => siblings.has(id));
  return tx(() => {
    wanted.forEach((id, i) => {
      if (siblings.get(id) !== i) run('UPDATE projects_tasks SET sort_order = ? WHERE id = ?', i, id);
    });
    touchProject(projectId);
  });
}

/**
 * Moves a task to another place in the tree: it changes phase and position
 * among its siblings in a single gesture.
 *
 * `before_id` is the sibling **in front of which** it lands; with `null` it
 * goes to the end. It is said with whom, and not with a position number,
 * because the number depends on how the list was when the drag started: if
 * someone else added a task in the meantime, an index falls in the wrong place
 * and a reference to a specific sibling doesn't.
 */
export function moveTask(taskId, userId, { parent_id = null, before_id = null } = {}) {
  const task = get('SELECT * FROM projects_tasks WHERE id = ? AND deleted_at IS NULL', taskId);
  if (!task) throw notFound('task_not_found');
  const target = parent_id == null ? null : Number(parent_id);
  checkPlacement(validateParent(task.project_id, target, { exclude: taskId }), task);

  // In another phase, both phases may finish or reopen, and its place in its links changes.
  return withLinks(task.project_id, userId, () => [taskId], () => tx(() => {
    const siblings = all(
      `SELECT id FROM projects_tasks WHERE project_id = ? AND parent_id IS ? AND deleted_at IS NULL
       ORDER BY sort_order, id`,
      task.project_id, target,
    ).map((f) => f.id).filter((id) => id !== taskId);

    const before = before_id == null ? -1 : siblings.indexOf(Number(before_id));
    siblings.splice(before < 0 ? siblings.length : before, 0, taskId);

    run("UPDATE projects_tasks SET parent_id = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?",
      target, userId, taskId);
    siblings.forEach((id, i) => run('UPDATE projects_tasks SET sort_order = ? WHERE id = ?', i, id));
    touchProject(task.project_id, userId);
    return get('SELECT * FROM projects_tasks WHERE id = ?', taskId);
  }));
}

/** How far a shift may take a task, either way: ten years. */
const MAX_SHIFT_DAYS = 3650;

/**
 * Shifts a task and everything hanging from it by the days it is told.
 *
 * It is what is needed when dragging a phase. Its dates aren't its own —they
 * come from what is inside—, so moving it can't be writing other dates on it:
 * the whole block has to move and the phase has to come out of its parts
 * again. The parts keep the distance between them, which is exactly what is
 * expected when grabbing a set and taking it somewhere else.
 *
 * Parts that only have a duration and no date stay still: there is nothing to
 * shift, and the scheduler already places them where they belong.
 */
export function shiftTask(taskId, userId, days) {
  const task = get('SELECT * FROM projects_tasks WHERE id = ? AND deleted_at IS NULL', taskId);
  if (!task) throw notFound('task_not_found');
  const step = Number(days);
  if (!Number.isInteger(step) || step === 0) {
    throw badRequest('shift_days_required', { field: 'days' });
  }

  const rows = all(
    'SELECT id, parent_id, start_date, end_date FROM projects_tasks WHERE project_id = ? AND deleted_at IS NULL',
    task.project_id,
  );
  const family = new Set([task.id]);
  // Breadth before depth, without recursion: the tree has three levels, but a
  // flat pass can't get stuck even if some day it doesn't.
  for (let grew = true; grew;) {
    grew = false;
    for (const f of rows) {
      if (f.parent_id != null && family.has(f.parent_id) && !family.has(f.id)) {
        family.add(f.id);
        grew = true;
      }
    }
  }

  const moved = rows.filter((f) => family.has(f.id) && (f.start_date || f.end_date));
  if (!moved.length) throw badRequest('nothing_to_shift', { title: task.title });
  // Ten years either way at most, and never past the years the app draws (dates.js).
  const dates = moved.flatMap((f) => [f.start_date, f.end_date]).filter(isCalendarDate).sort();
  const min = Math.max(-MAX_SHIFT_DAYS, dates.length ? daysBetween(dates[0], `${MIN_YEAR}-01-01`) : 0);
  const max = Math.min(MAX_SHIFT_DAYS, dates.length ? daysBetween(dates.at(-1), `${MAX_YEAR}-12-31`) : 0);
  if (step < min || step > max) throw badRequest('field_out_of_range', { field: 'days', min, max });

  // In Cronum Work, the links of what moved show its new end date.
  return withLinks(task.project_id, userId, () => [...family], () => tx(() => {
    // A done task moved with its phase keeps who changed it last: shifting is not doing it
    // («Done today» reads completed_by anyway).
    for (const f of moved) {
      run(`UPDATE projects_tasks SET start_date = ?, end_date = ?,
           updated_by = CASE WHEN status = 'done' THEN updated_by ELSE ? END,
           updated_at = datetime('now') WHERE id = ?`,
      f.start_date ? addDays(f.start_date, step) : null,
      f.end_date ? addDays(f.end_date, step) : null,
      userId, f.id);
    }
    touchProject(task.project_id, userId);
    return moved.length;
  }));
}

/* ------------------------------ dependencies ------------------------------ */

/** A project's dependencies, those of what is in the trash left out (they wait hidden with it). */
export const listDependencies = (projectId) =>
  all('SELECT * FROM dependencies WHERE project_id = ? AND deleted_at IS NULL ORDER BY id', projectId);

const hasBreakdown = (taskId) =>
  Boolean(get('SELECT 1 AS x FROM projects_tasks WHERE parent_id = ? AND deleted_at IS NULL LIMIT 1', taskId));

/**
 * Creates a dependency, flatly refusing whatever would leave the project in a
 * state that can't be computed.
 *
 * They are only allowed between tasks **without a breakdown**. Linking a phase
 * is ambiguous: its dates aren't a decision of its own, but the wrapping of
 * what is inside, so "this phase goes after that one" doesn't say which work
 * to move. The work is linked, and the phases reposition themselves.
 */
const MAX_LAG_DAYS = 365;

export function createDependency(projectId, data) {
  const pre = Number(data.predecessor_id);
  const suc = Number(data.successor_id);
  if (pre === suc) throw badRequest('dependency_self');

  const tasks = new Map(
    all('SELECT id, title, project_id FROM projects_tasks WHERE project_id = ? AND deleted_at IS NULL', projectId)
      .map((t) => [t.id, t]),
  );
  for (const [id, field] of [[pre, 'predecessor_id'], [suc, 'successor_id']]) {
    if (!tasks.has(id)) throw badRequest('dependency_task_not_found', { field });
    if (hasBreakdown(id)) {
      throw badRequest('dependency_on_phase', { title: tasks.get(id).title });
    }
  }

  // The same bounds as the REST route: a lag of 2e8 days makes the schedule throw on every read.
  const lag = Number.isInteger(Number(data.lag_days)) ? Number(data.lag_days) : 0;
  if (lag < -MAX_LAG_DAYS || lag > MAX_LAG_DAYS) {
    throw badRequest('field_out_of_range', { field: 'lag_days', min: -MAX_LAG_DAYS, max: MAX_LAG_DAYS });
  }

  const existing = get(
    'SELECT * FROM dependencies WHERE predecessor_id = ? AND successor_id = ?', pre, suc,
  );
  if (existing) throw conflict('dependency_exists');

  const current = listDependencies(projectId);
  const path = cycleIfAdded(pre, suc, current);
  if (path) {
    // The titles along the loop, back to where it would close: the browser
    // joins them with arrows.
    const titles = [...path, suc].map((id) => String(tasks.get(id)?.title || id));
    throw badRequest('dependency_cycle', { path: titles });
  }

  const { lastInsertRowid } = run(
    `INSERT INTO dependencies (project_id, predecessor_id, successor_id, type, lag_days)
     VALUES (?, ?, ?, ?, ?)`,
    projectId, pre, suc,
    DEPENDENCY_TYPES.includes(data.type) ? data.type : 'FS',
    lag,
  );
  touchProject(projectId);
  return get('SELECT * FROM dependencies WHERE id = ?', lastInsertRowid);
}

export function deleteDependency(id, projectId) {
  const row = get('SELECT * FROM dependencies WHERE id = ? AND project_id = ? AND deleted_at IS NULL', id, projectId);
  if (!row) throw notFound('dependency_not_found');
  run('DELETE FROM dependencies WHERE id = ?', id);
  touchProject(projectId);
  return row;
}

/**
 * Which dates would be needed so that no dependency is left broken.
 * With `apply` false it is only computed: it is the preview.
 */
export function reschedule(projectId, userId, { apply = false } = {}) {
  const tasks = getProjectTasks(projectId);
  const deps = listDependencies(projectId);
  const changes = proposeReschedule(tasks.filter((t) => !t.has_children), deps);
  if (!apply || !changes.length) return changes;
  // A chain of long lags can run past the years the app draws: nothing moves then.
  const outside = changes.find((c) => [c.to.start_date, c.to.end_date].some((d) => d != null && !isCalendarDate(d)));
  if (outside) throw badRequest('date_invalid', { field: 'start_date' });

  // Each task keeps the pair of the three parameters it had (storedSpan): its new dates if it
  // had dates, only its new start or end if that went with a duration, and nothing at all if it
  // only had a duration, since the scheduler places it after its predecessor, which is what
  // moved. Writing both dates on every one left those planned by their duration with all three
  // set, which the model forbids, and they stopped following their predecessor.
  const byId = new Map(tasks.map((t) => [t.id, t]));
  // In Cronum Work, the links of what moved show its new end date.
  withLinks(projectId, userId, () => changes.map((c) => c.id), () => tx(() => {
    for (const c of changes) {
      const task = byId.get(c.id);
      if (task.anchor === 'duration') continue;
      const span = storedSpan({ ...c.to, duration_days: task.duration_days }, task.anchor);
      run(`UPDATE projects_tasks SET start_date = ?, end_date = ?, duration_days = ?, updated_by = ?,
                            updated_at = datetime('now')
           WHERE id = ? AND project_id = ?`,
      span.start_date, span.end_date, span.duration_days, userId, c.id, projectId);
    }
    touchProject(projectId);
  }));
  return changes;
}

/* ---------------------------------- "Next" -------------------------------- */

/**
 * The groups of the "next" view, in the order they are shown. Only keys: the
 * browser names them (`next.groups.<key>`) and the MCP keeps its own English
 * labels.
 */
export const NEXT_GROUPS = ['overdue', 'blocked', 'today', 'this_week', 'later', 'undated'];

/**
 * What is to be done now, across every visible project.
 *
 * Only tasks **without a breakdown** show up: a phase is finished by finishing
 * its parts, so listing it as well would be counting the same thing twice.
 */
export function nextTasks(userId, { days = 7, assigneeId = null, projectId = null } = {}) {
  const today = todayStr();
  const weekLimit = todayStr(days);
  const ids = projectId ? [projectId] : visibleProjectIds(userId);
  // Read once for all of them, in the order of the ids.
  const byId = new Map(inChunks(ids, (marks, chunk) => all(
    `SELECT * FROM projects_projects WHERE id IN (${marks}) AND status != 'archived'`, ...chunk,
  )).map((p) => [p.id, p]));
  const projects = ids.map((id) => byId.get(id)).filter(Boolean);
  const read = projectTasksMany(projects);
  // One whose schedule can't be read is left out, not the whole view of everyone in it.
  const derived = new Map([...read].filter(([id, tasks]) => {
    if (!(tasks instanceof Error)) return true;
    console.error(`[projects] project ${id} left out of Next: ${tasks.message}`);
    return false;
  }));
  const readable = projects.filter((p) => derived.has(p.id));
  const users = usersOf(readable.flatMap((p) => derived.get(p.id)));

  const out = Object.fromEntries(NEXT_GROUPS.map((key) => [key, []]));

  for (const project of readable) {
    const summary = {
      id: project.id, name: project.name, color: project.color, icon: project.icon,
    };
    for (const task of derived.get(project.id)) {
      if (task.has_children || task.status === 'done') continue;
      if (assigneeId != null && task.assignee_id !== assigneeId) continue;

      const item = { ...serializeTask(task, users), project: summary };
      let group;
      if (task.state === 'overdue') group = 'overdue';
      else if (task.blocked) group = 'blocked';
      else if (!task.end_date && !task.start_date) group = 'undated';
      else if ((task.end_date && task.end_date <= today)
        || (task.start_date && task.start_date <= today)) group = 'today';
      else if (task.end_date && task.end_date <= weekLimit) group = 'this_week';
      else group = 'later';
      out[group].push(item);
    }
  }

  const byPriority = (a, b) =>
    PRIORITY_WEIGHT[b.priority] - PRIORITY_WEIGHT[a.priority]
    || String(a.end_date || '9999').localeCompare(String(b.end_date || '9999'))
    || a.project.id - b.project.id
    || a.sort_order - b.sort_order;

  for (const list of Object.values(out)) list.sort(byPriority);
  return NEXT_GROUPS.map((key) => ({ key, tasks: out[key] })).filter((g) => g.tasks.length);
}

/* ------------------------------ someone leaves ----------------------------- */

/**
 * A project's team as pickHeir (suite-core ownership.js) weighs it: a viewer only sees, the rest
 * edit. pickHeir knows two levels, an editor before a viewer, then the longest in it; Projects has
 * three, so a manager goes before a member by their `since`, which sorts as text: the rank first,
 * then when they joined (the heir's order of Projects since it shares, kept).
 */
const heirCandidates = (projectId) => all(
  'SELECT user_id, role, created_at FROM project_members WHERE project_id = ?', projectId,
).map((m) => ({
  userId: m.user_id,
  permission: m.role === 'viewer' ? 'view' : 'edit',
  since: `${m.role === 'manager' || m.role === 'owner' ? 0 : 1} ${m.created_at ?? ''}`,
}));

/**
 * Someone leaves: they erase their data, or their account is deleted (the
 * suite's portability.erase and accounts.remove). Each project of theirs that
 * has other members passes, with everything in it, to the one with most say
 * (a manager, then a member, then a viewer) who joined first, an account in
 * use before a disabled one: the team keeps it, and the heir is its owner now,
 * from now (`owner_since`: the sweeps count the heir's plan's days from then).
 * Only someone in the team: a project doesn't land on whoever was only offered
 * a place in it. Their own membership goes; a project with nobody else goes
 * with its owner, and so does one in the trash. Its public page goes off: the
 * heir never published it, and their name would be on it. The places offered
 * by address still wait, with who offered them; the heir sees those addresses
 * masked (team.js). The suite's common hand-over (ownership.handOver) does it,
 * as in every module. → the ids of the projects handed over.
 */
export function handOverSharedProjects(userId) {
  return ownership.handOver(userId, {
    table: 'projects_projects',
    where: 'deleted_at IS NULL',
    candidates: (project) => heirCandidates(project.id),
    // A notice of its deletion went to who left, by their plan: the heir's plan gives its own (sweep).
    set: () => ({ updated_at: sqlNow(), warned_at: null }),
    moved: (project, heir) => {
      run("UPDATE project_members SET role = 'owner' WHERE project_id = ? AND user_id = ?", project.id, heir.userId);
      run('DELETE FROM project_members WHERE project_id = ? AND user_id = ?', project.id, userId);
    },
  }).map((passed) => passed.id);
}

/** The names of what handOverSharedProjects would pass on: the plan of a "replace" says it first. */
export function passingOn(userId) {
  return all(`SELECT p.name FROM projects_projects p WHERE p.owner_id = ? AND p.deleted_at IS NULL
    AND EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.user_id <> ?) ORDER BY p.id`, userId, userId).map((p) => p.name);
}

/* --------------------------------- sweeps --------------------------------- */

/**
 * A project (`p`) its owner has had for longer than the plan's days, as Notes' notebooks
 * (owner_since, set when it passed to them: handOverSharedProjects): one `?`, the cutoff. The
 * sweeps count from the later of when something was thrown away or finished and when the project
 * became theirs.
 */
const HELD = '(p.owner_since IS NULL OR datetime(p.owner_since) < datetime(?))';

/**
 * What has been in the trash longer than its owner's plan keeps it (retention.days, counted
 * from when their Pro ended, as Tasks' and Notes' trash), a whole project or what was thrown
 * away inside one: it goes for good, its files from the disk too. Whoever threw it away doesn't
 * matter: the project and its trash are the owner's. Without a limit, it stays until the owner
 * empties the trash. A project that passed to its owner from someone who left counts from then
 * too (HELD): what an owner whose plan kept more had thrown away isn't lost at once.
 * → { trashed_projects, trash, files }.
 */
function sweepTrash() {
  const removed = { trashed_projects: 0, trash: 0, files: 0 };
  const owners = all(`SELECT * FROM users WHERE id IN (SELECT p.owner_id FROM projects_projects p
    WHERE p.deleted_at IS NOT NULL
       OR EXISTS (SELECT 1 FROM projects_tasks t WHERE t.project_id = p.id AND t.deleted_at IS NOT NULL)
       OR EXISTS (SELECT 1 FROM projects_task_files f JOIN projects_tasks t ON t.id = f.task_id
                  WHERE t.project_id = p.id AND f.deleted_at IS NOT NULL))`);
  for (const owner of owners) {
    const before = entitlements.cutoff(owner, 'retention.days');
    if (!before) continue;
    const expired = all(`SELECT id FROM projects_projects p WHERE p.owner_id = ? AND p.deleted_at IS NOT NULL
      AND p.deleted_at < datetime(?) AND ${HELD}`, owner.id, before, before);
    for (const { id } of expired) {
      removed.files += fileCountOfProject(id);
      publish({ type: 'project', userIds: removeProject(id), by: null });
      removed.trashed_projects += 1;
    }
    const entries = groupBy(all(`SELECT t.id, t.project_id FROM projects_tasks t JOIN projects_projects p ON p.id = t.project_id
      WHERE p.owner_id = ? AND t.deleted_at IS NOT NULL AND t.trash_root = t.id AND t.deleted_at < datetime(?) AND ${HELD}`,
    owner.id, before, before), 'project_id');
    for (const [projectId, rows] of entries) {
      removed.files += destroyTasks(projectId, rows.map((r) => r.id));
      removed.trash += rows.length;
    }
    const loose = all(`SELECT f.*, t.project_id FROM projects_task_files f JOIN projects_tasks t ON t.id = f.task_id
      JOIN projects_projects p ON p.id = t.project_id
      WHERE p.owner_id = ? AND f.deleted_at IS NOT NULL AND f.deleted_at < datetime(?) AND ${HELD}`, owner.id, before, before);
    removed.files += purgeFiles(loose);
    removed.trash += loose.length;
  }
  return removed;
}

/** How long before a finished project goes its owner hears it: Projects is the only app that warns. */
export const NOTICE_DAYS = 7;
const DAY_MS = 24 * 3600 * 1000;

/**
 * What a plan keeps for a while only (retention.days): finished and archived projects, by their owner's plan and
 * counting from when their Pro ended (entitlements.cutoff). A week before, the
 * owner is told (a notice on their devices, and the project says it), and a
 * project goes only once that week has passed, however late the notice came.
 * Archiving is the same as finishing here. The done tasks of a project still
 * open never go: the Gantt needs them. Bringing the project back, or Pro,
 * stops it. One that passed to its owner from someone who left counts from
 * then (HELD), so its notice comes a week before that, at the soonest.
 * Run by the suite (createApp sweep).
 */
export function sweep({ now = Date.now() } = {}) {
  const removed = { warned: 0, projects: 0, ...sweepTrash() };
  const owners = all(`SELECT * FROM users WHERE id IN (
    SELECT owner_id FROM projects_projects WHERE status IN ('done', 'archived'))`);
  for (const owner of owners) {
    const before = entitlements.cutoff(owner, 'retention.days');
    if (!before) {
      // Pro again, or no limit: a notice given before no longer holds.
      run("UPDATE projects_projects SET warned_at = NULL WHERE owner_id = ? AND warned_at IS NOT NULL", owner.id);
      continue;
    }
    const soon = new Date(Date.parse(before) + NOTICE_DAYS * DAY_MS).toISOString();
    const noticeBefore = new Date(now - NOTICE_DAYS * DAY_MS).toISOString();
    const due = all(`SELECT * FROM projects_projects p WHERE p.owner_id = ? AND p.status IN ('done', 'archived') AND p.deleted_at IS NULL
      AND p.warned_at IS NOT NULL AND p.warned_at <= ? AND p.finished_at < ? AND ${HELD}`, owner.id, noticeBefore, before, before);
    for (const project of due) {
      const audience = removeProject(project.id);
      publish({ type: 'project', userIds: audience, by: null });
      removed.projects += 1;
    }
    const warn = all(`SELECT * FROM projects_projects p WHERE p.owner_id = ? AND p.status IN ('done', 'archived') AND p.deleted_at IS NULL
      AND p.warned_at IS NULL AND p.finished_at < ? AND ${HELD}`, owner.id, soon, soon);
    for (const project of warn) {
      const at = new Date(now).toISOString();
      run('UPDATE projects_projects SET warned_at = ? WHERE id = ?', at, project.id);
      noteDeletion({ project: { ...project, warned_at: at }, on: new Date(now + NOTICE_DAYS * DAY_MS) });
      publish({ type: 'project', projectId: project.id, by: null });
      removed.warned += 1;
    }
  }
  return removed;
}
