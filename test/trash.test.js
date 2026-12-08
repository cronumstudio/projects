/**
 * A project's trash (store.js, trash): what someone shares stays
 * theirs. Deleting a task, a phase or a file sets it aside —every read leaves it out—, whoever
 * can edit brings it back with its parts and the links that still fit, and only the owner
 * destroys it for good, by hand or by their plan's retention.days, when its files leave the
 * disk. Whoever edits throws away only what they made (403 not_yours, naming the owner).
 * Against a temporary database of this process, with the suite's plans (PLANS=cronum-work:
 * Free keeps 90 days), deleted at the end.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-trash-'));
process.env.DATA_DIR = DATA_DIR;
process.env.HOT_RELOAD = 'false';
process.env.PLANS = 'cronum-work';

const { suite } = await import('../server/platform.js');
const { run, get, createUser } = await import('../server/db.js');
const store = await import('../server/store.js');
const { cards } = await import('../server/cards.js');
const { tools, describeError } = await import('../server/mcp.js');
const pub = await import('../server/public-page.js');
const { filesOf, storeFile, trashFile, restoreFile, purgeFiles, MAX_PER_TASK } = await import('../server/attachments.js');
const { day } = await import('../server/day.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const ana = createUser({ username: 'ana', display_name: 'Ana' });
const bea = createUser({ username: 'bea', display_name: 'Bea' });
const carl = createUser({ username: 'carl', display_name: 'Carl' });

/** The status a call ends with: 200, or its error's, with its code. */
function outcome(fn) {
  try {
    fn();
    return { status: 200 };
  } catch (err) {
    if (!err.status) throw err;
    return { status: err.status, code: err.code, extra: err.extra };
  }
}

/** A file of a task, on disk under DATA_DIR/uploads like the suite keeps them. → its row. */
function fileOn(taskId, userId, name) {
  const rel = `${userId}/${name}`;
  mkdirSync(path.join(DATA_DIR, 'uploads', String(userId)), { recursive: true });
  writeFileSync(path.join(DATA_DIR, 'uploads', rel), 'x');
  run(`INSERT INTO projects_task_files (task_id, user_id, path, name, mime, size)
       VALUES (?, ?, ?, ?, 'application/pdf', 1)`, taskId, userId, rel, name);
  return get('SELECT * FROM projects_task_files WHERE path = ?', rel);
}
const onDisk = (file) => existsSync(path.join(DATA_DIR, 'uploads', file.path));

/** A project of Ana's with Bea as `role`. */
function shared(name, role = 'member') {
  const p = store.createProject(ana.id, { name, color: '#0e7c86', icon: '🌱' });
  run('INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)', p.id, bea.id, role);
  return p;
}

const titles = (projectId) => store.getProjectTasks(projectId).map((t) => t.title);

