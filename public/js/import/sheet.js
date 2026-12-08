/**
 * A schedule kept in a spreadsheet (.xlsx or CSV), turned into the bundle Projects' import takes
 * (server/import.js), in two steps with the person in between: reading the table, then converting
 * it with the columns they chose. Pure, for a Worker, the page and the tests.
 *
 *   await readTable(bytes, fileName) → { sheets: [{ name, rows, outline?, indent? }] }
 *   headerRowOf(rows) → the row with the column titles
 *   guessPreset(titles), guessMapping(titles, preset) → { field: column index | null }
 *   orderOf(values, preset, fallback) → 'dmy' | 'mdy'
 *   convertSheet(table, { sheet, header, mapping, order, others, fileName, words })
 *     → { bundle: { project, tasks, dependencies }, summary }
 *
 * The rules:
 *
 * - One row per task under a row of column titles, found among the first rows by the titles it
 *   has. Rows above it may name the plan ("Plan name", "Plan ID", as Microsoft Planner writes).
 *   A row without a name is no task. A row whose type is "project" (TeamGantt writes one above its
 *   groups) names the project and is no task, when the sheet has only one.
 * - Columns are matched to fields by their titles, in English and Spanish, or by a preset of the
 *   app that exported the file. The presets' titles come from the apps' help pages and haven't all
 *   been checked against real exports: every column stays the person's choice. The columns no
 *   field takes, and that have something in them, are named in what doesn't come over, unless the
 *   person writes them into the notes.
 * - The tree: from a WBS column (1.2.3), else an outline level column, else a parent column (its id
 *   or its name), else the sheet's own grouping or indents. A group column (Planner's bucket,
 *   Asana's section) makes phases of the rows at the top. Three levels at most (tree.js).
 * - Dates: ISO, or day, month and year in the order the file uses, found from the values (a 13 or
 *   more in the first place: day first; in the second: month first), else from the app that wrote
 *   them (TeamGantt: month first), else from the person's language; with month names in five
 *   languages, a weekday before them, a time after them, or Excel's serial numbers. A start with
 *   a duration and no end ends where that many working days, Monday to Friday, reach.
 * - Predecessors as Gantt apps write them: "3", "3FS+2d", "5SS", "7FF-1 day", the Spanish "3FC",
 *   "5CC", "7CF", and the French, German and Italian codes; separated by commas or semicolons. A
 *   reference is the id column's value, else the WBS, else the row's number under the titles. A
 *   wait in weeks counts 5 days and in months 20, as working time; in percent it is left out.
 * - Progress as 45, 45%, 0.45 or words (not started, in progress, completed); a done column (a date
 *   or yes) makes it 100. A duration of 0 or a yes in the milestone column makes a milestone.
 * - People: names or addresses separated by commas or semicolons, the server taking the first who
 *   is someone of the project; the notes name them all when there are more.
 *
 * `words` are the lines written into notes, in the person's language: { people, outline }, each
 * with its {placeholder}.
 */
import { ImportError, TITLE_MAX, NOTES_MAX, NAME_MAX, DESCRIPTION_MAX, fill, cut, hashOf, addDays, spanDays, lagDays, statusOf, shapeTree, linker, countsOf, endOf, weekday } from './tree.js';
import { isZip, ZipError } from './zip.js';
import { readXlsx, dayOfSerial } from './xlsx.js';
import { readCsv } from './csv.js';

export const SOURCE = 'spreadsheet';

/** The fields a column can be, in the order the page asks for them. */
export const FIELDS = ['name', 'start', 'finish', 'duration', 'progress', 'done', 'milestone', 'predecessors', 'id', 'wbs', 'level', 'parent', 'group', 'assignee', 'priority', 'notes'];

/** The notes' lines when none are given (the page gives them, import.sheet.notes.*). */
export const DEFAULT_WORDS = { people: '{names}', outline: '{path}' };

