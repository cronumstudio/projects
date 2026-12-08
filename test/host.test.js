/**
 * Projects as a module of a host, at /projects/.
 *
 * Cronum Work brings Tasks, Projects, Next and Notes together as modules of one app (suite-core
 * host.js). scripts/as-module.js mounts Projects at /projects/ in a bare host, with the host's
 * database, sign-in and push: the smoke test is Projects on its own, which must not change; this
 * is the same code at another place. A server of its own, with a temporary DATA_DIR deleted at the
 * end (it was section 16 of scripts/smoke-test.js).
 */
import test from 'node:test';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createHarness, startApp, client, mcp, liveChannel, sleep, REQUEST_MS } from '../server/suite/tools/test-kit.mjs';
import { catalogsOf } from '../server/suite/tools/i18n.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CATALOGS = catalogsOf(path.join(ROOT, 'public', 'i18n'));
/** The host's MCP answers in JSON or as a stream, as the client accepts. */
const STREAMABLE = { headers: { Accept: 'application/json, text/event-stream' } };

/** A date relative to today, in the same timezone the server uses. */
function day(n = 0) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

/** Waits until `done()` holds, for at most `ms`: what a page open hears comes a moment later. */
async function until(done, ms = 4000) {
  for (const deadline = Date.now() + ms; !done() && Date.now() < deadline;) await sleep(50);
}