test('a task thrown away leaves every read and comes back from the trash', () => {
  const p = shared('Garden');
  const phase = store.createTask(p.id, ana.id, { title: 'Beds' });
  const dig = store.createTask(p.id, ana.id, { title: 'Dig', parent_id: phase.id, start_date: '2027-03-01', end_date: '2027-03-05' });
  const plant = store.createTask(p.id, ana.id, { title: 'Plant', parent_id: phase.id, start_date: '2027-03-06', end_date: '2027-03-10' });
  const water = store.createTask(p.id, ana.id, { title: 'Water the beds', start_date: '2027-03-11', end_date: '2027-03-12' });
  store.createDependency(p.id, { predecessor_id: dig.id, successor_id: plant.id });
  store.createDependency(p.id, { predecessor_id: plant.id, successor_id: water.id });
  const file = fileOn(dig.id, ana.id, 'plan.pdf');
  const { url } = pub.openPublic(ana.id, p.id);

  store.deleteTask(phase.id, ana.id);

  // Gone from the project, its counts, its links, Next, the search, the cards and the public page.
  assert.deepEqual(titles(p.id), ['Water the beds']);
  assert.equal(store.listDependencies(p.id).length, 0);
  assert.equal(store.serializeProject(store.projectAccess(p.id, ana.id).project, ana.id).total, 1);
  const next = store.nextTasks(ana.id, { days: 3650 }).flatMap((g) => g.tasks).map((t) => t.title);
  assert.ok(!next.includes('Dig') && !next.includes('Plant'), next.join());
  assert.deepEqual(cards.task.search(ana, 'Dig'), []);
  assert.equal(cards.task.read(ana, dig.id), 'gone');
  assert.equal(cards.task.readMany(ana, [String(plant.id)]).get(String(plant.id)), 'gone');
  assert.deepEqual(pub.publicView(new URL(url).searchParams.get('p')).tasks.map((t) => t.title), ['Water the beds']);
  assert.equal(outcome(() => store.taskAccess(dig.id, ana.id)).status, 404);
  assert.equal(outcome(() => store.updateTask(dig.id, ana.id, { title: 'x' })).status, 404);
  assert.equal(outcome(() => store.createTask(p.id, ana.id, { title: 'Inside', parent_id: phase.id })).code, 'parent_not_found');
  assert.equal(outcome(() => store.createDependency(p.id, { predecessor_id: dig.id, successor_id: water.id })).code,
    'dependency_task_not_found');
  // Its file is still on disk, and out of the task's list.
  assert.ok(onDisk(file));

  // The trash: one entry, the phase, with its two parts and its file, by Ana.
  const bin = store.trashOf(store.projectAccess(p.id, bea.id).project, bea.id);
  assert.equal(bin.tasks.length, 1);
  assert.deepEqual([bin.tasks[0].title, bin.tasks[0].parts, bin.tasks[0].file_count, bin.tasks[0].deleted_by],
    ['Beds', 2, 1, ana.id]);
  assert.equal(bin.tasks[0].deleted_by_user.display_name, 'Ana');
  assert.equal(bin.days, 90);
  assert.equal(bin.can_purge, false);

  // Back, whole: the phase, its parts in their place, their links and the file.
  const { dropped } = store.restoreTask(phase.id, bea.id);
  assert.equal(dropped, 0);
  assert.deepEqual(titles(p.id), ['Beds', 'Dig', 'Plant', 'Water the beds']);
  assert.equal(store.getProjectTasks(p.id).find((t) => t.id === dig.id).parent_id, phase.id);
  assert.equal(store.listDependencies(p.id).length, 2);
  assert.equal(filesOf(dig.id).length, 1);
  assert.equal(cards.task.read(ana, dig.id).title, 'Dig');
  assert.equal(store.trashOf(p, ana.id).tasks.length, 0);
});

test('what was finished and then thrown away leaves the daily summary', () => {
  const p = shared('Summary');
  const task = store.createTask(p.id, ana.id, { title: 'Finished today' });
  store.updateTask(task.id, ana.id, { status: 'done' });
  const today = store.todayStr();
  assert.ok(day.done(ana, { day: today }).some((item) => item.id === task.id));
  store.deleteTask(task.id, ana.id);
  assert.ok(!day.done(ana, { day: today }).some((item) => item.id === task.id));
});

test('a part thrown away before its phase is an entry of its own, and comes back to the top if its phase is gone', () => {
  const p = shared('Kitchen');
  const phase = store.createTask(p.id, ana.id, { title: 'Walls' });
  const paint = store.createTask(p.id, ana.id, { title: 'Paint', parent_id: phase.id });
  store.createTask(p.id, ana.id, { title: 'Tile', parent_id: phase.id });
  store.deleteTask(paint.id, ana.id);
  store.deleteTask(phase.id, ana.id);
  assert.deepEqual(store.trashOf(p, ana.id).tasks.map((t) => [t.title, t.parts]).sort(), [['Paint', 0], ['Walls', 1]]);

  // The part alone: its phase is in the trash, so it lands at the top of the project.
  store.restoreTask(paint.id, ana.id);
  const back = store.getProjectTasks(p.id).find((t) => t.id === paint.id);
  assert.equal(back.parent_id, null);
  // The phase brings back what went with it, not the part that came back already.
  store.restoreTask(phase.id, ana.id);
  assert.deepEqual(titles(p.id).sort(), ['Paint', 'Tile', 'Walls']);
  assert.equal(store.getProjectTasks(p.id).find((t) => t.id === paint.id).parent_id, null);
  // Only entries come back: a part of something in the trash is not one.
  const roof = store.createTask(p.id, ana.id, { title: 'Roof' });
  const beam = store.createTask(p.id, ana.id, { title: 'Beam', parent_id: roof.id });
  store.deleteTask(roof.id, ana.id);
  assert.equal(outcome(() => store.restoreTask(beam.id, ana.id)).code, 'not_in_trash');
});

