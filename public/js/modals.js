/**
 * Dialogs: creating and setting up projects, the team, the public page and moving dates.
 * Settings are the suite's (settings.js, over suite/settings.js).
 */
import {
  state, createProject, updateProject, deleteProject, restoreProject,
  addMember, setMemberRole, removeMember, leaveProject, previewReschedule, applyReschedule,
  openPublic, readPublic, closePublic, refresh, ownerName,
} from './store.js';
import { API, Offline } from './api.js';
import { el, field, shortDate, toast, undoToast, celebrate } from './util.js';
import { place } from './place.js';
import { COLORS, LEFT_OUT } from './palette.js';
import { dayOfStamp } from './labels.js';
import { t, listFormat } from '../suite/i18n.js';
import { openDialog, formDialog, confirmDialog, deleteDialog, trashKeeps } from '../suite/ui.js';
import { offlineNotice } from '../suite/ui.js';
import { publicDialog as kitPublicDialog } from '../suite/public-page.js';
import { icon } from '../suite/icons.js';
import { keepSwipe } from '../suite/swipe.js';
import { colorPicker, iconPicker } from '../suite/pickers.js';

/**
 * Opens one of Projects' dialogs: the kit's (a sheet on a phone, a tap outside closes it, one
 * action at a time so a double click creates one project), as wide as the kit's are in every
 * module, and hung inside Projects' root so that in Cronum Work it goes with its window. Returns
 * the <dialog>.
 */
function dialog({ title, content, actions = [], footer = null }) {
  return openDialog({ title, content, actions, footer, parent: place.part('modals') }).dialog;
}

/** Asks before something that isn't a delete (leaving, turning off), in Projects' place. Resolves true or false. */
export function ask(text, options = {}) {
  return confirmDialog(text, { parent: place.part('modals'), ...options });
}

/**
 * Asks before deleting what can't come back (from the trash, for good): the kit's "Delete “X”?" (`kit.deleteAsk`)
 * with a red "Delete" (`kit.delete`), the same in every module, in Projects' place. What goes to the trash is
 * deleted at once with an Undo instead. Resolves true or false.
 */
function askDelete(name, options = {}) {
  return deleteDialog(name, { parent: place.part('modals'), ...options });
}

/* --------------------------------- project -------------------------------- */

/** The project as it is now: in the sidebar's list, or, archived and so not in it, the one open. */
const projectNow = (project) => state.projects.find((p) => p.id === project.id)
  || (state.project?.id === project.id ? state.project : project);

/** A project's statuses, with the key of each one's name. */
const PROJECT_STATUSES = [
  ['active', 'dialog.project.statuses.active'],
  ['paused', 'dialog.project.statuses.paused'],
  ['done', 'dialog.project.statuses.done'],
  ['archived', 'dialog.project.statuses.archived'],
];