test('Projects as a module of a host, at /projects/', async (t) => {
  const harness = createHarness();
  const { check, fail } = harness;
  const app = await startApp(path.join(ROOT, 'scripts', 'as-module.js'), {
    prefix: 'proyectos-host-',
    env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345', DIGEST_HOUR: '24' },
  });
  t.after(app.stop);
  const HO = app.base;
  const hoDir = app.dataDir;

  /**
   * The browser of whoever `hoCookie` is: the test signs people in and out by changing it. The
   * kit's client sends JSON; a photo (a Buffer) goes as it is.
   */
  let hoCookie = '';
  const ho = async (method, url, body, headers = {}) => {
    if (Buffer.isBuffer(body)) {
      const res = await fetch(HO + url, {
        method, body, redirect: 'manual', signal: AbortSignal.timeout(REQUEST_MS),
        headers: { ...(hoCookie ? { Cookie: hoCookie } : {}), ...headers },
      });
      const raw = await res.text();
      let data = raw;
      try { data = JSON.parse(raw); } catch { /* not JSON */ }
      return { status: res.status, data, headers: res.headers };
    }
    const as = client(HO, { cookieName: 'host_sid', cookie: hoCookie });
    const answer = await as(method, url, body, headers);
    hoCookie = as.cookie;
    return answer;
  };

  try {
    if (check('Starts inside a host', !app.down, `${app.down}\n${app.log}`)) {
      const home = await ho('GET', '/');
      check('The host opens on Projects', home.status === 302 && home.headers.get('location') === '/projects/',
        `${home.status} ${home.headers.get('location')}`);
      const hoPage = await ho('GET', '/projects/');
      check('…its page, at /projects/', hoPage.status === 200 && /data-app="projects"/.test(hoPage.data));
      // What its start asks first is named with the page (createModule().preload), but only to someone
      // signed in (suite-core 0.101.0): signed out they would be 401s.
      const ASKED_FIRST = ['/projects/api/bootstrap', '/projects/api/push/config', '/projects/api/next?days=7'];
      const named = (page) => ASKED_FIRST.filter((p) => (page.headers.get('link') || '').includes(`<${p}>; rel=preload; as=fetch`));
      check('…which, signed out, names none of the person’s answers', !named(hoPage).length, named(hoPage).join(', '));
      const hoManifest = await ho('GET', '/projects/manifest.webmanifest');
      check('…its manifest, rewritten for its place (start, scope and icons under /projects/)',
        hoManifest.data?.start_url === '/projects/' && hoManifest.data.scope === '/projects/'
        && hoManifest.data.icons.every((i) => i.src.startsWith('/projects/icons/')), JSON.stringify(hoManifest.data));
      check('…while the file stays as phones installed it, at /',
        JSON.parse(readFileSync(path.join(ROOT, 'public', 'manifest.webmanifest'), 'utf8')).start_url === '/');

      // Everything the worker keeps, read as the browser does: relative to /projects/sw.js.
      const swFile = readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');
      const listed = (name) => [...((swFile.match(new RegExp(`${name}: \\[([\\s\\S]*?)\\]`))?.[1] || '')
        .replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g))].map((x) => x[1]);
      const kept = ['sw.js', 'suite/sw-core.js', 'suite/base.js', ...listed('shell'), ...listed('optional'),
        ...[...swFile.matchAll(/(?:icon|badge): '([^']+)'/g)].map((m) => m[1])];
      const notThere = [];
      for (const file of kept) {
        const url = new URL(file, `${HO}/projects/sw.js`);
        if ((await ho('GET', url.pathname + url.search)).status !== 200) notThere.push(file);
      }
      check(`…and the ${kept.length} files its service worker keeps, the kit included`,
        notThere.length === 0, notThere.join(', '));
      const hoVersion = await ho('GET', '/projects/js/app-version.js');
      check('…its version module, the one this copy is',
        hoVersion.status === 200 && String(hoVersion.data).includes(`'${JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version}'`),
        String(hoVersion.data).slice(0, 120));
      const hoTexts = await ho('GET', '/projects/i18n/es.json');
      check('…its texts, Projects\' over the suite\'s',
        hoTexts.status === 200 && hoTexts.data['app.name'] === CATALOGS.es['app.name'] && Boolean(hoTexts.data['kit.update.apply']));

      const hoLogin = await ho('POST', '/projects/api/auth/login', { username: 'admin', password: 'admin12345' });
      check('Signing in from Projects signs in to the host', hoLogin.status === 200 && Boolean(hoCookie),
        JSON.stringify(hoLogin.data));
      const signedPage = await ho('GET', '/projects/');
      const hints = signedPage.headers.get('link') || '';
      check('…and signed in, its page names what its start asks first, for the browser to ask it at once (createModule().preload)',
        named(signedPage).length === ASKED_FIRST.length && !hints.includes('/projects/api/auth/me'), hints.slice(0, 400));
      const hoBoot = await ho('GET', '/projects/api/bootstrap');
      check('Its API answers under /projects/', hoBoot.status === 200 && hoBoot.data.user?.username === 'admin',
        JSON.stringify(hoBoot.data).slice(0, 200));
      const hoProject = await ho('POST', '/projects/api/projects', { name: 'In the host', icon: '🏠' });
      const hoTask = hoProject.status === 201
        ? await ho('POST', `/projects/api/projects/${hoProject.data.id}/tasks`, { title: 'Mounted', start_date: day(0), end_date: day(2) })
        : { status: 0 };
      const hoList = await ho('GET', '/projects/api/projects');
      check('…creating a project and its task, and listing it', hoProject.status === 201 && hoTask.status === 201
        && Array.isArray(hoList.data) && hoList.data.some((p) => p.name === 'In the host'), JSON.stringify(hoList.data).slice(0, 300));
      check('…and the root\'s API doesn\'t have its routes', (await ho('GET', '/api/projects')).status === 404);

      // A project's public page (public-page.js): its link is under /projects/, it opens without a
      // session, and any site may frame that page, and nothing else of Projects.
      const embeddable = await ho('GET', '/projects/shared.html');
      check('Its public page may be embedded by any site, and nothing else of it',
        embeddable.status === 200 && /frame-ancestors \*/.test(embeddable.headers.get('content-security-policy'))
        && embeddable.headers.get('x-frame-options') === null
        && /frame-ancestors 'none'/.test(hoPage.headers.get('content-security-policy')), embeddable.headers.get('content-security-policy'));
      const madePublic = await ho('POST', `/projects/api/projects/${hoProject.data?.id}/public`, {});
      const publicLink = new URL(madePublic.data?.url || 'http://x/');
      const anonymous = await fetch(`${HO}/projects/api/public/${publicLink.searchParams.get('p')}`, { signal: AbortSignal.timeout(REQUEST_MS) });
      const anonymousData = await anonymous.json().catch(() => null);
      check('…its link is the host\'s, under /projects/, and opens without an account',
        madePublic.status === 200 && publicLink.origin === HO && publicLink.pathname === '/projects/shared.html'
        && anonymous.status === 200 && anonymousData?.project?.name === 'In the host'
        && anonymousData.tasks?.some((task) => task.title === 'Mounted'), JSON.stringify([madePublic.data, anonymous.status]));
      const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 5)]);
      const hoUpload = hoTask.status === 201
        ? await ho('POST', `/projects/api/tasks/${hoTask.data.id}/files?name=host.jpg`, JPEG, { 'Content-Type': 'image/jpeg' })
        : { status: 0 };
      const hoFile = hoUpload.data?.files?.[0];
      const servedFile = hoFile ? await ho('GET', `/projects/api/files/${hoFile.id}`) : { status: 0 };
      const moduleUploads = path.join(hoDir, 'uploads', 'proyectos');
      const filesOnDisk = (dir) => (existsSync(dir) ? readdirSync(dir, { recursive: true }).filter((f) => /\.jpe?g$/i.test(String(f))) : []);
      check('A photo goes to the module\'s own folder of uploads, and is served under /projects/',
        hoUpload.status === 201 && servedFile.status === 200 && filesOnDisk(moduleUploads).length === 1,
        `${hoUpload.status} ${servedFile.status} ${JSON.stringify(filesOnDisk(path.join(hoDir, 'uploads')))}`);

      // An account that goes, in the host too: its shared project passes to the team, and the
      // files of the project it keeps leave the disk at once (module.js), not at the next sweep.
      {
        const adminCookie = hoCookie;
        const leaving = await ho('POST', '/api/admin/users', { username: 'leaving', display_name: 'Leaving', password: 'leave-leave-1' });
        hoCookie = '';
        await ho('POST', '/projects/api/auth/login', { username: 'leaving', password: 'leave-leave-1' });
        const ownProject = await ho('POST', '/projects/api/projects', { name: 'Only theirs' });
        const ownTask = await ho('POST', `/projects/api/projects/${ownProject.data?.id}/tasks`, { title: 'With a photo' });
        await ho('POST', `/projects/api/tasks/${ownTask.data?.id}/files?name=theirs.jpg`, JPEG, { 'Content-Type': 'image/jpeg' });
        const teamProject = await ho('POST', '/projects/api/projects', { name: 'Theirs and the admin\'s' });
        // A stranger to them until now: in a host someone new is added by their account's email, confirmed.
        {
          const d = new DatabaseSync(path.join(hoDir, 'host.db'));
          try { d.prepare("UPDATE users SET email = 'admin@example.com', email_verified_at = datetime('now') WHERE id = ?").run(hoBoot.data.user.id); } finally { d.close(); }
        }
        await ho('POST', `/projects/api/projects/${teamProject.data?.id}/members`, { email: 'admin@example.com', role: 'member' });
        const withTheirs = filesOnDisk(moduleUploads).length;
        hoCookie = adminCookie;
        // An offer, which the admin takes: only someone who accepted inherits a project.
        await ho('POST', `/projects/api/projects/${teamProject.data?.id}/accept`);
        const gone = await ho('DELETE', `/api/admin/users/${leaving.data?.id}`);
        const handed = await ho('GET', `/projects/api/projects/${teamProject.data?.id}`);
        check('An account deleted in the host leaves its shared project to the team and takes its own files at once',
          gone.status === 200 && withTheirs === 2 && filesOnDisk(moduleUploads).length === 1 && handed.data?.my_role === 'owner',
          `${gone.status} ${withTheirs} → ${filesOnDisk(moduleUploads).length} ${handed.data?.my_role}`);
        await ho('DELETE', `/projects/api/projects/${teamProject.data?.id}`);
      }

      // Links (suite-core links.js, Cronum Work): what a task —a phase too— and a project look
      // like to the other modules, made and completed by Projects' own rules. A bare host with
      // Projects alone links Projects' things with each other, which is enough to try each card.
      const kinds = (await ho('GET', '/api/modules')).data?.modules?.[0]?.links;
      check('Links: the host knows a task can be linked and created, a project linked',
        kinds?.task?.creates === true && kinds?.project?.creates === false, JSON.stringify(kinds));
      const P = hoProject.data?.id;
      const A = hoTask.data?.id;
      const taskRef = `projects:task:${A}`;
      const toProject = await ho('POST', '/api/links', { from: taskRef, to: `projects:project:${P}` });
      check('…a task linked with a project shows the project’s card, opening at the project',
        toProject.status === 201 && toProject.data.link.item.title === 'In the host'
        && toProject.data.link.item.state === 'open' && toProject.data.link.item.url === `/projects/?project=${P}`,
        JSON.stringify(toProject.data));
      const Q = (await ho('POST', '/projects/api/projects', { name: 'Second' })).data?.id;
      const found = await ho('GET', '/api/links/search?module=projects&type=task&q=Moun');
      const mounted = found.data?.items?.find((c) => c.title === 'Mounted');
      check('…its search finds tasks by title, with their project and end date, and offers the projects one can add to',
        mounted?.where === 'In the host' && mounted.due === day(2) && found.data.creates === true
        && ['In the host', 'Second'].every((name) => found.data.places?.some((p) => p.name === name)),
        JSON.stringify(found.data).slice(0, 400));
      const added = await ho('POST', '/api/links/new', {
        from: taskRef, module: 'projects', type: 'task', together: true,
        data: { title: 'Added from a link', place: String(Q) },
      });
      const addedId = Number(added.data?.link?.item?.ref?.split(':')[2]);
      const taskIn = async (projectId, id) => (await ho('GET', `/projects/api/projects/${projectId}/tasks`))
        .data?.tasks?.find((t) => t.id === id);
      const made = await taskIn(Q, addedId);
      check('…"Add to Projects" makes the task in the project chosen, ending when what it comes from ends',
        added.status === 201 && added.data.link.item.url === `/projects/?project=${Q}&task=${addedId}`
        && made?.title === 'Added from a link' && made.end_date === day(2), JSON.stringify([added.data, made]));
      await ho('PATCH', `/projects/api/tasks/${A}`, { status: 'done' });
      check('…done together: completing one in Projects completes the other', (await taskIn(Q, addedId))?.status === 'done');
      await ho('PATCH', `/projects/api/tasks/${addedId}`, { status: 'todo' });
      check('…and reopening it reopens the first', (await taskIn(P, A))?.status === 'todo');

      const phase = await ho('POST', `/projects/api/projects/${Q}/tasks`, { title: 'A phase' });
      const part = await ho('POST', `/projects/api/projects/${Q}/tasks`, { title: 'Its part', parent_id: phase.data?.id });
      const phaseRef = `projects:task:${phase.data?.id}`;
      await ho('POST', '/api/links', { from: taskRef, to: phaseRef, together: true });
      const partCard = (await ho('GET', '/api/links/search?module=projects&type=task&q=Its%20part')).data?.items?.[0];
      const linkOf = async (ref) => (await ho('GET', `/api/links?ref=${taskRef}`)).data?.links?.find((l) => l.item.ref === ref);
      const phaseOpen = await linkOf(phaseRef);
      const openBefore = (await taskIn(P, A))?.status;
      await ho('PATCH', `/projects/api/tasks/${part.data?.id}`, { status: 'done' });
      const phaseDone = await linkOf(phaseRef);
      check('…a phase is done when its last part is, and what it is linked with together follows',
        partCard?.where === 'Second › A phase' && phaseOpen?.item.state === 'open' && openBefore === 'todo'
        && phaseDone?.item.state === 'done' && (await taskIn(P, A))?.status === 'done',
        JSON.stringify([partCard, phaseOpen, openBefore, phaseDone]));
      await ho('PATCH', `/projects/api/tasks/${A}`, { status: 'todo' });
      const phaseKept = await linkOf(phaseRef);
      check('…while reopening the other side leaves the phase as it is: its parts say when it is done',
        phaseKept?.item.state === 'done' && (await taskIn(Q, part.data?.id))?.status === 'done'
        && (await taskIn(Q, addedId))?.status === 'todo', JSON.stringify(phaseKept));

      // The pages open on either side hear it live: the channel's `links`, with the side's ref.
      const channel = await liveChannel(HO, hoCookie, { path: '/projects/api/events' });
      await ho('PATCH', `/projects/api/tasks/${phase.data?.id}`, { title: 'The phase' });
      const linkEvents = () => channel.frames.filter((chunk) => /^event: links$/m.test(chunk));
      const heardBoth = () => linkEvents().some((c) => c.includes(`"ref":"${phaseRef}"`)) && linkEvents().some((c) => c.includes(`"ref":"${taskRef}"`));
      await until(heardBoth);
      channel.close();
      check('…renaming a linked task tells the pages open on both sides of its links, live',
        heardBoth()
        && (await linkOf(phaseRef))?.item.title === 'The phase', channel.frames.join('\n\n').slice(-400));

      await ho('DELETE', `/projects/api/tasks/${addedId}`);
      const gone = await linkOf(`projects:task:${addedId}`);
      check('…a task deleted shows as gone, with its title for whoever linked it',
        gone?.item.state === 'gone' && gone.item.title === 'Added from a link', JSON.stringify(gone));
      await ho('POST', '/api/links', { from: taskRef, to: `projects:project:${Q}` });
      await ho('DELETE', `/projects/api/projects/${Q}`);
      const afterProject = (await ho('GET', `/api/links?ref=${taskRef}`)).data?.links || [];
      check('…and a project deleted shows as gone, with its tasks, each by its last title',
        [`projects:project:${Q}`, phaseRef].every((ref) => afterProject.find((l) => l.item.ref === ref)?.item.state === 'gone')
        && afterProject.find((l) => l.item.ref === phaseRef).item.title === 'The phase', JSON.stringify(afterProject));

      const guest = await ho('POST', '/api/admin/users', { username: 'guest', password: 'guest12345' });
      const adminCookie = hoCookie;
      hoCookie = '';
      await ho('POST', '/projects/api/auth/login', { username: 'guest', password: 'guest12345' });
      const guestCookie = hoCookie;
      const notYet = await ho('GET', `/api/links?ref=${taskRef}`);
      const unseen = await ho('GET', '/api/links/search?module=projects&type=task&q=Moun');
      hoCookie = adminCookie;
      await ho('POST', `/projects/api/projects/${P}/members`, { user_id: guest.data?.id, role: 'viewer' });
      hoCookie = guestCookie;
      // Offered a place, not yet theirs: nothing of it, links included, until they accept.
      const offeredOnly = await ho('GET', `/api/links?ref=${taskRef}`);
      const offeredSearch = await ho('GET', '/api/links/search?module=projects&type=task&q=Moun');
      await ho('POST', `/projects/api/projects/${P}/accept`);
      const asViewer = await ho('GET', `/api/links?ref=${taskRef}`);
      const viewerPlaces = (await ho('GET', '/api/links/search?module=projects&type=task&q=')).data?.places;
      hoCookie = adminCookie;
      check('…someone who joins its project sees the same links; before, not even that it is there, nor finds it',
        notYet.status === 404 && unseen.data?.items?.length === 0
        && offeredOnly.status === 404 && offeredSearch.data?.items?.length === 0
        && asViewer.status === 200 && asViewer.data.links.length === afterProject.length,
        JSON.stringify([notYet.status, unseen.data, asViewer.data]).slice(0, 400));
      check('…and a viewer is offered no project to add tasks to', Array.isArray(viewerPlaces) && viewerPlaces.length === 0,
        JSON.stringify(viewerPlaces));

      // In Cronum Work every account of the platform is in one table, so each person sees only
      // themselves and whoever shares a project with them (store.js, visiblePeople): not the
      // rest, on the web nor through the MCP. Someone new is added by their exact email, confirmed.
      {
        const stranger = await ho('POST', '/api/admin/users', { username: 'stranger', display_name: 'Stranger', password: 'stranger-123' });
        const newbie = await ho('POST', '/api/admin/users', { username: 'newbie', display_name: 'Newbie', password: 'newbie-1234' });
        {
          const d = new DatabaseSync(path.join(hoDir, 'host.db'));
          try { d.prepare("UPDATE users SET email = 'newbie@example.com', email_verified_at = datetime('now') WHERE id = ?").run(newbie.data?.id); } finally { d.close(); }
        }
        const names = (list) => (Array.isArray(list) ? list.map((u) => u.username).sort().join() : JSON.stringify(list));
        hoCookie = guestCookie;
        const guestBoot = (await ho('GET', '/projects/api/bootstrap')).data;
        check('Someone sees only themselves and who shares a project with them, not the rest of the platform\'s accounts',
          names(guestBoot?.users) === 'admin,guest', names(guestBoot?.users));
        check('…and of the others, not their email, preferences or how they sign in',
          guestBoot?.users?.filter((u) => u.username !== 'guest').every((u) => !('email' in u) && !('prefs' in u) && !('has_password' in u))
          && guestBoot.user?.username === 'guest' && 'prefs' in guestBoot.user, JSON.stringify(guestBoot?.users));
        const token = (await ho('POST', '/projects/api/me/tokens', { name: 'Guest' })).data?.token;
        const hoMcp = mcp(HO, token, STREAMABLE);
        const people = await hoMcp('projects_list_people');
        check('…nor through the MCP (list_people)',
          !people.isError && /\(admin\)/.test(people.text) && /\(guest\)/.test(people.text) && !/stranger|newbie/i.test(people.text), people.text);

        const own = (await ho('POST', '/projects/api/projects', { name: 'Guest plan' })).data;
        const byId = await ho('POST', `/projects/api/projects/${own?.id}/members`, { user_id: stranger.data?.id, role: 'member' });
        check('An id one doesn\'t know adds nobody: it answers as one that doesn\'t exist',
          byId.status === 404 && byId.data?.error === 'user_not_found', JSON.stringify(byId.data));
        const wrongEmail = await ho('POST', `/projects/api/projects/${own?.id}/members`, { email: 'nobody@example.com', role: 'member' });
        const byEmail = await ho('POST', `/projects/api/projects/${own?.id}/members`, { email: 'NewBie@Example.com', role: 'member' });
        // Whether an address has an account, and whose: neither the answer nor the team tells it.
        check('An email with an account and one without get the same answer, with no name nor offer in it',
          wrongEmail.status === 202 && byEmail.status === 202
          && JSON.stringify(wrongEmail.data) === JSON.stringify(byEmail.data)
          && !/newbie/i.test(JSON.stringify(byEmail.data)) && byEmail.data?.invitations?.length === 0,
          JSON.stringify([wrongEmail.data, byEmail.data]).slice(0, 600));
        const offeredBoot = (await ho('GET', '/projects/api/bootstrap')).data;
        check('…nor is the person offered a place someone one shares a project with, before they accept',
          names(offeredBoot?.users) === 'admin,guest', names(offeredBoot?.users));
        // The person offered it sees the offer, and nothing of the project, until they accept.
        hoCookie = '';
        await ho('POST', '/projects/api/auth/login', { username: 'newbie', password: 'newbie-1234' });
        const newbieBoot = (await ho('GET', '/projects/api/bootstrap')).data;
        const newbieToken = (await ho('POST', '/projects/api/me/tokens', { name: 'Newbie' })).data?.token;
        const newbieMcp = mcp(HO, newbieToken, STREAMABLE);
        const newbieProjects = await newbieMcp('projects_list_projects');
        check('Someone offered a place by email sees the offer, not the project, on the web nor through the MCP',
          newbieBoot?.offers?.length === 1 && newbieBoot.offers[0].name === 'Guest plan' && newbieBoot.offers[0].role === 'member'
          && !newbieBoot.projects?.some((pr) => pr.id === own?.id) && names(newbieBoot.users) === 'newbie'
          && (await ho('GET', `/projects/api/projects/${own?.id}`)).status === 404 && !/Guest plan/.test(newbieProjects.text),
          `${JSON.stringify(newbieBoot?.offers)} | ${newbieProjects.text}`);
        const took = await ho('POST', `/projects/api/projects/${own?.id}/accept`);
        check('…until they accept it', took.status === 200 && took.data?.my_role === 'member'
          && /Guest plan/.test((await newbieMcp('projects_list_projects')).text), JSON.stringify(took.data?.my_role));
        hoCookie = guestCookie;
        check('…and then they are in the team, by name, for whoever invited them',
          (await ho('GET', `/projects/api/projects/${own?.id}`)).data?.members?.some((m) => m.username === 'newbie' && m.role === 'member'));
        const after = (await ho('GET', '/projects/api/bootstrap')).data;
        const peopleAfter = await hoMcp('projects_list_people');
        check('…and from then on they are someone one shares a project with, on the web and the MCP',
          names(after?.users) === 'admin,guest,newbie' && /\(newbie\) — in Guest plan/.test(peopleAfter.text)
          && !/stranger/i.test(peopleAfter.text), `${names(after?.users)} | ${peopleAfter.text}`);
        const strangerTask = await hoMcp('projects_add_task', { project: 'Guest plan', title: 'For a stranger', assignee: 'Stranger' });
        check('Assigning from the MCP looks only among the project\'s team, and names nobody else',
          strangerTask.isError && /Newbie/.test(strangerTask.text) && !/stranger \(|, Stranger|Stranger,/i.test(strangerTask.text),
          strangerTask.text);

        // An offer declined is news only to whoever could see it: told to the one who offered a
        // place to an email, it would say, once answered, that the address has an account.
        {
          const d = new DatabaseSync(path.join(hoDir, 'host.db'));
          try { d.prepare("UPDATE users SET email = 'stranger@example.com', email_verified_at = datetime('now') WHERE id = ?").run(stranger.data?.id); } finally { d.close(); }
        }
        const declinedPlan = (await ho('POST', '/projects/api/projects', { name: 'Declined plan' })).data;
        await ho('POST', `/projects/api/projects/${declinedPlan?.id}/members`, { email: 'stranger@example.com', role: 'viewer' });
        const guestChannel = await liveChannel(HO, guestCookie, { path: '/projects/api/events' });
        hoCookie = '';
        await ho('POST', '/projects/api/auth/login', { username: 'stranger', password: 'stranger-123' });
        const strangerOffers = (await ho('GET', '/projects/api/bootstrap')).data?.offers;
        const declinedIt = await ho('POST', `/projects/api/projects/${declinedPlan?.id}/decline`);
        hoCookie = guestCookie;
        await ho('PATCH', `/projects/api/projects/${declinedPlan?.id}`, { name: 'Declined plan, renamed' });
        const guestNotices = () => guestChannel.frames.map((chunk) => chunk.match(/^data: (.*)$/m)?.[1])
          .filter(Boolean).map((data) => JSON.parse(data)).filter((data) => data.project_id === declinedPlan?.id);
        // The rename's notice comes after whatever the decline would have told.
        await until(() => guestNotices().some((n) => n.type === 'project'));
        guestChannel.close();
        check('Someone declining an offer made to their email doesn\'t tell whoever made it',
          strangerOffers?.some((o) => o.id === declinedPlan?.id) && declinedIt.status === 200
          && guestNotices().some((n) => n.type === 'project') && !guestNotices().some((n) => n.by === stranger.data?.id),
          `${declinedIt.status} ${JSON.stringify(guestNotices())}`);
        await ho('DELETE', `/projects/api/projects/${declinedPlan?.id}`);
        await ho('DELETE', `/projects/api/projects/${own?.id}`);
        hoCookie = adminCookie;
        const adminUsers = (await ho('GET', '/api/admin/users')).data?.users;
        check('The administrator still sees every account, to look after them',
          ['admin', 'guest', 'newbie', 'stranger'].every((n) => names(adminUsers).split(',').includes(n)), names(adminUsers));
      }

      // The host's accounts are every module's, so one users.prefs per person, where Tasks, Next
      // and Notes keep theirs too. This bare host has Projects alone: the other modules' keys are
      // put in the row as they would leave them, and a preference saved from Projects keeps them.
      const hoPrefs = (prefs) => {
        const d = new DatabaseSync(path.join(hoDir, 'host.db'));
        try {
          if (prefs !== undefined) d.prepare("UPDATE users SET prefs = ? WHERE username = 'admin'").run(JSON.stringify(prefs));
          return JSON.parse(d.prepare("SELECT prefs FROM users WHERE username = 'admin'").get().prefs || '{}');
        } finally {
          d.close();
        }
      };
      hoPrefs({ ...hoPrefs(), default_list_id: 3, stepAges: true, sort: 'title' });
      const hoSaved = await ho('PATCH', '/projects/api/me', { prefs: { default_view: 'gantt' } });
      const hoRow = hoPrefs();
      check('A preference saved from Projects keeps the other modules\' in the person\'s row of the host',
        hoSaved.status === 200 && hoSaved.data.user?.prefs?.default_view === 'gantt' && hoRow.default_view === 'gantt'
        && hoRow.default_list_id === 3 && hoRow.stepAges === true && hoRow.sort === 'title', JSON.stringify(hoRow));

      const hoDb = new DatabaseSync(path.join(hoDir, 'host.db'));
      try {
        const scopes = hoDb.prepare('SELECT DISTINCT scope FROM schema_migrations').all().map((r) => r.scope).sort();
        const ours = hoDb.prepare("SELECT version, name FROM schema_migrations WHERE scope = 'proyectos' ORDER BY version").all()
          .map((r) => `${r.version} ${r.name}`);
        const known = (await import('../server/migrations.js')).MIGRATIONS.map((m) => `${m.version} ${m.name}`);
        const rows = hoDb.prepare("SELECT COUNT(*) AS n FROM projects_projects WHERE name = 'In the host'").get().n
          + hoDb.prepare("SELECT COUNT(*) AS n FROM projects_tasks WHERE title = 'Mounted'").get().n
          + hoDb.prepare("SELECT COUNT(*) AS n FROM projects_task_files WHERE name = 'host.jpg'").get().n;
        check('Its tables live in the host\'s database (host.db), its migrations under the scope proyectos',
          scopes.join() === 'host,proyectos,suite' && JSON.stringify(ours) === JSON.stringify(known) && rows === 3,
          `${scopes.join()} | ${ours.join(', ')} | ${rows}`);
        check('…and the accounts\' table has Projects\' own column, which the suite\'s shape lacks',
          hoDb.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'avatar_color'));
      } finally {
        hoDb.close();
      }
      check('No error in the host\'s log', !/\berror\b|unhandled|uncaught/i.test(app.log), app.log);
    }
  } catch (err) {
    fail(err);
  }
  t.diagnostic(`${harness.passed} checks passed, ${harness.failed} failed`);
  harness.assertPassed();
});
