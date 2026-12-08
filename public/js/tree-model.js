/**
 * What happens when a task is dropped on another one. No DOM, on purpose.
 *
 * Same split as with the chart: here it is decided **where the task ends up**
 * and how that is put into words; in `row-drag.js` the fingers are only listened
 * to and things are drawn. That way all the arithmetic of the tree —who fits
 * inside whom, in what order it ends up, why it cannot— is checked in Node
 * without a browser, which is precisely the part where a mistake does not show
 * by looking at the screen.
 *
 * The words are not written here either: every text is a descriptor
 * `{ key, vars }` (keys under `tree.*`) that row-drag.js turns into a sentence
 * with t(). That keeps this module free of the catalogs, and the tests can check
 * what would be said without depending on the language.
 *
 * The vocabulary, once and for the whole module:
 *
 * - `zone`: where in the row the pointer is — `before`, `inside`, `after` or
 *   `end` (below the last row).
 * - `parent_id` / `before_id`: the resulting place. `before_id` names the
 *   sibling **in front of which** it lands, and `null` means "the last one".
 * - `reason`: why it cannot land there. With a reason, nothing moves.
 * - `unchanged`: it can, but it would leave it where it already was, so nothing
 *   moves either.
 */

/* --------------------------------- the tree -------------------------------- */

const childrenOf = (tasks, id, exclude = null) =>
  tasks.filter((t) => t.parent_id === id && t.id !== exclude);

const siblingsOf = (tasks, parentId, exclude = null) =>
  tasks.filter((t) => (t.parent_id ?? null) === (parentId ?? null) && t.id !== exclude);

const byId = (tasks, id) => tasks.find((t) => String(t.id) === String(id)) || null;

export function descendantsOf(tasks, id, found = new Set()) {
  for (const t of tasks.filter((x) => x.parent_id === id)) {
    found.add(t.id);
    descendantsOf(tasks, t.id, found);
  }
  return found;
}

/** How many levels hang below a task. It takes them along when it is moved. */
export function depthBelow(tasks, id) {
  const children = tasks.filter((t) => t.parent_id === id);
  return children.length ? 1 + Math.max(...children.map((h) => depthBelow(tasks, h.id))) : 0;
}

/**
 * Whether `dragged`, with all its breakdown, fits inside `target`, counting from
 * the first level: three at most.
 */
export const fitsInside = (tasks, target, dragged) =>
  target.depth + 1 + depthBelow(tasks, dragged.id) <= 2;

/**
 * Which zone of the row the pointer falls in.
 *
 * When the target cannot take anything inside, the row is split in two instead
 * of three: offering a place that is never going to work only invites people to
 * try it. Mind you, "cannot" here is only the structural part —the depth—,
 * which is not fixed by touching anything; what can be fixed, such as some
 * dependencies to remove, is offered all the same and explained on drop.
 */
export function zoneOf(rel, canNest) {
  if (!canNest) return rel < 0.5 ? 'before' : 'after';
  if (rel < 0.3) return 'before';
  if (rel > 0.7) return 'after';
  return 'inside';
}

/* -------------------------------- the target ------------------------------- */

function placeFor(tasks, dragged, target, zone) {
  const children = childrenOf(tasks, target.id, dragged.id);

  if (zone === 'inside') {
    return {
      parent_id: target.id,
      before_id: null,
      title: { key: 'tree.inside', vars: { title: target.title } },
      detail: children.length ? { key: 'tree.lastOfParts' } : { key: 'tree.firstPart' },
    };
  }
  // What shows right below a phase is its first part, not what comes after it:
  // dropping there puts it inside, which is what the gap looks like. Without
  // this, the promised place and the one you see would be different whenever
  // the phase had a breakdown, which is precisely when the gap exists.
  if (zone === 'after' && children.length && fitsInside(tasks, target, dragged)) {
    return {
      parent_id: target.id,
      before_id: children[0].id,
      title: { key: 'tree.inside', vars: { title: target.title } },
      detail: { key: 'tree.firstOfParts' },
    };
  }

  const parent = target.parent_id == null ? null : byId(tasks, target.parent_id);
  const siblings = siblingsOf(tasks, target.parent_id, dragged.id);
  const i = siblings.findIndex((t) => t.id === target.id);
  return {
    parent_id: parent ? parent.id : null,
    before_id: zone === 'before' ? target.id : (siblings[i + 1]?.id ?? null),
    title: zone === 'before'
      ? { key: 'tree.before', vars: { title: target.title } }
      : { key: 'tree.after', vars: { title: target.title } },
    detail: parent
      ? { key: 'tree.inside', vars: { title: parent.title } }
      : { key: 'tree.topLevel' },
  };
}

