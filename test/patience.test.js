/**
 * How long a read waits (api.js), on a slow link. Cut as a whole at 8 s, a big project or the
 * overview never finished downloading
 * on a train: counted as no signal, while the probe's tiny question was answered at once, so the
 * same read went again and was cut again, every ~11 s. Now only the wait for the answer to start is
 * cut; once it has started, the rest takes what it takes (two minutes at most). And the very read
 * that gave up waiting waits twice as long its next time, so a slow server's answer comes in the
 * end, while every other read keeps its 8 s. The network is answered here, on the clock of
 * node:test's timers; no browser runs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

/** How each path answers: its headers after `headers` ms, its body `body` ms after them. */
let plan = {};
globalThis.fetch = (url, { signal } = {}) => new Promise((resolve, reject) => {
  const path = String(url);
  const { headers = 0, body = 0, data = { path } } = plan[path] || {};
  const abort = () => reject(signal.reason ?? new DOMException('aborted', 'AbortError'));
  if (signal?.aborted) { abort(); return; }
  signal?.addEventListener('abort', abort, { once: true });
  setTimeout(() => {
    signal?.removeEventListener('abort', abort);
    resolve({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: () => new Promise((done, fail) => {
        const cut = () => fail(signal.reason ?? new DOMException('aborted', 'AbortError'));
        if (signal?.aborted) { cut(); return; }
        signal?.addEventListener('abort', cut, { once: true });
        setTimeout(() => { signal?.removeEventListener('abort', cut); done(data); }, body);
      }),
    });
  }, headers);
});

const { API, Offline, PATIENCE_MS } = await import('../public/js/api.js');

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve)); };

/** Runs `read`, moving the clock `steps` ms at a time (and letting what it unblocks run), → its outcome. */
async function after(t, read, steps) {
  let outcome = null;
  read.then((data) => { outcome = { data }; }, (error) => { outcome = { error }; });
  for (const ms of steps) {
    await settle();
    t.mock.timers.tick(ms);
  }
  // What the last step let start (a body due at once) runs too.
  await settle();
  t.mock.timers.tick(0);
  await settle();
  return outcome;
}

test('An answer that started arriving is not cut: a big project on a slow link comes whole', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  plan = { '/api/projects/1/tasks': { headers: 2000, body: 30000, data: { project: { id: 1 } } } };
  const outcome = await after(t, API.projectTasks(1), [2000, 10000, 10000, 10000]);
  assert.deepEqual(outcome?.data, { project: { id: 1 } }, 'thirty seconds of body, after its start');
  t.mock.timers.reset();
});

test('One that hasn\'t started after 8 s is no signal, as before', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  assert.equal(PATIENCE_MS, 8000);
  plan = { '/api/overview': { headers: 20000 } };
  const outcome = await after(t, API.overview(), [PATIENCE_MS]);
  assert.ok(outcome?.error instanceof Offline, String(outcome?.error));
  t.mock.timers.reset();
});

test('The read that gave up waits twice as long its next time; the others keep their 8 s', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  plan = {
    '/api/projects/2/tasks': { headers: 12000, data: { slow: true } },
    '/api/bootstrap': { headers: 9000 },
  };
  const first = await after(t, API.projectTasks(2), [PATIENCE_MS]);
  assert.ok(first?.error instanceof Offline, 'cut at 8 s');
  const other = await after(t, API.bootstrap(), [PATIENCE_MS]);
  assert.ok(other?.error instanceof Offline, 'another read is not given more');
  const second = await after(t, API.projectTasks(2), [PATIENCE_MS, 4000]);
  assert.deepEqual(second?.data, { slow: true }, 'its 12 s fit in 16');
  // Answered, it is back to the usual wait.
  const third = await after(t, API.projectTasks(2), [PATIENCE_MS]);
  assert.ok(third?.error instanceof Offline);
  t.mock.timers.reset();
});

test('…never more than a minute', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  plan = { '/api/projects/3/tasks': { headers: 600000 } };
  const waits = [];
  for (let wait = PATIENCE_MS, i = 0; i < 5; i++, wait = Math.min(wait * 2, 60000)) {
    const outcome = await after(t, API.projectTasks(3), [wait - 1, 1]);
    assert.ok(outcome?.error instanceof Offline, `try ${i + 1}`);
    waits.push(wait);
  }
  assert.deepEqual(waits, [8000, 16000, 32000, 60000, 60000]);
  // Cut a millisecond earlier than its wait, it would still be waiting: each try waited all of it.
  const early = await after(t, API.projectTasks(3), [59999]);
  assert.equal(early, null, 'still waiting at 59.999 s');
  t.mock.timers.tick(1);
  await settle();
  t.mock.timers.reset();
});
