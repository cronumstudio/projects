/**
 * Microsoft Project's XML (MSPDI, "Save as XML"), turned into the bundle Projects' import takes
 * (server/import.js), with what came over and what didn't. ProjectLibre, GanttProject, Smartsheet
 * and GanttPRO write the same format. Pure: no DOM, no clock, no network, so it runs in a Worker
 * (convert-worker.js) and in the tests against files worked out by hand.
 *
 *   convertMspdi(text, { fileName, words }) → { bundle: { project, tasks, dependencies }, summary }
 *
 * The rules, from Microsoft's schema (Project XML Data Interchange) and the traps it has:
 *
 * - Tasks come in their order (ID), the project's own summary (UID 0), blank rows (IsNull) and
 *   inactive tasks (Active 0) left out. The hierarchy is OutlineLevel (or the depth of
 *   OutlineNumber): a task with tasks under it is a phase, three levels at most (tree.js).
 * - Start and Finish are taken as they are, their day alone: Projects has no working calendar and
 *   nothing is rescheduled on import. A Finish at or before the day's start time (08:00 by
 *   default, DefaultStartTime) ends the day before. A milestone takes one day, its start.
 * - Duration (PT…H…M…S) is working time: it is only compared with the calendar days, to warn that
 *   durations now count every day.
 * - PredecessorLink is on the successor. Type 0=FF, 1=FS (the default), 2=SF, 3=SS. LinkLag is in
 *   tenths of a minute of working time, whatever LagFormat shows: days = LinkLag / 10 /
 *   MinutesPerDay (480 by default), or / 1440 when LagFormat is elapsed; rounded to whole days. A
 *   lag in percent is left out. Links between projects are left out.
 * - A link that touches a phase goes to one of its tasks, or is left out when it can't (tree.js).
 * - Several people on a task collapse to one: their assignments by work, most first, the server
 *   picking the first who is someone of the project; when they don't all fit in that one, their
 *   names go in the notes. Material and cost resources are no one.
 * - Calendars, baselines, costs, constraints and custom fields are counted as lost.
 *
 * `words` are the lines written into notes, in the person's language: { people, deadline, link,
 * outline }, each with its {placeholder}.
 */
import { parseXml, child, childrenOf, textOf } from './xml.js';
import {
  ImportError, TITLE_MAX, NOTES_MAX, NAME_MAX, DESCRIPTION_MAX, fill, cut, int, hashOf, addDays, spanDays,
  lagDays, statusOf, shapeTree, linker, countsOf,
} from './tree.js';

export const SOURCE = 'ms-project';

/** An MSPDI file names this namespace on its root. */
const NAMESPACE = 'http://schemas.microsoft.com/project';

const TYPES = { 0: 'FF', 1: 'FS', 2: 'SF', 3: 'SS' };
/** Duration and lag formats that are elapsed (24 h a day, every day): e+unit and their estimated twins. */
const ELAPSED = new Set([4, 6, 8, 10, 12, 20, 36, 38, 40, 42, 44, 52]);
/** Formats that are a percentage of the predecessor's duration. */
const PERCENT = new Set([19, 20, 51, 52]);
/** Assignments to nobody: Project writes one for each task without a resource. */
const NO_RESOURCE = '-65535';

/** The notes' lines when none are given: what they carry, with no words (the page gives them, import.notes.*). */
export const DEFAULT_WORDS = { people: '{names}', deadline: '{date}', link: '{url}', outline: '{path}' };

export class MspdiError extends ImportError {
  constructor(code) {
    super(code);
    this.name = 'MspdiError';
  }
}

const yes = (value) => value === '1' || value === 'true';

/** Hours of an xsd:duration as Project writes it (PT40H0M0S, P2DT4H…); 0 for none. */
export function hoursOf(value) {
  const m = /^-?P(?:(\d+(?:\.\d+)?)Y)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(value ?? '');
  if (!m) return 0;
  const [, y, mo, d, h, mi, s] = m.map((part) => Number(part ?? 0));
  return (y * 365 + mo * 30 + d) * 24 + h + mi / 60 + s / 3600;
}

/** The day and the time of one of Project's local dateTimes (2026-03-02T08:00:00), or null. */
function moment(value) {
  const m = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2})(?::(\d{2}))?)?/.exec(value ?? '');
  return m ? { day: m[1], time: `${m[2] ?? '00:00'}:${m[3] ?? '00'}` } : null;
}

/**
 * A task's days as Projects keeps them: the start's day; the finish's, or the day before when it
 * ends at or before the working day starts (a task ending «at 08:00» ended the evening before).
 */
function daysOf(startValue, finishValue, dayStart) {
  const start = moment(startValue);
  const finish = moment(finishValue);
  if (!start && !finish) return { start: null, end: null };
  let end = finish?.day ?? null;
  if (finish && start && finish.day > start.day && finish.time <= dayStart) end = addDays(finish.day, -1);
  const first = start?.day ?? end;
  if (end && first && end < first) end = first;
  return { start: first, end: end ?? first };
}

