/**
 * The brake on invitations (team.js, suite-core share-brake.js) with a clock of the test's own:
 * twenty new offers an hour per person, by email whatever the address, and one notice a day per
 * sender and recipient however often an offer is taken back and made again. Against a temporary
 * database of this process, deleted at the end.
 *
 *   npm test (node --test test/team-brake.test.js for this alone)
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-team-brake-'));
Object.assign(process.env, { DATA_DIR, HOT_RELOAD: 'false', BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });

const { suite } = await import('../server/platform.js');
const { get, run } = suite.database;
const store = await import('../server/store.js');
const team = await import('../server/team.js');
const { OFFERS_PER_HOUR } = await import('../server/suite/share-brake.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const HOUR = 60 * 60 * 1000;
let now = Date.parse('2026-11-10T09:00:00Z');
const processBrake = team.useShareBrake({ clock: () => now });

const person = (name) => {
  const made = suite.accounts.create({ username: name, password: `${name}-secret-1`, email: `${name}@example.test`, emailVerified: true, displayName: name });
  return get('SELECT * FROM users WHERE id = ?', made.id);
};
const ana = person('ana');
const ben = person('ben');
const project = store.createProject(ana.id, { name: 'Brake', color: '#0e7c86', icon: 'B' });
const refusal = (fn) => {
  try {
    fn();
    return null;
  } catch (err) {
    return err;
  }
};

test('twenty new offers an hour by email, whatever the address; then 429 until the hour has passed', () => {
  for (let i = 0; i < OFFERS_PER_HOUR; i++) team.offerByEmail(project, ana, `guest${i}@nowhere.test`, 'viewer');
  const over = refusal(() => team.offerByEmail(project, ana, 'one-more@nowhere.test', 'viewer'));
  assert.equal(over?.status, 429);
  assert.equal(over.code, 'share_limit');
  assert.equal(over.extra.retry_after, 3600, 'the whole hour, at the same instant');
  const known = refusal(() => team.offerByEmail(project, ana, 'ben@example.test', 'viewer'));
  assert.equal(known?.code, 'share_limit', 'an address with an account is refused alike');
  assert.equal(get("SELECT COUNT(*) AS n FROM projects_address_offers WHERE email IN ('one-more@nowhere.test', 'ben@example.test')").n, 0);
  assert.equal(get('SELECT 1 AS x FROM projects_offers WHERE user_id = ?', ben.id), undefined, 'nothing offered past the limit');
  now += 30 * 60 * 1000;
  assert.equal(refusal(() => team.offerByEmail(project, ana, 'one-more@nowhere.test', 'viewer'))?.extra.retry_after, 1800);
  now += 30 * 60 * 1000;
  assert.equal(refusal(() => team.offerByEmail(project, ana, 'one-more@nowhere.test', 'viewer')), null, 'an hour later it goes');
});

/** The suite's invitation email, counted: → the ids it went to. */
function countingMail(t) {
  const told = [];
  const kept = suite.shareMail;
  suite.shareMail = async ({ to }) => { told.push(to.id); return true; };
  t.after(() => { suite.shareMail = kept; });
  return told;
}
const offerToBen = () => team.offerByEmail(project, ana, 'ben@example.test', 'member');
const takeBackFromBen = () => {
  const offer = get("SELECT id FROM projects_address_offers WHERE email = 'ben@example.test' AND project_id = ?", project.id);
  team.withdrawAddressOffer(project.id, ana, offer.id);
};

test('one notice a day per sender and recipient, however often it is taken back and offered again', (t) => {
  const told = countingMail(t);
  now += 2 * HOUR;
  offerToBen();
  assert.deepEqual(told, [ben.id], 'the first offer is told');
  takeBackFromBen();
  offerToBen();
  takeBackFromBen();
  offerToBen();
  assert.deepEqual(told, [ben.id], 'offering again the same day is not');
  now += 24 * HOUR;
  takeBackFromBen();
  offerToBen();
  assert.deepEqual(told, [ben.id, ben.id], 'the next day it is');
  takeBackFromBen();
});

test('the process\'s own brake keeps the day\'s notices where a restart doesn\'t forget them', (t) => {
  team.useShareBrake(processBrake);
  const told = countingMail(t);
  run("DELETE FROM notice_log WHERE kind LIKE 'offer:%'");
  offerToBen();
  takeBackFromBen();
  offerToBen();
  assert.deepEqual(told, [ben.id], 'once');
  assert.ok(get("SELECT 1 AS x FROM notice_log WHERE user_id = ? AND kind = ?", ben.id, `offer:${ana.id}`), 'in notice_log');
  run("DELETE FROM notice_log WHERE kind LIKE 'offer:%'");
  takeBackFromBen();
  offerToBen();
  assert.deepEqual(told, [ben.id, ben.id], 'a day later, as the log says');
});

test('one\'s own address is refused as in every module (share_with_self), and the brake counts nothing for it', () => {
  const own = refusal(() => team.offerByEmail(project, ana, 'ANA@example.test', 'member'));
  assert.equal(own?.code, 'share_with_self');
  assert.equal(own?.status, 400);
  assert.equal(get("SELECT COUNT(*) AS n FROM projects_address_offers WHERE email = 'ana@example.test'").n, 0, 'no offer waits under it');
});
