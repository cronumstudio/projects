/**
 * Sharing a project as Next shares its own (team.js): who is in it for the suite's share dialog
 * (GET …/members), an offer by email that waits under its address whether an account has it or
 * not —the same row, answer and notices either way—, changing and taking back
 * that row by its negative id, the owner's say over managers, the brake on invitations and the
 * assistant's share_project. With the directory closed (SIGNUP=invite), as in Cronum Work: each
 * person knows only whom they share a project with. A server of its own, with a temporary DATA_DIR
 * deleted at the end.
 */
import test from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHarness, startApp, client, mcp, rpc, liveChannel, sleep } from '../server/suite/tools/test-kit.mjs';
import { SUITE_OFFERS_PER_HOUR as LIMIT } from '../server/suite/share-brake.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Sharing a project: the team, offers by address, the brake and the tool', async (t) => {
  const harness = createHarness();
  const { check, fail } = harness;
  const app = await startApp(path.join(ROOT, 'server', 'index.js'), {
    prefix: 'proyectos-team-',
    env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345', DIGEST_HOUR: '24', SIGNUP: 'invite' },
  });
  t.after(app.stop);
  const as = () => client(app.base, { cookieName: 'proyectos_sid' });
  const is = (r, status, code) => r.status === status && (code == null || r.data?.error === code);
  const show = (r) => `${r.status} ${JSON.stringify(r.data)}`;
  let channel = null;

  try {
    if (!check('Starts', !app.down, `${app.down}\n${app.log}`)) return;
    const root = as();
    await root('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
    /** Someone with an account and a confirmed address, signed in. */
    const people = {};
    for (const name of ['ann', 'bob', 'cy', 'dee', 'eve', 'fay', 'gil', 'ivy', 'zed']) {
      const made = await root('POST', '/api/admin/users', {
        username: name, display_name: name[0].toUpperCase() + name.slice(1), password: `${name}-secret-1`, email: `${name}@example.test`,
      });
      const id = made.data?.id ?? made.data?.user?.id;
      await root('PATCH', `/api/admin/users/${id}`, { email_verified: true });
      const browser = as();
      await browser('POST', '/api/auth/login', { username: name, password: `${name}-secret-1` });
      people[name] = { id, as: browser };
    }
    const { ann, bob, cy, dee, eve, fay, gil, ivy, zed } = people;
    const P = (await ann.as('POST', '/api/projects', { name: 'House' })).data.id;
    const members = (who, project = P) => who.as('GET', `/api/projects/${project}/members`);
    const pending = async (who, project = P) => (await members(who, project)).data.shares.filter((s) => !s.accepted);
    // As whoever offered it sees it: anyone else sees the address masked (suite-core addressFor).
    const rowFor = async (email, project = P, who = ann) => (await pending(who, project)).find((s) => s.user.email === email);
    const offersOf = async (who) => (await who.as('GET', '/api/bootstrap')).data.offers;

    // Her team comes in by email, as anyone's: an offer each, which they accept.
    await ann.as('POST', `/api/projects/${P}/members`, { email: 'bob@example.test', role: 'manager' });
    await bob.as('POST', `/api/projects/${P}/accept`);
    await ann.as('POST', `/api/projects/${P}/members`, { email: 'cy@example.test', role: 'viewer' });
    await cy.as('POST', `/api/projects/${P}/accept`);

    /* --- 1. Who is in it: the dialog's load --- */
    const owners = await members(ann);
    const team = owners.data.shares;
    check('Its owner gets role, manage, the owner and the team, by name and colour',
      owners.status === 200 && owners.data.role === 'owner' && owners.data.manage === true
      && owners.data.owner?.id === ann.id && owners.data.owner.name === 'Ann' && typeof owners.data.owner.color === 'string'
      && team.length === 2 && team[0].user.id === bob.id && team[0].user.name === 'Bob' && team[0].permission === 'manager'
      && team[1].user.id === cy.id && team[1].permission === 'viewer' && team.every((s) => s.accepted === true),
      show(owners));
    check('…with no email in it, and its owner not among the shares',
      !JSON.stringify(owners.data).includes('@') && !team.some((s) => s.user.id === ann.id), show(owners));
    const managers = await members(bob);
    check('A manager gets the same, as a manager',
      managers.data.role === 'manager' && managers.data.manage === true
      && JSON.stringify(managers.data.shares) === JSON.stringify(team), show(managers));
    const viewers = await members(cy);
    check('Someone who only looks gets the team, without managing it',
      viewers.data.role === 'viewer' && viewers.data.manage === false
      && JSON.stringify(viewers.data.shares) === JSON.stringify(team), show(viewers));
    check('Someone outside it gets a 404, as for the project', is(await members(dee), 404, 'project_not_found'));

    /* --- 2. By email: the same with an account or without --- */
    // A project of hers alone, whose change after each act is a notice she hears.
    const marker = (await ann.as('POST', '/api/projects', { name: 'Marker' })).data.id;
    channel = await liveChannel(app.base, ann.as.cookie);
    const numbered = () => channel.frames.filter((f) => /^event: change$/m.test(f)).map((f) => {
      const { ts, ...data } = JSON.parse(f.match(/^data: (.*)$/m)[1]);
      return { n: Number(f.match(/^id: [\w-]+\.(\d+)$/m)?.[1]), data };
    });
    /**
     * What `act` answers and what Ann's tab hears from it and from a change of her own after it:
     * each notice, and how far its number is from the one before (a notice for someone else
     * between them is a number she doesn't get).
     */
    const heard = async (act) => {
      await sleep(150);
      const before = numbered().length;
      const answer = await act();
      await ann.as('PATCH', `/api/projects/${marker}`, { name: 'Marker' });
      await sleep(400);
      const notices = numbered().slice(before).map(({ n, data }, i, all) => ({ ...data, step: i ? n - all[i - 1].n : 0 }));
      return { answer, notices };
    };
    const withAccount = await heard(() => ann.as('POST', `/api/projects/${P}/members`, { email: 'Dee@Example.test', role: 'member' }));
    const without = await heard(() => ann.as('POST', `/api/projects/${P}/members`, { email: 'nobody@nowhere.test', role: 'member' }));
    check('An address with an account she doesn’t know and one without get the same answer, whole',
      withAccount.answer.status === 202 && withAccount.answer.data.offered === true
      && JSON.stringify(withAccount.answer.data) === JSON.stringify(without.answer.data),
      `${show(withAccount.answer)} | ${show(without.answer)}`);
    check('…and her tab hears the same, numbered alike',
      withAccount.notices.length === 2 && JSON.stringify(withAccount.notices) === JSON.stringify(without.notices),
      `${JSON.stringify(withAccount.notices)} | ${JSON.stringify(without.notices)}`);
    const deeRow = await rowFor('dee@example.test');
    const nobodyRow = await rowFor('nobody@nowhere.test');
    const shape = (row) => JSON.stringify([Object.keys(row).sort(), Object.keys(row.user).sort(), row.permission, row.accepted]);
    check('Both wait as the same row: by the address, with a negative id, pending',
      deeRow && nobodyRow && deeRow.user.id < 0 && nobodyRow.user.id < 0 && deeRow.user.name === 'dee@example.test'
      && shape(deeRow) === shape(nobodyRow) && deeRow.permission === 'member' && deeRow.accepted === false,
      JSON.stringify([deeRow, nobodyRow]));
    check('…and no row anywhere has the account’s id',
      !(await members(ann)).data.shares.some((s) => s.user.id === dee.id), JSON.stringify((await members(ann)).data.shares));
    // The same rows, each address the owner typed masked to the manager.
    const mask = (email) => email.replace(/^(.)[^@]*@/, '$1•••@');
    const masked = (rows) => rows.map((s) => ({ ...s, user: { ...s.user, name: mask(s.user.name), email: mask(s.user.email) } }));
    check('A manager sees the same rows, the owner’s addresses masked; someone who only looks, none of them',
      JSON.stringify(await pending(bob)) === JSON.stringify(masked(await pending(ann))) && (await pending(cy)).length === 0,
      JSON.stringify([await pending(bob), await pending(ann)]));
    check('Only accepted ones come first, then by when offered',
      JSON.stringify((await members(ann)).data.shares.map((s) => s.accepted)) === JSON.stringify([true, true, false, false]));

    /* --- 3. Looking at one's offers leaves the row --- */
    const deesOffers = await offersOf(dee);
    check('The account finds the offer, with its role', deesOffers.some((o) => o.id === P && o.role === 'member'), JSON.stringify(deesOffers));
    check('…and the row Ann sees is still there, as it was', JSON.stringify(await rowFor('dee@example.test')) === JSON.stringify(deeRow));

    /* --- 4. A new role by the negative id --- */
    const toViewer = await heard(() => ann.as('PATCH', `/api/projects/${P}/members/${deeRow.user.id}`, { role: 'viewer' }));
    const toViewerToo = await heard(() => ann.as('PATCH', `/api/projects/${P}/members/${nobodyRow.user.id}`, { role: 'viewer' }));
    check('A new role for an address answers its row, with or without an account behind',
      toViewer.answer.status === 200 && toViewer.answer.data.user.id === deeRow.user.id && toViewer.answer.data.permission === 'viewer'
      && shape(toViewer.answer.data) === shape(toViewerToo.answer.data) && toViewerToo.answer.data.permission === 'viewer',
      `${show(toViewer.answer)} | ${show(toViewerToo.answer)}`);
    check('…the same notices for her tab', toViewer.notices.length === 2
      && JSON.stringify(toViewer.notices) === JSON.stringify(toViewerToo.notices),
      `${JSON.stringify(toViewer.notices)} | ${JSON.stringify(toViewerToo.notices)}`);
    check('…and the account waiting behind it has the new role too',
      (await offersOf(dee)).some((o) => o.id === P && o.role === 'viewer'));
    check('…as GET shows it', JSON.stringify(await rowFor('dee@example.test')) === JSON.stringify(toViewer.answer.data));

    /* --- 5. Accepting: the row goes, the name comes --- */
    await dee.as('POST', `/api/projects/${P}/accept`);
    const afterAccept = (await members(ann)).data.shares;
    check('Once accepted, the address waits no more and the account shows by its name',
      !afterAccept.some((s) => s.user.email === 'dee@example.test')
      && afterAccept.some((s) => s.user.id === dee.id && s.user.name === 'Dee' && s.accepted && s.permission === 'viewer'),
      JSON.stringify(afterAccept));

    /* --- 6. Declining: the row goes --- */
    await ann.as('POST', `/api/projects/${P}/members`, { email: 'eve@example.test', role: 'member' });
    await offersOf(eve);
    check('Eve’s offer waits under her address after she looks', Boolean(await rowFor('eve@example.test')));
    check('She declines', (await eve.as('POST', `/api/projects/${P}/decline`)).status === 200);
    check('…and the row goes, and nothing waits for her',
      !(await rowFor('eve@example.test')) && !(await offersOf(eve)).some((o) => o.id === P));

    /* --- 7. Taking back an address, with an account behind or without --- */
    await ann.as('POST', `/api/projects/${P}/members`, { email: 'fay@example.test', role: 'member' });
    await ann.as('POST', `/api/projects/${P}/members`, { email: 'ghost@nowhere.test', role: 'member' });
    await offersOf(fay);
    const fayRow = await rowFor('fay@example.test');
    const ghostRow = await rowFor('ghost@nowhere.test');
    const backFay = await heard(() => ann.as('DELETE', `/api/projects/${P}/members/${fayRow.user.id}`));
    const backGhost = await heard(() => ann.as('DELETE', `/api/projects/${P}/members/${ghostRow.user.id}`));
    check('Taking back an address answers the same with an account behind it or without',
      backFay.answer.status === 200 && JSON.stringify(backFay.answer.data) === JSON.stringify(backGhost.answer.data),
      `${show(backFay.answer)} | ${show(backGhost.answer)}`);
    check('…her tab hears the same', backFay.notices.length === 2
      && JSON.stringify(backFay.notices) === JSON.stringify(backGhost.notices),
      `${JSON.stringify(backFay.notices)} | ${JSON.stringify(backGhost.notices)}`);
    // Looking at her offers claims what waits under her address: nothing does any more.
    check('…both rows go, and the account’s offer with its row, for good',
      !(await rowFor('fay@example.test')) && !(await rowFor('ghost@nowhere.test'))
      && !(await offersOf(fay)).some((o) => o.id === P));
    check('A second time there is nothing to take back',
      is(await ann.as('DELETE', `/api/projects/${P}/members/${fayRow.user.id}`), 404, 'not_found'));

    /* --- 8. The owner names managers; a manager the rest --- */
    check('A manager can’t offer to be a manager',
      is(await bob.as('POST', `/api/projects/${P}/members`, { email: 'boss@nowhere.test', role: 'manager' }), 403, 'owner_only_managers'));
    await ann.as('POST', `/api/projects/${P}/members`, { email: 'boss@nowhere.test', role: 'manager' });
    const boss = await rowFor('boss@nowhere.test');
    check('The owner can, and it waits as a manager', boss?.permission === 'manager', JSON.stringify(boss));
    check('…which a manager can’t change, take back nor offer again',
      is(await bob.as('PATCH', `/api/projects/${P}/members/${boss.user.id}`, { role: 'member' }), 403, 'owner_only_managers')
      && is(await bob.as('DELETE', `/api/projects/${P}/members/${boss.user.id}`), 403, 'owner_only_managers')
      && is(await bob.as('POST', `/api/projects/${P}/members`, { email: 'boss@nowhere.test', role: 'member' }), 403, 'owner_only_managers'));
    check('The owner makes it a member’s', (await ann.as('PATCH', `/api/projects/${P}/members/${boss.user.id}`, { role: 'member' })).data?.permission === 'member');
    check('…and then a manager may change it and take it back',
      (await bob.as('PATCH', `/api/projects/${P}/members/${boss.user.id}`, { role: 'viewer' })).data?.permission === 'viewer'
      && (await bob.as('DELETE', `/api/projects/${P}/members/${boss.user.id}`)).status === 200 && !(await rowFor('boss@nowhere.test')));
    check('Nobody changes the owner’s role', is(await bob.as('PATCH', `/api/projects/${P}/members/${ann.id}`, { role: 'viewer' }), 400, 'owner_already_member'));
    const cyMember = await bob.as('PATCH', `/api/projects/${P}/members/${cy.id}`, { role: 'member' });
    check('A manager changes the role of someone who takes part: their row, as GET shows it',
      cyMember.status === 200 && JSON.stringify(cyMember.data) === JSON.stringify((await members(ann)).data.shares.find((s) => s.user.id === cy.id))
      && cyMember.data.permission === 'member' && cyMember.data.accepted === true, show(cyMember));
    check('…but doesn’t make a manager', is(await bob.as('PATCH', `/api/projects/${P}/members/${cy.id}`, { role: 'manager' }), 403, 'owner_only_managers'));
    await ann.as('PATCH', `/api/projects/${P}/members/${cy.id}`, { role: 'manager' });
    check('…nor changes nor takes out one the owner made',
      is(await bob.as('PATCH', `/api/projects/${P}/members/${cy.id}`, { role: 'viewer' }), 403, 'owner_only_managers')
      && is(await bob.as('DELETE', `/api/projects/${P}/members/${cy.id}`), 403, 'owner_only_managers'));
    await ann.as('PATCH', `/api/projects/${P}/members/${cy.id}`, { role: 'viewer' });
    check('Someone who only looks changes no role', is(await cy.as('PATCH', `/api/projects/${P}/members/${dee.id}`, { role: 'member' }), 403, 'manager_only'));
    check('A role is one of the three, and has to be said',
      is(await bob.as('PATCH', `/api/projects/${P}/members/${dee.id}`, {}), 400, 'field_required')
      && is(await bob.as('PATCH', `/api/projects/${P}/members/${dee.id}`, { role: 'boss' }), 400, 'field_invalid'));
    check('Someone neither in the team nor offered a place: 404',
      is(await bob.as('PATCH', `/api/projects/${P}/members/987654`, { role: 'viewer' }), 404, 'not_found')
      && is(await bob.as('PATCH', `/api/projects/${P}/members/-987654`, { role: 'viewer' }), 404, 'not_found'));

    // An account Ann only typed the address of is the address's row, never its number: trying it
    // finds nothing, and takes nothing back.
    await ann.as('POST', `/api/projects/${P}/members`, { email: 'gil@example.test', role: 'member' });
    await offersOf(gil);
    check('Her offer to an account she doesn’t know can’t be found by the account’s number',
      is(await ann.as('PATCH', `/api/projects/${P}/members/${gil.id}`, { role: 'viewer' }), 404, 'not_found'));
    const tried = await ann.as('DELETE', `/api/projects/${P}/members/${gil.id}`);
    check('…nor taken back by it: the answer of any number, and the row and the offer stay',
      tried.status === 200 && Boolean(await rowFor('gil@example.test')) && (await offersOf(gil)).some((o) => o.id === P), show(tried));
    // Someone she knows, offered a place by email, shows as the address too: one row each.
    const Q = (await ann.as('POST', '/api/projects', { name: 'Shed' })).data.id;
    await ann.as('POST', `/api/projects/${Q}/members`, { email: 'bob@example.test', role: 'member' });
    const inShed = await pending(ann, Q);
    check('An account she knows, offered a place by email, shows as its address alone',
      inShed.length === 1 && inShed[0].user.email === 'bob@example.test' && inShed[0].user.id < 0, JSON.stringify(inShed));

    // A bare address only (suite-core's rule): one with a name around it matched no
    // account, and its email reached that address under the name, past its blocking invitations.
    const dressed = [];
    for (const email of ['"Win a phone" <ivy@example.test>', 'Ivy <ivy@example.test>', '<ivy@example.test>', 'ivy@example.test, x@nowhere.test']) {
      dressed.push(await ann.as('POST', `/api/projects/${Q}/members`, { email, role: 'member' }));
    }
    check('An address with a name or brackets around it is no address: 400, and nothing is offered',
      dressed.every((r) => is(r, 400, 'field_invalid') && r.data.field === 'email')
      && !(await offersOf(ivy)).some((o) => o.id === Q) && (await pending(ann, Q)).length === 1, dressed.map(show).join(' | '));
    // Taking out someone who was never in it: nothing changed for them, so they hear nothing (as Tasks').
    const zeds = await liveChannel(app.base, zed.as.cookie);
    const quiet = zeds.mark();
    for (let i = 0; i < 3; i++) await ann.as('DELETE', `/api/projects/${Q}/members/${zed.id}`);
    check('Taking someone out of a project they were never in tells them nothing', await zeds.after(quiet, () => true, 800) === null);
    zeds.close();

    /* --- 9. The brake: the suite's one, forty new offers an hour across every module --- */
    const Z = (await zed.as('POST', '/api/projects', { name: 'Many' })).data.id;
    let allowed = 0;
    for (let i = 0; i < LIMIT; i++) {
      if ((await zed.as('POST', `/api/projects/${Z}/members`, { email: `guest${i}@nowhere.test`, role: 'viewer' })).status === 202) allowed++;
    }
    const over = await zed.as('POST', `/api/projects/${Z}/members`, { email: 'one-more@nowhere.test', role: 'viewer' });
    check('The suite’s offers in an hour go; the next one is refused, saying when to try again',
      allowed === LIMIT && is(over, 429, 'share_limit') && Number.isInteger(over.data.retry_after) && over.data.retry_after > 0, show(over));
    check('…the same for an address with an account', is(await zed.as('POST', `/api/projects/${Z}/members`, { email: 'ivy@example.test', role: 'viewer' }), 429, 'share_limit'));
    check('…and nothing was offered past the limit',
      !(await pending(zed, Z)).some((s) => s.user.email === 'one-more@nowhere.test' || s.user.email === 'ivy@example.test')
      && !(await offersOf(ivy)).some((o) => o.id === Z));

    /* --- 10. The assistant's share_project --- */
    const tokenOf = async (who) => (await who.as('POST', '/api/me/tokens', { name: 'Claude' })).data.token;
    const annsToken = await tokenOf(ann);
    const anns = mcp(app.base, annsToken);
    const listed = (await rpc(app.base, annsToken, 'tools/list')).json?.result?.tools?.find((x) => x.name === 'share_project');
    check('The tool is listed as one that asks first and reaches outside',
      listed?.annotations?.destructiveHint === true && listed.annotations.openWorldHint === true, JSON.stringify(listed));
    const byStranger = await anns('share_project', { project: 'House', email: 'hal@nowhere.test' });
    const byAccount = await anns('share_project', { project: `#${P}`, email: 'Ivy@Example.test' });
    check('The owner invites by email: the same sentence with an account or without',
      !byStranger.isError && byStranger.text === 'Invitation sent to hal@nowhere.test for "House" (member). They join once they accept.'
      && byAccount.text === byStranger.text.replace('hal@nowhere.test', 'ivy@example.test'), `${byStranger.text} | ${byAccount.text}`);
    check('…and both wait as members, the share dialog’s default',
      (await rowFor('hal@nowhere.test'))?.permission === 'member' && (await rowFor('ivy@example.test'))?.permission === 'member'
      && (await offersOf(ivy)).some((o) => o.id === P && o.role === 'member'));
    const cys = mcp(app.base, await tokenOf(cy));
    const refused = await cys('share_project', { project: 'House', email: 'jo@nowhere.test' });
    check('Someone who only looks is told only the owner and the managers invite',
      refused.isError && /Only the owner and the managers of "House" can invite people/.test(refused.text) && !(await rowFor('jo@nowhere.test')),
      refused.text);
    const bobs = mcp(app.base, await tokenOf(bob));
    const notManager = await bobs('share_project', { project: 'House', email: 'kim@nowhere.test', role: 'manager' });
    check('A manager is told only the owner makes a manager',
      notManager.isError && /Only the owner of "House" can make someone a manager/.test(notManager.text) && !(await rowFor('kim@nowhere.test', P, bob)),
      notManager.text);
    const asMember = await bobs('share_project', { project: 'House', email: 'kim@nowhere.test', role: 'member' });
    const asManager = await anns('share_project', { project: 'House', email: 'lee@nowhere.test', role: 'manager' });
    check('…who may invite the rest, and the owner a manager',
      !asMember.isError && /\(member\)/.test(asMember.text) && (await rowFor('kim@nowhere.test', P, bob))?.permission === 'member'
      && !asManager.isError && (await rowFor('lee@nowhere.test'))?.permission === 'manager', `${asMember.text} | ${asManager.text}`);

    /* --- 11. Each offer or new role that tells someone who hasn't answered counts --- */
    /** Up to `times` requests from `act(i)`, until the brake answers: → how many went through, and the refusal. */
    const untilRefused = async (act, times = LIMIT + 10) => {
      for (let i = 0; i < times; i++) {
        const answer = await act(i);
        if (answer.status === 429) return { through: i, refusal: answer };
      }
      return { through: times, refusal: null };
    };
    // Cy knows Dee from House: offered a place again and again by id before she answers, each tells her.
    const S = (await cy.as('POST', '/api/projects', { name: 'Studio' })).data.id;
    const dees = await liveChannel(app.base, dee.as.cookie);
    const since = dees.mark();
    const again = await untilRefused((i) => cy.as('POST', `/api/projects/${S}/members`, { user_id: dee.id, role: i % 2 ? 'viewer' : 'member' }));
    await dees.after(since, () => false, 800);
    const told = dees.frames.filter((f) => /^event: change$/m.test(f)).slice(since)
      .filter((f) => JSON.parse(f.match(/^data: (.*)$/m)[1]).type === 'offer').length;
    dees.close();
    check('An offer by id made again and again before she answers counts each time: the brake stops it, and she hears no more',
      is(again.refusal ?? {}, 429, 'share_limit') && again.through > 0 && again.through <= LIMIT && told === again.through, JSON.stringify({ ...again, told }));
    // A new role for an offer by address: as soon with an account behind it as with none.
    const E = (await eve.as('POST', '/api/projects', { name: 'Eve’s' })).data.id;
    const F = (await fay.as('POST', '/api/projects', { name: 'Fay’s' })).data.id;
    await eve.as('POST', `/api/projects/${E}/members`, { email: 'gil@example.test', role: 'member' });
    await fay.as('POST', `/api/projects/${F}/members`, { email: 'nadie@nowhere.test', role: 'member' });
    const [gilsRow, nadiesRow] = [(await pending(eve, E))[0], (await pending(fay, F))[0]];
    const behind = await untilRefused((i) => eve.as('PATCH', `/api/projects/${E}/members/${gilsRow.user.id}`, { role: i % 2 ? 'member' : 'viewer' }));
    const none = await untilRefused((i) => fay.as('PATCH', `/api/projects/${F}/members/${nadiesRow.user.id}`, { role: i % 2 ? 'member' : 'viewer' }));
    check('A new role for an offer by address counts as one made again, as soon with an account behind it as with none',
      is(behind.refusal ?? {}, 429, 'share_limit') && behind.through === none.through && behind.through < LIMIT,
      JSON.stringify([behind, none]));
    // Bob knows Cy from House: a new role by id for his offer counts too; a member's never does.
    const T = (await bob.as('POST', '/api/projects', { name: 'Tools' })).data.id;
    await bob.as('POST', `/api/projects/${T}/members`, { user_id: cy.id, role: 'viewer' });
    const roles = await untilRefused((i) => bob.as('PATCH', `/api/projects/${T}/members/${cy.id}`, { role: i % 2 ? 'viewer' : 'member' }));
    check('…and so does a new role by id for an offer not answered yet; a member’s, never',
      is(roles.refusal ?? {}, 429, 'share_limit') && roles.through < LIMIT
      && (await bob.as('PATCH', `/api/projects/${P}/members/${cy.id}`, { role: 'member' })).status === 200, JSON.stringify(roles));
  } catch (err) {
    fail(err);
  } finally {
    channel?.close();
  }
  t.diagnostic(`${harness.passed} checks passed, ${harness.failed} failed`);
  harness.assertPassed();
});
