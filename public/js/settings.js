/**
 * Settings: the suite's (web kit, suite/settings.js) —profile, language and
 * theme, password and sign-in (two-step verification, sessions), your AI,
 * notifications on this device, your data, administration and about— with
 * what is Projects' own among them:
 *
 * · Notices: which ones this person wants on their devices (something
 *   assigned to them, a task they can start now, the morning summary of their
 *   deadlines). The server's notices.js reads them.
 * · Sharing: the kit's page of everything shared (suite/shared.js), as in Tasks
 *   and Notes: the projects one shares, each with who has it, and those shared
 *   with one, the offers waiting too.
 *
 * · Bring from other apps: a project saved as Microsoft Project XML, GanttProject's own file, or a
 *   spreadsheet (import/import-section.js), loaded when the section opens: it is for when there is
 *   a network, and the device's copy of the app (sw.js) doesn't carry it.
 *
 * And under About, what Projects is and a few tips.
 *
 * The accounts of the installation —creating them, their passwords and
 * roles— are in the administration panel (/admin), the suite's, which the
 * account menu and this list link to for administrators.
 *
 * The labels are getters: when the language changes the kit opens Settings
 * again with these same options, and they are read again in the new one.
 */
import { openSettings, summaryOf } from '../suite/settings.js';
import { sharedSection } from '../suite/shared.js';
import { el } from '../suite/dom.js';
import { switchRow } from '../suite/ui.js';
import { API } from './api.js';
import {
  state, notify, loadWorkspace, loadView, loadArchived, openNext, openProject, projectById,
  offerGone, dropOffer,
} from './store.js';
import { sameId } from './offline-model.js';
import { toast } from './util.js';
import { place } from './place.js';
import { t } from '../suite/i18n.js';
import { APP } from './frame.js';
import { STANDING, STANDING_MORE, SITE } from './standing.js';

const block = (title, ...children) => el('section', { class: 'kit-settings__block' },
  title ? el('h3', { text: title }) : null, ...children);
const hint = (text) => el('p', { class: 'kit-hint', text });
const fail = (err) => toast(err.message, { error: true });

/* --------------------------------- notices -------------------------------- */

/**
 * What each kind of notice is (the server's notices.js sends them): the key of
 * the preference, of its text and of its explanation.
 */
const NOTICE_OPTIONS = [
  ['assigned', 'settings.notices.assigned', null],
  ['unblocked', 'settings.notices.unblocked', 'settings.notices.unblockedDetail'],
  ['due', 'settings.notices.due', 'settings.notices.dueDetail'],
];

/**
 * Which notices this person wants, saved at once. This device's are the suite's (Notifications).
 * In a host that sends its own daily summary (the account's `day_summary`, server api.js), the
 * morning one of deadlines is that one, set in the host's Settings: a line says so instead.
 */
function noticesSection() {
  const current = state.user?.prefs?.notices || {};
  const hostSummary = state.user?.day_summary === true;
  return [block(null,
    ...NOTICE_OPTIONS.map(([key, textKey, detailKey]) => (key === 'due' && hostSummary
      ? hint(t('settings.notices.dueInDaySummary'))
      : switchRow(t(textKey), {
        hint: detailKey ? t(detailKey) : null,
        checked: current[key] !== false,
        onChange: async (on) => {
          try {
            const { user } = await API.updateProfile({ prefs: { notices: { [key]: on } } });
            state.user = user;
          } catch (err) { fail(err); throw err; }
        },
      }))),
    hint(t('settings.notices.devicesHint')))];
}

/* --------------------------------- sharing -------------------------------- */

/*
 * Projects' roles in the kit's words where they are the same: «can edit» is a member and «read
 * only» a viewer, so that a kit without roles of an app's own in this section (suite-core before
 * sharedSection took `permissions`) still shows and changes them. A manager stays a manager.
 */
