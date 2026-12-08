/**
 * A project's team as whoever manages it shares it, the way Next shares its projects
 * (next/server/project-sharing.js) and the suite's common share dialog reads it
 * (suite-core web/share.js): who is in it, what was offered and to whom, changing a role and
 * taking an offer back. The routes are api.js'; the MCP's share_project goes through here too.
 *
 *   GET    /api/projects/:id/members          who is in it      → { role, manage, owner, shares }
 *   POST   /api/projects/:id/members          { email | user_id, role } (api.js, as it always was)
 *   PATCH  /api/projects/:id/members/:userId  { role }          → their row, as GET shows it
 *   DELETE /api/projects/:id/members/:userId  take out, decline, leave (api.js); -<id>: an address
 *
 * By email, the offer always waits under the address it went to (projects_address_offers),
 * whether an account has that address or not (a pending invitation looks the
 * same either way, in every answer and in the live channel's notices): whoever manages the team
 * sees the same pending row, by the address, with a negative id —the offer's, never an
 * account's, which would tell there is one—, and PATCH and DELETE on …/-<id> change it or take
 * it back; with an account waiting behind it, that account's offer changes or goes too, and by
 * its own id that account's place answers as one that isn't there. The row goes only when the
 * account accepts or declines it (store.js): never because of anything else it does or is done to
 * it by name —leaving, being taken out, a new role—, which would tell whose address it is. A place
 * picked by name (by id, by_id 1) is the account's own: it shows by name beside any address typed
 * for them, an address typed after it leaves it as it was, and answering it leaves the address's.
 *
 * The brake (suite-core share-brake.js): an hour's worth of offers per person, by email
 * always, whatever the address, so the refusal can't tell addresses apart; by id and with a new
 * role, every one to someone who hasn't answered yet, as each tells them; and
 * one notice a day per sender and recipient, however often an offer is taken back and made again.
 */
import { all, get, run } from './db.js';
import { HttpError, badRequest, forbidden, notFound, str, oneOf } from './http-utils.js';
import {
  projectAccess, knowsPerson, offerMember, offerAddress, removeMember, pendingOffersSeenBy,
  visibleProjects, offersFor, PLACE_OFFERS,
} from './store.js';
import { createShareBrake } from './suite/share-brake.js';
import { bareAddress } from './suite/mail.js';
import { noteOffer, claimOfferNotice } from './notices.js';
import { publish, recipients } from './events.js';
import { suite } from './platform.js';
import { translator, userLanguage } from './i18n.js';

export const ROLES = ['manager', 'member', 'viewer'];

/* -------------------------------- the brake -------------------------------- */

/**
 * One brake for the whole process: the routes and the assistant's tool count together. The
 * offers count in the suite's one brake (suite.shareBrake, SUITE_OFFERS_PER_HOUR), the same
 * every module of Cronum Work counts in, so a person's offers are limited across all of it, not
 * once per module; in memory, as the suite's is (a restart forgets an hour's
 * count, which gives nobody anything worth the wait), and one of Projects' own with a suite
 * older than that. The notices in notice_log, where Projects already kept them, so a restart
 * doesn't ring anyone twice in a day (notices.js, claimOfferNotice).
 */
const ownOffers = createShareBrake();
let brake = { offer: (actorId) => (suite.shareBrake ?? ownOffers).offer(actorId), notice: claimOfferNotice };

/**
 * A brake of the caller's own in place of the process's: share-brake.js options (a test's clock,
 * a limit) for one wholly in memory, or an object with its two methods. → the one it replaces.
 */
export function useShareBrake(options = {}) {
  const was = brake;
  brake = options.offer && options.notice ? options : createShareBrake(options);
  return was;
}

/** A new offer counts; over the hour's limit, 429 share_limit and when to try again. */
function count(actorId) {
  const allowed = brake.offer(actorId);
  if (!allowed.allowed) throw new HttpError(429, 'share_limit', { retry_after: allowed.retryAfter });
}

/* --------------------------------- the rows -------------------------------- */

/** Someone as the dialog shows them: their name and their avatar's colour, never their email. */
const personOf = (u) => (u ? { id: u.id, name: u.display_name, color: u.avatar_color } : null);

/**
 * An offer by address, as its row shows to `viewerId`: by the address, with the offer's id made
 * negative (store.js PLACE_OFFERS). The address shows whole to whoever made the offer and masked to
 * anyone else, as to whoever inherited the project with offers its owner had made: they see that
 * one waits, and may take it back, without being told an address they were never given. Once the
 * account that made it goes, invited_by is empty: masked.
 */
