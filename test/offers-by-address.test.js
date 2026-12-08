/**
 * A place in a project offered by email, step by step, as the share dialog and the assistant get it:
 * what each route answers, what waits under the address and for whom, who is told (the email, the
 * push, the live channel) and what /admin › Activity notes. With an account behind the address and
 * without, changed and taken back by the offer's row, claimed by whoever signs up with the address,
 * accepted, declined, and past the brake. In this process, on a database of its own.
 *
 *   npm test (node --test test/offers-by-address.test.js for this alone)
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-offers-'));
Object.assign(process.env, { DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false', HOT_RELOAD: 'false', PLANS: '' });

const { suite } = await import('../server/platform.js');
const { get, all, run } = suite.database;
const store = await import('../server/store.js');
const { api } = await import('../server/api.js');
const { TOOLS } = await import('../server/mcp-tools.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

/* ------------------------------ who is told ------------------------------ */

/** Every notice, in the order it went: emails, pushes, the live channel and the activity log. */
let told = [];
const devices = new Set();
suite.shareMail = Object.assign((n) => {
  told.push(['email', n.to.id, n.kind, n.name, n.icon, n.role]);
  return Promise.resolve(true);
}, {
  stranger: (n) => {
    told.push(['stranger', n.email, n.inviter.id, n.kind, n.name, n.icon, n.role]);
    return Promise.resolve(true);
  },
});
suite.push = {
  ...suite.push,
  subscriptionsOf: (ids) => ids.filter((id) => devices.has(id)).map((id) => ({ id, user_id: id, lang: 'es', endpoint: `device-${id}` })),
  deliver: async (subscriptions, payload) => { told.push(['push', subscriptions.map((s) => s.user_id), payload.tag]); },
};
suite.live.publish = ({ audience, data }) => told.push(['live', audience, data.type, data.project_id]);
suite.audit.record = ({ action, actor, targetType, targetId, meta }) => told.push(['audit', action, actor?.id ?? actor, targetType, targetId, meta]);
/** What was told while `fn` ran. */
async function telling(fn) {
  told = [];
  const value = await fn();
  return { value, told };
}

/* -------------------------------- requests -------------------------------- */

/** A request through Projects' routes as the server makes it. → { status, body } or { status, error, extra }. */
async function call(user, method, url, body) {
  const found = api.match(method, url);
  assert.ok(found?.handler, `${method} ${url} is a route`);
  const raw = body === undefined ? '' : JSON.stringify(body);
  const req = Readable.from(raw ? [Buffer.from(raw)] : []);
  req.headers = { 'content-type': 'application/json', 'accept-language': 'es' };
  let status = 0;
  let text = '';
  const res = { setHeader() {}, writeHead: (s) => { status = s; }, end: (b) => { text = b ?? ''; } };
  try {
    await found.handler({ req, res, params: found.params, user, url: new URL(url, 'http://127.0.0.1') });
  } catch (err) {
    if (!err?.status) throw err;
    return { status: err.status, error: err.code, ...(Object.keys(err.extra ?? {}).length ? { extra: err.extra } : {}) };
  }
  return { status, body: text ? JSON.parse(text) : null };
}

let people = 0;
const person = (name, { verified = true } = {}) => {
  people += 1;
  const { id } = suite.accounts.create({ username: `${name.toLowerCase()}${people}`, displayName: name, email: `${name.toLowerCase()}${people}@ejemplo.com`, emailVerified: verified });
  return get('SELECT * FROM users WHERE id = ?', id);
};
const projectOf = (user, name) => store.createProject(user.id, { name, color: '#0e7c86', icon: '🏠' });
const SQL_TIME = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/;
/** An answer with its dates as `<when>`, once each was checked to be one. */
const dated = (value) => JSON.parse(JSON.stringify(value), (key, v) => {
  if (key !== 'created_at') return v;
  assert.match(String(v), SQL_TIME, 'a date');
  return '<when>';
});
const offersOf = (projectId) => all('SELECT email, role, invited_by FROM projects_address_offers WHERE project_id = ? ORDER BY id', projectId).map((o) => ({ ...o }));
const offerId = (projectId, email) => get('SELECT id FROM projects_address_offers WHERE project_id = ? AND email = ?', projectId, email)?.id;
const placesOf = (projectId) => ({
  offers: all('SELECT user_id, role FROM projects_offers WHERE project_id = ? ORDER BY user_id', projectId).map((o) => ({ ...o })),
  members: all("SELECT user_id, role FROM project_members WHERE project_id = ? AND role <> 'owner' ORDER BY user_id", projectId).map((m) => ({ ...m })),
});
const team = async (user, projectId) => dated((await call(user, 'GET', `/api/projects/${projectId}/members`)).body);
const offeredTo = async (user) => (await call(user, 'GET', '/api/bootstrap')).body.offers.map((o) => [o.id, o.role]);

/* --------------------------------- steps --------------------------------- */