const KIT_PERMISSION = { member: 'edit', viewer: 'view' };
const ROLE_OF = { edit: 'member', view: 'viewer' };
/** The role a choice of the section gives (a kit's permission, or a role of Projects' own). */
export const roleOf = (permission) => ROLE_OF[permission] ?? permission;

/**
 * The server's answer (GET /api/project-sharing, team.js sharingOf) as the kit's section draws
 * it: what one shares, each person with their role, and what is shared with one, which says only
 * whether one may change it («can edit») or read it.
 */
export function sharedItems({ mine = [], with_me: withMe = [] } = {}) {
  const thing = (p) => ({ kind: 'project', id: p.id, name: p.name, icon: p.icon || null, color: p.color || null });
  return {
    mine: mine.map((p) => ({
      ...thing(p),
      owned: p.owned === true,
      people: (p.people || []).map((s) => ({ user: s.user, permission: KIT_PERMISSION[s.permission] ?? s.permission, accepted: s.accepted })),
    })),
    withMe: withMe.map((p) => ({
      ...thing(p), owner: p.owner || null, accepted: p.accepted, permission: p.role === 'viewer' ? 'view' : 'edit',
    })),
  };
}

/**
 * The roles the section offers for a project's people, broadest first, named as in its share
 * dialog (modals.js): naming a manager is its owner's alone, so to whoever else manages it a
 * manager is said, never given, and their row stays as it is, as in the dialog.
 */
export const sharedRoles = (item) => [
  { value: 'manager', label: t('project.role.manager'), offered: item.owned === true },
  { value: 'edit', label: t('project.role.member') },
  { value: 'view', label: t('project.role.viewer') },
];

/**
 * Settings › Sharing: every project one shares and every one shared with one, read fresh from the
 * server each time, never the device's copy: it is about changing what others see. Each change
 * goes through the routes the share dialog and the sidebar's offers use; then the workspace is
 * read again, as after them, so the sidebar follows, and the project open too when it was that
 * one. Leaving the one open goes to «Next», as leaving it from its dialog does.
 */
export function sharingSection() {
  const changed = async (projectId, request) => {
    await request;
    // Done: a reload that fails is the live channel's to bring. The archived ones too, before
    // asking whether the project open is still this person's (one left may be archived).
    await loadWorkspace().catch(() => {});
    await loadArchived();
    const open = state.view.kind === 'project' && sameId(state.view.id, projectId);
    if (open && projectById(projectId)) loadView({ quiet: true });
    else if (open) openNext();
  };
  // An offer answered here that is gone meanwhile (404): said in the kit's sentence, as in the
  // sidebar, and it leaves the sidebar at once too (dropOffer); the section then reads the server
  // again, without it.
  const answered = async (projectId, request) => {
    try {
      await request;
    } catch (err) {
      if (!offerGone(err)) throw err;
      dropOffer(projectId);
      toast(t('errors.no_pending_invitation'), { error: true });
      return;
    }
    await changed(projectId, null);
  };
  const section = sharedSection({
    load: async () => sharedItems(await API.projectSharing()),
    kinds: { project: { get label() { return t('kit.links.kinds.project'); }, iconName: 'folder' } },
    permissions: sharedRoles,
    setPermission: (item, person, permission) => changed(item.id, API.setMemberRole(item.id, person.user.id, roleOf(permission))),
    // An offer by address goes by its negative id, as in the dialog (server/api.js).
    remove: (item, person) => changed(item.id, API.removeMember(item.id, person.user.id)),
    // Declining an offer, or leaving a project one is in.
    leave: (item) => (item.accepted
      ? changed(item.id, API.removeMember(item.id, state.user.id))
      : answered(item.id, API.declineOffer(item.id))),
    accept: (item) => answered(item.id, API.acceptOffer(item.id)),
    // An offer isn't open to anyone yet: its name leads nowhere.
    open: (item, { close }) => {
      if (!projectById(item.id)) return;
      close();
      openProject(item.id);
    },
  });
  return { ...section, get label() { return t('kit.shared.title'); } };
}

/* ---------------------------------- about --------------------------------- */

