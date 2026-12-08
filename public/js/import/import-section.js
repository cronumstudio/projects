/**
 * Settings › Bring from other apps: a project from another Gantt app, one block per kind of file.
 *
 * - `ms-project`: Microsoft Project XML (MSPDI), which Project, ProjectLibre, GanttProject,
 *   Smartsheet and GanttPRO write (mspdi.js). Microsoft retired Project Online on 30 September
 *   2026, and its people are looking for where to go.
 * - `ganttproject`: GanttProject's own .gan file (gan.js), with its working calendar and who is
 *   responsible for each task.
 * - `spreadsheet`: an Excel (.xlsx) or CSV file with one row per task (sheet.js), as Microsoft
 *   Planner, Microsoft Project, Smartsheet, GanttPRO, TeamGantt and Asana export them, or one's own.
 *
 * In four steps, each drawn whole in the block:
 *
 * 1. How to get the file from each app, and the button that picks it.
 * 2. The file read and converted away from the page (convert-worker.js), then what the server
 *    would do with it (POST /api/import with `dry_run`, server/import.js): a new project or the one
 *    an earlier import of the same file made, what is new, and whether the plan has room. A
 *    spreadsheet is read first, and converted once the person has said which column is which
 *    (mapping.js); its preview has the way back to the columns.
 * 3. The preview: what comes, what is good to know (links moved, waits rounded, people collapsed,
 *    calendar days) and what doesn't come over (calendars, baselines, costs…). Then the import, in
 *    pieces small enough for one request each (the server reads a body of at most 1 MB).
 * 4. What arrived, and the way to the project. Bringing a newer file of the same project later
 *    adds only its new tasks.
 */
import { el, clear } from '../../suite/dom.js';
import { t, listFormat } from '../../suite/i18n.js';
import { API, errorMessage } from '../api.js';
import { piecesOf } from './pieces.js';

/** The largest file read: far over any real schedule's XML, under what a phone's memory takes. */
const MAX_FILE_BYTES = 50 * 1024 * 1024;

/**
 * What changes from one kind of file to another: the files the button offers, the texts, the lines
 * the converter writes into notes, which error says what, and whether the file is a table whose
 * columns the person matches first.
 */
export const SOURCES = {
  'ms-project': {
    accept: '.xml,application/xml,text/xml',
    text: 'settings.import.msProject.text',
    choose: 'settings.import.msProject.choose',
    how: ['project', 'projectLibre', 'ganttProject', 'smartsheet', 'ganttPro', 'withoutProject'].map((app) => `settings.import.how.${app}`),
    howTitle: 'settings.import.how.title',
    people: 'import.people',
    words: () => ({
      people: t('import.notes.people'),
      deadline: t('import.notes.deadline'),
      link: t('import.notes.link'),
      outline: t('import.notes.outline'),
    }),
    error: (code) => (code === 'not_mspdi' ? 'import.errors.not_mspdi' : 'import.errors.not_xml'),
  },
  ganttproject: {
    accept: '.gan,application/xml,text/xml',
    text: 'settings.import.gan.text',
    choose: 'settings.import.gan.choose',
    how: ['settings.import.gan.how'],
    people: 'import.gan.people',
    words: () => ({
      people: t('import.gan.notes.people'),
      link: t('import.notes.link'),
      outline: t('import.gan.notes.outline'),
    }),
    error: () => 'import.errors.not_gan',
  },
  spreadsheet: {
    accept: '.xlsx,.csv,.tsv,.txt,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    text: 'settings.import.sheet.text',
    choose: 'settings.import.sheet.choose',
    how: ['planner', 'msProject', 'smartsheet', 'ganttPro', 'teamGantt', 'asana', 'own'].map((app) => `settings.import.sheet.how.${app}`),
    howTitle: 'settings.import.sheet.howTitle',
    people: 'import.people',
    words: () => ({
      people: t('import.sheet.notes.people'),
      outline: t('import.sheet.notes.outline'),
    }),
    error: (code) => ({ old_xls: 'import.errors.old_xls', too_many_rows: 'import.errors.too_many_rows' }[code] ?? 'import.errors.not_sheet'),
    table: true,
  },
};

const hint = (text) => el('p', { class: 'kit-hint', text });
const text = (value) => el('p', { text: value });
const button = (label, onClick, kind = 'primary') => el('button', {
  type: 'button', class: `kit-btn kit-btn--small${kind ? ` kit-btn--${kind}` : ''}`, text: label, onClick,
});
const list = (items) => el('ul', { class: 'import-list' }, ...items.map((item) => el('li', { text: item })));

/** An id for this run, as the server takes one (`[\w-]{8,64}`). */
const runId = () => (crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);

