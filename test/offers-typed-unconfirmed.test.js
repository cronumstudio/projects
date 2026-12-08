/**
 * Migration 19 (offers-typed-unconfirmed): the places offered by email to an account that had only
 * typed the address into its profile, never confirming it, go; the offer under the address stays, for
 * whoever confirms it. Over a database that went through every migration before it as an install's
 * does —Projects' first, then the suite's—, and over a new one, where the suite's columns of users
 * only come after Projects' migrations.
 *
 *   npm test (node --test test/offers-typed-unconfirmed.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../server/suite/db.js';
import { migrate } from '../server/suite/migrate.js';
import { SUITE_MIGRATIONS } from '../server/suite/schema.js';
import { MIGRATIONS } from '../server/migrations.js';

const quiet = () => {};
const rows = (db, sql) => db.all(sql).map((r) => ({ ...r }));
const CONFIRMED = '2026-09-01T08:00:00.000Z';

test('migration 19 over an install’s database: a typed place of an account that never confirmed the address goes, the address’s offer stays', () => {
  const db = openDatabase({ path: ':memory:' });
  migrate(db, MIGRATIONS.filter((m) => m.version < 19), { scope: 'app', log: quiet });
  migrate(db, SUITE_MIGRATIONS, { scope: 'suite', log: quiet });
  db.run(`INSERT INTO users (id, username, display_name, email, email_verified_at) VALUES
    (1, 'ana', 'Ana', 'ana@example.com', ?), (2, 'ben', 'Ben', 'ben@example.com', ?),
    (3, 'mal', 'Mal', 'Mal@Example.com', NULL), (4, 'cid', 'Cid', 'cid@example.com', NULL),
    (5, 'dee', 'Dee', 'dee-now@example.com', NULL), (6, 'eli', 'Eli', NULL, NULL)`, CONFIRMED, CONFIRMED);
  db.exec(`
    INSERT INTO projects_projects (id, owner_id, name) VALUES (10, 1, 'Plan'), (11, 1, 'Another plan');
    INSERT INTO project_members (project_id, user_id, role) VALUES (10, 1, 'owner'), (11, 1, 'owner');
    INSERT INTO projects_address_offers (id, project_id, email, role, invited_by, created_at) VALUES
      (20, 10, 'ben@example.com', 'viewer', 1, '2026-10-01 10:00:00'),
      (21, 10, 'mal@example.com', 'member', 1, '2026-10-01 11:00:00'),
      (22, 10, 'cid@example.com', 'member', 1, '2026-10-01 12:00:00'),
      (23, 10, 'dee@example.com', 'viewer', 1, '2026-10-01 13:00:00');
    INSERT INTO projects_offers (project_id, user_id, role, invited_by, created_at, by_id) VALUES
      (10, 2, 'viewer', 1, '2026-10-01 10:00:00', 0),
      (10, 3, 'member', 1, '2026-10-01 11:00:00', 0),
      (10, 4, 'member', 1, '2026-10-01 12:00:00', 1),
      (10, 5, 'viewer', 1, '2026-10-01 13:00:00', 0),
      (10, 6, 'viewer', 1, '2026-10-01 14:00:00', 0),
      (11, 3, 'viewer', 1, '2026-10-02 09:00:00', 0);
  `);
  const others = () => JSON.stringify([
    rows(db, 'SELECT * FROM projects_address_offers ORDER BY id'),
    rows(db, 'SELECT * FROM project_members ORDER BY project_id, user_id'),
    rows(db, 'SELECT * FROM users ORDER BY id'),
  ]);
  const before = others();

  assert.deepEqual(migrate(db, MIGRATIONS, { scope: 'app', log: quiet }), [19]);
  assert.deepEqual(rows(db, 'SELECT project_id, user_id, role, by_id FROM projects_offers ORDER BY project_id, user_id'), [
    { project_id: 10, user_id: 2, role: 'viewer', by_id: 0 }, // confirmed its address
    { project_id: 10, user_id: 4, role: 'member', by_id: 1 }, // picked by name
    { project_id: 10, user_id: 5, role: 'viewer', by_id: 0 }, // has another address now
    { project_id: 10, user_id: 6, role: 'viewer', by_id: 0 }, // no address
    { project_id: 11, user_id: 3, role: 'viewer', by_id: 0 }, // nothing waits under its address there
  ], 'only the place typed to an address its account never confirmed goes, whatever its case');
  assert.equal(others(), before, 'the addresses’ offers, teams and people as they were');
  assert.deepEqual(migrate(db, MIGRATIONS, { scope: 'app', log: quiet }), [], 'it runs once');
  db.close();
});

test('migration 19 over a new database: nothing to do before the suite’s columns of users exist', () => {
  const db = openDatabase({ path: ':memory:' });
  assert.deepEqual(migrate(db, MIGRATIONS, { scope: 'app', log: quiet }), MIGRATIONS.map((m) => m.version));
  assert.ok(!db.columnsOf('users').includes('email_verified_at'), 'the suite adds it after Projects’ migrations');
  migrate(db, SUITE_MIGRATIONS, { scope: 'suite', log: quiet });
  assert.deepEqual(rows(db, 'SELECT * FROM projects_offers'), []);
  db.close();
});