const addressRow = (o, viewerId) => PLACE_OFFERS.row(o, viewerId);
const addressOffersOf = (projectId) => PLACE_OFFERS.list('project', projectId);
const addressOffer = (projectId, offerId) => PLACE_OFFERS.find('project', projectId, offerId);

/**
 * The account waiting behind an offer by address, if there is one: its offer not answered yet, typed
 * to that address (by_id 0). One picked by name is its own, beside the address's row. `confirmed`:
 * only an account that confirmed the address, for what gives it more. An offer typed to an address it
 * confirmed once is still found under the one it only typed in since, and taking the address's offer
 * back takes that one back too (the safe way); a new role reaches only who confirmed the address.
 */
const waitingBehind = (projectId, email, { confirmed = false } = {}) => get(`SELECT o.user_id FROM projects_offers o JOIN users u ON u.id = o.user_id
  WHERE o.project_id = ? AND o.by_id = 0 AND u.email = ? COLLATE NOCASE${confirmed ? ' AND u.email_verified_at IS NOT NULL' : ''}`,
projectId, email)?.user_id ?? null;

/**
 * Who has a project, for `userId`: the people in its team (never its owner, who has a place of
 * their own) and, for whoever manages it, what was offered and not answered yet. An account's
 * offer shows only to whoever knows that person, and an account still waiting behind an address
 * shows as its address does (store.js pendingOffersSeenBy); picked by name, by its name, beside
 * any address typed for it. Accepted first, then by when.
 */
function sharesOf(project, userId, manage) {
  const accepted = all(
    `SELECT m.user_id, m.role, m.created_at, u.display_name, u.avatar_color
     FROM project_members m JOIN users u ON u.id = m.user_id
     WHERE m.project_id = ? AND m.user_id <> ? ORDER BY m.created_at, m.user_id`,
    project.id, project.owner_id,
  ).map((m) => ({
    user: personOf({ id: m.user_id, display_name: m.display_name, avatar_color: m.avatar_color }),
    permission: m.role, accepted: true, created_at: m.created_at,
  }));
  if (!manage) return accepted;
  const addresses = addressOffersOf(project.id);
  const offers = pendingOffersSeenBy(project.id, userId).flatMap((o) => {
    const u = get('SELECT id, display_name, avatar_color FROM users WHERE id = ?', o.user_id);
    if (!u) return [];
    return [{ user: personOf(u), permission: o.role, accepted: false, created_at: o.offered_at }];
  });
  const pending = [...offers, ...addresses.map((o) => addressRow(o, userId))]
    .sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')));
  return [...accepted, ...pending];
}

/**
 * The common dialog's `load`: anyone in the project may ask (a 404 for anyone else, as for the
 * project itself). → { role, manage, owner, shares }, `shares` as sharesOf says.
 */
export function teamOf(projectId, userId) {
  const { project, role } = projectAccess(projectId, userId);
  const manage = role === 'owner' || role === 'manager';
  const owner = personOf(get('SELECT id, display_name, avatar_color FROM users WHERE id = ?', project.owner_id));
  return { role, manage, owner, shares: sharesOf(project, userId, manage) };
}

/**
 * Settings › Sharing (the suite's web/shared.js) for `userId`, in one answer, archived projects
 * too, which keep their people:
 *
 * - `mine`: each project they own or manage with anyone else in it or offered a place, those
 *   people as the share dialog shows them (sharesOf: an offer by address by the address, under a
 *   negative id), themselves left out; `owned` says whether naming a manager there is theirs.
 * - `with_me`: each project of someone else's they have a place in, with their role and its
 *   owner's name, and each place offered to them that they haven't answered (offersFor).
 */
export function sharingOf(userId) {
  const places = new Map(all('SELECT project_id, role FROM project_members WHERE user_id = ?', userId)
    .map((m) => [m.project_id, m.role]));
  const nameOf = (id) => get('SELECT display_name FROM users WHERE id = ?', id)?.display_name ?? null;
  const thing = (p) => ({ id: p.id, name: p.name, icon: p.icon, color: p.color });
  const mine = [];
  const withMe = [];
  for (const project of visibleProjects(userId, { includeArchived: true })) {
    const owned = project.owner_id === userId;
    const role = owned ? 'owner' : places.get(project.id);
    if (!role) continue;
    if (owned || role === 'manager') {
      const people = sharesOf(project, userId, true).filter((s) => s.user.id !== userId);
      if (people.length) mine.push({ ...thing(project), owned, people });
    }
    if (!owned) {
      withMe.push({ ...thing(project), role, accepted: true, owner: { id: project.owner_id, name: nameOf(project.owner_id) } });
    }
  }
  for (const offer of offersFor(userId)) {
    withMe.push({
      ...thing(offer), role: offer.role, accepted: false,
      owner: offer.from ? { id: offer.from.id, name: offer.from.display_name } : null,
    });
  }
  return { mine, with_me: withMe };
}

