/**
 * Spreadsheets turned into the bundle of Projects' import (public/js/import/sheet.js), with the
 * readers under it (zip.js, xlsx.js, csv.js).
 *
 * The .xlsx fixtures were made with Excel itself, in the shape each app's help pages give its
 * export, and then had their author and folder taken out (the parts are Excel's own): planner.xlsx
 * (title rows, dates as month-first text), msproject.xlsx (outline levels, dates with times, a
 * percent format), smartsheet.xlsx (the tree as Excel's grouping and indents). own-es.csv is what
 * Excel writes as "CSV" with Spanish settings: semicolons, Windows-1252, day first. asana.csv and
 * teamgantt.csv are written by hand in the shape of those apps' exports.
 *
 *   npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import zlib from 'node:zlib';
import {
  SOURCE, readTable, headerRowOf, guessPreset, guessMapping, dateOrderOf, orderOf, convertSheet, parseDate, parseDuration,
  parseLinks, parseProgress, letterOf,
} from '../public/js/import/sheet.js';
import { readZip, ZipError } from '../public/js/import/zip.js';
import { dayOfSerial } from '../public/js/import/xlsx.js';
import { decodeText, guessDelimiter, readCsv } from '../public/js/import/csv.js';
import { ImportError } from '../public/js/import/tree.js';
import { piecesOf } from '../public/js/import/pieces.js';

const bytesOf = (name) => new Uint8Array(readFileSync(new URL(`./fixtures/sheets/${name}`, import.meta.url)));
const catalog = JSON.parse(readFileSync(new URL('../public/i18n/en.json', import.meta.url), 'utf8'));
const words = { people: catalog['import.sheet.notes.people'], outline: catalog['import.sheet.notes.outline'] };

/** A file read and converted with everything guessed, as the page's column step first shows it. */
async function convert(name, choices = {}) {
  const table = await readTable(bytesOf(name), name);
  const rows = table.sheets[0].rows;
  const header = headerRowOf(rows);
  const preset = guessPreset(rows[header]);
  const mapping = guessMapping(rows[header], preset);
  const dates = ['start', 'finish', 'done'].filter((f) => mapping[f] != null).flatMap((f) => rows.slice(header + 1).map((row) => row[mapping[f]] ?? ''));
  const result = convertSheet(table, { header, mapping, order: dateOrderOf(dates) ?? 'dmy', fileName: name, words, ...choices });
  return { ...result, table, header, preset, mapping };
}
const byTitle = (bundle) => new Map(bundle.tasks.map((task) => [task.title, task]));
const linksOf = (bundle) => {
  const titles = new Map(bundle.tasks.map((task) => [task.ref, task.title]));
  return bundle.dependencies.map((d) => `${titles.get(d.predecessor_ref)} > ${titles.get(d.successor_ref)} ${d.type} ${d.lag_days}`);
};

/** A zip with its entries stored, not deflated, as some apps write them. */
function storedZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, 'utf8');
    const nameBytes = Buffer.from(name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt32LE(zlib.crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt32LE(zlib.crc32(data), 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, directory, end]));
}

test('zip: Excel’s parts inflated, stored entries, and an entry that grows past what it declares refused', async () => {
  const bytes = bytesOf('planner.xlsx');
  const zip = readZip(bytes);
  assert.ok(zip.has('xl/workbook.xml') && zip.has('xl/sharedStrings.xml'));
  assert.match(await zip.text('xl/sharedStrings.xml'), /Gather requirements/);
  assert.equal(await zip.text('nothing.xml'), null);

  const stored = readZip(storedZip({ 'a.txt': 'plain', 'b/c.txt': 'more' }));
  assert.deepEqual(stored.names, ['a.txt', 'b/c.txt']);
  assert.equal(await stored.text('b/c.txt'), 'more');

  // The directory says the shared strings are 100 bytes: they inflate to more, and stop there.
  const lying = bytes.slice();
  const view = new DataView(lying.buffer);
  for (let at = 0; at < lying.length - 46; at += 1) {
    if (view.getUint32(at, true) !== 0x02014b50) continue;
    const length = view.getUint16(at + 28, true);
    if (new TextDecoder().decode(lying.subarray(at + 46, at + 46 + length)) === 'xl/sharedStrings.xml') view.setUint32(at + 24, 100, true);
  }
  await assert.rejects(readZip(lying).text('xl/sharedStrings.xml'), (err) => err instanceof ZipError && err.code === 'damaged');
  await assert.rejects(readZip(bytes, { maxBytes: 1000 }).text('xl/worksheets/sheet1.xml'), (err) => err.code === 'too_big');
  assert.throws(() => readZip(new TextEncoder().encode('Name,Start\nA,2027-01-01\n')), (err) => err.code === 'not_zip');
});

