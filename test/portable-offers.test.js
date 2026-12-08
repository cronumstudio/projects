/**
 * The places offered by address in copies (portable.js): the whole
 * install's copy carries them, with who offered them; someone's own copy carries the ones of their
 * projects, but its import brings none, so a file anyone can write can't go round the brake an
 * invitation has. The offers to an account (projects_offers) travel in no copy and no copy counts
 * them: counted in the copy of whoever made them, they would tell which addresses have an account.
 *
 *   npm test (node --test test/portable-offers.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-portable-offers-'));
Object.assign(process.env, { DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { suite } = await import('../server/platform.js');
const { accounts } = suite;
const { get, all, run } = suite.database;
const store = await import('../server/store.js');
const { PROJECTS_DATA } = await import('../server/portable.js');
await import('../server/module.js');

const portability = suite.portabilityFor(PROJECTS_DATA, { version: '1.0.0' });
const person = (name) => accounts.byId(accounts.create({
  username: name, password: `${name}-secret-1`, email: `${name}@example.com`, displayName: name,
}).id);

const ana = person('ana');
const bea = person('bea');
const dee = person('dee');
const p = store.createProject(ana.id, { name: 'Offered', color: '#0e7c86', icon: 'O' });
run("INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, 'manager')", p.id, bea.id);
store.offerAddress(p.id, ana.id, 'nobody@nowhere.test', 'member');
store.offerAddress(p.id, bea.id, 'dee@example.com', 'viewer');
store.offerMember(p.id, bea.id, dee.id, 'viewer');

async function exported(scope, userId = null) {
  const file = path.join(DATA_DIR, `${scope}-${userId ?? 'all'}.zip`);
  await portability.prepareExport({ scope, userId }).write(fs.createWriteStream(file));
  const archive = await portability.readArchive(file, { by: scope === 'install' ? 'install' : 'account' });
  await archive.zip.close();
  return { file, archive };
}

test('the whole install’s copy carries the offers by address, with who made them', async () => {
  const { archive } = await exported('install');
  const offers = archive.tables.get('projects_address_offers').map((o) => [o.email, o.role, o.invited_by]).sort();
  assert.deepEqual(offers, [['dee@example.com', 'viewer', bea.id], ['nobody@nowhere.test', 'member', ana.id]]);
  assert.ok(!('projects_offers' in PROJECTS_DATA.tables), 'the offers to an account are not declared');
});

test('someone’s own copy carries them, says nothing of the offers to accounts, and its import brings none', async () => {
  const { file, archive } = await exported('account', ana.id);
  assert.equal(archive.tables.get('projects_address_offers').length, 2);
  assert.equal(archive.manifest.left_out?.projects_offers, undefined, 'never counted: it would tell an address has an account');

  const cat = person('cat');
  await portability.applyFile(file, { mode: 'account', user: cat, by: 'account' });
  const mine = all('SELECT id FROM projects_projects WHERE owner_id = ?', cat.id);
  assert.equal(mine.length, 1, 'the project came in');
  assert.equal(get('SELECT COUNT(*) AS n FROM projects_address_offers WHERE project_id = ?', mine[0].id).n, 0);
  assert.equal(get('SELECT COUNT(*) AS n FROM projects_address_offers WHERE project_id = ?', p.id).n, 2, 'the original’s stay');
});