export function projectDialog(project = null) {
  const editing = Boolean(project);

  const name = el('input', { type: 'text', maxlength: '120', required: true });
  name.value = project?.name || '';

  const description = el('textarea', { rows: '2', maxlength: '4000' });
  description.value = project?.description || '';

  // The kit's icons, the same as in every module: twenty in view, "More…" (`kit.icons.more`) for the rest, and the
  // field to type or paste any other (this is a shortcut, not a limitation). One from before that
  // isn't offered any more is kept, first and chosen.
  const icon = iconPicker({ value: project?.icon || '📁', label: t('dialog.project.suggestedIcons'), typed: true, maxLength: 4 });

  // The kit's palette, without the colours too close to Projects' magenta and to its states
  // (palette.js LEFT_OUT); a project's colour from before is kept as it is, offered first.
  const palette = colorPicker({
    value: project?.color || COLORS[0], label: t('dialog.project.colorLabel'), except: LEFT_OUT,
  });

  const start = el('input', { type: 'date' });
  start.value = project?.start_date || '';
  const targetDate = el('input', { type: 'date' });
  targetDate.value = project?.end_date || '';

  const status = el('select');
  // Finishing or archiving is its owner's (the server answers owner_only_close): whoever else
  // manages it sees those states, and can't choose them.
  const mine = !editing || project.is_mine;
  for (const [value, key] of PROJECT_STATUSES) {
    status.append(el('option', {
      value, text: t(key), selected: project?.status === value,
      disabled: !mine && ['done', 'archived'].includes(value) && project?.status !== value,
    }));
  }

  // Name first, then its icon and colour, as every module's settings of a collection (rule 13).
  const content = el('div', { class: 'form' },
    field(t('fields.name'), name),
    field(t('dialog.project.icon'), icon.node),
    field(t('dialog.project.description'), description),
    field(t('dialog.project.color'), palette.node, t('dialog.project.colorNote')),
    el('div', { class: 'form__row' },
      field(t('fields.starts_at'), start),
      field(t('dialog.project.targetDate'), targetDate)),
    editing ? field(t('fields.status'), status) : null);

  // Deleting it is in its «…», last and in red, as every module's (views.js projectMenuItems).
  const actions = [{ label: t('kit.cancel') }];
  // The form's own submit: Enter in a field saves (Ctrl+Enter in the description), as in every
  // module's dialogs.
  actions.push({ label: editing ? t('kit.save') : t('dialog.project.create'), primary: true, submit: true });

  /** What Save sends. A refusal is said inside the dialog (the kit's form), which stays open to correct it. */
  const save = async () => {
    const data = {
      name: name.value.trim(),
      description: description.value.trim() || null,
      color: palette.value() || COLORS[0],
      icon: icon.value() || '📁',
      start_date: start.value || null,
      end_date: targetDate.value || null,
    };
    if (!data.name) { name.focus(); return false; }
    if (editing) data.status = status.value;
    // A project closed as done celebrates as Save is pressed, from it: the confetti stays over the
    // dialog and once it closes.
    if (editing && data.status === 'done' && project.status !== 'done') {
      celebrate(box.querySelector('.kit-dialog__footer .kit-btn--primary'));
    }
    if (editing) await updateProject(project.id, data);
    // Sent through the queue, whose change carries its own Idempotency-Key: a creation whose answer
    // was lost waits there and goes once, and the dialog has closed on it (store.js createProject).
    else await createProject(data);
    return true;
  };

  // The kit's form dialog, hung in Projects' place as the others (dialog above), at a form's width.
  const { dialog: box } = formDialog({
    title: editing ? t('dialog.project.editTitle') : t('dialog.project.newTitle'),
    content, actions, onSubmit: save, errorText: (err) => err.message, parent: place.part('modals'),
  });
  name.focus();
  return box;
}

/* ---------------------------------- team ---------------------------------- */

/** A member's roles in a project, broadest first. Naming a manager is its owner's alone. */
const ROLES = ['manager', 'member', 'viewer'];

/** The kit's words for leaving, in Projects' own: what becomes of one's tasks in it is said. */
const LEAVE_WORDS = { leave: 'project.leave', leaveConfirm: 'project.leaveText' };

/**
 * Who has a project, inviting, changing roles and taking out: the kit's share dialog, the same as
 * Tasks', Notes' and Next's, over Projects' own routes (/members, as they were).
 * Whoever manages it shares it; naming or removing a manager is its owner's (the server answers
 * owner_only_managers), so a manager sees the other managers as they are and can't make one.
 * An invitation by email shows by its address until it is answered, whether the address has an
 * account or not (server/api.js), and taking it back withdraws it. Taking someone out of the team
 * asks first: their tasks are left without whoever does them. Anyone else in it sees who has it,
 * and leaves it here, asked first in the same words. The dialog's code (with the kit's people.js)
 * comes when it first opens, not with Projects' start.
 */
/**
 * A project to the trash with all it holds, its owner's (the server answers owner_only to anyone
 * else), from its «…»: back with Undo, nothing to ask (rule 7). Without a signal it waits in the
 * queue and isn't in the trash yet, so there is nothing to bring back.
 */
export async function trashProject(project) {
  try {
    const { queued } = await deleteProject(project.id);
    const said = t('kit.trash.moved', { name: project.name });
    if (queued) toast(said);
    else undoToast(said, () => restoreProject(project.id).catch((err) => toast(err.message, { error: true })));
  } catch (err) { toast(err.message, { error: true }); }
}

export async function membersDialog(project) {
  const owns = project.is_mine;
  let shareDialog;
  try {
    ({ shareDialog } = await import('../suite/share.js'));
  } catch {
    // Its code didn't come: no signal, and nothing of the team works without it anyway.
    toast(t('errors.offline'), { error: true });
    return null;
  }
  return shareDialog({
    name: project.name,
    me: state.user.id,
    parent: place.part('modals'),
    words: (key) => LEAVE_WORDS[key] || `kit.share.${key}`,
    permissions: ROLES.map((role) => ({ value: role, label: t(`project.role.${role}`), offered: owns || role !== 'manager' })),
    invitePermission: 'member',
    hint: t('dialog.members.rolesNote'),
    // The people one already shares a project with (with local accounts, the whole team); the
    // dialog leaves out whoever has it already.
    people: () => state.users.filter((u) => u.id !== state.user.id).map((u) => ({ id: u.id, name: u.display_name })),
    fixed: (share) => !owns && share.permission === 'manager',
    confirmRemove: (share) => (share.accepted ? t('dialog.members.confirmRemove', { name: share.user.name }) : null),
    load: () => API.members(project.id),
    offer: async (target, role) => {
      await addMember(project.id, target.id != null ? target.id : { email: target.email }, role);
      // Read again from the server: an offer by email answers the same whoever has the address.
      return { share: null, invited: true };
    },
    setPermission: (share, role) => setMemberRole(project.id, share.user.id, role),
    remove: (share) => removeMember(project.id, share.user.id),
    leave: async () => {
      await leaveProject(project.id);
      toast(t('kit.share.left', { name: project.name }));
    },
  });
}