test('coming back, a part whose phase took links meanwhile goes to the top; a link that would close a loop goes', () => {
  const p = shared('Shop');
  const phase = store.createTask(p.id, ana.id, { title: 'Fit-out' });
  const shelves = store.createTask(p.id, ana.id, { title: 'Shelves', parent_id: phase.id });
  const sign = store.createTask(p.id, ana.id, { title: 'Sign' });
  store.deleteTask(shelves.id, ana.id);
  // The phase, now a plain task, takes a link: it can't be a phase again under it.
  store.createDependency(p.id, { predecessor_id: phase.id, successor_id: sign.id });
  store.restoreTask(shelves.id, ana.id);
  assert.equal(store.getProjectTasks(p.id).find((t) => t.id === shelves.id).parent_id, null);

  // A → B → C, with B away: C → A can be made meanwhile, and B's links would close a loop with it.
  const a = store.createTask(p.id, ana.id, { title: 'A' });
  const b = store.createTask(p.id, ana.id, { title: 'B' });
  const c = store.createTask(p.id, ana.id, { title: 'C' });
  store.createDependency(p.id, { predecessor_id: a.id, successor_id: b.id });
  store.createDependency(p.id, { predecessor_id: b.id, successor_id: c.id });
  store.deleteTask(b.id, ana.id);
  store.createDependency(p.id, { predecessor_id: c.id, successor_id: a.id });
  const { dropped } = store.restoreTask(b.id, ana.id);
  assert.equal(dropped, 1);
  const deps = store.listDependencies(p.id).map((d) => `${d.predecessor_id}>${d.successor_id}`);
  assert.ok(deps.includes(`${c.id}>${a.id}`) && deps.includes(`${a.id}>${b.id}`) && !deps.includes(`${b.id}>${c.id}`), deps.join());
});

test('whoever edits throws away only what they made: not_yours, naming the owner', () => {
  const p = shared('Office', 'manager');
  const anas = store.createTask(p.id, ana.id, { title: 'Ana’s' });
  const beas = store.createTask(p.id, bea.id, { title: 'Bea’s' });
  const beasPhase = store.createTask(p.id, bea.id, { title: 'Bea’s phase' });
  store.createTask(p.id, ana.id, { title: 'Ana’s part', parent_id: beasPhase.id });

  const refused = outcome(() => store.deleteTask(anas.id, bea.id));
  assert.deepEqual(refused, { status: 403, code: 'not_yours', extra: { owner: 'Ana', owner_id: ana.id } });
  // Her phase holds a part of Ana's: not all hers.
  assert.equal(outcome(() => store.deleteTask(beasPhase.id, bea.id)).code, 'not_yours');
  assert.equal(outcome(() => store.deleteTask(beas.id, bea.id)).status, 200);
  // The owner, anything.
  assert.equal(outcome(() => store.deleteTask(beasPhase.id, ana.id)).status, 200);

  // The assistant: the same rule, said in words.
  const del = tools.find((tool) => tool.name === 'delete_task');
  let said = null;
  try {
    del.handler(bea, { task: 'Ana’s', project: 'Office' });
  } catch (err) {
    said = describeError(err);
  }
  assert.match(String(said), /Ana/);
  assert.match(del.handler(ana, { task: 'Ana’s', project: 'Office' }).content[0].text, /trash/);
});

test('only the owner destroys for good; then the files leave the disk', () => {
  const p = shared('Studio', 'manager');
  const task = store.createTask(p.id, bea.id, { title: 'Mix' });
  const file = fileOn(task.id, bea.id, 'mix.pdf');
  store.deleteTask(task.id, bea.id);
  assert.equal(outcome(() => store.purgeTask(task.id, bea.id)).code, 'not_yours');
  assert.equal(outcome(() => store.emptyTrash(p, bea.id)).code, 'not_yours');
  assert.ok(onDisk(file));
  const gone = store.purgeTask(task.id, ana.id);
  assert.equal(gone.files, 1);
  assert.ok(!onDisk(file));
  assert.equal(get('SELECT COUNT(*) AS n FROM projects_tasks WHERE id = ?', task.id).n, 0);
  assert.equal(get('SELECT COUNT(*) AS n FROM projects_task_files WHERE id = ?', file.id).n, 0);

  // Emptying it takes tasks and files thrown away apart alike.
  const kept = store.createTask(p.id, ana.id, { title: 'Master' });
  const loose = fileOn(kept.id, ana.id, 'loose.pdf');
  run("UPDATE projects_task_files SET deleted_at = datetime('now'), deleted_by = ? WHERE id = ?", ana.id, loose.id);
  const other = store.createTask(p.id, ana.id, { title: 'Release' });
  store.deleteTask(other.id, ana.id);
  assert.deepEqual(store.emptyTrash(p, ana.id), { purged: 2, files: 1 });
  assert.ok(!onDisk(loose));
  assert.deepEqual(titles(p.id), ['Master']);
});