/** Why it cannot land there, or null if it can. */
function rejectionReason(tasks, dependencies, dragged, place) {
  if (place.parent_id == null) return null;
  if (place.parent_id === dragged.id) return { key: 'tree.reason.self' };
  if (descendantsOf(tasks, dragged.id).has(place.parent_id)) {
    return { key: 'tree.reason.ownPart' };
  }
  const parent = byId(tasks, place.parent_id);
  if (!parent) return { key: 'tree.reason.gone' };
  if (!fitsInside(tasks, parent, dragged)) {
    return depthBelow(tasks, dragged.id)
      ? { key: 'tree.reason.breakdownTooDeep' }
      : { key: 'tree.reason.tooDeep' };
  }
  // Putting something inside would turn the target into a phase, and the dates
  // of a phase are not its own but the envelope of its parts: that is why the
  // server does not let it have dependencies. It is said here, before trying.
  const linked = new Set(
    (dependencies || []).flatMap((d) => [d.predecessor_id, d.successor_id]),
  );
  if (linked.has(parent.id)) {
    return { key: 'tree.reason.hasDependencies', vars: { title: parent.title } };
  }
  return null;
}

/** Whether the proposed place leaves it exactly where it already was. */
function alreadyThere(tasks, dragged, place) {
  if ((dragged.parent_id ?? null) !== place.parent_id) return false;
  const siblings = siblingsOf(tasks, dragged.parent_id);
  const i = siblings.findIndex((t) => t.id === dragged.id);
  return (siblings[i + 1]?.id ?? null) === place.before_id;
}

/**
 * The full proposal for dropping `draggedId` on `targetId`, with the pointer at
 * relative height `rel` of that row (0 at the top, 1 at the bottom).
 *
 * Returns null when there is nothing to propose —the task's own row, or one that
 * no longer exists—, so that whoever draws does not have to tell "not here"
 * from "here, but wrong".
 */
export function dropProposal(tree, { draggedId, targetId, rel }) {
  return proposalAt(tree, { draggedId, targetId, zone: zoneOf(rel, canNest(tree, draggedId, targetId)) });
}

/**
 * Whether the row of `targetId` can take `draggedId` inside: split in three
 * zones if so, in two if not (see zoneOf). The pointer is the kit's, which
 * splits the row with the same shares; this says into how many.
 */
export function canNest({ tasks }, draggedId, targetId) {
  const dragged = byId(tasks, draggedId);
  const target = byId(tasks, targetId);
  if (!dragged || !target) return false;
  return fitsInside(tasks, target, dragged) && !descendantsOf(tasks, dragged.id).has(target.id);
}

/** The full proposal for dropping `draggedId` in `zone` of the row of `targetId`. */
export function proposalAt({ tasks, dependencies }, { draggedId, targetId, zone }) {
  const dragged = byId(tasks, draggedId);
  const target = byId(tasks, targetId);
  if (!dragged || !target || target.id === dragged.id) return null;
  return complete(tasks, dependencies, dragged, placeFor(tasks, dragged, target, zone), zone);
}

/** How deep the task would sit at the proposed place: 0 at the top level. */
export function depthAt({ tasks }, proposal) {
  if (proposal.parent_id == null) return 0;
  const parent = byId(tasks, proposal.parent_id);
  return parent ? parent.depth + 1 : 0;
}

/** Dropping below the last row: at the top level and at the very end. */
export function endProposal({ tasks, dependencies }, draggedId) {
  const dragged = byId(tasks, draggedId);
  if (!dragged) return null;
  return complete(tasks, dependencies, dragged, {
    parent_id: null,
    before_id: null,
    title: { key: 'tree.endOfProject' },
    detail: { key: 'tree.topLevel' },
  }, 'end');
}

function complete(tasks, dependencies, dragged, place, zone) {
  const reason = rejectionReason(tasks, dependencies, dragged, place);
  const unchanged = !reason && alreadyThere(tasks, dragged, place);
  return {
    ...place,
    zone,
    reason,
    unchanged,
    // The only thing that runs on drop. Being null in the two cases that move
    // nothing saves having to remember to check `reason` and `unchanged` in
    // every place it is used.
    move: reason || unchanged
      ? null : { parent_id: place.parent_id, before_id: place.before_id },
  };
}