test('csv: byte order marks, UTF-8, Windows-1252, and the delimiter of the first lines', () => {
  const latin = new Uint8Array([0x44, 0x75, 0x72, 0x61, 0x63, 0x69, 0xf3, 0x6e]);
  assert.equal(decodeText(latin), 'Duración');
  assert.equal(decodeText(new TextEncoder().encode('Duración')), 'Duración');
  assert.equal(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x41])), 'A');
  assert.equal(decodeText(new Uint8Array([0xff, 0xfe, 0x41, 0x00, 0xf3, 0x00])), 'Aó');
  assert.equal(guessDelimiter('Name;Start;End\nA;1/3/2027;2/3/2027\n'), ';');
  assert.equal(guessDelimiter('Name\tStart\nA\t2027-03-01\n'), '\t');
  assert.equal(guessDelimiter('Name,Notes\nA,"one; two"\n'), ',');
  const { delimiter, rows } = readCsv(new TextEncoder().encode('sep=;\r\nName;Notes\r\nA;"Two lines,\r\nand ""quotes"""\r\n\r\n'));
  assert.equal(delimiter, ';');
  assert.deepEqual(rows, [['Name', 'Notes'], ['A', 'Two lines,\r\nand "quotes"']]);
});

test('xlsx: Excel’s serial days, from 1900 with its 29 February and from 1904', () => {
  assert.equal(dayOfSerial(1), '1900-01-01');
  assert.equal(dayOfSerial(59), '1900-02-28');
  assert.equal(dayOfSerial(61), '1900-03-01');
  assert.equal(dayOfSerial(46341.708), '2026-11-15');
  assert.equal(dayOfSerial(0, true), '1904-01-01');
  assert.equal(dayOfSerial(44879, true), '2026-11-15');
});

test('xlsx: text cells, days from a date-and-time format, a percent format, and rows grouped and indented', async () => {
  const project = (await readTable(bytesOf('msproject.xlsx'))).sheets;
  assert.deepEqual(project.map((s) => s.name), ['Task_Table1']);
  assert.deepEqual(project[0].rows[1], ['1', 'Office move', '25 days', '2027-01-04', '2027-02-05', '', '1', '', '30%', 'Move to the new office before February ends.']);
  assert.deepEqual(project[0].rows[11].slice(0, 6), ['11', 'Moving day', '1 day', '2027-02-01', '2027-02-01', '7,10']);

  const [event] = (await readTable(bytesOf('smartsheet.xlsx'))).sheets;
  assert.deepEqual(event.outline, [0, 0, 1, 2, 2, 1, 2, 2, 1]);
  assert.deepEqual(event.indent.map((cells) => cells[0] ?? 0), [0, 0, 1, 2, 2, 1, 2, 2, 1]);
  assert.deepEqual(event.rows[3].slice(0, 6), ['Shortlist venues', '2027-03-01', '2027-03-05', '5d', '', '100%']);

  const [tasks] = (await readTable(bytesOf('planner.xlsx'))).sheets;
  assert.deepEqual(tasks.rows[0].slice(0, 2), ['Plan name', 'Website relaunch']);
  assert.equal(tasks.rows[5][17], 'Talk to sales and support.\r\nWrite down what they ask for.');
  assert.equal(tasks.rows[5][8], '11/2/2026');
});

