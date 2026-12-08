/**
 * A project's public page (public-page.js): its owner turns a link on, anyone with it sees the
 * project read only —its phases and tasks with their dates, never a task's notes, files or people—,
 * and turned off it stops working. Against a temporary database of this process, deleted at the end.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-public-'));
process.env.DATA_DIR = DATA_DIR;
process.env.HOT_RELOAD = 'false';

const { suite } = await import('../server/platform.js');
const { run, createUser } = await import('../server/db.js');
const store = await import('../server/store.js');
const pub = await import('../server/public-page.js');
const { PROJECTS_DATA } = await import('../server/portable.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const ana = createUser({ username: 'ana', display_name: 'Ana' });
const bea = createUser({ username: 'bea', display_name: 'Bea Secret' });
const p = store.createProject(ana.id, { name: 'Garden', color: '#0e7c86', icon: '🌱', end_date: '2027-06-30' });
// Bea manages it: she may change everything in it, but not make it public.
run("INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, 'manager')", p.id, bea.id);
const phase = store.createTask(p.id, ana.id, { title: 'Beds' });
const dug = store.createTask(p.id, ana.id, {
  title: 'Dig the beds', parent_id: phase.id, start_date: '2027-03-01', end_date: '2027-03-10',
  notes: 'Key under the pot: 4471.', assignee_id: bea.id,
});
store.updateTask(dug.id, ana.id, { status: 'done' });
store.createTask(p.id, ana.id, { title: 'Plant the beans', parent_id: phase.id, start_date: '2027-03-11', end_date: '2027-03-20' });
store.createTask(p.id, ana.id, { title: 'First harvest', start_date: '2027-06-30', end_date: '2027-06-30', is_milestone: true });
run(`INSERT INTO projects_task_files (task_id, user_id, path, name, mime, size)
     VALUES (?, ?, 'x/plan.pdf', 'secret-plan.pdf', 'application/pdf', 10)`, dug.id, ana.id);
const other = store.createProject(ana.id, { name: 'Other project', color: '#2564cf', icon: '📁' });
store.createTask(other.id, ana.id, { title: 'Not this one' });

const detail = (userId) => store.serializeProject(store.projectAccess(p.id, userId).project, userId);
const tokenOf = (url) => new URL(url).searchParams.get('p');
const status = (fn) => {
  try {
    fn();
    return 200;
  } catch (err) {
    return err.status;
  }
};

test('off by default: nobody sees anything', () => {
  assert.equal(detail(ana.id).public_url, null);
  assert.equal(status(() => pub.publicView('A'.repeat(32))), 404);
  assert.equal(status(() => pub.publicView('../etc')), 404);
  assert.equal(status(() => pub.publicView('')), 404);
});

test('turned on by its owner: a link, the same each time, and the page it opens', () => {
  const { url, since } = pub.openPublic(ana.id, p.id);
  assert.match(url, /\/shared\.html\?p=[A-Za-z0-9_-]{32}$/);
  assert.ok(since);
  assert.equal(pub.openPublic(ana.id, p.id).url, url);
  assert.equal(detail(ana.id).public_url, url);

  const page = pub.publicView(tokenOf(url));
  assert.equal(page.project.name, 'Garden');
  assert.equal(page.project.icon, '🌱');
  assert.equal(page.project.owner, 'Ana');
  assert.equal(page.project.end_date, '2027-06-30');
  assert.equal(page.project.total, 3);
  assert.equal(page.project.done_count, 1);
  assert.match(page.today, /^\d{4}-\d{2}-\d{2}$/);
  // The tree as the app has it: the phase, its parts under it, then the milestone.
  assert.deepEqual(page.tasks.map((t) => [t.title, t.depth, t.phase, t.done, t.milestone]), [
    ['Beds', 0, true, false, false],
    ['Dig the beds', 1, false, true, false],
    ['Plant the beans', 1, false, false, false],
    ['First harvest', 0, false, false, true],
  ]);
  const beds = page.tasks[0];
  assert.equal(beds.start_date, '2027-03-01');
  assert.equal(beds.end_date, '2027-03-20');
  assert.ok(beds.progress > 0 && beds.progress < 100);
  // What is never public: notes, files, who a task is given to or who wrote it, the team, the
  // owner's account, and anything of another project.
  const text = JSON.stringify(page);
  assert.doesNotMatch(text, /4471|secret-plan|Bea Secret|\bbea\b|assignee|notes|owner_id|public_token|members|Other project|Not this one/);
});

test('embedded: the same page, when the owner’s plan allows it (without PLANS, it does)', () => {
  const { url, embed } = pub.openPublic(ana.id, p.id);
  assert.equal(embed, true);
  const page = pub.publicView(tokenOf(url));
  assert.deepEqual(pub.publicView(tokenOf(url), { embed: true }), page);
  assert.equal('branded' in page, false, 'no mark to decide: embedded, it goes without one');
});

test('only its owner turns it on or off, and only she gets the link', () => {
  assert.equal(status(() => pub.openPublic(bea.id, p.id)), 403);
  assert.equal(status(() => pub.closePublic(bea.id, p.id)), 403);
  const stranger = createUser({ username: 'cid' });
  assert.equal(status(() => pub.openPublic(stranger.id, p.id)), 404, 'to someone outside, it doesn’t exist');
  assert.equal(detail(bea.id).public_url, undefined);
});

test('turned off, the link stops working; on again, it is a new one', () => {
  const before = pub.openPublic(ana.id, p.id).url;
  pub.closePublic(ana.id, p.id);
  assert.equal(status(() => pub.publicView(tokenOf(before))), 404);
  assert.equal(detail(ana.id).public_url, null);
  const after = pub.openPublic(ana.id, p.id).url;
  assert.notEqual(after, before);
  assert.equal(pub.publicView(tokenOf(after)).project.name, 'Garden');
});

/**
 * Its dialog reads it without turning it on: it read with the POST
 * that turns it on, so a page turned off on another device came back on, under a new link, as soon
 * as its dialog opened where the copy still showed it on.
 */