/** One row of the team as `viewerId` sees it (GET above), by its id, or null. */
const rowOf = (project, viewerId, id) => sharesOf(project, viewerId, true).find((s) => s.user.id === id) || null;

/**
 * Whether `actor`, who manages the team, sees `targetId`'s place: someone in it, or an offer to
 * someone they know (pendingOffersSeenBy). An offer waiting behind an address's row is that row,
 * never this number: answered as one that doesn't exist.
 */
function seesPlace(project, actorId, targetId) {
  return Boolean(get('SELECT 1 AS x FROM project_members WHERE project_id = ? AND user_id = ?', project.id, targetId))
    || pendingOffersSeenBy(project.id, actorId).some((o) => o.user_id === targetId);
}

/* --------------------------------- the rules -------------------------------- */

/**
 * Naming or removing a manager is the owner's alone: a manager invites
 * and takes out the rest of the team, not another manager, nor makes one. `targetId`: someone
 * whose place is changing, refused when they are a manager or were offered to be one.
 */
export function ownerNamesManagers(project, actor, targetId = null) {
  if (project.owner_id === actor.id) return;
  const managing = targetId != null && Boolean(
    get("SELECT 1 AS x FROM project_members WHERE project_id = ? AND user_id = ? AND role = 'manager'", project.id, targetId)
    || get("SELECT 1 AS x FROM projects_offers WHERE project_id = ? AND user_id = ? AND role = 'manager'", project.id, targetId),
  );
  if (targetId == null || managing) throw forbidden('owner_only_managers');
}

/** An offer by address to be a manager: only the owner changes it or takes it back. */
function ownerTouchesManagerOffer(project, actor, offer) {
  if (offer?.role === 'manager') ownerNamesManagers(project, actor);
}

/**
 * Whether `targetId`'s place shows to `actorId` as a manager's: in the team as one, or offered to
 * be one where they see the offer (pendingOffersSeenBy). A place typed to their address shows as
 * the address's row, never as them.
 */
const managerSeenBy = (project, actorId, targetId) => Boolean(
  get("SELECT 1 AS x FROM project_members WHERE project_id = ? AND user_id = ? AND role = 'manager'", project.id, targetId))
  || pendingOffersSeenBy(project.id, actorId).some((o) => o.user_id === targetId && o.role === 'manager');

/* --------------------------------- notices --------------------------------- */

/**
 * Tells the live channel (events.js): the team's tabs that its team may have
 * changed, and `offeredTo`, when there is someone with an offer in it, that
 * theirs did. Both notices go every time, the second to nobody when there is
 * no offer: the channel numbers every notice, and a manager's tab that got a
 * notice only after an email with an account, or saw a number skipped, would
 * learn what the answer doesn't say.
 */
export function tellOffer(project, actor, offeredTo) {
  publish({ type: 'member', projectId: project.id, by: actor.id });
  publish({ type: 'offer', userIds: offeredTo ? [offeredTo.id] : [], by: actor.id });
}

/**
 * The email to an address without an account (suite-core 0.215.0), for a new offer: the suite
 * decides whether it goes, once per address and person, within the day's limits, never to an
 * address that blocked them.
 */
function mailStranger(project, actor, email, role) {
  if (!suite.shareMail?.stranger) return;
  const t = translator(userLanguage(actor));
  suite.shareMail.stranger({
    email, inviter: actor, kind: 'project', name: project.name, icon: project.icon || null, role: t(`project.role.${role}`),
  }).catch((err) => console.error(`[notices] offer to an address: ${err.message}`));
}

/**
 * The offer, or the new role; `picked` when the person was picked by id, not typed by address
 * (store.js offerMember). A new offer rings the person's devices and sends the suite's email
 * (notices.js, noteOffer), once a day per pair.
 */
function offer(project, actor, target, role, { picked = false } = {}) {
  const result = offerMember(project.id, actor.id, target.id, role, { picked });
  if (result.invited) {
    noteOffer({ projectId: project.id, actorId: actor.id, targetId: target.id, role, gate: (a, b) => brake.notice(a, b) })
      .catch((err) => console.error(`[notices] offer: ${err.message}`));
  }
  return result;
}

/* ---------------------------------- flows ---------------------------------- */

