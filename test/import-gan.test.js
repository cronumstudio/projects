/**
 * GanttProject's .gan turned into the bundle of Projects' import (public/js/import/gan.js), against
 * GanttProject's own sample file (test/fixtures/gan/house-building.gan, from its repository, GPL)
 * and one written by hand in its shape (science-fair.gan), whose every date, link and count was
 * worked out on paper first.
 *
 *   npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { convertGan, endOf } from '../public/js/import/gan.js';
import { ImportError } from '../public/js/import/tree.js';
import { piecesOf } from '../public/js/import/pieces.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/gan/${name}.gan`, import.meta.url), 'utf8');
/** The notes' lines in English, as the page passes them in the person's language. */
const catalog = JSON.parse(readFileSync(new URL('../public/i18n/en.json', import.meta.url), 'utf8'));
const words = {
  people: catalog['import.gan.notes.people'],
  outline: catalog['import.gan.notes.outline'],
  link: catalog['import.notes.link'],
};
const fair = () => convertGan(fixture('science-fair'), { fileName: 'science-fair.gan', words });
const house = () => convertGan(fixture('house-building'), { fileName: 'HouseBuildingSample.gan', words });
const byRef = (bundle) => new Map(bundle.tasks.map((task) => [task.ref, task]));
const days = (task) => [task.start_date, task.end_date];

test('GanttProject’s sample: the tree, the ends it draws, its milestones and progress', () => {
  const { bundle } = house();
  // GanttProject keeps, in a column of the sample, each task's start and the day after its end
  // ("2026-11-30...2026-12-12  (10days)"): every end here is the working day before that one.
  assert.deepEqual(bundle.tasks.map((t) => [t.ref, t.parent_ref, t.start_date, t.end_date]), [
    ['0', null, '2026-11-30', '2027-01-01'],
    ['9', '0', '2026-11-30', '2026-12-11'],
    ['10', '0', '2026-12-14', '2027-01-01'],
    ['17', '0', '2027-01-04', '2027-01-04'],
    ['11', null, '2026-12-14', '2026-12-25'],
    ['12', '11', '2026-12-14', '2026-12-18'],
    ['13', '11', '2026-12-21', '2026-12-25'],
    ['14', '11', '2026-12-21', '2026-12-25'],
    ['7', null, '2027-01-04', '2027-04-16'],
    ['1', '7', '2027-01-04', '2027-01-22'],
    ['2', '7', '2027-01-25', '2027-02-19'],
    ['4', '7', '2027-02-22', '2027-03-19'],
    ['5', '7', '2027-03-22', '2027-04-02'],
    ['16', '7', '2027-04-05', '2027-04-16'],
    ['18', '7', '2027-04-05', '2027-04-05'],
    ['8', null, '2027-04-05', '2027-04-16'],
    ['6', '8', '2027-04-05', '2027-04-09'],
    ['15', '8', '2027-04-12', '2027-04-14'],
    ['20', '8', '2027-04-19', '2027-04-19'],
    ['49', null, '2026-11-30', '2026-11-30'],
  ]);
  const tasks = byRef(bundle);
  assert.deepEqual(['17', '18', '20', '49'].map((ref) => tasks.get(ref).is_milestone), [true, true, true, true]);
  assert.deepEqual(['9', '10', '11'].map((ref) => [tasks.get(ref).progress, tasks.get(ref).status]),
    [[100, 'done'], [75, 'doing'], [33, 'doing']]);
  assert.equal(tasks.get('14').notes.split('\n\n')[0], 'Embedded devices, kitchen, washing machine, dryer etc');
  assert.deepEqual(bundle.project, {
    ref: bundle.project.ref, name: 'HouseBuildingSample', description: null, start_date: '2026-11-30', end_date: '2027-04-19',
  });
});

test('GanttProject’s sample: the responsible one first, alone; the notes name everyone when there are more', () => {
  const tasks = byRef(house().bundle);
  // Task 9: Michelangelo is responsible, Jack House helps at half load.
  assert.deepEqual(tasks.get('9').resources, [{ name: 'Michelangelo', email: null }]);
  assert.equal(tasks.get('9').notes, 'People in GanttProject: Michelangelo, Jack House');
  assert.equal(tasks.get('9').people_note, undefined);
  // Task 10: Michelangelo alone, named in the notes only when not someone of the project.
  assert.deepEqual(tasks.get('10').resources, [{ name: 'Michelangelo', email: null }]);
  assert.equal(tasks.get('10').people_note, 'People in GanttProject: Michelangelo');
  assert.equal(tasks.get('10').notes, null);
  assert.equal(tasks.get('0').resources, undefined);
});

