/**
 * Photos and PDFs of a task, in its detail panel: the kit's "Files" (suite files.js, `kit.files.title`), as in
 * Tasks: thumbnails that open the kit's photo viewer, a PDF as a row with its name and size, added
 * with the button or by dropping a file on the detail or pasting it (photos are made smaller in the
 * browser before they travel, the kit's images.js), and taken away to the trash with Undo. The
 * files are the server's (server/attachments.js), and who may see them is decided by the project,
 * like everything else in it.
 */
import { API, uploadFile } from './api.js';
import { toast } from './util.js';
import { uploadLimit } from '../suite/images.js';
import { attachments } from '../suite/files.js';
import { state, projectById, taskById, ownerName, needConfig } from './store.js';
import { t } from '../suite/i18n.js';

/** The same as the server's MAX_PER_TASK: here to say it before uploading. */
export const MAX_PER_TASK = 10;

/**
 * The "Files" block. Returns null when there is nothing to show nor to do.
 * @param {(files: object[]) => void} onChange  with the task's new list of files
 * @param {Node} [dropTarget]  where a file dropped or pasted is added (the detail)
 */
export function filesBlock(task, editable, { onChange, dropTarget = null }) {
  const projectOf = (file) => projectById(taskById(file.task_id)?.project_id) || state.project;
  // Someone else's file is not theirs to throw away, unless the project is theirs (not_yours).
  const mayRemove = (file) => {
    const project = projectOf(file);
    return !project || project.is_mine || file.user_id === state.user?.id;
  };
  return attachments({
    files: task.files || [],
    editable,
    mayRemove,
    // Its ✕ is there all the same, and says whose it is.
    notYours: (file) => toast(t('errors.not_yours', { owner: ownerName(projectOf(file)) }), { error: true }),
    fileUrl: (file, { download = false } = {}) => API.fileUrl(file.id, download ? { download: true } : undefined),
    upload: (blob, name) => uploadFile(task.id, blob, name),
    // The last answer has every file the task has now.
    onUploaded: (answers) => { const last = answers.filter((a) => a?.files).at(-1); if (last) onChange(last.files); },
    // To the project's trash (server/attachments.js), and back with the kit's Undo.
    remove: async (file) => onChange((await API.deleteFile(file.id)).files),
    restore: async (file) => onChange((await API.restoreFile(file.id)).files),
    max: MAX_PER_TASK,
    // The plan's limit, read when the files go up (the configuration is fetched only when needed).
    maxBytes: async () => uploadLimit(await needConfig()),
    dropTarget: editable ? dropTarget : null,
  });
}