test('by email: the same answer and the same notices with an account behind the address and without', async () => {
  const ana = person('Ana');
  const ben = person('Ben');
  devices.add(ben.id);
  const p = projectOf(ana, 'Reforma');

  const toBen = await telling(() => call(ana, 'POST', `/api/projects/${p.id}/members`, { email: ben.email.toUpperCase(), role: 'viewer' }));
  assert.equal(toBen.value.status, 202);
  assert.equal(toBen.value.body.offered, true);
  assert.equal(toBen.value.body.id, p.id);
  assert.deepEqual(toBen.told, [
    ['email', ben.id, 'project', 'Reforma', '🏠', 'Read only'],
    ['push', [ben.id], `share-projects-${p.id}`],
    ['live', [ana.id], 'member', p.id],
    ['live', [ben.id], 'offer', null],
    ['audit', 'share.offer', ana.id, 'project', p.id, { module: 'projects', address: true, role: 'viewer' }],
  ]);
  const toNobody = await telling(() => call(ana, 'POST', `/api/projects/${p.id}/members`, { email: 'nadie@ejemplo.com' }));
  assert.deepEqual(toNobody.value, toBen.value, 'the very same answer');
  assert.deepEqual(toNobody.told, [
    ['stranger', 'nadie@ejemplo.com', ana.id, 'project', 'Reforma', '🏠', 'Can edit'],
    ['live', [ana.id], 'member', p.id],
    ['live', [], 'offer', null],
    ['audit', 'share.offer', ana.id, 'project', p.id, { module: 'projects', address: true, role: 'member' }],
  ]);

  assert.deepEqual(offersOf(p.id), [
    { email: ben.email, role: 'viewer', invited_by: ana.id },
    { email: 'nadie@ejemplo.com', role: 'member', invited_by: ana.id },
  ]);
  assert.match(get('SELECT created_at FROM projects_address_offers WHERE project_id = ? LIMIT 1', p.id).created_at, SQL_TIME);
  assert.deepEqual(placesOf(p.id), { offers: [{ user_id: ben.id, role: 'viewer' }], members: [] });
  assert.deepEqual(await offeredTo(ben), [[p.id, 'viewer']]);
  const rows = [
    { user: { id: -offerId(p.id, ben.email), name: ben.email, email: ben.email }, permission: 'viewer', accepted: false, created_at: '<when>' },
    { user: { id: -offerId(p.id, 'nadie@ejemplo.com'), name: 'nadie@ejemplo.com', email: 'nadie@ejemplo.com' }, permission: 'member', accepted: false, created_at: '<when>' },
  ];
  assert.deepEqual(await team(ana, p.id), { role: 'owner', manage: true, owner: { id: ana.id, name: 'Ana', color: '#2564cf' }, shares: rows });
  const settings = (await call(ana, 'GET', '/api/project-sharing')).body.mine.find((m) => m.id === p.id);
  assert.deepEqual(dated(settings.people), rows);

  // Offered again with another role: the same answer, nobody told twice, both offers follow. The
  // place waiting behind the address isn't among the project's invitations: that list would tell.
  const again = await telling(() => call(ana, 'POST', `/api/projects/${p.id}/members`, { email: ben.email, role: 'member' }));
  assert.deepEqual([again.value.status, again.value.body.offered], [202, true]);
  assert.deepEqual([toBen.value.body.invitations, again.value.body.invitations], [[], []]);
  assert.deepEqual((await call(ana, 'GET', `/api/projects/${p.id}`)).body.invitations, []);
  assert.deepEqual(store.listProjects(ana.id).find((x) => x.id === p.id).invitations, [], 'nor in the list of projects');
  assert.deepEqual(again.told, [
    ['live', [ana.id], 'member', p.id],
    ['live', [ben.id], 'offer', null],
    ['audit', 'share.offer', ana.id, 'project', p.id, { module: 'projects', address: true, role: 'member' }],
  ]);
  assert.deepEqual(offersOf(p.id)[0], { email: ben.email, role: 'member', invited_by: ana.id });
  assert.deepEqual(placesOf(p.id).offers, [{ user_id: ben.id, role: 'member' }]);
});