/** The file converted (or a spreadsheet read), in a Worker when the browser has them, else here. */
async function convert(source, file) {
  const words = SOURCES[source].words();
  try {
    const worker = new Worker(new URL('./convert-worker.js', import.meta.url), { type: 'module' });
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => {
        worker.terminate();
        if (data.ok) resolve(data.result);
        else reject(Object.assign(new Error(data.code), { code: data.code }));
      };
      worker.onerror = (event) => {
        event.preventDefault?.();
        worker.terminate();
        reject(Object.assign(new Error('worker'), { code: 'worker' }));
      };
      worker.postMessage({ source, file, words });
    });
  } catch (err) {
    if (err.code !== 'worker' && !(err instanceof TypeError) && err.name !== 'SecurityError') throw err;
    const { CONVERTERS } = await import('./converters.js');
    return CONVERTERS[source](file, { fileName: file.name, words });
  }
}

/** What the server would do with every piece, added up: the first says where it goes and the room. */
async function dryRun(pieces) {
  const answers = [];
  for (const piece of pieces) answers.push(await API.importProject({ ...piece, dry_run: true }));
  const [first] = answers;
  const sum = (pick) => answers.reduce((n, answer) => n + (pick(answer) ?? 0), 0);
  return {
    project: first.project,
    limits: first.limits,
    tasks: sum((a) => a.counts.tasks),
    phases: sum((a) => a.counts.phases),
    skipped: sum((a) => a.skipped.tasks),
    assigned: sum((a) => a.counts.assigned),
  };
}

/** The refs of a bundle's phases: the tasks something hangs from. */
const phaseRefs = (bundle) => new Set(bundle.tasks.map((task) => task.parent_ref).filter(Boolean));

const SAY_WARNINGS = [
  'calendar_days', 'end_from_duration', 'dates_unread', 'links_moved', 'lag_working', 'lag_rounded', 'people_collapsed',
  'levels_flattened', 'milestone_duration', 'custom_noted',
];
const SAY_LOST = ['calendars', 'baselines', 'costs', 'constraints', 'custom_fields', 'deadlines', 'material', 'inactive', 'vacations', 'cross_project', 'lag_percent', 'links_dropped'];

/**
 * What the file has, saying only what it has: "40 tasks.", "22 tasks in 4 phases, with 1 milestone
 * and 6 dependencies.", never "in 0 phases, with 0 milestones". The phases aren't among the tasks.
 */
function foundIn(counts) {
  const tasks = t('import.n.tasks', { n: counts.tasks - counts.phases });
  const phases = counts.phases ? t('import.n.phases', { n: counts.phases }) : null;
  const extras = [
    counts.milestones ? t('import.n.milestones', { n: counts.milestones }) : null,
    counts.dependencies ? t('import.n.links', { n: counts.dependencies }) : null,
  ].filter(Boolean);
  const key = extras.length ? (phases ? 'import.found' : 'import.foundNoPhases') : (phases ? 'import.foundPhases' : 'import.foundTasks');
  return t(key, { tasks, phases, extras: listFormat({ type: 'conjunction' }).format(extras) });
}

/** The sentences of the counts that aren't zero, under `prefix`. */
const said = (prefix, keys, counts) => keys.filter((key) => counts[key] > 0).map((key) => t(`${prefix}.${key}`, { n: counts[key] }));

/** The most columns named one by one in what doesn't come over; the rest are counted. */
const COLUMNS_NAMED = 8;

/** A spreadsheet's columns that don't come over, by their titles: "Columns no field takes: Cost and Owner." */
function unusedColumns(titles = []) {
  if (!titles.length) return null;
  const named = titles.slice(0, COLUMNS_NAMED);
  const rest = titles.length - named.length;
  const names = listFormat({ type: 'conjunction' }).format(rest ? [...named, t('import.lost.moreColumns', { n: rest })] : named);
  return t('import.lost.columns', { n: titles.length, names });
}

/**
 * The block of one kind of file (SOURCES). `close` closes Settings, to open the project that came
 * in; `open` opens it (store.js openProject).
 */
