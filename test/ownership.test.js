/**
 * What someone shares stays theirs , through the routes: whoever edits
 * a project throws away only what they made, and brings back what is in its trash; only its
 * owner destroys for good, finishes or archives the project, and names or removes its managers.
 * A server of its own, with a temporary DATA_DIR deleted at the end.
 */
import test from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHarness, startApp, client, REQUEST_MS } from '../server/suite/tools/test-kit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Ownership in a shared project', async (t) => {
  const harness = createHarness();
  const { check, fail } = harness;
  const app = await startApp(path.join(ROOT, 'server', 'index.js'), {
    prefix: 'proyectos-ownership-', env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345', DIGEST_HOUR: '24' },
  });
  t.after(app.stop);
  const as = () => client(app.base, { cookieName: 'proyectos_sid' });
  const is = (r, status, code) => r.status === status && (code == null || r.data?.error === code);

  try {
    if (!check('Starts', !app.down, `${app.down}\n${app.log}`)) return;
    const root = as();
    await root('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
    const people = {};
    for (const name of ['ann', 'bob', 'cy', 'dee']) {
      const made = await root('POST', '/api/admin/users', { username: name, display_name: name[0].toUpperCase() + name.slice(1), password: `${name}-secret-1` });
      const browser = as();
      await browser('POST', '/api/auth/login', { username: name, password: `${name}-secret-1` });
      people[name] = { id: made.data?.id ?? made.data?.user?.id, as: browser };
    }
    const { ann, bob, cy, dee } = people;
    const p = (await ann.as('POST', '/api/projects', { name: 'House' })).data.id;
    const join = async (who, role) => {
      await ann.as('POST', `/api/projects/${p}/members`, { user_id: who.id, role });
      return who.as('POST', `/api/projects/${p}/accept`);
    };
    await join(bob, 'manager');
    await join(cy, 'member');

    /* Managers: they bring in the rest of the team; only the owner names or removes a manager. */
    const named = await bob.as('POST', `/api/projects/${p}/members`, { user_id: dee.id, role: 'manager' });
    check('A manager can’t name another manager', is(named, 403, 'owner_only_managers'), JSON.stringify(named.data));
    const byEmail = await bob.as('POST', `/api/projects/${p}/members`, { email: 'someone@example.test', role: 'manager' });
    check('…not by email either', is(byEmail, 403, 'owner_only_managers'), JSON.stringify(byEmail.data));
    const demoted = await bob.as('POST', `/api/projects/${p}/members`, { user_id: bob.id, role: 'member' });
    check('…nor change a manager’s role, their own included', is(demoted, 403, 'owner_only_managers'), JSON.stringify(demoted.data));
    check('A manager can still offer a place to someone who only takes part',
      (await bob.as('POST', `/api/projects/${p}/members`, { user_id: dee.id, role: 'member' })).status === 202);
    await dee.as('POST', `/api/projects/${p}/accept`);
    await ann.as('POST', `/api/projects/${p}/members`, { user_id: dee.id, role: 'manager' });
    const removed = await bob.as('DELETE', `/api/projects/${p}/members/${dee.id}`);
    check('A manager can’t take a manager out', is(removed, 403, 'owner_only_managers'), JSON.stringify(removed.data));
    check('The owner can', (await ann.as('DELETE', `/api/projects/${p}/members/${dee.id}`)).status === 200);

    /* Finishing or archiving: the owner's. */
    const closed = await bob.as('PATCH', `/api/projects/${p}`, { status: 'done' });
    check('A manager can’t finish the project', is(closed, 403, 'owner_only_close'), JSON.stringify(closed.data));
    check('…nor archive it', is(await bob.as('PATCH', `/api/projects/${p}`, { status: 'archived' }), 403, 'owner_only_close'));
    check('…but can pause it and rename it', (await bob.as('PATCH', `/api/projects/${p}`, { status: 'paused', name: 'Home' })).status === 200);
    check('The owner finishes it', (await ann.as('PATCH', `/api/projects/${p}`, { status: 'done' })).status === 200);
    check('…and a manager may bring it back', (await bob.as('PATCH', `/api/projects/${p}`, { status: 'active' })).status === 200);

    /* Throwing away: only one's own, and the trash. */
    const annsTask = (await ann.as('POST', `/api/projects/${p}/tasks`, { title: 'Roof' })).data.id;
    const cysTask = (await cy.as('POST', `/api/projects/${p}/tasks`, { title: 'Paint' })).data.id;
    const refused = await cy.as('DELETE', `/api/tasks/${annsTask}`);
    check('Someone who takes part can’t delete the owner’s task: not_yours, with the owner’s name',
      is(refused, 403, 'not_yours') && refused.data.owner === 'Ann', JSON.stringify(refused.data));
    check('…nor a manager', is(await bob.as('DELETE', `/api/tasks/${annsTask}`), 403, 'not_yours'));
    const own = await cy.as('DELETE', `/api/tasks/${cysTask}`);
    check('Their own goes to the trash', own.status === 200 && own.data.deleted === cysTask && own.data.trashed === true,
      JSON.stringify(own.data));
    const listed = (await cy.as('GET', `/api/projects/${p}/tasks`)).data.tasks.map((x) => x.id);
    check('…and out of the project', !listed.includes(cysTask) && listed.includes(annsTask), listed.join());
    const bin = await bob.as('GET', `/api/projects/${p}/trash`);
    check('The team sees the trash: what, by whom', bin.status === 200 && bin.data.tasks.length === 1
      && bin.data.tasks[0].id === cysTask && bin.data.tasks[0].deleted_by === cy.id && bin.data.can_purge === false,
      JSON.stringify(bin.data));
    check('Only the owner destroys it for good', is(await cy.as('DELETE', `/api/trash/tasks/${cysTask}`), 403, 'not_yours')
      && is(await bob.as('DELETE', `/api/projects/${p}/trash`), 403, 'not_yours'));
    const back = await bob.as('POST', `/api/trash/tasks/${cysTask}/restore`);
    check('Whoever edits brings it back, with the project as reading it gives it',
      back.status === 200 && back.data.tasks.some((x) => x.id === cysTask) && back.data.dropped === 0, JSON.stringify(back.data));
    check('A second time it isn’t in the trash', is(await bob.as('POST', `/api/trash/tasks/${cysTask}/restore`), 404, 'not_in_trash'));
    await cy.as('DELETE', `/api/tasks/${cysTask}`);
    const purged = await ann.as('DELETE', `/api/trash/tasks/${cysTask}`);
    check('The owner destroys it', purged.status === 200 && purged.data.title === 'Paint', JSON.stringify(purged.data));

    // A file: only one's own, as with tasks.
    const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);
    const upload = async (who, taskId) => {
      const res = await fetch(`${app.base}/api/tasks/${taskId}/files?name=photo.jpg`, {
        method: 'POST', body: JPEG, signal: AbortSignal.timeout(REQUEST_MS), headers: { 'Content-Type': 'image/jpeg', Cookie: who.as.cookie },
      });
      return (await res.json()).files.at(-1).id;
    };
    const annsFile = await upload(ann, annsTask);
    const cysFile = await upload(cy, annsTask);
    check('Someone who takes part can’t delete the owner’s file', is(await cy.as('DELETE', `/api/files/${annsFile}`), 403, 'not_yours'));
    const theirs = await cy.as('DELETE', `/api/files/${cysFile}`);
    check('…but their own goes to the trash', theirs.status === 200 && theirs.data.files.length === 1, JSON.stringify(theirs.data));
    check('…and comes back', (await cy.as('POST', `/api/trash/files/${cysFile}/restore`)).data?.files?.length === 2);
    const viewer = await cy.as('GET', `/api/projects/${p}`);
    check('Each task says who made it, for the page to know', viewer.data.tasks.find((x) => x.id === annsTask)?.created_by === ann.id,
      JSON.stringify(viewer.data.tasks?.[0]));

    /* The project itself: the owner's to delete. */
    check('A manager can’t delete the project', is(await bob.as('DELETE', `/api/projects/${p}`), 403, 'owner_only'));
    check('Its owner can', (await ann.as('DELETE', `/api/projects/${p}`)).status === 200);
    check('…and it is gone for the team', (await bob.as('GET', `/api/projects/${p}`)).status === 404);
  } catch (err) {
    fail(err);
  }
  t.diagnostic(`${harness.passed} checks passed, ${harness.failed} failed`);
  harness.assertPassed();
});
