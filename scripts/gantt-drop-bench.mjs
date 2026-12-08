// Gantt drop / drag benchmark for Projects.
//
//   node scripts/gantt-drop-bench.mjs <projects checkout> <label> <port> [touch]
//
// Needs Edge or Chrome (EDGE=path to the browser); data and profile go to BENCH_DIR (default: the
// system's temp folder). `touch` instead checks the finger gestures: hold and move, hold and
// stretch, link from the outer dot, and a swipe that must move nothing.
//
// Starts that worktree's dev server on a fresh data dir, seeds a 300-task project
// (30 phases x 9 parts, 50 FS dependencies), opens it in headless Edge (CDP) and measures:
//   - per drop (real mouse input through CDP): full Gantt rebuilds (.gantt__body inserted) and
//     GET /api/projects/:id/tasks, counted until 2.5 s after the drop (the live echo included);
//   - per pointermove: 300 moves dispatched in one burst on a picked-up bar, then 3 frames, then a
//     pointercancel: script ms per move (sync dispatch), and LayoutCount / RecalcStyleCount /
//     Layout+RecalcStyle ms per move from Performance.getMetrics;
//   - whether the bar's own arrows follow it during the drag.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const [worktree, label, portArg] = process.argv.slice(2);
const PORT = Number(portArg || 3471);
const HERE = process.env.BENCH_DIR || path.join(os.tmpdir(), 'projects-gantt-bench');
const DATA = path.join(HERE, `data-${label}`);
const PROFILE = path.join(HERE, `edge-${label}-${Date.now()}`);
const BASE = `http://localhost:${PORT}`;
const PASSWORD = `bench-${randomBytes(9).toString('hex')}`;
const EDGE = process.env.EDGE || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const CDP_PORT = PORT + 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

rmSync(DATA, { recursive: true, force: true });
mkdirSync(DATA, { recursive: true });

const server = spawn(process.execPath, ['scripts/dev.js'], {
  cwd: worktree,
  env: { ...process.env, DATA_DIR: DATA, PORT: String(PORT), ADMIN_USER: 'admin', ADMIN_PASSWORD: PASSWORD, BASE_URL: BASE },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });

let edge = null;
import { spawnSync } from 'node:child_process';
const cleanup = () => {
  try { server.kill(); } catch {}
  // Edge leaves its children behind: the whole tree goes.
  if (edge?.pid) spawnSync('taskkill', ['/T', '/F', '/PID', String(edge.pid)], { stdio: 'ignore' });
  // And whatever of it is left, by its own profile (never another Edge).
  const kill = `Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'msedge.exe' -and $_.CommandLine -like '*${path.basename(PROFILE)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
  if (process.platform === 'win32') for (let i = 0; i < 3; i++) spawnSync('powershell', ['-NoProfile', '-Command', kill], { stdio: 'ignore' });
  edge = null;
};
process.on('exit', cleanup);

async function waitHealth() {
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(`${BASE}/health`); if (r.ok) return; } catch {}
    await sleep(200);
  }
  throw new Error(`server did not start\n${serverLog}`);
}

let cookie = '';
async function api(method, p, body) {
  const r = await fetch(`${BASE}${p}`, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = r.headers.getSetCookie?.() || [];
  if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
  const text = await r.text();
  let data = null; try { data = JSON.parse(text); } catch { data = text; }
  if (!r.ok) throw new Error(`${method} ${p} → ${r.status} ${text.slice(0, 200)}`);
  return data;
}

const iso = (d) => d.toISOString().slice(0, 10);
const plus = (days) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + days); return iso(d); };

async function seed() {
  await api('POST', '/api/auth/login', { username: 'admin', password: PASSWORD });
  const project = await api('POST', '/api/projects', { name: 'Bench 300' });
  const parts = [];
  let day = -6;
  for (let p = 0; p < 30; p++) {
    const phase = await api('POST', `/api/projects/${project.id}/tasks`, { title: `Phase ${p + 1}` });
    for (let i = 0; i < 9; i++) {
      const t = await api('POST', `/api/projects/${project.id}/tasks`, {
        title: `Task ${p + 1}.${i + 1}`, parent_id: phase.id, start_date: plus(day), end_date: plus(day + 4),
      });
      parts.push(t);
      day += 5;
    }
  }
  // 50 FS links between consecutive parts.
  for (let i = 0; i < 50; i++) {
    await api('POST', `/api/projects/${project.id}/dependencies`, {
      predecessor_id: parts[i].id, successor_id: parts[i + 1].id, type: 'FS',
    });
  }
  const all = await api('GET', `/api/projects/${project.id}/tasks`);
  return { project, count: all.tasks.length, deps: all.dependencies.length, parts };
}

/* ---------------------------------- CDP ---------------------------------- */

async function openEdge() {
  edge = spawn(EDGE, [
    '--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${PROFILE}`,
    '--window-size=1400,900', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    'about:blank',
  ], { stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(200);
  }
  throw new Error('edge did not start');
}