export function importSection({ close, open, source = 'ms-project' }) {
  const kind = SOURCES[source];
  const body = el('div', { class: 'kit-stack import-section' });
  const input = el('input', { type: 'file', accept: kind.accept, class: 'import-file', hidden: true });

  const show = (...nodes) => {
    clear(body);
    body.append(...nodes.flat().filter(Boolean));
  };
  const fail = (message) => show(el('p', { class: 'kit-hint import-error', role: 'alert', text: message }), start());

  /** Step 1: what to bring and how to get it. */
  function start() {
    return [
      el('div', { class: 'kit-row' }, button(t(kind.choose), () => input.click())),
      kind.how.length > 1
        ? el('details', { class: 'import-how' },
          el('summary', { text: t(kind.howTitle) }),
          list(kind.how.map((key) => t(key))))
        : hint(t(kind.how[0])),
    ];
  }

  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      fail(t('import.errors.too_big'));
      return;
    }
    show(hint(t('import.reading')));
    let converted;
    try {
      converted = await convert(source, file);
    } catch (err) {
      fail(t(kind.error(err.code)));
      return;
    }
    if (kind.table) columns(converted, file.name, null);
    else check(converted, null);
  });

  /** A spreadsheet's step between reading and the preview: which column is which (mapping.js). */
  async function columns(table, fileName, choices) {
    const [{ mappingStep }, { convertSheet }] = await Promise.all([import('./mapping.js'), import('./sheet.js')]);
    show(mappingStep({
      table,
      fileName,
      choices,
      onAnother: () => input.click(),
      onReady: (chosen) => {
        let converted;
        try {
          converted = convertSheet(table, { ...chosen, fileName, words: kind.words() });
        } catch (err) {
          fail(t(kind.error(err.code)));
          return;
        }
        check(converted, () => columns(table, fileName, chosen));
      },
    }));
  }

  /** What the server would do with the converted file, then the preview. `back` returns to the columns. */
  async function check(converted, back) {
    if (!converted.bundle.tasks.length) {
      show(el('p', { class: 'kit-hint import-error', role: 'alert', text: t('import.errors.empty') }),
        back ? el('div', { class: 'kit-row' }, button(t('import.sheet.back'), back, null)) : start());
      return;
    }
    show(hint(t('import.checking')));
    const importId = runId();
    const pieces = piecesOf(converted.bundle, importId, { source });
    let plan;
    try {
      plan = await dryRun(pieces);
    } catch (err) {
      fail(errorMessage(err));
      return;
    }
    preview(converted, pieces, plan, back);
  }

  /** Step 3: what comes, what is good to know, what doesn't, and the button. */
  function preview({ bundle, summary }, pieces, plan, back) {
    const { counts, warnings, lost } = summary;
    const name = plan.project.name;
    const nothing = !plan.project.created && !plan.tasks;
    // Tasks without the phases, as the file's count says them; a count of phases alone stays whole.
    const fresh = plan.tasks - plan.phases || plan.tasks;
    const kept = Math.max(0, counts.tasks - counts.phases - fresh) || plan.skipped;
    const where = plan.project.created
      ? t('import.whereNew', { name })
      : nothing ? t('import.nothingNew')
        : t('import.whereExisting', { name, tasks: t('import.n.tasks', { n: fresh }) });
    const good = said('import.warnings', SAY_WARNINGS, warnings);
    if (counts.people) good.push(t(kind.people));
    const gone = said('import.lost', SAY_LOST, lost);
    const columns = unusedColumns(summary.unused);
    if (columns) gone.push(columns);
    const room = plan.limits ? t('import.planLimit', { limit: plan.limits.limit, current: plan.limits.current }) : null;
    show(
      el('h4', { class: 'import-title', text: bundle.project.name }),
      text(foundIn(counts)),
      text(where),
      plan.skipped ? hint(t('import.alreadyHere', { n: kept })) : null,
      good.length ? [el('h4', { text: t('import.warnings.title') }), list(good)] : null,
      [el('h4', { text: t('import.lost.title') }), gone.length ? list(gone) : hint(t('import.lost.none'))],
      room ? el('p', { class: 'kit-hint import-error', role: 'alert', text: room }) : null,
      el('div', { class: 'kit-row' },
        room || nothing ? null : button(t('import.import'), () => bring(bundle, pieces)),
        back ? button(t('import.sheet.back'), back, null) : null,
        button(t('import.another'), () => input.click(), null)),
    );
  }

  /** Step 4: the pieces one after the other, then what arrived. */
  async function bring(bundle, pieces) {
    let project = null;
    let tasks = 0;
    let made = 0;
    let links = 0;
    const phases = phaseRefs(bundle);
    try {
      for (const [i, piece] of pieces.entries()) {
        show(hint(t('import.importing', { name: bundle.project.name })),
          pieces.length > 1 ? hint(t('import.progress', { done: i, total: pieces.length })) : null);
        const answer = await API.importProject(piece);
        project ??= answer.project;
        made += answer.counts.tasks;
        tasks += (answer.tasks ?? []).filter((task) => !phases.has(task.ref)).length;
        links += answer.counts.dependencies;
      }
      // The tasks that arrived, without the phases; only phases, said as they are.
      tasks ||= made;
    } catch (err) {
      fail(errorMessage(err));
      return;
    }
    show(
      text(project.created
        ? t('import.done', { name: project.name, tasks: t('import.n.tasks', { n: tasks }), links: t('import.n.links', { n: links }) })
        : t('import.doneExisting', { name: project.name, tasks: t('import.n.tasks', { n: tasks }) })),
      hint(t('import.again')),
      el('div', { class: 'kit-row' },
        button(t('import.open'), () => {
          close?.();
          open(project.id);
        }),
        button(t('import.another'), () => input.click(), null)),
    );
  }

  show(text(t(kind.text)), start());
  return [body, input];
}
