/**
 * Rescheduling and conflicts against dates worked out by hand: what a
 * reschedule writes keeps the pair of the three time parameters each task had, so a task
 * planned by its duration keeps following its predecessor; and what is done
 * neither moves nor holds anything back. The values don't come from running
 * the code: each one is worked out on paper, as in the smoke test's section 7b. Against a
 * temporary database of this process, deleted at the end.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-reschedule-'));
process.env.DATA_DIR = DATA_DIR;
process.env.HOT_RELOAD = 'false';

const { suite } = await import('../server/platform.js');
const { get, createUser } = await import('../server/db.js');
const store = await import('../server/store.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const me = createUser({ username: 'planner', display_name: 'Planner' });

/** A new project of `me` and how to fill it. */
function project(name) {
  const p = store.createProject(me.id, { name, color: '#0e7c86', icon: 'P' });
  return {
    id: p.id,
    add: (data) => store.createTask(p.id, me.id, data),
    link: (pre, suc) => store.createDependency(p.id, { predecessor_id: pre.id, successor_id: suc.id }),
    task: (id) => store.getProjectTasks(p.id).find((t) => t.id === id),
    tasks: () => store.getProjectTasks(p.id),
    row: () => store.serializeProject(get('SELECT * FROM projects_projects WHERE id = ?', p.id), me.id),
  };
}

/** The three time parameters as they are stored. */
const stored = (id) => ({ ...get('SELECT start_date, end_date, duration_days FROM projects_tasks WHERE id = ?', id) });
const span = (t) => `${t.start_date}..${t.end_date}`;
const moves = (changes) => changes.map((c) => `${c.title} +${c.days} ${c.to.start_date}..${c.to.end_date}`);

test('rescheduling writes each task by the pair it keeps: one with only a duration keeps following', () => {
  const p = project('Anchors');
  const x = p.add({ title: 'X', start_date: '2026-11-16', end_date: '2026-11-20' });
  const a = p.add({ title: 'A', start_date: '2026-11-18', end_date: '2026-11-20' });
  const f = p.add({ title: 'F', duration_days: 3, anchor: 'duration' });
  const s = p.add({ title: 'S', start_date: '2026-11-19', duration_days: 2, anchor: 'start_duration' });
  const e = p.add({ title: 'E', end_date: '2026-11-22', duration_days: 2, anchor: 'end_duration' });
  p.link(x, a);
  p.link(a, f);
  p.link(a, s);
  p.link(a, e);
  assert.equal(span(p.task(f.id)), '2026-11-21..2026-11-23', 'F is placed right after A');

  // By hand: A has to start when X ends, on the 21st (+3), and so ends on the 23rd; F, S and E
  // all start the day after, on the 24th: F +3 (3 days), S +5 and E +3 (2 days each).
  const preview = store.reschedule(p.id, me.id);
  assert.deepEqual(moves(preview), [
    'A +3 2026-11-21..2026-11-23', 'F +3 2026-11-24..2026-11-26',
    'S +5 2026-11-24..2026-11-25', 'E +3 2026-11-24..2026-11-25',
  ]);
  assert.deepEqual(store.reschedule(p.id, me.id, { apply: true }), preview, 'what is applied is what the preview said');

  assert.deepEqual(stored(a.id), { start_date: '2026-11-21', end_date: '2026-11-23', duration_days: null });
  assert.deepEqual(stored(f.id), { start_date: null, end_date: null, duration_days: 3 }, 'F keeps only its duration');
  assert.deepEqual(stored(s.id), { start_date: '2026-11-24', end_date: null, duration_days: 2 }, 'S, its start and duration');
  assert.deepEqual(stored(e.id), { start_date: null, end_date: '2026-11-25', duration_days: 2 }, 'E, its end and duration');
  const placed = p.task(f.id);
  assert.deepEqual([placed.anchor, placed.auto_scheduled, span(placed)], ['duration', true, '2026-11-24..2026-11-26']);
  assert.deepEqual([p.task(s.id).anchor, p.task(e.id).anchor], ['start_duration', 'end_duration']);
  assert.deepEqual(store.reschedule(p.id, me.id), [], 'nothing is left to move');

  // A slips two more days (23rd to 25th): F follows it on its own, on the 26th; S and E, which
  // have a date of their own, now start two days before A allows.
  store.updateTask(a.id, me.id, { start_date: '2026-11-23', end_date: '2026-11-25' });
  assert.equal(span(p.task(f.id)), '2026-11-26..2026-11-28');
  assert.deepEqual(p.tasks().filter((t) => t.conflicts.length).map((t) => `${t.title} ${t.conflicts[0].days}`),
    ['S 2', 'E 2']);
});

test('a done predecessor holds nothing back: no conflict, and nothing to move', () => {
  const p = project('Done before');
  const pre = p.add({ title: 'Pre', start_date: '2026-11-10', end_date: '2026-11-20', status: 'done' });
  const next = p.add({ title: 'Next', start_date: '2026-11-11', end_date: '2026-11-15' });
  p.link(pre, next);

  const n = p.task(next.id);
  assert.equal(n.blocked, false, 'it can start: what it waited for is done');
  assert.deepEqual(n.conflicts, [], 'so its dates break nothing, whatever the dates of what is done say');
  assert.equal(p.row().conflict_count, 0);
  assert.deepEqual(store.reschedule(p.id, me.id), [], 'and nothing has to move for it');
});

test('a done task is never moved, and what follows it is not pushed by it', () => {
  const p = project('Done in the middle');
  const c = p.add({ title: 'C', start_date: '2026-11-10', end_date: '2026-11-20' });
  const build = p.add({ title: 'Build' });
  const d = p.add({ title: 'D', parent_id: build.id, start_date: '2026-11-11', end_date: '2026-11-12', status: 'done' });
  const e = p.add({ title: 'E', start_date: '2026-11-13', end_date: '2026-11-14' });
  const f = p.add({ title: 'F', start_date: '2026-11-15', end_date: '2026-11-16' });
  p.link(c, d);
  p.link(d, e);
  p.link(c, f);

  // By hand: only C → F binds, and F starts 6 days before C ends (the 21st). D was done before
  // C ends, which is what happened, not a date to fix; and E follows a done task.
  assert.deepEqual(p.tasks().filter((t) => t.conflicts.length).map((t) => `${t.title} ${t.conflicts[0].days}`), ['F 6']);
  assert.deepEqual(p.task(build.id).conflicts, [], 'nor in the phase D is in');
  assert.equal(p.row().conflict_count, 1);
  assert.equal(p.task(e.id).blocked, false);

  const preview = store.reschedule(p.id, me.id);
  assert.deepEqual(moves(preview), ['F +6 2026-11-21..2026-11-22']);
  store.reschedule(p.id, me.id, { apply: true });
  assert.deepEqual(stored(d.id), { start_date: '2026-11-11', end_date: '2026-11-12', duration_days: null },
    'D stays where it was done');
  assert.deepEqual(stored(e.id), { start_date: '2026-11-13', end_date: '2026-11-14', duration_days: null });
  const row = p.row();
  assert.equal(row.conflict_count, 0);
  assert.equal(row.actual_end, '2026-11-22', 'the project ends with F, not with something done taken to the future');

  // The slack comes out of the same links: C can't slip without pushing F, which ends the project
  // (0), and nothing done needs room after it. Through D and E it would say C is 2 days late.
  assert.deepEqual([p.task(c.id).slack, p.task(c.id).critical], [0, true]);
  assert.deepEqual([p.task(e.id).slack, p.task(d.id).slack], [8, 10]);
});