test('values: dates in the shapes apps write them, and the order of day and month they show', () => {
  const cases = [
    ['2026-11-15', 'dmy', '2026-11-15'], ['2026-11-15T08:00:00', 'dmy', '2026-11-15'], ['15/03/2027', 'dmy', '2027-03-15'],
    ['03/15/2027', 'mdy', '2027-03-15'], ['15.03.2027', 'dmy', '2027-03-15'], ['Mon 1/4/21', 'mdy', '2021-01-04'],
    ['Thu 3/4/27 5:00 PM', 'mdy', '2027-03-04'], ['vie 05/03/27 17:00', 'dmy', '2027-03-05'], ['mar 15/03/27', 'dmy', '2027-03-15'],
    ['Monday, March 15, 2027', 'dmy', '2027-03-15'], ['January 4, 2021 8:00 AM', 'dmy', '2021-01-04'], ['15 de marzo de 2027', 'mdy', '2027-03-15'],
    ['15-Mar-27', 'mdy', '2027-03-15'], ['15 mar. 2027', 'dmy', '2027-03-15'], ['15. März 2027', 'dmy', '2027-03-15'],
    ['1 août 2027', 'dmy', '2027-08-01'], ['5 giugno 2027', 'dmy', '2027-06-05'], ['Sept 3, 2027', 'dmy', '2027-09-03'],
    ['46341', 'dmy', '2026-11-15'], ['31/02/2027', 'dmy', null], ['15/03/2027', 'mdy', null], ['soon', 'dmy', null], ['', 'dmy', null],
  ];
  for (const [text, order, day] of cases) assert.equal(parseDate(text, order), day, `${text} (${order})`);
  assert.equal(dateOrderOf(['01/02/2027', '25/02/2027']), 'dmy');
  assert.equal(dateOrderOf(['02/25/2027', 'Mon 3/1/27']), 'mdy');
  assert.equal(dateOrderOf(['01/02/2027', '2027-02-25']), null);
});

test('values: durations, links in five languages with their waits, progress, and column letters', () => {
  assert.deepEqual(parseDuration('5 days'), { days: 5, elapsed: false });
  assert.deepEqual(parseDuration('5 días?'), { days: 5, elapsed: false });
  assert.deepEqual(parseDuration('2w'), { days: 10, elapsed: false });
  assert.deepEqual(parseDuration('3 sem.'), { days: 15, elapsed: false });
  assert.deepEqual(parseDuration('16 hrs'), { days: 2, elapsed: false });
  assert.deepEqual(parseDuration('3 edays'), { days: 3, elapsed: true });
  assert.deepEqual(parseDuration('0'), { days: 0, elapsed: false });
  assert.equal(parseDuration('soon'), null);

  const links = (text) => parseLinks(text).map((l) => [l.ref, l.type, l.lag?.days ?? null, l.percent, l.external]);
  assert.deepEqual(links('3'), [['3', 'FS', null, false, false]]);
  assert.deepEqual(links('3FS+2 days, 5SS; 7FF-1d'), [['3', 'FS', 2, false, false], ['5', 'SS', null, false, false], ['7', 'FF', -1, false, false]]);
  assert.deepEqual(links('1.1.2FC+5 días; 1.2.1CC+1 día; 4CF'), [['1.1.2', 'FS', 5, false, false], ['1.2.1', 'SS', 1, false, false], ['4', 'SF', null, false, false]]);
  assert.deepEqual(links('2EA+1w, 3AA, 4EE, 5AE'), [['2', 'FS', 5, false, false], ['3', 'SS', null, false, false], ['4', 'FF', null, false, false], ['5', 'SF', null, false, false]]);
  assert.deepEqual(links('2FD, 3DD, 4DF, 5FI, 6II, 7IF'), [['2', 'FS', null, false, false], ['3', 'SS', null, false, false], ['4', 'SF', null, false, false], ['5', 'FS', null, false, false], ['6', 'SS', null, false, false], ['7', 'SF', null, false, false]]);
  assert.deepEqual(links('3SS +3d'), [['3', 'SS', 3, false, false]]);
  assert.deepEqual(links('2FS+50%'), [['2', 'FS', null, true, false]]);
  assert.deepEqual(links('C:\\Plans\\Build.mpp\\5'), [['C:\\Plans\\Build.mpp\\5', 'FS', null, false, true]]);

  assert.equal(parseProgress('45'), 45);
  assert.equal(parseProgress('45,5 %'), 46);
  assert.equal(parseProgress('0.45', true), 45);
  assert.equal(parseProgress('Completed'), 100);
  assert.equal(parseProgress('In progress'), 50);
  assert.equal(parseProgress('sin empezar'), 0);
  assert.equal(parseProgress('later'), null);
  assert.deepEqual([0, 25, 26, 701].map(letterOf), ['A', 'Z', 'AA', 'ZZ']);
});