/** A column title, or a value, as it is compared: lower case, no accents, % and # as words. */
export function norm(text) {
  return String(text ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/%/g, ' pct ').replace(/#|\bn[ºo°]\.?(?=\s|$)/g, ' num ')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

/** Titles each field goes by, in English and Spanish, compared normalised. */
const TITLES = {
  name: ['name', 'task name', 'task', 'title', 'task title', 'summary', 'activity', 'item', 'subject', 'nombre', 'nombre de la tarea', 'tarea', 'titulo', 'actividad', 'asunto', 'resumen'],
  id: ['id', 'task id', 'unique id', 'uid', 'num', 'row id', 'key', 'id de tarea', 'id unico', 'identificador', 'clave'],
  wbs: ['wbs', 'wbs code', 'wbs number', 'outline number', 'edt', 'codigo edt', 'numero de esquema', 'numero esquema', 'esquema'],
  level: ['outline level', 'level', 'indent', 'indent level', 'hierarchy level', 'nivel de esquema', 'nivel', 'nivel de sangria', 'sangria'],
  parent: ['parent', 'parent task', 'parent id', 'parent task id', 'parent name', 'summary task', 'tarea principal', 'tarea padre', 'padre', 'tarea primaria', 'tarea de resumen'],
  group: ['bucket', 'bucket name', 'section', 'section column', 'group', 'phase', 'category', 'list', 'deposito', 'nombre del deposito', 'seccion', 'seccion columna', 'grupo', 'fase', 'categoria', 'lista'],
  start: ['start', 'start date', 'begin', 'begin date', 'start time', 'starts', 'planned start', 'comienzo', 'inicio', 'fecha de inicio', 'fecha inicio', 'fecha de comienzo', 'empieza'],
  finish: ['finish', 'finish date', 'end', 'end date', 'due', 'due date', 'ends', 'planned finish', 'fin', 'fecha de fin', 'fecha fin', 'fecha final', 'vencimiento', 'fecha de vencimiento', 'termina', 'final'],
  duration: ['duration', 'days', 'length', 'duration days', 'duracion', 'dias', 'duracion dias'],
  progress: ['pct complete', 'percent complete', 'pct completed', 'progress', 'pct done', 'completion', 'completion pct', 'pct', 'pct completado', 'porcentaje completado', 'pct completada', 'progreso', 'avance', 'pct de avance'],
  done: ['completed', 'completed at', 'completed date', 'completed on', 'date completed', 'done', 'is completed', 'completion date', 'finished', 'completado', 'completada', 'completado el', 'fecha de finalizacion', 'finalizado', 'hecho', 'hecha'],
  milestone: ['milestone', 'is milestone', 'hito', 'es hito'],
  predecessors: ['predecessors', 'predecessor', 'dependencies', 'dependency', 'depends on', 'blocked by', 'blocked by dependencies', 'predecesoras', 'predecesores', 'predecesora', 'dependencias', 'depende de', 'bloqueado por', 'bloqueada por'],
  assignee: ['assigned to', 'assignee', 'assignee email', 'assignees', 'owner', 'resource names', 'resources', 'resource', 'responsible', 'assigned', 'asignado a', 'asignada a', 'asignado', 'responsable', 'recursos', 'nombres de los recursos', 'propietario'],
  priority: ['priority', 'importance', 'prioridad', 'importancia'],
  notes: ['notes', 'note', 'description', 'comments', 'details', 'notas', 'nota', 'descripcion', 'comentarios', 'detalles'],
};
/** Titles that name a field only when no column names it better: a status for the progress, a type for the milestone. */
const LOOSE = {
  progress: ['status', 'estado', 'state'],
  milestone: ['type', 'tipo', 'task type', 'tipo de tarea'],
  finish: ['deadline', 'fecha limite'],
};

/**
 * The apps whose exports have their own titles: what each field is called in them. Taken from
 * their help pages, not all checked against a real export (the page lets each column be changed).
 */
export const PRESETS = {
  planner: {
    name: ['Task Name'], id: ['Task ID'], group: ['Bucket Name'], progress: ['Progress'], // i18n-exempt: titles
    priority: ['Priority'], assignee: ['Assigned To'], start: ['Start Date'], finish: ['Due Date'], // i18n-exempt: titles
    done: ['Completed Date'], notes: ['Description'], // i18n-exempt: titles
  },
  msproject: {
    name: ['Name', 'Task Name', 'Nombre', 'Nombre de tarea'], id: ['ID', 'Id'], wbs: ['WBS', 'EDT'], // i18n-exempt: titles
    level: ['Outline Level', 'Nivel de esquema'], start: ['Start', 'Comienzo'], finish: ['Finish', 'Fin'], // i18n-exempt: titles
    duration: ['Duration', 'Duración'], progress: ['% Complete', '% completado'], // i18n-exempt: titles
    milestone: ['Milestone', 'Hito'], predecessors: ['Predecessors', 'Predecesoras'], // i18n-exempt: titles
    assignee: ['Resource Names', 'Nombres de los recursos'], notes: ['Notes', 'Notas'], // i18n-exempt: titles
  },
  smartsheet: {
    name: ['Task Name', 'Primary Column'], start: ['Start Date', 'Start'], // i18n-exempt: titles
    finish: ['End Date', 'Finish', 'Due Date'], duration: ['Duration'], predecessors: ['Predecessors'], // i18n-exempt: titles
    progress: ['% Complete', 'Status'], assignee: ['Assigned To'], notes: ['Comments', 'Notes'], // i18n-exempt: titles
  },
  ganttpro: {
    name: ['Task name', 'Name'], wbs: ['Number', 'WBS', '№'], start: ['Start date'], // i18n-exempt: titles
    finish: ['End date', 'Due date'], duration: ['Duration'], progress: ['Progress'], // i18n-exempt: titles
    assignee: ['Assignee', 'Assigned', 'Resources'], priority: ['Priority'], // i18n-exempt: titles
    predecessors: ['Predecessors', 'Dependencies'], notes: ['Description', 'Notes'], // i18n-exempt: titles
  },
  teamgantt: {
    name: ['Name', 'Task Name', 'Title'], wbs: ['WBS', 'Outline'], group: ['Group'], // i18n-exempt: titles
    start: ['Start Date', 'Start'], finish: ['End Date', 'End'], progress: ['Percent Complete', '% Complete'], // i18n-exempt: titles
    assignee: ['Assigned To', 'Resources'], milestone: ['Type'], // i18n-exempt: titles
    predecessors: ['Dependencies', 'Predecessors'], notes: ['Notes', 'Comments'], // i18n-exempt: titles
  },
  asana: {
    name: ['Name'], id: ['Task ID'], group: ['Section/Column'], assignee: ['Assignee Email', 'Assignee'], // i18n-exempt: titles
    start: ['Start Date'], finish: ['Due Date'], done: ['Completed At'], parent: ['Parent task'], // i18n-exempt: titles
    predecessors: ['Blocked By (Dependencies)'], notes: ['Notes'], // i18n-exempt: titles
  },
};
/**
 * The apps whose other titles are any sheet's: a sheet of one's own in Spanish has Microsoft
 * Project's words for name, start, finish and predecessors. They are guessed only when one of
 * these titles, which only they write, is there.
 */
const OWN_SIGNS = {
  msproject: [
    'Outline Level', 'Nivel de esquema', 'Resource Names', 'Nombres de los recursos', // i18n-exempt: titles
    'Task Mode', 'Modo de tarea', 'Active', 'Activo', 'Unique ID', 'Id. único', // i18n-exempt: titles
  ],
};
/** The order of day and month an app writes its dates in, when the dates themselves don't tell. */
const DATE_ORDERS = { teamgantt: 'mdy' };
/** The titles that tell each app's export apart from the others'. */
const SIGNS = {
  planner: [
    'Bucket Name', 'Task ID', 'Assigned To', 'Checklist Items', // i18n-exempt: titles
    'Completed Checklist Items', 'Is Recurring', 'Late', 'Labels', // i18n-exempt: titles
  ],
  msproject: [
    'Outline Level', 'Nivel de esquema', 'Resource Names', 'Nombres de los recursos', // i18n-exempt: titles
    'Predecesoras', 'Comienzo', 'Task Mode', 'Modo de tarea', 'Active', // i18n-exempt: titles
  ],
  smartsheet: ['Primary Column', '% Complete', 'End Date', 'Predecessors', 'Assigned To', 'Comments', 'Duration'], // i18n-exempt: titles
  ganttpro: ['Task name', 'Start date', 'End date', 'Estimation', 'Progress', 'Assignee', 'Number'], // i18n-exempt: titles
  teamgantt: ['Percent Complete', 'Group', 'Type', 'Estimated Hours', 'Actual Hours', 'Color', 'Task Color'], // i18n-exempt: titles
  asana: [
    'Section/Column', 'Assignee Email', 'Parent task', 'Blocked By (Dependencies)', // i18n-exempt: titles
    'Blocking (Dependencies)', 'Completed At', 'Last Modified', // i18n-exempt: titles
  ],
};

/* --------------------------------- reading ----------------------------------- */

/**
 * The table in a file's bytes: an .xlsx's sheets, or a CSV's one. Throws ImportError `old_xls`
 * (an .xls before 2007, or an .xlsx with a password: both are Office's older container),
 * `not_sheet` or `too_many_rows`.
 */
export async function readTable(bytes, fileName = '') {
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) throw new ImportError('old_xls');
  if (isZip(bytes)) {
    try {
      return { sheets: await readXlsx(bytes) };
    } catch (err) {
      throw new ImportError(err.code === 'too_many_rows' ? 'too_many_rows' : err instanceof ZipError && err.code === 'encrypted' ? 'old_xls' : 'not_sheet');
    }
  }
  // Zero bytes in a text without a byte order mark: a file of another kind.
  const head = bytes.subarray(0, 4096);
  const bom = (head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff);
  if (!bom && head.includes(0)) throw new ImportError('not_sheet');
  const { rows } = readCsv(bytes);
  if (rows.length > 100000) throw new ImportError('too_many_rows');
  if (!rows.some((row) => row.some((cell) => cell.trim()))) throw new ImportError('not_sheet');
  return { sheets: [{ name: fileName.replace(/\.[^.]+$/, ''), rows }] };
}

/* ------------------------------ columns and titles --------------------------- */

const presetTitles = Object.fromEntries(Object.entries(PRESETS).map(([key, fields]) => [key,
  Object.fromEntries(Object.entries(fields).map(([field, titles]) => [field, titles.map(norm)]))]));
// Each app by every title it writes: its fields' and the ones that tell it apart.
const ownSigns = Object.fromEntries(Object.entries(OWN_SIGNS).map(([key, titles]) => [key, titles.map(norm)]));
const signs = Object.fromEntries(Object.entries(SIGNS).map(([key, titles]) => [key,
  new Set(titles.concat(Object.values(PRESETS[key]).flat(), OWN_SIGNS[key] ?? []).map(norm))]));
const anyTitle = new Set([...Object.values(TITLES), ...Object.values(LOOSE)].flat()
  .concat(Object.values(PRESETS).flatMap((fields) => Object.values(fields).flat().map(norm))));

/** The row of `rows`, among the first 30, with the most cells that are known titles (the first row with text when none has two). */
export function headerRowOf(rows) {
  let best = -1;
  let score = 1;
  for (let r = 0; r < Math.min(rows.length, 30); r += 1) {
    const known = new Set(rows[r].map(norm).filter((title) => anyTitle.has(title))).size;
    if (known > score) {
      best = r;
      score = known;
    }
  }
  if (best >= 0) return best;
  const first = rows.findIndex((row) => row.some((cell) => cell.trim()));
  return Math.max(0, first);
}

/**
 * The app with most of these titles among the ones it writes, or null when none has three, or two
 * tie. An app with titles of its own (OWN_SIGNS) needs one of them.
 */
export function guessPreset(titles) {
  const here = new Set(titles.map(norm));
  let best = null;
  let score = 2;
  let tie = false;
  for (const [key, set] of Object.entries(signs)) {
    if (ownSigns[key] && !ownSigns[key].some((title) => here.has(title))) continue;
    const n = [...set].filter((title) => here.has(title)).length;
    if (n > score) {
      best = key;
      score = n;
      tie = false;
    } else if (n === score && best) tie = true;
  }
  return tie ? null : best;
}

/** Which column each field is, from the titles: the preset's first, then the usual titles, then the loose ones. */
export function guessMapping(titles, preset = null) {
  const normed = titles.map(norm);
  const mapping = Object.fromEntries(FIELDS.map((field) => [field, null]));
  const taken = new Set();
  const take = (field, candidates) => {
    if (mapping[field] != null) return;
    for (const candidate of candidates) {
      const at = normed.findIndex((title, i) => title && title === candidate && !taken.has(i));
      if (at !== -1) {
        mapping[field] = at;
        taken.add(at);
        return;
      }
    }
  };
  if (preset && presetTitles[preset]) for (const [field, candidates] of Object.entries(presetTitles[preset])) take(field, candidates);
  for (const field of FIELDS) take(field, TITLES[field] ?? []);
  for (const field of FIELDS) take(field, LOOSE[field] ?? []);
  return mapping;
}

/** What the rows above the titles say of the plan: Planner writes "Plan name" and "Plan ID" there. */
export function planOf(rows, header) {
  const plan = { name: null, id: null };
  for (const row of rows.slice(0, header)) {
    const cells = row.map((cell) => cell.trim()).filter(Boolean);
    if (cells.length < 2) continue;
    const label = norm(cells[0]);
    if (['plan name', 'nombre del plan', 'project name', 'nombre del proyecto', 'project', 'proyecto'].includes(label)) plan.name ??= cells[1];
    if (['plan id', 'id del plan', 'id de plan', 'project id', 'id del proyecto'].includes(label)) plan.id ??= cells[1];
  }
  return plan;
}

/* ---------------------------------- values ----------------------------------- */

/** Month names in five languages, and every unambiguous start of them of three letters or more. */
const MONTHS = (() => {
  const names = [
    ['january', 'enero', 'janvier', 'januar', 'janner', 'gennaio'],
    ['february', 'febrero', 'fevrier', 'februar', 'feber', 'febbraio'],
    ['march', 'marzo', 'mars', 'marz'],
    ['april', 'abril', 'avril', 'aprile'],
    ['may', 'mayo', 'mai', 'maggio'],
    ['june', 'junio', 'juin', 'juni', 'giugno'],
    ['july', 'julio', 'juillet', 'juli', 'luglio'],
    ['august', 'agosto', 'aout', 'august'],
    ['september', 'septiembre', 'setiembre', 'septembre', 'settembre', 'sept'],
    ['october', 'octubre', 'octobre', 'oktober', 'ottobre'],
    ['november', 'noviembre', 'novembre'],
    ['december', 'diciembre', 'decembre', 'dezember', 'dicembre'],
  ];
  const seen = new Map();
  names.forEach((list, i) => {
    for (const name of list) {
      for (let n = 3; n <= name.length; n += 1) {
        const start = name.slice(0, n);
        seen.set(start, seen.has(start) && seen.get(start) !== i + 1 ? 0 : i + 1);
      }
    }
  });
  return new Map([...seen].filter(([, month]) => month));
})();

const pad = (n) => String(n).padStart(2, '0');
const yearOf = (text) => {
  const n = Number(text);
  return text.length === 2 ? (n < 70 ? 2000 + n : 1900 + n) : n;
};
/** YYYY-MM-DD when the three make a day of the calendar, else null. */
function dayFrom(year, month, day) {
  if (!(month >= 1 && month <= 12 && day >= 1 && year >= 1900 && year <= 2200)) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCDate() === day ? `${year}-${pad(month)}-${pad(day)}` : null;
}

/** A date's text, cleaned of what doesn't count: the time after it, a weekday before it, "de", commas. */
function cleanDate(text) {
  let s = String(text).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
    .replace(/[t ]\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?\s*(z|[+-]\d{2}:?\d{2}|a\.?\s?m\.?|p\.?\s?m\.?)?$/, '')
    .replace(/\s\d{1,2}\s?(a\.?\s?m\.?|p\.?\s?m\.?)$/, '')
    .replace(/\bde\b|\bdel\b|,|(?<=[a-z])\./g, ' ')
    .replace(/(\d)(st|nd|rd|th|er|o|a)\b/g, '$1')
    .replace(/(\d)\.(?=\s)/g, '$1')
    .replace(/\s+/g, ' ').trim();
  // A weekday before the date: any word before a date of numbers, or a word that isn't a month
  // ("mar" is Tuesday in Spanish, and March).
  const word = /^([a-z]+)\s+(?=\d|[a-z])/.exec(s);
  if (word && (!MONTHS.has(word[1]) || /^\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}$/.test(s.slice(word[0].length)))) s = s.slice(word[0].length);
  return s;
}