/* ---------------------------------- trash --------------------------------- */

/** A trash that couldn't be read: without a signal the kit's "Needs a connection" (`kit.offline.title`), as in every module; else why. */
const trashFailed = (err) => (err instanceof Offline || navigator.onLine === false
  ? offlineNotice() : el('p', { class: 'kit-hint', text: err.message }));

const purgeIconButton = (onClick) => el('button', {
  type: 'button', class: 'kit-icon-btn', title: t('kit.deleteForever'), 'aria-label': t('kit.deleteForever'), onClick,
}, icon('x'));
const restoreButton = (onClick) => el('button', {
  type: 'button', class: 'kit-btn kit-btn--small', text: t('kit.restore'), onClick,
});

/**
 * A trash's foot, as Tasks' is (rule 20 of the kit's web-kit.md): "Empty trash" at its start,
 * shown only while there is something the person may empty (`offer`), and a plain "Close" at its
 * end. `hang(dialog)` gives "Close" the dialog it closes once it is open.
 */
function trashFoot() {
  const empty = el('button', { type: 'button', class: 'kit-btn kit-btn--danger-quiet trash__empty', text: t('kit.trash.emptyAction') });
  const close = el('button', { type: 'button', class: 'kit-btn', text: t('kit.close') });
  empty.hidden = true;
  return {
    node: el('footer', {}, empty, close),
    offer: (onClick) => {
      empty.hidden = !onClick;
      empty.onclick = onClick || null;
    },
    hang: (node) => {
      close.onclick = () => node.close();
      return node;
    },
  };
}

/**
 * A row of a trash: its buttons bring it back or destroy it, and a finger across it does nothing
 * and stays the row's, never taking Cronum Work's window to another module (rule 6 of the kit's
 * web-kit.md).
 */
function trashRow(...children) {
  const row = el('li', {}, ...children);
  keepSwipe(row);
  return row;
}

/** Before emptying a trash, which nothing brings back: no one thing to name, so the question is the title. */
const askEmpty = () => askDelete(null, {
  title: t('kit.trash.emptyAsk'), confirm: t('kit.trash.emptyConfirm'), text: `${t('trash.emptyDetail')} ${t('kit.cantUndo')}`,
});

/** "12 tasks and 3 files": what a project in the trash took with it. */
const contentsOf = (project) => listFormat({ style: 'long', type: 'conjunction' }).format([
  ...(project.task_count ? [t('kit.usage.counted.tasks', { n: project.task_count })] : []),
  ...(project.file_count ? [t('kit.usage.counted.files', { n: project.file_count })] : []),
]);

/**
 * The person's own projects in the trash (server/store.js, a project in the trash): each comes
 * back whole, or goes for good with all it holds. What was thrown away inside a project stays
 * in that project's own trash (trashDialog). It needs the server: without a signal it says so.
 */
