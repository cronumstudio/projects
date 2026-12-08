/**
 * Migration 17 (offers-picked-by-id): each place offered to an account says whether it was made by
 * picking the person (by_id 1) or by typing an address (0). Over a database that went through every
 * migration before it as an install's does —Projects' first, then the suite's—, with people,
 * projects, teams, places offered by address and places offered to accounts in it: what it makes of
 * each place waiting, and that every other row and column stays as it was. And over a new database,
 * where the suite's email column only comes after Projects' migrations.
 *
 *   npm test (node --test test/offers-picked-by-id.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../server/suite/db.js';
import { migrate } from '../server/suite/migrate.js';
import { SUITE_MIGRATIONS } from '../server/suite/schema.js';
import { MIGRATIONS } from '../server/migrations.js';

const quiet = () => {};
const before17 = MIGRATIONS.filter((m) => m.version < 17);
const rows = (db, sql) => db.all(sql).map((r) => ({ ...r }));

test('migration 17 over an install’s database with places waiting: picked where nothing waits under their address, else typed', () => {
  const db = openDatabase({ path: ':memory:' });
  // An install as it was before: Projects' migrations to 16, then the suite's (which add the email).
  migrate(db, before17, { scope: 'app', log: quiet });
  migrate(db, SUITE_MIGRATIONS, { scope: 'suite', log: quiet });
  assert.ok(!db.columnsOf('projects_offers').includes('by_id'));
  db.exec(`
    INSERT INTO users (id, username, display_name, email) VALUES
      (1, 'ana', 'Ana', 'ana@example.com'), (2, 'ben', 'Ben', 'ben@example.com'), (3, 'cid', 'Cid', 'cid@example.com'),
      (4, 'dora', 'Dora', 'Dora@Example.com'), (5, 'eli', 'Eli', NULL), (6, 'fer', 'Fer', 'fer@example.com'), (7, 'gus', 'Gus', 'gus@example.com');
    INSERT INTO projects_projects (id, owner_id, name) VALUES (10, 1, 'Reforma'), (11, 1, 'Jardín'), (12, 7, 'De Gus');
    INSERT INTO project_members (project_id, user_id, role, created_at) VALUES
      (10, 1, 'owner', '2026-09-01 08:00:00'), (11, 1, 'owner', '2026-09-01 08:00:00'), (12, 7, 'owner', '2026-09-01 08:00:00'),
      (10, 7, 'manager', '2026-09-02 08:00:00');
    -- Places offered by address: Ben's and Dora's (in another case) and Fer's in the first project, an address
    -- nobody has, and Fer's in Gus's project.
    INSERT INTO projects_address_offers (id, project_id, email, role, invited_by, created_at) VALUES
      (20, 10, 'ben@example.com', 'viewer', 1, '2026-10-01 10:00:00'),
      (21, 10, 'dora@example.com', 'member', 7, '2026-10-01 11:00:00'),
      (22, 10, 'nadie@example.com', 'member', 1, '2026-10-01 12:00:00'),
      (23, 10, 'fer@example.com', 'manager', 1, '2026-10-01 13:00:00'),
      (24, 12, 'fer@example.com', 'member', 7, '2026-10-01 14:00:00');
    -- Places waiting: Ben and Dora behind their addresses, Cid picked, Eli with no email, Fer behind
    -- his address in the first project and picked in the second, where nothing waits under it, and Gus's offer to
    -- Ben, whose address waits in another project only.
    INSERT INTO projects_offers (project_id, user_id, role, invited_by, created_at) VALUES
      (10, 2, 'viewer', 1, '2026-10-01 10:00:00'),
      (10, 4, 'member', 7, '2026-10-01 11:00:00'),
      (10, 3, 'member', 1, '2026-10-02 09:00:00'),
      (10, 5, 'viewer', NULL, '2026-10-02 10:00:00'),
      (10, 6, 'manager', 1, '2026-10-01 13:00:00'),
      (11, 6, 'viewer', 1, '2026-10-03 09:00:00'),
      (12, 2, 'member', 7, '2026-10-03 10:00:00');
  `);
  // Each place whole; `when` keeps the statement apart from the one prepared before the column came
  // (a statement prepared before keeps the columns it had).
  const offers = (when = 'before') => rows(db, `SELECT * FROM projects_offers /* ${when} */ ORDER BY project_id, user_id`);
  const others = () => JSON.stringify([
    rows(db, 'SELECT * FROM project_members ORDER BY project_id, user_id'),
    rows(db, 'SELECT * FROM projects_address_offers ORDER BY id'),
    rows(db, 'SELECT * FROM projects_projects ORDER BY id'),
    rows(db, 'SELECT * FROM users ORDER BY id'),
  ]);
  const offersBefore = offers();
  const othersBefore = others();
  assert.equal(offersBefore.length, 7);

  assert.deepEqual(migrate(db, MIGRATIONS.filter((m) => m.version <= 17), { scope: 'app', log: quiet }), [17]);
  assert.deepEqual(migrate(db, SUITE_MIGRATIONS, { scope: 'suite', log: quiet }), [], 'the suite’s, as they were');
  const after = offers('after');
  assert.deepEqual(Object.keys(after[0]), [...Object.keys(offersBefore[0]), 'by_id']);
  assert.deepEqual(after.map(({ by_id: _, ...row }) => row), offersBefore, 'every place as it was, but for its new column');
  assert.deepEqual(after.map((o) => [o.project_id, o.user_id, o.by_id]), [
    [10, 2, 0], // behind ben@ in the first project
    [10, 3, 1], // picked: nothing under cid@
    [10, 4, 0], // behind dora@, whatever its case
    [10, 5, 1], // no email: picked
    [10, 6, 0], // behind fer@ in the first project
    [11, 6, 1], // fer@ waits in the first project, not in the second: picked
    [12, 2, 1], // ben@ waits in the first project, not in Gus's: picked
  ]);
  assert.equal(others(), othersBefore, 'teams, addresses, projects and people as they were');

  // From now on, a place offered with no say is typed; and the migration runs once.
  db.exec("INSERT INTO projects_offers (project_id, user_id, role) VALUES (11, 3, 'member')");
  assert.equal(db.get('SELECT by_id FROM projects_offers WHERE project_id = 11 AND user_id = 3').by_id, 0);
  const now = offers('after');
  assert.deepEqual(migrate(db, MIGRATIONS.filter((m) => m.version <= 17), { scope: 'app', log: quiet }), []);
  assert.deepEqual(offers('after'), now);
  db.close();
});

test('migration 17 over a new database: the column, and no backfill before the suite’s email exists', () => {
  const db = openDatabase({ path: ':memory:' });
  assert.deepEqual(migrate(db, MIGRATIONS, { scope: 'app', log: quiet }), MIGRATIONS.map((m) => m.version));
  assert.ok(!db.columnsOf('users').includes('email'), 'the suite adds it after Projects’ migrations');
  migrate(db, SUITE_MIGRATIONS, { scope: 'suite', log: quiet });
  const by = db.all('PRAGMA table_info(projects_offers)').find((c) => c.name === 'by_id');
  assert.deepEqual([by.type, by.notnull, by.dflt_value], ['INTEGER', 1, '0']);
  db.close();
});