test('by the offer’s row: PATCH and DELETE …/members/-<id>, the same with an account behind it and without', async () => {
  const ana = person('Ana');
  const ben = person('Ben');
  const p = projectOf(ana, 'Jardín');
  await call(ana, 'POST', `/api/projects/${p.id}/members`, { email: ben.email, role: 'member' });
  await call(ana, 'POST', `/api/projects/${p.id}/members`, { email: 'nadie@ejemplo.com', role: 'member' });
  const bens = offerId(p.id, ben.email);
  const nobodys = offerId(p.id, 'nadie@ejemplo.com');

  const changed = await telling(() => call(ana, 'PATCH', `/api/projects/${p.id}/members/-${bens}`, { role: 'viewer' }));
  assert.deepEqual(dated(changed.value), { status: 200, body: { user: { id: -bens, name: ben.email, email: ben.email }, permission: 'viewer', accepted: false, created_at: '<when>' } });
  assert.deepEqual(changed.told, [
    ['live', [ana.id], 'member', p.id],
    ['live', [ben.id], 'offer', null],
    ['audit', 'share.change', ana.id, 'project', p.id, { module: 'projects', address: true, role: 'viewer' }],
  ]);
  assert.deepEqual(placesOf(p.id).offers, [{ user_id: ben.id, role: 'viewer' }], 'the account behind it follows');
  const changedNobody = await telling(() => call(ana, 'PATCH', `/api/projects/${p.id}/members/-${nobodys}`, { role: 'viewer' }));
  assert.deepEqual(dated(changedNobody.value), { status: 200, body: { user: { id: -nobodys, name: 'nadie@ejemplo.com', email: 'nadie@ejemplo.com' }, permission: 'viewer', accepted: false, created_at: '<when>' } });
  assert.deepEqual(changedNobody.told, [
    ['live', [ana.id], 'member', p.id],
    ['live', [], 'offer', null],
    ['audit', 'share.change', ana.id, 'project', p.id, { module: 'projects', address: true, role: 'viewer' }],
  ]);
  assert.deepEqual(await call(ana, 'PATCH', `/api/projects/${p.id}/members/-${nobodys}`, {}), { status: 400, error: 'field_required', extra: { field: 'role' } });
  assert.deepEqual(await call(ana, 'PATCH', `/api/projects/${p.id}/members/-${nobodys}`, { role: 'admin' }),
    { status: 400, error: 'field_invalid', extra: { field: 'role', options: ['manager', 'member', 'viewer'] } });
  assert.deepEqual(await call(ana, 'PATCH', `/api/projects/${p.id}/members/-999999`, { role: 'viewer' }), { status: 404, error: 'not_found' });
  assert.deepEqual(await call(ana, 'PATCH', `/api/projects/${p.id}/members/0`, { role: 'viewer' }), { status: 404, error: 'not_found' });
  assert.deepEqual(await call(ben, 'PATCH', `/api/projects/${p.id}/members/-${bens}`, { role: 'member' }), { status: 404, error: 'project_not_found' }, 'only who manages it');
  // By the account's own id, its place waiting behind the address answers as one that isn't there,
  // even with local accounts, where whoever manages it sees every offer; nothing changes.
  assert.deepEqual(await call(ana, 'PATCH', `/api/projects/${p.id}/members/${ben.id}`, { role: 'member' }), { status: 404, error: 'not_found' });
  assert.deepEqual(offersOf(p.id).map((o) => o.role), ['viewer', 'viewer']);
  assert.deepEqual((await telling(() => call(ana, 'DELETE', `/api/projects/${p.id}/members/${ben.id}`))).told,
    [['live', [ana.id], 'member', p.id], ['live', [], 'project', null], ['audit', 'share.remove', ana.id, 'project', p.id, { module: 'projects', user_id: ben.id }]],
    'taken out by its id: as a place that isn\u2019t there');
  assert.deepEqual(placesOf(p.id).offers, [{ user_id: ben.id, role: 'viewer' }]);

  assert.deepEqual(await call(ben, 'DELETE', `/api/projects/${p.id}/members/-${bens}`), { status: 404, error: 'project_not_found' }, 'only who manages it');
  const back = await telling(() => call(ana, 'DELETE', `/api/projects/${p.id}/members/-${bens}`));
  assert.equal(back.value.status, 200);
  assert.equal(back.value.body.id, p.id);
  assert.deepEqual(back.told, [
    ['live', [ana.id], 'member', p.id],
    ['live', [ben.id], 'project', null],
    ['audit', 'share.remove', ana.id, 'project', p.id, { module: 'projects', address: true }],
  ]);
  const backNobody = await telling(() => call(ana, 'DELETE', `/api/projects/${p.id}/members/-${nobodys}`));
  assert.deepEqual(backNobody.value, back.value);
  assert.deepEqual(backNobody.told, [
    ['live', [ana.id], 'member', p.id],
    ['live', [], 'project', null],
    ['audit', 'share.remove', ana.id, 'project', p.id, { module: 'projects', address: true }],
  ]);
  assert.deepEqual([offersOf(p.id), placesOf(p.id), await offeredTo(ben)], [[], { offers: [], members: [] }, []]);
  assert.deepEqual(await call(ana, 'DELETE', `/api/projects/${p.id}/members/-${bens}`), { status: 404, error: 'not_found' }, 'one taken back already');
});

test('whoever signs up with the address later finds the place, once it is confirmed', async () => {
  const ana = person('Ana');
  const p = projectOf(ana, 'Mudanza');
  await call(ana, 'POST', `/api/projects/${p.id}/members`, { email: `carla${people + 1}@ejemplo.com`, role: 'viewer' });
  const carla = person('Carla');
  await call(ana, 'POST', `/api/projects/${p.id}/members`, { email: `eva${people + 1}@ejemplo.com` });
  const eva = person('Eva', { verified: false });

  assert.deepEqual(await offeredTo(eva), [], 'not confirmed: nothing');
  assert.deepEqual(await call(eva, 'POST', `/api/projects/${p.id}/accept`, {}), { status: 404, error: 'no_pending_invitation' });
  assert.deepEqual(await offeredTo(carla), [[p.id, 'viewer']]);
  assert.deepEqual(placesOf(p.id).offers, [{ user_id: carla.id, role: 'viewer' }]);
  assert.equal((await team(ana, p.id)).shares.length, 2, 'whoever manages it still sees both addresses');

  const accepted = await telling(() => call(carla, 'POST', `/api/projects/${p.id}/accept`, {}));
  assert.equal(accepted.value.status, 200);
  assert.equal(accepted.value.body.id, p.id);
  assert.deepEqual(accepted.told, [['live', [ana.id, carla.id], 'member', p.id]]);
  assert.deepEqual(offersOf(p.id).map((o) => o.email), [eva.email], 'hers waits no more');
  assert.deepEqual((await team(ana, p.id)).shares.map((s) => [s.user.name, s.accepted]), [['Carla', true], [eva.email, false]]);
});

