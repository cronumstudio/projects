/**
 * Spreadsheets brought into a real Projects (POST /api/import, server/import.js): each file read
 * and converted as the browser does it (public/js/import/sheet.js) with the columns it guesses,
 * the dry run, the import, the tree, the dates, the links and the people, and the same file again
 * bringing nothing. A server of its own on the suite's plans (PLANS=cronum-work), with a temporary
 * data folder.
 *
 *   npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startApp, client } from '../server/suite/tools/test-kit.mjs';
import { SOURCE, readTable, headerRowOf, guessPreset, guessMapping, dateOrderOf, convertSheet } from '../public/js/import/sheet.js';
import { piecesOf } from '../public/js/import/pieces.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalog = JSON.parse(readFileSync(path.join(ROOT, 'public', 'i18n', 'en.json'), 'utf8'));
const words = { people: catalog['import.sheet.notes.people'], outline: catalog['import.sheet.notes.outline'] };

/** A fixture read and converted with the columns, the app and the order of the dates guessed. */
async function fixture(name, fileName = name) {
  const table = await readTable(new Uint8Array(readFileSync(path.join(ROOT, 'test', 'fixtures', 'sheets', name))), name);
  const { rows } = table.sheets[0];
  const header = headerRowOf(rows);
  const mapping = guessMapping(rows[header], guessPreset(rows[header]));
  const dates = ['start', 'finish', 'done'].filter((f) => mapping[f] != null).flatMap((f) => rows.slice(header + 1).map((row) => row[mapping[f]] ?? ''));
  return convertSheet(table, { header, mapping, order: dateOrderOf(dates) ?? 'dmy', fileName, words }).bundle;
}