test('the row of titles, the app and every column, guessed from the titles', async () => {
  const guessed = async (name) => {
    const { header, preset, mapping, table } = await convert(name);
    const titles = table.sheets[0].rows[header];
    return [header, preset, Object.fromEntries(Object.entries(mapping).filter(([, at]) => at != null).map(([field, at]) => [field, titles[at]]))];
  };
  assert.deepEqual(await guessed('planner.xlsx'), [4, 'planner', {
    name: 'Task Name', start: 'Start Date', finish: 'Due Date', progress: 'Progress', done: 'Completed Date', id: 'Task ID',
    group: 'Bucket Name', assignee: 'Assigned To', priority: 'Priority', notes: 'Description',
  }]);
  assert.deepEqual(await guessed('msproject.xlsx'), [0, 'msproject', {
    name: 'Name', start: 'Start', finish: 'Finish', duration: 'Duration', progress: '% Complete', predecessors: 'Predecessors',
    id: 'ID', level: 'Outline Level', assignee: 'Resource Names', notes: 'Notes',
  }]);
  assert.deepEqual(await guessed('smartsheet.xlsx'), [0, 'smartsheet', {
    name: 'Task Name', start: 'Start Date', finish: 'End Date', duration: 'Duration', progress: '% Complete',
    predecessors: 'Predecessors', assignee: 'Assigned To', notes: 'Comments',
  }]);
  // A sheet of one's own in Spanish has Microsoft Project's words but none that only Project
  // writes: no app, and the usual titles take every column all the same.
  assert.deepEqual(await guessed('own-es.csv'), [0, null, {
    name: 'Nombre', start: 'Comienzo', finish: 'Fin', duration: 'Duración', progress: '% completado', predecessors: 'Predecesoras',
    wbs: 'EDT', assignee: 'Asignado a', priority: 'Prioridad', notes: 'Notas',
  }]);
  assert.deepEqual(await guessed('asana.csv'), [0, 'asana', {
    name: 'Name', start: 'Start Date', finish: 'Due Date', done: 'Completed At', predecessors: 'Blocked By (Dependencies)',
    id: 'Task ID', parent: 'Parent task', group: 'Section/Column', assignee: 'Assignee Email', notes: 'Notes',
  }]);
  assert.deepEqual(await guessed('teamgantt.csv'), [0, 'teamgantt', {
    name: 'Name', start: 'Start Date', finish: 'End Date', progress: 'Percent Complete', milestone: 'Type',
    predecessors: 'Dependencies', wbs: 'WBS', assignee: 'Assigned To', notes: 'Notes',
  }]);
  // Titles of no app: the usual ones, and the loose ones only where nothing better is there.
  assert.equal(guessPreset(['Task', 'Begin', 'Due']), null);
  assert.deepEqual(guessMapping(['Task', 'Status', 'Begin', 'Due', 'Type']), {
    name: 0, start: 2, finish: 3, duration: null, progress: 1, done: null, milestone: 4, predecessors: null, id: null, wbs: null,
    level: null, parent: null, group: null, assignee: null, priority: null, notes: null,
  });
});

test('Planner: the plan named above the titles, buckets as phases, words as progress and priority', async () => {
  const { bundle, summary } = await convert('planner.xlsx');
  assert.equal(bundle.project.name, 'Website relaunch');
  assert.deepEqual([bundle.project.start_date, bundle.project.end_date], ['2026-11-02', '2027-01-11']);
  const tasks = byTitle(bundle);
  const phases = bundle.tasks.filter((task) => !task.parent_ref);
  assert.deepEqual(phases.map((task) => [task.title, task.start_date, task.end_date]), [['Design', null, null], ['Build', null, null], ['Launch', null, null]]);
  const gather = tasks.get('Gather requirements');
  assert.deepEqual([gather.ref, gather.parent_ref, gather.start_date, gather.end_date, gather.progress, gather.status, gather.priority],
    ['pl-01-gather', phases[0].ref, '2026-11-02', '2026-11-06', 100, 'done', 'high']);
  assert.deepEqual(gather.resources, [{ name: 'Ana García', email: null }, { name: 'Luis Pérez', email: null }]);
  assert.equal(gather.people_note, 'People in the spreadsheet: Ana García, Luis Pérez');
  assert.equal(gather.notes, 'Talk to sales and support.\nWrite down what they ask for.');
  assert.deepEqual(['Visual design', 'Build pages', 'Set up hosting'].map((t) => [tasks.get(t).progress, tasks.get(t).priority]), [[50, 'medium'], [50, 'urgent'], [0, 'low']]);
  assert.deepEqual([tasks.get('Content review').start_date, tasks.get('Content review').end_date], [null, '2026-12-18']);
  assert.deepEqual(summary.counts, { tasks: 11, phases: 3, milestones: 0, done: 2, dependencies: 0, people: 3 });
  assert.equal(summary.warnings.people_collapsed, 2);
  // The plan's own id names the project: the same plan exported again, under another name, is the same project.
  assert.equal((await convert('planner.xlsx', { fileName: 'Website relaunch (2).xlsx' })).bundle.project.ref, bundle.project.ref);
});