test('an account that only typed the address is offered nothing by it: the place waits until the address is confirmed', async () => {
  const ana = person('Ana');
  const mal = person('Mal', { verified: false });
  const p = projectOf(ana, 'Plan');

  const toMal = await telling(() => call(ana, 'POST', `/api/projects/${p.id}/members`, { email: mal.email, role: 'member' }));
  assert.deepEqual([toMal.value.status, toMal.value.body.offered], [202, true], 'the same answer as for any address');
  assert.deepEqual(toMal.told, [
    ['stranger', mal.email, ana.id, 'project', 'Plan', '🏠', 'Can edit'],
    ['live', [ana.id], 'member', p.id],
    ['live', [], 'offer', null],
    ['audit', 'share.offer', ana.id, 'project', p.id, { module: 'projects', address: true, role: 'member' }],
  ], 'told as an address without an account: the account hears nothing');
  assert.deepEqual(placesOf(p.id), { offers: [], members: [] });
  assert.deepEqual(offersOf(p.id), [{ email: mal.email, role: 'member', invited_by: ana.id }], 'it waits under the address');
  assert.deepEqual(await offeredTo(mal), []);
  assert.deepEqual(await call(mal, 'POST', `/api/projects/${p.id}/accept`, {}), { status: 404, error: 'no_pending_invitation' });
  assert.equal((await call(mal, 'GET', `/api/projects/${p.id}`)).status, 404);

  // The assistant's share_project goes the same way.
  const q = projectOf(ana, 'Another plan');
  TOOLS.find((t) => t.name === 'share_project').handler(ana, { project: 'Another plan', email: mal.email, role: 'viewer' });
  assert.deepEqual(placesOf(q.id), { offers: [], members: [] });
  assert.deepEqual(offersOf(q.id), [{ email: mal.email, role: 'viewer', invited_by: ana.id }]);

  // Once the address is confirmed, both places are theirs to answer.
  run("UPDATE users SET email_verified_at = datetime('now') WHERE id = ?", mal.id);
  assert.deepEqual((await offeredTo(mal)).sort(), [[p.id, 'member'], [q.id, 'viewer']].sort());
  assert.equal((await call(mal, 'POST', `/api/projects/${p.id}/accept`, {})).status, 200);
});

test('of two accounts with the same address, the oldest that confirmed it is offered the place', async () => {
  const ana = person('Ana');
  const first = person('First', { verified: false });
  const second = person('Second');
  const third = person('Third');
  const shared = `shared${people}@example.com`;
  run('UPDATE users SET email = ? WHERE id IN (?, ?, ?)', shared, first.id, second.id, third.id);
  const p = projectOf(ana, 'Shared');
  await call(ana, 'POST', `/api/projects/${p.id}/members`, { email: shared.toUpperCase(), role: 'viewer' });
  assert.deepEqual(placesOf(p.id).offers, [{ user_id: second.id, role: 'viewer' }]);
});

test('an address only typed into a profile: a new role, accepting or declining leave the offer under it as it was', async () => {
  const ana = person('Ana');
  const mal = person('Mal');
  const p = projectOf(ana, 'Plan');
  const q = projectOf(ana, 'Another plan');
  // A place typed to Mal's own confirmed address in each project; then she types another address
  // into her profile, which she never confirms, and the places are offered to it too.
  for (const project of [p, q]) await call(ana, 'POST', `/api/projects/${project.id}/members`, { email: mal.email, role: 'viewer' });
  const typed = `typed${people}@example.com`;
  suite.accounts.update(mal.id, { email: typed });
  assert.equal(get('SELECT email_verified_at FROM users WHERE id = ?', mal.id).email_verified_at, null);
  for (const project of [p, q]) await call(ana, 'POST', `/api/projects/${project.id}/members`, { email: typed, role: 'member' });
  assert.deepEqual(placesOf(p.id).offers, [{ user_id: mal.id, role: 'viewer' }]);

  // A manager's place on the address's row is that address's: Mal's own place stays a viewer's.
  const patched = await call(ana, 'PATCH', `/api/projects/${p.id}/members/-${offerId(p.id, typed)}`, { role: 'manager' });
  assert.equal(patched.status, 200);
  assert.deepEqual(placesOf(p.id).offers, [{ user_id: mal.id, role: 'viewer' }]);

  // Accepting her place gives her the viewer's, and the address's offer waits on.
  assert.equal((await call(mal, 'POST', `/api/projects/${p.id}/accept`, {})).status, 200);
  assert.deepEqual(placesOf(p.id), { offers: [], members: [{ user_id: mal.id, role: 'viewer' }] });
  assert.ok(offersOf(p.id).some((o) => o.email === typed && o.role === 'manager'), 'the offer under the address waits on');

  // Declining hers leaves it too.
  assert.equal((await call(mal, 'POST', `/api/projects/${q.id}/decline`, {})).status, 200);
  assert.deepEqual(placesOf(q.id), { offers: [], members: [] });
  assert.ok(offersOf(q.id).some((o) => o.email === typed && o.role === 'member'), 'the offer under the address waits on');

  // Taking the address's offer back still takes back a place typed for an account that has it now.
  const r = projectOf(ana, 'Third plan');
  run('UPDATE users SET email = ? WHERE id = ?', `mal${people}@example.com`, mal.id);
  run("UPDATE users SET email_verified_at = datetime('now') WHERE id = ?", mal.id);
  await call(ana, 'POST', `/api/projects/${r.id}/members`, { email: `mal${people}@example.com`, role: 'viewer' });
  suite.accounts.update(mal.id, { email: `other${people}@example.com` });
  await call(ana, 'POST', `/api/projects/${r.id}/members`, { email: `other${people}@example.com`, role: 'member' });
  assert.equal((await call(ana, 'DELETE', `/api/projects/${r.id}/members/-${offerId(r.id, `other${people}@example.com`)}`)).status, 200);
  assert.deepEqual(placesOf(r.id).offers, []);
});