test('GanttProject’s sample: links from the predecessor, phases to their tasks, and what it adds up to', () => {
  const { bundle, summary } = house();
  assert.deepEqual(bundle.dependencies.map((d) => `${d.predecessor_ref}>${d.successor_ref} ${d.type} ${d.lag_days}`), [
    // The sample's milestone "GanttProject 3.4" waits for the phase "Architectural design": its first task.
    '9>10 FS 0', '9>12 FS 0', '10>17 FS 0', '17>1 FS 0',
    // "Interior design" before "Walls": the task of it that ends last (two end the same day: the first).
    '13>6 FS 0', '12>13 FS 0', '12>14 FS 0',
    // "Construction phase" before "Bring your family here": its last task.
    '16>20 FS 0', '1>2 FS 0', '2>4 FS 0', '4>5 FS 0', '5>18 FS 0', '18>6 FS 0', '18>16 FS 0', '6>15 FS 0', '15>20 FS 0',
    '49>9 FS 0',
  ]);
  assert.deepEqual(summary.counts, { tasks: 20, phases: 4, milestones: 4, done: 2, dependencies: 17, people: 7 });
  assert.deepEqual(summary.warnings, {
    links_moved: 3, lag_rounded: 0, lag_working: 0, people_collapsed: 10, levels_flattened: 0, calendar_days: 7, custom_noted: 0,
  });
  // Its custom columns are all worked out by GanttProject (simple-select): none is the person's.
  assert.deepEqual(summary.lost, { calendars: 1, baselines: 0, costs: 6, constraints: 2, vacations: 1, links_dropped: 0 });
});

test('the calendar: a holiday inside a task, one every year, a Saturday worked, a note that changes nothing', () => {
  const tasks = byRef(fair().bundle);
  // Monday 1 to Wednesday 3; Tuesday 9 to Friday 12 past the note on the 10th.
  assert.deepEqual(days(tasks.get('2')), ['2027-03-01', '2027-03-03']);
  assert.deepEqual(days(tasks.get('4')), ['2027-03-09', '2027-03-12']);
  // Five days from Monday 15, with Friday 19 off: Monday 22.
  assert.deepEqual(days(tasks.get('8')), ['2027-03-15', '2027-03-22']);
  // Five days from Tuesday 23, with Saturday 27 worked: Saturday 27.
  assert.deepEqual(days(tasks.get('9')), ['2027-03-23', '2027-03-27']);
  // Two days from Wednesday 31, with 1 April off every year: Friday 2 April.
  assert.deepEqual(days(tasks.get('11')), ['2027-03-31', '2027-04-02']);
  assert.deepEqual(days(tasks.get('12')), ['2027-04-05', '2027-04-05']);
  assert.equal(tasks.get('12').is_milestone, true);
});

test('four levels: the third-level phase is dissolved, its tasks go up with its name in their notes', () => {
  const { bundle } = fair();
  assert.deepEqual(bundle.tasks.map((t) => [t.ref, t.parent_ref]), [
    ['1', null], ['2', '1'], ['3', '1'], ['4', '1'],
    ['5', null], ['6', '5'], ['8', '6'], ['9', '6'], ['10', '6'], ['11', '5'],
    ['12', null],
  ]);
  const tasks = byRef(bundle);
  assert.equal(tasks.get('9').notes, 'In GanttProject under: Wood and paint');
});

test('every link type with its lag, phases to their tasks, a loop and a link to nothing left out', () => {
  const { bundle, summary } = fair();
  assert.deepEqual(bundle.dependencies.map((d) => `${d.predecessor_ref}>${d.successor_ref} ${d.type} ${d.lag_days}`), [
    // Before the dissolved "Wood and paint": the task of it that starts first.
    '2>8 FS 0',
    '3>4 FS 2',
    // "Projects" before "Fair day": the task of it that ends last.
    '11>12 FS 0',
    '8>9 SS 1',
    '9>10 FF -1',
    '10>11 SF 0',
  ]);
  assert.equal(summary.lost.links_dropped, 2, 'Invite → Book closes a loop; Fair day → 99 is nobody');
  assert.equal(summary.warnings.links_moved, 2);
  assert.equal(summary.warnings.lag_working, 3);
});