test('reading it, as its dialog does, never turns it on: off it says so, on it gives the link it has', async () => {
  const { createRouter } = await import('../server/suite/http.js');
  const routes = createRouter();
  pub.publicRoutes(routes);
  /** GET /api/projects/:id/public as `userId`, through its route: → [status, answer]. */
  const get = async (userId, projectId) => {
    const found = routes.match('GET', `/api/projects/${projectId}/public`);
    const res = { status: 0, body: '', setHeader() {}, writeHead(code) { this.status = code; }, end(text) { this.body = text; } };
    try {
      await found.handler({ user: { id: userId }, params: found.params, res, query: new URLSearchParams() });
    } catch (err) {
      return [err.status, null];
    }
    return [res.status, JSON.parse(res.body)];
  };

  pub.closePublic(ana.id, p.id);
  assert.deepEqual(await get(ana.id, p.id), [200, { url: null, since: null, embed: true }]);
  assert.deepEqual(await get(ana.id, p.id), [200, { url: null, since: null, embed: true }], 'read again, still off');
  assert.equal(detail(ana.id).public_url, null, 'nothing was turned on');

  const on = pub.openPublic(ana.id, p.id);
  const [status, read] = await get(ana.id, p.id);
  assert.equal(status, 200);
  assert.deepEqual(read, { url: on.url, since: on.since, embed: true }, 'the link it has, the same as turning it on gives');
  assert.deepEqual(pub.readPublic(ana.id, p.id), read);

  // Its owner's alone, as turning it on: a teammate gets a 403, someone outside a 404.
  assert.equal((await get(bea.id, p.id))[0], 403);
  assert.equal((await get(createUser({ username: 'dan' }).id, p.id))[0], 404);
});

test('a copy of the data never carries the link', async () => {
  const fs = await import('node:fs');
  const { openZip } = await import('../server/suite/zip.js');
  pub.openPublic(ana.id, p.id);
  const file = path.join(DATA_DIR, 'ana-copy.zip');
  await suite.portabilityFor(PROJECTS_DATA, { version: '1.0.0' }).prepareExport({ scope: 'account', userId: ana.id })
    .write(fs.createWriteStream(file));
  const zip = await openZip(file);
  const [row] = JSON.parse((await zip.read('data/projects_projects.json')).toString('utf8'));
  await zip.close();
  assert.equal(row.name, 'Garden');
  assert.ok(!('public_token' in row) && !('public_since' in row), 'on here, and in the copy neither the link nor since when');
});

/* ---------------- what Projects had from the other modules ---------------- */

test('read without turning it on: GET says how it is, and never switches it on', () => {
  pub.closePublic(ana.id, p.id);
  assert.deepEqual(pub.readPublic(ana.id, p.id), { url: null, since: null, embed: pub.openPublic(ana.id, p.id).embed });
  const { url } = pub.readPublic(ana.id, p.id);
  assert.ok(url, 'turned on just above, the read gives its link');
  pub.closePublic(ana.id, p.id);
  assert.equal(pub.readPublic(ana.id, p.id).url, null);
  assert.equal(detail(ana.id).public_url, null, 'reading it left it off');
  assert.equal(status(() => pub.readPublic(bea.id, p.id)), 403, 'a teammate neither reads its link');
});

test('the owner\'s name, never their username: an account without a name of its own shows none', () => {
  const eva = createUser({ username: 'eva', display_name: 'eva' });
  const mine = store.createProject(eva.id, { name: 'Shelf', color: '#0e7c86', icon: '📚' });
  assert.equal(pub.publicView(tokenOf(pub.openPublic(eva.id, mine.id).url)).project.owner, null);
});

test('an owner whose account is switched off shows nothing; switched on again, the same link', () => {
  const token = tokenOf(pub.openPublic(ana.id, p.id).url);
  run("UPDATE users SET disabled_at = '2026-11-13T10:00:00Z' WHERE id = ?", ana.id);
  assert.equal(status(() => pub.publicView(token)), 404);
  run('UPDATE users SET disabled_at = NULL WHERE id = ?', ana.id);
  assert.equal(pub.publicView(token).project.name, 'Garden');
});

test('handed over when its owner leaves, the page goes off: the heir never published it', () => {
  const ruth = createUser({ username: 'ruth', display_name: 'Ruth' });
  const kept = store.createProject(ruth.id, { name: 'Kept', color: '#0e7c86', icon: '🗂️' });
  run("INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, 'manager')", kept.id, bea.id);
  const token = tokenOf(pub.openPublic(ruth.id, kept.id).url);
  assert.deepEqual(store.handOverSharedProjects(ruth.id), [kept.id]);
  assert.equal(status(() => pub.publicView(token)), 404, 'nor with Bea\'s name on it');
  assert.equal(pub.readPublic(bea.id, kept.id).url, null);
});
