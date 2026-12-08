/**
 * Microsoft Project's XML turned into the bundle of Projects' import (public/js/import/mspdi.js),
 * against two schedules written by hand from Microsoft's schema (test/fixtures/mspdi), whose every
 * date, link and count was worked out on paper first; and the small XML reader under it (xml.js).
 *
 *   npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { convertMspdi, hoursOf, MspdiError } from '../public/js/import/mspdi.js';
import { parseXml, XmlError } from '../public/js/import/xml.js';
import { piecesOf } from '../public/js/import/pieces.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/mspdi/${name}.xml`, import.meta.url), 'utf8');
/** The notes' lines in English, as the page passes them in the person's language. */
const catalog = JSON.parse(readFileSync(new URL('../public/i18n/en.json', import.meta.url), 'utf8'));
const words = Object.fromEntries(['people', 'deadline', 'link', 'outline'].map((key) => [key, catalog[`import.notes.${key}`]]));
const office = () => convertMspdi(fixture('office-move'), { fileName: 'office-move.xml', words });
const byRef = (bundle) => new Map(bundle.tasks.map((task) => [task.ref, task]));

/** A file with the tasks given, in MSPDI's shape. */
const mspdi = (tasks, head = '') => `<?xml version="1.0"?><Project xmlns="http://schemas.microsoft.com/project">${head}<Tasks>${tasks}</Tasks></Project>`;
const task = (uid, name, level, start, finish, more = '') => `<Task><UID>${uid}</UID><ID>${uid}</ID><Name>${name}</Name><OutlineLevel>${level}</OutlineLevel><Start>${start}</Start><Finish>${finish}</Finish>${more}</Task>`;
const pred = (uid, type = 1, lag = 0, format = 7) => `<PredecessorLink><PredecessorUID>${uid}</PredecessorUID><Type>${type}</Type><LinkLag>${lag}</LinkLag><LagFormat>${format}</LagFormat></PredecessorLink>`;

test('the project: its title, its GUID as the file’s ref, its summary’s notes, its days', () => {
  const { project } = office().bundle;
  assert.deepEqual(project, {
    ref: '3f2504e0-4f89-11d3-9a0c-0305e82c3301',
    name: 'Office move',
    description: 'Move the team to the new office.',
    start_date: '2026-03-02',
    end_date: '2026-03-26',
  });
});

test('tasks in their order, the hierarchy by outline level, the project’s own summary, blank and inactive rows left out', () => {
  const { bundle } = office();
  assert.deepEqual(bundle.tasks.map((t) => [t.ref, t.parent_ref]), [
    ['1', null], ['2', '1'], ['3', '1'], ['4', '1'],
    ['5', null], ['6', '5'],
    // 7, a phase at the third level, is dissolved: what it had goes under 6.
    ['8', '6'], ['9', '6'], ['10', '6'],
    ['11', '5'], ['12', '5'],
    // 13 is inactive.
    ['14', null],
  ]);
  const tasks = byRef(bundle);
  assert.equal(tasks.get('8').notes, 'In Project under: Packing by floor');
});

test('dates as they are: the day of Start and of Finish, a Finish at the day’s start ends the day before', () => {
  const tasks = byRef(office().bundle);
  const days = (ref) => [tasks.get(ref).start_date, tasks.get(ref).end_date];
  assert.deepEqual(days('2'), ['2026-03-02', '2026-03-03']);
  // Elapsed: Friday 08:00 to Monday 08:00 is Friday, Saturday and Sunday.
  assert.deepEqual(days('11'), ['2026-03-13', '2026-03-15']);
  // Ending at 12:00 is that day.
  assert.deepEqual(days('9'), ['2026-03-09', '2026-03-11']);
  // Over a weekend: five working days are seven on the calendar, as they are.
  assert.deepEqual(days('12'), ['2026-03-19', '2026-03-25']);
  // A milestone takes one day, even one with a duration.
  assert.deepEqual(days('4'), ['2026-03-06', '2026-03-06']);
  assert.deepEqual(days('14'), ['2026-03-26', '2026-03-26']);
  assert.equal(tasks.get('14').is_milestone, true);
});

test('progress, status, priority, notes with their entities, deadline and hyperlink', () => {
  const tasks = byRef(office().bundle);
  assert.deepEqual(['2', '3', '5'].map((ref) => [tasks.get(ref).progress, tasks.get(ref).status, tasks.get(ref).priority]),
    [[100, 'done', 'urgent'], [50, 'doing', 'high'], [0, 'todo', 'none']]);
  assert.equal(tasks.get('2').notes, 'Walls & sockets, "room 2" first.');
  assert.equal(tasks.get('3').notes, 'Deadline in Project: 2026-03-10\n\nLink: Plans — https://example.com/plans');
});