test('people, priority, notes with the link and a custom column, and what the summary counts', () => {
  const { bundle, summary } = fair();
  const tasks = byRef(bundle);
  assert.deepEqual(tasks.get('2').resources, [{ name: 'Ana García', email: 'ana@example.com' }]);
  // Nobody responsible: by load, most first, and the server takes the first of the project.
  assert.deepEqual(tasks.get('4').resources, [{ name: 'Luis Pérez', email: null }, { name: 'Marta Ruiz', email: null }]);
  assert.equal(tasks.get('4').people_note, 'People in GanttProject: Luis Pérez, Marta Ruiz');
  assert.equal(tasks.get('4').notes, 'Room: Hall B');
  // Marta is responsible at half load: she goes first and alone.
  assert.deepEqual(tasks.get('8').resources, [{ name: 'Marta Ruiz', email: null }]);
  assert.equal(tasks.get('8').notes, 'In GanttProject under: Wood and paint\n\nPeople in GanttProject: Marta Ruiz, Luis Pérez');
  assert.equal(tasks.get('3').notes, 'Ask the caretaker for the keys.\n\nLink: https://example.com/gym');
  assert.deepEqual(['2', '3', '4', '8'].map((ref) => tasks.get(ref).priority), ['high', 'urgent', 'low', 'none']);
  assert.deepEqual(bundle.project, {
    ref: bundle.project.ref, name: 'Science fair', description: "The school's science fair, in the gym.",
    start_date: '2027-03-01', end_date: '2027-04-05',
  });
  assert.deepEqual(summary.counts, { tasks: 11, phases: 3, milestones: 1, done: 1, dependencies: 6, people: 3 });
  assert.deepEqual(summary.warnings, {
    links_moved: 2, lag_rounded: 0, lag_working: 3, people_collapsed: 2, levels_flattened: 1, calendar_days: 2, custom_noted: 1,
  });
  assert.deepEqual(summary.lost, { calendars: 1, baselines: 2, costs: 2, constraints: 1, vacations: 1, links_dropped: 2 });
});

test('the same file gives the same project ref; another file another', () => {
  assert.equal(fair().bundle.project.ref, fair().bundle.project.ref);
  assert.match(fair().bundle.project.ref, /^h-[0-9a-f]{16}$/);
  assert.notEqual(fair().bundle.project.ref, house().bundle.project.ref);
});

test('ends by the working days: a start on a day off, a week of six days, and weekends shown as working', () => {
  const weekdays = (day) => ![0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
  // Saturday 6 March 2027, one day: Monday 8.
  assert.equal(endOf('2027-03-06', 1, weekdays), '2027-03-08');
  assert.equal(endOf('2027-03-01', 1, weekdays), '2027-03-01');
  const gan = (calendar, task) => `<project name="P"><calendars><day-types>${calendar}</day-types></calendars><tasks>${task}</tasks></project>`;
  const six = gan('<default-week sun="1" mon="0" tue="0" wed="0" thu="0" fri="0" sat="0"/>',
    '<task id="1" name="A" start="2027-03-01" duration="6" complete="0"/>');
  assert.deepEqual(days(convertGan(six).bundle.tasks[0]), ['2027-03-01', '2027-03-06']);
  const shown = gan('<default-week sun="1" mon="0" tue="0" wed="0" thu="0" fri="0" sat="1"/><only-show-weekends value="true"/>',
    '<task id="1" name="A" start="2027-03-01" duration="7" complete="0"/>');
  const { bundle, summary } = convertGan(shown);
  assert.deepEqual(days(bundle.tasks[0]), ['2027-03-01', '2027-03-07']);
  assert.equal(summary.warnings.calendar_days, 0, 'every day is a working day: nothing changes');
  // An older file: the week inside a <calendar> of its own; no <default-week> at all is Saturday and Sunday off.
  const older = gan('<calendar id="1" name="default"><default-week sun="0" mon="0" tue="0" wed="0" thu="0" fri="1" sat="1"/></calendar>',
    '<task id="1" name="A" start="2027-03-04" duration="2" complete="0"/>');
  assert.deepEqual(days(convertGan(older).bundle.tasks[0]), ['2027-03-04', '2027-03-07']);
  const none = '<project name="P"><tasks><task id="1" name="A" start="2027-03-05" duration="2" complete="0"/></tasks></project>';
  assert.deepEqual(days(convertGan(none).bundle.tasks[0]), ['2027-03-05', '2027-03-08']);
});

test('what isn’t a .gan says so, and its entities are never expanded', () => {
  assert.throws(() => convertGan('not xml <'), (err) => err instanceof ImportError && err.code === 'not_xml');
  assert.throws(() => convertGan('<Project xmlns="http://schemas.microsoft.com/project"><Tasks/></Project>'), (err) => err.code === 'not_gan');
  assert.throws(() => convertGan('<project name="P"/>'), (err) => err.code === 'not_gan');
  const bomb = '<!DOCTYPE project [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;">]><project name="&b;"><tasks><task id="1" name="&b;" start="2027-03-01" duration="1"/></tasks></project>';
  assert.equal(convertGan(bomb).bundle.tasks[0].title, '&b;');
});

test('it goes in pieces as GanttProject’s', () => {
  const { bundle } = fair();
  const pieces = piecesOf(bundle, 'run-12345678', { source: 'ganttproject', maxTasks: 5 });
  assert.equal(pieces.length, 3);
  assert.ok(pieces.every((p) => p.source === 'ganttproject' && p.project.ref === bundle.project.ref));
  assert.equal(pieces.at(-1).dependencies.length, 6);
});
