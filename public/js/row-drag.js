/**
 * Reorganising the task tree by dragging rows.
 *
 * It is used in the two places where the tree is shown —the list and the left
 * column of the chart— with exactly the same behaviour: they are the same list
 * drawn in two ways, and making people learn it twice would make no sense at
 * all.
 *
 * Each row has three zones: the top edge puts the task in front, the bottom
 * edge behind, and the centre puts it inside. While dragging, the card next to
 * the pointer says **in words** where it will land and, if it cannot land
 * there, why. The card is not decoration: "after a phase" and "inside a phase"
 * are two different places a few pixels apart, and without reading it written
 * down there is no way to be sure which of the two you picked until after the
 * drop. Between two rows a dashed gap opens where it would go, indented to the
 * level it would take.
 *
 * The pointer, the card and the gap are the kit's (drag.js). Where the task
 * ends up and how it is said is decided by `tree-model.js`, which does not
 * touch the DOM and is checked without a browser; this file only joins the two
 * and turns its descriptors into text.
 */
import { makeDraggable } from '../suite/drag.js';
import { proposalAt, endProposal, canNest, depthAt } from './tree-model.js';
import { state, repositionTask, canEdit } from './store.js';
import { t } from '../suite/i18n.js';
import { asId, sameId } from './offline-model.js';

const tree = () => ({ tasks: state.tasks, dependencies: state.dependencies });

/** The text of a tree-model descriptor `{ key, vars }`. */
const say = (d) => (d ? t(d.key, d.vars) : '');

/** What dropping `row` in `zone` of `place` would do: a row, or the list itself below the last one. */
function proposalFor(row, place, zone) {
  const draggedId = asId(row.dataset.id);
  return zone === 'end'
    ? endProposal(tree(), draggedId)
    : proposalAt(tree(), { draggedId, targetId: asId(place.dataset.id), zone });
}

/**
 * Lets the rows of `container` be dragged to reorganise the tree.
 * Each row must carry its `data-id`; the order is given by the DOM itself.
 *
 * @param {Element} container
 * @param {object} [options]
 * @param {Function} [options.indent]  (depth) → pixels from the container's edge to a row of that level
 * @param {string} [options.gap]       'thin' where the rows must stay level with the chart's bars
 */
export function connectRowDrag(container, { indent = (depth) => depth * 20, gap = 'full' } = {}) {
  if (!canEdit()) return null;
  return makeDraggable(container, {
    items: '[data-id]',
    targets: '[data-id]',
    canDrag: () => canEdit(),
    // A row that cannot take it inside offers only its edges: offering a place
    // that is never going to work only invites people to try it.
    zones: (place, row) => (canNest(tree(), asId(row.dataset.id), asId(place.dataset.id)) ? 'around' : 'between'),
    end: true,
    gap,
    label: (row) => state.tasks.find((task) => sameId(task.id, row.dataset.id))?.title || '',
    check: (row, place, { zone }) => {
      const proposal = proposalFor(row, place, zone);
      if (!proposal) return null;
      if (proposal.reason) return { ok: false, text: t('drag.notHere'), detail: say(proposal.reason) };
      if (proposal.unchanged) return { ok: false, text: t('drag.unchanged') };
      return {
        ok: true,
        text: say(proposal.title),
        detail: say(proposal.detail),
        indent: indent(depthAt(tree(), proposal)),
      };
    },
    // Asked again rather than remembered: the tree is the same one the card
    // read a moment before, so it can't do anything other than what it said.
    onDrop: (row, place, { zone }) => {
      const proposal = proposalFor(row, place, zone);
      if (proposal?.move) repositionTask(asId(row.dataset.id), proposal.move);
    },
  });
}