test('people: work resources by work, most first; material, cost and “nobody” are no one', () => {
  const tasks = byRef(office().bundle);
  assert.deepEqual(tasks.get('2').resources, [{ name: 'Ana García', email: 'ana@example.com' }, { name: 'Luis Pérez', email: null }]);
  assert.equal(tasks.get('2').people_note, 'People in Project: Ana García, Luis Pérez');
  assert.deepEqual(tasks.get('11').resources, [{ name: 'Ana García', email: 'ana@example.com' }]);
  assert.equal(tasks.get('10').resources, undefined);
  assert.equal(tasks.get('12').resources, undefined);
});

test('links: every type, lags in tenths of a minute of working or elapsed time, phases to their tasks', () => {
  const links = office().bundle.dependencies.map((d) => `${d.predecessor_ref}>${d.successor_ref} ${d.type} ${d.lag_days}`);
  assert.deepEqual(links, [
    '2>3 FS 0',
    // Type 0 is FF; -4800 tenths of a minute at 480 a day is a day of lead.
    '3>4 FF -1',
    // Planning → Moving, two days: from the task of Planning that ends last to the one of Moving that starts first.
    '3>8 FS 2',
    // Type 3 is SS; 14400 in elapsed days (LagFormat 8) is 1440 minutes: one day.
    '8>9 SS 1',
    '9>11 FS 0',
    // Type 2 is SF.
    '10>11 SF 0',
    // A wait in percent is left out, the link kept.
    '11>12 FS 0',
    // Half a day rounds to one. Moving → Office open lands on 12>14 again: once.
    '12>14 FS 1',
  ]);
});

test('the summary counts what comes, what is good to know and what doesn’t come', () => {
  const { summary } = office();
  assert.deepEqual(summary.counts, { tasks: 12, phases: 3, milestones: 2, done: 1, dependencies: 8, people: 2 });
  assert.deepEqual(summary.warnings, {
    links_moved: 1, lag_rounded: 1, lag_working: 3, people_collapsed: 1, levels_flattened: 1,
    milestone_duration: 1, calendar_days: 1,
  });
  assert.deepEqual(summary.lost, {
    calendars: 1, baselines: 1, costs: 1, constraints: 1, custom_fields: 1, inactive: 1, deadlines: 1,
    material: 2, cross_project: 1, lag_percent: 1, links_dropped: 1,
  });
});

test('the calendars lost are the planner’s, not the one Project gives each resource', () => {
  const calendar = (uid, base) => `<Calendar><UID>${uid}</UID><Name>C${uid}</Name>${base === null ? '' : `<IsBaseCalendar>${base}</IsBaseCalendar>`}</Calendar>`;
  const head = `<Calendars>${calendar(1, 1)}${calendar(2, 0)}${calendar(3, 0)}${calendar(4, null)}</Calendars>`;
  const { summary } = convertMspdi(mspdi(task(1, 'A', 1, '2026-03-02T08:00:00', '2026-03-02T17:00:00'), head));
  assert.equal(summary.lost.calendars, 2, 'the base one, and one that doesn’t say');
});

test('ProjectLibre: no GUID (a stable hash), a 7.5-hour day, OutlineNumber alone, a link with no type', () => {
  const first = convertMspdi(fixture('projectlibre-website'), { fileName: 'website.xml' });
  const again = convertMspdi(fixture('projectlibre-website'), { fileName: 'website.xml' });
  assert.match(first.bundle.project.ref, /^h-[0-9a-f]{16}$/);
  assert.equal(first.bundle.project.ref, again.bundle.project.ref);
  assert.equal(first.bundle.project.name, 'website');
  assert.deepEqual(first.bundle.tasks.map((t) => [t.ref, t.parent_ref, t.start_date, t.end_date]), [
    ['1', null, '2026-05-04', '2026-05-15'],
    ['2', '1', '2026-05-04', '2026-05-06'],
    ['3', '1', '2026-05-11', '2026-05-15'],
    ['4', null, '2026-05-15', '2026-05-15'],
  ]);
  // 9000 tenths of a minute at 450 a day: two days. The phase before the milestone: its last task.
  assert.deepEqual(first.bundle.dependencies, [
    { predecessor_ref: '2', successor_ref: '3', type: 'FS', lag_days: 2 },
    { predecessor_ref: '3', successor_ref: '4', type: 'FS', lag_days: 0 },
  ]);
  assert.equal(first.bundle.tasks[2].priority, 'low');
});

