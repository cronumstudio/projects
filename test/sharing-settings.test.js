/**
 * Settings › Sharing: GET /api/project-sharing answers, for the
 * kit's section, what each person shares —the projects they own or manage, each with who has it
 * as the share dialog shows them, offers by address under their negative ids, themselves left
 * out— and what is shared with them, with their role, its owner's name and the offers waiting.
 * Archived projects too; a project with nobody else in it, never. And the browser's side
 * (settings.js): those rows as the kit draws them, Projects' roles in its words where they are the
 * same, so a kit without roles of its own still shows and changes them.
 *
 * With the directory closed (SIGNUP=invite), as in Cronum Work. A server of its own, with a
 * temporary DATA_DIR deleted at the end.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// The browser's modules import the web kit from ../suite/: found on disk here.
import '../server/suite/tools/web-resolve.mjs';
import { createHarness, startApp, client } from '../server/suite/tools/test-kit.mjs';
import { installFakeDom } from '../server/suite/test/fake-dom.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Settings › Sharing: what each person shares and what is shared with them, in one answer', async (t) => {
  const harness = createHarness();
  const { check, fail } = harness;
  const app = await startApp(path.join(ROOT, 'server', 'index.js'), {
    prefix: 'proyectos-sharing-',
    env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345', DIGEST_HOUR: '24', SIGNUP: 'invite' },
  });
  t.after(app.stop);
  const as = () => client(app.base, { cookieName: 'proyectos_sid' });
  const show = (r) => JSON.stringify(r);

  try {
    if (!check('Starts', !app.down, `${app.down}\n${app.log}`)) return;
    const root = as();
    await root('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
    const people = {};
    for (const name of ['ann', 'bob', 'cy', 'dee']) {
      const made = await root('POST', '/api/admin/users', {
        username: name, display_name: name[0].toUpperCase() + name.slice(1), password: `${name}-secret-1`, email: `${name}@example.test`,
      });
      const id = made.data?.id ?? made.data?.user?.id;
      await root('PATCH', `/api/admin/users/${id}`, { email_verified: true });
      const browser = as();
      await browser('POST', '/api/auth/login', { username: name, password: `${name}-secret-1` });
      people[name] = { id, as: browser };
    }
    const { ann, bob, cy, dee } = people;
    const sharing = async (who) => (await who.as('GET', '/api/project-sharing')).data;

    // Ann's House: Bob manages it, Cy reads it, Dee and someone without an account are offered a place.
    const house = (await ann.as('POST', '/api/projects', { name: 'House', icon: '🏠' })).data.id;
    await ann.as('POST', '/api/projects', { name: 'Alone' });
    await ann.as('POST', `/api/projects/${house}/members`, { email: 'bob@example.test', role: 'manager' });
    await bob.as('POST', `/api/projects/${house}/accept`);
    await ann.as('POST', `/api/projects/${house}/members`, { email: 'cy@example.test', role: 'viewer' });
    await cy.as('POST', `/api/projects/${house}/accept`);
    await ann.as('POST', `/api/projects/${house}/members`, { email: 'dee@example.test', role: 'member' });
    await ann.as('POST', `/api/projects/${house}/members`, { email: 'nadie@nowhere.test', role: 'member' });

    const anns = await sharing(ann);
    const dialog = (await ann.as('GET', `/api/projects/${house}/members`)).data.shares;
    check('Its owner shares House, with whom the share dialog shows, offers by address by the address',
      anns.mine.length === 1 && anns.mine[0].id === house && anns.mine[0].name === 'House' && anns.mine[0].icon === '🏠'
      && anns.mine[0].owned === true && JSON.stringify(anns.mine[0].people.map((s) => s.user.id)) === JSON.stringify(dialog.map((s) => s.user.id))
      && anns.mine[0].people.filter((s) => s.user.id < 0).map((s) => s.user.email).sort().join() === 'dee@example.test,nadie@nowhere.test'
      && anns.mine[0].people.find((s) => s.user.id === bob.id)?.permission === 'manager'
      && anns.mine[0].people.find((s) => s.user.id === cy.id)?.accepted === true, show(anns));
    check('…a project with nobody else in it isn\'t there, and nothing is shared with her', anns.with_me.length === 0
      && !anns.mine.some((p) => p.name === 'Alone'), show(anns));
    check('No email of an account in the answer: only the addresses she typed',
      !JSON.stringify(anns).includes('bob@example.test') && !JSON.stringify(anns).includes('cy@example.test'), show(anns));

    const bobs = await sharing(bob);
    check('Whoever manages it shares it too, not as its owner, and without himself among its people',
      bobs.mine.length === 1 && bobs.mine[0].id === house && bobs.mine[0].owned === false
      && !bobs.mine[0].people.some((s) => s.user.id === bob.id) && bobs.mine[0].people.some((s) => s.user.id === cy.id), show(bobs));
    check('…and it is shared with him, as its manager, by Ann',
      bobs.with_me.length === 1 && bobs.with_me[0].id === house && bobs.with_me[0].role === 'manager'
      && bobs.with_me[0].accepted === true && bobs.with_me[0].owner?.name === 'Ann', show(bobs));

    const cys = await sharing(cy);
    check('Someone who reads it shares nothing of it; it is shared with her, read only',
      cys.mine.length === 0 && cys.with_me.length === 1 && cys.with_me[0].role === 'viewer', show(cys));

    const dees = await sharing(dee);
    check('An offer not answered is shared with her too, waiting, with who offers it and the role',
      dees.mine.length === 0 && dees.with_me.length === 1 && dees.with_me[0].id === house && dees.with_me[0].accepted === false
      && dees.with_me[0].role === 'member' && dees.with_me[0].owner?.name === 'Ann', show(dees));

    // Archived, House still has its people.
    await ann.as('PATCH', `/api/projects/${house}`, { status: 'archived' });
    const archived = await sharing(ann);
    check('An archived project still shows with its people', archived.mine.length === 1 && archived.mine[0].people.length === dialog.length, show(archived));
    // Leaving, as the section does it: the same route as the dialog's.
    await cy.as('DELETE', `/api/projects/${house}/members/${cy.id}`);
    check('…and whoever leaves it no longer has it shared with them', (await sharing(cy)).with_me.length === 0);

    const nobody = await as()('GET', '/api/project-sharing');
    check('Without a session, nothing', nobody.status === 401, show(nobody));
  } catch (err) {
    fail(err);
  }
  t.diagnostic(`${harness.passed} checks passed, ${harness.failed} failed`);
  harness.assertPassed();
});

/* ----------------------------- in the browser ----------------------------- */

