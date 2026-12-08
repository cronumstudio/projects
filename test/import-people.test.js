/**
 * Who an imported task goes to (server/import.js peopleOf): whoever imports, by their own address,
 * name or username; the rest of the team only as its list shows them. Never by a teammate's
 * address: the dry run's count of assigned tasks would tell the owner whose an address is, which the
 * app shows nobody. In this process, on a database of its own.
 *
 *   npm test (node --test test/import-people.test.js for this alone)
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-import-people-'));
Object.assign(process.env, { DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false', HOT_RELOAD: 'false', PLANS: '' });

const { suite } = await import('../server/platform.js');
const { get, run } = suite.database;
const { importProject } = await import('../server/import.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const person = (username, displayName) => {
  const { id } = suite.accounts.create({ username, displayName, email: `${username}@example.com`, emailVerified: true });
  return get('SELECT * FROM users WHERE id = ?', id);
};

test('an imported task goes to a teammate by the name the team shows, never by their address', () => {
  const ana = person('ana', 'Ana');
  const bob = person('bob', 'Bob Builder');
  const file = { source: 'mspdi', project: { ref: 'probe-file-1', name: 'Probe' } };
  const made = importProject(ana, { ...file, import_id: 'run-probe-0001', tasks: [{ ref: '1', title: 'First' }] });
  run("INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, 'member')", made.project.id, bob.id);

  let n = 1;
  /** How many tasks a dry run of the same file says would be assigned, for one task with `resources`. */
  const assigned = (resources) => {
    n += 1;
    const answer = importProject(ana, { ...file, import_id: 'run-probe-0002', dry_run: true, tasks: [{ ref: String(n), title: 'Probe', resources }] });
    assert.equal(answer.project.id, made.project.id, 'into the project made before');
    return answer.counts.assigned;
  };

  assert.equal(assigned([{ email: bob.email }]), 0, 'a teammate’s address matches nobody');
  assert.equal(assigned([{ email: bob.email, name: 'Someone' }]), 0);
  assert.equal(assigned([{ name: 'bob builder' }]), 1, 'their name does');
  assert.equal(assigned([{ name: 'bob' }]), 1, 'and their username, shown with local accounts');
  assert.equal(assigned([{ email: ana.email }]), 1, 'whoever imports, by their own address');
  assert.equal(assigned([{ name: 'ana' }]), 1, '…and by their username');
});
