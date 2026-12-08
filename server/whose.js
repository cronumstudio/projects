/**
 * Whose a task is, for Cronum Work's calendar («Only mine», calendar.js) and the daily summary
 * («For today», day.js): one definition for both. The calendar counted
 * an unassigned task as anyone's who saw the project, read only too, and the summary as its
 * owner's only. Now a task is someone's when it is assigned to them, or assigned to nobody in a
 * project they may edit (its owner, a manager or a member): what they could pick up and do.
 */
import { all } from './db.js';

/** The roles that edit a project's tasks, besides its owner (store.js PERMISSIONS ≥ 2). */
const EDITS = new Set(['manager', 'member']);

/** The ids of the `projects` (rows with id and owner_id) that `userId` may edit: one statement. */
export function editableAmong(userId, projects) {
  const roles = new Map(all('SELECT project_id, role FROM project_members WHERE user_id = ?', userId)
    .map((row) => [row.project_id, row.role]));
  return new Set(projects.filter((p) => p.owner_id === userId || EDITS.has(roles.get(p.id))).map((p) => p.id));
}

/** Whether `task` is `userId`'s: assigned to them, or to nobody where they may edit (`edits`). */
export const isTheirs = (task, userId, edits) => (task.assignee_id == null ? Boolean(edits) : task.assignee_id === userId);
