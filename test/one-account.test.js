/**
 * What one account could do to stop the one process everyone shares: a copy edited by hand with
 * a loop of parents (a delete then filled the memory until the server fell, and a move never
 * came back) and a copy with a hundred thousand tasks in a zip of a few hundred kB. A server of
 * its own in a child process, so a hang is a request that runs out of time and not a test run
 * that never ends; its memory is capped so a loop shows soon. Temporary DATA_DIR, deleted at the end.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { startApp, client } from '../server/suite/tools/test-kit.mjs';
import { createZipWriter, openZip } from '../server/suite/zip.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TASKS = 'projects_tasks';
const PROJECTS = 'projects_projects';

test('One account can’t stop the server for everyone', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'projects-one-account-'));
  const app = await startApp(path.join(ROOT, 'server', 'index.js'), {
    dataDir: dir, args: ['--max-old-space-size=256'],
    env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345', DIGEST_HOUR: '24' },
  });
  const db = new DatabaseSync(path.join(dir, 'proyectos.db'));
  t.after(async () => {
    db.close();
    // A killing one: a process stuck in a loop never gets to run its handler of a plain stop.
    app.child.kill('SIGKILL');
    await app.stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  assert.equal(app.down, '', app.log);

  const browser = () => client(app.base, { cookieName: 'proyectos_sid' });
  const admin = browser();
  await admin('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  let people = 0;
  /** Someone new: an import goes twice through the brake, which allows ten a quarter of an hour. */
  async function someone() {
    people += 1;
    const credentials = { username: `person${people}`, password: `secret-key-${people}` };
    assert.equal((await admin('POST', '/api/admin/users', { ...credentials, display_name: `Person ${people}` })).status, 201);
    const who = browser();
    assert.equal((await who('POST', '/api/auth/login', credentials)).status, 200);
    who.password = credentials.password;
    return who;
  }

  /** A project of plain tasks, by the same doors the app uses. → { id, ids: { title → id } }. */
  async function projectOf(who, name, titles) {
    const { data: { id } } = await who('POST', '/api/projects', { name });
    const ids = {};
    for (const title of titles) ids[title] = (await who('POST', `/api/projects/${id}/tasks`, { title })).data.id;
    return { id, ids };
  }

  let copies = 0;
  /** The copy `who` downloads with its data changed by `edit`: all it takes is a zip tool and a text editor. */
  async function editedCopy(who, edit) {
    const answer = await fetch(`${app.base}/api/me/export`, { headers: { Cookie: who.cookie } });
    assert.equal(answer.status, 200);
    const file = path.join(dir, `copy-${copies += 1}.zip`);
    writeFileSync(file, Buffer.from(await answer.arrayBuffer()));
    const zip = await openZip(file);
    const named = (name) => /^data\/(.+)\.json$/.exec(name)?.[1];
    const tables = {};
    for (const { name } of zip.entries) if (named(name)) tables[named(name)] = JSON.parse(await zip.read(name));
    edit(tables);
    const chunks = [];
    const output = new PassThrough();
    output.on('data', (chunk) => chunks.push(chunk));
    const writer = createZipWriter(output);
    for (const { name } of zip.entries) {
      await writer.add(name, named(name) ? JSON.stringify(tables[named(name)]) : await zip.read(name));
    }
    await writer.finish();
    await zip.close();
    return Buffer.concat(chunks);
  }

  /** Brings a copy in over what `who` has: the answer of applying it. */
  async function imported(who, zip) {
    const uploaded = await fetch(`${app.base}/api/me/import`, {
      method: 'POST', headers: { 'Content-Type': 'application/zip', Cookie: who.cookie }, body: zip,
    });
    const plan = await uploaded.json();
    assert.equal(uploaded.status, 200, JSON.stringify(plan));
    // Replacing empties what the account had: from suite-core 0.289.0 it asks for confirm, as erasing does.
    return who('POST', `/api/me/import/${plan.import_id}`, { replace: true, confirm: true, password: who.password });
  }

  const projectNamed = async (who, name) => {
    const { data } = await who('GET', '/api/projects');
    return (Array.isArray(data) ? data : data.projects).find((p) => p.name === name);
  };
  const tasksOf = async (who, projectId) => (await who('GET', `/api/projects/${projectId}/tasks`)).data.tasks;
  const alive = async () => assert.equal((await admin('GET', '/health')).status, 200, 'the server keeps answering');
  const byTitle = (rows) => new Map(rows.map((row) => [row.title, row]));

  await t.test('A copy with loops of parents comes in as a tree, with every task', async () => {
    const who = await someone();
    const titles = ['Ring A', 'Ring B', 'Self', 'L1', 'L2', 'L3', 'L4', 'L5', 'Phase', 'Part', 'Piece', 'Elsewhere'];
    await projectOf(who, 'Loops', titles);
    await projectOf(who, 'Other', ['Theirs']);
    const zip = await editedCopy(who, (tables) => {
      const rows = byTitle(tables[TASKS]);
      const hang = (title, parent) => { rows.get(title).parent_id = rows.get(parent).id; };
      hang('Ring A', 'Ring B');
      hang('Ring B', 'Ring A');
      hang('Self', 'Self');
      hang('L1', 'L2');
      hang('L2', 'L3');
      hang('L3', 'L4');
      hang('L4', 'L5');
      hang('Part', 'Phase');
      hang('Piece', 'Part');
      hang('Elsewhere', 'Theirs');
    });
    assert.equal((await imported(who, zip)).status, 200);

    const project = await projectNamed(who, 'Loops');
    const tasks = await tasksOf(who, project.id);
    assert.deepEqual(tasks.map((task) => task.title).sort(), [...titles].sort(), 'every task is there');
    const ids = new Map(tasks.map((task) => [task.id, task]));
    for (const task of tasks) {
      const way = [task.id];
      for (let up = ids.get(task.parent_id); up; up = ids.get(up.parent_id)) {
        assert.ok(!way.includes(up.id), `${task.title} is in a loop`);
        way.push(up.id);
      }
      assert.ok(way.length <= 3, `${task.title} is ${way.length} levels down`);
    }
    const again = byTitle(tasks);
    assert.equal(again.get('Self').parent_id, null);
    assert.equal(again.get('Elsewhere').parent_id, null, 'a parent in another project is cut');
    assert.equal(again.get('Piece').parent_id, again.get('Part').id, 'a tree of three levels stays as it was');
    assert.equal(again.get('Part').parent_id, again.get('Phase').id);

    assert.equal((await who('DELETE', `/api/tasks/${again.get('Ring A').id}`)).status, 200);
    await alive();
  });

  await t.test('A loop already stored ends: deleting, emptying the trash, moving and restoring answer', async () => {
    const who = await someone();
    const { id, ids } = await projectOf(who, 'Stored', ['A', 'B', 'Self', 'Mover', 'Thrown', 'Root', 'Ring C', 'Ring D']);
    const parent = (task, of) => db.prepare('UPDATE projects_tasks SET parent_id = ? WHERE id = ?').run(of, task);

    parent(ids['Ring C'], ids['Ring D']);
    parent(ids['Ring D'], ids['Ring C']);
    assert.ok((await who('POST', `/api/tasks/${ids['Ring C']}/move`, { parent_id: ids.Root })).status < 500, 'a ring moves or says no');

    parent(ids.A, ids.B);
    parent(ids.B, ids.A);
    assert.equal((await who('DELETE', `/api/tasks/${ids.A}`)).status, 200, 'deleting a ring (subtreeOf)');
    const gone = db.prepare('SELECT COUNT(*) AS n FROM projects_tasks WHERE id IN (?, ?) AND deleted_at IS NOT NULL');
    assert.equal(gone.get(ids.A, ids.B).n, 2);
    assert.equal((await who('DELETE', `/api/projects/${id}/trash`)).status, 200, 'destroying it (removeFilesOfTask)');
    assert.equal(gone.get(ids.A, ids.B).n, 0);
    await alive();

    parent(ids.Self, ids.Self);
    assert.equal((await who('POST', `/api/tasks/${ids.Mover}/move`, { parent_id: ids.Self })).status, 200, 'moving onto it (checkPlacement)');
    await alive();

    assert.equal((await who('DELETE', `/api/tasks/${ids.Thrown}`)).status, 200);
    parent(ids.Thrown, ids.Self);
    assert.equal((await who('POST', `/api/trash/tasks/${ids.Thrown}/restore`)).status, 200, 'bringing back under it (homeOf)');
    await alive();
  });

  await t.test('A copy with too many tasks is refused, and what the account had stays', async () => {
    const who = await someone();
    const { id } = await projectOf(who, 'Mine', ['Keep me']);
    const crowd = (project, from, n) => Array.from({ length: n }, (_, i) => (
      { id: from + i, project_id: project, title: `T${i}`, parent_id: null, sort_order: i }));
    const withRows = (tables, extra) => tables[TASKS].concat(extra.map((task) => ({ ...tables[TASKS][0], ...task })));

    const tooMany = await imported(who, await editedCopy(who, (tables) => {
      tables[TASKS] = withRows(tables, crowd(tables[PROJECTS][0].id, 1_000_000, 5000));
    }));
    assert.equal(tooMany.status, 400, JSON.stringify(tooMany.data));
    assert.equal(tooMany.data.error, 'import_too_many_tasks');
    assert.deepEqual([tooMany.data.project, tooMany.data.account], [5000, 20000]);
    assert.deepEqual((await tasksOf(who, id)).map((task) => task.title), ['Keep me'], 'nothing changed');

    const spread = await imported(who, await editedCopy(who, (tables) => {
      const [first] = tables[PROJECTS];
      const parts = [1, 2, 3, 4, 5];
      tables[PROJECTS] = [first, ...parts.map((n) => ({ ...first, id: first.id + n * 1000, name: `Part ${n}` }))];
      tables[TASKS] = withRows(tables, parts.flatMap((n) => crowd(first.id + n * 1000, 1_000_000 * (n + 1), 4001)));
    }));
    assert.equal(spread.status, 400, 'cut into many projects it weighs the same');
    assert.equal(spread.data.error, 'import_too_many_tasks');
    await alive();

    const fits = await someone();
    await projectOf(fits, 'Big', ['First']);
    const zip = await editedCopy(fits, (tables) => {
      tables[TASKS] = withRows(tables, crowd(tables[PROJECTS][0].id, 1_000_000, 4999));
    });
    assert.equal((await imported(fits, zip)).status, 200, '5000 tasks in a project fit');
    const big = await projectNamed(fits, 'Big');
    assert.equal((await tasksOf(fits, big.id)).length, 5000);
    await alive();
  });
});