test('Microsoft Project in Excel: outline levels, a fourth level dissolved, predecessors by ID with codes and waits', async () => {
  const { bundle, summary } = await convert('msproject.xlsx');
  const tasks = byTitle(bundle);
  assert.equal(tasks.has('Network and phones'), false);
  assert.equal(tasks.get('Order the lines').parent_ref, tasks.get('Preparation').ref);
  assert.equal(tasks.get('Order the lines').notes, 'In the spreadsheet under: Network and phones');
  assert.deepEqual(['Sign the lease', 'Office open'].map((t) => [tasks.get(t).is_milestone, tasks.get(t).start_date, tasks.get(t).end_date]),
    [[true, '2027-01-06', '2027-01-06'], [true, '2027-02-05', '2027-02-05']]);
  assert.deepEqual([tasks.get('Office move').progress, tasks.get('Order the lines').progress], [30, 60]);
  assert.deepEqual(tasks.get('Plan the layout').resources.map((p) => p.name), ['Luis Pérez', 'Marta Ruiz']);
  assert.deepEqual(linksOf(bundle), [
    'Choose the new office > Sign the lease FS 0', 'Sign the lease > Plan the layout FS 0', 'Plan the layout > Order the lines FS 0',
    'Order the lines > Install the network FS 2', 'Plan the layout > Furniture SS 1', 'Install the network > Moving day FS 0',
    'Furniture > Moving day FS 0', 'Moving day > Office open FS 3',
  ]);
  assert.deepEqual(summary.counts, { tasks: 11, phases: 3, milestones: 2, done: 4, dependencies: 8, people: 3 });
  assert.deepEqual([summary.warnings.levels_flattened, summary.warnings.links_moved, summary.warnings.lag_working, summary.warnings.calendar_days], [1, 1, 3, 4]);
});

test('Smartsheet in Excel: the tree from the grouping, references by row number, people by address', async () => {
  const { bundle, summary } = await convert('smartsheet.xlsx');
  const tasks = byTitle(bundle);
  assert.deepEqual(bundle.tasks.map((t) => [t.title, bundle.tasks.find((p) => p.ref === t.parent_ref)?.title ?? null]), [
    ['Conference 2027', null], ['Venue', 'Conference 2027'], ['Shortlist venues', 'Venue'], ['Book the venue', 'Venue'],
    ['Speakers', 'Conference 2027'], ['Invite speakers', 'Speakers'], ['Confirm the agenda', 'Speakers'], ['Doors open', 'Conference 2027'],
  ]);
  assert.deepEqual(linksOf(bundle), [
    'Shortlist venues > Book the venue FS 0', 'Shortlist venues > Invite speakers SS 3', 'Invite speakers > Confirm the agenda FS 0',
    'Book the venue > Doors open FS 0', 'Confirm the agenda > Doors open FS 0',
  ]);
  assert.deepEqual(tasks.get('Invite speakers').resources, [{ name: null, email: 'luis@example.com' }, { name: null, email: 'marta@example.com' }]);
  assert.deepEqual([tasks.get('Shortlist venues').progress, tasks.get('Book the venue').progress, tasks.get('Doors open').is_milestone], [100, 50, true]);
  assert.equal(summary.counts.milestones, 2);
});