test('The rows as the kit\'s section draws them: Projects\' roles in its words where they are the same', async () => {
  // The browser's code over the kit's fake DOM, after the server's test: its texts are their keys.
  installFakeDom();
  globalThis.window ??= globalThis;
  const { sharedItems, sharedRoles, roleOf } = await import('../public/js/settings.js');
  const items = sharedItems({
    mine: [{
      id: 3, name: 'House', icon: '🏠', color: '#22c55e', owned: true,
      people: [
        { user: { id: 2, name: 'Bob', color: '#f00' }, permission: 'manager', accepted: true },
        { user: { id: 4, name: 'Cy' }, permission: 'viewer', accepted: true },
        { user: { id: -7, name: 'nadie@nowhere.test', email: 'nadie@nowhere.test' }, permission: 'member', accepted: false },
      ],
    }],
    with_me: [
      { id: 5, name: 'Tools', icon: null, color: null, role: 'manager', accepted: true, owner: { id: 9, name: 'Zed' } },
      { id: 6, name: 'Shed', icon: '🛠', color: null, role: 'viewer', accepted: false, owner: { id: 9, name: 'Zed' } },
    ],
  });
  assert.deepEqual(items.mine[0], {
    kind: 'project', id: 3, name: 'House', icon: '🏠', color: '#22c55e', owned: true,
    people: [
      { user: { id: 2, name: 'Bob', color: '#f00' }, permission: 'manager', accepted: true },
      { user: { id: 4, name: 'Cy' }, permission: 'view', accepted: true },
      { user: { id: -7, name: 'nadie@nowhere.test', email: 'nadie@nowhere.test' }, permission: 'edit', accepted: false },
    ],
  });
  assert.deepEqual(items.withMe.map((p) => [p.kind, p.id, p.permission, p.accepted, p.owner.name]),
    [['project', 5, 'edit', true, 'Zed'], ['project', 6, 'view', false, 'Zed']], 'shared with one: may change it, or read it');
  assert.deepEqual(sharedItems(), { mine: [], withMe: [] });

  // The roles offered: a manager only in what one owns; the choices travel back as Projects' roles.
  assert.deepEqual(sharedRoles({ owned: true }).map((r) => [r.value, r.offered !== false]), [['manager', true], ['edit', true], ['view', true]]);
  assert.equal(sharedRoles({ owned: false })[0].offered, false);
  assert.deepEqual(sharedRoles({ owned: true }).map((r) => r.label), ['project.role.manager', 'project.role.member', 'project.role.viewer']);
  assert.deepEqual(['manager', 'edit', 'view'].map(roleOf), ['manager', 'member', 'viewer']);

  // Whichever kit is under server/suite: one whose section takes an app's roles draws the three as a
  // list; one from before draws its two buttons, which still say and change «can edit» and «read only».
  document.addEventListener ??= () => {};
  const { sharedPage } = await import('../public/suite/shared.js');
  const calls = [];
  const page = sharedPage({
    load: async () => items,
    kinds: { project: { label: 'kit.links.kinds.project', iconName: 'folder' } },
    permissions: sharedRoles,
    setPermission: async (item, person, permission) => { calls.push([item.id, person.user.id, roleOf(permission)]); },
    remove: async () => {},
    leave: async () => {},
  });
  for (let i = 0; i < 4; i += 1) await new Promise((done) => setTimeout(done, 0));
  const cy = page.all().find((n) => n.getAttribute('class') === 'kit-shared__person' && n.textContent.includes('Cy'));
  const list = cy.find('select')[0];
  if (list) {
    assert.deepEqual(list.find('option').map((o) => o.textContent), ['project.role.manager', 'project.role.member', 'project.role.viewer']);
    assert.deepEqual(list.find('option').filter((o) => o.hasAttribute('selected')).map((o) => o.getAttribute('value')), ['view']);
    list.value = 'edit';
    list.dispatch('change');
  } else {
    assert.equal(cy.all().find((n) => n.getAttribute('aria-pressed') === 'true')?.getAttribute('data-value'), 'view', 'read only, as the kit\'s «can view»');
    cy.all().find((n) => n.getAttribute('data-value') === 'edit').dispatch('click');
  }
  for (let i = 0; i < 4; i += 1) await new Promise((done) => setTimeout(done, 0));
  assert.deepEqual(calls, [[3, 4, 'member']], 'Cy can edit now: a member');
});
