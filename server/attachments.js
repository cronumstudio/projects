/**
 * Photos and PDFs on a task.
 *
 * Storing, serving, removing from disk and sweeping what nobody owns any more
 * is the suite's (suite/uploads.js, modules.uploads): the file travels as the
 * raw request body, its type is decided by its first bytes (images and PDF,
 * never SVG), it is never served as a static file, and the sweep has brakes.
 *
 * What is Projects' own is here: the `task_files` table and the limit per
 * task. Who may see a file is decided by the project of its task (api.js), not
 * by the folder it lives in. A file thrown away goes to its project's trash
 * (store.js, trash), with its task or on its own, and stays on disk —and in its
 * project owner's storage (PAYER)— until it is destroyed for good: only then it
 * leaves the disk, first, while the rows still say which files they are.
 */
import { all, get, run, personId, rowsByAccount, inChunks } from './db.js';
import { badRequest } from './http-utils.js';
import { suite } from './platform.js';

const { uploads } = suite;

/**
 * Whose storage a file takes up, in SQL over FILES:
 * whoever uploaded it while it is in use and they are still in its project; once it is in the
 * trash —thrown away on its own, with its task or with the whole project— or its uploader is no
 * longer in the project (they left, were taken out, or the project was handed over), its owner's,
 * who is the one who can empty that trash. Before, a member who threw away what they had uploaded
 * to someone else's project went on paying for it in every module, with no way to free it (only the
 * owner destroys what is in a project's trash), and so did whoever left with files behind.
 */
const PAYER = `CASE WHEN f.deleted_at IS NULL AND t.deleted_at IS NULL AND p.deleted_at IS NULL
    AND (f.user_id = p.owner_id
      OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.user_id = f.user_id))
  THEN f.user_id ELSE p.owner_id END`;
/** Each file with its task and project, which PAYER reads. */
const FILES = `projects_task_files f JOIN projects_tasks t ON t.id = f.task_id
  JOIN projects_projects p ON p.id = t.project_id`;

/** What a person keeps in files, in bytes: the files whose room is theirs (PAYER), in any project. */
export const storageOf = (userId) => Number(get(
  `SELECT COALESCE(SUM(f.size), 0) AS n FROM ${FILES} WHERE (f.user_id = ? OR p.owner_id = ?) AND ${PAYER} = ?`,
  userId, userId, userId,
).n);

/** How many files those bytes are: the same rows as storageOf, for the Usage of a host's /admin. */
export const fileCountOf = (userId) => Number(get(
  `SELECT COUNT(*) AS n FROM ${FILES} WHERE (f.user_id = ? OR p.owner_id = ?) AND ${PAYER} = ?`,
  userId, userId, userId,
).n);

/**
 * fileCountOf and storageOf of many people at once, for the list of every account in a host's
 * /admin › Users: each id as it was given → { files, bytes }, zeros for whoever has none. One
 * query for every 500 people.
 */
export function filesOfMany(userIds) {
  const ids = [...userIds];
  const rows = rowsByAccount(ids, (marks, chunk) => all(
    `SELECT payer AS id, COUNT(*) AS files, COALESCE(SUM(size), 0) AS bytes FROM (
       SELECT f.size AS size, ${PAYER} AS payer FROM ${FILES}
        WHERE f.user_id IN (${marks}) OR p.owner_id IN (${marks})
     ) WHERE payer IN (${marks}) GROUP BY payer`, ...chunk, ...chunk, ...chunk,
  ));
  return new Map(ids.map((userId) => {
    const row = rows.get(personId(userId));
    return [userId, { files: Number(row?.files ?? 0), bytes: Number(row?.bytes ?? 0) }];
  }));
}

/** storageOf of many people at once (createModule().storageAll): each id as it was given → bytes. */
export const storageAll = (userIds) => new Map([...filesOfMany(userIds)].map(([userId, { bytes }]) => [userId, bytes]));

// The storage a plan allows (storage.mb) is checked by the suite (suite.storage, suite-core
// storage.js) against these files on its own, and against every module's in Cronum Work.
suite.countStorage(storageOf);

/** How many fit on a task. Not a technical limit: twenty photos on one task are usually an accident. */
export const MAX_PER_TASK = 10;

/** What a task holds against MAX_PER_TASK: its files in the trash too, until destroyed (as in Tasks). */
const heldBy = (taskId) => get('SELECT COUNT(*) AS n FROM projects_task_files WHERE task_id = ?', taskId).n;

/** What the browser sees of a file: never its path on disk. */
export const serializeFile = (f) => ({
  id: f.id, task_id: f.task_id, name: f.name, mime: f.mime, size: f.size,
  user_id: f.user_id, created_at: f.created_at,
});

/**
 * Stores the request body as a file of the task and records it.
 * What the suite refuses arrives as a code (file_type, file_too_large…).
 */
