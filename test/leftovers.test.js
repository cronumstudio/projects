/**
 * The helpers the server's copies became one of: a calendar
 * day is the suite's check on the text as written (isCalendarDate over isoDate), and a long
 * list of ids goes to SQLite in pieces one way only (db.js inChunks), for reads and writes.
 * Against a temporary database of this process, deleted at the end.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-leftovers-'));
process.env.DATA_DIR = DATA_DIR;
process.env.HOT_RELOAD = 'false';

const { suite } = await import('../server/platform.js');
const { all, run, inChunks, rowsByAccount } = await import('../server/db.js');
const { isCalendarDate } = await import('../server/dates.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

test('a calendar day is a real day written YYYY-MM-DD, in the years the chart draws', () => {
  for (const day of ['2026-02-28', '2024-02-29', '1900-01-01', '2200-12-31']) assert.equal(isCalendarDate(day), true, day);
  for (const value of ['2026-02-29', '2026-13-01', '2027-02-31', '1899-12-31', '2201-01-01', ' 2026-01-01',
    '2026-01-01 ', '2026-1-01', '2026-01-01T10:00:00Z', '', null, undefined, 20260101, new Date()]) {
    assert.equal(isCalendarDate(value), false, String(value));
  }
});

test('many ids go in pieces of 500, their rows in order, and a write in pieces gives none', () => {
  run('CREATE TABLE leftovers_n (id INTEGER PRIMARY KEY, seen INTEGER NOT NULL DEFAULT 0)');
  const ids = Array.from({ length: 1201 }, (_, i) => i + 1);
  inChunks(ids, (marks, chunk) => { run(`INSERT INTO leftovers_n (id) SELECT value FROM json_each(?)`, JSON.stringify(chunk)); });
  const pieces = [];
  const read = inChunks(ids, (marks, chunk) => {
    pieces.push(chunk.length);
    return all(`SELECT id FROM leftovers_n WHERE id IN (${marks}) ORDER BY id`, ...chunk);
  });
  assert.deepEqual(pieces, [500, 500, 201]);
  assert.deepEqual(read.map((r) => r.id), ids);
  assert.deepEqual(inChunks(ids, (marks, chunk) => { run(`UPDATE leftovers_n SET seen = 1 WHERE id IN (${marks})`, ...chunk); }), []);
  assert.equal(all('SELECT COUNT(*) AS n FROM leftovers_n WHERE seen = 1')[0].n, 1201);
  // By account: each id once (what isn't one is 0), its rows by their id.
  const byAccount = rowsByAccount([3, '3', 'x', 700], (marks, chunk) => all(`SELECT id FROM leftovers_n WHERE id IN (${marks})`, ...chunk));
  assert.deepEqual([...byAccount.keys()].sort((a, b) => a - b), [3, 700]);
});