export function projectsTrashDialog() {
  const body = el('div', { class: 'trash' });
  const foot = trashFoot();
  const fail = (err) => toast(err.message, { error: true });
  const row = (project) => trashRow(
    el('span', { class: 'project__icon', text: project.icon, style: { '--project-color': project.color || 'var(--kit-accent)' } }),
    el('div', { class: 'trash__what' },
      el('strong', { text: project.name }),
      el('small', { text: [contentsOf(project) || null, dayOfStamp(project.deleted_at)].filter(Boolean).join(' · ') })),
    el('div', { class: 'trash__actions' },
      restoreButton(async () => {
        try {
          await API.restoreProject(project.id);
          await refresh({ quiet: true });
          toast(t('kit.trash.restored', { name: project.name }));
          await paint();
        } catch (err) { fail(err); }
      }),
      purgeIconButton(async () => {
        const what = contentsOf(project);
        const text = what ? `${t('trash.purgeProjectDetail', { what })} ${t('kit.cantUndo')}` : t('kit.cantUndo');
        if (!(await askDelete(project.name, { text }))) return;
        try {
          await API.purgeProject(project.id);
          toast(t('kit.trash.deleted', { name: project.name }));
          await paint();
        } catch (err) { fail(err); }
      })));

  async function paint() {
    let data;
    try {
      data = await API.trashedProjects();
    } catch (err) {
      body.replaceChildren(trashFailed(err));
      return;
    }
    if (!data.projects.length) {
      foot.offer(null);
      body.replaceChildren(el('p', { class: 'kit-hint', text: t('trash.projectsEmpty') }),
        el('p', { class: 'kit-hint', text: t('trash.projectsHint') }));
      return;
    }
    body.replaceChildren(
      el('p', { class: 'kit-hint', text: trashKeeps(data.days) }),
      el('p', { class: 'kit-hint', text: t('trash.projectsHint') }),
      el('ul', { class: 'trash__list' }, data.projects.map(row)));
    // Only the person's own projects are here: all of them theirs to empty.
    foot.offer(async () => {
      if (!(await askEmpty())) return;
      try {
        const { purged } = await API.emptyProjectsTrash();
        toast(t('kit.trash.emptied', { n: purged }));
        await paint();
      } catch (err) { fail(err); }
    });
  }

  body.append(el('p', { class: 'kit-hint', text: t('kit.loading') }));
  paint();
  return foot.hang(dialog({ title: t('trash.projectsTitle'), content: body, footer: foot.node }));
}

/**
 * A project's trash (server/store.js, trash), as Tasks' and Notes' are: what was thrown away,
 * by whom and when, the files apart from the tasks. Whoever edits the project brings things
 * back; only its owner destroys them for good, one by one or emptying it. How long it keeps
 * them is the owner's plan's. It needs the server: without a signal it says so.
 */
export function trashDialog(project) {
  const body = el('div', { class: 'trash' });
  const foot = trashFoot();
  const fail = (err) => toast(err.message, { error: true });
  const back = async (call, said) => {
    try {
      const answer = await call();
      await refresh({ quiet: true });
      toast(said(answer));
      await paint();
    } catch (err) { fail(err); }
  };
  const destroy = async (name, text, call) => {
    if (!(await askDelete(name, { text }))) return;
    try {
      await call();
      toast(t('kit.trash.deleted', { name }));
      await paint();
    } catch (err) { fail(err); }
  };
  const by = (row) => (row.deleted_by_user
    ? t('trash.removedBy', { name: row.deleted_by_user.display_name }) : t('trash.removed'));
  const purgeButton = (data, onClick) => (data.can_purge ? purgeIconButton(onClick) : null);

  const taskRow = (data, task) => trashRow(
    el('div', { class: 'trash__what' },
      el('strong', { text: task.title }),
      el('small', {
        text: [
          task.phase ? t('trash.inPhase', { phase: task.phase }) : null,
          task.parts ? t('trash.parts', { n: task.parts }) : null,
          by(task), dayOfStamp(task.deleted_at),
          task.file_count ? `📎 ${task.file_count}` : null,
        ].filter(Boolean).join(' · '),
      })),
    el('div', { class: 'trash__actions' },
      restoreButton(() => back(() => API.restoreTask(task.id), (answer) => (answer?.dropped
        ? t('trash.restoredDropped', { name: task.title, n: answer.dropped })
        : t('kit.trash.restored', { name: task.title })))),
      purgeButton(data, () => destroy(task.title,
        task.file_count ? `${t('trash.purgeFilesDetail', { n: task.file_count })} ${t('kit.cantUndo')}` : t('kit.cantUndo'),
        () => API.purgeTask(task.id)))));

  const fileRow = (data, file) => trashRow(
    String(file.mime || '').startsWith('image/')
      ? el('img', { class: 'trash__thumb', src: API.fileUrl(file.id), alt: file.name, loading: 'lazy' })
      // "PDF" is the format's name, the same in every language.
      : el('span', { class: 'file__pdf', text: 'PDF' }), // i18n-exempt
    el('div', { class: 'trash__what' },
      el('strong', { text: file.name }),
      el('small', {
        text: [t('trash.fromTask', { title: file.task_title }), by(file), dayOfStamp(file.deleted_at)]
          .filter(Boolean).join(' · '),
      })),
    el('div', { class: 'trash__actions' },
      restoreButton(() => back(() => API.restoreFile(file.id), () => t('kit.trash.restored', { name: file.name }))),
      purgeButton(data, () => destroy(file.name, `${t('trash.purgeFilesDetail', { n: 1 })} ${t('kit.cantUndo')}`,
        () => API.purgeFile(file.id)))));

  async function paint() {
    let data;
    try {
      data = await API.trash(project.id);
    } catch (err) {
      body.replaceChildren(trashFailed(err));
      return;
    }
    if (!data.tasks.length && !data.files.length) {
      foot.offer(null);
      body.replaceChildren(el('p', { class: 'kit-hint', text: t('kit.trash.empty') }));
      return;
    }
    const parts = [
      el('p', { class: 'kit-hint', text: trashKeeps(data.days) }),
      data.can_purge ? null : el('p', { class: 'kit-hint', text: t('trash.ownerPurges', { owner: ownerName(project) }) }),
    ];
    if (data.tasks.length) {
      parts.push(el('h4', { text: t('trash.tasksHeading', { n: data.tasks.length }) }),
        el('ul', { class: 'trash__list' }, data.tasks.map((task) => taskRow(data, task))));
    }
    if (data.files.length) {
      parts.push(el('h4', { text: t('trash.filesHeading', { n: data.files.length }) }),
        el('ul', { class: 'trash__list' }, data.files.map((file) => fileRow(data, file))));
    }
    // Emptying is the owner's alone (can_purge): to anyone else it isn't offered.
    foot.offer(data.can_purge ? async () => {
      if (!(await askEmpty())) return;
      try {
        const { purged } = await API.emptyTrash(project.id);
        toast(t('kit.trash.emptied', { n: purged }));
        await paint();
      } catch (err) { fail(err); }
    } : null);
    body.replaceChildren(...parts.filter(Boolean));
  }

  body.append(el('p', { class: 'kit-hint', text: t('kit.loading') }));
  paint();
  // Which project's: the trash of each project is its own.
  return foot.hang(dialog({ title: t('trash.projectTitle', { name: project.name }), content: body, footer: foot.node }));
}