/** Offering a place is the project owner's plan's (sharing), as every plan's other barriers here. */
function requireSharing(project) {
  suite.entitlements.require(get('SELECT * FROM users WHERE id = ?', project.owner_id), 'sharing');
}

/**
 * Offers a place by email (POST …/members, the MCP's share_project), for whoever manages the
 * team. The same for any address, with an account or without: the offer waits under the address,
 * and an account that confirmed it has its own offer too, to answer; the same notices go, and the
 * caller answers the same. Someone already in the team (its owner, or who accepted), offered a place picked by
 * name, or offered to be a manager when whoever types it isn't the owner, gets nothing new: their
 * address waits as any other would, and their place stays as it was; changing it, refusing, or
 * showing nothing waiting told whose the address is. What a manager may not type (a manager's
 * place, an address waiting as one) is refused for any address alike.
 */
export function offerByEmail(project, actor, rawEmail, role) {
  requireSharing(project);
  if (role === 'manager') ownerNamesManagers(project, actor);
  // A bare address only, the suite's rule (suite-core 0.260.0, mail.js bareAddress): `"x" <someone@…>`
  // matched no account and was mailed to someone@… under that name, past their blocking invitations.
  // Refused before the brake counts it, as anything else that isn't an offer.
  const email = bareAddress(str(rawEmail, { field: 'email', min: 3, max: 200 }));
  if (!email) throw badRequest('field_invalid', { field: 'email' });
  // One's own address is no invitation: said, as in every module, not answered «Invitation sent».
  // Before the brake: it offers nothing.
  const own = get('SELECT email FROM users WHERE id = ?', actor.id)?.email;
  if (own && own.toLowerCase() === email.toLowerCase()) throw badRequest('share_with_self');
  // Counted before anyone is looked for: the limit comes as soon for any address.
  count(actor.id);
  const waiting = PLACE_OFFERS.under('project', project.id, email);
  ownerTouchesManagerOffer(project, actor, waiting);
  // Only an account that confirmed the address is offered the place by it, the oldest if more than
  // one (the suite's rule, sharing.js): anyone can type an address into their profile. One that only
  // typed it is told nothing: the place waits under the address, as for one without an account, and
  // the account finds it once it confirms the address (store.js claimAddressOffers).
  const target = get(`SELECT * FROM users WHERE email = ? COLLATE NOCASE AND email_verified_at IS NOT NULL
    ORDER BY id LIMIT 1`, email);
  const place = target && get('SELECT role, by_id FROM projects_offers WHERE project_id = ? AND user_id = ?', project.id, target.id);
  // A place offered to be a manager is the owner's alone to change (ownerNamesManagers), and refusing
  // a manager who typed the address of its account, where one with no account goes, told whose the
  // address is: the place stays as it was, and the address waits on its own, as anyone else's.
  const theirs = target && (target.id === project.owner_id
    || get('SELECT 1 AS x FROM project_members WHERE project_id = ? AND user_id = ?', project.id, target.id)
    || place?.by_id || (place?.role === 'manager' && actor.id !== project.owner_id));
  if (theirs) {
    offerAddress(project.id, actor.id, email, role);
    tellOffer(project, actor, null);
    return;
  }
  const { invited } = offerAddress(project.id, actor.id, email, role);
  const sender = get('SELECT * FROM users WHERE id = ?', actor.id) || actor;
  if (target) offer(project, sender, target, role);
  else if (invited) mailStranger(project, sender, email, role);
  tellOffer(project, actor, target);
}

/**
 * Offers a place to someone one already shares a project with, by id (POST …/members). An id
 * one doesn't know answers as one that doesn't exist. Every offer to someone not in the team
 * counts in the brake, a new one or one made again: each tells them (tellOffer), and one counted
 * offer, made again and again, made their tabs reload without limit. For
 * someone already in the team, or offered a place by name, only the role changes; one whose place
 * was typed to their address is offered it by name now, told as a new offer, and the address's
 * row stays as it was: a manager's place typed to it too, when whoever picks them isn't the owner.
 * → { accepted }.
 */
export function offerById(project, actor, userId, role) {
  requireSharing(project);
  let target = get('SELECT * FROM users WHERE id = ?', Number(userId));
  if (target && actor.role !== 'admin' && !knowsPerson(actor.id, target.id)) target = null;
  if (!target) throw notFound('user_not_found');
  if (target.id === project.owner_id) throw badRequest('owner_already_member');
  // A manager's place is the owner's to change: refused when it shows as one. One typed to their
  // address shows as the address's row, never as them, and refusing it told whose the address is:
  // they are offered the new place as anyone picked is, and the owner's offer waits under the address.
  if (project.owner_id !== actor.id && managerSeenBy(project, actor.id, target.id)) throw forbidden('owner_only_managers');
  const member = get('SELECT 1 AS x FROM project_members WHERE project_id = ? AND user_id = ?', project.id, target.id);
  if (!member) count(actor.id);
  const { accepted } = offer(project, actor, target, role, { picked: true });
  tellOffer(project, actor, accepted ? null : target);
  return { accepted };
}