test('bringing spreadsheets into Projects', async (t) => {
  const app = await startApp(path.join(ROOT, 'server', 'index.js'), {
    env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345', PLANS: 'cronum-work', DIGEST_HOUR: '24' },
  });
  t.after(app.stop);
  assert.ok(!app.down, app.log);
  const as = () => client(app.base, { cookieName: 'proyectos_sid' });
  const root = as();
  await root('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  // The person who brings the files is one of their people, by name.
  const made = await root('POST', '/api/admin/users', { username: 'ana', display_name: 'Ana García', password: 'ana-secret-123' });
  assert.ok(made.status < 300, JSON.stringify(made.data));
  const me = as();
  await me('POST', '/api/auth/login', { username: 'ana', password: 'ana-secret-123' });
  const myId = (await me('GET', '/api/me')).data.id ?? (await me('GET', '/api/me')).data.user?.id;
  const send = (body) => me('POST', '/api/import', body);

  /** Every piece of a bundle sent; the project's tasks and links as Projects keeps them. */
  async function bring(bundle, run, maxTasks) {
    let id = null;
    const ids = new Map();
    for (const piece of piecesOf(bundle, run, { source: SOURCE, maxTasks })) {
      const res = await send(piece);
      assert.equal(res.status, 200, JSON.stringify(res.data));
      id ??= res.data.project.id;
      for (const { ref, id: taskId } of res.data.tasks) ids.set(ref, taskId);
    }
    return { id, ids, view: (await me('GET', `/api/projects/${id}/tasks`)).data };
  }
  /** The tree, the days of the tasks that aren't phases and the links, as the bundle has them. */
  function sameAsBundle(bundle, { ids, view }) {
    const byId = new Map(view.tasks.map((task) => [task.id, task]));
    const phases = new Set(bundle.tasks.map((task) => task.parent_ref).filter(Boolean));
    for (const task of bundle.tasks) {
      const here = byId.get(ids.get(task.ref));
      assert.equal(here.parent_id ?? null, task.parent_ref ? ids.get(task.parent_ref) : null, task.title);
      if (phases.has(task.ref)) continue;
      assert.deepEqual([here.title, here.start_date ?? null, here.end_date ?? null, Boolean(here.is_milestone)],
        [task.title, task.start_date, task.end_date, task.is_milestone], task.title);
    }
    const links = view.dependencies.map((d) => `${d.predecessor_id}>${d.successor_id} ${d.type} ${d.lag_days}`).sort();
    assert.deepEqual(links, bundle.dependencies.map((d) => `${ids.get(d.predecessor_ref)}>${ids.get(d.successor_ref)} ${d.type} ${d.lag_days}`).sort());
  }

  const planner = await fixture('planner.xlsx');
  const [whole] = piecesOf(planner, 'run-planner-001', { source: SOURCE });
  assert.equal(whole.source, 'spreadsheet');

  await t.test('a Planner export: the dry run says what would come and writes nothing', async () => {
    const res = await send({ ...whole, dry_run: true });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.deepEqual(res.data.project, { id: null, name: 'Website relaunch', created: true });
    assert.deepEqual([res.data.counts.tasks, res.data.counts.phases, res.data.counts.dependencies], [11, 3, 0]);
    assert.equal((await me('GET', '/api/projects')).data.length, 0);
  });

  let plannerId;
  await t.test('the import makes the plan’s project, its buckets as phases, and the tasks of the one who brings it as theirs', async () => {
    const brought = await bring(planner, 'run-planner-001');
    plannerId = brought.id;
    sameAsBundle(planner, brought);
    const { view } = brought;
    assert.equal(view.project.name, 'Website relaunch');
    const byTitle = new Map(view.tasks.map((task) => [task.title, task]));
    assert.deepEqual(view.tasks.filter((task) => !task.parent_id).map((task) => task.title).sort(), ['Build', 'Design', 'Launch']);
    const gather = byTitle.get('Gather requirements');
    assert.deepEqual([gather.status, gather.progress, gather.priority, gather.assignee_id], ['done', 100, 'high', myId]);
    assert.ok(gather.notes.startsWith('Talk to sales and support.\nWrite down what they ask for.'), gather.notes);
    assert.ok(gather.notes.includes('People in the spreadsheet: Ana García, Luis Pérez'), gather.notes);
    // The one who brings the file comes second there, after someone who isn't here: nobody's.
    assert.equal(byTitle.get('Build pages').assignee_id ?? null, null);
  });

  await t.test('the same export again, under another file name, brings nothing new', async () => {
    const again = await fixture('planner.xlsx', 'Website relaunch (2).xlsx');
    const [piece] = piecesOf(again, 'run-planner-002', { source: SOURCE });
    const res = await send({ ...piece, dry_run: true });
    assert.deepEqual([res.data.project.id, res.data.project.created, res.data.counts.tasks, res.data.skipped.tasks], [plannerId, false, 0, 11]);
  });

  await t.test('Microsoft Project in Excel, in pieces: four levels in three, milestones, links with their waits', async () => {
    const bundle = await fixture('msproject.xlsx');
    const brought = await bring(bundle, 'run-msproject-01', 4);
    sameAsBundle(bundle, brought);
    assert.equal(brought.view.project.name, 'msproject');
    assert.equal(brought.view.tasks.length, 11);
    assert.deepEqual(brought.view.dependencies.map((d) => `${d.type} ${d.lag_days}`).sort(),
      ['FS 0', 'FS 0', 'FS 0', 'FS 0', 'FS 0', 'FS 2', 'FS 3', 'SS 1']);
  });

  await t.test('a Spanish sheet saved by Excel as CSV: the WBS tree, an end from its duration, Spanish link codes', async () => {
    const bundle = await fixture('own-es.csv');
    const brought = await bring(bundle, 'run-own-es-0001');
    sameAsBundle(bundle, brought);
    const byTitle = new Map(brought.view.tasks.map((task) => [task.title, task]));
    assert.equal(byTitle.get('Fontanería').parent_id, byTitle.get('Obra').id);
    assert.deepEqual([byTitle.get('Elegir muebles').start_date, byTitle.get('Elegir muebles').end_date], ['2027-03-03', '2027-03-09']);
    assert.equal(Boolean(byTitle.get('Cocina terminada').is_milestone), true);
    assert.equal(brought.view.dependencies.length, 5);
  });

  await t.test('Asana, Smartsheet and TeamGantt: subtasks, sections, grouping and WBS make the same trees', async () => {
    for (const [name, tasks, links] of [['asana.csv', 10, 5], ['smartsheet.xlsx', 8, 5], ['teamgantt.csv', 8, 4], ['teamgantt-export.csv', 10, 5]]) {
      const bundle = await fixture(name);
      const brought = await bring(bundle, `run-${name.replace('.', '-')}-01`);
      sameAsBundle(bundle, brought);
      assert.deepEqual([brought.view.tasks.length, brought.view.dependencies.length], [tasks, links], name);
    }
  });
});