/** The first two numbers of each d/m/y-looking value: which order the values say, or null. */
export function dateOrderOf(values) {
  let dayFirst = false;
  let monthFirst = false;
  for (const value of values) {
    const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(cleanDate(value));
    if (!m) continue;
    if (Number(m[1]) > 12) dayFirst = true;
    if (Number(m[2]) > 12) monthFirst = true;
  }
  if (dayFirst === monthFirst) return null;
  return dayFirst ? 'dmy' : 'mdy';
}

/** The order of day and month for these values: theirs, else the order `preset`'s app writes, else `fallback`. */
export function orderOf(values, preset, fallback) {
  return dateOrderOf(values) ?? DATE_ORDERS[preset] ?? fallback;
}

/** A cell's day, YYYY-MM-DD, or null when it has none it can read. `order` is 'dmy' or 'mdy'. */
export function parseDate(value, order = 'dmy') {
  const text = String(value ?? '').trim();
  if (!text) return null;
  if (/^\d{5}(\.\d+)?$/.test(text)) {
    const serial = Number(text);
    return serial >= 20000 && serial <= 80000 ? dayOfSerial(serial) : null;
  }
  const s = cleanDate(text);
  let m = /^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/.exec(s);
  if (m) return dayFrom(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(s);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return order === 'mdy' ? dayFrom(yearOf(m[3]), a, b) : dayFrom(yearOf(m[3]), b, a);
  }
  m = /^(\d{1,2})[\s/-]+([a-z]+)[\s/-]+(\d{2}|\d{4})$/.exec(s);
  if (m && MONTHS.has(m[2])) return dayFrom(yearOf(m[3]), MONTHS.get(m[2]), Number(m[1]));
  m = /^([a-z]+)[\s/-]+(\d{1,2})[\s/-]+(\d{2}|\d{4})$/.exec(s);
  if (m && MONTHS.has(m[1])) return dayFrom(yearOf(m[3]), MONTHS.get(m[1]), Number(m[2]));
  return null;
}

