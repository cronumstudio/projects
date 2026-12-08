/**
 * The suite's plans: PLANS=cronum-work.
 *
 * What the suite's catalog (suite-core plans.js) limits in Projects: active projects, assigning,
 * storage, what the assistant reads at the cap, the usage a host's /admin is told, and the sweep
 * of finished projects past the retention, and a project's public page (free; embedding it, Pro's). A server of its own, with a temporary DATA_DIR deleted
 * at the end (it was a section of scripts/smoke-test.js); the usage and the sweep run apart on the
 * stopped install, as the timers would.
 */
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createHarness, startApp, client, mcp, REQUEST_MS } from '../server/suite/tools/test-kit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('The suite’s plans (cronum-work)', async (t) => {
  const harness = createHarness();
  const { check, fail } = harness;
  // The caller's DATA_DIR, so stopping the server keeps it: the usage and the sweep read it after.
  const cwDir = mkdtempSync(path.join(os.tmpdir(), 'proyectos-cronum-work-'));
  t.after(() => rmSync(cwDir, { recursive: true, force: true, maxRetries: 5 }));
  const own = { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345', PLANS: 'cronum-work', DIGEST_HOUR: '24' };
  const app = await startApp(path.join(ROOT, 'server', 'index.js'), { dataDir: cwDir, env: own });
  t.after(app.stop);
  const CW = app.base;
  /** The server's environment, for the scripts that run on its data once it is stopped. */
  const cwEnv = {
    ...process.env, DATA_DIR: cwDir, PORT: String(app.port), BASE_URL: CW, SECURE_COOKIES: 'false', HOT_RELOAD: 'false', ...own,
  };

  /** Someone's browser: the kit's client, which sends JSON; a photo (a Buffer) goes as it is. */
  const as = () => {
    const json = client(CW, { cookieName: 'proyectos_sid' });
    return async (method, url, body, headers = {}) => {
      if (!Buffer.isBuffer(body)) return json(method, url, body, headers);
      const res = await fetch(CW + url, {
        method, body, redirect: 'manual', signal: AbortSignal.timeout(REQUEST_MS), headers: { Cookie: json.cookie, ...headers },
      });
      return { status: res.status, data: await res.json().catch(() => null) };
    };
  };

  try {
    if (check('Starts with PLANS=cronum-work', !app.down, `${app.down}\n${app.log}`)) {
      const root = as();
      await root('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
      const annMade = await root('POST', '/api/admin/users', { username: 'ann', display_name: 'Ann', password: 'ann-secret-1' });
      const bobMade = await root('POST', '/api/admin/users', { username: 'bob', display_name: 'Bob', password: 'bob-secret-1' });
      const annId = annMade.data?.id ?? annMade.data?.user?.id;
      const bobId = bobMade.data?.id ?? bobMade.data?.user?.id;
      const ann = as();
      await ann('POST', '/api/auth/login', { username: 'ann', password: 'ann-secret-1' });
      const f = (await ann('GET', '/api/me/entitlements')).data?.features || {};
      check('Free, from the suite’s catalog: 10 active projects, 90 days, 50 MB, no assigning',
        f['projects.max'] === 10 && f['retention.days'] === 90 && f['storage.mb'] === 50 && f.assign === false
        && f['mcp.calls_per_day'] === 100, JSON.stringify(f));

      const ids = [];
      for (let i = 1; i <= 10; i++) ids.push((await ann('POST', '/api/projects', { name: `P${i}` })).data?.id);
      const eleventh = await ann('POST', '/api/projects', { name: 'P11' });
      check('The eleventh active project is refused with plan_limit',
        ids.every(Boolean) && eleventh.status === 402 && eleventh.data?.error === 'plan_limit' && eleventh.data.limit === 10,
        JSON.stringify(eleventh.data));
      const archived = await ann('PATCH', `/api/projects/${ids[0]}`, { status: 'archived' });
      const room = await ann('POST', '/api/projects', { name: 'P11' });
      check('Archiving one makes room', archived.status === 200 && room.status === 201, JSON.stringify(room.data));
      const back = await ann('PATCH', `/api/projects/${ids[0]}`, { status: 'active' });
      check('Bringing a finished one back needs room too', back.status === 402 && back.data?.error === 'plan_limit');
      const doneRow = new DatabaseSync(path.join(cwDir, 'proyectos.db'));
      check('…and the day it was finished is kept', Boolean(doneRow.prepare('SELECT finished_at FROM projects_projects WHERE id = ?').get(ids[0]).finished_at));

      await ann('POST', `/api/projects/${ids[1]}/members`, { user_id: bobId, role: 'member' });
      const bobHere = as();
      await bobHere('POST', '/api/auth/login', { username: 'bob', password: 'bob-secret-1' });
      await bobHere('POST', `/api/projects/${ids[1]}/accept`);
      const toBob = await ann('POST', `/api/projects/${ids[1]}/tasks`, { title: 'For Bob', assignee_id: bobId });
      const toMe = await ann('POST', `/api/projects/${ids[1]}/tasks`, { title: 'Mine', assignee_id: annId });
      check('Free: a task can’t be given to someone else, but one can take it oneself',
        toBob.status === 402 && toBob.data?.error === 'plan_feature' && toBob.data.feature === 'assign' && toMe.status === 201,
        JSON.stringify(toBob.data));

      // A project's public page (public-page.js): its own link on Free, but putting it in another
      // website (`embed`) is Pro's, whatever the address asks.
      const tokenOf = (answer) => new URL(answer.data?.url || 'http://x/').searchParams.get('p');
      const visitor = as();
      const opened = await ann('POST', `/api/projects/${ids[1]}/public`, {});
      const shown = await visitor('GET', `/api/public/${tokenOf(opened)}`);
      const framed = await visitor('GET', `/api/public/${tokenOf(opened)}?embed=1`);
      check('Free: the public page opens with its own link, for someone without an account',
        opened.status === 200 && opened.data.embed === false && shown.status === 200 && shown.data?.project?.name === 'P2'
        && shown.data.tasks?.some((task) => task.title === 'Mine'), JSON.stringify([opened.data, shown.status]));
      check('…but not embedded in another site: a 403 embed_not_allowed, never kept nor indexed',
        framed.status === 403 && framed.data?.error === 'embed_not_allowed'
        && framed.headers.get('cache-control') === 'no-store' && framed.headers.get('x-robots-tag') === 'noindex',
        JSON.stringify([framed.status, framed.data]));
      // Someone else on Pro, so Ann's plan (and the sweep below, which counts from when Pro ended) stays as it is.
      const cidMade = await root('POST', '/api/admin/users', { username: 'cid', display_name: 'Cid', password: 'cid-secret-1' });
      const cidId = cidMade.data?.id ?? cidMade.data?.user?.id;
      const granted = await root('POST', '/api/admin/grants', { subject_id: cidId, plan: 'pro' });
      const cid = as();
      await cid('POST', '/api/auth/login', { username: 'cid', password: 'cid-secret-1' });
      const cidProject = (await cid('POST', '/api/projects', { name: 'Cid’s' })).data?.id;
      const asPro = await cid('POST', `/api/projects/${cidProject}/public`, {});
      const framedPro = await visitor('GET', `/api/public/${tokenOf(asPro)}?embed=1`);
      check('…on Pro it may be embedded: the same page, without any mark',
        granted.status === 201 && asPro.data?.embed === true && framedPro.status === 200
        && framedPro.data?.project?.name === 'Cid’s' && !('branded' in framedPro.data), JSON.stringify([granted.data, asPro.data, framedPro.status]));

      doneRow.prepare(`INSERT INTO projects_task_files (task_id, user_id, path, name, mime, size) VALUES (?, ?, 'x/none.jpg', 'big.jpg', 'image/jpeg', ?)`)
        .run(toMe.data.id, annId, 50 * 1024 * 1024);
      const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7)]);
      const full = await ann('POST', `/api/tasks/${toMe.data.id}/files?name=more.jpg`, JPEG, { 'Content-Type': 'image/jpeg' });
      check('Past the 50 MB of Free, no more files', full.status === 402 && full.data?.feature === 'storage.mb', JSON.stringify(full.data));
      doneRow.prepare("DELETE FROM projects_task_files WHERE path = 'x/none.jpg'").run();

      // What the Usage of a host's /admin is told (createModule().usage): Ann's tasks in all her
      // projects, every level, an archived one's too, and Bob's task there is hers; files go by
      // who uploaded them, as storage does.
      const sub = await ann('POST', `/api/projects/${ids[1]}/tasks`, { title: 'Part', parent_id: toMe.data.id });
      const byBob = await bobHere('POST', `/api/projects/${ids[1]}/tasks`, { title: 'By Bob' });
      doneRow.prepare("INSERT INTO projects_tasks (project_id, title) VALUES (?, 'Kept')").run(ids[0]);
      const annFile = await ann('POST', `/api/tasks/${toMe.data.id}/files?name=one.jpg`, JPEG, { 'Content-Type': 'image/jpeg' });
      const bobFile = await bobHere('POST', `/api/tasks/${toMe.data.id}/files?name=two.jpg`, JPEG, { 'Content-Type': 'image/jpeg' });
      const usageMade = sub.status === 201 && byBob.status === 201 && annFile.status === 201 && bobFile.status === 201;

      const token = (await ann('POST', '/api/me/tokens', { name: 'Claude' })).data?.token;
      const tool = async (name, args = {}) => (await mcp(CW, token)(name, args)).json?.result;
      const capped = await tool('create_project', { name: 'One more' });
      check('The assistant reads what to do at the cap', capped?.isError === true
        && /Free plan allows 10 open projects \(active or paused\)/.test(capped.content[0].text), JSON.stringify(capped));

      // The sweep, run apart on the stopped install: a week's notice, then the project goes.
      await app.stop();   // gone once it returns: Windows keeps the database open until then
      // On the stopped install, before what the sweep's checks below change.
      const usage = (() => {
        const out = spawnSync(process.execPath, ['--input-type=module', '-e', `
          const { createModule } = await import('./server/module.js');
          const { activeProjectsOf } = await import('./server/store.js');
          const { usage } = createModule();
          console.log('RESULT' + JSON.stringify({ ann: usage(${annId}), bob: usage(${bobId}), nobody: usage(987654),
            none: usage(undefined), barrier: activeProjectsOf(${annId}) }));`],
        { cwd: ROOT, env: { ...cwEnv, PORT: '0' }, encoding: 'utf8', timeout: 30000 });
        try { return JSON.parse(out.stdout.split('RESULT')[1]); } catch { return { log: out.stderr }; }
      })();
      const counted = (who) => Object.fromEntries((who?.counts || []).map((c) => [c.id, c.count]));
      const capOf = (who) => who?.counts?.find((c) => c.feature)?.feature;
      check('Usage for /admin: her active and paused projects are what the barrier counts, the 10 it refused the eleventh at',
        usageMade && counted(usage.ann).projects === usage.barrier && usage.barrier === 10 && capOf(usage.ann) === 'projects.max',
        JSON.stringify(usage));
      check('…every task of the projects she owns, an archived one’s and a teammate’s too, and the files she uploaded',
        counted(usage.ann).tasks === 4 && counted(usage.ann).files === 1
        && Math.abs(Date.parse(usage.ann?.active_at) - Date.now()) < 5 * 60000 && usage.ann.active_at.endsWith('Z'),
        JSON.stringify(usage.ann));
      check('…a teammate has his file, no projects or tasks of his own, and when he last did something',
        JSON.stringify(counted(usage.bob)) === JSON.stringify({ projects: 0, tasks: 0, files: 1 }) && Boolean(usage.bob?.active_at),
        JSON.stringify(usage.bob));
      check('…and an id nobody has gets zeros and no date, without failing',
        [usage.nobody, usage.none].every((u) => u && u.active_at === null && u.counts.every((c) => c.count === 0)),
        JSON.stringify([usage.nobody, usage.none, usage.log]));

      const longAgo = new Date(Date.now() - 100 * 86400000).toISOString();
      doneRow.prepare('UPDATE projects_projects SET finished_at = ? WHERE id = ?').run(longAgo, ids[0]);
      doneRow.prepare("UPDATE projects_projects SET status = 'done', finished_at = ? WHERE id = ?").run(new Date().toISOString(), ids[2]);
      const sweepNow = () => {
        const out = spawnSync(process.execPath, ['--input-type=module', '-e',
          "const { sweep } = await import('./server/store.js'); console.log('RESULT' + JSON.stringify(sweep()));"],
        { cwd: ROOT, env: { ...cwEnv, PORT: '0' }, encoding: 'utf8', timeout: 30000 });
        return { ...JSON.parse(out.stdout.split('RESULT')[1] || '{}'), log: out.stderr };
      };
      const first = sweepNow();
      const warned = doneRow.prepare('SELECT warned_at FROM projects_projects WHERE id = ?').get(ids[0]);
      check('Past 90 days, a finished project is not deleted at once: its owner is warned',
        first.warned === 1 && first.projects === 0 && Boolean(warned?.warned_at), JSON.stringify(first));
      doneRow.prepare('UPDATE projects_projects SET warned_at = ? WHERE id = ?').run(new Date(Date.now() - 8 * 86400000).toISOString(), ids[0]);
      const second = sweepNow();
      check('A week after the notice it goes, and one finished today stays',
        second.projects === 1 && !doneRow.prepare('SELECT 1 FROM projects_projects WHERE id = ?').get(ids[0])
        && Boolean(doneRow.prepare('SELECT 1 FROM projects_projects WHERE id = ?').get(ids[2])), JSON.stringify(second));
      // Closed, or Windows keeps the file and the temporary folder can't be deleted.
      doneRow.close();
    }
  } catch (err) {
    fail(err);
  }
  t.diagnostic(`${harness.passed} checks passed, ${harness.failed} failed`);
  harness.assertPassed();
});