test('a link that would close a loop, one to itself through its phase, and one to a missing task are left out', () => {
  const xml = mspdi([
    task(1, 'A', 1, '2026-01-05T08:00:00', '2026-01-05T17:00:00', pred(2)),
    task(2, 'B', 1, '2026-01-06T08:00:00', '2026-01-06T17:00:00', pred(1)),
    task(3, 'Phase', 1, '2026-01-07T08:00:00', '2026-01-07T17:00:00', pred(4)),
    task(4, 'Inside', 2, '2026-01-07T08:00:00', '2026-01-07T17:00:00', pred(99)),
  ].join(''));
  const { bundle, summary } = convertMspdi(xml);
  assert.deepEqual(bundle.dependencies.map((d) => `${d.predecessor_ref}>${d.successor_ref}`), ['2>1']);
  assert.equal(summary.lost.links_dropped, 3);
});

test('a lag past a year is cut to one; a negative day is a lead', () => {
  const xml = mspdi([
    task(1, 'A', 1, '2026-01-05T08:00:00', '2026-01-05T17:00:00'),
    task(2, 'B', 1, '2026-01-06T08:00:00', '2026-01-06T17:00:00', pred(1, 1, 480 * 10 * 400)),
    task(3, 'C', 1, '2026-01-06T08:00:00', '2026-01-06T17:00:00', pred(1, 3, -9600)),
  ].join(''));
  assert.deepEqual(convertMspdi(xml).bundle.dependencies.map((d) => d.lag_days), [365, -2]);
});

test('what isn’t MSPDI says so, and a DOCTYPE’s entities are never expanded', () => {
  assert.throws(() => convertMspdi('not xml <'), (err) => err instanceof MspdiError && err.code === 'not_xml');
  assert.throws(() => convertMspdi('<gantt><tasks/></gantt>'), (err) => err.code === 'not_mspdi');
  assert.throws(() => convertMspdi('<Project xmlns="urn:other"><Tasks/></Project>'), (err) => err.code === 'not_mspdi');
  const bomb = `<?xml version="1.0"?><!DOCTYPE Project [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;">]>${mspdi(task(1, '&b;', 1, '2026-01-05T08:00:00', '2026-01-05T17:00:00')).replace(/^<\?xml[^>]*>/, '')}`;
  assert.equal(convertMspdi(bomb).bundle.tasks[0].title, '&b;');
});

test('the XML reader: attributes, CDATA, comments, numeric entities, a namespace prefix, and a bad nesting refused', () => {
  const root = parseXml('<?xml version="1.0"?><!-- hi --><p:a xmlns:p="x" k=\'v &amp; w\'><b><![CDATA[<raw> & ]]></b><c>&#x41;&#66;</c><d/></p:a>');
  assert.equal(root.name, 'a');
  assert.equal(root.attrs.k, 'v & w');
  assert.deepEqual(root.children.map((c) => [c.name, c.text]), [['b', '<raw> & '], ['c', 'AB'], ['d', '']]);
  assert.throws(() => parseXml('<a><b></a>'), XmlError);
  assert.throws(() => parseXml('<a>'), XmlError);
});

test('durations as Project writes them', () => {
  assert.equal(hoursOf('PT40H0M0S'), 40);
  assert.equal(hoursOf('PT22H30M0S'), 22.5);
  assert.equal(hoursOf('P1DT2H'), 26);
  assert.equal(hoursOf(null), 0);
});

test('a big project goes in pieces: tasks in order, under the size, the links with the last', () => {
  const { bundle } = office();
  const pieces = piecesOf(bundle, 'run-12345678', { maxTasks: 5 });
  assert.equal(pieces.length, 3);
  assert.deepEqual(pieces.flatMap((p) => p.tasks.map((t) => t.ref)), bundle.tasks.map((t) => t.ref));
  assert.deepEqual(pieces.map((p) => p.dependencies.length), [0, 0, 8]);
  assert.ok(pieces.every((p) => p.import_id === 'run-12345678' && p.project.ref === bundle.project.ref && p.source === 'ms-project'));
  const small = piecesOf(bundle, 'run-12345678', { maxBytes: 600 });
  assert.ok(small.every((p) => p.tasks.length <= 3));
  assert.equal(small.at(-1).dependencies.length, 8);
});