test('an address typed moves only with its own invitation: declined, it goes; a member’s, typed or left, waits on', async () => {
  const ana = person('Ana');
  const ben = person('Ben');
  const p = projectOf(ana, 'Viaje');
  await call(ana, 'POST', `/api/projects/${p.id}/members`, { email: ben.email });
  await call(ben, 'GET', '/api/bootstrap');
  assert.deepEqual(await call(ben, 'POST', `/api/projects/${p.id}/decline`, {}), { status: 200, body: { ok: true } });
  assert.deepEqual([offersOf(p.id), placesOf(p.id)], [[], { offers: [], members: [] }]);

  // In the team, an address typed for them waits as any other address, and their role stays.
  await call(ana, 'POST', `/api/projects/${p.id}/members`, { email: ben.email, role: 'viewer' });
  await call(ben, 'POST', `/api/projects/${p.id}/accept`, {});
  const inTeam = await telling(() => call(ana, 'POST', `/api/projects/${p.id}/members`, { email: ben.email, role: 'member' }));
  assert.equal(inTeam.value.status, 202);
  assert.deepEqual(inTeam.told, [
    ['live', [ana.id, ben.id], 'member', p.id],
    ['live', [], 'offer', null],
    ['audit', 'share.offer', ana.id, 'project', p.id, { module: 'projects', address: true, role: 'member' }],
  ]);
  assert.deepEqual([offersOf(p.id), placesOf(p.id)], [[{ email: ben.email, role: 'member', invited_by: ana.id }], { offers: [], members: [{ user_id: ben.id, role: 'viewer' }] }]);
  assert.deepEqual((await team(ana, p.id)).shares.map((s) => [s.user.name, s.permission, s.accepted]), [['Ben', 'viewer', true], [ben.email, 'member', false]]);
  // A new role by name leaves the address's as it was; so do leaving and being taken out.
  await call(ana, 'PATCH', `/api/projects/${p.id}/members/${ben.id}`, { role: 'manager' });
  assert.deepEqual([offersOf(p.id).map((o) => o.role), placesOf(p.id).members], [['member'], [{ user_id: ben.id, role: 'manager' }]]);
  assert.deepEqual(await call(ben, 'DELETE', `/api/projects/${p.id}/members/${ben.id}`), { status: 200, body: { ok: true } });
  assert.deepEqual([offersOf(p.id).map((o) => o.email), placesOf(p.id)], [[ben.email], { offers: [], members: [] }]);
  const cid = person('Cid');
  await call(ana, 'POST', `/api/projects/${p.id}/members`, { email: cid.email });
  await call(cid, 'POST', `/api/projects/${p.id}/accept`, {});
  await call(ana, 'POST', `/api/projects/${p.id}/members`, { email: cid.email, role: 'viewer' });
  assert.equal((await call(ana, 'DELETE', `/api/projects/${p.id}/members/${cid.id}`)).status, 200);
  assert.deepEqual(offersOf(p.id).map((o) => o.email), [ben.email, cid.email], 'taken out, the address typed for them waits on');
  // Accepting what the address brought takes it, now as before; another project's waits on.
  const q = projectOf(ana, 'Otro');
  await call(ana, 'POST', `/api/projects/${q.id}/members`, { email: cid.email });
  const r = projectOf(ana, 'Y otro');
  await call(ana, 'POST', `/api/projects/${r.id}/members`, { email: cid.email });
  await call(cid, 'POST', `/api/projects/${q.id}/accept`, {});
  assert.deepEqual([offersOf(q.id), offersOf(r.id).map((o) => o.email)], [[], [cid.email]]);
});