/**
 * Units of time as Gantt apps write them, in days of work: a working week of 5 days, a month of
 * 20, a day of 8 hours. `e` before an English unit is elapsed time, calendar days.
 */
const UNITS = (() => {
  const table = new Map();
  const add = (days, elapsed, ...names) => names.forEach((name) => table.set(name, { days, elapsed }));
  add(1, false, '', 'd', 'dy', 'dys', 'day', 'days', 'dia', 'dias', 'j', 'jour', 'jours', 'jr', 'jrs', 't', 'tag', 'tage', 'g', 'gg', 'giorno', 'giorni');
  add(5, false, 'w', 'wk', 'wks', 'week', 'weeks', 's', 'sem', 'semana', 'semanas', 'semaine', 'semaines', 'wo', 'woche', 'wochen', 'sett', 'settimana', 'settimane');
  add(20, false, 'mo', 'mon', 'mons', 'month', 'months', 'ms', 'mes', 'meses', 'mois', 'monat', 'monate', 'mese', 'mesi');
  add(1 / 8, false, 'h', 'hr', 'hrs', 'hour', 'hours', 'hora', 'horas', 'heure', 'heures', 'std', 'stunde', 'stunden', 'ora', 'ore');
  add(1 / 480, false, 'm', 'min', 'mins', 'minute', 'minutes', 'minuto', 'minutos', 'minuten', 'minuti');
  add(1, true, 'ed', 'eday', 'edays', 'dt');
  add(7, true, 'ew', 'ewk', 'ewks', 'eweek', 'eweeks', 'st');
  add(30, true, 'emo', 'emon', 'emons', 'emonth', 'emonths', 'mst');
  add(1 / 24, true, 'eh', 'ehr', 'ehrs', 'ehour', 'ehours', 'ht');
  return table;
})();