test('a task holds MAX_PER_TASK files with its trash, and one comes back from the trash only to a task with room', async () => {
  const p = shared('Album');
  const roll = store.createTask(p.id, bea.id, { title: 'Roll' });
  const held = Array.from({ length: MAX_PER_TASK }, (_, i) => fileOn(roll.id, bea.id, `roll-${i}.pdf`));
  const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7)]);
  const upload = () => storeFile(Readable.from([JPEG]), { taskId: roll.id, userId: bea.id, name: 'one more.jpg' });
  const full = (err) => err.status === 400 && err.code === 'too_many_files' && err.extra?.max === MAX_PER_TASK;

  // As in Tasks: what is in the trash still counts until it is destroyed.
  trashFile(held[0], bea.id);
  await assert.rejects(upload(), full);
  purgeFiles([held[0]]);
  const added = await upload();
  assert.equal(filesOf(roll.id).length, MAX_PER_TASK);

  // A task that filled up before the trash counted holds more: none comes back past the cap.
  const older = fileOn(roll.id, bea.id, 'from before.pdf');
  trashFile(older, bea.id);
  assert.throws(() => restoreFile(older), full);
  trashFile(added, bea.id);
  restoreFile(older);
  assert.equal(filesOf(roll.id).length, MAX_PER_TASK);
  assert.throws(() => restoreFile(added), full);
  assert.equal(get('SELECT deleted_at IS NOT NULL AS binned FROM projects_task_files WHERE id = ?', added.id).binned, 1);
});

test('destroying a phase leaves the parts thrown away before it, entries of their own, with their files', () => {
  const p = shared('Workshop');
  const phase = store.createTask(p.id, ana.id, { title: 'Phase' });
  const first = store.createTask(p.id, bea.id, { title: 'Part thrown first', parent_id: phase.id });
  const bFile = fileOn(first.id, bea.id, 'bea-part.pdf');
  const stays = store.createTask(p.id, ana.id, { title: 'Part with the phase', parent_id: phase.id });
  const aFile = fileOn(stays.id, ana.id, 'ana-part.pdf');
  // Three levels: a part of a sub-phase thrown first is let go of too.
  const sub = store.createTask(p.id, ana.id, { title: 'Sub-phase', parent_id: phase.id });
  const deep = store.createTask(p.id, ana.id, { title: 'Deep part', parent_id: sub.id });
  const dFile = fileOn(deep.id, ana.id, 'deep.pdf');
  store.deleteTask(first.id, bea.id);
  store.deleteTask(deep.id, ana.id);
  store.deleteTask(phase.id, ana.id);
  assert.deepEqual(store.trashOf(p, ana.id).tasks.map((t) => t.title).sort(), ['Deep part', 'Part thrown first', 'Phase']);

  const gone = store.purgeTask(phase.id, ana.id);
  assert.equal(gone.files, 1, 'only the file of what went with the phase');
  assert.ok(!onDisk(aFile));
  assert.ok(onDisk(bFile) && onDisk(dFile), 'the parts thrown first keep theirs');
  const left = store.trashOf(p, ana.id).tasks;
  assert.deepEqual(left.map((t) => [t.title, t.file_count]).sort(), [['Deep part', 1], ['Part thrown first', 1]]);
  assert.equal(get('SELECT COUNT(*) AS n FROM projects_tasks WHERE id IN (?, ?, ?)', phase.id, stays.id, sub.id).n, 0);

  // Each comes back at the top, its phase gone; the sweep would have done the same as the hand.
  store.restoreTask(first.id, bea.id);
  assert.equal(store.getProjectTasks(p.id).find((t) => t.id === first.id).parent_id, null);
  assert.equal(filesOf(first.id).length, 1);
  store.purgeTask(deep.id, ana.id);
  assert.ok(!onDisk(dFile));
});