test('picked by name and typed by address are two offers: each shows, and answering one leaves the other', async () => {
  const ana = person('Ana');
  const ben = person('Ben');
  const cid = person('Cid');
  devices.add(ben.id);
  const p = projectOf(ana, 'Dos');
  // The team as whoever manages it sees it: each row by its name, or by its address; in no order.
  const shares = async () => (await team(ana, p.id)).shares.map((s) => [s.user.id < 0 ? s.user.email : s.user.name, s.permission, s.accepted]).sort();
  const placeOf = (userId) => get('SELECT role, by_id, created_at FROM projects_offers WHERE project_id = ? AND user_id = ?', p.id, userId);

  // Typed first, then picked by name: a new offer to him by name, dated now and told as one (the
  // email and the push went with the first, once a day), beside the address's row, as it was typed.
  await call(ana, 'POST', `/api/projects/${p.id}/members`, { email: ben.email, role: 'viewer' });
  assert.deepEqual([await shares(), placeOf(ben.id).by_id], [[[ben.email, 'viewer', false]], 0]);
  run("UPDATE projects_offers SET created_at = '2026-01-01 10:00:00' WHERE project_id = ? AND user_id = ?", p.id, ben.id);
  const picked = await telling(() => call(ana, 'POST', `/api/projects/${p.id}/members`, { user_id: ben.id, role: 'member' }));
  assert.equal(picked.value.status, 202);
  assert.deepEqual(picked.told, [
    ['live', [ana.id], 'member', p.id],
    ['live', [ben.id], 'offer', null],
    ['audit', 'share.offer', ana.id, 'project', p.id, { module: 'projects', user_id: ben.id, role: 'member' }],
  ]);
  assert.deepEqual([placeOf(ben.id).role, placeOf(ben.id).by_id], ['member', 1]);
  assert.notEqual(placeOf(ben.id).created_at, '2026-01-01 10:00:00', 'dated now');
  assert.deepEqual(picked.value.body.invitations.map((i) => [i.user_id, i.role]), [[ben.id, 'member']], 'picked by name: among the invitations');
  assert.deepEqual(await shares(), [['Ben', 'member', false], [ben.email, 'viewer', false]]);
  assert.deepEqual(offersOf(p.id), [{ email: ben.email, role: 'viewer', invited_by: ana.id }]);
  // Only the first time picked after typed is a new offer; once picked, it stays so.
  const dan = person('Dan');
  await call(ana, 'POST', `/api/projects/${p.id}/members`, { email: dan.email, role: 'viewer' });
  assert.deepEqual(store.offerMember(p.id, ana.id, dan.id, 'viewer', { picked: true }), { invited: true, accepted: false });
  assert.deepEqual(store.offerMember(p.id, ana.id, dan.id, 'member', { picked: true }), { invited: false, accepted: false });
  assert.deepEqual(store.offerMember(p.id, ana.id, dan.id, 'viewer'), { invited: false, accepted: false });
  assert.equal(placeOf(dan.id).by_id, 1);
  await call(ana, 'DELETE', `/api/projects/${p.id}/members/-${offerId(p.id, dan.email)}`);
  assert.deepEqual([placeOf(dan.id).role, offerId(p.id, dan.email)], ['viewer', undefined], 'the address taken back: his own stays');
  await call(ana, 'DELETE', `/api/projects/${p.id}/members/${dan.id}`);

  // Picked first, then typed: nothing of his changes, and the answer and the notices are those of
  // an address with no account behind it, but for the email that goes to that one.
  await call(ana, 'POST', `/api/projects/${p.id}/members`, { user_id: cid.id, role: 'viewer' });
  const typed = await telling(() => call(ana, 'POST', `/api/projects/${p.id}/members`, { email: cid.email, role: 'member' }));
  const typedNobody = await telling(() => call(ana, 'POST', `/api/projects/${p.id}/members`, { email: 'nadie@ejemplo.com', role: 'member' }));
  assert.deepEqual(typed.value, typedNobody.value, 'the very same answer');
  const told = [
    ['live', [ana.id], 'member', p.id],
    ['live', [], 'offer', null],
    ['audit', 'share.offer', ana.id, 'project', p.id, { module: 'projects', address: true, role: 'member' }],
  ];
  assert.deepEqual([typed.told, typedNobody.told], [told, [['stranger', 'nadie@ejemplo.com', ana.id, 'project', 'Dos', '🏠', 'Can edit'], ...told]]);
  assert.deepEqual([placeOf(cid.id).role, placeOf(cid.id).by_id], ['viewer', 1]);
  assert.deepEqual(await shares(), [['Ben', 'member', false], ['Cid', 'viewer', false], [ben.email, 'viewer', false], [cid.email, 'member', false], ['nadie@ejemplo.com', 'member', false]]);
  // His own place, by its id: changed and taken out as his alone.
  assert.equal((await call(ana, 'PATCH', `/api/projects/${p.id}/members/${cid.id}`, { role: 'member' })).body.permission, 'member');
  assert.deepEqual(offersOf(p.id).find((o) => o.email === cid.email).role, 'member');

  // Answering the one by name leaves the address's: accepted, declined.
  await call(ben, 'POST', `/api/projects/${p.id}/accept`, {});
  await call(cid, 'POST', `/api/projects/${p.id}/decline`, {});
  assert.deepEqual(await shares(), [['Ben', 'member', true], [ben.email, 'viewer', false], [cid.email, 'member', false], ['nadie@ejemplo.com', 'member', false]]);
  // Declined by name, the address's invitation finds him again (behind its row, as typed), and
  // answering that one takes it.
  assert.deepEqual(await offeredTo(cid), [[p.id, 'member']]);
  assert.deepEqual([placeOf(cid.id).by_id, (await shares()).length], [0, 4]);
  await call(cid, 'POST', `/api/projects/${p.id}/decline`, {});
  assert.deepEqual(await shares(), [['Ben', 'member', true], [ben.email, 'viewer', false], ['nadie@ejemplo.com', 'member', false]]);
  assert.deepEqual(placesOf(p.id), { offers: [], members: [{ user_id: ben.id, role: 'member' }] });
});

test('a manager neither changes nor takes back an offer to be a manager', async () => {
  const ana = person('Ana');
  const mara = person('Mara');
  const p = projectOf(ana, 'Equipo');
  await call(ana, 'POST', `/api/projects/${p.id}/members`, { email: mara.email, role: 'manager' });
  await call(mara, 'POST', `/api/projects/${p.id}/accept`, {});
  await call(ana, 'POST', `/api/projects/${p.id}/members`, { email: 'jefa@ejemplo.com', role: 'manager' });
  const hers = offerId(p.id, 'jefa@ejemplo.com');
  assert.deepEqual(await call(mara, 'PATCH', `/api/projects/${p.id}/members/-${hers}`, { role: 'member' }), { status: 403, error: 'owner_only_managers' });
  assert.deepEqual(await call(mara, 'DELETE', `/api/projects/${p.id}/members/-${hers}`), { status: 403, error: 'owner_only_managers' });
  assert.deepEqual(await call(mara, 'POST', `/api/projects/${p.id}/members`, { email: 'jefa@ejemplo.com', role: 'viewer' }), { status: 403, error: 'owner_only_managers' });
  // Of a member's offer, a manager may.
  await call(ana, 'POST', `/api/projects/${p.id}/members`, { email: 'otro@ejemplo.com', role: 'viewer' });
  assert.equal((await call(mara, 'PATCH', `/api/projects/${p.id}/members/-${offerId(p.id, 'otro@ejemplo.com')}`, { role: 'member' })).status, 200);
  assert.deepEqual(offersOf(p.id).find((o) => o.email === 'otro@ejemplo.com'), { email: 'otro@ejemplo.com', role: 'member', invited_by: ana.id }, 'still whoever typed it');
  assert.equal((await call(mara, 'DELETE', `/api/projects/${p.id}/members/-${offerId(p.id, 'otro@ejemplo.com')}`)).status, 200);
});