export async function storeFile(req, { taskId, userId, name }) {
  const user = suite.accounts.byId(userId);
  // The suite counts, checks, stores and counts again (uploads.storeChecked): the cap per task, its
  // trash included (heldBy), and storage.mb against whoever uploads, who pays for the room in
  // Projects (suite-core's docs/architecture.md). A refused file never stays on disk.
  const stored = await uploads.storeChecked(req, {
    folder: String(userId), name, user, payer: user, max: MAX_PER_TASK, count: () => heldBy(taskId),
  });
  const { lastInsertRowid } = run(
    'INSERT INTO projects_task_files (task_id, user_id, path, name, mime, size) VALUES (?, ?, ?, ?, ?, ?)',
    taskId, userId, stored.path, stored.name, stored.mime, stored.size,
  );
  return get('SELECT * FROM projects_task_files WHERE id = ?', lastInsertRowid);
}

/** The files of a task, oldest first (those in the trash left out). */
export const filesOf = (taskId) => all('SELECT * FROM projects_task_files WHERE task_id = ? AND deleted_at IS NULL ORDER BY id', taskId)
  .map(serializeFile);

/**
 * The files of every task of several projects: project id → task id → files, oldest first.
 * One query for every 500 projects, however many tasks they have.
 */
export function filesByProject(projectIds) {
  const byProject = new Map();
  const rows = inChunks([...new Set(projectIds)], (marks, chunk) => all(
    `SELECT f.*, t.project_id AS of_project FROM projects_task_files f JOIN projects_tasks t ON t.id = f.task_id
     WHERE t.project_id IN (${marks}) AND f.deleted_at IS NULL AND t.deleted_at IS NULL
     ORDER BY f.id`,
    ...chunk,
  ));
  for (const row of rows) {
    if (!byProject.has(row.of_project)) byProject.set(row.of_project, new Map());
    const byTask = byProject.get(row.of_project);
    if (!byTask.has(row.task_id)) byTask.set(row.task_id, []);
    byTask.get(row.task_id).push(serializeFile(row));
  }
  return byProject;
}

/** Throws a file into its project's trash: it stays on disk until it is destroyed for good. */
export function trashFile(file, userId) {
  run("UPDATE projects_task_files SET deleted_at = datetime('now'), deleted_by = ? WHERE id = ? AND deleted_at IS NULL",
    userId, file.id);
}

/**
 * Brings a file of the trash back to its task, if the task has room for it in sight: a full one
 * answers as it does to an upload (too_many_files). Counting the trash on upload keeps a task
 * within MAX_PER_TASK, but one filled before the trash counted may hold more, and it never shows
 * more than MAX_PER_TASK.
 */
export function restoreFile(file) {
  const shown = get('SELECT COUNT(*) AS n FROM projects_task_files WHERE task_id = ? AND deleted_at IS NULL', file.task_id).n;
  if (shown >= MAX_PER_TASK) throw badRequest('too_many_files', { max: MAX_PER_TASK });
  run('UPDATE projects_task_files SET deleted_at = NULL, deleted_by = NULL WHERE id = ?', file.id);
}

/** Destroys some files for good: the disk first, then their rows. → how many left the disk. */
export function purgeFiles(files) {
  let gone = 0;
  for (const file of files) {
    if (uploads.remove(file.path)) gone += 1;
    run('DELETE FROM projects_task_files WHERE id = ?', file.id);
  }
  return gone;
}

/**
 * Removes from disk the files of an entry of a project's trash —the task thrown
 * away and what went with it (`trash_root`)—, and says how many went. A part
 * thrown away before, an entry of its own still in the trash, keeps its files.
 * It must run BEFORE the task is deleted: the rows go
 * with the task (ON DELETE CASCADE) and after that nothing says which files
 * were its.
 */
export function removeFilesOfTask(taskId) {
  const rows = all(
    `SELECT f.path FROM projects_task_files f JOIN projects_tasks t ON t.id = f.task_id
     WHERE t.trash_root = ? AND t.deleted_at IS NOT NULL`,
    taskId,
  );
  return rows.filter((row) => uploads.remove(row.path)).length;
}

/** The same for a whole project, before deleting it. */
export function removeFilesOfProject(projectId) {
  const rows = all(
    'SELECT f.path FROM projects_task_files f JOIN projects_tasks t ON t.id = f.task_id WHERE t.project_id = ?',
    projectId,
  );
  return rows.filter((row) => uploads.remove(row.path)).length;
}

/**
 * Sweeps the files nobody owns any more: a net, not the mechanism (every
 * deletion takes its files, but an account deleted by the admin takes its
 * projects without asking here). The suite does it, with its brakes: when the
 * database knows no file, or more than half the folder would go, it deletes
 * nothing and says so.
 */
export const sweepOrphanFiles = () => uploads.sweep(all('SELECT path FROM projects_task_files').map((f) => f.path));
