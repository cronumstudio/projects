/**
 * A project's bundle (mspdi.js, gan.js) in the requests POST /api/import takes (server/import.js):
 * a body of at most 1 MB and 2000 tasks. Pure, for the tests.
 */
import { SOURCE } from './mspdi.js';

/** A request's size: under the server's 1 MB, with room for the JSON around the tasks. */
const MAX_PIECE_BYTES = 700 * 1024;
const MAX_PIECE_TASKS = 1500;

/**
 * The bundle in requests of at most MAX_PIECE_BYTES: the tasks in their order (a phase before what
 * is in it), the links with the last piece, all with the same run, source and project ref.
 */
export function piecesOf(bundle, importId, { source = SOURCE, maxBytes = MAX_PIECE_BYTES, maxTasks = MAX_PIECE_TASKS } = {}) {
  const head = { source, import_id: importId, project: bundle.project };
  const pieces = [];
  let tasks = [];
  let bytes = 0;
  for (const task of bundle.tasks) {
    const size = JSON.stringify(task).length + 1;
    if (tasks.length && (bytes + size > maxBytes || tasks.length >= maxTasks)) {
      pieces.push({ ...head, tasks, dependencies: [] });
      tasks = [];
      bytes = 0;
    }
    tasks.push(task);
    bytes += size;
  }
  pieces.push({ ...head, tasks, dependencies: [] });
  // The links go alone when they don't fit with the last tasks.
  const links = JSON.stringify(bundle.dependencies).length;
  if (bytes + links > maxBytes && tasks.length) pieces.push({ ...head, tasks: [], dependencies: bundle.dependencies });
  else pieces.at(-1).dependencies = bundle.dependencies;
  return pieces;
}