test('a sheet of one’s own in Spanish, saved by Excel: semicolons, Windows-1252, day first, WBS, Spanish codes', async () => {
  const { bundle, summary } = await convert('own-es.csv', { others: true });
  assert.equal(bundle.project.name, 'own-es');
  const tasks = byTitle(bundle);
  assert.equal(tasks.get('Fontanería').parent_ref, tasks.get('Obra').ref);
  assert.equal(tasks.get('Obra').parent_ref, tasks.get('Reforma de la cocina').ref);
  // Five working days from Wednesday 3 March: Tuesday 9 March.
  assert.deepEqual([tasks.get('Elegir muebles').start_date, tasks.get('Elegir muebles').end_date], ['2027-03-03', '2027-03-09']);
  assert.equal(summary.warnings.end_from_duration, 1);
  assert.deepEqual([tasks.get('Cocina terminada').is_milestone, tasks.get('Medir la cocina').priority, tasks.get('Fontanería').priority], [true, 'high', 'urgent']);
  assert.deepEqual(linksOf(bundle), [
    'Medir la cocina > Elegir muebles FS 0', 'Elegir muebles > Quitar azulejos FS 5', 'Quitar azulejos > Fontanería SS 1',
    'Fontanería > Cocina terminada FS 0', 'Cocina terminada > Fiesta de inauguración FS 4',
  ]);
  // The column no field takes, in the notes when the person asks for it.
  assert.equal(tasks.get('Fontanería').notes, 'Cortar el agua antes.\n\nCoste: 900');
  assert.equal(summary.warnings.custom_noted, 5);
  // In the notes, the column comes; left out, it is named in what doesn't come over.
  assert.deepEqual(summary.unused, []);
  assert.deepEqual((await convert('own-es.csv')).summary.unused, ['Coste']);
  // Read month first, the days past 12 can't be dates: they come without them.
  const wrong = await convert('own-es.csv', { order: 'mdy' });
  assert.equal(byTitle(wrong.bundle).get('Quitar azulejos').start_date, null);
  assert.ok(wrong.summary.warnings.dates_unread > 0);
});

test('Asana: sections as phases, subtasks under their parent, Blocked By by task ID, a completion date as done', async () => {
  const { bundle, summary } = await convert('asana.csv');
  const tasks = byTitle(bundle);
  assert.equal(tasks.get('Ask for quotes').parent_ref, tasks.get('Pick the channels').ref);
  assert.equal(tasks.get('Pick the channels').parent_ref, tasks.get('Planning').ref);
  assert.deepEqual(['Write the brief', 'Ask for quotes', 'Design the ads'].map((t) => tasks.get(t).status), ['done', 'done', 'todo']);
  assert.deepEqual(tasks.get('Write the brief').resources, [{ name: null, email: 'ana@example.com' }]);
  assert.equal(tasks.get('Write the brief').ref, '1209611460000101');
  // "Pick the channels" has a subtask now, so it is a phase: links to it go to its subtask,
  // and the one before it is left out, as its subtask has no start.
  assert.deepEqual(linksOf(bundle), [
    'Ask for quotes > Design the ads FS 0', 'Ask for quotes > Write the copy FS 0', 'Design the ads > Launch the campaign FS 0',
    'Write the copy > Launch the campaign FS 0', 'Launch the campaign > Check the first week FS 0',
  ]);
  assert.deepEqual([summary.warnings.links_moved, summary.lost.links_dropped], [2, 1]);
  assert.deepEqual(summary.counts, { tasks: 10, phases: 4, milestones: 0, done: 2, dependencies: 5, people: 3 });
});

test('TeamGantt: the tree from the WBS, a milestone from the type, dependencies by WBS', async () => {
  const { bundle } = await convert('teamgantt.csv');
  const tasks = byTitle(bundle);
  assert.equal(tasks.get('Plant').parent_ref, tasks.get('Garden').ref);
  assert.deepEqual([tasks.get('Garden ready').is_milestone, tasks.get('Plant').is_milestone], [true, false]);
  assert.deepEqual(linksOf(bundle), [
    'Clear the beds > Buy the plants FS 0', 'Buy the plants > Plant FS 0', 'Plant > Garden ready FS 0', 'Paint the shed > Fix the door FS 0',
  ]);
});