test('the owner’s plan sweeps the trash after its days, files and all', () => {
  const p = shared('Archive');
  const old = store.createTask(p.id, ana.id, { title: 'Old' });
  const recent = store.createTask(p.id, ana.id, { title: 'Recent' });
  const oldFile = fileOn(old.id, ana.id, 'old.pdf');
  const keep = store.createTask(p.id, ana.id, { title: 'Kept' });
  const looseOld = fileOn(keep.id, ana.id, 'loose-old.pdf');
  store.deleteTask(old.id, ana.id);
  store.deleteTask(recent.id, ana.id);
  run("UPDATE projects_tasks SET deleted_at = datetime('now', '-100 days') WHERE id = ?", old.id);
  run("UPDATE projects_task_files SET deleted_at = datetime('now', '-100 days'), deleted_by = ? WHERE id = ?", ana.id, looseOld.id);

  const removed = store.sweep();
  assert.ok(removed.trash >= 2 && removed.files >= 2, JSON.stringify(removed));
  assert.ok(!onDisk(oldFile) && !onDisk(looseOld));
  assert.deepEqual(store.trashOf(p, ana.id).tasks.map((t) => t.title), ['Recent']);
  assert.deepEqual(titles(p.id), ['Kept']);
});

test('a project about to go tells its owner on their devices and by email, also an archived one', async () => {
  const p = store.createProject(ana.id, { name: 'Wedding', color: '#0e7c86', icon: '💍' });
  run("UPDATE users SET email = 'ana@example.test', email_verified_at = datetime('now') WHERE id = ?", ana.id);
  run("UPDATE projects_projects SET status = 'archived', finished_at = ?, warned_at = NULL WHERE id = ?",
    new Date(Date.now() - 86 * 86400000).toISOString(), p.id);
  const pushed = [];
  const mailed = [];
  const push = suite.push;
  const notice = suite.shareMail.notice;
  suite.push = {
    subscriptionsOf: (ids) => ids.map((id) => ({ user_id: id, endpoint: `device-${id}` })),
    deliver: async (devices, message) => { pushed.push(message); },
  };
  suite.shareMail.notice = async (message) => { mailed.push(message); return true; };
  try {
    assert.equal(store.sweep().projects, 0, 'told, not deleted');
    assert.equal(pushed.length, 1);
    assert.equal(mailed.length, 1);
    assert.equal(mailed[0].to.id, ana.id);
    assert.equal(mailed[0].path, `?project=${p.id}`);
    assert.equal(mailed[0].name, 'Wedding');
    assert.equal(mailed[0].lead, pushed[0].body, 'the same words');
    assert.match(mailed[0].lead, /archived/);

    // Once: the next sweep says nothing again.
    store.sweep();
    assert.equal(mailed.length, 1);

    // With no device signed up the email still goes.
    run("UPDATE projects_projects SET warned_at = NULL WHERE id = ?", p.id);
    suite.push = null;
    store.sweep();
    assert.equal(mailed.length, 2);
  } finally {
    suite.push = push;
    suite.shareMail.notice = notice;
  }
});

test('the owner deleting a shared project tells the team, by push and by email (the kit’s tellGone)', async () => {
  const p = shared('Party');
  run("INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, 'viewer')", p.id, carl.id);
  run("UPDATE users SET email = 'bea@example.test', email_verified_at = datetime('now') WHERE id = ?", bea.id);
  const pushed = [];
  const mailed = [];
  const push = suite.push;
  const gone = suite.shareMail.gone;
  suite.push = {
    subscriptionsOf: (ids) => ids.map((id) => ({ user_id: id, endpoint: `device-${id}` })),
    deliver: async (devices, message) => { pushed.push({ to: devices.map((d) => d.user_id), message }); },
  };
  suite.shareMail.gone = async (notice) => { mailed.push(notice); return Boolean(notice.to.email); };
  try {
    const told = await store.ownership.tellGone({ kind: 'project', name: p.name, icon: p.icon, actorId: ana.id, audience: [ana.id, bea.id, carl.id] });
    assert.equal(told, 2);
    assert.deepEqual(pushed.map((m) => m.to[0]).sort(), [bea.id, carl.id].sort());
    assert.match(`${pushed[0].message.title} ${pushed[0].message.body}`, /Ana/);
    assert.deepEqual(mailed.map((m) => [m.kind, m.name, m.actor]), [['project', 'Party', 'Ana'], ['project', 'Party', 'Ana']]);
    // Once a day per sender and person, whatever is deleted (the suite's goneBrake, kept across
    // uses): a second project deleted the same day tells them nothing more.
    const again = await store.ownership.tellGone({ kind: 'project', name: 'Party 2', actorId: ana.id, audience: [bea.id, carl.id], id: p.id + 1 });
    assert.equal(again, 0);
    assert.equal(pushed.length, 2);
  } finally {
    suite.push = push;
    suite.shareMail.gone = gone;
  }
});