/** An amount of time, "5 days", "5d", "3 semanas", "2w", "5 days?", "4": { days, elapsed }, or null. */
export function parseDuration(value) {
  const s = String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[?~]/g, '').trim();
  const m = /^(\d+(?:[.,]\d+)?)\s*([a-z]*)\.?$/.exec(s);
  if (!m || !UNITS.has(m[2])) return null;
  const unit = UNITS.get(m[2]);
  return { days: Number(m[1].replace(',', '.')) * unit.days, elapsed: unit.elapsed };
}

/** The link codes of five languages: finish to start, start to start, finish to finish, start to finish. */
const LINK_TYPES = {
  fs: 'FS', fc: 'FS', ea: 'FS', fd: 'FS', fi: 'FS',
  ss: 'SS', cc: 'SS', aa: 'SS', dd: 'SS', ii: 'SS',
  ff: 'FF', ee: 'FF',
  sf: 'SF', cf: 'SF', ae: 'SF', df: 'SF', if: 'SF',
};

/**
 * The links of a predecessors cell: "3", "3FS+2d", "5SS; 7FF-1 day", "2FC+50%".
 * → [{ ref, type, lag: { days, elapsed } | null, percent, external }]
 */
export function parseLinks(value) {
  const text = String(value ?? '').trim();
  if (!text) return [];
  return text.split(/[,;\n]+/).map((piece) => piece.trim()).filter(Boolean).map((piece) => {
    const external = /[\\/]/.test(piece) && /[a-z]/i.test(piece.replace(/(fs|ss|ff|sf)/gi, ''));
    const m = /^(.+?)\s*(fs|ss|ff|sf|fc|cc|cf|ea|aa|ee|ae|fd|dd|df|fi|ii|if)?\s*(?:([+-])\s*(\d+(?:[.,]\d+)?)\s*([a-z%]*)\.?)?$/i
      .exec(piece.normalize('NFD').replace(/[̀-ͯ]/g, ''));
    if (!m) return { ref: piece, type: 'FS', lag: null, percent: false, external };
    const [, ref, code, sign, amount, unit] = m;
    const type = code ? LINK_TYPES[code.toLowerCase()] : 'FS';
    let lag = null;
    let percent = false;
    if (amount) {
      if (unit === '%') percent = true;
      else {
        const u = UNITS.get(unit.toLowerCase()) ?? UNITS.get('');
        lag = { days: (sign === '-' ? -1 : 1) * Number(amount.replace(',', '.')) * u.days, elapsed: u.elapsed };
      }
    }
    return { ref: ref.trim(), type, lag, percent, external };
  });
}

/** A type column's words for a row that is the whole project. */
const PROJECT_TYPES = new Set(['project', 'proyecto']);