test('TeamGantt’s export: its project row names the project, groups and subgroups keep their levels, hours and colours are named as not coming', async () => {
  const { bundle, summary, preset } = await convert('teamgantt-export.csv');
  assert.equal(preset, 'teamgantt');
  assert.deepEqual([bundle.project.name, bundle.project.description], ['Shop opening', 'The second shop, on the market square.']);
  assert.deepEqual([bundle.project.start_date, bundle.project.end_date], ['2027-03-01', '2027-03-26']);
  const tasks = byTitle(bundle);
  assert.equal(tasks.has('Shop opening'), false);
  assert.deepEqual(bundle.tasks.map((t) => [t.title, bundle.tasks.find((p) => p.ref === t.parent_ref)?.title ?? null]), [
    ['Fit-out', null], ['Floor', 'Fit-out'], ['Lay the floor', 'Floor'], ['Seal the floor', 'Floor'], ['Walls', 'Fit-out'],
    ['Paint the walls', 'Walls'], ['Fit-out done', 'Fit-out'], ['Opening', null], ['Stock the shelves', 'Opening'], ['Opening day', 'Opening'],
  ]);
  assert.deepEqual([tasks.get('Fit-out done').is_milestone, tasks.get('Opening day').start_date], [true, '2027-03-26']);
  assert.deepEqual([tasks.get('Lay the floor').progress, tasks.get('Paint the walls').notes], [100, 'Two coats, white.']);
  // A link from the subgroup "Floor" goes from its task that ends last.
  assert.deepEqual(linksOf(bundle), [
    'Lay the floor > Seal the floor FS 0', 'Seal the floor > Paint the walls FS 0', 'Paint the walls > Fit-out done FS 0',
    'Fit-out done > Stock the shelves FS 0', 'Stock the shelves > Opening day FS 0',
  ]);
  assert.deepEqual([summary.warnings.levels_flattened, summary.warnings.links_moved, summary.warnings.people_collapsed], [0, 1, 1]);
  assert.deepEqual(summary.counts, { tasks: 10, phases: 4, milestones: 2, done: 1, dependencies: 5, people: 3 });
  assert.deepEqual(summary.unused, ['Estimated Hours', 'Actual Hours', 'Color']);
  // Asked for in the notes, they come there instead.
  const noted = await convert('teamgantt-export.csv', { others: true });
  assert.deepEqual(noted.summary.unused, []);
  assert.equal(byTitle(noted.bundle).get('Seal the floor').notes, 'Estimated Hours: 4\nActual Hours: 0\nColor: blue1');
});

test('TeamGantt’s own CSV of a plan (WBS, Name, Type, dates, Color), and a sheet of several projects', () => {
  const table = (text) => ({ sheets: [{ name: 'x', rows: readCsv(new TextEncoder().encode(text)).rows }] });
  const titles = ['WBS', 'Name', 'Type', 'Start Date', 'End Date', 'Color'];
  assert.equal(guessPreset(titles), 'teamgantt');
  const mapping = guessMapping(titles, 'teamgantt');
  const plan = convertSheet(table([
    'WBS,Name,Type,Start Date,End Date,Color', '1,Garden,project,2027-04-05,2027-04-09,', '1.1,Beds,group,2027-04-05,2027-04-09,',
    '1.1.1,Prepare,group,2027-04-05,2027-04-06,', '1.1.1.1,Dig,task,2027-04-05,2027-04-06,green3', '1.1.2,Ready,milestone,2027-04-09,2027-04-09,', '',
  ].join('\n')), { mapping, order: 'mdy', fileName: 'plan.csv' });
  assert.equal(plan.bundle.project.name, 'Garden');
  assert.deepEqual(plan.bundle.tasks.map((t) => [t.title, plan.bundle.tasks.find((p) => p.ref === t.parent_ref)?.title ?? null]), [
    ['Beds', null], ['Prepare', 'Beds'], ['Dig', 'Prepare'], ['Ready', 'Beds'],
  ]);
  assert.deepEqual(plan.summary.unused, ['Color']);
  // Two projects in one sheet: each stays a phase, and the file names the project.
  const two = convertSheet(table('WBS,Name,Type\n1,North,project\n1.1,Dig,task\n2,South,project\n2.1,Sow,task\n'), { mapping: guessMapping(['WBS', 'Name', 'Type'], 'teamgantt'), fileName: 'gardens.csv' });
  assert.equal(two.bundle.project.name, 'gardens');
  assert.deepEqual(two.bundle.tasks.map((t) => [t.title, two.bundle.tasks.find((p) => p.ref === t.parent_ref)?.title ?? null]), [
    ['North', null], ['Dig', 'North'], ['South', null], ['Sow', 'South'],
  ]);
});