/** MSPDI's priority, 0 to 1000 with 500 the default, in Projects' words. */
function priorityOf(value) {
  const n = int(value, 500);
  if (n >= 800) return 'urgent';
  if (n > 500) return 'high';
  if (n < 500) return 'low';
  return 'none';
}

/**
 * The bundle of an MSPDI file, and its summary: what comes (counts) and what doesn't (lost), each
 * a count the preview turns into a sentence. Throws MspdiError `not_xml` or `not_mspdi`.
 */
export function convertMspdi(text, { fileName = '', words = DEFAULT_WORDS } = {}) {
  let root;
  try {
    root = parseXml(text);
  } catch {
    throw new MspdiError('not_xml');
  }
  const namespace = root.attrs.xmlns ?? '';
  if (root.name !== 'Project' || (namespace && !namespace.startsWith(NAMESPACE)) || !child(root, 'Tasks')) {
    throw new MspdiError('not_mspdi');
  }
  const say = { ...DEFAULT_WORDS, ...words };
  const minutesPerDay = int(textOf(root, 'MinutesPerDay'), 480) || 480;
  const dayStart = (textOf(root, 'DefaultStartTime') ?? '08:00:00').slice(0, 8).padEnd(8, ':00');

  const lost = {
    // The base calendars only: Project gives each resource a calendar of its own as well, and a
    // file of 40 people would otherwise say 43 calendars where its planner made 3.
    calendars: childrenOf(child(root, 'Calendars'), 'Calendar').filter((cal) => textOf(cal, 'IsBaseCalendar') !== '0').length,
    baselines: 0, costs: 0, constraints: 0, custom_fields: 0, inactive: 0, deadlines: 0,
    material: 0, cross_project: 0, lag_percent: 0, links_dropped: 0,
  };
  const warn = {
    links_moved: 0, lag_rounded: 0, lag_working: 0, people_collapsed: 0, levels_flattened: 0,
    milestone_duration: 0, calendar_days: 0,
  };

  /* ------------------------------ resources -------------------------------- */

  const resources = new Map();
  for (const r of childrenOf(child(root, 'Resources'), 'Resource')) {
    const uid = textOf(r, 'UID');
    if (uid == null || uid === '0' || yes(textOf(r, 'IsNull'))) continue;
    const type = int(textOf(r, 'Type'), 1);
    resources.set(uid, { name: textOf(r, 'Name'), email: textOf(r, 'EmailAddress'), work: type === 1 });
    if (type !== 1) lost.material += 1;
    if (Number(textOf(r, 'Cost') ?? 0) > 0 || Number(textOf(r, 'StandardRate') ?? 0) > 0) lost.costs += 1;
  }
  const assigned = new Map();
  for (const a of childrenOf(child(root, 'Assignments'), 'Assignment')) {
    const taskUid = textOf(a, 'TaskUID');
    const resource = resources.get(textOf(a, 'ResourceUID') ?? NO_RESOURCE);
    if (!taskUid || !resource?.work) continue;
    if (!assigned.has(taskUid)) assigned.set(taskUid, []);
    assigned.get(taskUid).push({ ...resource, hours: hoursOf(textOf(a, 'Work')), units: Number(textOf(a, 'Units') ?? 1) });
  }

  /* -------------------------------- tasks ---------------------------------- */

  let description = null;
  const rows = [];
  const skippedUids = new Set();
  for (const node of childrenOf(child(root, 'Tasks'), 'Task')) {
    const uid = textOf(node, 'UID');
    if (uid == null) continue;
    if (uid === '0') {
      description = textOf(node, 'Notes');
      continue;
    }
    if (yes(textOf(node, 'IsNull'))) {
      skippedUids.add(uid);
      continue;
    }
    if (textOf(node, 'Active') === '0') {
      lost.inactive += 1;
      skippedUids.add(uid);
      continue;
    }
    const outline = textOf(node, 'OutlineNumber');
    const level = int(textOf(node, 'OutlineLevel'), outline ? outline.split('.').length : 1);
    rows.push({ node, ref: uid, id: int(textOf(node, 'ID'), rows.length + 1), level: Math.max(1, level), order: rows.length });
  }
  rows.sort((a, b) => a.id - b.id || a.order - b.order);

  // Who is under whom, by the outline levels, in the order of the rows.
  const byUid = new Map();
  const stack = [];
  for (const row of rows) {
    while (stack.length && stack.at(-1).level >= row.level) stack.pop();
    row.parent = stack.at(-1) ?? null;
    stack.push(row);
    byUid.set(row.ref, row);
  }
  shapeTree(rows);

  const tasks = [];
  for (const row of rows) {
    const { node } = row;
    const milestone = yes(textOf(node, 'Milestone'));
    let { start, end } = daysOf(textOf(node, 'Start'), textOf(node, 'Finish'), dayStart);
    const hours = hoursOf(textOf(node, 'Duration'));
    if (milestone) {
      if (hours > 0) warn.milestone_duration += 1;
      end = start;
    }
    row.start = start;
    row.end = end;
    if (row.dissolved) {
      warn.levels_flattened += 1;
      continue;
    }
    if (!row.kids.length && !milestone && start && end) {
      const elapsed = ELAPSED.has(int(textOf(node, 'DurationFormat'), 7));
      const working = elapsed ? hours / 24 : (hours * 60) / minutesPerDay;
      if (spanDays(start, end) > Math.ceil(working - 1e-9) && working > 0) warn.calendar_days += 1;
    }
    if (childrenOf(node, 'Baseline').length) lost.baselines += 1;
    if (Number(textOf(node, 'Cost') ?? 0) > 0 || Number(textOf(node, 'FixedCost') ?? 0) > 0) lost.costs += 1;
    if (int(textOf(node, 'ConstraintType'), 0) !== 0) lost.constraints += 1;
    lost.custom_fields += childrenOf(node, 'ExtendedAttribute').length;

    const notes = [];
    const own = textOf(node, 'Notes');
    if (own) notes.push(own);
    if (row.path.length) notes.push(fill(say.outline, { path: row.path.map((p) => textOf(p.node, 'Name') ?? '').join(' › ') }));
    const deadline = moment(textOf(node, 'Deadline'));
    if (deadline) {
      lost.deadlines += 1;
      notes.push(fill(say.deadline, { date: deadline.day }));
    }
    const url = textOf(node, 'HyperlinkAddress');
    if (url) notes.push(fill(say.link, { url: [textOf(node, 'Hyperlink'), url].filter(Boolean).join(' — ') }));

    const people = (assigned.get(row.ref) ?? [])
      .sort((a, b) => b.hours - a.hours || b.units - a.units);
    if (people.length > 1) warn.people_collapsed += 1;
    const progress = Math.min(100, Math.max(0, int(textOf(node, 'PercentComplete'), 0)));
    const task = {
      ref: row.ref,
      parent_ref: row.home?.ref ?? null,
      title: cut(textOf(node, 'Name') ?? `#${row.id}`, TITLE_MAX),
      notes: notes.length ? cut(notes.join('\n\n'), NOTES_MAX) : null,
      start_date: start,
      end_date: end,
      progress,
      is_milestone: milestone,
      status: statusOf(progress),
      priority: priorityOf(textOf(node, 'Priority')),
    };
    if (people.length) {
      task.resources = people.slice(0, 20).map((p) => ({ name: p.name, email: p.email }));
      task.people_note = fill(say.people, { names: people.map((p) => p.name).filter(Boolean).join(', ') });
    }
    tasks.push(task);
  }

  /* -------------------------------- links ---------------------------------- */

  const links = [];
  const place = linker();
  for (const row of rows) {
    for (const link of childrenOf(row.node, 'PredecessorLink')) {
      if (yes(textOf(link, 'CrossProject')) || textOf(link, 'CrossProjectName')) {
        lost.cross_project += 1;
        continue;
      }
      const before = byUid.get(textOf(link, 'PredecessorUID') ?? '');
      if (!before) {
        lost.links_dropped += 1;
        continue;
      }
      const placed = place(before, row);
      if (!placed) {
        lost.links_dropped += 1;
        continue;
      }
      const format = int(textOf(link, 'LagFormat'), 7);
      const raw = int(textOf(link, 'LinkLag'), 0);
      let lag = 0;
      if (raw && PERCENT.has(format)) lost.lag_percent += 1;
      else if (raw) {
        const days = raw / 10 / (ELAPSED.has(format) ? 1440 : minutesPerDay);
        lag = lagDays(days);
        if (lag !== days) warn.lag_rounded += 1;
        if (lag && !ELAPSED.has(format)) warn.lag_working += 1;
      }
      if (placed.moved) warn.links_moved += 1;
      links.push({ predecessor_ref: placed.pre.ref, successor_ref: placed.suc.ref, type: TYPES[int(textOf(link, 'Type'), 1)] ?? 'FS', lag_days: lag });
    }
  }

  /* ------------------------------- the project ----------------------------- */

  const base = fileName.replace(/\.[^.]+$/, '').trim();
  const name = textOf(root, 'Title') ?? textOf(root, 'Name')?.replace(/\.(xml|mpp|pod|gan)$/i, '') ?? (base || 'Project');
  const guid = textOf(root, 'GUID')?.replace(/[{}]/g, '');
  const projectDays = daysOf(textOf(root, 'StartDate'), textOf(root, 'FinishDate'), dayStart);
  const bundle = {
    project: {
      ref: guid && /^[\w-]{8,64}$/.test(guid) ? guid.toLowerCase() : hashOf(`${textOf(root, 'Name') ?? ''}|${textOf(root, 'Title') ?? ''}|${base}`),
      name: cut(name, NAME_MAX),
      description: description ? cut(description, DESCRIPTION_MAX) : null,
      start_date: projectDays.start,
      end_date: projectDays.end,
    },
    tasks,
    dependencies: links,
  };
  return {
    bundle,
    summary: {
      counts: countsOf(tasks, links, [...resources.values()].filter((r) => r.work).length),
      warnings: warn,
      lost,
    },
  };
}
