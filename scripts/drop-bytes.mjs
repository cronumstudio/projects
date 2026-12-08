// What a drop on the Gantt costs on the wire: requests, bytes and server time.
//
//   node scripts/drop-bytes.mjs <projects checkout> <label> <port>
//
// Starts that checkout's dev server on a fresh data folder (BENCH_DIR, default the system's temp
// folder), seeds a large project (30 phases x 9 parts + 30 phases = 300 tasks, 100 FS links) and
// a small one (2 phases x 4 parts = 10 tasks, 3 links), and drops bars the way the chart does:
//   - a task's drop: PATCH /api/tasks/:id with new dates, then the GET /api/projects/:id/tasks
//     the client makes only when the answer doesn't bring the project (store.js, takeProject);
//   - a phase's drop: POST /api/tasks/:id/shift, then the same GET under the same rule.
// For each it prints the median over RUNS drops of: requests, raw bytes of each answer, the same
// gzipped (what a compressing proxy in front sends), and the server's time per request.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import os from 'node:os';

const [worktree, label, portArg] = process.argv.slice(2);
const PORT = Number(portArg || 3481);
const RUNS = Number(process.env.RUNS || 11);
const HERE = process.env.BENCH_DIR || path.join(os.tmpdir(), 'projects-drop-bytes');
const DATA = path.join(HERE, `data-${label}`);
const BASE = `http://localhost:${PORT}`;
const PASSWORD = `bench-${randomBytes(9).toString('hex')}`;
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
process.on('exit', () => { try { server.kill(); } catch { /* gone */ } });

let cookie = '';
/** → { data, bytes, gz, ms } */
async function api(method, p, body) {
  const t0 = performance.now();
  const r = await fetch(`${BASE}${p}`, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = r.headers.getSetCookie?.() || [];
  if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
  const buf = Buffer.from(await r.arrayBuffer());
  const ms = performance.now() - t0;
  if (!r.ok) throw new Error(`${method} ${p} → ${r.status} ${buf.toString().slice(0, 200)}`);
  return { data: JSON.parse(buf.toString() || 'null'), bytes: buf.length, gz: gzipSync(buf).length, ms };
}

const plus = (days) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };

async function seed(name, phases, parts, links) {
  const project = (await api('POST', '/api/projects', { name })).data;
  const all = [];
  const heads = [];
  let day = -6;
  for (let p = 0; p < phases; p++) {
    const phase = (await api('POST', `/api/projects/${project.id}/tasks`, { title: `Phase ${p + 1}` })).data;
    heads.push(phase);
    for (let i = 0; i < parts; i++) {
      all.push((await api('POST', `/api/projects/${project.id}/tasks`, {
        title: `Task ${p + 1}.${i + 1}`, parent_id: phase.id, start_date: plus(day), end_date: plus(day + 4),
      })).data);
      day += 5;
    }
  }
  // FS links between consecutive parts, then between parts two apart.
  for (let i = 0, made = 0; made < links; i++) {
    const step = i < all.length - 1 ? 1 : 2;
    const k = i < all.length - 1 ? i : i - (all.length - 1);
    await api('POST', `/api/projects/${project.id}/dependencies`, {
      predecessor_id: all[k].id, successor_id: all[k + step].id, type: 'FS',
    });
    made++;
  }
  const read = (await api('GET', `/api/projects/${project.id}/tasks`)).data;
  return { project, parts: all, phases: heads, tasks: read.tasks.length, deps: read.dependencies.length };
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

/** Drops `RUNS` times with `drop(i)` → the answer; reads the project when the client would. */
async function measure(projectId, drop) {
  const rows = [];
  for (let i = 0; i < RUNS; i++) {
    const answer = await drop(i);
    const brings = answer.data && answer.data.project && Array.isArray(answer.data.tasks) && Array.isArray(answer.data.dependencies);
    const get = brings ? null : await api('GET', `/api/projects/${projectId}/tasks`);
    rows.push({ answer, get });
  }
  const gets = rows.filter((r) => r.get).length / rows.length;
  const pick = (f) => median(rows.map(f));
  return {
    requests: 1 + gets,
    gets,
    answerBytes: pick((r) => r.answer.bytes),
    answerGz: pick((r) => r.answer.gz),
    getBytes: pick((r) => r.get?.bytes || 0),
    getGz: pick((r) => r.get?.gz || 0),
    totalBytes: pick((r) => r.answer.bytes + (r.get?.bytes || 0)),
    totalGz: pick((r) => r.answer.gz + (r.get?.gz || 0)),
    answerMs: pick((r) => r.answer.ms),
    totalMs: pick((r) => r.answer.ms + (r.get?.ms || 0)),
  };
}

async function main() {
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${BASE}/health`)).ok) break; } catch { /* not yet */ }
    await sleep(200);
    if (i === 99) throw new Error(`server did not start\n${serverLog}`);
  }
  await api('POST', '/api/auth/login', { username: 'admin', password: PASSWORD });
  const out = { label };
  for (const [key, shape] of [['small', [2, 4, 3]], ['large', [30, 9, 100]]]) {
    const s = await seed(`Bytes ${key}`, ...shape);
    // A part in the middle, moved a day and back, as dragging its bar does.
    const part = s.parts[Math.floor(s.parts.length / 2)];
    const patch = await measure(s.project.id, (i) => api('PATCH', `/api/tasks/${part.id}`, {
      start_date: plus(-6 + 5 * Math.floor(s.parts.length / 2) + (i % 2 ? 0 : 1)),
      end_date: plus(-2 + 5 * Math.floor(s.parts.length / 2) + (i % 2 ? 0 : 1)),
    }));
    const phase = s.phases[Math.floor(s.phases.length / 2)];
    const shift = await measure(s.project.id, (i) => api('POST', `/api/tasks/${phase.id}/shift`, { days: i % 2 ? -1 : 1 }));
    out[key] = { tasks: s.tasks, deps: s.deps, patch, shift };
  }
  console.log(JSON.stringify(out, null, 2));
}

main().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