test('a manager typing an address gets the same answer with an account behind it or without, whatever place it has', async () => {
  const ana = person('Ana');
  const mara = person('Mara');
  const cid = person('Cid');
  const dora = person('Dora');
  const eva = person('Eva');
  const p = projectOf(ana, 'Obra');
  await call(ana, 'POST', `/api/projects/${p.id}/members`, { email: mara.email, role: 'manager' });
  await call(mara, 'POST', `/api/projects/${p.id}/accept`, {});
  // The owner offered Cid to be a manager by name, and Dora by an address she has no more (typed,
  // with nothing waiting under the one she has now); Eva's place, as a member, typed to hers.
  await call(ana, 'POST', `/api/projects/${p.id}/members`, { user_id: cid.id, role: 'manager' });
  run("INSERT INTO projects_offers (project_id, user_id, role, invited_by, by_id) VALUES (?, ?, 'manager', ?, 0)", p.id, dora.id, ana.id);
  await call(ana, 'POST', `/api/projects/${p.id}/members`, { email: eva.email, role: 'member' });
  const roleOf = (user) => get('SELECT role FROM projects_offers WHERE project_id = ? AND user_id = ?', p.id, user.id)?.role;

  // Mara types their addresses to be members: as one nobody has, the answer and what her tabs hear;
  // the manager's places stay as the owner made them, and Eva's follows the address typed for her.
  const toNobody = await telling(() => call(mara, 'POST', `/api/projects/${p.id}/members`, { email: 'nadie@ejemplo.com', role: 'viewer' }));
  assert.equal(toNobody.value.status, 202);
  const live = (offeredTo) => [
    ['live', [ana.id, mara.id], 'member', p.id],
    ['live', offeredTo, 'offer', null],
    ['audit', 'share.offer', mara.id, 'project', p.id, { module: 'projects', address: true, role: 'viewer' }],
  ];
  assert.deepEqual(toNobody.told, [['stranger', 'nadie@ejemplo.com', mara.id, 'project', 'Obra', '🏠', 'Read only'], ...live([])]);
  for (const [who, offeredTo] of [[cid, []], [eva, [eva.id]]]) {
    const typed = await telling(() => call(mara, 'POST', `/api/projects/${p.id}/members`, { email: who.email, role: 'viewer' }));
    assert.deepEqual(typed.value, toNobody.value, `${who.display_name}: the very same answer`);
    assert.deepEqual(typed.told, live(offeredTo), who.display_name);
  }
  const toDora = await telling(() => call(mara, 'POST', `/api/projects/${p.id}/members`, { email: dora.email, role: 'viewer' }));
  assert.deepEqual([toDora.value.status, toDora.told], [202, live([])]);
  assert.deepEqual([roleOf(cid), roleOf(dora), roleOf(eva)], ['manager', 'manager', 'viewer']);
  assert.deepEqual(offersOf(p.id).map((o) => [o.email, o.role]),
    [[eva.email, 'viewer'], ['nadie@ejemplo.com', 'viewer'], [cid.email, 'viewer'], [dora.email, 'viewer']]);

  // To be a manager, refused alike for any address; so is typing again one that waits as a manager's.
  for (const email of [cid.email, eva.email, 'otra@ejemplo.com']) {
    assert.deepEqual(await call(mara, 'POST', `/api/projects/${p.id}/members`, { email, role: 'manager' }), { status: 403, error: 'owner_only_managers' }, email);
  }
  await call(ana, 'POST', `/api/projects/${p.id}/members`, { email: eva.email, role: 'manager' });
  await call(ana, 'POST', `/api/projects/${p.id}/members`, { email: 'jefa@ejemplo.com', role: 'manager' });
  for (const email of [eva.email, 'jefa@ejemplo.com']) {
    assert.deepEqual(await call(mara, 'POST', `/api/projects/${p.id}/members`, { email, role: 'member' }), { status: 403, error: 'owner_only_managers' }, email);
  }
  assert.deepEqual([roleOf(cid), roleOf(dora), roleOf(eva)], ['manager', 'manager', 'manager']);
  // The owner may: typed for Dora now, her place follows the address it waits behind.
  await call(ana, 'POST', `/api/projects/${p.id}/members`, { email: dora.email, role: 'member' });
  assert.deepEqual([roleOf(dora), offersOf(p.id).find((o) => o.email === dora.email).role], ['member', 'member']);
});

