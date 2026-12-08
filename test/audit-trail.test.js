/**
 * Projects' team and plan barriers:
 *   · a plan without `sharing` offers no place in a project, and one without `attachments`
 *     uploads no file, as Tasks, Notes and Next stop (the owner's plan decides);
 *   · what the web does to a team (offer, role, removal) and deleting or purging a project
 *     go in the audit log, as what an assistant does goes there as mcp.tool; never a name or an
 *     address.
 *
 *   npm test (node --test test/audit-trail.test.js for this alone)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { client, startApp, REQUEST_MS } from '../server/suite/tools/test-kit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER = path.join(ROOT, 'server', 'index.js');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

async function install(t, env) {
  const app = await startApp(SERVER, { prefix: 'proyectos-audit-', env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345', ...env } });
  t.after(() => app.stop());
  assert.equal(app.down, '', app.log);
  const as = () => client(app.base, { cookieName: 'proyectos_sid' });
  const admin = as();
  await admin('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  const person = async (username) => {
    const made = await admin('POST', '/api/admin/users', { username, display_name: username, password: `${username}-secret-1`, email: `${username}@example.com`, email_verified: true });
    const who = as();
    await who('POST', '/api/auth/login', { username, password: `${username}-secret-1` });
    who.id = made.data?.id ?? made.data?.user?.id;
    return who;
  };
  const upload = (who, taskId) => fetch(`${app.base}/api/tasks/${taskId}/files?name=dot.png`, {
    method: 'POST', body: PNG, signal: AbortSignal.timeout(REQUEST_MS), headers: { Cookie: who.cookie, 'Content-Type': 'image/png' },
  }).then(async (res) => ({ status: res.status, data: await res.json().catch(() => null) }));
  return { app, admin, person, upload };
}

test('a plan without sharing or attachments offers no place and uploads no file', async (t) => {
  const { person, upload } = await install(t, {
    PLANS: JSON.stringify({ free: { name: 'Free', sharing: false, attachments: false }, pro: { name: 'Pro' } }),
  });
  const ann = await person('ann');
  const bob = await person('bob');
  const project = (await ann('POST', '/api/projects', { name: 'Casa' })).data;
  const task = (await ann('POST', `/api/projects/${project.id}/tasks`, { title: 'Pintar', start_date: '2026-11-16', end_date: '2026-11-17' })).data;
  assert.ok(project?.id && task?.id, JSON.stringify([project, task]));
  const byEmail = await ann('POST', `/api/projects/${project.id}/members`, { email: 'bob@example.com', role: 'member' });
  const byId = await ann('POST', `/api/projects/${project.id}/members`, { user_id: bob.id, role: 'member' });
  for (const refused of [byEmail, byId]) {
    assert.equal(refused.status, 402, JSON.stringify(refused.data));
    assert.equal(refused.data?.feature, 'sharing');
  }
  const file = await upload(ann, task.id);
  assert.equal(file.status, 402, JSON.stringify(file.data));
  assert.equal(file.data?.feature, 'attachments');
});

test('sharing, changing a role, taking someone out and deleting a project leave an audit entry', async (t) => {
  const { admin, person } = await install(t, { PLANS: '' });
  const ann = await person('ann');
  const bob = await person('bob');
  const project = (await ann('POST', '/api/projects', { name: 'Proyecto secreto' })).data;
  assert.equal((await ann('POST', `/api/projects/${project.id}/members`, { email: 'bob@example.com', role: 'member' })).status, 202);
  assert.equal((await bob('POST', `/api/projects/${project.id}/accept`)).status, 200);
  assert.equal((await ann('PATCH', `/api/projects/${project.id}/members/${bob.id}`, { role: 'viewer' })).status, 200);
  assert.equal((await ann('DELETE', `/api/projects/${project.id}/members/${bob.id}`)).status, 200);
  assert.equal((await ann('POST', `/api/projects/${project.id}/members`, { user_id: bob.id, role: 'viewer' })).status, 202);
  assert.equal((await bob('DELETE', `/api/projects/${project.id}/members/${bob.id}`)).status, 200);
  assert.equal((await ann('DELETE', `/api/projects/${project.id}`)).status, 200);
  assert.equal((await ann('DELETE', `/api/trash/projects/${project.id}`)).status, 200);
  // Bob may not delete what isn't his: a refusal records nothing.
  const other = (await ann('POST', '/api/projects', { name: 'Otro' })).data;
  assert.ok((await bob('DELETE', `/api/projects/${other.id}`)).status >= 400);

  const entries = async (who) => (await admin('GET', `/api/admin/audit?actor=${who.id}`)).data.entries
    .filter((e) => /^(share|project|trash)\./.test(e.action)).reverse();
  const brief = (e) => [e.action, Number(e.target_id), e.meta];
  assert.deepEqual((await entries(ann)).map(brief), [
    ['share.offer', project.id, { module: 'projects', address: true, role: 'member' }],
    ['share.change', project.id, { module: 'projects', user_id: bob.id, role: 'viewer' }],
    ['share.remove', project.id, { module: 'projects', user_id: bob.id }],
    ['share.offer', project.id, { module: 'projects', user_id: bob.id, role: 'viewer' }],
    ['project.delete', project.id, { module: 'projects' }],
    ['project.purge', project.id, { module: 'projects' }],
  ]);
  assert.deepEqual((await entries(bob)).map(brief), [
    ['share.remove', project.id, { module: 'projects', user_id: bob.id, self: true }],
  ]);
  const all = JSON.stringify((await admin('GET', '/api/admin/audit')).data.entries);
  assert.doesNotMatch(all, /secreto|bob@example\.com/, 'no name nor address in the log');
});