/**
 * A new role (PATCH …/members/:userId) for someone in the team or offered a place, or for an
 * offer by address (a negative id) and the account waiting behind it. The rules of POST: whoever
 * manages it, and managers are the owner's to name or change. For an offer not answered yet it
 * counts in the brake as one made again, before anything changes: it tells them (tellOffer). By
 * address it counts whether an account waits behind it or none, so the limit comes as soon either
 * way. → the row, as GET shows it.
 */
export function setRole(projectId, actor, targetId, rawRole) {
  const { project } = projectAccess(projectId, actor.id, { requireManage: true });
  if (rawRole == null) throw badRequest('field_required', { field: 'role' });
  const role = oneOf(rawRole, ROLES, 'role');
  if (role === 'manager') ownerNamesManagers(project, actor);
  if (targetId < 0) {
    const waiting = addressOffer(project.id, -targetId);
    if (!waiting) throw notFound();
    ownerTouchesManagerOffer(project, actor, waiting);
    count(actor.id);
    PLACE_OFFERS.setPermission(waiting.id, role);
    const behind = waitingBehind(project.id, waiting.email, { confirmed: true });
    if (behind) run('UPDATE projects_offers SET role = ? WHERE project_id = ? AND user_id = ?', role, project.id, behind);
    tellOffer(project, actor, behind ? { id: behind } : null);
    return addressRow({ ...waiting, role }, actor.id);
  }
  if (targetId === project.owner_id) throw badRequest('owner_already_member');
  if (!seesPlace(project, actor.id, targetId)) throw notFound();
  ownerNamesManagers(project, actor, targetId);
  // Only what is there changes: a role is never a new offer.
  const accepted = Boolean(get('SELECT 1 AS x FROM project_members WHERE project_id = ? AND user_id = ?', project.id, targetId));
  if (accepted) {
    run('UPDATE project_members SET role = ? WHERE project_id = ? AND user_id = ?', role, project.id, targetId);
  } else {
    count(actor.id);
    run('UPDATE projects_offers SET role = ? WHERE project_id = ? AND user_id = ?', role, project.id, targetId);
  }
  tellOffer(project, actor, accepted ? null : { id: targetId });
  return rowOf(project, actor.id, targetId);
}

/**
 * Takes someone out of the team, by whoever manages it (DELETE …/members/:userId, for someone
 * else): its owner can't be; a manager only by the owner. What `actor` doesn't see (an offer to an
 * account they only typed the address of, or nobody) is left as it is, with as many notices as any
 * removal gives, the team's and one to nobody: nothing changed for whoever the id names, and telling
 * them let anyone make anyone's Projects reload, as often as they liked (as Tasks').
 * Taking it back is the address's row's.
 */
export function takeOut(project, actor, targetId) {
  if (targetId === project.owner_id) throw badRequest('cannot_remove_owner');
  if (!seesPlace(project, actor.id, targetId)) {
    publish({ type: 'member', projectId: project.id, userIds: recipients(project.id), by: actor.id });
    publish({ type: 'project', userIds: [], by: actor.id });
    return;
  }
  ownerNamesManagers(project, actor, targetId);
  removeMember(project.id, targetId, actor.id);
}

/**
 * Takes back an offer by address (DELETE …/members/-<id>). With an account waiting behind it,
 * that account's offer goes as any withdrawn offer does (store.js removeMember); with none, the
 * row alone, and the same notices to the same people, so nothing tells them apart.
 */
export function withdrawAddressOffer(projectId, actor, offerId) {
  const { project } = projectAccess(projectId, actor.id, { requireManage: true });
  const waiting = addressOffer(project.id, offerId);
  if (!waiting) throw notFound();
  ownerTouchesManagerOffer(project, actor, waiting);
  const behind = waitingBehind(project.id, waiting.email);
  PLACE_OFFERS.withdraw(waiting.id);
  if (behind) {
    removeMember(project.id, behind, actor.id);
  } else {
    publish({ type: 'member', projectId: project.id, userIds: recipients(project.id), by: actor.id });
    publish({ type: 'project', userIds: [], by: actor.id });
  }
  return project;
}
