/**
 * Live sync: the suite's channel (suite/live.js), which createApp() serves at
 * GET /api/events because suite.config.js turns on `modules.live`.
 *
 * Each tab gets a notice when something changes in a project it takes part
 * in. The notice **doesn't carry the data**: it only says which project has
 * changed, and the client reloads whatever it needs.
 *
 * That is on purpose. Sending the data through here would mean solving the
 * order of arrival and filtering permissions field by field, and a single lost
 * message would be enough to leave two screens saying different things. By
 * reloading, the only source of truth stays the same query as always. The
 * suite numbers the notices: a tab that comes back gets what it missed, or
 * `resync` if it is too much, and reloads everything. The event is called
 * `change`.
 */
import { all } from './db.js';
import { suite } from './platform.js';

/**
 * Who takes part in a project: the owner and the members who accepted (also
 * who hears of its links, cards.js). Someone only offered a place hears
 * nothing of its work until they take it (store.js, offers).
 */
export function recipients(projectId) {
  const rows = all(
    `SELECT owner_id AS user_id FROM projects_projects WHERE id = ?
     UNION
     SELECT user_id FROM project_members WHERE project_id = ?`,
    projectId, projectId,
  );
  return rows.map((r) => r.user_id);
}

/**
 * Publishes a change.
 * @param {object} event
 * @param {string} event.type         'project' | 'member' | 'offer' (one's own offers) | 'change' (anything in a project's tasks or dependencies)
 * @param {number} [event.projectId]  the project affected; it decides who gets it
 * @param {number[]} [event.userIds]  explicit recipients
 * @param {number} [event.by]         who caused it
 */
export function publish({ type, projectId = null, userIds = null, by = null }) {
  const audience = userIds || (projectId ? recipients(projectId) : null);
  suite.live.publish({ audience, event: 'change', data: { type, project_id: projectId, by, ts: Date.now() } });
}