/** What Projects is, and a few tips: keys the kit draws under About. */
export const ABOUT = {
  text: 'about.blurb',
  tips: ['about.tips.install', 'about.tips.drag', 'about.tips.connector', 'about.tips.notices'],
};

/* ---------------------------------- data ---------------------------------- */

/**
 * What a copy brings, or what an account has, in words: "3 projects, 10 tasks", joined as every
 * module joins them (the kit's summaryOf). Projects and tasks always appear ("no projects" too);
 * dependencies and attachments only when there are some.
 */
export function dataSummary(tables = {}) {
  // By today's table names (projects_projects, projects_tasks, projects_task_files), the
  // ones the server counts by, or by the ones they had: reading only `tasks` said "no tasks".
  const rows = (...names) => names.reduce((n, name) => n || Number(tables[name]) || 0, 0);
  const dependencies = rows('dependencies');
  const files = rows('projects_task_files', 'task_files');
  return summaryOf([
    t('import.count.projects', { n: rows('projects_projects', 'projects') }),
    t('import.count.tasks', { n: rows('projects_tasks', 'tasks') }),
    dependencies && t('data.tables.dependencies', { n: dependencies }),
    files && t('data.tables.task_files', { n: files }),
  ]);
}

/* ------------------------------ from other apps ----------------------------- */

/** Settings › Bring from other apps: a block for each kind of file, loaded when it is opened. */
function importSectionBlock({ close } = {}) {
  const kinds = [
    ['ms-project', 'settings.import.msProject.title'],
    ['spreadsheet', 'settings.import.sheet.title'],
    ['ganttproject', 'settings.import.gan.title'],
  ];
  const boxes = kinds.map(() => el('div', { class: 'kit-stack' }, hint('…')));
  import('./import/import-section.js').then(({ importSection }) => {
    kinds.forEach(([source], i) => boxes[i].replaceChildren(...importSection({ close, open: openProject, source })));
  }, () => boxes.forEach((box) => box.replaceChildren(hint(t('errors.offline')))));
  return kinds.map(([, title], i) => block(t(title), boxes[i]));
}

/* ----------------------------------- open ---------------------------------- */

/**
 * @param {object} options
 * @param {string} [options.start]   the section to open
 * @param {object} options.live      from connectLive(), for About
 * @param {object} options.updates   from watchUpdates(), for About
 * @param {Function} options.applyUpdate, options.applyTheme, options.setLanguage, options.onSignOut
 */
export function openProjectsSettings({
  start = null, live = null, updates = null, applyUpdate, applyTheme, setLanguage, onSignOut,
}) {
  return openSettings({
    app: { ...APP, get tagline() { return t('about.tagline'); } },
    user: state.user,
    config: state.authConfig || {},
    start, live, updates, applyUpdate, applyTheme, setLanguage, onSignOut,
    onUser: (user) => {
      state.user = user;
      notify('sidebar', 'main');
    },
    // Confirmed from the mail's link in another tab: main.js says so on `projects:user`.
    watchUser: (repaint) => window.addEventListener('projects:user', () => repaint(state.user), { signal: place.signal }),
    push: Boolean(state.push?.enabled),
    sections: [
      {
        id: 'notices', iconName: 'bell', render: noticesSection,
        get label() { return t('settings.notices.title'); }, hint: () => t('settings.notices.hint'),
      },
      sharingSection(),
      {
        id: 'import', iconName: 'download', render: importSectionBlock,
        get label() { return t('settings.import.title'); }, hint: () => t('settings.import.hint'),
      },
    ],
    describeData: dataSummary,
    // Said in Your data before erasing one's data or deleting the account (server/store.js handOverSharedProjects).
    get shareNote() { return t('settings.data.shareNote'); },
    // The instruction for an assistant, folded under Projects in Your AI (the kit's), and the
    // website About links to (standing.js).
    standing: STANDING,
    standingMore: STANDING_MORE,
    site: SITE,
    aboutExtra: ABOUT,
  });
}