test('dates that could be either: the app that wrote them decides, then the person’s language', () => {
  const values = ['3/4/2027', '5/6/2027'];
  assert.equal(dateOrderOf(values), null);
  assert.equal(orderOf(values, 'teamgantt', 'dmy'), 'mdy');
  assert.equal(orderOf(values, 'asana', 'dmy'), 'dmy');
  assert.equal(orderOf(values, null, 'mdy'), 'mdy');
  // The dates themselves win over the app.
  assert.equal(orderOf(['13/4/2027'], 'teamgantt', 'mdy'), 'dmy');
});

test('Microsoft Project is guessed only from a title of its own, not from the words any Spanish sheet has', () => {
  assert.equal(guessPreset(['Nombre', 'Comienzo', 'Fin', 'Duración', 'Predecesoras', 'Notas']), null);
  assert.equal(guessPreset(['Nombre', 'Comienzo', 'Fin', 'Duración', 'Predecesoras', 'Nivel de esquema']), 'msproject');
  assert.equal(guessPreset(['Name', 'Start', 'Finish', 'Task Mode']), 'msproject');
});

test('the same sheet gives the same refs; refs without an id column follow the names, not the rows', async () => {
  const once = await convert('smartsheet.xlsx');
  const again = await convert('smartsheet.xlsx');
  assert.deepEqual(again.bundle.tasks.map((t) => t.ref), once.bundle.tasks.map((t) => t.ref));
  assert.equal(again.bundle.project.ref, once.bundle.project.ref);
  const table = (text) => ({ sheets: [readCsv(new TextEncoder().encode(text))].map(({ rows }) => ({ name: 'x', rows })) });
  const mapping = guessMapping(['Name', 'Start']);
  const first = convertSheet(table('Name,Start\nA,2027-01-04\nB,2027-01-05\n'), { mapping });
  const moved = convertSheet(table('Name,Start\nNew,2027-01-01\nA,2027-01-04\nB,2027-01-05\n'), { mapping });
  assert.deepEqual(moved.bundle.tasks.slice(1).map((t) => t.ref), first.bundle.tasks.map((t) => t.ref));
});

test('what can’t be: a loop of parents, links to nothing and to other projects, waits in percent, no name', () => {
  const rows = [
    ['ID', 'Name', 'Parent', 'Predecessors'],
    ['1', 'A', '2', ''],
    ['2', 'B', '1', ''],
    ['3', 'C', '', '9; C:\\Plans\\Build.mpp\\1; 1FS+50%'],
    ['4', '', '', '3'],
  ];
  const { bundle, summary } = convertSheet({ sheets: [{ name: 'x', rows }] }, { mapping: guessMapping(rows[0]) });
  assert.deepEqual(bundle.tasks.map((t) => [t.ref, t.parent_ref]), [['2', null], ['1', '2'], ['3', null]]);
  assert.deepEqual(bundle.dependencies, [{ predecessor_ref: '1', successor_ref: '3', type: 'FS', lag_days: 0 }]);
  assert.deepEqual(summary.lost, { links_dropped: 1, lag_percent: 1, cross_project: 1 });
});

test('what isn’t a table says so: an .xls of before 2007 or with a password, another kind of file, nothing', async () => {
  const fails = (bytes) => assert.rejects(readTable(bytes, 'x'), (err) => err instanceof ImportError && err.code === 'not_sheet');
  await assert.rejects(readTable(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]), 'old.xls'), (err) => err.code === 'old_xls');
  await assert.rejects(readTable(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0, 1, 2, 3]), 'a.pdf'), (err) => err.code === 'not_sheet');
  await assert.rejects(readTable(new Uint8Array(0), 'empty.csv'), (err) => err.code === 'not_sheet');
  await assert.rejects(readTable(storedZip({ 'notes.txt': 'not a workbook' }), 'a.zip'), (err) => err.code === 'not_sheet');
  await fails(new TextEncoder().encode('\n\n'));
});

test('it goes in pieces as a spreadsheet’s', async () => {
  const { bundle } = await convert('msproject.xlsx');
  const pieces = piecesOf(bundle, 'run-sheet-0001', { source: SOURCE, maxTasks: 5 });
  assert.equal(pieces.length, 3);
  assert.ok(pieces.every((piece) => piece.source === 'spreadsheet' && piece.project.ref === bundle.project.ref));
  assert.equal(pieces.at(-1).dependencies.length, 8);
});
