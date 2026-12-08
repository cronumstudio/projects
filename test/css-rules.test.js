/**
 * The kit's rules for a style sheet, on Projects's own (suite-core docs/web-kit.md, «Same in every
 * module», rule 24; suite tools/css-rules.mjs): the look's sizes by name, never with a number
 * beside them (that fails); sides said logically, and layouts that change at the brand's widths,
 * 640 and 960 px (those warn, with where).
 *
 *   npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lookFallbacks, physicalSides, layoutWidths } from '../server/suite/tools/css-rules.mjs';

const CSS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'css');
const SHEETS = readdirSync(CSS).filter((f) => f.endsWith('.css'));
const read = (file) => readFileSync(path.join(CSS, file), 'utf8');
/**
 * Where a side is physical on purpose: the Gantt and the overview of all projects (dates run left
 * to right, and gantt.js places their bars and handles by `left`), the label that
 * follows the pointer while a row is dragged, and the public page's timeline, whose bars and
 * marks are placed by `left` too.
 */
const PHYSICAL = /\.gantt|^\.overview__label|^\.drag-notice|^\.sp-tl__(diamond|line|ends)/;
/** The containers that are the frame, whose widths are the screen's. */
const FRAME = ['projects', 'kit-app'];

test('the look\'s sizes are said by name, never with a number beside them', () => {
  assert.ok(SHEETS.length >= 1);
  for (const file of SHEETS) {
    assert.deepEqual(lookFallbacks(read(file)).map((f) => `${file}:${f.line} ${f.text}`), [], file);
  }
});

test('sides are logical, physical only where a drawing runs left to right (warns)', (t) => {
  const found = SHEETS.flatMap((file) => physicalSides(read(file), { allow: PHYSICAL }).map((f) => `${file}:${f.line} ${f.text}`));
  for (const line of found) t.diagnostic(`physical side: ${line}`);
});

test('layouts change at the brand\'s widths, 640 and 960 (warns)', (t) => {
  const found = SHEETS.flatMap((file) => layoutWidths(read(file), { containers: FRAME }).map((f) => `${file}:${f.line} ${f.text}`));
  for (const line of found) t.diagnostic(`width off the brand's: ${line}`);
});