/* ------------------------------ public page ------------------------------ */

/**
 * The project's public page, for its owner (server/public-page.js): the kit's dialog (suite
 * public-page.js), with what a project's page shows and hides in Projects' words, its frame as tall
 * as a roadmap needs. Each turn reads the workspace again (store.js), so its head shows it on or
 * off; a page found turned off from another device too.
 */
export function publicDialog(project) {
  return kitPublicDialog({
    name: project.name,
    url: project.public_url || null,
    words: { what: 'public.what', shows: 'public.shows', hides: 'public.hides', onText: 'public.onText', embedText: 'public.embedText' },
    read: () => readPublic(project.id),
    turnOn: () => openPublic(project.id),
    turnOff: () => closePublic(project.id),
    // Turned on or off here, store.js already read the workspace again; found otherwise, it does.
    onChange: (url) => { if ((url || null) !== (project.public_url || null)) refresh({ quiet: true }).catch(() => {}); },
    embedHeight: 720,
    parent: place.part('modals'),
  }).dialog;
}

/* ------------------------------- reschedule ------------------------------- */

/**
 * Shows what the reschedule would move before moving anything.
 *
 * The preview and the saving come from the same calculation on the server, so
 * what is read here is exactly what is going to happen: it is not an estimate.
 */
export function rescheduleDialog(project) {
  const body = el('div', { class: 'form' },
    el('p', { class: 'kit-hint', text: t('dialog.reschedule.computing') }));

  let changes = [];

  const box = dialog({
    title: t('dialog.reschedule.title'),
    content: body,
    actions: [
      { label: t('kit.cancel') },
      {
        label: t('dialog.reschedule.apply'),
        primary: true,
        onClick: async () => {
          if (!changes.length) return true;
          try {
            await applyReschedule();
            toast(t('dialog.reschedule.moved', { n: changes.length }));
          } catch (err) {
            toast(err.message, { error: true });
            return false;
          }
          return true;
        },
      },
    ],
  });

  previewReschedule().then((res) => {
    changes = res.changes || [];
    body.replaceChildren();
    if (!changes.length) {
      body.append(el('p', { text: t('dialog.reschedule.nothing') }));
      return;
    }
    body.append(
      el('p', { text: t('dialog.reschedule.summary', { n: changes.length }) }),
      el('ul', { class: 'reschedule' }, changes.map((c) => el('li', {},
        el('span', { class: 'reschedule__title', text: c.title }),
        el('span', { class: 'reschedule__from', text: shortDate(c.from.start_date) }),
        el('span', { class: 'reschedule__arrow', text: '→' }),
        el('span', { class: 'reschedule__to', text: shortDate(c.to.start_date) }),
        el('span', { class: 'reschedule__days', text: t('dialog.reschedule.days', { n: c.days }) })))),
    );
  }).catch((err) => {
    body.replaceChildren(el('p', { class: 'kit-hint', text: err.message }));
  });

  return box;
}