test('a manager picking someone by name gets the same answer whatever the owner typed for them; a manager’s place typed to their address waits on', async () => {
  const ana = person('Ana');
  const mara = person('Mara');
  const lia = person('Lia');
  const nora = person('Nora');
  const cid = person('Cid');
  const p = projectOf(ana, 'Taller');
  await call(ana, 'POST', `/api/projects/${p.id}/members`, { email: mara.email, role: 'manager' });
  await call(mara, 'POST', `/api/projects/${p.id}/accept`, {});
  // Mara knows Lia, Nora and Cid: they are in a project of hers.
  const hers = projectOf(mara, 'Suyo');
  for (const who of [lia, nora, cid]) {
    await call(mara, 'POST', `/api/projects/${hers.id}/members`, { email: who.email, role: 'member' });
    await call(who, 'POST', `/api/projects/${hers.id}/accept`, {});
  }
  // The owner typed Lia's address to be a manager (Mara sees only its row, masked), and picked Cid by name to be one.
  await call(ana, 'POST', `/api/projects/${p.id}/members`, { email: lia.email, role: 'manager' });
  await call(ana, 'POST', `/api/projects/${p.id}/members`, { user_id: cid.id, role: 'manager' });
  const placeOf = (user) => ({ ...get('SELECT role, by_id FROM projects_offers WHERE project_id = ? AND user_id = ?', p.id, user.id) });

  // Mara picks Nora, who has nothing here, and Lia by name, to be members: the very same answer, the
  // same notices for each, and each shows by her name, as anyone picked does.
  const toNora = await telling(() => call(mara, 'POST', `/api/projects/${p.id}/members`, { user_id: nora.id, role: 'member' }));
  const toLia = await telling(() => call(mara, 'POST', `/api/projects/${p.id}/members`, { user_id: lia.id, role: 'member' }));
  assert.equal(toNora.value.status, 202);
  // The answer's project lists the offers Mara sees: one more each time, Lia's as Nora's.
  const without = ({ status, body: { invitations, ...body } }) => ({ status, body });
  assert.deepEqual(without(toLia.value), without(toNora.value), 'the very same answer');
  const byId = (rows) => rows.sort((a, b) => a[0] - b[0]);
  const invited = (answer) => byId(answer.body.invitations.map((o) => [o.user_id, o.role]));
  assert.deepEqual(invited(toNora.value), byId([[cid.id, 'manager'], [nora.id, 'member']]));
  assert.deepEqual(invited(toLia.value), byId([[cid.id, 'manager'], [nora.id, 'member'], [lia.id, 'member']]));
  const as = (entries, who) => entries.map((entry) => entry.map((value, i) => {
    if (entry[0] === 'email' && i === 1) return who.id;
    if (entry[0] === 'push' && i === 1) return value.map(() => who.id);
    if (entry[0] === 'live' && entry[2] === 'offer' && i === 1) return value.map(() => who.id);
    if (entry[0] === 'audit' && i === 5) return { ...value, user_id: who.id };
    return value;
  }));
  assert.deepEqual(toLia.told, as(toNora.told, lia), 'the same notices, to her');
  assert.ok(toNora.told.some((entry) => entry[0] === 'live' && entry[2] === 'offer' && entry[1].includes(nora.id)), 'told as a new offer');
  const named = (await team(mara, p.id)).shares.filter((s) => s.user.id > 0 && s.user.id !== mara.id)
    .map((s) => [s.user.name, s.permission, s.accepted]).sort();
  assert.deepEqual(named, [['Cid', 'manager', false], ['Lia', 'member', false], ['Nora', 'member', false]]);
  // Lia's place is the one Mara picked, by name; the owner's, typed to her address, waits on as he made it.
  assert.deepEqual([placeOf(lia), placeOf(nora)], [{ role: 'member', by_id: 1 }, { role: 'member', by_id: 1 }]);
  assert.deepEqual(offersOf(p.id).find((o) => o.email === lia.email), { email: lia.email, role: 'manager', invited_by: ana.id });
  assert.deepEqual(await offeredTo(lia), [[p.id, 'member']]);

  // A manager's place Mara sees (Cid's, picked by name) is still the owner's alone; so is naming a manager.
  assert.deepEqual(await call(mara, 'POST', `/api/projects/${p.id}/members`, { user_id: cid.id, role: 'member' }), { status: 403, error: 'owner_only_managers' });
  assert.deepEqual(await call(mara, 'POST', `/api/projects/${p.id}/members`, { user_id: nora.id, role: 'manager' }), { status: 403, error: 'owner_only_managers' });
  assert.deepEqual(placeOf(cid), { role: 'manager', by_id: 1 });

  // Declined by name, the place the owner typed to her address finds her again; accepted, she is a manager.
  await call(lia, 'POST', `/api/projects/${p.id}/decline`, {});
  assert.deepEqual(await offeredTo(lia), [[p.id, 'manager']]);
  await call(lia, 'POST', `/api/projects/${p.id}/accept`, {});
  assert.deepEqual(placesOf(p.id).members.find((m) => m.user_id === lia.id), { user_id: lia.id, role: 'manager' });
  assert.equal(offersOf(p.id).find((o) => o.email === lia.email), undefined, 'the address’s row goes with it');
});

test('the brake: past its offers an hour, 429 share_limit, by any address and by the offer’s row', async () => {
  const dan = person('Dan');
  const p = projectOf(dan, 'Muchas');
  let offered = 0;
  for (;;) {
    const answer = await call(dan, 'POST', `/api/projects/${p.id}/members`, { email: `x${offered}@ejemplo.com` });
    if (answer.status !== 202) break;
    offered += 1;
  }
  assert.equal(offered, 40, 'the suite’s forty an hour');
  const refused = await telling(() => call(dan, 'POST', `/api/projects/${p.id}/members`, { email: 'una-mas@ejemplo.com' }));
  assert.equal(refused.value.status, 429);
  assert.equal(refused.value.error, 'share_limit');
  assert.ok(Number.isInteger(refused.value.extra.retry_after) && refused.value.extra.retry_after > 0 && refused.value.extra.retry_after <= 3600);
  assert.deepEqual(refused.told, []);
  assert.equal(offerId(p.id, 'una-mas@ejemplo.com'), undefined, 'nothing waits');
  const byRow = await call(dan, 'PATCH', `/api/projects/${p.id}/members/-${offerId(p.id, 'x0@ejemplo.com')}`, { role: 'viewer' });
  assert.deepEqual([byRow.status, byRow.error], [429, 'share_limit']);
  assert.equal(offersOf(p.id)[0].role, 'member', 'and nothing changed');
});

test('the assistant’s share_project invites by email whoever has the address', async () => {
  const ana = person('Ana');
  const ben = person('Ben');
  const p = projectOf(ana, 'Huerto');
  const tool = TOOLS.find((t) => t.name === 'share_project');
  const said = (args) => tool.handler(ana, { project: 'Huerto', ...args }).content.map((c) => c.text).join('\n');
  assert.equal(said({ email: 'Nadie@Ejemplo.com' }), 'Invitation sent to nadie@ejemplo.com for "Huerto" (member). They join once they accept.');
  assert.equal(said({ email: ben.email, role: 'viewer' }), `Invitation sent to ${ben.email} for "Huerto" (viewer). They join once they accept.`);
  assert.deepEqual(offersOf(p.id).map((o) => [o.email, o.role]), [['nadie@ejemplo.com', 'member'], [ben.email, 'viewer']]);
  assert.deepEqual(placesOf(p.id).offers, [{ user_id: ben.id, role: 'viewer' }]);
});
