/**
 * Projects' own jobs can't take Cronum Work down, and their failures reach the alerts. The
 * sweep of orphan files ran bare: at start, inside the host's
 * listen(), an exception kept Work from starting; in its setInterval, it restarted the whole of
 * Work. Now it runs through the host's `safely` when start() gets one (suite-core 0.282.0), else
 * Projects' own, as Tasks'; what fails goes to the host's `failed(name)` (logged and told to the
 * alerts), and on its own, where it gets neither, only to the log.
 *
 *   node --test test/jobs-safely.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-jobs-'));
const { safely, reporterOf } = await import('../server/module.js');

/** What console.error got while `fn` ran. */
async function logged(fn) {
  const lines = [];
  const error = console.error;
  console.error = (...args) => lines.push(args.map(String).join(' '));
  try { await fn(); } finally { console.error = error; }
  return lines;
}

/** A host's `failed`, as suite-core 0.282.0's: failed(name) → (err) => void. */
const hostFailed = (told) => (name) => (err) => told.push([name, err.message]);

test('A job that throws is caught and handed to the host’s failed(name), never thrown on', async () => {
  const told = [];
  const job = safely('file sweep', () => { throw new Error('EACCES'); }, reporterOf({ failed: hostFailed(told) }));
  assert.deepEqual(await logged(() => assert.doesNotThrow(job)), [], 'the host logs it, not twice');
  assert.deepEqual(told, [['file sweep', 'EACCES']]);
});

test('…and so is one whose promise rejects', async () => {
  const told = [];
  const job = safely('daily summary', () => Promise.reject(new Error('busy')), reporterOf({ failed: hostFailed(told) }));
  job();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(told, [['daily summary', 'busy']]);
});

test('On its own, with no failed from a host, it is logged only', async () => {
  const lines = await logged(() => safely('file sweep', () => { throw new Error('gone'); })());
  assert.equal(lines.length, 1);
  assert.match(lines[0], /\[projects\] file sweep failed:.*gone/);
  // Today's host hands { day, uses } only: the same.
  const today = await logged(() => safely('file sweep', () => { throw new Error('gone'); }, reporterOf({ day: {}, uses: () => true }))());
  assert.equal(today.length, 1);
});

test('A host’s failed that breaks itself doesn’t throw either, and the failure is still logged', async () => {
  const broken = reporterOf({ failed: () => { throw new Error('two'); } });
  const lines = await logged(() => assert.doesNotThrow(safely('file sweep', () => { throw new Error('one'); }, broken)));
  assert.ok(lines.some((line) => /file sweep failed:.*one/.test(line)));
});

test('start() uses the host’s safely when given, else its own, at start and in its timer', () => {
  const source = fs.readFileSync(fileURLToPath(new URL('../server/module.js', import.meta.url)), 'utf8');
  const start = source.slice(source.indexOf('function start('), source.indexOf('\n}\n', source.indexOf('function start(')));
  assert.match(start, /typeof given\?\.safely === 'function' \? given\.safely\(name, fn\) : safely\(name, fn, failed\)/);
  assert.match(start, /const sweepFiles = guarded\('file sweep', sweepOrphanFiles\);/);
  assert.match(start, /setInterval\(sweepFiles,/);
  assert.doesNotMatch(start, /^\s*sweepOrphanFiles\(\);/m);
  assert.match(start, /startNotices\(\{ failed \}\)/);
});