const TRUE_WORDS = new Set(['yes', 'y', 'true', '1', 'x', 'si', 's', 'verdadero', 'milestone', 'hito', 'oui', 'ja', 'vero']);
const FALSE_WORDS = new Set(['no', 'n', 'false', '0', 'falso', 'non', 'nein', 'falsch', 'none', 'ninguno']);
/** A yes in a cell: yes, true, x, ✓, si (accents aside)… */
export const truthy = (value) => TRUE_WORDS.has(norm(value)) || /^[✓✔☑]$/.test(String(value ?? '').trim());

const PROGRESS_WORDS = new Map([
  ...['completed', 'complete', 'done', 'finished', 'closed', 'completado', 'completada', 'terminado', 'terminada', 'finalizado', 'finalizada', 'hecho', 'hecha', 'cerrado', 'cerrada']
    .map((w) => [w, 100]),
  ...['in progress', 'started', 'doing', 'active', 'en curso', 'en progreso', 'iniciado', 'iniciada', 'en marcha', 'empezado', 'empezada', 'en proceso']
    .map((w) => [w, 50]),
  ...['not started', 'to do', 'todo', 'open', 'pending', 'new', 'sin empezar', 'sin iniciar', 'no iniciado', 'no iniciada', 'pendiente', 'por hacer', 'abierto', 'abierta', 'nuevo', 'nueva']
    .map((w) => [w, 0]),
]);

/** A progress from 0 to 100: "45", "45%", "45,5 %", or a word; `fraction` when the column counts 0 to 1. Null when it can't. */
export function parseProgress(value, fraction = false) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const word = PROGRESS_WORDS.get(norm(text));
  if (word != null) return word;
  const m = /^(\d+(?:[.,]\d+)?)\s*(%)?$/.exec(text);
  if (!m) return null;
  let n = Number(m[1].replace(',', '.'));
  if (!m[2] && fraction) n *= 100;
  return Math.round(Math.min(100, Math.max(0, n)));
}

const PRIORITY_WORDS = new Map([
  ...['urgent', 'urgente', 'critical', 'critica', 'critico', 'highest', 'very high', 'muy alta', 'maxima'].map((w) => [w, 'urgent']),
  ...['important', 'high', 'alta', 'importante', 'elevada'].map((w) => [w, 'high']),
  ...['medium', 'media', 'moderate', 'moderada'].map((w) => [w, 'medium']),
  ...['low', 'baja', 'lowest', 'very low', 'muy baja', 'minima'].map((w) => [w, 'low']),
]);

/** People in a cell: names or addresses split by commas or semicolons, a share in brackets left out. */
function peopleOf(value) {
  return String(value ?? '').split(/[;,\n]+/).map((p) => p.replace(/\[[^\]]*\]/g, '').trim()).filter(Boolean)
    .map((p) => (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p) ? { name: null, email: p } : { name: p, email: null }));
}