function cdp(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const waiting = new Map();
  const listeners = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && waiting.has(msg.id)) {
      const { resolve, reject } = waiting.get(msg.id);
      waiting.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error))); else resolve(msg.result);
    } else if (msg.method) for (const l of listeners) l(msg);
  };
  const ready = new Promise((r) => { ws.onopen = r; });
  return {
    ready,
    send: (method, params = {}) => new Promise((resolve, reject) => {
      const n = ++id;
      waiting.set(n, { resolve, reject });
      ws.send(JSON.stringify({ id: n, method, params }));
    }),
    on: (fn) => listeners.push(fn),
    close: () => ws.close(),
  };
}

async function main() {
  await waitHealth();
  const seeded = await seed();
  console.error(`[${label}] seeded ${seeded.count} tasks, ${seeded.deps} deps`);
  const c = cdp(await openEdge());
  await c.ready;
  const errors = [];
  globalThis.__errors = errors;
  c.on((m) => {
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails?.exception?.description?.split('\n')[0]);
  });
  await c.send('Runtime.enable');
  await c.send('Page.enable');
  await c.send('Network.enable');
  await c.send('Performance.enable');
  for (const part of cookie.split('; ')) {
    const at = part.indexOf('=');
    await c.send('Network.setCookie', { name: part.slice(0, at), value: part.slice(at + 1), url: BASE });
  }
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__bench = { gets: 0, inserted: 0, where: [] };
    try { localStorage.setItem('projects.project-view', 'gantt'); } catch {}
    window.__stacks = [];
    const ap = Element.prototype.append;
    Element.prototype.append = function (...nodes) {
      if (nodes.some((n) => n && n.classList && n.classList.contains('gantt__body'))) {
        window.__stacks.push(new Error().stack.split(String.fromCharCode(10)).slice(2, 12).map((l) => l.trim().split('/js/').pop()).join(' | '));
      }
      return ap.apply(this, nodes);
    };
    const f = window.fetch;
    window.fetch = function (url, opts) {
      const m = (opts && opts.method) || 'GET';
      if (m === 'GET' && /\\/api\\/projects\\/\\d+\\/tasks$/.test(String(url))) window.__bench.gets++;
      return f.apply(this, arguments);
    };
    new MutationObserver((list) => {
      for (const r of list) for (const n of r.addedNodes) {
        if (n.nodeType !== 1) continue;
        const k = n.classList?.contains('gantt__body') ? 1 : (n.querySelectorAll?.('.gantt__body').length || 0);
        if (k) { window.__bench.inserted += k; window.__bench.where.push(n.className + ' <- ' + (r.target.className || r.target.nodeName)); }
      }
    }).observe(document, { childList: true, subtree: true });
  ` });
  await c.send('Page.navigate', { url: `${BASE}/?project=${seeded.project.id}` });
  const evalJs = async (expr) => {
    const r = await c.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.slice(0, 1500));
    return r.result.value;
  };
  for (let i = 0; i < 100; i++) {
    const n = await evalJs(`document.querySelectorAll('.gantt__bar').length`).catch(() => 0);
    if (n >= 290) break;
    await sleep(200);
  }
  await sleep(1500);   // the first loadView after the copy, the live channel's hello
  const nodes = await evalJs(`document.querySelectorAll('.gantt *').length`);
  if (process.argv[5] === 'touch') { await touchChecks(c, evalJs, seeded); c.close(); return; }

  /** Picks a draggable task bar with arrows, scrolled into view; → its centre and day width. */
  const pick = async (index) => evalJs(`(() => {
    const bars = [...document.querySelectorAll('.gantt__bar--bar:not(.is-static)')];
    const withArrows = bars.filter((b) => b.querySelector('.gantt__handle'));
    const bar = withArrows[${index}];
    if (!bar) throw new Error('no bar: ' + JSON.stringify({ bars: bars.length, all: document.querySelectorAll('.gantt__bar').length, ls: localStorage.getItem('projects.project-view'), stacks: (window.__stacks||[]).length, text: document.body.innerText.slice(0, 100) }));
    bar.scrollIntoView({ block: 'center', inline: 'center' });
    const r = bar.getBoundingClientRect();
    const week = document.querySelector('.gantt').dataset.zoom;
    return { id: bar.dataset.task, x: r.left + r.width / 2, y: r.top + r.height / 2, zoom: week, width: r.width };
  })()`);
  const DAY = { day: 32, week: 14, month: 4 };

  /* --- drops, with real mouse input --- */
  const drops = [];
  for (let k = 0; k < 3; k++) {
    const bar = await pick(3 + k * 2);
    await sleep(300);
    await evalJs(`window.__bench.gets = 0; window.__bench.inserted = 0; window.__bench.where = []; window.__stacks = []; 0`);
    const dx = (DAY[bar.zoom] || 14) * 3;
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: bar.x, y: bar.y });
    await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: bar.x, y: bar.y, button: 'left', buttons: 1, clickCount: 1 });
    for (let s = 1; s <= 12; s++) {
      await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: bar.x + (dx * s) / 12, y: bar.y, button: 'left', buttons: 1 });
      await sleep(16);
    }
    await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: bar.x + dx, y: bar.y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(2500);
    drops.push(await evalJs(`({ ...window.__bench, rebuilds: window.__stacks.length, stacks: window.__stacks })`));
  }

  /* --- pointermove cost: a picked-up bar, 60 frames of 4 moves each (a 240 Hz mouse) --- */
  const FRAMES = 60;
  const PER_FRAME = 4;
  const N = FRAMES * PER_FRAME;
  const metric = async () => Object.fromEntries((await c.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const moveRuns = [];
  for (let k = 0; k < 3; k++) {
    const bar = await pick(4 + k * 2);
    await sleep(300);
    await evalJs(`(async () => {
      const node = document.querySelector('.gantt__bar[data-task="${bar.id}"]');
      window.__arrows = [...document.querySelectorAll('.gantt__arrows path.gantt__arrow')];
      window.__dBefore = window.__arrows.map((p) => p.getAttribute('d'));
      window.__opts = (x) => ({ bubbles: true, cancelable: true, pointerId: 7, pointerType: 'mouse', isPrimary: true,
        button: 0, buttons: 1, clientX: x, clientY: ${bar.y} });
      node.dispatchEvent(new PointerEvent('pointerdown', window.__opts(${bar.x})));
      for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
    })()`);
    const before = await metric();
    const out = await evalJs(`(async () => {
      const node = document.querySelector('.gantt__bar[data-task="${bar.id}"]');
      const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
      let handlers = 0;
      let x = ${bar.x};
      const t0 = performance.now();
      for (let f = 0; f < ${FRAMES}; f++) {
        const h0 = performance.now();
        for (let i = 0; i < ${PER_FRAME}; i++) {
          x += 0.75;
          node.dispatchEvent(new PointerEvent('pointermove', { ...window.__opts(x), button: -1 }));
        }
        handlers += performance.now() - h0;
        await frame();
      }
      await frame();
      const total = performance.now() - t0;
      const moved = window.__arrows.filter((p, i) => p.getAttribute('d') !== window.__dBefore[i]).length;
      const translated = node.style.translate || node.style.left;
      return { handlers, total, moved, translated };
    })()`);
    const after = await metric();
    await evalJs(`(async () => {
      const node = document.querySelector('.gantt__bar[data-task="${bar.id}"]');
      node.dispatchEvent(new PointerEvent('pointercancel', window.__opts(0)));
      for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
    })()`);
    moveRuns.push({
      ...out,
      layouts: after.LayoutCount - before.LayoutCount,
      styles: after.RecalcStyleCount - before.RecalcStyleCount,
      layoutMs: (after.LayoutDuration - before.LayoutDuration) * 1000,
      styleMs: (after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000,
      scriptMs: (after.ScriptDuration - before.ScriptDuration) * 1000,
    });
  }

  const avg = (xs, f) => xs.reduce((s, x) => s + f(x), 0) / xs.length;
  const result = {
    label,
    tasks: seeded.count, deps: seeded.deps, ganttNodes: nodes,
    drops,
    perDrop: { rebuilds: avg(drops, (d) => d.rebuilds), gets: avg(drops, (d) => d.gets) },
    moves: moveRuns,
    perMove: {
      handlerMs: avg(moveRuns, (m) => m.handlers) / N,
      layouts: avg(moveRuns, (m) => m.layouts) / N,
      styles: avg(moveRuns, (m) => m.styles) / N,
      layoutAndStyleMs: avg(moveRuns, (m) => m.layoutMs + m.styleMs) / N,
      scriptMs: avg(moveRuns, (m) => m.scriptMs) / N,
    },
    arrowsFollow: moveRuns.map((m) => m.moved),
    errors: [...new Set(errors)].slice(0, 5),
    errorCount: errors.length,
  };
  console.log(JSON.stringify(result, null, 2));
  c.close();
}

main().catch((e) => { console.error(e); console.error('page errors', globalThis.__errors); process.exitCode = 1; }).finally(() => { cleanup(); setTimeout(() => process.exit(), 500); });

/* ------------------------------ touch checks ------------------------------ */

async function touchChecks(c, evalJs, seeded) {
  await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await c.send('Emulation.setEmulatedMedia', { features: [{ name: 'hover', value: 'none' }, { name: 'pointer', value: 'coarse' }, { name: 'any-hover', value: 'none' }, { name: 'any-pointer', value: 'coarse' }] });
  await sleep(500);
  const tasksNow = async () => new Map((await api('GET', `/api/projects/${seeded.project.id}/tasks`)).tasks.map((t) => [t.id, t]));
  const depsNow = async () => (await api('GET', `/api/projects/${seeded.project.id}/tasks`)).dependencies.length;
  const touch = (type, x, y) => c.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
  const box = async (id, sel = '') => evalJs(`(() => {
    const bar = document.querySelector('.gantt__bar[data-task="${id}"]');
    bar.scrollIntoView({ block: 'center', inline: 'center' });
    const el = ${sel ? `bar.querySelector('${sel}')` : 'bar'};
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, y: (r.top + r.bottom) / 2, x: (r.left + r.right) / 2 };
  })()`);
  const holdAndDrag = async (from, to, steps = 10, id = null) => {
    if (id) await evalJs(`(() => { window.__ev = []; const n = document.querySelector('.gantt__bar[data-task="${id}"]'); for (const t of ['pointerdown','pointermove','pointercancel','pointerup','lostpointercapture','gotpointercapture']) window.addEventListener(t, (e) => window.__ev.push(t + ':' + Math.round(e.clientX) + ':' + (e.target.className?.baseVal ?? e.target.className))); return 0; })()`);
    await touch('touchStart', from.x, from.y);
    await sleep(550);
    for (let s = 1; s <= steps; s++) {
      await touch('touchMove', from.x + ((to.x - from.x) * s) / steps, from.y + ((to.y - from.y) * s) / steps);
      await sleep(20);
    }
    if (id) out.mid = await evalJs(`(() => { const n = document.querySelector('.gantt__bar[data-task="${id}"]'); const u = document.elementFromPoint(${from.x}, ${from.y}); return { w: n.style.width, t: n.style.translate, l: n.style.left, cls: n.className, under: u && u.className, notice: document.querySelector('.drag-notice')?.textContent }; })()`);
    await touch('touchEnd');
    if (id) out.events = await evalJs(`window.__ev.join(' ')`);
    await sleep(2500);
  };
  const out = {};
  const parts = seeded.parts;
  let before = await tasksNow();

  // 0. stretch the end of a fresh bar by finger, as the first gesture
  {
    const e = parts[64];
    const r0 = await box(e.id);
    await holdAndDrag({ x: r0.right - 12, y: r0.y }, { x: r0.right - 12 + 14 * 2, y: r0.y }, 10, e.id);
    const now = await tasksNow();
    out.stretchFirst = { before: [before.get(e.id).start_date, before.get(e.id).end_date], after: [now.get(e.id).start_date, now.get(e.id).end_date] };
    before = now;
  }

  // 1. move a bar with a held finger, 3 days later
  const a = parts[60];
  let r = await box(a.id);
  await holdAndDrag({ x: r.x, y: r.y }, { x: r.x + 14 * 3, y: r.y });
  let after = await tasksNow();
  out.move = { before: [before.get(a.id).start_date, before.get(a.id).end_date], after: [after.get(a.id).start_date, after.get(a.id).end_date] };

  // 2. stretch its end by finger, held near the end inside the bar
  before = after;
  r = await box(a.id);
  await holdAndDrag({ x: r.right - 6, y: r.y }, { x: r.right - 6 + 14 * 2, y: r.y });
  after = await tasksNow();
  out.stretch = { before: [before.get(a.id).start_date, before.get(a.id).end_date], after: [after.get(a.id).start_date, after.get(a.id).end_date] };

  // 3. link from the outer dot of one bar to another bar
  const b = parts[70];
  const deps0 = await depsNow();
  const h = await box(b.id, '.gantt__handle--end');
  const target = await evalJs(`(() => { const r = document.querySelector('.gantt__bar[data-task="${parts[72].id}"]').getBoundingClientRect(); return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 }; })()`);
  await holdAndDrag({ x: h.x, y: h.y }, target, 12);
  out.link = { deps: [deps0, await depsNow()], handleOutside: h.left >= (await box(b.id)).right };

  // 4. a swipe across a bar without holding moves nothing
  before = await tasksNow();
  const d = parts[80];
  r = await box(d.id);
  await touch('touchStart', r.x, r.y);
  for (let s = 1; s <= 10; s++) { await touch('touchMove', r.x + s * 12, r.y + s * 3); await sleep(16); }
  await touch('touchEnd');
  await sleep(1500);
  after = await tasksNow();
  out.swipe = { unchanged: before.get(d.id).start_date === after.get(d.id).start_date };
  out.notices = await evalJs(`document.querySelectorAll('.drag-notice').length`);
  out.dragging = await evalJs(`document.documentElement.hasAttribute('data-kit-dragging')`);
  console.log(JSON.stringify(out, null, 2));
}