/** A spreadsheet column's letter: A, B… Z, AA. */
export function letterOf(index) {
  let n = index + 1;
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/* -------------------------------- converting --------------------------------- */

/** A ref the server takes ([\w-]{1,64}) from a value, or a hash of it. */
const refOf = (value, prefix) => (/^[\w-]{1,64}$/.test(value) ? value : `${prefix}${hashOf(value).slice(2)}`);

/**
 * The bundle of one sheet of `table` with the person's choices, and its summary: what comes
 * (counts), what is good to know (warnings) and what doesn't come (lost).
 *
 * `sheet` is the sheet's index, `header` the row with the titles, `mapping` each field's column (or
 * null), `order` 'dmy' or 'mdy' for dates like 03/04/2027, `others` true to write the columns that
 * aren't fields into the notes.
 */
export function convertSheet(table, { sheet = 0, header = null, mapping, order = 'dmy', others = false, fileName = '', words = DEFAULT_WORDS } = {}) {
  const say = { ...DEFAULT_WORDS, ...words };
  const page = table.sheets[sheet];
  if (!page) throw new ImportError('not_sheet');
  const top = header ?? headerRowOf(page.rows);
  const titles = page.rows[top] ?? [];
  const col = (field) => (mapping[field] == null ? null : mapping[field]);
  const cell = (row, field) => {
    const at = col(field);
    return at == null ? '' : String(page.rows[row]?.[at] ?? '').trim();
  };

  const warn = {
    links_moved: 0, lag_rounded: 0, lag_working: 0, people_collapsed: 0, levels_flattened: 0, calendar_days: 0,
    custom_noted: 0, end_from_duration: 0, dates_unread: 0,
  };
  const lost = { links_dropped: 0, lag_percent: 0, cross_project: 0 };

  // A progress column of 0 to 1 counts fractions: no value over 1, and one between 0 and 1.
  const progressValues = [];
  for (let r = top + 1; r < page.rows.length; r += 1) {
    const n = Number(cell(r, 'progress').replace(',', '.'));
    if (cell(r, 'progress') && Number.isFinite(n)) progressValues.push(n);
  }
  const fraction = progressValues.length > 0 && progressValues.every((n) => n <= 1) && progressValues.some((n) => n > 0 && n < 1);

  /* ---------------------------------- rows ----------------------------------- */

  const rows = [];
  for (let r = top + 1; r < page.rows.length; r += 1) {
    const title = cell(r, 'name');
    if (!title) continue;
    rows.push({ r, number: r - top, title, parent: null });
  }
  // A row of type "project" is the project itself (TeamGantt writes it above its groups, WBS 1): its
  // name and notes are the project's, and it is no phase, so the groups and subgroups under it keep
  // their levels. A sheet of several projects keeps each one as a phase.
  const projectRows = rows.filter((row) => PROJECT_TYPES.has(norm(cell(row.r, 'milestone'))));
  const whole = projectRows.length === 1 ? projectRows[0] : null;
  if (whole) rows.splice(rows.indexOf(whole), 1);

  // The tree, from the first column that has it.
  const byWbs = new Map();
  if (col('wbs') != null) for (const row of rows) if (cell(row.r, 'wbs')) byWbs.set(cell(row.r, 'wbs').replace(/\.$/, ''), row);
  const ids = new Map();
  if (col('id') != null) for (const row of rows) if (cell(row.r, 'id') && !ids.has(cell(row.r, 'id'))) ids.set(cell(row.r, 'id'), row);
  const byTitle = new Map();
  for (const row of rows) byTitle.set(row.title, byTitle.has(row.title) ? null : row);

  const dotted = col('wbs') != null && rows.some((row) => cell(row.r, 'wbs').includes('.'));
  const levels = col('level') != null && rows.some((row) => /^\d+$/.test(cell(row.r, 'level')));
  if (dotted) {
    for (const row of rows) {
      const parts = cell(row.r, 'wbs').replace(/\.$/, '').split('.');
      for (let n = parts.length - 1; n > 0 && !row.parent; n -= 1) {
        const parent = byWbs.get(parts.slice(0, n).join('.'));
        if (parent && parent !== row) row.parent = parent;
      }
    }
  } else if (levels || (col('parent') == null && (page.outline?.some(Boolean) || page.indent?.some((cells) => cells[col('name')])))) {
    const depth = levels
      ? (row) => (/^\d+$/.test(cell(row.r, 'level')) ? Number(cell(row.r, 'level')) : null)
      : page.outline?.some(Boolean) ? (row) => page.outline[row.r] + 1 : (row) => (page.indent[row.r]?.[col('name')] ?? 0) + 1;
    const lowest = Math.min(...rows.map((row) => depth(row) ?? Infinity));
    const stack = [];
    for (const row of rows) {
      const level = (depth(row) ?? lowest) - lowest + 1;
      while (stack.length && stack.at(-1).level >= level) stack.pop();
      row.parent = stack.at(-1)?.row ?? null;
      stack.push({ row, level });
    }
  } else if (col('parent') != null) {
    for (const row of rows) {
      const value = cell(row.r, 'parent');
      if (!value) continue;
      const parent = ids.get(value) ?? byTitle.get(value) ?? null;
      // A parent that is its own descendant would close a loop: the row stays at the top.
      let up = parent;
      while (up && up !== row) up = up.parent;
      if (parent && up !== row) row.parent = parent;
    }
  }

  // A group column makes phases of what is at the top.
  const groups = new Map();
  if (col('group') != null) {
    for (const row of rows) {
      const name = cell(row.r, 'group');
      if (row.parent || !name) continue;
      if (!groups.has(name)) groups.set(name, { r: null, number: null, title: name, parent: null, group: true });
      row.parent = groups.get(name);
    }
  }

  // Parents before what is in them, each group where its first task was.
  const kids = new Map();
  const roots = [];
  const placedGroups = new Set();
  for (const row of rows) {
    if (row.parent?.group && !placedGroups.has(row.parent)) {
      placedGroups.add(row.parent);
      roots.push(row.parent);
    }
    if (row.parent) {
      if (!kids.has(row.parent)) kids.set(row.parent, []);
      kids.get(row.parent).push(row);
    } else roots.push(row);
  }
  const ordered = [];
  (function walk(list) {
    for (const row of list) {
      ordered.push(row);
      walk(kids.get(row) ?? []);
    }
  }(roots));

  // Refs: the id column's value, else the row's place in the tree by names, which a newer copy of the sheet keeps.
  const used = new Set();
  const pathOf = (row) => (row.parent ? `${pathOf(row.parent)}\u0001${row.title}` : row.title);
  for (const row of ordered) {
    let ref = row.group ? `g${hashOf(`group|${row.title}`).slice(2)}` : cell(row.r, 'id') ? refOf(cell(row.r, 'id'), 'i') : `t${hashOf(pathOf(row)).slice(2)}`;
    for (let n = 2; used.has(ref); n += 1) ref = `${ref.slice(0, 60)}-${n}`;
    used.add(ref);
    row.ref = ref;
  }
  shapeTree(ordered);

  /* --------------------------------- tasks ----------------------------------- */

  const people = new Set();
  const fieldColumns = new Set(FIELDS.map(col).filter((at) => at != null));
  const spare = titles.map((title, at) => ({ title: String(title).trim(), at })).filter(({ title, at }) => title && !fieldColumns.has(at));
  const otherColumns = others ? spare : [];
  // The columns that don't come over: no field takes them, a task has something in them, and the
  // person didn't ask for them in the notes.
  const unused = others ? [] : spare.filter(({ at }) => rows.some((row) => String(page.rows[row.r]?.[at] ?? '').trim())).map(({ title }) => title);
  const tasks = [];
  for (const row of ordered) {
    if (row.group) {
      row.start = null;
      row.end = null;
      tasks.push({
        ref: row.ref, parent_ref: null, title: cut(row.title, TITLE_MAX), notes: null, start_date: null, end_date: null,
        progress: 0, is_milestone: false, status: 'todo', priority: 'none',
      });
      continue;
    }
    const startText = cell(row.r, 'start');
    const finishText = cell(row.r, 'finish');
    let start = parseDate(startText, order);
    let end = parseDate(finishText, order);
    if ((startText && !start) || (finishText && !end)) warn.dates_unread += 1;
    const duration = parseDuration(cell(row.r, 'duration'));
    const milestone = truthy(cell(row.r, 'milestone')) || (duration?.days === 0 && !row.kids.length && Boolean(start || end));
    if (milestone) {
      start ??= end;
      end = start;
    } else if (duration && duration.days > 0 && !row.kids.length && (start ? !end : end)) {
      const days = Math.max(1, Math.ceil(duration.days - 1e-9));
      const working = duration.elapsed ? () => true : weekday;
      if (start) end = endOf(start, days, working);
      else {
        // Back from the end: the first day that many working days before it.
        let day = end;
        for (let counted = working(day) ? 1 : 0; counted < days; ) {
          day = addDays(day, -1);
          if (working(day)) counted += 1;
        }
        start = day;
      }
      warn.end_from_duration += 1;
    }
    if (start && end && end < start) [start, end] = [end, start];
    if (!milestone && !row.kids.length && start && end && duration && !duration.elapsed && duration.days > 0
      && spanDays(start, end) > Math.ceil(duration.days - 1e-9)) warn.calendar_days += 1;
    row.start = start;
    row.end = end;
    if (row.dissolved) {
      warn.levels_flattened += 1;
      continue;
    }

    const doneText = cell(row.r, 'done');
    const finished = Boolean(doneText) && !FALSE_WORDS.has(norm(doneText))
      && (truthy(doneText) || PROGRESS_WORDS.get(norm(doneText)) === 100 || Boolean(parseDate(doneText, order)));
    const progress = finished ? 100 : parseProgress(cell(row.r, 'progress'), fraction) ?? 0;

    const notes = [];
    if (cell(row.r, 'notes')) notes.push(cell(row.r, 'notes').replace(/\r\n?/g, '\n'));
    if (row.path.length) notes.push(fill(say.outline, { path: row.path.map((p) => p.title).join(' › ') }));
    const extra = otherColumns.map(({ title, at }) => [title, String(page.rows[row.r]?.[at] ?? '').trim().replace(/\r\n?/g, '\n')]).filter(([, value]) => value);
    if (extra.length) {
      notes.push(extra.map(([title, value]) => `${title}: ${value}`).join('\n'));
      warn.custom_noted += extra.length;
    }

    const task = {
      ref: row.ref,
      parent_ref: row.home?.ref ?? null,
      title: cut(row.title, TITLE_MAX),
      notes: notes.length ? cut(notes.join('\n\n'), NOTES_MAX) : null,
      start_date: start,
      end_date: end,
      progress,
      is_milestone: milestone,
      status: statusOf(progress),
      priority: PRIORITY_WORDS.get(norm(cell(row.r, 'priority'))) ?? 'none',
    };
    const whom = peopleOf(cell(row.r, 'assignee'));
    if (whom.length) {
      for (const p of whom) people.add((p.email ?? p.name).toLowerCase());
      if (whom.length > 1) warn.people_collapsed += 1;
      task.resources = whom.slice(0, 20);
      task.people_note = fill(say.people, { names: whom.map((p) => p.name ?? p.email).join(', ') });
    }
    tasks.push(task);
  }

  /* --------------------------------- links ----------------------------------- */

  const byNumber = new Map(rows.map((row) => [String(row.number), row]));
  const find = (ref) => {
    if (col('id') != null) return ids.get(ref) ?? null;
    if (col('wbs') != null) return byWbs.get(ref.replace(/\.$/, '')) ?? null;
    return byNumber.get(ref) ?? null;
  };
  const links = [];
  const place = linker();
  for (const row of ordered) {
    if (row.group || row.dissolved) continue;
    for (const link of parseLinks(cell(row.r, 'predecessors'))) {
      if (link.external) {
        lost.cross_project += 1;
        continue;
      }
      if (link.percent) lost.lag_percent += 1;
      const before = find(link.ref);
      const placed = before ? place(before, row) : null;
      if (!placed) {
        lost.links_dropped += 1;
        continue;
      }
      const days = link.lag?.days ?? 0;
      const lag = lagDays(days);
      if (lag !== days) warn.lag_rounded += 1;
      if (lag && !link.lag.elapsed) warn.lag_working += 1;
      if (placed.moved) warn.links_moved += 1;
      links.push({ predecessor_ref: placed.pre.ref, successor_ref: placed.suc.ref, type: link.type, lag_days: lag });
    }
  }

  /* ------------------------------- the project ------------------------------- */

  const plan = planOf(page.rows, top);
  const base = fileName.replace(/\.[^.]+$/, '').trim();
  const sheetName = table.sheets.length > 1 ? page.name : '';
  const own = plan.name ?? whole?.title ?? null;
  const name = own ?? (base || page.name || 'Spreadsheet');
  const about = whole ? cell(whole.r, 'notes').replace(/\r\n?/g, '\n') : '';
  const starts = ordered.map((row) => row.start).filter(Boolean).sort();
  const ends = ordered.map((row) => row.end).filter(Boolean).sort();
  const bundle = {
    project: {
      ref: hashOf(plan.id ? `sheet|plan|${plan.id}` : `sheet|${base}|${sheetName}`),
      name: cut(sheetName && !own ? `${name} · ${sheetName}` : name, NAME_MAX),
      description: about ? cut(about, DESCRIPTION_MAX) : null,
      start_date: starts[0] ?? null,
      end_date: ends.at(-1) ?? null,
    },
    tasks,
    dependencies: links,
  };
  return {
    bundle,
    summary: { counts: countsOf(tasks, links, people.size), warnings: warn, lost, unused },
  };
}
